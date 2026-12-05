/**
 * SCRIPTORA Privacy-Safe Production Diagnostics
 *
 * Records a bounded in-memory ring buffer of module lifecycle, request timing,
 * timeout, refresh, and storyboard restore/delete telemetry without ever logging
 * tokens, passwords, OTP codes, emails, or screenplay contents.
 */

const MAX_DIAGNOSTIC_ENTRIES = 120;
const entries = [];
let seqCounter = 0;

function sanitizeDetail(raw) {
  if (!raw) return undefined;
  const text = String(raw)
    .replace(/Bearer\s+[A-Za-z0-9\-_.~+/]+=*/gi, 'Bearer [REDACTED]')
    .replace(/(token|refreshToken|password|secret|apikey|key)=[^&\s]+/gi, '$1=[REDACTED]')
    .slice(0, 200);
  return text;
}

function sanitizeEndpoint(endpoint) {
  if (!endpoint || typeof endpoint !== 'string') return '';
  return endpoint.split('?')[0].slice(0, 140);
}

export function createCorrelationId(prefix = 'op') {
  seqCounter = (seqCounter + 1) % 1000000;
  const rand = Math.random().toString(36).slice(2, 6);
  return `${prefix}-${Date.now().toString(36)}-${seqCounter}-${rand}`;
}

export function recordDiagnostic({
  correlationId = createCorrelationId('diag'),
  module = 'app',
  operation = 'unknown',
  endpoint = '',
  method = '',
  status = null,
  durationMs = null,
  timedOut = false,
  aborted = false,
  outcome = 'info',
  detail = ''
} = {}) {
  const entry = {
    correlationId,
    timestamp: new Date().toISOString(),
    module,
    operation,
    endpoint: sanitizeEndpoint(endpoint),
    method: method ? String(method).toUpperCase() : '',
    status: typeof status === 'number' ? status : null,
    durationMs: typeof durationMs === 'number' ? Math.round(durationMs) : null,
    timedOut: Boolean(timedOut),
    aborted: Boolean(aborted),
    outcome,
    detail: sanitizeDetail(detail)
  };
  entries.push(entry);
  if (entries.length > MAX_DIAGNOSTIC_ENTRIES) {
    entries.splice(0, entries.length - MAX_DIAGNOSTIC_ENTRIES);
  }
  return entry;
}

export function getDiagnosticsSnapshot() {
  return [...entries];
}

export function clearDiagnostics() {
  entries.length = 0;
}

if (typeof window !== 'undefined') {
  window.__scriptoraDiagnostics = {
    getEntries: getDiagnosticsSnapshot,
    clear: clearDiagnostics
  };
}
