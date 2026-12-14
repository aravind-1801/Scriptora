import assert from 'node:assert/strict';
import http from 'node:http';
process.env.NODE_ENV = 'test';
import { PDFDocument, PDFName } from '../backend/node_modules/pdf-lib/cjs/index.js';
import { resetInMemoryDb } from '../backend/app/models/db.js';
import {
  makeOperationId,
  mergeCloudAndLocalBeats,
  replayPlanningQueue,
  resolvePlanningConflictOp,
  MAX_BACKOFF_MS
} from '../frontend/src/utils/planningSync.js';
import {
  buildPdfExportBytes,
  buildCsvExport
} from '../backend/app/services/exportService.js';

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

function httpReq(port, path, { method = 'GET', token = null, body = null, headers = {} } = {}) {
  return new Promise((resolve, reject) => {
    const reqHeaders = { ...headers };
    if (token) reqHeaders['Authorization'] = `Bearer ${token}`;
    let payload = null;
    if (body !== null) {
      payload = JSON.stringify(body);
      reqHeaders['Content-Type'] = 'application/json';
      reqHeaders['Content-Length'] = Buffer.byteLength(payload);
    }
    const req = http.request({ hostname: '127.0.0.1', port, path, method, headers: reqHeaders }, (res) => {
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

// =========================================================================
// 1. PRIORITY A: FULL OFFLINE-TO-CLOUD SYNC LIFECYCLE TESTS (12 scenarios)
// =========================================================================
await checkAsync('Sync lifecycle: offline create/edit/reorder/delete, tombstones, idempotency, 409 conflict & resolution, account isolation, backoff', async () => {
  process.env.PORT = '8107';
  const { server } = await import('../backend/app/server.js');
  resetInMemoryDb();
  await new Promise(resolve => server.listen(8107, '127.0.0.1', resolve));

  try {
    const regA = await httpReq(8107, '/api/auth/register', { method: 'POST', body: { email: `p58a_${Date.now()}@test.local`, password: 'Password123!', name: 'User A' } });
    const regAJson = JSON.parse(regA.body);
    const tokA = regAJson.user?.token || regAJson.token;
    const uidA = regAJson.user?.id || regAJson.user?.uid;

    const regB = await httpReq(8107, '/api/auth/register', { method: 'POST', body: { email: `p58b_${Date.now()}@test.local`, password: 'Password123!', name: 'User B' } });
    const regBJson = JSON.parse(regB.body);
    const tokB = regBJson.user?.token || regBJson.token;
    const uidB = regBJson.user?.id || regBJson.user?.uid;

    const scRes = await httpReq(8107, '/api/scripts', { method: 'POST', token: tokA, body: { title: 'Offline Sync Script', format: 'Feature' } });
    const scriptId = JSON.parse(scRes.body).script.id;

    // In-memory persistent queue mock mirroring localRepository.js
    const queues = new Map();
    const tombs = new Map();
    const storage = {
      getQueue: async (ownerId) => [...(queues.get(ownerId) || [])],
      updateOp: async (ownerId, opId, upd) => {
        const q = queues.get(ownerId) || [];
        const i = q.findIndex(x => x.operationId === opId);
        if (i !== -1) q[i] = { ...q[i], ...upd };
      },
      removeOp: async (ownerId, opId) => {
        queues.set(ownerId, (queues.get(ownerId) || []).filter(x => x.operationId !== opId));
      },
      removeTombstone: async (ownerId, sid, bid) => {
        const k = `${ownerId}:${sid}`;
        tombs.set(k, (tombs.get(k) || []).filter(t => t.beatId !== bid));
      }
    };

    let simulateBackendDown = false;
    let simulateTemp500 = false;
    const makeTransport = (token) => ({
      checkReachable: async () => !simulateBackendDown,
      executeOp: async (op) => {
        if (simulateTemp500) {
          const e = new Error('Temporary 503');
          e.status = 503;
          throw e;
        }
        const headers = { 'X-Idempotency-Key': op.operationId };
        let res;
        if (op.type === 'CREATE') {
          res = await httpReq(8107, `/api/scripts/${op.scriptId}/planning`, { method: 'POST', token, headers, body: { ...op.payload, id: op.beatId, operationId: op.operationId } });
        } else if (op.type === 'UPDATE') {
          res = await httpReq(8107, `/api/scripts/${op.scriptId}/planning/${op.beatId}`, { method: 'PUT', token, headers, body: { ...op.payload, operationId: op.operationId } });
        } else if (op.type === 'REORDER') {
          res = await httpReq(8107, `/api/scripts/${op.scriptId}/planning/reorder`, { method: 'POST', token, headers, body: { orderedIds: op.payload.orderedIds, operationId: op.operationId } });
        } else if (op.type === 'DELETE') {
          res = await httpReq(8107, `/api/scripts/${op.scriptId}/planning/${op.beatId}?operationId=${op.operationId}${op.payload?.forceDelete ? '&forceDelete=true' : ''}`, { method: 'DELETE', token, headers });
        }
        const json = JSON.parse(res.body);
        if (res.status >= 400) {
          const err = new Error(json.error || `HTTP ${res.status}`);
          err.status = res.status;
          err.conflictReason = json.conflictReason;
          err.serverBeat = json.serverBeat;
          throw err;
        }
        return json;
      }
    });

    // Scenario 1 & 2 & 4: Queue offline CREATE (2 beats), UPDATE, REORDER
    const opC1 = { operationId: makeOperationId('c1'), ownerId: uidA, scriptId, type: 'CREATE', beatId: 'beat_off_1', status: 'pending', attempts: 0, createdAt: '2026-12-08T01:00:00Z', payload: { title: 'Beat One', description: 'Initial' } };
    const opC2 = { operationId: makeOperationId('c2'), ownerId: uidA, scriptId, type: 'CREATE', beatId: 'beat_off_2', status: 'pending', attempts: 0, createdAt: '2026-12-08T01:00:01Z', payload: { title: 'Beat Two', description: 'Second' } };
    const opU1 = { operationId: makeOperationId('u1'), ownerId: uidA, scriptId, type: 'UPDATE', beatId: 'beat_off_1', status: 'pending', attempts: 0, createdAt: '2026-12-08T01:00:02Z', payload: { title: 'Beat One Edited Offline' } };
    const opR = { operationId: makeOperationId('r1'), ownerId: uidA, scriptId, type: 'REORDER', beatId: null, status: 'pending', attempts: 0, createdAt: '2026-12-08T01:00:03Z', payload: { orderedIds: ['beat_off_2', 'beat_off_1'] } };
    queues.set(uidA, [opC1, opC2, opU1, opR]);

    // Scenario 11: Backend unreachable despite browser online -> stays pending
    simulateBackendDown = true;
    const unreachRes = await replayPlanningQueue({ ownerId: uidA, scriptId, storage, transport: makeTransport(tokA) });
    assert.equal(unreachRes.status, 'unreachable');
    assert.equal(queues.get(uidA).length, 4);
    simulateBackendDown = false;

    // Scenario 12: Temporary 503 error -> bounded backoff increments attempts, then recovers
    simulateTemp500 = true;
    await replayPlanningQueue({ ownerId: uidA, scriptId, storage, transport: makeTransport(tokA), nowMs: 1000 });
    assert.equal(queues.get(uidA)[0].attempts, 1);
    assert.equal(queues.get(uidA)[0].status, 'pending');
    simulateTemp500 = false;
    const recRes = await replayPlanningQueue({ ownerId: uidA, scriptId, storage, transport: makeTransport(tokA), nowMs: 99999999 });
    assert.equal(recRes.processed, 4);
    assert.equal(queues.get(uidA).length, 0);

    // Verify server order & edited title
    const list1 = JSON.parse((await httpReq(8107, `/api/scripts/${scriptId}/planning`, { token: tokA })).body).beats;
    assert.equal(list1.length, 2);
    assert.equal(list1[0].id, 'beat_off_2');
    assert.equal(list1[1].title, 'Beat One Edited Offline');

    // Scenario 5 & 6: Lost response + retry idempotency (re-sending same CREATE operationId does not duplicate!)
    const dupRetry = await httpReq(8107, `/api/scripts/${scriptId}/planning`, { method: 'POST', token: tokA, headers: { 'X-Idempotency-Key': opC1.operationId }, body: { ...opC1.payload, id: 'beat_off_1', operationId: opC1.operationId } });
    assert.equal(dupRetry.status, 200);
    assert.equal(JSON.parse(dupRetry.body).beat.idempotentReplay, true);
    const listAfterRetry = JSON.parse((await httpReq(8107, `/api/scripts/${scriptId}/planning`, { token: tokA })).body).beats;
    assert.equal(listAfterRetry.length, 2);

    // Scenario 3: Offline DELETE + tombstone prevents resurrection during older cloud merge
    tombs.set(`${uidA}:${scriptId}`, [{ beatId: 'beat_off_2', deletedAt: new Date().toISOString() }]);
    const mergedWithTomb = mergeCloudAndLocalBeats(listAfterRetry, [{ id: 'beat_off_2', title: 'Beat Two' }], [], tombs.get(`${uidA}:${scriptId}`));
    assert.equal(mergedWithTomb.some(b => b.id === 'beat_off_2'), false);
    const opDel = { operationId: makeOperationId('d1'), ownerId: uidA, scriptId, type: 'DELETE', beatId: 'beat_off_2', status: 'pending', attempts: 0, createdAt: '2026-12-08T02:00:00Z', payload: {} };
    queues.set(uidA, [opDel]);
    await replayPlanningQueue({ ownerId: uidA, scriptId, storage, transport: makeTransport(tokA) });
    assert.equal(JSON.parse((await httpReq(8107, `/api/scripts/${scriptId}/planning`, { token: tokA })).body).beats.length, 1);

    // Scenario 7 & 8: 409 Conflict -> preserve both versions & resolve with keep_both
    const staleBeat1 = listAfterRetry.find(b => b.id === 'beat_off_1');
    await httpReq(8107, `/api/scripts/${scriptId}/planning/beat_off_1`, { method: 'PUT', token: tokA, body: { title: 'Cloud Newer Edit' } });
    const conflictOp = { operationId: makeOperationId('conf1'), ownerId: uidA, scriptId, type: 'UPDATE', beatId: 'beat_off_1', status: 'pending', attempts: 0, createdAt: '2026-12-08T03:00:00Z', payload: { title: 'Local Offline Edit', expectedUpdatedAt: staleBeat1.updatedAt } };
    queues.set(uidA, [conflictOp]);
    const confReplay = await replayPlanningQueue({ ownerId: uidA, scriptId, storage, transport: makeTransport(tokA) });
    assert.equal(confReplay.conflicts, 1);
    const storedConf = queues.get(uidA)[0];
    assert.equal(storedConf.status, 'conflict');

    await resolvePlanningConflictOp({ ownerId: uidA, op: storedConf, resolution: 'keep_both', storage, transport: makeTransport(tokA) });
    const afterKeepBoth = JSON.parse((await httpReq(8107, `/api/scripts/${scriptId}/planning`, { token: tokA })).body).beats;
    assert.equal(afterKeepBoth.length, 2);
    assert.ok(afterKeepBoth.some(b => b.title === 'Cloud Newer Edit'));
    assert.ok(afterKeepBoth.some(b => b.title.includes('Local Offline Edit')));

    // Scenario 9 & 10: Account switching isolation (User B cannot replay User A's queue)
    queues.set(uidA, [{ operationId: makeOperationId('iso'), ownerId: uidA, scriptId, type: 'CREATE', beatId: 'beat_iso', status: 'pending', attempts: 0, createdAt: '2026-12-08T04:00:00Z', payload: { title: 'Private A' } }]);
    const crossReplay = await replayPlanningQueue({ ownerId: uidB, scriptId, storage, transport: makeTransport(tokB) });
    assert.equal(crossReplay.processed, 0);
    assert.equal(queues.get(uidA).length, 1);

    // Transient failures beyond 4 retries remain pending with capped exponential backoff and eventually recover automatically
    queues.set(uidA, [{ operationId: makeOperationId('recover'), ownerId: uidA, scriptId, type: 'CREATE', beatId: 'beat_recover', status: 'pending', attempts: 4, createdAt: '2026-12-08T05:00:00Z', payload: { title: 'Recover After 5xx' } }]);
    simulateTemp500 = true;
    const retryRes = await replayPlanningQueue({ ownerId: uidA, scriptId, storage, transport: makeTransport(tokA), ignoreBackoff: true });
    assert.equal(retryRes.pending, 1);
    assert.equal(queues.get(uidA)[0].status, 'pending');
    assert.equal(queues.get(uidA)[0].attempts, 5);
    assert.ok(queues.get(uidA)[0].nextRetryAt - Date.now() <= MAX_BACKOFF_MS + 1000);
    simulateTemp500 = false;
    const recoveredRes = await replayPlanningQueue({ ownerId: uidA, scriptId, storage, transport: makeTransport(tokA), ignoreBackoff: true });
    assert.equal(recoveredRes.processed, 1);
    assert.equal(queues.get(uidA).length, 0);
  } finally {
    server.close();
  }
});

// =========================================================================
// 2. PRIORITY B: MULTILINGUAL UNICODE PDF & CSV TESTS (Tamil, Malayalam, Hindi)
// =========================================================================
await checkAsync('Unicode PDF & CSV preserve Tamil, Malayalam, Hindi Devanagari, combining marks, multi-page rendering, and lossless UTF-8 attachment', async () => {
  const rows = [
    { category: 'Cast', name: 'மாயா (MAYA - தமிழ்)', scenes: [1], status: 'Needs Review', sourceSnippet: 'தமிழ் திரைக்கதை — மாயா துறைமுகத்தில் நிற்கிறாள்.' },
    { category: 'Locations', name: 'കടൽത്തീരം (MALAYALAM)', scenes: [2], status: 'Confirmed', sourceSnippet: 'മലയാളം തിരക്കഥ — രാത്രി കടൽക്കരയിൽ മഴ പെയ്യുന്നു.' },
    { category: 'Props', name: 'समुद्र कुंजी (HINDI)', scenes: [3], status: 'Needs Review', sourceSnippet: 'हिन्दी पटकथा — संयुक्त अक्षर और मात्राएँ: क्ष त्र ज्ञ श्री।' }
  ];
  // Pad to 30 rows to force multi-page PDF (>= 2 pages)
  for (let i = 4; i <= 30; i++) {
    rows.push({ category: 'Props', name: `பொருள் / वस्तु #${i}`, scenes: [i], status: 'Needs Review', sourceSnippet: `Mixed line ${i}: தமிழ் / മലയാളം / हिन्दी` });
  }

  const mockData = {
    script: { id: 'uni_test', title: 'Multilingual தமிழ் മലയാളം हिन्दी', draft: 'Draft 1.0' },
    scenes: [{ sceneNumber: 1, heading: 'EXT. துறைமுகம் / बंदरगाह - NIGHT', location: 'துறைமுகம்', timeOfDay: 'NIGHT', blocks: [] }],
    breakdown: rows,
    lintFindings: [],
    isPartial: false,
    needsReviewCount: 29,
    generatedAt: '2026-12-08'
  };

  const { bytes } = await buildPdfExportBytes(mockData, 'complete_breakdown');
  assert.ok(bytes.subarray(0, 5).toString() === '%PDF-', 'Valid PDF header');
  const pdfDoc = await PDFDocument.load(bytes);
  assert.ok(pdfDoc.getPageCount() >= 2, `Expected multi-page Unicode PDF (>=2), got ${pdfDoc.getPageCount()}`);

  // Verify shaped PNG XObjects are embedded on page 1
  const page1Res = pdfDoc.getPage(0).node.Resources();
  const xObj = page1Res?.get(PDFName.of('XObject'));
  assert.ok(xObj, 'Expected embedded shaped Unicode PNG XObject resources on page 1');

  // Verify lossless UTF-8 source attachment exists in PDF Catalog Names -> EmbeddedFiles
  const namesDict = pdfDoc.catalog.lookup(PDFName.of('Names'));
  const embeddedFiles = namesDict?.lookup?.(PDFName.of('EmbeddedFiles'));
  assert.ok(embeddedFiles, 'Expected EmbeddedFiles entry in PDF catalog');

  // Verify CSV preserves exact Tamil, Malayalam, and Hindi Unicode
  const castCsv = buildCsvExport(mockData, 'cast_breakdown').content;
  assert.ok(castCsv.includes('மாயா') && castCsv.includes('தமிழ் திரைக்கதை'));
  const propsCsv = buildCsvExport(mockData, 'props_elements').content;
  assert.ok(propsCsv.includes('समुद्र कुंजी') && propsCsv.includes('हिन्दी पटकथा'));
  const locCsv = buildCsvExport(mockData, 'location_breakdown').content;
  assert.ok(locCsv.includes('കടൽത്തീരം') && locCsv.includes('മലയാളം തിരക്കഥ'));
});

console.log(`\nPHASE5_8_CLOSURE_SUMMARY: passed=${passed}, failed=${failed}`);
process.exit(failed > 0 ? 1 : 0);
