/**
 * SCRIPTORA Multi-User Data Store
 *
 * Clean, zero-seed state container backed by durable cloud persistence
 * (PostgreSQL or private Supabase Storage shards via cloudStore.js).
 */

import crypto from 'crypto';
import {
  saveShard,
  deleteShard,
  loadAllShards,
  flushCloudWrites,
  getPersistenceMode,
  verifyDurablePersistence,
  hashIdentifier
} from '../db/cloudStore.js';
import {
  loadRelationalAuthState,
  persistCanonicalUserStrict,
  persistAuthIdentityStrict,
  persistConflictAudit,
  isProductionFailClosed
} from '../db/identityStore.js';

export function createDefaultSettings() {
  return {
    autosave: true,
    darkMode: true,
    spellcheck: true,
    pageNumbers: true,
    scriptFont: "Courier Prime",
    revisionColor: "blue",
    collaborationNotifications: true,
    emailAlerts: true,
    aiTone: "cinematic",
    privacyMode: "strict",
    twoFactorEnabled: false,
    sessionTimeout: "7 days",
    storyboard: {
      defaultStyle: "Concept Art",
      defaultAspectRatio: "2.39:1",
      defaultVisualStyle: "Cinematic Concept Art",
      defaultShotSize: "Medium Shot",
      defaultCameraAngle: "Eye Level",
      defaultLens: "50mm Prime",
      defaultFocalLength: "50mm Prime",
      defaultLighting: "Auto / Scene-based",
      experienceLevel: "Intermediate",
      defaultProvider: "scriptora-concept",
      autoGenerateOnShotAdd: true,
      enablePromptEnhancement: true,
      enforceVisualConsistency: true
    }
  };
}

function buildEmptyDbState() {
  return {
    currentUser: null,
    users: [],
    userSettings: {},
    settings: createDefaultSettings(),
    scripts: [],
    screenplays: {},
    versions: {},
    collaborators: {},
    joinCodes: {},
    accessRequests: {},
    invitations: {},
    securityActivity: {},
    e2ee: {},
    userKeys: {},
    authIdentities: [],
    authSessions: [],
    identityConflicts: [],
    revokedTokens: {},
    notifications: [],
    notificationsByUser: {},
    projects: [],
    productionWorkspaces: [],
    productionResources: [],
    productionDocuments: [],
    productionProposals: [],
    productionAudit: [],
    productionScenes: [],
    productionBreakdown: [],
    productionCallSheets: [],
    productionSchedule: [],
    productionReadiness: [],
    productionRecycleBin: [],
    storyboards: [],
    storyboardRecycleBin: [],
    planningBeats: {},
    proposals: {},
    officialRevisions: {},
    proposalOpLog: {},
    revisionTrashByUser: {},
    ragConsents: {},
    aiAccountConsents: {}
  };
}

export const db = buildEmptyDbState();

let hydrationPromise = null;
let hydrated = false;

export function resetInMemoryDb() {
  const empty = buildEmptyDbState();
  for (const key of Object.keys(empty)) {
    db[key] = empty[key];
  }
  hydrated = false;
  hydrationPromise = null;
}

export function getUserSettings(user) {
  if (!user || !user.id) return createDefaultSettings();
  if (!db.userSettings) db.userSettings = {};
  if (!db.userSettings[user.id]) {
    const existingUser = db.users.find(u => u.id === user.id);
    db.userSettings[user.id] = existingUser?.settings
      ? {
          ...createDefaultSettings(),
          ...existingUser.settings,
          storyboard: {
            ...createDefaultSettings().storyboard,
            ...(existingUser.settings.storyboard || {})
          }
        }
      : createDefaultSettings();
  }
  return db.userSettings[user.id];
}

export function updateUserSettings(user, updates = {}) {
  if (!user || !user.id) return createDefaultSettings();
  const current = getUserSettings(user);
  const next = {
    ...current,
    ...updates,
    storyboard: updates.storyboard
      ? { ...current.storyboard, ...updates.storyboard }
      : current.storyboard
  };
  db.userSettings[user.id] = next;
  const userRecord = db.users.find(u => u.id === user.id);
  if (userRecord) {
    userRecord.settings = next;
    userRecord.updatedAt = new Date().toISOString();
    persistUserState(userRecord);
  }
  return next;
}

export function getNotificationsForUser(user) {
  if (!user || !user.id) return [];
  if (!db.notificationsByUser) db.notificationsByUser = {};
  if (!db.notificationsByUser[user.id]) {
    db.notificationsByUser[user.id] = [];
  }
  return db.notificationsByUser[user.id];
}

export async function addNotificationAndPersist(userId, notification) {
  if (!userId || !notification) return null;
  if (!db.notificationsByUser) db.notificationsByUser = {};
  if (!db.notificationsByUser[userId]) {
    db.notificationsByUser[userId] = [];
  }
  const entry = {
    id: notification.id || `notif-${Date.now()}-${Math.floor(Math.random() * 1000)}`,
    userId,
    read: false,
    timestamp: 'Just now',
    createdAt: new Date().toISOString(),
    ...notification
  };
  db.notificationsByUser[userId].unshift(entry);
  await persistNotificationsState(userId, { throwOnError: true });
  return entry;
}

export function addNotificationForUser(userId, notification) {
  if (!userId || !notification) return null;
  if (!db.notificationsByUser) db.notificationsByUser = {};
  if (!db.notificationsByUser[userId]) {
    db.notificationsByUser[userId] = [];
  }
  const entry = {
    id: notification.id || `notif-${Date.now()}-${Math.floor(Math.random() * 1000)}`,
    userId,
    read: false,
    timestamp: 'Just now',
    createdAt: new Date().toISOString(),
    ...notification
  };
  db.notificationsByUser[userId].unshift(entry);
  persistNotificationsState(userId);
  return entry;
}

export function resolveUserIdByEmail(email) {
  if (!email) return null;
  const clean = String(email).trim().toLowerCase();
  const found = db.users.find(u => (u.email || '').toLowerCase() === clean);
  return found?.id || null;
}

export function persistUserState(userOrId) {
  const user = typeof userOrId === 'string'
    ? db.users.find(u => u.id === userOrId)
    : userOrId;
  if (!user || !user.id) return Promise.resolve(false);
  const payload = {
    ...user,
    settings: db.userSettings[user.id] || user.settings || createDefaultSettings()
  };
  return saveShard('users', user.id, payload, user.id).catch(err => {
    console.warn('[DB] Failed persisting user:', err.message);
    return false;
  });
}

const scriptPersistQueues = new Map();

export function persistScriptState(scriptId, { throwOnError = false } = {}) {
  if (!scriptId) return Promise.resolve(false);
  const prev = scriptPersistQueues.get(scriptId) || Promise.resolve();
  const next = prev.catch(() => {}).then(async () => {
    const script = db.scripts.find(s => s.id === scriptId);
    if (!script) return false;

    const payload = {
      script,
      screenplay: db.screenplays[scriptId] || null,
      versions: db.versions[scriptId] || [],
      collaborators: db.collaborators[scriptId] || [],
      joinCode: db.joinCodes[scriptId] || null,
      accessRequests: db.accessRequests[scriptId] || [],
      invitations: db.invitations[scriptId] || [],
      securityActivity: db.securityActivity[scriptId] || [],
      e2ee: db.e2ee[scriptId] || null,
      planningBeats: db.planningBeats[scriptId] || [],
      planningTombstones: db.planningTombstones?.[scriptId] || [],
      planningOpLog: db.planningOpLog?.[scriptId] || [],
      proposals: db.proposals?.[scriptId] || [],
      officialRevisions: db.officialRevisions?.[scriptId] || [],
      proposalOpLog: db.proposalOpLog?.[scriptId] || [],
      production: {
        workspace: db.productionWorkspaces.find(w => w.scriptId === scriptId) || null,
        resources: db.productionResources.filter(r => r.scriptId === scriptId),
        documents: db.productionDocuments.filter(d => d.scriptId === scriptId),
        proposals: db.productionProposals.filter(p => p.scriptId === scriptId),
        audit: db.productionAudit.filter(a => a.scriptId === scriptId),
        scenes: db.productionScenes.filter(s => s.scriptId === scriptId),
        breakdown: db.productionBreakdown.filter(b => b.scriptId === scriptId),
        callSheets: db.productionCallSheets.filter(c => c.scriptId === scriptId),
        schedule: db.productionSchedule.filter(s => s.scriptId === scriptId),
        readiness: db.productionReadiness.filter(r => r.scriptId === scriptId),
        recycleBin: (db.productionRecycleBin || []).filter(r => r.scriptId === scriptId)
      },
      updatedAt: new Date().toISOString()
    };

    try {
      const saved = await saveShard('scripts', scriptId, payload, script.ownerId || null);
      if (!saved) {
        const isIntentionalTestMemory = process.env.NODE_ENV === 'test' && process.env.ENABLE_CLOUD_DB !== 'true';
        if (isIntentionalTestMemory) return true;
        const err = new Error('Durable persistence unavailable: script state was not saved to cloud storage.');
        err.status = 503;
        err.code = 'PERSISTENCE_UNAVAILABLE';
        if (throwOnError) throw err;
        return false;
      }
      return true;
    } catch (err) {
      console.warn(`[DB] Failed persisting script ${scriptId}:`, err.message);
      if (throwOnError) throw err;
      return false;
    }
  });
  scriptPersistQueues.set(scriptId, next.catch(() => {}));
  return next;
}

export function deleteScriptCloudState(scriptId) {
  if (!scriptId) return Promise.resolve(false);
  return Promise.all([
    deleteShard('scripts', scriptId),
    deleteShard('storyboards', scriptId)
  ]).catch(err => {
    console.warn(`[DB] Failed deleting script cloud state ${scriptId}:`, err.message);
    return false;
  });
}

export function persistStoryboardState(scriptId) {
  if (!scriptId) return Promise.resolve(false);
  const payload = {
    scriptId,
    storyboards: db.storyboards.filter(sb => sb.scriptId === scriptId),
    recycleBin: (db.storyboardRecycleBin || []).filter(item => item.scriptId === scriptId),
    updatedAt: new Date().toISOString()
  };
  const script = db.scripts.find(s => s.id === scriptId);
  return saveShard('storyboards', scriptId, payload, script?.ownerId || null).catch(err => {
    console.warn(`[DB] Failed persisting storyboard ${scriptId}:`, err.message);
    return false;
  });
}

export async function persistNotificationsState(userId, { throwOnError = false } = {}) {
  if (!userId) return false;
  const payload = {
    userId,
    notifications: (db.notificationsByUser[userId] || []).slice(0, 150),
    revisionTrash: db.revisionTrashByUser?.[userId] || {},
    updatedAt: new Date().toISOString()
  };
  try {
    const saved = await saveShard('notifications', userId, payload, userId);
    if (!saved) {
      const isIntentionalTestMemory = process.env.NODE_ENV === 'test' && process.env.ENABLE_CLOUD_DB !== 'true';
      if (isIntentionalTestMemory) return true;
      const err = new Error('Durable persistence unavailable: notification state was not saved to cloud storage.');
      err.status = 503;
      err.code = 'PERSISTENCE_UNAVAILABLE';
      if (throwOnError) throw err;
      return false;
    }
    return true;
  } catch (err) {
    console.warn(`[DB] Failed persisting notifications for ${userId}:`, err.message);
    if (throwOnError) throw err;
    return false;
  }
}

export function persistUserKeyState(email, keyRecord) {
  if (!email || !keyRecord) return Promise.resolve(false);
  const keyId = hashIdentifier(email);
  return saveShard('userkeys', keyId, keyRecord, keyRecord.userId || null).catch(err => {
    console.warn('[DB] Failed persisting user public key:', err.message);
    return false;
  });
}

export function persistRevokedTokensState() {
  const nowSec = Math.floor(Date.now() / 1000);
  const pruned = {};
  for (const [jti, exp] of Object.entries(db.revokedTokens || {})) {
    if (typeof exp === 'number' && exp > nowSec) {
      pruned[jti] = exp;
    }
  }
  db.revokedTokens = pruned;
  return saveShard('revoked', 'tokens', { tokens: pruned }, null).catch(err => {
    console.warn('[DB] Failed persisting revoked tokens:', err.message);
    return false;
  });
}

export function hydrateScriptPayload(payload) {
  if (!payload || !payload.script || !payload.script.id) return;
  const scriptId = payload.script.id;

  const sIdx = db.scripts.findIndex(s => s.id === scriptId);
  if (sIdx !== -1) db.scripts[sIdx] = payload.script;
  else db.scripts.push(payload.script);

  if (payload.screenplay) db.screenplays[scriptId] = payload.screenplay;
  if (Array.isArray(payload.versions)) db.versions[scriptId] = payload.versions;
  if (Array.isArray(payload.collaborators)) db.collaborators[scriptId] = payload.collaborators;
  if (payload.joinCode) db.joinCodes[scriptId] = payload.joinCode;
  if (Array.isArray(payload.accessRequests)) db.accessRequests[scriptId] = payload.accessRequests;
  if (Array.isArray(payload.invitations)) db.invitations[scriptId] = payload.invitations;
  if (Array.isArray(payload.securityActivity)) db.securityActivity[scriptId] = payload.securityActivity;
  if (payload.e2ee) db.e2ee[scriptId] = payload.e2ee;
  if (Array.isArray(payload.planningBeats)) db.planningBeats[scriptId] = payload.planningBeats;
  if (Array.isArray(payload.proposals)) {
    if (!db.proposals) db.proposals = {};
    db.proposals[scriptId] = payload.proposals;
  }
  if (Array.isArray(payload.officialRevisions)) {
    if (!db.officialRevisions) db.officialRevisions = {};
    db.officialRevisions[scriptId] = payload.officialRevisions;
  }
  if (Array.isArray(payload.proposalOpLog)) {
    if (!db.proposalOpLog) db.proposalOpLog = {};
    db.proposalOpLog[scriptId] = payload.proposalOpLog;
  }
  if (Array.isArray(payload.planningTombstones)) {
    if (!db.planningTombstones) db.planningTombstones = {};
    db.planningTombstones[scriptId] = payload.planningTombstones;
  }
  if (Array.isArray(payload.planningOpLog)) {
    if (!db.planningOpLog) db.planningOpLog = {};
    db.planningOpLog[scriptId] = payload.planningOpLog;
  }

  const prod = payload.production;
  if (!prod) return;

  db.productionWorkspaces = db.productionWorkspaces.filter(w => w.scriptId !== scriptId);
  if (prod.workspace) db.productionWorkspaces.push(prod.workspace);

  db.productionResources = db.productionResources.filter(r => r.scriptId !== scriptId).concat(prod.resources || []);
  db.productionDocuments = db.productionDocuments.filter(d => d.scriptId !== scriptId).concat(prod.documents || []);
  db.productionProposals = db.productionProposals.filter(p => p.scriptId !== scriptId).concat(prod.proposals || []);
  db.productionAudit = db.productionAudit.filter(a => a.scriptId !== scriptId).concat(prod.audit || []);
  db.productionScenes = db.productionScenes.filter(s => s.scriptId !== scriptId).concat(prod.scenes || []);

  db.productionBreakdown = db.productionBreakdown.filter(b => b.scriptId !== scriptId);
  if (Array.isArray(prod.breakdown)) {
    db.productionBreakdown = db.productionBreakdown.concat(prod.breakdown);
  } else if (prod.breakdown) {
    db.productionBreakdown.push(prod.breakdown);
  }

  db.productionCallSheets = db.productionCallSheets.filter(c => c.scriptId !== scriptId).concat(prod.callSheets || []);
  db.productionSchedule = db.productionSchedule.filter(s => s.scriptId !== scriptId).concat(prod.schedule || []);

  db.productionReadiness = db.productionReadiness.filter(r => r.scriptId !== scriptId);
  if (Array.isArray(prod.readiness)) {
    db.productionReadiness = db.productionReadiness.concat(prod.readiness);
  } else if (prod.readiness) {
    db.productionReadiness.push(prod.readiness);
  }

  db.productionRecycleBin = (db.productionRecycleBin || [])
    .filter(r => r.scriptId !== scriptId)
    .concat(Array.isArray(prod.recycleBin) ? prod.recycleBin : []);
}

function normalizePhoneLegacy(phone) {
  if (!phone) return '';
  const digits = String(phone).trim();
  if (!digits) return '';
  const cleaned = digits.replace(/[\s()-]/g, '');
  if (cleaned.startsWith('+')) return `+${cleaned.slice(1).replace(/\D/g, '')}`;
  const d = cleaned.replace(/\D/g, '');
  if (d.length === 10) return `+91${d}`;
  if (d.length >= 7) return `+${d}`;
  return '';
}

function mergeIdentityRecord(ident) {
  if (!ident || !ident.provider || !ident.providerSubject) return;
  const idx = db.authIdentities.findIndex(
    i => i.provider === ident.provider && i.providerSubject === ident.providerSubject
  );
  if (idx !== -1) {
    db.authIdentities[idx] = { ...db.authIdentities[idx], ...ident };
  } else {
    db.authIdentities.push(ident);
  }
}

async function backfillLegacyUsersToIdentities(persistBackfill = false) {
  const seenEmails = new Map();
  const seenPhones = new Map();

  for (const u of db.users) {
    if (!u || !u.id || u.accountStatus === 'deleted') continue;

    const rawEmail = (u.email || '').trim().toLowerCase();
    const isSyntheticEmail =
      rawEmail.endsWith('@phone.scriptora.studio') ||
      rawEmail.endsWith('@scriptora.studio') && rawEmail.startsWith('user-');
    const cleanEmail = rawEmail && !isSyntheticEmail ? rawEmail : '';

    if (cleanEmail) {
      if (seenEmails.has(cleanEmail) && seenEmails.get(cleanEmail) !== u.id) {
        const conflict = {
          id: `conf_${hashIdentifier(`email:${cleanEmail}:${seenEmails.get(cleanEmail)}:${u.id}`).slice(0, 16)}`,
          conflictType: 'duplicate_email',
          identifier: cleanEmail,
          existingUserId: seenEmails.get(cleanEmail),
          conflictingUserId: u.id,
          details: { reason: 'Legacy users shared normalized email; manual resolution required' }
        };
        db.identityConflicts.push(conflict);
        await persistConflictAudit(conflict);
        console.warn(`[Migration] Duplicate legacy email conflict detected (not auto-merged) for user IDs ${conflict.existingUserId} and ${conflict.conflictingUserId}`);
        continue;
      }
      seenEmails.set(cleanEmail, u.id);
    }

    const providers = Array.isArray(u.authProviders) ? u.authProviders : [u.provider || 'email'];
    const nowIso = new Date().toISOString();

    if ((u.passwordHash || providers.includes('email')) && cleanEmail) {
      const exists = db.authIdentities.some(i => i.provider === 'email' && i.providerSubject === cleanEmail);
      if (!exists) {
        const ident = {
          id: `ident_${hashIdentifier(`email:${cleanEmail}`).slice(0, 20)}`,
          userId: u.id,
          provider: 'email',
          providerSubject: cleanEmail,
          firebaseUid: null,
          email: cleanEmail,
          emailVerified: Boolean(u.emailVerified),
          phoneNumber: null,
          phoneVerified: false,
          status: 'active',
          verifiedAt: u.emailVerified ? (u.createdAt || nowIso) : null,
          linkedAt: u.createdAt || nowIso,
          lastUsedAt: u.updatedAt || u.createdAt || nowIso,
          createdAt: u.createdAt || nowIso
        };
        mergeIdentityRecord(ident);
        if (persistBackfill) {
          await persistCanonicalUserStrict(u).catch(() => {});
          await persistAuthIdentityStrict(ident).catch(() => {});
        }
      }
    }

    if ((providers.includes('google') || u.firebaseUid) && cleanEmail) {
      const subject = u.googleSub || u.firebaseUid || cleanEmail;
      const exists = db.authIdentities.some(i => i.provider === 'google' && i.providerSubject === subject);
      if (!exists) {
        const ident = {
          id: `ident_${hashIdentifier(`google:${subject}`).slice(0, 20)}`,
          userId: u.id,
          provider: 'google',
          providerSubject: subject,
          firebaseUid: u.firebaseUid || null,
          email: cleanEmail,
          emailVerified: true,
          phoneNumber: null,
          phoneVerified: false,
          status: 'active',
          verifiedAt: u.createdAt || nowIso,
          linkedAt: u.createdAt || nowIso,
          lastUsedAt: u.updatedAt || u.createdAt || nowIso,
          createdAt: u.createdAt || nowIso
        };
        mergeIdentityRecord(ident);
        if (persistBackfill) {
          await persistCanonicalUserStrict(u).catch(() => {});
          await persistAuthIdentityStrict(ident).catch(() => {});
        }
      }
    }

    const e164Phone = normalizePhoneLegacy(u.phone);
    if ((providers.includes('phone') || e164Phone) && e164Phone) {
      if (seenPhones.has(e164Phone) && seenPhones.get(e164Phone) !== u.id) {
        const conflict = {
          id: `conf_${hashIdentifier(`phone:${e164Phone}:${seenPhones.get(e164Phone)}:${u.id}`).slice(0, 16)}`,
          conflictType: 'duplicate_phone',
          identifier: e164Phone,
          existingUserId: seenPhones.get(e164Phone),
          conflictingUserId: u.id
        };
        db.identityConflicts.push(conflict);
        await persistConflictAudit(conflict);
        continue;
      }
      seenPhones.set(e164Phone, u.id);

      const exists = db.authIdentities.some(i => i.provider === 'phone' && i.providerSubject === e164Phone);
      if (!exists) {
        const ident = {
          id: `ident_${hashIdentifier(`phone:${e164Phone}`).slice(0, 20)}`,
          userId: u.id,
          provider: 'phone',
          providerSubject: e164Phone,
          firebaseUid: u.firebaseUid || null,
          email: null,
          emailVerified: false,
          phoneNumber: e164Phone,
          phoneVerified: Boolean(u.phoneVerified),
          status: 'active',
          verifiedAt: u.phoneVerified ? (u.createdAt || nowIso) : null,
          linkedAt: u.createdAt || nowIso,
          lastUsedAt: u.updatedAt || u.createdAt || nowIso,
          createdAt: u.createdAt || nowIso
        };
        mergeIdentityRecord(ident);
        if (persistBackfill) {
          await persistCanonicalUserStrict(u).catch(() => {});
          await persistAuthIdentityStrict(ident).catch(() => {});
        }
      }
    }
  }
}

export async function hydrateCloudDb({ force = false } = {}) {
  if (hydrated && !force) return db;
  if (hydrationPromise && !force) return hydrationPromise;

  hydrationPromise = (async () => {
    const mode = getPersistenceMode();
    if (mode === 'memory') {
      if (isProductionFailClosed()) {
        const err = new Error('SCRIPTORA cannot run in production without durable cloud persistence (SUPABASE_URL + SUPABASE_SERVICE_ROLE_KEY or DATABASE_URL).');
        err.status = 503;
        throw err;
      }
      hydrated = true;
      return db;
    }

    if (force) {
      resetInMemoryDb();
    }

    try {
      if (isProductionFailClosed()) {
        const health = await verifyDurablePersistence();
        if (!health.ok) {
          const err = new Error(`Durable cloud persistence verification failed: ${health.reason || health.mode}`);
          err.status = 503;
          throw err;
        }
      }

      const [shards, relAuth] = await Promise.all([
        loadAllShards(),
        loadRelationalAuthState()
      ]);

      // 1. Hydrate legacy/shard users first so workspace records never lose existing owners
      for (const item of shards.users || []) {
        const u = item.data;
        if (!u || !u.id) continue;
        const idx = db.users.findIndex(x => x.id === u.id);
        if (idx !== -1) db.users[idx] = u;
        else db.users.push(u);
        if (u.settings) {
          db.userSettings[u.id] = {
            ...createDefaultSettings(),
            ...u.settings,
            storyboard: {
              ...createDefaultSettings().storyboard,
              ...(u.settings.storyboard || {})
            }
          };
        }
      }

      // 2. Merge authoritative relational users, preserving passwordHash & existing attributes
      for (const ru of relAuth.users || []) {
        const idx = db.users.findIndex(x => x.id === ru.id);
        if (idx !== -1) {
          db.users[idx] = {
            ...db.users[idx],
            ...ru,
            passwordHash: ru.passwordHash || db.users[idx].passwordHash || null
          };
        } else {
          db.users.push(ru);
        }
        if (ru.settings) {
          db.userSettings[ru.id] = {
            ...createDefaultSettings(),
            ...ru.settings,
            storyboard: {
              ...createDefaultSettings().storyboard,
              ...(ru.settings.storyboard || {})
            }
          };
        }
      }

      // 3. Hydrate identities from shards and relational identity registry
      for (const item of shards.identities || []) {
        mergeIdentityRecord(item.data);
      }
      for (const ri of relAuth.identities || []) {
        mergeIdentityRecord(ri);
      }

      // 4. Hydrate active sessions & revoked JTIs
      const nowMs = Date.now();
      for (const item of shards.sessions || []) {
        const s = item.data;
        if (s && s.sessionId && new Date(s.expiresAt).getTime() > nowMs) {
          const idx = db.authSessions.findIndex(x => x.sessionId === s.sessionId);
          if (idx !== -1) db.authSessions[idx] = s;
          else db.authSessions.push(s);
        }
      }
      for (const rs of relAuth.sessions || []) {
        if (rs && rs.sessionId && new Date(rs.expiresAt).getTime() > nowMs) {
          const idx = db.authSessions.findIndex(x => x.sessionId === rs.sessionId);
          if (idx !== -1) db.authSessions[idx] = rs;
          else db.authSessions.push(rs);
        }
      }

      for (const item of shards.scripts || []) {
        hydrateScriptPayload(item.data);
      }

      for (const item of shards.storyboards || []) {
        const sbPayload = item.data;
        if (!sbPayload || !sbPayload.scriptId) continue;
        db.storyboards = db.storyboards.filter(sb => sb.scriptId !== sbPayload.scriptId).concat(sbPayload.storyboards || []);
        db.storyboardRecycleBin = (db.storyboardRecycleBin || [])
          .filter(r => r.scriptId !== sbPayload.scriptId)
          .concat(sbPayload.recycleBin || []);
      }

      for (const item of shards.notifications || []) {
        const np = item.data;
        if (np && np.userId) {
          db.notificationsByUser[np.userId] = Array.isArray(np.notifications) ? np.notifications : [];
          if (np.revisionTrash && typeof np.revisionTrash === 'object') {
            if (!db.revisionTrashByUser) db.revisionTrashByUser = {};
            db.revisionTrashByUser[np.userId] = np.revisionTrash;
          }
        }
      }

      for (const item of shards.userkeys || []) {
        const uk = item.data;
        if (uk && uk.email) {
          db.userKeys[uk.email.toLowerCase()] = uk;
        }
      }

      const nowSec = Math.floor(Date.now() / 1000);
      for (const item of shards.revoked || []) {
        const map = item.data?.tokens || {};
        for (const [jti, exp] of Object.entries(map)) {
          if (typeof exp === 'number' && exp > nowSec) {
            db.revokedTokens[jti] = exp;
          }
        }
      }

      if (!db.ragConsents) db.ragConsents = {};
      if (!db.aiAccountConsents) db.aiAccountConsents = {};
      for (const item of shards.rag_consent || []) {
        const rec = item.data;
        if (!rec || !rec.user_id) continue;
        if (rec.scope === 'account_non_e2ee' || rec.script_id === '*') {
          db.aiAccountConsents[rec.user_id] = rec;
        } else if (rec.script_id) {
          db.ragConsents[`${rec.user_id}:${rec.script_id}`] = rec;
        }
      }

      // 5. Idempotently backfill any legacy users without identity records
      await backfillLegacyUsersToIdentities(true);

      hydrateAiCacheRecords(shards.ai_cache || []);
      hydrated = true;
      console.log(`[CloudStore:${mode}|Identity:${relAuth.mode}] Hydrated ${db.users.length} users, ${db.authIdentities.length} identities, ${db.scripts.length} scripts.`);
    } catch (err) {
      hydrationPromise = null;
      console.error('[CloudStore] Hydration error:', err.message);
      if (isProductionFailClosed()) {
        hydrated = false;
        throw err;
      }
      hydrated = true;
    }

    return db;
  })();

  return hydrationPromise;
}

import { hydrateAiCacheRecords } from '../services/rag/aiCacheService.js';

export async function ensureDbReady() {
  if (!hydrated) {
    await hydrateCloudDb();
  }
}

export { flushCloudWrites, getPersistenceMode, deleteShard, saveShard };
