import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

process.env.NODE_ENV = 'test';

import {
  sanitizeShootDays,
  sanitizeBudgetInr,
  readProductionConstraints,
  writeProductionConstraints,
  CONSTRAINTS_UPDATED_EVENT,
} from '../../frontend/src/utils/productionConstraints.js';
import { computeProductionScore, computeProductionComplexity } from '../../shared/screenplay-core/src/productionScoring.js';
import { db } from '../app/models/db.js';
import { saveProductionConstraints, getProductionConstraints } from '../app/services/productionService.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '../..');

function installMockWindowAndStorage() {
  const map = new Map();
  const events = [];
  globalThis.localStorage = {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => { map.set(k, String(v)); },
    removeItem: (k) => { map.delete(k); },
    get length() { return map.size; },
    key: (i) => [...map.keys()][i] ?? null,
  };
  globalThis.CustomEvent = class CustomEvent {
    constructor(type, init = {}) {
      this.type = type;
      this.detail = init.detail;
    }
  };
  globalThis.window = {
    dispatchEvent: (ev) => { events.push(ev); },
    addEventListener: () => {},
    removeEventListener: () => {},
  };
  return { events };
}

let passed = 0;
async function test(name, fn) {
  await fn();
  passed += 1;
  console.log(`PASS: ${passed}. ${name}`);
}

await test('1. Zero (0) is preserved strictly and never coerced to null or previous value', () => {
  const { events } = installMockWindowAndStorage();

  assert.equal(sanitizeShootDays(0), 0);
  assert.equal(sanitizeShootDays('0'), 0);
  assert.equal(sanitizeShootDays(''), null);
  assert.equal(sanitizeShootDays('-5'), null);
  assert.equal(sanitizeBudgetInr(0), 0);
  assert.equal(sanitizeBudgetInr('0'), 0);
  assert.equal(sanitizeBudgetInr(''), null);
  assert.equal(sanitizeBudgetInr('-100'), null);

  // Start with 5 days & ₹10,000 from Calibration
  writeProductionConstraints({ ownerId: 'u1', scriptId: 's1', revisionHash: 'r1', shootDays: 5, budgetInr: 10000, source: 'calibration' });
  let cur = readProductionConstraints({ ownerId: 'u1', scriptId: 's1', revisionHash: 'r1' });
  assert.equal(cur.shootDays, 5);
  assert.equal(cur.budgetInr, 10000);

  // Update from Production to 8 days & ₹15,000
  writeProductionConstraints({ ownerId: 'u1', scriptId: 's1', revisionHash: 'r1', shootDays: 8, budgetInr: 15000, source: 'production' });
  cur = readProductionConstraints({ ownerId: 'u1', scriptId: 's1', revisionHash: 'r1' });
  assert.equal(cur.shootDays, 8);
  assert.equal(cur.budgetInr, 15000);

  // Enter 0 in Calibration -> must stay exactly 0
  writeProductionConstraints({ ownerId: 'u1', scriptId: 's1', revisionHash: 'r1', shootDays: 0, budgetInr: 0, source: 'calibration' });
  cur = readProductionConstraints({ ownerId: 'u1', scriptId: 's1', revisionHash: 'r1' });
  assert.equal(cur.shootDays, 0);
  assert.equal(cur.budgetInr, 0);

  // Partial update of estimatedRequiredDays must NOT overwrite 0 values
  writeProductionConstraints({ ownerId: 'u1', scriptId: 's1', revisionHash: 'r1', estimatedRequiredDays: 3, source: 'production' });
  cur = readProductionConstraints({ ownerId: 'u1', scriptId: 's1', revisionHash: 'r1' });
  assert.equal(cur.shootDays, 0);
  assert.equal(cur.budgetInr, 0);
  assert.equal(cur.estimatedRequiredDays, 3);

  // Clearing a value to null must stay null (never revert to previous value)
  writeProductionConstraints({ ownerId: 'u1', scriptId: 's1', revisionHash: 'r1', shootDays: null, budgetInr: null, source: 'calibration' });
  cur = readProductionConstraints({ ownerId: 'u1', scriptId: 's1', revisionHash: 'r1' });
  assert.equal(cur.shootDays, null);
  assert.equal(cur.budgetInr, null);

  assert.ok(events.length >= 4 && events.every(e => e.type === CONSTRAINTS_UPDATED_EVENT));
});

await test('2. Backend persists 0 and null accurately without falling back to previous values', () => {
  const sid = 'script_sync_zero_test';
  db.scripts.push({ id: sid, ownerId: 'u1', title: 'Sync Zero Test' });
  try {
    saveProductionConstraints(sid, { revisionHash: 'rev1', shootDays: 5, budgetInr: 10000, markApplied: true });
    saveProductionConstraints(sid, { revisionHash: 'rev1', shootDays: 0, budgetInr: 0, markApplied: true });
    const zeroRec = getProductionConstraints(sid, 'rev1');
    assert.equal(zeroRec.constraints.shootDays, 0);
    assert.equal(zeroRec.constraints.budgetInr, 0);

    // Partial update preserves 0
    saveProductionConstraints(sid, { revisionHash: 'rev1', estimatedRequiredDays: 2 });
    const afterPartial = getProductionConstraints(sid, 'rev1');
    assert.equal(afterPartial.constraints.shootDays, 0);
    assert.equal(afterPartial.constraints.budgetInr, 0);
    assert.equal(afterPartial.constraints.estimatedRequiredDays, 2);

    // Explicit clear stores null
    saveProductionConstraints(sid, { revisionHash: 'rev1', shootDays: null, budgetInr: null });
    const cleared = getProductionConstraints(sid, 'rev1');
    assert.equal(cleared.constraints.shootDays, null);
    assert.equal(cleared.constraints.budgetInr, null);
  } finally {
    db.scripts = db.scripts.filter(s => s.id !== sid);
  }
});

await test('3. Mode A automatic scoring works with blank inputs and keeps complexity separate', () => {
  const simple = computeProductionScore({
    totalScenes: 3, headingCoverage: 1, locationClarityRatio: 1, extractionCompleted: true,
    uniqueLocations: 2, speakingCharacters: 2, vehiclesCount: 0, practicalFxCount: 0, animalsCount: 0,
  });
  const complex = computeProductionScore({
    totalScenes: 30, headingCoverage: 1, locationClarityRatio: 1, extractionCompleted: true,
    uniqueLocations: 12, speakingCharacters: 12, extScenes: 15, nightScenes: 10,
    vehiclesCount: 3, practicalFxCount: 2, animalsCount: 1,
  });
  assert.equal(simple.mode, 'automatic');
  assert.equal(complex.mode, 'automatic');
  assert.equal(simple.score, complex.score, 'Higher complexity must NOT automatically reduce readiness score');
  assert.equal(simple.dimensions.schedule.status, 'NOT_ASSESSED');
  assert.equal(simple.dimensions.budget.status, 'NOT_ASSESSED');
  assert.equal(computeProductionComplexity({ totalScenes: 3, uniqueLocations: 2, speakingCharacters: 2 }).level, 'Low complexity');
  assert.equal(complex.complexity.level, 'High complexity');
});

await test('4. Calibration and Production screens share optional labels, explanation, and bidirectional subscription', () => {
  const ctx = fs.readFileSync(path.join(repoRoot, 'frontend/src/screens/intelligenceContext.js'), 'utf8');
  const ia = fs.readFileSync(path.join(repoRoot, 'frontend/src/screens/individualAnalysis.js'), 'utf8');

  const expectedLabelDays = 'Shoot Days (Optional)';
  const expectedLabelBudget = 'Available Budget (₹) (Optional)';
  const expectedExpl = 'Leave these fields blank to automatically assess production planning using screenplay details and extracted production elements.';

  assert.ok(ctx.includes(expectedLabelDays) && ia.includes(expectedLabelDays));
  assert.ok(ctx.includes(expectedLabelBudget) && ia.includes(expectedLabelBudget));
  assert.ok(ctx.includes(expectedExpl) && ia.includes(expectedExpl));
  assert.ok(ctx.includes('subscribeProductionConstraints'));
  assert.ok(ia.includes('subscribeProductionConstraints'));
  assert.ok(ctx.includes('api.fetchProductionConstraints'));
  assert.ok(ctx.includes('api.saveProductionConstraintsRemote'));
});

console.log(`\nALL ${passed} CALIBRATION <-> PRODUCTION SYNC & AUTOMATIC SCORING TESTS PASSED.`);
