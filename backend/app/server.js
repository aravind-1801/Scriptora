import http from 'http';
import fs from 'fs';
import path from 'path';
import zlib from 'node:zlib';
import { performance } from 'node:perf_hooks';

// Automatically load environment variables from local .env files
const envLocations = [
  path.resolve(process.cwd(), '.env'),
  path.resolve(process.cwd(), 'backend', '.env'),
  path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([a-zA-Z]:)/, '$1')), '../.env')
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

import { handleCors } from './middleware/cors.js';
import { applySecurityHeaders } from './middleware/securityHeaders.js';
import { checkRateLimit } from './middleware/rateLimiter.js';
import { createRequestId, emitStructuredLog } from './utils/logger.js';
import { verifyDurablePersistence, getPersistenceMode } from './db/cloudStore.js';
import {
  db,
  ensureDbReady,
  persistScriptState,
  persistNotificationsState,
  getUserSettings,
  updateUserSettings,
  getNotificationsForUser
} from './models/db.js';
import * as authService from './auth/authService.js';
import * as scriptService from './services/scriptService.js';
import * as screenplayService from './services/screenplayService.js';
import * as collaborationService from './services/collaborationService.js';
import * as intelligenceService from './services/intelligenceService.js';
import * as productionService from './services/productionService.js';
import * as storyboardService from './services/storyboardService.js';
import * as pdfImportService from './services/pdfImportService.js';
import * as exportService from './services/exportService.js';
import * as planningService from './services/planningService.js';
import * as proposalService from './services/proposalService.js';

const PORT = process.env.PORT || 8000;

function sendJson(res, statusCode, data) {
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

function readBody(req, maxBytes = MAX_JSON_BODY_BYTES) {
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

function readBinaryBody(req, maxBytes = pdfImportService.MAX_PDF_BYTES + 2 * 1024 * 1024) {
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

async function getAuthUser(req, allowFallback = true) {
  if (req.headers['authorization']) {
    return await authService.verifyAuthToken(req.headers['authorization'], false);
  }
  if (allowFallback && process.env.NODE_ENV === 'test' && !process.env.STRICT_AUTH) {
    return db.currentUser;
  }
  return null;
}

function sendError(res, err, fallbackStatus = 400) {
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

export const server = http.createServer(async (req, res) => {
  const requestId = createRequestId(req);
  res.__reqStartMs = performance.now();
  res.__reqAcceptEncoding = req.headers['accept-encoding'] || '';
  res.setHeader('X-Request-Id', requestId);

  // 1. CORS
  if (handleCors(req, res)) return;

  const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  const pathname = url.pathname.replace(/^\/api/, '');
  const method = req.method;

  applySecurityHeaders(req, res, pathname);

  // 1b. Route-specific Rate Limiting
  const rl = checkRateLimit(req, pathname);
  if (rl && rl.limit !== undefined) {
    res.setHeader('X-RateLimit-Limit', String(rl.limit));
    res.setHeader('X-RateLimit-Remaining', String(rl.remaining));
    res.setHeader('X-RateLimit-Reset', String(rl.resetAtEpochSec));
    if (!rl.allowed) {
      res.setHeader('Retry-After', String(rl.retryAfterSeconds));
      emitStructuredLog('warn', 'rate_limit_exceeded', { requestId, method, pathname, policy: rl.policy });
      return sendJson(res, 429, {
        error: 'Too many requests. Please wait before retrying.',
        code: 'RATE_LIMIT_EXCEEDED',
        retryAfterSeconds: rl.retryAfterSeconds
      });
    }
  }

  try {
    // Health Check
    if (pathname === '/health' || pathname === '' && method === 'GET') {
      const mode = getPersistenceMode();
      let durableCheck = { ok: mode === 'memory' && process.env.NODE_ENV === 'test', mode };
      if (process.env.NODE_ENV !== 'test' || process.env.ENABLE_CLOUD_DB === 'true') {
        durableCheck = await verifyDurablePersistence().catch(e => ({ ok: false, mode, reason: e?.message || 'Verification failed' }));
      }
      return sendJson(res, 200, {
        status: "ok",
        service: "SCRIPTORA Narrative Engine API",
        version: "1.0.4",
        uptime: process.uptime(),
        persistenceMode: mode,
        durablePersistenceReady: Boolean(durableCheck.ok),
        ...(durableCheck.ok ? {} : { persistenceReason: durableCheck.reason || 'Unconfigured' }),
        commit: process.env.RENDER_GIT_COMMIT || null,
        capabilities: {
          tier1Deterministic: true,
          tier2Ml: false,
          tier3Llm: false
        }
      });
    }

    // Ensure durable cloud state is hydrated before processing API routes
    await ensureDbReady();

    // 1. AUTH
    if (pathname === '/auth/me' && method === 'GET') {
      const user = await getAuthUser(req, true);
      return sendJson(res, 200, { user: user ? authService.getCurrentUser(user) : null });
    }
    if (pathname === '/auth/login' && method === 'POST') {
      const body = await readBody(req);
      try {
        const user = await authService.login(body);
        return sendJson(res, 200, { user });
      } catch (err) {
        return sendError(res, err, 401);
      }
    }
    if (pathname === '/auth/google' && method === 'POST') {
      const body = await readBody(req);
      try {
        const user = await authService.loginWithGoogle(body);
        return sendJson(res, 200, { user });
      } catch (err) {
        return sendError(res, err, 401);
      }
    }
    if (pathname === '/auth/register' && method === 'POST') {
      const body = await readBody(req);
      try {
        const user = await authService.register(body);
        return sendJson(res, 201, { user });
      } catch (err) {
        return sendError(res, err, 400);
      }
    }
    if (pathname === '/auth/otp' && method === 'POST') {
      const body = await readBody(req);
      try {
        const user = await authService.verifyOtp(body);
        return sendJson(res, 200, { user });
      } catch (err) {
        return sendError(res, err, 400);
      }
    }
    if (pathname === '/auth/refresh' && method === 'POST') {
      const body = await readBody(req);
      try {
        const user = await authService.refreshSession(body.refreshToken);
        return sendJson(res, 200, { user });
      } catch (err) {
        return sendError(res, err, 401);
      }
    }
    if (pathname === '/auth/link/complete' && method === 'POST') {
      const body = await readBody(req);
      try {
        const user = await authService.completePendingGoogleLink(body);
        return sendJson(res, 200, { user });
      } catch (err) {
        return sendError(res, err, 400);
      }
    }
    if (pathname === '/auth/connections' && method === 'GET') {
      const currentUser = await getAuthUser(req, true);
      if (!currentUser) {
        return sendJson(res, 401, { error: 'Authentication required' });
      }
      return sendJson(res, 200, {
        connections: authService.getUserConnectedIdentities(currentUser.id),
        user: authService.getCurrentUser(currentUser)
      });
    }
    if (pathname === '/auth/link/google' && method === 'POST') {
      const currentUser = await getAuthUser(req, true);
      if (!currentUser) {
        return sendJson(res, 401, { error: 'Authentication required' });
      }
      const body = await readBody(req);
      try {
        const user = await authService.linkGoogleToUser(currentUser, body);
        return sendJson(res, 200, { user, connections: authService.getUserConnectedIdentities(user.id) });
      } catch (err) {
        return sendError(res, err, 400);
      }
    }
    if (pathname === '/auth/link/phone' && method === 'POST') {
      const currentUser = await getAuthUser(req, true);
      if (!currentUser) {
        return sendJson(res, 401, { error: 'Authentication required' });
      }
      const body = await readBody(req);
      try {
        const user = await authService.linkPhoneToUser(currentUser, body);
        return sendJson(res, 200, { user, connections: authService.getUserConnectedIdentities(user.id) });
      } catch (err) {
        return sendError(res, err, 400);
      }
    }
    if (pathname === '/auth/link/password' && method === 'POST') {
      const currentUser = await getAuthUser(req, true);
      if (!currentUser) {
        return sendJson(res, 401, { error: 'Authentication required' });
      }
      const body = await readBody(req);
      try {
        const user = await authService.linkPasswordToUser(currentUser, body);
        return sendJson(res, 200, { user, connections: authService.getUserConnectedIdentities(user.id) });
      } catch (err) {
        return sendError(res, err, 400);
      }
    }
    if (pathname === '/auth/password' && method === 'POST') {
      const currentUser = await getAuthUser(req, true);
      if (!currentUser) {
        return sendJson(res, 401, { error: 'Authentication required' });
      }
      const body = await readBody(req);
      try {
        const user = await authService.changePassword(currentUser, body);
        return sendJson(res, 200, { user });
      } catch (err) {
        return sendError(res, err, 400);
      }
    }
    if (pathname === '/auth/password-reset/verified' && method === 'POST') {
      const body = await readBody(req);
      try {
        const user = await authService.resetPasswordViaVerifiedIdentity(body);
        return sendJson(res, 200, { user });
      } catch (err) {
        return sendError(res, err, 400);
      }
    }
    if (pathname === '/auth/verify/google' && method === 'POST') {
      const currentUser = await getAuthUser(req, true);
      if (!currentUser) {
        return sendJson(res, 401, { error: 'Authentication required' });
      }
      const body = await readBody(req);
      try {
        const result = await authService.verifyLinkedGoogleIdentity(currentUser, body);
        return sendJson(res, 200, result);
      } catch (err) {
        return sendError(res, err, err.status || 400);
      }
    }
    if (pathname === '/auth/logout' && method === 'POST') {
      const body = await readBody(req);
      const result = await authService.signOut(req.headers['authorization'], body?.refreshToken);
      return sendJson(res, 200, result);
    }
    if (pathname === '/auth/logout-all' && method === 'POST') {
      const currentUser = await getAuthUser(req, true);
      if (!currentUser) {
        return sendJson(res, 401, { error: 'Authentication required' });
      }
      const result = await authService.signOutAll(currentUser);
      return sendJson(res, 200, result);
    }
    if ((pathname === '/auth/delete-account' && method === 'POST') || (pathname === '/auth/account' && method === 'DELETE')) {
      const currentUser = await getAuthUser(req, true);
      if (!currentUser) {
        return sendJson(res, 401, { error: 'Authentication required to delete account.' });
      }
      const body = await readBody(req);
      try {
        const result = await authService.deleteAccount(
          body.confirmation || body.confirmPhrase,
          currentUser,
          req.headers['authorization']
        );
        return sendJson(res, 200, result);
      } catch (err) {
        return sendError(res, err, err.status || 400);
      }
    }

    // 2. SCRIPTS & PDF IMPORT
    if (pathname === '/scripts/import-pdf/parse' && method === 'POST') {
      const user = await getAuthUser(req, false) || (process.env.NODE_ENV === 'test' && !process.env.STRICT_AUTH && { id: 'test-user', uid: 'test-user', name: 'Test User', email: 'test@scriptora.studio' });
      if (!user) {
        return sendJson(res, 401, { error: 'Authentication required to import a screenplay PDF' });
      }
      try {
        const contentType = String(req.headers['content-type'] || '').toLowerCase();
        const rawFilename = url.searchParams.get('filename') || 'screenplay.pdf';
        const includeTitlePage = url.searchParams.get('includeTitlePage') !== 'false';
        const enableOcr = url.searchParams.get('enableOcr') !== 'false';

        let buffer;
        let filename = decodeURIComponent(rawFilename);
        let optTitlePage = includeTitlePage;
        let optOcr = enableOcr;

        if (contentType.includes('application/json')) {
          const jsonRaw = await readBinaryBody(req, Math.ceil(pdfImportService.MAX_PDF_BYTES * 1.45));
          let parsed = {};
          try {
            parsed = JSON.parse(jsonRaw.toString('utf8') || '{}');
          } catch {
            return sendJson(res, 400, { error: 'Invalid JSON payload for PDF import.' });
          }
          if (parsed.filename) filename = String(parsed.filename);
          if (parsed.includeTitlePage !== undefined) optTitlePage = parsed.includeTitlePage !== false;
          if (parsed.enableOcr !== undefined) optOcr = parsed.enableOcr !== false;
          const b64 = String(parsed.base64Pdf || '').replace(/^data:application\/pdf;base64,/i, '');
          buffer = b64 ? Buffer.from(b64, 'base64') : Buffer.alloc(0);
        } else {
          buffer = await readBinaryBody(req);
        }

        const preview = await pdfImportService.parsePdfForImportPreview({
          buffer,
          filename,
          userId: user.id,
          includeTitlePage: optTitlePage,
          enableOcr: optOcr
        });
        return sendJson(res, 200, preview);
      } catch (err) {
        return sendError(res, err, err.status || 400);
      }
    }

    if (pathname === '/scripts/import-pdf/confirm' && method === 'POST') {
      const user = await getAuthUser(req, false) || (process.env.NODE_ENV === 'test' && !process.env.STRICT_AUTH && { id: 'test-user', uid: 'test-user', name: 'Test User', email: 'test@scriptora.studio' });
      if (!user) {
        return sendJson(res, 401, { error: 'Authentication required to create imported screenplay' });
      }
      const body = await readBody(req);
      try {
        const result = await pdfImportService.confirmPdfImportSession({
          previewToken: body.previewToken,
          user,
          title: body.title,
          format: body.format,
          genre: body.genre,
          draft: body.draft,
          titlePage: body.titlePage,
          scenes: body.scenes
        });
        return sendJson(res, 201, result);
      } catch (err) {
        return sendError(res, err, err.status || 400);
      }
    }

    if (pathname === '/scripts/import-pdf/cancel' && method === 'POST') {
      const user = await getAuthUser(req, false) || (process.env.NODE_ENV === 'test' && !process.env.STRICT_AUTH && { id: 'test-user', uid: 'test-user', name: 'Test User', email: 'test@scriptora.studio' });
      if (!user) {
        return sendJson(res, 401, { error: 'Authentication required' });
      }
      const body = await readBody(req);
      const result = pdfImportService.cancelPdfImportSession(body.previewToken, user.id);
      return sendJson(res, 200, result);
    }

    if (pathname === '/scripts/recycle-bin' && method === 'GET') {
      const user = await getAuthUser(req, false) || (process.env.NODE_ENV === 'test' && !process.env.STRICT_AUTH && { id: 'test-user', uid: 'test-user', email: 'test@scriptora.studio' });
      if (!user) {
        return sendJson(res, 401, { error: 'Authentication required to view Workspace Recycle Bin' });
      }
      return sendJson(res, 200, { items: scriptService.getScriptRecycleBinForUser(user) });
    }

    if (pathname === '/scripts/recycle-bin/restore-all' && method === 'POST') {
      const user = await getAuthUser(req, false) || (process.env.NODE_ENV === 'test' && !process.env.STRICT_AUTH && { id: 'test-user', uid: 'test-user', email: 'test@scriptora.studio' });
      if (!user) {
        return sendJson(res, 401, { error: 'Authentication required to restore Workspace Recycle Bin' });
      }
      const result = scriptService.restoreAllScriptsForUser(user);
      return sendJson(res, 200, { success: true, ...result });
    }

    if (pathname === '/scripts/recycle-bin/bulk-delete' && method === 'POST') {
      const user = await getAuthUser(req, true);
      if (!user) return sendJson(res, 401, { error: 'Authentication required' });
      const body = await readBody(req);
      const scriptIds = Array.isArray(body?.scriptIds) ? body.scriptIds : [];
      for (const sid of scriptIds) {
        const access = authService.checkScriptAccess(user, sid, 'Owner');
        if (!access.allowed && access.status !== 404) {
          return sendJson(res, access.status, { error: access.error });
        }
      }
      const result = scriptService.bulkDeleteScriptsForUser(user, scriptIds);
      return sendJson(res, 200, { success: true, ...result });
    }

    if (pathname === '/scripts/recycle-bin/empty' && method === 'POST') {
      const user = await getAuthUser(req, false) || (process.env.NODE_ENV === 'test' && !process.env.STRICT_AUTH && { id: 'test-user', uid: 'test-user', email: 'test@scriptora.studio' });
      if (!user) {
        return sendJson(res, 401, { error: 'Authentication required to empty Workspace Recycle Bin' });
      }
      const result = scriptService.emptyScriptRecycleBinForUser(user);
      return sendJson(res, 200, { success: true, ...result });
    }

    const scriptRbItemMatch = pathname.match(/^\/scripts\/recycle-bin\/([a-zA-Z0-9_-]+)$/);
    if (scriptRbItemMatch && method === 'DELETE') {
      const id = scriptRbItemMatch[1];
      const user = await getAuthUser(req, true);
      const access = authService.checkScriptAccess(user, id, 'Owner');
      if (!access.allowed) {
        return sendJson(res, access.status, { error: access.error });
      }
      const deleted = scriptService.permanentlyDeleteScript(id);
      if (!deleted) return sendJson(res, 404, { error: 'Recycled script not found' });
      return sendJson(res, 200, { success: true, permanentlyDeletedId: id });
    }

    const scriptRbRestoreMatch = pathname.match(/^\/scripts\/([a-zA-Z0-9_-]+)\/recycle-bin\/restore$/);
    if (scriptRbRestoreMatch && method === 'POST') {
      const id = scriptRbRestoreMatch[1];
      const user = await getAuthUser(req, true);
      const access = authService.checkScriptAccess(user, id, 'Owner');
      if (!access.allowed) {
        return sendJson(res, access.status, { error: access.error });
      }
      const result = scriptService.restoreScriptEcosystem(id, user, { restoreChildren: true });
      if (!result?.script) return sendJson(res, 404, { error: 'Recycled script not found' });
      return sendJson(res, 200, { success: true, script: result.script, restoredCounts: result.restoredCounts });
    }

    if (pathname === '/scripts' && method === 'GET') {
      const user = await getAuthUser(req, false);
      if (!user) {
        if (process.env.NODE_ENV === 'test' && !process.env.STRICT_AUTH) {
          const testUser = { id: 'test-user', uid: 'test-user', email: 'test@scriptora.studio' };
          return sendJson(res, 200, { scripts: scriptService.getScriptsForUser(testUser) });
        }
        return sendJson(res, 401, { error: 'Authentication required to access screenplays' });
      }
      const userScripts = scriptService.getScriptsForUser(user);
      return sendJson(res, 200, { scripts: userScripts });
    }
    if (pathname === '/scripts' && method === 'POST') {
      const user = await getAuthUser(req, false) || (process.env.NODE_ENV === 'test' && !process.env.STRICT_AUTH && { id: 'test-user', uid: 'test-user', name: 'Test User', email: 'test@scriptora.studio' });
      if (!user) {
        return sendJson(res, 401, { error: 'Authentication required to create a screenplay' });
      }
      const body = await readBody(req);
      try {
        const newScript = scriptService.createScript(body, user);
        await persistScriptState(newScript.id, { throwOnError: true });
        return sendJson(res, 201, { script: newScript });
      } catch (err) {
        return sendJson(res, 400, { error: err.message });
      }
    }

    const scriptMatch = pathname.match(/^\/scripts\/([a-zA-Z0-9_-]+)$/);
    if (scriptMatch) {
      const id = scriptMatch[1];
      if (method === 'GET') {
        const user = await getAuthUser(req, true);
        const access = authService.checkScriptAccess(user, id, 'Viewer');
        if (!access.allowed) {
          return sendJson(res, access.status, { error: access.error });
        }
        const script = scriptService.getScript(id);
        if (!script) return sendJson(res, 404, { error: "Script not found" });
        return sendJson(res, 200, { script });
      }
      if (method === 'PUT') {
        const user = await getAuthUser(req, true);
        const access = authService.checkScriptAccess(user, id, 'Editor');
        if (!access.allowed) {
          return sendJson(res, access.status, { error: access.error });
        }
        const body = await readBody(req);
        const updated = scriptService.updateScript(id, body);
        if (updated) await persistScriptState(id, { throwOnError: true });
        return sendJson(res, 200, { script: updated });
      }
      if (method === 'DELETE') {
        const user = await getAuthUser(req, true);
        const access = authService.checkScriptAccess(user, id, 'Owner');
        if (!access.allowed) {
          return sendJson(res, access.status, { error: access.error });
        }
        const permanent = url.searchParams.get('permanent') === 'true';
        const ok = scriptService.deleteScript(id, { permanent, user });
        if (!ok) return sendJson(res, 404, { error: 'Script not found' });
        if (!permanent) await persistScriptState(id, { throwOnError: true });
        return sendJson(res, 200, {
          success: true,
          softDeleted: !permanent,
          permanentlyDeleted: permanent
        });
      }
    }

    const currentDraftMatch = pathname.match(/^\/scripts\/([a-zA-Z0-9_-]+)\/current-draft$/);
    if (currentDraftMatch && method === 'POST') {
      const user = await getAuthUser(req, true);
      const access = authService.checkScriptAccess(user, currentDraftMatch[1], 'Editor');
      if (!access.allowed) {
        return sendJson(res, access.status, { error: access.error });
      }
      const script = scriptService.setCurrentDraft(currentDraftMatch[1], user);
      if (!script) return sendJson(res, 404, { error: "Script not found" });
      return sendJson(res, 200, { script });
    }

    const dupMatch = pathname.match(/^\/scripts\/([a-zA-Z0-9_-]+)\/duplicate$/);
    if (dupMatch && method === 'POST') {
      const user = await getAuthUser(req, true);
      const access = authService.checkScriptAccess(user, dupMatch[1], 'Editor');
      if (!access.allowed) {
        return sendJson(res, access.status, { error: access.error });
      }
      const dup = scriptService.duplicateScript(dupMatch[1], user);
      return sendJson(res, 201, { script: dup });
    }

    const archMatch = pathname.match(/^\/scripts\/([a-zA-Z0-9_-]+)\/archive$/);
    if (archMatch && (method === 'PUT' || method === 'POST')) {
      const user = await getAuthUser(req, true);
      const access = authService.checkScriptAccess(user, archMatch[1], 'Owner');
      if (!access.allowed) {
        return sendJson(res, access.status, { error: access.error });
      }
      const arch = scriptService.archiveScript(archMatch[1]);
      return sendJson(res, 200, { script: arch });
    }

    const restMatch = pathname.match(/^\/scripts\/([a-zA-Z0-9_-]+)\/restore$/);
    if (restMatch && (method === 'PUT' || method === 'POST')) {
      const user = await getAuthUser(req, true);
      const access = authService.checkScriptAccess(user, restMatch[1], 'Owner');
      if (!access.allowed) {
        return sendJson(res, access.status, { error: access.error });
      }
      const rest = scriptService.restoreScript(restMatch[1]);
      return sendJson(res, 200, { script: rest });
    }

    // 3. SCREENPLAY
    const screenplayMatch = pathname.match(/^\/screenplay\/([a-zA-Z0-9_-]+)$/);
    if (screenplayMatch) {
      const id = screenplayMatch[1];
      if (method === 'GET') {
        const user = await getAuthUser(req, true);
        const access = authService.checkScriptAccess(user, id, 'Viewer');
        if (!access.allowed) {
          return sendJson(res, access.status, { error: access.error });
        }
        return sendJson(res, 200, { screenplay: screenplayService.getScreenplay(id) });
      }
      if (method === 'PUT' || method === 'POST') {
        const user = await getAuthUser(req, true);
        const ownerAccess = authService.checkScriptAccess(user, id, 'Owner');
        if (!ownerAccess.allowed) {
          const editorAccess = authService.checkScriptAccess(user, id, 'Editor');
          if (editorAccess.allowed) {
            return sendJson(res, 403, {
              error: 'Editors must save changes as a proposal draft rather than overwriting the official screenplay.',
              code: 'EDITOR_PROPOSAL_REQUIRED'
            });
          }
          return sendJson(res, ownerAccess.status, { error: ownerAccess.error });
        }
        const body = await readBody(req);
        try {
          const e2eeEnabled = Boolean(db.e2ee?.[id]?.enabled);
          const encPayload = body?.encryptedPayload || body?.screenplay?.encryptedPayload || null;
          let saveBody = body;
          if (e2eeEnabled) {
            if (!encPayload || typeof encPayload !== 'object' || typeof encPayload.ciphertext !== 'string' || !encPayload.ciphertext.trim() || typeof encPayload.iv !== 'string' || !encPayload.iv.trim()) {
              return sendJson(res, 400, { error: 'Valid encrypted payload (ciphertext and iv) is required when E2EE is enabled for this screenplay.' });
            }
            const spObj = body?.screenplay ? { ...body.screenplay } : { ...body };
            delete spObj.scenes;
            delete spObj.content;
            spObj.encrypted = true;
            spObj.encryptedPayload = encPayload;
            saveBody = body?.screenplay ? { ...body, screenplay: spObj } : spObj;
          }
          const updated = screenplayService.saveScreenplay(id, saveBody);
          await proposalService.recordOwnerOfficialRevision(id, user, updated, {
            encryptedPayload: encPayload,
            explicitRevision: Boolean(body?.explicitRevision),
            changeSummary: body?.changeSummary || null
          });
          return sendJson(res, 200, { success: true, screenplay: updated });
        } catch (err) {
          if (err?.status === 409) {
            return sendJson(res, 409, {
              error: err.message,
              conflictReason: err.conflictReason || 'STALE_REVISION',
              serverRevision: err.serverRevision,
              serverUpdatedAt: err.serverUpdatedAt,
              serverScreenplay: err.serverScreenplay
            });
          }
          throw err;
        }
      }
    }

    const screenplayLintMatch = pathname.match(/^\/screenplay\/([a-zA-Z0-9_-]+)\/lint$/);
    if (screenplayLintMatch && method === 'POST') {
      const id = screenplayLintMatch[1];
      const user = await getAuthUser(req, true);
      const access = authService.checkScriptAccess(user, id, 'Viewer');
      if (!access.allowed) {
        return sendJson(res, access.status, { error: access.error });
      }
      const body = await readBody(req);
      if (body.content !== undefined && typeof body.content !== 'string') {
        return sendJson(res, 400, { error: 'content must be a string when provided.' });
      }
      if (typeof body.content === 'string' && body.content.length > 2 * 1024 * 1024) {
        return sendJson(res, 413, { error: 'Screenplay payload exceeds 2 MB deterministic lint limit.' });
      }
      const lintReport = intelligenceService.lintScreenplayById(id, {
        format: body.format || 'auto',
        content: body.content !== undefined ? body.content : null
      });
      return sendJson(res, 200, lintReport);
    }

    // 4. VERSIONS
    const versionsMatch = pathname.match(/^\/versions\/([a-zA-Z0-9_-]+)$/);
    if (versionsMatch) {
      const id = versionsMatch[1];
      const user = await getAuthUser(req, true);
      const access = authService.checkScriptAccess(user, id, method === 'GET' ? 'Viewer' : 'Editor');
      if (!access.allowed) {
        return sendJson(res, access.status, { error: access.error });
      }
      if (method === 'GET') {
        return sendJson(res, 200, { versions: db.versions[id] || [] });
      }
      if (method === 'POST') {
        const body = await readBody(req);
        if (!db.versions[id]) db.versions[id] = [];
        const newV = {
          id: `v-${Date.now()}`,
          name: body.name || `Draft ${db.versions[id].length + 1}.0`,
          tag: "Milestone Snapshot",
          timestamp: "Just now",
          author: user?.initials || (user?.name || "SW").slice(0, 2).toUpperCase(),
          stats: `${body.pageCount || 0} pages · ${body.wordCount || 0} words`,
          notes: body.notes || "Point-in-time snapshot.",
          isCurrent: true
        };
        db.versions[id].forEach(v => v.isCurrent = false);
        db.versions[id].unshift(newV);
        persistScriptState(id);
        return sendJson(res, 201, { version: newV });
      }
    }

    // 5. COLLABORATORS & ROLE MANAGEMENT
    if (pathname === '/collaborators' && method === 'GET') {
      const user = await getAuthUser(req, true);
      if (!user) return sendJson(res, 401, { error: 'Authentication required' });
      const userScripts = scriptService.getScriptsForUser(user);
      const collaborators = userScripts.flatMap(s => collaborationService.getCollaborators(s.id));
      return sendJson(res, 200, { collaborators });
    }

    // Collaborator permissions for current user
    const collabPermMatch = pathname.match(/^\/collaborators\/([a-zA-Z0-9_-]+)\/permissions$/);
    if (collabPermMatch && method === 'GET') {
      const user = await getAuthUser(req, true);
      if (!user) return sendJson(res, 401, { error: 'Authentication required' });
      const access = authService.checkScriptAccess(user, collabPermMatch[1], 'Viewer');
      if (!access.allowed) {
        return sendJson(res, access.status, { error: access.error });
      }
      const data = collaborationService.getUserPermissions(collabPermMatch[1], user);
      return sendJson(res, 200, data);
    }

    // Security Activity Audit Log
    const collabSecLogMatch = pathname.match(/^\/collaborators\/([a-zA-Z0-9_-]+)\/security-activity$/);
    if (collabSecLogMatch && method === 'GET') {
      const user = await getAuthUser(req, true);
      const access = authService.checkScriptAccess(user, collabSecLogMatch[1], 'Viewer');
      if (!access.allowed) {
        return sendJson(res, access.status, { error: access.error });
      }
      const activity = collaborationService.getSecurityActivity(collabSecLogMatch[1]);
      return sendJson(res, 200, { activity });
    }

    // Pending Invitations
    const collabInvitesMatch = pathname.match(/^\/collaborators\/([a-zA-Z0-9_-]+)\/invitations$/);
    if (collabInvitesMatch && method === 'GET') {
      const user = await getAuthUser(req, true);
      const access = authService.checkScriptAccess(user, collabInvitesMatch[1], 'Viewer');
      if (!access.allowed) {
        return sendJson(res, access.status, { error: access.error });
      }
      const invitations = collaborationService.getInvitations(collabInvitesMatch[1]);
      return sendJson(res, 200, { invitations });
    }

    const revokeInviteMatch = pathname.match(/^\/collaborators\/([a-zA-Z0-9_-]+)\/invitations\/([a-zA-Z0-9_-]+)$/);
    if (revokeInviteMatch && method === 'DELETE') {
      const [, scriptId, inviteId] = revokeInviteMatch;
      const user = await getAuthUser(req, true);
      const access = authService.checkScriptAccess(user, scriptId, 'Owner');
      if (!access.allowed) {
        return sendJson(res, access.status, { error: access.error });
      }
      try {
        collaborationService.revokeInvitation(scriptId, inviteId, user);
        return sendJson(res, 200, { success: true });
      } catch (err) {
        return sendError(res, err, 400);
      }
    }

    // Pending Join Requests
    const collabReqsMatch = pathname.match(/^\/collaborators\/([a-zA-Z0-9_-]+)\/requests$/);
    if (collabReqsMatch && method === 'GET') {
      const user = await getAuthUser(req, true);
      const access = authService.checkScriptAccess(user, collabReqsMatch[1], 'Owner');
      if (!access.allowed) {
        return sendJson(res, access.status, { error: access.error });
      }
      const requests = collaborationService.getAccessRequests(collabReqsMatch[1]);
      return sendJson(res, 200, { requests });
    }

    const approveReqMatch = pathname.match(/^\/collaborators\/([a-zA-Z0-9_-]+)\/requests\/([a-zA-Z0-9_-]+)\/approve$/);
    if (approveReqMatch && method === 'POST') {
      const [, scriptId, requestId] = approveReqMatch;
      const user = await getAuthUser(req, true);
      const access = authService.checkScriptAccess(user, scriptId, 'Owner');
      if (!access.allowed) {
        return sendJson(res, access.status, { error: access.error });
      }
      const body = await readBody(req);
      try {
        const result = collaborationService.approveAccessRequest(scriptId, requestId, body.role, user);
        return sendJson(res, 200, result);
      } catch (err) {
        return sendError(res, err, 400);
      }
    }

    const rejectReqMatch = pathname.match(/^\/collaborators\/([a-zA-Z0-9_-]+)\/requests\/([a-zA-Z0-9_-]+)\/reject$/);
    if (rejectReqMatch && method === 'POST') {
      const [, scriptId, requestId] = rejectReqMatch;
      const user = await getAuthUser(req, true);
      const access = authService.checkScriptAccess(user, scriptId, 'Owner');
      if (!access.allowed) {
        return sendJson(res, access.status, { error: access.error });
      }
      try {
        const result = collaborationService.rejectAccessRequest(scriptId, requestId, user);
        return sendJson(res, 200, result);
      } catch (err) {
        return sendError(res, err, 400);
      }
    }

    // End-to-End Encryption (E2EE) settings & key rotation
    const e2eeMatch = pathname.match(/^\/collaborators\/([a-zA-Z0-9_-]+)\/e2ee$/);
    if (e2eeMatch && method === 'GET') {
      const user = await getAuthUser(req, true);
      const access = authService.checkScriptAccess(user, e2eeMatch[1], 'Viewer');
      if (!access.allowed) {
        return sendJson(res, access.status, { error: access.error });
      }
      const settings = collaborationService.getE2EESettings(e2eeMatch[1], user);
      return sendJson(res, 200, { e2ee: settings });
    }

    const e2eeKeysMatch = pathname.match(/^\/collaborators\/([a-zA-Z0-9_-]+)\/e2ee\/keys$/);
    if (e2eeKeysMatch && method === 'POST') {
      const user = await getAuthUser(req, true);
      const access = authService.checkScriptAccess(user, e2eeKeysMatch[1], 'Owner');
      if (!access.allowed) {
        return sendJson(res, access.status, { error: access.error });
      }
      const body = await readBody(req);
      try {
        const result = collaborationService.updateE2EEWrappedKeys(e2eeKeysMatch[1], body, user);
        return sendJson(res, 200, { success: true, e2ee: result });
      } catch (err) {
        return sendError(res, err, 400);
      }
    }

    const e2eeEnableMatch = pathname.match(/^\/collaborators\/([a-zA-Z0-9_-]+)\/e2ee\/enable$/);
    if (e2eeEnableMatch && method === 'POST') {
      const user = await getAuthUser(req, true);
      const access = authService.checkScriptAccess(user, e2eeEnableMatch[1], 'Owner');
      if (!access.allowed) {
        return sendJson(res, access.status, { error: access.error });
      }
      const body = await readBody(req);
      try {
        const result = collaborationService.enableE2EE(e2eeEnableMatch[1], body, user);
        return sendJson(res, 200, { success: true, e2ee: result });
      } catch (err) {
        return sendError(res, err, 400);
      }
    }

    const e2eeRotateMatch = pathname.match(/^\/collaborators\/([a-zA-Z0-9_-]+)\/e2ee\/rotate$/);
    if (e2eeRotateMatch && method === 'POST') {
      const user = await getAuthUser(req, true);
      const access = authService.checkScriptAccess(user, e2eeRotateMatch[1], 'Owner');
      if (!access.allowed) {
        return sendJson(res, access.status, { error: access.error });
      }
      const body = await readBody(req);
      try {
        const result = collaborationService.rotateE2EEKey(e2eeRotateMatch[1], body, user);
        return sendJson(res, 200, { success: true, e2ee: result });
      } catch (err) {
        return sendError(res, err, 400);
      }
    }

    const e2eeDisableMatch = pathname.match(/^\/collaborators\/([a-zA-Z0-9_-]+)\/e2ee\/disable$/);
    if (e2eeDisableMatch && method === 'POST') {
      const user = await getAuthUser(req, true);
      const access = authService.checkScriptAccess(user, e2eeDisableMatch[1], 'Owner');
      if (!access.allowed) {
        return sendJson(res, access.status, { error: access.error });
      }
      try {
        const result = collaborationService.disableE2EE(e2eeDisableMatch[1], user);
        return sendJson(res, 200, { success: true, e2ee: result });
      } catch (err) {
        return sendError(res, err, 400);
      }
    }

    const collabMatch = pathname.match(/^\/collaborators\/([a-zA-Z0-9_-]+)$/);
    if (collabMatch && method === 'GET') {
      const user = await getAuthUser(req, true);
      const access = authService.checkScriptAccess(user, collabMatch[1], 'Viewer');
      if (!access.allowed) {
        return sendJson(res, access.status, { error: access.error });
      }
      return sendJson(res, 200, { collaborators: collaborationService.getCollaborators(collabMatch[1]) });
    }

    const inviteMatch = pathname.match(/^\/collaborators\/([a-zA-Z0-9_-]+)\/invite$/);
    if (inviteMatch && method === 'POST') {
      const scriptId = inviteMatch[1];
      const user = await getAuthUser(req, true);
      const access = authService.checkScriptAccess(user, scriptId, 'Owner');
      if (!access.allowed) {
        return sendJson(res, access.status, { error: access.error });
      }
      try {
        const body = await readBody(req);
        const newCollab = collaborationService.inviteCollaborator(scriptId, body, user);
        return sendJson(res, 201, { collaborator: newCollab });
      } catch (err) {
        return sendJson(res, 400, { error: err.message });
      }
    }

    const collabInvsMatch = pathname.match(/^\/collaborators\/([a-zA-Z0-9_-]+)\/invitations$/);
    if (collabInvsMatch && method === 'GET') {
      const user = await getAuthUser(req, true);
      const access = authService.checkScriptAccess(user, collabInvsMatch[1], 'Viewer');
      if (!access.allowed) {
        return sendJson(res, access.status, { error: access.error });
      }
      const invitations = collaborationService.getInvitations(collabInvsMatch[1]);
      return sendJson(res, 200, { invitations });
    }

    const collabInvResendMatch = pathname.match(/^\/collaborators\/([a-zA-Z0-9_-]+)\/invitations\/([a-zA-Z0-9_-]+)\/resend$/);
    if (collabInvResendMatch && method === 'POST') {
      const [, scriptId, inviteId] = collabInvResendMatch;
      const user = await getAuthUser(req, true);
      const access = authService.checkScriptAccess(user, scriptId, 'Owner');
      if (!access.allowed) {
        return sendJson(res, access.status, { error: access.error });
      }
      try {
        const result = collaborationService.resendInvitation(scriptId, inviteId, user);
        return sendJson(res, 200, { invitation: result });
      } catch (err) {
        return sendError(res, err, 400);
      }
    }

    const collabInvRevokeMatch = pathname.match(/^\/collaborators\/([a-zA-Z0-9_-]+)\/invitations\/([a-zA-Z0-9_-]+)$/);
    if (collabInvRevokeMatch && method === 'DELETE') {
      const [, scriptId, inviteId] = collabInvRevokeMatch;
      const user = await getAuthUser(req, true);
      const access = authService.checkScriptAccess(user, scriptId, 'Owner');
      if (!access.allowed) {
        return sendJson(res, access.status, { error: access.error });
      }
      try {
        const result = collaborationService.revokeInvitation(scriptId, inviteId, user);
        return sendJson(res, 200, { success: result });
      } catch (err) {
        return sendError(res, err, 400);
      }
    }

    const invAcceptMatch = pathname.match(/^\/collaborators\/invitations\/([a-zA-Z0-9_-]+)\/accept$/);
    if (invAcceptMatch && method === 'POST') {
      try {
        const user = await getAuthUser(req, true);
        if (!user) return sendJson(res, 401, { error: 'Authentication required' });
        const result = collaborationService.acceptInvitation(invAcceptMatch[1], user);
        return sendJson(res, 200, result);
      } catch (err) {
        return sendError(res, err, 400);
      }
    }

    const invTokenMatch = pathname.match(/^\/collaborators\/invitations\/([a-zA-Z0-9_-]+)$/);
    if (invTokenMatch && method === 'GET') {
      const inv = collaborationService.getInvitationByToken(invTokenMatch[1]);
      if (!inv) return sendJson(res, 404, { error: 'Invitation not found or revoked' });
      return sendJson(res, 200, { invitation: inv });
    }
    if (invTokenMatch && method === 'POST') {
      try {
        const user = await getAuthUser(req, true);
        if (!user) return sendJson(res, 401, { error: 'Authentication required' });
        const result = collaborationService.acceptInvitation(invTokenMatch[1], user);
        return sendJson(res, 200, result);
      } catch (err) {
        return sendError(res, err, 400);
      }
    }

    const collabMemberMatch = pathname.match(/^\/collaborators\/([a-zA-Z0-9_-]+)\/([a-zA-Z0-9_.@-]+)$/);
    if (collabMemberMatch) {
      const [, scriptId, memberId] = collabMemberMatch;
      const user = await getAuthUser(req, true);
      const access = authService.checkScriptAccess(user, scriptId, 'Owner');
      if (!access.allowed) {
        return sendJson(res, access.status, { error: access.error });
      }
      if (method === 'DELETE') {
        try {
          const result = collaborationService.removeCollaborator(scriptId, memberId, user);
          return sendJson(res, 200, result);
        } catch (err) {
          return sendJson(res, 400, { error: err.message });
        }
      }
      if (method === 'PUT') {
        try {
          const body = await readBody(req);
          const updated = collaborationService.updateRole(scriptId, memberId, body.role, user);
          return sendJson(res, 200, { collaborator: updated });
        } catch (err) {
          return sendJson(res, 400, { error: err.message });
        }
      }
    }

    // 6. JOIN CODES & ACCESS REQUESTS
    const genCodeMatch = pathname.match(/^\/join-code\/generate\/([a-zA-Z0-9_-]+)$/);
    if (genCodeMatch && method === 'POST') {
      const user = await getAuthUser(req, true);
      const access = authService.checkScriptAccess(user, genCodeMatch[1], 'Owner');
      if (!access.allowed) {
        return sendJson(res, access.status, { error: access.error });
      }
      try {
        const code = collaborationService.generateJoinCode(genCodeMatch[1], user);
        return sendJson(res, 200, { joinCode: code });
      } catch (err) {
        return sendError(res, err, 400);
      }
    }

    const revokeCodeMatch = pathname.match(/^\/join-code\/revoke\/([a-zA-Z0-9_-]+)$/);
    if (revokeCodeMatch && method === 'POST') {
      const user = await getAuthUser(req, true);
      const access = authService.checkScriptAccess(user, revokeCodeMatch[1], 'Owner');
      if (!access.allowed) {
        return sendJson(res, access.status, { error: access.error });
      }
      try {
        const result = collaborationService.revokeJoinCode(revokeCodeMatch[1], user);
        return sendJson(res, 200, result);
      } catch (err) {
        return sendError(res, err, 400);
      }
    }

    const codeConfigMatch = pathname.match(/^\/join-code\/config\/([a-zA-Z0-9_-]+)$/);
    if (codeConfigMatch && method === 'GET') {
      const user = await getAuthUser(req, true);
      const access = authService.checkScriptAccess(user, codeConfigMatch[1], 'Viewer');
      if (!access.allowed) {
        return sendJson(res, access.status, { error: access.error });
      }
      const config = collaborationService.getJoinCodeConfig(codeConfigMatch[1]);
      return sendJson(res, 200, { config });
    }

    if (pathname === '/join-code/validate' && method === 'POST') {
      const user = await getAuthUser(req, true);
      if (!user) return sendJson(res, 401, { error: 'Authentication required' });
      const body = await readBody(req);
      const resData = collaborationService.validateJoinCode(body.code);
      return sendJson(res, resData.valid ? 200 : 400, resData);
    }

    if (pathname === '/join-code/request-access' && method === 'POST') {
      const user = await getAuthUser(req, true);
      if (!user) return sendJson(res, 401, { error: 'Authentication required' });
      const body = await readBody(req);
      try {
        const resData = collaborationService.requestJoinAccess(body.code, body, user);
        return sendJson(res, 200, resData);
      } catch (err) {
        return sendError(res, err, 400);
      }
    }

    if (pathname === '/join-code/redeem' && method === 'POST') {
      const user = await getAuthUser(req, true);
      if (!user) return sendJson(res, 401, { error: 'Authentication required' });
      const body = await readBody(req);
      const resData = collaborationService.redeemJoinCode(body.code, user);
      return sendJson(res, resData.success ? 200 : 400, resData);
    }

    // Public key exchange for E2EE
    if (pathname === '/e2ee/public-key' && method === 'POST') {
      const user = await getAuthUser(req, true);
      if (!user) return sendJson(res, 401, { error: 'Authentication required' });
      const body = await readBody(req);
      try {
        const result = collaborationService.registerUserPublicKey(user, body);
        return sendJson(res, 200, result);
      } catch (err) {
        return sendError(res, err, 400);
      }
    }

    const userKeyMatch = pathname.match(/^\/e2ee\/public-key\/([a-zA-Z0-9@._+-]+)$/);
    if (userKeyMatch && method === 'GET') {
      const user = await getAuthUser(req, true);
      if (!user) return sendJson(res, 401, { error: 'Authentication required' });
      const keyRecord = collaborationService.getUserPublicKey(decodeURIComponent(userKeyMatch[1]));
      return sendJson(res, 200, { keyRecord });
    }

    // 7. NOTIFICATIONS (Strictly per-user isolated + personal Recycle Bin)
    if (pathname === '/notifications' && method === 'GET') {
      const user = await getAuthUser(req, true);
      if (!user) return sendJson(res, 401, { error: 'Authentication required' });
      const all = getNotificationsForUser(user);
      const active = all.filter(n => !n.deletedAt);
      const trashed = all.filter(n => Boolean(n.deletedAt));
      return sendJson(res, 200, {
        notifications: active,
        unreadCount: active.filter(n => !n.read).length,
        trashCount: trashed.length
      });
    }

    if (pathname === '/notifications/trash' && method === 'GET') {
      const user = await getAuthUser(req, true);
      if (!user) return sendJson(res, 401, { error: 'Authentication required' });
      const all = getNotificationsForUser(user);
      const trashed = all
        .filter(n => Boolean(n.deletedAt))
        .sort((a, b) => String(b.deletedAt || '').localeCompare(String(a.deletedAt || '')));
      return sendJson(res, 200, { notifications: trashed });
    }

    if (pathname === '/notifications/trash' && method === 'POST') {
      const user = await getAuthUser(req, true);
      if (!user) return sendJson(res, 401, { error: 'Authentication required' });
      const body = await readBody(req);
      const ids = Array.isArray(body?.ids) ? body.ids.map(String) : [];
      const list = getNotificationsForUser(user);
      const nowIso = new Date().toISOString();
      let moved = 0;
      for (const n of list) {
        if (ids.includes(String(n.id)) && !n.deletedAt) {
          n.deletedAt = nowIso;
          moved++;
        }
      }
      await persistNotificationsState(user.id, { throwOnError: true });
      const active = list.filter(n => !n.deletedAt);
      return sendJson(res, 200, { success: true, moved, unreadCount: active.filter(n => !n.read).length, trashCount: list.filter(n => Boolean(n.deletedAt)).length });
    }

    if (pathname === '/notifications/trash/restore' && method === 'POST') {
      const user = await getAuthUser(req, true);
      if (!user) return sendJson(res, 401, { error: 'Authentication required' });
      const body = await readBody(req);
      const ids = Array.isArray(body?.ids) ? body.ids.map(String) : [];
      const list = getNotificationsForUser(user);
      let restored = 0;
      for (const n of list) {
        if (ids.includes(String(n.id)) && n.deletedAt) {
          delete n.deletedAt;
          restored++;
        }
      }
      await persistNotificationsState(user.id, { throwOnError: true });
      const active = list.filter(n => !n.deletedAt);
      return sendJson(res, 200, { success: true, restored, unreadCount: active.filter(n => !n.read).length, trashCount: list.filter(n => Boolean(n.deletedAt)).length });
    }

    if (pathname === '/notifications/trash/delete' && method === 'POST') {
      const user = await getAuthUser(req, true);
      if (!user) return sendJson(res, 401, { error: 'Authentication required' });
      const body = await readBody(req);
      const ids = Array.isArray(body?.ids) ? body.ids.map(String) : [];
      const list = getNotificationsForUser(user);
      const before = list.length;
      db.notificationsByUser[user.id] = list.filter(n => !(ids.includes(String(n.id)) && n.deletedAt));
      await persistNotificationsState(user.id, { throwOnError: true });
      return sendJson(res, 200, { success: true, deleted: before - db.notificationsByUser[user.id].length });
    }

    const notifSingleMatch = pathname.match(/^\/notifications\/([a-zA-Z0-9_-]+)$/);
    if (notifSingleMatch && method === 'DELETE') {
      const user = await getAuthUser(req, true);
      if (!user) return sendJson(res, 401, { error: 'Authentication required' });
      const list = getNotificationsForUser(user);
      const notif = list.find(n => String(n.id) === notifSingleMatch[1]);
      if (notif && !notif.deletedAt) {
        notif.deletedAt = new Date().toISOString();
        await persistNotificationsState(user.id, { throwOnError: true });
      }
      const active = list.filter(n => !n.deletedAt);
      return sendJson(res, 200, { success: true, unreadCount: active.filter(n => !n.read).length });
    }

    if (pathname === '/notifications/unread-count' && method === 'GET') {
      const user = await getAuthUser(req, true);
      if (!user) return sendJson(res, 401, { error: 'Authentication required' });
      const active = getNotificationsForUser(user).filter(n => !n.deletedAt);
      return sendJson(res, 200, { count: active.filter(n => !n.read).length });
    }

    const notifReadMatch = pathname.match(/^\/notifications\/([a-zA-Z0-9_-]+)\/read$/);
    if (notifReadMatch && (method === 'PUT' || method === 'POST')) {
      const user = await getAuthUser(req, true);
      if (!user) return sendJson(res, 401, { error: 'Authentication required' });
      const list = getNotificationsForUser(user);
      const notif = list.find(n => String(n.id) === notifReadMatch[1] && !n.deletedAt);
      if (notif) {
        notif.read = true;
        notif.readAt = new Date().toISOString();
        await persistNotificationsState(user.id, { throwOnError: true });
      }
      const active = list.filter(n => !n.deletedAt);
      return sendJson(res, 200, { success: true, notif, unreadCount: active.filter(n => !n.read).length });
    }

    if (pathname === '/notifications/read-all' && (method === 'PUT' || method === 'POST')) {
      const user = await getAuthUser(req, true);
      if (!user) return sendJson(res, 401, { error: 'Authentication required' });
      const list = getNotificationsForUser(user);
      const nowIso = new Date().toISOString();
      list.forEach(n => {
        if (!n.deletedAt && !n.read) {
          n.read = true;
          n.readAt = nowIso;
        }
      });
      await persistNotificationsState(user.id, { throwOnError: true });
      return sendJson(res, 200, { success: true, unreadCount: 0 });
    }

    // 8. PROFILE & SETTINGS (Strictly per-user isolated)
    if (pathname === '/profile' && method === 'GET') {
      const user = await getAuthUser(req, true);
      if (!user) return sendJson(res, 401, { error: 'Authentication required' });
      return sendJson(res, 200, { profile: authService.getCurrentUser(user) });
    }
    if (pathname === '/profile' && method === 'PUT') {
      const user = await getAuthUser(req, true);
      if (!user) return sendJson(res, 401, { error: 'Authentication required' });
      const body = await readBody(req);
      try {
        const updated = await authService.updateProfile(body, user);
        return sendJson(res, 200, { profile: updated });
      } catch (err) {
        return sendError(res, err, err.status || 400);
      }
    }
    if (pathname === '/settings' && method === 'GET') {
      const user = await getAuthUser(req, true);
      if (!user) return sendJson(res, 401, { error: 'Authentication required' });
      return sendJson(res, 200, { settings: getUserSettings(user) });
    }
    if (pathname === '/settings' && method === 'PUT') {
      const user = await getAuthUser(req, true);
      if (!user) return sendJson(res, 401, { error: 'Authentication required' });
      const body = await readBody(req);
      const updated = updateUserSettings(user, body);
      return sendJson(res, 200, { settings: updated });
    }

    // 9. INTELLIGENCE
    const intelMatch = pathname.match(/^\/intelligence\/([a-zA-Z0-9_-]+)(?:\/analysis)?$/);
    if (intelMatch && method === 'GET') {
      const user = await getAuthUser(req, true);
      const access = authService.checkScriptAccess(user, intelMatch[1], 'Viewer');
      if (!access.allowed) return sendJson(res, access.status, { error: access.error });
      return sendJson(res, 200, intelligenceService.getIntelligence(intelMatch[1]));
    }

    const intelAnalyzeMatch = pathname.match(/^\/intelligence\/([a-zA-Z0-9_-]+)\/analyze$/);
    if (intelAnalyzeMatch && method === 'POST') {
      const user = await getAuthUser(req, true);
      const access = authService.checkScriptAccess(user, intelAnalyzeMatch[1], 'Viewer');
      if (!access.allowed) return sendJson(res, access.status, { error: access.error });
      const body = await readBody(req);
      if (body.screenplay !== undefined && (!body.screenplay || !Array.isArray(body.screenplay.scenes))) {
        return sendJson(res, 400, { error: 'Invalid screenplay payload: scenes array is required when screenplay override is supplied.' });
      }
      const result = intelligenceService.analyzeIntelligence(intelAnalyzeMatch[1], {
        screenplayOverride: body.screenplay || null,
        force: Boolean(body.force)
      });
      if (!result) return sendJson(res, 404, { error: 'Screenplay not found' });
      return sendJson(res, 200, result);
    }

    const intelBriefMatch = pathname.match(/^\/intelligence\/([a-zA-Z0-9_-]+)\/brief$/);
    if (intelBriefMatch && method === 'POST') {
      const user = await getAuthUser(req, true);
      const access = authService.checkScriptAccess(user, intelBriefMatch[1], 'Viewer');
      if (!access.allowed) return sendJson(res, access.status, { error: access.error });
      const body = await readBody(req);
      const type = body.type === 'synopsis' ? 'synopsis' : 'logline';
      return sendJson(res, 200, intelligenceService.generateDeterministicBrief(intelBriefMatch[1], type));
    }

    const intelContextMatch = pathname.match(/^\/intelligence\/([a-zA-Z0-9_-]+)\/context$/);
    if (intelContextMatch && method === 'PUT') {
      const user = await getAuthUser(req, true);
      const access = authService.checkScriptAccess(user, intelContextMatch[1], 'Editor');
      if (!access.allowed) return sendJson(res, access.status, { error: access.error });
      const body = await readBody(req);
      const ctx = intelligenceService.updateContext(intelContextMatch[1], body);
      return sendJson(res, 200, { context: ctx });
    }

    if (pathname === '/intelligence/query' && method === 'POST') {
      const user = await getAuthUser(req, true);
      if (!user) return sendJson(res, 401, { error: 'Authentication required' });
      const body = await readBody(req);
      if (typeof body.query !== 'string' || body.query.trim() === '') {
        return sendJson(res, 400, { error: 'Non-empty query string is required.' });
      }
      if (body.scriptId) {
        const access = authService.checkScriptAccess(user, body.scriptId, 'Viewer');
        if (!access.allowed) return sendJson(res, access.status, { error: access.error });
      }
      const detailed = intelligenceService.queryIntelligenceDetailed(body.query, body.scriptId);
      return sendJson(res, 200, detailed);
    }

    // 10. PRE-PRODUCTION (Unified Script Authorization Guard)
    if (pathname.startsWith('/production/')) {
      const staticSubPaths = ['/production/ai/providers', '/production/storyboard/preferences', '/production/storyboard/preferences/reset'];
      const isStaticStoryboardImg = /^\/production\/storyboard\/images\//.test(pathname);
      const prodScopeMatch = pathname.match(/^\/production\/([a-zA-Z0-9_-]+)(?:\/|$)/);
      if (prodScopeMatch && !staticSubPaths.includes(pathname) && !isStaticStoryboardImg && prodScopeMatch[1] !== 'ai' && prodScopeMatch[1] !== 'storyboard' && prodScopeMatch[1] !== 'recycle-bin') {
        const user = await getAuthUser(req, true);
        const requiredRole = method === 'GET' ? 'Viewer' : 'Editor';
        const access = authService.checkScriptAccess(user, prodScopeMatch[1], requiredRole);
        if (!access.allowed) {
          return sendJson(res, access.status, { error: access.error });
        }
      }
    }

    const prodWsMatch = pathname.match(/^\/production\/([a-zA-Z0-9_-]+)$/);
    if (prodWsMatch && prodWsMatch[1] !== 'recycle-bin') {
      const scriptId = prodWsMatch[1];
      if (method === 'GET') {
        const ws = productionService.getProductionWorkspace(scriptId);
        return sendJson(res, 200, { workspace: ws });
      }
      if (method === 'PUT') {
        const body = await readBody(req);
        const ws = productionService.updateProductionWorkspace(scriptId, body);
        return sendJson(res, 200, { workspace: ws });
      }
    }

    const prodPinMatch = pathname.match(/^\/production\/([a-zA-Z0-9_-]+)\/pin$/);
    if (prodPinMatch && method === 'POST') {
      const body = await readBody(req);
      const ws = productionService.pinSourceVersion(prodPinMatch[1], body.version);
      return sendJson(res, 200, { workspace: ws });
    }

    const prodResMatch = pathname.match(/^\/production\/([a-zA-Z0-9_-]+)\/resources$/);
    if (prodResMatch) {
      const scriptId = prodResMatch[1];
      if (method === 'GET') {
        const category = url.searchParams.get('category');
        const resources = productionService.getProductionResources(scriptId, category);
        return sendJson(res, 200, { resources });
      }
      if (method === 'POST') {
        const body = await readBody(req);
        const resource = productionService.createProductionResource(scriptId, body);
        return sendJson(res, 201, { resource });
      }
    }

    const prodResDetailMatch = pathname.match(/^\/production\/([a-zA-Z0-9_-]+)\/resources\/([a-zA-Z0-9_-]+)$/);
    if (prodResDetailMatch) {
      const scriptId = prodResDetailMatch[1];
      const resId = prodResDetailMatch[2];
      if (method === 'PUT') {
        const body = await readBody(req);
        const resource = productionService.updateProductionResource(scriptId, resId, body);
        return sendJson(res, 200, { resource });
      }
      if (method === 'DELETE') {
        const result = productionService.deleteProductionResource(scriptId, resId);
        return sendJson(res, 200, result);
      }
    }

    const prodDocsMatch = pathname.match(/^\/production\/([a-zA-Z0-9_-]+)\/documents$/);
    if (prodDocsMatch) {
      const scriptId = prodDocsMatch[1];
      const user = await getAuthUser(req, false);
      if (user) {
        const access = authService.checkScriptAccess(user, scriptId, method === 'GET' ? 'Viewer' : 'Editor');
        if (!access.allowed) return sendJson(res, access.status, { error: access.error });
      } else if (process.env.NODE_ENV !== 'test' || process.env.STRICT_AUTH === 'true') {
        return sendJson(res, 401, { error: 'Authentication required' });
      }
      if (method === 'GET') {
        const documents = productionService.getProductionDocuments(scriptId);
        return sendJson(res, 200, { documents });
      }
      if (method === 'POST') {
        const body = await readBody(req);
        const document = productionService.createProductionDocument(scriptId, body);
        return sendJson(res, 201, { document });
      }
    }

    const prodDocsDetailMatch = pathname.match(/^\/production\/([a-zA-Z0-9_-]+)\/documents\/([a-zA-Z0-9_-]+)$/);
    if (prodDocsDetailMatch && method === 'DELETE') {
      const scriptId = prodDocsDetailMatch[1];
      const docId = prodDocsDetailMatch[2];
      const user = await getAuthUser(req, false);
      if (user) {
        const access = authService.checkScriptAccess(user, scriptId, 'Editor');
        if (!access.allowed) return sendJson(res, access.status, { error: access.error });
      } else if (process.env.NODE_ENV !== 'test' || process.env.STRICT_AUTH === 'true') {
        return sendJson(res, 401, { error: 'Authentication required' });
      }
      const result = productionService.deleteProductionDocument(scriptId, docId);
      return sendJson(res, 200, result);
    }

    const prodPropsMatch = pathname.match(/^\/production\/([a-zA-Z0-9_-]+)\/proposals$/);
    if (prodPropsMatch) {
      const scriptId = prodPropsMatch[1];
      if (method === 'GET') {
        const proposals = productionService.getProductionProposals(scriptId);
        return sendJson(res, 200, { proposals });
      }
      if (method === 'POST') {
        const body = await readBody(req);
        const newProposal = productionService.createProductionProposal(scriptId, body);
        return sendJson(res, 201, { proposal: newProposal });
      }
    }

    const prodPropReviewMatch = pathname.match(/^\/production\/([a-zA-Z0-9_-]+)\/proposals\/([a-zA-Z0-9_-]+)\/review$/);
    if (prodPropReviewMatch && method === 'POST') {
      const scriptId = prodPropReviewMatch[1];
      const propId = prodPropReviewMatch[2];
      const body = await readBody(req);
      const updated = productionService.reviewProductionProposal(scriptId, propId, body.action, body.notes);
      return sendJson(res, 200, { proposal: updated });
    }

    const prodAuditMatch = pathname.match(/^\/production\/([a-zA-Z0-9_-]+)\/audit$/);
    if (prodAuditMatch && method === 'GET') {
      const auditTrail = productionService.getProductionAuditTrail(prodAuditMatch[1]);
      return sendJson(res, 200, { auditTrail });
    }

    // 10.5. USER-WIDE & SCRIPT-SCOPED PRE-PRODUCTION RECYCLE BINS
    if (pathname === '/production/recycle-bin' && method === 'GET') {
      const user = await getAuthUser(req, true);
      if (!user) return sendJson(res, 401, { error: 'Authentication required' });
      const moduleType = url.searchParams.get('moduleType') || null;
      const items = productionService.getUserProductionRecycleBin(user, moduleType, authService.checkScriptAccess);
      return sendJson(res, 200, { items });
    }

    if (pathname === '/production/recycle-bin/restore' && method === 'POST') {
      const user = await getAuthUser(req, true);
      if (!user) return sendJson(res, 401, { error: 'Authentication required' });
      const body = await readBody(req);
      const scriptId = body?.scriptId;
      const access = authService.checkScriptAccess(user, scriptId, 'Editor');
      if (!access.allowed) return sendJson(res, access.status, { error: access.error });
      const result = await productionService.restoreProductionRecycleBinItem(scriptId, body.binId, {
        restoreParent: Boolean(body?.restoreParent)
      });
      return sendJson(res, 200, result);
    }

    if (pathname === '/production/recycle-bin/restore-all' && method === 'POST') {
      const user = await getAuthUser(req, true);
      if (!user) return sendJson(res, 401, { error: 'Authentication required' });
      const body = await readBody(req);
      if (body?.scriptId) {
        const access = authService.checkScriptAccess(user, body.scriptId, 'Editor');
        if (!access.allowed) return sendJson(res, access.status, { error: access.error });
      }
      const result = await productionService.restoreAllProductionRecycleBin({
        user,
        scriptId: body?.scriptId || null,
        moduleType: body?.moduleType || null,
        restoreParent: Boolean(body?.restoreParent),
        checkAccessFn: authService.checkScriptAccess
      });
      return sendJson(res, 200, result);
    }

    if (pathname === '/production/recycle-bin/bulk-delete' && method === 'POST') {
      const user = await getAuthUser(req, true);
      if (!user) return sendJson(res, 401, { error: 'Authentication required' });
      const body = await readBody(req);
      const pairs = Array.isArray(body?.items) ? body.items : [];
      for (const pair of pairs) {
        const sid = typeof pair === 'object' ? pair?.scriptId : body?.scriptId;
        if (sid) {
          const access = authService.checkScriptAccess(user, sid, 'Editor');
          if (!access.allowed && access.status !== 404) {
            return sendJson(res, access.status, { error: access.error });
          }
        }
      }
      const result = await productionService.bulkDeleteProductionRecycleBinItems(pairs, {
        user,
        checkAccessFn: authService.checkScriptAccess
      });
      return sendJson(res, 200, result);
    }

    if (pathname === '/production/recycle-bin/empty' && method === 'POST') {
      const user = await getAuthUser(req, true);
      if (!user) return sendJson(res, 401, { error: 'Authentication required' });
      const body = await readBody(req);
      if (body?.scriptId) {
        const access = authService.checkScriptAccess(user, body.scriptId, 'Editor');
        if (!access.allowed) return sendJson(res, access.status, { error: access.error });
      }
      const result = await productionService.emptyProductionRecycleBin(
        body?.scriptId || null,
        body?.moduleType || url.searchParams.get('moduleType'),
        { user, checkAccessFn: authService.checkScriptAccess }
      );
      return sendJson(res, 200, result);
    }

    const prodRbMatch = pathname.match(/^\/production\/([a-zA-Z0-9_-]+)\/recycle-bin$/);
    if (prodRbMatch && method === 'GET') {
      const scriptId = prodRbMatch[1];
      const user = await getAuthUser(req, true);
      const access = authService.checkScriptAccess(user, scriptId, 'Viewer');
      if (!access.allowed) return sendJson(res, access.status, { error: access.error });
      const moduleType = url.searchParams.get('moduleType') || null;
      const items = productionService.getProductionRecycleBin(scriptId, moduleType);
      return sendJson(res, 200, { items });
    }

    const prodRbRestoreMatch = pathname.match(/^\/production\/([a-zA-Z0-9_-]+)\/recycle-bin\/restore$/);
    if (prodRbRestoreMatch && method === 'POST') {
      const scriptId = prodRbRestoreMatch[1];
      const user = await getAuthUser(req, true);
      const access = authService.checkScriptAccess(user, scriptId, 'Editor');
      if (!access.allowed) return sendJson(res, access.status, { error: access.error });
      const body = await readBody(req);
      const result = await productionService.restoreProductionRecycleBinItem(scriptId, body.binId, {
        restoreParent: Boolean(body?.restoreParent),
        entityId: body?.entityId || null,
        moduleType: body?.moduleType || null
      });
      return sendJson(res, 200, result);
    }

    const prodRbEmptyMatch = pathname.match(/^\/production\/([a-zA-Z0-9_-]+)\/recycle-bin\/empty$/);
    if (prodRbEmptyMatch && method === 'POST') {
      const scriptId = prodRbEmptyMatch[1];
      const user = await getAuthUser(req, true);
      const access = authService.checkScriptAccess(user, scriptId, 'Editor');
      if (!access.allowed) return sendJson(res, access.status, { error: access.error });
      const body = await readBody(req);
      const result = await productionService.emptyProductionRecycleBin(scriptId, body.moduleType || url.searchParams.get('moduleType'));
      return sendJson(res, 200, result);
    }

    const prodRbItemMatch = pathname.match(/^\/production\/([a-zA-Z0-9_-]+)\/recycle-bin\/([a-zA-Z0-9_-]+)$/);
    if (prodRbItemMatch && method === 'DELETE') {
      const scriptId = prodRbItemMatch[1];
      const binId = prodRbItemMatch[2];
      const user = await getAuthUser(req, true);
      const access = authService.checkScriptAccess(user, scriptId, 'Editor');
      if (!access.allowed) return sendJson(res, access.status, { error: access.error });
      const entityId = url.searchParams.get('entityId') || null;
      const moduleType = url.searchParams.get('moduleType') || null;
      const result = await productionService.permanentlyDeleteProductionRecycleBinItem(scriptId, binId, { entityId, moduleType });
      return sendJson(res, 200, result);
    }

    // 11. SCENES & SCENE DETAILS
    const prodScenesMatch = pathname.match(/^\/production\/([a-zA-Z0-9_-]+)\/scenes$/);
    if (prodScenesMatch && method === 'GET') {
      const scenes = productionService.getProductionScenes(prodScenesMatch[1]);
      return sendJson(res, 200, { scenes });
    }

    const prodSceneDetailMatch = pathname.match(/^\/production\/([a-zA-Z0-9_-]+)\/scenes\/([a-zA-Z0-9_-]+)$/);
    if (prodSceneDetailMatch) {
      const scriptId = prodSceneDetailMatch[1];
      const sceneId = prodSceneDetailMatch[2];
      if (method === 'GET') {
        const scene = productionService.getProductionScene(scriptId, sceneId);
        if (!scene) return sendJson(res, 404, { error: "Scene not found" });
        return sendJson(res, 200, { scene });
      }
      if (method === 'PUT') {
        const body = await readBody(req);
        const scene = productionService.updateProductionScene(scriptId, sceneId, body);
        return sendJson(res, 200, { scene });
      }
    }

    // 12b. PRODUCTION EXPORT CENTER (Authorized PDF & UTF-8 CSV)
    const prodExportMatch = pathname.match(/^\/production\/([a-zA-Z0-9_-]+)\/export$/);
    if (prodExportMatch && method === 'GET') {
      const scriptId = prodExportMatch[1];
      const user = await authService.verifyAuthToken(req.headers['authorization'], false);
      if (!user) return sendJson(res, 401, { error: 'Authentication required' });
      const access = authService.checkScriptAccess(user, scriptId, 'Owner');
      if (!access.allowed) {
        return sendJson(res, access.status, {
          error: 'Export is restricted to the screenplay Owner.',
          code: db.e2ee?.[scriptId]?.enabled ? 'E2EE_EXPORT_RESTRICTED' : 'OWNER_EXPORT_ONLY'
        });
      }
      const exportFormat = (url.searchParams.get('format') || 'pdf').toLowerCase();
      const exportType = (url.searchParams.get('type') || 'complete_breakdown').toLowerCase();
      try {
        const data = exportService.buildExportDataset(scriptId);
        if (exportFormat === 'csv') {
          const { filename, content } = exportService.buildCsvExport(data, exportType);
          res.statusCode = 200;
          res.setHeader('Content-Type', 'text/csv; charset=utf-8');
          res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
          return res.end(content);
        }
        if (exportFormat === 'pdf') {
          const { filename, bytes } = await exportService.buildPdfExportBytes(data, exportType);
          res.statusCode = 200;
          res.setHeader('Content-Type', 'application/pdf');
          res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
          return res.end(bytes);
        }
        return sendJson(res, 400, { error: 'Unsupported export format (use pdf or csv).' });
      } catch (expErr) {
        return sendJson(res, 400, { error: expErr.message });
      }
    }

    // 12c. BEAT SHEETS & INDEX-CARD PLANNING (User-Authored, Owner-Isolated)
    const planningBaseMatch = pathname.match(/^\/scripts\/([a-zA-Z0-9_-]+)\/planning$/);
    if (planningBaseMatch) {
      const scriptId = planningBaseMatch[1];
      const user = await authService.verifyAuthToken(req.headers['authorization'], false);
      if (!user) return sendJson(res, 401, { error: 'Authentication required' });
      const reqRole = method === 'GET' ? 'Viewer' : 'Editor';
      const access = authService.checkScriptAccess(user, scriptId, reqRole);
      if (!access.allowed) {
        return sendJson(res, access.status, { error: access.error });
      }
      if (method === 'GET') {
        return sendJson(res, 200, {
          beats: planningService.getPlanningBeats(scriptId),
          tombstones: planningService.getPlanningTombstones(scriptId)
        });
      }
      if (method === 'POST') {
        const body = await readBody(req);
        const opId = req.headers['x-idempotency-key'] || body.operationId;
        const beat = await planningService.createPlanningBeat(scriptId, user.uid, { ...body, operationId: opId });
        return sendJson(res, beat.idempotentReplay ? 200 : 201, { beat });
      }
    }

    const planningReorderMatch = pathname.match(/^\/scripts\/([a-zA-Z0-9_-]+)\/planning\/reorder$/);
    if (planningReorderMatch && method === 'POST') {
      const scriptId = planningReorderMatch[1];
      const user = await authService.verifyAuthToken(req.headers['authorization'], false);
      if (!user) return sendJson(res, 401, { error: 'Authentication required' });
      const access = authService.checkScriptAccess(user, scriptId, 'Editor');
      if (!access.allowed) {
        return sendJson(res, access.status, { error: access.error });
      }
      const body = await readBody(req);
      const opId = req.headers['x-idempotency-key'] || body.operationId;
      const beats = await planningService.reorderPlanningBeats(scriptId, Array.isArray(body.orderedIds) ? body.orderedIds : [], { operationId: opId });
      return sendJson(res, 200, { beats });
    }

    const planningDupMatch = pathname.match(/^\/scripts\/([a-zA-Z0-9_-]+)\/planning\/([a-zA-Z0-9_-]+)\/duplicate$/);
    if (planningDupMatch && method === 'POST') {
      const scriptId = planningDupMatch[1];
      const beatId = planningDupMatch[2];
      const user = await authService.verifyAuthToken(req.headers['authorization'], false);
      if (!user) return sendJson(res, 401, { error: 'Authentication required' });
      const access = authService.checkScriptAccess(user, scriptId, 'Editor');
      if (!access.allowed) {
        return sendJson(res, access.status, { error: access.error });
      }
      const body = await readBody(req).catch(() => ({}));
      const opId = req.headers['x-idempotency-key'] || body?.operationId;
      const beat = await planningService.duplicatePlanningBeat(scriptId, user.uid, beatId, { operationId: opId, newBeatId: body?.newBeatId });
      return sendJson(res, beat.idempotentReplay ? 200 : 201, { beat });
    }

    const planningItemMatch = pathname.match(/^\/scripts\/([a-zA-Z0-9_-]+)\/planning\/([a-zA-Z0-9_-]+)$/);
    if (planningItemMatch) {
      const scriptId = planningItemMatch[1];
      const beatId = planningItemMatch[2];
      const user = await authService.verifyAuthToken(req.headers['authorization'], false);
      if (!user) return sendJson(res, 401, { error: 'Authentication required' });
      const access = authService.checkScriptAccess(user, scriptId, 'Editor');
      if (!access.allowed) {
        return sendJson(res, access.status, { error: access.error });
      }
      if (method === 'PUT') {
        const body = await readBody(req);
        const opId = req.headers['x-idempotency-key'] || body.operationId;
        try {
          const beat = await planningService.updatePlanningBeat(scriptId, beatId, { ...body, ownerId: user.uid, operationId: opId });
          return sendJson(res, 200, { beat });
        } catch (err) {
          if (err.status === 409) {
            return sendJson(res, 409, {
              error: err.message,
              conflictReason: err.conflictReason || 'CONCURRENT_EDIT',
              serverBeat: err.serverBeat || null,
              tombstone: err.tombstone || null
            });
          }
          throw err;
        }
      }
      if (method === 'DELETE') {
        const opId = req.headers['x-idempotency-key'] || url.searchParams.get('operationId');
        const expectedUpdatedAt = url.searchParams.get('expectedUpdatedAt') || undefined;
        const forceDelete = url.searchParams.get('forceDelete') === 'true';
        try {
          const result = await planningService.deletePlanningBeat(scriptId, beatId, { operationId: opId, expectedUpdatedAt, forceDelete });
          return sendJson(res, 200, result);
        } catch (err) {
          if (err.status === 409) {
            return sendJson(res, 409, {
              error: err.message,
              conflictReason: err.conflictReason || 'REMOTE_UPDATED_BEFORE_LOCAL_DELETE',
              serverBeat: err.serverBeat || null
            });
          }
          throw err;
        }
      }
    }

    // 11b. COLLABORATOR PROPOSALS & OFFICIAL REVISION HISTORY
    const proposalsListMatch = pathname.match(/^\/scripts\/([a-zA-Z0-9_-]+)\/proposals$/);
    if (proposalsListMatch && method === 'GET') {
      const scriptId = proposalsListMatch[1];
      const user = await getAuthUser(req, true);
      const access = authService.checkScriptAccess(user, scriptId, 'Viewer');
      if (!access.allowed) return sendJson(res, access.status, { error: access.error });
      return sendJson(res, 200, proposalService.listProposals(scriptId, user));
    }

    const proposalAutoSaveMatch = pathname.match(/^\/scripts\/([a-zA-Z0-9_-]+)\/proposals\/auto-save$/);
    if (proposalAutoSaveMatch && method === 'POST') {
      const scriptId = proposalAutoSaveMatch[1];
      const user = await getAuthUser(req, true);
      const access = authService.checkScriptAccess(user, scriptId, 'Editor');
      if (!access.allowed) return sendJson(res, access.status, { error: access.error });
      const body = await readBody(req);
      const opId = req.headers['x-idempotency-key'] || body?.operationId || null;
      const result = await proposalService.saveAutoPendingProposal(scriptId, user, { ...body, operationId: opId });
      return sendJson(res, 200, result);
    }

    const proposalDraftMatch = pathname.match(/^\/scripts\/([a-zA-Z0-9_-]+)\/proposals\/draft$/);
    if (proposalDraftMatch && method === 'POST') {
      const scriptId = proposalDraftMatch[1];
      const user = await getAuthUser(req, true);
      const access = authService.checkScriptAccess(user, scriptId, 'Editor');
      if (!access.allowed) return sendJson(res, access.status, { error: access.error });
      const body = await readBody(req);
      const draft = await proposalService.saveProposalDraft(scriptId, user, body);
      return sendJson(res, 200, { proposal: draft });
    }

    const proposalDetailMatch = pathname.match(/^\/scripts\/([a-zA-Z0-9_-]+)\/proposals\/([a-zA-Z0-9_-]+)$/);
    if (proposalDetailMatch && method === 'GET') {
      const scriptId = proposalDetailMatch[1];
      const proposalId = proposalDetailMatch[2];
      const user = await getAuthUser(req, true);
      const access = authService.checkScriptAccess(user, scriptId, 'Viewer');
      if (!access.allowed) return sendJson(res, access.status, { error: access.error });
      const proposal = proposalService.getProposalDetail(scriptId, proposalId, user);
      return sendJson(res, 200, { proposal });
    }

    const proposalActionMatch = pathname.match(/^\/scripts\/([a-zA-Z0-9_-]+)\/proposals\/([a-zA-Z0-9_-]+)\/(submit|withdraw|accept|reject|revise)$/);
    if (proposalActionMatch && method === 'POST') {
      const scriptId = proposalActionMatch[1];
      const proposalId = proposalActionMatch[2];
      const action = proposalActionMatch[3];
      const user = await getAuthUser(req, true);
      const requiredRole = (action === 'accept' || action === 'reject') ? 'Owner' : 'Editor';
      const access = authService.checkScriptAccess(user, scriptId, requiredRole);
      if (!access.allowed) return sendJson(res, access.status, { error: access.error });
      const body = await readBody(req).catch(() => ({}));
      const opId = req.headers['x-idempotency-key'] || body?.operationId || null;

      if (action === 'submit') {
        const result = await proposalService.submitProposal(scriptId, proposalId, user, { ...body, operationId: opId });
        return sendJson(res, 200, result);
      }
      if (action === 'withdraw') {
        const result = await proposalService.withdrawProposal(scriptId, proposalId, user);
        return sendJson(res, 200, result);
      }
      if (action === 'accept') {
        const result = await proposalService.acceptProposal(scriptId, proposalId, user, { ...body, operationId: opId });
        return sendJson(res, 200, result);
      }
      if (action === 'reject') {
        const result = await proposalService.rejectProposal(scriptId, proposalId, user, { ...body, operationId: opId });
        return sendJson(res, 200, result);
      }
      if (action === 'revise') {
        const draft = await proposalService.createRevisedDraft(scriptId, proposalId, user);
        return sendJson(res, 201, { proposal: draft });
      }
    }

    const revisionsTrashGetMatch = pathname.match(/^\/scripts\/([a-zA-Z0-9_-]+)\/revisions\/trash$/);
    if (revisionsTrashGetMatch && method === 'GET') {
      const scriptId = revisionsTrashGetMatch[1];
      const user = await getAuthUser(req, true);
      const access = authService.checkScriptAccess(user, scriptId, 'Viewer');
      if (!access.allowed) return sendJson(res, access.status, { error: access.error });
      return sendJson(res, 200, proposalService.listTrashedOfficialRevisions(scriptId, user));
    }

    if (revisionsTrashGetMatch && method === 'POST') {
      const scriptId = revisionsTrashGetMatch[1];
      const user = await getAuthUser(req, true);
      const access = authService.checkScriptAccess(user, scriptId, 'Viewer');
      if (!access.allowed) return sendJson(res, access.status, { error: access.error });
      const body = await readBody(req);
      return sendJson(res, 200, await proposalService.trashOfficialRevisions(scriptId, body?.revisions || [], user));
    }

    const revisionsTrashRestoreMatch = pathname.match(/^\/scripts\/([a-zA-Z0-9_-]+)\/revisions\/trash\/restore$/);
    if (revisionsTrashRestoreMatch && method === 'POST') {
      const scriptId = revisionsTrashRestoreMatch[1];
      const user = await getAuthUser(req, true);
      const access = authService.checkScriptAccess(user, scriptId, 'Viewer');
      if (!access.allowed) return sendJson(res, access.status, { error: access.error });
      const body = await readBody(req);
      return sendJson(res, 200, await proposalService.restoreTrashedOfficialRevisions(scriptId, body?.revisions || [], user));
    }

    const revisionsTrashDeleteMatch = pathname.match(/^\/scripts\/([a-zA-Z0-9_-]+)\/revisions\/trash\/delete$/);
    if (revisionsTrashDeleteMatch && method === 'POST') {
      const scriptId = revisionsTrashDeleteMatch[1];
      const user = await getAuthUser(req, true);
      const access = authService.checkScriptAccess(user, scriptId, 'Viewer');
      if (!access.allowed) return sendJson(res, access.status, { error: access.error });
      const body = await readBody(req);
      return sendJson(res, 200, await proposalService.permanentlyDeleteTrashedRevisions(scriptId, body?.revisions || [], user));
    }

    const revisionsListMatch = pathname.match(/^\/scripts\/([a-zA-Z0-9_-]+)\/revisions$/);
    if (revisionsListMatch && method === 'GET') {
      const scriptId = revisionsListMatch[1];
      const user = await getAuthUser(req, true);
      const access = authService.checkScriptAccess(user, scriptId, 'Viewer');
      if (!access.allowed) return sendJson(res, access.status, { error: access.error });
      return sendJson(res, 200, proposalService.listOfficialRevisions(scriptId, user));
    }

    const revisionDetailMatch = pathname.match(/^\/scripts\/([a-zA-Z0-9_-]+)\/revisions\/(\d+)$/);
    if (revisionDetailMatch && method === 'GET') {
      const scriptId = revisionDetailMatch[1];
      const revNum = Number(revisionDetailMatch[2]);
      const user = await getAuthUser(req, true);
      const access = authService.checkScriptAccess(user, scriptId, 'Viewer');
      if (!access.allowed) return sendJson(res, access.status, { error: access.error });
      const revision = proposalService.getOfficialRevisionSnapshot(scriptId, revNum, user);
      return sendJson(res, 200, { revision });
    }

    const revisionRestoreMatch = pathname.match(/^\/scripts\/([a-zA-Z0-9_-]+)\/revisions\/(\d+)\/restore$/);
    if (revisionRestoreMatch && method === 'POST') {
      const scriptId = revisionRestoreMatch[1];
      const revNum = Number(revisionRestoreMatch[2]);
      const user = await getAuthUser(req, true);
      const access = authService.checkScriptAccess(user, scriptId, 'Owner');
      if (!access.allowed) return sendJson(res, access.status, { error: access.error });
      const body = await readBody(req).catch(() => ({}));
      const result = await proposalService.restoreOfficialRevision(scriptId, revNum, user, body);
      return sendJson(res, 200, result);
    }

    // 12. SCRIPT BREAKDOWN
    const prodBreakdownMatch = pathname.match(/^\/production\/([a-zA-Z0-9_-]+)\/breakdown$/);
    if (prodBreakdownMatch) {
      const scriptId = prodBreakdownMatch[1];
      if (method === 'GET') {
        const category = url.searchParams.get('category');
        const scene = url.searchParams.get('scene');
        const breakdown = productionService.getProductionBreakdown(scriptId, category, scene);
        return sendJson(res, 200, { breakdown });
      }
      if (method === 'POST') {
        const body = await readBody(req);
        const item = productionService.createBreakdownItem(scriptId, body);
        return sendJson(res, 201, { item });
      }
    }

    const prodAutoBreakdownMatch = pathname.match(/^\/production\/([a-zA-Z0-9_-]+)\/auto-breakdown$/);
    if (prodAutoBreakdownMatch && method === 'POST') {
      const scriptId = prodAutoBreakdownMatch[1];
      const body = await readBody(req);
      const result = productionService.autoExtractProductionBreakdown(scriptId, {
        apply: body.apply !== false,
        screenplayOverride: body.screenplay || null
      });
      return sendJson(res, 200, result);
    }

    const prodBreakdownItemMatch = pathname.match(/^\/production\/([a-zA-Z0-9_-]+)\/breakdown\/([a-zA-Z0-9_-]+)$/);
    if (prodBreakdownItemMatch && method === 'PUT') {
      const scriptId = prodBreakdownItemMatch[1];
      const itemId = prodBreakdownItemMatch[2];
      const body = await readBody(req);
      const item = productionService.updateBreakdownItem(scriptId, itemId, body);
      return sendJson(res, 200, { item });
    }
    if (prodBreakdownItemMatch && method === 'DELETE') {
      const scriptId = prodBreakdownItemMatch[1];
      const itemId = prodBreakdownItemMatch[2];
      const result = productionService.deleteBreakdownItem(scriptId, itemId);
      return sendJson(res, 200, result);
    }

    // 13. CALL SHEETS
    const prodCallSheetsMatch = pathname.match(/^\/production\/([a-zA-Z0-9_-]+)\/call-sheets$/);
    if (prodCallSheetsMatch) {
      const scriptId = prodCallSheetsMatch[1];
      if (method === 'GET') {
        const callSheets = productionService.getProductionCallSheets(scriptId);
        return sendJson(res, 200, { callSheets });
      }
      if (method === 'POST') {
        const body = await readBody(req);
        const callSheet = productionService.createProductionCallSheet(scriptId, body);
        return sendJson(res, 201, { callSheet });
      }
    }

    const prodCallSheetPublishMatch = pathname.match(/^\/production\/([a-zA-Z0-9_-]+)\/call-sheets\/([a-zA-Z0-9_-]+)\/publish$/);
    if (prodCallSheetPublishMatch && method === 'POST') {
      const scriptId = prodCallSheetPublishMatch[1];
      const csId = prodCallSheetPublishMatch[2];
      const callSheet = productionService.publishProductionCallSheet(scriptId, csId);
      return sendJson(res, 200, { callSheet });
    }

    const prodCallSheetDetailMatch = pathname.match(/^\/production\/([a-zA-Z0-9_-]+)\/call-sheets\/([a-zA-Z0-9_-]+)$/);
    if (prodCallSheetDetailMatch) {
      const scriptId = prodCallSheetDetailMatch[1];
      const csId = prodCallSheetDetailMatch[2];
      if (method === 'GET') {
        const callSheet = productionService.getProductionCallSheet(scriptId, csId);
        if (!callSheet) return sendJson(res, 404, { error: "Call sheet not found" });
        return sendJson(res, 200, { callSheet });
      }
      if (method === 'PUT') {
        const body = await readBody(req);
        const callSheet = productionService.updateProductionCallSheet(scriptId, csId, body);
        return sendJson(res, 200, { callSheet });
      }
      if (method === 'DELETE') {
        const result = productionService.deleteProductionCallSheet(scriptId, csId);
        return sendJson(res, 200, result);
      }
    }

    // 14. SHOOTING SCHEDULE
    const prodScheduleMatch = pathname.match(/^\/production\/([a-zA-Z0-9_-]+)\/schedule$/);
    if (prodScheduleMatch && method === 'GET') {
      const schedule = productionService.getProductionSchedule(prodScheduleMatch[1]);
      return sendJson(res, 200, { schedule });
    }

    const prodScheduleConfirmMatch = pathname.match(/^\/production\/([a-zA-Z0-9_-]+)\/schedule\/confirm$/);
    if (prodScheduleConfirmMatch && method === 'POST') {
      const schedule = productionService.confirmProductionSchedule(prodScheduleConfirmMatch[1]);
      return sendJson(res, 200, { schedule });
    }

    const prodScheduleDayPostMatch = pathname.match(/^\/production\/([a-zA-Z0-9_-]+)\/schedule\/day$/);
    if (prodScheduleDayPostMatch && method === 'POST') {
      const scriptId = prodScheduleDayPostMatch[1];
      const body = await readBody(req);
      const day = productionService.addProductionScheduleDay(scriptId, body);
      return sendJson(res, 201, { day });
    }

    const prodScheduleDayMatch = pathname.match(/^\/production\/([a-zA-Z0-9_-]+)\/schedule\/day\/([0-9]+)$/);
    if (prodScheduleDayMatch) {
      const scriptId = prodScheduleDayMatch[1];
      const dayNum = prodScheduleDayMatch[2];
      if (method === 'PUT') {
        const body = await readBody(req);
        const day = productionService.updateProductionScheduleDay(scriptId, dayNum, body);
        return sendJson(res, 200, { day });
      }
      if (method === 'DELETE') {
        const result = productionService.deleteProductionScheduleDay(scriptId, dayNum);
        return sendJson(res, 200, result);
      }
    }

    // 15. READINESS CHECKS
    const prodReadinessMatch = pathname.match(/^\/production\/([a-zA-Z0-9_-]+)\/readiness$/);
    if (prodReadinessMatch && method === 'GET') {
      const readiness = productionService.getProductionReadiness(prodReadinessMatch[1]);
      return sendJson(res, 200, { readiness });
    }

    const prodReadinessResolveMatch = pathname.match(/^\/production\/([a-zA-Z0-9_-]+)\/readiness\/([a-zA-Z0-9_-]+)\/resolve$/);
    if (prodReadinessResolveMatch && method === 'POST') {
      const item = productionService.resolveProductionReadiness(prodReadinessResolveMatch[1], prodReadinessResolveMatch[2]);
      return sendJson(res, 200, { readinessItem: item });
    }

    // 16. RESTORE SNAPSHOT
    const prodRestoreMatch = pathname.match(/^\/production\/([a-zA-Z0-9_-]+)\/restore$/);
    if (prodRestoreMatch && method === 'POST') {
      const body = await readBody(req);
      const ws = productionService.restoreProductionSnapshot(prodRestoreMatch[1], body.version);
      return sendJson(res, 200, { workspace: ws });
    }

    // 17. STORYBOARD STUDIO ENDPOINTS
    if (pathname === '/production/ai/providers' && method === 'GET') {
      const user = await getAuthUser(req, true);
      if (!user) return sendJson(res, 401, { error: 'Authentication required' });
      const providers = storyboardService.getAiProviders();
      return sendJson(res, 200, { providers });
    }

    if (pathname === '/production/storyboard/preferences') {
      const user = await getAuthUser(req, true);
      if (!user) return sendJson(res, 401, { error: 'Authentication required' });
      if (method === 'GET') {
        const settings = getUserSettings(user);
        return sendJson(res, 200, { preferences: settings.storyboard });
      }
      if (method === 'PUT') {
        const body = await readBody(req);
        const updated = updateUserSettings(user, { storyboard: body });
        return sendJson(res, 200, { preferences: updated.storyboard });
      }
    }

    if (pathname === '/production/storyboard/preferences/reset' && method === 'POST') {
      const user = await getAuthUser(req, true);
      if (!user) return sendJson(res, 401, { error: 'Authentication required' });
      const defaults = storyboardService.resetStoryboardPreferences();
      const updated = updateUserSettings(user, { storyboard: defaults });
      return sendJson(res, 200, { preferences: updated.storyboard, success: true });
    }

    // User-wide Storyboard Recycle Bin endpoints (also show deleted children when parent scripts are soft-deleted)
    if (pathname === '/storyboard/recycle-bin' && method === 'GET') {
      const user = await getAuthUser(req, true);
      if (!user) return sendJson(res, 401, { error: 'Authentication required' });
      const items = storyboardService.getUserRecycleBin(user, authService.checkScriptAccess);
      return sendJson(res, 200, { items });
    }

    if (pathname === '/storyboard/recycle-bin/restore' && method === 'POST') {
      const user = await getAuthUser(req, true);
      if (!user) return sendJson(res, 401, { error: 'Authentication required' });
      const body = await readBody(req);
      const access = authService.checkScriptAccess(user, body?.scriptId, 'Editor');
      if (!access.allowed) return sendJson(res, access.status, { error: access.error });
      const result = storyboardService.restoreRecycleBinItem(body.scriptId, body.itemId, {
        restoreParent: Boolean(body?.restoreParent)
      });
      return sendJson(res, 200, result);
    }

    if (pathname === '/storyboard/recycle-bin/restore-all' && method === 'POST') {
      const user = await getAuthUser(req, true);
      if (!user) return sendJson(res, 401, { error: 'Authentication required' });
      const body = await readBody(req);
      if (body?.scriptId) {
        const access = authService.checkScriptAccess(user, body.scriptId, 'Editor');
        if (!access.allowed) return sendJson(res, access.status, { error: access.error });
      }
      const result = storyboardService.restoreAllStoryboardRecycleBin({
        user,
        scriptId: body?.scriptId || null,
        restoreParent: Boolean(body?.restoreParent),
        checkAccessFn: authService.checkScriptAccess
      });
      return sendJson(res, 200, result);
    }

    if (pathname === '/storyboard/recycle-bin/bulk-delete' && method === 'POST') {
      const user = await getAuthUser(req, true);
      if (!user) return sendJson(res, 401, { error: 'Authentication required' });
      const body = await readBody(req);
      const pairs = Array.isArray(body?.items) ? body.items : [];
      for (const pair of pairs) {
        const sid = typeof pair === 'object' ? pair?.scriptId : body?.scriptId;
        if (sid) {
          const access = authService.checkScriptAccess(user, sid, 'Editor');
          if (!access.allowed && access.status !== 404) {
            return sendJson(res, access.status, { error: access.error });
          }
        }
      }
      const result = storyboardService.bulkDeleteStoryboardRecycleBinItems(pairs, {
        user,
        checkAccessFn: authService.checkScriptAccess
      });
      return sendJson(res, 200, result);
    }

    if (pathname === '/storyboard/recycle-bin/empty' && method === 'POST') {
      const user = await getAuthUser(req, true);
      if (!user) return sendJson(res, 401, { error: 'Authentication required' });
      const body = await readBody(req);
      if (body?.scriptId) {
        const access = authService.checkScriptAccess(user, body.scriptId, 'Editor');
        if (!access.allowed) return sendJson(res, access.status, { error: access.error });
      }
      const result = storyboardService.emptyRecycleBin(body?.scriptId || null, {
        user,
        checkAccessFn: authService.checkScriptAccess
      });
      return sendJson(res, 200, result);
    }

    const prodSbRbMatch = pathname.match(/^\/production\/([a-zA-Z0-9_-]+)\/storyboard\/recycle-bin$/);
    if (prodSbRbMatch && method === 'GET') {
      const scriptId = prodSbRbMatch[1];
      const user = await getAuthUser(req, true);
      const access = authService.checkScriptAccess(user, scriptId, 'Viewer');
      if (!access.allowed) return sendJson(res, access.status, { error: access.error });
      const items = storyboardService.getRecycleBin(scriptId);
      return sendJson(res, 200, { items });
    }

    const prodSbRbRestoreMatch = pathname.match(/^\/production\/([a-zA-Z0-9_-]+)\/storyboard\/recycle-bin\/restore$/);
    if (prodSbRbRestoreMatch && method === 'POST') {
      const scriptId = prodSbRbRestoreMatch[1];
      const user = await getAuthUser(req, true);
      const access = authService.checkScriptAccess(user, scriptId, 'Editor');
      if (!access.allowed) return sendJson(res, access.status, { error: access.error });
      const body = await readBody(req);
      const result = storyboardService.restoreRecycleBinItem(scriptId, body.itemId, {
        restoreParent: Boolean(body?.restoreParent)
      });
      return sendJson(res, 200, result);
    }

    const prodSbRbEmptyMatch = pathname.match(/^\/production\/([a-zA-Z0-9_-]+)\/storyboard\/recycle-bin\/empty$/);
    if (prodSbRbEmptyMatch && method === 'POST') {
      const scriptId = prodSbRbEmptyMatch[1];
      const user = await getAuthUser(req, true);
      const access = authService.checkScriptAccess(user, scriptId, 'Editor');
      if (!access.allowed) return sendJson(res, access.status, { error: access.error });
      const result = storyboardService.emptyRecycleBin(scriptId);
      return sendJson(res, 200, result);
    }

    const prodSbRbItemMatch = pathname.match(/^\/production\/([a-zA-Z0-9_-]+)\/storyboard\/recycle-bin\/([a-zA-Z0-9_-]+)$/);
    if (prodSbRbItemMatch && method === 'DELETE') {
      const scriptId = prodSbRbItemMatch[1];
      const itemId = prodSbRbItemMatch[2];
      const user = await getAuthUser(req, true);
      const access = authService.checkScriptAccess(user, scriptId, 'Editor');
      if (!access.allowed) return sendJson(res, access.status, { error: access.error });
      const result = storyboardService.permanentlyDeleteRecycleBinItem(scriptId, itemId);
      return sendJson(res, 200, result);
    }

    const prodSbSceneDeleteMatch = pathname.match(/^\/production\/([a-zA-Z0-9_-]+)\/storyboard\/scenes\/([a-zA-Z0-9_-]+)\/soft-delete$/);
    if (prodSbSceneDeleteMatch && method === 'POST') {
      const scriptId = prodSbSceneDeleteMatch[1];
      const sceneId = prodSbSceneDeleteMatch[2];
      const user = await getAuthUser(req, true);
      const access = authService.checkScriptAccess(user, scriptId, 'Editor');
      if (!access.allowed) return sendJson(res, access.status, { error: access.error });
      const result = storyboardService.softDeleteScene(scriptId, sceneId);
      return sendJson(res, 200, result);
    }

    const prodSbListMatch = pathname.match(/^\/production\/([a-zA-Z0-9_-]+)\/storyboards$/);
    if (prodSbListMatch && method === 'GET') {
      const scriptId = prodSbListMatch[1];
      const user = await getAuthUser(req, true);
      const access = authService.checkScriptAccess(user, scriptId, 'Viewer');
      if (!access.allowed) {
        return sendJson(res, access.status, { error: access.error });
      }
      const storyboards = storyboardService.getStoryboards(scriptId);
      return sendJson(res, 200, { storyboards });
    }

    const prodSbMatch = pathname.match(/^\/production\/([a-zA-Z0-9_-]+)\/storyboard$/);
    if (prodSbMatch) {
      const scriptId = prodSbMatch[1];
      const user = await getAuthUser(req, true);
      if (method === 'GET') {
        const access = authService.checkScriptAccess(user, scriptId, 'Viewer');
        if (!access.allowed) {
          return sendJson(res, access.status, { error: access.error });
        }
        const sceneId = url.searchParams.get('sceneId') || 'scene-1';
        const storyboard = storyboardService.getStoryboardByScene(scriptId, sceneId);
        return sendJson(res, 200, { storyboard });
      }
      if (method === 'POST') {
        const access = authService.checkScriptAccess(user, scriptId, 'Editor');
        if (!access.allowed) {
          return sendJson(res, access.status, { error: access.error });
        }
        const body = await readBody(req);
        const storyboard = storyboardService.saveStoryboard(scriptId, body);
        return sendJson(res, 200, { storyboard });
      }
    }

    const prodSbShotsMatch = pathname.match(/^\/production\/([a-zA-Z0-9_-]+)\/storyboard\/([a-zA-Z0-9_-]+)\/shots$/);
    if (prodSbShotsMatch && method === 'POST') {
      const scriptId = prodSbShotsMatch[1];
      const sceneId = prodSbShotsMatch[2];
      const user = await getAuthUser(req, true);
      const access = authService.checkScriptAccess(user, scriptId, 'Editor');
      if (!access.allowed) {
        return sendJson(res, access.status, { error: access.error });
      }
      const body = await readBody(req);
      const result = storyboardService.addShot(scriptId, sceneId, body);
      return sendJson(res, 201, result);
    }

    const prodSbShotDetailMatch = pathname.match(/^\/production\/([a-zA-Z0-9_-]+)\/storyboard\/([a-zA-Z0-9_-]+)\/shots\/([a-zA-Z0-9_-]+)$/);
    if (prodSbShotDetailMatch) {
      const scriptId = prodSbShotDetailMatch[1];
      const sceneId = prodSbShotDetailMatch[2];
      const shotId = prodSbShotDetailMatch[3];
      const user = await getAuthUser(req, true);
      const access = authService.checkScriptAccess(user, scriptId, 'Editor');
      if (!access.allowed) {
        return sendJson(res, access.status, { error: access.error });
      }
      if (method === 'PUT') {
        const body = await readBody(req);
        const result = storyboardService.updateShot(scriptId, sceneId, shotId, body);
        return sendJson(res, 200, result);
      }
      if (method === 'DELETE') {
        const result = storyboardService.deleteShot(scriptId, sceneId, shotId);
        return sendJson(res, 200, result);
      }
    }

    const prodSbRestoreMatch = pathname.match(/^\/production\/([a-zA-Z0-9_-]+)\/storyboard\/([a-zA-Z0-9_-]+)\/shots\/([a-zA-Z0-9_-]+)\/restore$/);
    if (prodSbRestoreMatch && method === 'POST') {
      const scriptId = prodSbRestoreMatch[1];
      const sceneId = prodSbRestoreMatch[2];
      const shotId = prodSbRestoreMatch[3];
      const user = await getAuthUser(req, true);
      const access = authService.checkScriptAccess(user, scriptId, 'Editor');
      if (!access.allowed) return sendJson(res, access.status, { error: access.error });
      const body = await readBody(req);
      const result = storyboardService.restoreShotVersion(scriptId, sceneId, shotId, body.historyIndex, user);
      return sendJson(res, 200, result);
    }

    const prodSbReorderMatch = pathname.match(/^\/production\/([a-zA-Z0-9_-]+)\/storyboard\/([a-zA-Z0-9_-]+)\/reorder$/);
    if (prodSbReorderMatch && method === 'POST') {
      const scriptId = prodSbReorderMatch[1];
      const sceneId = prodSbReorderMatch[2];
      const user = await getAuthUser(req, true);
      const access = authService.checkScriptAccess(user, scriptId, 'Editor');
      if (!access.allowed) return sendJson(res, access.status, { error: access.error });
      const body = await readBody(req);
      const result = storyboardService.reorderShots(scriptId, sceneId, body.shotIds);
      return sendJson(res, 200, result);
    }

    const prodSbApproveMatch = pathname.match(/^\/production\/([a-zA-Z0-9_-]+)\/storyboard\/([a-zA-Z0-9_-]+)\/shots\/([a-zA-Z0-9_-]+)\/approve$/);
    if (prodSbApproveMatch && method === 'POST') {
      const scriptId = prodSbApproveMatch[1];
      const sceneId = prodSbApproveMatch[2];
      const shotId = prodSbApproveMatch[3];
      const user = await getAuthUser(req, true);
      const access = authService.checkScriptAccess(user, scriptId, 'Editor');
      if (!access.allowed) return sendJson(res, access.status, { error: access.error });
      const body = await readBody(req);
      const result = storyboardService.approveShot(scriptId, sceneId, shotId, body.status, body.notes, user, access.role);
      return sendJson(res, 200, result);
    }

    const prodSbBatchApproveMatch = pathname.match(/^\/production\/([a-zA-Z0-9_-]+)\/storyboard\/([a-zA-Z0-9_-]+)\/batch-approve$/);
    if (prodSbBatchApproveMatch && method === 'POST') {
      const scriptId = prodSbBatchApproveMatch[1];
      const sceneId = prodSbBatchApproveMatch[2];
      const user = await getAuthUser(req, true);
      const access = authService.checkScriptAccess(user, scriptId, 'Editor');
      if (!access.allowed) return sendJson(res, access.status, { error: access.error });
      const body = await readBody(req);
      const result = storyboardService.batchApproveShots(scriptId, sceneId, body.shotIds, body.status, body.notes, user, access.role);
      return sendJson(res, 200, result);
    }

    // Storyboard Asynchronous Generation Jobs API
    const prodSbJobCreateMatch = pathname.match(/^\/(?:api\/v1|production\/([a-zA-Z0-9_-]+))\/storyboard\/jobs\/generate$/);
    if (prodSbJobCreateMatch && method === 'POST') {
      const user = await getAuthUser(req, true);
      const body = await readBody(req);
      const scriptId = prodSbJobCreateMatch[1] || body.scriptId;
      if (!scriptId) {
        return sendJson(res, 400, { error: 'scriptId is required for storyboard job generation' });
      }
      const access = authService.checkScriptAccess(user, scriptId, 'Editor');
      if (!access.allowed) {
        return sendJson(res, access.status, { error: access.error });
      }
      try {
        const job = storyboardService.createGenerationJob(scriptId, body);
        return sendJson(res, 202, job);
      } catch (err) {
        return sendError(res, err, 400);
      }
    }

    const prodSbJobStatusMatch = pathname.match(/^\/(?:api\/v1|production\/[a-zA-Z0-9_-]+)\/storyboard\/jobs\/([a-zA-Z0-9_.-]+)$/);
    if (prodSbJobStatusMatch && method === 'GET') {
      const user = await getAuthUser(req, true);
      const jobId = prodSbJobStatusMatch[1];
      const job = storyboardService.getGenerationJob(jobId);
      if (!job) {
        return sendJson(res, 404, { error: "Job not found" });
      }
      const access = authService.checkScriptAccess(user, job.scriptId, 'Viewer');
      if (!access.allowed) {
        return sendJson(res, access.status, { error: access.error });
      }
      return sendJson(res, 200, job);
    }

    // Storyboard Signed URL Generation Endpoint (Private Object Storage)
    const prodSbSignedUrlMatch = pathname.match(/^\/production\/([a-zA-Z0-9_-]+)\/storyboard\/signed-url$/);
    if (prodSbSignedUrlMatch && method === 'POST') {
      const scriptId = prodSbSignedUrlMatch[1];
      const user = await authService.verifyAuthToken(req.headers['authorization'], false);
      if (!user) return sendJson(res, 401, { error: 'Authentication required' });
      const access = authService.checkScriptAccess(user, scriptId, 'Viewer');
      if (!access.allowed) {
        return sendJson(res, access.status, { error: access.error });
      }

      const body = await readBody(req);
      if (!body.storagePath) {
        return sendJson(res, 400, { error: "Missing storagePath in request body" });
      }

      // Enforce storage path ownership and reject traversal or cross-project paths
      const pathVal = storyboardService.validateStoragePathOwnership(scriptId, body.storagePath);
      if (!pathVal.valid) {
        return sendJson(res, pathVal.status || 403, { error: pathVal.error });
      }

      try {
        const signedUrl = await storyboardService.createSignedImageUrl(body.storagePath, body.expiresIn || 3600, scriptId);
        if (!signedUrl) {
          return sendJson(res, 404, { error: "Failed to generate signed URL for storage path" });
        }
        return sendJson(res, 200, { success: true, signedUrl, storagePath: body.storagePath, expiresIn: body.expiresIn || 3600 });
      } catch (err) {
        return sendJson(res, 500, { error: err.message });
      }
    }

    // Storyboard Authenticated Image Download Endpoint (Private Storage Proxy)
    const prodSbDownloadMatch = pathname.match(/^\/production\/([a-zA-Z0-9_-]+)\/storyboard\/download$/);
    if (prodSbDownloadMatch && method === 'GET') {
      const scriptId = prodSbDownloadMatch[1];
      const user = await authService.verifyAuthToken(req.headers['authorization'], false);
      if (!user) return sendJson(res, 401, { error: 'Authentication required' });
      const access = authService.checkScriptAccess(user, scriptId, 'Viewer');
      if (!access.allowed) {
        return sendJson(res, access.status, { error: access.error });
      }

      const storagePathParam = url.searchParams.get('storagePath');
      const filenameParam = url.searchParams.get('filename');

      // Reject path traversal on either parameter
      if (storagePathParam && (storagePathParam.includes('..') || storagePathParam.includes('\\'))) {
        return sendJson(res, 400, { error: "Path traversal rejected" });
      }
      if (filenameParam && (filenameParam.includes('..') || filenameParam.includes('/') || filenameParam.includes('\\'))) {
        return sendJson(res, 400, { error: "Path traversal rejected" });
      }

      let resolvedStoragePath = storagePathParam;
      if (resolvedStoragePath) {
        const pathVal = storyboardService.validateStoragePathOwnership(scriptId, resolvedStoragePath);
        if (!pathVal.valid) {
          return sendJson(res, pathVal.status || 403, { error: pathVal.error });
        }
      } else if (filenameParam) {
        const safeBase = path.basename(filenameParam);
        resolvedStoragePath = `storyboards/${scriptId}/${safeBase}`;
        const pathVal = storyboardService.validateStoragePathOwnership(scriptId, resolvedStoragePath);
        if (!pathVal.valid) {
          return sendJson(res, pathVal.status || 403, { error: pathVal.error });
        }
      } else {
        return sendJson(res, 400, { error: "Missing storagePath or filename parameter" });
      }

      const safeFilename = path.basename(resolvedStoragePath);
      let buffer = null;
      let contentType = 'image/jpeg';

      // 1. Try Supabase Storage signed URL
      const signedUrl = await storyboardService.createSignedImageUrl(resolvedStoragePath, 300, scriptId);
      if (signedUrl) {
        try {
          const resp = await fetch(signedUrl);
          if (resp.ok) {
            const ab = await resp.arrayBuffer();
            buffer = Buffer.from(ab);
            contentType = resp.headers.get('content-type') || contentType;
          }
        } catch (_) {}
      }

      // 2. Local fallback scoped strictly to scriptId
      if (!buffer) {
        const baseDir = process.cwd().endsWith('backend') ? path.resolve(process.cwd(), '..') : process.cwd();
        const candidates = [
          path.resolve(baseDir, 'backend', 'data', 'storage', 'storyboard', safeFilename),
          path.resolve(baseDir, 'frontend', 'public', 'assets', 'storyboard', 'generated', safeFilename),
          path.resolve(baseDir, 'assets', 'storyboard', 'generated', safeFilename),
          path.resolve(baseDir, 'frontend', 'public', 'assets', 'storyboard', safeFilename)
        ];
        const found = candidates.find(c => fs.existsSync(c) && fs.statSync(c).isFile());
        if (found) {
          buffer = fs.readFileSync(found);
          const ext = path.extname(found).toLowerCase();
          contentType = ext === '.png' ? 'image/png' : (ext === '.webp' ? 'image/webp' : 'image/jpeg');
        }
      }

      if (!buffer) {
        return sendJson(res, 404, { error: 'Image not found' });
      }

      res.statusCode = 200;
      res.setHeader('Content-Type', contentType);
      res.setHeader('Content-Disposition', `attachment; filename="${safeFilename}"`);
      res.end(buffer);
      return;
    }

    const prodSbGenShotMatch = pathname.match(/^\/production\/([a-zA-Z0-9_-]+)\/storyboard\/generate-shot$/);
    if (prodSbGenShotMatch && method === 'POST') {
      const scriptId = prodSbGenShotMatch[1];
      const user = await authService.verifyAuthToken(req.headers['authorization'], false);
      if (!user) return sendJson(res, 401, { error: 'Authentication required' });
      const access = authService.checkScriptAccess(user, scriptId, 'Editor');
      if (!access.allowed) {
        return sendJson(res, access.status, { error: access.error });
      }
      const body = await readBody(req);
      try {
        const result = await storyboardService.generateShotImage({ ...body, scriptId });
        return sendJson(res, 200, result);
      } catch (err) {
        return sendJson(res, 400, { error: err.message, provider: body.provider });
      }
    }

    const prodSbGenSeqMatch = pathname.match(/^\/production\/([a-zA-Z0-9_-]+)\/storyboard\/generate-sequence$/);
    if (prodSbGenSeqMatch && method === 'POST') {
      const scriptId = prodSbGenSeqMatch[1];
      const user = await authService.verifyAuthToken(req.headers['authorization'], false);
      if (!user) return sendJson(res, 401, { error: 'Authentication required' });
      const access = authService.checkScriptAccess(user, scriptId, 'Editor');
      if (!access.allowed) {
        return sendJson(res, access.status, { error: access.error });
      }
      const body = await readBody(req);
      try {
        const result = await storyboardService.generateSceneSequence(scriptId, body.sceneId, body);
        return sendJson(res, 200, result);
      } catch (err) {
        return sendJson(res, 400, { error: err.message, provider: body.provider });
      }
    }

    // Storyboard Image Upload Endpoint
    const prodSbUploadMatch = pathname.match(/^\/production\/([a-zA-Z0-9_-]+)\/storyboard\/upload$/);
    if (prodSbUploadMatch && method === 'POST') {
      const scriptId = prodSbUploadMatch[1];
      const user = await authService.verifyAuthToken(req.headers['authorization'], false);
      if (!user) return sendJson(res, 401, { error: 'Authentication required' });
      const access = authService.checkScriptAccess(user, scriptId, 'Editor');
      if (!access.allowed) {
        return sendJson(res, access.status, { error: access.error });
      }
      const body = await readBody(req);
      if (!body.imageData) {
        return sendJson(res, 400, { error: "Missing imageData in request body" });
      }
      try {
        const base64Data = body.imageData.replace(/^data:image\/[a-z]+;base64,/, '');
        const buf = Buffer.from(base64Data, 'base64');
        const result = await storyboardService.uploadShotImage(buf, body.extension || 'jpg', scriptId);
        return sendJson(res, 200, result);
      } catch (err) {
        return sendJson(res, 400, { error: err.message });
      }
    }

    // Persistent Storyboard Images Serving (Authenticated & Project-Scoped)
    const prodSbImgMatch = pathname.match(/^\/(?:production\/storyboard\/images|(?:api\/)?v1\/storage\/storyboard)\/([a-zA-Z0-9_.-]+)$/);
    if (prodSbImgMatch && method === 'GET') {
      const filename = prodSbImgMatch[1];
      const queryToken = url.searchParams.get('token');
      const user = queryToken
        ? await authService.verifyAuthToken(`Bearer ${queryToken}`, false)
        : await getAuthUser(req, true);

      if (!user) {
        return sendJson(res, 401, { error: 'Authentication required to access storyboard images' });
      }

      const owningScripts = storyboardService.getScriptsOwningAsset(filename);
      const requestedScriptId = url.searchParams.get('scriptId');
      const scriptsToCheck = owningScripts.length > 0
        ? owningScripts
        : (requestedScriptId ? [requestedScriptId] : []);

      if (scriptsToCheck.length === 0) {
        return sendJson(res, 403, { error: 'Access denied: Unable to verify image project ownership' });
      }

      const hasAccess = scriptsToCheck.some(sid => authService.checkScriptAccess(user, sid, 'Viewer').allowed);
      if (!hasAccess) {
        return sendJson(res, 403, { error: 'Access denied: You are not authorized to view this storyboard image' });
      }

      const baseDir = process.cwd().endsWith('backend') ? path.resolve(process.cwd(), '..') : process.cwd();
      const candidates = [
        path.resolve(baseDir, 'backend', 'data', 'storage', 'storyboard', filename),
        path.resolve(baseDir, 'frontend', 'public', 'assets', 'storyboard', 'generated', filename),
        path.resolve(baseDir, 'assets', 'storyboard', 'generated', filename)
      ];
      let found = candidates.find(c => fs.existsSync(c) && fs.statSync(c).isFile());
      if (!found) {
        found = await storyboardService.recoverMissingImage(filename);
      }
      if (found) {
        const ext = path.extname(found).toLowerCase();
        const mimeTypes = {
          '.jpg': 'image/jpeg',
          '.jpeg': 'image/jpeg',
          '.png': 'image/png',
          '.webp': 'image/webp'
        };
        res.statusCode = 200;
        res.setHeader('Content-Type', mimeTypes[ext] || 'image/jpeg');
        res.setHeader('Cache-Control', 'private, max-age=3600');
        fs.createReadStream(found).pipe(res);
        return;
      }
      return sendJson(res, 404, { error: `Image not found: ${filename}` });
    }

    // Static assets serving
    const cleanAssetPath = pathname.replace(/^\/?(Scriptora\/)?assets\//, '');
    if (pathname.includes('/assets/')) {
      const candidates = [
        path.resolve('frontend/public/assets', cleanAssetPath),
        path.resolve('assets', cleanAssetPath),
        path.resolve('frontend/dist/assets', cleanAssetPath)
      ];
      const found = candidates.find(c => fs.existsSync(c) && fs.statSync(c).isFile());
      if (found) {
        const ext = path.extname(found).toLowerCase();
        const mimeTypes = {
          '.jpg': 'image/jpeg',
          '.jpeg': 'image/jpeg',
          '.png': 'image/png',
          '.svg': 'image/svg+xml',
          '.webp': 'image/webp',
          '.gif': 'image/gif',
          '.css': 'text/css',
          '.js': 'application/javascript'
        };
        res.statusCode = 200;
        res.setHeader('Content-Type', mimeTypes[ext] || 'application/octet-stream');
        res.setHeader('Cache-Control', 'public, max-age=86400');
        fs.createReadStream(found).pipe(res);
        return;
      }
    }

    // 404
    return sendJson(res, 404, { error: `Endpoint not found: ${method} ${pathname}` });
  } catch (err) {
    if (err?.status && err.status >= 400 && err.status < 500) {
      if (err.status === 401 || err.status === 403) {
        emitStructuredLog('warn', 'auth_or_access_denied', { requestId, method, pathname, status: err.status });
      }
      return sendError(res, err, err.status);
    }
    if (err?.status === 503) {
      emitStructuredLog('error', 'service_persistence_unavailable', { requestId, method, pathname, code: err.code || 'SERVICE_UNAVAILABLE', error: err.message });
      return sendJson(res, 503, { error: err.message, code: err.code || 'SERVICE_UNAVAILABLE', requestId });
    }
    emitStructuredLog('error', 'unhandled_route_error', {
      requestId,
      method,
      pathname,
      error: err?.message || 'Internal Server Error'
    });
    return sendJson(res, 500, { error: "Internal Server Error", requestId });
  }
});

server.on('error', (err) => {
  console.error('[SCRIPTORA Backend] Server startup error:', err.message);
  if (err.code === 'EADDRINUSE') {
    console.error(`[SCRIPTORA Backend] Fatal: Port ${PORT} is already in use.`);
  }
  process.exit(1);
});

export function startServer(port = PORT, host = '0.0.0.0') {
  if (process.env.NODE_ENV === 'production') {
    if (!process.env.JWT_SECRET || process.env.JWT_SECRET.length < 16) {
      emitStructuredLog('error', 'startup_config_invalid', { reason: 'JWT_SECRET missing or < 16 chars in production' });
      process.exit(1);
    }
    ensureDbReady()
      .then(async () => {
        const dur = await verifyDurablePersistence();
        if (!dur.ok) {
          emitStructuredLog('error', 'startup_durable_persistence_unavailable', { mode: dur.mode, reason: dur.reason });
        } else {
          emitStructuredLog('info', 'startup_durable_persistence_ready', { mode: dur.mode });
        }
      })
      .catch((err) => {
        emitStructuredLog('error', 'startup_db_check_failed', { error: err?.message });
        process.exit(1);
      });
  }
  return server.listen(port, host, () => {
    emitStructuredLog('info', 'server_started', { host, port, node: process.version, pid: process.pid });
  });
}

process.on('unhandledRejection', (reason) => {
  emitStructuredLog('error', 'unhandled_rejection', { error: reason?.message || String(reason) });
});

process.on('uncaughtException', (err) => {
  emitStructuredLog('error', 'uncaught_exception', { error: err?.message || String(err) });
});

// Graceful termination handling for container platforms like Render
process.on('SIGTERM', () => {
  console.log('[SCRIPTORA Backend] Received SIGTERM, shutting down gracefully...');
  server.close(() => process.exit(0));
});

process.on('SIGINT', () => {
  console.log('[SCRIPTORA Backend] Received SIGINT, exiting...');
  server.close(() => process.exit(0));
});

// Auto-start if executed directly
if (process.argv[1] && (process.argv[1].endsWith('server.js') || process.argv[1].endsWith('server'))) {
  startServer(PORT, '0.0.0.0');
}
