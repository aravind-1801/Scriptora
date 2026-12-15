# Deployment Guide

SCRIPTORA deploys its frontend and backend independently.

## Frontend — GitHub Pages

- **Workflow:** `.github/workflows/deploy.yml`
- **Trigger:** Push to `main` or manual `workflow_dispatch`.
- **Build Command:** `npm --prefix frontend run build` (with `BASE_URL=/Scriptora/`).
- **Artifact:** `frontend/dist` (includes `404.html` SPA fallback and `frontend/public/` static assets).

## Backend — Render

- **Configuration:** `render.yaml`
- **Service Root (`rootDir`):** `backend`
- **Build Command:** `npm install`
- **Start Command:** `npm start` (`node app/server.js`)
- **Health Check:** `/api/health`
- **Required Production Env Vars:** `NODE_ENV=production`, `JWT_SECRET`, `CLOUD_STORE_BACKEND=supabase-storage`, `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`, `AUTH_DATABASE_URL`, `FRONTEND_URL`, `CORS_ORIGINS`.

## Optional Static Hosting — Vercel

- **Configuration:** `vercel.json`
- **Build Command:** `cd frontend && npm install && npm run build`
- **Output Directory:** `frontend/dist`
