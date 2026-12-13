# SCRIPTORA — Offline Synchronization Architecture (`planningSync.js`)

## 1. Queue Data Model (IndexedDB)
- Stored in `STORES.KV` under key `planning_sync_queue:<ownerId>`.
- Operation record: `{ operationId, ownerId, scriptId, type: 'CREATE'|'DUPLICATE'|'UPDATE'|'REORDER'|'DELETE', beatId, payload, createdAt, attempts, nextRetryAt, status: 'pending'|'conflict'|'failed', lastError, conflictData }`.
- Pending `CREATE`+`UPDATE` or repeated `UPDATE`s on the same `beatId` are coalesced to bound queue growth.

## 2. Idempotency & Lifecycle
- Every mutation generates a unique `operationId` sent via `X-Idempotency-Key` header and request body.
- `backend/app/services/planningService.js` maintains `db.planningOpLog[scriptId]` (capped at 500 entries); replayed retries return `{ ...result, idempotentReplay: true }` without creating duplicates.
- Dependency order on replay: `CREATE` -> `DUPLICATE` -> `UPDATE` -> `REORDER` -> `DELETE`.

## 3. Reconnect, Reachability & Bounded Retry
- Listens to `window.addEventListener('online', ...)` and supports manual **Sync Now**.
- Checks `/api/health` reachability before replaying (does not trust `navigator.onLine` alone).
- Transient network/5xx failures increment `attempts` and compute exponential backoff `min(60000ms, 1000 * 2^attempts)`; at `MAX_SYNC_RETRIES = 4`, status becomes `'failed'` (no infinite loops).

## 4. Conflict Resolution & Deletion Safety
- Local deletions write a tombstone to `planning_tombstones:<ownerId>:<scriptId>` and `db.planningTombstones[scriptId]`. `mergeCloudAndLocalBeats()` filters out tombstoned IDs so older cloud snapshots never resurrect deleted beats.
- `409 Conflict` (`CONCURRENT_EDIT`, `REMOTE_DELETED`, `REMOTE_UPDATED_BEFORE_LOCAL_DELETE`) moves the operation to `status = 'conflict'` and preserves both versions for explicit resolution (`Keep Local`, `Keep Cloud`, or `Keep Both`).

## 5. Account Isolation
- `replayPlanningQueue()` filters strictly on `op.ownerId === ownerId` and rejects cross-account execution; `clearAllWorkspaceStores()` clears IndexedDB workspace stores on sign-out.
