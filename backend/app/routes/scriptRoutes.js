import * as authService from '../auth/authService.js';
import * as scriptService from '../services/scriptService.js';
import * as screenplayService from '../services/screenplayService.js';
import * as pdfImportService from '../services/pdfImportService.js';
import * as intelligenceService from '../services/intelligenceService.js';
import * as proposalService from '../services/proposalService.js';
import { db, persistScriptState } from '../models/db.js';
import { sendJson, sendError, readBody, readBinaryBody, getAuthUser } from '../utils/http.js';

export async function handleScriptRoutes({ req, res, url, pathname, method }) {
  // 2. SCRIPTS & PDF IMPORT
  if (pathname === '/scripts/import-pdf/parse' && method === 'POST') {
    const user = await getAuthUser(req, false) || (process.env.NODE_ENV === 'test' && !process.env.STRICT_AUTH && { id: 'test-user', uid: 'test-user', name: 'Test User', email: 'test@scriptora.studio' });
    if (!user) {
      sendJson(res, 401, { error: 'Authentication required to import a screenplay PDF' });
      return true;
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
          sendJson(res, 400, { error: 'Invalid JSON payload for PDF import.' });
          return true;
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
      sendJson(res, 200, preview);
    } catch (err) {
      sendError(res, err, err.status || 400);
    }
    return true;
  }

  if (pathname === '/scripts/import-pdf/confirm' && method === 'POST') {
    const user = await getAuthUser(req, false) || (process.env.NODE_ENV === 'test' && !process.env.STRICT_AUTH && { id: 'test-user', uid: 'test-user', name: 'Test User', email: 'test@scriptora.studio' });
    if (!user) {
      sendJson(res, 401, { error: 'Authentication required to create imported screenplay' });
      return true;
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
      sendJson(res, 201, result);
    } catch (err) {
      sendError(res, err, err.status || 400);
    }
    return true;
  }

  if (pathname === '/scripts/import-pdf/cancel' && method === 'POST') {
    const user = await getAuthUser(req, false) || (process.env.NODE_ENV === 'test' && !process.env.STRICT_AUTH && { id: 'test-user', uid: 'test-user', name: 'Test User', email: 'test@scriptora.studio' });
    if (!user) {
      sendJson(res, 401, { error: 'Authentication required' });
      return true;
    }
    const body = await readBody(req);
    const result = pdfImportService.cancelPdfImportSession(body.previewToken, user.id);
    sendJson(res, 200, result);
    return true;
  }

  if (pathname === '/scripts/recycle-bin' && method === 'GET') {
    const user = await getAuthUser(req, false) || (process.env.NODE_ENV === 'test' && !process.env.STRICT_AUTH && { id: 'test-user', uid: 'test-user', email: 'test@scriptora.studio' });
    if (!user) {
      sendJson(res, 401, { error: 'Authentication required to view Workspace Recycle Bin' });
      return true;
    }
    sendJson(res, 200, { items: scriptService.getScriptRecycleBinForUser(user) });
    return true;
  }

  if (pathname === '/scripts/recycle-bin/restore-all' && method === 'POST') {
    const user = await getAuthUser(req, false) || (process.env.NODE_ENV === 'test' && !process.env.STRICT_AUTH && { id: 'test-user', uid: 'test-user', email: 'test@scriptora.studio' });
    if (!user) {
      sendJson(res, 401, { error: 'Authentication required to restore Workspace Recycle Bin' });
      return true;
    }
    const result = scriptService.restoreAllScriptsForUser(user);
    sendJson(res, 200, { success: true, ...result });
    return true;
  }

  if (pathname === '/scripts/recycle-bin/bulk-delete' && method === 'POST') {
    const user = await getAuthUser(req, true);
    if (!user) { sendJson(res, 401, { error: 'Authentication required' }); return true; }
    const body = await readBody(req);
    const scriptIds = Array.isArray(body?.scriptIds) ? body.scriptIds : [];
    for (const sid of scriptIds) {
      const access = authService.checkScriptAccess(user, sid, 'Owner');
      if (!access.allowed && access.status !== 404) {
        sendJson(res, access.status, { error: access.error });
        return true;
      }
    }
    const result = scriptService.bulkDeleteScriptsForUser(user, scriptIds);
    sendJson(res, 200, { success: true, ...result });
    return true;
  }

  if (pathname === '/scripts/recycle-bin/empty' && method === 'POST') {
    const user = await getAuthUser(req, false) || (process.env.NODE_ENV === 'test' && !process.env.STRICT_AUTH && { id: 'test-user', uid: 'test-user', email: 'test@scriptora.studio' });
    if (!user) {
      sendJson(res, 401, { error: 'Authentication required to empty Workspace Recycle Bin' });
      return true;
    }
    const result = scriptService.emptyScriptRecycleBinForUser(user);
    sendJson(res, 200, { success: true, ...result });
    return true;
  }

  const scriptRbItemMatch = pathname.match(/^\/scripts\/recycle-bin\/([a-zA-Z0-9_-]+)$/);
  if (scriptRbItemMatch && method === 'DELETE') {
    const id = scriptRbItemMatch[1];
    const user = await getAuthUser(req, true);
    const access = authService.checkScriptAccess(user, id, 'Owner');
    if (!access.allowed) { sendJson(res, access.status, { error: access.error }); return true; }
    const deleted = scriptService.permanentlyDeleteScript(id);
    if (!deleted) { sendJson(res, 404, { error: 'Recycled script not found' }); return true; }
    sendJson(res, 200, { success: true, permanentlyDeletedId: id });
    return true;
  }

  const scriptRbRestoreMatch = pathname.match(/^\/scripts\/([a-zA-Z0-9_-]+)\/recycle-bin\/restore$/);
  if (scriptRbRestoreMatch && method === 'POST') {
    const id = scriptRbRestoreMatch[1];
    const user = await getAuthUser(req, true);
    const access = authService.checkScriptAccess(user, id, 'Owner');
    if (!access.allowed) { sendJson(res, access.status, { error: access.error }); return true; }
    const result = scriptService.restoreScriptEcosystem(id, user, { restoreChildren: true });
    if (!result?.script) { sendJson(res, 404, { error: 'Recycled script not found' }); return true; }
    sendJson(res, 200, { success: true, script: result.script, restoredCounts: result.restoredCounts });
    return true;
  }

  if (pathname === '/scripts' && method === 'GET') {
    const user = await getAuthUser(req, false);
    if (!user) {
      if (process.env.NODE_ENV === 'test' && !process.env.STRICT_AUTH) {
        const testUser = { id: 'test-user', uid: 'test-user', email: 'test@scriptora.studio' };
        sendJson(res, 200, { scripts: scriptService.getScriptsForUser(testUser) });
        return true;
      }
      sendJson(res, 401, { error: 'Authentication required to access screenplays' });
      return true;
    }
    sendJson(res, 200, { scripts: scriptService.getScriptsForUser(user) });
    return true;
  }

  if (pathname === '/scripts' && method === 'POST') {
    const user = await getAuthUser(req, false) || (process.env.NODE_ENV === 'test' && !process.env.STRICT_AUTH && { id: 'test-user', uid: 'test-user', name: 'Test User', email: 'test@scriptora.studio' });
    if (!user) {
      sendJson(res, 401, { error: 'Authentication required to create a screenplay' });
      return true;
    }
    const body = await readBody(req);
    try {
      const newScript = scriptService.createScript(body, user);
      await persistScriptState(newScript.id, { throwOnError: true });
      sendJson(res, 201, { script: newScript });
    } catch (err) {
      sendJson(res, 400, { error: err.message });
    }
    return true;
  }

  const scriptMatch = pathname.match(/^\/scripts\/([a-zA-Z0-9_-]+)$/);
  if (scriptMatch) {
    const id = scriptMatch[1];
    if (method === 'GET') {
      const user = await getAuthUser(req, true);
      const access = authService.checkScriptAccess(user, id, 'Viewer');
      if (!access.allowed) { sendJson(res, access.status, { error: access.error }); return true; }
      const script = scriptService.getScript(id);
      if (!script) { sendJson(res, 404, { error: 'Script not found' }); return true; }
      sendJson(res, 200, { script });
      return true;
    }
    if (method === 'PUT') {
      const user = await getAuthUser(req, true);
      const access = authService.checkScriptAccess(user, id, 'Editor');
      if (!access.allowed) { sendJson(res, access.status, { error: access.error }); return true; }
      const body = await readBody(req);
      const updated = scriptService.updateScript(id, body);
      if (updated) await persistScriptState(id, { throwOnError: true });
      sendJson(res, 200, { script: updated });
      return true;
    }
    if (method === 'DELETE') {
      const user = await getAuthUser(req, true);
      const access = authService.checkScriptAccess(user, id, 'Owner');
      if (!access.allowed) { sendJson(res, access.status, { error: access.error }); return true; }
      const permanent = url.searchParams.get('permanent') === 'true';
      const ok = scriptService.deleteScript(id, { permanent, user });
      if (!ok) { sendJson(res, 404, { error: 'Script not found' }); return true; }
      if (!permanent) await persistScriptState(id, { throwOnError: true });
      sendJson(res, 200, { success: true, softDeleted: !permanent, permanentlyDeleted: permanent });
      return true;
    }
  }

  const currentDraftMatch = pathname.match(/^\/scripts\/([a-zA-Z0-9_-]+)\/current-draft$/);
  if (currentDraftMatch && method === 'POST') {
    const user = await getAuthUser(req, true);
    const access = authService.checkScriptAccess(user, currentDraftMatch[1], 'Editor');
    if (!access.allowed) { sendJson(res, access.status, { error: access.error }); return true; }
    const script = scriptService.setCurrentDraft(currentDraftMatch[1], user);
    if (!script) { sendJson(res, 404, { error: 'Script not found' }); return true; }
    sendJson(res, 200, { script });
    return true;
  }

  const dupMatch = pathname.match(/^\/scripts\/([a-zA-Z0-9_-]+)\/duplicate$/);
  if (dupMatch && method === 'POST') {
    const user = await getAuthUser(req, true);
    const access = authService.checkScriptAccess(user, dupMatch[1], 'Editor');
    if (!access.allowed) { sendJson(res, access.status, { error: access.error }); return true; }
    const dup = scriptService.duplicateScript(dupMatch[1], user);
    sendJson(res, 201, { script: dup });
    return true;
  }

  const archMatch = pathname.match(/^\/scripts\/([a-zA-Z0-9_-]+)\/archive$/);
  if (archMatch && (method === 'PUT' || method === 'POST')) {
    const user = await getAuthUser(req, true);
    const access = authService.checkScriptAccess(user, archMatch[1], 'Owner');
    if (!access.allowed) { sendJson(res, access.status, { error: access.error }); return true; }
    const arch = scriptService.archiveScript(archMatch[1]);
    sendJson(res, 200, { script: arch });
    return true;
  }

  const restMatch = pathname.match(/^\/scripts\/([a-zA-Z0-9_-]+)\/restore$/);
  if (restMatch && (method === 'PUT' || method === 'POST')) {
    const user = await getAuthUser(req, true);
    const access = authService.checkScriptAccess(user, restMatch[1], 'Owner');
    if (!access.allowed) { sendJson(res, access.status, { error: access.error }); return true; }
    const rest = scriptService.restoreScript(restMatch[1]);
    sendJson(res, 200, { script: rest });
    return true;
  }

  // 3. SCREENPLAY
  const screenplayMatch = pathname.match(/^\/screenplay\/([a-zA-Z0-9_-]+)$/);
  if (screenplayMatch) {
    const id = screenplayMatch[1];
    if (method === 'GET') {
      const user = await getAuthUser(req, true);
      const access = authService.checkScriptAccess(user, id, 'Viewer');
      if (!access.allowed) { sendJson(res, access.status, { error: access.error }); return true; }
      sendJson(res, 200, { screenplay: screenplayService.getScreenplay(id) });
      return true;
    }
    if (method === 'PUT' || method === 'POST') {
      const user = await getAuthUser(req, true);
      const ownerAccess = authService.checkScriptAccess(user, id, 'Owner');
      if (!ownerAccess.allowed) {
        const editorAccess = authService.checkScriptAccess(user, id, 'Editor');
        if (editorAccess.allowed) {
          sendJson(res, 403, {
            error: 'Editors must save changes as a proposal draft rather than overwriting the official screenplay.',
            code: 'EDITOR_PROPOSAL_REQUIRED'
          });
          return true;
        }
        sendJson(res, ownerAccess.status, { error: ownerAccess.error });
        return true;
      }
      const body = await readBody(req);
      try {
        const e2eeEnabled = Boolean(db.e2ee?.[id]?.enabled);
        const encPayload = body?.encryptedPayload || body?.screenplay?.encryptedPayload || null;
        let saveBody = body;
        if (e2eeEnabled) {
          if (!encPayload || typeof encPayload !== 'object' || typeof encPayload.ciphertext !== 'string' || !encPayload.ciphertext.trim() || typeof encPayload.iv !== 'string' || !encPayload.iv.trim()) {
            sendJson(res, 400, { error: 'Valid encrypted payload (ciphertext and iv) is required when E2EE is enabled for this screenplay.' });
            return true;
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
        sendJson(res, 200, { success: true, screenplay: updated });
      } catch (err) {
        if (err?.status === 409) {
          sendJson(res, 409, {
            error: err.message,
            conflictReason: err.conflictReason || 'STALE_REVISION',
            serverRevision: err.serverRevision,
            serverUpdatedAt: err.serverUpdatedAt,
            serverScreenplay: err.serverScreenplay
          });
          return true;
        }
        throw err;
      }
      return true;
    }
  }

  const screenplayLintMatch = pathname.match(/^\/screenplay\/([a-zA-Z0-9_-]+)\/lint$/);
  if (screenplayLintMatch && method === 'POST') {
    const id = screenplayLintMatch[1];
    const user = await getAuthUser(req, true);
    const access = authService.checkScriptAccess(user, id, 'Viewer');
    if (!access.allowed) { sendJson(res, access.status, { error: access.error }); return true; }
    const body = await readBody(req);
    if (body.content !== undefined && typeof body.content !== 'string') {
      sendJson(res, 400, { error: 'content must be a string when provided.' });
      return true;
    }
    const lintReport = intelligenceService.lintScreenplayById(id, {
      format: body.format || 'auto',
      content: body.content !== undefined ? body.content : null
    });
    sendJson(res, 200, lintReport);
    return true;
  }

  // 4. VERSIONS
  const versionsMatch = pathname.match(/^\/versions\/([a-zA-Z0-9_-]+)$/);
  if (versionsMatch) {
    const id = versionsMatch[1];
    const user = await getAuthUser(req, true);
    const access = authService.checkScriptAccess(user, id, method === 'GET' ? 'Viewer' : 'Editor');
    if (!access.allowed) { sendJson(res, access.status, { error: access.error }); return true; }
    if (method === 'GET') {
      sendJson(res, 200, { versions: db.versions[id] || [] });
      return true;
    }
    if (method === 'POST') {
      const body = await readBody(req);
      if (!db.versions[id]) db.versions[id] = [];
      const newV = {
        id: `v-${Date.now()}`,
        name: body.name || `Draft ${db.versions[id].length + 1}.0`,
        tag: 'Milestone Snapshot',
        timestamp: 'Just now',
        author: user?.initials || (user?.name || 'SW').slice(0, 2).toUpperCase(),
        stats: `${body.pageCount || 0} pages · ${body.wordCount || 0} words`,
        notes: body.notes || 'Point-in-time snapshot.',
        isCurrent: true
      };
      db.versions[id].forEach(v => { v.isCurrent = false; });
      db.versions[id].unshift(newV);
      persistScriptState(id);
      sendJson(res, 201, { version: newV });
      return true;
    }
  }

  return false;
}
