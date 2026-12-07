# SCRIPTORA Phase 3.2.1 — Local Windows 11 Python Environment Setup

- **Host OS & Architecture:** Microsoft Windows 11 Pro (`10.0.22621`), `AMD64`, `>45 GB` free disk space on `C:`
- **Installed Python Interpreter:** `C:\Users\DELL\AppData\Local\Programs\Python\Python311\python.exe` — **Python `3.11.9` (64-bit)** (per-user install via `winget`, bypassing Windows Store stub)
- **Project Virtual Environment:** `C:\Users\DELL\Desktop\SCRIPTORA\.venv` (`Scripts\python.exe`, isolated from global Python & outside Git-tracked app files / SHA-256 dataset registry)
- **Exact Resolved Dependencies (`16_fayzul_handoff/requirements.txt`):**
  - `pip==26.3`
  - `pyarrow==26.0.1`
  - `jsonschema==4.26.0` (`attrs==26.1.0`, `jsonschema-specifications==2025.9.1`, `referencing==0.37.0`, `rpds-py==2026.9.1`, `typing-extensions==4.16.0`)

## Quick Activation & Validation (PowerShell)
```powershell
& "C:\Users\DELL\Desktop\SCRIPTORA\.venv\Scripts\Activate.ps1"
& "C:\Users\DELL\Desktop\SCRIPTORA\.venv\Scripts\python.exe" "C:\Users\DELL\Desktop\SCRIPTORA\scriptora_dataset\18_phase_3_engineering\16_fayzul_handoff\reproduce_phase3_pipeline.py"
```
