# SCRIPTORA

SCRIPTORA is a browser-based screenwriting, narrative intelligence, pre-production planning, and storyboard studio web application.

SCRIPTORA is a browser-based screenwriting, narrative intelligence, pre-production planning, and storyboard studio web application.

In production on GitHub Pages (`.github/workflows/deploy.yml`), SCRIPTORA builds with `VITE_DATA_MODE=cloud` connected to the Render backend API (`https://scriptora-vbxx.onrender.com/api`) for permanent multi-provider user accounts (**Email & Password**, **Google Authentication**, and **Firebase Phone OTP**). When running locally without `VITE_DATA_MODE=cloud`, it also supports **Local-First Workspace Mode** (`VITE_DATA_MODE=local`) backed by browser IndexedDB (`scriptora_local_v1`).

## Key Features

- **Screenplay Studio**: A4-paginated screenplay editor with scene headings, action, character, dialogue, parentheticals, transitions, title page editor, undo/redo, version snapshots, and PDF export.
- **Local-First IndexedDB Persistence**: Automatic browser-profile isolation via IndexedDB (`kv`, `scripts`, `screenplays`, `versions`, `storyboards`, `storyboardBlobs`, `storyboardRecycleBin`, `productionData`, `intelligence`) with binary `Blob` storage for storyboard images and JSON backup export/restore.
- **Narrative Intelligence**: Local scene telemetry, character metrics, pacing indicators, and contextual writing assistance.
- **Production Hub**: Scene breakdowns, shooting schedules, call sheets, and production reports.
- **Storyboard Studio**: Multi-workflow storyboard frame creation, AI image generation via Pollinations FLUX.1 (saved directly into IndexedDB binary blobs), uploaded reference/frame images, frame history, and PDF/image export.

## Technology Stack

- **Frontend**: Vanilla ES Modules, Vite, Tailwind CSS, IndexedDB (`scriptora_local_v1`), Web Crypto API, PDF export utilities
- **Storyboard Generation**: Pollinations FLUX.1 image endpoint (`image.pollinations.ai`) persisted locally as binary `Blob` records
- **Permanent Multi-Provider Accounts (`VITE_DATA_MODE=cloud`)**: Canonical user accounts with durable relational provider linking across Email/Password (`scrypt`), Firebase Google Sign-In, and Firebase Phone OTP, plus explicit conflict-safe account linking and rotated refresh-token sessions.
- **Cloud Backend & Persistence**: Node.js (`backend/`), Supabase Storage / PostgreSQL (`pg`), and Firebase Auth ID token verification (`scriptora-1801`).
- **Deployment**: GitHub Pages (`.github/workflows/deploy.yml` builds with `VITE_DATA_MODE=cloud`), Render Web Service (`render.yaml`).

## Project Structure

```text
SCRIPTORA/
├── .github/workflows/    # GitHub Pages build & deploy workflow (VITE_DATA_MODE=cloud)
├── backend/              # Node.js API server & canonical auth registry
│   ├── app/              # Server routes, auth, storage, and services
│   ├── db/               # PostgreSQL schema & 001_canonical_auth_accounts.sql migration
│   └── tests/            # Backend unit and isolation tests
├── frontend/             # Vite + Tailwind CSS frontend application
│   ├── .env.example      # Frontend environment template (VITE_DATA_MODE, VITE_API_URL, Firebase)
│   └── src/
│       ├── assets/       # Static visual assets
│       ├── components/   # Reusable UI header, nav, and toast components
│       ├── screens/      # Editor, workspace, production, storyboard, intelligence, profile
│       ├── services/     # dataMode, firebase, localDatabase, localRepository, api, pdfExport
│       ├── state/        # Application state store
│       └── utils/        # Prompt/style helpers, popup positioning, brand assets
├── tests/                # Verification scripts for auth, editor, storyboard, and local isolation
├── package.json          # Root scripts (dev:frontend, dev:backend, build, test:backend)
└── render.yaml           # Render Web Service blueprint
```

## Getting Started

### Prerequisites

- Node.js 20+ and npm

### Installation

```bash
npm install
npm --prefix frontend install
npm --prefix backend install
```

### Environment Configuration

Copy the environment template if you want to customize frontend settings:

```bash
cp frontend/.env.example frontend/.env
```

Key frontend environment variable:

- `VITE_DATA_MODE=local` *(default when unset)* — keeps all workspace data strictly in the user's browser profile via IndexedDB, disabling automatic Render/Firebase/Supabase workspace sync.
- `VITE_DATA_MODE=cloud` *(optional)* — re-enables backend API (`VITE_API_URL`) and optional Firebase/Supabase integrations defined in `frontend/.env.example`.

## Running Locally

Start the frontend development server in Local Workspace mode (no backend required):

```bash
npm run dev:frontend
```

Build the production frontend bundle:

```bash
npm run build
```

Run tests:

```bash
npm run test:backend
node tests/test-local-indexeddb-mode.mjs
```

### Cloud Production Setup (`VITE_DATA_MODE=cloud`)

To run the backend server alongside a `VITE_DATA_MODE=cloud` frontend:

```bash
cp backend/.env.example backend/.env
npm run dev:backend
```

For relational canonical identity persistence (`scriptora_users`, `scriptora_auth_identities`, `scriptora_sessions`, `scriptora_identity_conflicts`), apply [`backend/db/migrations/001_canonical_auth_accounts.sql`](backend/db/migrations/001_canonical_auth_accounts.sql) in the Supabase SQL Editor (or against `AUTH_DATABASE_URL` / `DATABASE_URL`) and configure Supabase Storage (`SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`) or Postgres in Render.

## Backup & Data Portability

In Local Workspace mode, each browser profile keeps its own private IndexedDB database. From **Profile > Local IndexedDB Storage**, users can:

- **Export Workspace Backup** (`scriptora-local-workspace-backup` JSON including embedded storyboard images)
- **Import / Restore JSON Backup** with schema validation
- **Reset Local Workspace** to clear all locally stored projects on that browser profile

## License

ISC
