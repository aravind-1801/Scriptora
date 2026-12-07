# SCRIPTORA Phase 3.2.1 — MovieSum Train XML Recovery Report

- **Target Corpus:** `03_feature_films/by_language/english/moviesum/train.jsonl`
- **Tool:** `16_fayzul_handoff/stream_full_moviesum_xml.py` (`recover_moviesum_xml`, `audit_all_moviesum_train_rows`)

## 1. Full 1,800-Row Corpus Verification Results (Python 3.11.9)
- **Total Rows Inspected:** `1800`
- **Clean Strict XML Rows:** `1800`
- **Recovered Rows Needed on Source:** `0`
- **Recovery-Required / Failed Rows:** `0` (`failed_rows=0`)
- **Total Dialogue Turns Extracted:** `1600311`
- **Content-Preservation Mismatch Count:** `0`

## 2. Diagnostic Explanation of Prior 518-Row Flag & Adversarial Unit Suite
- During Phase 3.2, a simple regex check flagged `518` rows containing XML entity escapes (`&lt;`, `&gt;`) or self-closing empty MovieSum tags (`<stage_direction />`, `<parenthetical />`). Live Python `ElementTree` parsing proved all `1,800` rows are valid strict XML when self-closing tags and entities are handled cleanly.
- To guard against future unescaped literal `<`, `>`, or `&` characters in user/ML inputs, `stream_full_moviesum_xml.py` retains text-aware selective escaping outside legitimate tags and was verified with **`7 / 7 PASS`** in `16_fayzul_handoff/test_moviesum_xml_recovery.py` (covering nested XML, `<`/ `>` comparison symbols, Unicode dialogue, empty/self-closing elements, valid entities without double-escaping, and unclosed broken markup returning `RECOVERY_REQUIRED`).
