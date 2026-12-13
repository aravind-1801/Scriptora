# SCRIPTORA — Deterministic Production Extraction Quality Report (Phase 5.3)

**Test Suite:** [test-phase5-3-parser-extraction.mjs](file:///C:/Users/DELL/Desktop/SCRIPTORA/backend/tests/test-phase5-3-parser-extraction.mjs) (`Workstream F`)  
**Implementation:** [productionExtractor.js](file:///C:/Users/DELL/Desktop/SCRIPTORA/backend/app/services/deterministic/productionExtractor.js)

---

## 1. Synthetic Ground-Truth Corpus Evaluation (`3` Multi-Scene Scripts, `22` Ground-Truth Items)

*Disclaimer: Ground truth was authored independently over synthetic multi-scene scripts (`eval_harbor`, `eval_quiet_cafe`, `eval_action_stunt`) to evaluate deterministic extractor mechanics. Synthetic-corpus scores measure rule behavior and must NOT be extrapolated as real-world feature-film production extraction accuracy.*

| Metric | Measured Result |
|---|---|
| Ground-Truth Items | `22` |
| Extracted Items | `22` |
| True Positives (`TP`) | `21` |
| False Positives (`FP`) | `1` |
| False Negatives (`FN`) | `1` |
| **Precision / Recall / F1** | **`0.9545` / `0.9545` / `0.9545`** |
| **Uncertain Rate (`status='Needs Review'`)** | **`0.6364`** (`14 / 22` flagged uncertain for human review) |
| **Duplicate Extractions** | **`0`** |
| **Originating Scene & Snippet Accuracy** | **`1.0000` (`100%`)** |

### Per-Category Breakdown
- `Locations`: `TP=4, FP=0, FN=0`
- `Cast`: `TP=4, FP=0, FN=0`
- `Vehicles`: `TP=2, FP=0, FN=0`
- `Costumes`: `TP=1, FP=0, FN=0`
- `Practical FX`: `TP=5, FP=0, FN=0`
- `Animals`: `TP=2, FP=0, FN=0`
- `Props`: `TP=3, FP=1, FN=1`

---

## 2. Error Analysis & Boundary Preservations
- **False Positive (`1`):** In `"rain beats the glass"`, the `Props` gazetteer matched `"glass"` (ambiguous architectural surface vs drinking glass), automatically flagged `uncertain: true` + `status: 'Needs Review'` so coordinators review it before confirming.
- **False Negative (`1`):** `"ledger"` was absent from the fixed `Props` gazetteer list (`notebook`, `folder`, `journal`, `diary` exist, `ledger` did not). Intentionally kept rule-based rather than overfitting to test cases.
- **Human Override Safety:** Verified in both `test-phase5-2-deterministic-intelligence.mjs` and Chrome E2E (`test-phase5-3-browser-e2e.mjs`) that manual edits and `Confirmed` items (`isHumanConfirmed: true`) are preserved without duplication across repeated runs.
