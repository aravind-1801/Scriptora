# SCRIPTORA — Phase 6.3 Changed Files

## Phase 6.3 New Files
- `backend/app/middleware/rateLimiter.js` — Route-specific HTTP rate limiter with anti-spoofing IP resolution.
- `backend/app/middleware/securityHeaders.js` — HTTP security headers, API CSP, HSTS, and auth `no-store`.
- `backend/app/utils/logger.js` — Request-ID structured JSON logger with sensitive-field redaction.
- `frontend/src/screens/legal.js` — Accessible Privacy Policy (Draft) & Terms of Service (Draft) UI.
- `tests/test-phase6-3-security-reliability.mjs` — Automated Phase 6.3 verification suite.
- `scriptora_dataset/phase_6.3/*.md` — 7 Phase 6.3 engineering deliverables.

## Phase 6.3 Modified Files
- `backend/app/services/screenplayService.js` — Atomic `revision` counter and `expectedRevision` `409 Conflict` check.
- `backend/app/server.js` — Wired rate limiter, security headers, structured logger, `409` screenplay conflict handler, production `JWT_SECRET` startup check, and `unhandledRejection`/`uncaughtException` handlers.
- `frontend/src/services/api.js` — Sends `expectedRevision` / `forceOverwrite` on `saveScreenplay` and propagates `409` conflicts.
- `frontend/src/screens/editor.js` — Updates `currentScreenplay.revision` on save and renders non-destructive `showScreenplayConflictModal()`.
- `frontend/src/router.js` — Registered public `/privacy` and `/terms` routes.
- `frontend/src/screens/profile.js` — Added Legal & Policies links to `/privacy` and `/terms`.

## Pre-Existing Uncommitted Changes Preserved
All pre-existing Phase 5.2–5.8 and Phase 6.2 working-tree files remain intact without commits, pushes, or resets. `mlInferenceAdapter.js` and Phase 3/4/5/6.1/6.2 artifacts remain untouched.
