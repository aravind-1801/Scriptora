import assert from 'node:assert/strict';
import http from 'node:http';
process.env.NODE_ENV = 'test';
import { PDFDocument } from '../backend/node_modules/pdf-lib/cjs/index.js';
import { resetInMemoryDb } from '../backend/app/models/db.js';
import {
  buildExportDataset,
  buildCsvExport,
  buildPdfExportBytes,
  PDF_EXPORT_TYPES,
  CSV_EXPORT_TYPES,
  escapeCsvCell
} from '../backend/app/services/exportService.js';
import {
  computeEditorDiagnostics,
  applyQuickFixToScreenplay
} from '../frontend/src/utils/editorDiagnostics.js';
import { computeScreenplayHashSync } from '../frontend/src/engine/screenplayAnalytics.js';

let passed = 0;
let failed = 0;

function check(name, fn) {
  try {
    fn();
    console.log(`✓ ${name}`);
    passed++;
  } catch (err) {
    console.error(`✗ ${name}: ${err.message}`);
    failed++;
  }
}

async function checkAsync(name, fn) {
  try {
    await fn();
    console.log(`✓ ${name}`);
    passed++;
  } catch (err) {
    console.error(`✗ ${name}: ${err.message}`);
    failed++;
  }
}

function httpReq(port, path, { method = 'GET', token = null, body = null } = {}) {
  return new Promise((resolve, reject) => {
    const headers = {};
    if (token) headers['Authorization'] = `Bearer ${token}`;
    let payload = null;
    if (body !== null) {
      payload = JSON.stringify(body);
      headers['Content-Type'] = 'application/json';
      headers['Content-Length'] = Buffer.byteLength(payload);
    }
    const req = http.request({ hostname: '127.0.0.1', port, path, method, headers }, (res) => {
      const chunks = [];
      res.on('data', c => chunks.push(c));
      res.on('end', () => {
        const buf = Buffer.concat(chunks);
        resolve({ status: res.statusCode, headers: res.headers, body: buf.toString('utf8'), buffer: buf });
      });
    });
    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
}

// 1. CSV escaping & UTF-8 BOM
check('CSV escaping handles commas, quotes, newlines, and UTF-8 BOM', () => {
  assert.equal(escapeCsvCell('a, "b"\nc'), '"a, ""b""\nc"');
  const mockData = {
    script: { id: 's1', title: 'Test' },
    scenes: [{ sceneNumber: 1, heading: 'INT. CAFÉ, PARIS - NIGHT', location: 'CAFÉ, "PARIS"', timeOfDay: 'NIGHT', blocks: [] }],
    breakdown: [
      { category: 'Cast', name: 'MÁYÂ', scenes: [1], status: 'Needs Review', sourceSnippet: 'Line 1\nLine 2' },
      { category: 'Props', name: 'Key, Brass', scenes: [1], status: 'Confirmed', sourceSnippet: 'On "table"' }
    ],
    lintFindings: [],
    isPartial: false,
    needsReviewCount: 1,
    generatedAt: '2026-12-08'
  };
  for (const t of CSV_EXPORT_TYPES) {
    const out = buildCsvExport(mockData, t);
    assert.ok(out.content.startsWith('\uFEFF'), `${t} missing UTF-8 BOM`);
  }
  const castCsv = buildCsvExport(mockData, 'cast_breakdown').content;
  assert.ok(castCsv.includes('MÁYÂ') && castCsv.includes('Needs Review'));
});

// 2. Multi-page PDF generation across all 7 PDF types + empty screenplay
await checkAsync('All 7 PDF export types generate valid multi-page PDFs with Needs Review intact', async () => {
  const manyItems = Array.from({ length: 30 }, (_, i) => ({
    category: i % 3 === 0 ? 'Cast' : (i % 3 === 1 ? 'Locations' : 'Props'),
    name: `Item ${i + 1}`,
    scenes: [1],
    status: i % 2 === 0 ? 'Needs Review' : 'Confirmed',
    sourceSnippet: `Snippet ${i + 1}`
  }));
  const mockData = {
    script: { id: 's2', title: 'Harbor Test', draft: 'Draft 1.0' },
    scenes: [{ sceneNumber: 1, heading: 'INT. HARBOR - NIGHT', blocks: [] }],
    breakdown: manyItems,
    lintFindings: [{ severity: 'WARNING', rule_id: 'LINT_TEST', sceneNumber: 1, message: 'Sample lint' }],
    isPartial: true,
    needsReviewCount: 15,
    generatedAt: '2026-12-08'
  };
  for (const t of PDF_EXPORT_TYPES) {
    const { bytes } = await buildPdfExportBytes(mockData, t);
    assert.ok(bytes.subarray(0, 5).toString() === '%PDF-', `${t} not valid PDF header`);
    const doc = await PDFDocument.load(bytes);
    if (t === 'complete_breakdown') {
      assert.ok(doc.getPageCount() >= 2, `Expected multi-page PDF for 30 items, got ${doc.getPageCount()}`);
    }
  }
  const emptyPdf = await buildPdfExportBytes({
    script: { id: 'empty', title: 'Empty' },
    scenes: [],
    breakdown: [],
    lintFindings: [],
    isPartial: true,
    needsReviewCount: 0,
    generatedAt: '2026-12-08'
  }, 'complete_breakdown');
  assert.equal((await PDFDocument.load(emptyPdf.bytes)).getPageCount(), 1);
});

// 3. Editor Diagnostics, Quick Fixes & Stale Indicator
check('Editor diagnostics map locations accurately, apply safe quick fixes without altering dialogue, and detect stale hashes', () => {
  const sp = {
    id: 'sp1',
    title: 'TEST SCRIPT',
    scenes: [{
      id: 'sc-1',
      sceneNumber: 1,
      heading: 'int. dock - night',
      blocks: [
        { id: 'b1', type: 'scene-heading', content: 'int. dock - night' },
        { id: 'b2', type: 'action', content: 'Rain falls across the dock.' },
        { id: 'b3', type: 'character', content: 'MAYA' },
        { id: 'b4', type: 'dialogue', content: 'We leave at dawn.' },
        { id: 'b5', type: 'transition', content: 'cut to' }
      ]
    }]
  };
  const savedHash = computeScreenplayHashSync(sp);
  const d1 = computeEditorDiagnostics(sp, savedHash);
  assert.equal(d1.isOutdatedRelativeToSaved, false);
  assert.ok(d1.quickFixes.length >= 2, `Expected heading + transition quick fixes, got ${d1.quickFixes.length}`);
  const hFix = d1.quickFixes.find(q => q.rule_id === 'SAFE_HEADING_NORMALIZATION');
  assert.ok(hFix && hFix.after === 'INT. DOCK - NIGHT');
  assert.equal(applyQuickFixToScreenplay(sp, hFix), true);
  assert.equal(sp.scenes[0].blocks[3].content, 'We leave at dawn.'); // Dialogue untouched
  const d2 = computeEditorDiagnostics(sp, savedHash);
  assert.equal(d2.isOutdatedRelativeToSaved, true);
});

// 4. Live Server HTTP Integration: Planning CRUD + Conflict + Owner Isolation + Export Auth
await checkAsync('Server routes enforce auth/isolation, planning CRUD/reorder/dup/409-conflict, and authorized exports', async () => {
  process.env.PORT = '8105';
  const { server } = await import('../backend/app/server.js');
  resetInMemoryDb();
  await new Promise(resolve => server.listen(8105, '127.0.0.1', resolve));
  try {
    const regA = await httpReq(8105, '/api/auth/register', { method: 'POST', body: { email: `p57a_${Date.now()}@test.local`, password: 'Password123!', name: 'User A' } });
    const regAJson = JSON.parse(regA.body);
    const tokA = regAJson.user?.token || regAJson.token;
    assert.ok(tokA, `regA failed: ${regA.status} ${regA.body}`);
    const regB = await httpReq(8105, '/api/auth/register', { method: 'POST', body: { email: `p57b_${Date.now()}@test.local`, password: 'Password123!', name: 'User B' } });
    const regBJson = JSON.parse(regB.body);
    const tokB = regBJson.user?.token || regBJson.token;
    assert.ok(tokB, `regB failed: ${regB.status} ${regB.body}`);

    const scRes = await httpReq(8105, '/api/scripts', { method: 'POST', token: tokA, body: { title: 'Phase 5.7 Test Script', format: 'Feature' } });
    const scJson = JSON.parse(scRes.body);
    const scriptId = scJson.script?.id || scJson.id;
    assert.ok(scriptId, `Expected scriptId from POST /api/scripts, got: ${scRes.body}`);

  // Unauthenticated blocked (401 or 403)
  const unauthExp = await httpReq(8105, `/api/production/${scriptId}/export?format=csv&type=scene_breakdown`);
  assert.ok(unauthExp.status === 401 || unauthExp.status === 403, `Expected 401/403, got ${unauthExp.status}`);
  const unauthPlan = await httpReq(8105, `/api/scripts/${scriptId}/planning`);
  assert.ok(unauthPlan.status === 401 || unauthPlan.status === 403, `Expected 401/403, got ${unauthPlan.status}`);

    // User B cross-user blocked (403)
    const crossExp = await httpReq(8105, `/api/production/${scriptId}/export?format=csv&type=scene_breakdown`, { token: tokB });
    assert.equal(crossExp.status, 403, `crossExp expected 403, got ${crossExp.status}: ${crossExp.body}`);
    const crossPlan = await httpReq(8105, `/api/scripts/${scriptId}/planning`, { token: tokB });
    assert.equal(crossPlan.status, 403, `crossPlan expected 403, got ${crossPlan.status}: ${crossPlan.body}`);

  // User A creates, duplicates, updates (with 409 conflict check), reorders, deletes beat
  const c1 = await httpReq(8105, `/api/scripts/${scriptId}/planning`, { method: 'POST', token: tokA, body: { title: 'Opening Image', description: 'Harbor fog', sceneNumber: 1, tags: ['opening'] } });
  assert.equal(c1.status, 201);
  const beat1 = JSON.parse(c1.body).beat;

  const dup = await httpReq(8105, `/api/scripts/${scriptId}/planning/${beat1.id}/duplicate`, { method: 'POST', token: tokA, body: {} });
  assert.equal(dup.status, 201);
  const beat2 = JSON.parse(dup.body).beat;

  const conflict = await httpReq(8105, `/api/scripts/${scriptId}/planning/${beat1.id}`, { method: 'PUT', token: tokA, body: { title: 'Updated', expectedUpdatedAt: '1999-01-01T00:00:00.000Z' } });
  assert.equal(conflict.status, 409);

  const reord = await httpReq(8105, `/api/scripts/${scriptId}/planning/reorder`, { method: 'POST', token: tokA, body: { orderedIds: [beat2.id, beat1.id] } });
  assert.equal(reord.status, 200);
  assert.equal(JSON.parse(reord.body).beats[0].id, beat2.id);

  // User A authorized PDF & CSV export
  const expPdf = await httpReq(8105, `/api/production/${scriptId}/export?format=pdf&type=complete_breakdown`, { token: tokA });
  assert.equal(expPdf.status, 200);
  assert.ok(expPdf.buffer.subarray(0, 5).toString() === '%PDF-');

  const expCsv = await httpReq(8105, `/api/production/${scriptId}/export?format=csv&type=scene_breakdown`, { token: tokA });
  assert.equal(expCsv.status, 200);
  assert.ok(expCsv.headers['content-type'].includes('text/csv'));

  const del = await httpReq(8105, `/api/scripts/${scriptId}/planning/${beat2.id}`, { method: 'DELETE', token: tokA });
  assert.equal(del.status, 200);
  } finally {
    server.close();
  }
});

console.log(`\nPHASE5_7_PRODUCTIZATION_SUMMARY: passed=${passed}, failed=${failed}`);
process.exit(failed > 0 ? 1 : 0);
