/**
 * User-scoped, screenplay-scoped collaboration activity tracker.
 * Computes metadata-only fingerprints for Review and History without
 * touching screenplay plaintext, encryption keys, or shared script metadata.
 */

const STORAGE_PREFIX = 'scriptora_collab_seen';

function getStorageKey(userId, scriptId) {
  const uid = String(userId || 'anon').trim() || 'anon';
  const sid = String(scriptId || '').trim();
  if (!sid) return null;
  return `${STORAGE_PREFIX}:${uid}:${sid}`;
}

export function getActiveCollaborators(collaborators = []) {
  if (!Array.isArray(collaborators)) return [];
  return collaborators.filter(c => {
    if (!c || typeof c !== 'object') return false;
    if (c.isInvitation === true) return false;
    const role = String(c.role || '').trim();
    if (role === 'Owner') return false;
    const status = String(c.status || 'active').toLowerCase();
    return status === 'active';
  });
}

export function computeReviewFingerprint(proposals = [], role = 'Viewer') {
  if (role !== 'Owner' && role !== 'Editor') return 'no-access';
  if (!Array.isArray(proposals) || proposals.length === 0) return 'empty';
  const parts = proposals
    .map(p => [
      String(p.id || ''),
      String(p.status || ''),
      String(p.currentSnapshotVersion || 1),
      String(p.updatedAt || ''),
      String(p.submittedAt || ''),
      String(p.reviewedAt || ''),
      String(p.feedbackUpdatedAt || (p.feedback ? (p.reviewedAt || p.updatedAt || '') : ''))
    ].join(':'))
    .sort();
  return `rev:${role}:${parts.join('|')}`;
}

export function computeHistoryFingerprint(revRes) {
  if (!revRes || typeof revRes !== 'object') return 'empty';
  const curRev = Number(revRes.currentOfficialRevision || 0);
  const revs = Array.isArray(revRes.revisions) ? revRes.revisions : [];
  if (revs.length === 0) return `hist:${curRev}:empty`;
  const parts = revs
    .map(r => [
      String(r.revision ?? ''),
      String(r.id ?? r.revision ?? ''),
      String(r.updatedAt || ''),
      String(r.createdAt || ''),
      String(r.source || ''),
      String(r.restoredFromRevision ?? '')
    ].join(':'))
    .sort();
  return `hist:${curRev}:${parts.join('|')}`;
}

export function readSeenActivity(userId, scriptId) {
  const key = getStorageKey(userId, scriptId);
  if (!key || typeof localStorage === 'undefined') {
    return { lastSeenReviewActivity: null, lastSeenHistoryActivity: null };
  }
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return { lastSeenReviewActivity: null, lastSeenHistoryActivity: null };
    const parsed = JSON.parse(raw);
    return {
      lastSeenReviewActivity: typeof parsed?.lastSeenReviewActivity === 'string' ? parsed.lastSeenReviewActivity : null,
      lastSeenHistoryActivity: typeof parsed?.lastSeenHistoryActivity === 'string' ? parsed.lastSeenHistoryActivity : null
    };
  } catch (_) {
    return { lastSeenReviewActivity: null, lastSeenHistoryActivity: null };
  }
}

export function writeSeenActivity(userId, scriptId, patch = {}) {
  const key = getStorageKey(userId, scriptId);
  if (!key || typeof localStorage === 'undefined') return;
  const current = readSeenActivity(userId, scriptId);
  const next = {
    lastSeenReviewActivity: patch.lastSeenReviewActivity !== undefined ? patch.lastSeenReviewActivity : current.lastSeenReviewActivity,
    lastSeenHistoryActivity: patch.lastSeenHistoryActivity !== undefined ? patch.lastSeenHistoryActivity : current.lastSeenHistoryActivity
  };
  try {
    localStorage.setItem(key, JSON.stringify(next));
  } catch (_) {}
}

export function markReviewActivitySeen(userId, scriptId, fingerprint) {
  if (!scriptId || typeof fingerprint !== 'string') return;
  writeSeenActivity(userId, scriptId, { lastSeenReviewActivity: fingerprint });
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent('scriptora:collab-activity-seen', {
      detail: { scriptId, kind: 'review', fingerprint }
    }));
  }
}

export function markHistoryActivitySeen(userId, scriptId, fingerprint) {
  if (!scriptId || typeof fingerprint !== 'string') return;
  writeSeenActivity(userId, scriptId, { lastSeenHistoryActivity: fingerprint });
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent('scriptora:collab-activity-seen', {
      detail: { scriptId, kind: 'history', fingerprint }
    }));
  }
}

export function evaluateActivityIndicators({ userId, scriptId, reviewFingerprint, historyFingerprint, hasCollaborators }) {
  if (!hasCollaborators) {
    return { showReviewDot: false, showHistoryDot: false, showThreeDot: false };
  }
  const seen = readSeenActivity(userId, scriptId);

  // Establish sensible initial baseline on first installation of activity tracking
  let showReviewDot = false;
  if (reviewFingerprint && reviewFingerprint !== 'no-access') {
    if (seen.lastSeenReviewActivity === null) {
      writeSeenActivity(userId, scriptId, { lastSeenReviewActivity: reviewFingerprint });
    } else {
      showReviewDot = seen.lastSeenReviewActivity !== reviewFingerprint;
    }
  }

  let showHistoryDot = false;
  if (historyFingerprint) {
    if (seen.lastSeenHistoryActivity === null) {
      writeSeenActivity(userId, scriptId, { lastSeenHistoryActivity: historyFingerprint });
    } else {
      showHistoryDot = seen.lastSeenHistoryActivity !== historyFingerprint;
    }
  }

  return {
    showReviewDot,
    showHistoryDot,
    showThreeDot: showReviewDot || showHistoryDot
  };
}
