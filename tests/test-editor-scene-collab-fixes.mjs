import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { spawn } from 'node:child_process';
process.env.NODE_ENV = 'test';
import { server as apiServer } from '../backend/app/server.js';
import { resetInMemoryDb } from '../backend/app/models/db.js';
import { parsedToScriptoraScreenplay } from '../frontend/src/engine/screenplayParser.js';
import { structureExtractedPdfToScreenplay } from '../frontend/src/utils/screenplayPdfStructurer.js';

const DIST_DIR = path.resolve('frontend', 'dist');
const API_PORT = 8122;
const FRONTEND_PORT = 4185;
const CDP_PORT = 9237;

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

// =========================================================================
// PART 1: FADE IN & Scene Numbering Unit Regression Tests (5 Cases)
// =========================================================================
const feParser = fs.readFileSync(path.resolve('frontend/src/engine/screenplayParser.js'), 'utf8');
const beParser = fs.readFileSync(path.resolve('backend/app/services/deterministic/screenplayParser.js'), 'utf8');
const sharedParserExists = fs.existsSync(path.resolve('shared/screenplay-core/src/screenplayParser.js'));
ok(sharedParserExists && feParser.includes('shared/screenplay-core/src/screenplayParser.js') && beParser.includes('shared/screenplay-core/src/screenplayParser.js'), 'FE/BE screenplayParser.js share canonical shared/screenplay-core');

// Case 1: FADE IN: followed by first scene
const c1 = parsedToScriptoraScreenplay('FADE IN:\n\nINT. COFFEE SHOP - DAY\nMaya enters.\n');
ok(c1.screenplay.scenes.length === 1 && c1.screenplay.scenes[0].number === 1 &&
   c1.screenplay.scenes[0].slugline === 'INT. COFFEE SHOP - DAY' &&
   c1.screenplay.scenes[0].blocks[0].type === 'transition' &&
   c1.screenplay.scenes[0].blocks[0].content === 'FADE IN:',
   'Case 1: FADE IN: before first scene -> first scene is Scene 1');

// Case 2: Screenplay beginning directly with a scene heading
const c2 = parsedToScriptoraScreenplay('INT. OFFICE - NIGHT\nRain hits the glass.\n');
ok(c2.screenplay.scenes.length === 1 && c2.screenplay.scenes[0].number === 1 &&
   c2.screenplay.scenes[0].slugline === 'INT. OFFICE - NIGHT',
   'Case 2: Direct scene heading -> Scene 1');

// Case 3: Multiple scenes following FADE IN:
const c3 = parsedToScriptoraScreenplay('FADE IN:\n\nINT. ROOM - DAY\nOne.\n\nEXT. STREET - DAY\nTwo.\n\nINT. CAR - NIGHT\nThree.\n');
ok(c3.screenplay.scenes.map(s => s.number).join(',') === '1,2,3' &&
   c3.screenplay.scenes[0].slugline === 'INT. ROOM - DAY',
   'Case 3: Multiple scenes after FADE IN: -> numbered 1,2,3');

// Case 4: Imported PDF lines containing FADE IN: before first scene
const c4 = structureExtractedPdfToScreenplay([{
  pageNumber: 1,
  lines: [
    { text: 'FADE IN:', x: 72, y: 700, fontSize: 12 },
    { text: 'INT. HARBOR DOCK - NIGHT', x: 72, y: 670, fontSize: 12 },
    { text: 'Fog rolls across the pier.', x: 72, y: 650, fontSize: 12 },
    { text: 'EXT. LIGHTHOUSE - DAWN', x: 72, y: 610, fontSize: 12 }
  ]
}], { includeTitlePage: false }).screenplay;
ok(c4.scenes.length === 2 && c4.scenes[0].number === 1 && c4.scenes[1].number === 2 &&
   c4.scenes[0].slugline.includes('HARBOR DOCK'),
   'Case 4: Imported PDF with FADE IN: -> first real scene is Scene 1, second is Scene 2');

// Case 5: Valid transitions preserved without distorting scene numbering
const c5 = parsedToScriptoraScreenplay('FADE IN:\n\nINT. LAB - DAY\nBeaker.\n\nCUT TO:\n\nEXT. ROOF - NIGHT\nWind.\n\nFADE OUT.\n');
ok(c5.screenplay.scenes.map(s => s.number).join(',') === '1,2' &&
   c5.screenplay.scenes[0].blocks.some(b => b.type === 'transition' && b.content === 'CUT TO:') &&
   c5.screenplay.scenes[1].blocks.some(b => b.type === 'transition' && b.content === 'FADE OUT.'),
   'Case 5: Valid transitions preserved alongside 1,2 scene numbering');

// =========================================================================
// PART 2: Real Chrome E2E (Enter Split + Collaborators UI/Return/E2EE)
// =========================================================================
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

const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'scriptora-fixes-'));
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

  const regRes = await fetch(`http://127.0.0.1:${API_PORT}/api/auth/register`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: `fixes_${Date.now()}@test.local`, password: 'Password123!', name: 'Fixes Tester' })
  });
  const userObj = (await regRes.json()).user;
  const scriptRes = await fetch(`http://127.0.0.1:${API_PORT}/api/scripts`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${userObj.token}` },
    body: JSON.stringify({ title: 'Test Split Script', format: 'Feature', genre: 'Drama' })
  });
  const scriptId = (await scriptRes.json()).script.id;

  await cdp.send('Page.navigate', { url: `http://127.0.0.1:${FRONTEND_PORT}/#/auth` });
  await cdp.waitFor('document.readyState === "complete"');
  await cdp.eval(`
    localStorage.setItem('scriptora_auth_token', ${JSON.stringify(userObj.token)});
    localStorage.setItem('scriptora_user', ${JSON.stringify(JSON.stringify(userObj))});
  `);

  // A. Test Editor Enter line-splitting at middle & beginning of line
  await cdp.send('Page.navigate', { url: `http://127.0.0.1:${FRONTEND_PORT}/Scriptora/editor/${scriptId}` });
  await cdp.waitFor(`document.readyState === "complete" && Boolean(document.querySelector('#screenplay-pages-container .screenplay-block-text'))`);

  // Put text in first block, press Enter at end to create action block, then test middle split in action block
  await cdp.eval(`(() => {
    const container = document.getElementById('screenplay-pages-container');
    const firstEd = container.querySelector('.screenplay-block-text');
    container.focus();
    firstEd.textContent = 'INT. STUDIO - DAY';
    firstEd.dispatchEvent(new Event('input', { bubbles: true }));
    const r = document.createRange();
    r.selectNodeContents(firstEd);
    r.collapse(false);
    const s = window.getSelection();
    s.removeAllRanges();
    s.addRange(r);
    document.dispatchEvent(new Event('selectionchange'));
  })()`);
  await sleep(50);
  await cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 });
  await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 });
  await cdp.waitFor(`document.querySelectorAll('#screenplay-pages-container .screenplay-block-text').length >= 2`);

  // Now focus is in the new action block; type "It dissolves. Replaced by:" and place cursor after "It dissolves."
  await cdp.eval(`(() => {
    const container = document.getElementById('screenplay-pages-container');
    const blocks = container.querySelectorAll('.screenplay-block-text');
    const actionEd = blocks[1];
    container.focus();
    actionEd.textContent = 'It dissolves. Replaced by:';
    actionEd.dispatchEvent(new Event('input', { bubbles: true }));
    const tn = actionEd.firstChild;
    if (!tn) throw new Error('No text node in actionEd: ' + actionEd.outerHTML);
    const r = document.createRange();
    r.setStart(tn, Math.min(tn.textContent.length, 'It dissolves.'.length));
    r.collapse(true);
    const s = window.getSelection();
    s.removeAllRanges();
    s.addRange(r);
    document.dispatchEvent(new Event('selectionchange'));
  })()`);
  await sleep(50);
  await cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 });
  await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 });
  await cdp.waitFor(`document.querySelectorAll('#screenplay-pages-container .screenplay-block-text').length >= 3`);

  const midSplitResult = await cdp.eval(`
    (() => {
      const blocks = Array.from(document.querySelectorAll('#screenplay-pages-container .screenplay-block-text'));
      const sel = window.getSelection();
      const activeText = sel?.anchorNode?.textContent || '';
      return {
        count: blocks.length,
        b1: blocks[1]?.textContent,
        b2: blocks[2]?.textContent,
        cursorOffset: sel?.anchorOffset,
        cursorInB2: blocks[2]?.contains(sel?.anchorNode)
      };
    })()
  `);
  ok(midSplitResult.count >= 3 && midSplitResult.b1 === 'It dissolves.' && midSplitResult.b2 === ' Replaced by:' &&
     midSplitResult.cursorInB2 && midSplitResult.cursorOffset === 0,
     'Editor Enter splits line at middle cursor position and places cursor at start of next line', JSON.stringify(midSplitResult));

  // B. Test Collaborators Join Code UI, E2EE Modal Close Icon, and Return Navigation
  await cdp.eval(`
    sessionStorage.setItem('scriptora_from_editor', 'true');
    sessionStorage.setItem('scriptora_editor_return', '/editor/${scriptId}');
    window.scriptoraRouter.navigate('/profile/collaborators?scriptId=${scriptId}&from=editor');
  `);
  await cdp.waitFor(`Boolean(document.getElementById('copyJoinCodeBtn') && document.getElementById('collab-bottom-return-btn'))`);

  const joinUiCheck = await cdp.eval(`
    (() => {
      const hasActiveBadge = Boolean(document.getElementById('joinCodeStatusBadge'));
      const copyBtn = document.getElementById('copyJoinCodeBtn');
      const hasCopyLabel = Boolean(document.getElementById('copyJoinCodeLabel'));
      const copyText = copyBtn?.innerText?.trim() || '';
      copyBtn.click();
      const iconAfterCopy = document.getElementById('copyJoinCodeIcon')?.textContent?.trim();
      return { hasActiveBadge, hasCopyLabel, copyText, iconAfterCopy, hasRegen: Boolean(document.getElementById('regenJoinCodeBtn')), hasRevoke: Boolean(document.getElementById('revokeJoinCodeBtn')) };
    })()
  `);
  ok(!joinUiCheck.hasActiveBadge && !joinUiCheck.hasCopyLabel && joinUiCheck.iconAfterCopy === 'check' &&
     joinUiCheck.hasRegen && joinUiCheck.hasRevoke,
     'Collaborators Join Code UI removes ACTIVE badge and Copy label while preserving controls', JSON.stringify(joinUiCheck));

  // Open E2EE modal and verify Close icon + matching height
  await cdp.eval(`document.getElementById('btn-security-info').click();`);
  await cdp.waitFor(`!document.getElementById('securityDetailsModal')?.classList.contains('hidden') && Boolean(document.getElementById('closeSecModalBtn2'))`);
  const e2eeModalCheck = await cdp.eval(`
    (() => {
      const primary = document.getElementById('btn-toggle-e2ee-enable');
      const closeBtn = document.getElementById('closeSecModalBtn2');
      const pRect = primary.getBoundingClientRect();
      const cRect = closeBtn.getBoundingClientRect();
      const iconText = closeBtn.querySelector('.material-symbols-outlined')?.textContent?.trim();
      closeBtn.click();
      const closed = document.getElementById('securityDetailsModal').classList.contains('hidden');
      return { pHeight: Math.round(pRect.height), cHeight: Math.round(cRect.height), iconText, closed };
    })()
  `);
  ok(e2eeModalCheck.pHeight === e2eeModalCheck.cHeight && e2eeModalCheck.iconText === 'close' && e2eeModalCheck.closed,
     'E2EE modal Close button uses X icon, matches primary button height, and closes modal', JSON.stringify(e2eeModalCheck));

  // Click Return to Editor button
  await cdp.eval(`document.getElementById('collab-bottom-return-btn').click();`);
  await cdp.waitFor(`(location.pathname + location.hash).includes('/editor/${scriptId}')`);
  ok(true, 'Collaborators bottom Return button navigates back to exact Editor screenplay');

  const runtimeErrors = cdp.events.filter(e => e.method === 'Runtime.exceptionThrown');
  ok(runtimeErrors.length === 0, 'Zero uncaught runtime exceptions in Chrome');
} catch (err) {
  console.error('E2E_ERR:', err?.stack || err);
  failed++;
} finally {
  if (cdp) cdp.close();
  try { chrome.kill(); } catch {}
  try { fs.rmSync(userDataDir, { recursive: true, force: true }); } catch {}
  staticSrv.close();
  apiServer.close();
}

console.log(`\nEDITOR_SCENE_COLLAB_FIXES_SUMMARY: passed=${passed}, failed=${failed}`);
process.exit(failed > 0 ? 1 : 0);
