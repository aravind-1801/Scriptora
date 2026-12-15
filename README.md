# SCRIPTORA

**Screenplay Studio, Collaboration Platform & Pre-Production Workspace**

SCRIPTORA is a mobile-first, offline-capable screenplay writing and pre-production web application. It combines an A4-paginated screenplay editor with deterministic narrative intelligence, end-to-end encrypted (E2EE) collaboration, proposal review & official revision history, production breakdown/scheduling, and storyboard studio workflows.

---

## Core Capabilities

- **Screenplay Editor:** A4-paginated writing surface, Fountain/FDX import and PDF export, scene navigation, undo/redo, live diagnostics, title page support, and local-first IndexedDB autosave with automatic cloud sync.
- **Collaboration, Review & Official History:** Role-based access (`Owner`, `Editor`, `Viewer`, `Script Doctor`, `Producer`), automatic Editor pending proposals, Owner 3-way conflict resolution, official revision timeline with rollback and personal Recycle Bins, and real-time activity indicators.
- **End-to-End Encryption (E2EE):** Client-side AES-GCM-256 screenplay encryption with ECDH P-256 key wrapping, ciphertext-only server storage, and strict Owner-only export enforcement.
- **Deterministic Narrative Intelligence:** Rule-based screenplay parsing (`P2` formatting rules), structural telemetry, pacing/dialogue/character analytics, continuity checks, and grounded screenplay Q&A.
- **Pre-Production & Storyboard Studio:** Script breakdown, shooting schedules, call sheets, dialogue sides, beat planning / index cards, and storyboard prompt/shot management.
- **Light & Dark Themes:** Reference-accurate dark mode and light mode while preserving the white A4 screenplay document canvas.

---

## Technology Stack

| Layer | Implementation |
|---|---|
| **Frontend** | Vanilla JavaScript (ES Modules), Vite 5.4+, Tailwind CSS utilities, custom CSS tokens |
| **Backend** | Node.js (>= 20) native `node:http` REST API (ES Modules) |
| **Database & Storage** | PostgreSQL (`pg`) + Supabase Storage shard persistence, IndexedDB offline-first cache |
| **Authentication** | JWT HS256 + Firebase Auth (Email, Google OAuth, Phone OTP) |
| **Shared Core** | Pure JavaScript ES modules (`shared/screenplay-core`) for parsing, analytics, and extraction |
| **Frontend Hosting** | GitHub Pages (`frontend/dist`) |
| **Backend Hosting** | Render (`backend` service root) |

---

## Repository Structure

```text
SCRIPTORA/
├── frontend/               # Vite + Vanilla JS ES module client application
├── backend/                # Node.js native HTTP API server, services & persistence
├── shared/screenplay-core/ # Shared pure-JS screenplay parser, rules, analytics & extractor
├── tests/                  # Unit, integration, E2E, and visual/responsive test suites
├── docs/                   # Architecture, development, deployment & ML documentation
├── .github/workflows/      # GitHub Pages build & deployment workflow
├── package.json            # Root workspace scripts
├── render.yaml             # Render backend service configuration
└── vercel.json             # Optional Vercel static frontend configuration
```

See [docs/architecture/repository-structure.md](docs/architecture/repository-structure.md) for the detailed directory layout and module boundaries.

---

## Quick Start

### 1. Install Dependencies

```bash
npm --prefix frontend install
npm --prefix backend install
```

### 2. Configure Environment Variables

Copy `.env.example`, `frontend/.env.example`, and `backend/.env.example` to their `.env` counterparts and populate your local values. Never commit `.env` or secret files.

### 3. Run Locally

```bash
# Start Backend API (default http://localhost:8000)
npm run dev:backend

# Start Frontend Dev Server (default http://localhost:3000, proxies /api -> localhost:8000)
npm run dev:frontend
```

### 4. Build & Test

```bash
# Production frontend build (outputs to frontend/dist)
npm run build

# Backend test suite
npm test
```

---

## Documentation

- [System Overview](docs/architecture/system-overview.md)
- [Repository Structure](docs/architecture/repository-structure.md)
- [Developer Getting Started](docs/development/getting-started.md)
- [Deployment Guide](docs/deployment/deployment-guide.md)
- [Frontend README](frontend/README.md)
- [Backend README](backend/README.md)
