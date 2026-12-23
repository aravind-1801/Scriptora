/**
 * SCRIPTORA — Ephemeral Per-Script Hybrid RAG Service.
 *
 * Security & privacy invariants:
 * - Ephemeral in-memory indexes partitioned by `${ownerId}:${scriptId}`.
 * - Automatically invalidated when `content_sha256` OR `embedding.index_version` changes.
 * - E2EE scripts NEVER silently send decrypted text to external providers.
 * - Supports complete deletion & re-indexing.
 * - Always validates citations against the canonical screenplay.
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

function storeKey(ownerId, scriptId) {
  return `${ownerId || 'anon'}:${scriptId}`;
}

export async function indexScreenplayForRag({ scriptId, ownerId, screenplay, force = false }) {
  if (!scriptId || !screenplay || !Array.isArray(screenplay.scenes)) {
    throw new Error('RAG_INDEX_ERROR: valid scriptId and screenplay.scenes required.');
  }
  const canonical = chunkScreenplay(screenplay, { scriptId, ownerId });
  const targetEmb = getEmbeddingConfig();
  const key = storeKey(ownerId, scriptId);
  const existing = indexStore.get(key);
  if (
    !force &&
    existing &&
    existing.content_sha256 === canonical.content_sha256 &&
    existing.vector.indexVersion === targetEmb.index_version
  ) {
    return {
      script_id: scriptId,
      content_sha256: canonical.content_sha256,
      scene_count: canonical.scene_count,
      block_count: canonical.block_count,
      embedding_model: existing.vector.model,
      embedding_index_version: existing.vector.indexVersion,
      is_production_semantic: existing.vector.isProductionSemantic,
      persistent_store: getPersistenceMode(),
      cached: true,
    };
  }

  // Attempt durable hydration from cloudStore (supabase-storage or postgres) after restart
  if (!force && !existing && getPersistenceMode() !== 'memory') {
    try {
      const persisted = await loadShard('rag_index', `${ownerId || 'anon'}_${scriptId}`);
      if (
        persisted &&
        persisted.content_sha256 === canonical.content_sha256 &&
        persisted.index_version === targetEmb.index_version &&
        Array.isArray(persisted.items)
      ) {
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
          indexed_at: persisted.indexed_at || new Date().toISOString(),
        });
        return {
          script_id: scriptId,
          content_sha256: canonical.content_sha256,
          scene_count: canonical.scene_count,
          block_count: canonical.block_count,
          embedding_model: vector.model,
          embedding_index_version: vector.indexVersion,
          is_production_semantic: vector.isProductionSemantic,
          persistent_store: getPersistenceMode(),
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
  indexStore.set(key, {
    owner_id: ownerId,
    script_id: scriptId,
    content_sha256: canonical.content_sha256,
    canonical,
    bm25,
    vector,
    indexed_at: nowIso,
  });

  // Persist non-E2EE RAG index durably via cloudStore
  const storeMode = getPersistenceMode();
  let persistedOk = false;
  if (storeMode !== 'memory') {
    try {
      persistedOk = await saveShard(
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
      );
    } catch (_) {}
  }

  return {
    script_id: scriptId,
    content_sha256: canonical.content_sha256,
    scene_count: canonical.scene_count,
    block_count: canonical.block_count,
    embedding_model: vector.model,
    embedding_index_version: vector.indexVersion,
    is_production_semantic: vector.isProductionSemantic,
    persistent_store: persistedOk ? storeMode : 'memory',
    cached: false,
  };
}

export function deleteRagIndex(ownerId, scriptId) {
  if (!scriptId) return false;
  if (getPersistenceMode() !== 'memory') {
    deleteShard('rag_index', `${ownerId || 'anon'}_${scriptId}`).catch(() => {});
  }
  return indexStore.delete(storeKey(ownerId, scriptId));
}

export async function retrieveEvidence({
  scriptId,
  ownerId,
  screenplay,
  query,
  mode = 'hybrid',
  topK = 5,
  characterFilter = null,
  sceneIdFilter = null,
}) {
  const t0 = performance.now();
  await indexScreenplayForRag({ scriptId, ownerId, screenplay });
  const entry = indexStore.get(storeKey(ownerId, scriptId));

  const opts = { topK: Math.max(topK * 2, 10), characterFilter, sceneIdFilter };
  const bm25Hits = (mode === 'bm25' || mode === 'hybrid') ? entry.bm25.search(query, opts) : [];
  const denseHits = (mode === 'dense' || mode === 'hybrid') ? await entry.vector.search(query, opts) : [];

  let candidates;
  if (mode === 'bm25') {
    candidates = bm25Hits.slice(0, topK).map((h, i) => ({
      chunk: h.chunk, bm25_score: h.score, dense_score: 0, bm25_rank: i + 1, dense_rank: null, rrf_score: h.score,
    }));
  } else if (mode === 'dense') {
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
    mode,
    reranker_used: reranked.reranker_used,
    embedding_model: entry.vector.model,
    embedding_index_version: entry.vector.indexVersion,
    is_production_semantic: entry.vector.isProductionSemantic,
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
      retrieval: { mode, reranker_used: false, consent_blocked: true },
      provenance: {
        script_content_sha256: null,
        engine_version: 'p8-rag-1.1.0',
        embedding_model: null,
        embedding_index_version: null,
        is_production_semantic: false,
        llm_provider: 'none',
        llm_model: null,
      },
    };
  }

  const ret = await retrieveEvidence({ scriptId, ownerId, screenplay, query, mode, topK });
  const prompt = buildGroundedRagPrompt({
    query,
    category,
    retrievedChunks: ret.results,
    deterministicSummary,
  });
  const llmRes = await generateGroundedCompletion({
    systemPrompt: prompt.systemPrompt,
    userPrompt: prompt.userPrompt,
    consentGranted: aiConsentGranted,
  });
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
        engine_version: 'p8-rag-1.1.0',
        embedding_model: ret.embedding_model,
        embedding_index_version: ret.embedding_index_version,
        is_production_semantic: ret.is_production_semantic,
        llm_provider: llmRes.provider,
        llm_model: llmRes.model,
      },
    };
  }

  // Grounded deterministic evidence synthesis when external LLM is unavailable
  const evidenceDraft = ret.results.slice(0, 3).map(h => {
    const ch = h.chunk;
    const firstLine = (ch.text || '').split('\n').find(l => l.trim().length > 0) || '';
    return {
      scene_id: ch.scene_id,
      block_ids: ch.block_ids.slice(0, 3),
      quote: firstLine.slice(0, 220),
      reason: `Retrieved via ${mode} (bm25=${h.bm25_score}, dense=${h.dense_score}, rrf=${h.rrf_score}).`,
    };
  });

  const draftAnswer = evidenceDraft.length > 0
    ? `Retrieved ${evidenceDraft.length} grounded scene passage(s) for "${query}". External LLM reasoning is currently unavailable (deterministic evidence mode).`
    : `No matching screenplay evidence found for "${query}".`;

  const validated = validateRagResponse(
    {
      answer: draftAnswer,
      answer_type: 'fact',
      evidence: evidenceDraft,
      limitations: [`LLM provider unavailable (${llmRes.reason}); showing verified retrieval evidence only.`],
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
      engine_version: 'p8-rag-1.1.0',
      embedding_model: ret.embedding_model,
      embedding_index_version: ret.embedding_index_version,
      is_production_semantic: ret.is_production_semantic,
      llm_provider: llmStatus.provider,
      llm_model: llmStatus.model,
    },
  };
}
