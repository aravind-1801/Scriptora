/**
 * Central AI Orchestrator & Groq provider tests.
 */
import assert from 'node:assert/strict';
import {
  classifyIntent,
  getOrchestratorCapabilities,
  runAiOrchestrator,
  listUserConversations,
  deleteUserConversation,
} from '../app/services/rag/aiOrchestrator.js';
import { db } from '../app/models/db.js';
import { getLlmStatus, generateGroundedCompletion } from '../app/services/rag/llmProvider.js';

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

await test('Intent classifier routes pacing, dialogue, continuity, production, and ML accurately', () => {
  assert.ok(classifyIntent('Is my second half losing momentum?').includes('pacing'));
  assert.ok(classifyIntent('Are my dialogues too repetitive?').includes('dialogue'));
  assert.ok(classifyIntent('Find continuity inconsistencies and typos').includes('continuity'));
  assert.ok(classifyIntent('Give me a call sheet production breakdown').includes('production'));
  assert.ok(classifyIntent('Run xgboost salience score prediction').includes('commercial_ml'));
});

await test('Orchestrator capabilities report active XGBoost model and all 9 modules', () => {
  const cap = getOrchestratorCapabilities();
  assert.equal(cap.commercial_ml.xgboost_inference, 'enabled');
  assert.equal(cap.intelligence_modules.length, 9);
  assert.equal(cap.chatbots.main_ai_chatbot, 'connected_orchestrator');
});

await test('Groq provider config resolves openai/gpt-oss-120b cleanly without leaking key', async () => {
  const prev = { p: process.env.SCRIPTORA_LLM_PROVIDER, m: process.env.SCRIPTORA_LLM_MODEL, k: process.env.SCRIPTORA_LLM_API_KEY };
  process.env.SCRIPTORA_LLM_PROVIDER = 'groq';
  process.env.SCRIPTORA_LLM_MODEL = 'openai/gpt-oss-120b';
  process.env.SCRIPTORA_LLM_API_KEY = 'fake-groq-key';
  try {
    const st = getLlmStatus();
    assert.equal(st.provider, 'groq');
    assert.equal(st.model, 'openai/gpt-oss-120b');
    assert.equal(st.available, true);
    assert.ok(!JSON.stringify(st).includes('fake-groq-key'));

    const res = await generateGroundedCompletion({
      userPrompt: 'Say OK and confirm 2 + 2 = 4.',
      consentGranted: true,
      fetchImpl: async () => ({
        ok: true, status: 200,
        json: async () => ({ choices: [{ message: { content: '{"answer":"OK, 2 + 2 = 4.","answer_type":"fact","evidence":[],"limitations":[]}' } }] }),
      }),
    });
    assert.equal(res.available, true);
    assert.equal(res.provider, 'groq');
    assert.equal(res.parsed.answer, 'OK, 2 + 2 = 4.');
  } finally {
    if (prev.p === undefined) delete process.env.SCRIPTORA_LLM_PROVIDER; else process.env.SCRIPTORA_LLM_PROVIDER = prev.p;
    if (prev.m === undefined) delete process.env.SCRIPTORA_LLM_MODEL; else process.env.SCRIPTORA_LLM_MODEL = prev.m;
    if (prev.k === undefined) delete process.env.SCRIPTORA_LLM_API_KEY; else process.env.SCRIPTORA_LLM_API_KEY = prev.k;
  }
});

await test('Orchestrator enforces E2EE consent, conversation isolation, ML gate, and deletion', async () => {
  const prevP = process.env.SCRIPTORA_LLM_PROVIDER;
  process.env.SCRIPTORA_LLM_PROVIDER = 'none';
  try {
    db.screenplays['sc_orch_1'] = {
      scenes: [{ id: 's1', heading: 'INT. CAFE - DAY', blocks: [{ id: 'b1', type: 'dialogue', character: 'MAYA', text: 'We have no time left.' }] }],
    };
    const e2eeBlocked = await runAiOrchestrator({
      userId: 'u_orch_1', scriptId: 'sc_orch_1', message: 'Review pacing', isE2ee: true, consentGranted: false,
    });
    assert.equal(e2eeBlocked.source_label, 'UNAVAILABLE');
    assert.ok(e2eeBlocked.capabilities_invoked.includes('e2ee_consent_guard'));

    const mlResp = await runAiOrchestrator({
      userId: 'u_orch_1', scriptId: 'sc_orch_1', conversationId: e2eeBlocked.conversation_id,
      message: 'Run xgboost prediction on pacing', isE2ee: false, consentGranted: false,
    });
    assert.equal(mlResp.ml_predictions.status, 'active');
    assert.ok(mlResp.ml_predictions.prediction?.predicted_class);
    assert.ok(mlResp.capabilities_invoked.includes('xgboost_shot_size_v1'));
    assert.ok(mlResp.capabilities_invoked.includes('rag_bm25'));

    // Cross-user isolation
    assert.equal(listUserConversations('u_other').length, 0);
    assert.equal(deleteUserConversation('u_other', mlResp.conversation_id), false);
    assert.equal(deleteUserConversation('u_orch_1', mlResp.conversation_id), true);
  } finally {
    delete db.screenplays['sc_orch_1'];
    if (prevP === undefined) delete process.env.SCRIPTORA_LLM_PROVIDER; else process.env.SCRIPTORA_LLM_PROVIDER = prevP;
  }
});

console.log(`\nORCHESTRATOR_SUMMARY: passed=${passed}, failed=${failed}`);
process.exit(failed > 0 ? 1 : 0);
