# SCRIPTORA Phase 3.2.1 — Commercial Feature Provenance Reconciliation

## 1. Issue Investigated
Phase 3.1/3.2 manifests reported `72` `parquet_feature_group_summary` records inside `narrative_pacing_and_production_commercial/` with `source_id = ds_31_screenplay_features`, conflicting with `phase3_source_eligibility_matrix.csv` where `ds_31_screenplay_anatomy_aggregates` is `CC-BY-NC-4.0` (`NON_COMMERCIAL_ONLY`).

## 2. Independent File & Parquet Evidence (`pyarrow==26.0.1`)
1. **`09_annotations_and_labels/screenplay_features/` -> `ds_33_screenplay_features`:**
   - Registered as `MENSA Screenplay Scene Salience Features` (`Ishaank18/screenplay-features`, **`CC-BY-4.0`**, `COMMERCIAL_TRAINING_PERMITTED`).
   - Verified via `pyarrow.parquet`: `32` Parquet files per split (`96` total files), `metadata.json` covering `24` groups, **`117,503` train / `8,052` validation / `8,156` test = `133,711` derived numerical/linguistic feature rows per shard** (sample columns: `movie_id, scene_index, ttr, flesch_reading_ease, ...`).
2. **`09_annotations_and_labels/screenplay_features_linguistic/` -> `ds_34_screenplay_features_linguistic`:**
   - Registered as `Screenplay Linguistic Features` (`Ishaank18/screenplay-features-linguistic`, **`MIT`**, `COMMERCIAL_TRAINING_PERMITTED`).
   - Verified via `pyarrow.parquet`: `10` Parquet files per split (`30` total files), identical `117,503 / 8,052 / 8,156` row counts (columns: `movie_id, scene_index, label, gc_dialogue_count, ...`).
3. **`09_annotations_and_labels/screenplay_anatomy_aggregates/` -> `ds_31_screenplay_anatomy_aggregates`:**
   - Registered as `Inkwell Screenplay Anatomy Aggregates` (**`CC-BY-NC-4.0`**, `NON_COMMERCIAL_ONLY`); Stage B previously mislabeled its `62` rows `ds_22_screenplay_anatomy_aggregates`.

## 3. Resolution Outcome (**Case A — Verified Commercial Provenance Preserved Under Corrected IDs**)
- Updated all `72` feature metadata summaries in `06_narrative_and_pacing/pacing_feature_records.jsonl` and `14_training_packages/commercial_training_eligible/narrative_pacing_and_production_commercial/` from `ds_31_screenplay_features` to **`ds_33_screenplay_features`** (`CC-BY-4.0`).
- Updated all `62` aggregate rows in `pacing_feature_records.jsonl` from wrong `ds_22_screenplay_anatomy_aggregates` to **`ds_31_screenplay_anatomy_aggregates`** (`CC-BY-NC-4.0`, excluded from commercial packages).
- Commercial package total remains `1,214` records (`471 + 743`), with `100%` traceable registered IDs. Derived Parquet feature rows remain strictly separate from complete screenplay documents.
