/**
 * SCRIPTORA — Privacy-Conscious Structured Logger
 *
 * Strips sensitive fields (passwords, JWTs, secrets, E2EE keys, screenplay content,
 * scenes, dialogue) so private user content or credentials never enter logs.
 */

import crypto from 'crypto';

const REDACTED_KEYS = new Set([
  'password',
  'passwordhash',
  'token',
  'refreshtoken',
  'authorization',
  'jwt',
  'secret',
  'jwt_secret',
  'key',
  'e2ee',
  'encrypted',
  'encryptedpayload',
  'ciphertext',
  'screenplay',
  'scenes',
  'blocks',
  'dialogue',
  'content',
  'text'
]);

export function sanitizeForLog(value, depth = 0) {
  if (value === null || value === undefined) return value;
  if (depth > 3) return '[TRUNCATED]';
  if (typeof value === 'string') {
    return value.length > 240 ? `${value.slice(0, 240)}...[TRUNCATED]` : value;
  }
  if (typeof value !== 'object') return value;
  if (Array.isArray(value)) {
    return value.slice(0, 10).map(item => sanitizeForLog(item, depth + 1));
  }
  const out = {};
  for (const [k, v] of Object.entries(value)) {
    if (REDACTED_KEYS.has(String(k).toLowerCase())) {
      out[k] = '[REDACTED]';
    } else {
      out[k] = sanitizeForLog(v, depth + 1);
    }
  }
  return out;
}

export function createRequestId(req) {
  const incoming = req?.headers?.['x-request-id'];
  if (typeof incoming === 'string' && /^[a-zA-Z0-9_-]{8,64}$/.test(incoming)) {
    return incoming;
  }
  return crypto.randomUUID ? crypto.randomUUID() : `req_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
}

export function emitStructuredLog(level, event, meta = {}) {
  const entry = {
    ts: new Date().toISOString(),
    level,
    event,
    ...sanitizeForLog(meta)
  };
  const line = JSON.stringify(entry);
  if (level === 'error') {
    console.error(line);
  } else if (level === 'warn') {
    console.warn(line);
  } else if (process.env.NODE_ENV !== 'test') {
    console.log(line);
  }
  return entry;
}
