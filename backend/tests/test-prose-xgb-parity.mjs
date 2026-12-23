/**
 * Parity & integrity tests for the real commercial CC-BY-4.0 XGBoost model:
 * `scriptora_prose_storyboard_shot_size_v1`
 */
import assert from 'node:assert/strict';
import {
  APPROVED_COMMERCIAL_MODELS,
  resolveApprovedModelPath,
  getCommercialRegistryState,
} from '../app/services/ml/commercialModelRegistry.js';
import { loadApprovedXgbModel, extractScreenplaySceneFeatures } from '../app/services/ml/xgbRunner.js';

let passed = 0;
let failed = 0;
function test(name, fn) {
  try {
    fn();
    passed++;
    console.log(`✓ ${name}`);
  } catch (err) {
    failed++;
    console.error(`✗ ${name}: ${err.message}`);
  }
}

const manifest = APPROVED_COMMERCIAL_MODELS[0];

test('Registry approves exactly 1 CC-BY-4.0 PROSE XGBoost model and blocks OG_ML', () => {
  const st = getCommercialRegistryState();
  assert.equal(st.approved_models.length, 1);
  assert.equal(manifest.model_id, 'scriptora_prose_storyboard_shot_size_v1');
  assert.equal(manifest.license_spdx, 'CC-BY-4.0');
  assert.equal(manifest.eligibility, 'COMMERCIAL_PRODUCTION_APPROVED');
});

test('Pure-JS XGBoost evaluator verifies SHA-256 and matches Python xgboost parity_samples', () => {
  const runner = loadApprovedXgbModel(resolveApprovedModelPath(manifest), manifest);
  const samples = runner.artifact.parity_samples;
  assert.ok(samples.length === 5);
  for (let i = 0; i < samples.length; i++) {
    const out = runner.predict(samples[i].features);
    const exp = samples[i].expected_probs;
    for (let c = 0; c < exp.length; c++) {
      const actual = out.probabilities[runner.artifact.classes[c]];
      const diff = Math.abs(actual - exp[c]);
      assert.ok(diff < 1e-3, `sample ${i} class ${c}: actual=${actual} exp=${exp[c]} diff=${diff}`);
    }
    assert.equal(out.source_label, 'ML_PREDICTION');
  }
});

test('Feature extractor produces valid 8-feature vector and handles invalid input safely', () => {
  const runner = loadApprovedXgbModel(resolveApprovedModelPath(manifest), manifest);
  const feats = extractScreenplaySceneFeatures({
    heading: 'INT. CAFE - DAY',
    blocks: [
      { type: 'action', text: 'Rain streaks down the glass window.' },
      { type: 'dialogue', character: 'MAYA', text: 'We have to leave right now.' },
    ],
  });
  assert.equal(feats.length, 8);
  const pred = runner.predict(feats);
  assert.ok(['WS', 'MS', 'MCU', 'CU'].includes(pred.predicted_class));
  assert.ok(pred.confidence > 0 && pred.confidence <= 1);
  assert.throws(() => runner.predict([1, 2, 3]), /XGB_INPUT_ERROR/);
});

console.log(`\nPROSE_XGB_PARITY_SUMMARY: passed=${passed}, failed=${failed}`);
process.exit(failed > 0 ? 1 : 0);
