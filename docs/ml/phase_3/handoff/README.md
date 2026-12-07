# SCRIPTORA Phase 3.2.1 Local ML Runtime & Dataset Developer Guide

*(Legacy path `16_fayzul_handoff/` preserved so all downstream scripts and manifests remain backward-compatible; SCRIPTORA is privately owned and executed locally by the project owner on Windows 11.)*

## 1. Local Windows Python Environment Setup
1. **Verified Python Runtime (`>= 3.10`):**
   Official Python `3.11.9` x64 (`%LOCALAPPDATA%\Programs\Python\Python311\python.exe`).
2. **Isolated Virtual Environment Creation & Activation (PowerShell):**
   ```powershell
   & "$env:LOCALAPPDATA\Programs\Python\Python311\python.exe" -m venv "C:\Users\DELL\Desktop\SCRIPTORA\.venv"
   & "C:\Users\DELL\Desktop\SCRIPTORA\.venv\Scripts\Activate.ps1"
   python --version
   pip install -r "C:\Users\DELL\Desktop\SCRIPTORA\scriptora_dataset\18_phase_3_engineering\16_fayzul_handoff\requirements.txt"
   ```
3. **Dataset Root Configuration:**
   - Primary Dataset Root: `C:\Users\DELL\Desktop\SCRIPTORA\scriptora_dataset`
   - Phase 3 Engineering Root: `C:\Users\DELL\Desktop\SCRIPTORA\scriptora_dataset\18_phase_3_engineering`

## 2. Release Integrity Verification vs. ETL Reproduction (Important Distinction)
1. **Release Integrity & Leakage Checks (`verify_leakage_and_schemas.py`):**
   Checks `4,783` canonical clusters for split leakage, validates commercial/NC/eval records against `00_phase3_registry/phase3_source_eligibility_matrix.csv` and Draft 2020-12 schemas (`jsonschema`), and rejects held-out `ds_28`/`ds_29`/`ds_30` inside commercial splits.
2. **32-JSONL Validation (`13_quality_validation/validate_phase3_datasets.py`):**
   Verifies every JSONL file in Phase 3 against `phase3_schema_and_quality_validation.csv` record counts and required envelope fields.
3. **Read-Only Verification Entrypoint (`reproduce_phase3_pipeline.py`):**
   Runs `verify_leakage_and_schemas.py`, `validate_phase3_datasets.py`, and `test_scriptora_loader_adversarial.py` in **read-only** mode. It does **NOT** regenerate JSONLs from Phase 1/2/`before_p3` raw data.
4. **Full Raw-to-Normalized ETL Regeneration:**
   Implemented in Node.js `v26.13.1` (`phase3_stage_a_schemas_norm.mjs`, `phase3_stage_b_modules_and_handoff.mjs`, `phase3_1_stage_c_reconcile.mjs`) — preserve original raw corpora read-only when regenerating into staging.

## 3. Fail-Closed Package Loading Examples
```python
from pathlib import Path
from scriptora_loader import iter_package, iter_evaluation_package

p3 = Path(r"C:\Users\DELL\Desktop\SCRIPTORA\scriptora_dataset\18_phase_3_engineering")

# Commercial-safe training track ONLY (ds_32 3-episode shots, ds_27 rules, ds_33 metadata):
for row in iter_package(p3 / "14_training_packages/commercial_training_eligible/screenplay_core_commercial", split="train"):
    pass

# Non-commercial academic research track (MovieSum, ScriptBase, MovieCoref, TRIPOD, Cornell, Kalamkar HI/MR, Script2Shot):
# Default allow_non_commercial=False raises RightsViolationError. Still blocks RIGHTS_PENDING, UNKNOWN, held-out & REFERENCE_ONLY!
for row in iter_package(p3 / "14_training_packages/non_commercial_research_training/multilingual_and_academic_research", split="train", allow_non_commercial=True):
    pass

# Held-out evaluation suites (read-only evaluation metrics ONLY):
for row in iter_evaluation_package(p3 / "15_evaluation_packages/formatting_and_parsing_eval", split="eval_only"):
    pass
```

## 4. Strict Data & Legal Boundaries
- **Commercial Production Screenplay Training Limitation:** `commercial_training_eligible/` contains `1,214` records (`471` screenplay/formatting records derived from **3 episodes / 138 shot-level excerpts** of `ds_32_ordinary_screenplays` Apache-2.0 + `ds_27` rules; `743` pacing/production records + `72` `ds_33_screenplay_features` Parquet summary pointers referencing `117,503` derived train feature rows). Zero full feature-length commercial screenplays exist yet.
- **Strictly Prohibited from Training:** `ds_04_kaggle_movies_scripts` (`RIGHTS_PENDING`), `src_03_stage` (`RIGHTS_PENDING`), `ds_35_screenplay_emotions` (`UNKNOWN`), `ds_09_ldcil` (`PERMISSION_REQUIRED`, unacquired), `15_evaluation_packages/` (`ds_28`, `ds_29`, `ds_30`), `14` repaired SRT subtitles (`9` English + `5` Portuguese), and `REFERENCE_ONLY` templates.

## 5. Validation Commands & Troubleshooting
```powershell
& "C:\Users\DELL\Desktop\SCRIPTORA\.venv\Scripts\python.exe" "16_fayzul_handoff\reproduce_phase3_pipeline.py"
& "C:\Users\DELL\Desktop\SCRIPTORA\.venv\Scripts\python.exe" -m unittest "16_fayzul_handoff\test_scriptora_loader_adversarial.py" -v
```
- **Windows Store Alias Conflict:** Invoke `.venv\Scripts\python.exe` explicitly (or `%LOCALAPPDATA%\Programs\Python\Python311\python.exe`) rather than bare `python` if WindowsApps alias precedes local PATH.
- **MovieSum XML Streaming:** Always use `stream_full_moviesum_xml.py` (`recover_moviesum_xml()`) rather than raw `ET.fromstring()`, because `moviesum/train.jsonl` contains literal `<` / `>` text brackets in `518` rows.
