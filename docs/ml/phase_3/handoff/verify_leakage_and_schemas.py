#!/usr/bin/env python3
"""Verify zero cross-split film leakage, Draft 2020-12 JSON schemas, and fail-closed rights isolation (Python 3.10+)."""
from __future__ import annotations

import csv
import json
import pathlib
import sys

try:
    import jsonschema
except ImportError:  # pragma: no cover
    jsonschema = None


def verify_all(p3_root: pathlib.Path) -> int:
    # 1. Check film-level split registry for duplicate canonical_film_id across splits
    seen: dict[str, str] = {}
    for row in csv.DictReader((p3_root / "11_metadata_and_leakage/film_level_split_registry.csv").open(encoding="utf-8")):
        cid, sp = row["canonical_film_id"], row["split"]
        if cid in seen and seen[cid] != sp:
            print(f"LEAKAGE DETECTED: {cid} in {seen[cid]} and {sp}")
            return 1
        seen[cid] = sp

    # 2. Load authoritative eligibility matrix & Draft 2020-12 common metadata schema
    with (p3_root / "00_phase3_registry/phase3_source_eligibility_matrix.csv").open(encoding="utf-8") as mf:
        matrix = {r["source_id"]: r for r in csv.DictReader(mf) if r.get("source_id")}
    schema = json.loads((p3_root / "01_unified_schemas/common_metadata.schema.json").read_text(encoding="utf-8"))
    validator = jsonschema.Draft202012Validator(schema) if jsonschema is not None else None

    # 3. Check commercial training packages against BOTH held-out blocklist AND authoritative eligibility matrix
    held_out = {"ds_28_screenplay_format_edge_cases", "ds_29_screenplay_revision_evaluation", "ds_30_screenplay_interop_fixtures"}
    com_root = p3_root / "14_training_packages/commercial_training_eligible"
    com_checked = 0
    for jf in sorted(com_root.rglob("*.jsonl")):
        with jf.open(encoding="utf-8") as f:
            for ln in f:
                if not ln.strip():
                    continue
                obj = json.loads(ln)
                sid = obj.get("source_id")
                auth = matrix.get(sid)
                if not auth:
                    print(f"UNREGISTERED source_id={sid} in {jf}")
                    return 2
                if (
                    obj.get("usage_class") != "COMMERCIAL_TRAINING_PERMITTED"
                    or sid in held_out
                    or auth.get("commercial_training_eligible") != "true"
                    or auth.get("pipeline_role") != "COMMERCIAL_TRAINING"
                ):
                    print(f"RIGHTS/HELDOUT LEAKAGE in {jf}: {sid} / {obj.get('usage_class')} / role={auth.get('pipeline_role')}")
                    return 2
                if validator is not None:
                    errs = list(validator.iter_errors(obj))
                    if errs:
                        print(f"SCHEMA ERROR in {jf} ({obj.get('record_id')}): {errs[0].message}")
                        return 3
                com_checked += 1

    # 4. Also sample-validate core common_metadata Draft 2020-12 schema on 1st 100 rows of NC package & eval packages
    other_checked = 0
    for sub in ["14_training_packages/non_commercial_research_training", "15_evaluation_packages"]:
        for jf in sorted((p3_root / sub).rglob("*.jsonl")):
            with jf.open(encoding="utf-8") as f:
                for i, ln in enumerate(f):
                    if not ln.strip() or i >= 100:
                        continue
                    obj = json.loads(ln)
                    if obj.get("source_id") not in matrix:
                        print(f"UNREGISTERED source_id={obj.get('source_id')} in {jf}")
                        return 4
                    if validator is not None:
                        errs = list(validator.iter_errors(obj))
                        if errs:
                            print(f"SCHEMA ERROR in {jf}: {errs[0].message}")
                            return 3
                    other_checked += 1

    print(
        f"PASS: 0 split leakage across {len(seen)} canonical films; "
        f"{com_checked} commercial records & {other_checked} sampled NC/eval records validated "
        f"(jsonschema={'enabled' if validator else 'disabled'})."
    )
    return 0


if __name__ == "__main__":
    sys.exit(verify_all(pathlib.Path(__file__).resolve().parents[1]))
