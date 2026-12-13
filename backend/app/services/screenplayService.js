import { db, persistScriptState } from '../models/db.js';
import { computeScreenplayHashSync, countWords } from './deterministic/screenplayAnalytics.js';
import { invalidateIntelligenceCache } from './intelligenceService.js';

export function getScreenplay(scriptId) {
  const sp = db.screenplays[scriptId];
  if (sp) {
    const withRev = Number.isInteger(sp.revision) ? sp : { ...sp, revision: 1 };
    return withRev.id ? withRev : { id: scriptId, ...withRev };
  }
  return {
    id: scriptId,
    revision: 0,
    title: db.scripts.find(s => s.id === scriptId)?.title || "Untitled Screenplay",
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
}

export function saveScreenplay(scriptId, data) {
  const updates = data.screenplay || data;
  const existing = db.screenplays[scriptId] || null;
  const currentRevision = existing ? (Number.isInteger(existing.revision) ? existing.revision : 1) : 0;

  if (
    !data.forceOverwrite &&
    data.expectedRevision !== undefined &&
    data.expectedRevision !== null &&
    currentRevision > 0 &&
    Number(data.expectedRevision) !== currentRevision
  ) {
    const err = new Error('Conflict: Screenplay has a newer server revision.');
    err.status = 409;
    err.conflictReason = 'STALE_REVISION';
    err.serverRevision = currentRevision;
    err.serverUpdatedAt = existing?.updatedAt || null;
    err.serverScreenplay = existing;
    throw err;
  }

  const nextRevision = currentRevision + 1;
  const nowIso = new Date().toISOString();
  const merged = {
    ...(existing || {}),
    ...updates,
    id: scriptId,
    revision: nextRevision,
    updatedAt: nowIso
  };

  // Compute deterministic word count & content hash when scenes are provided
  if (Array.isArray(merged.scenes)) {
    let computedWords = 0;
    for (const sc of merged.scenes) {
      for (const b of (sc?.blocks || [])) {
        computedWords += countWords(b?.content || '');
      }
    }
    merged.wordCount = computedWords;
    merged.contentSha256 = computeScreenplayHashSync(merged);
  }

  db.screenplays[scriptId] = merged;
  invalidateIntelligenceCache(scriptId);

  const script = db.scripts.find(s => s.id === scriptId);
  if (script) {
    script.updated = "Just now";
    script.updatedAt = new Date().toISOString();
    if (typeof merged.wordCount === 'number') script.wordCount = merged.wordCount;
    if (merged.contentSha256) script.contentSha256 = merged.contentSha256;
    if (updates.pageCount) script.pages = updates.pageCount;
    const incomingSceneMatch = typeof updates.currentScene === 'string'
      ? updates.currentScene.trim().match(/^Scene\s*(\d+)$/i)
      : null;
    if (incomingSceneMatch) {
      script.currentScene = `Scene ${parseInt(incomingSceneMatch[1], 10) || 1}`;
    } else if (script.currentScene && !/^Scene\s*\d+$/i.test(String(script.currentScene).trim())) {
      script.currentScene = "Scene 1";
    }
  }

  persistScriptState(scriptId);
  return db.screenplays[scriptId];
}
