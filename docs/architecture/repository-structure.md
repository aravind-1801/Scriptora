# SCRIPTORA Repository Structure

```text
SCRIPTORA/
├── .github/workflows/       # GitHub Actions (GitHub Pages frontend build & deploy)
├── frontend/
│   ├── public/              # Static PWA manifests, icons, brand & storyboard/style assets
│   ├── src/
│   │   ├── components/      # Shared UI components (header, bottomNav, modals, toast, review)
│   │   ├── engine/          # Frontend entry wrappers re-exporting @scriptora/screenplay-core
│   │   ├── features/        # Feature-oriented modules (e.g., editor/)
│   │   ├── screens/         # Route screens & compatibility facades
│   │   ├── services/        # API client/modules, crypto, IndexedDB, PDF import/export, theme
│   │   ├── state/           # Reactive global store (store.js)
│   │   └── utils/           # Diff/merge, diagnostics, pagination, sync, collab activity tracker
│   ├── index.html
│   ├── package.json
│   └── vite.config.js
├── backend/
│   ├── app/
│   │   ├── auth/            # JWT & script access authorization (authService.js)
│   │   ├── db/              # Cloud shard & identity stores (Supabase Storage + PostgreSQL)
│   │   ├── middleware/      # CORS, rate limiting, security headers
│   │   ├── models/          # In-memory & shard-backed DB state (db.js)
│   │   ├── routes/          # Modular HTTP route handlers
│   │   ├── services/        # Business logic & deterministic engine wrappers
│   │   ├── utils/           # Structured logger & HTTP request/response helpers
│   │   └── server.js        # HTTP server composition & bootstrap
│   ├── tests/               # Backend unit & integration tests
│   └── package.json
├── shared/
│   └── screenplay-core/     # Pure, environment-independent screenplay parser, rules & analytics
├── tests/                   # Organized test suites (unit, integration, e2e, visual)
├── docs/                    # Architecture, development, deployment & ML phase documentation
├── package.json             # Root scripts
├── render.yaml              # Render backend deployment spec
└── vercel.json              # Optional Vercel static deployment spec
```

## Where to Add New Code

- **New Backend Endpoints:** Add a route module in `backend/app/routes/` and delegate business logic to `backend/app/services/`.
- **New Frontend API Calls:** Add resource functions under `frontend/src/services/api/` and re-export via `frontend/src/services/api.js`.
- **Shared Pure Screenplay Logic:** Place browser/Node-agnostic parsing, validation, or analytics in `shared/screenplay-core/src/`.
- **Tests:** Place isolated logic tests in `tests/unit/`, API/DB tests in `tests/integration/`, multi-user browser flows in `tests/e2e/`, and UI/responsive/theme checks in `tests/visual/`.
