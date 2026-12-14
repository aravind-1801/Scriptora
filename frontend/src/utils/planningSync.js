/**
 * SCRIPTORA — Persistent Offline Sync Queue, Tombstones & Conflict Resolution
 *
 * Strictly scoped by ownerId + scriptId. Never silently overwrites local edits,
 * never resurrects deleted beats without explicit resolution, and never replays
 * one user's queue under another user's credentials.
 */

export const MAX_BACKOFF_MS = 60000;

export function makeOperationId(prefix = 'op') {
  return `${prefix}_${Date.now()}_${Math.random().toString(36).slice(2, 9)}`;
}

export function computeSyncStatus(queue = [], isSyncing = false) {
  if (isSyncing) return { code: 'syncing', label: 'Synchronising...' };
  const conflicts = queue.filter(q => q.status === 'conflict');
  if (conflicts.length > 0) {
    return { code: 'conflict', label: 'Sync needs attention' };
  }
  const attention = queue.filter(q => q.status === 'attention');
  if (attention.length > 0) {
    return { code: 'attention', label: 'Sync needs attention' };
  }
  const pending = queue.filter(q => q.status === 'pending' || q.status === 'failed');
  if (pending.length > 0) {
    return { code: 'pending', label: 'Saving locally' };
  }
  return { code: 'synced', label: 'Synced' };
}

export function mergeCloudAndLocalBeats(cloudBeats = [], localBeats = [], queueOps = [], tombstones = [], { authoritativeCloud = true } = {}) {
  const tombIds = new Set((tombstones || []).map(t => t.beatId));
  const pendingByBeatId = new Map();
  let hasPendingReorder = false;
  for (const op of queueOps) {
    if (op.status === 'conflict' || op.status === 'attention') continue;
    if (op.type === 'REORDER') hasPendingReorder = true;
    if (op.beatId && (op.type === 'CREATE' || op.type === 'UPDATE' || op.type === 'DUPLICATE' || op.type === 'BIN_RESTORE')) {
      pendingByBeatId.set(op.beatId, op);
    }
  }

  const byId = new Map();
  for (const cb of (cloudBeats || [])) {
    if (!cb?.id || tombIds.has(cb.id)) continue;
    byId.set(cb.id, cb);
  }

  for (const lb of (localBeats || [])) {
    if (!lb?.id || tombIds.has(lb.id)) continue;
    const pendingOp = pendingByBeatId.get(lb.id);
    const cloudMatch = byId.get(lb.id);
    if (pendingOp) {
      byId.set(lb.id, { ...lb, pending_sync: true });
    } else if (!cloudMatch && (lb.pending_sync || !authoritativeCloud)) {
      byId.set(lb.id, { ...lb });
    } else if (cloudMatch && lb.pending_sync) {
      const lbTime = Date.parse(lb.updatedAt || 0) || 0;
      const cbTime = Date.parse(cloudMatch.updatedAt || 0) || 0;
      if (lbTime >= cbTime) {
        byId.set(lb.id, { ...lb, pending_sync: true });
      }
    } else if (cloudMatch && hasPendingReorder) {
      byId.set(lb.id, { ...cloudMatch, order: lb.order });
    }
  }

  return [...byId.values()].sort((a, b) => (a.order ?? 0) - (b.order ?? 0));
}

const OP_PRIORITY = { CREATE: 1, DUPLICATE: 2, UPDATE: 3, REORDER: 4, DELETE: 5, BIN_RESTORE: 5, BIN_DELETE: 6 };

function computeBackoffWithJitter(attempts, nowMs) {
  const exp = Math.min(6, Math.max(0, attempts - 1));
  const baseMs = Math.min(MAX_BACKOFF_MS, 1000 * Math.pow(2, exp));
  const jitterMs = Math.floor(Math.random() * 500);
  return nowMs + baseMs + jitterMs;
}

export async function replayPlanningQueue({
  ownerId,
  scriptId = null,
  storage,
  transport,
  nowMs = Date.now(),
  ignoreBackoff = false
}) {
  if (!ownerId) return { status: 'blocked_no_owner', processed: 0, conflicts: 0, attention: 0, pending: 0 };

  const reachable = await transport.checkReachable();
  if (!reachable) {
    return { status: 'unreachable', processed: 0, conflicts: 0, attention: 0, pending: 0 };
  }

  const rawQueue = await storage.getQueue(ownerId);
  // Migrate any legacy ops previously marked 'failed' back into the retryable 'pending' lifecycle
  for (const op of rawQueue) {
    if (op.ownerId === ownerId && op.status === 'failed' && !op.requiresAttention) {
      await storage.updateOp(ownerId, op.operationId, { status: 'pending', nextRetryAt: 0 });
      op.status = 'pending';
      op.nextRetryAt = 0;
    }
  }

  const eligible = rawQueue
    .filter(op => op.ownerId === ownerId) // Strict cross-account isolation
    .filter(op => !scriptId || op.scriptId === scriptId)
    .filter(op => op.status === 'pending' && (ignoreBackoff || !op.nextRetryAt || Number(op.nextRetryAt) <= nowMs))
    .sort((a, b) => (OP_PRIORITY[a.type] || 9) - (OP_PRIORITY[b.type] || 9) || String(a.createdAt).localeCompare(String(b.createdAt)));

  let processed = 0;
  let conflicts = 0;
  let attention = 0;
  let pending = 0;
  let authRefreshed = false;

  for (const op of eligible) {
    try {
      await transport.executeOp(op);
      await storage.removeOp(ownerId, op.operationId);
      if (op.type === 'DELETE' && op.beatId) {
        await storage.removeTombstone(ownerId, op.scriptId, op.beatId);
      }
      processed++;
    } catch (err) {
      if (err?.status === 401 && !authRefreshed && typeof transport.refreshAuth === 'function') {
        authRefreshed = true;
        const refreshed = await transport.refreshAuth().catch(() => false);
        if (refreshed) {
          try {
            await transport.executeOp(op);
            await storage.removeOp(ownerId, op.operationId);
            if (op.type === 'DELETE' && op.beatId) {
              await storage.removeTombstone(ownerId, op.scriptId, op.beatId);
            }
            processed++;
            continue;
          } catch (retryErr) {
            err = retryErr;
          }
        }
      }

      if (err?.status === 409) {
        conflicts++;
        await storage.updateOp(ownerId, op.operationId, {
          status: 'conflict',
          lastError: err.message || 'Conflict',
          conflictData: {
            conflictReason: err.conflictReason || 'CONCURRENT_EDIT',
            serverBeat: err.serverBeat || null,
            tombstone: err.tombstone || null,
            localPayload: op.payload || null
          }
        });
      } else if (err?.status === 403 || err?.status === 400 || err?.status === 422) {
        attention++;
        await storage.updateOp(ownerId, op.operationId, {
          status: 'attention',
          requiresAttention: true,
          lastError: err.message || `Permission or validation error (${err.status})`
        });
      } else {
        pending++;
        const attempts = (op.attempts || 0) + 1;
        await storage.updateOp(ownerId, op.operationId, {
          attempts,
          nextRetryAt: computeBackoffWithJitter(attempts, nowMs),
          status: 'pending',
          lastError: err?.message || 'Transient network or server error'
        });
      }
    }
  }

  return { status: 'completed', processed, conflicts, attention, pending };
}

export async function resolvePlanningConflictOp({
  ownerId,
  op,
  resolution,
  storage,
  transport
}) {
  if (!ownerId || !op || op.ownerId !== ownerId) {
    throw new Error('Unauthorized conflict resolution attempt.');
  }
  if (resolution === 'keep_cloud') {
    await storage.removeOp(ownerId, op.operationId);
    if (op.type === 'DELETE' && op.beatId) {
      await storage.removeTombstone(ownerId, op.scriptId, op.beatId);
    }
    return { resolved: true, resolution: 'keep_cloud' };
  }

  if (resolution === 'keep_both') {
    const copyPayload = {
      ...(op.payload || {}),
      id: `beat_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
      title: `${op.payload?.title || 'Local Beat'} (Local Copy)`.slice(0, 160),
      operationId: makeOperationId('resolve_copy')
    };
    delete copyPayload.expectedUpdatedAt;
    await transport.executeOp({
      ...op,
      type: 'CREATE',
      beatId: copyPayload.id,
      operationId: copyPayload.operationId,
      payload: copyPayload
    });
    await storage.removeOp(ownerId, op.operationId);
    return { resolved: true, resolution: 'keep_both' };
  }

  if (resolution === 'keep_local') {
    const forcedOp = {
      ...op,
      operationId: makeOperationId('resolve_force'),
      payload: {
        ...(op.payload || {}),
        forceOverwrite: true,
        forceResurrect: true,
        forceDelete: true
      }
    };
    await transport.executeOp(forcedOp);
    await storage.removeOp(ownerId, op.operationId);
    if (op.type === 'DELETE' && op.beatId) {
      await storage.removeTombstone(ownerId, op.scriptId, op.beatId);
    }
    return { resolved: true, resolution: 'keep_local' };
  }

  throw new Error(`Unsupported conflict resolution: ${resolution}`);
}
