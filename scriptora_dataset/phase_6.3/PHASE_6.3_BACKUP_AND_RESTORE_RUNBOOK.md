# SCRIPTORA — Phase 6.3 Backup and Restore Runbook

## 1. Current Verified Persistence Mechanism (`backend/app/db/cloudStore.js`)
- **Primary Mode (when `DATABASE_URL` is Postgres URI):** PostgreSQL JSONB script-shard persistence (`pg`).
- **Fallback Mode (when `SUPABASE_URL` + `SUPABASE_SERVICE_ROLE_KEY` set):** Supabase Private Storage JSONB shards (`storyboards/_db/...`).
- **Test Mode:** In-memory isolation (`NODE_ENV=test`).

## 2. Verified Backup & Restore Status
- **Isolated Local Shard Drill (`test-phase6-3-security-reliability.mjs`):** **Verified (`PASS`)** — full script + screenplay (`revision=2`) + `planningBeats` shard exported to JSON, database reset, and restored cleanly via `hydrateScriptPayload()` with 100% fidelity.
- **Production Automated Backups / PITR:** **UNVERIFIED / BLOCKED** (automated Supabase daily backup / PITR retention depends on the live Supabase project plan tier and dashboard configuration; cannot be verified from repo code alone).
- **RPO / RTO:** Not invented — must be set by the operator based on Supabase plan tier and Render service SLA.

## 3. Safe Restore Procedure (Isolated Staging First)
1. Provision an isolated staging Postgres/Supabase instance (`DATABASE_URL` / `SUPABASE_URL` + `SUPABASE_SERVICE_ROLE_KEY` — never overwrite production directly).
2. Restore the PostgreSQL dump (`pg_restore`) or Supabase storage `_db/` shard snapshot into staging.
3. Run `ensureDbReady()` / `GET /api/health` and verify `db.scripts.length`, `screenplay.revision`, and `planningBeats` integrity on representative accounts before any production cutover.
