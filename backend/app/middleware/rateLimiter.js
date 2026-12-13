/**
 * SCRIPTORA — Route-Specific In-Memory Rate Limiter
 *
 * Note on Distributed / Multi-Instance Deployments:
 * On single-instance Render deployments this sliding-window store enforces limits
 * reliably in memory. On multi-instance horizontal scaling, rate-limit counters
 * are per-instance unless backed by a shared Redis/Postgres store.
 */

const buckets = new Map();
const MAX_BUCKETS = 10000;

export const RATE_LIMIT_POLICIES = {
  auth_strict: { windowMs: 15 * 60 * 1000, max: 20, name: 'auth_strict' },
  heavy_ops: { windowMs: 5 * 60 * 1000, max: 35, name: 'heavy_ops' },
  api_general: { windowMs: 60 * 1000, max: 300, name: 'api_general' }
};

export function resetRateLimiter() {
  buckets.clear();
}

export function resolveClientIp(req) {
  const trustProxy = process.env.TRUST_PROXY === 'true' || process.env.RENDER === 'true';
  if (trustProxy) {
    const xff = req.headers['x-forwarded-for'];
    if (typeof xff === 'string' && xff.trim()) {
      // Take the left-most Render-terminated client IP only when behind trusted proxy
      const parts = xff.split(',').map(s => s.trim()).filter(Boolean);
      if (parts.length > 0) return parts[0];
    }
  }
  return req.socket?.remoteAddress || '127.0.0.1';
}

export function selectPolicy(pathname, method) {
  const p = String(pathname || '');
  if (
    p === '/auth/login' ||
    p === '/auth/register' ||
    p === '/auth/google' ||
    p === '/auth/otp' ||
    p === '/auth/delete-account'
  ) {
    return RATE_LIMIT_POLICIES.auth_strict;
  }
  if (
    p.endsWith('/export') ||
    p.includes('/import-pdf') ||
    p.includes('/storyboard/generate')
  ) {
    return RATE_LIMIT_POLICIES.heavy_ops;
  }
  if (method === 'OPTIONS' || p === '/health') {
    return null;
  }
  return RATE_LIMIT_POLICIES.api_general;
}

export function checkRateLimit(req, pathname, nowMs = Date.now(), policyOverride = null) {
  if (process.env.NODE_ENV === 'test' && process.env.ENABLE_RATE_LIMIT_IN_TEST !== 'true' && !policyOverride) {
    return { allowed: true, bypassedInTest: true };
  }
  const policy = policyOverride || selectPolicy(pathname, req.method);
  if (!policy) return { allowed: true };

  const ip = resolveClientIp(req);
  const key = `${policy.name}:${ip}`;
  let entry = buckets.get(key);

  if (!entry || nowMs >= entry.resetAt) {
    if (buckets.size >= MAX_BUCKETS) {
      const oldest = buckets.keys().next().value;
      if (oldest) buckets.delete(oldest);
    }
    entry = { count: 0, resetAt: nowMs + policy.windowMs };
    buckets.set(key, entry);
  }

  entry.count += 1;
  const remaining = Math.max(0, policy.max - entry.count);
  const retryAfterSeconds = Math.max(1, Math.ceil((entry.resetAt - nowMs) / 1000));

  return {
    allowed: entry.count <= policy.max,
    policy: policy.name,
    limit: policy.max,
    remaining,
    resetAtEpochSec: Math.ceil(entry.resetAt / 1000),
    retryAfterSeconds
  };
}
