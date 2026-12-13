# SCRIPTORA — Phase 5.6 Remaining Work

## 1. Genuine Blockers Requiring Manual Action / Licensed Data
1. **Modern Live-Action Feature Screenplay Licensing:** `0` cleared modern feature screenplays exist; licensing or commissioning original Fountain/FDX scripts is required before any commercial narrative ML training.
2. **Human Dual-Annotation Pilot Execution:** Run `scriptora_dataset/phase_5.5/annotation_pilot_package/` with two independent human annotators + adjudicator to measure real IAA (`kappa >= 0.80` structural / `>= 0.70` salience & beats).
3. **Optional Rights Verification (Tier D/E):** Only if needed later, obtain per-work copyright verification for `hf_zurichnlp_romansh_theater_plays`, post-1928 DraCor plays, or ShareAlike legal sign-off for `dracor_greek`/`dracor_rom`.

## 2. Features SCRIPTORA Can Productively Build Next Without New Screenplay Data
1. **Deterministic Export & Reporting Enhancements:** PDF/CSV production breakdown exports, lint-report exports, and scene-by-scene character/location matrices using existing deterministic outputs.
2. **Editor & Continuity UX Polish:** Inline lint jump-to-line navigation, cue-typo quick-fix suggestions, and deterministic beat-sheet/index-card manual tagging (user-authored, zero fabricated AI).
3. **Consented Bring-Your-Own-Key (BYOK) External LLM Mode:** Explicit user-initiated, consent-gated narrative feedback using the user's own configured API key, clearly labeled as external LLM output rather than local ML.
