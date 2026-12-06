import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { spawn } from 'node:child_process';
import { PDFDocument, StandardFonts } from '../backend/node_modules/pdf-lib/cjs/index.js';

process.env.NODE_ENV = 'test';
process.env.STRICT_AUTH = 'true';
process.env.JWT_SECRET = 'scriptora-expansion-e2e-secret-2026';
process.env.CORS_ORIGINS = '*';

const { server: apiServer } = await import('../backend/app/server.js');
const { db, resetInMemoryDb } = await import('../backend/app/models/db.js');
const authService = await import('../backend/app/auth/authService.js');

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
          apiServer,
          staticServer,
          apiBaseUrl: `http://127.0.0.1:${apiPort}/api`,
          baseUrl: `http://127.0.0.1:${staticPort}/Scriptora/`
        });
      });
    });
  });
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
  const diag = await cdp.evaluate(`(() => ({ href: location.href, len: document.body.innerHTML.length, text: document.body.innerText.slice(0, 200) }))()`).catch(() => null);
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

async function generateTestScreenplayPdfBase64() {
  const doc = await PDFDocument.create();
  const courier = await doc.embedFont(StandardFonts.Courier);
  const p1 = doc.addPage([612, 792]);
  p1.drawText('THE BEACON', { x: 240, y: 510, size: 16, font: courier });
  p1.drawText('Written by', { x: 265, y: 470, size: 12, font: courier });
  p1.drawText('Nora Lin', { x: 268, y: 450, size: 12, font: courier });
  p1.drawText('nora@beaconfilms.org', { x: 72, y: 110, size: 10, font: courier });

  const p2 = doc.addPage([612, 792]);
  p2.drawText('INT. LIGHTHOUSE GALLERY - NIGHT', { x: 108, y: 700, size: 12, font: courier });
  p2.drawText('Wind rattles the salt-streaked glass panes.', { x: 108, y: 672, size: 12, font: courier });
  p2.drawText('NORA (V.O.)', { x: 250, y: 642, size: 12, font: courier });
  p2.drawText('The lens has not turned in forty years.', { x: 180, y: 625, size: 12, font: courier });
  p2.drawText('CUT TO:', { x: 440, y: 580, size: 12, font: courier });

  const bytes = await doc.save();
  return Buffer.from(bytes).toString('base64');
}

async function runTests() {
  const { staticServer, apiBaseUrl, baseUrl } = await startServers();
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'scriptora-expansion-e2e-'));
  let proc = null;
  let cdp = null;

  try {
    proc = await launchChrome(tempRoot, 9435);
    const tabs = await (await fetch('http://127.0.0.1:9435/json/list')).json();
    const target = tabs.find(t => t.type === 'page') || tabs[0];
    cdp = new CDPClient(target.webSocketDebuggerUrl);
    await cdp.connect();
    await cdp.send('Page.enable');
    await cdp.send('Runtime.enable');
    await cdp.send('Emulation.setDeviceMetricsOverride', {
      width: 1280,
      height: 800,
      deviceScaleFactor: 1,
      mobile: false
    });
    await cdp.send('Page.addScriptToEvaluateOnNewDocument', {
      source: `
        window.SCRIPTORA_API_BASE = ${JSON.stringify(apiBaseUrl)};
        window.confirm = () => true;
        window.prompt = (msg, defVal) => defVal || '';
      `
    });
    await cdp.send('Page.navigate', { url: baseUrl });
    await waitFor(cdp, `document.getElementById('tab-register')`, 15000);

    console.log('1. Registering user in real Chrome UI...');
    await cdp.evaluate(`(() => {
      document.getElementById('tab-register').click();
      document.getElementById('reg-name').value = 'Nora Director';
      document.getElementById('reg-email').value = 'nora.old@scriptora.studio';
      document.getElementById('reg-password').value = 'BeaconPass1!';
      document.getElementById('form-register').dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    })()`);
    await waitFor(cdp, `localStorage.getItem('scriptora_auth_token') && (window.location.pathname.includes('/welcome') || window.location.pathname.includes('/workspace'))`, 12000);
    await cdp.evaluate(`window.scriptoraRouter.navigate('/workspace')`);
    await waitFor(cdp, `window.location.pathname.includes('/workspace') && document.getElementById('btn-import-pdf-card')`, 10000);

    console.log('2. Importing Screenplay PDF via Workspace UI Modal & verifying Editor blocks...');
    const pdfB64 = await generateTestScreenplayPdfBase64();
    await cdp.evaluate(`(() => {
      document.getElementById('btn-import-pdf-card').click();
      const b64 = ${JSON.stringify(pdfB64)};
      const bin = atob(b64);
      const bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
      const file = new File([bytes], 'the_beacon.pdf', { type: 'application/pdf' });
      const dt = new DataTransfer();
      dt.items.add(file);
      const inp = document.getElementById('import-pdf-file-input');
      inp.files = dt.files;
      inp.dispatchEvent(new Event('change', { bubbles: true }));
      document.getElementById('btn-parse-pdf-import').click();
    })()`);

    await waitFor(cdp, `document.getElementById('imp-meta-title')?.value === 'THE BEACON' && !document.getElementById('import-pdf-step-preview')?.classList.contains('hidden')`, 15000);
    const previewAuthor = await cdp.evaluate(`document.getElementById('imp-tp-author')?.value`);
    assert.strictEqual(previewAuthor, 'Nora Lin', 'Title page author extracted in preview UI');

    await cdp.evaluate(`document.getElementById('btn-confirm-pdf-import').click()`);
    await waitFor(cdp, `window.location.href.includes('/editor/') && document.querySelectorAll('.screenplay-block').length >= 4`, 15000);
    const editorHtml = await cdp.evaluate(`document.getElementById('screenplay-pages-container')?.innerText || ''`);
    assert(editorHtml.includes('INT. LIGHTHOUSE GALLERY - NIGHT'), 'Imported scene heading rendered cleanly inside Editor');
    assert(editorHtml.includes('NORA (V.O.)'), 'Imported character cue rendered cleanly inside Editor');
    assert(editorHtml.includes('forty years'), 'Imported dialogue rendered cleanly inside Editor');

    console.log('2b. Verifying manual save & autosave work on newly imported script (no PUT /screenplay/undefined)...');
    const firstImportSave = await cdp.evaluate(`(async () => {
      const putUrls = [];
      const orig = window.fetch.bind(window);
      window.fetch = async (url, opts) => {
        if ((opts?.method || 'GET').toUpperCase() === 'PUT' && String(url).includes('/screenplay/')) {
          putUrls.push(String(url));
        }
        return orig(url, opts);
      };
      try {
        const block = document.querySelector('.screenplay-block');
        block.focus();
        block.innerText = block.innerText + ' [SAVED_CHECK]';
        block.dispatchEvent(new Event('input', { bubbles: true }));
        document.getElementById('editor-save-btn')?.click();
        const deadline = Date.now() + 8000;
        while (Date.now() < deadline) {
          const st = document.getElementById('editor-save-status')?.textContent?.trim();
          if (st === 'Saved' || st === 'Autosaved just now' || st === 'Save failed') {
            return { status: st, putUrls };
          }
          await new Promise(r => setTimeout(r, 150));
        }
        return { status: document.getElementById('editor-save-status')?.textContent?.trim(), putUrls };
      } finally {
        window.fetch = orig;
      }
    })()`);
    assert(
      firstImportSave.status === 'Saved' || firstImportSave.status === 'Autosaved just now',
      `Imported script manual save should succeed, got: ${firstImportSave.status}`
    );
    assert(firstImportSave.putUrls.length >= 1, 'Expected at least one PUT /screenplay/:id request');
    assert(
      firstImportSave.putUrls.every(u => !u.endsWith('/undefined') && !u.endsWith('/null')),
      `PUT URL must not target undefined/null script ID: ${JSON.stringify(firstImportSave.putUrls)}`
    );

    console.log('2c. Verifying exported Screenplay PDF strictly honors 1-inch (72pt) bottom margin & spills cleanly...');
    const pdfMarginCheck = await cdp.evaluate(`(async () => {
      const sheet = document.querySelector('#screenplay-pages-container .screenplay-page-sheet:not(.screenplay-title-page-sheet) .page-blocks-wrapper');
      const templateAction = sheet?.querySelector('.screenplay-block[data-block-type="action"]') || sheet?.querySelector('.screenplay-block');
      const injectedNodes = [];
      if (sheet && templateAction) {
        for (let i = 0; i < 40; i++) {
          const clone = templateAction.cloneNode(true);
          clone.id = 'pdf-margin-test-' + i;
          clone.setAttribute('data-block-type', 'action');
          clone.innerText = 'Dense action line ' + (i + 1) + ' verifying strict bottom margin cutoff at 72 points without clipping.';
          sheet.appendChild(clone);
          injectedNodes.push(clone);
        }
      }
      const capturedBlobs = [];
      const origCreateObjUrl = URL.createObjectURL.bind(URL);
      URL.createObjectURL = (b) => {
        if (b instanceof Blob && b.type === 'application/pdf') capturedBlobs.push(b);
        return origCreateObjUrl(b);
      };
      try {
        (document.getElementById('exportModalBtn') || document.getElementById('menu-btn-export'))?.click();
        document.getElementById('startExportBtn')?.click();
        const deadline = Date.now() + 8000;
        while (Date.now() < deadline && capturedBlobs.length === 0) {
          await new Promise(r => setTimeout(r, 150));
        }
        if (capturedBlobs.length === 0) return { error: 'No PDF blob generated' };
        const pdfText = await capturedBlobs[0].text();
        const tdMatches = Array.from(pdfText.matchAll(/BT \\/F\\d+ \\d+ Tf [\\d.]+ ([\\d.]+) Td/g)).map(m => parseFloat(m[1]));
        const bodyYs = tdMatches.filter(y => y < 790);
        const pageCount = (pdfText.match(/\\/Type \\/Page\\b/g) || []).length;
        return {
          totalCoords: bodyYs.length,
          minY: bodyYs.length ? Math.min(...bodyYs) : null,
          maxY: bodyYs.length ? Math.max(...bodyYs) : null,
          pageCount
        };
      } finally {
        URL.createObjectURL = origCreateObjUrl;
        injectedNodes.forEach(n => n.remove());
      }
    })()`);
    assert(!pdfMarginCheck.error, pdfMarginCheck.error || 'PDF generation failed');
    assert(pdfMarginCheck.totalCoords > 40, `Expected >40 PDF body coordinates, got ${pdfMarginCheck.totalCoords}`);
    assert(pdfMarginCheck.minY >= 72.0, `PDF bottom margin violated: min y=${pdfMarginCheck.minY}pt (< 72.0pt)`);
    assert(pdfMarginCheck.pageCount >= 3, `Expected dense script + title page to spill across >= 3 PDF pages, got ${pdfMarginCheck.pageCount}`);

    console.log('3. Soft-deleting imported script & restoring via Workspace Recycle Bin UI...');
    await cdp.evaluate(`window.scriptoraRouter.navigate('/workspace')`);
    await waitFor(cdp, `document.querySelectorAll('.script-item-row').length === 1`, 10000);
    const wsRbCheck = await cdp.evaluate(`(() => {
      const svg = document.querySelector('#btn-workspace-recycle-bin svg.recycle-bin-icon');
      return { hasSvg: Boolean(svg), hasRed: Boolean(svg?.getAttribute('class')?.includes('text-red-600')) };
    })()`);
    assert.strictEqual(wsRbCheck.hasSvg && wsRbCheck.hasRed, true, 'Workspace Recycle Bin uses exact red bin SVG icon');
    const draftCardCheck = await cdp.evaluate(`(() => {
      const btn = document.getElementById('btn-continue-writing');
      const card = btn?.closest('.bg-white');
      return {
        btnText: btn?.innerText?.trim() || '',
        cardText: card?.innerText || ''
      };
    })()`);
    assert(
      draftCardCheck.btnText.includes('Continue Writing') && !draftCardCheck.btnText.includes('(') && !draftCardCheck.btnText.includes('LIGHTHOUSE'),
      `Continue Writing button should be clean without parenthetical scene/slugline, got: ${draftCardCheck.btnText}`
    );
    assert(
      draftCardCheck.cardText.includes('Scene 1') && !draftCardCheck.cardText.includes('INT. LIGHTHOUSE GALLERY'),
      `Current draft card must show Scene 1 cleanly without slugline prefix, got: ${draftCardCheck.cardText}`
    );
    await cdp.evaluate(`(() => {
      document.querySelector('.script-more-btn').click();
      document.getElementById('menu-opt-delete').click();
    })()`);
    await waitFor(cdp, `document.querySelectorAll('.script-item-row').length === 0`, 10000);

    await cdp.evaluate(`document.getElementById('btn-workspace-recycle-bin').click()`);
    await waitFor(cdp, `document.querySelector('.ws-rb-restore')`, 10000);
    const rbLayoutCheck = await cdp.evaluate(`(() => {
      const modal = document.getElementById('workspace-recycle-bin-modal');
      const card = modal.querySelector('.scriptora-modal-card');
      const footerBtns = Array.from(card.querySelectorAll('#btn-ws-rb-restore-all, #btn-empty-workspace-rb, #btn-done-workspace-rb')).map(b => b.id);
      const row = modal.querySelector('.ws-rb-row');
      const meta = row.querySelector('p');
      const restoreBtn = row.querySelector('.ws-rb-restore');
      const delBtn = row.querySelector('.ws-rb-perm');
      const metaRect = meta.getBoundingClientRect();
      const restoreRect = restoreBtn.getBoundingClientRect();
      const delRect = delBtn.getBoundingClientRect();
      return {
        heading: modal.querySelector('h3')?.textContent?.trim(),
        hasSelectBtn: Boolean(document.getElementById('btn-ws-rb-select-mode')),
        hasNormalToolbar: Boolean(document.getElementById('ws-rb-normal-actions')),
        selectionBarHidden: document.getElementById('ws-rb-selection-bar')?.classList.contains('hidden'),
        footerOrder: footerBtns,
        buttonsBelowMeta: restoreRect.top >= metaRect.bottom - 2 && delRect.top >= metaRect.bottom - 2,
        noOverflow: card.scrollWidth <= card.clientWidth + 1
      };
    })()`);
    assert.strictEqual(rbLayoutCheck.heading, 'Recycle Bin', 'Recycle bin heading must simply read Recycle Bin');
    assert.strictEqual(rbLayoutCheck.hasSelectBtn, false, 'Top Select button must be removed');
    assert.strictEqual(rbLayoutCheck.hasNormalToolbar, false, 'Top Check.../Select toolbar must be removed');
    assert.strictEqual(rbLayoutCheck.selectionBarHidden, true, 'Selection bar starts hidden when nothing is selected');
    assert.deepStrictEqual(rbLayoutCheck.footerOrder, ['btn-ws-rb-restore-all', 'btn-empty-workspace-rb', 'btn-done-workspace-rb'], 'Footer must contain Restore All, Empty Bin, Done in order');
    assert.strictEqual(rbLayoutCheck.buttonsBelowMeta, true, 'Card Restore/Delete buttons must sit in bottom action row below metadata');
    assert.strictEqual(rbLayoutCheck.noOverflow, true, 'Desktop Recycle Bin modal has no horizontal overflow');
    await cdp.evaluate(`document.querySelector('.ws-rb-restore').click()`);
    await waitFor(cdp, `document.querySelectorAll('.script-item-row').length === 1 && document.getElementById('workspace-recycle-bin-modal')?.classList.contains('hidden')`, 10000);

    console.log('3b. Testing PDF import resilience fallback when /scripts/import-pdf/parse returns 400 ERR_MODULE_NOT_FOUND & verifying SCRIPTORA blue modal theme...');
    await cdp.evaluate(`(() => {
      const origFetch = window.fetch.bind(window);
      window.__origFetchForTest = origFetch;
      window.fetch = async (url, opts) => {
        if (String(url).includes('/scripts/import-pdf/parse')) {
          return new Response(JSON.stringify({
            error: "Cannot find package 'pdfjs-dist' imported from /opt/render/project/src/backend/app/services/pdfImportService.js",
            code: 'ERR_MODULE_NOT_FOUND'
          }), {
            status: 400,
            headers: { 'Content-Type': 'application/json' }
          });
        }
        return origFetch(url, opts);
      };
      document.getElementById('btn-import-pdf-card').click();
      const b64 = ${JSON.stringify(pdfB64)};
      const bin = atob(b64);
      const bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
      const file = new File([bytes], 'fallback_beacon.pdf', { type: 'application/pdf' });
      const dt = new DataTransfer();
      dt.items.add(file);
      const inp = document.getElementById('import-pdf-file-input');
      inp.files = dt.files;
      inp.dispatchEvent(new Event('change', { bubbles: true }));
      document.getElementById('btn-parse-pdf-import').click();
    })()`);
    const importTheme = await cdp.evaluate(`(() => {
      const btn = document.getElementById('btn-parse-pdf-import');
      const modal = document.getElementById('import-pdf-modal');
      return {
        hasBlueBtn: Boolean(btn?.className.includes('bg-blue-600')),
        hasIndigoInModal: Boolean(modal?.innerHTML.includes('indigo-'))
      };
    })()`);
    assert.strictEqual(importTheme.hasBlueBtn, true, 'Import PDF primary button uses SCRIPTORA blue');
    assert.strictEqual(importTheme.hasIndigoInModal, false, 'Import PDF modal must not use violet/indigo classes');
    await waitFor(cdp, `document.getElementById('imp-meta-title')?.value === 'THE BEACON' && !document.getElementById('import-pdf-step-preview')?.classList.contains('hidden')`, 15000);
    await cdp.evaluate(`document.getElementById('btn-confirm-pdf-import').click()`);
    await waitFor(cdp, `window.location.href.includes('/editor/') && document.querySelectorAll('.screenplay-block').length >= 4`, 15000);
    await cdp.evaluate(`(() => {
      if (window.__origFetchForTest) window.fetch = window.__origFetchForTest;
    })()`);
    const fallbackSave = await cdp.evaluate(`(async () => {
      const putUrls = [];
      const orig = window.fetch.bind(window);
      window.fetch = async (url, opts) => {
        if ((opts?.method || 'GET').toUpperCase() === 'PUT' && String(url).includes('/screenplay/')) {
          putUrls.push(String(url));
        }
        return orig(url, opts);
      };
      try {
        const block = document.querySelector('.screenplay-block');
        block.focus();
        block.innerText = block.innerText + ' [FALLBACK_SAVED]';
        block.dispatchEvent(new Event('input', { bubbles: true }));
        document.getElementById('editor-save-btn')?.click();
        const deadline = Date.now() + 8000;
        while (Date.now() < deadline) {
          const st = document.getElementById('editor-save-status')?.textContent?.trim();
          if (st === 'Saved' || st === 'Autosaved just now' || st === 'Save failed') {
            return { status: st, putUrls };
          }
          await new Promise(r => setTimeout(r, 150));
        }
        return { status: document.getElementById('editor-save-status')?.textContent?.trim(), putUrls };
      } finally {
        window.fetch = orig;
      }
    })()`);
    assert(
      fallbackSave.status === 'Saved' || fallbackSave.status === 'Autosaved just now',
      `Fallback-imported script manual save should succeed, got: ${fallbackSave.status}`
    );
    assert(
      fallbackSave.putUrls.length >= 1 && fallbackSave.putUrls.every(u => !u.endsWith('/undefined') && !u.endsWith('/null')),
      `Fallback PUT URL must target valid script ID: ${JSON.stringify(fallbackSave.putUrls)}`
    );

    console.log('4. Verifying independent Pre-production & Storyboard Recycle Bins ("Recycle Bin" + red bin icon)...');
    await cdp.evaluate(`window.scriptoraRouter.navigate('/production/breakdown')`);
    await waitFor(cdp, `document.getElementById('btn-breakdown-recycle-bin') && document.getElementById('btn-add-element')`, 10000);
    // Create & Delete a Breakdown element via UI
    await cdp.evaluate(`(() => {
      document.getElementById('btn-add-element').click();
      document.getElementById('elem-name').value = 'Brass Compass';
      document.getElementById('elem-desc').value = 'Engraved ship compass';
      document.getElementById('form-add-element').dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    })()`);
    await waitFor(cdp, `document.body.innerText.includes('Brass Compass')`, 10000);
    await cdp.evaluate(`(() => {
      document.querySelector('.btn-delete-element').click();
    })()`);
    await waitFor(cdp, `document.getElementById('btn-confirm-delete')`, 8000);
    await cdp.evaluate(`document.getElementById('btn-confirm-delete').click()`);
    await waitFor(cdp, `!document.getElementById('breakdown-list')?.innerText.includes('Brass Compass')`, 10000);
    // Restore via Breakdown Recycle Bin UI & confirm title is simply "Recycle Bin"
    await cdp.evaluate(`document.getElementById('btn-breakdown-recycle-bin').click()`);
    await waitFor(cdp, `document.querySelector('#prod-rb-modal-breakdown .prod-rb-restore')`, 8000);
    const breakdownTitle = await cdp.evaluate(`document.querySelector('#prod-rb-modal-breakdown h3')?.textContent?.trim()`);
    assert.strictEqual(breakdownTitle, 'Recycle Bin', 'Breakdown Recycle Bin modal title must read Recycle Bin');
    await cdp.evaluate(`document.querySelector('#prod-rb-modal-breakdown .prod-rb-restore').click()`);
    await waitFor(cdp, `document.getElementById('breakdown-list')?.innerText.includes('Brass Compass')`, 10000);

    // Verify Schedule Recycle Bin button renders & modal title is simply "Recycle Bin"
    await cdp.evaluate(`window.scriptoraRouter.navigate('/production/schedule')`);
    await waitFor(cdp, `document.getElementById('btn-schedule-recycle-bin')`, 10000);
    const scheduleTitle = await cdp.evaluate(`document.querySelector('#prod-rb-modal-schedule h3')?.textContent?.trim()`);
    assert.strictEqual(scheduleTitle, 'Recycle Bin', 'Schedule Recycle Bin modal title must read Recycle Bin');

    // Verify Call Sheets Recycle Bin button renders & modal title is simply "Recycle Bin"
    await cdp.evaluate(`window.scriptoraRouter.navigate('/production/call-sheets')`);
    await waitFor(cdp, `document.getElementById('btn-callsheets-recycle-bin')`, 10000);
    const callSheetsTitle = await cdp.evaluate(`document.querySelector('#prod-rb-modal-call-sheets h3')?.textContent?.trim()`);
    assert.strictEqual(callSheetsTitle, 'Recycle Bin', 'Call Sheets Recycle Bin modal title must read Recycle Bin');

    // Verify Storyboard Studio Recycle Bin button uses exact red bin SVG icon & modal title is simply "Recycle Bin"
    await cdp.evaluate(`window.scriptoraRouter.navigate('/production/storyboard')`);
    await waitFor(cdp, `document.getElementById('btn-storyboard-recycle-bin')`, 10000);
    const sbRecycleCheck = await cdp.evaluate(`(() => {
      const svg = document.querySelector('#btn-storyboard-recycle-bin svg.recycle-bin-icon');
      return {
        hasSvg: Boolean(svg),
        hasRed: Boolean(svg?.getAttribute('class')?.includes('text-red-600')),
        modalTitle: document.querySelector('#recycle-bin-modal h3')?.textContent?.trim()
      };
    })()`);
    assert.strictEqual(sbRecycleCheck.hasSvg, true, 'Storyboard Recycle Bin uses unified bin SVG icon');
    assert.strictEqual(sbRecycleCheck.hasRed, true, 'Storyboard Recycle Bin icon uses red color');
    assert.strictEqual(sbRecycleCheck.modalTitle, 'Recycle Bin', 'Storyboard Recycle Bin modal title must read Recycle Bin');

    console.log('5. Verifying Profile read-only Account Email modal + Change Password + re-login & 375px mobile layout...');
    await cdp.evaluate(`window.scriptoraRouter.navigate('/profile')`);
    await waitFor(cdp, `document.getElementById('trigger-modal-email') && document.getElementById('trigger-modal-password')`, 10000);

    // Confirm Edit Profile modal no longer has #prof-input-email
    const hasEmailInputInEditProfile = await cdp.evaluate(`Boolean(document.getElementById('prof-input-email'))`);
    assert.strictEqual(hasEmailInputInEditProfile, false, 'Edit Profile modal must not have free-text email input');

    // Open Account Email modal & verify read-only UI + removed change-email elements
    await cdp.evaluate(`document.getElementById('trigger-modal-email').click()`);
    await waitFor(cdp, `!document.getElementById('modal-account-email')?.classList.contains('hidden')`, 8000);

    const modalCheck = await cdp.evaluate(`(() => {
      const modal = document.getElementById('modal-account-email');
      return {
        text: modal?.innerText || '',
        currentEmail: document.getElementById('account-email-current-display')?.textContent?.trim() || '',
        hasVerifyGoogleBtn: Boolean(document.getElementById('btn-verify-google-account')),
        hasCloseBtn: Boolean(document.getElementById('btn-close-account-email-modal')),
        hasRemovedChangeModal: Boolean(document.getElementById('modal-change-email')),
        hasNewEmailInput: Boolean(document.getElementById('chg-email-new-input')),
        hasReauthPwInput: Boolean(document.getElementById('chg-email-current-pw')),
        hasSendCodeBtn: Boolean(document.getElementById('btn-chg-email-send-code')),
        hasVerifyIdentityBtn: Boolean(document.getElementById('btn-chg-email-reauth-google')),
        hasInputFields: (modal?.querySelectorAll('input, textarea, select') || []).length
      };
    })()`);
    assert(modalCheck.text.includes('Account Email'), 'Account Email modal title visible');
    assert.strictEqual(modalCheck.currentEmail, 'nora.old@scriptora.studio', 'Displays read-only current email');
    assert(modalCheck.hasVerifyGoogleBtn, 'Verify with Google Account button present');
    assert(modalCheck.hasCloseBtn, 'Close button present');
    assert.strictEqual(modalCheck.hasRemovedChangeModal, false, 'Old Change Canonical Email modal removed');
    assert.strictEqual(modalCheck.hasNewEmailInput, false, 'New Email Address input removed');
    assert.strictEqual(modalCheck.hasReauthPwInput, false, 'Reauthentication password input removed');
    assert.strictEqual(modalCheck.hasSendCodeBtn, false, 'Send Verification Code button removed');
    assert.strictEqual(modalCheck.hasVerifyIdentityBtn, false, 'Verify Identity button removed');
    assert.strictEqual(modalCheck.hasInputFields, 0, 'Account Email modal contains zero editable inputs');

    // Clicking Verify with Google Account without a linked Google identity shows clear unavailable message
    await cdp.evaluate(`document.getElementById('btn-verify-google-account').click()`);
    await waitFor(
      cdp,
      `(document.getElementById('account-email-verify-feedback')?.textContent || '').includes('unavailable')`,
      5000
    );
    const unavailableMsg = await cdp.evaluate(`document.getElementById('account-email-verify-feedback')?.textContent?.trim() || ''`);
    assert(unavailableMsg.includes('no Google account is linked'), `Expected clear unlinked message, got: ${unavailableMsg}`);

    await cdp.evaluate(`document.getElementById('btn-close-account-email-modal').click()`);
    await waitFor(cdp, `document.getElementById('modal-account-email')?.classList.contains('hidden')`, 5000);

    // Change Password via Profile Security modal
    await cdp.evaluate(`(() => {
      document.getElementById('trigger-modal-password').click();
      document.getElementById('pw-input-current').value = 'BeaconPass1!';
      document.getElementById('pw-input-new').value = 'BeaconPass2!';
      document.getElementById('pw-input-confirm').value = 'BeaconPass2!';
      document.getElementById('form-update-pw').dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    })()`);
    await waitFor(cdp, `document.getElementById('modal-security')?.classList.contains('hidden')`, 10000);

    // Mobile 375x812 layout overflow check across Workspace & Profile
    await cdp.send('Emulation.setDeviceMetricsOverride', {
      width: 375,
      height: 812,
      deviceScaleFactor: 2,
      mobile: true
    });
    await cdp.evaluate(`window.scriptoraRouter.navigate('/workspace')`);
    await waitFor(cdp, `document.getElementById('btn-import-pdf-card') && document.getElementById('btn-workspace-recycle-bin')`, 10000);
    const mobileOverflow = await cdp.evaluate(`document.documentElement.scrollWidth - window.innerWidth`);
    assert(mobileOverflow <= 2, `Mobile 375px workspace overflow (${mobileOverflow}px) must be <= 2px`);

    console.log('5b. Verifying 375px mobile Workspace Recycle Bin multi-select, Restore Selected, Deselect All, Cancel, Delete Selected & Empty Bin...');
    await cdp.evaluate(`(async () => {
      const token = localStorage.getItem('scriptora_auth_token');
      const headers = { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + token };
      const titles = [
        'Anbin Mullai Extra Long Screenplay Title Designed To Wrap Naturally Without Horizontal Overflow',
        'Midnight Harbour',
        'Solar Horizon'
      ];
      for (const title of titles) {
        const res = await fetch(${JSON.stringify(apiBaseUrl)} + '/scripts', {
          method: 'POST',
          headers,
          body: JSON.stringify({ title, format: 'Feature', genre: 'Drama' })
        });
        const data = await res.json();
        await fetch(${JSON.stringify(apiBaseUrl)} + '/scripts/' + data.script.id, {
          method: 'DELETE',
          headers
        });
      }
      window.scriptoraRouter.navigate('/workspace', true);
    })()`);
    await waitFor(cdp, `document.getElementById('workspace-rb-badge')?.textContent?.trim() === '3'`, 12000);
    await cdp.evaluate(`document.getElementById('btn-workspace-recycle-bin').click()`);
    await waitFor(cdp, `document.querySelectorAll('#workspace-rb-list .ws-rb-row').length === 3`, 10000);

    const mobileRbGeom = await cdp.evaluate(`(() => {
      const modal = document.getElementById('workspace-recycle-bin-modal');
      const card = modal.querySelector('.scriptora-modal-card');
      const rows = Array.from(modal.querySelectorAll('.ws-rb-row'));
      const firstRow = rows[0];
      const metaRect = firstRow.querySelector('p').getBoundingClientRect();
      const restoreRect = firstRow.querySelector('.ws-rb-restore').getBoundingClientRect();
      const allOverflowFree = card.scrollWidth <= card.clientWidth + 1 && rows.every(r => r.scrollWidth <= r.clientWidth + 1);
      return {
        allOverflowFree,
        rowCount: rows.length,
        buttonsBelowMeta: restoreRect.top >= metaRect.bottom - 2,
        restoreAllBtnRect: document.getElementById('btn-ws-rb-restore-all').getBoundingClientRect(),
        emptyBtnRect: document.getElementById('btn-empty-workspace-rb').getBoundingClientRect(),
        doneBtnRect: document.getElementById('btn-done-workspace-rb').getBoundingClientRect()
      };
    })()`);
    assert.strictEqual(mobileRbGeom.allOverflowFree, true, '375px mobile Recycle Bin modal and rows must have zero horizontal overflow');
    assert.strictEqual(mobileRbGeom.buttonsBelowMeta, true, '375px mobile card actions sit cleanly below full-width metadata');

    // Select 2 items via checkboxes, test Select All -> Deselect All, Cancel, then Restore Selected
    await cdp.evaluate(`(() => {
      const cbs = document.querySelectorAll('#workspace-rb-list .rb-row-checkbox');
      cbs[0].checked = true; cbs[0].dispatchEvent(new Event('change', { bubbles: true }));
      cbs[1].checked = true; cbs[1].dispatchEvent(new Event('change', { bubbles: true }));
    })()`);
    await waitFor(cdp, `!document.getElementById('ws-rb-selection-bar')?.classList.contains('hidden')`, 5000);
    const selBarState = await cdp.evaluate(`(() => {
      const bar = document.getElementById('ws-rb-selection-bar');
      const restoreBtn = document.getElementById('btn-ws-rb-bulk-restore');
      const deleteBtn = document.getElementById('btn-ws-rb-bulk-delete');
      const cancelBtn = document.getElementById('btn-ws-rb-cancel-select');
      const btns = Array.from(bar.querySelectorAll('button')).map(b => b.id);
      return {
        countText: document.getElementById('ws-rb-selected-count')?.textContent?.trim(),
        restoreText: restoreBtn?.innerText?.trim(),
        deleteText: deleteBtn?.innerText?.trim(),
        cancelText: cancelBtn?.innerText?.trim(),
        buttonOrder: btns
      };
    })()`);
    assert.strictEqual(selBarState.countText, '2 selected');
    assert(selBarState.restoreText.includes('Restore Selected (2)'), `Expected Restore Selected (2), got ${selBarState.restoreText}`);
    assert(selBarState.deleteText.includes('Delete Selected (2)'), `Expected Delete Selected (2), got ${selBarState.deleteText}`);
    assert.strictEqual(selBarState.cancelText, 'Cancel');
    assert.deepStrictEqual(selBarState.buttonOrder, ['btn-ws-rb-select-all', 'btn-ws-rb-bulk-restore', 'btn-ws-rb-bulk-delete', 'btn-ws-rb-cancel-select']);

    // Select All -> Deselect All
    await cdp.evaluate(`document.getElementById('btn-ws-rb-select-all').click()`);
    await waitFor(cdp, `document.getElementById('ws-rb-selected-count')?.textContent?.trim() === '3 selected' && document.getElementById('btn-ws-rb-select-all')?.textContent?.trim() === 'Deselect All'`, 5000);
    await cdp.evaluate(`document.getElementById('btn-ws-rb-select-all').click()`);
    await waitFor(cdp, `document.getElementById('ws-rb-selection-bar')?.classList.contains('hidden')`, 5000);

    // Select 1 item & test Cancel exits selection mode cleanly
    await cdp.evaluate(`(() => {
      const cb = document.querySelectorAll('#workspace-rb-list .rb-row-checkbox')[0];
      cb.checked = true; cb.dispatchEvent(new Event('change', { bubbles: true }));
    })()`);
    await waitFor(cdp, `!document.getElementById('ws-rb-selection-bar')?.classList.contains('hidden')`, 5000);
    await cdp.evaluate(`document.getElementById('btn-ws-rb-cancel-select').click()`);
    await waitFor(cdp, `document.getElementById('ws-rb-selection-bar')?.classList.contains('hidden')`, 5000);

    // Select 2 items & click Restore Selected -> 1 unselected item remains in Recycle Bin
    await cdp.evaluate(`(() => {
      const cbs = document.querySelectorAll('#workspace-rb-list .rb-row-checkbox');
      cbs[0].checked = true; cbs[0].dispatchEvent(new Event('change', { bubbles: true }));
      cbs[1].checked = true; cbs[1].dispatchEvent(new Event('change', { bubbles: true }));
      document.getElementById('btn-ws-rb-bulk-restore').click();
    })()`);
    await waitFor(cdp, `document.querySelectorAll('#workspace-rb-list .ws-rb-row').length === 1`, 12000);

    // Test Delete Selected on the remaining item -> Recycle Bin empties cleanly
    await cdp.evaluate(`(() => {
      const cb = document.querySelector('#workspace-rb-list .rb-row-checkbox');
      cb.checked = true; cb.dispatchEvent(new Event('change', { bubbles: true }));
      document.getElementById('btn-ws-rb-bulk-delete').click();
    })()`);
    await waitFor(cdp, `document.querySelectorAll('#workspace-rb-list .ws-rb-row').length === 0 && document.getElementById('workspace-rb-list')?.innerText.includes('Recycle Bin is empty')`, 10000);
    await cdp.evaluate(`document.getElementById('btn-done-workspace-rb').click()`);
    await waitFor(cdp, `document.getElementById('workspace-recycle-bin-modal')?.classList.contains('hidden')`, 5000);

    // Sign out & sign back in with unchanged canonical email + updated password
    await cdp.evaluate(`(() => {
      localStorage.removeItem('scriptora_auth_token');
      localStorage.removeItem('scriptora_refresh_token');
      localStorage.removeItem('scriptora_user');
      window.scriptoraRouter.navigate('/auth');
    })()`);
    await waitFor(cdp, `document.getElementById('signin-email')`, 10000);
    await cdp.evaluate(`(() => {
      document.getElementById('signin-email').value = 'nora.old@scriptora.studio';
      document.getElementById('signin-password').value = 'BeaconPass2!';
      document.getElementById('form-signin').dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    })()`);
    await waitFor(cdp, `localStorage.getItem('scriptora_auth_token') && !window.location.href.includes('/auth')`, 12000);
    await cdp.evaluate(`window.scriptoraRouter.navigate('/workspace')`);
    await waitFor(cdp, `document.body.innerText.includes('THE BEACON')`, 12000);

    console.log('ALL REAL BROWSER DESKTOP + MOBILE EXPANSION E2E TESTS PASSED!');
  } finally {
    try { cdp?.close(); } catch {}
    try { proc?.kill(); } catch {}
    try { apiServer.close(); } catch {}
    try { staticServer.close(); } catch {}
    try { fs.rmSync(tempRoot, { recursive: true, force: true }); } catch {}
  }
}

runTests().catch(err => {
  console.error('EXPANSION E2E BROWSER TEST FAILED:', err);
  process.exit(1);
});
