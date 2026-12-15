# SCRIPTORA Backend

Node.js (>= 20) native `node:http` REST API service for SCRIPTORA.

---

## Architecture

- **Runtime:** Node.js >= 20 (ES Modules, no Express)
- **Entry Point:** `app/server.js` (delegating to modular route handlers under `app/routes/`)
- **Services:** `app/services/` (`scriptService`, `screenplayService`, `proposalService`, `collaborationService`, `intelligenceService`, `productionService`, `planningService`, `storyboardService`, `exportService`, `pdfImportService`)
- **Persistence:** `app/models/db.js` + `app/db/cloudStore.js` & `app/db/identityStore.js` (PostgreSQL `pg` + Supabase Storage shards, with local JSON fallback in development/test)
- **Security:** JWT HS256 (`app/auth/authService.js`), `owner_id` & role isolation, CORS (`app/middleware/cors.js`), rate limiting (`app/middleware/rateLimiter.js`), security headers (`app/middleware/securityHeaders.js`)
- **Health Endpoint:** `GET /api/health`

---

## Environment Variables

Copy `backend/.env.example` to `backend/.env`:

| Variable | Description | Default |
|---|---|---|
| `PORT` | HTTP server port | `8000` |
| `NODE_ENV` | `development`, `test`, or `production` | `development` |
| `FRONTEND_URL` | Primary allowed frontend origin | `http://localhost:3000` |
| `CORS_ORIGINS` | Comma-separated allowed CORS origins | `http://localhost:3000,http://localhost:5173` |
| `JWT_SECRET` | HS256 signing secret (required in production) | Dev fallback only |
| `CLOUD_STORE_BACKEND` | `supabase-storage` in production | Local fallback |
| `SUPABASE_URL` | Supabase project URL | — |
| `SUPABASE_SERVICE_ROLE_KEY` | Supabase service role key | — |
| `AUTH_DATABASE_URL` | PostgreSQL connection string for identity/shard persistence | — |

---

## Commands

```bash
# Install dependencies
npm --prefix backend install

# Start server
npm --prefix backend start

# Watch mode (development)
npm --prefix backend run dev

# Run backend test suite
npm --prefix backend test
```

---

## Render Deployment

Configured via `render.yaml` with `rootDir: backend`, `buildCommand: npm install`, `startCommand: npm start`, and `healthCheckPath: /api/health`.
