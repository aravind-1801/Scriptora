import fs from 'fs';
import path from 'path';
import zlib from 'node:zlib';
import { performance } from 'node:perf_hooks';
import * as authService from '../auth/authService.js';
import * as pdfImportService from '../services/pdfImportService.js';
import { db } from '../models/db.js';

export function loadLocalEnv() {
  const envLocations = [
    path.resolve(process.cwd(), '.env'),
    path.resolve(process.cwd(), 'backend', '.env'),
    path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([a-zA-Z]:)/, '$1')), '../../.env')
  ];
  for (const envFile of envLocations) {
    if (fs.existsSync(envFile)) {
      try {
        const raw = fs.readFileSync(envFile, 'utf8');
        raw.split(/\r?\n/).forEach(line => {
          const trimmed = line.trim();
          if (trimmed && !trimmed.startsWith('#') && trimmed.includes('=')) {
            const idx = trimmed.indexOf('=');
            const k = trimmed.slice(0, idx).trim();
            const v = trimmed.slice(idx + 1).trim();
            if (k && !process.env[k]) {
              process.env[k] = v;
            }
          }
        });
      } catch {}
    }
  }
}

export function sendJson(res, statusCode, data) {
  res.statusCode = statusCode;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  if (typeof res.__reqStartMs === 'number') {
    const dur = Math.max(0, performance.now() - res.__reqStartMs);
    res.setHeader('Server-Timing', `app;dur=${dur.toFixed(1)}`);
  }
  const raw = JSON.stringify(data);
  const acceptEnc = String(res.__reqAcceptEncoding || '').toLowerCase();
  if (raw.length >= 1024 && acceptEnc) {
    try {
      if (acceptEnc.includes('br')) {
        const compressed = zlib.brotliCompressSync(raw, {
          params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 4 }
        });
        res.setHeader('Content-Encoding', 'br');
        res.setHeader('Vary', 'Accept-Encoding');
        res.end(compressed);
        return;
      }
      if (acceptEnc.includes('gzip')) {
        const compressed = zlib.gzipSync(raw, { level: 6 });
        res.setHeader('Content-Encoding', 'gzip');
        res.setHeader('Vary', 'Accept-Encoding');
        res.end(compressed);
        return;
      }
    } catch (_) {}
  }
  res.end(raw);
}

const MAX_JSON_BODY_BYTES = 5 * 1024 * 1024;

export function readBody(req, maxBytes = MAX_JSON_BODY_BYTES) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    let aborted = false;
    req.on('data', chunk => {
      if (aborted) return;
      total += chunk.length;
      if (total > maxBytes) {
        aborted = true;
        const err = new Error(`JSON request body exceeds ${Math.round(maxBytes / (1024 * 1024))} MB limit.`);
        err.status = 413;
        err.code = 'PAYLOAD_TOO_LARGE';
        reject(err);
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (aborted) return;
      const bodyStr = Buffer.concat(chunks).toString('utf8').trim();
      if (!bodyStr) {
        resolve({});
        return;
      }
      try {
        resolve(JSON.parse(bodyStr));
      } catch {
        const err = new Error('Malformed JSON request body');
        err.status = 400;
        err.code = 'INVALID_JSON';
        reject(err);
      }
    });
    req.on('error', (err) => {
      if (!aborted) reject(err);
    });
  });
}

export function readBinaryBody(req, maxBytes = pdfImportService.MAX_PDF_BYTES + 2 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    let aborted = false;
    req.on('data', (chunk) => {
      if (aborted) return;
      total += chunk.length;
      if (total > maxBytes) {
        aborted = true;
        reject(new pdfImportService.PdfImportValidationError('Uploaded file exceeds maximum allowed upload limit (25 MB).', 'PDF_TOO_LARGE', 413));
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (!aborted) resolve(Buffer.concat(chunks));
    });
    req.on('error', (err) => {
      if (!aborted) reject(err);
    });
  });
}

export async function getAuthUser(req, allowFallback = true) {
  if (req.headers['authorization']) {
    return await authService.verifyAuthToken(req.headers['authorization'], false);
  }
  if (allowFallback && process.env.NODE_ENV === 'test' && !process.env.STRICT_AUTH) {
    return db.currentUser;
  }
  return null;
}

export function sendError(res, err, fallbackStatus = 400) {
  const status = err?.status || (err?.message && /^Unauthorized/i.test(err.message) ? 403 : fallbackStatus);
  const payload = { error: err?.message || 'Request failed' };
  if (err?.code) payload.code = err.code;
  if (err?.email) payload.email = err.email;
  if (err?.existingProviders) payload.existingProviders = err.existingProviders;
  if (err?.pendingLinkToken) payload.pendingLinkToken = err.pendingLinkToken;
  if (err?.parentScriptId) payload.parentScriptId = err.parentScriptId;
  if (err?.parentScriptTitle) payload.parentScriptTitle = err.parentScriptTitle;
  if (err?.parentScripts) payload.parentScripts = err.parentScripts;
  return sendJson(res, status, payload);
}
