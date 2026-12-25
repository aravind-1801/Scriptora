/**
 * SCRIPTORA — Persistent Revision-Keyed AI Insight & Solution Cache.
 *
 * Explicitly separates:
 * - `client_revision_hash`: frontend deterministic screenplay fingerprint (FNV-1a `sp-...`)
 * - `canonical_content_sha256`: backend canonical screenplay SHA-256
 *
 * These two algorithms are NEVER compared against each other.
 * Entries are scoped by user/owner + script + module + client_revision_hash
 * and persisted in localStorage so results survive navigation and browser reloads.
 */

const CACHE_SCHEMA_VERSION = '7.0.0';
const INSIGHT_PREFIX = 'scriptora_ai_insight_v7';
const SOLUTION_PREFIX = 'scriptora_ai_solution_v7';

function getStorage() {
  try {
    if (typeof localStorage !== 'undefined') return localStorage;
  } catch (_) {}
  try {
    if (typeof sessionStorage !== 'undefined') return sessionStorage;
  } catch (_) {}
  return null;
}

export function buildInsightCacheKey({ ownerId = 'anon', scriptId, moduleKey, clientRevisionHash }) {
  const uid = String(ownerId || 'anon').trim() || 'anon';
  const sid = String(scriptId || '').trim();
  const mod = String(moduleKey || '').trim();
  const rev = String(clientRevisionHash || 'default').trim();
  return `${INSIGHT_PREFIX}:${uid}:${sid}:${mod}:${rev}`;
}

export function buildSolutionCacheKey({ ownerId = 'anon', scriptId, moduleKey, clientRevisionHash, limitationId }) {
  const uid = String(ownerId || 'anon').trim() || 'anon';
  const sid = String(scriptId || '').trim();
  const mod = String(moduleKey || '').trim();
  const rev = String(clientRevisionHash || 'default').trim();
  const lid = String(limitationId || 'general').trim();
  return `${SOLUTION_PREFIX}:${uid}:${sid}:${mod}:${rev}:${lid}`;
}

export function writeCachedAiInsight({ ownerId = 'anon', scriptId, moduleKey, clientRevisionHash, result }) {
  const storage = getStorage();
  if (!storage || !scriptId || !moduleKey || !clientRevisionHash || !result || result.available !== true) return null;
  const record = {
    schema_version: CACHE_SCHEMA_VERSION,
    owner_id: String(ownerId || 'anon'),
    script_id: String(scriptId),
    module_key: String(moduleKey),
    client_revision_hash: String(clientRevisionHash),
    canonical_content_sha256: result.content_sha256 || result.canonical_content_sha256 || null,
    answer: String(result.answer || result.answer_summary || result.summary || '').trim(),
    answer_summary: result.answer_summary || null,
    summary: result.summary || null,
    score: (typeof result.score === 'number' && Number.isFinite(result.score) && result.score >= 0 && result.score <= 100)
      ? Math.min(96, Math.round(result.score))
      : null,
    raw_score: typeof result.raw_score === 'number' && Number.isFinite(result.raw_score) ? result.raw_score : null,
    is_critical: Boolean(result.is_critical),
    score_breakdown: result.score_breakdown && typeof result.score_breakdown === 'object' ? result.score_breakdown : {},
    score_coverage: result.score_coverage && typeof result.score_coverage === 'object' ? result.score_coverage : null,
    coverage: result.coverage && typeof result.coverage === 'object' ? result.coverage : null,
    processing_manifest: result.processing_manifest && typeof result.processing_manifest === 'object' ? result.processing_manifest : null,
    dimensions_evaluated: Array.isArray(result.dimensions_evaluated) ? result.dimensions_evaluated : [],
    findings: Array.isArray(result.findings) ? result.findings : [],
    evidence: Array.isArray(result.evidence) ? result.evidence : [],
    evidence_source: result.evidence_source || 'none',
    limitations: Array.isArray(result.limitations) ? result.limitations : [],
    limitation_items: Array.isArray(result.limitation_items) ? result.limitation_items : [],
    solutions: Array.isArray(result.solutions) ? result.solutions : [],
    technical_diagnostics: Array.isArray(result.technical_diagnostics) ? result.technical_diagnostics : [],
    verification_notice: result.verification_notice || null,
    rejected_citations: Array.isArray(result.rejected_citations) ? result.rejected_citations : [],
    provider: result.provider || null,
    model: result.model || null,
    available: true,
    generated_at: new Date().toISOString(),
  };
  try {
    storage.setItem(buildInsightCacheKey({ ownerId, scriptId, moduleKey, clientRevisionHash }), JSON.stringify(record));
  } catch (_) {}
  return record;
}

export function readCachedAiInsight({ ownerId = 'anon', scriptId, moduleKey, clientRevisionHash }) {
  const storage = getStorage();
  if (!storage || !scriptId || !moduleKey || !clientRevisionHash) return null;
  const key = buildInsightCacheKey({ ownerId, scriptId, moduleKey, clientRevisionHash });
  try {
    const raw = storage.getItem(key);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') return null;
    if (parsed.schema_version !== CACHE_SCHEMA_VERSION) return null;
    if (parsed.available !== true) return null;
    if (!parsed.answer && !parsed.answer_summary && !parsed.summary && !(Array.isArray(parsed.findings))) return null;
    if (String(parsed.owner_id || '') !== String(ownerId || 'anon')) return null;
    if (String(parsed.script_id || '') !== String(scriptId)) return null;
    if (String(parsed.module_key || '') !== String(moduleKey)) return null;
    if (String(parsed.client_revision_hash || '') !== String(clientRevisionHash)) return null;
    return parsed;
  } catch (_) {
    return null;
  }
}

export function readCachedAiScore({ ownerId = 'anon', scriptId, moduleKey, clientRevisionHash }) {
  const rec = readCachedAiInsight({ ownerId, scriptId, moduleKey, clientRevisionHash });
  if (!rec) return null;
  const num = rec.score;
  if (typeof num !== 'number' || !Number.isFinite(num) || num < 0 || num > 100) return null;
  return Math.round(num);
}

export function writeCachedSolution({ ownerId = 'anon', scriptId, moduleKey, clientRevisionHash, limitationId, solution }) {
  const storage = getStorage();
  if (!storage || !scriptId || !moduleKey || !clientRevisionHash || !solution) return null;
  const record = {
    schema_version: CACHE_SCHEMA_VERSION,
    owner_id: String(ownerId || 'anon'),
    script_id: String(scriptId),
    module_key: String(moduleKey),
    client_revision_hash: String(clientRevisionHash),
    limitation_id: String(limitationId || 'general'),
    solution,
    generated_at: new Date().toISOString(),
  };
  try {
    storage.setItem(buildSolutionCacheKey({ ownerId, scriptId, moduleKey, clientRevisionHash, limitationId }), JSON.stringify(record));
  } catch (_) {}
  return record;
}

export function readCachedSolution({ ownerId = 'anon', scriptId, moduleKey, clientRevisionHash, limitationId }) {
  const storage = getStorage();
  if (!storage || !scriptId || !moduleKey || !clientRevisionHash) return null;
  try {
    const raw = storage.getItem(buildSolutionCacheKey({ ownerId, scriptId, moduleKey, clientRevisionHash, limitationId }));
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!parsed || parsed.schema_version !== CACHE_SCHEMA_VERSION) return null;
    if (String(parsed.owner_id || '') !== String(ownerId || 'anon')) return null;
    if (String(parsed.client_revision_hash || '') !== String(clientRevisionHash)) return null;
    return parsed.solution || null;
  } catch (_) {
    return null;
  }
}

export function getActiveOwnerScope(store) {
  return store?.state?.user?.id || store?.state?.user?.uid || store?.state?.user?.email || 'local';
}

const serverSummaryCache = new Map(); // `${ownerId}:${scriptId}:${clientRevisionHash}` -> modules map

export function readServerAiSummary({ ownerId = 'anon', scriptId, clientRevisionHash }) {
  if (!scriptId || !clientRevisionHash) return null;
  const k = `${String(ownerId || 'anon')}:${String(scriptId)}:${String(clientRevisionHash)}`;
  return serverSummaryCache.get(k) || null;
}

/**
 * Hydrate lightweight current-revision AI scores & breakdowns from the durable server cache.
 * NEVER triggers AI generation; NEVER merges summaries into full answers or evidence reports.
 */
export async function hydrateServerAiCacheSummary({ ownerId = 'anon', scriptId, clientRevisionHash, fetchSummaryFn }) {
  if (!scriptId || !clientRevisionHash || typeof fetchSummaryFn !== 'function') return { updated: false, modules: null };
  const data = await fetchSummaryFn(scriptId);
  if (!data || typeof data !== 'object' || !data.modules || typeof data.modules !== 'object') {
    return { updated: false, modules: null };
  }
  const canonicalSha = data.canonical_content_sha256 || null;
  const cleanModules = {};
  for (const [modKey, entry] of Object.entries(data.modules)) {
    if (!entry || entry.available !== true) continue;
    if (canonicalSha && entry.canonical_content_sha256 && entry.canonical_content_sha256 !== canonicalSha) continue;
    const scoreVal = (typeof entry.score === 'number' && Number.isFinite(entry.score) && entry.score >= 0 && entry.score <= 100)
      ? Math.round(entry.score)
      : null;
    cleanModules[modKey] = {
      available: true,
      module_key: modKey,
      canonical_content_sha256: entry.canonical_content_sha256 || canonicalSha,
      score: scoreVal,
      score_breakdown: entry.score_breakdown && typeof entry.score_breakdown === 'object' ? entry.score_breakdown : {},
      persisted: Boolean(entry.persisted),
      storage_scope: entry.storage_scope || 'memory_fallback',
      summary_only: true,
    };
  }
  const k = `${String(ownerId || 'anon')}:${String(scriptId)}:${String(clientRevisionHash)}`;
  const prev = serverSummaryCache.get(k);
  const changed = JSON.stringify(prev || {}) !== JSON.stringify(cleanModules);
  serverSummaryCache.set(k, cleanModules);
  return { updated: changed && Object.keys(cleanModules).length > 0, modules: cleanModules };
}
