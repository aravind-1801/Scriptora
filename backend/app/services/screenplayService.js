import { db, persistScriptState } from '../models/db.js';

export function getScreenplay(scriptId) {
  const sp = db.screenplays[scriptId];
  if (sp) {
    return sp.id ? sp : { id: scriptId, ...sp };
  }
  return {
    id: scriptId,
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
  db.screenplays[scriptId] = {
    ...(db.screenplays[scriptId] || {}),
    ...updates,
    id: scriptId
  };

  const script = db.scripts.find(s => s.id === scriptId);
  if (script) {
    script.updated = "Just now";
    script.updatedAt = new Date().toISOString();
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
