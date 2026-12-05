import crypto from 'crypto';
import {
  db,
  persistScriptState,
  persistStoryboardState,
  deleteScriptCloudState
} from '../models/db.js';

export function getScripts() {
  return db.scripts.filter(s => !s.inRecycleBin && !s.deletedAt);
}

export function getScriptsForUser(user) {
  if (!user || !user.id) return [];
  const uid = String(user.id);
  const fbUid = user.firebaseUid ? String(user.firebaseUid) : null;
  const email = (user.email || '').toLowerCase().trim();

  return db.scripts.filter(s => {
    if (s.inRecycleBin || s.deletedAt) return false;
    if (s.ownerId && (String(s.ownerId) === uid || (fbUid && String(s.ownerId) === fbUid))) return true;
    if (email && s.ownerEmail && s.ownerEmail.toLowerCase().trim() === email) return true;

    const collabs = (db.collaborators && db.collaborators[s.id]) || [];
    if (collabs.some(c =>
      (c.id && (String(c.id) === uid || (fbUid && String(c.id) === fbUid))) ||
      (email && c.email && c.email.toLowerCase().trim() === email)
    )) {
      return true;
    }

    return false;
  });
}

export function getScriptRecycleBinForUser(user) {
  if (!user || !user.id) return [];
  const uid = String(user.id);
  const fbUid = user.firebaseUid ? String(user.firebaseUid) : null;
  const email = (user.email || '').toLowerCase().trim();

  return db.scripts
    .filter(s => {
      if (!s.inRecycleBin && !s.deletedAt) return false;
      if (s.ownerId && (String(s.ownerId) === uid || (fbUid && String(s.ownerId) === fbUid))) return true;
      if (email && s.ownerEmail && s.ownerEmail.toLowerCase().trim() === email) return true;
      return false;
    })
    .sort((a, b) => new Date(b.deletedAt || b.updatedAt || 0) - new Date(a.deletedAt || a.updatedAt || 0))
    .map(s => {
      const sp = db.screenplays[s.id];
      const groupId = s.deletionGroupId || null;
      const matchesCascade = (item) =>
        item && item.scriptId === s.id && (groupId ? item.deletionGroupId === groupId : item.cascadeFromScriptId === s.id);

      const sbCount = (db.storyboardRecycleBin || []).filter(matchesCascade).length;
      const prodMatches = (db.productionRecycleBin || []).filter(matchesCascade);
      const breakdownCount = prodMatches.filter(i => i.moduleType === 'breakdown').length;
      const scheduleCount = prodMatches.filter(i => i.moduleType === 'schedule').length;
      const callSheetsCount = prodMatches.filter(i => i.moduleType === 'call-sheets').length;
      const documentsCount = prodMatches.filter(i => i.moduleType === 'documents').length;
      const resourcesCount = prodMatches.filter(i => i.moduleType === 'resources').length;
      return {
        ...s,
        scenesCount: Array.isArray(sp?.scenes) ? sp.scenes.length : (s.scenesCount || 1),
        wordCount: sp?.wordCount ?? s.wordCount ?? 0,
        importedFromPdf: sp?.importMetadata?.sourceFormat === 'pdf' || Boolean(s.importedFromPdf),
        linkedCounts: {
          storyboards: sbCount,
          breakdown: breakdownCount,
          schedule: scheduleCount,
          callSheets: callSheetsCount,
          documents: documentsCount,
          resources: resourcesCount,
          total: sbCount + breakdownCount + scheduleCount + callSheetsCount + documentsCount + resourcesCount
        }
      };
    });
}

export function getScript(id) {
  return db.scripts.find(s => s.id === id);
}

export function createScript(data, ownerUser = null) {
  const title = (data.title || "Untitled Screenplay").trim();
  const baseSlug = title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/(^-|-$)/g, '') || 'script';
  let id = data.id && typeof data.id === 'string' && !db.scripts.some(s => s.id === data.id)
    ? data.id.replace(/[^a-zA-Z0-9_-]/g, '')
    : baseSlug;

  if (!id || db.scripts.some(s => s.id === id)) {
    id = `${baseSlug}-${crypto.randomUUID().slice(0, 8)}`;
  }

  const resolvedOwnerId = ownerUser?.id || (process.env.NODE_ENV === 'test' && !process.env.STRICT_AUTH ? (data.ownerId || 'test-user') : null);
  if (!resolvedOwnerId) {
    throw new Error('Authentication required to create a screenplay.');
  }

  const ownerEmail = (ownerUser?.email || (process.env.NODE_ENV === 'test' ? data.ownerEmail : '') || `${resolvedOwnerId}@scriptora.studio`).toLowerCase();
  const ownerName = ownerUser?.displayName || ownerUser?.name || data.ownerName || 'Screenplay Writer';

  const prevOwnedCurrent = db.scripts.filter(s => s.ownerId === resolvedOwnerId && s.isCurrentDraft);
  prevOwnedCurrent.forEach(s => {
    s.isCurrentDraft = false;
    persistScriptState(s.id);
  });

  const newScript = {
    id,
    title,
    ownerId: resolvedOwnerId,
    ownerEmail,
    ownerName,
    draft: "Draft 1.0",
    genre: data.genre || "Drama",
    format: data.format || "Feature",
    industry: data.industry || "International / Hollywood",
    pages: 1,
    updated: "Just now",
    updatedAt: new Date().toISOString(),
    currentScene: "Scene 1",
    isCurrentDraft: true,
    archived: false,
    joinCode: `${crypto.randomBytes(2).toString('hex').toUpperCase()}-${crypto.randomBytes(2).toString('hex').toUpperCase()}`,
    context: {
      format: data.format || "Feature",
      industry: data.industry || "International / Hollywood",
      hours: 1,
      minutes: 45,
      seconds: 0,
      plannedDuration: "01:45:00"
    },
    analysisScores: {
      overall: 0,
      pacing: 0,
      dialogue: 0,
      emotion: 0,
      characterArc: 0,
      continuity: 0,
      storyStructure: 0,
      theme: 0,
      cinema: 0,
      formatting: 0,
      production: 0
    }
  };

  db.scripts.unshift(newScript);

  db.screenplays[newScript.id] = {
    id: newScript.id,
    title: newScript.title,
    draft: "Draft 1.0",
    pageCount: 1,
    wordCount: 0,
    scenes: [
      {
        id: "scene-1",
        number: 1,
        slugline: "",
        blocks: [
          { type: "scene", content: "" }
        ]
      }
    ]
  };

  db.collaborators[newScript.id] = [];
  db.versions[newScript.id] = [
    {
      id: "v-1.0",
      name: "Draft 1.0",
      tag: "Initial Spec Draft",
      timestamp: "Just now",
      author: (ownerName || "Writer").split(' ').map(w => w[0]).join('').slice(0, 2).toUpperCase() || "W",
      stats: "1 page · 0 words",
      notes: "Project created.",
      isCurrent: true
    }
  ];

  persistScriptState(newScript.id);
  return newScript;
}

export function updateScript(id, updates = {}) {
  const script = db.scripts.find(s => s.id === id);
  if (!script) return null;

  // Never allow client payloads to tamper with ownership or primary identifiers
  const sanitized = { ...updates };
  delete sanitized.id;
  delete sanitized.ownerId;
  delete sanitized.ownerEmail;
  delete sanitized.ownerName;
  delete sanitized.isTemplate;

  Object.assign(script, sanitized, {
    updated: "Just now",
    updatedAt: new Date().toISOString()
  });
  persistScriptState(id);
  return script;
}

export function setCurrentDraft(id, user = null) {
  const script = db.scripts.find(s => s.id === id);
  if (!script) return null;
  const uid = user?.id || script.ownerId;
  db.scripts.filter(s => s.ownerId === uid).forEach(s => {
    const next = (s.id === id);
    if (s.isCurrentDraft !== next) {
      s.isCurrentDraft = next;
      persistScriptState(s.id);
    }
  });
  script.isCurrentDraft = true;
  script.updated = "Just now";
  script.updatedAt = new Date().toISOString();
  persistScriptState(id);
  return script;
}

export function duplicateScript(id, user = null) {
  const script = db.scripts.find(s => s.id === id);
  if (!script) return null;

  const resolvedOwnerId = user?.id || (process.env.NODE_ENV === 'test' && !process.env.STRICT_AUTH ? script.ownerId : null);
  if (!resolvedOwnerId) {
    throw new Error('Authentication required to duplicate screenplay.');
  }
  const resolvedOwnerEmail = (user?.email || script.ownerEmail || '').toLowerCase();
  const resolvedOwnerName = user?.displayName || user?.name || script.ownerName || 'Screenplay Writer';

  const dupId = `${script.id}-copy-${crypto.randomUUID().slice(0, 6)}`;
  const dup = {
    ...JSON.parse(JSON.stringify(script)),
    id: dupId,
    title: `${script.title} (Copy)`,
    ownerId: resolvedOwnerId,
    ownerEmail: resolvedOwnerEmail,
    ownerName: resolvedOwnerName,
    isTemplate: false,
    draft: "Draft 1.0",
    updated: "Just now",
    updatedAt: new Date().toISOString(),
    isCurrentDraft: false,
    joinCode: `${crypto.randomBytes(2).toString('hex').toUpperCase()}-${crypto.randomBytes(2).toString('hex').toUpperCase()}`
  };

  db.scripts.unshift(dup);
  if (db.screenplays[script.id]) {
    db.screenplays[dup.id] = JSON.parse(JSON.stringify(db.screenplays[script.id]));
    db.screenplays[dup.id].title = dup.title;
  }
  db.collaborators[dup.id] = [];
  db.versions[dup.id] = JSON.parse(JSON.stringify(db.versions[script.id] || []));

  persistScriptState(dup.id);
  return dup;
}

export function archiveScript(id) {
  const script = db.scripts.find(s => s.id === id);
  if (!script) return null;
  script.archived = true;
  script.updated = "Just now";
  persistScriptState(id);
  return script;
}

export function restoreScript(id) {
  const script = db.scripts.find(s => s.id === id);
  if (!script) return null;
  script.archived = false;
  script.updated = "Just now";
  persistScriptState(id);
  return script;
}

function extractStoryboardObjectPathsForScript(scriptId) {
  const paths = new Set();
  const baseUrl = (process.env.SUPABASE_URL || '').replace(/\/+$/, '');
  const prefix = baseUrl ? `${baseUrl}/storage/v1/object/public/storyboards/` : null;

  const collectUrl = (url) => {
    if (!url || typeof url !== 'string') return;
    if (prefix && url.startsWith(prefix)) {
      paths.add(url.slice(prefix.length));
    }
  };

  const sp = db.screenplays[scriptId];
  if (sp?.scenes) {
    for (const sc of sp.scenes) {
      for (const b of sc.blocks || []) {
        collectUrl(b.url || b.content);
      }
    }
  }
  for (const sb of (db.storyboards || []).filter(x => x.scriptId === scriptId)) {
    for (const shot of sb.shots || []) {
      collectUrl(shot.imageUrl || shot.url);
    }
  }
  for (const r of (db.storyboardRecycleBin || []).filter(x => x.scriptId === scriptId)) {
    collectUrl(r?.data?.imageUrl || r?.data?.url);
    for (const shot of r?.data?.shots || []) {
      collectUrl(shot.imageUrl || shot.url);
    }
  }
  return [...paths];
}

function collectAssetRefsForScriptId(targetScriptId, obj, refs) {
  const baseUrl = (process.env.SUPABASE_URL || '').replace(/\/+$/, '');
  const prefix = baseUrl ? `${baseUrl}/storage/v1/object/public/storyboards/` : null;
  if (!prefix || !obj) return;
  const walk = (val) => {
    if (!val) return;
    if (typeof val === 'string') {
      if (val.startsWith(prefix)) refs.add(val.slice(prefix.length));
      return;
    }
    if (Array.isArray(val)) {
      for (const x of val) walk(x);
      return;
    }
    if (typeof val === 'object') {
      for (const v of Object.values(val)) walk(v);
    }
  };
  walk(obj);
}

function isStoragePathStillReferencedElsewhere(storagePath, deletedScriptId) {
  const baseUrl = (process.env.SUPABASE_URL || '').replace(/\/+$/, '');
  if (!baseUrl) return false;
  const fullUrl = `${baseUrl}/storage/v1/object/public/storyboards/${storagePath}`;

  for (const [sid, sp] of Object.entries(db.screenplays || {})) {
    if (sid === deletedScriptId || !sp?.scenes) continue;
    for (const sc of sp.scenes) {
      for (const b of sc.blocks || []) {
        if (b.url === fullUrl || b.content === fullUrl) return true;
      }
    }
  }
  for (const sb of db.storyboards || []) {
    if (sb.scriptId === deletedScriptId) continue;
    for (const shot of sb.shots || []) {
      if (shot.imageUrl === fullUrl || shot.url === fullUrl) return true;
    }
  }
  for (const rb of db.storyboardRecycleBin || []) {
    if (rb.scriptId === deletedScriptId) continue;
    if (rb?.data?.imageUrl === fullUrl || rb?.data?.url === fullUrl) return true;
    for (const shot of rb?.data?.shots || []) {
      if (shot.imageUrl === fullUrl || shot.url === fullUrl) return true;
    }
  }
  for (const doc of db.productionDocuments || []) {
    if (doc.scriptId === deletedScriptId) continue;
    const refs = new Set();
    collectAssetRefsForScriptId(doc.scriptId, doc, refs);
    if (refs.has(storagePath)) return true;
  }
  return false;
}

async function cleanupUnreferencedSupabaseAssets(objectPaths) {
  const baseUrl = (process.env.SUPABASE_URL || '').replace(/\/+$/, '');
  const svcKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!baseUrl || !svcKey || !objectPaths || objectPaths.length === 0) return;
  if (process.env.NODE_ENV === 'test' && process.env.ENABLE_CLOUD_DB !== 'true') return;
  try {
    await fetch(`${baseUrl}/storage/v1/object/storyboards`, {
      method: 'DELETE',
      headers: {
        apikey: svcKey,
        Authorization: `Bearer ${svcKey}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({ prefixes: objectPaths })
    });
  } catch {}
}

export function softDeleteScript(id, actor = null) {
  const script = db.scripts.find(s => s.id === id);
  if (!script) return null;
  if (script.inRecycleBin && script.deletedAt) return script;

  const wasCurrentDraft = script.isCurrentDraft;
  const ownerId = script.ownerId;
  const deletionGroupId = `delgrp_${crypto.randomUUID().replace(/-/g, '').slice(0, 12)}`;
  const deletedAt = new Date().toISOString();
  const deletedBy = actor?.id || ownerId || null;
  const childrenManifest = [];

  // 1. Cascade active storyboards (scenes + all shots & image references) to Storyboard Recycle Bin
  if (!Array.isArray(db.storyboardRecycleBin)) db.storyboardRecycleBin = [];
  const activeStoryboards = (db.storyboards || []).filter(sb => sb.scriptId === id);
  db.storyboards = (db.storyboards || []).filter(sb => sb.scriptId !== id);
  for (const sb of activeStoryboards) {
    const sbCopy = JSON.parse(JSON.stringify(sb));
    const binId = `rb-scene-${sb.sceneId || sb.id || 'scene'}-${deletionGroupId.slice(-6)}-${Math.random().toString(36).slice(2, 6)}`;
    const storageRefs = [];
    for (const sh of sbCopy.shots || []) {
      if (sh?.imageUrl) storageRefs.push(sh.imageUrl);
      if (sh?.storagePath) storageRefs.push(sh.storagePath);
    }
    db.storyboardRecycleBin.unshift({
      id: binId,
      type: 'scene',
      itemType: 'scene',
      scriptId: id,
      cascadeFromScriptId: id,
      parentScriptTitle: script.title,
      ownerId: ownerId || null,
      deletionGroupId,
      sceneId: sbCopy.sceneId,
      originalSceneId: sbCopy.sceneId,
      sceneNumber: sbCopy.sceneNumber,
      sceneHeading: sbCopy.sceneHeading,
      title: sbCopy.sceneHeading || `Scene ${sbCopy.sceneNumber || ''}`,
      storyboard: sbCopy,
      data: sbCopy,
      deletedAt,
      deletedBy
    });
    childrenManifest.push({
      binEntryId: binId,
      childId: sbCopy.sceneId || sbCopy.id,
      module: 'storyboard',
      title: sbCopy.sceneHeading || `Scene ${sbCopy.sceneNumber || ''}`,
      storageRefs
    });
  }

  // 2. Cascade all Pre-production collections (breakdown, schedule, call-sheets, resources, documents)
  if (!Array.isArray(db.productionRecycleBin)) db.productionRecycleBin = [];
  const cascadeProdModule = (arrName, moduleType, getMeta) => {
    const list = Array.isArray(db[arrName]) ? db[arrName] : [];
    const matching = list.filter(item => item.scriptId === id);
    db[arrName] = list.filter(item => item.scriptId !== id);
    for (const rec of matching) {
      const snap = JSON.parse(JSON.stringify(rec));
      const meta = getMeta(snap);
      const binId = `prb-${moduleType}-${deletionGroupId.slice(-6)}-${Math.random().toString(36).slice(2, 6)}`;
      db.productionRecycleBin.unshift({
        id: binId,
        scriptId: id,
        cascadeFromScriptId: id,
        parentScriptTitle: script.title,
        ownerId: ownerId || null,
        deletionGroupId,
        moduleType,
        entityId: String(meta.entityId || snap.id || ''),
        title: String(meta.title || 'Deleted Record'),
        subtitle: String(meta.subtitle || ''),
        deletedAt,
        deletedBy,
        snapshot: snap
      });
      childrenManifest.push({
        binEntryId: binId,
        childId: meta.entityId || snap.id,
        module: moduleType,
        title: meta.title || 'Deleted Record',
        storageRefs: []
      });
    }
  };

  cascadeProdModule('productionBreakdown', 'breakdown', (r) => ({
    entityId: r.id,
    title: r.name || 'Breakdown Element',
    subtitle: `${r.category || 'Element'} · Scene ${r.sceneNumber || 1}`
  }));
  cascadeProdModule('productionSchedule', 'schedule', (r) => ({
    entityId: String(r.dayNumber || r.id || ''),
    title: `Day ${r.dayNumber}: ${r.title || 'Shoot Day'}`,
    subtitle: `${r.date || 'Unscheduled'} · ${Array.isArray(r.scenes) ? r.scenes.length : 0} scene(s)`
  }));
  cascadeProdModule('productionCallSheets', 'call-sheets', (r) => ({
    entityId: r.id,
    title: `Call Sheet #${r.callSheetNumber || ''} (${r.date || 'Draft'})`,
    subtitle: `${r.location || 'Basecamp'} · Call ${r.callTime || 'TBD'}`
  }));
  cascadeProdModule('productionResources', 'resources', (r) => ({
    entityId: r.id,
    title: r.name || 'Resource',
    subtitle: `${r.category || 'Resource'} · ${r.role || ''}`.replace(/\s*·\s*$/, '')
  }));
  cascadeProdModule('productionDocuments', 'documents', (r) => ({
    entityId: r.id,
    title: r.title || 'Production Document',
    subtitle: `${r.type || 'Document'} · ${r.version || ''}`.replace(/\s*·\s*$/, '')
  }));

  script.inRecycleBin = true;
  script.deletedAt = deletedAt;
  script.deletedBy = deletedBy;
  script.deletionGroupId = deletionGroupId;
  script.recycleDependencyMap = {
    parentProjectId: id,
    ownerId: ownerId || null,
    deletionGroupId,
    deletedAt,
    deletedBy,
    children: childrenManifest
  };
  script.isCurrentDraft = false;
  script.updated = 'Just now';
  script.updatedAt = deletedAt;

  persistScriptState(id);
  persistStoryboardState(id);

  if (wasCurrentDraft && ownerId) {
    const nextOwned = db.scripts.find(s => s.ownerId === ownerId && !s.inRecycleBin && !s.deletedAt && s.id !== id);
    if (nextOwned) {
      nextOwned.isCurrentDraft = true;
      persistScriptState(nextOwned.id);
    }
  }
  return script;
}

export function restoreScriptEcosystem(id, actor = null, { restoreChildren = true } = {}) {
  const script = db.scripts.find(s => s.id === id);
  if (!script) return null;

  const groupId = script.deletionGroupId || null;
  script.inRecycleBin = false;
  script.deletedAt = null;
  script.deletedBy = null;
  delete script.deletionGroupId;
  delete script.recycleDependencyMap;
  script.updated = 'Just now';
  script.updatedAt = new Date().toISOString();

  const ownerId = actor?.id || script.ownerId;
  const hasOtherActiveCurrent = db.scripts.some(s =>
    s.ownerId === ownerId && s.id !== id && !s.inRecycleBin && !s.deletedAt && s.isCurrentDraft
  );
  if (!hasOtherActiveCurrent) {
    script.isCurrentDraft = true;
  }

  const restoredCounts = {
    storyboards: 0,
    breakdown: 0,
    schedule: 0,
    callSheets: 0,
    resources: 0,
    documents: 0,
    total: 0
  };

  if (restoreChildren) {
    // 1. Restore cascade-deleted storyboard scenes & shots
    const sbBin = Array.isArray(db.storyboardRecycleBin) ? db.storyboardRecycleBin : [];
    const sbKeep = [];
    for (const rawItem of sbBin) {
      const belongsToCascade = rawItem.scriptId === id &&
        (groupId ? rawItem.deletionGroupId === groupId : rawItem.cascadeFromScriptId === id);
      if (!belongsToCascade) {
        sbKeep.push(rawItem);
        continue;
      }

      const rawSb = rawItem.storyboard || rawItem.data || {};
      const targetSceneId = rawSb.sceneId || rawItem.sceneId || rawItem.originalSceneId || 'scene-1';
      const rawShots = Array.isArray(rawSb.shots) ? rawSb.shots : (Array.isArray(rawItem.shots) ? rawItem.shots : []);
      const existingIdx = (db.storyboards || []).findIndex(s => s.scriptId === id && s.sceneId === targetSceneId);

      if (existingIdx !== -1) {
        const existingSb = db.storyboards[existingIdx];
        const mergedMap = new Map((existingSb.shots || []).map(sh => [sh.id, sh]));
        for (const sh of rawShots) {
          const clean = { ...sh };
          delete clean.isDeleted;
          delete clean.deletedAt;
          if (!mergedMap.has(clean.id)) mergedMap.set(clean.id, clean);
        }
        existingSb.shots = Array.from(mergedMap.values()).map((sh, idx) => ({ ...sh, order: idx + 1 }));
        existingSb.updatedAt = new Date().toISOString();
      } else {
        if (!Array.isArray(db.storyboards)) db.storyboards = [];
        db.storyboards.push({
          ...JSON.parse(JSON.stringify(rawSb)),
          scriptId: id,
          sceneId: targetSceneId,
          shots: rawShots.map((sh, idx) => {
            const clean = { ...sh };
            delete clean.isDeleted;
            delete clean.deletedAt;
            clean.order = idx + 1;
            return clean;
          }),
          restoredAt: new Date().toISOString(),
          updatedAt: new Date().toISOString()
        });
      }
      restoredCounts.storyboards += 1;
      restoredCounts.total += 1;
    }
    db.storyboardRecycleBin = sbKeep;

    // 2. Restore cascade-deleted Pre-production items preserving original IDs & preventing duplicates
    const prodBin = Array.isArray(db.productionRecycleBin) ? db.productionRecycleBin : [];
    const prodKeep = [];
    for (const entry of prodBin) {
      const belongsToCascade = entry.scriptId === id &&
        (groupId ? entry.deletionGroupId === groupId : entry.cascadeFromScriptId === id);
      if (!belongsToCascade) {
        prodKeep.push(entry);
        continue;
      }

      const snap = JSON.parse(JSON.stringify(entry.snapshot || {}));
      snap.scriptId = id;
      if (entry.moduleType === 'breakdown') {
        if (!db.productionBreakdown.some(b => b.scriptId === id && b.id === snap.id)) {
          db.productionBreakdown.push(snap);
        }
        restoredCounts.breakdown += 1;
        restoredCounts.total += 1;
      } else if (entry.moduleType === 'schedule') {
        if (!db.productionSchedule.some(d => d.scriptId === id && Number(d.dayNumber) === Number(snap.dayNumber))) {
          db.productionSchedule.push(snap);
          db.productionSchedule.sort((a, b) => Number(a.dayNumber || 0) - Number(b.dayNumber || 0));
        }
        restoredCounts.schedule += 1;
        restoredCounts.total += 1;
      } else if (entry.moduleType === 'call-sheets') {
        if (!db.productionCallSheets.some(c => c.scriptId === id && c.id === snap.id)) {
          db.productionCallSheets.push(snap);
        }
        restoredCounts.callSheets += 1;
        restoredCounts.total += 1;
      } else if (entry.moduleType === 'resources') {
        if (!db.productionResources.some(r => r.scriptId === id && r.id === snap.id)) {
          db.productionResources.push(snap);
        }
        restoredCounts.resources += 1;
        restoredCounts.total += 1;
      } else if (entry.moduleType === 'documents') {
        if (!db.productionDocuments.some(d => d.scriptId === id && d.id === snap.id)) {
          db.productionDocuments.push(snap);
        }
        restoredCounts.documents += 1;
        restoredCounts.total += 1;
      }
    }
    db.productionRecycleBin = prodKeep;
  }

  persistScriptState(id);
  persistStoryboardState(id);
  return { script, restoredCounts };
}

export function restoreScriptFromRecycleBin(id, actor = null) {
  const res = restoreScriptEcosystem(id, actor, { restoreChildren: true });
  return res ? res.script : null;
}

export function restoreAllScriptsForUser(user) {
  const recycled = getScriptRecycleBinForUser(user);
  const restoredScripts = [];
  const failures = [];
  let totalChildrenRestored = 0;

  for (const entry of recycled) {
    try {
      const res = restoreScriptEcosystem(entry.id, user, { restoreChildren: true });
      if (res?.script) {
        restoredScripts.push(res.script);
        totalChildrenRestored += res.restoredCounts?.total || 0;
      } else {
        failures.push({ scriptId: entry.id, error: 'Script record not found' });
      }
    } catch (err) {
      failures.push({ scriptId: entry.id, error: err?.message || 'Failed to restore' });
    }
  }
  return {
    restoredCount: restoredScripts.length,
    totalChildrenRestored,
    scripts: restoredScripts,
    failures
  };
}

export function bulkDeleteScriptsForUser(user, scriptIds = []) {
  const uid = user?.id ? String(user.id) : null;
  const email = (user?.email || '').toLowerCase().trim();
  const ids = Array.isArray(scriptIds) ? [...new Set(scriptIds.map(String).filter(Boolean))] : [];
  const deletedIds = [];
  const deniedIds = [];
  const notFoundIds = [];

  for (const id of ids) {
    const s = db.scripts.find(x => x.id === id);
    if (!s) {
      notFoundIds.push(id);
      continue;
    }
    const isOwner = (uid && String(s.ownerId) === uid) || (email && (s.ownerEmail || '').toLowerCase().trim() === email);
    if (!isOwner) {
      deniedIds.push(id);
      continue;
    }
    if (permanentlyDeleteScript(id)) deletedIds.push(id);
  }
  return { deletedCount: deletedIds.length, deletedIds, deniedIds, notFoundIds };
}

export function permanentlyDeleteScript(id) {
  const idx = db.scripts.findIndex(s => s.id === id);
  if (idx === -1) return false;
  const deleted = db.scripts[idx];
  const wasCurrentDraft = deleted.isCurrentDraft;
  const ownerId = deleted.ownerId;

  const candidateAssetPaths = extractStoryboardObjectPathsForScript(id)
    .filter(p => !isStoragePathStillReferencedElsewhere(p, id));

  db.scripts.splice(idx, 1);

  if (wasCurrentDraft && ownerId) {
    const nextOwned = db.scripts.find(s => s.ownerId === ownerId && !s.inRecycleBin && !s.deletedAt);
    if (nextOwned) {
      nextOwned.isCurrentDraft = true;
      persistScriptState(nextOwned.id);
    }
  }

  delete db.screenplays[id];
  delete db.collaborators[id];
  delete db.versions[id];
  delete db.joinCodes[id];
  delete db.accessRequests[id];
  delete db.invitations[id];
  delete db.securityActivity[id];
  delete db.e2ee[id];
  db.storyboards = (db.storyboards || []).filter(sb => sb.scriptId !== id);
  db.storyboardRecycleBin = (db.storyboardRecycleBin || []).filter(item => item.scriptId !== id);
  db.productionWorkspaces = (db.productionWorkspaces || []).filter(w => w.scriptId !== id);
  db.productionResources = (db.productionResources || []).filter(r => r.scriptId !== id);
  db.productionDocuments = (db.productionDocuments || []).filter(d => d.scriptId !== id);
  db.productionProposals = (db.productionProposals || []).filter(p => p.scriptId !== id);
  db.productionAudit = (db.productionAudit || []).filter(a => a.scriptId !== id);
  db.productionScenes = (db.productionScenes || []).filter(s => s.scriptId !== id);
  db.productionBreakdown = (db.productionBreakdown || []).filter(b => b.scriptId !== id);
  db.productionCallSheets = (db.productionCallSheets || []).filter(c => c.scriptId !== id);
  db.productionSchedule = (db.productionSchedule || []).filter(s => s.scriptId !== id);
  db.productionReadiness = (db.productionReadiness || []).filter(r => r.scriptId !== id);
  db.productionRecycleBin = (db.productionRecycleBin || []).filter(r => r.scriptId !== id);

  deleteScriptCloudState(id);
  cleanupUnreferencedSupabaseAssets(candidateAssetPaths);
  return true;
}

export function emptyScriptRecycleBinForUser(user) {
  const recycled = getScriptRecycleBinForUser(user);
  let deletedCount = 0;
  for (const s of recycled) {
    if (permanentlyDeleteScript(s.id)) deletedCount += 1;
  }
  return { deletedCount };
}

export function deleteScript(id, { permanent = false, user = null } = {}) {
  if (permanent) {
    return permanentlyDeleteScript(id);
  }
  return Boolean(softDeleteScript(id, user));
}
