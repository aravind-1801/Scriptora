import { db, persistScriptState, addNotificationForUser, persistNotificationsState, resolveUserIdByEmail } from '../models/db.js';
import { getUserRole, isScriptOwner, getCollaborators } from './collaborationService.js';
import { computeScreenplayHashSync, countWords } from './deterministic/screenplayAnalytics.js';
import { invalidateIntelligenceCache } from './intelligenceService.js';

const OWNER_REVISION_COALESCE_MS = 5 * 60 * 1000;

function ensureScriptProposals(scriptId) {
  if (!db.proposals) db.proposals = {};
  if (!Array.isArray(db.proposals[scriptId])) db.proposals[scriptId] = [];
  return db.proposals[scriptId];
}

function ensureOfficialRevisions(scriptId) {
  if (!db.officialRevisions) db.officialRevisions = {};
  if (!Array.isArray(db.officialRevisions[scriptId])) db.officialRevisions[scriptId] = [];
  if (db.officialRevisions[scriptId].length === 0 && db.screenplays?.[scriptId]) {
    const sp = db.screenplays[scriptId];
    const script = db.scripts.find(s => s.id === scriptId);
    const isEnc = Boolean(db.e2ee?.[scriptId]?.enabled && sp.encryptedPayload);
    db.officialRevisions[scriptId].push({
      revision: Number.isInteger(sp.revision) && sp.revision > 0 ? sp.revision : 1,
      scriptId,
      authorId: script?.ownerId || 'owner',
      authorName: script?.ownerName || 'Owner',
      source: 'Owner Edit',
      proposalId: null,
      changeSummary: null,
      encrypted: isEnc,
      encryptedPayload: isEnc ? sp.encryptedPayload : null,
      payload: isEnc ? null : JSON.parse(JSON.stringify({ scenes: sp.scenes || [], title: sp.title || script?.title || 'Untitled Screenplay' })),
      createdAt: sp.updatedAt || script?.createdAt || new Date().toISOString()
    });
  }
  return db.officialRevisions[scriptId];
}

function ensureProposalOpLog(scriptId) {
  if (!db.proposalOpLog) db.proposalOpLog = {};
  if (!Array.isArray(db.proposalOpLog[scriptId])) db.proposalOpLog[scriptId] = [];
  return db.proposalOpLog[scriptId];
}

function findProcessedProposalOp(scriptId, operationId) {
  if (!operationId) return null;
  return ensureProposalOpLog(scriptId).find(e => e.operationId === operationId) || null;
}

function recordProcessedProposalOp(scriptId, operationId, result) {
  if (!operationId) return;
  const log = ensureProposalOpLog(scriptId);
  log.push({ operationId, result, at: new Date().toISOString() });
  if (log.length > 300) log.splice(0, log.length - 300);
}

function getCurrentOfficialRevisionNumber(scriptId) {
  const revs = ensureOfficialRevisions(scriptId);
  if (revs.length > 0) {
    return Math.max(...revs.map(r => Number(r.revision) || 0));
  }
  const sp = db.screenplays?.[scriptId];
  return sp && Number.isInteger(sp.revision) ? sp.revision : 1;
}

function sanitizeChangeSummary(cs) {
  if (!cs || typeof cs !== 'object') {
    return { addedBlocks: 0, deletedBlocks: 0, modifiedBlocks: 0, reorderedBlocks: 0, affectedScenes: 0 };
  }
  return {
    addedBlocks: Math.max(0, Number(cs.addedBlocks) || 0),
    deletedBlocks: Math.max(0, Number(cs.deletedBlocks) || 0),
    modifiedBlocks: Math.max(0, Number(cs.modifiedBlocks) || 0),
    reorderedBlocks: Math.max(0, Number(cs.reorderedBlocks) || 0),
    affectedScenes: Math.max(0, Number(cs.affectedScenes) || 0)
  };
}

function stripProposalForList(p) {
  return {
    id: p.id,
    scriptId: p.scriptId,
    authorId: p.authorId,
    authorName: p.authorName,
    authorEmail: p.authorEmail,
    status: p.status,
    baseRevision: p.baseRevision,
    resultingRevision: p.resultingRevision ?? null,
    parentProposalId: p.parentProposalId ?? null,
    currentSnapshotVersion: p.currentSnapshotVersion || (Array.isArray(p.snapshotVersions) ? p.snapshotVersions.length : 1),
    snapshotCount: Array.isArray(p.snapshotVersions) ? p.snapshotVersions.length : 1,
    summary: p.summary || '',
    changeSummary: p.changeSummary || sanitizeChangeSummary(null),
    encrypted: Boolean(p.encrypted),
    feedback: p.feedback || null,
    reviewedBy: p.reviewedBy || null,
    reviewedByName: p.reviewedByName || null,
    reviewedAt: p.reviewedAt || null,
    submittedAt: p.submittedAt || null,
    withdrawnAt: p.withdrawnAt || null,
    createdAt: p.createdAt,
    updatedAt: p.updatedAt
  };
}

function assertE2EEPayloadCompliance(scriptId, { encryptedPayload, payload }) {
  const e2eeEnabled = Boolean(db.e2ee?.[scriptId]?.enabled);
  const isValidEnc = (ep) => Boolean(
    ep &&
    typeof ep === 'object' &&
    typeof ep.ciphertext === 'string' &&
    ep.ciphertext.trim().length > 0 &&
    typeof ep.iv === 'string' &&
    ep.iv.trim().length > 0
  );
  if (e2eeEnabled) {
    if (!isValidEnc(encryptedPayload)) {
      const err = new Error('Valid encrypted payload (ciphertext and iv) is required when E2EE is enabled for this screenplay.');
      err.status = 400;
      throw err;
    }
    return { encrypted: true, encryptedPayload, payload: null };
  }
  if (encryptedPayload && !payload) {
    if (!isValidEnc(encryptedPayload)) {
      const err = new Error('Malformed encrypted payload.');
      err.status = 400;
      throw err;
    }
    return { encrypted: true, encryptedPayload, payload: null };
  }
  return { encrypted: false, encryptedPayload: null, payload: payload || null };
}

function applyPayloadToCanonicalScreenplay(scriptId, { encrypted, encryptedPayload, payload, nextRevision, nowIso }) {
  const existing = db.screenplays[scriptId] || { id: scriptId, scenes: [] };
  const script = db.scripts.find(s => s.id === scriptId);
  let nextSp;
  if (encrypted) {
    nextSp = {
      ...existing,
      id: scriptId,
      revision: nextRevision,
      encrypted: true,
      encryptedPayload,
      updatedAt: nowIso
    };
    // Keep scenes free of new plaintext when E2EE encrypted
    delete nextSp.content;
  } else {
    const scenes = Array.isArray(payload?.scenes) ? JSON.parse(JSON.stringify(payload.scenes)) : (existing.scenes || []);
    let computedWords = 0;
    for (const sc of scenes) {
      for (const b of (sc?.blocks || [])) {
        computedWords += countWords(b?.content || '');
      }
    }
    nextSp = {
      ...existing,
      ...(payload || {}),
      id: scriptId,
      scenes,
      revision: nextRevision,
      wordCount: computedWords,
      updatedAt: nowIso
    };
    nextSp.contentSha256 = computeScreenplayHashSync(nextSp);
    if (script) {
      script.wordCount = computedWords;
      script.contentSha256 = nextSp.contentSha256;
    }
  }
  db.screenplays[scriptId] = nextSp;
  invalidateIntelligenceCache(scriptId);
  if (script) {
    script.updated = 'Just now';
    script.updatedAt = nowIso;
  }
  return nextSp;
}

async function notifyCollaboratorsOfOwnerRevision(scriptId, actorUser, revNum, { coalesced = false } = {}) {
  const script = db.scripts.find(s => s.id === scriptId);
  const actorId = actorUser?.id || actorUser?.uid || 'owner';
  const actorName = actorUser?.name || actorUser?.email || 'Owner';
  const collabs = getCollaborators(scriptId) || [];
  const nowIso = new Date().toISOString();
  const route = `/profile/collaborators?scriptId=${encodeURIComponent(scriptId)}&tab=history&revision=${revNum}`;

  for (const c of collabs) {
    const cid = c.userId || (c.email ? resolveUserIdByEmail(c.email) : null) || c.id;
    const st = String(c.status || 'active').toLowerCase();
    if (!cid || cid === actorId || st !== 'active') continue;
    if (!db.notificationsByUser) db.notificationsByUser = {};
    if (!Array.isArray(db.notificationsByUser[cid])) db.notificationsByUser[cid] = [];
    const list = db.notificationsByUser[cid];
    const existing = coalesced
      ? list.find(n => !n.deletedAt && n.scriptId === scriptId && n.type === 'official_revision_published' && Number(n.revision) === Number(revNum))
      : null;

    if (existing) {
      existing.title = 'Screenplay updated';
      existing.message = `${actorName} updated Revision ${revNum} of "${script?.title || 'Screenplay'}".`;
      existing.updatedAt = nowIso;
      existing.createdAt = nowIso;
      existing.read = false;
      existing.route = route;
      await persistNotificationsState(cid, { throwOnError: true });
    } else {
      addNotificationForUser(cid, {
        type: 'official_revision_published',
        title: 'Screenplay updated',
        message: `${actorName} published Revision ${revNum} of "${script?.title || 'Screenplay'}".`,
        scriptId,
        revision: revNum,
        actorId,
        updatedAt: nowIso,
        route
      });
      await persistNotificationsState(cid, { throwOnError: true });
    }
  }
}

export async function recordOwnerOfficialRevision(scriptId, actorUser, screenplayObj, { encryptedPayload = null, explicitRevision = false, changeSummary = null } = {}) {
  const revs = ensureOfficialRevisions(scriptId);
  const nowIso = new Date().toISOString();
  const compliance = assertE2EEPayloadCompliance(scriptId, {
    encryptedPayload: encryptedPayload || screenplayObj?.encryptedPayload || null,
    payload: { scenes: screenplayObj?.scenes || [], title: screenplayObj?.title || 'Untitled Screenplay' }
  });
  const isEnc = compliance.encrypted;
  const encObj = compliance.encryptedPayload;
  const plainObj = compliance.payload;

  const sorted = [...revs].sort((a, b) => (b.revision || 0) - (a.revision || 0));
  const latest = sorted[0] || null;
  const actorId = actorUser?.id || actorUser?.uid || 'owner';
  const actorName = actorUser?.name || actorUser?.email || 'Owner';

  // No-op save protection: do not create a redundant revision when content is identical
  if (latest && !explicitRevision) {
    const sameContent = isEnc
      ? (latest.encrypted && latest.encryptedPayload?.ciphertext === encObj?.ciphertext)
      : (!latest.encrypted && computeScreenplayHashSync(latest.payload || {}) === computeScreenplayHashSync(plainObj || {}));
    if (sameContent) {
      return latest;
    }
  }

  if (
    latest &&
    !explicitRevision &&
    latest.source === 'Owner Edit' &&
    latest.authorId === actorId &&
    (Date.now() - (Date.parse(latest.createdAt || 0) || 0)) < OWNER_REVISION_COALESCE_MS
  ) {
    latest.encrypted = isEnc;
    latest.encryptedPayload = encObj;
    latest.payload = plainObj;
    if (changeSummary) latest.changeSummary = sanitizeChangeSummary(changeSummary);
    latest.createdAt = nowIso;
    latest.updatedAt = nowIso;
    await persistScriptState(scriptId, { throwOnError: true });
    await notifyCollaboratorsOfOwnerRevision(scriptId, actorUser, latest.revision, { coalesced: true });
    return latest;
  }

  const nextRevNum = latest ? (Number(latest.revision) || 0) + 1 : (Number(screenplayObj?.revision) || 1);
  const entry = {
    revision: nextRevNum,
    scriptId,
    authorId: actorId,
    authorName: actorName,
    source: 'Owner Edit',
    proposalId: null,
    changeSummary: changeSummary ? sanitizeChangeSummary(changeSummary) : null,
    encrypted: isEnc,
    encryptedPayload: encObj,
    payload: plainObj,
    createdAt: nowIso
  };
  revs.push(entry);
  if (db.screenplays[scriptId]) {
    db.screenplays[scriptId].revision = nextRevNum;
  }
  await persistScriptState(scriptId, { throwOnError: true });
  await notifyCollaboratorsOfOwnerRevision(scriptId, actorUser, nextRevNum, { coalesced: false });
  return entry;
}

export function listProposals(scriptId, user) {
  const role = getUserRole(scriptId, user);
  if (!role) {
    const err = new Error('Access denied.');
    err.status = 403;
    throw err;
  }
  const all = ensureScriptProposals(scriptId);
  const uid = user?.id || user?.uid;

  if (role === 'Owner') {
    const visible = all
      .filter(p => p.status !== 'draft' || p.authorId === uid)
      .sort((a, b) => String(b.submittedAt || b.updatedAt).localeCompare(String(a.submittedAt || a.updatedAt)));
    return {
      role,
      currentOfficialRevision: getCurrentOfficialRevisionNumber(scriptId),
      proposals: visible.map(stripProposalForList)
    };
  }

  if (role === 'Editor') {
    const mine = all
      .filter(p => p.authorId === uid)
      .sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)));
    return {
      role,
      currentOfficialRevision: getCurrentOfficialRevisionNumber(scriptId),
      proposals: mine.map(stripProposalForList)
    };
  }

  // Viewer, Script Doctor, Producer cannot inspect drafts or pending proposals
  const err = new Error('Your role does not have permission to view screenplay proposals.');
  err.status = 403;
  throw err;
}

export function getProposalDetail(scriptId, proposalId, user) {
  const role = getUserRole(scriptId, user);
  const uid = user?.id || user?.uid;
  const p = ensureScriptProposals(scriptId).find(x => x.id === proposalId);
  if (!p) {
    const err = new Error('Proposal not found.');
    err.status = 404;
    throw err;
  }
  if (role === 'Owner') {
    if (p.status === 'draft' && p.authorId !== uid) {
      const err = new Error('Cannot access another user\'s private draft.');
      err.status = 403;
      throw err;
    }
    return p;
  }
  if (role === 'Editor' && p.authorId === uid) {
    return p;
  }
  const err = new Error('Access denied.');
  err.status = 403;
  throw err;
}

export async function saveProposalDraft(scriptId, user, data = {}) {
  const role = getUserRole(scriptId, user);
  if (role !== 'Editor' && role !== 'Owner') {
    const err = new Error('Only Editors or Owners can create proposal drafts.');
    err.status = 403;
    throw err;
  }
  const uid = user?.id || user?.uid;
  const list = ensureScriptProposals(scriptId);
  const compliance = assertE2EEPayloadCompliance(scriptId, {
    encryptedPayload: data.encryptedPayload || null,
    payload: data.payload || null
  });
  const nowIso = new Date().toISOString();

  // Only mutate if proposalId exists, belongs to user, AND is still a 'draft'!
  // Submitted/reviewed proposals are strictly immutable — create a new draft instead.
  let existingDraft = data.proposalId
    ? list.find(p => p.id === data.proposalId && p.authorId === uid && p.status === 'draft')
    : null;

  if (!existingDraft && !data.createNew) {
    existingDraft = list.find(p => p.authorId === uid && p.status === 'draft' && (!data.parentProposalId || p.parentProposalId === data.parentProposalId)) || null;
  }

  if (existingDraft) {
    if (data.summary !== undefined) existingDraft.summary = String(data.summary || '').trim().slice(0, 280);
    if (data.changeSummary !== undefined) existingDraft.changeSummary = sanitizeChangeSummary(data.changeSummary);
    if (data.baseRevision !== undefined && Number.isFinite(Number(data.baseRevision))) {
      existingDraft.baseRevision = Number(data.baseRevision);
    }
    existingDraft.encrypted = compliance.encrypted;
    existingDraft.encryptedPayload = compliance.encryptedPayload;
    existingDraft.payload = compliance.payload;
    existingDraft.updatedAt = nowIso;
    await persistScriptState(scriptId, { throwOnError: true });
    return existingDraft;
  }

  const draft = {
    id: data.id || `prop_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
    scriptId,
    authorId: uid,
    authorName: user?.name || user?.email || 'Collaborator',
    authorEmail: user?.email || '',
    status: 'draft',
    baseRevision: Number.isFinite(Number(data.baseRevision)) ? Number(data.baseRevision) : getCurrentOfficialRevisionNumber(scriptId),
    resultingRevision: null,
    parentProposalId: data.parentProposalId || null,
    summary: String(data.summary || '').trim().slice(0, 280),
    changeSummary: sanitizeChangeSummary(data.changeSummary),
    encrypted: compliance.encrypted,
    encryptedPayload: compliance.encryptedPayload,
    payload: compliance.payload,
    feedback: null,
    reviewedBy: null,
    reviewedByName: null,
    reviewedAt: null,
    submittedAt: null,
    withdrawnAt: null,
    createdAt: nowIso,
    updatedAt: nowIso
  };
  list.unshift(draft);
  await persistScriptState(scriptId, { throwOnError: true });
  return draft;
}

function computeSnapshotContentKey(compliance) {
  if (compliance.encrypted && compliance.encryptedPayload) {
    return `enc:${compliance.encryptedPayload.ciphertext}`;
  }
  return `plain:${computeScreenplayHashSync(compliance.payload || {})}`;
}

async function upsertOwnerPendingNotification(scriptId, proposal, actorUser) {
  const script = db.scripts.find(s => s.id === scriptId);
  const uid = actorUser?.id || actorUser?.uid;
  if (!script?.ownerId || script.ownerId === uid) return;
  if (!db.notificationsByUser) db.notificationsByUser = {};
  if (!Array.isArray(db.notificationsByUser[script.ownerId])) {
    db.notificationsByUser[script.ownerId] = [];
  }
  const ownerNotifs = db.notificationsByUser[script.ownerId];
  const existing = ownerNotifs.find(n =>
    n.scriptId === scriptId &&
    n.proposalId === proposal.id &&
    n.type === 'proposal_submitted'
  );
  const snapVer = proposal.currentSnapshotVersion || 1;
  const route = `/profile/collaborators?scriptId=${encodeURIComponent(scriptId)}&tab=review&proposalId=${encodeURIComponent(proposal.id)}`;
  const nowIso = new Date().toISOString();
  if (existing) {
    existing.title = `Updated proposal from ${proposal.authorName}`;
    existing.message = `${proposal.authorName} updated proposed changes (v${snapVer}) on "${script.title || 'Screenplay'}".`;
    existing.snapshotVersion = snapVer;
    existing.read = false;
    existing.createdAt = nowIso;
    existing.timestamp = 'Just now';
    existing.route = route;
    await persistNotificationsState(script.ownerId, { throwOnError: true });
    return;
  }
  addNotificationForUser(script.ownerId, {
    type: 'proposal_submitted',
    title: `New proposal from ${proposal.authorName}`,
    message: `${proposal.authorName} has changes awaiting review (v${snapVer}) on "${script.title || 'Screenplay'}".`,
    scriptId,
    proposalId: proposal.id,
    snapshotVersion: snapVer,
    actorId: uid,
    route
  });
  await persistNotificationsState(script.ownerId, { throwOnError: true });
}

/**
 * Authoritative automatic pending-review save operation for Editors.
 * Creates an active 'pending' proposal on the first real edit and appends
 * immutable snapshotVersions[] on subsequent autosaves without manual submission.
 */
export async function saveAutoPendingProposal(scriptId, user, data = {}) {
  const role = getUserRole(scriptId, user);
  if (role !== 'Editor' && role !== 'Owner') {
    const err = new Error('Only Editors or Owners can save proposal changes.');
    err.status = 403;
    throw err;
  }
  const uid = user?.id || user?.uid;
  const opId = data.operationId || null;
  const prev = findProcessedProposalOp(scriptId, opId);
  if (prev) return { ...prev.result, idempotentReplay: true };

  const compliance = assertE2EEPayloadCompliance(scriptId, {
    encryptedPayload: data.encryptedPayload || null,
    payload: data.payload || null
  });
  const contentKey = computeSnapshotContentKey(compliance);
  const list = ensureScriptProposals(scriptId);
  const nowIso = new Date().toISOString();

  // Reuse only an active 'pending' proposal for this author (never mutate accepted/rejected/withdrawn)
  let active = data.proposalId
    ? list.find(p => p.id === data.proposalId && p.authorId === uid && p.status === 'pending')
    : null;
  if (!active) {
    active = list.find(p => p.authorId === uid && p.status === 'pending') || null;
  }

  // If a draft exists from legacy flow, promote it seamlessly into this pending session
  if (!active && data.proposalId) {
    const draft = list.find(p => p.id === data.proposalId && p.authorId === uid && p.status === 'draft');
    if (draft) {
      draft.status = 'pending';
      draft.submittedAt = draft.submittedAt || nowIso;
      if (!Array.isArray(draft.snapshotVersions)) draft.snapshotVersions = [];
      active = draft;
    }
  }

  if (active) {
    if (!Array.isArray(active.snapshotVersions)) active.snapshotVersions = [];
    const latestSnap = active.snapshotVersions[active.snapshotVersions.length - 1] || null;
    const latestKey = latestSnap?.contentKey || (active.encryptedPayload || active.payload
      ? computeSnapshotContentKey({ encrypted: active.encrypted, encryptedPayload: active.encryptedPayload, payload: active.payload })
      : null);

    if (latestKey === contentKey) {
      const unchangedRes = { proposal: stripProposalForList(active), unchanged: true, idempotentReplay: false };
      recordProcessedProposalOp(scriptId, opId, unchangedRes);
      return unchangedRes;
    }

    const nextVer = (active.currentSnapshotVersion || active.snapshotVersions.length || 0) + 1;
    const snapEntry = {
      version: nextVer,
      baseRevision: Number.isFinite(Number(data.baseRevision)) ? Number(data.baseRevision) : active.baseRevision,
      encrypted: compliance.encrypted,
      encryptedPayload: compliance.encryptedPayload,
      payload: compliance.payload,
      contentKey,
      changeSummary: sanitizeChangeSummary(data.changeSummary),
      operationId: opId,
      createdAt: nowIso
    };
    active.snapshotVersions.push(snapEntry);
    active.currentSnapshotVersion = nextVer;
    active.encrypted = compliance.encrypted;
    active.encryptedPayload = compliance.encryptedPayload;
    active.payload = compliance.payload;
    if (data.summary !== undefined) active.summary = String(data.summary || '').trim().slice(0, 280);
    if (data.changeSummary !== undefined) active.changeSummary = sanitizeChangeSummary(data.changeSummary);
    active.updatedAt = nowIso;

    await persistScriptState(scriptId, { throwOnError: true });
    await upsertOwnerPendingNotification(scriptId, active, user);
    const result = { proposal: stripProposalForList(active), snapshotVersion: nextVer, idempotentReplay: false };
    recordProcessedProposalOp(scriptId, opId, result);
    return result;
  }

  // Starting a brand-new pending session: link parentProposalId to most recent rejected proposal if any
  const latestRejected = list.find(p => p.authorId === uid && p.status === 'rejected') || null;
  const baseRev = Number.isFinite(Number(data.baseRevision))
    ? Number(data.baseRevision)
    : getCurrentOfficialRevisionNumber(scriptId);

  const snap1 = {
    version: 1,
    baseRevision: baseRev,
    encrypted: compliance.encrypted,
    encryptedPayload: compliance.encryptedPayload,
    payload: compliance.payload,
    contentKey,
    changeSummary: sanitizeChangeSummary(data.changeSummary),
    operationId: opId,
    createdAt: nowIso
  };
  const proposal = {
    id: data.id || `prop_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
    scriptId,
    authorId: uid,
    authorName: user?.name || user?.email || 'Collaborator',
    authorEmail: user?.email || '',
    status: 'pending',
    baseRevision: baseRev,
    resultingRevision: null,
    parentProposalId: data.parentProposalId || latestRejected?.id || null,
    currentSnapshotVersion: 1,
    snapshotVersions: [snap1],
    summary: String(data.summary || 'Screenplay edits').trim().slice(0, 280),
    changeSummary: sanitizeChangeSummary(data.changeSummary),
    encrypted: compliance.encrypted,
    encryptedPayload: compliance.encryptedPayload,
    payload: compliance.payload,
    feedback: null,
    reviewedBy: null,
    reviewedByName: null,
    reviewedAt: null,
    submittedAt: nowIso,
    withdrawnAt: null,
    createdAt: nowIso,
    updatedAt: nowIso
  };
  list.unshift(proposal);
  await persistScriptState(scriptId, { throwOnError: true });
  await upsertOwnerPendingNotification(scriptId, proposal, user);
  const result = { proposal: stripProposalForList(proposal), snapshotVersion: 1, created: true, idempotentReplay: false };
  recordProcessedProposalOp(scriptId, opId, result);
  return result;
}

export async function submitProposal(scriptId, proposalId, user, data = {}) {
  const uid = user?.id || user?.uid;
  const opId = data.operationId || null;
  const prev = findProcessedProposalOp(scriptId, opId);
  if (prev) return { ...prev.result, idempotentReplay: true };

  const list = ensureScriptProposals(scriptId);
  const p = list.find(x => x.id === proposalId);
  if (!p) {
    const err = new Error('Proposal draft not found.');
    err.status = 404;
    throw err;
  }
  if (p.authorId !== uid) {
    const err = new Error('Only the proposal author can submit it.');
    err.status = 403;
    throw err;
  }
  if (p.status === 'pending') {
    return { proposal: p, idempotentReplay: true };
  }
  if (p.status !== 'draft') {
    const err = new Error(`Cannot submit proposal in status "${p.status}".`);
    err.status = 409;
    throw err;
  }

  const compliance = assertE2EEPayloadCompliance(scriptId, {
    encryptedPayload: data.encryptedPayload ?? p.encryptedPayload ?? null,
    payload: data.payload ?? p.payload ?? null
  });
  p.encrypted = compliance.encrypted;
  p.encryptedPayload = compliance.encryptedPayload;
  p.payload = compliance.payload;
  if (data.summary !== undefined) p.summary = String(data.summary || '').trim().slice(0, 280);
  if (data.changeSummary !== undefined) p.changeSummary = sanitizeChangeSummary(data.changeSummary);

  const nowIso = new Date().toISOString();
  p.status = 'pending';
  p.submittedAt = nowIso;
  p.updatedAt = nowIso;

  recordProcessedProposalOp(scriptId, opId, { proposal: stripProposalForList(p) });
  await persistScriptState(scriptId, { throwOnError: true });

  const script = db.scripts.find(s => s.id === scriptId);
  if (script?.ownerId && script.ownerId !== uid) {
    addNotificationForUser(script.ownerId, {
      type: 'proposal_submitted',
      title: `New proposal from ${p.authorName}`,
      message: `${p.authorName} submitted changes for your review.`,
      scriptId,
      proposalId: p.id,
      actorId: uid,
      route: `/profile/collaborators?scriptId=${encodeURIComponent(scriptId)}&tab=review&proposalId=${encodeURIComponent(p.id)}`
    });
  }

  return { proposal: p, idempotentReplay: false };
}

export async function withdrawProposal(scriptId, proposalId, user) {
  const uid = user?.id || user?.uid;
  const p = ensureScriptProposals(scriptId).find(x => x.id === proposalId);
  if (!p) {
    const err = new Error('Proposal not found.');
    err.status = 404;
    throw err;
  }
  if (p.authorId !== uid) {
    const err = new Error('Only the proposal author can withdraw it.');
    err.status = 403;
    throw err;
  }
  if (p.status !== 'pending') {
    const err = new Error(`Only pending proposals can be withdrawn (current status: "${p.status}").`);
    err.status = 409;
    throw err;
  }
  const nowIso = new Date().toISOString();
  p.status = 'withdrawn';
  p.withdrawnAt = nowIso;
  p.updatedAt = nowIso;
  await persistScriptState(scriptId, { throwOnError: true });

  const script = db.scripts.find(s => s.id === scriptId);
  if (script?.ownerId && script.ownerId !== uid) {
    addNotificationForUser(script.ownerId, {
      type: 'proposal_withdrawn',
      title: 'Proposal withdrawn',
      message: `${p.authorName} withdrew a pending proposal.`,
      scriptId,
      proposalId: p.id,
      actorId: uid,
      route: `/profile/collaborators?scriptId=${encodeURIComponent(scriptId)}&tab=review`
    });
  }
  return { proposal: stripProposalForList(p) };
}

export async function acceptProposal(scriptId, proposalId, ownerUser, data = {}) {
  if (!isScriptOwner(scriptId, ownerUser)) {
    const err = new Error('Only the screenplay Owner can accept proposals.');
    err.status = 403;
    throw err;
  }
  const opId = data.operationId || null;
  const prev = findProcessedProposalOp(scriptId, opId);
  if (prev) return { ...prev.result, idempotentReplay: true };

  const p = ensureScriptProposals(scriptId).find(x => x.id === proposalId);
  if (!p) {
    const err = new Error('Proposal not found.');
    err.status = 404;
    throw err;
  }
  if (p.status === 'accepted' && p.resultingRevision) {
    return { proposal: stripProposalForList(p), revision: ensureOfficialRevisions(scriptId).find(r => r.revision === p.resultingRevision) || null, idempotentReplay: true };
  }
  if (p.status !== 'pending') {
    const err = new Error(`Proposal cannot be accepted because its status is "${p.status}".`);
    err.status = 409;
    throw err;
  }

  const currentSnapVer = p.currentSnapshotVersion || (Array.isArray(p.snapshotVersions) ? p.snapshotVersions.length : 1) || 1;
  if (data.expectedSnapshotVersion !== undefined && data.expectedSnapshotVersion !== null && Number(data.expectedSnapshotVersion) !== currentSnapVer) {
    const err = new Error('The Editor saved newer changes during review. Refreshing comparison to the latest snapshot.');
    err.status = 409;
    err.code = 'STALE_SNAPSHOT_VERSION';
    err.currentSnapshotVersion = currentSnapVer;
    throw err;
  }

  const currentRev = getCurrentOfficialRevisionNumber(scriptId);
  if (data.expectedOfficialRevision !== undefined && data.expectedOfficialRevision !== null && Number(data.expectedOfficialRevision) !== currentRev) {
    const err = new Error('Official screenplay revision changed during review. Refresh conflict analysis.');
    err.status = 409;
    err.code = 'STALE_OFFICIAL_REVISION';
    err.currentRevision = currentRev;
    throw err;
  }

  const compliance = assertE2EEPayloadCompliance(scriptId, {
    encryptedPayload: data.encryptedPayload || p.encryptedPayload || null,
    payload: data.payload || p.payload || null
  });

  const nextRev = currentRev + 1;
  const nowIso = new Date().toISOString();
  const nextScreenplay = applyPayloadToCanonicalScreenplay(scriptId, {
    ...compliance,
    nextRevision: nextRev,
    nowIso
  });

  const revisionRecord = {
    revision: nextRev,
    scriptId,
    authorId: p.authorId,
    authorName: p.authorName,
    approvedBy: ownerUser.id || ownerUser.uid,
    approvedByName: ownerUser.name || ownerUser.email || 'Owner',
    source: 'Accepted Collaborator Proposal',
    proposalId: p.id,
    acceptedSnapshotVersion: currentSnapVer,
    changeSummary: sanitizeChangeSummary(data.changeSummary || p.changeSummary),
    encrypted: compliance.encrypted,
    encryptedPayload: compliance.encryptedPayload,
    payload: compliance.payload,
    createdAt: nowIso
  };
  ensureOfficialRevisions(scriptId).push(revisionRecord);

  p.status = 'accepted';
  p.resultingRevision = nextRev;
  p.reviewedBy = ownerUser.id || ownerUser.uid;
  p.reviewedByName = ownerUser.name || ownerUser.email || 'Owner';
  p.reviewedAt = nowIso;
  p.updatedAt = nowIso;

  const result = {
    proposal: stripProposalForList(p),
    revision: { ...revisionRecord, payload: undefined, encryptedPayload: undefined },
    screenplayRevision: nextRev,
    screenplay: nextScreenplay
  };
  recordProcessedProposalOp(scriptId, opId, result);
  await persistScriptState(scriptId, { throwOnError: true });

  // Notify Editor (metadata only)
  if (p.authorId && p.authorId !== (ownerUser.id || ownerUser.uid)) {
    addNotificationForUser(p.authorId, {
      type: 'proposal_accepted',
      title: 'Your proposal was accepted',
      message: `Your proposed changes are now part of the official screenplay (Revision ${nextRev}).`,
      scriptId,
      proposalId: p.id,
      revision: nextRev,
      actorId: ownerUser.id || ownerUser.uid,
      route: `/profile/collaborators?scriptId=${encodeURIComponent(scriptId)}&tab=submissions&proposalId=${encodeURIComponent(p.id)}`
    });
  }

  // Notify other collaborators of new official revision (metadata only)
  const collabs = getCollaborators(scriptId) || [];
  for (const c of collabs) {
    const cid = c.userId || c.id;
    if (cid && cid !== (ownerUser.id || ownerUser.uid) && cid !== p.authorId && c.status === 'active') {
      addNotificationForUser(cid, {
        type: 'official_revision_published',
        title: 'Screenplay updated',
        message: `A new official revision (Revision ${nextRev}) is available.`,
        scriptId,
        revision: nextRev,
        actorId: ownerUser.id || ownerUser.uid,
        route: `/profile/collaborators?scriptId=${encodeURIComponent(scriptId)}&tab=history&revision=${nextRev}`
      });
    }
  }

  return result;
}

export async function rejectProposal(scriptId, proposalId, ownerUser, data = {}) {
  if (!isScriptOwner(scriptId, ownerUser)) {
    const err = new Error('Only the screenplay Owner can reject proposals.');
    err.status = 403;
    throw err;
  }
  const opId = data.operationId || null;
  const prev = findProcessedProposalOp(scriptId, opId);
  if (prev) return { ...prev.result, idempotentReplay: true };
  const p = ensureScriptProposals(scriptId).find(x => x.id === proposalId);
  if (!p) {
    const err = new Error('Proposal not found.');
    err.status = 404;
    throw err;
  }
  if (p.status !== 'pending') {
    const err = new Error(`Proposal cannot be rejected because its status is "${p.status}".`);
    err.status = 409;
    throw err;
  }
  const nowIso = new Date().toISOString();
  p.status = 'rejected';
  p.feedback = data.feedback ? String(data.feedback).trim().slice(0, 2000) : '';
  p.reviewedBy = ownerUser.id || ownerUser.uid;
  p.reviewedByName = ownerUser.name || ownerUser.email || 'Owner';
  p.reviewedAt = nowIso;
  p.updatedAt = nowIso;

  const result = { proposal: stripProposalForList(p) };
  recordProcessedProposalOp(scriptId, opId, result);
  await persistScriptState(scriptId, { throwOnError: true });

  if (p.authorId && p.authorId !== (ownerUser.id || ownerUser.uid)) {
    addNotificationForUser(p.authorId, {
      type: 'proposal_rejected',
      title: 'Your proposal needs revision',
      message: p.feedback ? 'The Owner reviewed your proposal and left feedback.' : 'The Owner reviewed your proposal.',
      scriptId,
      proposalId: p.id,
      actorId: ownerUser.id || ownerUser.uid,
      route: `/profile/collaborators?scriptId=${encodeURIComponent(scriptId)}&tab=submissions&proposalId=${encodeURIComponent(p.id)}`
    });
  }

  return result;
}

export async function createRevisedDraft(scriptId, rejectedProposalId, user) {
  const uid = user?.id || user?.uid;
  const orig = ensureScriptProposals(scriptId).find(x => x.id === rejectedProposalId);
  if (!orig) {
    const err = new Error('Original proposal not found.');
    err.status = 404;
    throw err;
  }
  if (orig.authorId !== uid) {
    const err = new Error('Only the original author can revise this proposal.');
    err.status = 403;
    throw err;
  }
  if (orig.status !== 'rejected') {
    const err = new Error('Only rejected proposals can be used to create a revised draft.');
    err.status = 409;
    throw err;
  }

  return await saveProposalDraft(scriptId, user, {
    createNew: true,
    parentProposalId: orig.id,
    baseRevision: getCurrentOfficialRevisionNumber(scriptId),
    summary: orig.summary ? `Revised: ${orig.summary}`.slice(0, 280) : '',
    changeSummary: orig.changeSummary,
    encryptedPayload: orig.encryptedPayload || null,
    payload: orig.payload ? JSON.parse(JSON.stringify(orig.payload)) : null
  });
}

function ensureUserRevisionTrashMap(userId, scriptId) {
  if (!db.revisionTrashByUser) db.revisionTrashByUser = {};
  if (!db.revisionTrashByUser[userId]) db.revisionTrashByUser[userId] = {};
  if (!db.revisionTrashByUser[userId][scriptId]) db.revisionTrashByUser[userId][scriptId] = {};
  return db.revisionTrashByUser[userId][scriptId];
}

export function listOfficialRevisions(scriptId, user) {
  const role = getUserRole(scriptId, user);
  if (!role) {
    const err = new Error('Access denied.');
    err.status = 403;
    throw err;
  }
  const uid = user?.id || user?.uid;
  const userTrash = (uid && db.revisionTrashByUser?.[uid]?.[scriptId]) || {};
  const revs = ensureOfficialRevisions(scriptId);
  const timeline = [...revs]
    .filter(r => !userTrash[String(r.revision)])
    .sort((a, b) => (b.revision || 0) - (a.revision || 0))
    .map(r => ({
      revision: r.revision,
      scriptId: r.scriptId,
      authorId: r.authorId,
      authorName: r.authorName,
      approvedBy: r.approvedBy || null,
      approvedByName: r.approvedByName || null,
      source: r.source,
      proposalId: r.proposalId || null,
      acceptedSnapshotVersion: r.acceptedSnapshotVersion || null,
      restoredFromRevision: r.restoredFromRevision || null,
      changeSummary: r.changeSummary || null,
      encrypted: Boolean(r.encrypted),
      createdAt: r.createdAt
    }));
  const trashCount = Object.values(userTrash).filter(entry => entry && !entry.permanentlyDeleted).length;
  return { role, currentOfficialRevision: getCurrentOfficialRevisionNumber(scriptId), revisions: timeline, trashCount };
}

export function listTrashedOfficialRevisions(scriptId, user) {
  const role = getUserRole(scriptId, user);
  if (!role) {
    const err = new Error('Access denied.');
    err.status = 403;
    throw err;
  }
  const uid = user?.id || user?.uid;
  const userTrash = ensureUserRevisionTrashMap(uid, scriptId);
  const items = Object.values(userTrash)
    .filter(entry => entry && !entry.permanentlyDeleted)
    .sort((a, b) => String(b.deletedAt || '').localeCompare(String(a.deletedAt || '')));
  return { role, items };
}

export async function trashOfficialRevisions(scriptId, revisionsList, user) {
  const role = getUserRole(scriptId, user);
  if (!role) {
    const err = new Error('Access denied.');
    err.status = 403;
    throw err;
  }
  const uid = user?.id || user?.uid;
  const userTrash = ensureUserRevisionTrashMap(uid, scriptId);
  const script = db.scripts.find(s => s.id === scriptId);
  const revs = ensureOfficialRevisions(scriptId);
  const nowIso = new Date().toISOString();
  const moved = [];

  for (const revNum of (Array.isArray(revisionsList) ? revisionsList : [revisionsList])) {
    const r = revs.find(x => Number(x.revision) === Number(revNum));
    if (!r) continue;
    userTrash[String(r.revision)] = {
      revision: r.revision,
      scriptId,
      scriptTitle: script?.title || 'Untitled Screenplay',
      authorName: r.authorName || 'Owner',
      source: r.source || 'Owner Edit',
      revisionCreatedAt: r.createdAt,
      deletedAt: nowIso
    };
    moved.push(r.revision);
  }
  await persistNotificationsState(uid, { throwOnError: true });
  return { moved, trashCount: Object.values(userTrash).filter(e => e && !e.permanentlyDeleted).length };
}

export async function restoreTrashedOfficialRevisions(scriptId, revisionsList, user) {
  const role = getUserRole(scriptId, user);
  if (!role) {
    const err = new Error('Access denied.');
    err.status = 403;
    throw err;
  }
  const uid = user?.id || user?.uid;
  const userTrash = ensureUserRevisionTrashMap(uid, scriptId);
  const restored = [];
  for (const revNum of (Array.isArray(revisionsList) ? revisionsList : [revisionsList])) {
    const key = String(Number(revNum));
    if (userTrash[key]) {
      delete userTrash[key];
      restored.push(Number(revNum));
    }
  }
  await persistNotificationsState(uid, { throwOnError: true });
  return { restored };
}

export async function permanentlyDeleteTrashedRevisions(scriptId, revisionsList, user) {
  const role = getUserRole(scriptId, user);
  if (!role) {
    const err = new Error('Access denied.');
    err.status = 403;
    throw err;
  }
  const uid = user?.id || user?.uid;
  const userTrash = ensureUserRevisionTrashMap(uid, scriptId);
  const deleted = [];
  for (const revNum of (Array.isArray(revisionsList) ? revisionsList : [revisionsList])) {
    const key = String(Number(revNum));
    if (userTrash[key]) {
      delete userTrash[key];
      deleted.push(Number(revNum));
    }
  }
  await persistNotificationsState(uid, { throwOnError: true });
  return { deleted };
}

export function getOfficialRevisionSnapshot(scriptId, revNum, user) {
  const role = getUserRole(scriptId, user);
  if (!role) {
    const err = new Error('Access denied.');
    err.status = 403;
    throw err;
  }
  const rev = ensureOfficialRevisions(scriptId).find(r => Number(r.revision) === Number(revNum));
  if (!rev) {
    const err = new Error(`Official revision ${revNum} not found.`);
    err.status = 404;
    throw err;
  }
  return rev;
}

export async function restoreOfficialRevision(scriptId, revNum, ownerUser, data = {}) {
  if (!isScriptOwner(scriptId, ownerUser)) {
    const err = new Error('Only the screenplay Owner can restore historical revisions.');
    err.status = 403;
    throw err;
  }
  const target = ensureOfficialRevisions(scriptId).find(r => Number(r.revision) === Number(revNum));
  if (!target) {
    const err = new Error(`Official revision ${revNum} not found.`);
    err.status = 404;
    throw err;
  }
  const compliance = assertE2EEPayloadCompliance(scriptId, {
    encryptedPayload: data.encryptedPayload || target.encryptedPayload || null,
    payload: data.payload || target.payload || null
  });

  const nextRev = getCurrentOfficialRevisionNumber(scriptId) + 1;
  const nowIso = new Date().toISOString();
  const nextScreenplay = applyPayloadToCanonicalScreenplay(scriptId, {
    ...compliance,
    nextRevision: nextRev,
    nowIso
  });

  const revisionRecord = {
    revision: nextRev,
    scriptId,
    authorId: ownerUser.id || ownerUser.uid,
    authorName: ownerUser.name || ownerUser.email || 'Owner',
    source: 'Historical Restore',
    proposalId: null,
    restoredFromRevision: Number(revNum),
    changeSummary: null,
    encrypted: compliance.encrypted,
    encryptedPayload: compliance.encryptedPayload,
    payload: compliance.payload,
    createdAt: nowIso
  };
  ensureOfficialRevisions(scriptId).push(revisionRecord);
  await persistScriptState(scriptId, { throwOnError: true });

  const collabs = getCollaborators(scriptId) || [];
  for (const c of collabs) {
    const cid = c.userId || (c.email ? resolveUserIdByEmail(c.email) : null) || c.id;
    const st = String(c.status || 'active').toLowerCase();
    if (cid && cid !== (ownerUser.id || ownerUser.uid) && st === 'active') {
      addNotificationForUser(cid, {
        type: 'official_revision_published',
        title: 'Screenplay updated',
        message: `Official revision ${nextRev} was published (restored from Revision ${revNum}).`,
        scriptId,
        revision: nextRev,
        actorId: ownerUser.id || ownerUser.uid,
        route: `/profile/collaborators?scriptId=${encodeURIComponent(scriptId)}&tab=history&revision=${nextRev}`
      });
      await persistNotificationsState(cid, { throwOnError: true });
    }
  }

  return { revision: { ...revisionRecord, payload: undefined, encryptedPayload: undefined }, screenplay: nextScreenplay };
}
