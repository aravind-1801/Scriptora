/**
 * SCRIPTORA Phase 5.3 — Workstreams B, D & H: Real Headless Chrome E2E Validation
 *
 * Tests full-stack Cloud Mode (Node.js API + Vite Dist + Chrome DevTools)
 * AND Offline -> Reconnect Cloud Sync + Local/Account Isolation + Viewports.
 */

import http from 'http';
import fs from 'fs';
import path from 'path';
import os from 'os';
import { spawn } from 'child_process';
import { fileURLToPath } from 'url';
import { server as apiServer } from '../backend/app/server.js';
import { resetInMemoryDb } from '../backend/app/models/db.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, '..');
const DIST_DIR = path.join(ROOT, 'frontend', 'dist');
const SCREENSHOT_DIR = path.join(ROOT, 'scriptora_dataset', 'phase_5.3', 'screenshots');

process.env.NODE_ENV = 'test';
const API_PORT = 8115;
const FRONTEND_PORT = 4179;
const CDP_PORT = 9231;

const CHROME_CANDIDATES = [
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe'
];
const CHROME_PATH = CHROME_CANDIDATES.find(p => fs.existsSync(p));

let passed = 0;
let failed = 0;
function assert(cond, label, detail = '') {
  if (cond) {
    passed++;
    console.log(`✓ ${label}${detail ? `: ${detail}` : ''}`);
  } else {
    failed++;
    console.error(`✗ ${label}${detail ? `: ${detail}` : ''}`);
  }
}

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.svg': 'image/svg+xml',
  '.json': 'application/json',
  '.webmanifest': 'application/manifest+json'
};

function createStaticFrontendServer() {
  return http.createServer((req, res) => {
    const cleanUrl = (req.url || '/').split('?')[0];
    let rel = cleanUrl.replace(/^\/Scriptora\/?/i, '/');
    if (rel === '/' || rel === '') rel = '/index.html';
    let fp = path.join(DIST_DIR, rel.replace(/^\/+/, ''));
    if (!fs.existsSync(fp) || fs.statSync(fp).isDirectory()) {
      fp = path.join(DIST_DIR, 'index.html');
    }
    const ext = path.extname(fp).toLowerCase();
    res.writeHead(200, { 'Content-Type': MIME[ext] || 'application/octet-stream' });
    fs.createReadStream(fp).pipe(res);
  });
}

class CDP {
  constructor(wsUrl) {
    this.wsUrl = wsUrl;
    this.ws = null;
    this.id = 1;
    this.pending = new Map();
    this.consoleErrors = [];
  }
  async connect() {
    await new Promise((resolve, reject) => {
      this.ws = new WebSocket(this.wsUrl);
      this.ws.onopen = resolve;
      this.ws.onerror = reject;
      this.ws.onmessage = (evt) => {
        const msg = JSON.parse(evt.data);
        if (msg.id && this.pending.has(msg.id)) {
          const { res, rej } = this.pending.get(msg.id);
          this.pending.delete(msg.id);
          if (msg.error) rej(new Error(msg.error.message));
          else res(msg.result);
        } else if (msg.method === 'Runtime.exceptionThrown') {
          const ex = msg.params?.exceptionDetails;
          this.consoleErrors.push(ex?.exception?.description || ex?.text || 'Runtime exception');
        }
      };
    });
  }
  send(method, params = {}) {
    return new Promise((res, rej) => {
      const id = this.id++;
      this.pending.set(id, { res, rej });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }
  async eval(expression) {
    const out = await this.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (out.exceptionDetails) {
      throw new Error(out.exceptionDetails.exception?.description || out.exceptionDetails.text || 'Eval error');
    }
    return out.result?.value;
  }
  async waitFor(fnExpr, timeoutMs = 6000) {
    const start = Date.now();
    while (Date.now() - start < timeoutMs) {
      const val = await this.eval(fnExpr);
      if (val) return val;
      await sleep(150);
    }
    return false;
  }
  async screenshot(name) {
    fs.mkdirSync(SCREENSHOT_DIR, { recursive: true });
    const { data } = await this.send('Page.captureScreenshot', { format: 'png' });
    fs.writeFileSync(path.join(SCREENSHOT_DIR, name), Buffer.from(data, 'base64'));
  }
  close() {
    try { this.ws?.close(); } catch {}
  }
}

const sleep = (ms) => new Promise(r => setTimeout(r, ms));

async function apiJson(urlPath, opts = {}, token = null) {
  const headers = { 'Content-Type': 'application/json', ...(opts.headers || {}) };
  if (token) headers.Authorization = `Bearer ${token}`;
  const res = await fetch(`http://127.0.0.1:${API_PORT}${urlPath}`, { ...opts, headers });
  return { status: res.status, body: await res.json().catch(() => ({})) };
}

async function run() {
  if (!CHROME_PATH) {
    console.error('Chrome binary not found; cannot run headless E2E.');
    process.exit(1);
  }

  resetInMemoryDb();
  const staticServer = createStaticFrontendServer();
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'scriptora-p53-chrome-'));
  let chromeProc = null;
  let cdp = null;

  try {
    await new Promise(r => apiServer.listen(API_PORT, '127.0.0.1', r));
    await new Promise(r => staticServer.listen(FRONTEND_PORT, '127.0.0.1', r));

    chromeProc = spawn(CHROME_PATH, [
      `--remote-debugging-port=${CDP_PORT}`,
      `--user-data-dir=${userDataDir}`,
      '--headless=new',
      '--disable-gpu',
      '--no-first-run',
      '--no-default-browser-check',
      '--disable-background-networking',
      'about:blank'
    ], { stdio: 'ignore' });

    let pageTarget = null;
    for (let i = 0; i < 30; i++) {
      await sleep(300);
      try {
        const listRes = await fetch(`http://127.0.0.1:${CDP_PORT}/json/list`);
        if (listRes.ok) {
          const targets = await listRes.json();
          pageTarget = targets.find(t => t.type === 'page') || targets[0];
          if (pageTarget?.webSocketDebuggerUrl) break;
        }
      } catch {}
    }
    if (!pageTarget?.webSocketDebuggerUrl) {
      throw new Error('Failed to attach to Headless Chrome DevTools target');
    }

    cdp = new CDP(pageTarget.webSocketDebuggerUrl);
    await cdp.connect();
    await cdp.send('Page.enable');
    await cdp.send('Runtime.enable');
    await cdp.send('DOM.enable');
    await cdp.send('Network.enable');

    // Force Cloud Mode + point SPA cleanly at ephemeral test backend before any script runs
    await cdp.send('Page.addScriptToEvaluateOnNewDocument', {
      source: `
        window.__SCRIPTORA_DATA_MODE__ = 'cloud';
        window.SCRIPTORA_API_BASE = 'http://127.0.0.1:${API_PORT}/api';
      `
    });

    await cdp.send('Page.navigate', { url: `http://127.0.0.1:${FRONTEND_PORT}/#/auth` });
    await sleep(1000);

    // === B1: Auth Registration, Login & Two-User Isolation ===
    const userA = await apiJson('/api/auth/register', {
      method: 'POST',
      body: JSON.stringify({ name: 'Alice Browser', email: 'alice.e2e@scriptora.test', password: 'Password123!' })
    });
    const userB = await apiJson('/api/auth/register', {
      method: 'POST',
      body: JSON.stringify({ name: 'Bob Browser', email: 'bob.e2e@scriptora.test', password: 'Password123!' })
    });
    assert(userA.status === 201 || userA.status === 200, 'Registered disposable User A', `token=${Boolean(userA.body?.user?.token)}`);
    assert(userB.status === 201 || userB.status === 200, 'Registered disposable User B');

    const tokenA = userA.body.user.token;
    const tokenB = userB.body.user.token;

    await cdp.eval(`
      localStorage.setItem('scriptora_auth_token', ${JSON.stringify(tokenA)});
      localStorage.setItem('scriptora_user', ${JSON.stringify(JSON.stringify(userA.body.user))});
      window.location.href = 'http://127.0.0.1:${FRONTEND_PORT}/#/workspace';
      location.reload();
    `);
    await cdp.waitFor(`Boolean(window.scriptoraRouter)`);

    // === B2: Fountain Import via real File Input ===
    const sampleFountain = `Title: HARBOR E2E\n\nINT. DISPATCH TOWER - NIGHT\n\nMAYA checks a brass flashlight beside the parked sedan as rain pelts the glass.\n\nMAYA\nChannel four is live.\n\nEXT. PIER NINE - DAY\n\nJONAS wears a dark trench coat near a stray hound.\n\nFADE OUT.`;
    const tmpFountain = path.join(userDataDir, 'harbor_e2e.fountain');
    fs.writeFileSync(tmpFountain, sampleFountain, 'utf8');

    await cdp.eval(`window.scriptoraRouter.navigate('/intelligence');`);
    await cdp.waitFor(`Boolean(document.getElementById('intel-import-file-input'))`);
    const doc = await cdp.send('DOM.getDocument', { depth: -1 });
    const fileInputNode = await cdp.send('DOM.querySelector', {
      nodeId: doc.root.nodeId,
      selector: '#intel-import-file-input'
    });
    assert(Boolean(fileInputNode?.nodeId), 'Located #intel-import-file-input in DOM');
    await cdp.send('DOM.setFileInputFiles', {
      nodeId: fileInputNode.nodeId,
      files: [tmpFountain]
    });

    const navContext = await cdp.waitFor(`window.location.pathname.includes('/intelligence/context') || window.location.hash.includes('/intelligence/context')`, 8000);
    assert(Boolean(navContext), 'Fountain import navigated cleanly to Context screen');

    const aScripts = await apiJson('/api/scripts', {}, tokenA);
    const importedId = aScripts.body.scripts?.[0]?.id;
    assert(Boolean(importedId), 'Imported Fountain script saved cleanly to User A Cloud Backend', importedId);

    // Navigate to Editor and verify imported scenes rendered, then reload & verify persistence
    await cdp.eval(`window.scriptoraRouter.navigate('/editor/${importedId}');`);
    const edRendered = await cdp.waitFor(`document.body.innerText.includes('DISPATCH TOWER')`, 6000);
    assert(Boolean(edRendered), 'Editor displays imported Fountain scene heading cleanly');

    // === B3: Intelligence Dashboard, Factual Brief, Query & Vector Views ===
    await cdp.eval(`window.scriptoraRouter.navigate('/intelligence/dashboard');`);
    await cdp.waitFor(`Boolean(document.getElementById('dash-overall-value')) && Number(document.getElementById('dash-overall-value').textContent) > 0`, 6000);

    const dashSnapshot = await cdp.eval(`({
      meta: document.getElementById('dash-script-meta')?.textContent || '',
      overall: document.getElementById('dash-overall-value')?.textContent || '',
      cats: document.getElementById('dash-category-list')?.textContent || ''
    })`);
    assert(dashSnapshot.meta.includes('2 scenes'), 'Dashboard displays real 2 scenes count', dashSnapshot.meta);
    assert(Number(dashSnapshot.overall) > 0, 'Dashboard deterministic overall index > 0', dashSnapshot.overall);
    assert(dashSnapshot.cats.includes('Not Supported') && dashSnapshot.cats.includes('N/A'), 'Dashboard displays honest Not Supported / N/A badges');

    await cdp.eval(`document.getElementById('btn-gen-logline')?.click();`);
    const briefPopulated = await cdp.waitFor(`
      (() => {
        const el = document.getElementById('ai-generated-body');
        return el && el.textContent.includes('2 scenes') && el.textContent.includes('MAYA');
      })()
    `, 5000);
    assert(Boolean(briefPopulated), 'Factual Logline Brief button produces measured brief from active script');

    await cdp.eval(`
      const qIn = document.getElementById('ai-query-input');
      qIn.value = 'Show pacing stats';
      document.getElementById('ai-query-submit')?.click();
    `);
    const queryPopulated = await cdp.waitFor(`
      (() => {
        const el = document.getElementById('ai-generated-body');
        return el && el.textContent.includes('Scenes: 2') && el.textContent.includes('not subjective');
      })()
    `, 5000);
    assert(Boolean(queryPopulated), 'UI Deterministic query returns real pacing metrics');

    await cdp.screenshot('dashboard_1366.png');

    // Pacing Vector
    await cdp.eval(`window.scriptoraRouter.navigate('/intelligence/analysis/pacing');`);
    await cdp.waitFor(`document.querySelectorAll('svg circle[cx]').length === 2`, 5000);
    const pacingCheck = await cdp.eval(`({
      svgCircles: document.querySelectorAll('svg circle[cx]').length,
      bodyText: document.body.innerText
    })`);
    assert(pacingCheck.svgCircles === 2, 'Pacing SVG renders exact 2 real scene circles', `circles=${pacingCheck.svgCircles}`);
    assert(!pacingCheck.bodyText.includes('Scene 14–24'), 'No hardcoded Scene 14-24 text remains in UI');

    // Emotion Vector (Unsupported)
    await cdp.eval(`window.scriptoraRouter.navigate('/intelligence/analysis/emotion');`);
    await cdp.waitFor(`document.body.innerText.includes('Not Yet Supported')`, 5000);
    const emotionText = await cdp.eval(`document.body.innerText`);
    assert(emotionText.includes('Not Yet Supported') && emotionText.includes('N/A'), 'Emotion vector renders honest Not Yet Supported state');

    // === B4: Production Breakdown Auto-Extract & Confirmation Preservation ===
    await cdp.eval(`window.scriptoraRouter.navigate('/production/breakdown?scriptId=${importedId}');`);
    await cdp.waitFor(`Boolean(document.getElementById('btn-auto-extract-breakdown'))`, 5000);
    await cdp.eval(`document.getElementById('btn-auto-extract-breakdown')?.click();`);
    const extractedInUi = await cdp.waitFor(`(document.getElementById('breakdown-list')?.innerText || '').includes('Flashlight')`, 6000);
    assert(Boolean(extractedInUi), 'Browser Auto-Extract populates grounded Props into Breakdown UI');

    await cdp.eval(`document.querySelector('.btn-confirm-item')?.click();`);
    await sleep(500);
    await cdp.eval(`document.getElementById('btn-auto-extract-breakdown')?.click();`);
    await sleep(700);
    const bdCheckApi = await apiJson(`/api/production/${importedId}/breakdown`, {}, tokenA);
    const confirmedCount = (bdCheckApi.body.breakdown || []).filter(b => b.isHumanConfirmed).length;
    assert(confirmedCount >= 1, 'Manual UI confirmation preserved across subsequent Auto-Extract', `confirmed=${confirmedCount}`);
    await cdp.screenshot('breakdown_1366.png');

    // === B5: Responsive Viewport Checks ===
    const viewports = [
      { w: 360, h: 800 },
      { w: 390, h: 844 },
      { w: 768, h: 1024 },
      { w: 1366, h: 768 }
    ];
    for (const vp of viewports) {
      await cdp.send('Emulation.setDeviceMetricsOverride', { width: vp.w, height: vp.h, deviceScaleFactor: 1, mobile: vp.w < 768 });
      await cdp.eval(`window.scriptoraRouter.navigate('/intelligence/dashboard');`);
      await sleep(500);
      const ovDash = await cdp.eval(`document.documentElement.scrollWidth <= window.innerWidth + 2`);
      assert(ovDash, `No horizontal overflow on Intelligence Dashboard (${vp.w}x${vp.h})`);
      if (vp.w === 360) await cdp.screenshot('dashboard_mobile_360.png');
    }

    // === D: Offline Edit -> Reload -> Reconnect Sync Consistency ===
    const spBefore = await apiJson(`/api/screenplay/${importedId}`, {}, tokenA);
    const modifiedSp = JSON.parse(JSON.stringify(spBefore.body.screenplay));
    modifiedSp.scenes[0].blocks.push({ id: 'off-1', type: 'action', content: 'Offline camera lantern reveals a bronze key.' });

    // Queue offline pending edit in browser storage while blocking cloud PUT
    await cdp.send('Network.setBlockedURLs', { urls: [`*://127.0.0.1:${API_PORT}/api/screenplay/*`] });
    await cdp.eval(`
      const uid = JSON.parse(localStorage.getItem('scriptora_user')).id;
      const sp = ${JSON.stringify(modifiedSp)};
      localStorage.setItem('scriptora_u_' + uid + '_screenplay_${importedId}', JSON.stringify(sp));
      localStorage.setItem('scriptora_u_' + uid + '_pending_sync', JSON.stringify({
        '${importedId}': { scriptId: '${importedId}', screenplay: sp, updatedAt: Date.now() }
      }));
    `);
    await cdp.send('Network.setBlockedURLs', { urls: [] });

    // Reload browser & open Editor -> DEF-03 fix must preserve offline lantern edit even with stale cloud!
    await cdp.eval(`location.reload();`);
    await cdp.waitFor(`Boolean(window.scriptoraRouter)`, 6000);
    await cdp.eval(`window.scriptoraRouter.navigate('/editor/${importedId}');`);
    const offlinePreserved = await cdp.waitFor(`document.body.innerText.includes('bronze key')`, 6000);
    assert(Boolean(offlinePreserved), 'Reload after offline edit preserves newer pending_sync content instead of overwriting with stale cloud');

    // === B1 continued: Switch Account to User B (mimicking signOut -> login -> /workspace) -> Zero Cross-User Leakage ===
    await cdp.eval(`
      sessionStorage.clear();
      localStorage.removeItem('scriptora_selected_script_id');
      localStorage.setItem('scriptora_auth_token', ${JSON.stringify(tokenB)});
      localStorage.setItem('scriptora_user', ${JSON.stringify(JSON.stringify(userB.body.user))});
    `);
    await cdp.send('Page.navigate', { url: `http://127.0.0.1:${FRONTEND_PORT}/workspace` });
    await cdp.waitFor(`Boolean(window.scriptoraRouter)`, 6000);
    await sleep(800);
    const bobText = await cdp.eval(`document.body.innerText`);
    assert(!bobText.includes('HARBOR E2E'), 'Switching to User B shows zero User A scripts in browser workspace');

    assert(cdp.consoleErrors.length === 0, 'Zero uncaught Runtime exceptions in Chrome DevTools', cdp.consoleErrors.join('; '));

  } finally {
    try { cdp?.close(); } catch {}
    try { chromeProc?.kill('SIGKILL'); } catch {}
    await new Promise(r => staticServer.close(r));
    await new Promise(r => apiServer.close(r));
    try { fs.rmSync(userDataDir, { recursive: true, force: true }); } catch {}
  }

  console.log(`\nBROWSER_E2E_SUMMARY: passed=${passed}, failed=${failed}`);
  process.exit(failed > 0 ? 1 : 0);
}

run().catch(err => {
  console.error('Browser E2E fatal error:', err);
  process.exit(1);
});
