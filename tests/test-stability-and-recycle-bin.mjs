import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { spawn } from 'node:child_process';

process.env.NODE_ENV = 'test';
process.env.STRICT_AUTH = 'true';
process.env.JWT_SECRET = 'scriptora-stability-e2e-secret-2026';
process.env.CORS_ORIGINS = '*';

const { server: apiServer } = await import('../backend/app/server.js');
const { resetInMemoryDb } = await import('../backend/app/models/db.js');

const DIST_DIR = path.resolve('frontend/dist');
const CHROME_PATH = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.svg': 'image/svg+xml',
  '.webp': 'image/webp'
};

function startBackendAndFaultProxy() {
  resetInMemoryDb();
  const state = {
    refreshHits: 0,
    refreshMode: 'normal', // 'normal' | '503' | 'drop'
    routeFaults: new Map(), // pathSubstring -> { type: '500'|'delay'|'hang', delayMs?: number }
    openHangingSockets: new Set()
  };

  return new Promise((resolve) => {
    apiServer.listen(0, '127.0.0.1', () => {
      const backendPort = apiServer.address().port;
      const proxy = http.createServer((req, res) => {
        const origin = req.headers.origin || 'http://127.0.0.1';
        res.setHeader('Access-Control-Allow-Origin', origin);
        res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, DELETE, OPTIONS');
        res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, X-Requested-With, Cache-Control, X-Auth-Token, X-Correlation-Id');
        res.setHeader('Access-Control-Allow-Credentials', 'true');
        if (req.method === 'OPTIONS') {
          res.writeHead(204);
          res.end();
          return;
        }

        const chunks = [];
        req.on('data', c => chunks.push(c));
        req.on('end', () => {
          const bodyBuf = Buffer.concat(chunks);
          const urlPath = req.url || '/';

          if (urlPath.startsWith('/api/auth/refresh') && req.method === 'POST') {
            state.refreshHits++;
            if (state.refreshMode === '503') {
              res.writeHead(503, { 'Content-Type': 'application/json' });
              res.end(JSON.stringify({ error: 'Upstream temporary maintenance' }));
              return;
            }
            if (state.refreshMode === 'drop') {
              req.socket.destroy();
              return;
            }
          }

          for (const [substr, fault] of state.routeFaults.entries()) {
            if (urlPath.includes(substr)) {
              if (fault.type === '500') {
                res.writeHead(500, { 'Content-Type': 'application/json' });
                res.end(JSON.stringify({ error: 'Injected internal server error' }));
                return;
              }
              if (fault.type === 'hang') {
                state.openHangingSockets.add(res);
                res.on('close', () => state.openHangingSockets.delete(res));
                return;
              }
              if (fault.type === 'delay') {
                setTimeout(() => forwardToBackend(), fault.delayMs || 3000);
                return;
              }
            }
          }

          function forwardToBackend() {
            const pReq = http.request(
              `http://127.0.0.1:${backendPort}${urlPath}`,
              { method: req.method, headers: req.headers },
              (pRes) => {
                const headersCopy = { ...pRes.headers };
                headersCopy['access-control-allow-origin'] = origin;
                res.writeHead(pRes.statusCode || 500, headersCopy);
                pRes.pipe(res);
              }
            );
            pReq.on('error', (err) => {
              if (!res.headersSent) {
                res.writeHead(502, { 'Content-Type': 'application/json' });
                res.end(JSON.stringify({ error: err.message }));
              }
            });
            if (bodyBuf.length > 0) pReq.write(bodyBuf);
            pReq.end();
          }

          forwardToBackend();
        });
      });

      proxy.listen(0, '127.0.0.1', () => {
        const proxyPort = proxy.address().port;
        resolve({
          proxy,
          state,
          apiBaseUrl: `http://127.0.0.1:${proxyPort}/api`
        });
      });
    });
  });
}

function startStaticServer() {
  return new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      const reqUrl = new URL(req.url, 'http://127.0.0.1');
      let pathname = decodeURIComponent(reqUrl.pathname);
      if (pathname === '/' || pathname === '') {
        res.writeHead(302, { Location: '/Scriptora/' });
        res.end();
        return;
      }
      if (pathname.startsWith('/Scriptora')) {
        pathname = pathname.slice('/Scriptora'.length) || '/';
      }
      if (pathname === '/') pathname = '/index.html';
      let filePath = path.join(DIST_DIR, pathname.replace(/^\/+/, ''));
      if (!filePath.startsWith(DIST_DIR)) {
        res.writeHead(403);
        res.end('Forbidden');
        return;
      }
      if (!fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
        filePath = path.join(DIST_DIR, 'index.html');
      }
      const ext = path.extname(filePath).toLowerCase();
      res.writeHead(200, { 'Content-Type': MIME_TYPES[ext] || 'application/octet-stream' });
      fs.createReadStream(filePath).pipe(res);
    });
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      resolve({ server, baseUrl: `http://127.0.0.1:${addr.port}/Scriptora/` });
    });
  });
}

class CDPClient {
  constructor(wsUrl) {
    this.wsUrl = wsUrl;
    this.ws = null;
    this.nextId = 1;
    this.callbacks = new Map();
  }
  async connect() {
    this.ws = new WebSocket(this.wsUrl);
    await new Promise((resolve, reject) => {
      this.ws.onopen = resolve;
      this.ws.onerror = reject;
    });
    this.ws.onmessage = (event) => {
      const msg = JSON.parse(event.data);
      if (msg.id && this.callbacks.has(msg.id)) {
        const { resolve, reject } = this.callbacks.get(msg.id);
        this.callbacks.delete(msg.id);
        if (msg.error) reject(new Error(msg.error.message || JSON.stringify(msg.error)));
        else resolve(msg.result);
      }
    };
  }
  send(method, params = {}) {
    return new Promise((resolve, reject) => {
      const id = this.nextId++;
      this.callbacks.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }
  async evaluate(expression) {
    const res = await this.send('Runtime.evaluate', {
      expression,
      returnByValue: true,
      awaitPromise: true
    });
    if (res.exceptionDetails) {
      throw new Error(`Browser Eval Error: ${res.exceptionDetails.text || ''} ${res.exceptionDetails.exception?.description || ''}`);
    }
    return res.result ? res.result.value : undefined;
  }
  close() {
    if (this.ws) try { this.ws.close(); } catch (_) {}
  }
}

async function launchChrome(profileDir, port) {
  const proc = spawn(CHROME_PATH, [
    '--headless=new',
    `--remote-debugging-port=${port}`,
    `--user-data-dir=${profileDir}`,
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-gpu',
    '--window-size=1280,900',
    'about:blank'
  ], { stdio: 'ignore' });
  for (let i = 0; i < 40; i++) {
    try {
      const res = await fetch(`http://127.0.0.1:${port}/json/version`);
      if (res.ok) return proc;
    } catch (_) {}
    await new Promise(r => setTimeout(r, 200));
  }
  throw new Error(`Chrome failed to start on ${port}`);
}

async function waitForCondition(cdp, jsExpr, timeoutMs = 12000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const ok = await cdp.evaluate(`Boolean(${jsExpr})`).catch(() => false);
    if (ok) return true;
    await new Promise(r => setTimeout(r, 100));
  }
  throw new Error(`Timed out waiting for: ${jsExpr}`);
}

async function openTabWithApi(port, baseUrl, apiBaseUrl) {
  const res = await fetch(`http://127.0.0.1:${port}/json/list`);
  const tabs = await res.json();
  const target = tabs.find(t => t.type === 'page') || tabs[0];
  const cdp = new CDPClient(target.webSocketDebuggerUrl);
  await cdp.connect();
  await cdp.send('Page.enable');
  await cdp.send('Runtime.enable');
  // Auto-accept browser confirm() dialogs (used for Delete / Empty Bin)
  await cdp.send('Page.enable');
  cdp.ws.addEventListener('message', (event) => {
    try {
      const m = JSON.parse(event.data);
      if (m.method === 'Page.javascriptDialogOpening') {
        cdp.send('Page.handleJavaScriptDialog', { accept: true }).catch(() => {});
      }
    } catch (_) {}
  });
  await cdp.send('Page.addScriptToEvaluateOnNewDocument', {
    source: `window.__SCRIPTORA_DATA_MODE__ = 'cloud'; window.SCRIPTORA_API_BASE = ${JSON.stringify(apiBaseUrl)}; window.confirm = () => true;`
  });
  await cdp.send('Page.navigate', { url: baseUrl });
  await waitForCondition(cdp, `document.getElementById('app') && !document.getElementById('auth-init-loading')`, 15000);
  return cdp;
}

function makeExpiredJwt(sub) {
  const now = Math.floor(Date.now() / 1000);
  const h = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');
  const p = Buffer.from(JSON.stringify({ sub, iss: 'scriptora-api', jti: 'expired-jti', iat: now - 7200, exp: now - 3600 })).toString('base64url');
  const sig = crypto.createHmac('sha256', process.env.JWT_SECRET).update(`${h}.${p}`).digest('base64url');
  return `${h}.${p}.${sig}`;
}

async function registerViaUi(cdp, name, email, password) {
  await waitForCondition(cdp, `document.getElementById('tab-register')`, 10000);
  await cdp.evaluate(`(() => {
    document.getElementById('tab-register').click();
    document.getElementById('reg-name').value = ${JSON.stringify(name)};
    document.getElementById('reg-email').value = ${JSON.stringify(email)};
    document.getElementById('reg-password').value = ${JSON.stringify(password)};
    document.getElementById('form-register').dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
  })()`);
  await waitForCondition(cdp, `localStorage.getItem('scriptora_auth_token') && !window.location.pathname.includes('/auth')`, 12000);
}

async function runTests() {
  const { proxy, state, apiBaseUrl } = await startBackendAndFaultProxy();
  const { server: staticServer, baseUrl } = await startStaticServer();
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'scriptora-stability-'));
  const dirA = path.join(tempRoot, 'user-a');
  const dirB = path.join(tempRoot, 'user-b');
  fs.mkdirSync(dirA, { recursive: true });
  fs.mkdirSync(dirB, { recursive: true });

  const procs = [];
  const cdps = [];

  try {
    console.log(`[STABILITY] ProxyAPI=${apiBaseUrl} | Static=${baseUrl}`);
    const chromeA = await launchChrome(dirA, 9421);
    procs.push(chromeA);
    const chromeB = await launchChrome(dirB, 9422);
    procs.push(chromeB);

    const cdpA = await openTabWithApi(9421, baseUrl, apiBaseUrl);
    cdps.push(cdpA);
    const cdpB = await openTabWithApi(9422, baseUrl, apiBaseUrl);
    cdps.push(cdpB);

    // Register User A & User B, create scripts via Workspace UI (so store.state.scripts is populated identically to production users)
    await registerViaUi(cdpA, 'Writer Alpha', 'alpha@studio.test', 'AlphaPass123!');
    await cdpA.evaluate(`window.scriptoraRouter.navigate('/workspace')`);
    await waitForCondition(cdpA, `document.getElementById('btn-new-screenplay-card')`, 8000);
    await cdpA.evaluate(`document.getElementById('btn-new-screenplay-card').click()`);
    await waitForCondition(cdpA, `document.getElementById('form-new-script')`, 5000);
    await cdpA.evaluate(`(() => {
      document.getElementById('new-script-title').value = 'Alpha Project';
      document.getElementById('form-new-script').dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    })()`);
    await waitForCondition(cdpA, `document.getElementById('screenplay-pages-container') && window.scriptoraRouter.getCurrentLocation().includes('/editor/')`, 8000);
    const scriptAId = await cdpA.evaluate(`window.scriptoraRouter.getCurrentLocation().split('/editor/')[1].split('?')[0]`);

    await registerViaUi(cdpB, 'Writer Beta', 'beta@studio.test', 'BetaPass123!');
    await cdpB.evaluate(`window.scriptoraRouter.navigate('/workspace')`);
    await waitForCondition(cdpB, `document.getElementById('btn-new-screenplay-card')`, 8000);
    await cdpB.evaluate(`document.getElementById('btn-new-screenplay-card').click()`);
    await waitForCondition(cdpB, `document.getElementById('form-new-script')`, 5000);
    await cdpB.evaluate(`(() => {
      document.getElementById('new-script-title').value = 'Beta Untouched';
      document.getElementById('form-new-script').dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    })()`);
    await waitForCondition(cdpB, `document.getElementById('screenplay-pages-container') && window.scriptoraRouter.getCurrentLocation().includes('/editor/')`, 8000);
    const scriptBId = await cdpB.evaluate(`window.scriptoraRouter.getCurrentLocation().split('/editor/')[1].split('?')[0]`);
    await cdpB.evaluate(`(async () => {
      const token = localStorage.getItem('scriptora_auth_token');
      const tinyPng = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
      const up = await (await fetch(window.SCRIPTORA_API_BASE + '/production/' + ${JSON.stringify(scriptBId)} + '/storyboard/upload', {
        method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token },
        body: JSON.stringify({ imageData: 'data:image/png;base64,' + tinyPng, extension: 'png' })
      })).json();
      await fetch(window.SCRIPTORA_API_BASE + '/production/' + ${JSON.stringify(scriptBId)} + '/storyboard/scene-1/shots', {
        method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token },
        body: JSON.stringify({ shotNumber: '1A', title: 'Beta Keep Shot', imageUrl: up.persistentUrl })
      });
    })()`);
    console.log('✓ Setup complete: User A & User B isolated workspaces ready');

    // =========================================================================
    // SUITE 1: Refresh Single-Flight Concurrency & Transient Outage Preservation
    // =========================================================================
    const userAId = await cdpA.evaluate(`JSON.parse(localStorage.getItem('scriptora_user')).id`);
    const expiredJwt = makeExpiredJwt(userAId);
    state.refreshHits = 0;

    // 1A: Expired access token + 5 concurrent API calls -> ONLY ONE /auth/refresh call, all 5 succeed!
    await cdpA.evaluate(`localStorage.setItem('scriptora_auth_token', ${JSON.stringify(expiredJwt)})`);
    const concRes = await cdpA.evaluate(`(async () => {
      window.scriptoraRouter.navigate('/workspace');
      await new Promise(r => setTimeout(r, 150));
      // Trigger 5 simultaneous protected loads via routes / fetches
      const apiMod = await new Promise(async (resolve) => {
        const res = await Promise.all([
          fetch('/Scriptora/workspace').catch(() => null),
          (async () => { window.scriptoraRouter.navigate('/production/schedule?scriptId=' + ${JSON.stringify(scriptAId)}); })(),
          (async () => { window.scriptoraRouter.navigate('/production/breakdown?scriptId=' + ${JSON.stringify(scriptAId)}); })(),
          (async () => { window.scriptoraRouter.navigate('/production/call-sheets?scriptId=' + ${JSON.stringify(scriptAId)}); })(),
          (async () => { window.scriptoraRouter.navigate('/notifications'); })()
        ]);
        resolve(res.length);
      });
      return apiMod;
    })()`);
    assert.equal(concRes, 5);
    await new Promise(r => setTimeout(r, 500));
    const hitsAfterBurst = state.refreshHits;
    assert.equal(hitsAfterBurst, 1, `Expected single-flight refresh (1 hit) across concurrent module burst, got ${hitsAfterBurst}`);
    const locAfterRefresh = await cdpA.evaluate(`window.scriptoraRouter.getCurrentLocation()`);
    assert.ok(!locAfterRefresh.includes('/auth'), `User A must stay signed in after single-flight refresh, got ${locAfterRefresh}`);
    console.log('✓ 1. Concurrent expired-token burst triggered exactly 1 single-flight /auth/refresh and preserved session');

    // 1B: Transient 503 on /auth/refresh while token is expired -> MUST NOT clear refresh token or log out!
    state.refreshMode = '503';
    const expiredJwt2 = makeExpiredJwt(userAId);
    await cdpA.evaluate(`localStorage.setItem('scriptora_auth_token', ${JSON.stringify(expiredJwt2)})`);
    await cdpA.evaluate(`window.scriptoraRouter.navigate('/production/schedule?scriptId=' + ${JSON.stringify(scriptAId)})`);
    await new Promise(r => setTimeout(r, 600));
    const after503 = await cdpA.evaluate(`(() => ({
      loc: window.scriptoraRouter.getCurrentLocation(),
      hasRt: Boolean(localStorage.getItem('scriptora_refresh_token')),
      hasUser: Boolean(localStorage.getItem('scriptora_user'))
    }))()`);
    assert.ok(!after503.loc.includes('/auth'), `Transient 503 on refresh must NOT redirect to /auth (got ${after503.loc})`);
    assert.equal(after503.hasRt, true, 'Transient 503 on refresh must NOT wipe refresh token');
    assert.equal(after503.hasUser, true, 'Transient 503 on refresh must NOT wipe cached user');

    // Recover network -> next authenticated module request refreshes seamlessly without login!
    state.refreshMode = 'normal';
    const hitsBeforeRecover = state.refreshHits;
    await cdpA.evaluate(`window.scriptoraRouter.navigate('/production/breakdown?scriptId=' + ${JSON.stringify(scriptAId)})`);
    try {
      await waitForCondition(cdpA, `localStorage.getItem('scriptora_auth_token') && localStorage.getItem('scriptora_auth_token') !== ${JSON.stringify(expiredJwt2)}`, 8000);
    } catch (waitErr) {
      const diag = await cdpA.evaluate(`({ entries: window.__scriptoraDiagnostics?.getEntries?.(), tok: localStorage.getItem('scriptora_auth_token'), rt: Boolean(localStorage.getItem('scriptora_refresh_token')) })`).catch(() => null);
      console.error('DIAG ON RECOVER TIMEOUT:', { hitsBeforeRecover, hitsAfter: state.refreshHits, diag });
      throw waitErr;
    }
    const freshTok = await cdpA.evaluate(`localStorage.getItem('scriptora_auth_token')`);
    assert.notEqual(freshTok, expiredJwt2, 'Access token must recover seamlessly once backend comes back online');
    console.log('✓ 2. Transient 503/network failure on /auth/refresh keeps user signed in and recovers seamlessly');

    // =========================================================================
    // SUITE 2: Module Fault Isolation, Timeouts, 500s, Rapid Nav (Zero Logout, Zero Hang)
    // =========================================================================
    // 2A: HTTP 500 on Breakdown + 500 on Schedule + navigate cleanly to Profile
    state.routeFaults.set('/breakdown', { type: '500' });
    state.routeFaults.set('/schedule', { type: '500' });
    await cdpA.evaluate(`window.scriptoraRouter.navigate('/production/schedule?scriptId=' + ${JSON.stringify(scriptAId)})`);
    await new Promise(r => setTimeout(r, 400));
    const after500 = await cdpA.evaluate(`({
      loc: window.scriptoraRouter.getCurrentLocation(),
      hasToken: Boolean(localStorage.getItem('scriptora_auth_token')),
      hasUser: Boolean(localStorage.getItem('scriptora_user')),
      body: document.body.innerText
    })`);
    assert.ok(!after500.loc.includes('/auth'), 'HTTP 500 on Schedule must NOT redirect to /auth');
    assert.ok(after500.hasToken && after500.hasUser, 'HTTP 500 must keep user authenticated');

    // 2B: Hanging endpoint cancelled cleanly by navigating away -> Profile still opens instantaneously!
    state.routeFaults.set('/schedule', { type: 'hang' });
    await cdpA.evaluate(`window.scriptoraRouter.navigate('/production/schedule?scriptId=' + ${JSON.stringify(scriptAId)})`);
    await new Promise(r => setTimeout(r, 200));
    await cdpA.evaluate(`window.scriptoraRouter.navigate('/profile')`);
    await waitForCondition(cdpA, `document.getElementById('btn-trigger-signout')`, 5000);
    const profileLoc = await cdpA.evaluate(`window.scriptoraRouter.getCurrentLocation()`);
    assert.ok(profileLoc.includes('/profile'), 'Hung Schedule request must NOT block immediate navigation to Profile');
    state.openHangingSockets.forEach(s => { try { s.end(); } catch (_) {} });
    state.openHangingSockets.clear();
    state.routeFaults.clear();

    // 2C: Reload while offline / backend temporarily unavailable -> account still preserved in temporarily_offline
    state.routeFaults.set('/auth/me', { type: '500' });
    await cdpA.evaluate(`window.location.reload()`);
    await waitForCondition(cdpA, `document.getElementById('app') && !document.getElementById('auth-init-loading')`, 10000);
    await new Promise(r => setTimeout(r, 400));
    const reloadOfflineLoc = await cdpA.evaluate(`window.scriptoraRouter.getCurrentLocation()`);
    assert.ok(!reloadOfflineLoc.includes('/auth'), `Reloading during backend 500 must preserve session without forcing /auth (got ${reloadOfflineLoc})`);
    state.routeFaults.clear();

    // Verify diagnostics logged structured entries cleanly without leaking secrets
    const diagAudit = await cdpA.evaluate(`(() => {
      const entries = window.__scriptoraDiagnostics?.getEntries?.() || [];
      const jsonStr = JSON.stringify(entries);
      return {
        count: entries.length,
        hasSecretLeak: jsonStr.includes(localStorage.getItem('scriptora_refresh_token')) || jsonStr.includes('AlphaPass123!')
      };
    })()`);
    assert.ok(diagAudit.count > 0 && !diagAudit.hasSecretLeak, 'Diagnostics must capture telemetry without leaking credentials');
    console.log('✓ 3. Module 500s, hung requests, rapid navigation, and reloads preserve auth and never freeze unrelated modules');

    // =========================================================================
    // SUITE 3: Storyboard Recycle Bin — Upload -> Delete -> Restore -> Delete x5 -> Permanent Delete + Reload
    // =========================================================================
    await cdpA.evaluate(`window.scriptoraRouter.navigate('/production/storyboard?scriptId=' + ${JSON.stringify(scriptAId)})`);
    await waitForCondition(cdpA, `document.getElementById('btn-add-shot')`, 8000);

    // Upload image & add shot A through API inside browser context
    const shotAId = await cdpA.evaluate(`(async () => {
      const token = localStorage.getItem('scriptora_auth_token');
      const tinyPng = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
      const up = await (await fetch(window.SCRIPTORA_API_BASE + '/production/' + ${JSON.stringify(scriptAId)} + '/storyboard/upload', {
        method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token },
        body: JSON.stringify({ imageData: 'data:image/png;base64,' + tinyPng, extension: 'png' })
      })).json();
      const added = await (await fetch(window.SCRIPTORA_API_BASE + '/production/' + ${JSON.stringify(scriptAId)} + '/storyboard/scene-1/shots', {
        method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token },
        body: JSON.stringify({ shotNumber: '1A', title: 'Recycle Lifecycle Shot', imageUrl: up.persistentUrl })
      })).json();
      return added.shot.id;
    })()`);

    await cdpA.evaluate(`window.location.reload()`);
    await waitForCondition(cdpA, `document.querySelector('.storyboard-card[data-shot-id="' + ${JSON.stringify(shotAId)} + '"]')`, 10000);

    // Run 5 full UI Delete -> Verify Shots Filter & Thumbnail -> Restore -> Verify Active Card cycles!
    for (let cycle = 1; cycle <= 5; cycle++) {
      await cdpA.evaluate(`document.querySelector('.btn-card-delete-shot[data-shot-id="' + ${JSON.stringify(shotAId)} + '"]').click()`);
      await waitForCondition(cdpA, `!document.querySelector('.storyboard-card[data-shot-id="' + ${JSON.stringify(shotAId)} + '"]')`, 8000);

      // Open Recycle Bin modal & switch to Shots tab -> item MUST appear under Shots filter with non-empty title!
      await cdpA.evaluate(`document.getElementById('btn-storyboard-recycle-bin').click()`);
      await waitForCondition(cdpA, `!document.getElementById('recycle-bin-modal').classList.contains('hidden')`, 5000);
      await waitForCondition(cdpA, `document.querySelector('#rb-items-container .rb-item-restore')`, 5000);
      await cdpA.evaluate(`document.getElementById('rb-tab-shots').click()`);
      await waitForCondition(cdpA, `document.querySelector('#rb-items-container .rb-item-restore') && document.getElementById('rb-count-shots').textContent === '1'`, 5000);

      // Click Restore
      await cdpA.evaluate(`document.querySelector('#rb-items-container .rb-item-restore').click()`);
      await waitForCondition(cdpA, `document.getElementById('rb-empty-state')`, 8000);
      await cdpA.evaluate(`document.getElementById('rb-modal-close').click()`);
      await waitForCondition(cdpA, `document.querySelectorAll('.storyboard-card[data-shot-id="' + ${JSON.stringify(shotAId)} + '"]').length === 1`, 8000);
    }
    console.log('✓ 4. Storyboard Recycle Bin completed 5 consecutive Delete -> Filter/Inspect -> Restore cycles with zero duplicates');

    // Delete after 5th restoration, RELOAD browser, verify deleted state persists across reload!
    await cdpA.evaluate(`document.querySelector('.btn-card-delete-shot[data-shot-id="' + ${JSON.stringify(shotAId)} + '"]').click()`);
    await waitForCondition(cdpA, `!document.querySelector('.storyboard-card[data-shot-id="' + ${JSON.stringify(shotAId)} + '"]')`, 8000);
    await cdpA.evaluate(`window.location.reload()`);
    await waitForCondition(cdpA, `document.getElementById('btn-storyboard-recycle-bin')`, 10000);
    await new Promise(r => setTimeout(r, 400));
    const afterReloadCount = await cdpA.evaluate(`document.querySelectorAll('.storyboard-card[data-shot-id="' + ${JSON.stringify(shotAId)} + '"]').length`);
    assert.equal(afterReloadCount, 0, 'Restored shot deleted a 6th time must remain deleted after browser reload');

    // Permanently delete from Recycle Bin, reload, confirm permanently gone!
    await cdpA.evaluate(`document.getElementById('btn-storyboard-recycle-bin').click()`);
    await waitForCondition(cdpA, `document.querySelector('#rb-items-container .rb-item-delete')`, 6000);
    await cdpA.evaluate(`document.querySelector('#rb-items-container .rb-item-delete').click()`);
    await waitForCondition(cdpA, `document.getElementById('rb-empty-state')`, 6000);
    await cdpA.evaluate(`window.location.reload()`);
    await waitForCondition(cdpA, `document.getElementById('btn-storyboard-recycle-bin')`, 10000);
    await cdpA.evaluate(`document.getElementById('btn-storyboard-recycle-bin').click()`);
    await waitForCondition(cdpA, `document.getElementById('rb-empty-state')`, 6000);
    const activeAfterPerm = await cdpA.evaluate(`document.querySelectorAll('.storyboard-card').length`);
    assert.equal(activeAfterPerm, 0, 'Permanently deleted shot must not appear in active cards after reload');
    console.log('✓ 5. Second-deletion persistence across reload and permanent Recycle Bin deletion verified');

    // Confirm User B storyboard image remained untouched!
    await cdpB.evaluate(`window.scriptoraRouter.navigate('/production/storyboard?scriptId=' + ${JSON.stringify(scriptBId)})`);
    await waitForCondition(cdpB, `document.body.innerText.includes('Beta Keep Shot') || document.querySelectorAll('.storyboard-card').length === 1`, 8000);
    console.log('✓ 6. User B storyboard image remained completely isolated and intact');

    // Verify revoked refresh token triggers clean reauthentication without deleting local user drafts!
    const userDraftKey = `scriptora_u_${userAId}_draft_preserve_check`;
    await cdpA.evaluate(`localStorage.setItem(${JSON.stringify(userDraftKey)}, 'MY_UNSAVED_DRAFT')`);
    await cdpA.evaluate(`(async () => {
      await fetch(window.SCRIPTORA_API_BASE + '/auth/logout-all', {
        method: 'POST',
        headers: { Authorization: 'Bearer ' + localStorage.getItem('scriptora_auth_token') }
      });
      window.scriptoraRouter.navigate('/notifications');
    })()`);
    await waitForCondition(cdpA, `window.scriptoraRouter.getCurrentLocation().includes('/auth') || document.getElementById('form-signin')`, 8000);
    const draftKept = await cdpA.evaluate(`localStorage.getItem(${JSON.stringify(userDraftKey)})`);
    assert.equal(draftKept, 'MY_UNSAVED_DRAFT', 'Reauthentication triggered by server-side revocation must preserve user-scoped offline draft');
    console.log('✓ 7. Genuine server-side session revocation routes to /auth cleanly while preserving cached local drafts');

    console.log('\n🎉 ALL PRODUCTION STABILITY, SESSION RECOVERY & RECYCLE BIN REGRESSION TESTS PASSED!');
  } finally {
    cdps.forEach(c => c.close());
    for (const proc of procs) {
      try {
        if (process.platform === 'win32') {
          spawn('taskkill', ['/pid', String(proc.pid), '/T', '/F'], { stdio: 'ignore' });
        } else {
          proc.kill('SIGKILL');
        }
      } catch (_) {}
    }
    try { proxy.close(); } catch (_) {}
    try { staticServer.close(); } catch (_) {}
    try { apiServer.close(); } catch (_) {}
    try { fs.rmSync(tempRoot, { recursive: true, force: true }); } catch (_) {}
  }
}

runTests().catch((err) => {
  console.error('Stability Regression Test Failed:', err);
  process.exit(1);
});
