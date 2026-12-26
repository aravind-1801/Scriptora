import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

process.env.NODE_ENV = 'test';

import {
  normalizeResourceCosting,
  computeLineItemTotal,
  aggregateProductionResourceCosts,
  buildResourceCostCacheKey,
} from '../../shared/screenplay-core/src/resourceCosting.js';
import { analyzeScreenplayDeterministic } from '../../shared/screenplay-core/src/screenplayAnalytics.js';
import { db } from '../app/models/db.js';
import {
  createProductionResource,
  updateProductionResource,
  deleteProductionResource,
  getProductionResourceCostSummary,
  restoreProductionRecycleBinItem,
  saveProductionConstraints,
  getProductionConstraints,
} from '../app/services/productionService.js';
import { analyzeIntelligence, invalidateIntelligenceCache } from '../app/services/intelligenceService.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '../..');

let passed = 0;
async function test(name, fn) {
  await fn();
  passed += 1;
  console.log(`PASS: ${passed}. ${name}`);
}

// =========================================================================
// A. RESOURCE COST MODEL
// =========================================================================
await test('A1. Fixed, per_unit, and per_day calculations match exact arithmetic', () => {
  assert.equal(computeLineItemTotal({ basis: 'fixed', amountInr: 1000, quantity: 1 }), 1000);
  assert.equal(computeLineItemTotal({ basis: 'per_unit', amountInr: 250, quantity: 4 }), 1000);
  assert.equal(computeLineItemTotal({ basis: 'per_day', amountInr: 500, quantity: 1, days: 3 }), 1500);
  assert.equal(computeLineItemTotal({ basis: 'per_day', amountInr: 800, quantity: 2, days: 2 }), 3200);
});

await test('A2. ₹0 valid amount vs missing, excluded, invalid, and overflow protection', () => {
  assert.equal(computeLineItemTotal({ basis: 'fixed', amountInr: 0, quantity: 1 }), 0);
  assert.equal(normalizeResourceCosting({ includedInBudget: true, basis: 'fixed', amountInr: '' }).valid, false);
  assert.equal(normalizeResourceCosting({ includedInBudget: true, basis: 'fixed', amountInr: -10 }).valid, false);
  assert.equal(normalizeResourceCosting({ includedInBudget: true, basis: 'per_unit', amountInr: 100, quantity: 0 }).valid, false);
  assert.equal(normalizeResourceCosting({ includedInBudget: true, basis: 'per_day', amountInr: 100, quantity: 1, days: null }).valid, false);
  assert.equal(normalizeResourceCosting({ includedInBudget: true, basis: 'per_day', amountInr: 100000000000, quantity: 100000, days: 3650 }).valid, false, 'Must guard safe integer overflow');
  assert.equal(normalizeResourceCosting(null).costing, null);
  assert.equal(normalizeResourceCosting(undefined).costing, null);
});

await test('A3. Aggregation excludes cross-script, excluded, and unpriced resources', () => {
  const res = [
    { id: 'r1', scriptId: 'sA', name: 'Camera', category: 'Equipment', costing: { includedInBudget: true, basis: 'per_day', amountInr: 500, quantity: 1, days: 3 } },
    { id: 'r2', scriptId: 'sA', name: 'Crew', category: 'Crew', costing: { includedInBudget: true, basis: 'per_day', amountInr: 800, quantity: 2, days: 2 } },
    { id: 'r3', scriptId: 'sA', name: 'Location', category: 'Location', costing: { includedInBudget: false, basis: 'fixed', amountInr: 9999, quantity: 1, days: null } },
    { id: 'r4', scriptId: 'sA', name: 'Legacy Unpriced', category: 'Crew' },
    { id: 'r5', scriptId: 'sB', name: 'Other Script Cost', category: 'Props', costing: { includedInBudget: true, basis: 'fixed', amountInr: 50000, quantity: 1, days: null } },
  ];
  const agg = aggregateProductionResourceCosts(res, 'sA');
  assert.equal(agg.estimatedTotalCostInr, 4700);
  assert.equal(agg.includedLineItemCount, 2);
  assert.equal(agg.unpricedResourceCount, 1);
  assert.equal(agg.calculationSource, 'line_items');
  assert.equal(agg.lineItems.length, 2);
  assert.ok(buildResourceCostCacheKey(res, 'sA').includes('r1:1:per_day:500:1:3'));
});

// =========================================================================
// B, C, E. BACKEND PERSISTENCE, PRECEDENCE, LEGACY COMPATIBILITY & CONSISTENCY
// =========================================================================
const SID = 'script_test_res_costing_v1';
const OWNER = 'owner_test_res_costing_v1';
const SP = {
  id: SID,
  title: 'Resource Costing Test Script',
  scenes: [
    { id: 'sc1', number: 1, slugline: 'INT. ROOM - DAY', blocks: [{ id: 'b1', type: 'action', content: 'A desk sits near the window.' }] },
    { id: 'sc2', number: 2, slugline: 'EXT. GARDEN - DAY', blocks: [{ id: 'b2', type: 'action', content: 'Wind moves the trees.' }] },
  ],
};

try {
  db.scripts.push({ id: SID, ownerId: OWNER, title: 'Resource Costing Test Script', draft: 'Draft 1.0' });
  db.screenplays[SID] = JSON.parse(JSON.stringify(SP));
  const init = analyzeIntelligence(SID, { force: true });
  const REV = init.contentSha256;

  // C1. Real legacy constraint record with ONLY { shootDays: 1, budgetInr: 300 }
  await test('C1. Legacy record { shootDays: 1, budgetInr: 300 } keeps Breakdown readiness only', () => {
    db.scripts.find(s => s.id === SID).productionConstraintsByRevision = {
      [REV]: {
        scriptId: SID,
        ownerId: OWNER,
        revisionHash: REV,
        shootDays: 1,
        budgetInr: 300,
        constraintsFingerprint: '1:300',
        lastAppliedFingerprint: '1:300',
        status: 'APPLIED',
      },
    };
    const rec = getProductionConstraints(SID, REV);
    assert.equal(rec.configured, true);
    assert.equal(rec.constraints.shootDays, 1);
    assert.equal(rec.constraints.budgetInr, 300);
    assert.equal(rec.constraints.estimatedRequiredDays ?? null, null);
    assert.equal(rec.constraints.estimatedTotalCostInr ?? null, null);

    // Even if schedule rows exist, row count must NOT be treated as required-days estimate
    db.productionSchedule.push({ scriptId: SID, dayNumber: 1, sceneNumbers: [1] });
    const out = analyzeIntelligence(SID, { force: true });
    assert.equal(out.productionFeasibility.dimensions.breakdown.status, 'ASSESSED');
    assert.equal(out.productionFeasibility.dimensions.schedule.status, 'NOT_ASSESSED');
    assert.equal(out.productionFeasibility.dimensions.budget.status, 'NOT_ASSESSED');
    assert.equal(out.productionFeasibility.coverageLabel, 'Breakdown readiness only');
    assert.equal(out.scores.production, 96);
    db.productionSchedule = db.productionSchedule.filter(d => d.scriptId !== SID);
  });

  // B1. Manual estimate fallback when no line items exist
  await test('B1. Manual estimate fallback is used as user_estimate when no line items exist', () => {
    saveProductionConstraints(SID, {
      revisionHash: REV,
      shootDays: 1,
      budgetInr: 300,
      estimatedTotalCostInr: 1200,
      markApplied: true,
    }, { userId: OWNER });
    const out = analyzeIntelligence(SID);
    assert.equal(out.cached, false);
    assert.equal(out.productionFeasibility.dimensions.budget.estimatedCostSource, 'user_estimate');
    assert.equal(out.productionFeasibility.dimensions.budget.estimatedTotalCostInr, 1200);
    assert.equal(out.productionFeasibility.dimensions.budget.score, 25);
  });

  // B2. Structured resource line items take precedence over manual estimate (no double-counting!)
  await test('B2. Resource line items override manual estimate and invalidate cache immediately', async () => {
    const legacyRes = createProductionResource(SID, { name: 'Legacy Crew Member', category: 'Crew' });
    assert.equal(legacyRes.costing, null);

    const cam = createProductionResource(SID, {
      name: 'Camera Rental',
      category: 'Equipment',
      costing: { includedInBudget: true, basis: 'fixed', amountInr: 600, quantity: 1 },
    });
    const out1 = analyzeIntelligence(SID);
    assert.equal(out1.cached, false, 'Cache must invalidate on resource creation');
    assert.equal(out1.productionFeasibility.dimensions.budget.estimatedCostSource, 'line_items');
    assert.equal(out1.productionFeasibility.dimensions.budget.estimatedTotalCostInr, 600);
    assert.equal(out1.productionFeasibility.dimensions.budget.score, 50); // 300 / 600 = 50%

    // Update amount to ₹300 -> Budget Fit becomes 100%
    updateProductionResource(SID, cam.id, {
      costing: { includedInBudget: true, basis: 'fixed', amountInr: 300, quantity: 1 },
    });
    const out2 = analyzeIntelligence(SID);
    assert.equal(out2.productionFeasibility.dimensions.budget.estimatedTotalCostInr, 300);
    assert.equal(out2.productionFeasibility.dimensions.budget.score, 100);

    // Exclude resource -> falls back to manual estimate (₹1,200, user_estimate)
    updateProductionResource(SID, cam.id, {
      costing: { includedInBudget: false, basis: 'fixed', amountInr: 300, quantity: 1 },
    });
    const out3 = analyzeIntelligence(SID);
    assert.equal(out3.productionFeasibility.dimensions.budget.estimatedCostSource, 'user_estimate');
    assert.equal(out3.productionFeasibility.dimensions.budget.estimatedTotalCostInr, 1200);

    // Re-include, delete, and restore -> cost returns exactly once
    updateProductionResource(SID, cam.id, {
      costing: { includedInBudget: true, basis: 'fixed', amountInr: 1000, quantity: 1 },
    });
    const del = deleteProductionResource(SID, cam.id);
    assert.equal(getProductionResourceCostSummary(SID).estimatedTotalCostInr, null);

    await restoreProductionRecycleBinItem(SID, del.binId);
    const afterRestore = getProductionResourceCostSummary(SID);
    assert.equal(afterRestore.estimatedTotalCostInr, 1000);
    assert.equal(afterRestore.includedLineItemCount, 1);
  });

  // B3. Explicit ₹0 line-item total is assessed as ₹0 (not missing!)
  await test('B3. Explicit ₹0 line-item total is assessed as covered (score 100)', () => {
    db.productionResources = (db.productionResources || []).filter(r => r.scriptId !== SID);
    createProductionResource(SID, {
      name: 'Owned Camera',
      category: 'Equipment',
      costing: { includedInBudget: true, basis: 'fixed', amountInr: 0, quantity: 1 },
    });
    const out = analyzeIntelligence(SID);
    assert.equal(out.productionFeasibility.dimensions.budget.status, 'ASSESSED');
    assert.equal(out.productionFeasibility.dimensions.budget.estimatedCostSource, 'line_items');
    assert.equal(out.productionFeasibility.dimensions.budget.estimatedTotalCostInr, 0);
    assert.equal(out.productionFeasibility.dimensions.budget.score, 100);
  });

  // E1. Frontend shared call and backend authoritative call match identically
  await test('E1. Browser shared analyzer and backend intelligenceService return identical results', () => {
    const backendOut = analyzeIntelligence(SID, { force: true });
    const costSummary = getProductionResourceCostSummary(SID);
    const persisted = getProductionConstraints(SID, REV).constraints;
    const browserOut = analyzeScreenplayDeterministic(SP, {
      script: { id: SID, title: 'Resource Costing Test Script' },
      productionExtraction: {
        status: 'completed',
        items: [],
        costSummary,
        constraints: {
          shootDays: persisted.shootDays,
          budgetInr: persisted.budgetInr,
          estimatedRequiredDays: persisted.estimatedRequiredDays ?? null,
          estimatedTotalCostInr: persisted.estimatedTotalCostInr ?? null,
        },
      },
    });
    assert.equal(browserOut.scores.production, backendOut.scores.production);
    assert.equal(browserOut.productionFeasibility.coverageLabel, backendOut.productionFeasibility.coverageLabel);
    assert.equal(browserOut.productionFeasibility.dimensions.budget.score, backendOut.productionFeasibility.dimensions.budget.score);
    assert.equal(browserOut.productionFeasibility.dimensions.budget.estimatedCostSource, backendOut.productionFeasibility.dimensions.budget.estimatedCostSource);
    assert.equal(browserOut.productionFeasibility.dimensions.budget.estimatedTotalCostInr, backendOut.productionFeasibility.dimensions.budget.estimatedTotalCostInr);
  });
} finally {
  invalidateIntelligenceCache(SID);
  db.scripts = db.scripts.filter(s => s.id !== SID);
  delete db.screenplays[SID];
  db.productionResources = (db.productionResources || []).filter(r => r.scriptId !== SID);
  db.productionRecycleBin = (db.productionRecycleBin || []).filter(b => b.scriptId !== SID);
  db.productionSchedule = (db.productionSchedule || []).filter(d => d.scriptId !== SID);
}

// =========================================================================
// D. FRONTEND WIRING VERIFICATION
// =========================================================================
await test('D1. Frontend wires Budget Line Items UI, duplicate-push fix, and Recycle Bin', () => {
  const ia = fs.readFileSync(path.join(repoRoot, 'frontend/src/screens/individualAnalysis.js'), 'utf8');
  const apiJs = fs.readFileSync(path.join(repoRoot, 'frontend/src/services/api.js'), 'utf8');
  const ic = fs.readFileSync(path.join(repoRoot, 'frontend/src/utils/intelligenceClient.js'), 'utf8');

  assert.ok(ia.includes('id="prod-resources-cost-box"'), 'Must render Budget Line Items section');
  assert.ok(ia.includes('id="prod-res-cost-form"'), 'Must include create/edit cost form');
  assert.ok(ia.includes("moduleType: 'resources'"), 'Must mount Resources Recycle Bin');
  assert.ok(ia.includes('liveResources'), 'Must feed liveResources into recalculateProductionLive()');
  assert.ok(apiJs.includes('const deduped = list.filter(r => r.id !== res.resource.id);'), 'Must prevent duplicate push on resource create');
  assert.ok(ic.includes('aggregateProductionResourceCosts'), 'intelligenceClient must aggregate resource costs with shared helper');
});

console.log(`\nALL ${passed} PRODUCTION RESOURCE COSTING & LEGACY COMPATIBILITY TESTS PASSED.`);
