import * as authService from '../auth/authService.js';
import * as intelligenceService from '../services/intelligenceService.js';
import { sendJson, readBody, getAuthUser } from '../utils/http.js';

export async function handleIntelligenceRoutes({ req, res, pathname, method }) {
  const intelMatch = pathname.match(/^\/intelligence\/([a-zA-Z0-9_-]+)(?:\/analysis)?$/);
  if (intelMatch && method === 'GET') {
    const user = await getAuthUser(req, true);
    const access = authService.checkScriptAccess(user, intelMatch[1], 'Viewer');
    if (!access.allowed) { sendJson(res, access.status, { error: access.error }); return true; }
    sendJson(res, 200, intelligenceService.getIntelligence(intelMatch[1]));
    return true;
  }

  const intelAnalyzeMatch = pathname.match(/^\/intelligence\/([a-zA-Z0-9_-]+)\/analyze$/);
  if (intelAnalyzeMatch && method === 'POST') {
    const user = await getAuthUser(req, true);
    const access = authService.checkScriptAccess(user, intelAnalyzeMatch[1], 'Viewer');
    if (!access.allowed) { sendJson(res, access.status, { error: access.error }); return true; }
    const body = await readBody(req);
    if (body.screenplay !== undefined && (!body.screenplay || !Array.isArray(body.screenplay.scenes))) {
      sendJson(res, 400, { error: 'Invalid screenplay payload: scenes array is required when screenplay override is supplied.' });
      return true;
    }
    const result = intelligenceService.analyzeIntelligence(intelAnalyzeMatch[1], {
      screenplayOverride: body.screenplay || null,
      force: Boolean(body.force)
    });
    if (!result) { sendJson(res, 404, { error: 'Screenplay not found' }); return true; }
    sendJson(res, 200, result);
    return true;
  }

  const intelBriefMatch = pathname.match(/^\/intelligence\/([a-zA-Z0-9_-]+)\/brief$/);
  if (intelBriefMatch && method === 'POST') {
    const user = await getAuthUser(req, true);
    const access = authService.checkScriptAccess(user, intelBriefMatch[1], 'Viewer');
    if (!access.allowed) { sendJson(res, access.status, { error: access.error }); return true; }
    const body = await readBody(req);
    const type = body.type === 'synopsis' ? 'synopsis' : 'logline';
    sendJson(res, 200, intelligenceService.generateDeterministicBrief(intelBriefMatch[1], type));
    return true;
  }

  const intelContextMatch = pathname.match(/^\/intelligence\/([a-zA-Z0-9_-]+)\/context$/);
  if (intelContextMatch && method === 'PUT') {
    const user = await getAuthUser(req, true);
    const access = authService.checkScriptAccess(user, intelContextMatch[1], 'Editor');
    if (!access.allowed) { sendJson(res, access.status, { error: access.error }); return true; }
    const body = await readBody(req);
    const ctx = intelligenceService.updateContext(intelContextMatch[1], body);
    sendJson(res, 200, { context: ctx });
    return true;
  }

  if (pathname === '/intelligence/query' && method === 'POST') {
    const user = await getAuthUser(req, true);
    if (!user) { sendJson(res, 401, { error: 'Authentication required' }); return true; }
    const body = await readBody(req);
    if (typeof body.query !== 'string' || body.query.trim() === '') {
      sendJson(res, 400, { error: 'Non-empty query string is required.' });
      return true;
    }
    if (body.scriptId) {
      const access = authService.checkScriptAccess(user, body.scriptId, 'Viewer');
      if (!access.allowed) { sendJson(res, access.status, { error: access.error }); return true; }
    }
    const detailed = intelligenceService.queryIntelligenceDetailed(body.query, body.scriptId);
    sendJson(res, 200, detailed);
    return true;
  }

  return false;
}
