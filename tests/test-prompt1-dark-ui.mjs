import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { spawn } from 'node:child_process';
process.env.NODE_ENV = 'test';
import { server as apiServer } from '../backend/app/server.js';
import { resetInMemoryDb } from '../backend/app/models/db.js';

const DIST_DIR = path.resolve('frontend', 'dist');
const API_PORT = 8120;
const FRONTEND_PORT = 4183;
const CDP_PORT = 9235;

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

const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'scriptora-p1-'));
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

  // 1. Test registration password inline feedback on /auth
  await cdp.send('Page.navigate', { url: `http://127.0.0.1:${FRONTEND_PORT}/#/auth` });
  await cdp.waitFor('document.readyState === "complete"');
  await cdp.waitFor('Boolean(window.scriptoraRouter)');
  if (await cdp.eval(`!location.hash.includes('/auth')`)) {
    await cdp.eval(`window.scriptoraRouter.navigate('/auth', true);`);
  }
  await cdp.waitFor('Boolean(document.getElementById("tab-register"))');
  await cdp.eval(`document.getElementById('tab-register').click();`);
  await cdp.waitFor('Boolean(document.getElementById("reg-password"))');
  const pwFeedbackBefore = await cdp.eval(`document.querySelector('#pw-rule-len .material-symbols-outlined')?.textContent?.trim()`);
  await cdp.eval(`
    const inp = document.getElementById('reg-password');
    inp.value = 'abc123';
    inp.dispatchEvent(new Event('input', { bubbles: true }));
  `);
  const pwFeedbackAfter = await cdp.eval(`
    ({
      lenIcon: document.querySelector('#pw-rule-len .material-symbols-outlined')?.textContent?.trim(),
      mixIcon: document.querySelector('#pw-rule-mix .material-symbols-outlined')?.textContent?.trim()
    })
  `);
  ok(pwFeedbackBefore === 'radio_button_unchecked' && pwFeedbackAfter?.lenIcon === 'check_circle' && pwFeedbackAfter?.mixIcon === 'check_circle',
    'Registration inline password feedback updates live', JSON.stringify({ pwFeedbackBefore, pwFeedbackAfter }));

  // Register and log in
  const regRes = await fetch(`http://127.0.0.1:${API_PORT}/api/auth/register`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: `p1_${Date.now()}@test.local`, password: 'Password123!', name: 'Dark UI Tester' })
  });
  const regJson = await regRes.json();
  const userObj = regJson.user;

  await cdp.eval(`
    localStorage.setItem('scriptora_auth_token', ${JSON.stringify(userObj.token)});
    localStorage.setItem('scriptora_user', ${JSON.stringify(JSON.stringify(userObj))});
  `);
  await cdp.send('Page.navigate', { url: `http://127.0.0.1:${FRONTEND_PORT}/Scriptora/workspace` });
  await cdp.waitFor(`document.readyState === "complete" && Boolean(document.getElementById('header-theme-btn'))`);

  // 2. Verify header control order: theme -> notif -> profile
  const headerOrderOk = await cdp.eval(`
    (() => {
      const themeBtn = document.getElementById('header-theme-btn');
      const notifBtn = document.getElementById('header-notif-btn');
      const profileBtn = document.getElementById('header-profile-btn');
      if (!themeBtn || !notifBtn || !profileBtn) return false;
      const tPos = themeBtn.compareDocumentPosition(notifBtn);
      const nPos = notifBtn.compareDocumentPosition(profileBtn);
      return Boolean((tPos & Node.DOCUMENT_POSITION_FOLLOWING) && (nPos & Node.DOCUMENT_POSITION_FOLLOWING));
    })()
  `);
  ok(headerOrderOk, 'Header button order is Theme -> Notifications -> Profile');

  // 3. Switch to Dark via one-click header toggle (no dropdown) and verify exact palette + persistence across reload
  await cdp.eval(`document.getElementById('header-theme-btn').click();`);
  await sleep(300);
  const noDropdownMenu = await cdp.eval(`!document.getElementById('header-theme-menu')`);
  ok(noDropdownMenu, 'Header theme button is a direct one-click toggle with no dropdown menu');

  const darkStyles = await cdp.eval(`
    (() => {
      const root = document.documentElement;
      const csBody = getComputedStyle(document.body);
      const csRoot = getComputedStyle(root);
      return {
        hasDarkClass: root.classList.contains('dark'),
        appearance: root.getAttribute('data-appearance'),
        bg: csBody.backgroundColor,
        text: csBody.color,
        varBg: csRoot.getPropertyValue('--bg').trim(),
        varSurface: csRoot.getPropertyValue('--surface').trim()
      };
    })()
  `);
  ok(darkStyles.hasDarkClass && darkStyles.appearance === 'Dark' && darkStyles.bg === 'rgb(18, 20, 23)' && darkStyles.varBg === '#121417' && darkStyles.varSurface === '#1c1f24',
    'Dark theme applies exact #121417 / #1c1f24 palette', JSON.stringify(darkStyles));

  // Reload and verify Dark persists
  await cdp.eval(`location.reload();`);
  await cdp.waitFor(`Boolean(window.scriptoraRouter && document.getElementById('header-theme-btn'))`);
  const persistedDark = await cdp.eval(`document.documentElement.classList.contains('dark') && localStorage.getItem('scriptora_appearance') === 'Dark'`);
  ok(persistedDark, 'Dark theme persists across page reload');

  // 4. Test System mode from Profile Appearance settings + prefers-color-scheme emulation + header override
  await cdp.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: 'light' }] });
  await cdp.eval(`window.scriptoraRouter.navigate('/profile');`);
  await cdp.waitFor(`Boolean(document.querySelector('[data-sheet="sheet-appearance"]'))`);
  await cdp.eval(`document.querySelector('[data-sheet="sheet-appearance"]').click();`);
  await cdp.waitFor(`Boolean(document.querySelector('.btn-theme-choice[data-theme="System"]'))`);
  await cdp.eval(`
    document.querySelector('.btn-theme-choice[data-theme="System"]').click();
    document.getElementById('btn-save-cfg-appearance').click();
  `);
  await sleep(150);
  const sysLight = await cdp.eval(`!document.documentElement.classList.contains('dark')`);
  await cdp.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: 'dark' }] });
  await sleep(150);
  const sysDark = await cdp.eval(`document.documentElement.classList.contains('dark')`);
  ok(sysLight && sysDark, 'System mode from Profile responds live to prefers-color-scheme', JSON.stringify({ sysLight, sysDark }));

  // Header toggle while System (currently Dark) is active switches to Light and persists Light
  await cdp.eval(`document.getElementById('header-theme-btn').click();`);
  await sleep(250);
  const toggledFromSys = await cdp.eval(`!document.documentElement.classList.contains('dark') && localStorage.getItem('scriptora_appearance') === 'Light'`);
  ok(toggledFromSys, 'Header toggle while System is active switches to opposite explicit theme (Light)');
  // Switch back to Dark for Editor test below
  await cdp.eval(`document.getElementById('header-theme-btn').click();`);
  await sleep(300);
  await cdp.send('Page.navigate', { url: `http://127.0.0.1:${FRONTEND_PORT}/Scriptora/workspace` });
  await cdp.waitFor(`Boolean(document.getElementById('btn-new-screenplay-card'))`);

  // 5. Create screenplay, open Editor in Dark mode, verify white paper + selection toolbar
  await cdp.eval(`document.getElementById('btn-new-screenplay-card').click();`);
  await cdp.waitFor(`Boolean(document.getElementById('new-script-title'))`);
  await cdp.eval(`
    document.getElementById('new-script-title').value = 'Midnight Scene';
    document.getElementById('form-new-script').dispatchEvent(new Event('submit', { cancelable: true, bubbles: true }));
  `);
  await cdp.waitFor(`window.location.hash.includes('/editor') || window.location.pathname.includes('/editor')`);
  await cdp.waitFor(`Boolean(document.querySelector('.screenplay-page-sheet'))`);

  const editorColors = await cdp.eval(`
    (() => {
      const sheet = document.querySelector('.screenplay-page-sheet');
      const scroll = document.getElementById('editor-main-scroll');
      const block = document.querySelector('.screenplay-page-sheet .screenplay-block-text');
      return {
        sheetBg: sheet ? getComputedStyle(sheet).backgroundColor : null,
        scrollBg: scroll ? getComputedStyle(scroll).backgroundColor : null,
        blockColor: block ? getComputedStyle(block).color : null
      };
    })()
  `);
  ok(editorColors.sheetBg === 'rgb(255, 255, 255)' && editorColors.scrollBg === 'rgb(11, 12, 14)' && editorColors.blockColor === 'rgb(15, 23, 42)',
    'Editor preserves white screenplay paper & black ink inside dark outer shell', JSON.stringify(editorColors));

  // Verify selection toolbar appears on text selection
  const selToolbarVisible = await cdp.eval(`
    (async () => {
      const blockText = document.querySelector('#screenplay-pages-container .screenplay-block-text');
      if (!blockText) return false;
      blockText.textContent = 'INT. HARBOR DOCK - NIGHT';
      const range = document.createRange();
      range.selectNodeContents(blockText.firstChild);
      const sel = window.getSelection();
      sel.removeAllRanges();
      sel.addRange(range);
      document.dispatchEvent(new Event('selectionchange'));
      await new Promise(r => setTimeout(r, 80));
      return Boolean(document.getElementById('editor-selection-toolbar')?.classList.contains('is-visible'));
    })()
  `);
  ok(selToolbarVisible, 'Editor selection toolbar anchors and fades in on text selection');

  const runtimeErrors = cdp.events.filter(e => e.method === 'Runtime.exceptionThrown');
  ok(runtimeErrors.length === 0, 'Zero uncaught runtime exceptions in Chrome');
} finally {
  if (cdp) cdp.close();
  try { chrome.kill(); } catch {}
  try { fs.rmSync(userDataDir, { recursive: true, force: true }); } catch {}
  staticSrv.close();
  apiServer.close();
}

console.log(`\nPROMPT1_DARK_UI_SUMMARY: passed=${passed}, failed=${failed}`);
process.exit(failed > 0 ? 1 : 0);
