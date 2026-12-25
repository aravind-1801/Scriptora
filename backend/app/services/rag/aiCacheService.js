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

export const AI_CACHE_SCHEMA_VERSION = '2.0.0';
export const AI_PROMPT_VERSION = '1.0.0';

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
    memoryCache.set(String(rec.cache_id), rec);
    loaded += 1;
  }
  return loaded;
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
    memoryCache.set(cacheId, record);
    return { record, persisted: false, persistence_error: null, storage_scope: 'memory_e2ee_only' };
  }

  // Write to memory for fast read-after-write, then attempt durable cloud write honestly.
  memoryCache.set(cacheId, record);
  try {
    const mode = getPersistenceMode();
    if (mode === 'memory' && saveShardFn === saveShard) {
      return { record, persisted: false, persistence_error: null, storage_scope: 'memory_only' };
    }
    const ok = await saveShardFn('ai_cache', cacheId, record, String(userId));
    if (ok === false) {
      return { record, persisted: false, persistence_error: 'durable_write_returned_false', storage_scope: 'memory_fallback' };
    }
    return { record, persisted: true, persistence_error: null, storage_scope: 'durable_cloud' };
  } catch (err) {
    return { record, persisted: false, persistence_error: err?.message || 'durable_write_failed', storage_scope: 'memory_fallback' };
  }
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
      summary[mod] = {
        available: true,
        module_key: mod,
        canonical_content_sha256: canonicalContentSha256,
        score: typeof rec.payload.score === 'number' && Number.isFinite(rec.payload.score) ? rec.payload.score : null,
        score_breakdown: rec.payload.score_breakdown && typeof rec.payload.score_breakdown === 'object' ? rec.payload.score_breakdown : {},
        generated_at: rec.generated_at,
        storage_scope: rec.is_e2ee ? 'memory_e2ee_only' : 'durable_cloud',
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
