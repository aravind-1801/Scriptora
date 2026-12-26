/**
 * SCRIPTORA — Authoritative Pure Shared Production Scoring Model.
 *
 * Single source of truth used identically by frontend live preview AND backend
 * authoritative analysis.
 *
 * Supports TWO seamlessly integrated modes:
 *   Mode A — Automatic Production Planning Readiness (works even when BOTH
 *            optional calibration inputs are blank):
 *       - Breakdown evidence quality      (40%)
 *       - Production information coverage (35%)
 *       - Complexity preparedness         (25%)
 *     Plus a separate informational Production Complexity Index
 *     ("Low complexity" | "Moderate complexity" | "High complexity") that
 *     NEVER penalizes readiness simply because a film is larger.
 *
 *   Mode B — Planning Calibration (when explicit estimates exist):
 *       - Automatic Production Planning Readiness (60%)
 *       - Schedule Feasibility                    (20%): min(100, availableDays / requiredDays * 100)
 *       - Budget Feasibility                      (20%): min(100, availableBudget / estimatedCost * 100)
 *     Normalized strictly across ONLY genuinely assessed dimensions.
 *
 * Explicit value semantics:
 *   - null    => missing / unassessed (never coerced to 0 or 100)
 *   - 0       => explicitly entered zero (NEVER treated as missing)
 *   - integer => positive whole number
 */

export const AUTO_READINESS_WEIGHTS = Object.freeze({
  breakdownQuality: 0.4,
  informationCoverage: 0.35,
  complexityPreparedness: 0.25,
});

export const PRODUCTION_SCORE_WEIGHTS = Object.freeze({
  automaticReadiness: 0.6,
  schedule: 0.2,
  budget: 0.2,
  // Backward-compatible keys
  breakdown: 0.6,
});

export const MAX_PRODUCTION_SCORE = 96; // Global SCRIPTORA score ceiling convention
export const MAX_SHOOT_DAYS = 3650;
export const MAX_BUDGET_INR = 100000000000; // ₹10,000 Cr sanity bound

function toValidPositiveInt(raw, maxVal = MAX_SHOOT_DAYS) {
  if (raw === null || raw === undefined || typeof raw === 'boolean') return null;
  const str = String(raw).trim();
  if (!str || !/^\d+$/.test(str)) return null;
  const num = Number(str);
  if (!Number.isSafeInteger(num) || num <= 0 || num > maxVal) return null;
  return num;
}

function toValidNonNegativeInt(raw, maxVal = MAX_BUDGET_INR) {
  if (raw === null || raw === undefined || typeof raw === 'boolean') return null;
  const str = String(raw).trim();
  if (!str || !/^\d+$/.test(str)) return null;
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
 * Separate informational Production Complexity Index (NEVER reduces readiness).
 */
export function computeProductionComplexity({
  totalScenes = 0,
  uniqueLocations = null,
  speakingCharacters = null,
  extScenes = null,
  nightScenes = null,
  vehiclesCount = 0,
  practicalFxCount = 0,
  animalsCount = 0,
  activeElementCount = 0,
} = {}) {
  const scenes = Math.max(0, Number(totalScenes || 0));
  if (scenes === 0) {
    return {
      status: 'NOT_ASSESSED',
      level: 'Not assessed',
      index: null,
      description: 'Add screenplay scenes to assess production complexity.',
      factors: [],
    };
  }

  let points = 0;
  const factors = [];

  if (scenes >= 25) { points += 30; factors.push(`${scenes} scenes`); }
  else if (scenes >= 10) { points += 18; factors.push(`${scenes} scenes`); }
  else { points += 8; factors.push(`${scenes} scene${scenes === 1 ? '' : 's'}`); }

  if (uniqueLocations !== null && Number.isFinite(Number(uniqueLocations))) {
    const locs = Math.max(0, Number(uniqueLocations));
    if (locs >= 10) { points += 25; factors.push(`${locs} unique locations`); }
    else if (locs >= 4) { points += 15; factors.push(`${locs} unique locations`); }
    else if (locs > 0) { points += 6; factors.push(`${locs} unique location${locs === 1 ? '' : 's'}`); }
  }

  if (speakingCharacters !== null && Number.isFinite(Number(speakingCharacters))) {
    const cast = Math.max(0, Number(speakingCharacters));
    if (cast >= 10) { points += 15; factors.push(`${cast} speaking roles`); }
    else if (cast >= 5) { points += 9; factors.push(`${cast} speaking roles`); }
    else if (cast > 0) { points += 4; factors.push(`${cast} speaking role${cast === 1 ? '' : 's'}`); }
  }

  const ext = extScenes !== null && Number.isFinite(Number(extScenes)) ? Math.max(0, Number(extScenes)) : 0;
  const night = nightScenes !== null && Number.isFinite(Number(nightScenes)) ? Math.max(0, Number(nightScenes)) : 0;
  if (ext > 0) { points += 6; factors.push(`${ext} EXT scene${ext === 1 ? '' : 's'}`); }
  if (night > 0) { points += 8; factors.push(`${night} NIGHT scene${night === 1 ? '' : 's'}`); }

  const specialTotal = Math.max(0, Number(vehiclesCount || 0)) + Math.max(0, Number(practicalFxCount || 0)) + Math.max(0, Number(animalsCount || 0));
  if (specialTotal > 0) {
    points += Math.min(20, specialTotal * 6);
    const parts = [];
    if (vehiclesCount > 0) parts.push(`${vehiclesCount} vehicle${vehiclesCount === 1 ? '' : 's'}`);
    if (practicalFxCount > 0) parts.push(`${practicalFxCount} practical FX`);
    if (animalsCount > 0) parts.push(`${animalsCount} animal${animalsCount === 1 ? '' : 's'}`);
    factors.push(parts.join(', '));
  }

  const index = Math.max(0, Math.min(100, Math.round(points)));
  const level = index >= 65 ? 'High complexity' : (index >= 35 ? 'Moderate complexity' : 'Low complexity');
  const description = `${level} (${index}/100) based on ${factors.join(', ')}. Higher complexity reflects more planning needs, not a lower readiness score.`;

  return {
    status: 'ASSESSED',
    level,
    index,
    description,
    factors,
    activeElementCount: Math.max(0, Number(activeElementCount || 0)),
  };
}

/**
 * Pure, deterministic Production Planning Readiness scoring function.
 */
export function computeProductionScore({
  totalScenes = 0,
  headingCoverage = 0,
  locationClarityRatio = 0,
  extractionCompleted = false,
  intExtCoverage = null,
  dayNightCoverage = null,
  uniqueLocations = null,
  speakingCharacters = null,
  extScenes = null,
  nightScenes = null,
  vehiclesCount = 0,
  practicalFxCount = 0,
  animalsCount = 0,
  groundedElementRatio = null,
  linkedSceneRatio = null,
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

  // Explicit 0 is VALID for availableShootDays and availableBudgetInr!
  const availDays = toValidNonNegativeInt(availableShootDays, MAX_SHOOT_DAYS);
  const reqDays = toValidPositiveInt(estimatedRequiredDays, MAX_SHOOT_DAYS);
  const availBudget = toValidNonNegativeInt(availableBudgetInr, MAX_BUDGET_INR);
  const estCost = toValidNonNegativeInt(estimatedTotalCostInr, MAX_BUDGET_INR);

  const complexity = computeProductionComplexity({
    totalScenes: safeTotalScenes,
    uniqueLocations,
    speakingCharacters,
    extScenes,
    nightScenes,
    vehiclesCount,
    practicalFxCount,
    animalsCount,
    activeElementCount,
  });

  // =========================================================================
  // MODE A — Automatic Production Planning Readiness
  // =========================================================================
  const hasScreenplayEvidence = safeTotalScenes > 0 && extractionCompleted && safeHeadingCov !== null && safeLocClarity !== null;

  // 1) Breakdown evidence quality (40%)
  const breakdownAssessed = hasScreenplayEvidence;
  const breakdownRawScore = breakdownAssessed
    ? clampRaw100((safeHeadingCov * 50) + (safeLocClarity * 50))
    : null;

  // 2) Production information coverage (35%)
  let infoCoverageScore = null;
  if (hasScreenplayEvidence) {
    const signals = [];
    if (intExtCoverage !== null && Number.isFinite(Number(intExtCoverage))) {
      signals.push(Math.max(0, Math.min(1, Number(intExtCoverage))) * 100);
    } else {
      signals.push(safeHeadingCov * 100);
    }
    if (dayNightCoverage !== null && Number.isFinite(Number(dayNightCoverage))) {
      signals.push(Math.max(0, Math.min(1, Number(dayNightCoverage))) * 100);
    }
    signals.push(safeLocClarity * 100);
    if (groundedElementRatio !== null && Number.isFinite(Number(groundedElementRatio))) {
      signals.push(Math.max(0, Math.min(1, Number(groundedElementRatio))) * 100);
    }
    infoCoverageScore = clampRaw100(signals.reduce((a, b) => a + b, 0) / signals.length);
  }

  // 3) Complexity preparedness (25%) — never penalizes high complexity by itself!
  let complexityPreparednessScore = null;
  if (hasScreenplayEvidence) {
    if (linkedSceneRatio !== null && Number.isFinite(Number(linkedSceneRatio))) {
      complexityPreparednessScore = clampRaw100(Math.max(0, Math.min(1, Number(linkedSceneRatio))) * 100);
    } else if (safeLocClarity !== null) {
      // Base preparedness on documented heading/location clarity when element linkage ratio is unavailable
      complexityPreparednessScore = clampRaw100((safeHeadingCov * 0.5 + safeLocClarity * 0.5) * 100);
    }
  }

  const autoSubEntries = [];
  if (breakdownRawScore !== null) autoSubEntries.push({ w: AUTO_READINESS_WEIGHTS.breakdownQuality, s: breakdownRawScore });
  if (infoCoverageScore !== null) autoSubEntries.push({ w: AUTO_READINESS_WEIGHTS.informationCoverage, s: infoCoverageScore });
  if (complexityPreparednessScore !== null) autoSubEntries.push({ w: AUTO_READINESS_WEIGHTS.complexityPreparedness, s: complexityPreparednessScore });
  const autoTotalW = autoSubEntries.reduce((sum, e) => sum + e.w, 0);
  const autoReadinessScore = autoTotalW > 0
    ? clampRaw100(autoSubEntries.reduce((sum, e) => sum + e.w * e.s, 0) / autoTotalW)
    : null;

  // =========================================================================
  // MODE B — Optional Schedule & Budget Feasibility
  // =========================================================================
  const scheduleAssessed = availDays !== null && reqDays !== null;
  let scheduleRawScore = null;
  let scheduleRatioPct = null;
  if (scheduleAssessed) {
    const ratio = (availDays / reqDays) * 100;
    scheduleRatioPct = Math.round(ratio);
    scheduleRawScore = clampRaw100(Math.min(100, ratio));
  }

  const budgetAssessed = availBudget !== null && estCost !== null;
  let budgetRawScore = null;
  let budgetRatioPct = null;
  if (budgetAssessed) {
    if (estCost === 0) {
      budgetRatioPct = 100;
      budgetRawScore = 100;
    } else {
      const ratio = (availBudget / estCost) * 100;
      budgetRatioPct = Math.round(ratio);
      budgetRawScore = clampRaw100(Math.min(100, ratio));
    }
  }

  // Combined score: 60% Automatic Readiness + 20% Schedule + 20% Budget (normalized across assessed dimensions)
  const assessedEntries = [];
  if (autoReadinessScore !== null) {
    assessedEntries.push({ key: 'breakdown', weight: PRODUCTION_SCORE_WEIGHTS.automaticReadiness, rawScore: autoReadinessScore });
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

  const mode = (scheduleAssessed || budgetAssessed) ? 'calibrated' : 'automatic';

  // Explainable, evidence-grounded suggestions (zero invented costs or day thresholds)
  const suggestions = [];
  if (breakdownAssessed) {
    const hPct = Math.round(safeHeadingCov * 100);
    const lPct = Math.round(safeLocClarity * 100);
    suggestions.push(`Production planning readiness (${autoReadinessScore}/100): Heading coverage ${hPct}% and location clarity ${lPct}% across ${safeTotalScenes} scene(s).`);
  } else {
    suggestions.push('Production planning readiness has not been assessed because screenplay extraction or scene-heading data is incomplete.');
  }

  if (complexity.status === 'ASSESSED') {
    suggestions.push(`Complexity profile: ${complexity.description}`);
  }

  if (scheduleAssessed) {
    const srcLabel = requiredDaysSource === 'schedule' ? 'Production Schedule estimate' : 'your estimated requirement';
    if (availDays < reqDays) {
      suggestions.push(`Your plan has ${availDays} available shoot day${availDays === 1 ? '' : 's'}, while ${srcLabel} requires ${reqDays}. Review the assigned scenes or increase the available days.`);
    } else {
      suggestions.push(`Your available shooting days (${availDays}) meet ${srcLabel} (${reqDays}).`);
    }
  } else {
    suggestions.push('Schedule feasibility cannot be assessed because required shoot days have not been established.');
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
    suggestions.push('Budget feasibility cannot be assessed because no production cost estimate is available.');
  }

  const safeActive = Math.max(0, Number(activeElementCount || 0));
  const safeUnconfirmed = Math.max(0, Number(unconfirmedElementCount || 0));
  const safeDeleted = Math.max(0, Number(deletedElementCount || 0));
  if (safeActive > 0 && safeUnconfirmed > 0) {
    const queueSuffix = safeDeleted > 0 ? ` (${safeDeleted} in Recycle Bin)` : '';
    suggestions.push(`${safeUnconfirmed} of ${safeActive} extracted element${safeActive === 1 ? '' : 's'} still await confirmation against their screenplay evidence${queueSuffix}.`);
  } else if (safeActive > 0) {
    suggestions.push(`All ${safeActive} active element${safeActive === 1 ? '' : 's'} are confirmed.`);
  }

  const normalizedWeights = {};
  for (const e of assessedEntries) {
    normalizedWeights[e.key] = Number((e.weight / totalWeight).toFixed(4));
  }

  return {
    score: finalScore,
    automaticReadinessScore: autoReadinessScore,
    rawCombinedScore: rawCombined === null ? null : clampRaw100(rawCombined),
    scaleMax: applyGlobalCap ? MAX_PRODUCTION_SCORE : 100,
    mode,
    assessedDimensionsCount,
    totalDimensions: 3,
    coverageLabel,
    normalizedWeights,
    complexity,
    automaticSubDimensions: {
      breakdownQuality: breakdownRawScore,
      informationCoverage: infoCoverageScore,
      complexityPreparedness: complexityPreparednessScore,
    },
    dimensions: {
      breakdown: {
        assessed: breakdownAssessed,
        status: breakdownAssessed ? 'ASSESSED' : 'NOT_ASSESSED',
        score: breakdownRawScore,
        weight: PRODUCTION_SCORE_WEIGHTS.automaticReadiness,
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
    shootDays: availDays,
    budgetInr: availBudget,
    estimatedRequiredDays: reqDays,
    estimatedTotalCostInr: estCost,
    constraintsApplied: availDays !== null || availBudget !== null || reqDays !== null || estCost !== null,
  };
}
