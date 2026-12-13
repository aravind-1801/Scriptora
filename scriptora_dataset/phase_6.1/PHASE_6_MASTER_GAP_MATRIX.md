# SCRIPTORA — Phase 6 Master Gap Matrix (Phases 6.2–6.10)

**Totals:** `COMPLETE`: **8** | `PARTIAL`: **6** | `UNVERIFIED`: **1** | `MISSING`: **8** | `BLOCKED`: **3** (Total: **26**)

| ID | Phase | Requirement / Finding | Status | Priority | Complexity | Evidence / File Paths | Remaining Gap & Action | Dependencies |
| :-: | :-: | :--- | :--- | :-: | :-: | :--- | :--- | :--- |
| `6.2.1` | 6.2 | Auth, Workspace, A4 Editor & Mobile Layout | `COMPLETE` | P1 | Low | `editor.js`, `workspace.js`, `test-phase5-3-browser-e2e.mjs` (23/23) | Preserve existing layout & workflows | None |
| `6.2.2` | 6.2 | Accessibility (ARIA live regions & modal focus traps) | `PARTIAL` | P1 | Medium | `popupPosition.js`, `editor.js`, `planning.js` | Add ARIA live status & keyboard focus traps | `6.2.1` |
| `6.2.3` | 6.2 | First-Time Writer Onboarding & Empty-State Polish | `PARTIAL` | P2 | Low | `welcome.js`, `workspace.js`, `test-clean-slate-fresh-user.js` | Add non-intrusive clean-slate quickstart tips | `6.2.1` |
| `6.3.1` | 6.3 | HS256 JWT, Owner Isolation, E2EE & Planning Offline Sync | `COMPLETE` | P0 | Low | `authService.js`, `planningSync.js`, `test-phase5-8-closure.mjs` | Preserve & keep regression tests green | None |
| `6.3.2` | 6.3 | API Rate Limiting & Auth Brute-Force Lockout | `MISSING` | P0 | Medium | `backend/app/server.js` (0 rate-limit matches) | Implement per-IP/account sliding-window limiter | None |
| `6.3.3` | 6.3 | HTTP Security Headers (`CSP`, `X-Frame-Options`, `nosniff`) | `MISSING` | P0 | Low | `backend/app/server.js`, `cors.js` | Emit standard security headers on responses | None |
| `6.3.4` | 6.3 | Screenplay Save Concurrent-Edit Conflict Guard (`409`) | `PARTIAL` | P1 | Medium | `screenplayService.js`, `planningService.js` | Port `expectedUpdatedAt` `409` check to screenplay saves | `6.3.1` |
| `6.4.1` | 6.4 | Deterministic P2 Parsing, Linting, Telemetry, Breakdown & Q&A | `COMPLETE` | P1 | Low | `backend/app/services/deterministic/*`, `test-phase5-2-*.mjs` (52/52) | Preserve byte-identical FE/BE engine | None |
| `6.4.2` | 6.4 | Deterministic Prop/Character Continuity & Scene Matrix | `PARTIAL` | P2 | Medium | `screenplayAnalytics.js`, `productionExtractor.js` | Add deterministic scene-by-scene character/prop matrix | `6.4.1` |
| `6.4.3` | 6.4 | Predictive Emotion, Theme & Turning-Point Intelligence | `BLOCKED` | P2 | Very High | `mlInferenceAdapter.js`, `phase_5.5/task_specific_dataset_readiness.md` | Postponed until licensed scripts + gold labels exist | `6.5.2`, `6.5.3` |
| `6.5.1` | 6.5 | Clean-Room Governance & Fail-Closed `mlInferenceAdapter` | `COMPLETE` | P0 | Low | `mlInferenceAdapter.js`, `test-phase5-6-consolidation.mjs` (7/7) | Preserve strict Tier A–E & Phase 4 isolation | None |
| `6.5.2` | 6.5 | Modern Live-Action Screenplay Licensing (`0` cleared) | `BLOCKED` | P1 | Very High | `phase_5.5/phase5_5_manifest.json` (`tier_a=138` animated TV) | External legal licensing / commissioned scripts required | External |
| `6.5.3` | 6.5 | Human Dual-Annotation Pilot Execution & IAA (`0` batches) | `BLOCKED` | P1 | High | `phase_5.5/annotation_pilot_package/`, `phase_5.6/ANNOTATION_READINESS_STATUS.md` | Manual dual-annotator execution required | External / `6.5.2` |
| `6.6.1` | 6.6 | Breakdown, Call Sheets, Schedule, Sides, Storyboard, Planning, Exports | `COMPLETE` | P1 | Low | `frontend/src/screens/production/*`, `exportService.js` | Preserve & maintain parity | None |
| `6.6.2` | 6.6 | Pre-Production Budgeting & Cost Estimation Module | `MISSING` | P2 | High | `frontend/src/screens/production/` (no budget module) | Implement user-authored department budget & CSV/PDF export | `6.6.1` |
| `6.6.3` | 6.6 | Screenplay Edit -> Schedule / Call-Sheet Delta Sync | `PARTIAL` | P2 | Medium | `productionService.js`, `breakdown.js` | Surface stale-scene indicators & safe non-destructive sync | `6.6.1` |
| `6.7.1` | 6.7 | Invitations, Join Codes, RBAC & Security Audit Log | `COMPLETE` | P1 | Low | `collaborationService.js`, `collaborators.js`, `test.js` | Preserve existing RBAC & E2EE key rotation | None |
| `6.7.2` | 6.7 | Threaded Margin Comments & Script-Doctor Suggestions | `MISSING` | P1 | High | `collaborationService.js` (`comments.create`), `editor.js` (notes only) | Implement comment threads & suggestion accept/reject | `6.7.1`, `6.3.4` |
| `6.7.3` | 6.7 | Real-Time Co-Editing (WebSocket / Presence / CRDT) | `MISSING` | P2 | Very High | `backend/app/server.js` (0 WS/SSE matches) | Implement presence/locking or scoped SSE/WS if needed | `6.7.1`, `6.3.4` |
| `6.8.1` | 6.8 | Deterministic Runtime (`18.93ms`/120 scenes) & GitHub Pages CI | `COMPLETE` | P1 | Low | `deploy.yml`, `test-phase5-2-*.mjs` | Preserve CI pipeline | None |
| `6.8.2` | 6.8 | Frontend Route-Level Code Splitting (`1.35 MB` main chunk) | `PARTIAL` | P2 | Medium | `frontend/src/router.js`, `vite build` output | Dynamic `import()` for heavy production/PDF/editor routes | `6.2.1` |
| `6.8.3` | 6.8 | Production Monitoring, Structured Logging & DB Backup Drill | `MISSING` | P0 | Medium | `backend/app/server.js`, `db.js` | Add `/api/health` readiness, structured error logs & backup runbook | `6.3.2` |
| `6.9.1` | 6.9 | Automated Unit, Isolation, Parity, Sync, Unicode PDF & E2E Suites | `COMPLETE` | P1 | Low | `tests/test-phase5-*.mjs`, `backend/tests/*` | Add automated tests for new 6.2–6.8 modules | None |
| `6.9.2` | 6.9 | Real-Writer Usability Testing (UAT) & Accessibility Audit | `UNVERIFIED` | P1 | Medium | No human UAT records in repo | Conduct structured writer UAT & keyboard/screen-reader audit | `6.2.2` |
| `6.10.1` | 6.10 | User-Facing Privacy Policy, Terms of Service & Consent Docs | `MISSING` | P0 | Medium | `frontend/src/screens/` (no legal pages) | Draft & publish Privacy Policy, Terms, and E2EE disclosure | `6.3.2`, `6.3.3` |
| `6.10.2` | 6.10 | In-App User Guide, Ops Runbook, Release Notes & Rollback Plan | `MISSING` | P1 | Low | `README` / `docs` incomplete for Phase 5.7–5.8 features | Write user help, ops/rollback runbook, and v1.x release notes | `6.9.1`, `6.10.1` |
