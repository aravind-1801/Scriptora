# SCRIPTORA — Phase 3 ML Dataset Engineering Documentation & Governance Mirror

**Phase 3 Closure Verdict:** **`PASS_WITH_LIMITATIONS`** *(Closed on Windows 11 Pro `AMD64`, Python `3.11.9` x64 `.venv`, `pip 26.3`, `pyarrow 26.0.1`, `jsonschema 4.26.0`)*  
**Transition Gate:** **Phase 4 — Baseline Model Development & Evaluation ONLY**

---

## Repository Separation Boundary (Critical)

This directory mirrors **only lightweight (`~213 KB`), non-restricted Phase 3 governance specifications, Draft 2020-12 JSON schemas, validation reports, package manifests, and Python verification scripts** from `scriptora_dataset/18_phase_3_engineering/`.

- **Strictly Excluded from Git (`/scriptora_dataset/` in `.gitignore`):**
  - All `19.26 GB` (`29,477` files) of local Phase 1, Phase 2, and `before_p3` raw/processed datasets, including `1.22 GB` of normalized JSONL records and derived `ds_33`/`ds_34` Parquet shards.
  - All `NON_COMMERCIAL_ONLY`, `RESEARCH_ONLY`, `RIGHTS_PENDING`, `EVALUATION_ONLY`, `PERMISSION_REQUIRED`, and `RESTRICTED` corpora.
  - Local secrets (`.env`, `.env.*`), Python virtual environments (`.venv/`, `venv/`), and bytecode/test caches (`__pycache__/`, `.pytest_cache/`).

---

## Mirrored Directory Contents (`49` Files Total)

### 1. [`reports/`](./reports/) — Authoritative Phase 3.2.1 Closure Reports (`9` files)
Mirrored verbatim from `scriptora_dataset/18_phase_3_engineering/17_documentation/`:
- `phase_3_complete_dataset_engineering_report.pdf` (`15` pages, `44,988` bytes) — Authoritative engineering, discrepancy, package, validation, and Appendix A inventory report.
- `phase3_final_signoff.md` — Final Section 13 gate acceptance matrix and commercial vs. research authorization boundaries.
- `phase3_2_1_runtime_acceptance.md` — Native Python `3.11.9` execution table (`HANDOFF_ACCEPTED_WITH_LIMITATIONS`; supersedes the earlier Phase 3.2 pre-Python `HANDOFF_BLOCKED` snapshot, `49.73 GB` free disk verified).
- `phase3_final_discrepancy_register.csv` — Complete resolution register (`DISC_01`–`DISC_16`, all `CORRECTED`).
- `phase3_final_reconciliation_log.md` — Execution changelog for Phase 3.2.1 hardening, schema v3.1.0 upgrade, and provenance closure.
- `phase3_feature_provenance_reconciliation.md` — Resolution of commercial feature summaries (`72` records -> `ds_33_screenplay_features` `CC-BY-4.0`; `62` aggregates -> `ds_31_screenplay_anatomy_aggregates` `CC-BY-NC-4.0`; `30` `ds_34` `MIT` Parquet shards verified).
- `phase3_moviesum_xml_recovery_report.md` — Verification of `1,800/1,800` `moviesum/train.jsonl` rows (`1,600,311` dialogues extracted, `0` mismatches) + `7/7` XML edge-case tests.
- `phase3_local_environment_setup.md` — Local Windows 11 Python `3.11.9` + isolated `.venv` configuration.
- `phase_3_execution_summary.md` — Final asset counts (`6,683` docs, `86,717` scenes, `138,890`/`139,323` char records, `393,129` dialogues) and package totals.

### 2. [`schemas/`](./schemas/) — Unified Draft 2020-12 JSON Schemas (`v3.1.0`, `8` files)
Mirrored verbatim from `scriptora_dataset/18_phase_3_engineering/01_unified_schemas/`:
- `common_metadata.schema.json` (shared 20-field envelope supporting `3.0.0`/`3.1.0` with Module 02–09 enums)
- Task schemas: `normalized_screenplay.schema.json`, `scene_record.schema.json`, `character_record.schema.json`, `dialogue_record.schema.json`, `action_transition_record.schema.json`, `annotation_record.schema.json`
- `schema_documentation.md` — Schema design rules (explicit `null`s, screenplay vs. subtitle separation, deterministic leakage control).

### 3. [`registries/`](./registries/) — Rights Matrix, Quality & Leakage Registries (`9` files)
Mirrored verbatim from `00_phase3_registry/`, `11_metadata_and_leakage/`, `12_annotation_framework/`, `13_quality_validation/`, and `14_training_packages/`:
- `phase3_source_eligibility_matrix.csv` — Master source-level legal commercial vs. pipeline training/eval rules (`ds_01`–`ds_43`, `src_01`–`src_06`).
- `phase3_prerequisite_audit.csv` — `19 / 19` Phase 1/2/pre-P3 input file checks.
- `phase3_pipeline_manifest.csv` — Cryptographic SHA-256 manifest covering all `124` live Phase 3 files (`1.22 GB`).
- `leakage_validation_report.csv` — Proof of `0` cross-split film/IMDb leaks across `4,783` canonical clusters (`3,852` train / `478` val / `453` test).
- `phase3_schema_and_quality_validation.csv` — Record counts, char bounds, and Draft 2020-12 `PASS` status for all `32` dataset JSONLs (`1,045,623` records) + fixture check.
- `phase3_annotation_stats.csv` — Breakdown of `HUMAN_VERIFIED_EXTERNAL`, `AUTOMATED_EXTRACTION`, `SYNTHETIC_FIXTURE`, and `UNANNOTATED` counts.
- `excluded_or_blocked_summary.csv` — Exact reasons `ds_04`, `ds_09`, `ds_35`, `src_03`, `before_p3`, and `ds_28`/`ds_29`/`ds_30` are excluded from training.
- `annotation_framework_spec.json` & `pilot_preservation_and_history.csv` — Dual-annotator protocol and `12/12` Phase 2 pilots preserved as `PENDING_HUMAN_EXPERT_REVIEW`.

### 4. [`package_manifests/`](./package_manifests/) — All 6 Training & Evaluation Package Manifests (`12` files)
Mirrored `manifest.json` + `README.md` pairs from `14_training_packages/` and `15_evaluation_packages/` (no `.jsonl` data or row-level `excluded_records.csv` copied):

| Package | Usage Boundary | Split Counts | Verified Source Breakdown |
|---|---|---|---|
| `screenplay_core_commercial` | `COMMERCIAL_TRAINING_PERMITTED` | `181T / 124V / 166Te` (**471**) | `ds_32_ordinary_screenplays` (466 across 3 Apache-2.0 episodes), `ds_27_screenplay_format_conventions` (5) |
| `narrative_pacing_and_production_commercial` | `COMMERCIAL_TRAINING_PERMITTED` | `276T / 206V / 261Te` (**743**) | `ds_32_ordinary_screenplays` (671), `ds_33_screenplay_features` (72 `CC-BY-4.0` Parquet summary metadata pointers) |
| `multilingual_and_academic_research` | `RESEARCH_ONLY` / `NON_COMMERCIAL_ONLY` | `43,575T / 1,972V / 7,247Te` (**52,794**) | `src_04_moviecoref` (23,163), `ds_12_cornell` (12,000), `pre_p3_src_01_script2shot` (7,298), `ds_03_tripod` (4,665), `ds_02_moviesum` (2,200), `ds_01_scriptbase` (1,276), `ds_26` (1,139), `ds_24` (408), `ds_05`/`ds_23`/`ds_25` (202 each), `src_05_movieparse` (39) |
| `formatting_and_parsing_eval` | `EVAL_ONLY` | `60Te / 102Eval` (**162**) | `ds_28` (72 `CC0`), `ds_01_scriptbase` (60), `ds_30` (16 `MIT`), `src_05_movieparse` (14) |
| `scene_and_shot_alignment_eval` | `EVAL_ONLY` | `2,046V / 498Te / 16Eval` (**2,560**) | `pre_p3_src_01_script2shot` (2,544), `ds_30` (16 `MIT`) |
| `character_and_narrative_eval` | `EVAL_ONLY` | `5,686Te / 2,903Eval` (**8,589**) | `src_04_moviecoref` (7,832), `ds_03_tripod` (511), `src_03_stage` (150), `ds_29` (96 `CC0`) |

### 5. [`handoff/`](./handoff/) — Fail-Closed Loader, Recovery & Verification Scripts (`10` files)
Mirrored verbatim from `16_fayzul_handoff/`, `13_quality_validation/validate_phase3_datasets.py`, and `12_annotation_framework/review_workflow.py` (excludes `__pycache__`):
- **Dependency Split Note:** `reproduce_phase3_pipeline.py` runs read-only verification against `scriptora_dataset/18_phase_3_engineering/` (`verify_leakage_and_schemas.py`, `validate_phase3_datasets.py`, `test_scriptora_loader_adversarial.py`, `test_moviesum_xml_recovery.py`). Full raw-to-normalized ETL regeneration uses the Node.js `v26.13.1` Stage A/B scripts.
- **Usage Caveat:** When running verification or `scriptora_loader.py`, execute against or pass `p3_root="scriptora_dataset/18_phase_3_engineering"` so `00_phase3_registry/`, `11_metadata_and_leakage/film_level_split_registry.csv`, `14_training_packages/`, and `15_evaluation_packages/` resolve locally.

---

## Key Authorized vs. Restricted Boundaries (Phase 4)
- **Authorized:** Controlled non-commercial baseline experiments (`multilingual_and_academic_research` with `allow_non_commercial=True`), commercial Parquet feature modeling (`ds_33` / `ds_34`), and read-only held-out evaluation (`15_evaluation_packages/`).
- **Not Authorized:** Commercial production screenplay model training (only `3` Apache-2.0 animated episodes / `138` shot excerpts exist commercially; `0` full commercial feature scripts) or claiming gold human evaluation (`12/12` pilots remain `PENDING_HUMAN_EXPERT_REVIEW`).
