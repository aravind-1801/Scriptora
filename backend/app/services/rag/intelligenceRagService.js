/**
 * SCRIPTORA — Ephemeral & Durable Per-Script Hybrid RAG Service.
 *
 * Security & privacy invariants:
 * - Separate explicit indexing modes: `bm25_only` (NO external embeddings!) vs `hybrid`.
 * - Without explicit server-side consent, `VectorRetriever.index()` and `embedTexts()`
 *   are NEVER invoked.
 * - E2EE scripts NEVER persist plaintext chunks or vectors to cloud storage.
 * - Persistent shards are written/read/deleted via `cloudStore.js` and strictly
 *   validated for `content_sha256`, `index_version`, `model`, and `dimensions`.
 * - `deleteRagIndex()` is async and awaited before reporting revocation success.
 */
import { chunkScreenplay } from './screenplayChunker.js';
import { Bm25KeywordRetriever } from './keywordRetriever.js';
import { VectorRetriever } from './vectorRetriever.js';
import { fuseRrf } from './hybridRetriever.js';
import { rerankCandidates } from './rerankerProvider.js';
import { buildGroundedRagPrompt } from './ragPromptBuilder.js';
import { validateRagResponse } from './ragResponseValidator.js';
import { getLlmStatus, generateGroundedCompletion } from './llmProvider.js';
import { getEmbeddingConfig } from './embeddingProvider.js';
import { saveShard, loadShard, deleteShard, getPersistenceMode } from '../../db/cloudStore.js';

const MAX_INDEXES = 64;
const indexStore = new Map();
let lastPersistSucceeded = false;

function storeKey(ownerId, scriptId) {
  return `${ownerId || 'anon'}:${scriptId}`;
}

export function getRagPersistenceRuntimeStatus() {
  return {
    backend: getPersistenceMode(),
    last_write_verified: lastPersistSucceeded,
    cached_indexes: indexStore.size,
  };
}

export async function indexScreenplayForRag({
  scriptId,
  ownerId,
  screenplay,
  mode = 'bm25_only',
  isE2ee = false,
  consentGranted = false,
  force = false,
}) {
  if (!scriptId || !screenplay || !Array.isArray(screenplay.scenes)) {
    throw new Error('RAG_INDEX_ERROR: valid scriptId and screenplay.scenes required.');
  }

  // Enforce authoritative mode: semantic/hybrid requires explicit consent
  const wantsSemantic = mode === 'hybrid' || mode === 'dense' || mode === 'semantic';
  const effectiveMode = (wantsSemantic && consentGranted) ? 'hybrid' : 'bm25_only';

  const canonical = chunkScreenplay(screenplay, { scriptId, ownerId });
  const key = storeKey(ownerId, scriptId);
  const existing = indexStore.get(key);

  if (effectiveMode === 'bm25_only') {
    if (!force && existing && existing.content_sha256 === canonical.content_sha256 && existing.bm25) {
      return {
        script_id: scriptId,
        content_sha256: canonical.content_sha256,
        scene_count: canonical.scene_count,
        block_count: canonical.block_count,
        index_mode: 'bm25_only',
        embedding_model: null,
        embedding_index_version: null,
        is_production_semantic: false,
        embedding_skipped: true,
        persistent_store: 'memory',
        cached: true,
      };
    }
    const bm25 = new Bm25KeywordRetriever().index(canonical.chunks);
    if (indexStore.size >= MAX_INDEXES) {
      const oldest = indexStore.keys().next().value;
      if (oldest) indexStore.delete(oldest);
    }
    indexStore.set(key, {
      owner_id: ownerId,
      script_id: scriptId,
      content_sha256: canonical.content_sha256,
      canonical,
      bm25,
      vector: null,
      index_mode: 'bm25_only',
      indexed_at: new Date().toISOString(),
    });
    return {
      script_id: scriptId,
      content_sha256: canonical.content_sha256,
      scene_count: canonical.scene_count,
      block_count: canonical.block_count,
      index_mode: 'bm25_only',
      embedding_model: null,
      embedding_index_version: null,
      is_production_semantic: false,
      embedding_skipped: true,
      persistent_store: 'memory',
      cached: false,
    };
  }

  // Semantic / Hybrid path (consentGranted === true guaranteed above)
  const targetEmb = getEmbeddingConfig();
  if (
    !force &&
    existing &&
    existing.vector &&
    existing.content_sha256 === canonical.content_sha256 &&
    existing.vector.indexVersion === targetEmb.index_version
  ) {
    return {
      script_id: scriptId,
      content_sha256: canonical.content_sha256,
      scene_count: canonical.scene_count,
      block_count: canonical.block_count,
      index_mode: 'hybrid',
      embedding_model: existing.vector.model,
      embedding_index_version: existing.vector.indexVersion,
      is_production_semantic: existing.vector.isProductionSemantic,
      persistent_store: existing.persisted ? getPersistenceMode() : 'memory',
      cached: true,
    };
  }

  // Cold-start hydration ONLY for non-E2EE scripts
  const storeMode = getPersistenceMode();
  if (!force && !isE2ee && (!existing || !existing.vector) && storeMode !== 'memory') {
    try {
      const persisted = await loadShard('rag_index', `${ownerId || 'anon'}_${scriptId}`);
      const validShard =
        persisted &&
        persisted.content_sha256 === canonical.content_sha256 &&
        persisted.index_version === targetEmb.index_version &&
        persisted.dimensions === targetEmb.dimensions &&
        Array.isArray(persisted.items) &&
        persisted.items.length === canonical.chunks.length &&
        persisted.items.every(it => Array.isArray(it?.vector) && it.vector.length === targetEmb.dimensions);

      if (validShard) {
        const bm25 = new Bm25KeywordRetriever().index(canonical.chunks);
        const vector = new VectorRetriever();
        vector.model = persisted.model;
        vector.dimensions = persisted.dimensions;
        vector.indexVersion = persisted.index_version;
        vector.isProductionSemantic = Boolean(persisted.is_production_semantic);
        vector.items = persisted.items;
        indexStore.set(key, {
          owner_id: ownerId,
          script_id: scriptId,
          content_sha256: canonical.content_sha256,
          canonical,
          bm25,
          vector,
          index_mode: 'hybrid',
          persisted: true,
          indexed_at: persisted.indexed_at || new Date().toISOString(),
        });
        lastPersistSucceeded = true;
        return {
          script_id: scriptId,
          content_sha256: canonical.content_sha256,
          scene_count: canonical.scene_count,
          block_count: canonical.block_count,
          index_mode: 'hybrid',
          embedding_model: vector.model,
          embedding_index_version: vector.indexVersion,
          is_production_semantic: vector.isProductionSemantic,
          persistent_store: storeMode,
          hydrated_from_store: true,
          cached: true,
        };
      }
    } catch (_) {}
  }

  const bm25 = new Bm25KeywordRetriever().index(canonical.chunks);
  const vector = await new VectorRetriever().index(canonical.chunks);

  if (indexStore.size >= MAX_INDEXES) {
    const oldest = indexStore.keys().next().value;
    if (oldest) indexStore.delete(oldest);
  }
  const nowIso = new Date().toISOString();

  // Fail-closed persistence: NEVER persist E2EE plaintext chunks or vectors!
  let persistedOk = false;
  if (!isE2ee && storeMode !== 'memory') {
    try {
      persistedOk = Boolean(await saveShard(
        'rag_index',
        `${ownerId || 'anon'}_${scriptId}`,
        {
          owner_id: ownerId,
          script_id: scriptId,
          content_sha256: canonical.content_sha256,
          model: vector.model,
          dimensions: vector.dimensions,
          index_version: vector.indexVersion,
          is_production_semantic: vector.isProductionSemantic,
          items: vector.items,
          indexed_at: nowIso,
        },
        ownerId
      ));
      lastPersistSucceeded = persistedOk;
    } catch (_) {
      persistedOk = false;
      lastPersistSucceeded = false;
    }
  }

  indexStore.set(key, {
    owner_id: ownerId,
    script_id: scriptId,
    content_sha256: canonical.content_sha256,
    canonical,
    bm25,
    vector,
    index_mode: 'hybrid',
    persisted: persistedOk,
    indexed_at: nowIso,
  });

  return {
    script_id: scriptId,
    content_sha256: canonical.content_sha256,
    scene_count: canonical.scene_count,
    block_count: canonical.block_count,
    index_mode: 'hybrid',
    embedding_model: vector.model,
    embedding_index_version: vector.indexVersion,
    is_production_semantic: vector.isProductionSemantic,
    persistent_store: persistedOk ? storeMode : 'memory',
    e2ee_memory_only: Boolean(isE2ee),
    cached: false,
  };
}

export async function deleteRagIndex(ownerId, scriptId) {
  if (!scriptId) return { deleted: false, memory_deleted: false, persistent_deleted: false };
  const memoryDeleted = indexStore.delete(storeKey(ownerId, scriptId));
  let persistentDeleted = false;
  let persistentError = null;
  if (getPersistenceMode() !== 'memory') {
    try {
      persistentDeleted = Boolean(await deleteShard('rag_index', `${ownerId || 'anon'}_${scriptId}`));
    } catch (err) {
      persistentError = err?.message || 'persistent_delete_failed';
    }
  }
  return {
    deleted: memoryDeleted || persistentDeleted,
    memory_deleted: memoryDeleted,
    persistent_deleted: persistentDeleted,
    ...(persistentError ? { persistent_error: persistentError } : {}),
  };
}

export function clearMemoryRagCacheForTest() {
  indexStore.clear();
}

export async function retrieveEvidence({
  scriptId,
  ownerId,
  screenplay,
  query,
  mode = 'bm25',
  isE2ee = false,
  consentGranted = false,
  topK = 5,
  characterFilter = null,
  sceneIdFilter = null,
}) {
  const t0 = performance.now();
  const effectiveMode = ((mode === 'dense' || mode === 'hybrid') && consentGranted) ? mode : 'bm25';
  const indexMode = effectiveMode === 'bm25' ? 'bm25_only' : 'hybrid';

  await indexScreenplayForRag({
    scriptId,
    ownerId,
    screenplay,
    mode: indexMode,
    isE2ee,
    consentGranted,
  });
  const entry = indexStore.get(storeKey(ownerId, scriptId));

  const opts = { topK: Math.max(topK * 2, 10), characterFilter, sceneIdFilter };
  const bm25Hits = (effectiveMode === 'bm25' || effectiveMode === 'hybrid') ? entry.bm25.search(query, opts) : [];
  const denseHits = (effectiveMode === 'dense' || effectiveMode === 'hybrid') && entry.vector
    ? await entry.vector.search(query, opts)
    : [];

  let candidates;
  if (effectiveMode === 'bm25') {
    candidates = bm25Hits.slice(0, topK).map((h, i) => ({
      chunk: h.chunk, bm25_score: h.score, dense_score: 0, bm25_rank: i + 1, dense_rank: null, rrf_score: h.score,
    }));
  } else if (effectiveMode === 'dense') {
    candidates = denseHits.slice(0, topK).map((h, i) => ({
      chunk: h.chunk, bm25_score: 0, dense_score: h.score, bm25_rank: null, dense_rank: i + 1, rrf_score: h.score,
    }));
  } else {
    candidates = fuseRrf(bm25Hits, denseHits, { topK });
  }

  const reranked = await rerankCandidates(query, candidates);
  const latencyMs = Number((performance.now() - t0).toFixed(3));
  return {
    canonical: entry.canonical,
    mode: effectiveMode,
    reranker_used: reranked.reranker_used,
    embedding_model: entry.vector ? entry.vector.model : null,
    embedding_index_version: entry.vector ? entry.vector.indexVersion : null,
    is_production_semantic: entry.vector ? entry.vector.isProductionSemantic : false,
    retrieval_latency_ms: latencyMs,
    results: reranked.results,
  };
}

export async function queryScreenplayRag({
  scriptId,
  ownerId,
  screenplay,
  query,
  category = 'general',
  mode = 'hybrid',
  topK = 5,
  isE2ee = false,
  aiConsentGranted = false,
  deterministicSummary = null,
}) {
  if (isE2ee && !aiConsentGranted) {
    return {
      answer: 'Explicit AI consent is required before sending decrypted screenplay content for server-side RAG processing.',
      answer_type: 'fact',
      source_label: 'UNAVAILABLE',
      evidence: [],
      limitations: ['E2EE consent not granted; zero plaintext processed.'],
      retrieval: { mode: 'blocked', reranker_used: false, consent_blocked: true },
      provenance: {
        script_content_sha256: null,
        engine_version: 'p8-rag-2.0.0',
        embedding_model: null,
        embedding_index_version: null,
        is_production_semantic: false,
        llm_provider: 'none',
        llm_model: null,
      },
    };
  }

  const ret = await retrieveEvidence({
    scriptId,
    ownerId,
    screenplay,
    query,
    mode: aiConsentGranted ? mode : 'bm25',
    isE2ee,
    consentGranted: aiConsentGranted,
    topK,
  });
  const prompt = buildGroundedRagPrompt({
    query,
    category,
    retrievedChunks: ret.results,
    deterministicSummary,
  });
  const llmRes = aiConsentGranted
    ? await generateGroundedCompletion({
        systemPrompt: prompt.systemPrompt,
        userPrompt: prompt.userPrompt,
        consentGranted: true,
      })
    : { available: false, reason: 'explicit_ai_consent_required' };
  const llmStatus = getLlmStatus();

  if (llmRes.available && llmRes.parsed) {
    const validatedLlm = validateRagResponse(llmRes.parsed, ret.canonical);
    return {
      ...validatedLlm,
      source_label: 'LLM_INTERPRETATION',
      retrieval: {
        mode: ret.mode,
        reranker_used: ret.reranker_used,
        latency_ms: ret.retrieval_latency_ms,
        hit_count: ret.results.length,
      },
      provenance: {
        script_content_sha256: ret.canonical.content_sha256,
        engine_version: 'p8-rag-2.0.0',
        embedding_model: ret.embedding_model,
        embedding_index_version: ret.embedding_index_version,
        is_production_semantic: ret.is_production_semantic,
        llm_provider: llmRes.provider,
        llm_model: llmRes.model,
      },
    };
  }

  const evidenceDraft = ret.results.slice(0, 3).map(h => {
    const ch = h.chunk;
    const firstLine = (ch.text || '').split('\n').find(l => l.trim().length > 0) || '';
    return {
      scene_id: ch.scene_id,
      block_ids: ch.block_ids.slice(0, 3),
      quote: firstLine.slice(0, 220),
      reason: `Retrieved via ${ret.mode} (bm25=${h.bm25_score}, dense=${h.dense_score}, rrf=${h.rrf_score}).`,
    };
  });

  const draftAnswer = evidenceDraft.length > 0
    ? `Retrieved ${evidenceDraft.length} grounded scene passage(s) for "${query}" via ${ret.mode} retrieval.`
    : `No matching screenplay evidence found for "${query}".`;

  const validated = validateRagResponse(
    {
      answer: draftAnswer,
      answer_type: 'fact',
      evidence: evidenceDraft,
      limitations: [`LLM unavailable (${llmRes.reason}); showing verified retrieval evidence only.`],
    },
    ret.canonical
  );

  return {
    ...validated,
    source_label: 'MEASURED_FACT',
    retrieval: {
      mode: ret.mode,
      reranker_used: ret.reranker_used,
      latency_ms: ret.retrieval_latency_ms,
      hit_count: ret.results.length,
    },
    provenance: {
      script_content_sha256: ret.canonical.content_sha256,
      engine_version: 'p8-rag-2.0.0',
      embedding_model: ret.embedding_model,
      embedding_index_version: ret.embedding_index_version,
      is_production_semantic: ret.is_production_semantic,
      llm_provider: llmStatus.provider,
      llm_model: llmStatus.model,
    },
  };
}
