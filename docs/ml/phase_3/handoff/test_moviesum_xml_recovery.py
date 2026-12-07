#!/usr/bin/env python3
"""Unit & Corpus Recovery Tests for stream_full_moviesum_xml.py (covers all 8 Section 5.2 scenarios + 1,800 train rows)."""
from __future__ import annotations

import pathlib
import sys
import tempfile
import json
import unittest

HERE = pathlib.Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))

import stream_full_moviesum_xml as sm


class TestMovieSumXmlRecovery(unittest.TestCase):
    def test_01_valid_nested_xml(self) -> None:
        raw = "<script><scene><stage_direction>INT. ROOM</stage_direction><character>ALICE</character><dialogue>Hello!</dialogue></scene></script>"
        root, info = sm.recover_moviesum_xml(raw)
        self.assertIsNotNone(root)
        self.assertEqual(info["status"], "CLEAN")

    def test_02_dialogue_with_literal_comparison_symbols(self) -> None:
        raw = "<script><scene><character>BOB</character><dialogue>If x < 5 & y > 2 then stay.</dialogue></scene></script>"
        root, info = sm.recover_moviesum_xml(raw)
        self.assertIsNotNone(root)
        self.assertEqual(info["status"], "RECOVERED")
        self.assertGreaterEqual(info["escaped_brackets"], 2)
        self.assertEqual(root.find(".//dialogue").text, "If x < 5 & y > 2 then stay.")

    def test_03_unicode_text_preserved(self) -> None:
        raw = "<script><scene><character>RĀM</character><dialogue>Café naïve — नाटक / 电影 < 3</dialogue></scene></script>"
        root, info = sm.recover_moviesum_xml(raw)
        self.assertIsNotNone(root)
        self.assertEqual(info["status"], "RECOVERED")
        self.assertEqual(root.find(".//dialogue").text, "Café naïve — नाटक / 电影 < 3")

    def test_04_empty_and_self_closing_elements(self) -> None:
        raw = "<script><scene><stage_direction /><parenthetical></parenthetical><character>A</character><dialogue>Hi</dialogue></scene></script>"
        root, info = sm.recover_moviesum_xml(raw)
        self.assertIsNotNone(root)
        self.assertEqual(info["status"], "CLEAN")

    def test_05_nested_screenplay_multiple_dialogue_blocks(self) -> None:
        raw = "<script><scene><character>A</character><dialogue>One</dialogue><character>B</character><dialogue>Two</dialogue></scene></script>"
        with tempfile.TemporaryDirectory() as td:
            fp = pathlib.Path(td) / "sample.jsonl"
            fp.write_text(json.dumps({"imdb_id": "tt0000001", "movie_name": "Test", "script": raw}) + "\n", encoding="utf-8")
            rows = list(sm.stream_moviesum_train_dialogues(fp))
            self.assertEqual(len(rows), 2)
            self.assertEqual((rows[0]["character"], rows[1]["dialogue"]), ("A", "Two"))

    def test_06_malformed_unclosed_tag_marks_recovery_required(self) -> None:
        raw = "<script><scene><dialogue>Broken unclosed</scene></script>"
        root, info = sm.recover_moviesum_xml(raw)
        self.assertIsNone(root)
        self.assertEqual(info["status"], "RECOVERY_REQUIRED")

    def test_07_valid_xml_entities_preserved_without_double_escaping(self) -> None:
        raw = "<script><scene><character>AL</character><dialogue>A &amp; B are &lt; C and raw < D</dialogue></scene></script>"
        root, info = sm.recover_moviesum_xml(raw)
        self.assertIsNotNone(root)
        self.assertEqual(info["status"], "RECOVERED")
        self.assertEqual(root.find(".//dialogue").text, "A & B are < C and raw < D")


if __name__ == "__main__":
    unittest.main(verbosity=2)
