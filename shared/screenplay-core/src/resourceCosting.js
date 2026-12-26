/**
 * SCRIPTORA — Shared Pure Production Resource Costing & Aggregation Helper.
 *
 * Single source of truth used identically by Node.js backend and Browser frontend.
 *
 * Optional costing schema on productionResources records:
 *   costing: {
 *     includedInBudget: boolean,
 *     amountInr: integer (>= 0),
 *     basis: "fixed" | "per_unit" | "per_day",
 *     quantity: positive integer (>= 1),
 *     days: positive integer | null  (required only for "per_day")
 *   }
 *
 * Never invents prices, never coerces missing costing to ₹0, and enforces
 * safe integer arithmetic with overflow protection.
 */

export const VALID_COST_BASES = Object.freeze(['fixed', 'per_unit', 'per_day']);
export const MAX_COST_AMOUNT_INR = 100000000000; // ₹10,000 Cr sanity bound
export const MAX_COST_QUANTITY = 100000;
export const MAX_COST_DAYS = 3650;

function parseStrictNonNegInt(raw, maxVal) {
  if (raw === null || raw === undefined || typeof raw === 'boolean') return { present: false, valid: true, value: null };
  const str = String(raw).trim();
  if (!str) return { present: false, valid: true, value: null };
  if (!/^-?\d+$/.test(str)) return { present: true, valid: false, value: null };
  const num = Number(str);
  if (!Number.isSafeInteger(num) || num < 0 || num > maxVal) return { present: true, valid: false, value: null };
  return { present: true, valid: true, value: num };
}

function parseStrictPosInt(raw, maxVal) {
  if (raw === null || raw === undefined || typeof raw === 'boolean') return { present: false, valid: true, value: null };
  const str = String(raw).trim();
  if (!str) return { present: false, valid: true, value: null };
  if (!/^-?\d+$/.test(str)) return { present: true, valid: false, value: null };
  const num = Number(str);
  if (!Number.isSafeInteger(num) || num <= 0 || num > maxVal) return { present: true, valid: false, value: null };
  return { present: true, valid: true, value: num };
}

/**
 * Validates and normalizes a resource's optional `costing` payload.
 * Throws an Error with `.status = 400` if explicitly invalid when `strict: true`.
 */
export function normalizeResourceCosting(rawCosting, { strict = false } = {}) {
  if (rawCosting === undefined || rawCosting === null) {
    return { valid: true, costing: null, error: null };
  }
  if (typeof rawCosting !== 'object' || Array.isArray(rawCosting)) {
    const err = 'Resource costing must be an object.';
    if (strict) throw Object.assign(new Error(err), { status: 400 });
    return { valid: false, costing: null, error: err };
  }

  const includedInBudget = Boolean(rawCosting.includedInBudget);
  const rawBasis = String(rawCosting.basis || 'fixed').trim().toLowerCase();
  if (!VALID_COST_BASES.includes(rawBasis)) {
    const err = `Cost basis must be one of: ${VALID_COST_BASES.join(', ')}.`;
    if (strict) throw Object.assign(new Error(err), { status: 400 });
    return { valid: false, costing: null, error: err };
  }

  const amt = parseStrictNonNegInt(rawCosting.amountInr, MAX_COST_AMOUNT_INR);
  if (!amt.valid) {
    const err = 'Amount (₹) must be a whole number >= 0.';
    if (strict) throw Object.assign(new Error(err), { status: 400 });
    return { valid: false, costing: null, error: err };
  }
  if (includedInBudget && !amt.present) {
    const err = 'Amount (₹) is required when resource is included in budget.';
    if (strict) throw Object.assign(new Error(err), { status: 400 });
    return { valid: false, costing: null, error: err };
  }

  // Quantity defaults to 1 when omitted on fixed; must be valid positive int when present
  const qty = parseStrictPosInt(rawCosting.quantity, MAX_COST_QUANTITY);
  if (!qty.valid) {
    const err = 'Quantity must be a positive whole number.';
    if (strict) throw Object.assign(new Error(err), { status: 400 });
    return { valid: false, costing: null, error: err };
  }
  const normalizedQty = rawBasis === 'fixed' ? 1 : (qty.present ? qty.value : null);
  if (includedInBudget && rawBasis !== 'fixed' && normalizedQty === null) {
    const err = 'Quantity must be a positive whole number for per-unit and per-day costs.';
    if (strict) throw Object.assign(new Error(err), { status: 400 });
    return { valid: false, costing: null, error: err };
  }

  // Days required only for per_day
  const days = parseStrictPosInt(rawCosting.days, MAX_COST_DAYS);
  if (!days.valid) {
    const err = 'Days must be a positive whole number.';
    if (strict) throw Object.assign(new Error(err), { status: 400 });
    return { valid: false, costing: null, error: err };
  }
  const normalizedDays = rawBasis === 'per_day' ? (days.present ? days.value : null) : null;
  if (includedInBudget && rawBasis === 'per_day' && normalizedDays === null) {
    const err = 'Days is required for per-day costs.';
    if (strict) throw Object.assign(new Error(err), { status: 400 });
    return { valid: false, costing: null, error: err };
  }

  // Safe integer overflow check when amount is present and computable
  if (amt.present && normalizedQty !== null && (rawBasis !== 'per_day' || normalizedDays !== null)) {
    const total = computeLineItemTotal({
      amountInr: amt.value,
      basis: rawBasis,
      quantity: normalizedQty,
      days: normalizedDays,
    });
    if (total === null) {
      const err = 'Calculated resource cost exceeds safe integer limits.';
      if (strict) throw Object.assign(new Error(err), { status: 400 });
      return { valid: false, costing: null, error: err };
    }
  }

  // Keep unpriced record clean if user hasn't entered an amount and excluded it
  if (!amt.present && !includedInBudget) {
    return { valid: true, costing: null, error: null };
  }

  return {
    valid: true,
    costing: {
      includedInBudget,
      amountInr: amt.value,
      basis: rawBasis,
      quantity: normalizedQty ?? 1,
      days: rawBasis === 'per_day' ? normalizedDays : null,
    },
    error: null,
  };
}

/**
 * Computes a single resource line-item total with safe integer overflow protection.
 * Returns null if inputs are incomplete or overflow occurs.
 */
export function computeLineItemTotal(costing) {
  if (!costing || typeof costing !== 'object') return null;
  const basis = String(costing.basis || '').toLowerCase();
  if (!VALID_COST_BASES.includes(basis)) return null;

  const amt = parseStrictNonNegInt(costing.amountInr, MAX_COST_AMOUNT_INR);
  if (!amt.present || !amt.valid) return null;

  if (basis === 'fixed') {
    return amt.value;
  }

  const qty = parseStrictPosInt(costing.quantity, MAX_COST_QUANTITY);
  if (!qty.present || !qty.valid) return null;

  const amtBig = BigInt(amt.value);
  const qtyBig = BigInt(qty.value);

  let totalBig;
  if (basis === 'per_unit') {
    totalBig = amtBig * qtyBig;
  } else {
    const days = parseStrictPosInt(costing.days, MAX_COST_DAYS);
    if (!days.present || !days.valid) return null;
    totalBig = amtBig * qtyBig * BigInt(days.value);
  }

  if (totalBig > BigInt(Number.MAX_SAFE_INTEGER) || totalBig < 0n) {
    return null;
  }
  return Number(totalBig);
}

/**
 * Aggregates structured budget costs strictly for a single script's active resources.
 * Never counts deleted entries, cross-script entries, excluded entries, or unpriced entries.
 */
export function aggregateProductionResourceCosts(resources = [], scriptId = null) {
  const list = Array.isArray(resources) ? resources : [];
  let totalBig = 0n;
  let includedLineItemCount = 0;
  let unpricedResourceCount = 0;
  let overflowError = false;
  const lineItems = [];

  for (const r of list) {
    if (!r || typeof r !== 'object') continue;
    if (scriptId && r.scriptId && r.scriptId !== scriptId) continue;

    const c = r.costing;
    if (!c || typeof c !== 'object') {
      unpricedResourceCount += 1;
      continue;
    }

    const norm = normalizeResourceCosting(c, { strict: false });
    if (!norm.valid || !norm.costing) {
      unpricedResourceCount += 1;
      continue;
    }

    if (!norm.costing.includedInBudget) {
      continue;
    }

    const lineTotal = computeLineItemTotal(norm.costing);
    if (lineTotal === null) {
      unpricedResourceCount += 1;
      continue;
    }

    const nextTotal = totalBig + BigInt(lineTotal);
    if (nextTotal > BigInt(Number.MAX_SAFE_INTEGER)) {
      overflowError = true;
      break;
    }

    totalBig = nextTotal;
    includedLineItemCount += 1;
    lineItems.push({
      resourceId: r.id || null,
      name: r.name || 'Resource',
      category: r.category || 'Resource',
      basis: norm.costing.basis,
      amountInr: norm.costing.amountInr,
      quantity: norm.costing.quantity,
      days: norm.costing.days,
      totalInr: lineTotal,
    });
  }

  if (overflowError || includedLineItemCount === 0) {
    return {
      estimatedTotalCostInr: null,
      includedLineItemCount: 0,
      unpricedResourceCount,
      lineItems: [],
      calculationSource: null,
      overflowError,
    };
  }

  return {
    estimatedTotalCostInr: Number(totalBig),
    includedLineItemCount,
    unpricedResourceCount,
    lineItems,
    calculationSource: 'line_items',
    overflowError: false,
  };
}

/**
 * Generates a deterministic fingerprint of a script's active resources costing state
 * for intelligence cache keying.
 */
export function buildResourceCostCacheKey(resources = [], scriptId = null) {
  const list = (Array.isArray(resources) ? resources : [])
    .filter(r => r && (!scriptId || !r.scriptId || r.scriptId === scriptId))
    .map(r => {
      const c = r.costing;
      if (!c) return `${r.id || ''}:none`;
      return `${r.id || ''}:${c.includedInBudget ? 1 : 0}:${c.basis || ''}:${c.amountInr ?? 'n'}:${c.quantity ?? 'n'}:${c.days ?? 'n'}`;
    })
    .sort();
  return list.join(',');
}
