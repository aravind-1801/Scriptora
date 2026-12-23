/**
 * Comprehensive activation tests for:
 * - Fail-closed Commercial ML Registry & Adapter
 * - Real OpenAI-compatible LLM Provider (mocked HTTP)
 * - Real OpenAI-compatible Embedding Provider (mocked HTTP + batch + dim validation)
 * - VectorRetriever index_version compatibility
 * - End-to-End RAG with Tamil/Unicode, cross-user isolation, and E2EE consent
 */
import assert from 'node:assert/strict';
import { validateCommercialManifest, getCommercialRegistryState } from '../app/services/ml/commercialModelRegistry.js';
import { getMlCapabilities, scoreScriptWithCommercialMl } from '../app/services/mlInferenceAdapter.js';
import { getLlmStatus, generateGroundedCompletion } from '../app/services/rag/llmProvider.js';
import { getEmbeddingConfig, embedTexts } from '../app/services/rag/embeddingProvider.js';
import { VectorRetriever } from '../app/services/rag/vectorRetriever.js';
import { indexScreenplayForRag, deleteRagIndex, queryScreenplayRag } from '../app/services/rag/intelligenceRagService.js';

let passed = 0;
let failed = 0;
async function runTest(name, fn) {
  try {
    await fn();
    passed++;
    console.log(`✓ ${name}`);
  } catch (err) {
    failed++;
    console.error(`✗ ${name}: ${err.message}`);
  }
}

function saveEnv(keys) {
  const snap = {};
  for (const k of keys) snap[k] = process.env[k];
  return () => {
    for (const k of keys) {
      if (snap[k] === undefined) delete process.env[k];
      else process.env[k] = snap[k];
    }
  };
}

const ENV_KEYS = [
  'NVIDIA_API_KEY',
  'SCRIPTORA_LLM_PROVIDER', 'SCRIPTORA_LLM_MODEL', 'SCRIPTORA_LLM_API_KEY', 'SCRIPTORA_LLM_BASE_URL',
  'SCRIPTORA_EMBEDDING_PROVIDER', 'SCRIPTORA_EMBEDDING_MODEL', 'SCRIPTORA_EMBEDDING_API_KEY', 'SCRIPTORA_EMBEDDING_BASE_URL', 'SCRIPTORA_EMBEDDING_DIM',
];

function clearEnv() {
  for (const k of ENV_KEYS) delete process.env[k];
}

// 1. ML Inference fail-closed checks
await runTest('Commercial ML gate rejects research-only, missing SHA, unsupported algo', () => {
  const cap = getMlCapabilities();
  assert.equal(cap.researchModelsAllowed, false);
  assert.equal(getCommercialRegistryState().approved_models.length, 1);
  assert.equal(scoreScriptWithCommercialMl().available, false);

  assert.throws(() => validateCommercialManifest({ eligibility: 'RESEARCH_ONLY', commercial_sources: ['ds_33_screenplay_features'] }));
  assert.throws(() => validateCommercialManifest({
    eligibility: 'COMMERCIAL_PRODUCTION_APPROVED',
    tier: 'TIER_A_COMMERCIAL_SCREENPLAY',
    license_spdx: 'CC0-1.0',
    commercial_sources: ['cleared_src'],
    algorithm: 'unknown_magic_model',
    artifact_sha256: 'a'.repeat(64),
    feature_schema_sha256: 'b'.repeat(64),
  }));
  assert.throws(() => validateCommercialManifest({
    eligibility: 'COMMERCIAL_PRODUCTION_APPROVED',
    tier: 'TIER_A_COMMERCIAL_SCREENPLAY',
    license_spdx: 'CC0-1.0',
    commercial_sources: ['cleared_src'],
    algorithm: 'xgboost_classifier',
    artifact_sha256: 'short',
    feature_schema_sha256: 'b'.repeat(64),
  }));
});

// 2. LLM provider checks
await runTest('LLM fails closed when API key is missing', async () => {
  const restore = saveEnv(ENV_KEYS);
  clearEnv();
  try {
    assert.equal(getLlmStatus().available, false);
    const res = await generateGroundedCompletion({ userPrompt: 'test', consentGranted: true });
    assert.equal(res.available, false);
    assert.equal(res.reason, 'no_llm_provider_configured');
  } finally {
    restore();
  }
});

await runTest('LLM blocks dispatch without explicit consent', async () => {
  const restore = saveEnv(ENV_KEYS);
  clearEnv();
  process.env.NVIDIA_API_KEY = 'fake-test-key';
  try {
    const res = await generateGroundedCompletion({ userPrompt: 'test', consentGranted: false });
    assert.equal(res.available, false);
    assert.equal(res.reason, 'explicit_ai_consent_required');
  } finally {
    restore();
  }
});

await runTest('LLM succeeds with mocked OpenAI-compatible JSON completion', async () => {
  const restore = saveEnv(ENV_KEYS);
  clearEnv();
  process.env.SCRIPTORA_LLM_PROVIDER = 'openai';
  process.env.SCRIPTORA_LLM_API_KEY = 'test-key';
  process.env.SCRIPTORA_LLM_MODEL = 'gpt-4o-mini';
  try {
    const mockFetch = async () => ({
      ok: true,
      status: 200,
      json: async () => ({
        choices: [{ message: { content: '```json\n{"answer":"Grounded answer.","answer_type":"interpretation","evidence":[],"limitations":[]}\n```' } }],
      }),
    });
    const res = await generateGroundedCompletion({ systemPrompt: 'sys', userPrompt: 'usr', consentGranted: true, fetchImpl: mockFetch });
    assert.equal(res.available, true);
    assert.equal(res.parsed.answer, 'Grounded answer.');
    assert.equal(res.provider, 'openai');
  } finally {
    restore();
  }
});

await runTest('LLM handles 401 auth error, 429 rate-limit retry, timeout, and malformed JSON', async () => {
  const restore = saveEnv(ENV_KEYS);
  clearEnv();
  process.env.SCRIPTORA_LLM_PROVIDER = 'nvidia';
  process.env.NVIDIA_API_KEY = 'test-key';
  try {
    const authRes = await generateGroundedCompletion({
      userPrompt: 'q', consentGranted: true,
      fetchImpl: async () => ({ ok: false, status: 401 }),
    });
    assert.equal(authRes.reason, 'provider_auth_error_401');

    let calls = 0;
    const retryRes = await generateGroundedCompletion({
      userPrompt: 'q', consentGranted: true, maxRetries: 1,
      fetchImpl: async () => {
        calls++;
        if (calls === 1) return { ok: false, status: 429 };
        return { ok: true, status: 200, json: async () => ({ choices: [{ message: { content: '{"answer":"ok","answer_type":"fact","evidence":[],"limitations":[]}' } }] }) };
      },
    });
    assert.equal(calls, 2);
    assert.equal(retryRes.available, true);

    const timeoutRes = await generateGroundedCompletion({
      userPrompt: 'q', consentGranted: true,
      fetchImpl: async () => { const e = new Error('aborted'); e.name = 'TimeoutError'; throw e; },
    });
    assert.equal(timeoutRes.reason, 'provider_timeout');

    const badJsonRes = await generateGroundedCompletion({
      userPrompt: 'q', consentGranted: true,
      fetchImpl: async () => ({ ok: true, status: 200, json: async () => ({ choices: [{ message: { content: 'not json at all' } }] }) }),
    });
    assert.equal(badJsonRes.reason, 'malformed_provider_response');
  } finally {
    restore();
  }
});

// 3. Embedding provider & index_version checks
await runTest('Fallback embeddings are honestly marked non-production semantic', async () => {
  const restore = saveEnv(ENV_KEYS);
  clearEnv();
  try {
    const cfg = getEmbeddingConfig();
    assert.equal(cfg.is_production_semantic, false);
    const res = await embedTexts(['INT. CAFE - DAY']);
    assert.equal(res.model, 'local_hashed_fallback_v1');
    assert.equal(res.is_production_semantic, false);
    assert.equal(res.vectors[0].length, cfg.dimensions);
  } finally {
    restore();
  }
});

await runTest('External batch embedding validates dimensions and rejects mismatch', async () => {
  const restore = saveEnv(ENV_KEYS);
  clearEnv();
  process.env.SCRIPTORA_EMBEDDING_PROVIDER = 'openai';
  process.env.SCRIPTORA_EMBEDDING_API_KEY = 'test-key';
  process.env.SCRIPTORA_EMBEDDING_DIM = '4';
  try {
    const okFetch = async (_url, opts) => {
      const input = JSON.parse(opts.body).input;
      return {
        ok: true,
        status: 200,
        json: async () => ({ data: input.map((_x, i) => ({ index: i, embedding: [0.1, 0.2, 0.3, 0.4] })) }),
      };
    };
    const res = await embedTexts(['a', 'b', 'c'], { batchSize: 2, allowLocalFallback: false, fetchImpl: okFetch });
    assert.equal(res.is_production_semantic, true);
    assert.equal(res.vectors.length, 3);
    assert.equal(res.vectors[0].length, 4);

    const badDimFetch = async () => ({
      ok: true,
      status: 200,
      json: async () => ({ data: [{ index: 0, embedding: [0.1, 0.2] }] }),
    });
    await assert.rejects(() => embedTexts(['x'], { allowLocalFallback: false, fetchImpl: badDimFetch }));
  } finally {
    restore();
  }
});

await runTest('VectorRetriever rejects incompatible index_version on search', async () => {
  const restore = saveEnv(ENV_KEYS);
  clearEnv();
  try {
    const vr = new VectorRetriever();
    await vr.index([{ scene_id: 'sc1', scene_heading: 'INT. ROOM', text: 'Hello world', character_ids: [] }]);
    // Simulate env switch to incompatible dim
    process.env.SCRIPTORA_EMBEDDING_PROVIDER = 'local_hashed';
    process.env.SCRIPTORA_EMBEDDING_DIM = '64';
    await assert.rejects(() => vr.search('Hello'), /VECTOR_INDEX_VERSION_MISMATCH/);
  } finally {
    restore();
  }
});

// 4. End-to-end RAG Tamil/Unicode, cross-user isolation & E2EE consent
await runTest('RAG handles Tamil/Unicode, cross-user isolation, deletion, and E2EE gate', async () => {
  const restore = saveEnv(ENV_KEYS);
  clearEnv();
  try {
    const script = {
      scenes: [
        { id: 'sc_ta', heading: 'EXT. MARINA BEACH - EVENING', blocks: [{ id: 'b1', type: 'dialogue', character: 'ARUN', text: 'வணக்கம் நண்பா! கடல் காற்று அருமையாக உள்ளது.' }] },
      ],
    };
    await indexScreenplayForRag({ scriptId: 's_uni', ownerId: 'user_A', screenplay: script });
    const blocked = await queryScreenplayRag({
      scriptId: 's_uni', ownerId: 'user_A', screenplay: script,
      query: 'கடல் காற்று', isE2ee: true, aiConsentGranted: false,
    });
    assert.equal(blocked.source_label, 'UNAVAILABLE');
    assert.equal(blocked.retrieval.consent_blocked, true);

    const ok = await queryScreenplayRag({
      scriptId: 's_uni', ownerId: 'user_A', screenplay: script,
      query: 'கடல் காற்று', mode: 'hybrid', isE2ee: false, aiConsentGranted: true,
    });
    assert.ok(ok.evidence.length >= 1);
    assert.equal(ok.evidence[0].scene_id, 'sc_ta');
    assert.equal((await deleteRagIndex('user_B', 's_uni')).deleted, false);
    assert.equal((await deleteRagIndex('user_A', 's_uni')).deleted, true);
  } finally {
    restore();
  }
});

console.log(`\nACTIVATION_SUMMARY: passed=${passed}, failed=${failed}`);
process.exit(failed > 0 ? 1 : 0);
