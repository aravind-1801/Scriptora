/**
 * SCRIPTORA — Revision-scoped Authoritative Production Constraints Persistence.
 * Single source of truth shared by Calibration and Production screens.
 *
 * Explicit value semantics:
 *   - null     => missing / explicitly cleared (never coerced to 0 or previous value)
 *   - 0        => explicitly entered zero (NEVER treated as missing or falsy)
 *   - integer  => positive whole number
 *
 * Isolated strictly by (ownerId, scriptId, clientRevisionHash).
 */

const STORAGE_PREFIX = 'scriptora_prod_constraints_v2:';
export const MAX_SHOOT_DAYS = 3650;
export const MAX_BUDGET_INR = 100000000000; // ₹10,000 Cr sanity bound
export const CONSTRAINTS_UPDATED_EVENT = 'scriptora:production-constraints-updated';

function keyFor(ownerId, scriptId, revisionHash) {
  return `${STORAGE_PREFIX}${String(ownerId || 'local')}:${String(scriptId || '')}:${String(revisionHash || 'default')}`;
}

export function sanitizeNonNegativeInt(raw, maxVal = MAX_BUDGET_INR) {
  if (raw === null || raw === undefined || typeof raw === 'boolean') return null;
  const str = String(raw).trim();
  if (!str) return null;
  // Reject negative signs explicitly (never strip '-' and silently convert -5 to 5)
  if (str.startsWith('-')) return null;
  if (!/^\d+$/.test(str)) return null;
  const num = Number.parseInt(str, 10);
  if (!Number.isSafeInteger(num) || num < 0 || num > maxVal) return null;
  return num;
}

export function sanitizeShootDays(raw, maxVal = MAX_SHOOT_DAYS) {
  return sanitizeNonNegativeInt(raw, maxVal);
}

export function sanitizeBudgetInr(raw, maxVal = MAX_BUDGET_INR) {
  return sanitizeNonNegativeInt(raw, maxVal);
}

// Preserved export alias for callers that strictly require > 0 (e.g. divisors like estimatedRequiredDays)
export function sanitizePositiveInt(raw, maxVal = MAX_SHOOT_DAYS) {
  const num = sanitizeNonNegativeInt(raw, maxVal);
  if (num === null || num <= 0) return null;
  return num;
}

function normalizeConstraintsObject(parsed = {}) {
  return {
    shootDays: sanitizeShootDays(parsed?.shootDays, MAX_SHOOT_DAYS),
    budgetInr: sanitizeBudgetInr(parsed?.budgetInr, MAX_BUDGET_INR),
    estimatedRequiredDays: sanitizePositiveInt(parsed?.estimatedRequiredDays, MAX_SHOOT_DAYS),
    estimatedTotalCostInr: sanitizeBudgetInr(parsed?.estimatedTotalCostInr, MAX_BUDGET_INR),
    updatedAt: typeof parsed?.updatedAt === 'string' ? parsed.updatedAt : null,
    status: parsed?.status === 'APPLIED' ? 'APPLIED' : 'SAVED',
  };
}

export function readProductionConstraints({ ownerId = 'local', scriptId, revisionHash = 'default' }) {
  const empty = {
    shootDays: null,
    budgetInr: null,
    estimatedRequiredDays: null,
    estimatedTotalCostInr: null,
    updatedAt: null,
    status: 'SAVED',
  };
  if (!scriptId) return empty;
  try {
    if (typeof localStorage === 'undefined') return empty;
    const raw = localStorage.getItem(keyFor(ownerId, scriptId, revisionHash));
    if (!raw) return empty;
    const parsed = JSON.parse(raw);
    return normalizeConstraintsObject(parsed);
  } catch (_) {
    return empty;
  }
}

export function emitProductionConstraintsUpdated(detail) {
  try {
    if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function' && typeof CustomEvent !== 'undefined') {
      window.dispatchEvent(new CustomEvent(CONSTRAINTS_UPDATED_EVENT, { detail }));
    }
  } catch (_) {}
}

export function subscribeProductionConstraints(callback) {
  if (typeof callback !== 'function' || typeof window === 'undefined' || typeof window.addEventListener !== 'function') {
    return () => {};
  }
  const handler = (ev) => {
    if (ev?.detail) callback(ev.detail);
  };
  window.addEventListener(CONSTRAINTS_UPDATED_EVENT, handler);
  return () => window.removeEventListener(CONSTRAINTS_UPDATED_EVENT, handler);
}

/**
 * Persists Production constraints locally and notifies all open screens (Calibration & Production).
 * Only overwrites fields explicitly present in `patch` so partial updates never wipe other fields,
 * while explicitly passing `null` clears a field cleanly without falling back to its previous value.
 */
export function writeProductionConstraints({
  ownerId = 'local',
  scriptId,
  revisionHash = 'default',
  shootDays = undefined,
  budgetInr = undefined,
  estimatedRequiredDays = undefined,
  estimatedTotalCostInr = undefined,
  updatedAt = undefined,
  status = undefined,
  source = 'local',
  emitEvent = true,
}) {
  const existing = readProductionConstraints({ ownerId, scriptId, revisionHash });
  if (!scriptId) return existing;

  const clean = {
    shootDays: shootDays !== undefined ? sanitizeShootDays(shootDays, MAX_SHOOT_DAYS) : existing.shootDays,
    budgetInr: budgetInr !== undefined ? sanitizeBudgetInr(budgetInr, MAX_BUDGET_INR) : existing.budgetInr,
    estimatedRequiredDays: estimatedRequiredDays !== undefined
      ? sanitizePositiveInt(estimatedRequiredDays, MAX_SHOOT_DAYS)
      : existing.estimatedRequiredDays,
    estimatedTotalCostInr: estimatedTotalCostInr !== undefined
      ? sanitizeBudgetInr(estimatedTotalCostInr, MAX_BUDGET_INR)
      : existing.estimatedTotalCostInr,
    updatedAt: updatedAt !== undefined ? updatedAt : new Date().toISOString(),
    status: status !== undefined ? (status === 'APPLIED' ? 'APPLIED' : 'SAVED') : existing.status,
  };

  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(keyFor(ownerId, scriptId, revisionHash), JSON.stringify(clean));
    }
  } catch (_) {}

  if (emitEvent) {
    emitProductionConstraintsUpdated({
      ownerId: String(ownerId || 'local'),
      scriptId: String(scriptId),
      revisionHash: String(revisionHash || 'default'),
      constraints: { ...clean },
      source,
    });
  }
  return clean;
}
