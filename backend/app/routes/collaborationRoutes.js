import * as authService from '../auth/authService.js';
import * as scriptService from '../services/scriptService.js';
import * as collaborationService from '../services/collaborationService.js';
import { sendJson, sendError, readBody, getAuthUser } from '../utils/http.js';

export async function handleCollaborationRoutes({ req, res, pathname, method }) {
  // 5. COLLABORATORS & ROLE MANAGEMENT
  if (pathname === '/collaborators' && method === 'GET') {
    const user = await getAuthUser(req, true);
    if (!user) { sendJson(res, 401, { error: 'Authentication required' }); return true; }
    const userScripts = scriptService.getScriptsForUser(user);
    const collaborators = userScripts.flatMap(s => collaborationService.getCollaborators(s.id));
    sendJson(res, 200, { collaborators });
    return true;
  }

  const collabPermMatch = pathname.match(/^\/collaborators\/([a-zA-Z0-9_-]+)\/permissions$/);
  if (collabPermMatch && method === 'GET') {
    const user = await getAuthUser(req, true);
    if (!user) { sendJson(res, 401, { error: 'Authentication required' }); return true; }
    const access = authService.checkScriptAccess(user, collabPermMatch[1], 'Viewer');
    if (!access.allowed) { sendJson(res, access.status, { error: access.error }); return true; }
    sendJson(res, 200, collaborationService.getUserPermissions(collabPermMatch[1], user));
    return true;
  }

  const collabSecLogMatch = pathname.match(/^\/collaborators\/([a-zA-Z0-9_-]+)\/security-activity$/);
  if (collabSecLogMatch && method === 'GET') {
    const user = await getAuthUser(req, true);
    const access = authService.checkScriptAccess(user, collabSecLogMatch[1], 'Viewer');
    if (!access.allowed) { sendJson(res, access.status, { error: access.error }); return true; }
    sendJson(res, 200, { activity: collaborationService.getSecurityActivity(collabSecLogMatch[1]) });
    return true;
  }

  const collabInvitesMatch = pathname.match(/^\/collaborators\/([a-zA-Z0-9_-]+)\/invitations$/);
  if (collabInvitesMatch && method === 'GET') {
    const user = await getAuthUser(req, true);
    const access = authService.checkScriptAccess(user, collabInvitesMatch[1], 'Viewer');
    if (!access.allowed) { sendJson(res, access.status, { error: access.error }); return true; }
    sendJson(res, 200, { invitations: collaborationService.getInvitations(collabInvitesMatch[1]) });
    return true;
  }

  const collabInvResendMatch = pathname.match(/^\/collaborators\/([a-zA-Z0-9_-]+)\/invitations\/([a-zA-Z0-9_-]+)\/resend$/);
  if (collabInvResendMatch && method === 'POST') {
    const [, scriptId, inviteId] = collabInvResendMatch;
    const user = await getAuthUser(req, true);
    const access = authService.checkScriptAccess(user, scriptId, 'Owner');
    if (!access.allowed) { sendJson(res, access.status, { error: access.error }); return true; }
    try {
      const result = collaborationService.resendInvitation(scriptId, inviteId, user);
      sendJson(res, 200, { invitation: result });
    } catch (err) {
      sendError(res, err, 400);
    }
    return true;
  }

  const collabInvRevokeMatch = pathname.match(/^\/collaborators\/([a-zA-Z0-9_-]+)\/invitations\/([a-zA-Z0-9_-]+)$/);
  if (collabInvRevokeMatch && method === 'DELETE') {
    const [, scriptId, inviteId] = collabInvRevokeMatch;
    const user = await getAuthUser(req, true);
    const access = authService.checkScriptAccess(user, scriptId, 'Owner');
    if (!access.allowed) { sendJson(res, access.status, { error: access.error }); return true; }
    try {
      const result = collaborationService.revokeInvitation(scriptId, inviteId, user);
      sendJson(res, 200, { success: result });
    } catch (err) {
      sendError(res, err, 400);
    }
    return true;
  }

  const collabReqsMatch = pathname.match(/^\/collaborators\/([a-zA-Z0-9_-]+)\/requests$/);
  if (collabReqsMatch && method === 'GET') {
    const user = await getAuthUser(req, true);
    const access = authService.checkScriptAccess(user, collabReqsMatch[1], 'Owner');
    if (!access.allowed) { sendJson(res, access.status, { error: access.error }); return true; }
    sendJson(res, 200, { requests: collaborationService.getAccessRequests(collabReqsMatch[1]) });
    return true;
  }

  const approveReqMatch = pathname.match(/^\/collaborators\/([a-zA-Z0-9_-]+)\/requests\/([a-zA-Z0-9_-]+)\/approve$/);
  if (approveReqMatch && method === 'POST') {
    const [, scriptId, requestId] = approveReqMatch;
    const user = await getAuthUser(req, true);
    const access = authService.checkScriptAccess(user, scriptId, 'Owner');
    if (!access.allowed) { sendJson(res, access.status, { error: access.error }); return true; }
    const body = await readBody(req);
    try {
      sendJson(res, 200, collaborationService.approveAccessRequest(scriptId, requestId, body.role, user));
    } catch (err) {
      sendError(res, err, 400);
    }
    return true;
  }

  const rejectReqMatch = pathname.match(/^\/collaborators\/([a-zA-Z0-9_-]+)\/requests\/([a-zA-Z0-9_-]+)\/reject$/);
  if (rejectReqMatch && method === 'POST') {
    const [, scriptId, requestId] = rejectReqMatch;
    const user = await getAuthUser(req, true);
    const access = authService.checkScriptAccess(user, scriptId, 'Owner');
    if (!access.allowed) { sendJson(res, access.status, { error: access.error }); return true; }
    try {
      sendJson(res, 200, collaborationService.rejectAccessRequest(scriptId, requestId, user));
    } catch (err) {
      sendError(res, err, 400);
    }
    return true;
  }

  // End-to-End Encryption (E2EE) settings & key rotation
  const e2eeMatch = pathname.match(/^\/collaborators\/([a-zA-Z0-9_-]+)\/e2ee$/);
  if (e2eeMatch && method === 'GET') {
    const user = await getAuthUser(req, true);
    const access = authService.checkScriptAccess(user, e2eeMatch[1], 'Viewer');
    if (!access.allowed) { sendJson(res, access.status, { error: access.error }); return true; }
    sendJson(res, 200, { e2ee: collaborationService.getE2EESettings(e2eeMatch[1], user) });
    return true;
  }

  const e2eeKeysMatch = pathname.match(/^\/collaborators\/([a-zA-Z0-9_-]+)\/e2ee\/keys$/);
  if (e2eeKeysMatch && method === 'POST') {
    const user = await getAuthUser(req, true);
    const access = authService.checkScriptAccess(user, e2eeKeysMatch[1], 'Owner');
    if (!access.allowed) { sendJson(res, access.status, { error: access.error }); return true; }
    const body = await readBody(req);
    try {
      sendJson(res, 200, { success: true, e2ee: collaborationService.updateE2EEWrappedKeys(e2eeKeysMatch[1], body, user) });
    } catch (err) {
      sendError(res, err, 400);
    }
    return true;
  }

  const e2eeEnableMatch = pathname.match(/^\/collaborators\/([a-zA-Z0-9_-]+)\/e2ee\/enable$/);
  if (e2eeEnableMatch && method === 'POST') {
    const user = await getAuthUser(req, true);
    const access = authService.checkScriptAccess(user, e2eeEnableMatch[1], 'Owner');
    if (!access.allowed) { sendJson(res, access.status, { error: access.error }); return true; }
    const body = await readBody(req);
    try {
      sendJson(res, 200, { success: true, e2ee: collaborationService.enableE2EE(e2eeEnableMatch[1], body, user) });
    } catch (err) {
      sendError(res, err, 400);
    }
    return true;
  }

  const e2eeRotateMatch = pathname.match(/^\/collaborators\/([a-zA-Z0-9_-]+)\/e2ee\/rotate$/);
  if (e2eeRotateMatch && method === 'POST') {
    const user = await getAuthUser(req, true);
    const access = authService.checkScriptAccess(user, e2eeRotateMatch[1], 'Owner');
    if (!access.allowed) { sendJson(res, access.status, { error: access.error }); return true; }
    const body = await readBody(req);
    try {
      sendJson(res, 200, { success: true, e2ee: collaborationService.rotateE2EEKey(e2eeRotateMatch[1], body, user) });
    } catch (err) {
      sendError(res, err, 400);
    }
    return true;
  }

  const e2eeDisableMatch = pathname.match(/^\/collaborators\/([a-zA-Z0-9_-]+)\/e2ee\/disable$/);
  if (e2eeDisableMatch && method === 'POST') {
    const user = await getAuthUser(req, true);
    const access = authService.checkScriptAccess(user, e2eeDisableMatch[1], 'Owner');
    if (!access.allowed) { sendJson(res, access.status, { error: access.error }); return true; }
    try {
      sendJson(res, 200, { success: true, e2ee: collaborationService.disableE2EE(e2eeDisableMatch[1], user) });
    } catch (err) {
      sendError(res, err, 400);
    }
    return true;
  }

  const collabMatch = pathname.match(/^\/collaborators\/([a-zA-Z0-9_-]+)$/);
  if (collabMatch && method === 'GET') {
    const user = await getAuthUser(req, true);
    const access = authService.checkScriptAccess(user, collabMatch[1], 'Viewer');
    if (!access.allowed) { sendJson(res, access.status, { error: access.error }); return true; }
    sendJson(res, 200, { collaborators: collaborationService.getCollaborators(collabMatch[1]) });
    return true;
  }

  const inviteMatch = pathname.match(/^\/collaborators\/([a-zA-Z0-9_-]+)\/invite$/);
  if (inviteMatch && method === 'POST') {
    const scriptId = inviteMatch[1];
    const user = await getAuthUser(req, true);
    const access = authService.checkScriptAccess(user, scriptId, 'Owner');
    if (!access.allowed) { sendJson(res, access.status, { error: access.error }); return true; }
    try {
      const body = await readBody(req);
      sendJson(res, 201, { collaborator: collaborationService.inviteCollaborator(scriptId, body, user) });
    } catch (err) {
      sendJson(res, 400, { error: err.message });
    }
    return true;
  }

  const invAcceptMatch = pathname.match(/^\/collaborators\/invitations\/([a-zA-Z0-9_-]+)\/accept$/);
  if (invAcceptMatch && method === 'POST') {
    try {
      const user = await getAuthUser(req, true);
      if (!user) { sendJson(res, 401, { error: 'Authentication required' }); return true; }
      sendJson(res, 200, collaborationService.acceptInvitation(invAcceptMatch[1], user));
    } catch (err) {
      sendError(res, err, 400);
    }
    return true;
  }

  const invTokenMatch = pathname.match(/^\/collaborators\/invitations\/([a-zA-Z0-9_-]+)$/);
  if (invTokenMatch && method === 'GET') {
    const inv = collaborationService.getInvitationByToken(invTokenMatch[1]);
    if (!inv) { sendJson(res, 404, { error: 'Invitation not found or revoked' }); return true; }
    sendJson(res, 200, { invitation: inv });
    return true;
  }
  if (invTokenMatch && method === 'POST') {
    try {
      const user = await getAuthUser(req, true);
      if (!user) { sendJson(res, 401, { error: 'Authentication required' }); return true; }
      sendJson(res, 200, collaborationService.acceptInvitation(invTokenMatch[1], user));
    } catch (err) {
      sendError(res, err, 400);
    }
    return true;
  }

  const collabMemberMatch = pathname.match(/^\/collaborators\/([a-zA-Z0-9_-]+)\/([a-zA-Z0-9_.@-]+)$/);
  if (collabMemberMatch) {
    const [, scriptId, memberId] = collabMemberMatch;
    const user = await getAuthUser(req, true);
    const access = authService.checkScriptAccess(user, scriptId, 'Owner');
    if (!access.allowed) { sendJson(res, access.status, { error: access.error }); return true; }
    if (method === 'DELETE') {
      try {
        sendJson(res, 200, collaborationService.removeCollaborator(scriptId, memberId, user));
      } catch (err) {
        sendJson(res, 400, { error: err.message });
      }
      return true;
    }
    if (method === 'PUT') {
      try {
        const body = await readBody(req);
        sendJson(res, 200, { collaborator: collaborationService.updateRole(scriptId, memberId, body.role, user) });
      } catch (err) {
        sendJson(res, 400, { error: err.message });
      }
      return true;
    }
  }

  // 6. JOIN CODES & ACCESS REQUESTS
  const genCodeMatch = pathname.match(/^\/join-code\/generate\/([a-zA-Z0-9_-]+)$/);
  if (genCodeMatch && method === 'POST') {
    const user = await getAuthUser(req, true);
    const access = authService.checkScriptAccess(user, genCodeMatch[1], 'Owner');
    if (!access.allowed) { sendJson(res, access.status, { error: access.error }); return true; }
    try {
      sendJson(res, 200, { joinCode: collaborationService.generateJoinCode(genCodeMatch[1], user) });
    } catch (err) {
      sendError(res, err, 400);
    }
    return true;
  }

  const revokeCodeMatch = pathname.match(/^\/join-code\/revoke\/([a-zA-Z0-9_-]+)$/);
  if (revokeCodeMatch && method === 'POST') {
    const user = await getAuthUser(req, true);
    const access = authService.checkScriptAccess(user, revokeCodeMatch[1], 'Owner');
    if (!access.allowed) { sendJson(res, access.status, { error: access.error }); return true; }
    try {
      sendJson(res, 200, collaborationService.revokeJoinCode(revokeCodeMatch[1], user));
    } catch (err) {
      sendError(res, err, 400);
    }
    return true;
  }

  const codeConfigMatch = pathname.match(/^\/join-code\/config\/([a-zA-Z0-9_-]+)$/);
  if (codeConfigMatch && method === 'GET') {
    const user = await getAuthUser(req, true);
    const access = authService.checkScriptAccess(user, codeConfigMatch[1], 'Viewer');
    if (!access.allowed) { sendJson(res, access.status, { error: access.error }); return true; }
    sendJson(res, 200, { config: collaborationService.getJoinCodeConfig(codeConfigMatch[1]) });
    return true;
  }

  if (pathname === '/join-code/validate' && method === 'POST') {
    const user = await getAuthUser(req, true);
    if (!user) { sendJson(res, 401, { error: 'Authentication required' }); return true; }
    const body = await readBody(req);
    const resData = collaborationService.validateJoinCode(body.code);
    sendJson(res, resData.valid ? 200 : 400, resData);
    return true;
  }

  if (pathname === '/join-code/request-access' && method === 'POST') {
    const user = await getAuthUser(req, true);
    if (!user) { sendJson(res, 401, { error: 'Authentication required' }); return true; }
    const body = await readBody(req);
    try {
      sendJson(res, 200, collaborationService.requestJoinAccess(body.code, body, user));
    } catch (err) {
      sendError(res, err, 400);
    }
    return true;
  }

  if (pathname === '/join-code/redeem' && method === 'POST') {
    const user = await getAuthUser(req, true);
    if (!user) { sendJson(res, 401, { error: 'Authentication required' }); return true; }
    const body = await readBody(req);
    const resData = collaborationService.redeemJoinCode(body.code, user);
    sendJson(res, resData.success ? 200 : 400, resData);
    return true;
  }

  // Public key exchange for E2EE
  if (pathname === '/e2ee/public-key' && method === 'POST') {
    const user = await getAuthUser(req, true);
    if (!user) { sendJson(res, 401, { error: 'Authentication required' }); return true; }
    const body = await readBody(req);
    try {
      sendJson(res, 200, collaborationService.registerUserPublicKey(user, body));
    } catch (err) {
      sendError(res, err, 400);
    }
    return true;
  }

  const userKeyMatch = pathname.match(/^\/e2ee\/public-key\/([a-zA-Z0-9@._+-]+)$/);
  if (userKeyMatch && method === 'GET') {
    const user = await getAuthUser(req, true);
    if (!user) { sendJson(res, 401, { error: 'Authentication required' }); return true; }
    sendJson(res, 200, { keyRecord: collaborationService.getUserPublicKey(decodeURIComponent(userKeyMatch[1])) });
    return true;
  }

  return false;
}
