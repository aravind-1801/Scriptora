import http from 'http';
import { performance } from 'node:perf_hooks';

import { loadLocalEnv, sendJson, sendError } from './utils/http.js';
loadLocalEnv();

import { handleCors } from './middleware/cors.js';
import { applySecurityHeaders } from './middleware/securityHeaders.js';
import { checkRateLimit } from './middleware/rateLimiter.js';
import { createRequestId, emitStructuredLog } from './utils/logger.js';
import { verifyDurablePersistence, getPersistenceMode } from './db/cloudStore.js';
import { ensureDbReady } from './models/db.js';
import { handleAuthRoutes } from './routes/authRoutes.js';
import { handleScriptRoutes } from './routes/scriptRoutes.js';
import { handleCollaborationRoutes } from './routes/collaborationRoutes.js';
import { handleNotificationRoutes } from './routes/notificationRoutes.js';
import { handleIntelligenceRoutes } from './routes/intelligenceRoutes.js';
import { handlePlanningRoutes } from './routes/planningRoutes.js';
import { handleProposalRoutes } from './routes/proposalRoutes.js';
import { handleProductionRoutes } from './routes/productionRoutes.js';
import { getLlmStatus } from './services/rag/llmProvider.js';
import { getEmbeddingConfig } from './services/rag/embeddingProvider.js';
import { getCommercialRegistryState } from './services/ml/commercialModelRegistry.js';
import { getXgbRuntimeStatus } from './services/rag/aiOrchestrator.js';
import { getRagPersistenceRuntimeStatus } from './services/rag/intelligenceRagService.js';

const PORT = process.env.PORT || 8000;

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

  // 2. Route-specific Rate Limiting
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
    // 3. Health Check
    if (pathname === '/health' || (pathname === '' && method === 'GET')) {
      const mode = getPersistenceMode();
      let durableCheck = { ok: mode === 'memory' && process.env.NODE_ENV === 'test', mode };
      if (process.env.NODE_ENV !== 'test' || process.env.ENABLE_CLOUD_DB === 'true') {
        durableCheck = await verifyDurablePersistence().catch(e => ({ ok: false, mode, reason: e?.message || 'Verification failed' }));
      }
      return sendJson(res, 200, {
        status: 'ok',
        service: 'SCRIPTORA Narrative Engine API',
        version: '1.0.4',
        uptime: process.uptime(),
        persistenceMode: mode,
        durablePersistenceReady: Boolean(durableCheck.ok),
        ...(durableCheck.ok ? {} : { persistenceReason: durableCheck.reason || 'Unconfigured' }),
        commit: process.env.RENDER_GIT_COMMIT || null,
        capabilities: {
          tier1Deterministic: true,
          tier2Ml: getXgbRuntimeStatus().loaded,
          tier3Llm: getLlmStatus().live_verified,
          rag: {
            enabled: true,
            embeddingConfigured: getEmbeddingConfig().externalConfigured,
            embeddingLiveVerified: getEmbeddingConfig().live_verified,
            embeddingProvider: getEmbeddingConfig().provider,
            embeddingModel: getEmbeddingConfig().model,
            embeddingLastError: getEmbeddingConfig().last_live_error,
            embeddingProductionSemantic: getEmbeddingConfig().live_verified,
            semanticAvailable: Boolean(getEmbeddingConfig().externalConfigured),
            persistentStore: durableCheck.ok ? mode : 'memory',
            lastWriteVerified: getRagPersistenceRuntimeStatus().last_write_verified,
          },
          llmConfigured: getLlmStatus().available,
          llmLiveVerified: getLlmStatus().live_verified,
          llmLastVerifiedAt: getLlmStatus().last_live_verified_at,
          llmProvider: getLlmStatus().provider,
          llmLastError: getLlmStatus().last_live_error,
          consentPersistenceReady: Boolean(durableCheck.ok)
        }
      });
    }

    // 4. Hydrate durable cloud state before processing API routes
    await ensureDbReady();

    // 5. Modular Route Dispatch
    const ctx = { req, res, url, pathname, method, requestId };
    if (await handleAuthRoutes(ctx)) return;
    if (await handlePlanningRoutes(ctx)) return;
    if (await handleProposalRoutes(ctx)) return;
    if (await handleScriptRoutes(ctx)) return;
    if (await handleCollaborationRoutes(ctx)) return;
    if (await handleNotificationRoutes(ctx)) return;
    if (await handleIntelligenceRoutes(ctx)) return;
    if (await handleProductionRoutes(ctx)) return;

    // 6. 404 Fallback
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
    return sendJson(res, 500, { error: 'Internal Server Error', requestId });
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
