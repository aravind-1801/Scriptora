/**
 * SCRIPTORA — Commercial ML Inference Adapter (Fail-Closed Boundary)
 *
 * Enforces Phase 5.1–5.6 commercial eligibility, Tier A–E boundaries, and
 * Phase 4 research-only isolation. Zero narrative ML models are loaded or invoked.
 */

const BLOCKED_UPSTREAM_SOURCES = new Set([
  // Phase 4 research-only / restricted sources
  'rohitsaxena_mensa',
  'ds_01_scriptbase',
  'ds_33_screenplay_features',
  'ds_34_screenplay_features',
  'ds_03_tripod',
  'src_03_stage',
  'src_04_moviecoref',
  'src_05_movieparse',
  // Phase 5.5 downgraded / conditional / excluded sources
  'hf_zurichnlp_romansh_theater_plays',
  'internet_archive_photoplay_pre1928',
  'dracor_greek',
  'dracor_rom',
  'dracor_fre',
  'dracor_shake',
  'dracor_eng',
  'dracor_am',
  'maxkissero/screenplays_test_01',
  'ismaelmousa/movies',
  'big fish.fountain'
]);

const BLOCKED_TIERS = new Set([
  'TIER_D_CONDITIONAL',
  'TIER_E_RESTRICTED_OR_UNVERIFIED',
  'OUTSIDE_TIER_ABC_NON_DRAMATIC_PD'
]);

export function assertCommercialEligibility(manifest, options = {}) {
  if (!manifest || typeof manifest !== 'object') {
    throw new Error('COMMERCIAL_ELIGIBILITY_ERROR: Missing manifest.');
  }
  if (manifest.eligibility !== 'COMMERCIAL_PRODUCTION_APPROVED') {
    throw new Error(`COMMERCIAL_ELIGIBILITY_ERROR: Rejected artifact eligibility=${manifest.eligibility}`);
  }
  if (manifest.tier && BLOCKED_TIERS.has(String(manifest.tier))) {
    throw new Error(`COMMERCIAL_ELIGIBILITY_ERROR: Blocked dataset tier '${manifest.tier}'.`);
  }
  if (options.taskScope === 'modern_screenplay_ml' && manifest.tier === 'TIER_B_COMMERCIAL_DRAMATIC_TEXT') {
    throw new Error('COMMERCIAL_ELIGIBILITY_ERROR: Tier B stage plays are not permitted for modern screenplay ML training.');
  }
  if (manifest.license_spdx !== undefined && (!manifest.license_spdx || String(manifest.license_spdx).toUpperCase() === 'UNKNOWN')) {
    throw new Error('COMMERCIAL_ELIGIBILITY_ERROR: Unknown or missing license_spdx.');
  }
  const sources = Array.isArray(manifest.commercial_sources) ? manifest.commercial_sources : [];
  if (sources.length === 0) {
    throw new Error('COMMERCIAL_ELIGIBILITY_ERROR: No commercial source lineage declared.');
  }
  for (const s of sources) {
    if (BLOCKED_UPSTREAM_SOURCES.has(String(s || '').toLowerCase())) {
      throw new Error(`COMMERCIAL_ELIGIBILITY_ERROR: Blocked research-only or unverified upstream source '${s}'.`);
    }
  }
  return true;
}

export function getMlCapabilities() {
  return {
    inferenceMode: 'disabled_phase_5_2',
    commercialModelsLoaded: [],
    researchModelsAllowed: false,
    status: 'not_configured',
    commercialCorpusBoundary: {
      tierAScreenplays: 138,
      tierBDramaticTexts: 449,
      tierCParserFixtures: 112,
      modernLiveActionFeatureScreenplays: 0,
      humanGoldNarrativeAnnotations: 0
    },
    note: 'Executes deterministic JavaScript screenplay intelligence only. Zero narrative ML models deployed; P0/P1 research models remain strictly isolated.'
  };
}

export function scoreScriptWithCommercialMl() {
  return {
    available: false,
    reason: 'No commercial ML model deployed (deterministic mode; 0 cleared modern feature screenplays).'
  };
}
