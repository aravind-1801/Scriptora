/**
 * SCRIPTORA — Hardened Orchestrated Automatic AI Module Analysis Runner.
 *
 * - Never falls back to a shared `"default"` revision key for real screenplays.
 * - Max 2 simultaneous AI requests (3rd module stays queued & visibly loading).
 * - Bounded exponential backoff (max 3 attempts total) respecting Retry-After
 *   for HTTP 429, temporary network errors, and retryable 5xx failures.
 * - Never retries 400, 401, 403, unsupported modules, or denied consent.
 * - Strict per-module in-flight deduplication and single-module retry support.
 */
import * as api from '../services/api.js';
import { isLocalMode } from '../services/dataMode.js';
import { ensureUnifiedAiConsent } from '../services/intelligenceRagClient.js';
import { readCachedAiInsight, writeCachedAiInsight, getActiveOwnerScope } from './aiInsightCache.js';

export const AI_ANALYSIS_MODULES = Object.freeze(['emotion', 'theme', 'cinema']);
export const ALL_AI_AUDIT_MODULES = Object.freeze(['emotion', 'theme', 'cinema', 'dialogue', 'continuity']);
const MAX_CONCURRENT_REQUESTS = 2;
const MAX_ATTEMPTS = 3;

const moduleStatusMap = new Map(); // `${ownerId}:${scriptId}:${clientRevHash}:${moduleKey}` -> { status, error, result }
const inFlightModules = new Map(); // key -> Promise

function statusKey(ownerId, scriptId, clientRevHash, moduleKey) {
  return `${String(ownerId || 'local')}:${String(scriptId || '')}:${String(clientRevHash || '')}:${String(moduleKey || '')}`;
}

export function isValidRevisionHash(hash) {
  return typeof hash === 'string' && hash.trim().length > 0 && hash.trim() !== 'default';
}

function isRetryableFailure(res, err) {
  if (err) return true; // network/fetch rejection
  if (!res || res.available) return false;
  if (res.source === 'consent_required') return false;
  const reason = String(res.reason || '').toLowerCase();
  if (reason.startsWith('http_auth_') || reason === 'missing_script' || reason === 'local_mode' || reason === 'unsupported_module' || reason === 'empty_screenplay' || reason === 'invalid_request') {
    return false;
  }
  return (
    reason === 'provider_rate_limited' ||
    reason === 'provider_network_error' ||
    reason.includes('429') ||
    reason.includes('rate_limit') ||
    reason.includes('502') ||
    reason.includes('503') ||
    reason.includes('504') ||
    reason.includes('timeout')
  );
}

function computeBackoffMs(attemptIndex, res, baseDelayMs = 350) {
  const explicitRetry = Number(res?.retryAfterMs ?? res?.retry_after_ms);
  if (Number.isFinite(explicitRetry) && explicitRetry > 0) {
    return Math.min(5000, explicitRetry);
  }
  return Math.min(4000, baseDelayMs * (2 ** attemptIndex));
}

function emitModuleStatus(detail) {
  try {
    if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function' && typeof CustomEvent !== 'undefined') {
      window.dispatchEvent(new CustomEvent('scriptora:ai-module-status', { detail }));
    }
  } catch (_) {}
}

export function getAutoAiModuleStatus({ ownerId, scriptId, clientRevisionHash, moduleKey }) {
  if (!isValidRevisionHash(clientRevisionHash)) {
    return { status: 'error', result: null, error: 'missing_revision' };
  }
  const key = statusKey(ownerId, scriptId, clientRevisionHash, moduleKey);
  const mem = moduleStatusMap.get(key);
  if (mem) return mem;
  const cached = readCachedAiInsight({ ownerId, scriptId, moduleKey, clientRevisionHash });
  if (cached && isModuleComplete(moduleKey, cached)) {
    return { status: 'ready', result: cached, error: null };
  }
  return { status: 'idle', result: null, error: null };
}

function setsEqualExact(expected, processed) {
  if (!Array.isArray(expected) || !Array.isArray(processed)) return false;
  if (expected.length === 0) return false;
  const expSet = new Set(expected);
  const procSet = new Set(processed);
  if (expSet.size !== expected.length || procSet.size !== processed.length) return false; // reject duplicates!
  if (expSet.size !== procSet.size) return false;
  for (const id of expSet) {
    if (!procSet.has(id)) return false;
  }
  return true;
}

export function isModuleComplete(moduleKey, res) {
  if (!res || typeof res !== 'object' || res.available !== true) return false;
  if (moduleKey === 'dialogue') {
    const cov = res.coverage;
    if (!cov || typeof cov !== 'object') return false;
    if (cov.complete !== true) return false;
    if (Number(cov.failed_batches || 0) > 0) return false;
    if (cov.dialogue_blocks_eligible == null || cov.dialogue_blocks_audited == null) return false;
    if (Number(cov.dialogue_blocks_audited) !== Number(cov.dialogue_blocks_eligible)) return false;
    if (cov.dialogue_chars_eligible == null || cov.dialogue_chars_audited == null) return false;
    if (Number(cov.dialogue_chars_audited) !== Number(cov.dialogue_chars_eligible)) return false;
    if (Array.isArray(cov.eligible_block_ids) && Array.isArray(cov.audited_block_ids)) {
      if (!setsEqualExact(cov.eligible_block_ids, cov.audited_block_ids)) return false;
    }
    return true;
  }
  const hasValidSynthesis = (pm) => {
    if (pm.synthesis_status === 'NOT_APPLICABLE') return true;
    return pm.synthesis_completed === true;
  };
  if (moduleKey === 'continuity') {
    const requiredDims = ['character', 'location', 'time', 'story_action'];
    if (!Array.isArray(res.dimensions_evaluated)) return false;
    const dimSet = new Set(res.dimensions_evaluated);
    if (!requiredDims.every(d => dimSet.has(d))) return false;
    const pm = res.processing_manifest;
    if (!pm || typeof pm !== 'object') return false;
    if (pm.final_status !== 'COMPLETED') return false;
    if (!Array.isArray(pm.failed_chunk_ids) || pm.failed_chunk_ids.length > 0) return false;
    if (!setsEqualExact(pm.expected_chunk_ids, pm.processed_chunk_ids)) return false;
    if (Array.isArray(pm.expected_scene_ids) && Array.isArray(pm.processed_scene_ids)) {
      if (!setsEqualExact(pm.expected_scene_ids, pm.processed_scene_ids)) return false;
    }
    if (Array.isArray(pm.expected_block_ids) && Array.isArray(pm.processed_block_ids)) {
      if (!setsEqualExact(pm.expected_block_ids, pm.processed_block_ids)) return false;
    }
    if (!hasValidSynthesis(pm)) return false;
    return true;
  }
  // emotion, theme, cinema — strict fail-closed exact-set manifest validation
  if (!res.answer) return false;
  const pm = res.processing_manifest;
  if (!pm || typeof pm !== 'object') return false;
  if (pm.final_status !== 'COMPLETED') return false;
  if (!Array.isArray(pm.failed_chunk_ids) || pm.failed_chunk_ids.length > 0) return false;
  if (!setsEqualExact(pm.expected_chunk_ids, pm.processed_chunk_ids)) return false;
  if (Array.isArray(pm.expected_scene_ids) && Array.isArray(pm.processed_scene_ids)) {
    if (!setsEqualExact(pm.expected_scene_ids, pm.processed_scene_ids)) return false;
  } else if (pm.total_expected_scenes == null || !Array.isArray(pm.processed_scene_ids) || new Set(pm.processed_scene_ids).size !== Number(pm.total_expected_scenes) || pm.processed_scene_ids.length !== Number(pm.total_expected_scenes)) {
    return false;
  }
  if (Array.isArray(pm.expected_block_ids) && Array.isArray(pm.processed_block_ids)) {
    if (!setsEqualExact(pm.expected_block_ids, pm.processed_block_ids)) return false;
  }
  if (!hasValidSynthesis(pm)) return false;
  return true;
}

export function getAllAutoAiModuleStatuses({ ownerId, scriptId, clientRevisionHash }) {
  const out = {};
  for (const mod of ALL_AI_AUDIT_MODULES) {
    out[mod] = getAutoAiModuleStatus({ ownerId, scriptId, clientRevisionHash, moduleKey: mod });
  }
  return out;
}

/**
 * Start specified AI modules (defaults to all 3: Emotion, Theme, Cinema) with
 * max-2 concurrency, bounded exponential backoff, and strict revision isolation.
 */
export function startAutoAiModuleAnalysis({
  store,
  scriptId,
  script,
  clientRevisionHash,
  modules = AI_ANALYSIS_MODULES,
  token = null,
  fetchModuleInsightFn = api.fetchModuleInsight,
  fetchDialogueAuditFn = api.fetchDialogueAudit,
  fetchContinuityAuditFn = api.fetchContinuityAudit,
  ensureConsentFn = ensureUnifiedAiConsent,
  localMode = isLocalMode(),
  maxConcurrent = MAX_CONCURRENT_REQUESTS,
  baseDelayMs = 350,
  sleepFn = (ms) => new Promise(r => setTimeout(r, ms)),
  forceRetry = false,
}) {
  const targetModules = (Array.isArray(modules) && modules.length > 0 ? modules : AI_ANALYSIS_MODULES)
    .filter(m => ALL_AI_AUDIT_MODULES.includes(m));
  const ownerId = getActiveOwnerScope(store);

  if (!scriptId || !isValidRevisionHash(clientRevisionHash)) {
    for (const mod of targetModules) {
      emitModuleStatus({ ownerId, scriptId, clientRevisionHash, moduleKey: mod, status: 'error', result: null, error: 'Screenplay revision unavailable. Please reopen the screenplay.' });
    }
    return Promise.resolve(Object.fromEntries(targetModules.map(m => [m, { status: 'error', result: null, error: 'missing_revision' }])));
  }

  if (localMode) {
    for (const mod of targetModules) {
      const k = statusKey(ownerId, scriptId, clientRevisionHash, mod);
      moduleStatusMap.set(k, { status: 'local_mode', result: null, error: null });
      emitModuleStatus({ ownerId, scriptId, clientRevisionHash, moduleKey: mod, status: 'local_mode', result: null });
    }
    return Promise.resolve(getAllAutoAiModuleStatuses({ ownerId, scriptId, clientRevisionHash }));
  }

  // Filter strictly to modules not yet cached or currently in flight for this revision
  const needed = targetModules.filter(mod => {
    const k = statusKey(ownerId, scriptId, clientRevisionHash, mod);
    if (inFlightModules.has(k)) return false;
    if (!forceRetry) {
      const cached = readCachedAiInsight({ ownerId, scriptId, moduleKey: mod, clientRevisionHash });
      if (cached && isModuleComplete(mod, cached)) {
        moduleStatusMap.set(k, { status: 'ready', result: cached, error: null });
        return false;
      }
    }
    return true;
  });

  if (needed.length === 0) {
    return Promise.resolve(getAllAutoAiModuleStatuses({ ownerId, scriptId, clientRevisionHash }));
  }

  // Mark ALL needed modules (including queued ones) as loading immediately
  for (const mod of needed) {
    const k = statusKey(ownerId, scriptId, clientRevisionHash, mod);
    moduleStatusMap.set(k, { status: 'loading', result: null, error: null });
    emitModuleStatus({ ownerId, scriptId, clientRevisionHash, moduleKey: mod, status: 'loading', result: null });
  }

  const dispatchModuleRequest = async (mod) => {
    if (mod === 'dialogue') return fetchDialogueAuditFn(scriptId);
    if (mod === 'continuity') return fetchContinuityAuditFn(scriptId);
    return fetchModuleInsightFn(scriptId, mod);
  };

  const normalizeModuleResponse = (mod, res) => {
    if (!res || typeof res !== 'object') return res;
    if (mod === 'dialogue') {
      return {
        ...res,
        answer: res.answer || res.answer_summary || 'Dialogue audit completed.',
      };
    }
    if (mod === 'continuity') {
      return {
        ...res,
        answer: res.answer || res.summary || 'Continuity audit completed.',
      };
    }
    return res;
  };

  const runSingleModule = async (mod) => {
    const k = statusKey(ownerId, scriptId, clientRevisionHash, mod);
    let lastRes = null;
    let lastErr = null;

    for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
      try {
        lastErr = null;
        lastRes = normalizeModuleResponse(mod, await dispatchModuleRequest(mod));
        if (isModuleComplete(mod, lastRes)) {
          const saved = writeCachedAiInsight({
            ownerId,
            scriptId,
            moduleKey: mod,
            clientRevisionHash,
            result: lastRes,
          }) || lastRes;
          moduleStatusMap.set(k, { status: 'ready', result: saved, error: null });
          emitModuleStatus({ ownerId, scriptId, clientRevisionHash, moduleKey: mod, status: 'ready', result: saved });
          return saved;
        }
        if (!isRetryableFailure(lastRes, null) || attempt === MAX_ATTEMPTS - 1) {
          break;
        }
      } catch (err) {
        lastErr = err;
        lastRes = null;
        if (!isRetryableFailure(null, err) || attempt === MAX_ATTEMPTS - 1) {
          break;
        }
      }
      const delay = computeBackoffMs(attempt, lastRes, baseDelayMs);
      await sleepFn(delay);
    }

    const failState = lastRes?.source === 'consent_required' ? 'consent_required' : 'error';
    const errMsg = lastErr?.message || lastRes?.text || 'Analysis unavailable right now.';
    moduleStatusMap.set(k, { status: failState, result: lastRes || null, error: errMsg });
    emitModuleStatus({ ownerId, scriptId, clientRevisionHash, moduleKey: mod, status: failState, result: lastRes || null, error: errMsg });
    return null;
  };

  const runPromise = (async () => {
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
        inFlightModules.delete(k);
      }
      return getAllAutoAiModuleStatuses({ ownerId, scriptId, clientRevisionHash });
    }

    // Bounded concurrency worker pool (max 2 simultaneous AI requests)
    const queue = [...needed];
    const workerCount = Math.max(1, Math.min(maxConcurrent, queue.length));
    const workers = Array.from({ length: workerCount }, async () => {
      while (queue.length > 0) {
        const mod = queue.shift();
        const k = statusKey(ownerId, scriptId, clientRevisionHash, mod);
        try {
          await runSingleModule(mod);
        } finally {
          inFlightModules.delete(k);
        }
      }
    });
    await Promise.allSettled(workers);
    return getAllAutoAiModuleStatuses({ ownerId, scriptId, clientRevisionHash });
  })();

  for (const mod of needed) {
    inFlightModules.set(statusKey(ownerId, scriptId, clientRevisionHash, mod), runPromise);
  }
  return runPromise;
}

export function retrySingleAutoAiModule(opts = {}) {
  if (!opts.moduleKey || !ALL_AI_AUDIT_MODULES.includes(opts.moduleKey)) {
    return Promise.resolve({});
  }
  return startAutoAiModuleAnalysis({
    ...opts,
    modules: [opts.moduleKey],
    forceRetry: true,
  });
}

export function clearAutoAiStatusForTest() {
  moduleStatusMap.clear();
  inFlightModules.clear();
}
