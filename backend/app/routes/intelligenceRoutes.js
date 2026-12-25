import * as authService from '../auth/authService.js';
import { db } from '../models/db.js';
import * as intelligenceService from '../services/intelligenceService.js';
import {
  indexScreenplayForRag,
  deleteRagIndex,
  queryScreenplayRag
} from '../services/rag/intelligenceRagService.js';
import { getLlmStatus, generateGroundedCompletion } from '../services/rag/llmProvider.js';
import { getEmbeddingConfig, embedTexts } from '../services/rag/embeddingProvider.js';
import {
  getAccountAiConsent,
  getEffectiveAiConsent,
  setAccountAiConsent,
  revokeAccountAiConsent,
} from '../services/rag/aiConsentService.js';
import { getCommercialRegistryState } from '../services/ml/commercialModelRegistry.js';
import { getRagPersistenceRuntimeStatus } from '../services/rag/intelligenceRagService.js';
import { saveShard, deleteShard, getPersistenceMode } from '../db/cloudStore.js';
import {
  getOrchestratorCapabilities,
  getXgbRuntimeStatus,
  listUserConversations,
  getUserConversation,
  deleteUserConversation,
  runAiOrchestrator,
  generateAiBrief,
  generateModuleInsight,
  generateDialogueAudit,
  generateContinuityAudit,
  generateModuleSolution,
} from '../services/rag/aiOrchestrator.js';
import { getAiCacheSummary } from '../services/rag/aiCacheService.js';
import { chunkScreenplay } from '../services/rag/screenplayChunker.js';
import { sendJson, readBody, getAuthUser } from '../utils/http.js';

export async function handleIntelligenceRoutes({ req, res, pathname, method }) {
  // Unified AI Orchestrator & Main Chatbot Routes
  if (pathname === '/ai/capabilities' && method === 'GET') {
    await getAuthUser(req, true);
    sendJson(res, 200, getOrchestratorCapabilities());
    return true;
  }

  if (pathname === '/ai/conversations' && method === 'GET') {
    const user = await getAuthUser(req, true);
    sendJson(res, 200, { conversations: listUserConversations(user.id) });
    return true;
  }

  const convMatch = pathname.match(/^\/ai\/conversations\/([a-zA-Z0-9_-]+)$/);
  if (convMatch && method === 'GET') {
    const user = await getAuthUser(req, true);
    const conv = getUserConversation(user.id, convMatch[1]);
    if (!conv) { sendJson(res, 404, { error: 'Conversation not found' }); return true; }
    sendJson(res, 200, conv);
    return true;
  }
  if (convMatch && method === 'DELETE') {
    const user = await getAuthUser(req, true);
    const deleted = deleteUserConversation(user.id, convMatch[1]);
    sendJson(res, 200, { id: convMatch[1], deleted });
    return true;
  }

  // Unified Account-Level AI Data-Processing Authorization
  if (pathname === '/ai/consent' && method === 'GET') {
    const user = await getAuthUser(req, true);
    sendJson(res, 200, getAccountAiConsent(user.id));
    return true;
  }
  if (pathname === '/ai/consent' && method === 'POST') {
    const user = await getAuthUser(req, true);
    const body = await readBody(req);
    const rec = await setAccountAiConsent(user.id, Boolean(body?.granted));
    sendJson(res, 200, rec);
    return true;
  }
  if (pathname === '/ai/consent' && method === 'DELETE') {
    const user = await getAuthUser(req, true);
    const rec = await revokeAccountAiConsent(user.id);
    sendJson(res, 200, rec);
    return true;
  }

  // Safe authenticated provider diagnostic (synthetic prompts only; ZERO screenplay content or secrets)
  if (pathname === '/ai/diagnostics/verify-providers' && method === 'POST') {
    await getAuthUser(req, true);
    const [llmCheck, embCheck] = await Promise.all([
      generateGroundedCompletion({
        systemPrompt: 'Respond strictly as JSON with keys answer, answer_type, evidence, limitations.',
        userPrompt: 'Say OK and confirm 2 + 2 = 4.',
        consentGranted: true,
        maxRetries: 0,
      }).catch(() => ({ available: false, reason: 'diagnostic_error' })),
      embedTexts(['SCRIPTORA synthetic connectivity check'], {
        inputType: 'query',
        allowLocalFallback: false,
        maxRetries: 0,
      })
        .then(res => {
          const vec = res?.vectors?.[0] || [];
          const expectedDims = getEmbeddingConfig().dimensions;
          return {
            available: Array.isArray(vec) && vec.length === expectedDims && Boolean(res?.is_production_semantic),
            dims: Array.isArray(vec) ? vec.length : 0,
            is_production_semantic: Boolean(res?.is_production_semantic),
          };
        })
        .catch(() => ({ available: false, dims: 0, is_production_semantic: false })),
    ]);
    sendJson(res, 200, {
      llm: {
        ...getLlmStatus(),
        test_ok: Boolean(llmCheck?.available),
        test_reason: llmCheck?.available ? null : (llmCheck?.reason || 'unavailable'),
      },
      embeddings: {
        ...getEmbeddingConfig(),
        test_ok: Boolean(embCheck?.available),
        test_dims: embCheck?.dims || 0,
      },
    });
    return true;
  }

  if (pathname === '/ai/chat' && method === 'POST') {
    const user = await getAuthUser(req, true);
    const body = await readBody(req);
    const scriptId = body.scriptId ? String(body.scriptId) : null;
    let isE2ee = false;
    let consentGranted = false;
    if (scriptId) {
      const access = authService.checkScriptAccess(user, scriptId, 'Viewer');
      if (!access.allowed) { sendJson(res, access.status, { error: access.error }); return true; }
      const script = db.scripts.find(s => s.id === scriptId) || null;
      isE2ee = Boolean(script?.isE2ee || script?.encrypted);
      consentGranted = getEffectiveAiConsent(user.id, scriptId, { isE2ee }).granted;
    }
    const result = await runAiOrchestrator({
      userId: user.id,
      scriptId,
      conversationId: body.conversationId || null,
      category: typeof body.category === 'string' ? body.category.trim().toLowerCase() : null,
      sceneId: body.sceneId ? String(body.sceneId) : null,
      sceneNumber: Number.isFinite(Number(body.sceneNumber)) ? Number(body.sceneNumber) : null,
      message: body.message,
      isE2ee,
      consentGranted,
    });
    sendJson(res, 200, result);
    return true;
  }

  const capMatch = pathname.match(/^\/intelligence\/([a-zA-Z0-9_-]+)\/capabilities$/);
  if (capMatch && method === 'GET') {
    const user = await getAuthUser(req, true);
    const scriptId = capMatch[1];
    const access = authService.checkScriptAccess(user, scriptId, 'Viewer');
    if (!access.allowed) { sendJson(res, access.status, { error: access.error }); return true; }
    const script = db.scripts.find(s => s.id === scriptId) || null;
    const isE2ee = Boolean(script?.isE2ee || script?.encrypted);
    const consentState = getEffectiveAiConsent(user.id, scriptId, { isE2ee });
    const emb = getEmbeddingConfig();
    const llm = getLlmStatus();
    sendJson(res, 200, {
      deterministic: { available: true },
      rag: {
        enabled: true,
        bm25: true,
        dense: true,
        hybrid: true,
        persistence: getRagPersistenceRuntimeStatus(),
        modes: ['bm25', 'dense', 'hybrid'],
        embedding: emb,
        consent_granted: consentState.granted,
        consent_source: consentState.source,
        consent_updated_at: consentState.updated_at || null,
      },
      llm,
      embeddings: emb,
      commercial_ml: {
        ...getCommercialRegistryState(),
        runtime: getXgbRuntimeStatus(),
        inference_enabled: getXgbRuntimeStatus().loaded,
      },
      source_labels: ['MEASURED_FACT', 'DETERMINISTIC_RULE', 'ML_PREDICTION', 'LLM_INTERPRETATION', 'USER_CONFIRMED', 'UNAVAILABLE']
    });
    return true;
  }

  const ragConsentMatch = pathname.match(/^\/intelligence\/([a-zA-Z0-9_-]+)\/rag\/consent$/);
  if (ragConsentMatch && method === 'GET') {
    const user = await getAuthUser(req, true);
    const scriptId = ragConsentMatch[1];
    const access = authService.checkScriptAccess(user, scriptId, 'Viewer');
    if (!access.allowed) { sendJson(res, access.status, { error: access.error }); return true; }
    const script = db.scripts.find(s => s.id === scriptId) || null;
    const isE2ee = Boolean(script?.isE2ee || script?.encrypted);
    const eff = getEffectiveAiConsent(user.id, scriptId, { isE2ee });
    sendJson(res, 200, {
      script_id: scriptId,
      granted: eff.granted,
      source: eff.source,
      scope: eff.scope,
      updated_at: eff.updated_at || null,
    });
    return true;
  }

  if (ragConsentMatch && method === 'POST') {
    const user = await getAuthUser(req, true);
    const scriptId = ragConsentMatch[1];
    const access = authService.checkScriptAccess(user, scriptId, 'Viewer');
    if (!access.allowed) { sendJson(res, access.status, { error: access.error }); return true; }
    const body = await readBody(req);
    const granted = Boolean(body.granted);
    if (!db.ragConsents) db.ragConsents = {};
    const rec = {
      user_id: user.id,
      script_id: scriptId,
      granted,
      policy_version: '1.0',
      updated_at: new Date().toISOString(),
    };
    db.ragConsents[`${user.id}:${scriptId}`] = rec;
    let persisted = false;
    if (getPersistenceMode() !== 'memory') {
      try {
        persisted = Boolean(await saveShard('rag_consent', `${user.id}_${scriptId}`, rec, user.id));
      } catch (_) {}
    }
    let deletion = null;
    if (!granted) {
      deletion = await deleteRagIndex(user.id, scriptId);
    }
    sendJson(res, 200, {
      script_id: scriptId,
      granted: rec.granted,
      updated_at: rec.updated_at,
      persisted,
      ...(deletion ? { index_deletion: deletion } : {}),
    });
    return true;
  }

  if (ragConsentMatch && method === 'DELETE') {
    const user = await getAuthUser(req, true);
    const scriptId = ragConsentMatch[1];
    const access = authService.checkScriptAccess(user, scriptId, 'Viewer');
    if (!access.allowed) { sendJson(res, access.status, { error: access.error }); return true; }
    if (db.ragConsents) delete db.ragConsents[`${user.id}:${scriptId}`];
    if (getPersistenceMode() !== 'memory') {
      await deleteShard('rag_consent', `${user.id}_${scriptId}`).catch(() => {});
    }
    const deletion = await deleteRagIndex(user.id, scriptId);
    sendJson(res, 200, { script_id: scriptId, granted: false, revoked: true, index_deletion: deletion });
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
    const script = db.scripts.find(s => s.id === scriptId) || null;
    const isE2ee = Boolean(script?.isE2ee || script?.encrypted);
    const serverConsent = getEffectiveAiConsent(user.id, scriptId, { isE2ee }).granted;
    const result = await indexScreenplayForRag({
      scriptId,
      ownerId: user.id,
      screenplay,
      mode: serverConsent ? 'hybrid' : 'bm25_only',
      isE2ee,
      consentGranted: serverConsent,
    });
    sendJson(res, 200, {
      ...result,
      consent_required_for_semantic: !serverConsent,
    });
    return true;
  }

  if (ragIndexMatch && method === 'DELETE') {
    const user = await getAuthUser(req, true);
    const scriptId = ragIndexMatch[1];
    const access = authService.checkScriptAccess(user, scriptId, 'Editor');
    if (!access.allowed) { sendJson(res, access.status, { error: access.error }); return true; }
    const deletion = await deleteRagIndex(user.id, scriptId);
    sendJson(res, 200, { script_id: scriptId, ...deletion });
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
    const isE2ee = Boolean(script?.isE2ee || script?.encrypted);
    // Authoritative server-side consent: NEVER trust client-supplied aiConsentGranted.
    const serverConsent = getEffectiveAiConsent(user.id, scriptId, { isE2ee }).granted;
    const effectiveMode = (!serverConsent && !isE2ee && mode !== 'bm25') ? 'bm25' : mode;
    const analysis = intelligenceService.analyzeIntelligence(scriptId);
    const result = await queryScreenplayRag({
      scriptId,
      ownerId: user.id,
      screenplay,
      query: body.query.trim(),
      category: String(body.category || 'general'),
      mode: effectiveMode,
      topK: Math.min(Math.max(Number(body.topK || 5), 1), 15),
      isE2ee,
      aiConsentGranted: serverConsent,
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
    const scriptId = intelBriefMatch[1];
    const access = authService.checkScriptAccess(user, scriptId, 'Viewer');
    if (!access.allowed) { sendJson(res, access.status, { error: access.error }); return true; }
    const body = await readBody(req);
    const type = body.type === 'synopsis' ? 'synopsis' : 'logline';
    const script = db.scripts.find(s => s.id === scriptId) || null;
    const isE2ee = Boolean(script?.isE2ee || script?.encrypted);
    const consentGranted = getEffectiveAiConsent(user.id, scriptId, { isE2ee }).granted;
    const result = await generateAiBrief({
      scriptId,
      userId: user.id,
      type,
      isE2ee,
      consentGranted,
      regenerate: Boolean(body.regenerate),
    });
    sendJson(res, 200, result);
    return true;
  }

  if (intelBriefMatch && method === 'PUT') {
    const user = await getAuthUser(req, true);
    const scriptId = intelBriefMatch[1];
    const access = authService.checkScriptAccess(user, scriptId, 'Editor');
    if (!access.allowed) { sendJson(res, access.status, { error: access.error }); return true; }
    const body = await readBody(req);
    const type = body.type === 'synopsis' ? 'synopsis' : 'logline';
    const saved = intelligenceService.saveBrief(scriptId, type, body.text);
    if (!saved) { sendJson(res, 404, { error: 'Screenplay not found' }); return true; }
    sendJson(res, 200, saved);
    return true;
  }

  const intelInsightMatch = pathname.match(/^\/intelligence\/([a-zA-Z0-9_-]+)\/module-insight$/);
  if (intelInsightMatch && method === 'POST') {
    const user = await getAuthUser(req, true);
    const scriptId = intelInsightMatch[1];
    const access = authService.checkScriptAccess(user, scriptId, 'Viewer');
    if (!access.allowed) { sendJson(res, access.status, { error: access.error }); return true; }
    const body = await readBody(req);
    const script = db.scripts.find(s => s.id === scriptId) || null;
    const isE2ee = Boolean(script?.isE2ee || script?.encrypted);
    const consentGranted = getEffectiveAiConsent(user.id, scriptId, { isE2ee }).granted;
    const result = await generateModuleInsight({
      scriptId,
      userId: user.id,
      moduleKey: String(body.module || '').toLowerCase(),
      isE2ee,
      consentGranted,
    });
    sendJson(res, 200, result);
    return true;
  }

  const intelContAuditMatch = pathname.match(/^\/intelligence\/([a-zA-Z0-9_-]+)\/continuity-audit$/);
  if (intelContAuditMatch && method === 'POST') {
    const user = await getAuthUser(req, true);
    const scriptId = intelContAuditMatch[1];
    const access = authService.checkScriptAccess(user, scriptId, 'Viewer');
    if (!access.allowed) { sendJson(res, access.status, { error: access.error }); return true; }
    const body = await readBody(req).catch(() => ({}));
    const script = db.scripts.find(s => s.id === scriptId) || null;
    const isE2ee = Boolean(script?.isE2ee || script?.encrypted);
    const consentGranted = getEffectiveAiConsent(user.id, scriptId, { isE2ee }).granted;
    const result = await generateContinuityAudit({
      scriptId,
      userId: user.id,
      isE2ee,
      consentGranted,
      bypassCache: Boolean(body?.bypassCache),
    });
    sendJson(res, 200, result);
    return true;
  }

  const intelDialogueAuditMatch = pathname.match(/^\/intelligence\/([a-zA-Z0-9_-]+)\/dialogue-audit$/);
  if (intelDialogueAuditMatch && method === 'POST') {
    const user = await getAuthUser(req, true);
    const scriptId = intelDialogueAuditMatch[1];
    const access = authService.checkScriptAccess(user, scriptId, 'Viewer');
    if (!access.allowed) { sendJson(res, access.status, { error: access.error }); return true; }
    const script = db.scripts.find(s => s.id === scriptId) || null;
    const isE2ee = Boolean(script?.isE2ee || script?.encrypted);
    const consentGranted = getEffectiveAiConsent(user.id, scriptId, { isE2ee }).granted;
    const result = await generateDialogueAudit({
      scriptId,
      userId: user.id,
      isE2ee,
      consentGranted,
    });
    sendJson(res, 200, result);
    return true;
  }

  const intelSolutionMatch = pathname.match(/^\/intelligence\/([a-zA-Z0-9_-]+)\/module-solution$/);
  if (intelSolutionMatch && method === 'POST') {
    const user = await getAuthUser(req, true);
    const scriptId = intelSolutionMatch[1];
    const access = authService.checkScriptAccess(user, scriptId, 'Viewer');
    if (!access.allowed) { sendJson(res, access.status, { error: access.error }); return true; }
    const body = await readBody(req);
    const script = db.scripts.find(s => s.id === scriptId) || null;
    const isE2ee = Boolean(script?.isE2ee || script?.encrypted);
    const consentGranted = getEffectiveAiConsent(user.id, scriptId, { isE2ee }).granted;
    const result = await generateModuleSolution({
      scriptId,
      userId: user.id,
      moduleKey: String(body.module || '').toLowerCase(),
      limitationId: String(body.limitationId || 'general'),
      limitationText: String(body.limitationText || ''),
      targetSceneId: body.targetSceneId ? String(body.targetSceneId) : null,
      targetSceneNumber: body.targetSceneNumber != null ? Number(body.targetSceneNumber) : null,
      targetBlockId: body.targetBlockId ? String(body.targetBlockId) : null,
      evidenceQuote: body.evidenceQuote ? String(body.evidenceQuote) : null,
      isE2ee,
      consentGranted,
    });
    sendJson(res, 200, result);
    return true;
  }

  const intelCacheSummaryMatch = pathname.match(/^\/intelligence\/([a-zA-Z0-9_-]+)\/ai-cache-summary$/);
  if (intelCacheSummaryMatch && method === 'GET') {
    const user = await getAuthUser(req, true);
    const scriptId = intelCacheSummaryMatch[1];
    const access = authService.checkScriptAccess(user, scriptId, 'Viewer');
    if (!access.allowed) { sendJson(res, access.status, { error: access.error }); return true; }
    const screenplay = db.screenplays?.[scriptId];
    const canonicalSha = screenplay ? chunkScreenplay(screenplay, { scriptId, ownerId: user.id }).content_sha256 : null;
    const summary = getAiCacheSummary({ userId: user.id, scriptId, canonicalContentSha256: canonicalSha });
    sendJson(res, 200, { scriptId, canonical_content_sha256: canonicalSha, modules: summary });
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
