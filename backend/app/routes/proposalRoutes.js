import * as authService from '../auth/authService.js';
import * as proposalService from '../services/proposalService.js';
import { sendJson, readBody, getAuthUser } from '../utils/http.js';

export async function handleProposalRoutes({ req, res, pathname, method }) {
  // 11b. COLLABORATOR PROPOSALS & OFFICIAL REVISION HISTORY
  const proposalsListMatch = pathname.match(/^\/scripts\/([a-zA-Z0-9_-]+)\/proposals$/);
  if (proposalsListMatch && method === 'GET') {
    const scriptId = proposalsListMatch[1];
    const user = await getAuthUser(req, true);
    const access = authService.checkScriptAccess(user, scriptId, 'Viewer');
    if (!access.allowed) { sendJson(res, access.status, { error: access.error }); return true; }
    sendJson(res, 200, proposalService.listProposals(scriptId, user));
    return true;
  }

  const proposalAutoSaveMatch = pathname.match(/^\/scripts\/([a-zA-Z0-9_-]+)\/proposals\/auto-save$/);
  if (proposalAutoSaveMatch && method === 'POST') {
    const scriptId = proposalAutoSaveMatch[1];
    const user = await getAuthUser(req, true);
    const access = authService.checkScriptAccess(user, scriptId, 'Editor');
    if (!access.allowed) { sendJson(res, access.status, { error: access.error }); return true; }
    const body = await readBody(req);
    const opId = req.headers['x-idempotency-key'] || body?.operationId || null;
    const result = await proposalService.saveAutoPendingProposal(scriptId, user, { ...body, operationId: opId });
    sendJson(res, 200, result);
    return true;
  }

  const proposalDraftMatch = pathname.match(/^\/scripts\/([a-zA-Z0-9_-]+)\/proposals\/draft$/);
  if (proposalDraftMatch && method === 'POST') {
    const scriptId = proposalDraftMatch[1];
    const user = await getAuthUser(req, true);
    const access = authService.checkScriptAccess(user, scriptId, 'Editor');
    if (!access.allowed) { sendJson(res, access.status, { error: access.error }); return true; }
    const body = await readBody(req);
    const draft = await proposalService.saveProposalDraft(scriptId, user, body);
    sendJson(res, 200, { proposal: draft });
    return true;
  }

  const proposalDetailMatch = pathname.match(/^\/scripts\/([a-zA-Z0-9_-]+)\/proposals\/([a-zA-Z0-9_-]+)$/);
  if (proposalDetailMatch && method === 'GET') {
    const scriptId = proposalDetailMatch[1];
    const proposalId = proposalDetailMatch[2];
    const user = await getAuthUser(req, true);
    const access = authService.checkScriptAccess(user, scriptId, 'Viewer');
    if (!access.allowed) { sendJson(res, access.status, { error: access.error }); return true; }
    const proposal = proposalService.getProposalDetail(scriptId, proposalId, user);
    sendJson(res, 200, { proposal });
    return true;
  }

  const proposalActionMatch = pathname.match(/^\/scripts\/([a-zA-Z0-9_-]+)\/proposals\/([a-zA-Z0-9_-]+)\/(submit|withdraw|accept|reject|revise)$/);
  if (proposalActionMatch && method === 'POST') {
    const scriptId = proposalActionMatch[1];
    const proposalId = proposalActionMatch[2];
    const action = proposalActionMatch[3];
    const user = await getAuthUser(req, true);
    const requiredRole = (action === 'accept' || action === 'reject') ? 'Owner' : 'Editor';
    const access = authService.checkScriptAccess(user, scriptId, requiredRole);
    if (!access.allowed) { sendJson(res, access.status, { error: access.error }); return true; }
    const body = await readBody(req).catch(() => ({}));
    const opId = req.headers['x-idempotency-key'] || body?.operationId || null;

    if (action === 'submit') {
      sendJson(res, 200, await proposalService.submitProposal(scriptId, proposalId, user, { ...body, operationId: opId }));
      return true;
    }
    if (action === 'withdraw') {
      sendJson(res, 200, await proposalService.withdrawProposal(scriptId, proposalId, user));
      return true;
    }
    if (action === 'accept') {
      sendJson(res, 200, await proposalService.acceptProposal(scriptId, proposalId, user, { ...body, operationId: opId }));
      return true;
    }
    if (action === 'reject') {
      sendJson(res, 200, await proposalService.rejectProposal(scriptId, proposalId, user, { ...body, operationId: opId }));
      return true;
    }
    if (action === 'revise') {
      const draft = await proposalService.createRevisedDraft(scriptId, proposalId, user);
      sendJson(res, 201, { proposal: draft });
      return true;
    }
  }

  const revisionsTrashGetMatch = pathname.match(/^\/scripts\/([a-zA-Z0-9_-]+)\/revisions\/trash$/);
  if (revisionsTrashGetMatch && method === 'GET') {
    const scriptId = revisionsTrashGetMatch[1];
    const user = await getAuthUser(req, true);
    const access = authService.checkScriptAccess(user, scriptId, 'Viewer');
    if (!access.allowed) { sendJson(res, access.status, { error: access.error }); return true; }
    sendJson(res, 200, proposalService.listTrashedOfficialRevisions(scriptId, user));
    return true;
  }

  if (revisionsTrashGetMatch && method === 'POST') {
    const scriptId = revisionsTrashGetMatch[1];
    const user = await getAuthUser(req, true);
    const access = authService.checkScriptAccess(user, scriptId, 'Viewer');
    if (!access.allowed) { sendJson(res, access.status, { error: access.error }); return true; }
    const body = await readBody(req);
    sendJson(res, 200, await proposalService.trashOfficialRevisions(scriptId, body?.revisions || [], user));
    return true;
  }

  const revisionsTrashRestoreMatch = pathname.match(/^\/scripts\/([a-zA-Z0-9_-]+)\/revisions\/trash\/restore$/);
  if (revisionsTrashRestoreMatch && method === 'POST') {
    const scriptId = revisionsTrashRestoreMatch[1];
    const user = await getAuthUser(req, true);
    const access = authService.checkScriptAccess(user, scriptId, 'Viewer');
    if (!access.allowed) { sendJson(res, access.status, { error: access.error }); return true; }
    const body = await readBody(req);
    sendJson(res, 200, await proposalService.restoreTrashedOfficialRevisions(scriptId, body?.revisions || [], user));
    return true;
  }

  const revisionsTrashDeleteMatch = pathname.match(/^\/scripts\/([a-zA-Z0-9_-]+)\/revisions\/trash\/delete$/);
  if (revisionsTrashDeleteMatch && method === 'POST') {
    const scriptId = revisionsTrashDeleteMatch[1];
    const user = await getAuthUser(req, true);
    const access = authService.checkScriptAccess(user, scriptId, 'Viewer');
    if (!access.allowed) { sendJson(res, access.status, { error: access.error }); return true; }
    const body = await readBody(req);
    sendJson(res, 200, await proposalService.permanentlyDeleteTrashedRevisions(scriptId, body?.revisions || [], user));
    return true;
  }

  const revisionsListMatch = pathname.match(/^\/scripts\/([a-zA-Z0-9_-]+)\/revisions$/);
  if (revisionsListMatch && method === 'GET') {
    const scriptId = revisionsListMatch[1];
    const user = await getAuthUser(req, true);
    const access = authService.checkScriptAccess(user, scriptId, 'Viewer');
    if (!access.allowed) { sendJson(res, access.status, { error: access.error }); return true; }
    sendJson(res, 200, proposalService.listOfficialRevisions(scriptId, user));
    return true;
  }

  const revisionDetailMatch = pathname.match(/^\/scripts\/([a-zA-Z0-9_-]+)\/revisions\/(\d+)$/);
  if (revisionDetailMatch && method === 'GET') {
    const scriptId = revisionDetailMatch[1];
    const revNum = Number(revisionDetailMatch[2]);
    const user = await getAuthUser(req, true);
    const access = authService.checkScriptAccess(user, scriptId, 'Viewer');
    if (!access.allowed) { sendJson(res, access.status, { error: access.error }); return true; }
    const revision = proposalService.getOfficialRevisionSnapshot(scriptId, revNum, user);
    sendJson(res, 200, { revision });
    return true;
  }

  const revisionRestoreMatch = pathname.match(/^\/scripts\/([a-zA-Z0-9_-]+)\/revisions\/(\d+)\/restore$/);
  if (revisionRestoreMatch && method === 'POST') {
    const scriptId = revisionRestoreMatch[1];
    const revNum = Number(revisionRestoreMatch[2]);
    const user = await getAuthUser(req, true);
    const access = authService.checkScriptAccess(user, scriptId, 'Owner');
    if (!access.allowed) { sendJson(res, access.status, { error: access.error }); return true; }
    const body = await readBody(req).catch(() => ({}));
    const result = await proposalService.restoreOfficialRevision(scriptId, revNum, user, body);
    sendJson(res, 200, result);
    return true;
  }

  return false;
}
