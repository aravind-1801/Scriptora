import assert from 'node:assert/strict';
import { migrateLegacyProductionDataForUser, clearMigrationWorkersForTest } from '../../frontend/src/utils/productionLegacyMigration.js';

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

console.log(`\nALL ${passed} LEGACY PRODUCTION MIGRATION TESTS PASSED.`);
