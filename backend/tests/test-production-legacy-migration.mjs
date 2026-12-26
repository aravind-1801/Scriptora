import assert from 'node:assert/strict';
import { migrateLegacyProductionDataForUser, awaitActiveLegacyMigration, clearMigrationWorkersForTest } from '../../frontend/src/utils/productionLegacyMigration.js';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '../..');

function createMockStorage(initial = {}) {
  const map = new Map(Object.entries(initial));
  return {
    get length() { return map.size; },
    key: (i) => [...map.keys()][i] ?? null,
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => { map.set(k, String(v)); },
    removeItem: (k) => { map.delete(k); },
    dump: () => Object.fromEntries(map.entries()),
  };
}

let passed = 0;
async function test(name, fn) {
  clearMigrationWorkersForTest();
  await fn();
  passed += 1;
  console.log(`PASS: ${passed}. ${name}`);
}

await test('1. Skips unauthenticated, local, and Local Workspace sessions', async () => {
  const storage = createMockStorage({
    'scriptora_prod_constraints_v2:local:s1:r1': JSON.stringify({ shootDays: 3, budgetInr: 1000 }),
  });
  let calls = 0;
  const apiImpl = { fetchProductionConstraints: async () => { calls++; } };
  assert.equal((await migrateLegacyProductionDataForUser({ ownerId: 'local', scripts: [{ id: 's1' }], storage, localMode: false, apiImpl })).skipped, true);
  assert.equal((await migrateLegacyProductionDataForUser({ ownerId: 'u1', scripts: [{ id: 's1' }], storage, localMode: true, apiImpl })).skipped, true);
  assert.equal(calls, 0);
});

await test('2. Migrates valid constraints (including ₹0) with markApplied:false & isolates other users', async () => {
  const storage = createMockStorage({
    'scriptora_prod_constraints_v2:u1:s1:rev1': JSON.stringify({ shootDays: 2, budgetInr: 0 }),
    'scriptora_prod_constraints_v2:u2:s1:rev1': JSON.stringify({ shootDays: 9, budgetInr: 99999 }), // MUST be ignored!
  });
  const remoteConstraints = new Map();
  const savedPayloads = [];
  const apiImpl = {
    fetchProductionConstraints: async (sid, rev) => {
      const c = remoteConstraints.get(`${sid}:${rev}`);
      return c ? { configured: true, constraints: c } : { configured: false, constraints: null };
    },
    saveProductionConstraintsRemote: async (sid, payload) => {
      savedPayloads.push(payload);
      remoteConstraints.set(`${sid}:${payload.revisionHash}`, {
        shootDays: payload.shootDays,
        budgetInr: payload.budgetInr,
        status: payload.markApplied ? 'APPLIED' : 'SAVED',
      });
      return { configured: true, constraints: remoteConstraints.get(`${sid}:${payload.revisionHash}`) };
    },
    fetchDeletedProductionEvidence: async () => ({ deletedIds: [] }),
    deleteProductionEvidenceRemote: async () => ({ deletedCount: 0 }),
  };

  const res = await migrateLegacyProductionDataForUser({ ownerId: 'u1', scripts: [{ id: 's1' }], storage, localMode: false, apiImpl });
  assert.equal(res.migratedConstraints, 1);
  assert.equal(savedPayloads.length, 1);
  assert.equal(savedPayloads[0].markApplied, false, 'Migration MUST NOT fabricate applied analysis');
  assert.equal(savedPayloads[0].budgetInr, 0, 'Short Film ₹0 budget must migrate cleanly');
  assert.equal(remoteConstraints.has('s1:rev1'), true);
  // Running again MUST NOT re-upload already VERIFIED record
  const res2 = await migrateLegacyProductionDataForUser({ ownerId: 'u1', scripts: [{ id: 's1' }], storage, localMode: false, apiImpl });
  assert.equal(savedPayloads.length, 1);
  assert.equal(res2.migratedConstraints, 0);
});

await test('3. Server record wins over stale local values (no overwrite)', async () => {
  const storage = createMockStorage({
    'scriptora_prod_constraints_v2:u1:s2:rev1': JSON.stringify({ shootDays: 1, budgetInr: 100 }),
  });
  let putCalls = 0;
  const apiImpl = {
    fetchProductionConstraints: async () => ({ configured: true, constraints: { shootDays: 8, budgetInr: 500000, status: 'APPLIED' } }),
    saveProductionConstraintsRemote: async () => { putCalls += 1; },
    fetchDeletedProductionEvidence: async () => ({ deletedIds: [] }),
    deleteProductionEvidenceRemote: async () => ({ deletedCount: 0 }),
  };
  await migrateLegacyProductionDataForUser({ ownerId: 'u1', scripts: [{ id: 's2' }], storage, localMode: false, apiImpl });
  assert.equal(putCalls, 0, 'Must never overwrite existing server record');
  assert.deepEqual(JSON.parse(storage.getItem('scriptora_prod_constraints_v2:u1:s2:rev1')), { shootDays: 8, budgetInr: 500000 });
});

await test('4. Migrates only missing deleted evidence IDs idempotently and handles retry after failure', async () => {
  const storage = createMockStorage({
    'scriptora_prod_deleted_v1:u1:s1:rev1': JSON.stringify(['ev_1', 'ev_2', 'ev_3']),
  });
  const remoteDeleted = new Set(['ev_1']); // ev_1 already on server
  let failOnce = true;
  const postedBatches = [];
  const apiImpl = {
    fetchProductionConstraints: async () => ({ configured: false, constraints: null }),
    saveProductionConstraintsRemote: async () => ({ configured: true }),
    fetchDeletedProductionEvidence: async () => ({ deletedIds: [...remoteDeleted] }),
    deleteProductionEvidenceRemote: async (_sid, ids) => {
      if (failOnce) { failOnce = false; throw new Error('network_blip'); }
      postedBatches.push(ids);
      ids.forEach(id => remoteDeleted.add(id));
      return { deletedCount: ids.length };
    },
  };

  // First attempt fails -> marked RETRY_REQUIRED, NOT verified
  const r1 = await migrateLegacyProductionDataForUser({ ownerId: 'u1', scripts: [{ id: 's1' }], storage, localMode: false, apiImpl });
  assert.equal(r1.unresolved, 1);

  // Retry succeeds and sends ONLY missing IDs ['ev_2', 'ev_3']
  const r2 = await migrateLegacyProductionDataForUser({ ownerId: 'u1', scripts: [{ id: 's1' }], storage, localMode: false, apiImpl });
  assert.equal(r2.unresolved, 0);
  assert.equal(r2.migratedDeletions, 2);
  assert.deepEqual(postedBatches, [['ev_2', 'ev_3']]);
});

await test('5. awaitActiveLegacyMigration joins in-flight migration & Production mount hydrates both remote GETs safely', async () => {
  const storage = createMockStorage({
    'scriptora_prod_constraints_v2:u_join:s1:r1': JSON.stringify({ shootDays: 3, budgetInr: 4000 }),
  });
  let migrationFinished = false;
  let putCount = 0;
  const apiImpl = {
    fetchProductionConstraints: async () => ({ configured: false, constraints: null }),
    saveProductionConstraintsRemote: async () => {
      putCount += 1;
      await new Promise(r => setTimeout(r, 30));
      migrationFinished = true;
      return { configured: true, constraints: { shootDays: 3, budgetInr: 4000, status: 'SAVED' } };
    },
    fetchDeletedProductionEvidence: async () => ({ deletedIds: [] }),
    deleteProductionEvidenceRemote: async () => ({ deletedCount: 0 }),
  };

  const p1 = migrateLegacyProductionDataForUser({ ownerId: 'u_join', scripts: [{ id: 's1' }], storage, localMode: false, apiImpl });
  const p2 = migrateLegacyProductionDataForUser({ ownerId: 'u_join', scripts: [{ id: 's1' }], storage, localMode: false, apiImpl });
  assert.equal(p1, p2, 'Duplicate call for same owner must return the exact same in-flight promise');
  await awaitActiveLegacyMigration('u_join');
  assert.equal(migrationFinished, true, 'awaitActiveLegacyMigration must wait until migration finishes');
  assert.equal(putCount, 1, 'Must never spawn duplicate migration uploads');

  // Verify Production mount hydration wiring in individualAnalysis.js
  const ia = fs.readFileSync(path.join(repoRoot, 'frontend/src/screens/individualAnalysis.js'), 'utf8');
  assert.ok(ia.includes('await awaitActiveLegacyMigration(ownerIdProd)'), 'Mount hydration must await active legacy migration');
  assert.ok(ia.includes('Promise.allSettled(['), 'Mount hydration must fetch constraints and deletions independently');
  assert.ok(ia.includes('api.fetchProductionConstraints(scriptId, revHashProd)'), 'Must call fetchProductionConstraints with exact scriptId + revHash');
  assert.ok(ia.includes('api.fetchDeletedProductionEvidence(scriptId, revHashProd)'), 'Must call fetchDeletedProductionEvidence with exact scriptId + revHash');
  assert.ok(ia.includes('!daysDirty && daysInput') && ia.includes('!budgetDirty && budgetInput'), 'Must never overwrite dirty user edits');
  assert.ok(ia.includes("c.status === 'APPLIED' && c.lastAppliedFingerprint === expectedFp"), 'Must strictly distinguish SAVED from APPLIED');
  assert.ok(ia.includes('localStorage.setItem(delKey, JSON.stringify(serverDeletedIds))'), 'Must replace local deletion cache with authoritative server IDs');
  assert.ok(ia.includes('window.__scriptoraProdMountToken'), 'Must guard against stale mount/script/account responses');
});

await test('6. Production Analyze Again scope fix, dynamic suggestions, checkbox-gated single delete, and Recycle Bin wiring', () => {
  const ia = fs.readFileSync(path.join(repoRoot, 'frontend/src/screens/individualAnalysis.js'), 'utf8');
  const ic = fs.readFileSync(path.join(repoRoot, 'frontend/src/utils/intelligenceClient.js'), 'utf8');

  // 6a. currentSceneData & currentCharData declared inside attachIndividualAnalysisEvents
  const attachStart = ia.indexOf('export function attachIndividualAnalysisEvents(');
  assert.ok(attachStart !== -1, 'attachIndividualAnalysisEvents must exist');
  const attachBody = ia.slice(attachStart);
  assert.ok(attachBody.includes('const currentSceneData = getSceneDetails('), 'currentSceneData must be declared inside attachIndividualAnalysisEvents');
  assert.ok(attachBody.includes('const currentCharData = getCharacterDetails('), 'currentCharData must be declared inside attachIndividualAnalysisEvents');

  // 6b. Dynamic analytical Production Suggestions + constraintsOverride support
  assert.ok(ic.includes('constraintsOverride = null'), 'resolveAnalysisSync must accept constraintsOverride');
  assert.ok(ia.includes('resolveAnalysisSync(script, screenplay, lastApplied)'), 'Analyze Again must pass newly applied constraints');
  assert.ok(ia.includes('const liveCounts = { Cast: 0, Locations: 0, Props: 0, Vehicles: 0, Costumes: 0'), 'Suggestions must compute category counts live from active items');
  assert.ok(ia.includes('Review queue: ${unconfirmedCnt} of ${allItems.length} active element(s)'), 'Suggestions review count must match active elements');

  // 6c. Per-card Delete button hidden by default and toggled ONLY when checkbox is checked
  assert.ok(ia.includes('btn-delete-single-evidence hidden'), 'Per-card Delete button must be hidden by default');
  assert.ok(ia.includes("singleDelBtn.classList.toggle('hidden', !cb.checked)"), 'Per-card Delete visibility must be strictly controlled by card checkbox');
  assert.ok(ia.includes('data-evidence-card="true"'), 'Finding card must expose data-evidence-card for scoped toggle');

  // 6d. Production Evidence Recycle Bin mounted via existing mountProductionRecycleBin scoped per script
  const rb = fs.readFileSync(path.join(repoRoot, 'frontend/src/components/productionRecycleBinModal.js'), 'utf8');
  assert.ok(ia.includes('id="btn-prod-evidence-recycle-bin"'), 'Production screen must render Recycle Bin button');
  assert.ok(ia.includes("moduleType: 'extracted_evidence'"), 'Production Recycle Bin must use moduleType extracted_evidence');
  assert.ok(ia.includes("scope: 'script'"), 'Production Recycle Bin must be strictly scoped per script');
  assert.ok(rb.includes("const effectiveScope = scope || (scriptId ? 'script' : 'user')"), 'Recycle Bin modal must default to script scope when scriptId is provided');
  assert.ok(rb.includes('scriptId: scopedScriptId'), 'restoreAllProductionRecycleBin must pass scriptId when script-scoped');
  assert.ok(rb.includes('grid grid-cols-2 gap-2 w-full'), 'Recycle Bin Restore/Delete buttons must align full-width in 2 equal columns');
  assert.ok(ia.includes('mountProductionRecycleBin({'), 'Must reuse existing mountProductionRecycleBin component');
  assert.ok(ia.includes('getEffectiveConstraints'), 'Delete/Restore/Hydration must resolve effective constraints so Production score never disappears');
});

console.log(`\nALL ${passed} LEGACY PRODUCTION MIGRATION TESTS PASSED.`);
