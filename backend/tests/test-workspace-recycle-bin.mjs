import assert from 'assert';
import http from 'http';
import { PDFDocument, StandardFonts } from 'pdf-lib';
import { server } from '../app/server.js';
import { db, resetInMemoryDb, hydrateScriptPayload } from '../app/models/db.js';
import * as authService from '../app/auth/authService.js';
import * as scriptService from '../app/services/scriptService.js';
import * as screenplayService from '../app/services/screenplayService.js';
import * as storyboardService from '../app/services/storyboardService.js';
import * as productionService from '../app/services/productionService.js';

let baseUrl = '';

function request(urlPath, { method = 'GET', body = null, headers = {}, token = null } = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request(`${baseUrl}${urlPath}`, {
      method,
      headers: {
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
        ...(body && !Buffer.isBuffer(body) ? { 'Content-Type': 'application/json' } : {}),
        ...headers
      }
    }, (res) => {
      let data = '';
      res.on('data', chunk => { data += chunk; });
      res.on('end', () => {
        try {
          resolve({ status: res.statusCode, body: data ? JSON.parse(data) : {} });
        } catch {
          resolve({ status: res.statusCode, body: data });
        }
      });
    });
    req.on('error', reject);
    if (body) {
      req.write(Buffer.isBuffer(body) ? body : JSON.stringify(body));
    }
    req.end();
  });
}

async function runTests() {
  resetInMemoryDb();
  const listener = server.listen(0, '127.0.0.1');
  await new Promise(resolve => listener.once('listening', resolve));
  const addr = listener.address();
  baseUrl = `http://127.0.0.1:${addr.port}/api`;

  let tokenA = null;
  let tokenB = null;
  try {
    const suffix = `${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
    console.log('1. Registering User A and User B...');
    const regA = await request('/auth/register', {
      method: 'POST',
      body: { name: 'Writer A', email: `writera_${suffix}@scriptora.studio`, password: 'password123' }
    });
    assert.strictEqual(regA.status, 201);
    tokenA = regA.body.user.token;
    const userA = regA.body.user;

    const regB = await request('/auth/register', {
      method: 'POST',
      body: { name: 'Writer B', email: `writerb_${suffix}@scriptora.studio`, password: 'password123' }
    });
    assert.strictEqual(regB.status, 201);
    tokenB = regB.body.user.token;

    console.log('2. Creating regular script & importing screenplay PDF via HTTP...');
    const createRes = await request('/scripts', {
      method: 'POST',
      token: tokenA,
      body: { title: 'Original Thriller', format: 'Feature', genre: 'Thriller' }
    });
    assert.strictEqual(createRes.status, 201);
    const regularId = createRes.body.script.id;

    // Create a PDF to import
    const doc = await PDFDocument.create();
    const courier = await doc.embedFont(StandardFonts.Courier);
    const p1 = doc.addPage([612, 792]);
    p1.drawText('THE GLASS HARBOR', { x: 220, y: 500, size: 16, font: courier });
    p1.drawText('Written by', { x: 260, y: 460, size: 12, font: courier });
    p1.drawText('Writer A', { x: 262, y: 440, size: 12, font: courier });
    const p2 = doc.addPage([612, 792]);
    p2.drawText('INT. PIER 9 - NIGHT', { x: 108, y: 700, size: 12, font: courier });
    p2.drawText('Fog rolls over the wooden planks.', { x: 108, y: 675, size: 12, font: courier });
    p2.drawText('CLAIRE', { x: 250, y: 645, size: 12, font: courier });
    p2.drawText('Did the boat leave without us?', { x: 180, y: 628, size: 12, font: courier });
    const pdfBuffer = Buffer.from(await doc.save());

    const parseRes = await request('/scripts/import-pdf/parse?filename=glass_harbor.pdf', {
      method: 'POST',
      token: tokenA,
      headers: { 'Content-Type': 'application/pdf' },
      body: pdfBuffer
    });
    assert.strictEqual(parseRes.status, 200);
    assert(parseRes.body.previewToken);

    const confirmRes = await request('/scripts/import-pdf/confirm', {
      method: 'POST',
      token: tokenA,
      body: { previewToken: parseRes.body.previewToken, format: 'Feature', genre: 'Drama' }
    });
    assert.strictEqual(confirmRes.status, 201);
    const pdfScriptId = confirmRes.body.script.id;

    // Attach breakdown + storyboard shot to imported PDF script
    productionService.createBreakdownItem(pdfScriptId, { sceneNumber: 1, category: 'Props', name: 'Brass Lantern' });
    storyboardService.addShot(pdfScriptId, 'scene-1', { shotNumber: '1A', framing: 'Wide Shot', visualPrompt: 'Foggy pier' });

    console.log('3. Soft-deleting imported PDF script -> cascades screenplay & connected production items into Recycle Bins...');
    const delRes = await request(`/scripts/${pdfScriptId}`, { method: 'DELETE', token: tokenA });
    assert.strictEqual(delRes.status, 200);
    assert.strictEqual(delRes.body.softDeleted, true);

    const activeList = await request('/scripts', { token: tokenA });
    assert.strictEqual(activeList.body.scripts.length, 1);
    assert.strictEqual(activeList.body.scripts[0].id, regularId);
    assert.strictEqual(activeList.body.scripts[0].isCurrentDraft, true, 'Remaining active script promoted to current draft');

    const rbListA = await request('/scripts/recycle-bin', { token: tokenA });
    assert.strictEqual(rbListA.status, 200);
    assert.strictEqual(rbListA.body.items.length, 1);
    assert.strictEqual(rbListA.body.items[0].id, pdfScriptId);
    assert.strictEqual(rbListA.body.items[0].importedFromPdf, true);

    // Connected Ecosystem: Storyboard and Breakdown items enter their respective Recycle Bins cleanly
    const sbRb = await request(`/production/${pdfScriptId}/storyboard/recycle-bin`, { token: tokenA });
    assert.strictEqual(sbRb.body.items.length, 1, 'Associated storyboard enters Storyboard Recycle Bin');
    const bkRb = await request(`/production/${pdfScriptId}/recycle-bin?moduleType=breakdown`, { token: tokenA });
    assert.strictEqual(bkRb.body.items.length, 1, 'Associated breakdown enters Breakdown Recycle Bin');

    console.log('4. Verifying User B isolation & cloud shard reload fidelity...');
    const rbListB = await request('/scripts/recycle-bin', { token: tokenB });
    assert.strictEqual(rbListB.body.items.length, 0, 'User B cannot see User A deleted scripts');
    const stealRestore = await request(`/scripts/${pdfScriptId}/recycle-bin/restore`, { method: 'POST', token: tokenB });
    assert.strictEqual(stealRestore.status, 403, 'User B forbidden from restoring User A script');
    const stealPerm = await request(`/scripts/recycle-bin/${pdfScriptId}`, { method: 'DELETE', token: tokenB });
    assert.strictEqual(stealPerm.status, 403, 'User B forbidden from permanently deleting User A script');

    // Simulate backend shard hydration across devices
    const snapshot = {
      script: JSON.parse(JSON.stringify(scriptService.getScript(pdfScriptId))),
      screenplay: JSON.parse(JSON.stringify(screenplayService.getScreenplay(pdfScriptId)))
    };
    assert.strictEqual(snapshot.script.inRecycleBin, true);
    hydrateScriptPayload(snapshot);
    assert.strictEqual(scriptService.getScriptRecycleBinForUser(userA).length, 1);

    console.log('5. Restoring script from Workspace Recycle Bin -> preserves scenes, title page, assets, breakdown...');
    const restoreRes = await request(`/scripts/${pdfScriptId}/recycle-bin/restore`, {
      method: 'POST',
      token: tokenA
    });
    assert.strictEqual(restoreRes.status, 200);
    assert.strictEqual(restoreRes.body.script.id, pdfScriptId);

    const activeAfterRestore = await request('/scripts', { token: tokenA });
    assert.strictEqual(activeAfterRestore.body.scripts.length, 2);
    const spAfterRestore = await request(`/screenplay/${pdfScriptId}`, { token: tokenA });
    assert.strictEqual(spAfterRestore.body.screenplay.titlePage.author, 'Writer A');
    assert.strictEqual(spAfterRestore.body.screenplay.scenes[0].slugline, 'INT. PIER 9 - NIGHT');
    assert.strictEqual(storyboardService.getStoryboards(pdfScriptId)[0]?.shots?.length, 1);
    assert.strictEqual(productionService.getProductionBreakdown(pdfScriptId).length, 1);

    console.log('6. Verifying Permanent Delete and Empty Bin...');
    await request(`/scripts/${pdfScriptId}`, { method: 'DELETE', token: tokenA });
    await request(`/scripts/${regularId}`, { method: 'DELETE', token: tokenA });
    assert.strictEqual((await request('/scripts/recycle-bin', { token: tokenA })).body.items.length, 2);

    const permDel = await request(`/scripts/recycle-bin/${pdfScriptId}`, { method: 'DELETE', token: tokenA });
    assert.strictEqual(permDel.status, 200);
    assert.strictEqual((await request('/scripts/recycle-bin', { token: tokenA })).body.items.length, 1);

    const emptyRes = await request('/scripts/recycle-bin/empty', { method: 'POST', token: tokenA });
    assert.strictEqual(emptyRes.status, 200);
    assert.strictEqual(emptyRes.body.deletedCount, 1);
    assert.strictEqual((await request('/scripts/recycle-bin', { token: tokenA })).body.items.length, 0);
    assert.strictEqual((await request('/scripts', { token: tokenA })).body.scripts.length, 0);

    console.log('ALL PHASE C WORKSPACE RECYCLE BIN TESTS PASSED!');
  } finally {
    if (tokenA) await request('/auth/account', { method: 'DELETE', token: tokenA, body: { confirmation: 'DELETE MY ACCOUNT' } }).catch(() => {});
    if (tokenB) await request('/auth/account', { method: 'DELETE', token: tokenB, body: { confirmation: 'DELETE MY ACCOUNT' } }).catch(() => {});
    listener.close();
  }
}

runTests().catch(err => {
  console.error('WORKSPACE RECYCLE BIN TEST FAILED:', err);
  process.exit(1);
});
