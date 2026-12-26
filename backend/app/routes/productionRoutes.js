import fs from 'fs';
import path from 'path';
import * as authService from '../auth/authService.js';
import * as productionService from '../services/productionService.js';
import * as storyboardService from '../services/storyboardService.js';
import * as exportService from '../services/exportService.js';
import { db, getUserSettings, updateUserSettings } from '../models/db.js';
import { sendJson, sendError, readBody, getAuthUser } from '../utils/http.js';

export async function handleProductionRoutes({ req, res, url, pathname, method }) {
  // 10. PRE-PRODUCTION (Unified Script Authorization Guard)
  if (pathname.startsWith('/production/')) {
    const staticSubPaths = ['/production/ai/providers', '/production/storyboard/preferences', '/production/storyboard/preferences/reset'];
    const isStaticStoryboardImg = /^\/production\/storyboard\/images\//.test(pathname);
    const prodScopeMatch = pathname.match(/^\/production\/([a-zA-Z0-9_-]+)(?:\/|$)/);
    if (prodScopeMatch && !staticSubPaths.includes(pathname) && !isStaticStoryboardImg && prodScopeMatch[1] !== 'ai' && prodScopeMatch[1] !== 'storyboard' && prodScopeMatch[1] !== 'recycle-bin') {
      const user = await getAuthUser(req, true);
      const requiredRole = method === 'GET' ? 'Viewer' : 'Editor';
      const access = authService.checkScriptAccess(user, prodScopeMatch[1], requiredRole);
      if (!access.allowed) { sendJson(res, access.status, { error: access.error }); return true; }
    }
  }

  const prodWsMatch = pathname.match(/^\/production\/([a-zA-Z0-9_-]+)$/);
  if (prodWsMatch && prodWsMatch[1] !== 'recycle-bin') {
    const scriptId = prodWsMatch[1];
    if (method === 'GET') {
      sendJson(res, 200, { workspace: productionService.getProductionWorkspace(scriptId) });
      return true;
    }
    if (method === 'PUT') {
      const body = await readBody(req);
      sendJson(res, 200, { workspace: productionService.updateProductionWorkspace(scriptId, body) });
      return true;
    }
  }

  const prodPinMatch = pathname.match(/^\/production\/([a-zA-Z0-9_-]+)\/pin$/);
  if (prodPinMatch && method === 'POST') {
    const body = await readBody(req);
    sendJson(res, 200, { workspace: productionService.pinSourceVersion(prodPinMatch[1], body.version) });
    return true;
  }

  const prodResMatch = pathname.match(/^\/production\/([a-zA-Z0-9_-]+)\/resources$/);
  if (prodResMatch) {
    const scriptId = prodResMatch[1];
    if (method === 'GET') {
      const category = url.searchParams.get('category');
      sendJson(res, 200, {
        resources: productionService.getProductionResources(scriptId, category),
        costSummary: productionService.getProductionResourceCostSummary(scriptId),
      });
      return true;
    }
    if (method === 'POST') {
      const body = await readBody(req);
      try {
        const resource = productionService.createProductionResource(scriptId, body);
        sendJson(res, 201, {
          resource,
          costSummary: productionService.getProductionResourceCostSummary(scriptId),
        });
      } catch (err) {
        sendJson(res, err.status || 400, { error: err.message });
      }
      return true;
    }
  }

  const prodResDetailMatch = pathname.match(/^\/production\/([a-zA-Z0-9_-]+)\/resources\/([a-zA-Z0-9_-]+)$/);
  if (prodResDetailMatch) {
    const scriptId = prodResDetailMatch[1];
    const resId = prodResDetailMatch[2];
    if (method === 'PUT') {
      const body = await readBody(req);
      try {
        const resource = productionService.updateProductionResource(scriptId, resId, body);
        sendJson(res, 200, {
          resource,
          costSummary: productionService.getProductionResourceCostSummary(scriptId),
        });
      } catch (err) {
        sendJson(res, err.status || 400, { error: err.message });
      }
      return true;
    }
    if (method === 'DELETE') {
      try {
        const deleted = productionService.deleteProductionResource(scriptId, resId);
        sendJson(res, 200, {
          ...deleted,
          costSummary: productionService.getProductionResourceCostSummary(scriptId),
        });
      } catch (err) {
        sendJson(res, err.status || 400, { error: err.message });
      }
      return true;
    }
  }

  const prodDocsMatch = pathname.match(/^\/production\/([a-zA-Z0-9_-]+)\/documents$/);
  if (prodDocsMatch) {
    const scriptId = prodDocsMatch[1];
    const user = await getAuthUser(req, false);
    if (user) {
      const access = authService.checkScriptAccess(user, scriptId, method === 'GET' ? 'Viewer' : 'Editor');
      if (!access.allowed) { sendJson(res, access.status, { error: access.error }); return true; }
    } else if (process.env.NODE_ENV !== 'test' || process.env.STRICT_AUTH === 'true') {
      sendJson(res, 401, { error: 'Authentication required' });
      return true;
    }
    if (method === 'GET') {
      sendJson(res, 200, { documents: productionService.getProductionDocuments(scriptId) });
      return true;
    }
    if (method === 'POST') {
      const body = await readBody(req);
      sendJson(res, 201, { document: productionService.createProductionDocument(scriptId, body) });
      return true;
    }
  }

  const prodDocsDetailMatch = pathname.match(/^\/production\/([a-zA-Z0-9_-]+)\/documents\/([a-zA-Z0-9_-]+)$/);
  if (prodDocsDetailMatch && method === 'DELETE') {
    const scriptId = prodDocsDetailMatch[1];
    const docId = prodDocsDetailMatch[2];
    const user = await getAuthUser(req, false);
    if (user) {
      const access = authService.checkScriptAccess(user, scriptId, 'Editor');
      if (!access.allowed) { sendJson(res, access.status, { error: access.error }); return true; }
    } else if (process.env.NODE_ENV !== 'test' || process.env.STRICT_AUTH === 'true') {
      sendJson(res, 401, { error: 'Authentication required' });
      return true;
    }
    sendJson(res, 200, productionService.deleteProductionDocument(scriptId, docId));
    return true;
  }

  const prodPropsMatch = pathname.match(/^\/production\/([a-zA-Z0-9_-]+)\/proposals$/);
  if (prodPropsMatch) {
    const scriptId = prodPropsMatch[1];
    if (method === 'GET') {
      sendJson(res, 200, { proposals: productionService.getProductionProposals(scriptId) });
      return true;
    }
    if (method === 'POST') {
      const body = await readBody(req);
      sendJson(res, 201, { proposal: productionService.createProductionProposal(scriptId, body) });
      return true;
    }
  }

  const prodPropReviewMatch = pathname.match(/^\/production\/([a-zA-Z0-9_-]+)\/proposals\/([a-zA-Z0-9_-]+)\/review$/);
  if (prodPropReviewMatch && method === 'POST') {
    const body = await readBody(req);
    sendJson(res, 200, { proposal: productionService.reviewProductionProposal(prodPropReviewMatch[1], prodPropReviewMatch[2], body.action, body.notes) });
    return true;
  }

  const prodAuditMatch = pathname.match(/^\/production\/([a-zA-Z0-9_-]+)\/audit$/);
  if (prodAuditMatch && method === 'GET') {
    sendJson(res, 200, { auditTrail: productionService.getProductionAuditTrail(prodAuditMatch[1]) });
    return true;
  }

  // 10.5. USER-WIDE & SCRIPT-SCOPED PRE-PRODUCTION RECYCLE BINS
  if (pathname === '/production/recycle-bin' && method === 'GET') {
    const user = await getAuthUser(req, true);
    if (!user) { sendJson(res, 401, { error: 'Authentication required' }); return true; }
    const moduleType = url.searchParams.get('moduleType') || null;
    sendJson(res, 200, { items: productionService.getUserProductionRecycleBin(user, moduleType, authService.checkScriptAccess) });
    return true;
  }

  if (pathname === '/production/recycle-bin/restore' && method === 'POST') {
    const user = await getAuthUser(req, true);
    if (!user) { sendJson(res, 401, { error: 'Authentication required' }); return true; }
    const body = await readBody(req);
    const scriptId = body?.scriptId;
    const access = authService.checkScriptAccess(user, scriptId, 'Editor');
    if (!access.allowed) { sendJson(res, access.status, { error: access.error }); return true; }
    sendJson(res, 200, await productionService.restoreProductionRecycleBinItem(scriptId, body.binId, { restoreParent: Boolean(body?.restoreParent) }));
    return true;
  }

  if (pathname === '/production/recycle-bin/restore-all' && method === 'POST') {
    const user = await getAuthUser(req, true);
    if (!user) { sendJson(res, 401, { error: 'Authentication required' }); return true; }
    const body = await readBody(req);
    if (body?.scriptId) {
      const access = authService.checkScriptAccess(user, body.scriptId, 'Editor');
      if (!access.allowed) { sendJson(res, access.status, { error: access.error }); return true; }
    }
    sendJson(res, 200, await productionService.restoreAllProductionRecycleBin({
      user,
      scriptId: body?.scriptId || null,
      moduleType: body?.moduleType || null,
      restoreParent: Boolean(body?.restoreParent),
      checkAccessFn: authService.checkScriptAccess
    }));
    return true;
  }

  if (pathname === '/production/recycle-bin/bulk-delete' && method === 'POST') {
    const user = await getAuthUser(req, true);
    if (!user) { sendJson(res, 401, { error: 'Authentication required' }); return true; }
    const body = await readBody(req);
    const pairs = Array.isArray(body?.items) ? body.items : [];
    for (const pair of pairs) {
      const sid = typeof pair === 'object' ? pair?.scriptId : body?.scriptId;
      if (sid) {
        const access = authService.checkScriptAccess(user, sid, 'Editor');
        if (!access.allowed && access.status !== 404) { sendJson(res, access.status, { error: access.error }); return true; }
      }
    }
    sendJson(res, 200, await productionService.bulkDeleteProductionRecycleBinItems(pairs, { user, checkAccessFn: authService.checkScriptAccess }));
    return true;
  }

  if (pathname === '/production/recycle-bin/empty' && method === 'POST') {
    const user = await getAuthUser(req, true);
    if (!user) { sendJson(res, 401, { error: 'Authentication required' }); return true; }
    const body = await readBody(req);
    if (body?.scriptId) {
      const access = authService.checkScriptAccess(user, body.scriptId, 'Editor');
      if (!access.allowed) { sendJson(res, access.status, { error: access.error }); return true; }
    }
    sendJson(res, 200, await productionService.emptyProductionRecycleBin(
      body?.scriptId || null,
      body?.moduleType || url.searchParams.get('moduleType'),
      { user, checkAccessFn: authService.checkScriptAccess }
    ));
    return true;
  }

  const prodRbMatch = pathname.match(/^\/production\/([a-zA-Z0-9_-]+)\/recycle-bin$/);
  if (prodRbMatch && method === 'GET') {
    const scriptId = prodRbMatch[1];
    const user = await getAuthUser(req, true);
    const access = authService.checkScriptAccess(user, scriptId, 'Viewer');
    if (!access.allowed) { sendJson(res, access.status, { error: access.error }); return true; }
    const moduleType = url.searchParams.get('moduleType') || null;
    sendJson(res, 200, { items: productionService.getProductionRecycleBin(scriptId, moduleType) });
    return true;
  }

  const prodRbRestoreMatch = pathname.match(/^\/production\/([a-zA-Z0-9_-]+)\/recycle-bin\/restore$/);
  if (prodRbRestoreMatch && method === 'POST') {
    const scriptId = prodRbRestoreMatch[1];
    const user = await getAuthUser(req, true);
    const access = authService.checkScriptAccess(user, scriptId, 'Editor');
    if (!access.allowed) { sendJson(res, access.status, { error: access.error }); return true; }
    const body = await readBody(req);
    sendJson(res, 200, await productionService.restoreProductionRecycleBinItem(scriptId, body.binId, {
      restoreParent: Boolean(body?.restoreParent),
      entityId: body?.entityId || null,
      moduleType: body?.moduleType || null
    }));
    return true;
  }

  const prodRbEmptyMatch = pathname.match(/^\/production\/([a-zA-Z0-9_-]+)\/recycle-bin\/empty$/);
  if (prodRbEmptyMatch && method === 'POST') {
    const scriptId = prodRbEmptyMatch[1];
    const user = await getAuthUser(req, true);
    const access = authService.checkScriptAccess(user, scriptId, 'Editor');
    if (!access.allowed) { sendJson(res, access.status, { error: access.error }); return true; }
    const body = await readBody(req);
    sendJson(res, 200, await productionService.emptyProductionRecycleBin(scriptId, body.moduleType || url.searchParams.get('moduleType')));
    return true;
  }

  const prodRbItemMatch = pathname.match(/^\/production\/([a-zA-Z0-9_-]+)\/recycle-bin\/([a-zA-Z0-9_-]+)$/);
  if (prodRbItemMatch && method === 'DELETE') {
    const scriptId = prodRbItemMatch[1];
    const binId = prodRbItemMatch[2];
    const user = await getAuthUser(req, true);
    const access = authService.checkScriptAccess(user, scriptId, 'Editor');
    if (!access.allowed) { sendJson(res, access.status, { error: access.error }); return true; }
    const entityId = url.searchParams.get('entityId') || null;
    const moduleType = url.searchParams.get('moduleType') || null;
    sendJson(res, 200, await productionService.permanentlyDeleteProductionRecycleBinItem(scriptId, binId, { entityId, moduleType }));
    return true;
  }

  // 11. SCENES & SCENE DETAILS
  const prodScenesMatch = pathname.match(/^\/production\/([a-zA-Z0-9_-]+)\/scenes$/);
  if (prodScenesMatch && method === 'GET') {
    sendJson(res, 200, { scenes: productionService.getProductionScenes(prodScenesMatch[1]) });
    return true;
  }

  const prodSceneDetailMatch = pathname.match(/^\/production\/([a-zA-Z0-9_-]+)\/scenes\/([a-zA-Z0-9_-]+)$/);
  if (prodSceneDetailMatch) {
    const scriptId = prodSceneDetailMatch[1];
    const sceneId = prodSceneDetailMatch[2];
    if (method === 'GET') {
      const scene = productionService.getProductionScene(scriptId, sceneId);
      if (!scene) { sendJson(res, 404, { error: 'Scene not found' }); return true; }
      sendJson(res, 200, { scene });
      return true;
    }
    if (method === 'PUT') {
      const body = await readBody(req);
      sendJson(res, 200, { scene: productionService.updateProductionScene(scriptId, sceneId, body) });
      return true;
    }
  }

  // 12b. PRODUCTION EXPORT CENTER (Authorized PDF & UTF-8 CSV)
  const prodExportMatch = pathname.match(/^\/production\/([a-zA-Z0-9_-]+)\/export$/);
  if (prodExportMatch && method === 'GET') {
    const scriptId = prodExportMatch[1];
    const user = await authService.verifyAuthToken(req.headers['authorization'], false);
    if (!user) { sendJson(res, 401, { error: 'Authentication required' }); return true; }
    const access = authService.checkScriptAccess(user, scriptId, 'Owner');
    if (!access.allowed) {
      sendJson(res, access.status, {
        error: 'Export is restricted for collaborators. Please ask the screenplay Owner to export.',
        code: db.e2ee?.[scriptId]?.enabled ? 'E2EE_EXPORT_RESTRICTED' : 'OWNER_EXPORT_ONLY'
      });
      return true;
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
        res.end(content);
        return true;
      }
      if (exportFormat === 'pdf') {
        const { filename, bytes } = await exportService.buildPdfExportBytes(data, exportType);
        res.statusCode = 200;
        res.setHeader('Content-Type', 'application/pdf');
        res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
        res.end(bytes);
        return true;
      }
      sendJson(res, 400, { error: 'Unsupported export format (use pdf or csv).' });
    } catch (expErr) {
      sendJson(res, 400, { error: expErr.message });
    }
    return true;
  }

  // 12. SCRIPT BREAKDOWN
  const prodBreakdownMatch = pathname.match(/^\/production\/([a-zA-Z0-9_-]+)\/breakdown$/);
  if (prodBreakdownMatch) {
    const scriptId = prodBreakdownMatch[1];
    if (method === 'GET') {
      sendJson(res, 200, { breakdown: productionService.getProductionBreakdown(scriptId, url.searchParams.get('category'), url.searchParams.get('scene')) });
      return true;
    }
    if (method === 'POST') {
      const body = await readBody(req);
      sendJson(res, 201, { item: productionService.createBreakdownItem(scriptId, body) });
      return true;
    }
  }

  const prodAutoBreakdownMatch = pathname.match(/^\/production\/([a-zA-Z0-9_-]+)\/auto-breakdown$/);
  if (prodAutoBreakdownMatch && method === 'POST') {
    const body = await readBody(req);
    sendJson(res, 200, productionService.autoExtractProductionBreakdown(prodAutoBreakdownMatch[1], {
      apply: body.apply !== false,
      screenplayOverride: body.screenplay || null
    }));
    return true;
  }

  const prodImportEvidenceMatch = pathname.match(/^\/production\/([a-zA-Z0-9_-]+)\/breakdown\/import-evidence$/);
  if (prodImportEvidenceMatch && method === 'POST') {
    const scriptId = prodImportEvidenceMatch[1];
    const user = await getAuthUser(req, true);
    const access = authService.checkScriptAccess(user, scriptId, 'Editor');
    if (!access.allowed) { sendJson(res, access.status, { error: access.error }); return true; }
    const body = await readBody(req);
    if (!Array.isArray(body?.evidenceIds)) {
      sendJson(res, 400, { error: 'evidenceIds array is required.' });
      return true;
    }
    const result = productionService.importBreakdownEvidence(scriptId, body.evidenceIds, {
      userId: user.id,
      userName: user.name || user.email || user.id,
    });
    sendJson(res, 200, result);
    return true;
  }

  // Durable Production Constraints (Shoot Days & Budget INR)
  const prodConstraintsMatch = pathname.match(/^\/production\/([a-zA-Z0-9_-]+)\/constraints$/);
  if (prodConstraintsMatch && method === 'GET') {
    const scriptId = prodConstraintsMatch[1];
    const user = await getAuthUser(req, true);
    const access = authService.checkScriptAccess(user, scriptId, 'Viewer');
    if (!access.allowed) { sendJson(res, access.status, { error: access.error }); return true; }
    const rev = url.searchParams.get('revisionHash') || null;
    sendJson(res, 200, productionService.getProductionConstraints(scriptId, rev));
    return true;
  }
  if (prodConstraintsMatch && method === 'PUT') {
    const scriptId = prodConstraintsMatch[1];
    const user = await getAuthUser(req, true);
    const access = authService.checkScriptAccess(user, scriptId, 'Editor');
    if (!access.allowed) { sendJson(res, access.status, { error: access.error }); return true; }
    const body = await readBody(req);
    try {
      const saved = productionService.saveProductionConstraints(scriptId, body, { userId: user.id });
      try {
        const intelMod = await import('../services/intelligenceService.js');
        const authoritative = intelMod.analyzeIntelligence(scriptId, { force: true });
        if (authoritative?.productionFeasibility) {
          saved.productionAnalysis = {
            score: authoritative.scores?.production ?? null,
            feasibility: authoritative.productionFeasibility,
          };
        }
      } catch (_) {}
      sendJson(res, 200, saved);
    } catch (err) {
      sendJson(res, err.status || 400, { error: err.message, current: err.current || null });
    }
    return true;
  }

  // Durable Production Extracted-Element Soft Deletions (Recycle Bin backed)
  const prodDeletedEvidenceMatch = pathname.match(/^\/production\/([a-zA-Z0-9_-]+)\/evidence-deletions$/);
  if (prodDeletedEvidenceMatch && method === 'GET') {
    const scriptId = prodDeletedEvidenceMatch[1];
    const user = await getAuthUser(req, true);
    const access = authService.checkScriptAccess(user, scriptId, 'Viewer');
    if (!access.allowed) { sendJson(res, access.status, { error: access.error }); return true; }
    const rev = url.searchParams.get('revisionHash') || null;
    sendJson(res, 200, productionService.getDeletedProductionEvidence(scriptId, rev));
    return true;
  }

  const prodDeleteEvidenceMatch = pathname.match(/^\/production\/([a-zA-Z0-9_-]+)\/breakdown\/delete-evidence$/);
  if (prodDeleteEvidenceMatch && method === 'POST') {
    const scriptId = prodDeleteEvidenceMatch[1];
    const user = await getAuthUser(req, true);
    const access = authService.checkScriptAccess(user, scriptId, 'Editor');
    if (!access.allowed) { sendJson(res, access.status, { error: access.error }); return true; }
    const body = await readBody(req);
    if (!Array.isArray(body?.evidenceIds)) {
      sendJson(res, 400, { error: 'evidenceIds array is required.' });
      return true;
    }
    const result = productionService.deleteProductionEvidence(scriptId, body.evidenceIds, {
      revisionHash: body?.revisionHash || null,
      userId: user.id,
      userName: user.name || user.email || user.id,
      elementsById: body?.elementsById || {},
    });
    sendJson(res, 200, result);
    return true;
  }

  const prodBreakdownItemMatch = pathname.match(/^\/production\/([a-zA-Z0-9_-]+)\/breakdown\/([a-zA-Z0-9_-]+)$/);
  if (prodBreakdownItemMatch && method === 'PUT') {
    const body = await readBody(req);
    sendJson(res, 200, { item: productionService.updateBreakdownItem(prodBreakdownItemMatch[1], prodBreakdownItemMatch[2], body) });
    return true;
  }
  if (prodBreakdownItemMatch && method === 'DELETE') {
    sendJson(res, 200, productionService.deleteBreakdownItem(prodBreakdownItemMatch[1], prodBreakdownItemMatch[2]));
    return true;
  }

  // 13. CALL SHEETS
  const prodCallSheetsMatch = pathname.match(/^\/production\/([a-zA-Z0-9_-]+)\/call-sheets$/);
  if (prodCallSheetsMatch) {
    const scriptId = prodCallSheetsMatch[1];
    if (method === 'GET') {
      sendJson(res, 200, { callSheets: productionService.getProductionCallSheets(scriptId) });
      return true;
    }
    if (method === 'POST') {
      const body = await readBody(req);
      sendJson(res, 201, { callSheet: productionService.createProductionCallSheet(scriptId, body) });
      return true;
    }
  }

  const prodCallSheetPublishMatch = pathname.match(/^\/production\/([a-zA-Z0-9_-]+)\/call-sheets\/([a-zA-Z0-9_-]+)\/publish$/);
  if (prodCallSheetPublishMatch && method === 'POST') {
    sendJson(res, 200, { callSheet: productionService.publishProductionCallSheet(prodCallSheetPublishMatch[1], prodCallSheetPublishMatch[2]) });
    return true;
  }

  const prodCallSheetDetailMatch = pathname.match(/^\/production\/([a-zA-Z0-9_-]+)\/call-sheets\/([a-zA-Z0-9_-]+)$/);
  if (prodCallSheetDetailMatch) {
    const scriptId = prodCallSheetDetailMatch[1];
    const csId = prodCallSheetDetailMatch[2];
    if (method === 'GET') {
      const callSheet = productionService.getProductionCallSheet(scriptId, csId);
      if (!callSheet) { sendJson(res, 404, { error: 'Call sheet not found' }); return true; }
      sendJson(res, 200, { callSheet });
      return true;
    }
    if (method === 'PUT') {
      const body = await readBody(req);
      sendJson(res, 200, { callSheet: productionService.updateProductionCallSheet(scriptId, csId, body) });
      return true;
    }
    if (method === 'DELETE') {
      sendJson(res, 200, productionService.deleteProductionCallSheet(scriptId, csId));
      return true;
    }
  }

  // 14. SHOOTING SCHEDULE
  const prodScheduleMatch = pathname.match(/^\/production\/([a-zA-Z0-9_-]+)\/schedule$/);
  if (prodScheduleMatch && method === 'GET') {
    sendJson(res, 200, { schedule: productionService.getProductionSchedule(prodScheduleMatch[1]) });
    return true;
  }

  const prodScheduleConfirmMatch = pathname.match(/^\/production\/([a-zA-Z0-9_-]+)\/schedule\/confirm$/);
  if (prodScheduleConfirmMatch && method === 'POST') {
    sendJson(res, 200, { schedule: productionService.confirmProductionSchedule(prodScheduleConfirmMatch[1]) });
    return true;
  }

  const prodScheduleDayPostMatch = pathname.match(/^\/production\/([a-zA-Z0-9_-]+)\/schedule\/day$/);
  if (prodScheduleDayPostMatch && method === 'POST') {
    const body = await readBody(req);
    sendJson(res, 201, { day: productionService.addProductionScheduleDay(prodScheduleDayPostMatch[1], body) });
    return true;
  }

  const prodScheduleDayMatch = pathname.match(/^\/production\/([a-zA-Z0-9_-]+)\/schedule\/day\/([0-9]+)$/);
  if (prodScheduleDayMatch) {
    const scriptId = prodScheduleDayMatch[1];
    const dayNum = prodScheduleDayMatch[2];
    if (method === 'PUT') {
      const body = await readBody(req);
      sendJson(res, 200, { day: productionService.updateProductionScheduleDay(scriptId, dayNum, body) });
      return true;
    }
    if (method === 'DELETE') {
      sendJson(res, 200, productionService.deleteProductionScheduleDay(scriptId, dayNum));
      return true;
    }
  }

  // 15. READINESS CHECKS
  const prodReadinessMatch = pathname.match(/^\/production\/([a-zA-Z0-9_-]+)\/readiness$/);
  if (prodReadinessMatch && method === 'GET') {
    sendJson(res, 200, { readiness: productionService.getProductionReadiness(prodReadinessMatch[1]) });
    return true;
  }

  const prodReadinessResolveMatch = pathname.match(/^\/production\/([a-zA-Z0-9_-]+)\/readiness\/([a-zA-Z0-9_-]+)\/resolve$/);
  if (prodReadinessResolveMatch && method === 'POST') {
    sendJson(res, 200, { readinessItem: productionService.resolveProductionReadiness(prodReadinessResolveMatch[1], prodReadinessResolveMatch[2]) });
    return true;
  }

  // 16. RESTORE SNAPSHOT
  const prodRestoreMatch = pathname.match(/^\/production\/([a-zA-Z0-9_-]+)\/restore$/);
  if (prodRestoreMatch && method === 'POST') {
    const body = await readBody(req);
    sendJson(res, 200, { workspace: productionService.restoreProductionSnapshot(prodRestoreMatch[1], body.version) });
    return true;
  }

  // 17. STORYBOARD STUDIO ENDPOINTS
  if (pathname === '/production/ai/providers' && method === 'GET') {
    const user = await getAuthUser(req, true);
    if (!user) { sendJson(res, 401, { error: 'Authentication required' }); return true; }
    sendJson(res, 200, { providers: storyboardService.getAiProviders() });
    return true;
  }

  if (pathname === '/production/storyboard/preferences') {
    const user = await getAuthUser(req, true);
    if (!user) { sendJson(res, 401, { error: 'Authentication required' }); return true; }
    if (method === 'GET') {
      sendJson(res, 200, { preferences: getUserSettings(user).storyboard });
      return true;
    }
    if (method === 'PUT') {
      const body = await readBody(req);
      const updated = updateUserSettings(user, { storyboard: body });
      sendJson(res, 200, { preferences: updated.storyboard });
      return true;
    }
  }

  if (pathname === '/production/storyboard/preferences/reset' && method === 'POST') {
    const user = await getAuthUser(req, true);
    if (!user) { sendJson(res, 401, { error: 'Authentication required' }); return true; }
    const defaults = storyboardService.resetStoryboardPreferences();
    const updated = updateUserSettings(user, { storyboard: defaults });
    sendJson(res, 200, { preferences: updated.storyboard, success: true });
    return true;
  }

  if (pathname === '/storyboard/recycle-bin' && method === 'GET') {
    const user = await getAuthUser(req, true);
    if (!user) { sendJson(res, 401, { error: 'Authentication required' }); return true; }
    sendJson(res, 200, { items: storyboardService.getUserRecycleBin(user, authService.checkScriptAccess) });
    return true;
  }

  if (pathname === '/storyboard/recycle-bin/restore' && method === 'POST') {
    const user = await getAuthUser(req, true);
    if (!user) { sendJson(res, 401, { error: 'Authentication required' }); return true; }
    const body = await readBody(req);
    const access = authService.checkScriptAccess(user, body?.scriptId, 'Editor');
    if (!access.allowed) { sendJson(res, access.status, { error: access.error }); return true; }
    sendJson(res, 200, storyboardService.restoreRecycleBinItem(body.scriptId, body.itemId, { restoreParent: Boolean(body?.restoreParent) }));
    return true;
  }

  if (pathname === '/storyboard/recycle-bin/restore-all' && method === 'POST') {
    const user = await getAuthUser(req, true);
    if (!user) { sendJson(res, 401, { error: 'Authentication required' }); return true; }
    const body = await readBody(req);
    if (body?.scriptId) {
      const access = authService.checkScriptAccess(user, body.scriptId, 'Editor');
      if (!access.allowed) { sendJson(res, access.status, { error: access.error }); return true; }
    }
    sendJson(res, 200, storyboardService.restoreAllStoryboardRecycleBin({
      user,
      scriptId: body?.scriptId || null,
      restoreParent: Boolean(body?.restoreParent),
      checkAccessFn: authService.checkScriptAccess
    }));
    return true;
  }

  if (pathname === '/storyboard/recycle-bin/bulk-delete' && method === 'POST') {
    const user = await getAuthUser(req, true);
    if (!user) { sendJson(res, 401, { error: 'Authentication required' }); return true; }
    const body = await readBody(req);
    const pairs = Array.isArray(body?.items) ? body.items : [];
    for (const pair of pairs) {
      const sid = typeof pair === 'object' ? pair?.scriptId : body?.scriptId;
      if (sid) {
        const access = authService.checkScriptAccess(user, sid, 'Editor');
        if (!access.allowed && access.status !== 404) { sendJson(res, access.status, { error: access.error }); return true; }
      }
    }
    sendJson(res, 200, storyboardService.bulkDeleteStoryboardRecycleBinItems(pairs, { user, checkAccessFn: authService.checkScriptAccess }));
    return true;
  }

  if (pathname === '/storyboard/recycle-bin/empty' && method === 'POST') {
    const user = await getAuthUser(req, true);
    if (!user) { sendJson(res, 401, { error: 'Authentication required' }); return true; }
    const body = await readBody(req);
    if (body?.scriptId) {
      const access = authService.checkScriptAccess(user, body.scriptId, 'Editor');
      if (!access.allowed) { sendJson(res, access.status, { error: access.error }); return true; }
    }
    sendJson(res, 200, storyboardService.emptyRecycleBin(body?.scriptId || null, { user, checkAccessFn: authService.checkScriptAccess }));
    return true;
  }

  const prodSbRbMatch = pathname.match(/^\/production\/([a-zA-Z0-9_-]+)\/storyboard\/recycle-bin$/);
  if (prodSbRbMatch && method === 'GET') {
    const scriptId = prodSbRbMatch[1];
    const user = await getAuthUser(req, true);
    const access = authService.checkScriptAccess(user, scriptId, 'Viewer');
    if (!access.allowed) { sendJson(res, access.status, { error: access.error }); return true; }
    sendJson(res, 200, { items: storyboardService.getRecycleBin(scriptId) });
    return true;
  }

  const prodSbRbRestoreMatch = pathname.match(/^\/production\/([a-zA-Z0-9_-]+)\/storyboard\/recycle-bin\/restore$/);
  if (prodSbRbRestoreMatch && method === 'POST') {
    const scriptId = prodSbRbRestoreMatch[1];
    const user = await getAuthUser(req, true);
    const access = authService.checkScriptAccess(user, scriptId, 'Editor');
    if (!access.allowed) { sendJson(res, access.status, { error: access.error }); return true; }
    const body = await readBody(req);
    sendJson(res, 200, storyboardService.restoreRecycleBinItem(scriptId, body.itemId, { restoreParent: Boolean(body?.restoreParent) }));
    return true;
  }

  const prodSbRbEmptyMatch = pathname.match(/^\/production\/([a-zA-Z0-9_-]+)\/storyboard\/recycle-bin\/empty$/);
  if (prodSbRbEmptyMatch && method === 'POST') {
    const scriptId = prodSbRbEmptyMatch[1];
    const user = await getAuthUser(req, true);
    const access = authService.checkScriptAccess(user, scriptId, 'Editor');
    if (!access.allowed) { sendJson(res, access.status, { error: access.error }); return true; }
    sendJson(res, 200, storyboardService.emptyRecycleBin(scriptId));
    return true;
  }

  const prodSbRbItemMatch = pathname.match(/^\/production\/([a-zA-Z0-9_-]+)\/storyboard\/recycle-bin\/([a-zA-Z0-9_-]+)$/);
  if (prodSbRbItemMatch && method === 'DELETE') {
    const scriptId = prodSbRbItemMatch[1];
    const user = await getAuthUser(req, true);
    const access = authService.checkScriptAccess(user, scriptId, 'Editor');
    if (!access.allowed) { sendJson(res, access.status, { error: access.error }); return true; }
    sendJson(res, 200, storyboardService.permanentlyDeleteRecycleBinItem(scriptId, prodSbRbItemMatch[2]));
    return true;
  }

  const prodSbSceneDeleteMatch = pathname.match(/^\/production\/([a-zA-Z0-9_-]+)\/storyboard\/scenes\/([a-zA-Z0-9_-]+)\/soft-delete$/);
  if (prodSbSceneDeleteMatch && method === 'POST') {
    const scriptId = prodSbSceneDeleteMatch[1];
    const user = await getAuthUser(req, true);
    const access = authService.checkScriptAccess(user, scriptId, 'Editor');
    if (!access.allowed) { sendJson(res, access.status, { error: access.error }); return true; }
    sendJson(res, 200, storyboardService.softDeleteScene(scriptId, prodSbSceneDeleteMatch[2]));
    return true;
  }

  const prodSbListMatch = pathname.match(/^\/production\/([a-zA-Z0-9_-]+)\/storyboards$/);
  if (prodSbListMatch && method === 'GET') {
    const scriptId = prodSbListMatch[1];
    const user = await getAuthUser(req, true);
    const access = authService.checkScriptAccess(user, scriptId, 'Viewer');
    if (!access.allowed) { sendJson(res, access.status, { error: access.error }); return true; }
    sendJson(res, 200, { storyboards: storyboardService.getStoryboards(scriptId) });
    return true;
  }

  const prodSbMatch = pathname.match(/^\/production\/([a-zA-Z0-9_-]+)\/storyboard$/);
  if (prodSbMatch) {
    const scriptId = prodSbMatch[1];
    const user = await getAuthUser(req, true);
    if (method === 'GET') {
      const access = authService.checkScriptAccess(user, scriptId, 'Viewer');
      if (!access.allowed) { sendJson(res, access.status, { error: access.error }); return true; }
      const sceneId = url.searchParams.get('sceneId') || 'scene-1';
      sendJson(res, 200, { storyboard: storyboardService.getStoryboardByScene(scriptId, sceneId) });
      return true;
    }
    if (method === 'POST') {
      const access = authService.checkScriptAccess(user, scriptId, 'Editor');
      if (!access.allowed) { sendJson(res, access.status, { error: access.error }); return true; }
      const body = await readBody(req);
      sendJson(res, 200, { storyboard: storyboardService.saveStoryboard(scriptId, body) });
      return true;
    }
  }

  const prodSbShotsMatch = pathname.match(/^\/production\/([a-zA-Z0-9_-]+)\/storyboard\/([a-zA-Z0-9_-]+)\/shots$/);
  if (prodSbShotsMatch && method === 'POST') {
    const scriptId = prodSbShotsMatch[1];
    const user = await getAuthUser(req, true);
    const access = authService.checkScriptAccess(user, scriptId, 'Editor');
    if (!access.allowed) { sendJson(res, access.status, { error: access.error }); return true; }
    const body = await readBody(req);
    sendJson(res, 201, storyboardService.addShot(scriptId, prodSbShotsMatch[2], body));
    return true;
  }

  const prodSbShotDetailMatch = pathname.match(/^\/production\/([a-zA-Z0-9_-]+)\/storyboard\/([a-zA-Z0-9_-]+)\/shots\/([a-zA-Z0-9_-]+)$/);
  if (prodSbShotDetailMatch) {
    const [, scriptId, sceneId, shotId] = prodSbShotDetailMatch;
    const user = await getAuthUser(req, true);
    const access = authService.checkScriptAccess(user, scriptId, 'Editor');
    if (!access.allowed) { sendJson(res, access.status, { error: access.error }); return true; }
    if (method === 'PUT') {
      const body = await readBody(req);
      sendJson(res, 200, storyboardService.updateShot(scriptId, sceneId, shotId, body));
      return true;
    }
    if (method === 'DELETE') {
      sendJson(res, 200, storyboardService.deleteShot(scriptId, sceneId, shotId));
      return true;
    }
  }

  const prodSbRestoreMatch = pathname.match(/^\/production\/([a-zA-Z0-9_-]+)\/storyboard\/([a-zA-Z0-9_-]+)\/shots\/([a-zA-Z0-9_-]+)\/restore$/);
  if (prodSbRestoreMatch && method === 'POST') {
    const [, scriptId, sceneId, shotId] = prodSbRestoreMatch;
    const user = await getAuthUser(req, true);
    const access = authService.checkScriptAccess(user, scriptId, 'Editor');
    if (!access.allowed) { sendJson(res, access.status, { error: access.error }); return true; }
    const body = await readBody(req);
    sendJson(res, 200, storyboardService.restoreShotVersion(scriptId, sceneId, shotId, body.historyIndex, user));
    return true;
  }

  const prodSbReorderMatch = pathname.match(/^\/production\/([a-zA-Z0-9_-]+)\/storyboard\/([a-zA-Z0-9_-]+)\/reorder$/);
  if (prodSbReorderMatch && method === 'POST') {
    const [, scriptId, sceneId] = prodSbReorderMatch;
    const user = await getAuthUser(req, true);
    const access = authService.checkScriptAccess(user, scriptId, 'Editor');
    if (!access.allowed) { sendJson(res, access.status, { error: access.error }); return true; }
    const body = await readBody(req);
    sendJson(res, 200, storyboardService.reorderShots(scriptId, sceneId, body.shotIds));
    return true;
  }

  const prodSbApproveMatch = pathname.match(/^\/production\/([a-zA-Z0-9_-]+)\/storyboard\/([a-zA-Z0-9_-]+)\/shots\/([a-zA-Z0-9_-]+)\/approve$/);
  if (prodSbApproveMatch && method === 'POST') {
    const [, scriptId, sceneId, shotId] = prodSbApproveMatch;
    const user = await getAuthUser(req, true);
    const access = authService.checkScriptAccess(user, scriptId, 'Editor');
    if (!access.allowed) { sendJson(res, access.status, { error: access.error }); return true; }
    const body = await readBody(req);
    sendJson(res, 200, storyboardService.approveShot(scriptId, sceneId, shotId, body.status, body.notes, user, access.role));
    return true;
  }

  const prodSbBatchApproveMatch = pathname.match(/^\/production\/([a-zA-Z0-9_-]+)\/storyboard\/([a-zA-Z0-9_-]+)\/batch-approve$/);
  if (prodSbBatchApproveMatch && method === 'POST') {
    const [, scriptId, sceneId] = prodSbBatchApproveMatch;
    const user = await getAuthUser(req, true);
    const access = authService.checkScriptAccess(user, scriptId, 'Editor');
    if (!access.allowed) { sendJson(res, access.status, { error: access.error }); return true; }
    const body = await readBody(req);
    sendJson(res, 200, storyboardService.batchApproveShots(scriptId, sceneId, body.shotIds, body.status, body.notes, user, access.role));
    return true;
  }

  const prodSbJobCreateMatch = pathname.match(/^\/(?:api\/v1|production\/([a-zA-Z0-9_-]+))\/storyboard\/jobs\/generate$/);
  if (prodSbJobCreateMatch && method === 'POST') {
    const user = await getAuthUser(req, true);
    const body = await readBody(req);
    const scriptId = prodSbJobCreateMatch[1] || body.scriptId;
    if (!scriptId) { sendJson(res, 400, { error: 'scriptId is required for storyboard job generation' }); return true; }
    const access = authService.checkScriptAccess(user, scriptId, 'Editor');
    if (!access.allowed) { sendJson(res, access.status, { error: access.error }); return true; }
    try {
      sendJson(res, 202, storyboardService.createGenerationJob(scriptId, body));
    } catch (err) {
      sendError(res, err, 400);
    }
    return true;
  }

  const prodSbJobStatusMatch = pathname.match(/^\/(?:api\/v1|production\/[a-zA-Z0-9_-]+)\/storyboard\/jobs\/([a-zA-Z0-9_.-]+)$/);
  if (prodSbJobStatusMatch && method === 'GET') {
    const user = await getAuthUser(req, true);
    const job = storyboardService.getGenerationJob(prodSbJobStatusMatch[1]);
    if (!job) { sendJson(res, 404, { error: 'Job not found' }); return true; }
    const access = authService.checkScriptAccess(user, job.scriptId, 'Viewer');
    if (!access.allowed) { sendJson(res, access.status, { error: access.error }); return true; }
    sendJson(res, 200, job);
    return true;
  }

  const prodSbSignedUrlMatch = pathname.match(/^\/production\/([a-zA-Z0-9_-]+)\/storyboard\/signed-url$/);
  if (prodSbSignedUrlMatch && method === 'POST') {
    const scriptId = prodSbSignedUrlMatch[1];
    const user = await authService.verifyAuthToken(req.headers['authorization'], false);
    if (!user) { sendJson(res, 401, { error: 'Authentication required' }); return true; }
    const access = authService.checkScriptAccess(user, scriptId, 'Viewer');
    if (!access.allowed) { sendJson(res, access.status, { error: access.error }); return true; }
    const body = await readBody(req);
    if (!body.storagePath) { sendJson(res, 400, { error: 'Missing storagePath in request body' }); return true; }
    const pathVal = storyboardService.validateStoragePathOwnership(scriptId, body.storagePath);
    if (!pathVal.valid) { sendJson(res, pathVal.status || 403, { error: pathVal.error }); return true; }
    try {
      const signedUrl = await storyboardService.createSignedImageUrl(body.storagePath, body.expiresIn || 3600, scriptId);
      if (!signedUrl) { sendJson(res, 404, { error: 'Failed to generate signed URL for storage path' }); return true; }
      sendJson(res, 200, { success: true, signedUrl, storagePath: body.storagePath, expiresIn: body.expiresIn || 3600 });
    } catch (err) {
      sendJson(res, 500, { error: err.message });
    }
    return true;
  }

  const prodSbDownloadMatch = pathname.match(/^\/production\/([a-zA-Z0-9_-]+)\/storyboard\/download$/);
  if (prodSbDownloadMatch && method === 'GET') {
    const scriptId = prodSbDownloadMatch[1];
    const user = await authService.verifyAuthToken(req.headers['authorization'], false);
    if (!user) { sendJson(res, 401, { error: 'Authentication required' }); return true; }
    const access = authService.checkScriptAccess(user, scriptId, 'Viewer');
    if (!access.allowed) { sendJson(res, access.status, { error: access.error }); return true; }
    const storagePathParam = url.searchParams.get('storagePath');
    const filenameParam = url.searchParams.get('filename');
    if (storagePathParam && (storagePathParam.includes('..') || storagePathParam.includes('\\'))) {
      sendJson(res, 400, { error: 'Path traversal rejected' }); return true;
    }
    if (filenameParam && (filenameParam.includes('..') || filenameParam.includes('/') || filenameParam.includes('\\'))) {
      sendJson(res, 400, { error: 'Path traversal rejected' }); return true;
    }
    let resolvedStoragePath = storagePathParam;
    if (resolvedStoragePath) {
      const pathVal = storyboardService.validateStoragePathOwnership(scriptId, resolvedStoragePath);
      if (!pathVal.valid) { sendJson(res, pathVal.status || 403, { error: pathVal.error }); return true; }
    } else if (filenameParam) {
      const safeBase = path.basename(filenameParam);
      resolvedStoragePath = `storyboards/${scriptId}/${safeBase}`;
      const pathVal = storyboardService.validateStoragePathOwnership(scriptId, resolvedStoragePath);
      if (!pathVal.valid) { sendJson(res, pathVal.status || 403, { error: pathVal.error }); return true; }
    } else {
      sendJson(res, 400, { error: 'Missing storagePath or filename parameter' }); return true;
    }

    const safeFilename = path.basename(resolvedStoragePath);
    let buffer = null;
    let contentType = 'image/jpeg';
    const signedUrl = await storyboardService.createSignedImageUrl(resolvedStoragePath, 300, scriptId);
    if (signedUrl) {
      try {
        const resp = await fetch(signedUrl);
        if (resp.ok) {
          buffer = Buffer.from(await resp.arrayBuffer());
          contentType = resp.headers.get('content-type') || contentType;
        }
      } catch (_) {}
    }
    if (!buffer) {
      const baseDir = process.cwd().endsWith('backend') ? path.resolve(process.cwd(), '..') : process.cwd();
      const candidates = [
        path.resolve(baseDir, 'backend', 'data', 'storage', 'storyboard', safeFilename),
        path.resolve(baseDir, 'frontend', 'public', 'assets', 'storyboard', 'generated', safeFilename),
        path.resolve(baseDir, 'frontend', 'public', 'assets', 'storyboard', safeFilename)
      ];
      const found = candidates.find(c => fs.existsSync(c) && fs.statSync(c).isFile());
      if (found) {
        buffer = fs.readFileSync(found);
        const ext = path.extname(found).toLowerCase();
        contentType = ext === '.png' ? 'image/png' : (ext === '.webp' ? 'image/webp' : 'image/jpeg');
      }
    }
    if (!buffer) { sendJson(res, 404, { error: 'Image not found' }); return true; }
    res.statusCode = 200;
    res.setHeader('Content-Type', contentType);
    res.setHeader('Content-Disposition', `attachment; filename="${safeFilename}"`);
    res.end(buffer);
    return true;
  }

  const prodSbGenShotMatch = pathname.match(/^\/production\/([a-zA-Z0-9_-]+)\/storyboard\/generate-shot$/);
  if (prodSbGenShotMatch && method === 'POST') {
    const scriptId = prodSbGenShotMatch[1];
    const user = await authService.verifyAuthToken(req.headers['authorization'], false);
    if (!user) { sendJson(res, 401, { error: 'Authentication required' }); return true; }
    const access = authService.checkScriptAccess(user, scriptId, 'Editor');
    if (!access.allowed) { sendJson(res, access.status, { error: access.error }); return true; }
    const body = await readBody(req);
    try {
      sendJson(res, 200, await storyboardService.generateShotImage({ ...body, scriptId }));
    } catch (err) {
      sendJson(res, 400, { error: err.message, provider: body.provider });
    }
    return true;
  }

  const prodSbGenSeqMatch = pathname.match(/^\/production\/([a-zA-Z0-9_-]+)\/storyboard\/generate-sequence$/);
  if (prodSbGenSeqMatch && method === 'POST') {
    const scriptId = prodSbGenSeqMatch[1];
    const user = await authService.verifyAuthToken(req.headers['authorization'], false);
    if (!user) { sendJson(res, 401, { error: 'Authentication required' }); return true; }
    const access = authService.checkScriptAccess(user, scriptId, 'Editor');
    if (!access.allowed) { sendJson(res, access.status, { error: access.error }); return true; }
    const body = await readBody(req);
    try {
      sendJson(res, 200, await storyboardService.generateSceneSequence(scriptId, body.sceneId, body));
    } catch (err) {
      sendJson(res, 400, { error: err.message, provider: body.provider });
    }
    return true;
  }

  const prodSbUploadMatch = pathname.match(/^\/production\/([a-zA-Z0-9_-]+)\/storyboard\/upload$/);
  if (prodSbUploadMatch && method === 'POST') {
    const scriptId = prodSbUploadMatch[1];
    const user = await authService.verifyAuthToken(req.headers['authorization'], false);
    if (!user) { sendJson(res, 401, { error: 'Authentication required' }); return true; }
    const access = authService.checkScriptAccess(user, scriptId, 'Editor');
    if (!access.allowed) { sendJson(res, access.status, { error: access.error }); return true; }
    const body = await readBody(req);
    if (!body.imageData) { sendJson(res, 400, { error: 'Missing imageData in request body' }); return true; }
    try {
      const base64Data = body.imageData.replace(/^data:image\/[a-z]+;base64,/, '');
      const buf = Buffer.from(base64Data, 'base64');
      sendJson(res, 200, await storyboardService.uploadShotImage(buf, body.extension || 'jpg', scriptId));
    } catch (err) {
      sendJson(res, 400, { error: err.message });
    }
    return true;
  }

  const prodSbImgMatch = pathname.match(/^\/(?:production\/storyboard\/images|(?:api\/)?v1\/storage\/storyboard)\/([a-zA-Z0-9_.-]+)$/);
  if (prodSbImgMatch && method === 'GET') {
    const filename = prodSbImgMatch[1];
    const queryToken = url.searchParams.get('token');
    const user = queryToken ? await authService.verifyAuthToken(`Bearer ${queryToken}`, false) : await getAuthUser(req, true);
    if (!user) { sendJson(res, 401, { error: 'Authentication required to access storyboard images' }); return true; }
    const owningScripts = storyboardService.getScriptsOwningAsset(filename);
    const requestedScriptId = url.searchParams.get('scriptId');
    const scriptsToCheck = owningScripts.length > 0 ? owningScripts : (requestedScriptId ? [requestedScriptId] : []);
    if (scriptsToCheck.length === 0) { sendJson(res, 403, { error: 'Access denied: Unable to verify image project ownership' }); return true; }
    const hasAccess = scriptsToCheck.some(sid => authService.checkScriptAccess(user, sid, 'Viewer').allowed);
    if (!hasAccess) { sendJson(res, 403, { error: 'Access denied: You are not authorized to view this storyboard image' }); return true; }

    const baseDir = process.cwd().endsWith('backend') ? path.resolve(process.cwd(), '..') : process.cwd();
    const candidates = [
      path.resolve(baseDir, 'backend', 'data', 'storage', 'storyboard', filename),
      path.resolve(baseDir, 'frontend', 'public', 'assets', 'storyboard', 'generated', filename)
    ];
    let found = candidates.find(c => fs.existsSync(c) && fs.statSync(c).isFile());
    if (!found) found = await storyboardService.recoverMissingImage(filename);
    if (found) {
      const ext = path.extname(found).toLowerCase();
      const mimeTypes = { '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png', '.webp': 'image/webp' };
      res.statusCode = 200;
      res.setHeader('Content-Type', mimeTypes[ext] || 'image/jpeg');
      res.setHeader('Cache-Control', 'private, max-age=3600');
      fs.createReadStream(found).pipe(res);
      return true;
    }
    sendJson(res, 404, { error: `Image not found: ${filename}` });
    return true;
  }

  const cleanAssetPath = pathname.replace(/^\/?(Scriptora\/)?assets\//, '');
  if (pathname.includes('/assets/')) {
    const candidates = [
      path.resolve('frontend/public/assets', cleanAssetPath),
      path.resolve('frontend/dist/assets', cleanAssetPath)
    ];
    const found = candidates.find(c => fs.existsSync(c) && fs.statSync(c).isFile());
    if (found) {
      const ext = path.extname(found).toLowerCase();
      const mimeTypes = { '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png', '.svg': 'image/svg+xml', '.webp': 'image/webp', '.gif': 'image/gif', '.css': 'text/css', '.js': 'application/javascript' };
      res.statusCode = 200;
      res.setHeader('Content-Type', mimeTypes[ext] || 'application/octet-stream');
      res.setHeader('Cache-Control', 'public, max-age=86400');
      fs.createReadStream(found).pipe(res);
      return true;
    }
  }

  return false;
}
