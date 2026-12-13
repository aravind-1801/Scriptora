# SCRIPTORA — Phase 6.3 Implementation Report

1. **Rate Limiter (`backend/app/middleware/rateLimiter.js`, `server.js`):**
   - Route-specific policies (`auth_strict`, `heavy_ops`, `api_general`) preserving normal autosave and offline sync replay.
   - `resolveClientIp(req)` ignores `X-Forwarded-For` unless `TRUST_PROXY=true` or `RENDER=true`.
   - Honest multi-instance limitation: in-memory Map is single-instance; horizontal scaling requires shared Redis/Postgres backing.
2. **HTTP Security Headers & API CSP (`backend/app/middleware/securityHeaders.js`, `server.js`):**
   - Emits `X-Content-Type-Options`, `X-Frame-Options`, `Referrer-Policy`, `Permissions-Policy`, strict API `Content-Security-Policy`, production `Strict-Transport-Security`, and `no-store` cache headers on `/auth/*`.
   - Note: Frontend static assets hosted on GitHub Pages (`frontend/index.html`) rely on `cdn.tailwindcss.com` and Google Fonts/GSI; enforcing strict script-src CSP without `unsafe-inline` on GitHub Pages requires compiling Tailwind at build time and configuring host headers.
3. **Privacy-Conscious Structured Logger (`backend/app/utils/logger.js`, `server.js`):**
   - Adds `X-Request-Id` correlation IDs and `sanitizeForLog()` redacting `password`, `token`, `jwt`, `e2ee`, `screenplay`, `scenes`, `dialogue`, `content`, and `blocks`.
   - Adds startup `JWT_SECRET` length check in `production` plus `unhandledRejection` / `uncaughtException` handlers.
4. **Screenplay Optimistic Concurrency (`screenplayService.js`, `server.js`, `api.js`, `editor.js`):**
   - `saveScreenplay` increments `revision` atomically and rejects stale `expectedRevision` with HTTP `409` (`STALE_REVISION`, `serverRevision`, `serverScreenplay`) only after `Editor` access authorization passes.
   - `editor.js` `showScreenplayConflictModal()` preserves unsaved local work and lets the writer download a local JSON backup, reload server revision, or force overwrite.
5. **Legal Pages (`frontend/src/screens/legal.js`, `router.js`, `profile.js`):**
   - Public `/privacy` and `/terms` routes linked from Profile settings, accurately describing IndexedDB, PostgreSQL/Supabase, GitHub Pages, Render, and consent-gated E2EE scope.
