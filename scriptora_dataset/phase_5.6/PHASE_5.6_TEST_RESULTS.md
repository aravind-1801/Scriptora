# SCRIPTORA — Phase 5.6 Test Results

All checks below were executed after the final Phase 5.6 code edits.

| Check / Suite | Exact Command | Result | Key Observations |
|---|---|---|---|
| **Frontend Production Build** | `npm --prefix frontend run build` | **PASS** (`5.90s`) | Vite 5.4.21 built 79 modules cleanly (`dist/index.html` + `dist/404.html`). |
| **Backend Full Suite** | `npm --prefix backend test` | **PASS** (`exit 0`) | Integration (`37` checks), Two-Account Isolation (`25` checks), Clean-Slate Fresh User, P2 Parity (`88/88` items, `95.06%` exact seq, `96.43%` micro-F1, 5 FE/BE byte-identical files), Phase 5.2 Deterministic Intelligence (`52/52`; 120-scene full pipeline `34.20ms`, `rssTotalMb=69.92`, `rssDeltaMb=4.55`). |
| **Phase 5.6 Consolidation Suite** | `node tests\test-phase5-6-consolidation.mjs` | **PASS** (`7/7`) | Fail-closed manifest/license/tier checks, Tier B blocked for `modern_screenplay_ml`, zero stale roadmap claims in `individualAnalysis.js`, pilot files verified. |
| **Phase 5.5 Qualification Suite** | `node tests\test-phase5-5-qualification.mjs` | **PASS** (`8/8`) | Missing/conflicting/post-1928/IA fail-closed checks, Tier A-E separation, zero `group_id` leakage, `AUTO_SILVER` rejection. |
| **Phase 5.4 Corpus Validation** | `node tests\test-phase5-4-corpus-validation.mjs` | **PASS** (`4/4`) | Zero prohibited assets, valid SHA-256 & schema, `0` cross-split leakage, proportional `Structural Coverage` (`46` on 2-scene stub, `0` on empty). |
| **Phase 5.3 Browser E2E** | `node tests\test-phase5-3-browser-e2e.mjs` | **PASS** (`23/23`) | Playwright live Chromium E2E: auth, Fountain import, `Structural Coverage` = `46`, honest `N/A` badges, auto-breakdown confirmation preservation, mobile/desktop zero overflow (`360x800`–`1366x768`), offline reload persistence, two-user isolation, zero runtime exceptions. |
