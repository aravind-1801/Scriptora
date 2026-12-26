/**
 * Shared client helper for resolving the active script's screenplay data and
 * computing synchronous deterministic analysis (or reading/updating cache).
 */
import { store } from '../state/store.js';
import * as api from '../services/api.js';
import { isLocalMode } from '../services/dataMode.js';
import * as localRepo from '../services/localRepository.js';
import { analyzeScreenplayDeterministic, computeScreenplayHashSync } from '../engine/screenplayAnalytics.js';
import { extractProductionBreakdownDeterministic } from '../engine/productionExtractor.js';
import { readProductionConstraints } from './productionConstraints.js';
import { getActiveOwnerScope } from './aiInsightCache.js';
import { aggregateProductionResourceCosts } from '../../../shared/screenplay-core/src/resourceCosting.js';

export function resolveProductionResourcesSync(scriptId) {
  if (!scriptId) return [];
  try {
    if (typeof localStorage !== 'undefined') {
      const raw = localStorage.getItem(api.getUserStorageKey(`prod_res_${scriptId}`))
        || localStorage.getItem(api.getUserStorageKey(`prod_resources_${scriptId}`));
      if (raw) {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed)) return parsed;
      }
    }
  } catch (_) {}
  return [];
}

export function resolveScreenplaySync(scriptId) {
  if (!scriptId) return null;
  if (store.state.screenplay && store.state.screenplay.id === scriptId && Array.isArray(store.state.screenplay.scenes)) {
    return store.state.screenplay;
  }
  if (isLocalMode()) {
    const localSp = localRepo.getCachedScreenplay(scriptId);
    if (localSp && Array.isArray(localSp.scenes)) return localSp;
  } else if (typeof localStorage !== 'undefined') {
    try {
      const saved = localStorage.getItem(api.getUserStorageKey(`screenplay_${scriptId}`));
      if (saved) {
        const parsed = JSON.parse(saved);
        if (parsed && Array.isArray(parsed.scenes)) return parsed;
      }
    } catch (_) {}
  }
  return null;
}

export function resolveAnalysisSync(script, screenplay = null, constraintsOverride = null, resourcesOverride = null) {
  if (!script && !screenplay) return null;
  const scriptId = script?.id || screenplay?.id || null;
  const sp = screenplay || resolveScreenplaySync(scriptId);

  if (sp && Array.isArray(sp.scenes)) {
    let extraction = null;
    const ownerId = getActiveOwnerScope(store);
    const revHash = (() => {
      try { return computeScreenplayHashSync(sp); } catch (_) { return 'default'; }
    })();
    const constraints = (constraintsOverride && typeof constraintsOverride === 'object')
      ? constraintsOverride
      : readProductionConstraints({ ownerId, scriptId, revisionHash: revHash });
    try {
      const rawExt = extractProductionBreakdownDeterministic(sp, scriptId);
      const rawItems = Array.isArray(rawExt?.items) ? rawExt.items : [];
      let items = rawItems;
      let deletedCount = 0;
      // Filter out soft-deleted extracted evidence IDs so counts & metadata reflect active elements
      try {
        if (typeof localStorage !== 'undefined' && scriptId) {
          const delKey = `scriptora_prod_deleted_v1:${ownerId}:${scriptId}:${revHash}`;
          const rawDel = localStorage.getItem(delKey);
          if (rawDel) {
            const delSet = new Set(JSON.parse(rawDel));
            if (delSet.size > 0) {
              items = rawItems.filter(it => !delSet.has(it.id));
              deletedCount = rawItems.length - items.length;
            }
          }
        }
      } catch (_) {}
      const byCategory = { Cast: 0, Locations: 0, Props: 0, Vehicles: 0, Costumes: 0, 'Practical FX': 0, Animals: 0 };
      for (const it of items) {
        if (it?.category && Object.prototype.hasOwnProperty.call(byCategory, it.category)) {
          byCategory[it.category]++;
        }
      }
      const resources = Array.isArray(resourcesOverride)
        ? resourcesOverride
        : resolveProductionResourcesSync(scriptId);
      const costSummary = aggregateProductionResourceCosts(resources, scriptId);
      extraction = {
        ...rawExt,
        status: 'completed',
        items,
        totalExtracted: items.length,
        byCategory,
        deletedCount,
        costSummary,
        constraints,
      };
    } catch (_) {
      extraction = { status: 'failed', items: [], constraints };
    }
    return analyzeScreenplayDeterministic(sp, {
      script,
      context: script?.context || null,
      productionExtraction: extraction
    });
  }

  // If screenplay hasn't loaded synchronously yet, check user-scoped analysis cache
  if (!isLocalMode() && scriptId && typeof localStorage !== 'undefined') {
    try {
      const cachedRaw = localStorage.getItem(api.getUserStorageKey(`intel_analysis_${scriptId}`));
      if (cachedRaw) {
        const cached = JSON.parse(cachedRaw);
        if (cached && cached.analysisVersion) return cached;
      }
    } catch (_) {}
  }

  return analyzeScreenplayDeterministic(null, {
    script,
    context: script?.context || null
  });
}

export function resolveProductionExtractionSync(screenplay, scriptId) {
  if (!screenplay || !Array.isArray(screenplay.scenes)) {
    return extractProductionBreakdownDeterministic(null, scriptId);
  }
  return extractProductionBreakdownDeterministic(screenplay, scriptId);
}

export function isAnalysisCacheFresh(analysis, screenplay) {
  if (!analysis || !screenplay) return false;
  return analysis.contentSha256 === computeScreenplayHashSync(screenplay);
}
