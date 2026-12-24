import assert from 'node:assert/strict';
import {
  getLlmStatus,
  generateGroundedCompletion,
  __resetLlmStatusForTests,
} from '../app/services/rag/llmProvider.js';
import { server } from '../app/server.js';

let passed = 0;
async function test(name, fn) {
  await fn();
  console.log(`PASS: ${name}`);
  passed++;
}

const savedEnv = {
  SCRIPTORA_LLM_PROVIDER: process.env.SCRIPTORA_LLM_PROVIDER,
  SCRIPTORA_LLM_MODEL: process.env.SCRIPTORA_LLM_MODEL,
  SCRIPTORA_LLM_API_KEY: process.env.SCRIPTORA_LLM_API_KEY,
  SCRIPTORA_LLM_BASE_URL: process.env.SCRIPTORA_LLM_BASE_URL,
  NODE_ENV: process.env.NODE_ENV,
};

function restoreEnv() {
  for (const [k, v] of Object.entries(savedEnv)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
}

async function fetchHealth() {
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  try {
    const resp = await fetch(`http://127.0.0.1:${port}/api/health`);
    const body = await resp.json();
    return { status: resp.status, body };
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
}

try {
  process.env.NODE_ENV = 'test';
  const FAKE_SECRET = 'gsk_super_secret_test_value_should_never_leak';

  await test('1. Missing SCRIPTORA_LLM_PROVIDER with SCRIPTORA_LLM_API_KEY triggers HTTP 401 recorded in lastLiveError without leaking secrets', async () => {
    __resetLlmStatusForTests();
    delete process.env.SCRIPTORA_LLM_PROVIDER;
    delete process.env.SCRIPTORA_LLM_MODEL;
    delete process.env.SCRIPTORA_LLM_BASE_URL;
    process.env.SCRIPTORA_LLM_API_KEY = FAKE_SECRET;

    const before = getLlmStatus();
    assert.equal(before.provider, 'openai');
    assert.equal(before.available, true);
    assert.equal(before.live_verified, false);
    assert.equal(before.last_live_error, null);

    const res = await generateGroundedCompletion({
      systemPrompt: 'Respond as JSON.',
      userPrompt: 'Say OK.',
      consentGranted: true,
      fetchImpl: async () => ({ ok: false, status: 401, async json() { return { error: FAKE_SECRET }; } }),
    });
    assert.equal(res.available, false);
    assert.equal(res.reason, 'provider_auth_error_401');

    const after = getLlmStatus();
    assert.equal(after.live_verified, false);
    assert.equal(after.last_live_error, 'provider_auth_error_401');
    assert(!JSON.stringify(after).includes(FAKE_SECRET), 'Secret must never appear in status');
  });

  await test('2. HTTP 403 and HTTP 400 record safe lastLiveError codes without leaking secrets', async () => {
    __resetLlmStatusForTests();
    process.env.SCRIPTORA_LLM_PROVIDER = 'groq';
    process.env.SCRIPTORA_LLM_API_KEY = FAKE_SECRET;

    const r403 = await generateGroundedCompletion({
      userPrompt: 'Test 403',
      consentGranted: true,
      fetchImpl: async () => ({ ok: false, status: 403, async json() { return { error: FAKE_SECRET }; } }),
    });
    assert.equal(r403.reason, 'provider_auth_error_403');
    assert.equal(getLlmStatus().last_live_error, 'provider_auth_error_403');

    const r400 = await generateGroundedCompletion({
      userPrompt: 'Test 400',
      consentGranted: true,
      fetchImpl: async () => ({ ok: false, status: 400, async json() { return { error: FAKE_SECRET }; } }),
    });
    assert.equal(r400.reason, 'provider_http_400');
    assert.equal(getLlmStatus().last_live_error, 'provider_http_400');
    assert(!JSON.stringify(getLlmStatus()).includes(FAKE_SECRET));
  });

  await test('3. Consent denial blocks provider requests completely (0 fetch calls)', async () => {
    __resetLlmStatusForTests();
    process.env.SCRIPTORA_LLM_PROVIDER = 'groq';
    process.env.SCRIPTORA_LLM_API_KEY = FAKE_SECRET;

    let calls = 0;
    const res = await generateGroundedCompletion({
      userPrompt: 'Should not send',
      consentGranted: false,
      fetchImpl: async () => { calls++; return { ok: true, status: 200 }; },
    });
    assert.equal(res.available, false);
    assert.equal(res.reason, 'explicit_ai_consent_required');
    assert.equal(calls, 0);
  });

  await test('4. Successful Groq verification flips tier3Llm & llmLiveVerified from false to true and clears lastLiveError', async () => {
    __resetLlmStatusForTests();
    process.env.SCRIPTORA_LLM_PROVIDER = 'groq';
    process.env.SCRIPTORA_LLM_MODEL = 'openai/gpt-oss-120b';
    process.env.SCRIPTORA_LLM_API_KEY = FAKE_SECRET;

    // Seed a prior error first to verify clearing on success
    await generateGroundedCompletion({
      userPrompt: 'Seed 401',
      consentGranted: true,
      fetchImpl: async () => ({ ok: false, status: 401, async json() { return {}; } }),
    });

    const beforeHealth = await fetchHealth();
    assert.equal(beforeHealth.status, 200);
    assert.equal(beforeHealth.body.capabilities.llmConfigured, true);
    assert.equal(beforeHealth.body.capabilities.tier3Llm, false);
    assert.equal(beforeHealth.body.capabilities.llmLiveVerified, false);
    assert.equal(beforeHealth.body.capabilities.llmProvider, 'groq');
    assert.equal(beforeHealth.body.capabilities.llmLastError, 'provider_auth_error_401');
    assert(!JSON.stringify(beforeHealth.body).includes(FAKE_SECRET));

    const ok = await generateGroundedCompletion({
      systemPrompt: 'Return JSON.',
      userPrompt: 'Say OK and confirm 2 + 2 = 4.',
      consentGranted: true,
      fetchImpl: async () => ({
        ok: true,
        status: 200,
        async json() {
          return {
            choices: [{
              message: {
                content: JSON.stringify({ answer: 'OK', answer_type: 'fact', evidence: [], limitations: [] }),
              },
            }],
          };
        },
      }),
    });
    assert.equal(ok.available, true);
    assert.equal(ok.provider, 'groq');
    assert.equal(ok.model, 'openai/gpt-oss-120b');

    const afterHealth = await fetchHealth();
    assert.equal(afterHealth.status, 200);
    assert.equal(afterHealth.body.capabilities.llmConfigured, true);
    assert.equal(afterHealth.body.capabilities.tier3Llm, true);
    assert.equal(afterHealth.body.capabilities.llmLiveVerified, true);
    assert.equal(afterHealth.body.capabilities.llmProvider, 'groq');
    assert.equal(afterHealth.body.capabilities.llmLastError, null);
    assert(!JSON.stringify(afterHealth.body).includes(FAKE_SECRET));
  });

  console.log(`\nALL ${passed} TIER 3 OBSERVABILITY TESTS PASSED`);
} finally {
  __resetLlmStatusForTests();
  restoreEnv();
}
