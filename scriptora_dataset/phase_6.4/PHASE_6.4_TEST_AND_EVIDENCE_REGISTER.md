# SCRIPTORA — Phase 6.4 Test and Evidence Register

| Suite | Exact Command | Result | Key Observed Evidence |
|---|---|---|---|
| **Frontend Build** | `npm --prefix frontend run build` | **PASS** | Vite 5.4.21 built 85 modules in `9.95s` (`dist/index.html` + `404.html`). |
| **Phase 6.4 Intelligence Suite** | `node tests\test-phase6-4-intelligence.mjs` | **PASS** | `passed=5, failed=0`; FE/BE byte-identical `advancedIntelligence.js` & `screenplayAnalytics.js`; empty script schema; explicit acts, co-occurrence, absence gap, location variants, Tamil/Malayalam dialogue, zero mutation; FDX import; 120-scene runtime `14.13ms`. |
| **Backend Full Suite** | `npm --prefix backend test` | **PASS** | `SUMMARY: passed=52, failed=0`; Integration (`37`), isolation (`25`), clean-slate, P2 parity (`88/88`), 120-scene full pipeline `80.70ms`. |
| **Phase 6.3 Security & Reliability** | `node tests\test-phase6-3-security-reliability.mjs` | **PASS (`4/4`)** | Rate limiting `429`, security headers/CSP, logger redaction, `409` concurrency, backup/restore drill, legal routes. |
| **Phase 5.8 Closure Suite** | `node tests\test-phase5-8-closure.mjs` | **PASS (`2/2`)** | 12 offline sync scenarios + Tamil/Malayalam/Hindi PDF & CSV. |
| **Phase 6.2 UI/UX Chrome E2E** | `node tests\test-phase6-2-ui-ux.mjs` | **PASS (`16/16`)** | 8 viewports zero overflow, modal ARIA/Escape, toast `aria-live`, Production -> Planning. |
| **Phase 5.3 Browser E2E** | `node tests\test-phase5-3-browser-e2e.mjs` | **PASS (`23/23`)** | Full-stack Chrome E2E regression. |
