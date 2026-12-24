/**
 * SCRIPTORA Authoritative Local Repository
 *
 * High-level local workspace repository backed strictly by IndexedDB
 * (`localDatabase.js`) with synchronous hydrated snapshot access for UI
 * renderers, BroadcastChannel multi-tab sync within the same browser profile,
 * and managed Blob/ObjectURL lifecycle for storyboard images.
 */

import {
  STORES,
  openLocalDatabase,
  ensureInstallationMetadata,
  getRecord,
  getAllRecords,
  putRecord,
  deleteRecord,
  clearAllWorkspaceStores,
  getKv,
  setKv,
  deleteKv,
  onWorkspaceBroadcast,
  notifyWorkspaceUpdated
} from './localDatabase.js';
import { migrateLegacyLocalStorageIfNeeded, dataUrlToBlob } from './localMigration.js';
import { analyzeScreenplayDeterministic, computeScreenplayHashSync } from '../engine/screenplayAnalytics.js';
import { extractProductionBreakdownDeterministic } from '../engine/productionExtractor.js';
import { answerQueryDeterministic, buildDeterministicBrief } from '../engine/screenplayQa.js';

// In-memory hydrated mirror populated strictly from IndexedDB transactions.
// Never acts as a silent fallback if IndexedDB itself fails.
const cache = {
  initialized: false,
  installationId: null,
  signedOut: false,
  profile: null,
  settings: null,
  selectedScriptId: null,
  autoSaveEnabled: true,
  autoSaveByScript: new Map(),
  theme: 'light',
  scripts: [],
  screenplays: new Map(),
  versions: new Map(),
  storyboards: new Map(),
  storyboardPreferences: null,
  storyboardRecycleBin: new Map(),
  productionData: new Map(),
  intelligence: new Map(),
  chatHistory: [],
  notifications: [],
  cryptoKv: new Map(),
  blobUrls: new Map() // blobId -> { objectUrl, blob, mimeType, size }
};

let initPromise = null;
const subscriberCallbacks = new Set();

const DEFAULT_SETTINGS = {
  editorFont: 'Courier Prime',
  fontSize: '12pt',
  autoSave: 'Instant',
  syncCloud: false,
  theme: 'light',
  aiAssistant: true,
  defaultAspectRatio: '16:9'
};

export function onLocalWorkspaceChange(cb) {
  subscriberCallbacks.add(cb);
  return () => subscriberCallbacks.delete(cb);
}

function emitWorkspaceChange(area, detail = {}) {
  subscriberCallbacks.forEach((cb) => {
    try {
      cb({ area, detail });
    } catch (err) {
      console.warn('[LocalRepo] Subscriber callback error:', err);
    }
  });
}

const objectUrlToBlobId = new Map();

function registerBlobObjectUrl(blobRecord) {
  if (!blobRecord || !blobRecord.id || !blobRecord.blob) return null;
  const existing = cache.blobUrls.get(blobRecord.id);
  if (existing && existing.objectUrl) {
    objectUrlToBlobId.set(existing.objectUrl, blobRecord.id);
    return existing.objectUrl;
  }
  let objectUrl = null;
  if (typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function') {
    try {
      objectUrl = URL.createObjectURL(blobRecord.blob);
    } catch (_) {
      objectUrl = null;
    }
  }
  cache.blobUrls.set(blobRecord.id, {
    objectUrl,
    blob: blobRecord.blob,
    mimeType: blobRecord.mimeType || blobRecord.blob.type || 'image/png',
    size: blobRecord.size || blobRecord.blob.size || 0
  });
  if (objectUrl) {
    objectUrlToBlobId.set(objectUrl, blobRecord.id);
  }
  return objectUrl;
}

export function revokeBlobUrl(blobId) {
  if (!blobId) return;
  const entry = cache.blobUrls.get(blobId);
  if (entry) {
    if (entry.objectUrl) {
      objectUrlToBlobId.delete(entry.objectUrl);
      if (typeof URL !== 'undefined' && typeof URL.revokeObjectURL === 'function') {
        try {
          URL.revokeObjectURL(entry.objectUrl);
        } catch (_) {}
      }
    }
    cache.blobUrls.delete(blobId);
  }
}

export function revokeAllBlobUrls() {
  Array.from(cache.blobUrls.keys()).forEach(revokeBlobUrl);
}

export function canonicalizeBlobUri(uri) {
  if (!uri || typeof uri !== 'string') return uri;
  if (uri.startsWith('blob:') && objectUrlToBlobId.has(uri)) {
    return `idb-blob://${objectUrlToBlobId.get(uri)}`;
  }
  return uri;
}

export function extractBlobId(uri) {
  if (typeof uri !== 'string') return null;
  if (uri.startsWith('idb-blob://')) {
    return uri.slice('idb-blob://'.length).trim() || null;
  }
  if (uri.startsWith('blob:') && objectUrlToBlobId.has(uri)) {
    return objectUrlToBlobId.get(uri);
  }
  return null;
}

export function resolveBlobUriSync(uri) {
  const blobId = extractBlobId(uri);
  if (!blobId) return uri;
  const entry = cache.blobUrls.get(blobId);
  if (entry && entry.objectUrl) {
    return entry.objectUrl;
  }
  if (entry && entry.blob && typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function') {
    entry.objectUrl = URL.createObjectURL(entry.blob);
    return entry.objectUrl;
  }
  // Asynchronous backfill if a new blob arrived from another tab
  getRecord(STORES.STORYBOARD_BLOBS, blobId)
    .then((rec) => {
      if (rec?.blob) {
        registerBlobObjectUrl(rec);
        emitWorkspaceChange('storyboard-blob-ready', { blobId });
      }
    })
    .catch(() => {});
  return uri;
}

async function loadSnapshotFromIndexedDB() {
  const [
    meta,
    profile,
    settings,
    selectedScriptId,
    autoSavePref,
    themePref,
    chatHistory,
    notifications,
    storyboardPreferences,
    signedOutFlag,
    scripts,
    screenplays,
    versions,
    storyboards,
    blobs,
    recycleBins,
    productionList,
    intelligenceList,
    allKv
  ] = await Promise.all([
    ensureInstallationMetadata(),
    getKv('profile', null),
    getKv('settings', null),
    getKv('selectedScriptId', null),
    getKv('pref:autosave', true),
    getKv('pref:theme', 'light'),
    getKv('chatHistory', []),
    getKv('notifications', []),
    getKv('storyboardPreferences', null),
    getKv('session:signedOut', false),
    getAllRecords(STORES.SCRIPTS),
    getAllRecords(STORES.SCREENPLAYS),
    getAllRecords(STORES.VERSIONS),
    getAllRecords(STORES.STORYBOARDS),
    getAllRecords(STORES.STORYBOARD_BLOBS),
    getAllRecords(STORES.STORYBOARD_RECYCLE_BIN),
    getAllRecords(STORES.PRODUCTION),
    getAllRecords(STORES.INTELLIGENCE),
    getAllRecords(STORES.KV)
  ]);

  cache.installationId = meta?.installationId || null;
  cache.signedOut = Boolean(signedOutFlag);
  cache.profile = profile || null;
  cache.settings = settings ? { ...DEFAULT_SETTINGS, ...settings, syncCloud: false } : { ...DEFAULT_SETTINGS };
  cache.selectedScriptId = selectedScriptId || null;
  cache.autoSaveEnabled = autoSavePref !== false;
  cache.theme = themePref || cache.settings.theme || 'light';
  cache.chatHistory = Array.isArray(chatHistory) ? chatHistory : [];
  cache.notifications = Array.isArray(notifications) ? notifications : [];
  cache.storyboardPreferences = storyboardPreferences || null;
  cache.scripts = (Array.isArray(scripts) ? scripts : [])
    .filter((s) => !s?.inRecycleBin && !s?.deletedAt)
    .sort((a, b) => {
      const tA = new Date(a?.updatedAt || a?.createdAt || 0).getTime();
      const tB = new Date(b?.updatedAt || b?.createdAt || 0).getTime();
      return tB - tA;
    });

  cache.screenplays.clear();
  (screenplays || []).forEach((sp) => {
    if (sp?.id) cache.screenplays.set(sp.id, sp);
  });

  cache.versions.clear();
  (versions || []).forEach((v) => {
    if (v?.scriptId) cache.versions.set(v.scriptId, v.versions || []);
  });

  cache.storyboards.clear();
  (storyboards || []).forEach((sb) => {
    if (sb?.key && sb?.storyboard) cache.storyboards.set(sb.key, sb.storyboard);
  });

  // Refresh blob registry cleanly while preserving valid existing object URLs
  const liveBlobIds = new Set((blobs || []).map((b) => b?.id).filter(Boolean));
  Array.from(cache.blobUrls.keys()).forEach((id) => {
    if (!liveBlobIds.has(id)) revokeBlobUrl(id);
  });
  (blobs || []).forEach((rec) => {
    if (rec?.id && rec?.blob) registerBlobObjectUrl(rec);
  });

  cache.storyboardRecycleBin.clear();
  (recycleBins || []).forEach((bin) => {
    if (bin?.scriptId) cache.storyboardRecycleBin.set(bin.scriptId, bin.items || []);
  });

  cache.productionData.clear();
  (productionList || []).forEach((prod) => {
    if (prod?.scriptId) cache.productionData.set(prod.scriptId, prod);
  });

  cache.intelligence.clear();
  (intelligenceList || []).forEach((intel) => {
    if (intel?.scriptId) cache.intelligence.set(intel.scriptId, intel);
  });

  cache.cryptoKv.clear();
  (allKv || []).forEach((entry) => {
    if (entry?.key && entry.key.startsWith('crypto:')) {
      cache.cryptoKv.set(entry.key.slice('crypto:'.length), entry.value);
    }
  });

  cache.initialized = true;
}

export async function initLocalRepository() {
  if (cache.initialized) return cache;
  if (initPromise) return initPromise;

  initPromise = (async () => {
    await openLocalDatabase();
    await ensureInstallationMetadata();
    await migrateLegacyLocalStorageIfNeeded();
    await loadSnapshotFromIndexedDB();

    onWorkspaceBroadcast(async (msg) => {
      try {
        await loadSnapshotFromIndexedDB();
        emitWorkspaceChange(msg.area || 'remote-tab', msg.detail || {});
      } catch (err) {
        console.warn('[LocalRepo] Broadcast reload error:', err);
      }
    });

    return cache;
  })();

  try {
    return await initPromise;
  } finally {
    initPromise = null;
  }
}

export async function reloadLocalRepository() {
  await loadSnapshotFromIndexedDB();
  emitWorkspaceChange('reload', {});
  return cache;
}

// =========================================================================
// SYNCHRONOUS CACHE READERS (Hydrated from IndexedDB on startup/writes)
// =========================================================================

export function getInstallationId() {
  return cache.installationId;
}

export function isLocalRepoInitialized() {
  return cache.initialized;
}

export function getCachedProfile() {
  if (cache.signedOut) return null;
  return cache.profile ? { ...cache.profile } : null;
}

export function isLocalSignedOutSync() {
  return Boolean(cache.signedOut);
}

export function hasLocalAuthenticatedSessionSync() {
  if (cache.signedOut) return false;
  if (
    cache.profile &&
    typeof cache.profile === 'object' &&
    (cache.profile.id || cache.profile.email || cache.profile.name || cache.profile.displayName || cache.profile.phone)
  ) {
    return true;
  }
  // Preserve existing active local workspaces created prior to the initial-entry auth gate
  if (
    (Array.isArray(cache.scripts) && cache.scripts.length > 0) ||
    cache.storyboards.size > 0 ||
    (Array.isArray(cache.chatHistory) && cache.chatHistory.length > 0)
  ) {
    return true;
  }
  if (typeof localStorage !== 'undefined') {
    try {
      const legacyUser = localStorage.getItem('scriptora_user');
      if (legacyUser) {
        const parsed = JSON.parse(legacyUser);
        if (parsed && (parsed.id || parsed.email || parsed.displayName || parsed.name)) {
          return true;
        }
      }
    } catch (_) {}
  }
  return false;
}

export async function setLocalSignedOut(signedOut) {
  await initLocalRepository();
  const next = Boolean(signedOut);
  await setKv('session:signedOut', next);
  cache.signedOut = next;
  notifyWorkspaceUpdated('auth', { signedOut: next });
  emitWorkspaceChange('auth', { signedOut: next });
  return next;
}

export function getCachedSettings() {
  return cache.settings ? { ...cache.settings } : { ...DEFAULT_SETTINGS };
}

export function getCachedSelectedScriptId() {
  return cache.selectedScriptId;
}

export function getCachedAutoSave() {
  return cache.autoSaveEnabled;
}

export function getCachedAutoSaveForScript(uid, scriptId) {
  const key = `pref:autosave:${String(uid || 'anon')}:${String(scriptId || 'global')}`;
  if (cache.autoSaveByScript && cache.autoSaveByScript.has(key)) {
    return cache.autoSaveByScript.get(key);
  }
  return null;
}

export async function getAutoSavePreferenceForScript(uid, scriptId) {
  await initLocalRepository();
  const key = `pref:autosave:${String(uid || 'anon')}:${String(scriptId || 'global')}`;
  const raw = await getKv(key, null);
  if (raw === true || raw === 'true') {
    cache.autoSaveByScript.set(key, true);
    return true;
  }
  if (raw === false || raw === 'false') {
    cache.autoSaveByScript.set(key, false);
    return false;
  }
  return null;
}

export async function setAutoSavePreferenceForScript(uid, scriptId, enabled) {
  await initLocalRepository();
  const key = `pref:autosave:${String(uid || 'anon')}:${String(scriptId || 'global')}`;
  const boolVal = Boolean(enabled);
  await setKv(key, boolVal);
  if (cache.autoSaveByScript) cache.autoSaveByScript.set(key, boolVal);
  return boolVal;
}

export function getCachedTheme() {
  return cache.theme || 'light';
}

export function getCachedScripts() {
  return cache.scripts.map((s) => ({ ...s }));
}

export function getCachedScreenplay(scriptId) {
  if (!scriptId) return null;
  const sp = cache.screenplays.get(scriptId);
  return sp ? JSON.parse(JSON.stringify(sp)) : null;
}

export function getCachedChatHistory() {
  return [...cache.chatHistory];
}

export function getCachedCryptoValue(key) {
  return cache.cryptoKv.has(key) ? cache.cryptoKv.get(key) : null;
}

// =========================================================================
// PROFILE, SETTINGS, PREFERENCES, CHAT & NOTIFICATIONS
// =========================================================================

export async function getProfile() {
  await initLocalRepository();
  const stored = await getKv('profile', null);
  cache.profile = stored || null;
  return cache.profile ? { ...cache.profile } : null;
}

export async function saveProfile(profile) {
  await initLocalRepository();
  if (!profile) {
    await deleteKv('profile');
    cache.profile = null;
    notifyWorkspaceUpdated('profile', { cleared: true });
    emitWorkspaceChange('profile', { cleared: true });
    return null;
  }
  const normalized = { ...profile };
  if (normalized.name && !normalized.avatarInitials) {
    const parts = String(normalized.name).trim().split(/\s+/);
    normalized.avatarInitials = parts.length > 1
      ? `${parts[0][0]}${parts[parts.length - 1][0]}`.toUpperCase()
      : parts[0].substring(0, 2).toUpperCase();
  }
  normalized.updatedAt = new Date().toISOString();
  await setKv('profile', normalized);
  cache.profile = normalized;
  notifyWorkspaceUpdated('profile', { id: normalized.id });
  emitWorkspaceChange('profile', { profile: normalized });
  return { ...normalized };
}

export async function getSettings() {
  await initLocalRepository();
  const stored = await getKv('settings', null);
  cache.settings = stored ? { ...DEFAULT_SETTINGS, ...stored, syncCloud: false } : { ...DEFAULT_SETTINGS };
  return { ...cache.settings };
}

export async function saveSettings(updates = {}) {
  await initLocalRepository();
  const current = await getSettings();
  const merged = { ...current, ...updates, syncCloud: false };
  await setKv('settings', merged);
  if (updates.theme) {
    await setKv('pref:theme', updates.theme);
    cache.theme = updates.theme;
  }
  if (updates.autoSave !== undefined) {
    const boolVal = updates.autoSave === 'Instant' || updates.autoSave === true || updates.autoSave === 'true';
    await setKv('pref:autosave', boolVal);
    cache.autoSaveEnabled = boolVal;
  }
  cache.settings = merged;
  notifyWorkspaceUpdated('settings');
  emitWorkspaceChange('settings', merged);
  return { ...merged };
}

export async function setSelectedScriptId(scriptId) {
  await initLocalRepository();
  const val = scriptId || null;
  await setKv('selectedScriptId', val);
  cache.selectedScriptId = val;
  notifyWorkspaceUpdated('selectedScriptId', { selectedScriptId: val });
  return val;
}

export async function setAutoSavePreference(enabled) {
  await initLocalRepository();
  const boolVal = enabled !== false;
  await setKv('pref:autosave', boolVal);
  cache.autoSaveEnabled = boolVal;
  await saveSettings({ autoSave: boolVal ? 'Instant' : 'Manual' });
  return boolVal;
}

export async function setThemePreference(theme) {
  await initLocalRepository();
  const val = theme === 'dark' ? 'dark' : 'light';
  await setKv('pref:theme', val);
  cache.theme = val;
  await saveSettings({ theme: val });
  return val;
}

export async function getChatHistory() {
  await initLocalRepository();
  const history = await getKv('chatHistory', []);
  cache.chatHistory = Array.isArray(history) ? history : [];
  return [...cache.chatHistory];
}

export async function appendChatMessage(role, text) {
  await initLocalRepository();
  const history = await getChatHistory();
  const next = [...history, { role, text, timestamp: new Date().toISOString() }].slice(-50);
  await setKv('chatHistory', next);
  cache.chatHistory = next;
  notifyWorkspaceUpdated('chatHistory');
  return next;
}

export async function clearChatHistory() {
  await initLocalRepository();
  await setKv('chatHistory', []);
  cache.chatHistory = [];
  notifyWorkspaceUpdated('chatHistory');
  return [];
}

export async function getNotifications() {
  await initLocalRepository();
  const list = await getKv('notifications', []);
  cache.notifications = Array.isArray(list) ? list : [];
  const unreadCount = cache.notifications.filter((n) => !n.read).length;
  return { notifications: [...cache.notifications], unreadCount };
}

export async function addNotification(notification) {
  await initLocalRepository();
  const { notifications } = await getNotifications();
  const item = {
    id: notification.id || `notif_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
    title: notification.title || 'Workspace Update',
    message: notification.message || '',
    category: notification.category || 'system',
    read: false,
    timestamp: new Date().toISOString(),
    ...notification
  };
  const next = [item, ...notifications].slice(0, 50);
  await setKv('notifications', next);
  cache.notifications = next;
  notifyWorkspaceUpdated('notifications');
  emitWorkspaceChange('notifications', { notifications: next });
  return item;
}

export async function markNotificationRead(id) {
  await initLocalRepository();
  const { notifications } = await getNotifications();
  const next = notifications.map((n) => (n.id === id ? { ...n, read: true } : n));
  await setKv('notifications', next);
  cache.notifications = next;
  notifyWorkspaceUpdated('notifications');
  return { success: true };
}

export async function markAllNotificationsRead() {
  await initLocalRepository();
  const { notifications } = await getNotifications();
  const next = notifications.map((n) => ({ ...n, read: true }));
  await setKv('notifications', next);
  cache.notifications = next;
  notifyWorkspaceUpdated('notifications');
  return { success: true };
}

export async function getCryptoValue(key, defaultValue = null) {
  await initLocalRepository();
  const rec = await getKv(`crypto:${key}`, null);
  if (rec !== null) {
    cache.cryptoKv.set(key, rec);
    return rec;
  }
  return defaultValue;
}

export async function setCryptoValue(key, value) {
  await initLocalRepository();
  if (value === null || value === undefined) {
    await deleteKv(`crypto:${key}`);
    cache.cryptoKv.delete(key);
  } else {
    await setKv(`crypto:${key}`, value);
    cache.cryptoKv.set(key, value);
  }
  notifyWorkspaceUpdated('crypto', { key });
  return value;
}

// =========================================================================
// SCRIPTS, SCREENPLAYS & VERSIONS
// =========================================================================

function countScreenplayWords(sp) {
  if (!sp || !Array.isArray(sp.scenes)) return 0;
  let words = 0;
  sp.scenes.forEach((sc) => {
    (sc.blocks || []).forEach((b) => {
      ['content', 'char1', 'dia1', 'char2', 'dia2'].forEach((field) => {
        if (typeof b[field] === 'string' && b[field].trim()) {
          words += b[field].trim().split(/\s+/).length;
        }
      });
    });
  });
  return words;
}

function createEmptyScreenplayModel(scriptMeta) {
  return {
    id: scriptMeta.id,
    title: scriptMeta.title || 'Untitled Screenplay',
    format: scriptMeta.format || 'Feature',
    genre: scriptMeta.genre || 'Drama',
    acts: [{ id: 'act-1', name: 'Act I' }],
    scenes: [
      {
        id: 'scene-1',
        actId: 'act-1',
        number: 1,
        slugline: '',
        blocks: [{ id: `b-${Date.now()}-1`, type: 'scene', content: '' }]
      }
    ],
    characters: [],
    wordCount: 0,
    updatedAt: new Date().toISOString()
  };
}

export async function getScripts(query = {}) {
  await initLocalRepository();
  const all = await getAllRecords(STORES.SCRIPTS);
  cache.scripts = (all || [])
    .filter((s) => !s?.inRecycleBin && !s?.deletedAt)
    .sort((a, b) => {
      const tA = new Date(a?.updatedAt || a?.createdAt || 0).getTime();
      const tB = new Date(b?.updatedAt || b?.createdAt || 0).getTime();
      return tB - tA;
    });

  let results = [...cache.scripts];
  if (query.status) {
    results = results.filter((s) => (s.status || 'Active') === query.status);
  }
  if (query.search) {
    const q = String(query.search).toLowerCase();
    results = results.filter((s) =>
      String(s.title || '').toLowerCase().includes(q) ||
      String(s.genre || '').toLowerCase().includes(q)
    );
  }
  return results;
}

export async function getScript(id) {
  await initLocalRepository();
  if (!id) return null;
  const rec = await getRecord(STORES.SCRIPTS, id);
  return rec ? { ...rec } : null;
}

export async function createScript(scriptData = {}) {
  await initLocalRepository();
  const id = scriptData.id || `script_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
  const nowIso = new Date().toISOString();
  const newScript = {
    id,
    title: (scriptData.title || 'Untitled Screenplay').trim(),
    format: scriptData.format || 'Feature',
    genre: scriptData.genre || 'Drama',
    logline: scriptData.logline || '',
    status: scriptData.status || 'Active',
    draft: scriptData.draft || 'Draft 1.0',
    industry: scriptData.industry || 'International / Hollywood',
    pages: 1,
    scenesCount: 1,
    wordsCount: 0,
    wordCount: 0,
    currentScene: 'Scene 1',
    isCurrentDraft: true,
    archived: false,
    updated: 'Just now',
    createdAt: nowIso,
    updatedAt: nowIso,
    lastEdited: 'Just now'
  };

  for (const prev of cache.scripts) {
    if (prev.isCurrentDraft) {
      await putRecord(STORES.SCRIPTS, { ...prev, isCurrentDraft: false });
    }
  }
  await putRecord(STORES.SCRIPTS, newScript);

  const initialScreenplay = createEmptyScreenplayModel(newScript);
  await putRecord(STORES.SCREENPLAYS, initialScreenplay);
  await putRecord(STORES.VERSIONS, {
    scriptId: id,
    versions: [
      {
        id: `v-${Date.now()}`,
        name: newScript.draft,
        notes: 'Initial local draft created',
        timestamp: nowIso,
        wordCount: 0,
        snapshot: initialScreenplay
      }
    ]
  });

  cache.scripts = [newScript, ...cache.scripts.filter((s) => s.id !== id)];
  cache.screenplays.set(id, initialScreenplay);
  cache.versions.set(id, (await getRecord(STORES.VERSIONS, id))?.versions || []);
  await setSelectedScriptId(id);

  notifyWorkspaceUpdated('scripts', { scriptId: id, action: 'create' });
  emitWorkspaceChange('scripts', { scripts: cache.scripts });
  return { ...newScript };
}

export async function updateScript(id, updates = {}) {
  await initLocalRepository();
  const existing = await getRecord(STORES.SCRIPTS, id);
  if (!existing) throw new Error('Screenplay not found in local workspace.');

  const updated = {
    ...existing,
    ...updates,
    id,
    updatedAt: new Date().toISOString(),
    lastEdited: 'Just now'
  };
  await putRecord(STORES.SCRIPTS, updated);

  // Sync title to screenplay document as well
  const existingSp = await getRecord(STORES.SCREENPLAYS, id);
  if (existingSp && updates.title && existingSp.title !== updates.title) {
    const updatedSp = { ...existingSp, title: updates.title, updatedAt: updated.updatedAt };
    await putRecord(STORES.SCREENPLAYS, updatedSp);
    cache.screenplays.set(id, updatedSp);
  }

  cache.scripts = cache.scripts.map((s) => (s.id === id ? updated : s));
  notifyWorkspaceUpdated('scripts', { scriptId: id, action: 'update' });
  emitWorkspaceChange('scripts', { scripts: cache.scripts });
  return { ...updated };
}

export async function duplicateScript(id) {
  await initLocalRepository();
  const orig = await getRecord(STORES.SCRIPTS, id);
  if (!orig) throw new Error('Original screenplay not found.');
  const origSp = await getScreenplay(id);

  const newId = `script_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
  const nowIso = new Date().toISOString();
  const copy = {
    ...orig,
    id: newId,
    title: `${orig.title} (Copy)`,
    createdAt: nowIso,
    updatedAt: nowIso,
    lastEdited: 'Just now'
  };
  await putRecord(STORES.SCRIPTS, copy);

  if (origSp) {
    const spCopy = {
      ...JSON.parse(JSON.stringify(origSp)),
      id: newId,
      title: copy.title,
      updatedAt: nowIso
    };
    await putRecord(STORES.SCREENPLAYS, spCopy);
    cache.screenplays.set(newId, spCopy);
  }

  cache.scripts = [copy, ...cache.scripts];
  notifyWorkspaceUpdated('scripts', { scriptId: newId, action: 'duplicate' });
  emitWorkspaceChange('scripts', { scripts: cache.scripts });
  return { ...copy };
}

export async function setCurrentDraft(scriptId) {
  await initLocalRepository();
  if (!scriptId) return await getScripts();
  const existingAll = await getAllRecords(STORES.SCRIPTS);
  const nextAll = [];
  for (const sc of (existingAll || [])) {
    if (sc.inRecycleBin || sc.deletedAt) continue;
    const next = {
      ...sc,
      isCurrentDraft: sc.id === scriptId,
      updated: sc.id === scriptId ? 'Just now' : (sc.updated || 'Recently')
    };
    await putRecord(STORES.SCRIPTS, next);
    nextAll.push(next);
  }
  cache.scripts = nextAll.sort((a, b) => new Date(b?.updatedAt || b?.createdAt || 0) - new Date(a?.updatedAt || a?.createdAt || 0));
  await setSelectedScriptId(scriptId);
  notifyWorkspaceUpdated('scripts', { scriptId, action: 'setCurrentDraft' });
  emitWorkspaceChange('scripts', { scripts: cache.scripts });
  return [...cache.scripts];
}

export async function archiveScript(id) {
  const existing = await getRecord(STORES.SCRIPTS, id);
  const nextArchived = !(existing?.archived || existing?.status === 'Archived');
  return updateScript(id, {
    status: nextArchived ? 'Archived' : 'Active',
    archived: nextArchived
  });
}

export async function getScriptRecycleBin() {
  await initLocalRepository();
  const all = await getAllRecords(STORES.SCRIPTS);
  const recycled = (all || [])
    .filter((s) => Boolean(s?.inRecycleBin || s?.deletedAt))
    .sort((a, b) => new Date(b?.deletedAt || b?.updatedAt || 0) - new Date(a?.deletedAt || a?.updatedAt || 0));

  const enriched = [];
  for (const s of recycled) {
    const sp = await getRecord(STORES.SCREENPLAYS, s.id);
    const sbBin = await getStoryboardRecycleBin(s.id);
    const bucket = await getProductionBucket(s.id);
    const groupId = s.deletionGroupId || null;
    const matchesCascade = (it) =>
      it && (groupId ? it.deletionGroupId === groupId : it.cascadeFromScriptId === s.id);
    const sbCount = (sbBin || []).filter(matchesCascade).length;
    const prodMatches = (bucket?.recycleBin || []).filter(matchesCascade);
    const breakdownCount = prodMatches.filter((i) => i.moduleType === 'breakdown').length;
    const scheduleCount = prodMatches.filter((i) => i.moduleType === 'schedule').length;
    const callSheetsCount = prodMatches.filter((i) => i.moduleType === 'call-sheets').length;
    const documentsCount = prodMatches.filter((i) => i.moduleType === 'documents').length;
    const resourcesCount = prodMatches.filter((i) => i.moduleType === 'resources').length;
    enriched.push({
      ...s,
      scenesCount: Array.isArray(sp?.scenes) ? sp.scenes.length : (s.scenesCount || 1),
      wordCount: sp?.wordCount ?? s.wordCount ?? 0,
      importedFromPdf: sp?.importMetadata?.sourceFormat === 'pdf' || Boolean(s.importedFromPdf),
      linkedCounts: {
        storyboards: sbCount,
        breakdown: breakdownCount,
        schedule: scheduleCount,
        callSheets: callSheetsCount,
        documents: documentsCount,
        resources: resourcesCount,
        total: sbCount + breakdownCount + scheduleCount + callSheetsCount + documentsCount + resourcesCount
      }
    });
  }
  return enriched;
}

export async function restoreScriptFromRecycleBin(id, { restoreChildren = true } = {}) {
  await initLocalRepository();
  const rec = await getRecord(STORES.SCRIPTS, id);
  if (!rec) throw new Error('Recycled screenplay not found.');

  const groupId = rec.deletionGroupId || null;
  const hasActiveCurrent = cache.scripts.some((s) => s.id !== id && s.isCurrentDraft);
  const restored = {
    ...rec,
    inRecycleBin: false,
    deletedAt: null,
    isCurrentDraft: !hasActiveCurrent,
    updated: 'Just now',
    updatedAt: new Date().toISOString()
  };
  delete restored.deletionGroupId;
  delete restored.recycleDependencyMap;
  await putRecord(STORES.SCRIPTS, restored);

  let restoredChildrenCount = 0;
  if (restoreChildren) {
    // 1. Restore cascade storyboard scenes preserving shots & blobs
    const sbBin = await getStoryboardRecycleBin(id);
    const keepSbBin = [];
    for (const rawItem of sbBin || []) {
      const matchesCascade = groupId ? rawItem.deletionGroupId === groupId : rawItem.cascadeFromScriptId === id;
      if (!matchesCascade) {
        keepSbBin.push(rawItem);
        continue;
      }
      const rawSb = rawItem.storyboard || rawItem.data || rawItem;
      const targetSceneId = rawSb.sceneId || rawItem.sceneId || rawItem.originalSceneId || 'scene-1';
      const existingSb = await getStoryboard(id, targetSceneId);
      const rawShots = Array.isArray(rawSb.shots) ? rawSb.shots : (Array.isArray(rawItem.shots) ? rawItem.shots : []);
      const mergedMap = new Map((existingSb?.shots || []).map((s) => [s.id, s]));
      for (const s of rawShots) {
        const clean = { ...s };
        delete clean.isDeleted;
        delete clean.deletedAt;
        if (!mergedMap.has(clean.id)) mergedMap.set(clean.id, clean);
      }
      const nextSb = {
        ...(existingSb || {}),
        ...JSON.parse(JSON.stringify(rawSb)),
        scriptId: id,
        sceneId: targetSceneId,
        shots: Array.from(mergedMap.values()).map((s, i) => ({ ...s, order: i + 1 })),
        restoredAt: new Date().toISOString(),
        updatedAt: new Date().toISOString()
      };
      await saveStoryboard(id, nextSb);
      restoredChildrenCount += 1;
    }
    await saveStoryboardRecycleBin(id, keepSbBin);

    // 2. Restore cascade pre-production items
    const bucket = await getProductionBucket(id);
    const keepProdBin = [];
    for (const entry of bucket.recycleBin || []) {
      const matchesCascade = groupId ? entry.deletionGroupId === groupId : entry.cascadeFromScriptId === id;
      if (!matchesCascade) {
        keepProdBin.push(entry);
        continue;
      }
      const field = LOCAL_PROD_SECTION_KEY_BY_MODULE[entry.moduleType];
      if (!field) {
        keepProdBin.push(entry);
        continue;
      }
      const list = Array.isArray(bucket[field]) ? bucket[field] : [];
      const snap = JSON.parse(JSON.stringify(entry.snapshot || {}));
      snap.scriptId = id;
      if (entry.moduleType === 'schedule') {
        if (!list.some((d) => Number(d.dayNumber) === Number(snap.dayNumber))) {
          list.push(snap);
          list.sort((a, b) => Number(a.dayNumber || 0) - Number(b.dayNumber || 0));
        }
      } else if (!snap.id || !list.some((x) => x.id === snap.id)) {
        list.push(snap);
      }
      bucket[field] = list;
      restoredChildrenCount += 1;
    }
    bucket.recycleBin = keepProdBin;
    await saveProductionBucket(id, bucket);
  }

  cache.scripts = [restored, ...cache.scripts.filter((s) => s.id !== id)].sort(
    (a, b) => new Date(b?.updatedAt || b?.createdAt || 0) - new Date(a?.updatedAt || a?.createdAt || 0)
  );
  if (restored.isCurrentDraft || !cache.selectedScriptId) {
    await setSelectedScriptId(restored.id);
  }
  notifyWorkspaceUpdated('scripts', { scriptId: id, action: 'restore', restoredChildrenCount });
  emitWorkspaceChange('scripts', { scripts: cache.scripts });
  return { ...restored, _restoredChildrenCount: restoredChildrenCount };
}

export async function restoreAllScriptsFromRecycleBin() {
  const recycled = await getScriptRecycleBin();
  const restoredScripts = [];
  for (const s of recycled) {
    const res = await restoreScriptFromRecycleBin(s.id, { restoreChildren: true });
    restoredScripts.push(res);
  }
  return { success: true, restoredCount: restoredScripts.length, scripts: restoredScripts, failures: [] };
}

export async function bulkDeleteScriptsPermanently(scriptIds = []) {
  const deletedIds = [];
  for (const id of [...new Set((scriptIds || []).filter(Boolean))]) {
    await permanentlyDeleteScript(id);
    deletedIds.push(id);
  }
  return { success: true, deletedCount: deletedIds.length, deletedIds };
}

export async function permanentlyDeleteScript(id) {
  await initLocalRepository();
  const allStoryboards = await getAllRecords(STORES.STORYBOARDS);
  const targetStoryboards = (allStoryboards || []).filter((sb) => sb.scriptId === id);
  const allBlobs = await getAllRecords(STORES.STORYBOARD_BLOBS);
  const targetBlobs = (allBlobs || []).filter((b) => b.scriptId === id);

  await deleteRecord(STORES.SCRIPTS, id);
  await deleteRecord(STORES.SCREENPLAYS, id);
  await deleteRecord(STORES.VERSIONS, id);
  await deleteRecord(STORES.PRODUCTION, id);
  await deleteRecord(STORES.INTELLIGENCE, id);
  await deleteRecord(STORES.STORYBOARD_RECYCLE_BIN, id);

  for (const sb of targetStoryboards) {
    await deleteRecord(STORES.STORYBOARDS, sb.key);
    cache.storyboards.delete(sb.key);
  }
  for (const b of targetBlobs) {
    await deleteRecord(STORES.STORYBOARD_BLOBS, b.id);
    revokeBlobUrl(b.id);
  }

  cache.scripts = cache.scripts.filter((s) => s.id !== id);
  cache.screenplays.delete(id);
  cache.versions.delete(id);
  cache.productionData.delete(id);
  cache.intelligence.delete(id);
  cache.storyboardRecycleBin.delete(id);

  if (cache.selectedScriptId === id) {
    const nextId = cache.scripts[0]?.id || null;
    await setSelectedScriptId(nextId);
  }

  notifyWorkspaceUpdated('scripts', { scriptId: id, action: 'permanentDelete' });
  emitWorkspaceChange('scripts', { scripts: cache.scripts });
  return { success: true, id };
}

export async function emptyScriptRecycleBin() {
  await initLocalRepository();
  const all = await getAllRecords(STORES.SCRIPTS);
  const recycled = (all || []).filter((s) => Boolean(s?.inRecycleBin || s?.deletedAt));
  let deletedCount = 0;
  for (const s of recycled) {
    await permanentlyDeleteScript(s.id);
    deletedCount += 1;
  }
  return { success: true, deletedCount };
}

export async function deleteScript(id, opts = {}) {
  await initLocalRepository();
  if (opts?.permanent) {
    return permanentlyDeleteScript(id);
  }

  const existing = await getRecord(STORES.SCRIPTS, id);
  if (!existing) return { success: false, id };

  const wasCurrentDraft = existing.isCurrentDraft;
  const deletionGroupId = `delgrp_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
  const deletedAt = new Date().toISOString();
  const childrenManifest = [];

  // 1. Cascade active storyboards for this script into storyboard recycle bin
  const allStoryboards = await getAllRecords(STORES.STORYBOARDS);
  const matchingStoryboards = (allStoryboards || []).filter((sb) => sb.scriptId === id);
  const existingSbBin = await getStoryboardRecycleBin(id);
  const addedSbEntries = [];
  for (const sbRec of matchingStoryboards) {
    const sb = sbRec.storyboard || sbRec;
    const binEntry = {
      id: `bin-scene-${sb.sceneId || '1'}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 5)}`,
      type: 'scene',
      itemType: 'scene',
      scriptId: id,
      cascadeFromScriptId: id,
      parentScriptTitle: existing.title,
      deletionGroupId,
      sceneId: sb.sceneId,
      originalSceneId: sb.sceneId,
      sceneNumber: sb.sceneNumber,
      sceneHeading: sb.sceneHeading || `Scene ${String(sb.sceneId || '').replace('scene-', '')}`,
      storyboard: JSON.parse(JSON.stringify(sb)),
      shots: JSON.parse(JSON.stringify(sb.shots || [])),
      deletedAt
    };
    addedSbEntries.push(binEntry);
    childrenManifest.push({ binEntryId: binEntry.id, module: 'storyboard', childId: sb.sceneId });
    await deleteRecord(STORES.STORYBOARDS, sbRec.key);
    cache.storyboards.delete(sbRec.key);
  }
  if (addedSbEntries.length > 0) {
    await saveStoryboardRecycleBin(id, [...addedSbEntries, ...(existingSbBin || [])]);
  }

  // 2. Cascade pre-production collections for this script into production recycle bin
  const bucket = await getProductionBucket(id);
  const addedProdEntries = [];
  for (const [moduleType, field] of Object.entries(LOCAL_PROD_SECTION_KEY_BY_MODULE)) {
    const list = Array.isArray(bucket[field]) ? bucket[field] : [];
    for (const rec of list) {
      const entry = {
        id: `prb-${moduleType}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
        scriptId: id,
        cascadeFromScriptId: id,
        parentScriptTitle: existing.title,
        deletionGroupId,
        moduleType,
        entityId: String(rec.id || rec.dayNumber || ''),
        title: rec.name || rec.title || (rec.dayNumber ? `Day ${rec.dayNumber}: ${rec.title || 'Shoot Day'}` : (rec.callSheetNumber ? `Call Sheet #${rec.callSheetNumber}` : 'Production Record')),
        subtitle: rec.category || rec.type || rec.date || '',
        deletedAt,
        snapshot: JSON.parse(JSON.stringify(rec))
      };
      addedProdEntries.push(entry);
      childrenManifest.push({ binEntryId: entry.id, module: moduleType, childId: entry.entityId });
    }
    bucket[field] = [];
  }
  if (addedProdEntries.length > 0) {
    bucket.recycleBin = [...addedProdEntries, ...(Array.isArray(bucket.recycleBin) ? bucket.recycleBin : [])];
    await saveProductionBucket(id, bucket);
  }

  const softDeleted = {
    ...existing,
    inRecycleBin: true,
    deletedAt,
    deletionGroupId,
    recycleDependencyMap: { deletionGroupId, deletedAt, children: childrenManifest },
    isCurrentDraft: false,
    updated: 'Just now',
    updatedAt: deletedAt
  };
  await putRecord(STORES.SCRIPTS, softDeleted);

  cache.scripts = cache.scripts.filter((s) => s.id !== id);
  if (wasCurrentDraft && cache.scripts.length > 0) {
    const nextActive = { ...cache.scripts[0], isCurrentDraft: true };
    await putRecord(STORES.SCRIPTS, nextActive);
    cache.scripts[0] = nextActive;
  }

  if (cache.selectedScriptId === id) {
    const nextId = cache.scripts[0]?.id || null;
    await setSelectedScriptId(nextId);
  }

  notifyWorkspaceUpdated('scripts', { scriptId: id, action: 'softDelete' });
  emitWorkspaceChange('scripts', { scripts: cache.scripts });
  return { success: true, id, softDeleted: true };
}

export async function getScreenplay(scriptId) {
  await initLocalRepository();
  if (!scriptId) return null;
  let sp = await getRecord(STORES.SCREENPLAYS, scriptId);
  if (!sp) {
    const scriptMeta = await getScript(scriptId);
    if (!scriptMeta) return null;
    sp = createEmptyScreenplayModel(scriptMeta);
    await putRecord(STORES.SCREENPLAYS, sp);
  }
  cache.screenplays.set(scriptId, sp);
  return JSON.parse(JSON.stringify(sp));
}

export async function saveScreenplay(scriptId, screenplay) {
  await initLocalRepository();
  if (!scriptId || !screenplay) throw new Error('Invalid screenplay payload');

  const nowIso = new Date().toISOString();
  const wordCount = countScreenplayWords(screenplay);
  const scenesCount = Array.isArray(screenplay.scenes) ? screenplay.scenes.length : 1;
  const pages = Math.max(1, Math.ceil(wordCount / 220));
  const payload = {
    ...JSON.parse(JSON.stringify(screenplay)),
    id: scriptId,
    wordCount,
    updatedAt: nowIso
  };

  await putRecord(STORES.SCREENPLAYS, payload);
  cache.screenplays.set(scriptId, payload);

  const meta = await getRecord(STORES.SCRIPTS, scriptId);
  if (meta) {
    const incomingScene = typeof payload.currentScene === 'string' && payload.currentScene.trim().match(/^Scene\s*(\d+)$/i);
    const existingScene = typeof meta.currentScene === 'string' && meta.currentScene.trim().match(/^Scene\s*(\d+)$/i);
    const resolvedScene = incomingScene
      ? `Scene ${parseInt(incomingScene[1], 10) || 1}`
      : (existingScene ? `Scene ${parseInt(existingScene[1], 10) || 1}` : 'Scene 1');
    const updatedMeta = {
      ...meta,
      title: payload.title || meta.title,
      pages,
      scenesCount,
      wordCount,
      wordsCount: wordCount,
      currentScene: resolvedScene,
      updatedAt: nowIso,
      lastEdited: 'Just now'
    };
    await putRecord(STORES.SCRIPTS, updatedMeta);
    cache.scripts = cache.scripts.map((s) => (s.id === scriptId ? updatedMeta : s));
  }

  notifyWorkspaceUpdated('screenplay', { scriptId });
  emitWorkspaceChange('screenplay', { scriptId, screenplay: payload });
  return payload;
}

export async function getVersions(scriptId) {
  await initLocalRepository();
  const rec = await getRecord(STORES.VERSIONS, scriptId);
  const list = rec?.versions || [];
  cache.versions.set(scriptId, list);
  return JSON.parse(JSON.stringify(list));
}

export async function createVersion(scriptId, versionData = {}) {
  await initLocalRepository();
  const currentList = await getVersions(scriptId);
  const sp = await getScreenplay(scriptId);
  const nowIso = new Date().toISOString();

  const newVersion = {
    id: `ver_${Date.now()}_${Math.random().toString(36).slice(2, 5)}`,
    name: versionData.name || `Draft ${currentList.length + 1}.0`,
    notes: versionData.notes || '',
    timestamp: nowIso,
    wordCount: sp ? countScreenplayWords(sp) : 0,
    snapshot: sp ? JSON.parse(JSON.stringify(sp)) : null
  };

  const nextList = [newVersion, ...currentList];
  await putRecord(STORES.VERSIONS, { scriptId, versions: nextList });
  cache.versions.set(scriptId, nextList);

  const scriptMeta = await getRecord(STORES.SCRIPTS, scriptId);
  if (scriptMeta && versionData.name) {
    await updateScript(scriptId, { draft: versionData.name });
  }

  notifyWorkspaceUpdated('versions', { scriptId });
  return newVersion;
}

// =========================================================================
// STORYBOARD REPOSITORY & BINARY BLOB STORAGE
// =========================================================================

export async function saveStoryboardBlob(blob, meta = {}) {
  await initLocalRepository();
  if (!blob) throw new Error('Cannot save empty storyboard image blob');

  const id = meta.id || `blob_${meta.scriptId || 's'}_${meta.sceneId || 'sc'}_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
  const record = {
    id,
    scriptId: meta.scriptId || null,
    sceneId: meta.sceneId || null,
    shotId: meta.shotId || null,
    mimeType: blob.type || meta.mimeType || 'image/png',
    size: blob.size || 0,
    createdAt: new Date().toISOString(),
    blob
  };

  await putRecord(STORES.STORYBOARD_BLOBS, record);
  const objectUrl = registerBlobObjectUrl(record);
  return {
    blobId: id,
    blobUri: `idb-blob://${id}`,
    objectUrl,
    mimeType: record.mimeType,
    size: record.size
  };
}

export async function getStoryboardBlobRecord(blobId) {
  await initLocalRepository();
  if (!blobId) return null;
  const rec = await getRecord(STORES.STORYBOARD_BLOBS, blobId);
  if (rec?.blob) {
    const objectUrl = registerBlobObjectUrl(rec);
    return { ...rec, objectUrl };
  }
  return null;
}

export async function deleteStoryboardBlob(blobId) {
  if (!blobId) return;
  await initLocalRepository();
  await deleteRecord(STORES.STORYBOARD_BLOBS, blobId);
  revokeBlobUrl(blobId);
}

/**
 * Ensures any shot with inline data:image/* raster URL converts to an IndexedDB Blob.
 * Preserves SVG placeholders or existing idb-blob:// references cleanly.
 */
async function normalizeStoryboardShotsForStorage(scriptId, sceneId, storyboard) {
  if (!storyboard || !Array.isArray(storyboard.shots)) return storyboard;
  const copy = JSON.parse(JSON.stringify(storyboard));

  for (let i = 0; i < copy.shots.length; i++) {
    const shot = copy.shots[i];
    if (!shot) continue;

    // Convert temporary objectUrl back to canonical idb-blob:// URI
    if (typeof shot.imageUrl === 'string' && shot.imageUrl.startsWith('blob:')) {
      const canonical = canonicalizeBlobUri(shot.imageUrl);
      if (canonical && canonical.startsWith('idb-blob://')) {
        shot.blobId = extractBlobId(canonical);
        shot.imageUrl = canonical;
      }
    }

    // Preserve canonical idb-blob:// URI if previewUrl / objectUrl was hydrated on the shot
    if (shot.blobId && (!shot.imageUrl || shot.imageUrl.startsWith('blob:'))) {
      shot.imageUrl = `idb-blob://${shot.blobId}`;
    }

    if (Array.isArray(shot.history)) {
      shot.history = shot.history.map((h) => {
        if (!h || typeof h !== 'object') return h;
        const copyH = { ...h };
        if (typeof copyH.previousImageUrl === 'string') {
          copyH.previousImageUrl = canonicalizeBlobUri(copyH.previousImageUrl);
        }
        if (typeof copyH.imageUrl === 'string') {
          copyH.imageUrl = canonicalizeBlobUri(copyH.imageUrl);
        }
        return copyH;
      });
    }

    if (typeof shot.imageUrl === 'string' && shot.imageUrl.startsWith('data:image/') && !shot.imageUrl.startsWith('data:image/svg+xml')) {
      const blob = dataUrlToBlob(shot.imageUrl);
      if (blob) {
        const stored = await saveStoryboardBlob(blob, {
          scriptId,
          sceneId,
          shotId: shot.id || `shot-${i}`
        });
        shot.blobId = stored.blobId;
        shot.imageUrl = stored.blobUri;
      }
    }
  }

  return copy;
}

export async function getStoryboards(scriptId) {
  await initLocalRepository();
  const all = await getAllRecords(STORES.STORYBOARDS);
  return (all || [])
    .filter((rec) => rec.scriptId === scriptId && rec.storyboard)
    .map((rec) => JSON.parse(JSON.stringify(rec.storyboard)));
}

export async function getStoryboard(scriptId, sceneId) {
  await initLocalRepository();
  const key = `${scriptId}::${sceneId}`;
  const rec = await getRecord(STORES.STORYBOARDS, key);
  if (rec?.storyboard) {
    cache.storyboards.set(key, rec.storyboard);
    return JSON.parse(JSON.stringify(rec.storyboard));
  }
  return {
    id: `sb-${scriptId}-${sceneId}`,
    scriptId,
    sceneId,
    aspectRatio: cache.storyboardPreferences?.aspectRatio || '16:9',
    visualStyle: cache.storyboardPreferences?.visualStyle || 'Cinematic Concept Art',
    shots: [],
    updatedAt: new Date().toISOString()
  };
}

export async function saveStoryboard(scriptId, sceneId, storyboard) {
  await initLocalRepository();
  const key = `${scriptId}::${sceneId}`;
  const normalized = await normalizeStoryboardShotsForStorage(scriptId, sceneId, {
    ...storyboard,
    scriptId,
    sceneId,
    updatedAt: new Date().toISOString()
  });

  await putRecord(STORES.STORYBOARDS, {
    key,
    scriptId,
    sceneId,
    storyboard: normalized,
    updatedAt: normalized.updatedAt
  });
  cache.storyboards.set(key, normalized);
  notifyWorkspaceUpdated('storyboard', { scriptId, sceneId });
  emitWorkspaceChange('storyboard', { scriptId, sceneId, storyboard: normalized });
  return JSON.parse(JSON.stringify(normalized));
}

export async function getStoryboardPreferences() {
  await initLocalRepository();
  const prefs = await getKv('storyboardPreferences', null);
  cache.storyboardPreferences = prefs || {
    defaultStyle: 'Concept Art',
    defaultAspectRatio: '2.39:1',
    defaultShotSize: 'Medium Shot',
    defaultCameraAngle: 'Eye Level',
    defaultLens: '50mm Prime',
    defaultLighting: 'Auto / Scene-based',
    experienceLevel: 'Intermediate',
    aspectRatio: '2.39:1',
    visualStyle: 'Cinematic Concept Art'
  };
  return { ...cache.storyboardPreferences };
}

export async function saveStoryboardPreferences(prefs = {}) {
  await initLocalRepository();
  const merged = { ...(await getStoryboardPreferences()), ...prefs };
  await setKv('storyboardPreferences', merged);
  cache.storyboardPreferences = merged;
  notifyWorkspaceUpdated('storyboardPreferences');
  return { ...merged };
}

export async function getAllUserStoryboardRecycleBin() {
  await initLocalRepository();
  const allBins = await getAllRecords(STORES.STORYBOARD_RECYCLE_BIN);
  const allScripts = await getAllRecords(STORES.SCRIPTS);
  const scriptMap = new Map((allScripts || []).map((s) => [s.id, s]));
  const combined = [];
  for (const bin of allBins || []) {
    const parent = scriptMap.get(bin.scriptId);
    for (const item of bin.items || []) {
      combined.push({
        ...item,
        scriptId: item.scriptId || bin.scriptId,
        parentScriptId: bin.scriptId,
        parentScriptTitle: parent?.title || item.parentScriptTitle || 'Untitled Screenplay',
        parentInRecycleBin: Boolean(parent && (parent.inRecycleBin || parent.deletedAt))
      });
    }
  }
  return JSON.parse(JSON.stringify(combined.sort((a, b) => new Date(b.deletedAt || 0) - new Date(a.deletedAt || 0))));
}

export async function getStoryboardRecycleBin(scriptId) {
  await initLocalRepository();
  const rec = await getRecord(STORES.STORYBOARD_RECYCLE_BIN, scriptId);
  const parent = await getRecord(STORES.SCRIPTS, scriptId);
  const items = (rec?.items || []).map((item) => ({
    ...item,
    parentScriptId: scriptId,
    parentScriptTitle: parent?.title || item.parentScriptTitle || 'Untitled Screenplay',
    parentInRecycleBin: Boolean(parent && (parent.inRecycleBin || parent.deletedAt))
  }));
  cache.storyboardRecycleBin.set(scriptId, items);
  return JSON.parse(JSON.stringify(items));
}

export async function saveStoryboardRecycleBin(scriptId, items) {
  await initLocalRepository();
  await putRecord(STORES.STORYBOARD_RECYCLE_BIN, { scriptId, items: items || [] });
  cache.storyboardRecycleBin.set(scriptId, items || []);
  notifyWorkspaceUpdated('storyboardRecycleBin', { scriptId });
  return items || [];
}

export async function deleteStoryboardScene(scriptId, sceneId) {
  await initLocalRepository();
  const sb = await getStoryboard(scriptId, sceneId);
  const shots = sb?.shots || [];

  if (shots.length > 0) {
    const bin = await getStoryboardRecycleBin(scriptId);
    const binEntry = {
      id: `bin-scene-${Date.now()}`,
      type: 'scene',
      scriptId,
      sceneId,
      sceneHeading: sb.sceneHeading || `Scene ${String(sceneId).replace('scene-', '')}`,
      shots,
      deletedAt: new Date().toISOString()
    };
    await saveStoryboardRecycleBin(scriptId, [binEntry, ...bin]);
  }

  const key = `${scriptId}::${sceneId}`;
  await deleteRecord(STORES.STORYBOARDS, key);
  cache.storyboards.delete(key);
  notifyWorkspaceUpdated('storyboard', { scriptId, sceneId, deleted: true });
  return { success: true };
}

// =========================================================================
// PRODUCTION WORKSPACE & INTELLIGENCE REPOSITORY
// =========================================================================

function extractScenesFromScreenplay(sp) {
  if (!sp || !Array.isArray(sp.scenes)) return [];
  return sp.scenes.map((sc, idx) => {
    const num = sc.number || (idx + 1);
    const slugBlock = (sc.blocks || []).find((b) => b.type === 'scene');
    const heading = (sc.slugline || slugBlock?.content || `SCENE ${num}`).trim() || `SCENE ${num}`;
    const upper = heading.toUpperCase();
    const intExt = upper.startsWith('EXT') ? 'EXT' : 'INT';
    const dayNight = upper.includes('NIGHT') ? 'NIGHT' : 'DAY';

    const castSet = new Set();
    let snippet = '';
    (sc.blocks || []).forEach((b) => {
      if (b.type === 'character' && b.content) {
        const cleanName = b.content.replace(/\(.*?\)/g, '').trim().toUpperCase();
        if (cleanName && cleanName.length < 40) castSet.add(cleanName);
      }
      if (!snippet && (b.type === 'action' || b.type === 'dialogue') && b.content) {
        snippet = b.content.trim().slice(0, 140);
      }
    });

    const words = (sc.blocks || []).reduce((acc, b) => acc + (b.content ? b.content.trim().split(/\s+/).length : 0), 0);
    const eighths = Math.max(1, Math.min(32, Math.ceil(words / 30)));
    const pagesText = `${Math.floor(eighths / 8) > 0 ? Math.floor(eighths / 8) + ' ' : ''}${eighths % 8}/8`;

    return {
      id: sc.id || `scene-${num}`,
      sceneNumber: num,
      heading,
      intExt,
      dayNight,
      pages: pagesText,
      cast: Array.from(castSet),
      snippet,
      act: sc.actId === 'act-3' ? 'Act III' : sc.actId === 'act-2' ? 'Act II' : 'Act I',
      estimatedMinutes: Math.max(20, eighths * 15)
    };
  });
}

async function getProductionBucket(scriptId) {
  await initLocalRepository();
  let bucket = await getRecord(STORES.PRODUCTION, scriptId);
  if (!bucket) {
    const script = await getScript(scriptId);
    const sp = await getScreenplay(scriptId);
    const derivedScenes = extractScenesFromScreenplay(sp);
    bucket = {
      scriptId,
      workspace: script ? {
        id: `prod-ws-${scriptId}`,
        projectId: script.projectId || `proj-${scriptId}`,
        projectName: script.title,
        scriptId,
        screenplayTitle: script.title,
        pinnedSourceVersion: script.draft || 'Draft 1.0',
        pinnedSourceVersionHash: `local-${scriptId}`,
        pinnedTimestamp: 'Local Workspace',
        currentScriptDraft: script.draft || 'Draft 1.0',
        isStale: false,
        mode: 'simple',
        userRole: 'Owner',
        roles: ['Owner', 'Director', 'Assistant Director', 'Production', 'Department Member', 'Viewer'],
        stats: {
          totalScenes: derivedScenes.length,
          breakdownElements: 0,
          callSheetsCount: 0,
          shootingDays: derivedScenes.length > 0 ? 1 : 0,
          pendingProposals: 0,
          completedApprovals: 0
        },
        updatedAt: new Date().toISOString()
      } : null,
      scenes: derivedScenes,
      breakdown: [],
      callSheets: [],
      schedule: [],
      resources: [],
      documents: [],
      proposals: [],
      readiness: null,
      audit: []
    };
    await putRecord(STORES.PRODUCTION, bucket);
  }
  cache.productionData.set(scriptId, bucket);
  return JSON.parse(JSON.stringify(bucket));
}

async function saveProductionBucket(scriptId, bucket) {
  await initLocalRepository();
  const payload = { ...bucket, scriptId, updatedAt: new Date().toISOString() };
  await putRecord(STORES.PRODUCTION, payload);
  cache.productionData.set(scriptId, payload);
  notifyWorkspaceUpdated('production', { scriptId });
  return JSON.parse(JSON.stringify(payload));
}

export async function getProductionWorkspace(scriptId) {
  if (!scriptId) return null;
  const bucket = await getProductionBucket(scriptId);
  const sp = await getScreenplay(scriptId);
  const derivedScenes = extractScenesFromScreenplay(sp);
  if (bucket.workspace) {
    bucket.workspace.stats = {
      ...(bucket.workspace.stats || {}),
      totalScenes: bucket.scenes?.length || derivedScenes.length,
      breakdownElements: bucket.breakdown?.length || 0,
      callSheetsCount: bucket.callSheets?.length || 0,
      shootingDays: bucket.schedule?.length || 0,
      pendingProposals: (bucket.proposals || []).filter((p) => p.status === 'Awaiting review').length
    };
  }
  return bucket.workspace;
}

export async function updateProductionWorkspace(scriptId, updates) {
  const bucket = await getProductionBucket(scriptId);
  bucket.workspace = { ...(bucket.workspace || { scriptId }), ...updates, updatedAt: new Date().toISOString() };
  await saveProductionBucket(scriptId, bucket);
  return bucket.workspace;
}

export async function getProductionScenes(scriptId) {
  if (!scriptId) return [];
  const bucket = await getProductionBucket(scriptId);
  const sp = await getScreenplay(scriptId);
  const extracted = extractScenesFromScreenplay(sp);

  // Merge user-edited scene metadata over freshly extracted screenplay scenes
  const byId = new Map((bucket.scenes || []).map((s) => [s.id, s]));
  const merged = extracted.map((ex) => {
    const edited = byId.get(ex.id);
    if (!edited) return ex;
    return {
      ...ex,
      ...edited,
      heading: edited.heading || ex.heading,
      cast: Array.from(new Set([...(ex.cast || []), ...(edited.cast || [])]))
    };
  });

  // Also preserve any manually added production scenes not in screenplay blocks
  (bucket.scenes || []).forEach((s) => {
    if (!extracted.some((ex) => ex.id === s.id)) {
      merged.push(s);
    }
  });

  return merged;
}

export async function updateProductionScene(scriptId, sceneId, updates) {
  const bucket = await getProductionBucket(scriptId);
  const currentList = await getProductionScenes(scriptId);
  const idx = currentList.findIndex((s) => s.id === sceneId || String(s.sceneNumber) === String(sceneId));
  if (idx !== -1) {
    currentList[idx] = { ...currentList[idx], ...updates };
  } else {
    currentList.push({ id: sceneId, ...updates });
  }
  bucket.scenes = currentList;
  await saveProductionBucket(scriptId, bucket);
  return currentList[idx !== -1 ? idx : currentList.length - 1];
}

export async function getProductionSection(scriptId, field, defaultVal = []) {
  if (!scriptId) return defaultVal;
  const bucket = await getProductionBucket(scriptId);
  return bucket[field] !== undefined ? bucket[field] : defaultVal;
}

export async function saveProductionSection(scriptId, field, value, auditEntry = null) {
  const bucket = await getProductionBucket(scriptId);
  bucket[field] = value;
  if (auditEntry) {
    bucket.audit = [
      {
        id: `audit_${Date.now()}`,
        timestamp: new Date().toISOString(),
        actor: cache.profile?.name || 'Local Writer',
        ...auditEntry
      },
      ...(bucket.audit || [])
    ].slice(0, 100);
  }
  await saveProductionBucket(scriptId, bucket);
  return bucket[field];
}

const LOCAL_PROD_SECTION_KEY_BY_MODULE = {
  breakdown: 'breakdown',
  schedule: 'schedule',
  'call-sheets': 'callSheets',
  resources: 'resources',
  documents: 'documents'
};

export async function getAllUserProductionRecycleBin(moduleType = null) {
  await initLocalRepository();
  const allBuckets = await getAllRecords(STORES.PRODUCTION);
  const allScripts = await getAllRecords(STORES.SCRIPTS);
  const scriptMap = new Map((allScripts || []).map((s) => [s.id, s]));
  const out = [];
  for (const bucket of allBuckets || []) {
    const parent = scriptMap.get(bucket.scriptId);
    for (const item of bucket.recycleBin || []) {
      if (moduleType && item.moduleType !== moduleType) continue;
      out.push({
        ...item,
        scriptId: item.scriptId || bucket.scriptId,
        parentScriptId: bucket.scriptId,
        parentScriptTitle: parent?.title || item.parentScriptTitle || 'Untitled Screenplay',
        parentInRecycleBin: Boolean(parent && (parent.inRecycleBin || parent.deletedAt))
      });
    }
  }
  return out.sort((a, b) => new Date(b.deletedAt || 0) - new Date(a.deletedAt || 0));
}

export async function getProductionRecycleBin(scriptId, moduleType = null) {
  if (!scriptId) return getAllUserProductionRecycleBin(moduleType);
  const bucket = await getProductionBucket(scriptId);
  const parent = await getRecord(STORES.SCRIPTS, scriptId);
  const all = Array.isArray(bucket.recycleBin) ? bucket.recycleBin : [];
  return all
    .filter((item) => !moduleType || item.moduleType === moduleType)
    .map((item) => ({
      ...item,
      parentScriptId: scriptId,
      parentScriptTitle: parent?.title || item.parentScriptTitle || 'Untitled Screenplay',
      parentInRecycleBin: Boolean(parent && (parent.inRecycleBin || parent.deletedAt))
    }))
    .sort((a, b) => new Date(b.deletedAt || 0) - new Date(a.deletedAt || 0));
}

export async function softDeleteProductionEntity(scriptId, moduleType, matchFn, metaBuilder = null) {
  const field = LOCAL_PROD_SECTION_KEY_BY_MODULE[moduleType];
  if (!field) throw new Error(`Unsupported pre-production module type: ${moduleType}`);
  const bucket = await getProductionBucket(scriptId);
  const list = Array.isArray(bucket[field]) ? bucket[field] : [];
  const idx = list.findIndex(matchFn);
  if (idx === -1) return { success: true, removed: false };
  const removed = list.splice(idx, 1)[0];
  bucket[field] = list;
  const meta = typeof metaBuilder === 'function' ? metaBuilder(removed) : {};
  const entry = {
    id: `prb-${moduleType}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    scriptId,
    moduleType,
    entityId: String(meta.entityId || removed.id || removed.dayNumber || ''),
    title: meta.title || removed.name || removed.title || `Deleted ${moduleType}`,
    subtitle: meta.subtitle || '',
    deletedAt: new Date().toISOString(),
    snapshot: JSON.parse(JSON.stringify(removed))
  };
  bucket.recycleBin = [entry, ...(Array.isArray(bucket.recycleBin) ? bucket.recycleBin : [])];
  await saveProductionBucket(scriptId, bucket);
  return { success: true, softDeleted: true, binId: entry.id };
}

export async function restoreProductionRecycleBinItem(scriptId, binId, { restoreParent = false, pendingSync = false } = {}) {
  const parent = await getRecord(STORES.SCRIPTS, scriptId);
  if (parent && (parent.inRecycleBin || parent.deletedAt)) {
    if (!restoreParent) {
      const err = new Error(
        `Parent screenplay "${parent.title}" is currently in the Recycle Bin. Restore "${parent.title}" together with this item?`
      );
      err.status = 409;
      err.code = 'PARENT_SCRIPT_IN_RECYCLE_BIN';
      err.parentScriptId = parent.id;
      err.parentScriptTitle = parent.title;
      throw err;
    }
    await restoreScriptFromRecycleBin(scriptId, { restoreChildren: false });
  }

  const bucket = await getProductionBucket(scriptId);
  const bin = Array.isArray(bucket.recycleBin) ? bucket.recycleBin : [];
  const idx = bin.findIndex((item) => item.id === binId);
  if (idx === -1) throw new Error('Recycled pre-production item not found');
  const entry = bin.splice(idx, 1)[0];
  const field = LOCAL_PROD_SECTION_KEY_BY_MODULE[entry.moduleType];
  const list = Array.isArray(bucket[field]) ? bucket[field] : [];
  const snap = JSON.parse(JSON.stringify(entry.snapshot || {}));
  snap.scriptId = scriptId;

  if (entry.moduleType === 'schedule') {
    if (list.some((d) => Number(d.dayNumber) === Number(snap.dayNumber))) {
      snap.dayNumber = list.length > 0 ? Math.max(...list.map((d) => Number(d.dayNumber) || 0)) + 1 : 1;
    }
    list.push(snap);
    list.sort((a, b) => Number(a.dayNumber || 0) - Number(b.dayNumber || 0));
  } else {
    if (!snap.id || !list.some((x) => x.id === snap.id)) {
      if (entry.moduleType === 'call-sheets' || entry.moduleType === 'resources') {
        list.push(snap);
      } else {
        list.unshift(snap);
      }
    }
  }

  if (entry.moduleType === 'planning') {
    const planningList = await getPlanningBeats(scriptId);
    if (!planningList.some(b => b.id === snap.id)) {
      planningList.push({ ...snap, scriptId, pending_sync: Boolean(pendingSync), updatedAt: new Date().toISOString() });
      planningList.sort((a, b) => (a.order ?? 0) - (b.order ?? 0)).forEach((b, i) => { b.order = i; });
    }
    bucket.planningBeats = planningList;
  } else {
    bucket[field] = list;
  }
  bucket.recycleBin = bin;
  await saveProductionBucket(scriptId, bucket);
  return { success: true, moduleType: entry.moduleType, restored: snap, parentRestored: Boolean(parent && restoreParent) };
}

export async function restoreAllProductionRecycleBin({ scriptId = null, moduleType = null, restoreParent = false } = {}) {
  const items = scriptId
    ? await getProductionRecycleBin(scriptId, moduleType)
    : await getAllUserProductionRecycleBin(moduleType);
  if (items.length === 0) return { success: true, moduleType, restoredCount: 0, failures: [] };

  const missingParents = items.filter((i) => i.parentInRecycleBin);
  if (missingParents.length > 0 && !restoreParent) {
    const first = missingParents[0];
    const err = new Error(
      `Parent screenplay "${first.parentScriptTitle}" is in the Recycle Bin. Restore required parent screenplay(s) together with these items?`
    );
    err.status = 409;
    err.code = 'PARENT_SCRIPT_IN_RECYCLE_BIN';
    err.parentScriptId = first.parentScriptId;
    err.parentScriptTitle = first.parentScriptTitle;
    throw err;
  }

  let restoredCount = 0;
  for (const item of items) {
    await restoreProductionRecycleBinItem(item.scriptId, item.id, { restoreParent });
    restoredCount += 1;
  }
  return { success: true, moduleType, restoredCount, failures: [] };
}

export async function bulkDeleteProductionRecycleBinItems(pairs = []) {
  let deletedCount = 0;
  for (const p of pairs || []) {
    if (p?.scriptId && p?.binId) {
      await permanentlyDeleteProductionRecycleBinItem(p.scriptId, p.binId);
      deletedCount += 1;
    }
  }
  return { success: true, deletedCount };
}

export async function permanentlyDeleteProductionRecycleBinItem(scriptId, binId) {
  const bucket = await getProductionBucket(scriptId);
  const bin = Array.isArray(bucket.recycleBin) ? bucket.recycleBin : [];
  const idx = bin.findIndex((item) => item.id === binId);
  if (idx === -1) throw new Error('Recycled pre-production item not found');
  const removed = bin.splice(idx, 1)[0];
  bucket.recycleBin = bin;
  await saveProductionBucket(scriptId, bucket);
  return { success: true, removedId: binId, moduleType: removed.moduleType };
}

export async function syncProductionRecycleBinCache(scriptId, moduleType, cloudItems = []) {
  if (!scriptId || !moduleType) return;
  const bucket = await getProductionBucket(scriptId);
  const existing = Array.isArray(bucket.recycleBin) ? bucket.recycleBin : [];
  const otherModules = existing.filter(item => item.moduleType !== moduleType);
  const normalized = (Array.isArray(cloudItems) ? cloudItems : [])
    .filter(item => !item.scriptId || item.scriptId === scriptId)
    .map(item => ({ ...item, scriptId, moduleType }));
  bucket.recycleBin = [...normalized, ...otherModules];
  await saveProductionBucket(scriptId, bucket);
}

export async function removeProductionRecycleBinByEntity(scriptId, moduleType, entityId) {
  if (!scriptId || !entityId) return false;
  const bucket = await getProductionBucket(scriptId);
  const bin = Array.isArray(bucket.recycleBin) ? bucket.recycleBin : [];
  const next = bin.filter(item => !(item.entityId === entityId && (!moduleType || item.moduleType === moduleType)));
  if (next.length !== bin.length) {
    bucket.recycleBin = next;
    await saveProductionBucket(scriptId, bucket);
  }
  return true;
}

export async function emptyProductionRecycleBin(scriptId, moduleType) {
  if (!LOCAL_PROD_SECTION_KEY_BY_MODULE[moduleType]) {
    throw new Error('Valid moduleType is required');
  }
  const bucket = await getProductionBucket(scriptId);
  const before = (bucket.recycleBin || []).length;
  bucket.recycleBin = (bucket.recycleBin || []).filter((item) => item.moduleType !== moduleType);
  await saveProductionBucket(scriptId, bucket);
  return { success: true, moduleType, removedCount: before - bucket.recycleBin.length };
}

export async function getIntelligenceRecord(scriptId) {
  await initLocalRepository();
  const rec = await getRecord(STORES.INTELLIGENCE, scriptId);
  if (rec) {
    cache.intelligence.set(scriptId, rec);
    return JSON.parse(JSON.stringify(rec));
  }
  return {
    scriptId,
    context: {
      format: 'Feature',
      industry: 'International / Hollywood',
      plannedDuration: '01:36:00',
      hours: 1,
      minutes: 36,
      seconds: 0
    },
    analysis: null,
    queries: []
  };
}

export async function saveIntelligenceContext(scriptId, context) {
  await initLocalRepository();
  const rec = await getIntelligenceRecord(scriptId);
  rec.context = { ...rec.context, ...context };
  rec.updatedAt = new Date().toISOString();
  await putRecord(STORES.INTELLIGENCE, rec);
  cache.intelligence.set(scriptId, rec);
  notifyWorkspaceUpdated('intelligence', { scriptId });
  return rec.context;
}

export function computeLocalIntelligenceAnalysis(script, screenplay) {
  const analysis = analyzeScreenplayDeterministic(screenplay, {
    script,
    context: script?.context || null
  });
  return {
    ...analysis,
    context: script?.context || null,
    logline: script?.logline || '',
    synopsis: script?.synopsis || ''
  };
}

export async function getOrComputeLocalAnalysis(scriptId, { force = false } = {}) {
  await initLocalRepository();
  const script = getCachedScript(scriptId) || (await getScript(scriptId));
  const screenplay = getCachedScreenplay(scriptId) || (await getScreenplay(scriptId));
  const currentHash = computeScreenplayHashSync(screenplay);
  const rec = await getIntelligenceRecord(scriptId);

  if (!force && rec?.analysis && rec.analysis.contentSha256 === currentHash && rec.analysis.analysisVersion === 'phase5.2-deterministic-1.0.0') {
    return {
      ...rec.analysis,
      cached: true,
      context: rec.context || script?.context || null,
      logline: script?.logline || '',
      synopsis: script?.synopsis || ''
    };
  }

  const computed = analyzeScreenplayDeterministic(screenplay, {
    script,
    context: rec?.context || script?.context || null
  });
  rec.analysis = computed;
  rec.updatedAt = new Date().toISOString();
  await putRecord(STORES.INTELLIGENCE, rec);
  cache.intelligence.set(scriptId, rec);

  return {
    ...computed,
    cached: false,
    context: rec.context || script?.context || null,
    logline: script?.logline || '',
    synopsis: script?.synopsis || ''
  };
}

export async function queryLocalIntelligence(query, scriptId) {
  await initLocalRepository();
  const analysis = await getOrComputeLocalAnalysis(scriptId);
  const screenplay = getCachedScreenplay(scriptId) || (await getScreenplay(scriptId));
  const breakdown = extractProductionBreakdownDeterministic(screenplay, scriptId);
  return {
    answer: answerQueryDeterministic(query, analysis, breakdown),
    evidenceModel: analysis.evidenceModel,
    contentSha256: analysis.contentSha256,
    summary: analysis.summary
  };
}

export async function generateLocalBrief(scriptId, type = 'logline') {
  await initLocalRepository();
  const script = getCachedScript(scriptId) || (await getScript(scriptId));
  const analysis = await getOrComputeLocalAnalysis(scriptId);
  return buildDeterministicBrief(type, analysis, script);
}

export async function autoExtractLocalBreakdown(scriptId, { apply = false, screenplayOverride = null } = {}) {
  await initLocalRepository();
  const screenplay = screenplayOverride || getCachedScreenplay(scriptId) || (await getScreenplay(scriptId));
  const extracted = extractProductionBreakdownDeterministic(screenplay, scriptId);
  if (!apply) {
    return { ...extracted, applied: false, addedCount: 0 };
  }

  const makeEntityKey = (cat, nm) =>
    `${String(cat || '').trim().toLowerCase()}:${String(nm || '').trim().replace(/\s+/g, ' ').toUpperCase()}`;

  const existing = await getProductionSection(scriptId, 'breakdown', []);
  const protectedKeys = new Set();
  let preservedConfirmedCount = 0;

  for (const item of existing) {
    const k = makeEntityKey(item.category, item.name);
    if (item.isHumanConfirmed || item.userCorrection || item.provenance !== 'deterministic_rule') {
      protectedKeys.add(k);
      preservedConfirmedCount++;
    }
  }

  let addedCount = 0;
  let updatedCount = 0;
  const merged = [...existing];

  for (const cand of extracted.items) {
    const k = makeEntityKey(cand.category, cand.name);
    if (protectedKeys.has(k)) continue;
    const idx = merged.findIndex(
      b => b.id === cand.id || makeEntityKey(b.category, b.name) === k
    );
    if (idx !== -1) {
      if (!merged[idx].isHumanConfirmed && !merged[idx].userCorrection) {
        const cur = merged[idx];
        const mergedScenes = [...new Set([...(Array.isArray(cur.scenes) ? cur.scenes : [Number(cur.sceneNumber || 1)]), ...(Array.isArray(cand.scenes) ? cand.scenes : [Number(cand.sceneNumber || 1)])])].filter(Number.isFinite).sort((a, b) => a - b);
        const mergedSceneIds = [...new Set([...(Array.isArray(cur.sceneIds) ? cur.sceneIds : (cur.sceneId ? [cur.sceneId] : [])), ...(Array.isArray(cand.sceneIds) ? cand.sceneIds : (cand.sceneId ? [cand.sceneId] : []))])].filter(Boolean);
        const existingEvKeys = new Set((Array.isArray(cur.evidence) ? cur.evidence : []).map(e => `${e.sceneNumber}:${e.sourceSnippet}`));
        const mergedEvidence = [...(Array.isArray(cur.evidence) ? cur.evidence : [])];
        for (const ev of (Array.isArray(cand.evidence) ? cand.evidence : [])) {
          const ek = `${ev.sceneNumber}:${ev.sourceSnippet}`;
          if (!existingEvKeys.has(ek)) { existingEvKeys.add(ek); mergedEvidence.push(ev); }
        }
        merged[idx] = {
          ...cur,
          scenes: mergedScenes,
          sceneIds: mergedSceneIds,
          sceneNumber: mergedScenes[0] || cur.sceneNumber,
          sceneId: mergedSceneIds[0] || cur.sceneId,
          evidence: mergedEvidence,
          sourceSnippet: cand.sourceSnippet,
          extractionRule: cand.extractionRule,
          confidence: cand.confidence,
          uncertain: cand.uncertain
        };
        updatedCount++;
      }
    } else {
      merged.push(cand);
      addedCount++;
    }
  }

  await saveProductionSection(scriptId, 'breakdown', merged);
  return {
    ...extracted,
    applied: true,
    addedCount,
    updatedCount,
    preservedConfirmedCount,
    breakdown: merged
  };
}

const LOCAL_IMPORTABLE_CATEGORIES = new Set([
  'Cast', 'Locations', 'Props', 'Vehicles', 'Costumes', 'Practical FX', 'Animals'
]);

function localEvidenceDedupKey(_sceneNumber, category, name) {
  return `${String(category || '').trim().toLowerCase()}|${String(name || '').trim().replace(/\s+/g, ' ').toUpperCase()}`;
}

export async function importLocalBreakdownEvidence(scriptId, evidenceIds = [], { screenplayOverride = null } = {}) {
  await initLocalRepository();
  const screenplay = screenplayOverride || getCachedScreenplay(scriptId) || (await getScreenplay(scriptId));
  if (!screenplay || !Array.isArray(screenplay.scenes)) {
    return {
      addedCount: 0,
      alreadyAddedCount: 0,
      skippedSoftDeletedCount: 0,
      rejectedIds: Array.isArray(evidenceIds) ? evidenceIds.map(String) : [],
      addedItems: [],
      alreadyAddedIds: [],
      skippedSoftDeletedIds: [],
      breakdown: [],
    };
  }
  const requestedIds = [...new Set(
    (Array.isArray(evidenceIds) ? evidenceIds : []).map(id => String(id || '').trim()).filter(Boolean)
  )];
  const extracted = extractProductionBreakdownDeterministic(screenplay, scriptId);
  const candidateMap = new Map(extracted.items.map(it => [String(it.id), it]));

  const existing = await getProductionSection(scriptId, 'breakdown', []);
  const existingKeys = new Set(existing.map(b => localEvidenceDedupKey(b.sceneNumber, b.category, b.name)));
  const existingEvidenceIds = new Set(existing.map(b => String(b.evidenceId || b.id || '')).filter(Boolean));

  const binItems = await getProductionRecycleBin(scriptId, 'breakdown');
  const softDeletedIds = new Set();
  const softDeletedKeys = new Set();
  for (const r of (Array.isArray(binItems) ? binItems : [])) {
    const payload = r.payload || r.data || {};
    if (r.entityId) softDeletedIds.add(String(r.entityId));
    if (payload.evidenceId) softDeletedIds.add(String(payload.evidenceId));
    if (payload.id) softDeletedIds.add(String(payload.id));
    if (payload.name && payload.category) {
      softDeletedKeys.add(localEvidenceDedupKey(payload.sceneNumber, payload.category, payload.name));
    }
  }

  const sourceVersion = (cache.scripts || []).find(s => s.id === scriptId)?.draft || screenplay.draft || 'Draft 1.0';
  const importedAt = new Date().toISOString();
  const merged = [...existing];
  const addedItems = [];
  const alreadyAddedIds = [];
  const skippedSoftDeletedIds = [];
  const rejectedIds = [];

  for (const eid of requestedIds) {
    const cand = candidateMap.get(eid);
    if (!cand || !LOCAL_IMPORTABLE_CATEGORIES.has(cand.category)) {
      rejectedIds.push(eid);
      continue;
    }
    const dedupKey = localEvidenceDedupKey(cand.sceneNumber, cand.category, cand.name);
    if (existingEvidenceIds.has(eid) || existingKeys.has(dedupKey)) {
      alreadyAddedIds.push(eid);
      continue;
    }
    if (softDeletedIds.has(eid) || softDeletedKeys.has(dedupKey)) {
      skippedSoftDeletedIds.push(eid);
      continue;
    }
    const newItem = {
      id: cand.id,
      evidenceId: cand.id,
      scriptId,
      sceneId: cand.sceneId || `scene-${cand.sceneNumber}`,
      sceneNumber: Number(cand.sceneNumber || 1),
      scenes: [Number(cand.sceneNumber || 1)],
      category: cand.category,
      name: cand.name,
      description: cand.description || '',
      sourceSnippet: cand.sourceSnippet || '',
      extractionRule: cand.extractionRule || 'deterministic_rule',
      originalAiSuggestion: null,
      status: 'Needs Review',
      isHumanConfirmed: false,
      confidence: typeof cand.confidence === 'number' ? cand.confidence : null,
      uncertain: Boolean(cand.uncertain),
      confirmedBy: null,
      confirmedAt: null,
      provenance: 'intelligence_evidence_import',
      sourceVersion,
      importedAt,
      notes: '',
    };
    merged.unshift(newItem);
    existingKeys.add(dedupKey);
    existingEvidenceIds.add(eid);
    addedItems.push(newItem);
  }

  if (addedItems.length > 0) {
    await saveProductionSection(scriptId, 'breakdown', merged, {
      action: 'IMPORT_INTELLIGENCE_EVIDENCE',
      category: 'BREAKDOWN',
      details: `Imported ${addedItems.length} evidence item(s) as Needs Review (${alreadyAddedIds.length} already added, ${skippedSoftDeletedIds.length} skipped soft-deleted, ${rejectedIds.length} rejected).`,
      sourceVersion,
    });
  }

  return {
    addedCount: addedItems.length,
    alreadyAddedCount: alreadyAddedIds.length,
    skippedSoftDeletedCount: skippedSoftDeletedIds.length,
    rejectedIds,
    addedItems,
    alreadyAddedIds,
    skippedSoftDeletedIds,
    breakdown: merged,
  };
}

export async function resetLocalWorkspace() {
  await initLocalRepository();
  revokeAllBlobUrls();
  await clearAllWorkspaceStores();

  cache.profile = null;
  cache.signedOut = false;
  cache.settings = { ...DEFAULT_SETTINGS };
  cache.selectedScriptId = null;
  cache.autoSaveEnabled = true;
  if (cache.autoSaveByScript) cache.autoSaveByScript.clear();
  cache.theme = 'light';
  cache.scripts = [];
  cache.screenplays.clear();
  cache.versions.clear();
  cache.storyboards.clear();
  cache.storyboardPreferences = null;
  cache.storyboardRecycleBin.clear();
  cache.productionData.clear();
  cache.intelligence.clear();
  cache.chatHistory = [];
  cache.notifications = [];
  cache.cryptoKv.clear();

  const meta = await ensureInstallationMetadata();
  await setKv('meta:migrated_v1', { completed: true, resetAt: new Date().toISOString() });
  cache.installationId = meta.installationId;

  notifyWorkspaceUpdated('reset');
  emitWorkspaceChange('reset', {});
  return { success: true, installationId: meta.installationId };
}


const localLockChains = new Map();

async function withLocalLock(lockKey, fn) {
  const run = async () => {
    if (typeof navigator !== 'undefined' && navigator.locks && typeof navigator.locks.request === 'function') {
      return await navigator.locks.request(lockKey, async () => await fn());
    }
    return await fn();
  };
  const prev = localLockChains.get(lockKey) || Promise.resolve();
  const next = prev.catch(() => {}).then(run);
  localLockChains.set(lockKey, next.catch(() => {}));
  return next;
}

export async function getPlanningBeats(scriptId) {
  await initLocalRepository();
  const section = await getProductionSection(scriptId, 'planningBeats', null);
  let beats = Array.isArray(section) ? section : null;
  if (!beats) {
    const legacyBucket = await getRecord(STORES.PRODUCTION, scriptId);
    beats = Array.isArray(legacyBucket?.beats) ? legacyBucket.beats : [];
  }
  return [...beats].sort((a, b) => (a.order ?? 0) - (b.order ?? 0));
}

async function savePlanningBeatsList(scriptId, beats) {
  await initLocalRepository();
  await saveProductionSection(scriptId, 'planningBeats', beats);
  return beats;
}

export async function replacePlanningBeats(scriptId, beats = []) {
  return withLocalLock(`scriptora:prod:${scriptId}`, async () => {
    const normalized = (Array.isArray(beats) ? beats : [])
      .map((b, i) => ({
        ...b,
        scriptId,
        order: Number.isFinite(Number(b.order)) ? Number(b.order) : i
      }))
      .sort((a, b) => (a.order ?? 0) - (b.order ?? 0));
    return await savePlanningBeatsList(scriptId, normalized);
  });
}

export async function createPlanningBeat(scriptId, data = {}) {
  return withLocalLock(`scriptora:prod:${scriptId}`, async () => {
    const list = await getPlanningBeats(scriptId);
    const now = new Date().toISOString();
    const beat = {
      id: data.id || `beat_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
      scriptId,
      title: String(data.title || '').trim().slice(0, 160),
      description: String(data.description || '').slice(0, 4000),
      act: data.act ? String(data.act).slice(0, 80) : '',
      sceneId: data.sceneId || null,
      sceneNumber: data.sceneNumber != null ? Number(data.sceneNumber) : null,
      order: Number.isFinite(Number(data.order)) ? Number(data.order) : list.length,
      color: data.color ? String(data.color).slice(0, 32) : 'blue',
      tags: Array.isArray(data.tags) ? data.tags.map(t => String(t).trim()).filter(Boolean).slice(0, 12) : [],
      pending_sync: Boolean(data.pending_sync),
      createdAt: data.createdAt || now,
      updatedAt: data.updatedAt || now
    };
    const existingIdx = beat.id ? list.findIndex(b => b.id === beat.id) : -1;
    if (existingIdx !== -1) {
      list[existingIdx] = { ...list[existingIdx], ...beat, order: list[existingIdx].order };
    } else {
      list.push(beat);
    }
    await savePlanningBeatsList(scriptId, list);
    return beat;
  });
}

export async function updatePlanningBeat(scriptId, beatId, updates = {}) {
  return withLocalLock(`scriptora:prod:${scriptId}`, async () => {
    const list = await getPlanningBeats(scriptId);
    const idx = list.findIndex(b => b.id === beatId);
    if (idx === -1) return null;
    list[idx] = {
      ...list[idx],
      ...updates,
      updatedAt: updates.updatedAt || new Date().toISOString()
    };
    await savePlanningBeatsList(scriptId, list);
    return list[idx];
  });
}

export async function duplicatePlanningBeat(scriptId, beatId) {
  return withLocalLock(`scriptora:prod:${scriptId}`, async () => {
    const list = await getPlanningBeats(scriptId);
    const orig = list.find(b => b.id === beatId);
    if (!orig) return null;
    const now = new Date().toISOString();
    const copy = {
      ...orig,
      id: `beat_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
      title: `${orig.title} (Copy)`.slice(0, 160),
      order: (orig.order ?? 0) + 0.5,
      createdAt: now,
      updatedAt: now
    };
    list.push(copy);
    list.sort((a, b) => (a.order ?? 0) - (b.order ?? 0)).forEach((b, i) => { b.order = i; });
    await savePlanningBeatsList(scriptId, list);
    return copy;
  });
}

export async function reorderPlanningBeats(scriptId, orderedIds = []) {
  return withLocalLock(`scriptora:prod:${scriptId}`, async () => {
    const list = await getPlanningBeats(scriptId);
    const byId = new Map(list.map(b => [b.id, b]));
    const next = [];
    for (const id of orderedIds) {
      if (byId.has(id)) {
        next.push(byId.get(id));
        byId.delete(id);
      }
    }
    for (const rem of byId.values()) next.push(rem);
    next.forEach((b, i) => { b.order = i; });
    await savePlanningBeatsList(scriptId, next);
    return next;
  });
}

export async function deletePlanningBeat(scriptId, beatId) {
  return withLocalLock(`scriptora:prod:${scriptId}`, async () => {
    await initLocalRepository();
    const bucket = await getProductionBucket(scriptId);
    const list = Array.isArray(bucket.planningBeats) ? [...bucket.planningBeats] : (Array.isArray(bucket.beats) ? [...bucket.beats] : []);
    const sorted = list.sort((a, b) => (a.order ?? 0) - (b.order ?? 0));
    const removed = sorted.find(b => b.id === beatId) || null;
    const filtered = sorted.filter(b => b.id !== beatId);
    filtered.forEach((b, i) => { b.order = i; });
    bucket.planningBeats = filtered;

    if (removed) {
      const bin = Array.isArray(bucket.recycleBin) ? bucket.recycleBin : [];
      if (!bin.some(item => item.moduleType === 'planning' && item.entityId === removed.id)) {
        bin.unshift({
          id: `prb-planning-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
          scriptId,
          moduleType: 'planning',
          entityId: removed.id,
          title: String(removed.title || 'Beat Card'),
          subtitle: String(removed.act || (removed.sceneNumber ? `Scene #${removed.sceneNumber}` : 'Beat Card')),
          deletedAt: new Date().toISOString(),
          snapshot: { ...removed }
        });
        bucket.recycleBin = bin;
      }
    }

    await saveProductionBucket(scriptId, bucket);
    return { deleted: true, beatId };
  });
}


// Persistent Offline Planning Sync Queue & Tombstones (Strictly Owner-Scoped)
export async function getPlanningSyncQueue(ownerId = 'local_offline_user') {
  await initLocalRepository();
  const val = await getKv(`planning_sync_queue:${ownerId}`, null);
  return Array.isArray(val?.ops) ? val.ops : [];
}

export async function enqueuePlanningSyncOp(ownerId = 'local_offline_user', op) {
  return withLocalLock(`scriptora:planning_queue:${ownerId}`, async () => {
    const queue = await getPlanningSyncQueue(ownerId);
    if (op.type === 'UPDATE') {
      const pendingCreateIdx = queue.findIndex(q => q.status === 'pending' && q.type === 'CREATE' && q.beatId === op.beatId && q.scriptId === op.scriptId);
      if (pendingCreateIdx !== -1) {
        queue[pendingCreateIdx] = {
          ...queue[pendingCreateIdx],
          payload: { ...queue[pendingCreateIdx].payload, ...op.payload },
          updatedAt: new Date().toISOString()
        };
        await setKv(`planning_sync_queue:${ownerId}`, { ops: queue });
        return queue[pendingCreateIdx];
      }
      const pendingUpdIdx = queue.findIndex(q => q.status === 'pending' && q.type === 'UPDATE' && q.beatId === op.beatId && q.scriptId === op.scriptId);
      if (pendingUpdIdx !== -1) {
        queue[pendingUpdIdx] = {
          ...queue[pendingUpdIdx],
          payload: { ...queue[pendingUpdIdx].payload, ...op.payload },
          updatedAt: new Date().toISOString()
        };
        await setKv(`planning_sync_queue:${ownerId}`, { ops: queue });
        return queue[pendingUpdIdx];
      }
    }
    queue.push({ ...op, ownerId, status: op.status || 'pending', attempts: op.attempts || 0 });
    await setKv(`planning_sync_queue:${ownerId}`, { ops: queue });
    return op;
  });
}

export async function updatePlanningSyncOp(ownerId = 'local_offline_user', operationId, updates = {}) {
  return withLocalLock(`scriptora:planning_queue:${ownerId}`, async () => {
    const queue = await getPlanningSyncQueue(ownerId);
    const idx = queue.findIndex(q => q.operationId === operationId);
    if (idx === -1) return null;
    queue[idx] = { ...queue[idx], ...updates };
    await setKv(`planning_sync_queue:${ownerId}`, { ops: queue });
    return queue[idx];
  });
}

export async function removePlanningSyncOp(ownerId = 'local_offline_user', operationId) {
  return withLocalLock(`scriptora:planning_queue:${ownerId}`, async () => {
    const queue = await getPlanningSyncQueue(ownerId);
    const next = queue.filter(q => q.operationId !== operationId);
    await setKv(`planning_sync_queue:${ownerId}`, { ops: next });
    return true;
  });
}

export async function getPlanningTombstones(ownerId = 'local_offline_user', scriptId) {
  await initLocalRepository();
  const val = await getKv(`planning_tombstones:${ownerId}:${scriptId}`, null);
  return Array.isArray(val?.tombstones) ? val.tombstones : [];
}

export async function addPlanningTombstone(ownerId = 'local_offline_user', scriptId, beatId) {
  return withLocalLock(`scriptora:planning_tombs:${ownerId}:${scriptId}`, async () => {
    const tombs = await getPlanningTombstones(ownerId, scriptId);
    if (!tombs.some(t => t.beatId === beatId)) {
      tombs.push({ beatId, deletedAt: new Date().toISOString() });
      await setKv(`planning_tombstones:${ownerId}:${scriptId}`, { tombstones: tombs });
    }
    return tombs;
  });
}

export async function removePlanningTombstone(ownerId = 'local_offline_user', scriptId, beatId) {
  return withLocalLock(`scriptora:planning_tombs:${ownerId}:${scriptId}`, async () => {
    const tombs = await getPlanningTombstones(ownerId, scriptId);
    const next = tombs.filter(t => t.beatId !== beatId);
    await setKv(`planning_tombstones:${ownerId}:${scriptId}`, { tombstones: next });
    return true;
  });
}
