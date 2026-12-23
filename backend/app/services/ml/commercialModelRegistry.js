/**
 * SCRIPTORA Phase 8 — Fail-Closed Commercial ML Registry.
 *
 * Supports future commercially approved XGBoost, LightGBM, CatBoost, linear,
 * and tree models ONLY when `assertCommercialEligibility()` passes.
 * ZERO OG_ML research models are loaded or permitted here.
 */
import { assertCommercialEligibility } from '../mlInferenceAdapter.js';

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

export function getCommercialRegistryState() {
  return {
    registry_version: '1.0.0',
    supported_algorithms: SUPPORTED_COMMERCIAL_ALGORITHMS,
    approved_models: [],
    status: 'infrastructure_ready_no_models_trained',
    note: 'No commercially cleared modern screenplay training corpus is currently approved. OG_ML research models (50 versions) remain physically isolated.',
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
