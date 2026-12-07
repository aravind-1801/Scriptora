# SCRIPTORA Phase 3 — Final Closed Dataset Engineering Summary (v3.1.0)

**Generated:** 2026-12-07T02:26:02.483Z  
**Workspace:** `C:\Users\DELL\Desktop\SCRIPTORA\scriptora_dataset\18_phase_3_engineering\`

- **Prerequisites:** `19 / 19` verified on disk.
- **Schema & Quality Validation:** `32 / 32` JSONLs **PASS** natively via Python `jsonschema==4.26.0` (`Draft202012Validator` v3.1.0), `0` parse errors, `0` duplicate `record_id`s, `0` unknown `source_id`s.
- **Asset Breakdown (Strictly Separated):**
  - `normalized_screenplays.jsonl`: `6,683` document records (`6,545` feature/research script docs + `138` shot-level excerpts across `3` Apache-2.0 episodes).
  - `scene_records.jsonl`: `86,717` scenes/shots.
  - `02_normalized_screenplays/character_records.jsonl`: `138,890` character entities (`138,349` unique `character_id`s).
  - `04_character_intelligence/character_records.jsonl`: `139,323` entities + `433` STAGE timelines (`138,782` unique `character_id`s); `character_mentions.jsonl`: `25,959`; `character_relationships.jsonl`: `433` STAGE role profiles.
  - `dialogue_records.jsonl`: `393,129` turns (+ `1,600,311` train dialogues verified via `stream_full_moviesum_xml.py`).
  - `ds_33_screenplay_features` / `ds_34_screenplay_features_linguistic` Parquet: `117,503` train / `8,052` validation / `8,156` test = `133,711` numerical feature rows per shard (tracked via `72` metadata summaries under `ds_33`, NOT screenplay documents).
- **Packages:** Commercial `1,214` (`471 + 743`), Non-Commercial Research `52,794`, Held-Out Evaluation `formatting=162, scene_shot=2,560, char_narr=8,589`.
- **Closure Gate:** Phase 3 is **CLOSED & READY FOR PHASE 4 (Controlled Baseline Model Development & Evaluation Only)**.
