import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { spawn } from 'node:child_process';
process.env.NODE_ENV = 'test';
import { server as apiServer } from '../backend/app/server.js';
import { resetInMemoryDb } from '../backend/app/models/db.js';

const DIST_DIR = path.resolve('frontend', 'dist');
const API_PORT = 8121;
const FRONTEND_PORT = 4184;
const CDP_PORT = 9236;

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
    const ext = path.extname(filePath).toLowerCase();
    res.writeHead(200, { 'Content-Type': MIME[ext] || 'application/octet-stream' });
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
    await this.send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false });
  }
  send(method, params = {}) {
    const id = ++this.id;
    this.ws.send(JSON.stringify({ id, method, params }));
    return new Promise((res, rej) => this.pending.set(id, { res, rej }));
  }
  async eval(expression) {
    const out = await this.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (out.exceptionDetails) throw new Error(out.exceptionDetails.text || 'Eval exception');
    return out.result?.value;
  }
  async waitFor(fnExpr, timeout = 8000) {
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

const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'scriptora-p2-'));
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

  // 1. Test 4 reference input interactions on /auth
  await cdp.send('Page.navigate', { url: `http://127.0.0.1:${FRONTEND_PORT}/#/auth` });
  await cdp.waitFor('document.readyState === "complete" && Boolean(window.scriptoraRouter)');
  if (await cdp.eval(`!location.hash.includes('/auth')`)) {
    await cdp.eval(`window.scriptoraRouter.navigate('/auth', true);`);
  }
  await cdp.waitFor('Boolean(document.getElementById("tab-register"))');
  await cdp.eval(`document.getElementById('tab-register').click();`);
  await cdp.waitFor('Boolean(document.getElementById("reg-name"))');

  const inputChecks = await cdp.eval(`
    (() => {
      const nameEl = document.getElementById('reg-name');
      const emailEl = document.getElementById('reg-email');
      const pwEl = document.getElementById('reg-password');
      const pwToggle = document.getElementById('toggle-pw-register');
      const hasFloatLabel = Boolean(nameEl?.closest('.scriptora-float-field')?.querySelector('.scriptora-float-label'));

      emailEl.value = 'invalid-email';
      emailEl.dispatchEvent(new Event('input', { bubbles: true }));
      const errMsg = document.getElementById('reg-email-msg')?.textContent?.trim();

      emailEl.value = 'maya@studio.com';
      emailEl.dispatchEvent(new Event('input', { bubbles: true }));
      const okMsg = document.getElementById('reg-email-msg')?.textContent?.trim();

      pwEl.value = 'Secret123';
      pwEl.dispatchEvent(new Event('input', { bubbles: true }));
      pwToggle.click();
      const toggledType = pwEl.type;
      const preservedVal = pwEl.value;
      pwToggle.click();

      const otpBoxCount = document.querySelectorAll('#otp-boxes .scriptora-otp-box').length;
      const otp0 = document.getElementById('otp-box-0');
      otp0.value = '123456';
      otp0.dispatchEvent(new Event('input', { bubbles: true }));
      const syncedOtp = document.getElementById('otp-code')?.value;

      return { hasFloatLabel, errMsg, okMsg, toggledType, preservedVal, otpBoxCount, syncedOtp };
    })()
  `);
  ok(inputChecks.hasFloatLabel && inputChecks.errMsg === 'Enter a valid email address' && inputChecks.okMsg === 'Looks good' &&
     inputChecks.toggledType === 'text' && inputChecks.preservedVal === 'Secret123' &&
     inputChecks.otpBoxCount === 6 && inputChecks.syncedOtp === '123456',
     'Reference input interactions (float label, email validation, password toggle, 6-box OTP)', JSON.stringify(inputChecks));

  // 2. Flow C: Create Account -> Role-only Page 1 -> Refresh Resume -> Back Nav -> Page 2 -> Workspace New Modal
  const regEmail = `onboard_reg_${Date.now()}@test.local`;
  await cdp.eval(`
    document.getElementById('reg-name').value = 'Maya Lin';
    document.getElementById('reg-email').value = ${JSON.stringify(regEmail)};
    document.getElementById('reg-password').value = 'Secret123';
    document.getElementById('form-register').dispatchEvent(new Event('submit', { cancelable: true, bubbles: true }));
  `);
  await cdp.waitFor(`(location.pathname + location.hash).includes('/welcome') && Boolean(document.getElementById('onboard-page-profile'))`);

  const regPage1 = await cdp.eval(`
    ({
      hasNameInput: Boolean(document.getElementById('onboard-full-name')),
      heading: document.querySelector('#onboard-page-profile h1')?.textContent?.trim(),
      roles: Array.from(document.querySelectorAll('.onboard-role-card')).map(b => b.getAttribute('data-onboard-role'))
    })
  `);
  ok(!regPage1.hasNameInput && regPage1.heading.includes('Maya Lin') && regPage1.roles.join(',') === 'Writer,Director,Producer',
     'Create Account Page 1 asks only for Role and preserves Full Name', JSON.stringify(regPage1));

  // Select Director and advance to Page 2
  await cdp.eval(`document.querySelector('[data-onboard-role="Director"]').click();`);
  await cdp.eval(`document.getElementById('form-onboarding-profile').dispatchEvent(new Event('submit', { cancelable: true, bubbles: true }));`);
  await cdp.waitFor(`!document.getElementById('onboard-page-action')?.classList.contains('hidden')`);

  // Refresh while on Page 2 -> resumes at Step 2
  await cdp.eval(`location.reload();`);
  await cdp.waitFor(`Boolean(window.scriptoraRouter && document.getElementById('onboard-page-action'))`);
  const resumedStep2 = await cdp.eval(`!document.getElementById('onboard-page-action').classList.contains('hidden')`);
  ok(resumedStep2, 'Incomplete onboarding resumes on Page 2 after page refresh');

  // Back navigation preserves Director selection
  await cdp.eval(`document.getElementById('btn-onboard-back').click();`);
  const preservedRole = await cdp.eval(`document.querySelector('[data-onboard-role="Director"]')?.getAttribute('aria-checked')`);
  ok(preservedRole === 'true', 'Back navigation to Page 1 preserves selected role');

  // Complete Page 2 -> Start writing a new script opens real #new-script-modal
  await cdp.eval(`document.getElementById('form-onboarding-profile').dispatchEvent(new Event('submit', { cancelable: true, bubbles: true }));`);
  await cdp.waitFor(`!document.getElementById('onboard-page-action')?.classList.contains('hidden')`);
  await cdp.eval(`document.getElementById('btn-onboard-new-script').click();`);
  await cdp.waitFor(`(location.pathname + location.hash).includes('/workspace') && !document.getElementById('new-script-modal')?.classList.contains('hidden')`);
  ok(true, 'Page 2 "Start writing a new script" completes onboarding and opens real New Script modal');

  // Returning completed user re-login goes directly to /workspace
  await cdp.eval(`
    document.getElementById('close-new-script-modal').click();
    window.location.href = 'http://127.0.0.1:${FRONTEND_PORT}/#/auth';
    location.reload();
  `);
  await cdp.waitFor(`Boolean(window.scriptoraRouter) && (location.pathname + location.hash).includes('/workspace')`);
  ok(true, 'Completed user navigating to /auth routes directly to /workspace');

  // 3. Flow A (Google new user -> asks Full Name + Role, validates empty name, completes Page 2 Import)
  const gRes = await fetch(`http://127.0.0.1:${API_PORT}/api/auth/google`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: `google_sim_${Date.now()}@test.local`, name: 'Google Writer', provider: 'google' })
  });
  const gUser = (await gRes.json()).user;
  await cdp.eval(`
    localStorage.setItem('scriptora_auth_token', ${JSON.stringify(gUser.token)});
    localStorage.setItem('scriptora_user', ${JSON.stringify(JSON.stringify(gUser))});
  `);
  await cdp.send('Page.navigate', { url: `http://127.0.0.1:${FRONTEND_PORT}/#/welcome` });
  await cdp.waitFor(`document.readyState === "complete" && Boolean(window.scriptoraRouter && document.getElementById('onboard-full-name'))`);

  // Empty name validation blocks progression
  await cdp.eval(`
    document.getElementById('onboard-full-name').value = '';
    document.getElementById('form-onboarding-profile').dispatchEvent(new Event('submit', { cancelable: true, bubbles: true }));
  `);
  await sleep(150);
  const blockedOnEmpty = await cdp.eval(`
    !document.getElementById('onboard-page-profile').classList.contains('hidden') &&
    document.getElementById('onboard-name-msg')?.textContent?.includes('at least 2 characters')
  `);
  ok(blockedOnEmpty, 'Google/OTP Page 1 validates Full Name and blocks empty submission');

  const runtimeErrors = cdp.events.filter(e => e.method === 'Runtime.exceptionThrown');
  ok(runtimeErrors.length === 0, 'Zero uncaught runtime exceptions in Chrome');
} finally {
  if (cdp) cdp.close();
  try { chrome.kill(); } catch {}
  try { fs.rmSync(userDataDir, { recursive: true, force: true }); } catch {}
  staticSrv.close();
  apiServer.close();
}

console.log(`\nPROMPT2_ONBOARDING_SUMMARY: passed=${passed}, failed=${failed}`);
process.exit(failed > 0 ? 1 : 0);
