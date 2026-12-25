/**
 * SCRIPTORA — One-Time Automatic Legacy Production Data Migration Coordinator.
 *
 * Automatically migrates browser-local Production records into the authenticated
 * backend endpoints on session restore / login without blocking navigation:
 * 1. `scriptora_prod_constraints_v2:${ownerId}:${scriptId}:${revisionHash}`
 *    -> GET/PUT `/production/:scriptId/constraints` (with `markApplied: false`)
 * 2. `scriptora_prod_deleted_v1:${ownerId}:${scriptId}:${revisionHash}`
 *    -> GET `/production/:scriptId/evidence-deletions` & POST `/production/:scriptId/breakdown/delete-evidence`
 *
 * Guarantees:
 * - Never migrates `local` or another user's keys.
 * - Server record always wins on conflict (including HTTP 409).
 * - Never fabricates an applied analysis (`markApplied: false`).
 * - Idempotent, crash-safe, per-user & per-record in-flight deduplication.
 * - Tracks per-record state under `scriptora_production_legacy_migration_v1:${ownerId}`.
 */
import * as api from '../services/api.js';
import { isLocalMode } from '../services/dataMode.js';
import { sanitizePositiveInt, sanitizeBudgetInr, MAX_SHOOT_DAYS, MAX_BUDGET_INR } from './productionConstraints.js';

const CONSTRAINTS_PREFIX = 'scriptora_prod_constraints_v2:';
const DELETED_PREFIX = 'scriptora_prod_deleted_v1:';
const MARKER_PREFIX = 'scriptora_production_legacy_migration_v1:';

const inFlightWorkers = new Set(); // `${ownerId}:${recordKey}`
const ownerMigrationPromises = new Map(); // ownerId -> Promise

export async function awaitActiveLegacyMigration(ownerId) {
  const uid = String(ownerId || '').trim();
  const pending = uid ? ownerMigrationPromises.get(uid) : null;
  if (pending) {
    try { await pending; } catch (_) {}
  }
}

function readMarker(storage, ownerId) {
  try {
    const raw = storage.getItem(`${MARKER_PREFIX}${ownerId}`);
    if (!raw) return { records: {} };
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' && parsed.records && typeof parsed.records === 'object'
      ? parsed
      : { records: {} };
  } catch (_) {
    return { records: {} };
  }
}

function writeMarker(storage, ownerId, marker) {
  try {
    storage.setItem(`${MARKER_PREFIX}${ownerId}`, JSON.stringify(marker));
  } catch (_) {}
}

function parseScopedKey(key, prefix) {
  if (!key || !key.startsWith(prefix)) return null;
  const rest = key.slice(prefix.length);
  const firstSep = rest.indexOf(':');
  if (firstSep <= 0) return null;
  const secondSep = rest.indexOf(':', firstSep + 1);
  if (secondSep <= firstSep + 1) return null;
  return {
    ownerId: rest.slice(0, firstSep),
    scriptId: rest.slice(firstSep + 1, secondSep),
    revisionHash: rest.slice(secondSep + 1),
  };
}

function listStorageKeys(storage) {
  const keys = [];
  if (!storage || typeof storage.length !== 'number') return keys;
  for (let i = 0; i < storage.length; i += 1) {
    const k = storage.key(i);
    if (k) keys.push(k);
  }
  return keys;
}

export function migrateLegacyProductionDataForUser({
  ownerId,
  scripts = [],
  storage = (typeof localStorage !== 'undefined' ? localStorage : null),
  localMode = isLocalMode(),
  apiImpl = api,
} = {}) {
  const uid = String(ownerId || '').trim();
  if (!uid || uid === 'local' || uid === 'anon' || localMode || !storage) {
    return Promise.resolve({ skipped: true, reason: 'not_eligible_cloud_user', migratedConstraints: 0, migratedDeletions: 0, unresolved: 0 });
  }
  const existingPromise = ownerMigrationPromises.get(uid);
  if (existingPromise) return existingPromise;

  const promise = (async () => {
  const accessibleScriptIds = new Set((Array.isArray(scripts) ? scripts : []).map(s => s?.id).filter(Boolean));
  const marker = readMarker(storage, uid);
  const keys = listStorageKeys(storage);

  let migratedConstraints = 0;
  let migratedDeletions = 0;
  let unresolved = 0;

  const setRecordState = (recordKey, status, detail = null) => {
    marker.records[recordKey] = {
      status,
      detail,
      updatedAt: new Date().toISOString(),
    };
    writeMarker(storage, uid, marker);
  };

  // 1. Migrate legacy Production constraints (`scriptora_prod_constraints_v2:*`)
  for (const key of keys) {
    const parsedKey = parseScopedKey(key, CONSTRAINTS_PREFIX);
    if (!parsedKey || parsedKey.ownerId !== uid) continue; // strict owner isolation
    if (marker.records[key]?.status === 'VERIFIED') continue;

    const workerId = `${uid}:${key}`;
    if (inFlightWorkers.has(workerId)) continue;
    if (!accessibleScriptIds.has(parsedKey.scriptId)) {
      setRecordState(key, 'SKIPPED_NOT_ACCESSIBLE');
      continue;
    }

    inFlightWorkers.add(workerId);
    setRecordState(key, 'IN_PROGRESS');
    try {
      const raw = storage.getItem(key);
      let parsed = null;
      try { parsed = raw ? JSON.parse(raw) : null; } catch (_) { parsed = null; }
      const shootDays = sanitizePositiveInt(parsed?.shootDays, MAX_SHOOT_DAYS);
      const budgetInr = sanitizeBudgetInr(parsed?.budgetInr, MAX_BUDGET_INR);
      if (shootDays === null || budgetInr === null) {
        setRecordState(key, 'INVALID_LEGACY_DATA');
        continue;
      }

      const remoteExisting = await apiImpl.fetchProductionConstraints(parsedKey.scriptId, parsedKey.revisionHash);
      if (remoteExisting?.configured && remoteExisting?.constraints) {
        // Server record wins — reconcile local cache cleanly
        storage.setItem(key, JSON.stringify({
          shootDays: remoteExisting.constraints.shootDays,
          budgetInr: remoteExisting.constraints.budgetInr,
        }));
        setRecordState(key, 'VERIFIED', 'server_authoritative');
        continue;
      }

      try {
        // Never fabricate applied analysis during migration (`markApplied: false`)
        await apiImpl.saveProductionConstraintsRemote(parsedKey.scriptId, {
          revisionHash: parsedKey.revisionHash,
          shootDays,
          budgetInr,
          markApplied: false,
        });
      } catch (saveErr) {
        if (saveErr?.status === 409) {
          const reconciled = await apiImpl.fetchProductionConstraints(parsedKey.scriptId, parsedKey.revisionHash);
          if (reconciled?.configured && reconciled?.constraints) {
            storage.setItem(key, JSON.stringify({
              shootDays: reconciled.constraints.shootDays,
              budgetInr: reconciled.constraints.budgetInr,
            }));
            setRecordState(key, 'VERIFIED', 'reconciled_409');
            continue;
          }
        }
        throw saveErr;
      }

      const verified = await apiImpl.fetchProductionConstraints(parsedKey.scriptId, parsedKey.revisionHash);
      if (verified?.configured && verified?.constraints) {
        storage.setItem(key, JSON.stringify({
          shootDays: verified.constraints.shootDays,
          budgetInr: verified.constraints.budgetInr,
        }));
        setRecordState(key, 'VERIFIED', 'migrated');
        migratedConstraints += 1;
      } else {
        setRecordState(key, 'RETRY_REQUIRED', 'verification_missing');
        unresolved += 1;
      }
    } catch (_) {
      setRecordState(key, 'RETRY_REQUIRED', 'request_failed');
      unresolved += 1;
    } finally {
      inFlightWorkers.delete(workerId);
    }
  }

  // 2. Migrate legacy deleted extracted-element IDs (`scriptora_prod_deleted_v1:*`)
  for (const key of keys) {
    const parsedKey = parseScopedKey(key, DELETED_PREFIX);
    if (!parsedKey || parsedKey.ownerId !== uid) continue; // strict owner isolation
    if (marker.records[key]?.status === 'VERIFIED') continue;

    const workerId = `${uid}:${key}`;
    if (inFlightWorkers.has(workerId)) continue;
    if (!accessibleScriptIds.has(parsedKey.scriptId)) {
      setRecordState(key, 'SKIPPED_NOT_ACCESSIBLE');
      continue;
    }

    inFlightWorkers.add(workerId);
    setRecordState(key, 'IN_PROGRESS');
    try {
      const raw = storage.getItem(key);
      let localIds = [];
      try {
        const parsed = raw ? JSON.parse(raw) : [];
        if (!Array.isArray(parsed)) throw new Error('invalid');
        localIds = [...new Set(parsed.map(x => String(x || '').trim()).filter(Boolean))];
      } catch (_) {
        setRecordState(key, 'INVALID_LEGACY_DATA');
        continue;
      }

      const remoteBefore = await apiImpl.fetchDeletedProductionEvidence(parsedKey.scriptId, parsedKey.revisionHash);
      const remoteSet = new Set(Array.isArray(remoteBefore?.deletedIds) ? remoteBefore.deletedIds : []);
      const missingIds = localIds.filter(id => !remoteSet.has(id));

      if (missingIds.length > 0) {
        await apiImpl.deleteProductionEvidenceRemote(parsedKey.scriptId, missingIds, {
          revisionHash: parsedKey.revisionHash,
        });
      }

      const remoteAfter = await apiImpl.fetchDeletedProductionEvidence(parsedKey.scriptId, parsedKey.revisionHash);
      const afterSet = new Set(Array.isArray(remoteAfter?.deletedIds) ? remoteAfter.deletedIds : []);
      const allConfirmed = localIds.every(id => afterSet.has(id));
      if (allConfirmed) {
        storage.setItem(key, JSON.stringify([...afterSet]));
        setRecordState(key, 'VERIFIED', missingIds.length > 0 ? 'migrated' : 'already_synced');
        migratedDeletions += missingIds.length;
      } else {
        setRecordState(key, 'RETRY_REQUIRED', 'partial_verification');
        unresolved += 1;
      }
    } catch (_) {
      setRecordState(key, 'RETRY_REQUIRED', 'request_failed');
      unresolved += 1;
    } finally {
      inFlightWorkers.delete(workerId);
    }
  }

  return {
    skipped: false,
    migratedConstraints,
    migratedDeletions,
    unresolved,
    markerKey: `${MARKER_PREFIX}${uid}`,
  };
  })().finally(() => {
    ownerMigrationPromises.delete(uid);
  });
  ownerMigrationPromises.set(uid, promise);
  return promise;
}

export function clearMigrationWorkersForTest() {
  inFlightWorkers.clear();
  ownerMigrationPromises.clear();
}
