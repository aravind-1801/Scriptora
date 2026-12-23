/**
 * Final closure security, consent, E2EE, async delete & multi-scene XGBoost regression tests.
 */
import assert from 'node:assert/strict';
import {
  indexScreenplayForRag,
  retrieveEvidence,
  deleteRagIndex,
} from '../app/services/rag/intelligenceRagService.js';
import { getXgbRuntimeStatus, runAiOrchestrator, deleteUserConversation } from '../app/services/rag/aiOrchestrator.js';
import { db } from '../app/models/db.js';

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

const twoSceneScript = {
  scenes: [
    { id: 'sc_a', heading: 'INT. STATION - NIGHT', blocks: [{ id: 'b1', type: 'action', text: 'A young writer discovers a hidden letter beneath a wooden bench.' }] },
    { id: 'sc_b', heading: 'EXT. HARBOR - DAWN', blocks: [{ id: 'b2', type: 'dialogue', character: 'MAYA', text: 'The ferry departs in five minutes, move now!' }] },
  ],
};

await test('No-consent indexing forces bm25_only with zero embeddings generated', async () => {
  const res = await indexScreenplayForRag({
    scriptId: 'cl_noconsent', ownerId: 'u_cl', screenplay: twoSceneScript,
    mode: 'hybrid', isE2ee: false, consentGranted: false,
  });
  assert.equal(res.index_mode, 'bm25_only');
  assert.equal(res.embedding_skipped, true);
  assert.equal(res.embedding_model, null);
  assert.equal(res.is_production_semantic, false);
  const del = await deleteRagIndex('u_cl', 'cl_noconsent');
  assert.equal(del.deleted, true);
});

await test('No-consent retrieveEvidence stays strictly bm25_only even if hybrid requested', async () => {
  const ret = await retrieveEvidence({
    scriptId: 'cl_bm25', ownerId: 'u_cl', screenplay: twoSceneScript,
    query: 'hidden letter bench', mode: 'hybrid', consentGranted: false,
  });
  assert.equal(ret.mode, 'bm25');
  assert.equal(ret.embedding_model, null);
  assert.equal(ret.is_production_semantic, false);
  assert.equal(ret.results[0].chunk.scene_id, 'sc_a');
  await deleteRagIndex('u_cl', 'cl_bm25');
});

await test('E2EE script with consent never persists to cloud storage (memory-only)', async () => {
  const res = await indexScreenplayForRag({
    scriptId: 'cl_e2ee', ownerId: 'u_cl', screenplay: twoSceneScript,
    mode: 'hybrid', isE2ee: true, consentGranted: true,
  });
  assert.equal(res.e2ee_memory_only, true);
  assert.equal(res.persistent_store, 'memory');
  const del = await deleteRagIndex('u_cl', 'cl_e2ee');
  assert.equal(del.memory_deleted, true);
});

await test('XGBoost runtime status verifies artifact & schema SHA-256 on load', () => {
  const st = getXgbRuntimeStatus();
  assert.equal(st.loaded, true);
  assert.equal(st.model_id, 'scriptora_prose_storyboard_shot_size_v1');
  assert.equal(st.artifact_sha256_verified, true);
  assert.equal(st.schema_sha256_verified, true);
});

await test('Orchestrator supports explicit sceneNumber, "scene 2" in prompt, and multi-scene XGBoost', async () => {
  const prevP = process.env.SCRIPTORA_LLM_PROVIDER;
  process.env.SCRIPTORA_LLM_PROVIDER = 'none';
  db.screenplays['cl_xgb_multi'] = twoSceneScript;
  try {
    const r1 = await runAiOrchestrator({
      userId: 'u_cl', scriptId: 'cl_xgb_multi',
      message: 'Suggest shot sizes for scene 2', isE2ee: false, consentGranted: false,
    });
    assert.equal(r1.ml_predictions.available, true);
    assert.equal(r1.ml_predictions.scene_evaluated, 'EXT. HARBOR - DAWN');
    assert.ok(['WS', 'MS', 'MCU', 'CU'].includes(r1.ml_predictions.prediction.predicted_class));

    const r2 = await runAiOrchestrator({
      userId: 'u_cl', scriptId: 'cl_xgb_multi', sceneNumber: 1,
      message: 'Suggest shot sizes', isE2ee: false, consentGranted: false,
    });
    assert.equal(r2.ml_predictions.scene_evaluated, 'INT. STATION - NIGHT');

    const r3 = await runAiOrchestrator({
      userId: 'u_cl', scriptId: 'cl_xgb_multi',
      message: 'Give a general shot-size storyboard assessment', isE2ee: false, consentGranted: false,
    });
    assert.ok(r3.ml_predictions.scenes.length >= 1);
    deleteUserConversation('u_cl', r1.conversation_id);
    deleteUserConversation('u_cl', r2.conversation_id);
    deleteUserConversation('u_cl', r3.conversation_id);
  } finally {
    delete db.screenplays['cl_xgb_multi'];
    if (prevP === undefined) delete process.env.SCRIPTORA_LLM_PROVIDER;
    else process.env.SCRIPTORA_LLM_PROVIDER = prevP;
  }
});

console.log(`\nCLOSURE_SUMMARY: passed=${passed}, failed=${failed}`);
process.exit(failed > 0 ? 1 : 0);
