import { db, persistScriptState } from '../models/db.js';

const MAX_OP_LOG = 500;

function ensureScriptBeats(scriptId) {
  if (!db.planningBeats) db.planningBeats = {};
  if (!Array.isArray(db.planningBeats[scriptId])) {
    db.planningBeats[scriptId] = [];
  }
  return db.planningBeats[scriptId];
}

function ensureScriptTombstones(scriptId) {
  if (!db.planningTombstones) db.planningTombstones = {};
  if (!Array.isArray(db.planningTombstones[scriptId])) {
    db.planningTombstones[scriptId] = [];
  }
  return db.planningTombstones[scriptId];
}

function ensureOpLog(scriptId) {
  if (!db.planningOpLog) db.planningOpLog = {};
  if (!Array.isArray(db.planningOpLog[scriptId])) {
    db.planningOpLog[scriptId] = [];
  }
  return db.planningOpLog[scriptId];
}

function findProcessedOp(scriptId, operationId) {
  if (!operationId) return null;
  const log = ensureOpLog(scriptId);
  return log.find(entry => entry.operationId === operationId) || null;
}

function recordProcessedOp(scriptId, operationId, result) {
  if (!operationId) return;
  const log = ensureOpLog(scriptId);
  log.push({ operationId, result, at: new Date().toISOString() });
  if (log.length > MAX_OP_LOG) {
    log.splice(0, log.length - MAX_OP_LOG);
  }
}

export function getPlanningBeats(scriptId) {
  const list = ensureScriptBeats(scriptId);
  return [...list].sort((a, b) => (a.order ?? 0) - (b.order ?? 0));
}

export function getPlanningTombstones(scriptId) {
  return [...ensureScriptTombstones(scriptId)];
}

export async function createPlanningBeat(scriptId, userId, data = {}) {
  if (data.operationId) {
    const prev = findProcessedOp(scriptId, data.operationId);
    if (prev) return { ...prev.result, idempotentReplay: true };
  }
  const title = String(data.title || '').trim();
  if (!title) {
    const err = new Error('Beat title is required.');
    err.status = 400;
    throw err;
  }
  const list = ensureScriptBeats(scriptId);
  const now = new Date().toISOString();
  const existingById = data.id ? list.find(b => b.id === data.id) : null;
  if (existingById) {
    return { ...existingById, idempotentReplay: true };
  }
  const nextOrder = Number.isFinite(Number(data.order)) ? Number(data.order) : list.length;
  const beat = {
    id: data.id || `beat_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
    scriptId,
    ownerId: userId,
    title: title.slice(0, 160),
    description: String(data.description || '').slice(0, 4000),
    act: data.act ? String(data.act).slice(0, 80) : '',
    sceneId: data.sceneId || null,
    sceneNumber: data.sceneNumber != null ? Number(data.sceneNumber) : null,
    order: nextOrder,
    color: data.color ? String(data.color).slice(0, 32) : 'blue',
    tags: Array.isArray(data.tags) ? data.tags.map(t => String(t).trim()).filter(Boolean).slice(0, 12) : [],
    createdAt: data.createdAt || now,
    updatedAt: now
  };
  list.push(beat);
  recordProcessedOp(scriptId, data.operationId, beat);
  await persistScriptState(scriptId, { throwOnError: true });
  return beat;
}

export async function updatePlanningBeat(scriptId, beatId, updates = {}) {
  if (updates.operationId) {
    const prev = findProcessedOp(scriptId, updates.operationId);
    if (prev) return { ...prev.result, idempotentReplay: true };
  }
  const list = ensureScriptBeats(scriptId);
  const idx = list.findIndex(b => b.id === beatId);
  if (idx === -1) {
    const tomb = ensureScriptTombstones(scriptId).find(t => t.beatId === beatId);
    if (tomb && !updates.forceResurrect) {
      const err = new Error('Conflict: Beat was deleted remotely.');
      err.status = 409;
      err.conflictReason = 'REMOTE_DELETED';
      err.tombstone = tomb;
      throw err;
    }
    if (tomb && updates.forceResurrect) {
      // Explicit user conflict resolution ("Keep Local"): remove tombstone & recreate
      db.planningTombstones[scriptId] = ensureScriptTombstones(scriptId).filter(t => t.beatId !== beatId);
      return await createPlanningBeat(scriptId, updates.ownerId || 'resolved', { ...updates, id: beatId });
    }
    const err = new Error('Beat not found.');
    err.status = 404;
    throw err;
  }
  const existing = list[idx];
  if (!updates.forceOverwrite && updates.expectedUpdatedAt && existing.updatedAt && updates.expectedUpdatedAt !== existing.updatedAt) {
    const err = new Error('Conflict: Beat was modified elsewhere.');
    err.status = 409;
    err.conflictReason = 'CONCURRENT_EDIT';
    err.serverBeat = existing;
    throw err;
  }

  const next = {
    ...existing,
    title: updates.title !== undefined ? String(updates.title).trim().slice(0, 160) : existing.title,
    description: updates.description !== undefined ? String(updates.description).slice(0, 4000) : existing.description,
    act: updates.act !== undefined ? String(updates.act).slice(0, 80) : existing.act,
    sceneId: updates.sceneId !== undefined ? (updates.sceneId || null) : existing.sceneId,
    sceneNumber: updates.sceneNumber !== undefined ? (updates.sceneNumber != null ? Number(updates.sceneNumber) : null) : existing.sceneNumber,
    order: updates.order !== undefined ? Number(updates.order) : existing.order,
    color: updates.color !== undefined ? String(updates.color).slice(0, 32) : existing.color,
    tags: updates.tags !== undefined && Array.isArray(updates.tags) ? updates.tags.map(t => String(t).trim()).filter(Boolean).slice(0, 12) : existing.tags,
    updatedAt: new Date().toISOString()
  };
  if (!next.title) {
    const err = new Error('Beat title cannot be empty.');
    err.status = 400;
    throw err;
  }
  list[idx] = next;
  recordProcessedOp(scriptId, updates.operationId, next);
  await persistScriptState(scriptId, { throwOnError: true });
  return next;
}

export async function duplicatePlanningBeat(scriptId, userId, beatId, options = {}) {
  if (options.operationId) {
    const prev = findProcessedOp(scriptId, options.operationId);
    if (prev) return { ...prev.result, idempotentReplay: true };
  }
  const list = ensureScriptBeats(scriptId);
  const orig = list.find(b => b.id === beatId);
  if (!orig) {
    const err = new Error('Beat not found.');
    err.status = 404;
    throw err;
  }
  const now = new Date().toISOString();
  const copy = {
    ...orig,
    id: options.newBeatId || `beat_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
    ownerId: userId,
    title: `${orig.title} (Copy)`.slice(0, 160),
    order: (orig.order ?? 0) + 0.5,
    createdAt: now,
    updatedAt: now
  };
  list.push(copy);
  const sorted = [...list].sort((a, b) => (a.order ?? 0) - (b.order ?? 0));
  sorted.forEach((b, i) => { b.order = i; });
  db.planningBeats[scriptId] = sorted;
  recordProcessedOp(scriptId, options.operationId, copy);
  await persistScriptState(scriptId, { throwOnError: true });
  return copy;
}

export async function reorderPlanningBeats(scriptId, orderedIds = [], options = {}) {
  if (options.operationId) {
    const prev = findProcessedOp(scriptId, options.operationId);
    if (prev) return prev.result;
  }
  const list = ensureScriptBeats(scriptId);
  const byId = new Map(list.map(b => [b.id, b]));
  const reordered = [];
  for (const id of orderedIds) {
    if (byId.has(id)) {
      reordered.push(byId.get(id));
      byId.delete(id);
    }
  }
  // Deterministically preserve any beats created concurrently on another device
  const remaining = [...byId.values()].sort((a, b) => (a.order ?? 0) - (b.order ?? 0) || String(a.createdAt).localeCompare(String(b.createdAt)));
  for (const rem of remaining) reordered.push(rem);

  const now = new Date().toISOString();
  reordered.forEach((b, idx) => {
    b.order = idx;
    b.updatedAt = now;
  });
  db.planningBeats[scriptId] = reordered;
  recordProcessedOp(scriptId, options.operationId, reordered);
  await persistScriptState(scriptId, { throwOnError: true });
  return reordered;
}

export async function deletePlanningBeat(scriptId, beatId, options = {}) {
  if (options.operationId) {
    const prev = findProcessedOp(scriptId, options.operationId);
    if (prev) return { ...prev.result, idempotentReplay: true };
  }
  const list = ensureScriptBeats(scriptId);
  const idx = list.findIndex(b => b.id === beatId);
  const tombs = ensureScriptTombstones(scriptId);
  const alreadyTomb = tombs.find(t => t.beatId === beatId);

  if (idx === -1) {
    if (alreadyTomb) {
      return { deleted: true, beatId, idempotentReplay: true };
    }
    const err = new Error('Beat not found.');
    err.status = 404;
    throw err;
  }
  const removed = list[idx];
  if (!options.forceDelete && options.expectedUpdatedAt && removed.updatedAt && options.expectedUpdatedAt !== removed.updatedAt) {
    const err = new Error('Conflict: Beat was updated remotely before local delete.');
    err.status = 409;
    err.conflictReason = 'REMOTE_UPDATED_BEFORE_LOCAL_DELETE';
    err.serverBeat = removed;
    throw err;
  }

  list.splice(idx, 1);
  list.sort((a, b) => (a.order ?? 0) - (b.order ?? 0)).forEach((b, i) => { b.order = i; });
  tombs.push({ beatId, deletedAt: new Date().toISOString() });
  if (tombs.length > MAX_OP_LOG) tombs.splice(0, tombs.length - MAX_OP_LOG);

  if (!db.productionRecycleBin) db.productionRecycleBin = [];
  if (!db.productionRecycleBin.some(item => item.scriptId === scriptId && item.moduleType === 'planning' && item.entityId === removed.id)) {
    db.productionRecycleBin.unshift({
      id: `prb-planning-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      scriptId,
      moduleType: 'planning',
      entityId: removed.id,
      title: String(removed.title || 'Beat Card'),
      subtitle: String(removed.act || (removed.sceneNumber ? `Scene #${removed.sceneNumber}` : 'Beat Card')),
      deletedAt: new Date().toISOString(),
      snapshot: JSON.parse(JSON.stringify(removed))
    });
  }

  const res = { deleted: true, beatId };
  recordProcessedOp(scriptId, options.operationId, res);
  await persistScriptState(scriptId, { throwOnError: true });
  return res;
}

export async function restorePlanningBeatFromBin(scriptId, snap) {
  const list = ensureScriptBeats(scriptId);
  const tombs = ensureScriptTombstones(scriptId);
  const tIdx = tombs.findIndex(t => t.beatId === snap.id);
  if (tIdx !== -1) tombs.splice(tIdx, 1);

  if (list.some(b => b.id === snap.id)) {
    return { restored: snap, duplicateSkipped: true };
  }
  const restored = {
    ...snap,
    scriptId,
    order: Number.isFinite(Number(snap.order)) ? Number(snap.order) : list.length,
    updatedAt: new Date().toISOString()
  };
  list.push(restored);
  list.sort((a, b) => (a.order ?? 0) - (b.order ?? 0)).forEach((b, i) => { b.order = i; });
  await persistScriptState(scriptId, { throwOnError: true });
  return { restored, duplicateSkipped: false };
}
