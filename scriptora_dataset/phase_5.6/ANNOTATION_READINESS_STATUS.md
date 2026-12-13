# SCRIPTORA — Annotation Readiness Status

## 1. Existing Pilot Package Status
- **Location:** `scriptora_dataset/phase_5.5/annotation_pilot_package/`
- **Files Verified Present:** `README.md`, `pilot_sample.jsonl` (`5` cleared Tier A/C records), `blank_annotation_template.jsonl`, `gold_reference_example.jsonl` (1 unambiguous synthetic reference), `adjudication_template.jsonl`, `qc_checklist.md`.
- **Guidelines:** `scriptora_dataset/phase_5.5/annotation_guidelines.md` defines 9 tasks (`SCENE_BOUNDARY`, `SCENE_HEADING`, `SCENE_TYPE`, `CHARACTER_CUE`, `DIALOGUE_ATTRIBUTION`, `LINE_ELEMENT_TYPE`, `SCENE_SALIENCE`, `CHARACTER_PRESENCE`, `STRUCTURAL_BEAT`), label schemas, edge cases, uncertainty (`AMBIGUOUS_EXCLUDE`), and dual-annotation + adjudication rules.

## 2. Missing Human Review & IAA Status
- **Independent Second-Annotator Data:** **Not yet collected** (`0` completed dual-annotated human batches).
- **Inter-Annotator Agreement (IAA):** **Not computed** (pilot is incomplete; no fabricated kappa scores).
- **Gold-Label Readiness:** Workflow, schemas, QC checklist, and `AUTO_SILVER`-rejection guard are ready (`tests/test-phase5-5-qualification.mjs` verifies `AUTO_SILVER` cannot be promoted to `GOLD_HUMAN_ADJUDICATED`), but **0 production gold labels** exist until human annotators execute the pilot.
