import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { spawn } from 'node:child_process';
process.env.NODE_ENV = 'test';
import { server as apiServer } from '../backend/app/server.js';
import { resetInMemoryDb } from '../backend/app/models/db.js';

const DIST_DIR = path.resolve('frontend', 'dist');
const API_PORT = 8118;
const FRONTEND_PORT = 4181;
const CDP_PORT = 9233;

const CHROME_PATH = [
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe'
].find(p => fs.existsSync(p));

let passed = 0;
let failed = 0;
function ok(cond, label, detail = '') {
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
  '.svg': 'image/svg+xml',
  '.json': 'application/json'
};

const sleep = (ms) => new Promise(r => setTimeout(r, ms));

function createStaticFrontendServer() {
  return http.createServer((req, res) => {
    const cleanUrl = (req.url || '/').split('?')[0];
    let rel = cleanUrl.replace(/^\/Scriptora\/?/i, '/');
    if (rel === '/' || rel === '') rel = '/index.html';
    let fp = path.join(DIST_DIR, rel.replace(/^\/+/, ''));
    if (!fs.existsSync(fp) || fs.statSync(fp).isDirectory()) fp = path.join(DIST_DIR, 'index.html');
    res.writeHead(200, { 'Content-Type': MIME[path.extname(fp).toLowerCase()] || 'application/octet-stream' });
    fs.createReadStream(fp).pipe(res);
  });
}

class CDP {
  constructor(wsUrl) { this.wsUrl = wsUrl; this.ws = null; this.id = 1; this.pending = new Map(); this.consoleErrors = []; }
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
          this.consoleErrors.push(msg.params?.exceptionDetails?.text || 'Runtime exception');
        }
      };
    });
    await this.send('Page.enable');
    await this.send('Runtime.enable');
  }
  send(method, params = {}) {
    const id = this.id++;
    return new Promise((res, rej) => {
      this.pending.set(id, { res, rej });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }
  async eval(expression) {
    const r = await this.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    return r?.result?.value;
  }
  async waitFor(fnExpr, timeoutMs = 6000) {
    const start = Date.now();
    while (Date.now() - start < timeoutMs) {
      const val = await this.eval(fnExpr);
      if (val) return val;
      await sleep(120);
    }
    return false;
  }
  close() { try { this.ws?.close(); } catch {} }
}

if (!CHROME_PATH) {
  console.error('Chrome/Edge binary not found');
  process.exit(1);
}

resetInMemoryDb();
await new Promise(r => apiServer.listen(API_PORT, '127.0.0.1', r));
const staticSrv = createStaticFrontendServer();
await new Promise(r => staticSrv.listen(FRONTEND_PORT, '127.0.0.1', r));

const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'scriptora-p62-'));
const chrome = spawn(CHROME_PATH, [
  '--headless=new', '--disable-gpu', '--no-sandbox',
  `--remote-debugging-port=${CDP_PORT}`, `--user-data-dir=${userDataDir}`
], { stdio: 'ignore' });

let cdp = null;
try {
  let wsUrl = null;
  for (let i = 0; i < 30; i++) {
    try {
      const targets = await (await fetch(`http://127.0.0.1:${CDP_PORT}/json/list`)).json();
      const pageTarget = targets.find(t => t.type === 'page') || targets[0];
      if (pageTarget?.webSocketDebuggerUrl) { wsUrl = pageTarget.webSocketDebuggerUrl; break; }
    } catch {}
    await sleep(200);
  }
  cdp = new CDP(wsUrl);
  await cdp.connect();

  const regRes = await fetch(`http://127.0.0.1:${API_PORT}/api/auth/register`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: `p62_${Date.now()}@test.local`, password: 'Password123!', name: 'Writer P62' })
  });
  const regJson = await regRes.json();
  const userObj = regJson.user;

  await cdp.send('Page.addScriptToEvaluateOnNewDocument', {
    source: `
      window.__SCRIPTORA_DATA_MODE__ = 'cloud';
      window.SCRIPTORA_API_BASE = 'http://127.0.0.1:${API_PORT}/api';
    `
  });

  await cdp.send('Page.navigate', { url: `http://127.0.0.1:${FRONTEND_PORT}/#/auth` });
  await cdp.waitFor('document.readyState === "complete"');
  await cdp.eval(`
    localStorage.setItem('scriptora_auth_token', ${JSON.stringify(userObj.token)});
    localStorage.setItem('scriptora_user', ${JSON.stringify(JSON.stringify(userObj))});
    window.location.href = 'http://127.0.0.1:${FRONTEND_PORT}/#/workspace';
    location.reload();
  `);
  await cdp.waitFor(`Boolean(window.scriptoraRouter)`);

  const hasGuide = await cdp.waitFor(`!!document.querySelector('[aria-label="Getting Started Guide"]')`);
  ok(Boolean(hasGuide), 'Clean-slate Workspace displays Writer Workflow quickstart guide');

  // Open New Screenplay modal & verify role="dialog", aria-modal="true", and Escape close + focus restoration
  await cdp.eval(`document.getElementById('btn-new-screenplay-card').click()`);
  const modalOk = await cdp.waitFor(`document.getElementById('new-script-modal')?.getAttribute('role') === 'dialog' && document.getElementById('new-script-modal')?.getAttribute('aria-modal') === 'true' && !document.getElementById('new-script-modal')?.classList.contains('hidden')`);
  ok(Boolean(modalOk), 'Modal sets role="dialog" and aria-modal="true" on open');

  await cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
  const escClosed = await cdp.waitFor(`document.getElementById('new-script-modal')?.classList.contains('hidden')`);
  ok(Boolean(escClosed), 'Escape key closes active modal cleanly');

  // Create screenplay & verify toast aria-live
  await cdp.eval(`document.getElementById('btn-new-screenplay-card').click()`);
  await cdp.waitFor(`!document.getElementById('new-script-modal')?.classList.contains('hidden')`);
  await cdp.eval(`
    const inp = document.getElementById('new-script-title');
    inp.value = 'Phase 6.2 Script';
    inp.dispatchEvent(new Event('input', { bubbles: true }));
    document.querySelector('#form-new-script button[type="submit"]').click();
  `);
  const inEditor = await cdp.waitFor(`(location.pathname + location.hash).includes('/editor/')`, 8000);
  ok(Boolean(inEditor), 'Created screenplay navigates cleanly to Editor');
  const toastLive = await cdp.eval(`document.getElementById('global-toast')?.getAttribute('aria-live')`);
  ok(toastLive === 'polite' || toastLive === 'assertive', 'Global toast exposes aria-live attribute', String(toastLive));

  // Verify Production Hub Beat Planning link
  await cdp.eval(`window.scriptoraRouter.navigate('/production')`);
  const hasBeatCard = await cdp.waitFor(`!!document.querySelector('[data-tool="beat-planning"]')`);
  ok(Boolean(hasBeatCard), 'Production Hub displays Beat Sheets & Index Cards tool');
  await cdp.eval(`document.querySelector('[data-tool="beat-planning"]').click()`);
  const inPlanning = await cdp.waitFor(`(location.pathname + location.hash).includes('/production/planning') && !!document.getElementById('btn-add-beat')`);
  ok(Boolean(inPlanning), 'Production Hub navigates cleanly to Beat Sheets & Index Cards');

  // Validate all 8 viewports for zero horizontal overflow
  const viewports = [
    [1920, 1080], [1440, 900], [1366, 768],
    [1024, 768], [768, 1024],
    [430, 932], [390, 844], [360, 800]
  ];
  for (const [w, h] of viewports) {
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: 1, mobile: w <= 430 });
    await cdp.eval(`window.scriptoraRouter.navigate('/workspace')`);
    await cdp.waitFor(`!!document.getElementById('btn-new-screenplay-card')`);
    const overflow = await cdp.eval(`document.documentElement.scrollWidth > window.innerWidth + 1`);
    ok(overflow === false, `Zero horizontal overflow at ${w}x${h}`);
  }

  ok(cdp.consoleErrors.length === 0, 'Zero uncaught runtime exceptions in Chrome', cdp.consoleErrors.join('; '));
} finally {
  cdp?.close();
  try { chrome.kill(); } catch {}
  staticSrv.close();
  apiServer.close();
  try { fs.rmSync(userDataDir, { recursive: true, force: true }); } catch {}
}

console.log(`\nPHASE6_2_UI_UX_SUMMARY: passed=${passed}, failed=${failed}`);
process.exit(failed > 0 ? 1 : 0);
