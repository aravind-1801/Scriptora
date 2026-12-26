import assert from 'node:assert/strict';
process.env.NODE_ENV = 'test';
import { db } from '../app/models/db.js';
import {
  getProductionConstraints,
  saveProductionConstraints,
  getDeletedProductionEvidence,
  deleteProductionEvidence,
  restoreProductionRecycleBinItem,
} from '../app/services/productionService.js';

let passed = 0;
async function test(name, fn) {
  await fn();
  passed += 1;
  console.log(`PASS: ${passed}. ${name}`);
}

const SCRIPT_ID = 'scr_durable_prod_test';
const OWNER_ID = 'u_durable_owner';
const REV_A = 'sp-rev-A';
const REV_B = 'sp-rev-B';

// Setup isolated test screenplay
db.scripts.push({ id: SCRIPT_ID, ownerId: OWNER_ID, title: 'Durable Prod Test', draft: 'Draft 1.0' });
db.screenplays[SCRIPT_ID] = { id: SCRIPT_ID, title: 'Durable Prod Test', scenes: [{ id: 'sc_1', number: 1, blocks: [{ id: 'b1', type: 'action', content: 'A red car arrives.' }] }] };

try {
  await test('1. Unconfigured screenplay returns configured=false and null constraints', () => {
    const out = getProductionConstraints(SCRIPT_ID, REV_A);
    assert.equal(out.configured, false);
    assert.equal(out.constraints, null);
  });

  await test('2. Save accepts Short Film ₹0 budget, persists fingerprint, and isolates revisions', () => {
    const saved = saveProductionConstraints(SCRIPT_ID, {
      revisionHash: REV_A,
      shootDays: 2,
      budgetInr: 0,
      markApplied: true,
    }, { userId: OWNER_ID });
    assert.equal(saved.configured, true);
    assert.equal(saved.constraints.shootDays, 2);
    assert.equal(saved.constraints.budgetInr, 0);
    assert.equal(saved.constraints.status, 'APPLIED');
    assert.equal(saved.constraints.lastAppliedFingerprint, '2:0');

    // Different revision MUST NOT inherit REV_A constraints
    const revB = getProductionConstraints(SCRIPT_ID, REV_B);
    assert.equal(revB.configured, false);
    assert.equal(revB.constraints, null);
  });

  await test('3. Negative/invalid Shoot Days and Budget are rejected while 0 and null are preserved', () => {
    assert.throws(() => saveProductionConstraints(SCRIPT_ID, { revisionHash: REV_A, shootDays: -1, budgetInr: 1000 }), /Shoot Days/);
    assert.throws(() => saveProductionConstraints(SCRIPT_ID, { revisionHash: REV_A, shootDays: 'abc', budgetInr: 1000 }), /Shoot Days/);
    assert.throws(() => saveProductionConstraints(SCRIPT_ID, { revisionHash: REV_A, shootDays: 1, budgetInr: -50 }), /Budget/);
    const zeroDays = saveProductionConstraints(SCRIPT_ID, { revisionHash: REV_A, shootDays: 0, budgetInr: 0 });
    assert.equal(zeroDays.constraints.shootDays, 0);
    assert.equal(zeroDays.constraints.budgetInr, 0);
    const cleared = saveProductionConstraints(SCRIPT_ID, { revisionHash: REV_A, shootDays: null, budgetInr: null });
    assert.equal(cleared.constraints.shootDays, null);
    assert.equal(cleared.constraints.budgetInr, null);
  });

  await test('4. Optimistic concurrency check rejects stale expectedUpdatedAt with status 409', () => {
    let threw409 = false;
    try {
      saveProductionConstraints(SCRIPT_ID, {
        revisionHash: REV_A,
        shootDays: 4,
        budgetInr: 50000,
        expectedUpdatedAt: '1999-01-01T00:00:00.000Z',
      }, { userId: OWNER_ID });
    } catch (err) {
      threw409 = err.status === 409;
    }
    assert.equal(threw409, true, 'Must reject stale concurrent update with HTTP 409');
  });

  await test('5. Soft-delete extracted evidence is idempotent, enters Recycle Bin, leaves screenplay untouched, and restores cleanly', async () => {
    const beforeSceneText = db.screenplays[SCRIPT_ID].scenes[0].blocks[0].content;
    const del1 = deleteProductionEvidence(SCRIPT_ID, ['ev_car_1', 'ev_prop_2'], {
      revisionHash: REV_A,
      userId: OWNER_ID,
      userName: 'Owner',
      elementsById: {
        ev_car_1: { name: 'Red Car', category: 'Vehicles', sceneNumber: 1, sourceSnippet: 'A red car arrives.' },
        ev_prop_2: { name: 'Watch', category: 'Props', sceneNumber: 1, sourceSnippet: 'Checks watch.' },
      },
    });
    assert.equal(del1.deletedCount, 2);
    assert.equal(del1.alreadyDeletedCount, 0);

    // Repeat delete MUST be idempotent
    const del2 = deleteProductionEvidence(SCRIPT_ID, ['ev_car_1'], { revisionHash: REV_A, userId: OWNER_ID });
    assert.equal(del2.deletedCount, 0);
    assert.equal(del2.alreadyDeletedCount, 1);

    // Query returns both deleted IDs with readable title/subtitle and screenplay text is completely untouched
    const list = getDeletedProductionEvidence(SCRIPT_ID, REV_A);
    assert.deepEqual(list.deletedIds.sort(), ['ev_car_1', 'ev_prop_2']);
    assert.equal(db.screenplays[SCRIPT_ID].scenes[0].blocks[0].content, beforeSceneText);
    const carBinEntry = list.items.find(i => i.entityId === 'ev_car_1');
    assert.equal(carBinEntry.title, 'Red Car');
    assert.ok(carBinEntry.subtitle.includes('Vehicles') && carBinEntry.subtitle.includes('Scene 1'));

    // Restore one item via existing Recycle Bin service
    await restoreProductionRecycleBinItem(SCRIPT_ID, carBinEntry.id);
    const afterRestore = getDeletedProductionEvidence(SCRIPT_ID, REV_A);
    assert.deepEqual(afterRestore.deletedIds, ['ev_prop_2']);

    // Restore All & Empty Bin must accept moduleType 'extracted_evidence'
    const { restoreAllProductionRecycleBin, emptyProductionRecycleBin, getProductionRecycleBin } = await import('../app/services/productionService.js');
    // Simulate legacy entry without title/subtitle
    const propBinEntry = db.productionRecycleBin.find(i => i.scriptId === SCRIPT_ID && i.entityId === 'ev_prop_2');
    delete propBinEntry.title;
    delete propBinEntry.subtitle;
    const annotated = getProductionRecycleBin(SCRIPT_ID, 'extracted_evidence');
    assert.equal(annotated[0].title, 'Watch', 'Legacy entries without title must backfill from payload.name');
    assert.ok(annotated[0].subtitle.includes('Props'), 'Legacy entries without subtitle must backfill from payload.category');

    const ra = await restoreAllProductionRecycleBin({ scriptId: SCRIPT_ID, moduleType: 'extracted_evidence' });
    assert.equal(ra.restoredCount, 1);
    assert.deepEqual(getDeletedProductionEvidence(SCRIPT_ID, REV_A).deletedIds, []);

    deleteProductionEvidence(SCRIPT_ID, ['ev_car_1'], { revisionHash: REV_A, userId: OWNER_ID, elementsById: { ev_car_1: { name: 'Red Car', category: 'Vehicles', sceneNumber: 1 } } });
    const emp = await emptyProductionRecycleBin(SCRIPT_ID, 'extracted_evidence');
    assert.equal(emp.removedCount, 1);
    assert.deepEqual(getDeletedProductionEvidence(SCRIPT_ID, REV_A).deletedIds, []);
  });
} finally {
  db.scripts = db.scripts.filter(s => s.id !== SCRIPT_ID);
  delete db.screenplays[SCRIPT_ID];
  db.productionRecycleBin = (db.productionRecycleBin || []).filter(b => b.scriptId !== SCRIPT_ID);
}

console.log(`\nALL ${passed} DURABLE PRODUCTION PERSISTENCE TESTS PASSED.`);
