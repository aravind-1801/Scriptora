# SCRIPTORA — Beat Sheet & Index Card Specification

## 1. Data Model
Each user-authored beat stored per `scriptId`:
`{ id, scriptId, ownerId, title, description, act, sceneId, sceneNumber, order, color, tags[], pending_sync?, createdAt, updatedAt }`.
- Never forces a 3-act structure (`act` is optional freeform text).
- Never creates fake screenplay scenes or modifies screenplay text.

## 2. Backend Persistence & Access Control
- Stored in `db.planningBeats[scriptId]` and persisted via `persistScriptState(scriptId)` / `hydrateScriptPayload()` inside PostgreSQL/Supabase JSONB shards (zero SQL schema changes).
- Routes (`/api/scripts/:id/planning`, `/reorder`, `/:beatId`, `/:beatId/duplicate`) enforce authentication (`401`) and `checkScriptAccess` (`Viewer` for GET, `Editor` for mutations; `403` cross-user).
- `PUT` supports optimistic `expectedUpdatedAt` conflict detection (`409 Conflict`).

## 3. Offline & Synchronization Behavior
- IndexedDB stores per-script beats under `STORES.PRODUCTION` key `planning_${scriptId}` (`localRepository.js`), cleared automatically on `clearAllWorkspaceStores()` during sign-out/account reset.
- Offline creations set `pending_sync: true`; `api.getPlanningBeats()` merges cloud beats with unsynced `pending_sync` local beats without discarding offline work.
- UI (`frontend/src/screens/production/planning.js` at `/production/planning`) supports Cards Grid vs Beat Sheet List, Compact vs Expanded density, Create/Edit/Duplicate/Reorder/Delete (with confirmation), and **Go to Scene #** navigation to `/editor/:id?sceneId=...`.
