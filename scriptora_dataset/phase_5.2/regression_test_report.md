# SCRIPTORA — Regression & Verification Test Report (Phase 5.2)

**Execution Timestamp:** `2026-12-08` (after final edit to `backend/package.json` and full codebase)  
**All Suites Exit Code:** `0` (`0` failed, `0` skipped)

---

## 1. Test Execution Matrix

| Suite Command / Script | Scope Covered | Result |
|---|---|---|
| `node backend/tests/test-p2-parity.mjs` | `81` commercial element-labelled cases (`72` `ds_28` CC0 + `9` `ds_30` MIT FDX) + `7` `ds_30` MIT Fountain structural fixtures compared against frozen Python P2 outputs (`v1.0.0`). | **PASS (`88 / 88` JS-to-Py parity; `77 / 81` exact match = `0.950617`, `0.964286` micro-F1)** |
| `node backend/tests/test-phase5-2-deterministic-intelligence.mjs` | Engine byte-identity (`5` files), Fountain/FDX/empty/malformed parsing, screenplay metrics, pacing runs, cue-typo continuity, grounded production extraction & zero-invention checks, `mlInferenceAdapter` blocklist, hash invalidation, Q&A boundaries, live HTTP `401`/`403`/`200` + ownership isolation + non-destructive breakdown merge + `120`-scene benchmark. | **PASS (`52 / 52` passed, `0` failed; `120` scenes in `15.58 ms`, RSS delta `4.43 MB`)** |
| `node backend/tests/test.js` | Core Auth, Scripts CRUD, Collaboration, E2EE, Storyboard generation/recycle bin, Account deletion. | **PASS (`37 / 37`)** |
| `node backend/tests/test-two-account-isolation.js` | Multi-user isolation & collaboration role enforcement across scripts/storyboards. | **PASS (`25 / 25`)** |
| `node backend/tests/test-clean-slate-fresh-user.js` | Zero-seed new user guarantees (`analysisScores.overall === 0`, empty intel `overall === 0`, empty production workspaces, tenant isolation). | **PASS (`24 / 24`)** |
| `node backend/tests/test-pdf-import-engine.mjs` | Multi-page PDF structurer, Tesseract OCR, validation errors. | **PASS (`5 / 5` groups)** |
| `node backend/tests/test-preproduction-recycle-bins.mjs` | Breakdown, Schedule, Call Sheets independent recycle bins & multi-user isolation. | **PASS (`6 / 6` stages)** |
| `node backend/tests/test-workspace-recycle-bin.mjs` | Cascade delete & restore preserving connected items. | **PASS (`6 / 6` stages)** |
| `node tests/test-editor-features.js` | Editor character extensions, name cleaning, parentheticals, A4 CSS, autocomplete/element bar hooks. | **PASS (`5 / 5`)** |
| `npm --prefix frontend run build` | Production Vite 5.4.11 ESM bundle transformation & asset generation. | **PASS (`79` modules built in `7.94s`)** |

---

## 2. Measured Performance & Render Free Tier Budget Observations
- **120-Scene Full Deterministic Pipeline Benchmark (`test-phase5-2-deterministic-intelligence.mjs`):**
  - Input: `120` scenes, `4,680` words (`720` extracted breakdown elements + full analytics + P2 lint).
  - Measured Wall-Clock Latency: **`15.58 ms`** (well below single-request event-loop risk).
  - Process RSS Before -> After: **`69.17 MB` total (`+4.43 MB` delta)**, comfortably inside Render Free Tier's `512 MB` RAM envelope with zero new native or Python processes.
- **Extra Production Build Footprint:** Zero new runtime npm packages installed (`backend/package.json` and `frontend/package.json` added `0` dependencies).
