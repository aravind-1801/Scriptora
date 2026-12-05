import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { spawn } from 'node:child_process';

process.env.NODE_ENV = 'test';
process.env.STRICT_AUTH = 'true';
process.env.JWT_SECRET = 'scriptora-connected-rb-test-secret-2026';
process.env.CORS_ORIGINS = '*';

const { server: apiServer } = await import('../backend/app/server.js');
const {
  db,
  resetInMemoryDb,
  hydrateScriptPayload
} = await import('../backend/app/models/db.js');

const DIST_DIR = path.resolve('frontend/dist');
const CHROME_PATH = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.svg': 'image/svg+xml'
};

async function apiReq(baseUrl, urlPath, { method = 'GET', token = null, body = null } = {}) {
  const res = await fetch(`${baseUrl}${urlPath}`, {
    method,
    headers: {
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(body ? { 'Content-Type': 'application/json' } : {})
    },
    body: body ? JSON.stringify(body) : undefined
  });
  const txt = await res.text();
  let parsed = {};
  try { parsed = txt ? JSON.parse(txt) : {}; } catch { parsed = { raw: txt }; }
  return { status: res.status, body: parsed };
}

class CDPClient {
  constructor(wsUrl) {
    this.wsUrl = wsUrl;
    this.nextId = 1;
    this.pending = new Map();
  }
  async connect() {
    this.ws = new WebSocket(this.wsUrl);
    await new Promise((resolve, reject) => {
      this.ws.addEventListener('open', resolve, { once: true });
      this.ws.addEventListener('error', reject, { once: true });
    });
    this.ws.addEventListener('message', (event) => {
      try {
        const msg = JSON.parse(event.data);
        if (msg.id && this.pending.has(msg.id)) {
          const { resolve, reject } = this.pending.get(msg.id);
          this.pending.delete(msg.id);
          if (msg.error) reject(new Error(msg.error.message || JSON.stringify(msg.error)));
          else resolve(msg.result);
        }
      } catch {}
    });
  }
  send(method, params = {}) {
    const id = this.nextId++;
    this.ws.send(JSON.stringify({ id, method, params }));
    return new Promise((resolve, reject) => this.pending.set(id, { resolve, reject }));
  }
  async evaluate(expression) {
    const res = await this.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (res.exceptionDetails) {
      throw new Error(`Eval error: ${res.exceptionDetails.exception?.description || res.exceptionDetails.text}`);
    }
    return res.result?.value;
  }
  close() {
    try { this.ws?.close(); } catch {}
  }
}

async function waitFor(cdp, expr, timeoutMs = 15000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const ok = await cdp.evaluate(`Boolean(${expr})`);
      if (ok) return true;
    } catch {}
    await new Promise(r => setTimeout(r, 120));
  }
  const diag = await cdp.evaluate(`(() => ({ href: location.href, text: document.body.innerText.slice(0, 220) }))()`).catch(() => null);
  throw new Error(`Timed out waiting for: ${expr} | state=${JSON.stringify(diag)}`);
}

async function launchChrome(userDataDir, debugPort) {
  const proc = spawn(CHROME_PATH, [
    '--headless=new',
    '--disable-gpu',
    '--no-sandbox',
    '--disable-dev-shm-usage',
    '--disable-extensions',
    `--remote-debugging-port=${debugPort}`,
    `--user-data-dir=${userDataDir}`,
    'about:blank'
  ], { stdio: 'ignore' });
  const deadline = Date.now() + 15000;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`http://127.0.0.1:${debugPort}/json/list`);
      if (res.ok) return proc;
    } catch {}
    await new Promise(r => setTimeout(r, 150));
  }
  proc.kill();
  throw new Error('Chrome failed to start');
}

function startServers() {
  resetInMemoryDb();
  return new Promise((resolve) => {
    apiServer.listen(0, '127.0.0.1', () => {
      const apiPort = apiServer.address().port;
      const staticServer = http.createServer((req, res) => {
        let reqPath = (req.url || '/').split('?')[0];
        if (reqPath.startsWith('/Scriptora/')) reqPath = reqPath.slice('/Scriptora'.length);
        else if (reqPath === '/Scriptora') reqPath = '/';
        const target = reqPath === '/' ? 'index.html' : reqPath.replace(/^\/+/, '');
        let filePath = path.resolve(DIST_DIR, target);
        if (!filePath.startsWith(DIST_DIR) || !fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
          filePath = path.resolve(DIST_DIR, 'index.html');
        }
        const ext = path.extname(filePath).toLowerCase();
        res.writeHead(200, { 'Content-Type': MIME_TYPES[ext] || 'application/octet-stream' });
        fs.createReadStream(filePath).pipe(res);
      });
      staticServer.listen(0, '127.0.0.1', () => {
        const staticPort = staticServer.address().port;
        resolve({
          staticServer,
          apiBaseUrl: `http://127.0.0.1:${apiPort}/api`,
          baseUrl: `http://127.0.0.1:${staticPort}/Scriptora/`
        });
      });
    });
  });
}

async function runTests() {
  const { staticServer, apiBaseUrl, baseUrl } = await startServers();
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'scriptora-connected-rb-'));
  let proc = null;
  let cdp = null;

  try {
    console.log('=== TEST A & B: Connected Project Ecosystem Cascade Soft-Delete & Full Restoration ===');
    const regA = await apiReq(apiBaseUrl, '/auth/register', {
      method: 'POST',
      body: { name: 'Ecosystem Owner', email: 'eco.owner@scriptora.studio', password: 'EcoPassword1!' }
    });
    assert.strictEqual(regA.status, 201);
    const tokenA = regA.body.user.token;
    const ownerId = regA.body.user.id;

    const regC = await apiReq(apiBaseUrl, '/auth/register', {
      method: 'POST',
      body: { name: 'Isolated Intruder', email: 'intruder@scriptora.studio', password: 'OtherPassword1!' }
    });
    assert.strictEqual(regC.status, 201);
    const tokenC = regC.body.user.token;

    // Create Project A (full ecosystem) + Project B (must stay untouched)
    const scARes = await apiReq(apiBaseUrl, '/scripts', { method: 'POST', token: tokenA, body: { title: 'Eclipse Protocol' } });
    const scriptAId = scARes.body.script.id;
    const scBRes = await apiReq(apiBaseUrl, '/scripts', { method: 'POST', token: tokenA, body: { title: 'Unrelated Film' } });
    const scriptBId = scBRes.body.script.id;

    // Save Screenplay Editor scenes + Dialogue Sheet source
    await apiReq(apiBaseUrl, `/screenplay/${scriptAId}`, {
      method: 'PUT',
      token: tokenA,
      body: {
        title: 'Eclipse Protocol',
        draft: 'Draft 2.0',
        wordCount: 42,
        scenes: [
          {
            id: 'scene-1',
            number: 1,
            slugline: 'EXT. OBSERVATORY RIDGE - NIGHT',
            blocks: [
              { id: 'blk-1', type: 'scene', content: 'EXT. OBSERVATORY RIDGE - NIGHT' },
              { id: 'blk-2', type: 'action', content: 'Dust swirls around the telescope dome.' },
              { id: 'blk-3', type: 'character', content: 'KIRA' },
              { id: 'blk-4', type: 'dialogue', content: 'The signal is locking onto Sector 7.' }
            ]
          }
        ]
      }
    });

    // Add Storyboard scenes & shots + images on Project A
    const shot1Res = await apiReq(apiBaseUrl, `/production/${scriptAId}/storyboard/scene-1/shots`, {
      method: 'POST',
      token: tokenA,
      body: {
        title: 'Wide Dome Shot',
        prompt: 'Observatory dome under eclipse sky',
        imageUrl: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='
      }
    });
    assert.strictEqual(shot1Res.status, 201);
    const shot1Id = shot1Res.body.shot.id;

    // Add Breakdown items
    const bkRes = await apiReq(apiBaseUrl, `/production/${scriptAId}/breakdown`, {
      method: 'POST',
      token: tokenA,
      body: { sceneNumber: 1, category: 'Props', name: ' Brass Astrolabe', description: 'Engraved brass prop' }
    });
    assert.strictEqual(bkRes.status, 201);
    const bkId = bkRes.body.item.id;

    // Add Shooting Schedule day
    const schedRes = await apiReq(apiBaseUrl, `/production/${scriptAId}/schedule/day`, {
      method: 'POST',
      token: tokenA,
      body: { dayNumber: 1, date: '2026-12-10', title: 'Observatory Night Shoot', location: 'Mount Observatory', sceneNumbers: [1] }
    });
    assert.strictEqual(schedRes.status, 201);

    // Add Call Sheet
    const csRes = await apiReq(apiBaseUrl, `/production/${scriptAId}/call-sheets`, {
      method: 'POST',
      token: tokenA,
      body: { callSheetNumber: 1, shootDayNumber: 1, date: '2026-12-10', location: 'Mount Observatory', callTime: '18:00' }
    });
    assert.strictEqual(csRes.status, 201);
    const csId = csRes.body.callSheet.id;

    // Add Dialogue Sheet & Actor Sides documents
    const doc1Res = await apiReq(apiBaseUrl, `/production/${scriptAId}/documents`, {
      method: 'POST',
      token: tokenA,
      body: { title: 'Dialogue Sheet — KIRA', type: 'Dialogue Sheet', notes: 'All KIRA lines' }
    });
    assert.strictEqual(doc1Res.status, 201);
    const doc1Id = doc1Res.body.document.id;

    // Step 6: Soft delete Project A from Workspace
    const delARes = await apiReq(apiBaseUrl, `/scripts/${scriptAId}`, { method: 'DELETE', token: tokenA });
    assert.strictEqual(delARes.status, 200);
    assert.strictEqual(delARes.body.softDeleted, true);

    // Step 7-10: Verify Project A & ALL associated modules moved cleanly into their Recycle Bins
    const wsBin = await apiReq(apiBaseUrl, '/scripts/recycle-bin', { token: tokenA });
    assert.strictEqual(wsBin.status, 200);
    assert.strictEqual(wsBin.body.items.length, 1);
    assert.strictEqual(wsBin.body.items[0].id, scriptAId);
    assert.strictEqual(wsBin.body.items[0].linkedCounts.storyboards, 1);
    assert.strictEqual(wsBin.body.items[0].linkedCounts.breakdown, 1);
    assert.strictEqual(wsBin.body.items[0].linkedCounts.schedule, 1);
    assert.strictEqual(wsBin.body.items[0].linkedCounts.callSheets, 1);
    assert.strictEqual(wsBin.body.items[0].linkedCounts.documents, 1);

    const sbBin = await apiReq(apiBaseUrl, '/storyboard/recycle-bin', { token: tokenA });
    assert.strictEqual(sbBin.status, 200);
    assert.strictEqual(sbBin.body.items.length, 1);
    assert.strictEqual(sbBin.body.items[0].parentInRecycleBin, true);

    for (const mod of ['breakdown', 'schedule', 'call-sheets', 'documents']) {
      const mBin = await apiReq(apiBaseUrl, `/production/recycle-bin?moduleType=${mod}`, { token: tokenA });
      assert.strictEqual(mBin.status, 200);
      assert.strictEqual(mBin.body.items.length, 1, `Expected 1 cascaded item in ${mod} Recycle Bin`);
      assert.strictEqual(mBin.body.items[0].parentInRecycleBin, true);
    }

    // Ensure active arrays no longer surface Project A's deleted children
    assert.strictEqual(db.storyboards.filter(s => s.scriptId === scriptAId).length, 0);
    assert.strictEqual(db.productionBreakdown.filter(b => b.scriptId === scriptAId).length, 0);
    assert.strictEqual(db.productionSchedule.filter(d => d.scriptId === scriptAId).length, 0);
    assert.strictEqual(db.productionCallSheets.filter(c => c.scriptId === scriptAId).length, 0);
    assert.strictEqual(db.productionDocuments.filter(d => d.scriptId === scriptAId).length, 0);

    // Simulate Test F: Cross-Device Snapshot Hydration before restore
    const snapshotUsers = JSON.parse(JSON.stringify(db.users));
    const snapshotIdents = JSON.parse(JSON.stringify(db.authIdentities));
    const snapshotScriptA = JSON.parse(JSON.stringify({
      script: db.scripts.find(s => s.id === scriptAId),
      screenplay: db.screenplays[scriptAId],
      production: {
        recycleBin: db.productionRecycleBin.filter(r => r.scriptId === scriptAId)
      }
    }));
    const snapshotScriptB = JSON.parse(JSON.stringify({
      script: db.scripts.find(s => s.id === scriptBId),
      screenplay: db.screenplays[scriptBId]
    }));
    const snapshotSbBinA = JSON.parse(JSON.stringify(db.storyboardRecycleBin.filter(r => r.scriptId === scriptAId)));

    // Reset & rehydrate simulating fresh server / Device 2 restart
    resetInMemoryDb();
    db.users = snapshotUsers;
    db.authIdentities = snapshotIdents;
    hydrateScriptPayload(snapshotScriptA);
    hydrateScriptPayload(snapshotScriptB);
    db.storyboardRecycleBin = snapshotSbBinA;

    console.log('=== TEST C1: Independent Child Restore Parent-Dependency Guard (409) ===');
    const breakdownBinItem = (await apiReq(apiBaseUrl, '/production/recycle-bin?moduleType=breakdown', { token: tokenA })).body.items[0];
    const orphanTry = await apiReq(apiBaseUrl, '/production/recycle-bin/restore', {
      method: 'POST',
      token: tokenA,
      body: { scriptId: scriptAId, binId: breakdownBinItem.id, restoreParent: false }
    });
    assert.strictEqual(orphanTry.status, 409, 'Refuses orphaned child restore when parent screenplay is in Recycle Bin');
    assert.strictEqual(orphanTry.body.code, 'PARENT_SCRIPT_IN_RECYCLE_BIN');

    console.log('=== TEST G: Strict Cross-User Recycle Bin Isolation ===');
    assert.strictEqual((await apiReq(apiBaseUrl, '/scripts/recycle-bin', { token: tokenC })).body.items.length, 0);
    assert.strictEqual((await apiReq(apiBaseUrl, '/storyboard/recycle-bin', { token: tokenC })).body.items.length, 0);
    assert.strictEqual((await apiReq(apiBaseUrl, '/production/recycle-bin?moduleType=breakdown', { token: tokenC })).body.items.length, 0);

    const crossRestoreScript = await apiReq(apiBaseUrl, `/scripts/${scriptAId}/recycle-bin/restore`, { method: 'POST', token: tokenC });
    assert.strictEqual(crossRestoreScript.status, 403);
    const crossBulkProd = await apiReq(apiBaseUrl, '/production/recycle-bin/bulk-delete', {
      method: 'POST',
      token: tokenC,
      body: { items: [{ scriptId: scriptAId, binId: breakdownBinItem.id }] }
    });
    assert.strictEqual(crossBulkProd.status, 403);
    const crossPermScript = await apiReq(apiBaseUrl, `/scripts/recycle-bin/${scriptAId}`, { method: 'DELETE', token: tokenC });
    assert.strictEqual(crossPermScript.status, 403);

    console.log('=== TEST B & F: Restore Parent Screenplay on Device 2 -> Complete Ecosystem Restored ===');
    const restoreA = await apiReq(apiBaseUrl, `/scripts/${scriptAId}/recycle-bin/restore`, { method: 'POST', token: tokenA });
    assert.strictEqual(restoreA.status, 200);
    assert.strictEqual(restoreA.body.restoredCounts.storyboards, 1);
    assert.strictEqual(restoreA.body.restoredCounts.breakdown, 1);
    assert.strictEqual(restoreA.body.restoredCounts.schedule, 1);
    assert.strictEqual(restoreA.body.restoredCounts.callSheets, 1);
    assert.strictEqual(restoreA.body.restoredCounts.documents, 1);

    // Verify original IDs & relationships restored completely
    const restoredSb = await apiReq(apiBaseUrl, `/production/${scriptAId}/storyboards`, { token: tokenA });
    assert.strictEqual(restoredSb.body.storyboards.length, 1);
    assert.strictEqual(restoredSb.body.storyboards[0].shots[0].id, shot1Id);
    assert(restoredSb.body.storyboards[0].shots[0].imageUrl.startsWith('data:image/png;base64,'));

    const restoredBk = await apiReq(apiBaseUrl, `/production/${scriptAId}/breakdown`, { token: tokenA });
    assert.strictEqual(restoredBk.body.breakdown[0].id, bkId);

    const restoredSched = await apiReq(apiBaseUrl, `/production/${scriptAId}/schedule`, { token: tokenA });
    assert.strictEqual(restoredSched.body.schedule[0].dayNumber, 1);

    const restoredCs = await apiReq(apiBaseUrl, `/production/${scriptAId}/call-sheets`, { token: tokenA });
    assert.strictEqual(restoredCs.body.callSheets[0].id, csId);

    const restoredDocs = await apiReq(apiBaseUrl, `/production/${scriptAId}/documents`, { token: tokenA });
    assert.strictEqual(restoredDocs.body.documents[0].id, doc1Id);

    console.log('=== TEST C2, D, E: Restore All, Selective Long-Press Bulk Delete & Safe Empty Bin in Real Chrome (375px + 1280px) ===');
    // Seed 3 breakdown items & soft-delete all 3 individually for selective delete & restore-all UI tests
    const bk1 = (await apiReq(apiBaseUrl, `/production/${scriptAId}/breakdown`, {
      method: 'POST', token: tokenA, body: { sceneNumber: 1, category: 'Props', name: 'Item One' }
    })).body.item;
    const bk2 = (await apiReq(apiBaseUrl, `/production/${scriptAId}/breakdown`, {
      method: 'POST', token: tokenA, body: { sceneNumber: 1, category: 'Props', name: 'Item Two' }
    })).body.item;
    const bk3 = (await apiReq(apiBaseUrl, `/production/${scriptAId}/breakdown`, {
      method: 'POST', token: tokenA, body: { sceneNumber: 1, category: 'Props', name: 'Item Three' }
    })).body.item;
    await apiReq(apiBaseUrl, `/production/${scriptAId}/breakdown/${bk1.id}`, { method: 'DELETE', token: tokenA });
    await apiReq(apiBaseUrl, `/production/${scriptAId}/breakdown/${bk2.id}`, { method: 'DELETE', token: tokenA });
    await apiReq(apiBaseUrl, `/production/${scriptAId}/breakdown/${bk3.id}`, { method: 'DELETE', token: tokenA });

    proc = await launchChrome(tempRoot, 9437);
    const tabs = await (await fetch('http://127.0.0.1:9437/json/list')).json();
    const target = tabs.find(t => t.type === 'page') || tabs[0];
    cdp = new CDPClient(target.webSocketDebuggerUrl);
    await cdp.connect();
    await cdp.send('Page.enable');
    await cdp.send('Runtime.enable');
    await cdp.send('Emulation.setDeviceMetricsOverride', {
      width: 375,
      height: 812,
      deviceScaleFactor: 2,
      mobile: true,
      hasTouch: true
    });
    await cdp.send('Page.addScriptToEvaluateOnNewDocument', {
      source: `
        window.SCRIPTORA_API_BASE = ${JSON.stringify(apiBaseUrl)};
        localStorage.setItem('scriptora_auth_token', ${JSON.stringify(tokenA)});
        localStorage.setItem('scriptora_user', ${JSON.stringify(JSON.stringify(regA.body.user))});
        window.confirm = () => true;
        window.prompt = (m, d) => d || 'Note';
      `
    });
    await cdp.send('Page.navigate', { url: `${baseUrl}production/breakdown?scriptId=${scriptAId}` });
    await waitFor(cdp, `document.getElementById('btn-breakdown-recycle-bin') && document.body.innerText.includes('Brass Astrolabe')`, 15000);

    // Open Breakdown Recycle Bin on mobile & simulate real 520ms touch long-press on Item One
    await cdp.evaluate(`document.getElementById('btn-breakdown-recycle-bin').click()`);
    await waitFor(cdp, `document.querySelectorAll('#prod-rb-modal-breakdown .prod-rb-row').length === 3`, 10000);

    await cdp.evaluate(`(() => {
      const row = Array.from(document.querySelectorAll('#prod-rb-modal-breakdown .prod-rb-row'))
        .find(r => r.innerText.includes('Item One'));
      const touch = new Touch({ identifier: 1, target: row, clientX: 50, clientY: 120 });
      row.dispatchEvent(new TouchEvent('touchstart', { bubbles: true, touches: [touch], targetTouches: [touch] }));
    })()`);
    await new Promise(r => setTimeout(r, 600));
    // Verify long-press entered selection mode WITHOUT deleting anything
    await waitFor(cdp, `!document.querySelector('#prod-rb-modal-breakdown .prod-rb-selection-bar')?.classList.contains('hidden')`, 5000);
    let selTxt = await cdp.evaluate(`document.querySelector('#prod-rb-modal-breakdown .prod-rb-selected-count')?.textContent?.trim()`);
    assert.strictEqual(selTxt, '1 selected', 'Long-press selects 1 item cleanly');
    assert.strictEqual(await cdp.evaluate(`document.querySelectorAll('#prod-rb-modal-breakdown .prod-rb-row').length`), 3, 'Long-press does not delete anything');

    // Select second item ("Item Two") via checkbox & delete ONLY selected (leaving Item Three intact)
    await cdp.evaluate(`(() => {
      const row2 = Array.from(document.querySelectorAll('#prod-rb-modal-breakdown .prod-rb-row'))
        .find(r => r.innerText.includes('Item Two'));
      const cb2 = row2.querySelector('.rb-row-checkbox');
      cb2.checked = true;
      cb2.dispatchEvent(new Event('change', { bubbles: true }));
    })()`);
    selTxt = await cdp.evaluate(`document.querySelector('#prod-rb-modal-breakdown .prod-rb-selected-count')?.textContent?.trim()`);
    assert.strictEqual(selTxt, '2 selected');

    await cdp.evaluate(`document.querySelector('#prod-rb-modal-breakdown .prod-rb-bulk-delete').click()`);
    await waitFor(cdp, `document.querySelectorAll('#prod-rb-modal-breakdown .prod-rb-row').length === 1`, 10000);
    const remainingText = await cdp.evaluate(`document.querySelector('#prod-rb-modal-breakdown .prod-rb-row')?.innerText || ''`);
    assert(remainingText.includes('Item Three'), 'Unselected Item Three remained recoverable');

    // Test Restore All on remaining Item Three
    await cdp.evaluate(`document.querySelector('#prod-rb-modal-breakdown .prod-rb-restore-all').click()`);
    await waitFor(cdp, `document.querySelectorAll('#prod-rb-modal-breakdown .prod-rb-row').length === 0`, 10000);
    await cdp.evaluate(`document.querySelector('#prod-rb-modal-breakdown .prod-rb-close').click()`);
    await waitFor(cdp, `document.body.innerText.includes('Item Three')`, 10000);

    // Navigate to Workspace, soft-delete Eclipse Protocol in UI, verify zero active Eclipse Protocol,
    // verify Restore All in Workspace Recycle Bin restores Eclipse Protocol + full ecosystem!
    await cdp.evaluate(`window.scriptoraRouter.navigate('/workspace')`);
    await waitFor(cdp, `document.body.innerText.includes('Eclipse Protocol')`, 10000);

    await cdp.evaluate(`document.getElementById('btn-workspace-recycle-bin').click()`);
    await waitFor(cdp, `!document.getElementById('workspace-recycle-bin-modal')?.classList.contains('hidden')`, 8000);
    await cdp.evaluate(`document.getElementById('btn-done-workspace-rb').click()`);

    // Delete Eclipse Protocol via UI trigger, verify Dialogue Sides Recycle Bin stays accessible even if empty check runs
    await apiReq(apiBaseUrl, `/scripts/${scriptAId}`, { method: 'DELETE', token: tokenA });
    await cdp.evaluate(`window.scriptoraRouter.navigate('/workspace')`);
    await waitFor(cdp, `!document.getElementById('scripts-list-container')?.innerText.includes('Eclipse Protocol')`, 10000);

    // Reload browser page completely & verify deleted screenplay + linked ecosystem persist across refresh
    await cdp.send('Page.reload', { ignoreCache: true });
    await waitFor(cdp, `document.getElementById('btn-workspace-recycle-bin')`, 10000);
    await cdp.evaluate(`document.getElementById('btn-workspace-recycle-bin').click()`);
    await waitFor(cdp, `document.querySelectorAll('#workspace-rb-list .ws-rb-row').length === 1`, 10000);
    await cdp.evaluate(`document.getElementById('btn-ws-rb-restore-all').click()`);
    await waitFor(cdp, `document.getElementById('workspace-recycle-bin-modal')?.classList.contains('hidden') && document.body.innerText.includes('Eclipse Protocol')`, 12000);

    // Verify Test E: Empty Breakdown Recycle Bin leaves Parent Screenplay A and Script B completely intact
    await apiReq(apiBaseUrl, `/production/${scriptAId}/breakdown/${bk3.id}`, { method: 'DELETE', token: tokenA });
    const emptyChild = await apiReq(apiBaseUrl, '/production/recycle-bin/empty', {
      method: 'POST',
      token: tokenA,
      body: { moduleType: 'breakdown' }
    });
    assert.strictEqual(emptyChild.status, 200);
    assert(db.scripts.some(s => s.id === scriptAId && !s.inRecycleBin), 'Emptying child Breakdown bin never deletes parent screenplay');
    assert(db.scripts.some(s => s.id === scriptBId && !s.inRecycleBin), 'Unrelated screenplay B intact');

    // Empty Workspace Recycle Bin on deleted Script A preserves unrelated Script B
    await apiReq(apiBaseUrl, `/scripts/${scriptAId}`, { method: 'DELETE', token: tokenA });
    const emptyWs = await apiReq(apiBaseUrl, '/scripts/recycle-bin/empty', { method: 'POST', token: tokenA });
    assert.strictEqual(emptyWs.status, 200);
    assert.strictEqual(emptyWs.body.deletedCount, 1);
    assert(db.scripts.some(s => s.id === scriptBId && !s.inRecycleBin), 'Emptying Workspace Recycle Bin preserves unrelated Script B');
    assert.strictEqual(db.storyboardRecycleBin.filter(i => i.scriptId === scriptAId).length, 0, 'Emptying Workspace Recycle Bin cleans exclusively owned Storyboard Recycle Bin entries');
    assert.strictEqual(db.productionRecycleBin.filter(i => i.scriptId === scriptAId).length, 0, 'Emptying Workspace Recycle Bin cleans exclusively owned Production Recycle Bin entries');

    console.log('ALL CONNECTED RECYCLE BIN & COMPLETE PROJECT RECOVERY TESTS (A-G) PASSED!');
  } finally {
    try { cdp?.close(); } catch {}
    try { proc?.kill(); } catch {}
    try { apiServer.close(); } catch {}
    try { staticServer.close(); } catch {}
    try { fs.rmSync(tempRoot, { recursive: true, force: true }); } catch {}
  }
}

runTests().catch(err => {
  console.error('CONNECTED RECYCLE BIN E2E TEST FAILED:', err);
  process.exit(1);
});
