/**
 * Native Gemini gemini-embedding-001 REST adapter tests.
 */
import assert from 'node:assert/strict';
import { getEmbeddingConfig, embedTexts } from '../app/services/rag/embeddingProvider.js';
import { VectorRetriever } from '../app/services/rag/vectorRetriever.js';

let passed = 0;
let failed = 0;
async function test(name, fn) {
  try {
    await fn();
    passed++;
    console.log(`✓ ${name}`);
  } catch (err) {
    failed++;
    console.error(`✗ ${name}: ${err.message}`);
  }
}

function makeVec(dim, seed = 1) {
  const arr = [];
  for (let i = 0; i < dim; i++) arr.push(Math.sin(seed + i * 0.01) + 1.5);
  return arr;
}

function l2Norm(vec) {
  return Math.sqrt(vec.reduce((s, x) => s + x * x, 0));
}

function withGeminiEnv(fn) {
  const keys = ['SCRIPTORA_EMBEDDING_PROVIDER', 'SCRIPTORA_EMBEDDING_MODEL', 'SCRIPTORA_EMBEDDING_DIM', 'SCRIPTORA_EMBEDDING_API_KEY', 'SCRIPTORA_EMBEDDING_BASE_URL'];
  const snap = Object.fromEntries(keys.map(k => [k, process.env[k]]));
  process.env.SCRIPTORA_EMBEDDING_PROVIDER = 'gemini';
  process.env.SCRIPTORA_EMBEDDING_MODEL = 'gemini-embedding-001';
  process.env.SCRIPTORA_EMBEDDING_DIM = '768';
  process.env.SCRIPTORA_EMBEDDING_API_KEY = 'fake-gemini-key';
  delete process.env.SCRIPTORA_EMBEDDING_BASE_URL;
  return Promise.resolve().then(fn).finally(() => {
    for (const k of keys) {
      if (snap[k] === undefined) delete process.env[k];
      else process.env[k] = snap[k];
    }
  });
}

await test('Gemini config defaults to gemini-embedding-001 @ 768 dims', () => withGeminiEnv(() => {
  const cfg = getEmbeddingConfig();
  assert.equal(cfg.provider, 'gemini');
  assert.equal(cfg.model, 'gemini-embedding-001');
  assert.equal(cfg.dimensions, 768);
  assert.equal(cfg.index_version, 'gemini:gemini-embedding-001:768');
  assert.equal(cfg.is_production_semantic, true);
}));

await test('Single & batch Gemini calls send x-goog-api-key, taskType, outputDimensionality, and L2-normalize', () => withGeminiEnv(async () => {
  const calls = [];
  const mockFetch = async (url, opts) => {
    calls.push({ url, headers: opts.headers, body: JSON.parse(opts.body) });
    if (url.includes(':batchEmbedContents')) {
      return {
        ok: true, status: 200,
        json: async () => ({ embeddings: [{ values: makeVec(768, 1) }, { values: makeVec(768, 2) }] }),
      };
    }
    return {
      ok: true, status: 200,
      json: async () => ({ embedding: { values: makeVec(768, 1) } }),
    };
  };

  const docRes = await embedTexts(['scene one', 'scene two'], { inputType: 'passage', allowLocalFallback: false, fetchImpl: mockFetch });
  assert.equal(docRes.vectors.length, 2);
  assert.equal(docRes.vectors[0].length, 768);
  assert.ok(Math.abs(l2Norm(docRes.vectors[0]) - 1.0) < 1e-6);
  assert.equal(calls[0].headers['x-goog-api-key'], 'fake-gemini-key');
  assert.ok(calls[0].url.endsWith('/models/gemini-embedding-001:batchEmbedContents'));
  assert.equal(calls[0].body.requests[0].taskType, 'RETRIEVAL_DOCUMENT');
  assert.equal(calls[0].body.requests[0].outputDimensionality, 768);

  const qRes = await embedTexts(['query one'], { inputType: 'query', allowLocalFallback: false, fetchImpl: mockFetch });
  assert.equal(qRes.vectors[0].length, 768);
  assert.ok(Math.abs(l2Norm(qRes.vectors[0]) - 1.0) < 1e-6);
  assert.ok(calls[1].url.endsWith('/models/gemini-embedding-001:embedContent'));
  assert.equal(calls[1].body.taskType, 'RETRIEVAL_QUERY');
  assert.equal(calls[1].body.outputDimensionality, 768);
}));

await test('Gemini rejects invalid credentials (401/403), unavailable model (404), rate limit (429), malformed body, and wrong dims', () => withGeminiEnv(async () => {
  await assert.rejects(
    () => embedTexts(['x'], { allowLocalFallback: false, maxRetries: 0, fetchImpl: async () => ({ ok: false, status: 403 }) }),
    /EMBEDDING_AUTH_ERROR_403/
  );
  await assert.rejects(
    () => embedTexts(['x'], { allowLocalFallback: false, maxRetries: 0, fetchImpl: async () => ({ ok: false, status: 404 }) }),
    /EMBEDDING_MODEL_UNAVAILABLE_404/
  );
  await assert.rejects(
    () => embedTexts(['x'], { allowLocalFallback: false, maxRetries: 0, fetchImpl: async () => ({ ok: false, status: 429 }) }),
    /EMBEDDING_RATE_LIMITED_429/
  );
  await assert.rejects(
    () => embedTexts(['x'], { allowLocalFallback: false, maxRetries: 0, fetchImpl: async () => ({ ok: true, status: 200, json: async () => ({ bad: true }) }) }),
    /EMBEDDING_DIMENSION_ERROR/
  );
  await assert.rejects(
    () => embedTexts(['x'], { allowLocalFallback: false, maxRetries: 0, fetchImpl: async () => ({ ok: true, status: 200, json: async () => ({ embedding: { values: makeVec(512, 1) } }) }) }),
    /EMBEDDING_DIMENSION_ERROR/
  );
}));

await test('VectorRetriever prevents mixing local_hashed and Gemini index versions', async () => {
  const vr = new VectorRetriever();
  const prevP = process.env.SCRIPTORA_EMBEDDING_PROVIDER;
  process.env.SCRIPTORA_EMBEDDING_PROVIDER = 'local_hashed';
  try {
    await vr.index([{ scene_id: 's1', scene_heading: 'INT. ROOM', text: 'hello', character_ids: [] }]);
    await withGeminiEnv(async () => {
      const mockFetch = async () => ({ ok: true, status: 200, json: async () => ({ embedding: { values: makeVec(768, 1) } }) });
      await assert.rejects(() => vr.search('hello', { fetchImpl: mockFetch }), /VECTOR_INDEX_VERSION_MISMATCH/);
    });
  } finally {
    if (prevP === undefined) delete process.env.SCRIPTORA_EMBEDDING_PROVIDER;
    else process.env.SCRIPTORA_EMBEDDING_PROVIDER = prevP;
  }
});

console.log(`\nGEMINI_EMBEDDING_SUMMARY: passed=${passed}, failed=${failed}`);
process.exit(failed > 0 ? 1 : 0);
