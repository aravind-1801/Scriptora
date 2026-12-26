import { db, persistScriptState } from '../models/db.js';
import {
  analyzeScreenplayDeterministic,
  computeScreenplayHashSync
} from './deterministic/screenplayAnalytics.js';
import {
  parseScreenplay,
  lintScreenplay,
  screenplayToFountainText
} from './deterministic/screenplayParser.js';
import { extractProductionBreakdownDeterministic } from './deterministic/productionExtractor.js';
import { aggregateProductionResourceCosts, buildResourceCostCacheKey } from '../../../shared/screenplay-core/src/resourceCosting.js';
import {
  answerQueryDeterministic,
  buildDeterministicBrief
} from './deterministic/screenplayQa.js';
import { getMlCapabilities } from './mlInferenceAdapter.js';

// Bounded in-memory analysis cache keyed by scriptId -> { contentSha256, analysis }
const MAX_CACHE_ENTRIES = 64;
const analysisCache = new Map();

export function invalidateIntelligenceCache(scriptId) {
  if (!scriptId) {
    analysisCache.clear();
    return;
  }
  analysisCache.delete(scriptId);
}

function getActiveScreenplay(scriptId) {
  return db.screenplays?.[scriptId] || null;
}

export function analyzeIntelligence(scriptId, { screenplayOverride = null, force = false } = {}) {
  const script = db.scripts.find(s => s.id === scriptId) || null;
  const activeScreenplay = screenplayOverride && Array.isArray(screenplayOverride.scenes)
    ? screenplayOverride
    : getActiveScreenplay(scriptId);

  if (!script && !activeScreenplay) {
    return null;
  }

  const targetHash = computeScreenplayHashSync(activeScreenplay);

  // Resolve persisted revision-scoped Production constraints & soft-deleted evidence IDs
  const constraintsMap = script?.productionConstraintsByRevision && typeof script.productionConstraintsByRevision === 'object'
    ? script.productionConstraintsByRevision
    : {};
  const persistedConstraints = constraintsMap[targetHash] || constraintsMap.latest || null;

  // Aggregate active script-scoped Production Resources costing (NEVER invent schedule row counts as required days)
  const scriptResources = Array.isArray(db.productionResources)
    ? db.productionResources.filter(r => r.scriptId === scriptId)
    : [];
  const costSummary = aggregateProductionResourceCosts(scriptResources, scriptId);
  const resourceCostKey = buildResourceCostCacheKey(scriptResources, scriptId);

  const deletedBinEntries = Array.isArray(db.productionRecycleBin)
    ? db.productionRecycleBin.filter(entry =>
        entry.scriptId === scriptId &&
        entry.moduleType === 'extracted_evidence' &&
        (!entry.revisionHash || entry.revisionHash === targetHash)
      )
    : [];
  const deletedIdSet = new Set(deletedBinEntries.map(e => String(e.entityId || '')).filter(Boolean));
  const deletedIdsKey = [...deletedIdSet].sort().join(',');

  const constraintsKey = persistedConstraints
    ? `${persistedConstraints.shootDays ?? 'n'}:${persistedConstraints.budgetInr ?? 'n'}:${persistedConstraints.estimatedRequiredDays ?? 'n'}:${persistedConstraints.estimatedTotalCostInr ?? 'n'}`
    : 'none';
  const cacheVariantKey = `${targetHash}|${constraintsKey}|${resourceCostKey}|${deletedIdsKey}`;

  if (!force && !screenplayOverride) {
    const cachedEntry = analysisCache.get(scriptId);
    if (cachedEntry && cachedEntry.cacheVariantKey === cacheVariantKey) {
      return {
        ...cachedEntry.analysis,
        cached: true,
        context: script?.context || null,
        logline: script?.logline || '',
        synopsis: script?.synopsis || '',
        mlAdapter: getMlCapabilities()
      };
    }
  }

  let productionExtraction = null;
  try {
    const rawExt = extractProductionBreakdownDeterministic(activeScreenplay, scriptId || script?.id || null);
    const allExtItems = Array.isArray(rawExt?.items) ? rawExt.items : [];
    const activeItems = deletedIdSet.size > 0
      ? allExtItems.filter(it => !deletedIdSet.has(it.id))
      : allExtItems;
    const byCategory = { Cast: 0, Locations: 0, Props: 0, Vehicles: 0, Costumes: 0, 'Practical FX': 0, Animals: 0 };
    for (const it of activeItems) {
      if (it?.category && Object.prototype.hasOwnProperty.call(byCategory, it.category)) {
        byCategory[it.category]++;
      }
    }
    const effectiveReqDays = persistedConstraints?.estimatedRequiredDays ?? null;
    const requiredDaysSource = effectiveReqDays !== null ? 'user' : null;
    const hasLineItems = costSummary.calculationSource === 'line_items' && typeof costSummary.estimatedTotalCostInr === 'number';
    const manualCost = persistedConstraints?.estimatedTotalCostInr ?? null;
    const resolvedEstCost = hasLineItems ? costSummary.estimatedTotalCostInr : manualCost;
    const resolvedCostSource = hasLineItems ? 'line_items' : (manualCost !== null ? 'user_estimate' : null);

    productionExtraction = {
      ...rawExt,
      status: 'completed',
      items: activeItems,
      totalExtracted: activeItems.length,
      byCategory,
      deletedCount: deletedIdSet.size,
      costSummary,
      constraints: persistedConstraints
        ? {
            shootDays: persistedConstraints.shootDays ?? null,
            budgetInr: persistedConstraints.budgetInr ?? null,
            estimatedRequiredDays: effectiveReqDays,
            requiredDaysSource,
            estimatedTotalCostInr: resolvedEstCost,
            estimatedCostSource: resolvedCostSource,
          }
        : (hasLineItems
            ? {
                estimatedTotalCostInr: costSummary.estimatedTotalCostInr,
                estimatedCostSource: 'line_items',
              }
            : null),
    };
  } catch (err) {
    productionExtraction = {
      status: 'failed',
      error: err?.message || 'production_extraction_failed',
      items: [],
    };
  }

  const analysis = analyzeScreenplayDeterministic(activeScreenplay, {
    script,
    context: script?.context || null,
    productionExtraction,
  });

  if (!screenplayOverride && scriptId) {
    if (analysisCache.size >= MAX_CACHE_ENTRIES) {
      const oldestKey = analysisCache.keys().next().value;
      if (oldestKey) analysisCache.delete(oldestKey);
    }
    analysisCache.set(scriptId, {
      contentSha256: analysis.contentSha256,
      cacheVariantKey,
      analysis
    });

    if (script && analysis.scores) {
      script.analysisScores = { ...analysis.scores };
    }
  }

  return {
    ...analysis,
    cached: false,
    context: script?.context || null,
    logline: script?.logline || '',
    synopsis: script?.synopsis || '',
    mlAdapter: getMlCapabilities()
  };
}

export function getIntelligence(scriptId) {
  const script = db.scripts.find(s => s.id === scriptId);
  if (!script) {
    return {
      scores: null,
      context: null,
      logline: '',
      synopsis: ''
    };
  }

  return analyzeIntelligence(scriptId) || {
    scores: script.analysisScores,
    context: script.context,
    logline: script.logline || '',
    synopsis: script.synopsis || ''
  };
}

export function updateContext(scriptId, context) {
  const script = db.scripts.find(s => s.id === scriptId);
  if (!script) return context || {};
  script.context = {
    ...(script.context || {}),
    ...context
  };
  if (context.format) script.format = context.format;
  if (context.industry) script.industry = context.industry;
  script.updated = 'Just now';
  invalidateIntelligenceCache(scriptId);
  persistScriptState(scriptId);
  return script.context;
}

export function saveBrief(scriptId, type, text) {
  const script = db.scripts.find(s => s.id === scriptId);
  if (!script) return null;
  const field = type === 'synopsis' ? 'synopsis' : 'logline';
  script[field] = String(text || '').trim();
  script.updated = 'Just now';
  persistScriptState(scriptId);
  return { type: field, text: script[field], savedAt: new Date().toISOString() };
}

export function lintScreenplayById(scriptId, { format = 'auto', content = null } = {}) {
  const screenplay = getActiveScreenplay(scriptId);
  let textToLint = typeof content === 'string' ? content : null;
  let fmt = String(format || 'auto').trim().toLowerCase();

  if (textToLint === null) {
    textToLint = screenplayToFountainText(screenplay);
    fmt = 'fountain';
  } else if (fmt === 'auto') {
    fmt = textToLint.trimStart().startsWith('<') && /<FinalDraft\b|<Paragraph\b/i.test(textToLint)
      ? 'fdx'
      : 'fountain';
  }

  const parseResult = parseScreenplay(textToLint, fmt);
  const findings = lintScreenplay(textToLint, parseResult, fmt);
  const errorCount = findings.filter(f => f.severity === 'ERROR').length;
  const warningCount = findings.filter(f => f.severity === 'WARNING').length;
  const conformanceRate = parseResult.elements.length > 0
    ? Number(Math.max(0, 1 - (errorCount * 2 + warningCount) / parseResult.elements.length).toFixed(4))
    : (parseResult.parse_status === 'MALFORMED_XML' ? 0 : 1);

  return {
    scriptId,
    format: fmt,
    contentSha256: computeScreenplayHashSync(screenplay),
    engineVersion: 'p2-fountain-fdx-js-1.0.0',
    provenance: 'ds_27_screenplay_format_conventions (CC0-1.0)',
    parseStatus: parseResult.parse_status,
    summary: {
      elementCount: parseResult.elements.length,
      dualDialogueDetected: parseResult.dual_dialogue_detected,
      conformanceRate,
      errorCount,
      warningCount,
      infoCount: findings.filter(f => f.severity === 'INFO').length
    },
    elements: parseResult.elements,
    elementSequence: parseResult.element_sequence,
    unsupportedConstructs: parseResult.unsupported_constructs,
    warnings: parseResult.warnings,
    errors: parseResult.errors,
    diagnostics: findings
  };
}

export function generateDeterministicBrief(scriptId, type = 'logline') {
  const script = db.scripts.find(s => s.id === scriptId) || null;
  const analysis = analyzeIntelligence(scriptId);
  if (!analysis) {
    return {
      source: 'missing_script',
      aiGenerated: false,
      text: 'Screenplay not found.'
    };
  }
  return buildDeterministicBrief(type === 'synopsis' ? 'synopsis' : 'logline', analysis, script);
}

export function queryIntelligenceDetailed(query, scriptId) {
  const analysis = scriptId ? analyzeIntelligence(scriptId) : null;
  if (!analysis) {
    return {
      answer: 'Select an active screenplay first so deterministic metrics and scene telemetry can be computed.',
      evidenceModel: 'deterministic_telemetry_only',
      contentSha256: null,
      summary: null
    };
  }
  const screenplay = getActiveScreenplay(scriptId);
  const breakdown = extractProductionBreakdownDeterministic(screenplay, scriptId);
  const answer = answerQueryDeterministic(query, analysis, breakdown);
  return {
    answer,
    evidenceModel: analysis.evidenceModel,
    contentSha256: analysis.contentSha256,
    summary: analysis.summary
  };
}

export function queryIntelligence(query, scriptId) {
  return queryIntelligenceDetailed(query, scriptId).answer;
}
