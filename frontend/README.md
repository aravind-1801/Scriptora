# SCRIPTORA Frontend

Vanilla JavaScript (ES Modules) + Vite client application for SCRIPTORA.

---

## Tech Stack

- **Bundler:** Vite 5.4+ (`vite.config.js`)
- **Language:** Vanilla JavaScript (ES Modules, no React/TypeScript)
- **Styling:** Tailwind utility classes + custom CSS tokens and dark-theme overrides in `src/style.css`
- **Local Persistence:** IndexedDB (`localDatabase.js`, `localRepository.js`, `planningSync.js`)
- **Cryptography:** Web Crypto API (`AES-GCM` + `ECDH P-256`) in `src/services/crypto.js`
- **Static Assets:** `frontend/public/` (copied verbatim into `frontend/dist/`) and `frontend/src/assets/` (bundled by Vite)

---

## Environment Variables

Configure via `frontend/.env` (see `frontend/.env.example`):

| Variable | Purpose |
|---|---|
| `VITE_API_URL` | Backend API base URL (e.g. `https://scriptora-vbxx.onrender.com/api`) |
| `VITE_DATA_MODE` | `cloud` or `local` |
| `VITE_APP_ENV` | `development` or `production` |
| `VITE_GOOGLE_CLIENT_ID` | Google OAuth client ID |
| `VITE_FIREBASE_*` | Firebase Auth configuration |
| `VITE_SUPABASE_BUCKET` | Supabase Storage bucket name (`storyboards`) |

---

## Commands

```bash
# Development server (http://localhost:3000)
npm --prefix frontend run dev

# Production build (outputs to frontend/dist + 404.html SPA fallback)
npm --prefix frontend run build

# Preview production build
npm --prefix frontend run preview
```

---

## Architecture Notes

- **Routing:** Client-side SPA router in `src/router.js` with auth guards, back-navigation stack, and lazy-loaded screens.
- **API Layer:** Resource-oriented API modules under `src/services/api/` with a backward-compatible facade at `src/services/api.js`.
- **Editor:** Screenplay editor under `src/features/editor/` with compatibility facade at `src/screens/editor.js`.
- **Shared Core:** Uses `@scriptora/screenplay-core` (`shared/screenplay-core`) for deterministic Fountain/FDX parsing, P2 linting, analytics, and production breakdown extraction.
- **Offline-First:** Local edits persist to IndexedDB immediately and replay through the owner-scoped sync queue when connectivity returns.
