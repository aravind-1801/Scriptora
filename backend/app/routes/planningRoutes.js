import * as authService from '../auth/authService.js';
import * as planningService from '../services/planningService.js';
import { sendJson, readBody } from '../utils/http.js';

export async function handlePlanningRoutes({ req, res, url, pathname, method }) {
  // 12c. BEAT SHEETS & INDEX-CARD PLANNING (User-Authored, Owner-Isolated)
  const planningBaseMatch = pathname.match(/^\/scripts\/([a-zA-Z0-9_-]+)\/planning$/);
  if (planningBaseMatch) {
    const scriptId = planningBaseMatch[1];
    const user = await authService.verifyAuthToken(req.headers['authorization'], false);
    if (!user) { sendJson(res, 401, { error: 'Authentication required' }); return true; }
    const reqRole = method === 'GET' ? 'Viewer' : 'Editor';
    const access = authService.checkScriptAccess(user, scriptId, reqRole);
    if (!access.allowed) { sendJson(res, access.status, { error: access.error }); return true; }
    if (method === 'GET') {
      sendJson(res, 200, {
        beats: planningService.getPlanningBeats(scriptId),
        tombstones: planningService.getPlanningTombstones(scriptId)
      });
      return true;
    }
    if (method === 'POST') {
      const body = await readBody(req);
      const opId = req.headers['x-idempotency-key'] || body.operationId;
      const beat = await planningService.createPlanningBeat(scriptId, user.uid, { ...body, operationId: opId });
      sendJson(res, beat.idempotentReplay ? 200 : 201, { beat });
      return true;
    }
  }

  const planningReorderMatch = pathname.match(/^\/scripts\/([a-zA-Z0-9_-]+)\/planning\/reorder$/);
  if (planningReorderMatch && method === 'POST') {
    const scriptId = planningReorderMatch[1];
    const user = await authService.verifyAuthToken(req.headers['authorization'], false);
    if (!user) { sendJson(res, 401, { error: 'Authentication required' }); return true; }
    const access = authService.checkScriptAccess(user, scriptId, 'Editor');
    if (!access.allowed) { sendJson(res, access.status, { error: access.error }); return true; }
    const body = await readBody(req);
    const opId = req.headers['x-idempotency-key'] || body.operationId;
    const beats = await planningService.reorderPlanningBeats(scriptId, Array.isArray(body.orderedIds) ? body.orderedIds : [], { operationId: opId });
    sendJson(res, 200, { beats });
    return true;
  }

  const planningDupMatch = pathname.match(/^\/scripts\/([a-zA-Z0-9_-]+)\/planning\/([a-zA-Z0-9_-]+)\/duplicate$/);
  if (planningDupMatch && method === 'POST') {
    const scriptId = planningDupMatch[1];
    const beatId = planningDupMatch[2];
    const user = await authService.verifyAuthToken(req.headers['authorization'], false);
    if (!user) { sendJson(res, 401, { error: 'Authentication required' }); return true; }
    const access = authService.checkScriptAccess(user, scriptId, 'Editor');
    if (!access.allowed) { sendJson(res, access.status, { error: access.error }); return true; }
    const body = await readBody(req).catch(() => ({}));
    const opId = req.headers['x-idempotency-key'] || body?.operationId;
    const beat = await planningService.duplicatePlanningBeat(scriptId, user.uid, beatId, { operationId: opId, newBeatId: body?.newBeatId });
    sendJson(res, beat.idempotentReplay ? 200 : 201, { beat });
    return true;
  }

  const planningItemMatch = pathname.match(/^\/scripts\/([a-zA-Z0-9_-]+)\/planning\/([a-zA-Z0-9_-]+)$/);
  if (planningItemMatch) {
    const scriptId = planningItemMatch[1];
    const beatId = planningItemMatch[2];
    const user = await authService.verifyAuthToken(req.headers['authorization'], false);
    if (!user) { sendJson(res, 401, { error: 'Authentication required' }); return true; }
    const access = authService.checkScriptAccess(user, scriptId, 'Editor');
    if (!access.allowed) { sendJson(res, access.status, { error: access.error }); return true; }
    if (method === 'PUT') {
      const body = await readBody(req);
      const opId = req.headers['x-idempotency-key'] || body.operationId;
      try {
        const beat = await planningService.updatePlanningBeat(scriptId, beatId, { ...body, ownerId: user.uid, operationId: opId });
        sendJson(res, 200, { beat });
      } catch (err) {
        if (err.status === 409) {
          sendJson(res, 409, {
            error: err.message,
            conflictReason: err.conflictReason || 'CONCURRENT_EDIT',
            serverBeat: err.serverBeat || null,
            tombstone: err.tombstone || null
          });
          return true;
        }
        throw err;
      }
      return true;
    }
    if (method === 'DELETE') {
      const opId = req.headers['x-idempotency-key'] || url.searchParams.get('operationId');
      const expectedUpdatedAt = url.searchParams.get('expectedUpdatedAt') || undefined;
      const forceDelete = url.searchParams.get('forceDelete') === 'true';
      try {
        const result = await planningService.deletePlanningBeat(scriptId, beatId, { operationId: opId, expectedUpdatedAt, forceDelete });
        sendJson(res, 200, result);
      } catch (err) {
        if (err.status === 409) {
          sendJson(res, 409, {
            error: err.message,
            conflictReason: err.conflictReason || 'REMOTE_UPDATED_BEFORE_LOCAL_DELETE',
            serverBeat: err.serverBeat || null
          });
          return true;
        }
        throw err;
      }
      return true;
    }
  }

  return false;
}
