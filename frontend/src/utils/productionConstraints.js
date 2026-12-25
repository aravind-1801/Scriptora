/**
 * SCRIPTORA — Revision-scoped Production Constraints persistence.
 * Stores user-entered Shoot Days and Production Budget (INR) isolated by
 * (ownerId, scriptId, clientRevisionHash). Never leaks across accounts or scripts.
 */

const STORAGE_PREFIX = 'scriptora_prod_constraints_v2:';
export const MAX_SHOOT_DAYS = 3650;
export const MAX_BUDGET_INR = 100000000000; // ₹10,000 Cr sanity bound

function keyFor(ownerId, scriptId, revisionHash) {
  return `${STORAGE_PREFIX}${String(ownerId || 'local')}:${String(scriptId || '')}:${String(revisionHash || 'default')}`;
}

export function sanitizePositiveInt(raw, maxVal = MAX_SHOOT_DAYS) {
  if (raw === null || raw === undefined) return null;
  const digits = String(raw).replace(/[^0-9]/g, '');
  if (!digits) return null;
  const num = Number.parseInt(digits, 10);
  if (!Number.isSafeInteger(num) || num <= 0 || num > maxVal) return null;
  return num;
}

export function sanitizeBudgetInr(raw, maxVal = MAX_BUDGET_INR) {
  if (raw === null || raw === undefined) return null;
  const str = String(raw).trim();
  if (!str) return null;
  const digits = str.replace(/[^0-9]/g, '');
  if (!digits) return null;
  const num = Number.parseInt(digits, 10);
  // Allow ₹0 for Short Film zero-budget planning
  if (!Number.isSafeInteger(num) || num < 0 || num > maxVal) return null;
  return num;
}

export function readProductionConstraints({ ownerId = 'local', scriptId, revisionHash = 'default' }) {
  if (!scriptId) return { shootDays: null, budgetInr: null };
  try {
    if (typeof localStorage === 'undefined') return { shootDays: null, budgetInr: null };
    const raw = localStorage.getItem(keyFor(ownerId, scriptId, revisionHash));
    if (!raw) return { shootDays: null, budgetInr: null };
    const parsed = JSON.parse(raw);
    return {
      shootDays: sanitizePositiveInt(parsed?.shootDays, MAX_SHOOT_DAYS),
      budgetInr: sanitizeBudgetInr(parsed?.budgetInr, MAX_BUDGET_INR),
    };
  } catch (_) {
    return { shootDays: null, budgetInr: null };
  }
}

export function writeProductionConstraints({ ownerId = 'local', scriptId, revisionHash = 'default', shootDays, budgetInr }) {
  if (!scriptId) return { shootDays: null, budgetInr: null };
  const clean = {
    shootDays: sanitizePositiveInt(shootDays, MAX_SHOOT_DAYS),
    budgetInr: sanitizeBudgetInr(budgetInr, MAX_BUDGET_INR),
  };
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(keyFor(ownerId, scriptId, revisionHash), JSON.stringify(clean));
    }
  } catch (_) {}
  return clean;
}
