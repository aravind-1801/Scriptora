#!/usr/bin/env python3
"""SCRIPTORA Phase 3 Verification Runner (Read-Only Integrity, Schema, Leakage & Safeguard Suite).

NOTE ON PIPELINE SEPARATION:
1. Release Integrity & Leakage Verification: verify_leakage_and_schemas.py
2. Complete 32-JSONL Schema & Count Validation: ../13_quality_validation/validate_phase3_datasets.py
3. Fail-Closed Loader Adversarial Suite: test_scriptora_loader_adversarial.py
4. MovieSum Train XML Recovery Audit: stream_full_moviesum_xml.py
5. Full Raw-to-Normalized ETL Regeneration: runs via Node.js v26.13.1 ETL scripts
   (phase3_stage_a_schemas_norm.mjs -> phase3_stage_b_modules_and_handoff.mjs -> phase3_1_stage_c_reconcile.mjs).
   This Python entrypoint validates the release in read-only mode and NEVER overwrites canonical data.
"""
from __future__ import annotations

import pathlib
import subprocess
import sys


def main() -> None:
    p3 = pathlib.Path(__file__).resolve().parents[1]
    py = sys.executable
    steps = [
        ("Leakage & Rights Matrix Check", [py, str(p3 / "16_fayzul_handoff/verify_leakage_and_schemas.py")]),
        ("All 32 JSONL Schema & Record Count Check", [py, str(p3 / "13_quality_validation/validate_phase3_datasets.py")]),
        ("Fail-Closed Loader Adversarial Tests", [py, str(p3 / "16_fayzul_handoff/test_scriptora_loader_adversarial.py")]),
        ("MovieSum XML Recovery Unit Tests", [py, str(p3 / "16_fayzul_handoff/test_moviesum_xml_recovery.py")]),
    ]
    max_rc = 0
    for title, cmd in steps:
        print(f"\n=== Running: {title} ===")
        rc = subprocess.call(cmd)
        if rc != 0:
            max_rc = rc
    print("\nNote: Read-only verification complete. Raw-to-normalized ETL regeneration uses the Node.js Phase 3 pipeline.")
    sys.exit(max_rc)


if __name__ == "__main__":
    main()
