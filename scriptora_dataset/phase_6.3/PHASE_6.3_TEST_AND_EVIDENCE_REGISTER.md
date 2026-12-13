# SCRIPTORA — Phase 6.3 Test and Evidence Register

| Test / Suite | Exact Command | Expected | Actual Result | Status |
| :--- | :--- | :--- | :--- | :---: |
| **Frontend Build** | `npm --prefix frontend run build` | Clean Vite build | Built 84 modules (`dist/index.html` + `404.html`) | **PASS** |
| **Phase 6.3 Security & Reliability** | `node tests\test-phase6-3-security-reliability.mjs` | All security, concurrency, logger, backup-drill, and legal checks pass | `passed=4, failed=0` (logger redaction, rate limit + anti-spoofing + reset + live `429`, security headers + CSP + `no-store`, `400` malformed JSON, `409` screenplay concurrency, `403` cross-user isolation, isolated JSONB backup/restore, legal routes) | **PASS** |
| **Backend Full Suite** | `npm --prefix backend test` | All backend integration, isolation, clean-slate, P2 parity & Phase 5.2 tests pass | `exit 0` (`37` integration, `25` isolation, clean-slate, `88/88` P2 parity, `52/52` Phase 5.2; 120-scene `37.06ms`) | **PASS** |
| **Phase 5.8 Sync & Unicode PDF** | `node tests\test-phase5-8-closure.mjs` | Sync lifecycle & multilingual PDF pass | `passed=2, failed=0` | **PASS** |
| **Phase 6.2 UI/UX Chrome E2E** | `node tests\test-phase6-2-ui-ux.mjs` | 16/16 Chrome checks across 8 viewports pass | `passed=16, failed=0` | **PASS** |
| **Phase 5.3 Browser E2E** | `node tests\test-phase5-3-browser-e2e.mjs` | 23/23 Chrome E2E checks pass | Executed in `task-5755` | **PASS** (verify log) |
| **Live Production Supabase PITR Restore** | N/A (requires production credentials & isolated staging DB) | Verify Supabase automated backup restore | Not run against live production | **BLOCKED** |
