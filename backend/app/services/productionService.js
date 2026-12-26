import { db, persistScriptState } from '../models/db.js';
import { restorePlanningBeatFromBin } from './planningService.js';
import { extractProductionBreakdownDeterministic } from './deterministic/productionExtractor.js';
import { normalizeResourceCosting, aggregateProductionResourceCosts } from '../../../shared/screenplay-core/src/resourceCosting.js';

// Pre-Production Service: Foundational Data Architecture & Operations
// Supports standalone screenplay production workspaces as well as multi-screenplay projects.

export function getProductionWorkspace(scriptId = null) {
  if (!scriptId) return null;
  let ws = db.productionWorkspaces.find(w => w.scriptId === scriptId);
  if (!ws) {
    const script = db.scripts.find(s => s.id === scriptId);
    if (!script) return null;
    ws = {
      id: `prod-ws-${scriptId}`,
      projectId: script.projectId || `proj-${scriptId}`,
      projectName: script.title,
      scriptId: scriptId,
      screenplayTitle: script.title,
      pinnedSourceVersion: script.draft || "Draft 1.0",
      pinnedSourceVersionHash: `v1.0-${scriptId}`,
      pinnedTimestamp: "Just now",
      currentScriptDraft: script.draft || "Draft 1.0",
      isStale: false,
      mode: "simple",
      userRole: "Owner", // Current user role for this workspace
      roles: ["Owner", "Director", "Assistant Director", "Production", "Department Member", "Viewer"],
      stats: {
        totalScenes: 0,
        breakdownElements: 0,
        callSheetsCount: 0,
        shootingDays: 0,
        pendingProposals: 0,
        completedApprovals: 0
      },
      updatedAt: new Date().toISOString()
    };
    db.productionWorkspaces.push(ws);
  } else {
    // Check staleness against current script draft
    const script = db.scripts.find(s => s.id === scriptId);
    if (script && script.draft !== ws.pinnedSourceVersion) {
      ws.currentScriptDraft = script.draft;
      ws.isStale = true;
    } else {
      ws.isStale = false;
    }
  }
  return ws;
}

export function updateProductionWorkspace(scriptId, updates) {
  const ws = getProductionWorkspace(scriptId);
  if (!ws) throw new Error("Production workspace not found for script");
  Object.assign(ws, updates);
  ws.updatedAt = new Date().toISOString();
  
  // Log audit event
  logProductionAudit(scriptId, {
    action: "UPDATE_WORKSPACE_SETTINGS",
    category: "WORKSPACE",
    details: `Updated workspace configuration (Mode: ${ws.mode}, Role: ${ws.userRole})`,
    sourceVersion: ws.pinnedSourceVersion
  });
  
  return ws;
}

export function pinSourceVersion(scriptId, newVersion) {
  const ws = getProductionWorkspace(scriptId);
  if (!ws) throw new Error("Production workspace not found for script");
  const oldVersion = ws.pinnedSourceVersion;
  ws.pinnedSourceVersion = newVersion;
  ws.pinnedTimestamp = "Just now";
  ws.isStale = false;
  ws.updatedAt = new Date().toISOString();

  logProductionAudit(scriptId, {
    action: "PIN_SOURCE_VERSION",
    category: "VERSION_INTEGRITY",
    details: `Updated pinned source version from ${oldVersion} to ${newVersion}`,
    sourceVersion: newVersion
  });

  return ws;
}

export function getProductionResources(scriptId = null, category = null) {
  if (!scriptId) return [];
  let list = db.productionResources.filter(r => r.scriptId === scriptId);
  if (category && category !== 'all') {
    list = list.filter(r => r.category.toLowerCase() === category.toLowerCase());
  }
  return list;
}

export function getProductionDocuments(scriptId = null) {
  if (!scriptId) return [];
  return db.productionDocuments.filter(d => d.scriptId === scriptId);
}

export function getProductionProposals(scriptId = null) {
  if (!scriptId) return [];
  return db.productionProposals.filter(p => p.scriptId === scriptId);
}

export function createProductionProposal(scriptId, proposalData) {
  const ws = getProductionWorkspace(scriptId);
  const newProposal = {
    id: `prop-${Date.now()}`,
    scriptId,
    sourceVersion: ws?.pinnedSourceVersion || "Draft 1.0",
    title: proposalData.title || "Production Schedule Adjustment",
    description: proposalData.description || "",
    category: proposalData.category || "Schedule",
    submittedBy: proposalData.submittedBy || "Collaborator",
    submitterRole: proposalData.submitterRole || "Director",
    status: "Awaiting review", // Draft, Proposed change, Awaiting review, Accepted, Rejected, Conflict, Confirmed
    impact: proposalData.impact || "Schedule adjustment",
    createdAt: new Date().toISOString(),
    resolvedAt: null,
    resolutionNotes: null
  };

  db.productionProposals.unshift(newProposal);

  logProductionAudit(scriptId, {
    action: "SUBMIT_PROPOSAL",
    category: "CHANGE_MANAGEMENT",
    details: `Proposal "${newProposal.title}" submitted by ${newProposal.submittedBy}`,
    sourceVersion: ws?.pinnedSourceVersion || "Draft 1.0"
  });

  return newProposal;
}

export function reviewProductionProposal(scriptId, proposalId, action, reviewNotes = '') {
  const proposal = db.productionProposals.find(p => p.id === proposalId);
  if (!proposal) {
    throw new Error("Proposal not found");
  }

  const ws = getProductionWorkspace(scriptId);
  if (action === 'accept') {
    proposal.status = "Accepted";
    proposal.resolvedAt = new Date().toISOString();
    proposal.resolutionNotes = reviewNotes || "Accepted by Owner. Production records updated.";

    logProductionAudit(scriptId, {
      action: "ACCEPT_PROPOSAL",
      category: "APPROVAL",
      details: `Proposal "${proposal.title}" approved and confirmed by Owner`,
      sourceVersion: ws?.pinnedSourceVersion || "Draft 1.0"
    });
  } else if (action === 'reject') {
    proposal.status = "Rejected";
    proposal.resolvedAt = new Date().toISOString();
    proposal.resolutionNotes = reviewNotes || "Declined during review.";

    logProductionAudit(scriptId, {
      action: "REJECT_PROPOSAL",
      category: "APPROVAL",
      details: `Proposal "${proposal.title}" rejected by Owner: ${reviewNotes}`,
      sourceVersion: ws?.pinnedSourceVersion || "Draft 1.0"
    });
  } else if (action === 'conflict') {
    proposal.status = "Conflict";
    proposal.resolutionNotes = reviewNotes || "Underlying screenplay draft changed. Conflict resolution required.";

    logProductionAudit(scriptId, {
      action: "FLAG_CONFLICT",
      category: "VERSION_INTEGRITY",
      details: `Conflict flagged on proposal "${proposal.title}" against source ${ws?.pinnedSourceVersion || "Draft 1.0"}`,
      sourceVersion: ws?.pinnedSourceVersion || "Draft 1.0"
    });
  }

  return proposal;
}

export function getProductionAuditTrail(scriptId = null) {
  if (!scriptId) return [];
  return db.productionAudit.filter(a => a.scriptId === scriptId);
}

export function logProductionAudit(scriptId, event) {
  const logItem = {
    id: `audit-${Date.now()}-${Math.floor(Math.random() * 1000)}`,
    scriptId,
    action: event.action,
    category: event.category || "GENERAL",
    details: event.details,
    sourceVersion: event.sourceVersion || "Draft 1.0",
    actor: event.actor || "Writer",
    timestamp: "Just now",
    createdAt: new Date().toISOString()
  };
  db.productionAudit.unshift(logItem);
  persistScriptState(scriptId);
  return logItem;
}

// 1. SCENE HUB WORKFLOWS
export function getProductionScenes(scriptId = null) {
  if (!scriptId) return [];
  return db.productionScenes.filter(s => s.scriptId === scriptId);
}

export function getProductionScene(scriptId, sceneId) {
  if (!scriptId || !sceneId) return null;
  let scene = db.productionScenes.find(s => s.scriptId === scriptId && (s.id === sceneId || s.sceneNumber === Number(sceneId)));
  if (!scene) return null;
  // Link elements and sides
  const elements = db.productionBreakdown.filter(b => b.scriptId === scriptId && (b.sceneId === scene.id || b.sceneNumber === scene.sceneNumber || (Array.isArray(b.scenes) && b.scenes.includes(scene.sceneNumber))));
  return { ...scene, elements };
}

export function updateProductionScene(scriptId, sceneId, updates) {
  const scene = db.productionScenes.find(s => s.scriptId === scriptId && (s.id === sceneId || s.sceneNumber === Number(sceneId)));
  if (!scene) throw new Error("Scene not found");
  Object.assign(scene, updates);
  logProductionAudit(scriptId, {
    action: "UPDATE_SCENE_RECORD",
    category: "SCENE_HUB",
    details: `Updated production logistics for Scene ${scene.sceneNumber}`,
    sourceVersion: updates.sourceVersion || "Draft 1.0"
  });
  return scene;
}

// 2. SCRIPT BREAKDOWN WORKFLOWS
export function getProductionBreakdown(scriptId = null, category = null, sceneId = null) {
  if (!scriptId) return [];
  let list = db.productionBreakdown.filter(b => b.scriptId === scriptId);
  if (category && category !== 'all') {
    list = list.filter(b => b.category.toLowerCase() === category.toLowerCase());
  }
  if (sceneId && sceneId !== 'all') {
    const sceneNum = Number(String(sceneId).replace('scene-', ''));
    list = list.filter(b => b.sceneId === sceneId || String(b.sceneNumber) === String(sceneId) || (Array.isArray(b.scenes) && b.scenes.includes(sceneNum)) || b.sceneNumber === sceneNum);
  }
  return list;
}

export function updateBreakdownItem(scriptId, itemId, updates) {
  const item = db.productionBreakdown.find(b => b.id === itemId && b.scriptId === scriptId);
  if (!item) throw new Error("Breakdown item not found");

  // Track user correction if name, description, or category fields modified
  if ((updates.name && updates.name !== item.name) || (updates.description && updates.description !== item.description)) {
    item.userCorrection = {
      previousName: item.name,
      previousDesc: item.description,
      correctedBy: "Production Owner" + " (Owner)",
      correctedAt: new Date().toISOString()
    };
  }

  Object.assign(item, updates);
  if (updates.status === 'Confirmed') {
    item.isHumanConfirmed = true;
    item.confirmedBy = "Production Owner" + " (Owner)";
    item.confirmedAt = new Date().toISOString();
  } else if (updates.status === 'Needs Review') {
    item.isHumanConfirmed = false;
  }
  logProductionAudit(scriptId, {
    action: "UPDATE_BREAKDOWN_ITEM",
    category: "BREAKDOWN",
    details: `Updated "${item.name}" (${item.category}) in Scene ${item.sceneNumber} [${item.status}]`,
    sourceVersion: "Draft 1.0"
  });
  return item;
}

export function deleteBreakdownItem(scriptId, itemId) {
  const idx = db.productionBreakdown.findIndex(b => b.id === itemId && b.scriptId === scriptId);
  if (idx === -1) throw new Error("Breakdown item not found");
  const removed = db.productionBreakdown.splice(idx, 1)[0];
  const binItem = pushToProductionRecycleBin(scriptId, 'breakdown', {
    entityId: removed.id,
    title: removed.name || 'Breakdown Element',
    subtitle: `${removed.category || 'Element'} · Scene ${removed.sceneNumber || 1}`,
    snapshot: removed
  });
  logProductionAudit(scriptId, {
    action: "DELETE_BREAKDOWN_ITEM",
    category: "BREAKDOWN",
    details: `Moved "${removed.name}" (${removed.category}) from Scene ${removed.sceneNumber} to Script Breakdown Recycle Bin`,
    sourceVersion: "Draft 1.0"
  });
  return { success: true, removedId: itemId, softDeleted: true, binId: binItem.id };
}

export function createBreakdownItem(scriptId, itemData) {
  const sceneNum = Number(itemData.sceneNumber || (itemData.sceneId ? String(itemData.sceneId).replace('scene-', '') : 10));
  const newItem = {
    id: `elem-${Date.now()}`,
    scriptId,
    sceneId: itemData.sceneId || `scene-${sceneNum}`,
    sceneNumber: sceneNum,
    scenes: itemData.scenes || [sceneNum],
    category: itemData.category || "Props",
    name: itemData.name,
    description: itemData.description || "",
    sourceSnippet: itemData.sourceSnippet || "User added manual item",
    originalAiSuggestion: null,
    status: itemData.status || "Confirmed",
    isHumanConfirmed: true,
    confidence: 1.0,
    confirmedBy: "Production Owner" + " (Owner)",
    confirmedAt: new Date().toISOString(),
    notes: itemData.notes || "",
    // Category-specific attributes
    assignedActor: itemData.assignedActor || "",
    castingStatus: itemData.castingStatus || "Uncast / Open",
    actorAvailability: itemData.actorAvailability || "",
    characterRole: itemData.characterRole || itemData.description || "",
    context: itemData.context || "INT.",
    lighting: itemData.lighting || "DAY",
    locationStatus: itemData.locationStatus || "Secured & Permitted",
    accessDetails: itemData.accessDetails || "",
    sourcingType: itemData.sourcingType || "Sourced",
    quantity: itemData.quantity || "1",
    readinessStatus: itemData.readinessStatus || "Ready in Art Dept",
    continuityNotes: itemData.continuityNotes || "",
    requiredResources: itemData.requiredResources || "",
    technicalRequirements: itemData.technicalRequirements || "",
    safetyNotes: itemData.safetyNotes || "",
    coordinationRequirements: itemData.coordinationRequirements || "",
    qualifiedPersonnel: itemData.qualifiedPersonnel || "",
    safetyPlanningStatus: itemData.safetyPlanningStatus || "Awaiting Coordinator Review",
    character: itemData.character || "",
    wardrobeRequirements: itemData.wardrobeRequirements || "",
    continuityChanges: itemData.continuityChanges || "",
    prepStatus: itemData.prepStatus || "In Prep",
    availability: itemData.availability || "",
    operationalRequirements: itemData.operationalRequirements || ""
  };
  db.productionBreakdown.unshift(newItem);
  logProductionAudit(scriptId, {
    action: "ADD_MANUAL_BREAKDOWN_ITEM",
    category: "BREAKDOWN",
    details: `Manually added "${newItem.name}" (${newItem.category}) to Scene ${newItem.sceneNumber}`,
    sourceVersion: "Draft 1.0"
  });
  return newItem;
}

const IMPORTABLE_PRODUCTION_CATEGORIES = new Set([
  'Cast', 'Locations', 'Props', 'Vehicles', 'Costumes', 'Practical FX', 'Animals'
]);

function normalizeEvidenceDedupKey(_sceneNumber, category, name) {
  return `${String(category || '').trim().toLowerCase()}|${String(name || '').trim().replace(/\s+/g, ' ').toUpperCase()}`;
}

export function importBreakdownEvidence(scriptId, evidenceIds = [], { userId = null, userName = null } = {}) {
  const screenplay = db.screenplays?.[scriptId] || null;
  if (!screenplay || !Array.isArray(screenplay.scenes)) {
    const err = new Error('Screenplay not found for evidence import.');
    err.status = 404;
    throw err;
  }
  const requestedIds = [...new Set(
    (Array.isArray(evidenceIds) ? evidenceIds : [])
      .map(id => String(id || '').trim())
      .filter(Boolean)
  )];
  if (requestedIds.length === 0) {
    return {
      addedCount: 0,
      alreadyAddedCount: 0,
      skippedSoftDeletedCount: 0,
      rejectedIds: [],
      addedItems: [],
      alreadyAddedIds: [],
      skippedSoftDeletedIds: [],
    };
  }

  const extracted = extractProductionBreakdownDeterministic(screenplay, scriptId);
  const candidateMap = new Map(extracted.items.map(it => [String(it.id), it]));

  const existingForScript = db.productionBreakdown.filter(b => b.scriptId === scriptId);
  const existingKeys = new Set(
    existingForScript.map(b => normalizeEvidenceDedupKey(b.sceneNumber, b.category, b.name))
  );
  const existingEvidenceIds = new Set(
    existingForScript.map(b => String(b.evidenceId || b.id || '')).filter(Boolean)
  );

  // Respect soft-deleted items in the Production Recycle Bin (never silently re-add them).
  const binItems = (db.productionRecycleBin || []).filter(
    r => r.scriptId === scriptId && (r.moduleType === 'breakdown' || !r.moduleType)
  );
  const softDeletedIds = new Set();
  const softDeletedKeys = new Set();
  for (const r of binItems) {
    const payload = r.payload || r.data || {};
    if (r.entityId) softDeletedIds.add(String(r.entityId));
    if (payload.evidenceId) softDeletedIds.add(String(payload.evidenceId));
    if (payload.id) softDeletedIds.add(String(payload.id));
    if (payload.name && payload.category) {
      softDeletedKeys.add(normalizeEvidenceDedupKey(payload.sceneNumber, payload.category, payload.name));
    }
  }

  const sourceVersion = db.scripts.find(s => s.id === scriptId)?.draft || screenplay.draft || 'Draft 1.0';
  const importedAt = new Date().toISOString();

  const addedItems = [];
  const alreadyAddedIds = [];
  const skippedSoftDeletedIds = [];
  const rejectedIds = [];

  for (const eid of requestedIds) {
    const cand = candidateMap.get(eid);
    if (!cand || !IMPORTABLE_PRODUCTION_CATEGORIES.has(cand.category)) {
      rejectedIds.push(eid);
      continue;
    }
    const dedupKey = normalizeEvidenceDedupKey(cand.sceneNumber, cand.category, cand.name);
    if (existingEvidenceIds.has(eid) || existingKeys.has(dedupKey)) {
      alreadyAddedIds.push(eid);
      continue;
    }
    if (softDeletedIds.has(eid) || softDeletedKeys.has(dedupKey)) {
      skippedSoftDeletedIds.push(eid);
      continue;
    }

    const newItem = {
      id: cand.id,
      evidenceId: cand.id,
      scriptId,
      sceneId: cand.sceneId || `scene-${cand.sceneNumber}`,
      sceneNumber: Number(cand.sceneNumber || 1),
      scenes: [Number(cand.sceneNumber || 1)],
      category: cand.category,
      name: cand.name,
      description: cand.description || '',
      sourceSnippet: cand.sourceSnippet || '',
      extractionRule: cand.extractionRule || 'deterministic_rule',
      originalAiSuggestion: null,
      status: 'Needs Review',
      isHumanConfirmed: false,
      confidence: typeof cand.confidence === 'number' ? cand.confidence : null,
      uncertain: Boolean(cand.uncertain),
      confirmedBy: null,
      confirmedAt: null,
      provenance: 'intelligence_evidence_import',
      sourceVersion,
      importedAt,
      importedBy: userId || null,
      notes: '',
    };

    db.productionBreakdown.unshift(newItem);
    existingKeys.add(dedupKey);
    existingEvidenceIds.add(eid);
    addedItems.push(newItem);
  }

  logProductionAudit(scriptId, {
    action: 'IMPORT_INTELLIGENCE_EVIDENCE',
    category: 'BREAKDOWN',
    details: `Imported ${addedItems.length} evidence item(s) as Needs Review (${alreadyAddedIds.length} already added, ${skippedSoftDeletedIds.length} skipped soft-deleted, ${rejectedIds.length} rejected).`,
    sourceVersion,
    actor: userName || userId || 'Editor',
  });

  return {
    addedCount: addedItems.length,
    alreadyAddedCount: alreadyAddedIds.length,
    skippedSoftDeletedCount: skippedSoftDeletedIds.length,
    rejectedIds,
    addedItems,
    alreadyAddedIds,
    skippedSoftDeletedIds,
    breakdown: db.productionBreakdown.filter(b => b.scriptId === scriptId),
  };
}

// 3. CALL SHEETS WORKFLOWS
export function getProductionCallSheets(scriptId = null) {
  if (!scriptId) return [];
  return db.productionCallSheets.filter(cs => cs.scriptId === scriptId);
}

export function getProductionCallSheet(scriptId, callSheetId) {
  if (!scriptId || !callSheetId) return null;
  return db.productionCallSheets.find(cs => cs.scriptId === scriptId && cs.id === callSheetId);
}

export function createProductionCallSheet(scriptId, data) {
  const newCs = {
    id: `cs-${Date.now()}`,
    scriptId,
    callSheetNumber: String(db.productionCallSheets.filter(cs => cs.scriptId === scriptId).length + 1).padStart(2, '0'),
    shootDay: data.shootDay || "Day 1",
    shootDate: data.shootDate || new Date().toLocaleDateString('en-US', { weekday: 'long', year: 'numeric', month: 'short', day: 'numeric' }),
    generalCrewCall: data.generalCrewCall || "06:00 AM",
    shootingCall: data.shootingCall || "06:30 AM",
    breakfastTime: data.breakfastTime || "05:15 AM",
    estimatedWrap: data.estimatedWrap || "06:30 PM",
    status: "Draft",
    isPublished: false,
    version: "v0.9",
    locationName: data.locationName || "Location TBD",
    locationAddress: data.locationAddress || "TBD",
    parkingNotes: data.parkingNotes || "Crew parking guidelines to be verified.",
    nearestHospital: data.nearestHospital || "Hospital TBD",
    weatherSummary: data.weatherSummary || "Clear forecast.",
    scenes: data.scenes || [],
    castCalls: data.castCalls || [],
    specialInstructions: data.specialInstructions || "Standard safety and PPE required.",
    approvedBy: null,
    publishedAt: null
  };
  db.productionCallSheets.push(newCs);
  logProductionAudit(scriptId, {
    action: "CREATE_CALL_SHEET_DRAFT",
    category: "CALL_SHEET",
    details: `Created Draft Call Sheet #${newCs.callSheetNumber} (${newCs.shootDay})`,
    sourceVersion: "Draft 1.0"
  });
  return newCs;
}

export function updateProductionCallSheet(scriptId, callSheetId, updates) {
  const cs = db.productionCallSheets.find(c => c.scriptId === scriptId && c.id === callSheetId);
  if (!cs) throw new Error("Call sheet not found");

  // If editing an already published snapshot, branch into a revision draft
  if ((cs.isPublished || cs.status === 'Confirmed') && updates.isDraftRevision) {
    cs.isPublished = false;
    cs.status = "Draft (Revision)";
    const revNum = (cs.revisionCount || 1) + 1;
    cs.revisionCount = revNum;
    cs.version = `v1.${revNum} (Draft Rev ${revNum})`;
  }

  Object.assign(cs, updates);
  logProductionAudit(scriptId, {
    action: "UPDATE_CALL_SHEET",
    category: "CALL_SHEET",
    details: `Updated details for Call Sheet #${cs.callSheetNumber} (${cs.version || 'Draft'})`,
    sourceVersion: updates.sourceVersion || "Draft 1.0"
  });
  return cs;
}

export function publishProductionCallSheet(scriptId, callSheetId) {
  const cs = db.productionCallSheets.find(c => c.scriptId === scriptId && c.id === callSheetId);
  if (!cs) throw new Error("Call sheet not found");
  cs.status = "Confirmed";
  cs.isPublished = true;
  cs.version = "v1.0 (Snapshot)";
  cs.approvedBy = "Production Owner" + " (Owner)";
  cs.publishedAt = new Date().toISOString();

  // Create immutable document entry as snapshot
  db.productionDocuments.unshift({
    id: `doc-cs-${Date.now()}`,
    scriptId,
    type: "Call Sheet",
    title: `Call Sheet #${cs.callSheetNumber} — ${cs.locationName}`,
    sourceVersion: "Draft 1.0",
    shootDay: cs.shootDay,
    date: cs.shootDate,
    callTime: cs.shootingCall,
    location: cs.locationName,
    scenes: cs.scenes.map(s => `Scene ${s.sceneNumber}`),
    status: "Confirmed",
    published: true,
    version: cs.version
  });

  logProductionAudit(scriptId, {
    action: "PUBLISH_CALL_SHEET_SNAPSHOT",
    category: "APPROVAL",
    details: `Call Sheet #${cs.callSheetNumber} officially approved and published by Owner`,
    sourceVersion: "Draft 1.0"
  });
  return cs;
}

// 4. SHOOTING SCHEDULE WORKFLOWS
export function getProductionSchedule(scriptId = null) {
  if (!scriptId) return [];
  return db.productionSchedule.filter(d => d.scriptId === scriptId);
}

export function updateProductionScheduleDay(scriptId, dayNumber, updates) {
  const day = db.productionSchedule.find(d => d.scriptId === scriptId && d.dayNumber === Number(dayNumber));
  if (!day) throw new Error("Shoot day not found");
  Object.assign(day, updates);
  logProductionAudit(scriptId, {
    action: "UPDATE_STRIPBOARD_DAY",
    category: "SCHEDULE",
    details: `Updated Day ${day.dayNumber} stripboard order and scene assignments`,
    sourceVersion: updates.sourceVersion || "Draft 1.0"
  });
  return day;
}

export function confirmProductionSchedule(scriptId) {
  db.productionSchedule.filter(d => d.scriptId === scriptId).forEach(day => {
    day.status = "Confirmed";
    day.isLocked = true;
  });
  logProductionAudit(scriptId, {
    action: "CONFIRM_MASTER_SCHEDULE",
    category: "APPROVAL",
    details: "Owner locked and confirmed master stripboard schedule",
    sourceVersion: "Draft 1.0"
  });
  return getProductionSchedule(scriptId);
}

// 5. READINESS CHECKS
export function getProductionReadiness(scriptId = null) {
  if (!scriptId) return [];
  return db.productionReadiness.filter(r => r.scriptId === scriptId);
}

export function resolveProductionReadiness(scriptId, readinessId) {
  const item = db.productionReadiness.find(r => r.scriptId === scriptId && r.id === readinessId);
  if (item) {
    item.status = "resolved";
    item.severity = "ready";
    persistScriptState(scriptId);
  }
  return item;
}

// 6. RESTORE SNAPSHOT
export function restoreProductionSnapshot(scriptId, versionTag) {
  const ws = getProductionWorkspace(scriptId);
  if (!ws) throw new Error("Production workspace not found for script");
  const oldVer = ws.pinnedSourceVersion;
  ws.pinnedSourceVersion = versionTag;
  ws.pinnedTimestamp = "Just now (Restored)";
  ws.isStale = false;

  logProductionAudit(scriptId, {
    action: "RESTORE_VERSION_BASELINE",
    category: "VERSION_INTEGRITY",
    details: `Restored production baseline to ${versionTag} as new version (Preserved audit trail)`,
    sourceVersion: versionTag
  });
  return ws;
}

// 7. CALL SHEET DELETE / RECYCLE BIN
export function deleteProductionCallSheet(scriptId, callSheetId) {
  const idx = db.productionCallSheets.findIndex(c => c.scriptId === scriptId && c.id === callSheetId);
  if (idx === -1) throw new Error("Call sheet not found");
  const cs = db.productionCallSheets.splice(idx, 1)[0];
  const binItem = pushToProductionRecycleBin(scriptId, 'call-sheets', {
    entityId: cs.id,
    title: `Call Sheet #${cs.callSheetNumber || '?'} — ${cs.shootDay || 'Shoot Day'}`,
    subtitle: `${cs.shootDate || ''} · ${cs.locationName || 'Location TBD'}`.replace(/^\s*·\s*/, ''),
    snapshot: cs
  });
  logProductionAudit(scriptId, {
    action: "DELETE_CALL_SHEET",
    category: "CALL_SHEET",
    details: `Moved Call Sheet #${cs.callSheetNumber} (${cs.shootDay}) to Call Sheets Recycle Bin`,
    sourceVersion: "Draft 1.0"
  });
  return { success: true, removedId: callSheetId, softDeleted: true, binId: binItem.id };
}

// 8. SCHEDULE DAYS CRUD
export function addProductionScheduleDay(scriptId, dayData) {
  const scriptDays = db.productionSchedule.filter(d => d.scriptId === scriptId);
  const nextNum = scriptDays.length > 0 
    ? Math.max(...scriptDays.map(d => d.dayNumber)) + 1 
    : 1;
  const newDay = {
    scriptId,
    dayNumber: dayData.dayNumber || nextNum,
    date: dayData.date || `Shoot Day ${nextNum}`,
    title: dayData.title || `Shoot Day ${nextNum}`,
    location: dayData.location || "Location TBD",
    sceneNumbers: dayData.sceneNumbers || [],
    totalPages: dayData.totalPages || "0 0/8",
    estHours: dayData.estHours || 8.0,
    companyMoves: dayData.companyMoves || 0,
    isLocked: false,
    status: "Draft"
  };
  db.productionSchedule.push(newDay);
  logProductionAudit(scriptId, {
    action: "ADD_SHOOT_DAY",
    category: "SCHEDULE",
    details: `Added Day ${newDay.dayNumber} (${newDay.title}) to master schedule`,
    sourceVersion: "Draft 1.0"
  });
  return newDay;
}

export function deleteProductionScheduleDay(scriptId, dayNumber) {
  const num = Number(dayNumber);
  const idx = db.productionSchedule.findIndex(d => d.scriptId === scriptId && d.dayNumber === num);
  if (idx === -1) throw new Error("Shoot day not found");
  const removed = db.productionSchedule.splice(idx, 1)[0];
  const binItem = pushToProductionRecycleBin(scriptId, 'schedule', {
    entityId: `day-${removed.dayNumber}`,
    title: `Day ${removed.dayNumber}: ${removed.title || removed.date || 'Shoot Day'}`,
    subtitle: `${(removed.sceneNumbers || []).length} scenes · ${removed.location || 'Location TBD'}`,
    snapshot: removed
  });
  logProductionAudit(scriptId, {
    action: "DELETE_SHOOT_DAY",
    category: "SCHEDULE",
    details: `Moved Day ${removed.dayNumber} (${removed.title}) to Shooting Schedule Recycle Bin`,
    sourceVersion: "Draft 1.0"
  });
  return { success: true, removedDayNumber: num, softDeleted: true, binId: binItem.id };
}

// 9. RESOURCES / DIRECTORY CRUD
export function getProductionResourceCostSummary(scriptId) {
  const resources = (db.productionResources || []).filter(r => r.scriptId === scriptId);
  return aggregateProductionResourceCosts(resources, scriptId);
}

export function createProductionResource(scriptId, resData) {
  const { costing } = normalizeResourceCosting(resData?.costing, { strict: true });
  const newRes = {
    id: `res-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    scriptId,
    category: resData.category || "Crew",
    name: String(resData.name || '').trim() || 'Resource',
    role: resData.role || "",
    department: resData.department || resData.category || "Production",
    scenes: resData.scenes || [],
    status: resData.status || "Confirmed",
    contactRestricted: resData.contactRestricted || false,
    contact: resData.contact || "",
    notes: resData.notes || "",
    costing,
  };
  db.productionResources.push(newRes);
  notifyIntelligenceCacheInvalidated(scriptId);
  persistScriptState(scriptId);
  logProductionAudit(scriptId, {
    action: "ADD_RESOURCE",
    category: "DIRECTORY",
    details: `Added ${newRes.name} (${newRes.category} • ${newRes.role}) to production directory`,
    sourceVersion: "Draft 1.0"
  });
  return newRes;
}

export function updateProductionResource(scriptId, resId, updates) {
  const res = db.productionResources.find(r => r.scriptId === scriptId && r.id === resId);
  if (!res) throw Object.assign(new Error("Resource not found"), { status: 404 });
  const nextUpdates = { ...(updates || {}) };
  // Never trust client-computed totals
  delete nextUpdates.totalInr;
  delete nextUpdates.estimatedTotalCostInr;
  delete nextUpdates.costSummary;
  delete nextUpdates.scriptId;
  delete nextUpdates.id;
  if (Object.prototype.hasOwnProperty.call(updates || {}, 'costing')) {
    const { costing } = normalizeResourceCosting(updates.costing, { strict: true });
    nextUpdates.costing = costing;
  }
  Object.assign(res, nextUpdates);
  notifyIntelligenceCacheInvalidated(scriptId);
  persistScriptState(scriptId);
  logProductionAudit(scriptId, {
    action: "UPDATE_RESOURCE",
    category: "DIRECTORY",
    details: `Updated ${res.name} (${res.category}) details`,
    sourceVersion: "Draft 1.0"
  });
  return res;
}

export function deleteProductionResource(scriptId, resId) {
  const idx = db.productionResources.findIndex(r => r.scriptId === scriptId && r.id === resId);
  if (idx === -1) throw Object.assign(new Error("Resource not found"), { status: 404 });
  const removed = db.productionResources.splice(idx, 1)[0];
  const binItem = pushToProductionRecycleBin(scriptId, 'resources', {
    entityId: removed.id,
    title: removed.name || 'Resource',
    subtitle: `${removed.category || 'Resource'} · ${removed.role || ''}`.replace(/\s*·\s*$/, ''),
    snapshot: removed
  });
  notifyIntelligenceCacheInvalidated(scriptId);
  persistScriptState(scriptId);
  logProductionAudit(scriptId, {
    action: "DELETE_RESOURCE",
    category: "DIRECTORY",
    details: `Moved ${removed.name} (${removed.category}) to Resources Recycle Bin`,
    sourceVersion: "Draft 1.0"
  });
  return { success: true, removedId: resId, softDeleted: true, binId: binItem.id };
}

// 10. DOCUMENTS CRUD
export function createProductionDocument(scriptId, docData) {
  const newDoc = {
    id: `doc-${Date.now()}`,
    scriptId,
    type: docData.type || "Production Report",
    title: docData.title || "New Production Document",
    sourceVersion: docData.sourceVersion || "Draft 1.0",
    shootDay: docData.shootDay || "General",
    date: docData.date || new Date().toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' }),
    location: docData.location || "Production Basecamp",
    scenes: docData.scenes || [],
    status: docData.status || "Draft",
    notes: docData.notes || "",
    published: docData.published || false,
    version: docData.version || "v0.9"
  };
  db.productionDocuments.unshift(newDoc);
  logProductionAudit(scriptId, {
    action: "CREATE_DOCUMENT",
    category: "DOCUMENTS",
    details: `Created new document "${newDoc.title}" (${newDoc.type})`,
    sourceVersion: "Draft 1.0"
  });
  return newDoc;
}

export function deleteProductionDocument(scriptId, docId) {
  const idx = db.productionDocuments.findIndex(d => d.scriptId === scriptId && d.id === docId);
  if (idx === -1) throw new Error("Document not found");
  const removed = db.productionDocuments.splice(idx, 1)[0];
  const binItem = pushToProductionRecycleBin(scriptId, 'documents', {
    entityId: removed.id,
    title: removed.title || 'Production Document',
    subtitle: `${removed.type || 'Document'} · ${removed.version || ''}`.replace(/\s*·\s*$/, ''),
    snapshot: removed
  });
  logProductionAudit(scriptId, {
    action: "DELETE_DOCUMENT",
    category: "DOCUMENTS",
    details: `Moved document "${removed.title}" to Documents Recycle Bin`,
    sourceVersion: "Draft 1.0"
  });
  return { success: true, removedId: docId, softDeleted: true, binId: binItem.id };
}

// 11. INDEPENDENT PRE-PRODUCTION RECYCLE BINS (Per-Module Isolation)
const VALID_PRODUCTION_BIN_MODULES = new Set(['breakdown', 'schedule', 'call-sheets', 'resources', 'documents', 'planning', 'extracted_evidence']);

function pushToProductionRecycleBin(scriptId, moduleType, { entityId, title, subtitle, snapshot }) {
  if (!db.productionRecycleBin) db.productionRecycleBin = [];
  const entry = {
    id: `prb-${moduleType}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    scriptId,
    moduleType,
    entityId: String(entityId || ''),
    title: String(title || 'Deleted Record'),
    subtitle: String(subtitle || ''),
    deletedAt: new Date().toISOString(),
    snapshot: JSON.parse(JSON.stringify(snapshot))
  };
  db.productionRecycleBin.unshift(entry);
  return entry;
}

function annotateProductionBinEntry(item) {
  const parent = db.scripts.find(s => s.id === item.scriptId);
  const payload = item?.payload || {};
  const fallbackTitle = item.moduleType === 'extracted_evidence'
    ? (payload.name || item.entityId || 'Extracted Element')
    : 'Deleted Record';
  const fallbackSubtitle = item.moduleType === 'extracted_evidence'
    ? [payload.category || 'Extracted Element', payload.sceneNumber ? `Scene ${payload.sceneNumber}` : ''].filter(Boolean).join(' · ')
    : '';
  return {
    ...item,
    title: item.title || fallbackTitle,
    subtitle: item.subtitle || fallbackSubtitle,
    parentScriptId: item.scriptId,
    parentScriptTitle: parent?.title || item.parentScriptTitle || 'Untitled Screenplay',
    parentInRecycleBin: Boolean(parent && (parent.inRecycleBin || parent.deletedAt))
  };
}

function reactivateParentScriptOnly(scriptId) {
  const parent = db.scripts.find(s => s.id === scriptId);
  if (!parent) {
    const err = new Error('Parent screenplay no longer exists');
    err.status = 404;
    throw err;
  }
  if (parent.inRecycleBin || parent.deletedAt) {
    parent.inRecycleBin = false;
    parent.deletedAt = null;
    parent.deletedBy = null;
    parent.updated = 'Just now';
    parent.updatedAt = new Date().toISOString();
    const hasOtherActiveCurrent = db.scripts.some(s =>
      s.ownerId === parent.ownerId && s.id !== scriptId && !s.inRecycleBin && !s.deletedAt && s.isCurrentDraft
    );
    if (!hasOtherActiveCurrent) {
      parent.isCurrentDraft = true;
    }
    persistScriptState(scriptId);
  }
  return parent;
}

export function getProductionRecycleBin(scriptId, moduleType = null) {
  if (!scriptId) return [];
  return (db.productionRecycleBin || [])
    .filter(item => item.scriptId === scriptId && (!moduleType || item.moduleType === moduleType))
    .sort((a, b) => new Date(b.deletedAt || 0) - new Date(a.deletedAt || 0))
    .map(annotateProductionBinEntry);
}

export function getUserProductionRecycleBin(user, moduleType = null, checkAccessFn = null) {
  if (!user || !user.id) return [];
  return (db.productionRecycleBin || [])
    .filter(item => {
      if (moduleType && item.moduleType !== moduleType) return false;
      if (typeof checkAccessFn === 'function') {
        return checkAccessFn(user, item.scriptId, 'Viewer').allowed;
      }
      return true;
    })
    .sort((a, b) => new Date(b.deletedAt || 0) - new Date(a.deletedAt || 0))
    .map(annotateProductionBinEntry);
}

async function restoreSingleEntryIntoModule(scriptId, entry) {
  const snap = JSON.parse(JSON.stringify(entry.snapshot || {}));
  snap.scriptId = scriptId;

  let restored = snap;
  if (entry.moduleType === 'breakdown') {
    if (db.productionBreakdown.some(b => b.scriptId === scriptId && b.id === snap.id)) {
      return { restored: snap, duplicateSkipped: true };
    }
    db.productionBreakdown.unshift(snap);
  } else if (entry.moduleType === 'schedule') {
    const existingDays = db.productionSchedule.filter(d => d.scriptId === scriptId);
    if (existingDays.some(d => d.dayNumber === Number(snap.dayNumber))) {
      snap.dayNumber = existingDays.length > 0 ? Math.max(...existingDays.map(d => Number(d.dayNumber) || 0)) + 1 : 1;
    }
    db.productionSchedule.push(snap);
    db.productionSchedule.sort((a, b) => Number(a.dayNumber || 0) - Number(b.dayNumber || 0));
  } else if (entry.moduleType === 'call-sheets') {
    if (db.productionCallSheets.some(c => c.scriptId === scriptId && c.id === snap.id)) {
      return { restored: snap, duplicateSkipped: true };
    }
    db.productionCallSheets.push(snap);
  } else if (entry.moduleType === 'resources') {
    if (db.productionResources.some(r => r.scriptId === scriptId && r.id === snap.id)) {
      return { restored: snap, duplicateSkipped: true };
    }
    db.productionResources.push(snap);
  } else if (entry.moduleType === 'documents') {
    if (db.productionDocuments.some(d => d.scriptId === scriptId && d.id === snap.id)) {
      return { restored: snap, duplicateSkipped: true };
    }
    db.productionDocuments.unshift(snap);
  } else if (entry.moduleType === 'planning') {
    return await restorePlanningBeatFromBin(scriptId, snap);
  }
  return { restored, duplicateSkipped: false };
}

export async function restoreProductionRecycleBinItem(scriptId, binId, { restoreParent = false, entityId = null, moduleType = null } = {}) {
  if (!db.productionRecycleBin) db.productionRecycleBin = [];
  let idx = db.productionRecycleBin.findIndex(item => item.scriptId === scriptId && item.id === binId);
  if (idx === -1 && entityId) {
    idx = db.productionRecycleBin.findIndex(item => item.scriptId === scriptId && item.entityId === entityId && (!moduleType || item.moduleType === moduleType));
  }
  if (idx === -1) {
    if (entityId && moduleType === 'planning' && Array.isArray(db.planningBeats?.[scriptId]) && db.planningBeats[scriptId].some(b => b.id === entityId)) {
      return { success: true, idempotentReplay: true, entityId, moduleType: 'planning' };
    }
    const err = new Error('Recycled production item not found');
    err.status = 404;
    throw err;
  }

  const parent = db.scripts.find(s => s.id === scriptId);
  if (!parent) {
    const err = new Error('Parent screenplay no longer exists');
    err.status = 404;
    throw err;
  }
  const wasParentDeleted = Boolean(parent.inRecycleBin || parent.deletedAt);
  if (wasParentDeleted && !restoreParent) {
    const err = new Error(
      `Parent screenplay "${parent.title}" is currently in the Recycle Bin. Restore "${parent.title}" together with this item to prevent orphaned records.`
    );
    err.status = 409;
    err.code = 'PARENT_SCRIPT_IN_RECYCLE_BIN';
    err.parentScriptId = parent.id;
    err.parentScriptTitle = parent.title;
    throw err;
  }

  if (wasParentDeleted && restoreParent) {
    reactivateParentScriptOnly(scriptId);
  }

  const entry = db.productionRecycleBin.splice(idx, 1)[0];
  const { restored } = await restoreSingleEntryIntoModule(scriptId, entry);

  logProductionAudit(scriptId, {
    action: "RESTORE_FROM_RECYCLE_BIN",
    category: entry.moduleType.toUpperCase(),
    details: `Restored "${entry.title}" (${entry.moduleType}) from Recycle Bin`,
    sourceVersion: "Draft 1.0"
  });
  await persistScriptState(scriptId, { throwOnError: true });
  if (entry.moduleType === 'extracted_evidence' || entry.moduleType === 'resources') notifyIntelligenceCacheInvalidated(scriptId);
  return {
    success: true,
    moduleType: entry.moduleType,
    restored,
    scriptId,
    parentRestored: Boolean(wasParentDeleted && restoreParent),
    restoredParentTitle: wasParentDeleted && restoreParent ? parent.title : null
  };
}

export async function restoreAllProductionRecycleBin({ user = null, scriptId = null, moduleType = null, restoreParent = false, checkAccessFn = null } = {}) {
  if (!moduleType || !VALID_PRODUCTION_BIN_MODULES.has(moduleType)) {
    const err = new Error('Valid moduleType is required');
    err.status = 400;
    throw err;
  }
  if (!db.productionRecycleBin) db.productionRecycleBin = [];

  const targets = db.productionRecycleBin.filter(item => {
    if (item.moduleType !== moduleType) return false;
    if (scriptId && item.scriptId !== scriptId) return false;
    if (user && typeof checkAccessFn === 'function') {
      return checkAccessFn(user, item.scriptId, 'Editor').allowed;
    }
    return true;
  });

  if (targets.length === 0) {
    return { success: true, moduleType, restoredCount: 0, restoredParents: [], failures: [] };
  }

  // Check for deleted parent scripts across targeted items
  const missingParents = new Map();
  for (const item of targets) {
    const parent = db.scripts.find(s => s.id === item.scriptId);
    if (!parent || parent.inRecycleBin || parent.deletedAt) {
      missingParents.set(item.scriptId, {
        scriptId: item.scriptId,
        title: parent?.title || item.parentScriptTitle || 'Deleted Screenplay'
      });
    }
  }
  if (missingParents.size > 0 && !restoreParent) {
    const parentList = [...missingParents.values()];
    const names = parentList.map(p => `"${p.title}"`).join(', ');
    const err = new Error(`Parent screenplay (${names}) is in the Recycle Bin. Restore required parent screenplay(s) together with these items?`);
    err.status = 409;
    err.code = 'PARENT_SCRIPT_IN_RECYCLE_BIN';
    err.parentScripts = parentList;
    err.parentScriptId = parentList[0]?.scriptId;
    err.parentScriptTitle = parentList[0]?.title;
    throw err;
  }

  const restoredParents = [];
  if (restoreParent) {
    for (const pInfo of missingParents.values()) {
      const parent = db.scripts.find(s => s.id === pInfo.scriptId);
      if (parent && (parent.inRecycleBin || parent.deletedAt)) {
        reactivateParentScriptOnly(parent.id);
        restoredParents.push({ id: parent.id, title: parent.title });
      }
    }
  }

  const targetIds = new Set(targets.map(t => t.id));
  const remaining = [];
  let restoredCount = 0;
  const touchedScripts = new Set();
  const failures = [];

  for (const item of db.productionRecycleBin) {
    if (!targetIds.has(item.id)) {
      remaining.push(item);
      continue;
    }
    const parent = db.scripts.find(s => s.id === item.scriptId);
    if (!parent || parent.inRecycleBin || parent.deletedAt) {
      remaining.push(item);
      failures.push({ binId: item.id, error: 'Parent screenplay unavailable' });
      continue;
    }
    await restoreSingleEntryIntoModule(item.scriptId, item);
    restoredCount += 1;
    touchedScripts.add(item.scriptId);
  }
  db.productionRecycleBin = remaining;
  for (const sid of touchedScripts) {
    await persistScriptState(sid, { throwOnError: true });
    if (moduleType === 'extracted_evidence' || moduleType === 'resources') notifyIntelligenceCacheInvalidated(sid);
  }
  return { success: true, moduleType, restoredCount, restoredParents, failures };
}

export async function bulkDeleteProductionRecycleBinItems(items = [], { user = null, checkAccessFn = null } = {}) {
  if (!db.productionRecycleBin) db.productionRecycleBin = [];
  const normalized = Array.isArray(items) ? items : [];
  const deletedIds = [];
  const deniedIds = [];
  const touchedScripts = new Set();

  for (const pair of normalized) {
    const binId = typeof pair === 'string' ? pair : pair?.binId;
    const reqScriptId = typeof pair === 'object' ? pair?.scriptId : null;
    if (!binId) continue;

    const idx = db.productionRecycleBin.findIndex(
      entry => entry.id === binId && (!reqScriptId || entry.scriptId === reqScriptId)
    );
    if (idx === -1) continue;
    const target = db.productionRecycleBin[idx];
    if (user && typeof checkAccessFn === 'function') {
      const access = checkAccessFn(user, target.scriptId, 'Editor');
      if (!access.allowed) {
        deniedIds.push(binId);
        continue;
      }
    }
    db.productionRecycleBin.splice(idx, 1);
    deletedIds.push(binId);
    touchedScripts.add(target.scriptId);
  }

  for (const sid of touchedScripts) {
    await persistScriptState(sid, { throwOnError: true });
    notifyIntelligenceCacheInvalidated(sid);
  }
  return { success: true, deletedCount: deletedIds.length, deletedIds, deniedIds };
}

export async function permanentlyDeleteProductionRecycleBinItem(scriptId, binId, { entityId = null, moduleType = null } = {}) {
  if (!db.productionRecycleBin) db.productionRecycleBin = [];
  let idx = db.productionRecycleBin.findIndex(item => item.scriptId === scriptId && item.id === binId);
  if (idx === -1 && entityId) {
    idx = db.productionRecycleBin.findIndex(item => item.scriptId === scriptId && item.entityId === entityId && (!moduleType || item.moduleType === moduleType));
  }
  if (idx === -1) {
    if (entityId) {
      return { success: true, removedId: binId, entityId, idempotentReplay: true, moduleType: moduleType || 'planning' };
    }
    throw new Error('Recycled production item not found');
  }
  const removed = db.productionRecycleBin.splice(idx, 1)[0];
  logProductionAudit(scriptId, {
    action: "PERMANENT_DELETE_RECYCLE_BIN_ITEM",
    category: removed.moduleType.toUpperCase(),
    details: `Permanently deleted "${removed.title}" from ${removed.moduleType} Recycle Bin`,
    sourceVersion: "Draft 1.0"
  });
  await persistScriptState(scriptId, { throwOnError: true });
  if (entry.moduleType === 'extracted_evidence' || entry.moduleType === 'resources') notifyIntelligenceCacheInvalidated(scriptId);
  return { success: true, removedId: binId, moduleType: removed.moduleType };
}

export async function emptyProductionRecycleBin(scriptId, moduleType, { user = null, checkAccessFn = null } = {}) {
  if (!moduleType || !VALID_PRODUCTION_BIN_MODULES.has(moduleType)) {
    throw new Error('Valid moduleType is required to empty Recycle Bin');
  }
  if (!db.productionRecycleBin) db.productionRecycleBin = [];
  const touchedScripts = new Set();
  const kept = [];
  let removedCount = 0;

  for (const item of db.productionRecycleBin) {
    const matchesModule = item.moduleType === moduleType;
    const matchesScript = scriptId ? item.scriptId === scriptId : true;
    const hasPerm = !user || typeof checkAccessFn !== 'function' || checkAccessFn(user, item.scriptId, 'Editor').allowed;
    if (matchesModule && matchesScript && hasPerm) {
      removedCount += 1;
      touchedScripts.add(item.scriptId);
    } else {
      kept.push(item);
    }
  }
  db.productionRecycleBin = kept;
  for (const sid of touchedScripts) {
    logProductionAudit(sid, {
      action: "EMPTY_MODULE_RECYCLE_BIN",
      category: moduleType.toUpperCase(),
      details: `Emptied ${moduleType} Recycle Bin (parent screenplay preserved)`,
      sourceVersion: "Draft 1.0"
    });
    await persistScriptState(sid, { throwOnError: true });
  }
  return { success: true, moduleType, removedCount };
}

// 8. DETERMINISTIC RULE-ASSISTED BREAKDOWN PRE-FILL
export function autoExtractProductionBreakdown(scriptId, { apply = false, screenplayOverride = null } = {}) {
  const screenplay = screenplayOverride && Array.isArray(screenplayOverride.scenes)
    ? screenplayOverride
    : db.screenplays?.[scriptId];

  if (!screenplay) {
    return {
      provenance: 'deterministic_rule_extraction',
      totalExtracted: 0,
      addedCount: 0,
      preservedConfirmedCount: 0,
      items: [],
      sceneSummaries: [],
      productionNotes: []
    };
  }

  const extracted = extractProductionBreakdownDeterministic(screenplay, scriptId);
  if (!apply) {
    return {
      ...extracted,
      applied: false,
      addedCount: 0,
      preservedConfirmedCount: db.productionBreakdown.filter(b => b.scriptId === scriptId && (b.isHumanConfirmed || b.userCorrection)).length
    };
  }

  const makeEntityKey = (cat, nm) =>
    `${String(cat || '').trim().toLowerCase()}:${String(nm || '').trim().replace(/\s+/g, ' ').toUpperCase()}`;

  const existingForScript = db.productionBreakdown.filter(b => b.scriptId === scriptId);
  const protectedKeys = new Set();
  let preservedConfirmedCount = 0;

  for (const item of existingForScript) {
    const k = makeEntityKey(item.category, item.name);
    if (item.isHumanConfirmed || item.userCorrection || item.provenance !== 'deterministic_rule') {
      protectedKeys.add(k);
      preservedConfirmedCount++;
    }
  }

  // Also ensure any soft-deleted manual/confirmed item is respected
  let addedCount = 0;
  let updatedCount = 0;

  for (const cand of extracted.items) {
    const k = makeEntityKey(cand.category, cand.name);
    if (protectedKeys.has(k)) {
      continue;
    }
    const existingIdx = db.productionBreakdown.findIndex(
      b => b.scriptId === scriptId &&
        (b.id === cand.id || makeEntityKey(b.category, b.name) === k)
    );
    if (existingIdx !== -1) {
      // Refresh non-confirmed deterministic metadata cleanly without touching user fields
      const cur = db.productionBreakdown[existingIdx];
      if (!cur.isHumanConfirmed && !cur.userCorrection) {
        const mergedScenes = [...new Set([...(Array.isArray(cur.scenes) ? cur.scenes : [Number(cur.sceneNumber || 1)]), ...(Array.isArray(cand.scenes) ? cand.scenes : [Number(cand.sceneNumber || 1)])])].filter(Number.isFinite).sort((a, b) => a - b);
        const mergedSceneIds = [...new Set([...(Array.isArray(cur.sceneIds) ? cur.sceneIds : (cur.sceneId ? [cur.sceneId] : [])), ...(Array.isArray(cand.sceneIds) ? cand.sceneIds : (cand.sceneId ? [cand.sceneId] : []))])].filter(Boolean);
        const existingEvKeys = new Set((Array.isArray(cur.evidence) ? cur.evidence : []).map(e => `${e.sceneNumber}:${e.sourceSnippet}`));
        const mergedEvidence = [...(Array.isArray(cur.evidence) ? cur.evidence : [])];
        for (const ev of (Array.isArray(cand.evidence) ? cand.evidence : [])) {
          const ek = `${ev.sceneNumber}:${ev.sourceSnippet}`;
          if (!existingEvKeys.has(ek)) { existingEvKeys.add(ek); mergedEvidence.push(ev); }
        }
        cur.scenes = mergedScenes;
        cur.sceneIds = mergedSceneIds;
        cur.sceneNumber = mergedScenes[0] || cur.sceneNumber;
        cur.sceneId = mergedSceneIds[0] || cur.sceneId;
        cur.evidence = mergedEvidence;
        cur.sourceSnippet = cand.sourceSnippet;
        cur.extractionRule = cand.extractionRule;
        cur.confidence = cand.confidence;
        cur.uncertain = cand.uncertain;
        updatedCount++;
      }
    } else {
      db.productionBreakdown.push(cand);
      addedCount++;
    }
  }

  logProductionAudit(scriptId, {
    action: 'AUTO_EXTRACT_PRODUCTION_BREAKDOWN',
    category: 'BREAKDOWN',
    details: `Deterministic pre-fill extracted ${extracted.totalExtracted} candidate element(s) (${addedCount} added as Needs Review, ${preservedConfirmedCount} manual/confirmed preserved).`,
    sourceVersion: db.scripts.find(s => s.id === scriptId)?.draft || 'Draft 1.0'
  });

  return {
    ...extracted,
    applied: true,
    addedCount,
    updatedCount,
    preservedConfirmedCount,
    breakdown: getProductionBreakdown(scriptId)
  };
}

// =========================================================================
// DURABLE PRODUCTION CONSTRAINTS & EXTRACTED-EVIDENCE SOFT DELETIONS
// =========================================================================
const MAX_SHOOT_DAYS = 3650;
const MAX_BUDGET_INR = 100000000000;

function parseOptionalPositiveInt(raw, maxVal = MAX_SHOOT_DAYS) {
  if (raw === null || raw === undefined || String(raw).trim() === '') return { present: false, valid: true, value: null };
  const str = String(raw).trim();
  const num = Number(str);
  if (!Number.isSafeInteger(num) || num <= 0 || num > maxVal) return { present: true, valid: false, value: null };
  return { present: true, valid: true, value: num };
}

function parseOptionalNonNegativeInt(raw, maxVal = MAX_BUDGET_INR) {
  if (raw === null || raw === undefined || String(raw).trim() === '') return { present: false, valid: true, value: null };
  const str = String(raw).trim();
  const num = Number(str);
  if (!Number.isSafeInteger(num) || num < 0 || num > maxVal) return { present: true, valid: false, value: null };
  return { present: true, valid: true, value: num };
}

function sanitizeConstraints(raw = {}) {
  // Available Shoot Days and Available Budget both explicitly allow 0 and null (optional).
  // Negative numbers and non-integer strings are strictly rejected.
  const days = parseOptionalNonNegativeInt(raw?.shootDays, MAX_SHOOT_DAYS);
  const budget = parseOptionalNonNegativeInt(raw?.budgetInr, MAX_BUDGET_INR);
  const reqDays = parseOptionalPositiveInt(raw?.estimatedRequiredDays, MAX_SHOOT_DAYS);
  const estCost = parseOptionalNonNegativeInt(raw?.estimatedTotalCostInr, MAX_BUDGET_INR);
  return {
    shootDays: days.valid ? days.value : null,
    budgetInr: budget.valid ? budget.value : null,
    estimatedRequiredDays: reqDays.valid ? reqDays.value : null,
    estimatedTotalCostInr: estCost.valid ? estCost.value : null,
    invalidShootDays: days.present && !days.valid,
    invalidBudgetInr: budget.present && !budget.valid,
    invalidEstimatedRequiredDays: reqDays.present && !reqDays.valid,
    invalidEstimatedTotalCostInr: estCost.present && !estCost.valid,
  };
}

function notifyIntelligenceCacheInvalidated(scriptId) {
  if (!scriptId) return;
  import('./intelligenceService.js')
    .then(mod => {
      if (typeof mod?.invalidateIntelligenceCache === 'function') {
        mod.invalidateIntelligenceCache(scriptId);
      }
    })
    .catch(() => {});
}

export function getProductionConstraints(scriptId, revisionHash = null) {
  const script = db.scripts.find(s => s.id === scriptId);
  if (!script) return { configured: false, constraints: null };
  const map = script.productionConstraintsByRevision && typeof script.productionConstraintsByRevision === 'object'
    ? script.productionConstraintsByRevision
    : {};
  const key = revisionHash ? String(revisionHash) : 'latest';
  const rec = map[key] || null;
  if (!rec) return { configured: false, revisionHash: key, constraints: null };
  const hasAny = (
    (rec.shootDays !== null && rec.shootDays !== undefined) ||
    (rec.budgetInr !== null && rec.budgetInr !== undefined) ||
    (rec.estimatedRequiredDays !== null && rec.estimatedRequiredDays !== undefined) ||
    (rec.estimatedTotalCostInr !== null && rec.estimatedTotalCostInr !== undefined)
  );
  return {
    configured: hasAny,
    revisionHash: key,
    constraints: {
      ...rec,
      shootDays: rec.shootDays !== null && rec.shootDays !== undefined ? rec.shootDays : null,
      budgetInr: rec.budgetInr !== null && rec.budgetInr !== undefined ? rec.budgetInr : null,
      estimatedRequiredDays: rec.estimatedRequiredDays !== null && rec.estimatedRequiredDays !== undefined ? rec.estimatedRequiredDays : null,
      estimatedTotalCostInr: rec.estimatedTotalCostInr !== null && rec.estimatedTotalCostInr !== undefined ? rec.estimatedTotalCostInr : null,
    },
  };
}

export function saveProductionConstraints(scriptId, payload = {}, { userId = null } = {}) {
  const script = db.scripts.find(s => s.id === scriptId);
  if (!script) throw Object.assign(new Error('Screenplay not found.'), { status: 404 });
  const revKey = String(payload?.revisionHash || 'latest').trim() || 'latest';
  const {
    shootDays,
    budgetInr,
    estimatedRequiredDays,
    estimatedTotalCostInr,
    invalidShootDays,
    invalidBudgetInr,
    invalidEstimatedRequiredDays,
    invalidEstimatedTotalCostInr,
  } = sanitizeConstraints(payload);
  if (invalidShootDays) {
    throw Object.assign(new Error('Available Shoot Days must be a whole number (0 or higher).'), { status: 400 });
  }
  if (invalidBudgetInr) {
    throw Object.assign(new Error('Available Budget (₹) must be a whole number (₹0 or higher).'), { status: 400 });
  }
  if (invalidEstimatedRequiredDays) {
    throw Object.assign(new Error('Estimated Required Shoot Days must be a positive whole number.'), { status: 400 });
  }
  if (invalidEstimatedTotalCostInr) {
    throw Object.assign(new Error('Estimated Total Production Cost must be ₹0 or higher.'), { status: 400 });
  }
  if (!script.productionConstraintsByRevision || typeof script.productionConstraintsByRevision !== 'object') {
    script.productionConstraintsByRevision = {};
  }
  const existing = script.productionConstraintsByRevision[revKey] || null;
  if (payload?.expectedUpdatedAt && existing?.updatedAt && existing.updatedAt !== payload.expectedUpdatedAt) {
    throw Object.assign(new Error('Production constraints were updated in another session. Please refresh.'), { status: 409, current: existing });
  }
  const hasDaysField = Object.prototype.hasOwnProperty.call(payload || {}, 'shootDays');
  const hasBudgetField = Object.prototype.hasOwnProperty.call(payload || {}, 'budgetInr');
  const hasReqDaysField = Object.prototype.hasOwnProperty.call(payload || {}, 'estimatedRequiredDays');
  const hasEstCostField = Object.prototype.hasOwnProperty.call(payload || {}, 'estimatedTotalCostInr');

  const nextDays = hasDaysField ? shootDays : (existing?.shootDays ?? null);
  const nextBudget = hasBudgetField ? budgetInr : (existing?.budgetInr ?? null);
  const nextReqDays = hasReqDaysField ? estimatedRequiredDays : (existing?.estimatedRequiredDays ?? null);
  const nextEstCost = hasEstCostField ? estimatedTotalCostInr : (existing?.estimatedTotalCostInr ?? null);

  const nowIso = new Date().toISOString();
  const fpDays = nextDays !== null && nextDays !== undefined ? String(nextDays) : '';
  const fpBudget = nextBudget !== null && nextBudget !== undefined ? String(nextBudget) : '';
  const fingerprint = (nextReqDays !== null || nextEstCost !== null)
    ? `${fpDays}:${fpBudget}:${nextReqDays ?? ''}:${nextEstCost ?? ''}`
    : `${fpDays}:${fpBudget}`;
  const isApplied = Boolean(payload?.markApplied);
  const record = {
    scriptId,
    ownerId: script.ownerId || userId || null,
    revisionHash: revKey,
    shootDays: nextDays,
    budgetInr: nextBudget,
    estimatedRequiredDays: nextReqDays,
    estimatedTotalCostInr: nextEstCost,
    constraintsFingerprint: fingerprint,
    lastAppliedFingerprint: isApplied ? fingerprint : (existing?.lastAppliedFingerprint || null),
    appliedAt: isApplied ? nowIso : (existing?.appliedAt || null),
    status: isApplied ? 'APPLIED' : 'SAVED',
    createdAt: existing?.createdAt || nowIso,
    updatedAt: nowIso,
  };
  script.productionConstraintsByRevision[revKey] = record;
  notifyIntelligenceCacheInvalidated(scriptId);
  persistScriptState(scriptId);
  return { configured: true, revisionHash: revKey, constraints: { ...record } };
}

export function getDeletedProductionEvidence(scriptId, revisionHash = null) {
  const bin = Array.isArray(db.productionRecycleBin) ? db.productionRecycleBin : [];
  const items = bin.filter(entry =>
    entry.scriptId === scriptId &&
    entry.moduleType === 'extracted_evidence' &&
    (!revisionHash || !entry.revisionHash || entry.revisionHash === String(revisionHash))
  );
  return {
    deletedIds: items.map(it => it.entityId),
    items,
  };
}

export function deleteProductionEvidence(scriptId, evidenceIds = [], { revisionHash = null, userId = null, userName = null, elementsById = {} } = {}) {
  const script = db.scripts.find(s => s.id === scriptId);
  if (!script) throw Object.assign(new Error('Screenplay not found.'), { status: 404 });
  if (!Array.isArray(db.productionRecycleBin)) db.productionRecycleBin = [];
  const revKey = revisionHash ? String(revisionHash) : null;
  const nowIso = new Date().toISOString();
  const deletedIds = [];
  let alreadyDeletedCount = 0;
  let rejectedCount = 0;

  for (const rawId of (Array.isArray(evidenceIds) ? evidenceIds : [])) {
    const evId = String(rawId || '').trim();
    if (!evId || evId.length > 200) {
      rejectedCount += 1;
      continue;
    }
    const exists = db.productionRecycleBin.some(entry =>
      entry.scriptId === scriptId &&
      entry.moduleType === 'extracted_evidence' &&
      entry.entityId === evId &&
      (!revKey || !entry.revisionHash || entry.revisionHash === revKey)
    );
    if (exists) {
      alreadyDeletedCount += 1;
      continue;
    }
    const meta = elementsById && elementsById[evId] ? elementsById[evId] : null;
    const itemTitle = meta?.name || evId;
    const itemSubtitle = [meta?.category || 'Extracted Element', meta?.sceneNumber ? `Scene ${meta.sceneNumber}` : ''].filter(Boolean).join(' · ');
    db.productionRecycleBin.push({
      id: `bin-ev-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
      scriptId,
      ownerId: script.ownerId || userId || null,
      moduleType: 'extracted_evidence',
      entityId: evId,
      title: itemTitle,
      subtitle: itemSubtitle,
      revisionHash: revKey,
      deletedBy: userName || userId || 'User',
      deletedAt: nowIso,
      payload: {
        id: evId,
        evidenceId: evId,
        name: itemTitle,
        category: meta?.category || 'Extracted Element',
        sceneNumber: meta?.sceneNumber || null,
        sourceSnippet: meta?.sourceSnippet || '',
        revisionHash: revKey,
      },
    });
    deletedIds.push(evId);
  }

  if (deletedIds.length > 0) {
    notifyIntelligenceCacheInvalidated(scriptId);
    persistScriptState(scriptId);
  }
  return {
    deletedCount: deletedIds.length,
    alreadyDeletedCount,
    rejectedCount,
    deletedIds,
  };
}




