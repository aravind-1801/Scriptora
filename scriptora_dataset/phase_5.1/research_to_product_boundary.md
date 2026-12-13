# SCRIPTORA — Research-to-Product Boundary & Clean-Room Protocol (Phase 5.1)

**Purpose:** Define an auditable, zero-ambiguity boundary between SCRIPTORA's completed **Phase 4 Research Assets (`RESEARCH_ONLY`)** and future **Phase 5.2+ Commercial Production ML Assets (`COMMERCIAL_PRODUCTION_APPROVED`)**.

---

## 1. Strict Prohibition Ledger (Non-Negotiable Do-Not-Touch List)

The following assets from Phases 3 and 4 remain strictly **`RESEARCH_ONLY — NOT CLEARED FOR COMMERCIAL USE`** and must NEVER enter `backend/`, `frontend/`, commercial Docker images, Render deployments, or commercial training folders:

| Asset Category | Specific Artifacts / Sources | Restriction Reason |
| :--- | :--- | :--- |
| **Trained Phase 4.3 Models** | `P0_RESEARCH_DS34_SALIENCE` (`ds_34`), `P1_RESEARCH_DS33_SALIENCE` (`ds_33`), Dummy, LogReg, HistGradientBoosting `.joblib`/`.pkl` binaries & scalers/imputers | Trained on `rohitsaxena/MENSA` (`CC-BY-NC-4.0`) + `ScriptBase` (`PENDING_PERMISSION` / no written commercial grant) + `MovieSum` (`PENDING_PERMISSION` / copyright uncertainty). |
| **Phase 4.5 Experimental & Calibration Artifacts** | `Top-100` & `Top-150` pruned HGB models, Platt calibrator fits, ablation models `A1`–`A5`, `ds_33`/`ds_34` correlation clusters & SHAP/permutation pickles | Derived directly from restricted `ds_33`/`ds_34` splits and `P0`/`P1` baseline probabilities. |
| **Research Feature Datasets** | `ds_33_screenplay_features`, `ds_34_screenplay_features`, `ds_01_scriptbase`, `ds_03_tripod`, `src_03_stage`, `src_04_moviecoref`, `narrative_pacing_and_production_commercial` (contaminated `72/743` `ds_33` rows) | Missing commercial training clearance or confirmed `NC` / `PENDING_PERMISSION` / research-only terms. |
| **Commercial Eval-Only Sets** | `ds_28_fountain_parser_validation` (`CC0`), `ds_29_screenplay_revision_evaluation` (`CC0`), `ds_30_screenplay_parser_validation` (`MIT`) | Cleared ONLY for held-out evaluation benchmarks (`2_COMMERCIAL_EVALUATION_ONLY`), strictly forbidden in commercial model training or feature tuning. |

---

## 2. Permitted Knowledge Transfer Matrix (Concepts vs. Artifacts)

| Phase 4 Research Insight | **Permitted Transfer (Conceptual Architecture Only)** | **Prohibited Transfer (Artifact / Data Reuse)** |
| :--- | :--- | :--- |
| **Phase 4.4 P2 Benchmark (`95.06%` exact seq match, `0.964286` micro-F1)** | Re-implement deterministic Fountain 1.1 & FDX XML rule parser + `9` `LINT_*` checks in pure Node/JS ESM (`ds_27` `CC0` spec), resolving the `4` documented spec precedence edge cases. | Do NOT hardcode or train ML rules against `ds_28`/`ds_29`/`ds_30` test items. |
| **Phase 4.5 Position Dominance (`base::scene_index_norm`, perm AP `+0.035927`)** | Always include clean normalized screenplay position & structural act-ratio features when engineering a fresh commercial salience/pacing feature extractor. | Do NOT copy `ds_33`/`ds_34` feature matrices, column scalers, or weight coefficients. |
| **Phase 4.5 Feature Concentration (`Top-150` matched/beat `712` at `2x` speed; `A1` `45`-feat LogReg `0.608078` >= `712`-feat LogReg `0.606884`)** | Design commercial models around compact, non-redundant `~45–150` features (`|r| < 0.90` pruning) yielding `< 400 KB` runtime artifacts suitable for Render `512 MB` free tier. | Do NOT import the `Top-100`/`Top-150` column allowlists or trained tree splits fitted on `ds_33`/`ds_34`. |
| **Phase 4.5 Platt Calibration (`72–79%` ECE reduction; `14.19% -> 33.25%` silver-to-gold prior shift)** | Require held-out validation-only probability calibration + explicit base-rate calibration before displaying numeric `[0, 1]` probabilities or UI badges. | Do NOT reuse the Platt slope/intercept coefficients calibrated on `P0`/`P1` validation splits. |
| **Phase 4.5 Feature Group Signal (`A4` affective/narrative `+0.0020` over RST; surprisal `A5` null/negative)** | Prioritize structural, lexical diversity (`unique_trigrams`, `token_count`), dialogue balance, and emotion cues over expensive transformer/LM surprisal features in v1 commercial builds. | Do NOT ship `ds_33` RST parse outputs or restricted NRC/SentiArt lexicons without commercial license verification. |
| **Phase 4.2–4.4 `split:movie_id` Hygiene & Contamination Audit** | Enforce deterministic document-grouped `split:script_id` splits, train-only preprocessing fit, single-access locked test splits, and pre-training `EligibilityGuard`. | Do NOT read `eval_only` packages or reuse `phase_4.2` split assignments over research scripts. |

---

## 3. Clean-Room Engineering & Commercial Compliance Protocol

1. **Physical Workspace Separation:**
   - Research assets remain frozen in `scriptora_dataset/phase_4.1/` through `scriptora_dataset/phase_4.5/`.
   - Commercial dataset curation, training scripts, and signed commercial registry live strictly under a new `commercial_ml/` namespace (in Phase 5.2+) with an automated CI check ensuring zero imports or path references to `phase_4.3`, `phase_4.4`, `phase_4.5`, `ds_33`, or `ds_34`.
2. **Permissive Commercial Corpus Sourcing Categories (Replacement for MENSA / ScriptBase / MovieSum):**
   - **Public Domain Screenplays & Stage Plays:** Pre-1930 public-domain works or verified US public-domain copyright renewals (independently verified per title, NOT wholesale unverified web scrapes).
   - **Permissively Licensed Script Repositories (`CC0`, `MIT`, `Apache-2.0`, `CC-BY-4.0`):** Creator-published open scripts (extending `ds_27`/`ds_32` methodology) with machine-readable SPDX metadata.
   - **Opt-In Indie / Creator Partnerships:** Direct written commercial ML training grants from screenwriters / film collectives (with clear PII/watermark stripping and royalty/credit terms).
   - **Clean-Room Synthetic & Perturbation Benchmarks:** Rule-generated formatting errors (`ds_27`), synthetic continuity contradictions, and structured beat templates for deterministic calibration and parser stress-testing.
3. **Fail-Closed Runtime & CI Guard (`COMMERCIAL_ELIGIBILITY_GUARD`):**
   - Every production artifact loaded by `backend/app/server.js` must carry a cryptographically verified `manifest.json` containing `eligibility: "COMMERCIAL_PRODUCTION_APPROVED"`, non-empty `commercial_sources`, `sha256`, and `training_pipeline_version`. Missing or mismatched manifests cause fail-closed refusal to load Tier 2 ML, preserving deterministic Tier 1 functionality cleanly.
