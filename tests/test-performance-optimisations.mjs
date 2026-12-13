import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { spawn } from 'node:child_process';
process.env.NODE_ENV = 'test';
import { server as apiServer } from '../backend/app/server.js';
import { resetInMemoryDb } from '../backend/app/models/db.js';

const DIST_DIR = path.resolve('frontend', 'dist');
const API_PORT = 8124;
const FRONTEND_PORT = 4187;
const CDP_PORT = 9239;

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
    let filePath = path.join(DIST_DIR, rel.replace(/^\/+/, ''));
    if (!fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
      filePath = path.join(DIST_DIR, 'index.html');
    }
    res.writeHead(200, { 'Content-Type': MIME[path.extname(filePath).toLowerCase()] || 'application/octet-stream' });
    fs.createReadStream(filePath).pipe(res);
  });
}

class CDP {
  constructor(wsUrl) {
    this.ws = new WebSocket(wsUrl);
    this.id = 0;
    this.pending = new Map();
    this.events = [];
  }
  async connect() {
    await new Promise((res, rej) => {
      this.ws.addEventListener('open', res, { once: true });
      this.ws.addEventListener('error', rej, { once: true });
    });
    this.ws.addEventListener('message', (ev) => {
      const msg = JSON.parse(ev.data);
      if (msg.id && this.pending.has(msg.id)) {
        const { res, rej } = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        if (msg.error) rej(new Error(msg.error.message));
        else res(msg.result);
      } else if (msg.method) {
        this.events.push(msg);
      }
    });
    await this.send('Runtime.enable');
    await this.send('Page.enable');
    await this.send('Network.enable');
    await this.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
  }
  send(method, params = {}) {
    const id = ++this.id;
    this.ws.send(JSON.stringify({ id, method, params }));
    return new Promise((res, rej) => this.pending.set(id, { res, rej }));
  }
  async eval(expression) {
    const out = await this.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (out.exceptionDetails) {
      throw new Error(out.exceptionDetails.exception?.description || out.exceptionDetails.text || 'Eval exception');
    }
    return out.result?.value;
  }
  async waitFor(fnExpr, timeout = 12000) {
    const start = Date.now();
    while (Date.now() - start < timeout) {
      if (await this.eval(fnExpr)) return true;
      await sleep(100);
    }
    throw new Error(`Timeout waiting for: ${fnExpr}`);
  }
  close() { try { this.ws.close(); } catch {} }
}

resetInMemoryDb();
await new Promise(r => apiServer.listen(API_PORT, '127.0.0.1', r));
const staticSrv = createStaticFrontendServer();
await new Promise(r => staticSrv.listen(FRONTEND_PORT, '127.0.0.1', r));

// 1. Verify code-split chunks in dist/assets
const assetFiles = fs.readdirSync(path.join(DIST_DIR, 'assets')).filter(f => f.endsWith('.js'));
const mainEntry = assetFiles.find(f => f.startsWith('index-') && !f.includes('esm'));
const mainSizeKb = mainEntry ? (fs.statSync(path.join(DIST_DIR, 'assets', mainEntry)).size / 1024) : 0;
ok(assetFiles.length >= 10 && mainSizeKb > 0 && mainSizeKb < 600,
  'JS code splitting splits monolithic 1,420 kB bundle into lazy route chunks',
  `chunks=${assetFiles.length}, mainEntry=${mainEntry} (${mainSizeKb.toFixed(1)} kB)`);

// 2. Verify backend Brotli/Gzip compression + Server-Timing
const regRes = await fetch(`http://127.0.0.1:${API_PORT}/api/auth/register`, {
  method: 'POST', headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ email: `perf_${Date.now()}@test.local`, password: 'Password123!', name: 'Perf Tester' })
});
const userObj = (await regRes.json()).user;
for (let i = 1; i <= 10; i++) {
  await fetch(`http://127.0.0.1:${API_PORT}/api/scripts`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${userObj.token}` },
    body: JSON.stringify({ title: `Perf Script ${i} - Extended Metadata Payload`, format: 'Feature', genre: 'Drama' })
  });
}

// Raw HTTP request to inspect raw Content-Encoding header cleanly
const compCheck = await new Promise((resolve) => {
  const req = http.request({
    hostname: '127.0.0.1',
    port: API_PORT,
    path: '/api/scripts',
    method: 'GET',
    headers: {
      Authorization: `Bearer ${userObj.token}`,
      'Accept-Encoding': 'br, gzip'
    }
  }, (res) => {
    let bytes = 0;
    res.on('data', c => { bytes += c.length; });
    res.on('end', () => resolve({
      status: res.statusCode,
      encoding: res.headers['content-encoding'] || null,
      serverTiming: res.headers['server-timing'] || null,
      bytes
    }));
  });
  req.end();
});
ok((compCheck.encoding === 'br' || compCheck.encoding === 'gzip') && Boolean(compCheck.serverTiming),
  'Backend compresses large JSON responses and emits Server-Timing', JSON.stringify(compCheck));

// 3. Constrained device (4x CPU throttle) & Slow 3G simulation in Chrome
const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'scriptora-perf-'));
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
  `);

  // Enable 4x CPU slowdown + Slow 3G network emulation
  await cdp.send('Emulation.setCPUThrottlingRate', { rate: 4 });
  await cdp.send('Network.emulateNetworkConditions', {
    offline: false,
    latency: 250,
    downloadThroughput: (400 * 1024) / 8,
    uploadThroughput: (400 * 1024) / 8
  });

  const t0 = Date.now();
  await cdp.send('Page.navigate', { url: `http://127.0.0.1:${FRONTEND_PORT}/Scriptora/workspace` });
  await cdp.waitFor(`document.readyState === "complete" && Boolean(document.getElementById('screenplays-library-list'))`, 20000);
  const slowLoadMs = Date.now() - t0;

  // Verify duplicate GET /api/scripts calls are deduplicated
  const reqCount = cdp.events.filter(e =>
    e.method === 'Network.requestWillBeSent' &&
    e.params?.request?.url?.includes('/api/scripts') &&
    e.params?.request?.method === 'GET'
  ).length;
  ok(reqCount <= 2, 'Workspace boot avoids excessive duplicate GET /api/scripts calls', `count=${reqCount}, slow3G_4xCPU_ms=${slowLoadMs}`);

  // Navigate to lazy-loaded Production Hub on constrained device
  await cdp.eval(`window.scriptoraRouter.navigate('/production');`);
  await cdp.waitFor(`Boolean(document.querySelector('[data-tool="beat-planning"]'))`, 15000);
  ok(true, 'Lazy-loaded Production route renders cleanly under 4x CPU + Slow 3G emulation');

  const runtimeErrors = cdp.events.filter(e => e.method === 'Runtime.exceptionThrown');
  ok(runtimeErrors.length === 0, 'Zero uncaught runtime exceptions under constrained network/CPU');
} finally {
  if (cdp) cdp.close();
  try { chrome.kill(); } catch {}
  try { fs.rmSync(userDataDir, { recursive: true, force: true }); } catch {}
  staticSrv.close();
  apiServer.close();
}

console.log(`\nPERF_OPTIMISATION_SUMMARY: passed=${passed}, failed=${failed}`);
process.exit(failed > 0 ? 1 : 0);
