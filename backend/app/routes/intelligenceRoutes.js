import * as authService from '../auth/authService.js';
import { db } from '../models/db.js';
import * as intelligenceService from '../services/intelligenceService.js';
import {
  indexScreenplayForRag,
  deleteRagIndex,
  queryScreenplayRag
} from '../services/rag/intelligenceRagService.js';
import { getLlmStatus } from '../services/rag/llmProvider.js';
import { getEmbeddingConfig } from '../services/rag/embeddingProvider.js';
import { getCommercialRegistryState } from '../services/ml/commercialModelRegistry.js';
import { sendJson, readBody, getAuthUser } from '../utils/http.js';

export async function handleIntelligenceRoutes({ req, res, pathname, method }) {
  const capMatch = pathname.match(/^\/intelligence\/([a-zA-Z0-9_-]+)\/capabilities$/);
  if (capMatch && method === 'GET') {
    const user = await getAuthUser(req, true);
    const access = authService.checkScriptAccess(user, capMatch[1], 'Viewer');
    if (!access.allowed) { sendJson(res, access.status, { error: access.error }); return true; }
    sendJson(res, 200, {
      deterministic: true,
      rag: { enabled: true, modes: ['bm25', 'dense', 'hybrid'], embedding: getEmbeddingConfig() },
      llm: getLlmStatus(),
      commercial_ml: getCommercialRegistryState(),
      source_labels: ['MEASURED_FACT', 'DETERMINISTIC_RULE', 'ML_PREDICTION', 'LLM_INTERPRETATION', 'USER_CONFIRMED', 'UNAVAILABLE']
    });
    return true;
  }

  const ragIndexMatch = pathname.match(/^\/intelligence\/([a-zA-Z0-9_-]+)\/rag\/index$/);
  if (ragIndexMatch && method === 'POST') {
    const user = await getAuthUser(req, true);
    const scriptId = ragIndexMatch[1];
    const access = authService.checkScriptAccess(user, scriptId, 'Viewer');
    if (!access.allowed) { sendJson(res, access.status, { error: access.error }); return true; }
    const screenplay = db.screenplays?.[scriptId] || null;
    if (!screenplay) { sendJson(res, 404, { error: 'Screenplay not found' }); return true; }
    const result = await indexScreenplayForRag({ scriptId, ownerId: user.id, screenplay });
    sendJson(res, 200, result);
    return true;
  }

  if (ragIndexMatch && method === 'DELETE') {
    const user = await getAuthUser(req, true);
    const scriptId = ragIndexMatch[1];
    const access = authService.checkScriptAccess(user, scriptId, 'Editor');
    if (!access.allowed) { sendJson(res, access.status, { error: access.error }); return true; }
    const deleted = deleteRagIndex(user.id, scriptId);
    sendJson(res, 200, { script_id: scriptId, deleted });
    return true;
  }

  const ragQueryMatch = pathname.match(/^\/intelligence\/([a-zA-Z0-9_-]+)\/rag\/query$/);
  if (ragQueryMatch && method === 'POST') {
    const user = await getAuthUser(req, true);
    const scriptId = ragQueryMatch[1];
    const access = authService.checkScriptAccess(user, scriptId, 'Viewer');
    if (!access.allowed) { sendJson(res, access.status, { error: access.error }); return true; }
    const body = await readBody(req);
    if (typeof body.query !== 'string' || body.query.trim() === '') {
      sendJson(res, 400, { error: 'Non-empty query string is required.' });
      return true;
    }
    const mode = ['bm25', 'dense', 'hybrid'].includes(body.mode) ? body.mode : 'hybrid';
    const screenplay = db.screenplays?.[scriptId] || null;
    if (!screenplay) { sendJson(res, 404, { error: 'Screenplay not found' }); return true; }
    const script = db.scripts.find(s => s.id === scriptId) || null;
    const analysis = intelligenceService.analyzeIntelligence(scriptId);
    const result = await queryScreenplayRag({
      scriptId,
      ownerId: user.id,
      screenplay,
      query: body.query.trim(),
      category: String(body.category || 'general'),
      mode,
      topK: Math.min(Math.max(Number(body.topK || 5), 1), 15),
      isE2ee: Boolean(script?.isE2ee || script?.encrypted),
      aiConsentGranted: Boolean(body.aiConsentGranted),
      deterministicSummary: analysis?.summary || null
    });
    sendJson(res, 200, result);
    return true;
  }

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
