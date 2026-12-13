/**
 * SCRIPTORA — Persistent Offline Sync Queue, Tombstones & Conflict Resolution
 *
 * Strictly scoped by ownerId + scriptId. Never silently overwrites local edits,
 * never resurrects deleted beats without explicit resolution, and never replays
 * one user's queue under another user's credentials.
 */

export const MAX_SYNC_RETRIES = 4;

export function makeOperationId(prefix = 'op') {
  return `${prefix}_${Date.now()}_${Math.random().toString(36).slice(2, 9)}`;
}

export function computeSyncStatus(queue = [], isSyncing = false) {
  if (isSyncing) return { code: 'syncing', label: 'Synchronizing...' };
  const conflicts = queue.filter(q => q.status === 'conflict');
  if (conflicts.length > 0) {
    return { code: 'conflict', label: `Conflict needs attention (${conflicts.length})` };
  }
  const failed = queue.filter(q => q.status === 'failed');
  if (failed.length > 0) {
    return { code: 'failed', label: `Synchronization failed (${failed.length})` };
  }
  const pending = queue.filter(q => q.status === 'pending');
  if (pending.length > 0) {
    return { code: 'pending', label: `Pending synchronization (${pending.length})` };
  }
  return { code: 'synced', label: 'Synced' };
}

export function mergeCloudAndLocalBeats(cloudBeats = [], localBeats = [], queueOps = [], tombstones = []) {
  const tombIds = new Set((tombstones || []).map(t => t.beatId));
  const pendingByBeatId = new Map();
  for (const op of queueOps) {
    if (op.beatId && (op.type === 'CREATE' || op.type === 'UPDATE' || op.type === 'DUPLICATE')) {
      pendingByBeatId.set(op.beatId, op);
    }
  }

  const byId = new Map();
  for (const cb of (cloudBeats || [])) {
    if (tombIds.has(cb.id)) continue;
    byId.set(cb.id, cb);
  }

  for (const lb of (localBeats || [])) {
    if (tombIds.has(lb.id)) continue;
    const pendingOp = pendingByBeatId.get(lb.id);
    if (pendingOp) {
      byId.set(lb.id, { ...lb, pending_sync: true });
    } else if (!byId.has(lb.id) && lb.pending_sync) {
      byId.set(lb.id, { ...lb, pending_sync: true });
    }
  }

  return [...byId.values()].sort((a, b) => (a.order ?? 0) - (b.order ?? 0));
}

const OP_PRIORITY = { CREATE: 1, DUPLICATE: 2, UPDATE: 3, REORDER: 4, DELETE: 5, BIN_RESTORE: 5, BIN_DELETE: 6 };

export async function replayPlanningQueue({
  ownerId,
  scriptId = null,
  storage,
  transport,
  nowMs = Date.now(),
  maxRetries = MAX_SYNC_RETRIES,
  ignoreBackoff = false
}) {
  if (!ownerId) return { status: 'blocked_no_owner', processed: 0, conflicts: 0, failed: 0 };

  const reachable = await transport.checkReachable();
  if (!reachable) {
    return { status: 'unreachable', processed: 0, conflicts: 0, failed: 0 };
  }

  const rawQueue = await storage.getQueue(ownerId);
  const eligible = rawQueue
    .filter(op => op.ownerId === ownerId) // Strict cross-account isolation
    .filter(op => !scriptId || op.scriptId === scriptId)
    .filter(op => op.status === 'pending' && (ignoreBackoff || !op.nextRetryAt || Number(op.nextRetryAt) <= nowMs))
    .sort((a, b) => (OP_PRIORITY[a.type] || 9) - (OP_PRIORITY[b.type] || 9) || String(a.createdAt).localeCompare(String(b.createdAt)));

  let processed = 0;
  let conflicts = 0;
  let failed = 0;

  for (const op of eligible) {
    try {
      await transport.executeOp(op);
      await storage.removeOp(ownerId, op.operationId);
      if (op.type === 'DELETE' && op.beatId) {
        await storage.removeTombstone(ownerId, op.scriptId, op.beatId);
      }
      processed++;
    } catch (err) {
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
      } else {
        const attempts = (op.attempts || 0) + 1;
        const isTerminal = attempts >= maxRetries || (err?.status >= 400 && err?.status < 500 && err?.status !== 408 && err?.status !== 429);
        if (isTerminal) failed++;
        const backoffMs = Math.min(60000, 1000 * Math.pow(2, attempts));
        await storage.updateOp(ownerId, op.operationId, {
          attempts,
          nextRetryAt: nowMs + backoffMs,
          status: isTerminal ? 'failed' : 'pending',
          lastError: err?.message || 'Network or server error'
        });
      }
    }
  }

  return { status: 'completed', processed, conflicts, failed };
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
