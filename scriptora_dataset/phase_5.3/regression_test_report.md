# SCRIPTORA — Phase 5.3 Full Regression Test Report

**Latest Full Execution:** Run cleanly after ALL final security, XML parser, round-trip, and offline sync fixes (`Exit Code: 0`, `0` skipped, `0` failed).

---

## 1. Executed Test & Build Summary

| Suite | Scope | Measured Result |
|---|---|---|
| `npm --prefix backend test` | `test.js` (`37/37`), `test-two-account-isolation.js` (`25/25`), `test-clean-slate-fresh-user.js` (`24/24`), `test-p2-parity.mjs` (`88/88` commercial benchmark parity), `test-phase5-2-deterministic-intelligence.mjs` (`52/52`) | **PASS (`0` failures)** |
| `node backend/tests/test-phase5-3-security-xml-input.mjs` | API auth/isolation across 7 routes, XXE/Billion-Laughs/nesting/null/oversized XML, ReDoS, malformed JSON `400`, >5MB `413` | **PASS (`23 / 23`)** |
| `node backend/tests/test-phase5-3-parser-extraction.mjs` | Fountain & FDX round-trip (`0` content loss), DualDialogue FDX preservation, synthetic extraction Precision/Recall/F1 (`0.9545`) | **PASS (`19 / 19`)** |
| `node backend/tests/test-phase5-3-performance.mjs` | `10`–`500` scene multi-run latency/RSS + `10` concurrent API requests (`66.64 ms`, Peak RSS `98.55 MB`) | **PASS** |
| `node backend/tests/test-pdf-import-engine.mjs` | PDF import layout structurer + Tesseract OCR + validation errors | **PASS (`5 / 5`)** |
| `node backend/tests/test-preproduction-recycle-bins.mjs` | Breakdown, Schedule, Call Sheets independent recycle bins | **PASS (`6 / 6`)** |
| `node backend/tests/test-workspace-recycle-bin.mjs` | Cascade delete & restore preserving connected screenplay data | **PASS (`6 / 6`)** |
| `node tests/test-editor-features.js` | Character extensions, name cleaning, parentheticals, A4 geometry, Editor hooks | **PASS (`5 / 5`)** |
| `node tests/test-phase5-3-browser-e2e.mjs` | Real Headless Chrome CDP: Auth/User A-B isolation, Fountain import, Editor persistence, Dashboard/Vectors/Unsupported states, Breakdown Auto-Extract & confirm preservation, `360x800`–`1366x768` viewports, offline edit preservation, `0` runtime errors | **PASS (`23 / 23`)** |
| `npm --prefix frontend run build` | Vite `5.4.21` production bundle (`79` modules transformed, `dist/index.html` + `dist/404.html` generated in `6.56s`) | **PASS** |
