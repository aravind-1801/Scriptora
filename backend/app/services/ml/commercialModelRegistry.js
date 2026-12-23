/**
 * SCRIPTORA — Fail-Closed Commercial ML Registry.
 *
 * Supports commercially approved XGBoost, LightGBM, CatBoost, linear, and tree
 * models ONLY when `assertCommercialEligibility()` passes.
 * ZERO OG_ML research models (0/77) are loaded or permitted here.
 */
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { assertCommercialEligibility } from '../mlInferenceAdapter.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

export const SUPPORTED_COMMERCIAL_ALGORITHMS = Object.freeze([
  'xgboost_classifier',
  'xgboost_regressor',
  'xgboost_ranker',
  'lightgbm_classifier',
  'lightgbm_regressor',
  'catboost_classifier',
  'catboost_regressor',
  'linear_baseline',
  'tree_baseline',
]);

export const APPROVED_COMMERCIAL_MODELS = Object.freeze([
  Object.freeze({
    model_id: 'scriptora_prose_storyboard_shot_size_v1',
    name: 'PROSE Storyboard Shot-Size Classifier (XGBoost)',
    version: '1.0.0',
    algorithm: 'xgboost_classifier',
    task: 'storyboard_shot_size_multiclass',
    eligibility: 'COMMERCIAL_PRODUCTION_APPROVED',
    tier: 'TIER_A_COMMERCIAL_SCREENPLAY',
    license_spdx: 'CC-BY-4.0',
    attribution: 'Copyright (c) 2026 The PROSE Authors — https://github.com/creDreams/PROSE (CC BY 4.0)',
    commercial_sources: ['credreams_prose_cc_by_4_0'],
    artifact_relative_path: 'models/scriptora_prose_storyboard_shot_size_v1.json',
    artifact_sha256: '37d7cbdad6191e8c403c760f4d79df47832c1cfc2f7989b03683cbd392fafaa1',
    feature_schema_sha256: '2a02533fd1d65f60008bb77a06b6e8da787a6ee8e638bc7e5e5b364569f6ad81',
    inference_runtime: 'pure_js_xgboost_tree_eval_v1',
    evaluation_summary: {
      cv_strategy: 'leave_one_production_out_3_fold',
      usable_shots: 1878,
      overall_xgb_macro_f1: 0.1905,
      overall_baseline_macro_f1: 0.1238,
      folds_beating_baseline: 3,
      total_folds: 3,
    },
    created_at: '2026-12-23',
  }),
]);

export function resolveApprovedModelPath(manifest) {
  return path.join(__dirname, manifest.artifact_relative_path);
}

export function getCommercialRegistryState() {
  return {
    registry_version: '2.0.0',
    supported_algorithms: SUPPORTED_COMMERCIAL_ALGORITHMS,
    approved_models: APPROVED_COMMERCIAL_MODELS,
    status: APPROVED_COMMERCIAL_MODELS.length > 0
      ? 'active_commercial_model_registered'
      : 'infrastructure_ready_no_models_trained',
    note: 'Hosts independently trained CC-BY-4.0 production XGBoost model (PROSE). All 77 OG_ML research models remain strictly isolated and blocked.',
  };
}

export function validateCommercialManifest(manifest, options = {}) {
  assertCommercialEligibility(manifest, options);
  const algo = String(manifest.algorithm || '').toLowerCase();
  if (!SUPPORTED_COMMERCIAL_ALGORITHMS.includes(algo)) {
    throw new Error(`COMMERCIAL_REGISTRY_ERROR: Unsupported algorithm '${algo}'.`);
  }
  if (!manifest.artifact_sha256 || String(manifest.artifact_sha256).length !== 64) {
    throw new Error('COMMERCIAL_REGISTRY_ERROR: Valid 64-char artifact_sha256 required.');
  }
  if (!manifest.feature_schema_sha256 || String(manifest.feature_schema_sha256).length !== 64) {
    throw new Error('COMMERCIAL_REGISTRY_ERROR: Valid 64-char feature_schema_sha256 required.');
  }
  return true;
}
