# Developer Getting Started

## Prerequisites

- **Node.js:** >= 20.0.0
- **npm:** >= 9.x
- **Optional:** Google Chrome / Microsoft Edge for headless CDP browser tests.

## Local Setup

1. **Install dependencies:**
   ```bash
   npm --prefix frontend install
   npm --prefix backend install
   ```

2. **Environment files:**
   - Copy `backend/.env.example` to `backend/.env` (local development works out of the box with local JSON fallback if cloud DB credentials are omitted).
   - Copy `frontend/.env.example` to `frontend/.env`.

3. **Start development servers:**
   ```bash
   # Terminal 1: Backend API on http://localhost:8000
   npm run dev:backend

   # Terminal 2: Frontend Vite dev server on http://localhost:3000
   npm run dev:frontend
   ```

4. **Run tests:**
   ```bash
   # Backend test suite
   npm test

   # Frontend production build check
   npm run build
   ```
