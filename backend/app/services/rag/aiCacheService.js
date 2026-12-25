/**
 * SCRIPTORA — Durable Server-Side AI Insight, Dialogue Audit & Solution Cache.
 *
 * Security & Privacy Guarantees:
 * - Scoped strictly by authenticated `user_id + script_id + module_key + canonical_content_sha256`.
 * - NEVER uses `ownerId = 'anon'` as a cloud fallback (fails closed if userId is missing).
 * - NEVER persists plaintext E2EE-derived analysis, quotes, or solutions to cloud shards.
 * - Uses existing Supabase-backed `saveShard('ai_cache', ...)` persistence adapter.
 * - Deduplicates concurrent identical requests via an in-flight promise map.
 * - Reports persistence errors honestly instead of claiming false durable success.
 */
import crypto from 'node:crypto';
import { saveShard, deleteShard, getPersistenceMode } from '../../db/cloudStore.js';

export const AI_CACHE_SCHEMA_VERSION = '3.0.0';
export const AI_PROMPT_VERSION = '2.0.0';

const memoryCache = new Map(); // cacheId -> record (also holds E2EE memory-only cache)
const inFlightOps = new Map(); // cacheId -> Promise

function makeSafeShardId(rawKey) {
  return `aic_${crypto.createHash('sha256').update(String(rawKey), 'utf8').digest('hex').slice(0, 32)}`;
}

export function buildInsightCacheId({ userId, scriptId, moduleKey, canonicalContentSha256 }) {
  if (!userId || !scriptId || !moduleKey || !canonicalContentSha256) return null;
  const raw = `${AI_CACHE_SCHEMA_VERSION}|${AI_PROMPT_VERSION}|insight|${userId}|${scriptId}|${moduleKey}|${canonicalContentSha256}`;
  return makeSafeShardId(raw);
}

export function buildSolutionCacheId({ userId, scriptId, moduleKey, canonicalContentSha256, limitationId }) {
  if (!userId || !scriptId || !moduleKey || !canonicalContentSha256 || !limitationId) return null;
  const raw = `${AI_CACHE_SCHEMA_VERSION}|${AI_PROMPT_VERSION}|solution|${userId}|${scriptId}|${moduleKey}|${canonicalContentSha256}|${limitationId}`;
  return makeSafeShardId(raw);
}

export function hydrateAiCacheRecords(items = []) {
  if (!Array.isArray(items)) return 0;
  let loaded = 0;
  for (const item of items) {
    const rec = item?.data || item;
    if (!rec || typeof rec !== 'object') continue;
    if (rec.schema_version !== AI_CACHE_SCHEMA_VERSION) continue;
    if (!rec.cache_id || !rec.user_id || !rec.script_id || !rec.canonical_content_sha256) continue;
    if (rec.is_e2ee === true) continue; // safety: never hydrate plaintext E2EE entries
    memoryCache.set(String(rec.cache_id), {
      ...rec,
      persisted: true,
      persistence_error: null,
      storage_scope: 'durable_cloud',
    });
    loaded += 1;
  }
  return loaded;
}

export function formatCacheHitMeta(rec) {
  if (!rec) {
    return { cached: false, persisted: false, persistence_error: null, storage_scope: 'ephemeral' };
  }
  const fallbackScope = rec.is_e2ee ? 'memory_e2ee_only' : 'memory_fallback';
  return {
    cached: true,
    persisted: rec.is_e2ee ? false : Boolean(rec.persisted),
    persistence_error: rec.persistence_error ?? null,
    storage_scope: rec.storage_scope || fallbackScope,
  };
}

export function getCachedAiRecord({ userId, scriptId, moduleKey, canonicalContentSha256, kind = 'insight', limitationId = null }) {
  if (!userId || !scriptId || !moduleKey || !canonicalContentSha256) return null;
  const cacheId = kind === 'solution'
    ? buildSolutionCacheId({ userId, scriptId, moduleKey, canonicalContentSha256, limitationId })
    : buildInsightCacheId({ userId, scriptId, moduleKey, canonicalContentSha256 });
  if (!cacheId) return null;
  const rec = memoryCache.get(cacheId);
  if (!rec) return null;
  if (rec.schema_version !== AI_CACHE_SCHEMA_VERSION) return null;
  if (rec.prompt_version !== AI_PROMPT_VERSION) return null;
  if (rec.user_id !== String(userId)) return null;
  if (rec.script_id !== String(scriptId)) return null;
  if (rec.module_key !== String(moduleKey)) return null;
  if (rec.canonical_content_sha256 !== String(canonicalContentSha256)) return null;
  return rec;
}

export async function saveCachedAiRecord({
  userId,
  scriptId,
  moduleKey,
  canonicalContentSha256,
  isE2ee = false,
  kind = 'insight',
  limitationId = null,
  payload,
  saveShardFn = saveShard,
}) {
  if (!userId || !scriptId || !moduleKey || !canonicalContentSha256 || !payload) {
    return { record: null, persisted: false, persistence_error: 'invalid_cache_key' };
  }
  const cacheId = kind === 'solution'
    ? buildSolutionCacheId({ userId, scriptId, moduleKey, canonicalContentSha256, limitationId })
    : buildInsightCacheId({ userId, scriptId, moduleKey, canonicalContentSha256 });

  const record = {
    cache_id: cacheId,
    kind,
    schema_version: AI_CACHE_SCHEMA_VERSION,
    prompt_version: AI_PROMPT_VERSION,
    user_id: String(userId),
    script_id: String(scriptId),
    module_key: String(moduleKey),
    limitation_id: limitationId ? String(limitationId) : null,
    canonical_content_sha256: String(canonicalContentSha256),
    is_e2ee: Boolean(isE2ee),
    payload,
    generated_at: new Date().toISOString(),
  };

  // E2EE privacy: keep strictly in memory; NEVER persist plaintext to cloud shards.
  if (isE2ee) {
    record.persisted = false;
    record.persistence_error = null;
    record.storage_scope = 'memory_e2ee_only';
    memoryCache.set(cacheId, record);
    return { record, persisted: false, persistence_error: null, storage_scope: 'memory_e2ee_only' };
  }

  // Attempt durable cloud write FIRST, then store the finalized status on the cached record.
  let persisted = false;
  let persistenceError = null;
  let storageScope = 'memory_fallback';

  try {
    const mode = getPersistenceMode();
    if (mode === 'memory' && saveShardFn === saveShard) {
      persisted = false;
      persistenceError = null;
      storageScope = 'memory_fallback';
    } else {
      const ok = await saveShardFn('ai_cache', cacheId, { ...record, persisted: true, persistence_error: null, storage_scope: 'durable_cloud' }, String(userId));
      if (ok === false) {
        persisted = false;
        persistenceError = 'durable_write_returned_false';
        storageScope = 'memory_fallback';
      } else {
        persisted = true;
        persistenceError = null;
        storageScope = 'durable_cloud';
      }
    }
  } catch (err) {
    persisted = false;
    persistenceError = err?.message || 'durable_write_failed';
    storageScope = 'memory_fallback';
  }

  record.persisted = persisted;
  record.persistence_error = persistenceError;
  record.storage_scope = storageScope;
  memoryCache.set(cacheId, record);
  return { record, persisted, persistence_error: persistenceError, storage_scope: storageScope };
}

export async function runWithInFlightDedup(cacheId, fn) {
  if (!cacheId) return fn();
  if (inFlightOps.has(cacheId)) {
    return inFlightOps.get(cacheId);
  }
  const p = Promise.resolve()
    .then(fn)
    .finally(() => {
      if (inFlightOps.get(cacheId) === p) {
        inFlightOps.delete(cacheId);
      }
    });
  inFlightOps.set(cacheId, p);
  return p;
}

export function getAiCacheSummary({ userId, scriptId, canonicalContentSha256 }) {
  if (!userId || !scriptId || !canonicalContentSha256) return {};
  const modules = ['emotion', 'theme', 'cinema', 'dialogue_audit'];
  const summary = {};
  for (const mod of modules) {
    const rec = getCachedAiRecord({ userId, scriptId, moduleKey: mod, canonicalContentSha256, kind: 'insight' });
    if (rec?.payload && rec.payload.available === true) {
      const hitMeta = formatCacheHitMeta(rec);
      summary[mod] = {
        available: true,
        module_key: mod,
        canonical_content_sha256: canonicalContentSha256,
        score: typeof rec.payload.score === 'number' && Number.isFinite(rec.payload.score) ? rec.payload.score : null,
        score_breakdown: rec.payload.score_breakdown && typeof rec.payload.score_breakdown === 'object' ? rec.payload.score_breakdown : {},
        generated_at: rec.generated_at,
        persisted: hitMeta.persisted,
        persistence_error: hitMeta.persistence_error,
        storage_scope: hitMeta.storage_scope,
      };
    }
  }
  return summary;
}

export async function deleteScriptAiCache(scriptId, deleteShardFn = deleteShard) {
  if (!scriptId) return 0;
  let removed = 0;
  for (const [key, rec] of [...memoryCache.entries()]) {
    if (rec?.script_id === String(scriptId)) {
      memoryCache.delete(key);
      removed += 1;
      if (!rec.is_e2ee) {
        try { await deleteShardFn('ai_cache', key); } catch (_) {}
      }
    }
  }
  return removed;
}

export function clearMemoryAiCacheForTest() {
  memoryCache.clear();
  inFlightOps.clear();
}
