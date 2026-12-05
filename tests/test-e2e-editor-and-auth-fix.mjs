import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { spawn } from 'node:child_process';

process.env.NODE_ENV = 'test';
process.env.STRICT_AUTH = 'true';
process.env.JWT_SECRET = 'scriptora-e2e-strict-secret-key-2026';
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
  '.webp': 'image/webp',
  '.woff2': 'font/woff2'
};

function startApiServer() {
  resetInMemoryDb();
  return new Promise((resolve) => {
    apiServer.listen(0, '127.0.0.1', () => {
      const addr = apiServer.address();
      resolve(`http://127.0.0.1:${addr.port}/api`);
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
    if (this.ws) {
      try { this.ws.close(); } catch (_) {}
    }
  }
}

async function launchChrome(profileDir, port, windowSize = '1280,900') {
  const args = [
    '--headless=new',
    `--remote-debugging-port=${port}`,
    `--user-data-dir=${profileDir}`,
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-gpu',
    `--window-size=${windowSize}`,
    'about:blank'
  ];

  const proc = spawn(CHROME_PATH, args, { stdio: 'ignore' });
  const versionUrl = `http://127.0.0.1:${port}/json/version`;
  const startedAt = Date.now();
  while (Date.now() - startedAt < 12000) {
    try {
      const r = await fetch(versionUrl);
      if (r.ok) return proc;
    } catch (_) {}
    await new Promise((r) => setTimeout(r, 150));
  }
  try { proc.kill(); } catch (_) {}
  throw new Error(`Timed out launching Chrome CDP on port ${port}`);
}

async function stopChrome(proc) {
  if (!proc) return;
  const exited = new Promise((resolve) => {
    if (proc.exitCode !== null || proc.signalCode !== null) return resolve();
    proc.once('exit', resolve);
    setTimeout(resolve, 4000);
  });
  try { proc.kill('SIGTERM'); } catch (_) {}
  await exited;
  await new Promise((r) => setTimeout(r, 300));
}

async function waitForCondition(cdp, jsExpr, timeoutMs = 10000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const ok = await cdp.evaluate(`Boolean(${jsExpr})`);
      if (ok) return true;
    } catch (_) {}
    await new Promise((r) => setTimeout(r, 150));
  }
  const url = await cdp.evaluate('window.location.href').catch(() => 'unknown');
  throw new Error(`Timed out waiting for: ${jsExpr} (url=${url})`);
}

async function openTabWithApi(port, url, apiBaseUrl, options = {}) {
  const tabRes = await fetch(`http://127.0.0.1:${port}/json/new?about:blank`, { method: 'PUT' });
  const tab = await tabRes.json();
  const cdp = new CDPClient(tab.webSocketDebuggerUrl);
  await cdp.connect();
  await cdp.send('Page.enable');
  await cdp.send('Runtime.enable');

  if (options.mobile) {
    await cdp.send('Emulation.setDeviceMetricsOverride', {
      width: 390,
      height: 844,
      deviceScaleFactor: 2,
      mobile: true
    });
    await cdp.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });
  }

  await cdp.send('Page.addScriptToEvaluateOnNewDocument', {
    source: `window.SCRIPTORA_API_BASE = ${JSON.stringify(apiBaseUrl)};`
  });

  await cdp.send('Page.navigate', { url });

  await waitForCondition(cdp, `
    Boolean(document.getElementById('form-signin')) ||
    Boolean(document.getElementById('btn-new-screenplay-card')) ||
    Boolean(document.getElementById('editor-canvas')) ||
    Boolean(document.getElementById('welcome-hero')) ||
    Boolean(document.querySelector('[data-route="/workspace"]'))
  `, 12000);

  return cdp;
}

async function registerUser(cdp, name, email, password) {
  await waitForCondition(cdp, `document.getElementById('tab-register') && document.getElementById('form-register')`);
  await cdp.evaluate(`document.getElementById('tab-register').click()`);
  await waitForCondition(cdp, `!document.getElementById('flow-register').classList.contains('hidden')`);
  await cdp.evaluate(`(() => {
    document.getElementById('reg-name').value = ${JSON.stringify(name)};
    document.getElementById('reg-email').value = ${JSON.stringify(email)};
    document.getElementById('reg-password').value = ${JSON.stringify(password)};
    document.getElementById('form-register').dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
  })()`);
  await waitForCondition(cdp, `(window.location.pathname.includes('/welcome') || window.location.hash.includes('/welcome') || document.getElementById('btn-new-screenplay-card') || document.body.innerText.includes('Create Your First Screenplay'))`, 10000);
}

async function loginUser(cdp, email, password) {
  await waitForCondition(cdp, `document.getElementById('form-signin')`);
  await cdp.evaluate(`(() => {
    document.getElementById('signin-email').value = ${JSON.stringify(email)};
    document.getElementById('signin-password').value = ${JSON.stringify(password)};
    document.getElementById('form-signin').dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
  })()`);
  await waitForCondition(cdp, `(window.location.pathname.includes('/welcome') || window.location.pathname.includes('/workspace') || window.location.hash.includes('/welcome') || document.getElementById('btn-new-screenplay-card'))`, 10000);
}

async function createAndOpenScriptFromWelcomeOrWorkspace(cdp, title) {
  // Navigate to workspace if on welcome
  await cdp.evaluate(`window.scriptoraRouter ? window.scriptoraRouter.navigate('/workspace') : (window.location.hash = '#/workspace')`);
  await waitForCondition(cdp, `document.getElementById('btn-new-screenplay-card') || document.getElementById('btn-create-script')`, 10000);
  await cdp.evaluate(`(document.getElementById('btn-new-screenplay-card') || document.getElementById('btn-new-script')).click()`);
  await waitForCondition(cdp, `document.getElementById('new-script-modal') && !document.getElementById('new-script-modal').classList.contains('hidden')`, 8000);
  await cdp.evaluate(`(() => {
    document.getElementById('new-script-title').value = ${JSON.stringify(title)};
    document.getElementById('form-new-script').dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
  })()`);
  await waitForCondition(cdp, `document.getElementById('screenplay-pages-container')`, 10000);
}

async function runTests() {
  const apiBaseUrl = await startApiServer();
  const { server: staticServer, baseUrl } = await startStaticServer();
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'scriptora-e2e-'));
  const dirPhoneA = path.join(tempRoot, 'aravind-phone');
  const dirTabletA = path.join(tempRoot, 'aravind-tablet');
  const dirPhoneB = path.join(tempRoot, 'fayzul-phone');
  const dirMobileA = path.join(tempRoot, 'aravind-mobile');
  [dirPhoneA, dirTabletA, dirPhoneB, dirMobileA].forEach((d) => fs.mkdirSync(d, { recursive: true }));

  const procs = [];
  const cdps = [];

  try {
    console.log(`[E2E] API=${apiBaseUrl} | App=${baseUrl}`);

    // Launch Device 1 (Aravind Phone Desktop for Selection/Paste + Auth) & Device 2 (Aravind Tablet) & Device 3 (Fayzul)
    const chromePhoneA = await launchChrome(dirPhoneA, 9321);
    procs.push(chromePhoneA);
    const chromeTabletA = await launchChrome(dirTabletA, 9322);
    procs.push(chromeTabletA);
    const chromePhoneB = await launchChrome(dirPhoneB, 9323);
    procs.push(chromePhoneB);

    // ------------------------------------------------------------------
    // TEST A: Fresh Tablet MUST start unauthenticated on #/auth (No leak)
    // ------------------------------------------------------------------
    const cdpTablet = await openTabWithApi(9322, baseUrl, apiBaseUrl);
    cdps.push(cdpTablet);
    const tabletLocInit = await cdpTablet.evaluate('window.location.pathname + window.location.hash');
    assert.ok(tabletLocInit.includes('/auth'), `Fresh tablet must open on /auth, got ${tabletLocInit}`);
    const tabletHasSignIn = await cdpTablet.evaluate(`Boolean(document.getElementById('form-signin'))`);
    assert.ok(tabletHasSignIn, 'Fresh tablet must render Sign In form');
    const authUiAudit = await cdpTablet.evaluate(`(() => {
      const hasGoogleSignIn = Boolean(document.getElementById('btn-google-login'));
      const gotoCreateLink = document.getElementById('link-goto-create-account');
      const hasGotoCreateLink = Boolean(gotoCreateLink);
      gotoCreateLink?.click();
      const createVisibleAfterLink = !document.getElementById('flow-register')?.classList.contains('hidden');
      document.getElementById('tab-register')?.click();
      const hasGoogleRegister = Boolean(document.getElementById('btn-google-register'));
      document.getElementById('tab-otp')?.click();
      const otpCountry = document.getElementById('otp-country-code')?.value;
      const hasSendOtp = Boolean(document.getElementById('btn-send-otp'));
      const hasRecaptcha = Boolean(document.getElementById('recaptcha-container'));
      document.getElementById('tab-signin')?.click();
      document.getElementById('btn-forgot-pw')?.click();
      const recoveryVisible = !document.getElementById('flow-recovery')?.classList.contains('hidden');
      document.getElementById('btn-recovery-back')?.click();
      return { hasGoogleSignIn, hasGotoCreateLink, createVisibleAfterLink, hasGoogleRegister, otpCountry, hasSendOtp, hasRecaptcha, recoveryVisible };
    })()`);
    assert.ok(
      authUiAudit.hasGoogleSignIn &&
      authUiAudit.hasGotoCreateLink &&
      authUiAudit.createVisibleAfterLink &&
      authUiAudit.hasGoogleRegister &&
      authUiAudit.otpCountry === '+91' &&
      authUiAudit.hasSendOtp &&
      authUiAudit.hasRecaptcha &&
      authUiAudit.recoveryVisible,
      `Multi-provider auth UI elements must all be present (${JSON.stringify(authUiAudit)})`
    );
    console.log('✓ 1. Fresh device starts strictly unauthenticated on /auth with Google Create-ID, 2-stage +91 Phone OTP & Recovery UI');

    // ------------------------------------------------------------------
    // TEST B: Aravind registers on Phone -> creates screenplay
    // ------------------------------------------------------------------
    const cdpPhoneA = await openTabWithApi(9321, baseUrl, apiBaseUrl);
    cdps.push(cdpPhoneA);
    await registerUser(cdpPhoneA, 'Aravind Writer', 'aravind@scriptora.dev', 'SecretPass123!');
    await createAndOpenScriptFromWelcomeOrWorkspace(cdpPhoneA, 'Neon Rain');

    // ------------------------------------------------------------------
    // TEST C: Tablet STILL unauthenticated after Aravind registers on Phone!
    // ------------------------------------------------------------------
    await cdpTablet.evaluate(`window.location.reload()`);
    await waitForCondition(cdpTablet, `document.getElementById('form-signin')`, 8000);
    const tabletUserBefore = await cdpTablet.evaluate(`localStorage.getItem('scriptora_user')`);
    assert.equal(tabletUserBefore, null, 'Unauthenticated tablet must never receive Aravind cached user');
    console.log('✓ 2. Unauthenticated second device does not auto-load another device user');

    // ------------------------------------------------------------------
    // TEST D: Long Multi-Page Paste (80+ lines, zero truncation) & No Custom Toolbar
    // ------------------------------------------------------------------
    const longBlocks = [];
    for (let i = 1; i <= 32; i++) {
      longBlocks.push(`INT. RAINY ALLEY_${i} - NIGHT`);
      longBlocks.push(`DETECTIVE LINE_${i} checks the evidence carefully under streetlamps.`);
      longBlocks.push(`ARAVIND_${i}`);
      longBlocks.push(`(quietly)`);
      longBlocks.push(`Dialogue line number ${i} must never be truncated after paste.`);
    }
    const longPasteText = longBlocks.join('\n');

    await cdpPhoneA.evaluate(`(() => {
      const container = document.getElementById('screenplay-pages-container');
      const firstBlock = container.querySelector('.screenplay-block');
      const ed = firstBlock.querySelector('.screenplay-block-text') || firstBlock;
      ed.focus();
      const dt = new DataTransfer();
      dt.setData('text/plain', ${JSON.stringify(longPasteText)});
      const ev = new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData: dt });
      container.dispatchEvent(ev);
    })()`);

    await waitForCondition(cdpPhoneA, `document.querySelectorAll('.screenplay-page-sheet').length >= 2`, 8000);

    const pasteAudit = await cdpPhoneA.evaluate(`(() => {
      const customToolbar = document.getElementById('screenplay-multi-selection-bar');
      const sheets = Array.from(document.querySelectorAll('.screenplay-page-sheet'));
      const fullText = document.getElementById('screenplay-pages-container')?.innerText || '';
      const ceCount = document.querySelectorAll('#screenplay-pages-container [contenteditable="false"]').length;
      const containerCE = document.getElementById('screenplay-pages-container')?.getAttribute('contenteditable');
      return {
        hasCustomToolbar: Boolean(customToolbar),
        sheetCount: sheets.length,
        hasFirstMarker: fullText.includes('INT. RAINY ALLEY_1 - NIGHT'),
        hasMidMarker: fullText.includes('Dialogue line number 16 must never be truncated after paste.'),
        hasLastMarker: fullText.includes('Dialogue line number 32 must never be truncated after paste.'),
        ceFalseCount: ceCount,
        containerCE
      };
    })()`);

    assert.equal(pasteAudit.hasCustomToolbar, false, 'Custom floating clipboard toolbar must NOT exist');
    assert.equal(pasteAudit.containerCE, 'true', 'Pages container must be one unified contenteditable=true surface');
    assert.equal(pasteAudit.ceFalseCount, 0, 'No contenteditable=false islands allowed inside editable pages container');
    assert.ok(pasteAudit.sheetCount >= 2, `Large paste must paginate across >= 2 A4 pages (got ${pasteAudit.sheetCount})`);
    assert.ok(pasteAudit.hasFirstMarker && pasteAudit.hasMidMarker && pasteAudit.hasLastMarker, '100% of pasted lines (first, middle, last) must be preserved');
    console.log(`✓ 3. Long multi-page paste preserved 100% of content across ${pasteAudit.sheetCount} A4 pages with 0 contenteditable=false islands and no custom toolbar`);

    // ------------------------------------------------------------------
    // TEST E: Continuous Document-Wide Selection (Drag across lines & Page 1 -> Page 2 + Ctrl+A + Shift+Arrows)
    // ------------------------------------------------------------------
    const dragCoords = await cdpPhoneA.evaluate(`(() => {
      const sheets = Array.from(document.querySelectorAll('.screenplay-page-sheet'));
      const p1Block = sheets[0].querySelector('.screenplay-block');
      const p2Blocks = sheets[1].querySelectorAll('.screenplay-block');
      const p2Target = p2Blocks[Math.min(4, p2Blocks.length - 1)];
      p1Block.scrollIntoView({ block: 'center' });
      const r1 = p1Block.getBoundingClientRect();
      return {
        x1: Math.round(r1.left + 14),
        y1: Math.round(r1.top + 8)
      };
    })()`);

    // Real mouse drag from start of Page 1 down across multiple lines
    await cdpPhoneA.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: dragCoords.x1, y: dragCoords.y1, button: 'left', clickCount: 1 });
    await cdpPhoneA.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: dragCoords.x1 + 120, y: dragCoords.y1 + 260, button: 'left' });
    await cdpPhoneA.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: dragCoords.x1 + 120, y: dragCoords.y1 + 260, button: 'left', clickCount: 1 });

    const mouseDragRes = await cdpPhoneA.evaluate(`(() => {
      const sel = window.getSelection();
      const text = sel ? sel.toString() : '';
      const bar = document.getElementById('screenplay-multi-selection-bar');
      return {
        length: text.length,
        lines: text.split(/\\n+/).filter(Boolean).length,
        hasBar: Boolean(bar),
        isCollapsed: sel ? sel.isCollapsed : true
      };
    })()`);
    assert.equal(mouseDragRes.isCollapsed, false, 'Mouse drag across lines must produce non-collapsed selection');
    assert.ok(mouseDragRes.lines >= 4, `Mouse drag must span across multiple blocks/lines (got ${mouseDragRes.lines} lines, len=${mouseDragRes.length})`);
    assert.equal(mouseDragRes.hasBar, false, 'Selection must not spawn removed custom toolbar');
    console.log(`✓ 4. Continuous mouse drag selected ${mouseDragRes.lines} blocks (${mouseDragRes.length} chars) without custom toolbar`);

    // Cross-page selection from Page 1 block into Page 2 block + Ctrl+A Select All
    const crossPageSel = await cdpPhoneA.evaluate(`(() => {
      const sheets = Array.from(document.querySelectorAll('.screenplay-page-sheet'));
      const firstP1 = sheets[0].querySelector('.screenplay-block');
      const lastP2 = Array.from(sheets[1].querySelectorAll('.screenplay-block')).pop();
      const range = document.createRange();
      range.setStart(firstP1.firstChild || firstP1, 0);
      const lastTxt = lastP2.lastChild || lastP2;
      range.setEnd(lastTxt, lastTxt.nodeType === 3 ? lastTxt.textContent.length : 0);
      const sel = window.getSelection();
      sel.removeAllRanges();
      sel.addRange(range);
      const selectedStr = sel.toString();
      return {
        hasP1: selectedStr.includes('RAINY ALLEY_1'),
        hasP2: selectedStr.includes(lastP2.innerText.trim().slice(0, 12)),
        len: selectedStr.length
      };
    })()`);
    assert.ok(crossPageSel.hasP1 && crossPageSel.hasP2, `Cross-page selection must span Page 1 to Page 2 (len=${crossPageSel.len})`);
    console.log(`✓ 5. Cross-page selection spans continuously from Page 1 into Page 2 (${crossPageSel.len} chars)`);

    // Verify native Ctrl+A Select All
    await cdpPhoneA.send('Input.dispatchKeyEvent', { type: 'keyDown', modifiers: 2, key: 'a', code: 'KeyA', windowsVirtualKeyCode: 65 });
    await cdpPhoneA.send('Input.dispatchKeyEvent', { type: 'keyUp', modifiers: 2, key: 'a', code: 'KeyA', windowsVirtualKeyCode: 65 });
    const selectAllAudit = await cdpPhoneA.evaluate(`(() => {
      const sel = window.getSelection();
      const txt = sel ? sel.toString() : '';
      return {
        len: txt.length,
        hasStart: txt.includes('RAINY ALLEY_1'),
        hasEnd: txt.includes('Dialogue line number 32')
      };
    })()`);
    assert.ok(selectAllAudit.hasStart && selectAllAudit.hasEnd, 'Ctrl+A must select entire document from Block 1 Page 1 to final Block');
    console.log(`✓ 6. Ctrl+A Select All selects full multi-page screenplay (${selectAllAudit.len} chars)`);

    // Verify Undo reverts multi-page paste and Redo restores it
    await cdpPhoneA.send('Input.dispatchKeyEvent', { type: 'keyDown', modifiers: 2, key: 'z', code: 'KeyZ', windowsVirtualKeyCode: 90 });
    await cdpPhoneA.send('Input.dispatchKeyEvent', { type: 'keyUp', modifiers: 2, key: 'z', code: 'KeyZ', windowsVirtualKeyCode: 90 });
    await new Promise((r) => setTimeout(r, 150));
    const afterUndoText = await cdpPhoneA.evaluate(`document.getElementById('screenplay-pages-container')?.innerText || ''`);
    assert.ok(!afterUndoText.includes('Dialogue line number 32'), 'Ctrl+Z must undo multi-page paste');

    await cdpPhoneA.send('Input.dispatchKeyEvent', { type: 'keyDown', modifiers: 2, key: 'y', code: 'KeyY', windowsVirtualKeyCode: 89 });
    await cdpPhoneA.send('Input.dispatchKeyEvent', { type: 'keyUp', modifiers: 2, key: 'y', code: 'KeyY', windowsVirtualKeyCode: 89 });
    await new Promise((r) => setTimeout(r, 150));
    const afterRedoText = await cdpPhoneA.evaluate(`document.getElementById('screenplay-pages-container')?.innerText || ''`);
    assert.ok(afterRedoText.includes('Dialogue line number 32'), 'Ctrl+Y must redo multi-page paste');
    console.log('✓ 7. Undo / Redo accurately reverts and restores multi-page paste');

    // Wait for autosave -> reload -> confirm 100% persisted from cloud backend
    await waitForCondition(cdpPhoneA, `
      (document.getElementById('editor-save-status')?.textContent || '').includes('Saved') ||
      (document.getElementById('editor-save-status')?.textContent || '').includes('Autosaved')
    `, 8000);
    await cdpPhoneA.evaluate('window.location.reload()');
    await waitForCondition(cdpPhoneA, `document.querySelectorAll('#screenplay-pages-container .screenplay-page-sheet').length >= 2`, 10000);
    const reloadedDocText = await cdpPhoneA.evaluate(`document.getElementById('screenplay-pages-container')?.innerText || ''`);
    assert.ok(reloadedDocText.includes('RAINY ALLEY_1') && reloadedDocText.includes('Dialogue line number 32'), 'Full pasted screenplay must survive autosave + reload');
    console.log('✓ 8. Autosave persisted 100% of long pasted screenplay across reload');

    // ------------------------------------------------------------------
    // TEST F: Mobile Emulation Check (390x844, touch enabled, single CE container, no toolbar, paste)
    // ------------------------------------------------------------------
    const chromeMobile = await launchChrome(dirMobileA, 9324, '390,844');
    procs.push(chromeMobile);
    const cdpMobile = await openTabWithApi(9324, baseUrl, apiBaseUrl, { mobile: true });
    cdps.push(cdpMobile);
    await loginUser(cdpMobile, 'aravind@scriptora.dev', 'SecretPass123!');
    await cdpMobile.evaluate(`window.scriptoraRouter.navigate('/workspace')`);
    await waitForCondition(cdpMobile, `document.body.innerText.includes('Neon Rain')`, 10000);
    await cdpMobile.evaluate(`document.querySelector('[data-script-id]')?.click() || document.querySelector('a[href*="/editor/"]')?.click()`);
    await waitForCondition(cdpMobile, `document.querySelectorAll('#screenplay-pages-container .screenplay-page-sheet').length >= 2`, 10000);
    const mobileAudit = await cdpMobile.evaluate(`(() => {
      const container = document.getElementById('screenplay-pages-container');
      const fullText = container?.innerText || '';
      const hasOverflow = document.documentElement.scrollWidth > window.innerWidth + 2;
      return {
        ce: container?.getAttribute('contenteditable'),
        hasBar: Boolean(document.getElementById('screenplay-multi-selection-bar')),
        hasOverflow,
        syncedOnMobile: fullText.includes('Dialogue line number 32')
      };
    })()`);
    assert.equal(mobileAudit.ce, 'true', 'Mobile editor must use unified contenteditable=true surface');
    assert.equal(mobileAudit.hasBar, false, 'Mobile editor must NOT render custom clipboard toolbar');
    assert.equal(mobileAudit.hasOverflow, false, 'Mobile editor must have zero horizontal overflow');
    assert.ok(mobileAudit.syncedOnMobile, 'Mobile device logging into Aravind account must sync Neon Rain content from cloud');
    console.log('✓ 9. Mobile viewport (390x844 touch): zero horizontal overflow, unified contenteditable surface, cloud sync verified');

    // ------------------------------------------------------------------
    // TEST G: Aravind logs in on Tablet -> sees Neon Rain! Fayzul registers -> 0 Aravind scripts!
    // ------------------------------------------------------------------
    await loginUser(cdpTablet, 'aravind@scriptora.dev', 'SecretPass123!');
    await cdpTablet.evaluate(`window.scriptoraRouter.navigate('/workspace')`);
    await waitForCondition(cdpTablet, `document.body.innerText.includes('Neon Rain')`, 8000);
    console.log('✓ 10. Signing into Aravind account on Tablet restores Neon Rain');

    const cdpFayzul = await openTabWithApi(9323, baseUrl, apiBaseUrl);
    cdps.push(cdpFayzul);
    await registerUser(cdpFayzul, 'Fayzul Director', 'fayzul@scriptora.dev', 'FayzulPass456!');
    await cdpFayzul.evaluate(`window.scriptoraRouter.navigate('/workspace')`);
    await waitForCondition(cdpFayzul, `document.getElementById('btn-new-screenplay-card') || document.body.innerText.includes('No Screenplays')`, 8000);
    const fayzulWorkspace = await cdpFayzul.evaluate(`document.body.innerText`);
    assert.ok(!fayzulWorkspace.includes('Neon Rain'), 'Fayzul workspace must NEVER contain Aravind Neon Rain screenplay');
    console.log('✓ 11. Fayzul account strictly isolated from Aravind workspace');

    // ------------------------------------------------------------------
    // TEST H: Sign Out on Tablet revokes JWT + redirects to /auth + preserves Aravind script for re-login
    // ------------------------------------------------------------------
    const tabletOldToken = await cdpTablet.evaluate(`localStorage.getItem('scriptora_auth_token')`);
    assert.ok(tabletOldToken, 'Tablet must hold signed JWT before Sign Out');
    await cdpTablet.evaluate(`window.scriptoraRouter.navigate('/profile')`);
    await waitForCondition(cdpTablet, `document.getElementById('btn-trigger-signout')`, 8000);
    const profileConnAudit = await cdpTablet.evaluate(`(() => ({
      hasGoogleLinkBtn: Boolean(document.getElementById('btn-link-google-account')),
      hasPhoneLinkBtn: Boolean(document.getElementById('btn-link-phone-account')),
      hasConnectionsSection: document.body.innerText.toUpperCase().includes('ACCOUNT CONNECTIONS'),
      hasCanonicalId: Boolean(document.querySelector('[title="Canonical SCRIPTORA Account ID"]')?.textContent?.trim())
    }))()`);
    assert.ok(
      profileConnAudit.hasGoogleLinkBtn &&
      profileConnAudit.hasPhoneLinkBtn &&
      profileConnAudit.hasConnectionsSection &&
      profileConnAudit.hasCanonicalId,
      `Profile must render Account Connections UI and canonical Account ID (${JSON.stringify(profileConnAudit)})`
    );
    await cdpTablet.evaluate(`document.getElementById('btn-trigger-signout').click()`);
    await waitForCondition(cdpTablet, `!document.getElementById('action-modal').classList.contains('hidden')`, 5000);
    await cdpTablet.evaluate(`document.getElementById('action-modal-confirm').click()`);
    await waitForCondition(cdpTablet, `(window.location.pathname.includes('/auth') || window.location.hash.includes('/auth')) && document.getElementById('form-signin')`, 8000);

    // Verify revoked JWT cannot hit /api/scripts!
    const revokedRes = await fetch(`${apiBaseUrl}/scripts`, {
      headers: { Authorization: `Bearer ${tabletOldToken}` }
    });
    assert.equal(revokedRes.status, 401, 'Signed-out JWT must be revoked server-side (401)');

    // Reload Tablet -> must remain signed out on /auth
    await cdpTablet.evaluate('window.location.reload()');
    await waitForCondition(cdpTablet, `(window.location.pathname.includes('/auth') || window.location.hash.includes('/auth')) && document.getElementById('form-signin')`, 8000);

    // Sign back in on Tablet -> Neon Rain is still preserved!
    await loginUser(cdpTablet, 'aravind@scriptora.dev', 'SecretPass123!');
    await cdpTablet.evaluate(`window.scriptoraRouter.navigate('/workspace')`);
    await waitForCondition(cdpTablet, `document.body.innerText.includes('Neon Rain')`, 8000);
    console.log('✓ 12. Sign Out revokes token server-side, clears tablet session across reload, and preserves Aravind cloud scripts');

    // ------------------------------------------------------------------
    // TEST H2: Storyboard Shot Creation, Upload & AI Modal (no API_BASE_URL ReferenceError)
    // ------------------------------------------------------------------
    await cdpTablet.evaluate(`(async () => {
      const token = localStorage.getItem('scriptora_auth_token');
      const scriptsRes = await fetch(${JSON.stringify(apiBaseUrl)} + '/scripts', {
        headers: { Authorization: 'Bearer ' + token }
      });
      const scriptsData = await scriptsRes.json();
      const script = scriptsData.scripts.find(s => s.title === 'Neon Rain');
      const tinyPngBase64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
      const uploadRes = await fetch(${JSON.stringify(apiBaseUrl)} + '/production/' + script.id + '/storyboard/upload', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token },
        body: JSON.stringify({ imageData: 'data:image/png;base64,' + tinyPngBase64, extension: 'png' })
      });
      if (!uploadRes.ok) throw new Error('Failed uploading storyboard image: ' + uploadRes.status);
      const uploaded = await uploadRes.json();
      const scenesRes = await fetch(${JSON.stringify(apiBaseUrl)} + '/production/' + script.id + '/scenes', {
        headers: { Authorization: 'Bearer ' + token }
      });
      const scenesData = await scenesRes.json().catch(() => ({}));
      const targetSceneId = scenesData?.scenes?.[0]?.id || 'scene-1';
      const addRes = await fetch(${JSON.stringify(apiBaseUrl)} + '/production/' + script.id + '/storyboard/' + encodeURIComponent(targetSceneId) + '/shots', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token },
        body: JSON.stringify({
          shotNumber: '1A',
          title: 'Tree Bird Shot',
          prompt: 'A bird sitting on the branch of a tree',
          imageUrl: uploaded.persistentUrl || uploaded.imageUrl,
          provider: 'pollinations-flux'
        })
      });
      if (!addRes.ok) throw new Error('Failed adding storyboard shot: ' + addRes.status);
      window.__e2eUploadedFilename = uploaded.filename || String(uploaded.imageUrl || '').split('/').pop().split('?')[0];
      window.scriptoraRouter.navigate('/production/storyboard?scriptId=' + encodeURIComponent(script.id) + '&sceneId=' + encodeURIComponent(targetSceneId));
    })()`);
    await waitForCondition(cdpTablet, `document.body.innerText.includes('Tree Bird Shot')`, 10000);
    // Test AI Generate Shot modal directly with Built-in Concept provider as well
    await cdpTablet.evaluate(`(() => {
      const addBtn = document.getElementById('btn-add-shot');
      if (addBtn) addBtn.click();
    })()`);
    await waitForCondition(cdpTablet, `document.getElementById('modal-btn-generate-action')`, 5000);
    await cdpTablet.evaluate(`document.getElementById('modal-btn-generate-action').click()`);
    await waitForCondition(cdpTablet, `document.getElementById('ai-generate-modal') && !document.getElementById('ai-generate-modal').classList.contains('hidden')`, 5000);
    await cdpTablet.evaluate(`(() => {
      const sel = document.getElementById('gen-provider-select');
      if (sel && Array.from(sel.options).some(o => o.value === 'scriptora-concept')) {
        sel.value = 'scriptora-concept';
        sel.dispatchEvent(new Event('change', { bubbles: true }));
      }
      const promptEl = document.getElementById('gen-prompt-input');
      if (promptEl) promptEl.value = 'A bird sitting on the branch of a tree';
      document.getElementById('gen-btn-start')?.click();
    })()`);
    await waitForCondition(cdpTablet, `document.getElementById('ai-generate-modal')?.classList.contains('hidden') || (document.getElementById('gen-error-alert') && !document.getElementById('gen-error-alert').classList.contains('hidden'))`, 10000);
    const sbImgCheck = await cdpTablet.evaluate(`(() => {
      const errAlertText = document.getElementById('gen-error-message')?.innerText || '';
      const imgs = Array.from(document.querySelectorAll('img')).map(i => ({ src: i.src, ok: i.complete && i.naturalWidth > 0 })).filter(x => x.src.includes(window.__e2eUploadedFilename));
      const errVisible = document.body.innerText.includes('API_BASE_URL is not defined') || errAlertText.includes('API_BASE_URL');
      return { imgs, errVisible, errAlertText };
    })()`);
    assert.equal(sbImgCheck.errVisible, false, 'Storyboard UI must NEVER throw API_BASE_URL is not defined: ' + sbImgCheck.errAlertText);
    assert.ok(sbImgCheck.imgs.length > 0 && sbImgCheck.imgs[0].src.startsWith(apiBaseUrl.replace(/\/api$/, '')), `Server storyboard image URL must resolve against API base URL (got ${JSON.stringify(sbImgCheck.imgs)})`);
    assert.equal(sbImgCheck.imgs[0].ok, true, 'Resolved server storyboard image URL must load cleanly from backend');
    console.log('✓ 13. Storyboard server image URL resolves and loads cleanly without API_BASE_URL ReferenceError');

    // ------------------------------------------------------------------
    // TEST I: Account Deletion permanently removes account + revokes session
    // ------------------------------------------------------------------
    await cdpFayzul.evaluate(`window.scriptoraRouter.navigate('/profile')`);
    await waitForCondition(cdpFayzul, `document.getElementById('btn-trigger-delete-acc')`, 8000);
    const fayzulToken = await cdpFayzul.evaluate(`localStorage.getItem('scriptora_auth_token')`);
    await cdpFayzul.evaluate(`document.getElementById('btn-trigger-delete-acc').click()`);
    await waitForCondition(cdpFayzul, `!document.getElementById('action-modal').classList.contains('hidden')`, 5000);
    await cdpFayzul.evaluate(`(() => {
      document.getElementById('action-modal-phrase-input').value = 'DELETE MY ACCOUNT';
      document.getElementById('action-modal-confirm').click();
    })()`);
    await waitForCondition(cdpFayzul, `(window.location.pathname.includes('/auth') || window.location.hash.includes('/auth')) && document.getElementById('form-signin')`, 8000);

    const deletedMeRes = await fetch(`${apiBaseUrl}/auth/me`, {
      headers: { Authorization: `Bearer ${fayzulToken}` }
    });
    const deletedMeBody = await deletedMeRes.json();
    assert.equal(deletedMeBody.user, null, 'Deleted account token must no longer authenticate /auth/me');

    const loginDeletedRes = await fetch(`${apiBaseUrl}/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'fayzul@scriptora.dev', password: 'FayzulPass456!' })
    });
    assert.equal(loginDeletedRes.status, 401, 'Deleted account credentials must not log back in');
    console.log('✓ 14. Account Deletion permanently deletes account, rejects old JWT and old credentials');

    console.log('\n🎉 ALL E2E CHROME CDP DESKTOP, MOBILE, CLIPBOARD, SELECTION, AND MULTI-DEVICE AUTH TESTS PASSED!');
  } finally {
    cdps.forEach((c) => c.close());
    for (const p of procs) {
      await stopChrome(p);
    }
    try { staticServer.close(); } catch (_) {}
    try { apiServer.close(); } catch (_) {}
    try { fs.rmSync(tempRoot, { recursive: true, force: true }); } catch (_) {}
  }
}

runTests().catch((err) => {
  console.error('E2E Test Failed:', err);
  process.exit(1);
});
