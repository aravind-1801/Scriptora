import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

process.env.NODE_ENV = 'test';

import { computeProductionScore, PRODUCTION_SCORE_WEIGHTS, MAX_PRODUCTION_SCORE } from '../../shared/screenplay-core/src/productionScoring.js';
import { analyzeScreenplayDeterministic } from '../../shared/screenplay-core/src/screenplayAnalytics.js';
import { db } from '../app/models/db.js';
import {
  saveProductionConstraints,
  getProductionConstraints,
  deleteProductionEvidence,
  getDeletedProductionEvidence,
  restoreProductionRecycleBinItem,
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
// A. SCORING LOGIC — No arbitrary scene/day, location/day, budget, element, or review penalties
// =========================================================================
await test('A1. 5 scenes, 3 locations, 14 active elements, 100% Needs Review produce NO arbitrary penalty', () => {
  const base = computeProductionScore({
    totalScenes: 5,
    headingCoverage: 1,
    locationClarityRatio: 1,
    extractionCompleted: true,
    availableShootDays: 1,
    availableBudgetInr: 300,
    activeElementCount: 14,
    unconfirmedElementCount: 14,
    deletedElementCount: 0,
  });

  // Only Breakdown Readiness is assessed (no requiredDays or estimatedCost)
  assert.equal(base.assessedDimensionsCount, 1);
  assert.equal(base.coverageLabel, 'Breakdown readiness only');
  assert.equal(base.dimensions.breakdown.status, 'ASSESSED');
  assert.equal(base.dimensions.breakdown.score, 100);
  assert.equal(base.dimensions.schedule.status, 'NOT_ASSESSED');
  assert.equal(base.dimensions.schedule.score, null);
  assert.equal(base.dimensions.budget.status, 'NOT_ASSESSED');
  assert.equal(base.dimensions.budget.score, null);
  assert.equal(base.score, MAX_PRODUCTION_SCORE, 'No arbitrary penalty should reduce 100% breakdown readiness below cap');

  // Verify no invented ₹5,800 baseline or tight-pace text in suggestions
  const joined = base.suggestions.join('\n');
  assert.ok(!joined.includes('5,800'), 'Must not mention arbitrary ₹5,800 baseline');
  assert.ok(!joined.toLowerCase().includes('tight pace'), 'Must not claim tight pace from scene count alone');
  assert.ok(joined.includes('Schedule feasibility cannot be assessed'), 'Must disclose unassessed schedule');
  assert.ok(joined.includes('Budget feasibility cannot be assessed'), 'Must disclose unassessed budget');
  assert.ok(joined.includes('14 of 14 extracted elements still await confirmation'), 'Review queue must be neutral metadata');
});

await test('A2. Changing active element count or review percentage never changes score', () => {
  const few = computeProductionScore({
    totalScenes: 5,
    headingCoverage: 0.8,
    locationClarityRatio: 0.9,
    extractionCompleted: true,
    availableShootDays: 2,
    estimatedRequiredDays: 2,
    availableBudgetInr: 10000,
    estimatedTotalCostInr: 10000,
    activeElementCount: 2,
    unconfirmedElementCount: 0,
  });
  const many = computeProductionScore({
    totalScenes: 5,
    headingCoverage: 0.8,
    locationClarityRatio: 0.9,
    extractionCompleted: true,
    availableShootDays: 2,
    estimatedRequiredDays: 2,
    availableBudgetInr: 10000,
    estimatedTotalCostInr: 10000,
    activeElementCount: 50,
    unconfirmedElementCount: 50,
  });
  assert.equal(few.score, many.score);
  assert.equal(few.dimensions.breakdown.score, many.dimensions.breakdown.score);
  assert.equal(few.dimensions.schedule.score, many.dimensions.schedule.score);
  assert.equal(few.dimensions.budget.score, many.dimensions.budget.score);
});

await test('A3. Insufficient evidence returns Not Assessed (score: null)', () => {
  const empty = computeProductionScore({
    totalScenes: 0,
    headingCoverage: 0,
    locationClarityRatio: 0,
    extractionCompleted: false,
  });
  assert.equal(empty.score, null);
  assert.equal(empty.assessedDimensionsCount, 0);
  assert.equal(empty.coverageLabel, 'Not assessed');
});

// =========================================================================
// B. SCHEDULE FEASIBILITY — min(100, available / required * 100)
// =========================================================================
await test('B1. Schedule Fit scales proportionally and caps at 100', () => {
  const under = computeProductionScore({
    totalScenes: 5, headingCoverage: 1, locationClarityRatio: 1, extractionCompleted: true,
    availableShootDays: 1, estimatedRequiredDays: 4,
  });
  assert.equal(under.dimensions.schedule.score, 25);
  assert.equal(under.assessedDimensionsCount, 2);
  assert.equal(under.coverageLabel, '2 of 3 dimensions assessed');
  assert.ok(under.suggestions.some(s => s.includes('1 available shoot day') && s.includes('requires 4')));

  const exact = computeProductionScore({
    totalScenes: 5, headingCoverage: 1, locationClarityRatio: 1, extractionCompleted: true,
    availableShootDays: 4, estimatedRequiredDays: 4,
  });
  assert.equal(exact.dimensions.schedule.score, 100);

  const surplus = computeProductionScore({
    totalScenes: 5, headingCoverage: 1, locationClarityRatio: 1, extractionCompleted: true,
    availableShootDays: 20, estimatedRequiredDays: 4,
  });
  assert.equal(surplus.dimensions.schedule.score, 100, 'Surplus days must not exceed 100');
  assert.equal(surplus.score, exact.score, 'Surplus days must not increase combined score beyond cap');
});

// =========================================================================
// C. BUDGET FEASIBILITY — min(100, available / estimated * 100), handles ₹0 safely
// =========================================================================
await test('C1. Budget Fit scales proportionally, caps at 100, and handles ₹0 safely', () => {
  const partial = computeProductionScore({
    totalScenes: 5, headingCoverage: 1, locationClarityRatio: 1, extractionCompleted: true,
    availableBudgetInr: 2500, estimatedTotalCostInr: 10000,
  });
  assert.equal(partial.dimensions.budget.score, 25);
  assert.equal(partial.dimensions.budget.fitPct, 25);
  assert.ok(partial.suggestions.some(s => s.includes('25%')));

  const zeroAvail = computeProductionScore({
    totalScenes: 5, headingCoverage: 1, locationClarityRatio: 1, extractionCompleted: true,
    availableBudgetInr: 0, estimatedTotalCostInr: 5000,
  });
  assert.equal(zeroAvail.dimensions.budget.status, 'ASSESSED');
  assert.equal(zeroAvail.dimensions.budget.score, 0);

  const zeroEst = computeProductionScore({
    totalScenes: 5, headingCoverage: 1, locationClarityRatio: 1, extractionCompleted: true,
    availableBudgetInr: 0, estimatedTotalCostInr: 0,
  });
  assert.equal(zeroEst.dimensions.budget.status, 'ASSESSED');
  assert.equal(zeroEst.dimensions.budget.score, 100);

  const surplus = computeProductionScore({
    totalScenes: 5, headingCoverage: 1, locationClarityRatio: 1, extractionCompleted: true,
    availableBudgetInr: 500000, estimatedTotalCostInr: 10000,
  });
  assert.equal(surplus.dimensions.budget.score, 100, 'Surplus budget must not exceed 100');
});

await test('C2. Normalized weights across all 3 dimensions sum accurately (60/20/20)', () => {
  const full = computeProductionScore({
    totalScenes: 5, headingCoverage: 0.8, locationClarityRatio: 0.8, extractionCompleted: true,
    availableShootDays: 2, estimatedRequiredDays: 4, // 50
    availableBudgetInr: 5000, estimatedTotalCostInr: 10000, // 50
    applyGlobalCap: false,
  });
  // Expected: 80*0.6 + 50*0.2 + 50*0.2 = 48 + 10 + 10 = 68
  assert.equal(full.score, 68);
  assert.equal(full.assessedDimensionsCount, 3);
  assert.equal(full.coverageLabel, '3 of 3 dimensions assessed');
  assert.equal(
    Number((PRODUCTION_SCORE_WEIGHTS.automaticReadiness + PRODUCTION_SCORE_WEIGHTS.schedule + PRODUCTION_SCORE_WEIGHTS.budget).toFixed(2)),
    1
  );
});

// =========================================================================
// D & F. BACKEND + SHARED CONSISTENCY, DELETION STABILITY & CACHE INVALIDATION
// =========================================================================
const TEST_SID = 'script_test_prod_scoring_v2';
const TEST_OWNER = 'owner_test_prod_scoring_v2';
const TEST_SP = {
  id: TEST_SID,
  title: 'Test Scoring Script',
  scenes: [
    { id: 'sc1', number: 1, heading: 'INT. ROOM - DAY', blocks: [{ id: 'b1', type: 'action', content: 'A car keys sit on a desk.' }, { id: 'b2', type: 'character', content: 'ADI' }, { id: 'b3', type: 'dialogue', content: 'Hello.' }] },
    { id: 'sc2', number: 2, heading: 'EXT. STREET - NIGHT', blocks: [{ id: 'b4', type: 'action', content: 'Adi walks down the street.' }] },
  ],
};

try {
  db.scripts.push({ id: TEST_SID, ownerId: TEST_OWNER, title: 'Test Scoring Script', draft: 'Draft 1.0' });
  db.screenplays[TEST_SID] = JSON.parse(JSON.stringify(TEST_SP));

  await test('F1. Backend persistence supports optional estimates, validates bounds, and matches shared scoring', async () => {
    const first = analyzeIntelligence(TEST_SID, { force: true });
    const rev = first.contentSha256;

    // Invalid optional values must be rejected
    assert.throws(() => saveProductionConstraints(TEST_SID, { revisionHash: rev, shootDays: 2, budgetInr: 5000, estimatedRequiredDays: 0 }, { userId: TEST_OWNER }));
    assert.throws(() => saveProductionConstraints(TEST_SID, { revisionHash: rev, shootDays: 2, budgetInr: 5000, estimatedTotalCostInr: -100 }, { userId: TEST_OWNER }));

    // Save with explicit estimates
    saveProductionConstraints(TEST_SID, {
      revisionHash: rev,
      shootDays: 1,
      budgetInr: 5000,
      estimatedRequiredDays: 2,
      estimatedTotalCostInr: 10000,
      markApplied: true,
    }, { userId: TEST_OWNER });

    const persisted = getProductionConstraints(TEST_SID, rev);
    assert.equal(persisted.constraints.estimatedRequiredDays, 2);
    assert.equal(persisted.constraints.estimatedTotalCostInr, 10000);

    // Backend analyzeIntelligence must NOT return stale cached entry after constraint update
    const updated = analyzeIntelligence(TEST_SID);
    assert.equal(updated.cached, false, 'Cache must invalidate when constraints change');
    assert.equal(updated.productionFeasibility.dimensions.schedule.score, 50);
    assert.equal(updated.productionFeasibility.dimensions.budget.score, 50);

    // Direct call to shared deterministic analyzer with identical extracted items must produce identical score
    const { extractProductionBreakdownDeterministic } = await import('../../shared/screenplay-core/src/productionExtractor.js');
    const rawExt = extractProductionBreakdownDeterministic(TEST_SP, TEST_SID);
    const direct = analyzeScreenplayDeterministic(TEST_SP, {
      script: { id: TEST_SID, title: 'Test Scoring Script' },
      productionExtraction: {
        ...rawExt,
        status: 'completed',
        items: rawExt.items || [],
        constraints: {
          shootDays: 1,
          budgetInr: 5000,
          estimatedRequiredDays: 2,
          estimatedTotalCostInr: 10000,
        },
      },
    });
    assert.equal(updated.scores.production, direct.scores.production, 'Backend and shared frontend analyzer must match identically');
  });

  await test('D1. Deleting and restoring optional extracted evidence leaves Production score stable', async () => {
    const before = analyzeIntelligence(TEST_SID, { force: true });
    const rev = before.contentSha256;
    const scoreBefore = before.scores.production;

    // Delete an extracted item
    deleteProductionEvidence(TEST_SID, ['ev_dummy_opt_1'], { revisionHash: rev, userId: TEST_OWNER, elementsById: { ev_dummy_opt_1: { name: 'Keys', category: 'Props', sceneNumber: 1 } } });
    const afterDel = analyzeIntelligence(TEST_SID);
    assert.equal(afterDel.scores.production, scoreBefore, 'Deleting an optional extracted item must not change Production score');

    // Restore it
    const binList = getDeletedProductionEvidence(TEST_SID, rev);
    await restoreProductionRecycleBinItem(TEST_SID, binList.items[0].id);
    const afterRestore = analyzeIntelligence(TEST_SID);
    assert.equal(afterRestore.scores.production, scoreBefore, 'Restoring an optional extracted item must not change Production score');
  });

  await test('F2. Legacy records without optional estimates remain compatible', () => {
    const rev = analyzeIntelligence(TEST_SID, { force: true }).contentSha256;
    saveProductionConstraints(TEST_SID, { revisionHash: rev, shootDays: 3, budgetInr: 4000, markApplied: true }, { userId: TEST_OWNER });
    const rec = getProductionConstraints(TEST_SID, rev);
    assert.equal(rec.configured, true);
    assert.equal(rec.constraints.shootDays, 3);
    assert.equal(rec.constraints.budgetInr, 4000);
    // Preserves previously set optional estimates unless explicitly cleared
    assert.equal(rec.constraints.estimatedRequiredDays, 2);
  });
} finally {
  invalidateIntelligenceCache(TEST_SID);
  db.scripts = db.scripts.filter(s => s.id !== TEST_SID);
  delete db.screenplays[TEST_SID];
  db.productionRecycleBin = (db.productionRecycleBin || []).filter(b => b.scriptId !== TEST_SID);
}

// =========================================================================
// E. LIVE FRONTEND WIRING CHECKS
// =========================================================================
await test('E1. individualAnalysis.js wires live recalculation on all 4 inputs without stale lastApplied', () => {
  const ia = fs.readFileSync(path.join(repoRoot, 'frontend/src/screens/individualAnalysis.js'), 'utf8');
  assert.ok(ia.includes('id="prod-est-required-days-input"'), 'Must include Est. Required Days input');
  assert.ok(ia.includes('id="prod-est-total-cost-input"'), 'Must include Est. Total Cost input');
  assert.ok(ia.includes('recalculateProductionLive()'), 'Input handlers must invoke recalculateProductionLive() immediately');
  assert.ok(ia.includes('const seq = ++liveRecalcSeq;'), 'Must guard against out-of-order stale calculations');
  assert.ok(!ia.includes('getEffectiveConstraints'), 'Stale getEffectiveConstraints() helper must be removed');
  assert.ok(ia.includes('!reqDaysDirty && reqDaysInput'), 'Hydration must protect dirty reqDaysInput');
  assert.ok(ia.includes('!estCostDirty && estCostInput'), 'Hydration must protect dirty estCostInput');
});

console.log(`\nALL ${passed} PRODUCTION SCORING & LIVE-UPDATE TESTS PASSED.`);
