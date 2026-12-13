# SCRIPTORA — Phase 6.3 Security & Reliability Audit

**Date:** 2026-12-10  
**Scope:** Verification and remediation of Phase 6.1 P0/P1 security, concurrency, monitoring, backup, and legal gaps.

| Area | Before Phase 6.3 | Risk | After Phase 6.3 |
| :--- | :--- | :---: | :--- |
| **API Rate Limiting** | Absent (`0` limiters in `server.js`) | **P0** | Route-specific sliding-window limiter (`auth_strict`: 20/15m, `heavy_ops`: 35/5m, `api_general`: 300/1m) with `429`, `Retry-After`, and anti-`X-Forwarded-For` spoofing (`TRUST_PROXY`). |
| **HTTP Security Headers & CSP** | Absent on Node API responses | **P0** | `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy`, `Permissions-Policy`, API `CSP` (`default-src 'none'; frame-ancestors 'none'`), `HSTS` (production/HTTPS), `Cache-Control: no-store` on `/auth/*`. |
| **Auth & Owner Isolation** | HS256 JWT + `checkScriptAccess` verified | **P0** | Preserved + startup `JWT_SECRET` (`>=16` chars) fail-closed check in `production` + structured `auth_or_access_denied` logging. |
| **Screenplay Save Concurrency** | Last-write-wins overwrite in `screenplayService.js` | **P1** | Atomic `revision` counter + `expectedRevision` `409 Conflict` (`STALE_REVISION`) + non-destructive Editor conflict modal (Download Backup / Reload Server / Force Overwrite). |
| **Error Logging & Monitoring** | Raw `console.error` in `server.js` | **P0** | Privacy-sanitized JSON logger (`logger.js`) with `X-Request-Id` redacting passwords, JWTs, E2EE keys, and screenplay/dialogue text; `unhandledRejection`/`uncaughtException` hooks. External alerting webhook/service remains pending owner choice. |
| **DB Backup & Restore** | Unverified | **P0** | Isolated JSONB shard backup/restore integrity verified locally (`hydrateScriptPayload`); live Supabase PITR/Render backup drill remains **BLOCKED** on production infra access. |
| **Privacy Policy & Terms** | Missing | **P0** | Accessible `/privacy` and `/terms` draft screens implemented (`legal.js`) with explicit `[OWNER TO PROVIDE: ...]` placeholders; legal sign-off pending. |
