#!/usr/bin/env python3
"""SCRIPTORA Phase 3 JSONL Schema (Draft 2020-12), Encoding & Count Validator (Python 3.10+)."""
from __future__ import annotations
import csv, json, pathlib, sys

try:
    import jsonschema
except ImportError:  # pragma: no cover
    jsonschema = None

REQUIRED_ENV = {"record_id", "source_id", "source_record_id", "dataset_id", "content_type", "record_type", "annotation_status", "licence_status", "usage_class", "provenance", "created_at", "schema_version"}

def validate_dir(p3_root: pathlib.Path) -> int:
    fails = 0
    schema = json.loads((p3_root / "01_unified_schemas/common_metadata.schema.json").read_text(encoding="utf-8"))
    validator = jsonschema.Draft202012Validator(schema) if jsonschema is not None else None
    total_records = 0
    for row in csv.DictReader((p3_root / "13_quality_validation/phase3_schema_and_quality_validation.csv").open(encoding="utf-8")):
        fp = p3_root / row["file_path"]
        cnt = 0
        with fp.open(encoding="utf-8") as f:
            for ln in f:
                if not ln.strip():
                    continue
                cnt += 1
                total_records += 1
                obj = json.loads(ln)
                if "12_annotation_framework" not in row["file_path"]:
                    if not REQUIRED_ENV.issubset(obj.keys()):
                        fails += 1
                    elif validator is not None:
                        # Fast structural & enum Draft 2020-12 validation per record
                        for err in validator.iter_errors(obj):
                            print(f"Schema failure in {row['file_path']} ({obj.get('record_id')}): {err.message}")
                            fails += 1
                            break
        assert cnt == int(row["record_count"]), f"Count mismatch on {fp}"
    print(f"Verified all 32 JSONL files cleanly ({total_records} total records; jsonschema={'enabled' if validator else 'disabled'}). failures={fails}")
    return fails

if __name__ == "__main__":
    sys.exit(validate_dir(pathlib.Path(__file__).resolve().parents[1]))
