# SCRIPTORA — Independent Commercial ML Pipeline Design (Phase 5.1)

**Status:** Architecture Design Only (Zero implementation or training executed in Phase 5.1)  
**Scope:** Clean-room commercial training, calibration, evaluation, and registry pipeline completely isolated from all `RESEARCH_ONLY` Phase 4 assets (`P0`, `P1`, `ds_33`, `ds_34`, and non-commercial / pending sources).

---

## 1. Architectural Principle: Dual-Track Clean-Room Isolation

1. **Zero Contamination Guarantee:** Commercial models may NEVER consume:
   - `ds_33_screenplay_features`, `ds_34_screenplay_features`, `ds_01_scriptbase`, `rohitsaxena_mensa`, or any `RESEARCH_ONLY` / `PENDING_PERMISSION` / `NON_COMMERCIAL_RESEARCH` source.
   - Phase 4 `P0` / `P1` trained models, preprocessors, Top-K feature indices, Platt calibrators, or feature tables computed over research corpora.
   - `2_COMMERCIAL_EVALUATION_ONLY` datasets (`ds_28`, `ds_29`, `ds_30`) inside training folds or hyperparameter search.
2. **Transfer of Concepts Only, Never Weights or Rows:** Only general architectural insights from Phase 4.5 (e.g., compact pruned feature sets, low-dimensional lexical/structural representations, probability calibration necessity, document-grouped `split:movie_id` anti-leakage hygiene) transfer as **clean-room specifications**, re-implemented from scratch on eligible commercial data.

---

## 2. End-to-End 16-Stage Commercial ML Pipeline

```mermaid
flowchart TD
    S1["1. Source Acquisition & Intake"] --> S2["2. Fail-Closed Commercial Eligibility Gate"]
    S2 -->|Denied / Unverified / Pending| Q["Quarantine (Research-Only / Blocked)"]
    S2 -->|1_COMMERCIAL_TRAINING_ELIGIBLE| S3["3. Raw Lineage & Checksum Ledger"]
    S3 --> S4["4. Schema, Encoding & Structural Validation"]
    S4 --> S5["5. Clean-Room Screenplay Normalization (Canonical JSON / Fountain)"]
    S5 --> S6["6. Dual-Track Annotation & Label QA"]
    S6 --> S7["7. Document-Grouped Split Assignment (split:script_id)"]
    S7 --> S8["8. Anti-Leakage & Contamination Gate"]
    S2 -->|2_COMMERCIAL_EVALUATION_ONLY| S7E["7b. Held-Out Commercial Eval Partition"]
    S7E --> S8
    S8 --> S9["9. Clean-Room Feature Extraction (Train-Fit Preprocessing)"]
    S9 --> S10["10. Compact Commercial Model Training"]
    S10 --> S11["11. Held-Out Validation & Eval Benchmark"]
    S11 --> S12["12. Post-Hoc Probability Calibration (Val-Only)"]
    S12 --> S13["13. Explainability, Error & Subgroup Checks"]
    S13 --> S14["14. Commercial Model Registry & Manifest Signing"]
    S14 --> S15["15. Production Deployment Readiness Gate"]
    S15 --> S16["16. Runtime Monitoring, Drift & Versioning"]
```

---

## 3. Stage-by-Stage Specification

| Stage | Objective | Fail-Closed Guardrail / Contract |
| :--- | :--- | :--- |
| **1. Source Acquisition & Intake** | Acquire commercially defensible corpora: public-domain/CC0/MIT/Apache-2.0 scripts, synthetic generators, licensed indie partnerships, or explicitly opted-in creator scripts. | Every dataset requires an immutable provenance packet (URL, commit/snapshot timestamp, license text, opt-in/license grant proof) BEFORE ingestion scripts touch disk. |
| **2. Commercial Eligibility Gate** | Enforce `commercial_dataset_eligibility_matrix.csv` policy programmatically. | Default `DENY`. Only tier `1_COMMERCIAL_TRAINING_ELIGIBLE` enters training; `2_COMMERCIAL_EVALUATION_ONLY` enters held-out evaluation ONLY. Any `3_*`–`7_*` classification raises a fatal exception (mirroring Phase 4.3 `EligibilityGuard`). |
| **3. Lineage & Checksum Ledger** | Assign deterministic `dataset_id`, `snapshot_sha256`, and row-level `source_id` / `script_id`. | Append-only JSON manifest (`commercial_lineage_manifest.json`); unhashed raw shards are rejected by downstream loaders. |
| **4. Structural & Quality Validation** | Detect truncated files, OCR noise, non-script HTML, duplicate works (title + MinHash/SHA-256), and corrupt encodings. | Quarantine low-parseability documents (e.g., `< 50%` valid Fountain/block structure) rather than silently training on noisy scraps. |
| **5. Canonical Normalization** | Parse raw scripts into SCRIPTORA's canonical block/scene IR (`scene_heading`, `action`, `character`, `parenthetical`, `dialogue`, `transition`, `note`). | Uses deterministic P2 Fountain/FDX normalization rules (`ds_27` `CC0` compliant) with zero dependency on research feature tables. |
| **6. Annotation & Label QA** | Produce human-verified ground truth (e.g., scene salience, act/beat boundaries, breakdown tags, pacing/continuity tags) with dual-annotator adjudication (`kappa >= 0.70`). | Separate commercial synthetic/silver annotations strictly from gold human-annotated evaluation partitions; record `annotation_tier` (`gold` vs `silver`). |
| **7. Document-Grouped Splitting** | Partition exclusively by composite document identity (`split:script_id`) stratified by format/genre/era. | Zero scene-level or sequence-level splitting; all scenes from the same screenplay stay strictly inside `train`, `val`, or `test`. Exact duplicate / franchise remake clustering enforced prior to split assignment. |
| **8. Anti-Leakage & Contamination Gate** | Automated audit before feature extraction or training begins. | Verifies: (a) `0` overlap across `train`/`val`/`test` `script_id` hashes, (b) `0` row provenance from `RESEARCH_ONLY`/`EVAL_ONLY` sources in train/val (remediation for Phase 4.3 `narrative_pacing_and_production_commercial` lesson where `72/743` rows leaked from `ds_33`), (c) no target-derived columns. |
| **9. Clean-Room Feature Extraction** | Compute deterministic, domain-grounded features from canonical IR (scene position ratios, character turn distributions, lexical diversity, dialogue/action ratios, cue markers). | **Train-only fit** for any scalers, imputers, TF-IDF vocabularies, or quantile transformers; serialized alongside model weights. Never import Phase 4 `ds_33`/`ds_34` parquet columns. |
| **10. Compact Model Training** | Train low-footprint interpretable/tabular models first (regularized Logistic/Ridge, pruned small-depth `HistGradientBoosting` / LightGBM `Top-100..150` features) before considering heavier NLP. | Enforces memory cap (`< 150 MB` peak inference target for Render `512 MB` budget) and explicit seed/hyperparameter manifests. |
| **11. Held-Out Validation & Evaluation** | Validate hyperparameters on `val` ONLY; evaluate frozen final candidates **once** on held-out `test` + `2_COMMERCIAL_EVALUATION_ONLY` (`ds_28`, `ds_29`, `ds_30`). | Test partition remains locked until selection and thresholds are frozen. Primary imbalanced metrics: `PR-AUC` (`average_precision`), `ROC-AUC`, `Macro-F1`, `ECE`, and per-script median metrics (`macro_by_script`). |
| **12. Probability Calibration** | Fit post-hoc Platt sigmoid or temperature scaling strictly on `val` predictions (never `train`, never `test`). | Required before exposing any `[0, 1]` score or UI badge (`Low / Medium / High`), mitigating the `14.19% -> 33.25%` silver-to-gold prior shift observed in Phase 4.5. |
| **13. Explainability & Robustness Checks** | Compute permutation importance, correlation redundancy (`|r| >= 0.90` pruning check), length/format slice parity, and latency/artifact size benchmarks. | Reject models dominated by spurious artifacts (e.g., script length alone) or violating `< 50 ms` warm per-script inference budget. |
| **14. Commercial Model Registry** | Register immutable bundle: weights (`JSON`/`ONNX`), preprocessor, calibrator, feature schema hash, training manifest, and commercial license certificate. | Stored under a dedicated `commercial_registry/` namespace (`eligibility: COMMERCIAL_PRODUCTION_APPROVED`), physically separated from `phase_4.3`–`phase_4.5` directories. |
| **15. Deployment Readiness Gate** | Pre-release CI gate running `EligibilityGuard`, schema compatibility checks, determinism checks, `ds_28`/`ds_30` formatting smoke suites, and RAM footprint verification. | Blocks startup or artifact promotion if any hash fails, eligibility header != `COMMERCIAL_PRODUCTION_APPROVED`, or artifact exceeds production size budget. |
| **16. Runtime Monitoring & Versioning** | Track client-safe anonymized aggregate telemetry (opt-in only; respect E2EE/local mode): latency, parse coverage, confidence distributions, drift alerts. | Major/minor/patch semver (`model_version` returned in every API response) allowing instant rollback and deterministic offline vs cloud parity. |
