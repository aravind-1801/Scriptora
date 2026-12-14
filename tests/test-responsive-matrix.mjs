import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { spawn } from 'node:child_process';
process.env.NODE_ENV = 'test';
import { server as apiServer } from '../backend/app/server.js';
import { resetInMemoryDb } from '../backend/app/models/db.js';

const DIST_DIR = path.resolve('frontend', 'dist');
const API_PORT = 8123;
const FRONTEND_PORT = 4186;
const CDP_PORT = 9238;

const CHROME_PATH = [
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe'
].find(p => fs.existsSync(p));

const VIEWPORTS = [
  { name: 'Small mobile', width: 360, height: 800, mobile: true },
  { name: 'Standard mobile', width: 390, height: 844, mobile: true },
  { name: 'Mobile landscape', width: 844, height: 390, mobile: true },
  { name: 'Large mobile', width: 430, height: 932, mobile: true },
  { name: 'Tablet portrait', width: 768, height: 1024, mobile: true },
  { name: 'Tablet landscape', width: 1024, height: 768, mobile: false },
  { name: 'Laptop', width: 1280, height: 800, mobile: false },
  { name: 'Desktop', width: 1440, height: 900, mobile: false },
  { name: 'Wide desktop', width: 1920, height: 1080, mobile: false }
];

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

const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'scriptora-resp-'));
const chrome = spawn(CHROME_PATH, [
  '--headless=new', '--disable-gpu', '--no-sandbox',
  `--remote-debugging-port=${CDP_PORT}`, `--user-data-dir=${userDataDir}`
], { stdio: 'ignore' });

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

  const regRes = await fetch(`http://127.0.0.1:${API_PORT}/api/auth/register`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      email: `resp_long_email_${Date.now()}@productionstudio.example`,
      password: 'Password123!',
      name: 'Alexandria Montgomery-Fitzwilliam'
    })
  });
  const userObj = (await regRes.json()).user;
  const scriptRes = await fetch(`http://127.0.0.1:${API_PORT}/api/scripts`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${userObj.token}` },
    body: JSON.stringify({
      title: 'The Extremely Long Screenplay Title That Must Truncate Cleanly Without Breaking Mobile Layout',
      format: 'Feature',
      genre: 'Drama'
    })
  });
  const scriptId = (await scriptRes.json()).script.id;

  // Mark onboarding complete so Workspace/Editor/etc. load cleanly
  await fetch(`http://127.0.0.1:${API_PORT}/api/profile`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${userObj.token}` },
    body: JSON.stringify({ onboardingCompleted: true, onboardingStep: 'done', role: 'Writer' })
  });

  await cdp.send('Page.navigate', { url: `http://127.0.0.1:${FRONTEND_PORT}/#/auth` });
  await cdp.waitFor('document.readyState !== "loading"', 15000);
  await cdp.eval(`
    localStorage.setItem('scriptora_auth_token', ${JSON.stringify(userObj.token)});
    localStorage.setItem('scriptora_user', ${JSON.stringify(JSON.stringify(userObj))});
  `);
  await cdp.send('Page.navigate', { url: `http://127.0.0.1:${FRONTEND_PORT}/Scriptora/workspace` });
  await cdp.waitFor(`Boolean(window.scriptoraRouter)`, 15000);

  const routes = [
    { label: 'Workspace', path: '/workspace' },
    { label: 'Editor', path: `/editor/${scriptId}` },
    { label: 'Intelligence Dashboard', path: `/intelligence/dashboard?scriptId=${scriptId}` },
    { label: 'Production Hub', path: '/production' },
    { label: 'Production Breakdown', path: `/production/${scriptId}/breakdown` },
    { label: 'Production Planning', path: `/production/${scriptId}/planning` },
    { label: 'Collaborators', path: `/profile/collaborators?scriptId=${scriptId}&from=editor` },
    { label: 'Profile', path: '/profile' },
    { label: 'Notifications', path: '/notifications' },
    { label: 'AI Chat', path: '/chat' }
  ];

  for (const vp of VIEWPORTS) {
    await cdp.send('Emulation.setDeviceMetricsOverride', {
      width: vp.width, height: vp.height, deviceScaleFactor: vp.mobile ? 2 : 1, mobile: vp.mobile
    });
    for (const r of routes) {
      await cdp.eval(`window.scriptoraRouter.navigate(${JSON.stringify(r.path)}, true);`);
      await sleep(140);
      const metrics = await cdp.eval(`(() => {
        const docSw = document.documentElement.scrollWidth;
        const iw = window.innerWidth;
        const overflow = docSw > iw + 1;
        let clippedSelector = null;
        if (overflow) {
          const all = document.querySelectorAll('main *, header *, nav *');
          for (const el of all) {
            const rect = el.getBoundingClientRect();
            if (rect.width > 0 && rect.height > 0 && rect.right > iw + 2) {
              const cs = getComputedStyle(el);
              if (cs.position !== 'fixed' && !el.closest('.overflow-x-auto')) {
                clippedSelector = el.tagName + (el.id ? '#' + el.id : '') + '.' + String(el.className || '').split(' ').slice(0, 2).join('.');
                break;
              }
            }
          }
        }
        return { overflow, docSw, iw, clippedSelector };
      })()`);
      ok(!metrics.overflow, `${vp.name} (${vp.width}x${vp.height}) — ${r.label} zero horizontal overflow`,
        metrics.overflow ? `scrollWidth=${metrics.docSw} > innerWidth=${metrics.iw} (${metrics.clippedSelector})` : '');
    }
  }

  // Test Auth & Modals at Small Mobile (360x800) and Mobile Landscape (844x390)
  for (const vp of [VIEWPORTS[0], VIEWPORTS[2]]) {
    await cdp.send('Emulation.setDeviceMetricsOverride', {
      width: vp.width, height: vp.height, deviceScaleFactor: 2, mobile: true
    });
    await cdp.eval(`window.scriptoraRouter.navigate('/profile/collaborators?scriptId=${scriptId}&from=editor', true);`);
    await cdp.waitFor(`Boolean(document.getElementById('btn-security-info'))`);
    await cdp.eval(`document.getElementById('btn-security-info').click();`);
    await cdp.waitFor(`!document.getElementById('securityDetailsModal')?.classList.contains('hidden')`);
    const modalFits = await cdp.eval(`(() => {
      const card = document.querySelector('#securityDetailsModal .scriptora-modal-card');
      const r = card.getBoundingClientRect();
      const closeBtn = document.getElementById('closeSecModalBtn2')?.getBoundingClientRect();
      return {
        cardWOk: r.right <= window.innerWidth + 1 && r.left >= -1,
        cardHOk: r.height <= window.innerHeight + 1,
        closeVisible: Boolean(closeBtn && closeBtn.bottom <= window.innerHeight + 1)
      };
    })()`);
    ok(modalFits.cardWOk && modalFits.cardHOk && modalFits.closeVisible,
      `${vp.name} (${vp.width}x${vp.height}) — E2EE modal fits viewport & close button reachable`, JSON.stringify(modalFits));
    await cdp.eval(`document.getElementById('closeSecModalBtn2').click();`);
  }

  // Verify Bottom Nav icon-only default + selected label reveal + zero height shift
  await cdp.eval(`window.scriptoraRouter.navigate('/workspace', true);`);
  await sleep(260);
  const navBefore = await cdp.eval(`(() => {
    const nav = document.getElementById('scriptora-bottom-nav');
    const tabs = Array.from(nav.querySelectorAll('.nav-tab-item'));
    return {
      navH: Math.round(nav.getBoundingClientRect().height),
      activeKey: tabs.find(t => t.classList.contains('is-active'))?.getAttribute('data-nav-tab'),
      visibleLabels: tabs.filter(t => getComputedStyle(t.querySelector('.nav-tab-label')).opacity === '1').map(t => t.getAttribute('data-nav-tab'))
    };
  })()`);
  await cdp.eval(`window.scriptoraRouter.navigate('/production', true);`);
  await sleep(240);
  const navAfter = await cdp.eval(`(() => {
    const nav = document.getElementById('scriptora-bottom-nav');
    const tabs = Array.from(nav.querySelectorAll('.nav-tab-item'));
    return {
      navH: Math.round(nav.getBoundingClientRect().height),
      activeKey: tabs.find(t => t.classList.contains('is-active'))?.getAttribute('data-nav-tab'),
      visibleLabels: tabs.filter(t => getComputedStyle(t.querySelector('.nav-tab-label')).opacity === '1').map(t => t.getAttribute('data-nav-tab'))
    };
  })()`);
  ok(navBefore.activeKey === 'workspace' && navBefore.visibleLabels.join(',') === 'workspace' &&
     navAfter.activeKey === 'production' && navAfter.visibleLabels.join(',') === 'production' &&
     navBefore.navH === navAfter.navH,
     'Bottom nav hides inactive labels, reveals only active label, and preserves exact height', JSON.stringify({ navBefore, navAfter }));

  // Progressive breakpoint checks around content-driven 680px & 1080px thresholds
  const progressiveWidths = [
    { w: 480, expectedCols: '4' },
    { w: 679, expectedCols: '4' },
    { w: 680, expectedCols: '8' },
    { w: 1079, expectedCols: '8' },
    { w: 1080, expectedCols: '12' }
  ];
  for (const pw of progressiveWidths) {
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: pw.w, height: 800, deviceScaleFactor: 1, mobile: pw.w < 768 });
    await cdp.eval(`window.scriptoraRouter.navigate('/workspace', true);`);
    await sleep(100);
    const gridInfo = await cdp.eval(`(() => ({
      cols: getComputedStyle(document.documentElement).getPropertyValue('--grid-cols').trim(),
      overflow: document.documentElement.scrollWidth > window.innerWidth + 1
    }))()`);
    ok(gridInfo.cols === pw.expectedCols && !gridInfo.overflow,
      `Progressive width ${pw.w}px activates ${pw.expectedCols}-column grid with zero overflow`, JSON.stringify(gridInfo));
  }

  const runtimeErrors = cdp.events.filter(e => e.method === 'Runtime.exceptionThrown');
  ok(runtimeErrors.length === 0, 'Zero uncaught runtime exceptions across full responsive matrix', JSON.stringify(runtimeErrors.slice(0, 3).map(e => e.params?.exceptionDetails?.exception?.description || e.params?.exceptionDetails?.text)));
} finally {
  if (cdp) cdp.close();
  try { chrome.kill(); } catch {}
  try { fs.rmSync(userDataDir, { recursive: true, force: true }); } catch {}
  staticSrv.close();
  apiServer.close();
}

console.log(`\nRESPONSIVE_MATRIX_SUMMARY: passed=${passed}, failed=${failed}`);
process.exit(failed > 0 ? 1 : 0);
