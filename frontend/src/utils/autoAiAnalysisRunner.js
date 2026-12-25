/**
 * SCRIPTORA — Orchestrated Automatic AI Module Analysis Runner.
 *
 * Triggered by `Enter Analysis` after Narrative Calibration.
 * Starts Emotion, Theme, and Cinema independently with controlled concurrency,
 * in-flight deduplication, persistent revision caching, and live UI status events.
 */
import * as api from '../services/api.js';
import { isLocalMode } from '../services/dataMode.js';
import { ensureUnifiedAiConsent } from '../services/intelligenceRagClient.js';
import { readCachedAiInsight, writeCachedAiInsight, getActiveOwnerScope } from './aiInsightCache.js';

export const AI_ANALYSIS_MODULES = Object.freeze(['emotion', 'theme', 'cinema']);
const moduleStatusMap = new Map(); // `${ownerId}:${scriptId}:${clientRevHash}:${moduleKey}` -> { status, error, result }
const inFlightJobs = new Map(); // key -> Promise

function statusKey(ownerId, scriptId, clientRevHash, moduleKey) {
  return `${String(ownerId || 'local')}:${String(scriptId || '')}:${String(clientRevHash || 'default')}:${String(moduleKey || '')}`;
}

function emitModuleStatus(detail) {
  try {
    if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function' && typeof CustomEvent !== 'undefined') {
      window.dispatchEvent(new CustomEvent('scriptora:ai-module-status', { detail }));
    }
  } catch (_) {}
}

export function getAutoAiModuleStatus({ ownerId, scriptId, clientRevisionHash, moduleKey }) {
  const key = statusKey(ownerId, scriptId, clientRevisionHash, moduleKey);
  const mem = moduleStatusMap.get(key);
  if (mem) return mem;
  const cached = readCachedAiInsight({ ownerId, scriptId, moduleKey, clientRevisionHash });
  if (cached) {
    return { status: 'ready', result: cached, error: null };
  }
  return { status: 'idle', result: null, error: null };
}

export function getAllAutoAiModuleStatuses({ ownerId, scriptId, clientRevisionHash }) {
  const out = {};
  for (const mod of AI_ANALYSIS_MODULES) {
    out[mod] = getAutoAiModuleStatus({ ownerId, scriptId, clientRevisionHash, moduleKey: mod });
  }
  return out;
}

/**
 * Start all 3 AI module analyses (Emotion, Theme, Cinema) automatically in parallel
 * without blocking navigation. Skips any module already cached or in flight for this revision.
 */
export function startAutoAiModuleAnalysis({
  store,
  scriptId,
  script,
  clientRevisionHash,
  token = null,
  fetchModuleInsightFn = api.fetchModuleInsight,
  ensureConsentFn = ensureUnifiedAiConsent,
  localMode = isLocalMode(),
}) {
  if (!scriptId || !clientRevisionHash) return Promise.resolve({});
  const ownerId = getActiveOwnerScope(store);

  if (localMode) {
    for (const mod of AI_ANALYSIS_MODULES) {
      const k = statusKey(ownerId, scriptId, clientRevisionHash, mod);
      moduleStatusMap.set(k, { status: 'local_mode', result: null, error: null });
      emitModuleStatus({ ownerId, scriptId, clientRevisionHash, moduleKey: mod, status: 'local_mode', result: null });
    }
    return Promise.resolve(getAllAutoAiModuleStatuses({ ownerId, scriptId, clientRevisionHash }));
  }

  // Filter strictly to modules not yet cached or currently in flight for this revision
  const needed = AI_ANALYSIS_MODULES.filter(mod => {
    const cached = readCachedAiInsight({ ownerId, scriptId, moduleKey: mod, clientRevisionHash });
    if (cached) {
      const k = statusKey(ownerId, scriptId, clientRevisionHash, mod);
      moduleStatusMap.set(k, { status: 'ready', result: cached, error: null });
      return false;
    }
    return !inFlightJobs.has(statusKey(ownerId, scriptId, clientRevisionHash, mod));
  });

  if (needed.length === 0) {
    return Promise.resolve(getAllAutoAiModuleStatuses({ ownerId, scriptId, clientRevisionHash }));
  }

  // Mark needed modules as loading immediately so Dashboard shows spinners right away
  for (const mod of needed) {
    const k = statusKey(ownerId, scriptId, clientRevisionHash, mod);
    moduleStatusMap.set(k, { status: 'loading', result: null, error: null });
    emitModuleStatus({ ownerId, scriptId, clientRevisionHash, moduleKey: mod, status: 'loading', result: null });
  }

  const orchestrate = (async () => {
    const consent = await ensureConsentFn({
      scriptId,
      scriptTitle: script?.title || 'Screenplay',
      isE2ee: Boolean(script?.isE2ee || script?.encrypted),
      token,
    });
    if (!consent?.granted) {
      for (const mod of needed) {
        const k = statusKey(ownerId, scriptId, clientRevisionHash, mod);
        moduleStatusMap.set(k, { status: 'consent_required', result: null, error: 'consent_required' });
        emitModuleStatus({ ownerId, scriptId, clientRevisionHash, moduleKey: mod, status: 'consent_required', result: null });
      }
      return getAllAutoAiModuleStatuses({ ownerId, scriptId, clientRevisionHash });
    }

    // Run each module independently so one failure NEVER cancels the other two
    await Promise.allSettled(needed.map(async (mod) => {
      const k = statusKey(ownerId, scriptId, clientRevisionHash, mod);
      try {
        const res = await fetchModuleInsightFn(scriptId, mod);
        if (res?.available && res?.answer) {
          const saved = writeCachedAiInsight({
            ownerId,
            scriptId,
            moduleKey: mod,
            clientRevisionHash,
            result: res,
          }) || res;
          moduleStatusMap.set(k, { status: 'ready', result: saved, error: null });
          emitModuleStatus({ ownerId, scriptId, clientRevisionHash, moduleKey: mod, status: 'ready', result: saved });
        } else {
          const failState = res?.source === 'consent_required' ? 'consent_required' : 'error';
          const errMsg = res?.text || 'Analysis unavailable right now.';
          moduleStatusMap.set(k, { status: failState, result: res || null, error: errMsg });
          emitModuleStatus({ ownerId, scriptId, clientRevisionHash, moduleKey: mod, status: failState, result: res || null, error: errMsg });
        }
      } catch (err) {
        const errMsg = err?.message || 'Could not reach AI service.';
        moduleStatusMap.set(k, { status: 'error', result: null, error: errMsg });
        emitModuleStatus({ ownerId, scriptId, clientRevisionHash, moduleKey: mod, status: 'error', result: null, error: errMsg });
      } finally {
        inFlightJobs.delete(k);
      }
    }));

    return getAllAutoAiModuleStatuses({ ownerId, scriptId, clientRevisionHash });
  })();

  for (const mod of needed) {
    inFlightJobs.set(statusKey(ownerId, scriptId, clientRevisionHash, mod), orchestrate);
  }
  return orchestrate;
}

export function clearAutoAiStatusForTest() {
  moduleStatusMap.clear();
  inFlightJobs.clear();
}
