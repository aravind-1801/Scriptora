# SCRIPTORA — Current Application Architecture Audit (Ground-Truth Code Inspection)

**Repository:** `C:\Users\DELL\Desktop\SCRIPTORA` (`https://github.com/aravind-1801/Scriptora`)  
**Audit Method:** Direct source inspection of `package.json`, `backend/`, `frontend/`, `render.yaml`, `.github/workflows/deploy.yml`, and `backend/.env.example`.

---

## 1. Actual Technology Stack (Code vs Documentation Correction)

Direct repository inspection establishes a critical architectural fact relative to earlier design assumptions:

- **Frontend Stack:** **NOT React.** Implemented as a **zero-framework Vanilla JavaScript ES Modules SPA** built with **`Vite 5.4.11`** (`frontend/package.json`), Tailwind CSS utilities, Material Symbols icons, `firebase` (`^13.0.0`), and `pdfjs-dist` (`^4.10.38`).
- **Backend Stack:** **NOT Python / FastAPI.** Implemented as a **pure Node.js (`>=20.0.0`) ESM HTTP server** (`backend/app/server.js`, `2,137` lines, `node:http` with zero Express/Fastify dependencies), using `pdf-lib`, `pdfjs-dist`, `pg`, and `tesseract.js`.
- **Deployment Topology:**
  - **Frontend (`production`):** Static build hosted on **GitHub Pages** (`https://aravind-1801.github.io/Scriptora/`) via `.github/workflows/deploy.yml` (with Vercel fallback `vercel.json`), configured via `VITE_API_URL=https://scriptora-vbxx.onrender.com/api`.
  - **Backend (`production`):** Hosted on **Render Free Tier** (`render.yaml`: `runtime: node`, `plan: free`, `healthCheckPath: /api/health`), implying a strict **512 MB RAM budget** and single-process event-loop constraints unless upgraded or paired with an external inference worker.
- **Persistence & Auth:**
  - **Auth & Identity (`backend/app/auth/authService.js`, `identityStore.js`, `backend/db/schema.sql`, `001_canonical_auth_accounts.sql`):** JWT (`HS256`) sessions, Email/Password + OTP + Google OAuth verification, PostgreSQL canonical `auth_accounts` (`AUTH_DATABASE_URL`), strict two-account tenant isolation, and fail-closed production guards.
  - **Cloud Data & Storage (`backend/app/db/cloudStore.js`, `models/db.js`):** Supports PostgreSQL (`pg`) or private Supabase Storage shards (`SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`, bucket `storyboards`) for binary/media and `_db/` state shards; Firebase project (`scriptora-1801`, RTDB URL) configured in `render.yaml` / `firestore.rules` / `database.rules.json` (note `frontend/src/services/firebase.js` currently imports `0` live Firebase SDK modules in its offline-capable wrapper).
  - **Local Mode & E2EE (`localRepository.js`, `crypto.js`, `dataMode.js`):** Full offline IndexedDB / `localStorage` studio parity (`isLocalMode()`) plus client-side AES-GCM encryption and explicit user consent prompts (`promptAIConsentForEncryptedScript`) before sending encrypted drafts to AI features.

```mermaid
flowchart LR
    U["Mobile/Desktop Browser (Vanilla JS + Vite SPA)"] -->|GitHub Pages| UI["Static App (/Scriptora/)"]
    U <-->|Local Mode| IDB["IndexedDB + E2EE (crypto.js)"]
    U <-->|HTTPS + Bearer JWT /api/*| NODE["Node.js 20 HTTP Monolith (Render Free, 512MB)"]
    NODE <--> PG["PostgreSQL (Auth & State)"]
    NODE <--> SUP["Supabase Private Storage (Storyboards/_db)"]
    NODE -.->|Storyboard Image Gen Only| IMG["NVIDIA / OpenAI / Gemini / Stability"]
    NODE -.->|Current Stub| INTEL["intelligenceService.js (Hardcoded Strings)"]
```

---

## 2. Ground-Truth Implementation Status Matrix

| Subsystem / Capability | Source Evidence Inspected | Actual Classification | What Works Today vs Exact Gap |
|---|---|---|---|
| **Authentication & Multi-User Isolation** | `backend/app/auth/authService.js`, `identityStore.js`, `tests/test-two-account-isolation.js` | **Implemented and working** | Full JWT + Google OAuth + OTP + PostgreSQL canonical accounts + role checks (`Owner/Editor/Viewer`). |
| **Dual Persistence (Cloud + Local-First)** | `cloudStore.js`, `models/db.js`, `localRepository.js`, `crypto.js` | **Implemented and working** | Supabase/Postgres cloud shards + offline IndexedDB + script E2EE consent gating. |
| **Block-Based Screenplay Editor & PDF Export** | `frontend/src/screens/editor.js`, `pdfExport.js`, `screenplayService.js` | **Implemented and working** | Interactive block editor (`scene`, `action`, `character`, `dialogue`, `parenthetical`, `transition`, `shot`), undo/redo, pagination, PDF export, clipboard block parsing (`classifyPastedLine`). |
| **Deterministic PDF Screenplay Importer + OCR** | `backend/app/services/pdfImportService.js`, `screenplayPdfStructurer.js` | **Implemented and working** | Geometry + regex block classifier (`SCENE_PREFIX_RE`, `CHARACTER_EXTENSION_RE`, dual dialogue pairing) + `pdfjs-dist` + `tesseract.js` OCR fallback. |
| **Fountain 1.1 & FDX XML Interop Parsing & Linting** | Absent in `backend/` and `editor.js` (only clipboard line heuristics exist) | **Not implemented** | No dedicated Fountain (`#`, `=`, `[[note]]`, `~`, `/*...*/`, `===`, `>.. <`) or FDX XML parser/linter integrated into app yet (validated in offline Python P2 v1.0.0 only). |
| **Pre-Production CRUD (Breakdown, Call Sheets, Schedule)** | `backend/app/services/productionService.js`, `frontend/src/screens/production/{breakdown,callSheets,schedule}.js` | **Implemented and working (Deterministic/Manual)** | Full scene breakdown, resource management, call-sheet publishing, scheduling day cards, audit trail, recycle bin. No ML inference drives tagging yet. |
| **Storyboard Studio Image Generation** | `backend/app/services/storyboardService.js`, `promptBuilder.js`, `storyboard.js` | **Implemented and working** | Async storyboard shot generation via NVIDIA / OpenAI / Gemini / Stability keys (or local `scriptora-concept` SVG/image fallback) + Supabase signed URLs. |
| **Narrative Intelligence Overview & Health Scores** | `frontend/src/screens/intelligenceDashboard.js`, `scriptService.js` (`analysisScores`) | **Prototype** | Renders `0/100` circular gauges & `10` category rows (`Pacing`, `Dialogue`, `Emotion`, `Character Arc`, `Continuity`, `Story Structure`, `Theme`, `Cinema`, `Formatting`, `Production`); scores remain `0` (not computed by backend). |
| **Individual Analysis Vector Screens (10 Categories)** | `frontend/src/screens/individualAnalysis.js` | **Prototype** | Renders static hardcoded SVG graphs (e.g., hardcoded `Scene 14–24` pacing dip narrative) & placeholder vector findings, mixed with simple DOM scene/character list extraction. |
| **Logline & Synopsis AI Generators** | `intelligenceDashboard.js` (`L260-271`), `scriptService.js` | **Implemented but incomplete** | UI button runs `400ms` timeout returning existing static `script.logline` / `script.synopsis` string; no ML/LLM generation endpoint exists. |
| **Intelligence Query / Universal AI Chat** | `backend/app/services/intelligenceService.js` (`L35-52`), `frontend/src/screens/aiChat.js` | **Prototype** | `POST /api/intelligence/query` executes 4 static `if (q.includes(...))` keyword canned responses; no NLP, ML inference, or live LLM text API call exists. |
| **Context Selector (Format, Industry, Genre, Tone)** | `frontend/src/screens/intelligenceContext.js`, `PUT /api/intelligence/:id/context` | **Implemented and working (Metadata only)** | Saves context metadata (`format`, `industry`) per script cleanly, but no scoring engine reads it yet. |
| **ML Model Inference Service & Registry** | Absent in `backend/` and `render.yaml` | **Not implemented** | Zero ML runtime (`onnxruntime-node`, Python FastAPI sidecar, or model registry) in app codebase. |
