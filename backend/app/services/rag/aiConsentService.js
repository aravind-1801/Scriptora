/**
 * SCRIPTORA — Unified Server-Side AI Data-Processing Authorization Service.
 *
 * One durable account-level authorization per authenticated user covers all
 * eligible non-E2EE cloud screenplays across AI Chat, RAG, Emotion, Theme,
 * Cinema, Logline, and Synopsis.
 *
 * Strict privacy boundaries:
 * - E2EE screenplays are NEVER implicitly authorized by account-level consent;
 *   they require explicit per-screenplay consent.
 * - Legacy per-screenplay grants are preserved as-is and NEVER elevated to
 *   account-wide consent.
 * - Client-supplied consent booleans are never trusted.
 */
import { db, saveShard, getPersistenceMode } from '../../models/db.js';
import { deleteRagIndex } from './intelligenceRagService.js';

export const AI_CONSENT_POLICY_VERSION = '2.0';
export const AI_CONSENT_SCOPE_ACCOUNT = 'account_non_e2ee';
export const AI_CONSENT_PROVIDERS = Object.freeze(['groq', 'gemini']);

function ensureConsentBuckets() {
  if (!db.ragConsents) db.ragConsents = {};
  if (!db.aiAccountConsents) db.aiAccountConsents = {};
}

export function getAccountAiConsent(userId) {
  ensureConsentBuckets();
  const rec = userId ? db.aiAccountConsents[userId] : null;
  if (!rec) {
    return {
      user_id: userId || null,
      granted: false,
      scope: AI_CONSENT_SCOPE_ACCOUNT,
      policy_version: AI_CONSENT_POLICY_VERSION,
      providers: AI_CONSENT_PROVIDERS,
      updated_at: null,
      revoked_at: null,
      status: 'not_granted',
    };
  }
  return {
    user_id: rec.user_id,
    granted: Boolean(rec.granted),
    scope: rec.scope || AI_CONSENT_SCOPE_ACCOUNT,
    policy_version: rec.policy_version || AI_CONSENT_POLICY_VERSION,
    providers: Array.isArray(rec.providers) ? rec.providers : AI_CONSENT_PROVIDERS,
    updated_at: rec.updated_at || null,
    revoked_at: rec.revoked_at || null,
    status: rec.granted ? 'granted' : 'revoked',
  };
}

export function getEffectiveAiConsent(userId, scriptId = null, { isE2ee = false } = {}) {
  ensureConsentBuckets();
  if (!userId) {
    return { granted: false, source: 'unauthenticated', scope: null };
  }
  // E2EE screenplays strictly require explicit per-screenplay consent.
  if (isE2ee) {
    const perScript = scriptId ? db.ragConsents[`${userId}:${scriptId}`] : null;
    return {
      granted: Boolean(perScript?.granted),
      source: perScript?.granted ? 'per_screenplay_e2ee' : 'e2ee_consent_required',
      scope: 'per_screenplay_e2ee',
      updated_at: perScript?.updated_at || null,
    };
  }

  // Non-E2EE cloud screenplays: account-level grant OR explicit legacy per-screenplay grant.
  const acct = db.aiAccountConsents[userId];
  if (acct?.granted) {
    return {
      granted: true,
      source: 'account',
      scope: acct.scope || AI_CONSENT_SCOPE_ACCOUNT,
      policy_version: acct.policy_version || AI_CONSENT_POLICY_VERSION,
      updated_at: acct.updated_at || null,
    };
  }
  // If user explicitly revoked account-level consent, block unless newly re-granted.
  if (acct && acct.granted === false && acct.revoked_at) {
    return {
      granted: false,
      source: 'account_revoked',
      scope: AI_CONSENT_SCOPE_ACCOUNT,
      revoked_at: acct.revoked_at,
    };
  }

  if (scriptId) {
    const perScript = db.ragConsents[`${userId}:${scriptId}`];
    if (perScript?.granted) {
      return {
        granted: true,
        source: 'per_screenplay_legacy',
        scope: 'per_screenplay',
        updated_at: perScript.updated_at || null,
      };
    }
  }

  return {
    granted: false,
    source: 'not_granted',
    scope: AI_CONSENT_SCOPE_ACCOUNT,
  };
}

export async function setAccountAiConsent(userId, granted) {
  ensureConsentBuckets();
  const now = new Date().toISOString();
  const isGranted = Boolean(granted);
  const rec = {
    user_id: userId,
    script_id: '*',
    scope: AI_CONSENT_SCOPE_ACCOUNT,
    policy_version: AI_CONSENT_POLICY_VERSION,
    providers: [...AI_CONSENT_PROVIDERS],
    granted: isGranted,
    updated_at: now,
    revoked_at: isGranted ? null : now,
  };

  let persisted = false;
  if (getPersistenceMode() !== 'memory') {
    persisted = Boolean(await saveShard('rag_consent', `account_${userId}`, rec, userId));
    if (!persisted) {
      const err = new Error('Could not persist AI authorization durably. Please retry.');
      err.status = 503;
      throw err;
    }
  }

  db.aiAccountConsents[userId] = rec;

  let clearedIndexes = 0;
  if (!isGranted) {
    // Delete all user-owned cached RAG indexes when authorization is revoked.
    const scriptIds = new Set();
    for (const s of db.scripts || []) {
      if (s?.id) scriptIds.add(s.id);
    }
    for (const sid of scriptIds) {
      try {
        const del = await deleteRagIndex(userId, sid);
        if (del?.deleted) clearedIndexes++;
      } catch (_) {}
    }
  }

  return {
    ...rec,
    status: isGranted ? 'granted' : 'revoked',
    persisted,
    ...(isGranted ? {} : { cleared_indexes: clearedIndexes }),
  };
}

export async function revokeAccountAiConsent(userId) {
  return setAccountAiConsent(userId, false);
}
