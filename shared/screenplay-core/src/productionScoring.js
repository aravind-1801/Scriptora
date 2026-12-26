/**
 * SCRIPTORA — Authoritative Pure Shared Production Scoring Model.
 *
 * Single source of truth used identically by frontend live preview AND backend
 * authoritative analysis. Contains zero arbitrary scene/day thresholds, zero
 * location/day thresholds, zero hard-coded budget baselines, zero element-count
 * penalties, zero high-cost category penalties, and zero Needs Review penalties.
 *
 * Three transparent dimensions:
 *   1. Breakdown Readiness (weight 40%) — measured heading coverage & location clarity
 *   2. Schedule Feasibility (weight 30%) — min(100, availableDays / requiredDays * 100)
 *   3. Budget Feasibility   (weight 30%) — min(100, availableBudget / estimatedCost * 100)
 *
 * Combined score = weighted average normalized across ONLY assessed dimensions.
 * Unassessed dimensions are never coerced to 0 or 100.
 */

export const PRODUCTION_SCORE_WEIGHTS = Object.freeze({
  breakdown: 0.4,
  schedule: 0.3,
  budget: 0.3,
});

export const MAX_PRODUCTION_SCORE = 96; // Global SCRIPTORA score ceiling convention

export const MAX_SHOOT_DAYS = 3650;
export const MAX_BUDGET_INR = 100000000000; // ₹10,000 Cr sanity bound

function toValidPositiveInt(raw, maxVal = MAX_SHOOT_DAYS) {
  if (raw === null || raw === undefined) return null;
  const str = String(raw).trim();
  if (!str) return null;
  const num = Number(str);
  if (!Number.isSafeInteger(num) || num <= 0 || num > maxVal) return null;
  return num;
}

function toValidNonNegativeInt(raw, maxVal = MAX_BUDGET_INR) {
  if (raw === null || raw === undefined) return null;
  const str = String(raw).trim();
  if (!str) return null;
  const num = Number(str);
  if (!Number.isSafeInteger(num) || num < 0 || num > maxVal) return null;
  return num;
}

function clampRaw100(val) {
  if (typeof val !== 'number' || !Number.isFinite(val)) return null;
  return Math.max(0, Math.min(100, Math.round(val)));
}

function clampCapped(val, maxScore = MAX_PRODUCTION_SCORE) {
  if (typeof val !== 'number' || !Number.isFinite(val)) return null;
  return Math.max(0, Math.min(maxScore, Math.round(val)));
}

/**
 * Pure, deterministic Production scoring function.
 *
 * @param {object} input
 * @param {number} input.totalScenes
 * @param {number} [input.headingCoverage]         0..1 measured ratio of valid scene headings
 * @param {number} [input.locationClarityRatio]    0..1 measured ratio of identifiable locations
 * @param {boolean} [input.extractionCompleted]
 * @param {number|null} [input.availableShootDays] Existing Shoot Days input (positive int)
 * @param {number|null} [input.estimatedRequiredDays] Schedule-derived or user-provided estimate (positive int)
 * @param {string|null} [input.requiredDaysSource] 'schedule' | 'user' | null
 * @param {number|null} [input.availableBudgetInr] Available Production Budget in INR (>= 0)
 * @param {number|null} [input.estimatedTotalCostInr] Verified line-item total or user-provided estimate (>= 0)
 * @param {string|null} [input.estimatedCostSource] 'line_items' | 'user' | null
 * @param {number} [input.activeElementCount]      Descriptive metadata only — NEVER penalized
 * @param {number} [input.unconfirmedElementCount] Descriptive metadata only — NEVER penalized
 * @param {number} [input.deletedElementCount]     Descriptive metadata only — NEVER penalized
 * @param {boolean} [input.applyGlobalCap]         Default true (caps combined score at 96 to match global rubric)
 */
export function computeProductionScore({
  totalScenes = 0,
  headingCoverage = 0,
  locationClarityRatio = 0,
  extractionCompleted = false,
  availableShootDays = null,
  estimatedRequiredDays = null,
  requiredDaysSource = null,
  availableBudgetInr = null,
  estimatedTotalCostInr = null,
  estimatedCostSource = null,
  activeElementCount = 0,
  unconfirmedElementCount = 0,
  deletedElementCount = 0,
  applyGlobalCap = true,
} = {}) {
  const safeTotalScenes = Number.isFinite(Number(totalScenes)) ? Math.max(0, Number(totalScenes)) : 0;
  const safeHeadingCov = Number.isFinite(Number(headingCoverage)) ? Math.max(0, Math.min(1, Number(headingCoverage))) : null;
  const safeLocClarity = Number.isFinite(Number(locationClarityRatio)) ? Math.max(0, Math.min(1, Number(locationClarityRatio))) : null;

  const availDays = toValidPositiveInt(availableShootDays, MAX_SHOOT_DAYS);
  const reqDays = toValidPositiveInt(estimatedRequiredDays, MAX_SHOOT_DAYS);
  const availBudget = toValidNonNegativeInt(availableBudgetInr, MAX_BUDGET_INR);
  const estCost = toValidNonNegativeInt(estimatedTotalCostInr, MAX_BUDGET_INR);

  // A. Breakdown Readiness (0-100): purely measured screenplay heading & location evidence
  // Active/deleted element counts and review statuses NEVER affect this score.
  const breakdownAssessed = safeTotalScenes > 0 && extractionCompleted && safeHeadingCov !== null && safeLocClarity !== null;
  const breakdownRawScore = breakdownAssessed
    ? clampRaw100((safeHeadingCov * 50) + (safeLocClarity * 50))
    : null;

  // B. Schedule Feasibility (0-100): min(100, available / required * 100)
  // Requires BOTH available shoot days and an explicit/schedule-derived required-days estimate.
  const scheduleAssessed = availDays !== null && reqDays !== null;
  let scheduleRawScore = null;
  let scheduleRatioPct = null;
  if (scheduleAssessed) {
    const ratio = (availDays / reqDays) * 100;
    scheduleRatioPct = Math.round(ratio);
    scheduleRawScore = clampRaw100(Math.min(100, ratio));
  }

  // C. Budget Feasibility (0-100): min(100, available / estimatedCost * 100)
  // Handles ₹0 available budget and ₹0 estimated cost safely without division by zero.
  const budgetAssessed = availBudget !== null && estCost !== null;
  let budgetRawScore = null;
  let budgetRatioPct = null;
  if (budgetAssessed) {
    if (estCost === 0) {
      // Zero estimated cost is fully covered by any valid non-negative available budget (including ₹0).
      budgetRatioPct = 100;
      budgetRawScore = 100;
    } else {
      const ratio = (availBudget / estCost) * 100;
      budgetRatioPct = Math.round(ratio);
      budgetRawScore = clampRaw100(Math.min(100, ratio));
    }
  }

  // D. Weighted average normalized across ONLY assessed dimensions
  const assessedEntries = [];
  if (breakdownAssessed && breakdownRawScore !== null) {
    assessedEntries.push({ key: 'breakdown', weight: PRODUCTION_SCORE_WEIGHTS.breakdown, rawScore: breakdownRawScore });
  }
  if (scheduleAssessed && scheduleRawScore !== null) {
    assessedEntries.push({ key: 'schedule', weight: PRODUCTION_SCORE_WEIGHTS.schedule, rawScore: scheduleRawScore });
  }
  if (budgetAssessed && budgetRawScore !== null) {
    assessedEntries.push({ key: 'budget', weight: PRODUCTION_SCORE_WEIGHTS.budget, rawScore: budgetRawScore });
  }

  const assessedDimensionsCount = assessedEntries.length;
  const totalWeight = assessedEntries.reduce((sum, e) => sum + e.weight, 0);
  const rawCombined = totalWeight > 0
    ? assessedEntries.reduce((sum, e) => sum + (e.rawScore * e.weight), 0) / totalWeight
    : null;

  const finalScore = rawCombined === null
    ? null
    : (applyGlobalCap ? clampCapped(rawCombined, MAX_PRODUCTION_SCORE) : clampRaw100(rawCombined));

  const coverageLabel = assessedDimensionsCount === 0
    ? 'Not assessed'
    : (assessedDimensionsCount === 1 && breakdownAssessed
        ? 'Breakdown readiness only'
        : `${assessedDimensionsCount} of 3 dimensions assessed`);

  // Explainable, evidence-grounded suggestions (NEVER invent costs, salaries, or required days)
  const suggestions = [];
  if (breakdownAssessed) {
    const hPct = Math.round(safeHeadingCov * 100);
    const lPct = Math.round(safeLocClarity * 100);
    suggestions.push(`Breakdown readiness (${breakdownRawScore}/100): Standard scene heading coverage ${hPct}% and identifiable location clarity ${lPct}% across ${safeTotalScenes} scene(s).`);
  } else {
    suggestions.push('Breakdown readiness has not been assessed because screenplay extraction or scene-heading data is incomplete.');
  }

  if (scheduleAssessed) {
    const srcLabel = requiredDaysSource === 'schedule' ? 'Production Schedule estimate' : 'your estimated requirement';
    if (availDays < reqDays) {
      suggestions.push(`Your plan has ${availDays} available shoot day${availDays === 1 ? '' : 's'}, while ${srcLabel} requires ${reqDays}. Review the assigned scenes or increase the available days.`);
    } else {
      suggestions.push(`Your available shooting days (${availDays}) meet ${srcLabel} (${reqDays}).`);
    }
  } else if (availDays !== null && reqDays === null) {
    suggestions.push('Schedule feasibility has not been assessed because required shooting days are not yet estimated.');
  } else if (availDays === null && reqDays !== null) {
    suggestions.push('Schedule feasibility has not been assessed because available shooting days are not yet entered.');
  } else {
    suggestions.push('Schedule feasibility has not been assessed because required shooting days are not yet estimated.');
  }

  const resolvedCostSource = estCost !== null
    ? (estimatedCostSource === 'line_items' ? 'line_items' : 'user_estimate')
    : null;
  if (budgetAssessed) {
    const srcLabel = resolvedCostSource === 'line_items' ? 'structured resource line items' : 'your estimated production cost';
    if (estCost === 0) {
      suggestions.push(`Available budget: ₹${availBudget.toLocaleString('en-IN')}. Estimated production cost: ₹0 (${srcLabel}). Your plan covers the estimated cost.`);
    } else if (availBudget < estCost) {
      suggestions.push(`Available budget: ₹${availBudget.toLocaleString('en-IN')}. Estimated production cost: ₹${estCost.toLocaleString('en-IN')} (${srcLabel}). The current budget covers approximately ${budgetRatioPct}% of the estimate.`);
    } else {
      suggestions.push(`Your available budget (₹${availBudget.toLocaleString('en-IN')}) covers the current estimated production cost (₹${estCost.toLocaleString('en-IN')} from ${srcLabel}).`);
    }
  } else {
    suggestions.push('Budget feasibility has not been assessed because estimated production costs are unavailable.');
  }

  // Neutral review-queue metadata (never implies added expense or difficulty)
  const safeActive = Math.max(0, Number(activeElementCount || 0));
  const safeUnconfirmed = Math.max(0, Number(unconfirmedElementCount || 0));
  const safeDeleted = Math.max(0, Number(deletedElementCount || 0));
  if (safeActive > 0) {
    const queueSuffix = safeDeleted > 0 ? ` (${safeDeleted} in Recycle Bin)` : '';
    suggestions.push(`${safeUnconfirmed} of ${safeActive} active element${safeActive === 1 ? '' : 's'} await review${queueSuffix}.`);
  } else if (safeDeleted > 0) {
    suggestions.push(`0 active elements (${safeDeleted} in Recycle Bin).`);
  }

  const normalizedWeights = {};
  for (const e of assessedEntries) {
    normalizedWeights[e.key] = Number((e.weight / totalWeight).toFixed(4));
  }

  return {
    score: finalScore,
    rawCombinedScore: rawCombined === null ? null : clampRaw100(rawCombined),
    scaleMax: applyGlobalCap ? MAX_PRODUCTION_SCORE : 100,
    assessedDimensionsCount,
    totalDimensions: 3,
    coverageLabel,
    normalizedWeights,
    dimensions: {
      breakdown: {
        assessed: breakdownAssessed,
        status: breakdownAssessed ? 'ASSESSED' : 'NOT_ASSESSED',
        score: breakdownRawScore,
        weight: PRODUCTION_SCORE_WEIGHTS.breakdown,
        headingCoveragePct: safeHeadingCov === null ? null : Math.round(safeHeadingCov * 100),
        locationClarityPct: safeLocClarity === null ? null : Math.round(safeLocClarity * 100),
      },
      schedule: {
        assessed: scheduleAssessed,
        status: scheduleAssessed ? 'ASSESSED' : 'NOT_ASSESSED',
        score: scheduleRawScore,
        weight: PRODUCTION_SCORE_WEIGHTS.schedule,
        availableShootDays: availDays,
        estimatedRequiredDays: reqDays,
        requiredDaysSource: reqDays !== null ? (requiredDaysSource || 'user') : null,
        fitPct: scheduleRatioPct,
      },
      budget: {
        assessed: budgetAssessed,
        status: budgetAssessed ? 'ASSESSED' : 'NOT_ASSESSED',
        score: budgetRawScore,
        weight: PRODUCTION_SCORE_WEIGHTS.budget,
        availableBudgetInr: availBudget,
        estimatedTotalCostInr: estCost,
        estimatedCostSource: resolvedCostSource,
        fitPct: budgetRatioPct,
      },
    },
    metadata: {
      activeElementCount: safeActive,
      unconfirmedElementCount: safeUnconfirmed,
      deletedElementCount: safeDeleted,
    },
    suggestions,
    // Backward-compatible legacy shape fields (null/0 where arbitrary baselines were removed)
    shootDays: availDays,
    budgetInr: availBudget,
    estimatedRequiredDays: reqDays,
    estimatedTotalCostInr: estCost,
    constraintsApplied: availDays !== null || availBudget !== null || reqDays !== null || estCost !== null,
  };
}
