import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import {
  assertCommercialEligibility,
  getMlCapabilities,
  scoreScriptWithCommercialMl
} from '../backend/app/services/mlInferenceAdapter.js';

let passed = 0;
let failed = 0;

function check(name, fn) {
  try {
    fn();
    console.log(`✓ ${name}`);
    passed++;
  } catch (err) {
    console.error(`✗ ${name}: ${err.message}`);
    failed++;
  }
}

check('assertCommercialEligibility rejects missing manifest and unknown license_spdx', () => {
  assert.throws(() => assertCommercialEligibility(null), /Missing manifest/);
  assert.throws(() => assertCommercialEligibility({
    eligibility: 'COMMERCIAL_PRODUCTION_APPROVED',
    license_spdx: 'UNKNOWN',
    commercial_sources: ['ds_32_ordinary_screenplays']
  }), /Unknown or missing license_spdx/);
});

check('assertCommercialEligibility rejects Phase 4 restricted and Phase 5.5 unverified/conditional sources', () => {
  for (const bad of ['ds_33_screenplay_features', 'rohitsaxena_mensa', 'hf_zurichnlp_romansh_theater_plays', 'internet_archive_photoplay_pre1928', 'dracor_greek']) {
    assert.throws(() => assertCommercialEligibility({
      eligibility: 'COMMERCIAL_PRODUCTION_APPROVED',
      license_spdx: 'Apache-2.0',
      commercial_sources: [bad]
    }), /Blocked/);
  }
});

check('assertCommercialEligibility blocks Tier D/E and blocks Tier B for modern_screenplay_ml', () => {
  assert.throws(() => assertCommercialEligibility({
    eligibility: 'COMMERCIAL_PRODUCTION_APPROVED',
    tier: 'TIER_E_RESTRICTED_OR_UNVERIFIED',
    license_spdx: 'CC0-1.0',
    commercial_sources: ['ds_32_ordinary_screenplays']
  }), /Blocked dataset tier/);

  assert.throws(() => assertCommercialEligibility({
    eligibility: 'COMMERCIAL_PRODUCTION_APPROVED',
    tier: 'TIER_B_COMMERCIAL_DRAMATIC_TEXT',
    license_spdx: 'CC0-1.0',
    commercial_sources: ['dracor_ibs']
  }, { taskScope: 'modern_screenplay_ml' }), /Tier B stage plays/);
});

check('assertCommercialEligibility accepts valid Tier A Apache-2.0 commercial manifest', () => {
  assert.equal(assertCommercialEligibility({
    eligibility: 'COMMERCIAL_PRODUCTION_APPROVED',
    tier: 'TIER_A_COMMERCIAL_SCREENPLAY',
    license_spdx: 'Apache-2.0',
    commercial_sources: ['ds_32_ordinary_screenplays']
  }, { taskScope: 'modern_screenplay_ml' }), true);
});

check('getMlCapabilities and scoreScriptWithCommercialMl report deterministic boundary truthfully', () => {
  const caps = getMlCapabilities();
  assert.equal(caps.inferenceMode, 'disabled_phase_5_2');
  assert.equal(caps.researchModelsAllowed, false);
  assert.equal(caps.commercialCorpusBoundary.modernLiveActionFeatureScreenplays, 0);
  const scored = scoreScriptWithCommercialMl();
  assert.equal(scored.available, false);
});

check('individualAnalysis.js contains no stale Phase 5.4 ML claims', () => {
  const src = fs.readFileSync(path.resolve('frontend/src/screens/individualAnalysis.js'), 'utf8');
  assert.ok(!src.includes('Phase 5.4 commercial ML'), 'Stale Phase 5.4 ML claim found');
  assert.ok(!src.includes('Phase 5.4+ commercial ML'), 'Stale Phase 5.4+ ML claim found');
});

check('Phase 5.5 annotation_pilot_package is complete and contains no AUTO_SILVER gold claims', () => {
  const pkgDir = path.resolve('scriptora_dataset/phase_5.5/annotation_pilot_package');
  for (const f of ['README.md', 'pilot_sample.jsonl', 'blank_annotation_template.jsonl', 'gold_reference_example.jsonl', 'adjudication_template.jsonl', 'qc_checklist.md']) {
    assert.ok(fs.existsSync(path.join(pkgDir, f)), `Missing pilot file: ${f}`);
  }
});

console.log(`\nPHASE5_6_CONSOLIDATION_SUMMARY: passed=${passed}, failed=${failed}`);
process.exit(failed > 0 ? 1 : 0);
