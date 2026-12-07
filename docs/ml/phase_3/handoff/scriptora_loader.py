#!/usr/bin/env python3
"""SCRIPTORA Fail-Closed ML Dataset Loader & Rights Guard (Python 3.10+ stdlib)."""
from __future__ import annotations

import csv
import json
import pathlib
from typing import Iterator

HARD_BLOCKED_SOURCES = {
    "ds_28_screenplay_format_edge_cases",
    "ds_29_screenplay_revision_evaluation",
    "ds_30_screenplay_interop_fixtures",
    "ds_35_screenplay_emotions",
    "ds_09_ldcil",
    "ds_04_kaggle_movies_scripts",
    "src_01_movienet",
    "src_02_mnd",
    "src_03_stage",
}
COMMERCIAL_ALLOWED_SPLITS = {"train", "validation", "test"}
EVAL_ALLOWED_SPLITS = {"validation", "test", "eval_only"}


class RightsViolationError(RuntimeError):
    """Raised whenever dataset loading violates licensing, held-out, or provenance policy."""


class SecurityPathError(ValueError):
    """Raised on path traversal or invalid package boundaries."""


def _find_p3_root(pkg_path: pathlib.Path, explicit_root: str | pathlib.Path | None) -> pathlib.Path:
    if explicit_root is not None:
        return pathlib.Path(explicit_root).resolve()
    resolved = pkg_path.resolve()
    for parent in [resolved, *resolved.parents]:
        if (parent / "00_phase3_registry/phase3_source_eligibility_matrix.csv").exists():
            return parent
    raise FileNotFoundError(
        f"Cannot locate authoritative 00_phase3_registry/phase3_source_eligibility_matrix.csv from {pkg_path}. Pass p3_root explicitly."
    )


def load_eligibility_matrix(p3_root: pathlib.Path) -> dict[str, dict[str, str]]:
    matrix_path = p3_root / "00_phase3_registry/phase3_source_eligibility_matrix.csv"
    if not matrix_path.exists():
        raise FileNotFoundError(f"Missing authoritative eligibility matrix: {matrix_path}")
    with matrix_path.open("r", encoding="utf-8", newline="") as f:
        return {row["source_id"]: row for row in csv.DictReader(f) if row.get("source_id")}


def _validate_containment(pkg: pathlib.Path, expected_parent: pathlib.Path) -> pathlib.Path:
    raw_str = str(pkg)
    if ".." in pathlib.Path(raw_str).parts:
        raise SecurityPathError(f"Path traversal sequence '..' rejected: {raw_str}")
    resolved_pkg = pkg.resolve()
    resolved_parent = expected_parent.resolve()
    try:
        resolved_pkg.relative_to(resolved_parent)
    except ValueError as exc:
        raise SecurityPathError(f"Package directory {resolved_pkg} escapes allowed root {resolved_parent}") from exc
    if not resolved_pkg.is_dir():
        raise FileNotFoundError(f"Package directory does not exist: {resolved_pkg}")
    return resolved_pkg


def _validate_record_common(obj: dict, split: str, matrix: dict[str, dict[str, str]], pkg_name: str) -> dict[str, str]:
    sid = obj.get("source_id")
    if not sid or not isinstance(sid, str):
        raise RightsViolationError(f"Missing source_id in record {obj.get('record_id')}")
    if sid not in matrix:
        raise RightsViolationError(f"Unregistered source_id rejected: {sid}")
    if obj.get("split") != split:
        raise RightsViolationError(f"Split mismatch: record {obj.get('record_id')} has split={obj.get('split')}, expected={split}")
    prov = obj.get("provenance")
    if not isinstance(prov, dict) or not str(prov.get("original_file") or "").strip() or not str(prov.get("format") or "").strip():
        raise RightsViolationError(f"Missing or incomplete provenance on record {obj.get('record_id')} ({sid})")
    if not obj.get("record_id") or not obj.get("usage_class"):
        raise RightsViolationError(f"Missing record_id or usage_class in package {pkg_name}")
    return matrix[sid]


def iter_package(
    package_dir: str | pathlib.Path,
    split: str = "train",
    *,
    allow_non_commercial: bool = False,
    p3_root: str | pathlib.Path | None = None,
    enforce_containment: bool = True,
) -> Iterator[dict]:
    """Fail-closed training package iterator verified record-by-record against source_eligibility_matrix."""
    if split not in COMMERCIAL_ALLOWED_SPLITS:
        raise RightsViolationError(f"Invalid training split '{split}'. Held-out 'eval_only' splits cannot load via iter_package().")

    raw_pkg = pathlib.Path(package_dir)
    if ".." in raw_pkg.parts:
        raise SecurityPathError(f"Path traversal rejected in package_dir: {package_dir}")

    root = _find_p3_root(raw_pkg, p3_root)
    if enforce_containment:
        pkg = _validate_containment(raw_pkg, root / "14_training_packages")
    else:
        pkg = raw_pkg.resolve()
        if not pkg.is_dir():
            raise FileNotFoundError(f"Package directory not found: {pkg}")

    if "15_evaluation_packages" in pkg.parts or pkg.name.endswith("_eval"):
        raise RightsViolationError(f"Evaluation package '{pkg.name}' rejected by training loader. Use iter_evaluation_package().")

    matrix = load_eligibility_matrix(root)
    manifest_path = pkg / "manifest.json"
    if not manifest_path.exists():
        raise FileNotFoundError(f"Missing package manifest.json in {pkg}")
    manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
    pkg_name = str(manifest.get("package_name") or pkg.name)
    declared_allowed = set(manifest.get("allowed_usage_classes", []))

    forbidden_manifest_classes = {"RIGHTS_PENDING", "UNKNOWN", "PERMISSION_REQUIRED", "RESTRICTED", "REFERENCE_ONLY", "EVALUATION_ONLY"}
    if declared_allowed & forbidden_manifest_classes:
        raise RightsViolationError(f"Package '{pkg_name}' declares forbidden manifest classes: {sorted(declared_allowed & forbidden_manifest_classes)}")

    requires_nc = bool(declared_allowed & {"NON_COMMERCIAL_ONLY", "RESEARCH_ONLY"}) or ("non_commercial" in str(pkg))
    if not allow_non_commercial and requires_nc:
        raise RightsViolationError(f"{pkg_name} contains non-commercial/research data; pass allow_non_commercial=True explicitly.")

    fp = (pkg / f"{split}.jsonl").resolve()
    if fp.parent != pkg:
        raise SecurityPathError(f"Split file path traversal rejected: {fp}")
    if not fp.exists():
        raise FileNotFoundError(f"Split file not found: {fp}")

    with fp.open("r", encoding="utf-8") as f:
        for line_no, ln in enumerate(f, start=1):
            if not ln.strip():
                continue
            obj = json.loads(ln)
            auth = _validate_record_common(obj, split, matrix, pkg_name)
            sid = obj["source_id"]
            uc = obj["usage_class"]

            if sid in HARD_BLOCKED_SOURCES:
                raise RightsViolationError(f"Blocked/held-out/pending source_id '{sid}' forbidden in training package '{pkg_name}' (line {line_no})")
            if auth.get("local_acquired") != "true" or auth.get("reference_only") == "true":
                raise RightsViolationError(f"Unacquired or reference-only source '{sid}' forbidden in training package '{pkg_name}'")

            if not allow_non_commercial:
                # Strict Commercial Authorization from authoritative matrix (NOT manifest!)
                if not (
                    auth.get("legal_commercial_permitted") == "true"
                    and auth.get("commercial_training_eligible") == "true"
                    and auth.get("pipeline_training_eligible") == "true"
                    and auth.get("pipeline_role") == "COMMERCIAL_TRAINING"
                    and auth.get("usage_class") == "COMMERCIAL_TRAINING_PERMITTED"
                    and uc == "COMMERCIAL_TRAINING_PERMITTED"
                ):
                    raise RightsViolationError(
                        f"Source '{sid}' (usage={uc}, role={auth.get('pipeline_role')}) failed fail-closed commercial authorization on line {line_no}"
                    )
            else:
                # Explicit Research Mode still blocks pending, unknown, restricted, reference-only, and held-out sources!
                if not (
                    auth.get("pipeline_training_eligible") == "true"
                    and auth.get("pipeline_role") in {"COMMERCIAL_TRAINING", "NON_COMMERCIAL_RESEARCH"}
                    and auth.get("usage_class") in {"COMMERCIAL_TRAINING_PERMITTED", "NON_COMMERCIAL_ONLY", "RESEARCH_ONLY"}
                    and uc in {"COMMERCIAL_TRAINING_PERMITTED", "NON_COMMERCIAL_ONLY", "RESEARCH_ONLY"}
                ):
                    raise RightsViolationError(
                        f"Source '{sid}' (usage={uc}, role={auth.get('pipeline_role')}) rejected even under allow_non_commercial=True on line {line_no}"
                    )

            if declared_allowed and uc not in declared_allowed:
                raise RightsViolationError(f"Record usage_class={uc} disagrees with manifest allowed_usage_classes={sorted(declared_allowed)}")

            yield obj


def iter_evaluation_package(
    package_dir: str | pathlib.Path,
    split: str = "test",
    *,
    p3_root: str | pathlib.Path | None = None,
    enforce_containment: bool = True,
) -> Iterator[dict]:
    """Read-only iterator strictly for held-out evaluation packages under 15_evaluation_packages/."""
    if split not in EVAL_ALLOWED_SPLITS:
        raise RightsViolationError(f"Evaluation split must be in {sorted(EVAL_ALLOWED_SPLITS)}, got '{split}'.")
    raw_pkg = pathlib.Path(package_dir)
    if ".." in raw_pkg.parts:
        raise SecurityPathError(f"Path traversal rejected in package_dir: {package_dir}")
    root = _find_p3_root(raw_pkg, p3_root)
    pkg = _validate_containment(raw_pkg, root / "15_evaluation_packages") if enforce_containment else raw_pkg.resolve()
    matrix = load_eligibility_matrix(root)
    manifest = json.loads((pkg / "manifest.json").read_text(encoding="utf-8"))
    pkg_name = str(manifest.get("package_name") or pkg.name)
    fp = pkg / f"{split}.jsonl"
    if not fp.exists():
        raise FileNotFoundError(f"Evaluation split file not found: {fp}")
    with fp.open("r", encoding="utf-8") as f:
        for ln in f:
            if not ln.strip():
                continue
            obj = json.loads(ln)
            auth = _validate_record_common(obj, split, matrix, pkg_name)
            if auth.get("evaluation_eligible") != "true":
                raise RightsViolationError(f"Source '{obj['source_id']}' is not marked evaluation_eligible in registry.")
            yield obj


if __name__ == "__main__":
    p3 = pathlib.Path(__file__).resolve().parents[1]
    sample = next(iter_package(p3 / "14_training_packages/commercial_training_eligible/screenplay_core_commercial", "train", p3_root=p3))
    print("Loaded verified commercial train sample:", sample["record_id"], sample["source_id"], sample["usage_class"])
