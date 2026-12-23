/**
 * SCRIPTORA — Provider-Independent Dense Embedding Abstraction.
 *
 * Supports OpenAI-compatible `/embeddings` endpoints (NVIDIA NIM, OpenAI, or
 * custom `SCRIPTORA_EMBEDDING_BASE_URL`) with batching, timeout, retry, and
 * strict vector-dimension validation.
 *
 * When no external embedding API key is configured, falls back transparently
 * to deterministic local hashed vectors explicitly tagged:
 *   model: `local_hashed_fallback_v1`
 *   is_production_semantic: false
 */
import crypto from 'node:crypto';
import { normalizeForSearch } from './screenplayChunker.js';

const EMBED_DEFAULTS = Object.freeze({
  gemini: {
    baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai',
    model: 'text-embedding-004',
    dimensions: 768,
  },
  nvidia: {
    baseUrl: 'https://integrate.api.nvidia.com/v1',
    model: 'snowflake/arctic-embed-l',
    dimensions: 1024,
  },
  openai: {
    baseUrl: 'https://api.openai.com/v1',
    model: 'text-embedding-3-small',
    dimensions: 1536,
  },
});

let lastEmbVerifiedAt = null;
let lastEmbError = null;

function resolveEmbeddingConfig() {
  const explicitProvider = (process.env.SCRIPTORA_EMBEDDING_PROVIDER || '').trim().toLowerCase();
  const explicitKey = (process.env.SCRIPTORA_EMBEDDING_API_KEY || '').trim();
  const nvidiaKey = (process.env.NVIDIA_API_KEY || '').trim();

  if (explicitProvider === 'local_hashed') {
    const dim = Number(process.env.SCRIPTORA_EMBEDDING_DIM || 128);
    return {
      provider: 'local_hashed',
      model: 'local_hashed_fallback_v1',
      dimensions: Number.isFinite(dim) && dim > 0 ? dim : 128,
      baseUrl: null,
      apiKey: null,
      externalConfigured: false,
      isProductionSemantic: false,
    };
  }

  let provider = explicitProvider;
  let apiKey = explicitKey;
  if (!provider) {
    if (explicitKey) provider = 'openai';
    else if (nvidiaKey) provider = 'nvidia';
    else provider = 'local_hashed';
  }
  if (!apiKey && provider === 'nvidia' && nvidiaKey) {
    apiKey = nvidiaKey;
  }

  const defaults = EMBED_DEFAULTS[provider] || {};
  const baseUrl = (process.env.SCRIPTORA_EMBEDDING_BASE_URL || defaults.baseUrl || '').replace(/\/+$/, '');
  const externalConfigured = provider !== 'local_hashed' && Boolean(apiKey) && Boolean(baseUrl);

  if (!externalConfigured) {
    const dim = Number(process.env.SCRIPTORA_EMBEDDING_DIM || 128);
    return {
      provider: 'local_hashed',
      model: 'local_hashed_fallback_v1',
      dimensions: Number.isFinite(dim) && dim > 0 ? dim : 128,
      baseUrl: null,
      apiKey: null,
      externalConfigured: false,
      isProductionSemantic: false,
    };
  }

  const model = (process.env.SCRIPTORA_EMBEDDING_MODEL || defaults.model || 'text-embedding-3-small').trim();
  const dim = Number(process.env.SCRIPTORA_EMBEDDING_DIM || defaults.dimensions || 1024);
  return {
    provider,
    model,
    dimensions: Number.isFinite(dim) && dim > 0 ? dim : (defaults.dimensions || 1024),
    baseUrl,
    apiKey,
    externalConfigured: true,
    isProductionSemantic: true,
  };
}

export function getEmbeddingConfig() {
  const cfg = resolveEmbeddingConfig();
  return {
    provider: cfg.provider,
    model: cfg.model,
    dimensions: cfg.dimensions,
    index_version: `${cfg.provider}:${cfg.model}:${cfg.dimensions}`,
    configured: cfg.externalConfigured,
    externalConfigured: cfg.externalConfigured,
    live_verified: Boolean(cfg.externalConfigured && lastEmbVerifiedAt),
    last_live_verified_at: lastEmbVerifiedAt,
    last_live_error: lastEmbError,
    is_production_semantic: cfg.isProductionSemantic,
  };
}

function hashEmbedLocal(text, dim = 128) {
  const vec = new Float32Array(dim);
  const norm = normalizeForSearch(text);
  const tokens = norm ? norm.split(' ') : [];
  for (const tok of tokens) {
    const h = crypto.createHash('sha256').update(tok, 'utf8').digest();
    const idx = h.readUInt16BE(0) % dim;
    const sign = (h[2] & 1) === 0 ? 1 : -1;
    vec[idx] += sign;
    if (tok.length >= 3) {
      for (let i = 0; i <= tok.length - 3; i++) {
        const tri = tok.slice(i, i + 3);
        const ht = crypto.createHash('md5').update(tri, 'utf8').digest();
        const tidx = ht.readUInt16BE(0) % dim;
        vec[tidx] += 0.35 * ((ht[2] & 1) === 0 ? 1 : -1);
      }
    }
  }
  let mag = 0;
  for (let i = 0; i < dim; i++) mag += vec[i] * vec[i];
  mag = Math.sqrt(mag) || 1;
  const out = new Array(dim);
  for (let i = 0; i < dim; i++) out[i] = vec[i] / mag;
  return out;
}

function validateVectors(vectors, expectedCount, expectedDim) {
  if (!Array.isArray(vectors) || vectors.length !== expectedCount) {
    throw new Error(`EMBEDDING_VALIDATION_ERROR: expected ${expectedCount} vectors, got ${Array.isArray(vectors) ? vectors.length : 'non-array'}.`);
  }
  for (let i = 0; i < vectors.length; i++) {
    const v = vectors[i];
    if (!Array.isArray(v) || v.length !== expectedDim) {
      throw new Error(`EMBEDDING_DIMENSION_ERROR: vector[${i}] length ${Array.isArray(v) ? v.length : 'invalid'} != expected ${expectedDim}.`);
    }
    for (let j = 0; j < v.length; j++) {
      if (typeof v[j] !== 'number' || !Number.isFinite(v[j])) {
        throw new Error(`EMBEDDING_VALIDATION_ERROR: non-finite value at [${i}][${j}].`);
      }
    }
  }
}

export async function embedTexts(
  texts,
  {
    inputType = 'passage',
    batchSize = 32,
    timeoutMs = Number(process.env.SCRIPTORA_EMBEDDING_TIMEOUT_MS || 15000),
    maxRetries = 2,
    allowLocalFallback = true,
    fetchImpl = globalThis.fetch,
  } = {}
) {
  const arr = Array.isArray(texts) ? texts.map(t => String(t ?? '')) : [];
  const cfg = resolveEmbeddingConfig();

  if (arr.length === 0) {
    return {
      provider: cfg.provider,
      model: cfg.model,
      dimensions: cfg.dimensions,
      index_version: `${cfg.provider}:${cfg.model}:${cfg.dimensions}`,
      is_production_semantic: cfg.isProductionSemantic,
      vectors: [],
    };
  }

  if (!cfg.externalConfigured) {
    const dim = cfg.dimensions;
    return {
      provider: 'local_hashed',
      model: 'local_hashed_fallback_v1',
      dimensions: dim,
      index_version: `local_hashed:local_hashed_fallback_v1:${dim}`,
      is_production_semantic: false,
      fallback_reason: 'no_embedding_provider_configured',
      vectors: arr.map(t => hashEmbedLocal(t, dim)),
    };
  }

  if (typeof fetchImpl !== 'function') {
    if (!allowLocalFallback) throw new Error('EMBEDDING_PROVIDER_ERROR: fetch unavailable.');
    const dim = 128;
    return {
      provider: 'local_hashed',
      model: 'local_hashed_fallback_v1',
      dimensions: dim,
      index_version: `local_hashed:local_hashed_fallback_v1:${dim}`,
      is_production_semantic: false,
      fallback_reason: 'fetch_unavailable',
      vectors: arr.map(t => hashEmbedLocal(t, dim)),
    };
  }

  const allVectors = [];
  const endpoint = `${cfg.baseUrl}/embeddings`;
  const effectiveBatch = Math.max(1, Math.min(batchSize, 96));

  try {
    for (let start = 0; start < arr.length; start += effectiveBatch) {
      const slice = arr.slice(start, start + effectiveBatch);
      const payload = {
        model: cfg.model,
        input: slice,
      };
      if (cfg.provider === 'nvidia') {
        payload.input_type = inputType === 'query' ? 'query' : 'passage';
      }

      let respData = null;
      let lastErr = null;
      for (let attempt = 0; attempt <= maxRetries; attempt++) {
        try {
          const resp = await fetchImpl(endpoint, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              Authorization: `Bearer ${cfg.apiKey}`,
            },
            body: JSON.stringify(payload),
            signal: AbortSignal.timeout(Math.max(1000, timeoutMs)),
          });
          if (resp.status === 429 || resp.status >= 500) {
            lastErr = new Error(`EMBEDDING_HTTP_${resp.status}`);
            if (attempt < maxRetries) {
              await new Promise(r => setTimeout(r, 250 * (2 ** attempt)));
              continue;
            }
            throw lastErr;
          }
          if (!resp.ok) {
            throw new Error(`EMBEDDING_HTTP_${resp.status}`);
          }
          respData = await resp.json();
          break;
        } catch (err) {
          lastErr = err;
          const isTimeout = err?.name === 'TimeoutError' || err?.name === 'AbortError';
          if (attempt < maxRetries && !isTimeout) {
            await new Promise(r => setTimeout(r, 250 * (2 ** attempt)));
            continue;
          }
          throw err;
        }
      }

      const rawItems = Array.isArray(respData?.data) ? respData.data : [];
      rawItems.sort((a, b) => (a.index ?? 0) - (b.index ?? 0));
      const batchVectors = rawItems.map(it => it.embedding);
      validateVectors(batchVectors, slice.length, cfg.dimensions);
      allVectors.push(...batchVectors);
    }

    lastEmbVerifiedAt = new Date().toISOString();
    lastEmbError = null;
    return {
      provider: cfg.provider,
      model: cfg.model,
      dimensions: cfg.dimensions,
      index_version: `${cfg.provider}:${cfg.model}:${cfg.dimensions}`,
      is_production_semantic: true,
      vectors: allVectors,
    };
  } catch (err) {
    lastEmbError = String(err?.message || 'embedding_provider_failed');
    if (!allowLocalFallback) {
      throw err;
    }
    const dim = 128;
    return {
      provider: 'local_hashed',
      model: 'local_hashed_fallback_v1',
      dimensions: dim,
      index_version: `local_hashed:local_hashed_fallback_v1:${dim}`,
      is_production_semantic: false,
      fallback_reason: String(err?.message || 'embedding_provider_failed'),
      vectors: arr.map(t => hashEmbedLocal(t, dim)),
    };
  }
}
