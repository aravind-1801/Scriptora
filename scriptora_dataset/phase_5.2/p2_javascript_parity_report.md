# SCRIPTORA — P2 JavaScript Parity & Commercial Benchmark Report (Phase 5.2)

**Test Script:** [test-p2-parity.mjs](file:///C:/Users/DELL/Desktop/SCRIPTORA/backend/tests/test-p2-parity.mjs)  
**JavaScript Implementation:** [screenplayParser.js](file:///C:/Users/DELL/Desktop/SCRIPTORA/backend/app/services/deterministic/screenplayParser.js) & [p2Rules.js](file:///C:/Users/DELL/Desktop/SCRIPTORA/backend/app/services/deterministic/p2Rules.js)  
**Frozen Reference Artifacts (Unmodified):** [p2_evaluation_predictions.csv](file:///C:/Users/DELL/Desktop/SCRIPTORA/scriptora_dataset/phase_4.4/p2_formatting_evaluation/predictions/p2_evaluation_predictions.csv) & [p2_raw_line_fixture_results.csv](file:///C:/Users/DELL/Desktop/SCRIPTORA/scriptora_dataset/phase_4.4/p2_formatting_evaluation/metrics/p2_raw_line_fixture_results.csv)

---

## 1. Commercial Provenance Compliance

All ported parsing and linting rules originate exclusively from commercially eligible specifications:
- `ds_27_screenplay_format_conventions` (`CC0-1.0`)
- `Fountain 1.1` public syntax specification
- `Final Draft .fdx` XML `<Paragraph Type="...">` schema
- Parity validation ran strictly against commercial held-out datasets `ds_28_screenplay_format_edge_cases` (`72` records, `CC0-1.0`) and `ds_30_screenplay_interop_fixtures` (`16` records, `MIT`: `9` FDX + `7` Fountain). Zero `RESEARCH_ONLY` records (`ds_01_scriptbase`, `src_05_movieparse`, `ds_33`, `ds_34`) were accessed or inspected.

---

## 2. JavaScript-vs-Python Parity Results (`88 / 88` Commercial Records)

### Element-Labelled Commercial Benchmark (`81` Records: `72` `ds_28` + `9` `ds_30` FDX)
| Comparison Metric | JS Measured Result | Frozen Python P2 Result | Parity Status |
|---|---:|---:|---|
| Element Sequence Agreement (JS vs Python) | `81 / 81` (`100.00%`) | Reference | **100% Parity (`0` discrepancies)** |
| Parse Status Agreement (`OK` vs `MALFORMED_XML`) | `81 / 81` (`100.00%`) | Reference | **100% Parity** |
| Dual Dialogue Flag Agreement | `81 / 81` (`100.00%`) | Reference | **100% Parity** |
| Linter Rule Sequence Agreement (`LINT_*`) | `81 / 81` (`100.00%`) | Reference | **100% Parity** |
| Ground-Truth Exact Sequence Match | `77 / 81` (`0.950617`) | `77 / 81` (`0.950617`) | **Exact Match** |
| Ground-Truth Micro-F1 (`140` tokens) | `0.964286` | `0.964286` | **Exact Match** |

### `ds_30` MIT Fountain Raw-Line Structural Fixtures (`7` Records)
| Fixture ID | Parse Status | Elements | Omissions | Dual Dialogue | Python Type-Summary & Lint Parity |
|---|---|---:|---:|---|---|
| `fountain-1-1-core` | `OK` | `8` | `0` | `False` | **PASS** |
| `fountain-title-page` | `OK` | `2` | `1` (`title_page`) | `False` | **PASS** |
| `fountain-centered-page-breaks` | `OK` | `3` | `1` (`page_break`) | `False` | **PASS** |
| `fountain-unicode` | `OK` | `6` | `0` | `False` | **PASS** |
| `fountain-notes-sections-boneyard` | `OK` | `6` | `1` (`boneyard`) | `False` | **PASS** |
| `fountain-dual-dialogue` | `OK` | `5` | `0` | `True` | **PASS** |
| `fountain-forced-elements` | `OK` | `5` | `0` | `False` | **PASS** |

---

## 3. Application Integration Notes
- **FDX Strict XML Zero-Dependency Engine:** Implemented `parseXmlStrict()` directly in pure JavaScript (stack tag matcher, attribute syntax checks, entity decoding, CDATA/comment handling) so Node.js 20 and browsers detect malformed FDX XML (`MALFORMED_XML` + `LINT_FDX_XML`) identically to Python `xml.etree.ElementTree.fromstring()` with `0` extra npm packages.
- **UI & Import Upgrades:** Integrated into `frontend/src/screens/intelligenceSelector.js` (Fountain/FDX/txt file import), `frontend/src/screens/editor.js` (forced Fountain clipboard prefixes `.` `!` `@` `>` `#` `=` `[[...]]`), and `POST /api/screenplay/:id/lint`.
