#!/usr/bin/env python3
"""Adversarial & Positive Rights-Safeguard Test Suite for scriptora_loader.py (12 required scenarios + eval checks)."""
from __future__ import annotations

import json
import pathlib
import tempfile
import unittest
import sys

HERE = pathlib.Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))

import scriptora_loader as sl

P3_ROOT = pathlib.Path(r"C:\Users\DELL\Desktop\SCRIPTORA\scriptora_dataset\18_phase_3_engineering")


class TestScriptoraLoaderAdversarial(unittest.TestCase):
    def setUp(self) -> None:
        self.tmp = tempfile.TemporaryDirectory()
        self.tmp_root = pathlib.Path(self.tmp.name)
        # Build isolated synthetic P3 mirror pointing to canonical eligibility matrix
        (self.tmp_root / "00_phase3_registry").mkdir(parents=True)
        (self.tmp_root / "14_training_packages/commercial_training_eligible").mkdir(parents=True)
        (self.tmp_root / "14_training_packages/non_commercial_research_training").mkdir(parents=True)
        (self.tmp_root / "15_evaluation_packages").mkdir(parents=True)
        src_mat = P3_ROOT / "00_phase3_registry/phase3_source_eligibility_matrix.csv"
        (self.tmp_root / "00_phase3_registry/phase3_source_eligibility_matrix.csv").write_text(
            src_mat.read_text(encoding="utf-8"), encoding="utf-8"
        )

    def tearDown(self) -> None:
        self.tmp.cleanup()

    def _make_pkg(self, rel_dir: str, allowed_uc: list[str], split: str, records: list[dict], pkg_name: str = "test_pkg") -> pathlib.Path:
        d = self.tmp_root / rel_dir
        d.mkdir(parents=True, exist_ok=True)
        (d / "manifest.json").write_text(json.dumps({
            "package_name": pkg_name,
            "allowed_usage_classes": allowed_uc,
        }), encoding="utf-8")
        (d / f"{split}.jsonl").write_text("\n".join(json.dumps(r) for r in records) + "\n", encoding="utf-8")
        return d

    def _rec(self, source_id: str, usage_class: str, split: str = "train", orig: str = "orig/file.txt") -> dict:
        return {
            "record_id": f"rec_{source_id}",
            "source_id": source_id,
            "source_record_id": "sr_1",
            "dataset_id": source_id,
            "usage_class": usage_class,
            "split": split,
            "provenance": {"original_file": orig, "format": "jsonl"},
        }

    # 1. Default rejection of non-commercial data
    def test_01_default_rejects_non_commercial_package(self) -> None:
        nc_dir = P3_ROOT / "14_training_packages/non_commercial_research_training/multilingual_and_academic_research"
        with self.assertRaises(sl.RightsViolationError):
            next(sl.iter_package(nc_dir, "train", allow_non_commercial=False, p3_root=P3_ROOT))

    # 2. Explicit approval of eligible research package & genuine commercial package
    def test_02_explicit_research_and_commercial_positive_load(self) -> None:
        nc_dir = P3_ROOT / "14_training_packages/non_commercial_research_training/multilingual_and_academic_research"
        row_nc = next(sl.iter_package(nc_dir, "train", allow_non_commercial=True, p3_root=P3_ROOT))
        self.assertIn(row_nc["usage_class"], {"NON_COMMERCIAL_ONLY", "RESEARCH_ONLY"})
        self.assertTrue(row_nc["provenance"]["original_file"])

        com_dir = P3_ROOT / "14_training_packages/commercial_training_eligible/screenplay_core_commercial"
        row_com = next(sl.iter_package(com_dir, "train", allow_non_commercial=False, p3_root=P3_ROOT))
        self.assertEqual(row_com["usage_class"], "COMMERCIAL_TRAINING_PERMITTED")

    # 3. Rights-pending source injection (both commercial and research mode!)
    def test_03_rejects_rights_pending_injection(self) -> None:
        for sid in ["ds_04_kaggle_movies_scripts", "src_03_stage"]:
            pkg = self._make_pkg(
                f"14_training_packages/commercial_training_eligible/p_{sid}",
                ["COMMERCIAL_TRAINING_PERMITTED"],
                "train",
                [self._rec(sid, "COMMERCIAL_TRAINING_PERMITTED")],
            )
            with self.assertRaises(sl.RightsViolationError):
                next(sl.iter_package(pkg, "train", allow_non_commercial=False, p3_root=self.tmp_root))
            with self.assertRaises(sl.RightsViolationError):
                next(sl.iter_package(pkg, "train", allow_non_commercial=True, p3_root=self.tmp_root))

    # 4. Unknown-license & unacquired source injection
    def test_04_rejects_unknown_license_and_unacquired(self) -> None:
        for sid in ["ds_35_screenplay_emotions", "ds_09_ldcil"]:
            pkg = self._make_pkg(
                f"14_training_packages/non_commercial_research_training/p_{sid}",
                ["RESEARCH_ONLY"],
                "train",
                [self._rec(sid, "RESEARCH_ONLY")],
            )
            with self.assertRaises(sl.RightsViolationError):
                next(sl.iter_package(pkg, "train", allow_non_commercial=True, p3_root=self.tmp_root))

    # 5. Held-out source injection (ds_28, ds_29, ds_30 even with allow_non_commercial=True!)
    def test_05_rejects_held_out_eval_sources(self) -> None:
        for sid in ["ds_28_screenplay_format_edge_cases", "ds_29_screenplay_revision_evaluation", "ds_30_screenplay_interop_fixtures"]:
            pkg = self._make_pkg(
                f"14_training_packages/commercial_training_eligible/h_{sid}",
                ["COMMERCIAL_TRAINING_PERMITTED"],
                "train",
                [self._rec(sid, "COMMERCIAL_TRAINING_PERMITTED")],
            )
            with self.assertRaises(sl.RightsViolationError):
                next(sl.iter_package(pkg, "train", allow_non_commercial=False, p3_root=self.tmp_root))
            with self.assertRaises(sl.RightsViolationError):
                next(sl.iter_package(pkg, "train", allow_non_commercial=True, p3_root=self.tmp_root))

    # 6. Tampered manifest declaring restricted/research source as commercial
    def test_06_rejects_tampered_manifest_research_as_commercial(self) -> None:
        pkg = self._make_pkg(
            "14_training_packages/commercial_training_eligible/tampered_ms",
            ["COMMERCIAL_TRAINING_PERMITTED"],
            "train",
            [self._rec("ds_02_moviesum", "COMMERCIAL_TRAINING_PERMITTED")],
        )
        with self.assertRaises(sl.RightsViolationError):
            next(sl.iter_package(pkg, "train", allow_non_commercial=False, p3_root=self.tmp_root))

    # 7. Modified allowed_usage_classes (forbidden classes in manifest)
    def test_07_rejects_modified_allowed_usage_classes(self) -> None:
        pkg = self._make_pkg(
            "14_training_packages/commercial_training_eligible/tampered_classes",
            ["COMMERCIAL_TRAINING_PERMITTED", "RIGHTS_PENDING"],
            "train",
            [self._rec("ds_32_ordinary_screenplays", "COMMERCIAL_TRAINING_PERMITTED")],
        )
        with self.assertRaises(sl.RightsViolationError):
            next(sl.iter_package(pkg, "train", allow_non_commercial=False, p3_root=self.tmp_root))

    # 8. Evaluation package supplied as commercial package
    def test_08_rejects_eval_package_passed_to_training_loader(self) -> None:
        ev_dir = P3_ROOT / "15_evaluation_packages/formatting_and_parsing_eval"
        with self.assertRaises((sl.RightsViolationError, sl.SecurityPathError)):
            next(sl.iter_package(ev_dir, "eval_only", allow_non_commercial=False, p3_root=P3_ROOT))
        with self.assertRaises((sl.RightsViolationError, sl.SecurityPathError)):
            next(sl.iter_package(ev_dir, "test", allow_non_commercial=True, p3_root=P3_ROOT))
        # Positive check on iter_evaluation_package:
        ev_row = next(sl.iter_evaluation_package(ev_dir, "eval_only", p3_root=P3_ROOT))
        self.assertIn(ev_row["source_id"], {"ds_28_screenplay_format_edge_cases", "ds_30_screenplay_interop_fixtures", "src_05_movieparse"})

    # 9. Missing provenance
    def test_09_rejects_missing_provenance(self) -> None:
        bad = self._rec("ds_32_ordinary_screenplays", "COMMERCIAL_TRAINING_PERMITTED")
        bad["provenance"] = {"original_file": "", "format": "jsonl"}
        pkg = self._make_pkg("14_training_packages/commercial_training_eligible/bad_prov", ["COMMERCIAL_TRAINING_PERMITTED"], "train", [bad])
        with self.assertRaises(sl.RightsViolationError):
            next(sl.iter_package(pkg, "train", allow_non_commercial=False, p3_root=self.tmp_root))

    # 10. Invalid split assignment
    def test_10_rejects_invalid_or_mismatched_split(self) -> None:
        bad = self._rec("ds_32_ordinary_screenplays", "COMMERCIAL_TRAINING_PERMITTED", split="test")
        pkg = self._make_pkg("14_training_packages/commercial_training_eligible/bad_split", ["COMMERCIAL_TRAINING_PERMITTED"], "train", [bad])
        with self.assertRaises(sl.RightsViolationError):
            next(sl.iter_package(pkg, "train", allow_non_commercial=False, p3_root=self.tmp_root))
        with self.assertRaises(sl.RightsViolationError):
            next(sl.iter_package(pkg, "eval_only", allow_non_commercial=False, p3_root=self.tmp_root))

    # 11. Unregistered source_id
    def test_11_rejects_unregistered_source_id(self) -> None:
        pkg = self._make_pkg(
            "14_training_packages/commercial_training_eligible/unreg_src",
            ["COMMERCIAL_TRAINING_PERMITTED"],
            "train",
            [self._rec("ds_99_fabricated_source", "COMMERCIAL_TRAINING_PERMITTED")],
        )
        with self.assertRaises(sl.RightsViolationError):
            next(sl.iter_package(pkg, "train", allow_non_commercial=False, p3_root=self.tmp_root))

    # 12. Invalid paths and path traversal
    def test_12_rejects_path_traversal_and_escape(self) -> None:
        with self.assertRaises(sl.SecurityPathError):
            next(sl.iter_package(P3_ROOT / "14_training_packages/commercial_training_eligible/../../15_evaluation_packages/formatting_and_parsing_eval", "test", p3_root=P3_ROOT))
        with self.assertRaises(sl.SecurityPathError):
            next(sl.iter_package(P3_ROOT / "02_normalized_screenplays", "train", p3_root=P3_ROOT))


if __name__ == "__main__":
    unittest.main(verbosity=2)
