import fs from 'fs';
import os from 'os';
import path from 'path';
import { db, persistStoryboardState, persistScriptState, getPersistenceMode } from '../models/db.js';
import { buildStoryboardGenerationPrompt } from './promptBuilder.js';

// Pre-Production Service: Storyboard Studio Data & Operations
// Supports scene-grounded shot sequences, camera parameters, continuity tracking,
// AI generation workflows with transparent cost disclosure, and multi-format export.

const BASE_PROJECT_DIR = process.cwd().endsWith('backend') ? path.resolve(process.cwd(), '..') : process.cwd();
const DATA_DIR = path.resolve(BASE_PROJECT_DIR, 'backend', 'data');
const STORAGE_DIR = path.resolve(DATA_DIR, 'storage', 'storyboard');
const STORYBOARDS_FILE = path.resolve(DATA_DIR, 'storyboards.json');

function getStoryboardsFilePath() {
  if (process.env.NODE_ENV === 'test') {
    return path.resolve(os.tmpdir(), `scriptora-test-storyboards-${process.pid}.json`);
  }
  return STORYBOARDS_FILE;
}

// Ensure environment variables are loaded
const envLocations = [
  path.resolve(BASE_PROJECT_DIR, 'backend', '.env'),
  path.resolve(BASE_PROJECT_DIR, '.env')
];
for (const envFile of envLocations) {
  if (fs.existsSync(envFile)) {
    try {
      const raw = fs.readFileSync(envFile, 'utf8');
      raw.split(/\r?\n/).forEach(line => {
        const trimmed = line.trim();
        if (trimmed && !trimmed.startsWith('#') && trimmed.includes('=')) {
          const idx = trimmed.indexOf('=');
          const k = trimmed.slice(0, idx).trim();
          let v = trimmed.slice(idx + 1).trim();
          if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) {
            v = v.slice(1, -1);
          }
          if (k && !process.env[k]) {
            process.env[k] = v;
          }
        }
      });
    } catch (_) {}
  }
}

// Ensure persistent storage directories exist
try {
  fs.mkdirSync(STORAGE_DIR, { recursive: true });
  fs.mkdirSync(path.resolve(BASE_PROJECT_DIR, 'frontend', 'public', 'assets', 'storyboard', 'generated'), { recursive: true });
  fs.mkdirSync(path.resolve(BASE_PROJECT_DIR, 'assets', 'storyboard', 'generated'), { recursive: true });
} catch (_) {}

export function saveImageToPersistentStorage(buffer, extension = 'jpg') {
  const filename = `shot_${Date.now()}_${Math.random().toString(36).substring(2, 8)}.${extension}`;
  const targets = [
    path.resolve(STORAGE_DIR, filename),
    path.resolve(BASE_PROJECT_DIR, 'frontend', 'public', 'assets', 'storyboard', 'generated', filename),
    path.resolve(BASE_PROJECT_DIR, 'assets', 'storyboard', 'generated', filename)
  ];

  for (const target of targets) {
    try {
      const dir = path.dirname(target);
      if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(target, buffer);
    } catch (_) {}
  }

  return `/production/storyboard/images/${filename}`;
}

const recentGeneratedAssets = new Set();

export function recordGeneratedAsset(scriptId, filename) {
  if (scriptId && filename) {
    const base = path.basename(filename);
    recentGeneratedAssets.add(`${scriptId}/${base}`);
  }
}

export function getScriptsOwningAsset(filename) {
  const base = path.basename(filename || '');
  if (!base) return [];
  const owningScripts = new Set();

  for (const key of recentGeneratedAssets) {
    const slash = key.indexOf('/');
    if (slash > 0 && key.slice(slash + 1) === base) {
      owningScripts.add(key.slice(0, slash));
    }
  }

  for (const sb of (db.storyboards || [])) {
    for (const shot of (sb.shots || [])) {
      const candidates = [
        shot.imageUrl,
        shot.storagePath,
        shot.sourceUrl,
        shot.cdnUrl,
        ...(Array.isArray(shot.history) ? shot.history.flatMap(h => [h.previousImageUrl, h.previousStoragePath, h.previousSourceUrl]) : [])
      ];
      if (candidates.some(c => typeof c === 'string' && c.includes(base))) {
        owningScripts.add(sb.scriptId);
        break;
      }
    }
  }

  for (const item of (db.storyboardRecycleBin || [])) {
    const shot = item.shot || item;
    if (shot && [shot.imageUrl, shot.storagePath].some(c => typeof c === 'string' && c.includes(base))) {
      owningScripts.add(item.scriptId);
    }
  }

  return Array.from(owningScripts);
}

/**
 * Validates that storagePath belongs to scriptId and is free of path traversal.
 */
export function validateStoragePathOwnership(scriptId, storagePath) {
  if (!storagePath || typeof storagePath !== 'string') {
    return { valid: false, status: 400, error: 'Storage path is required' };
  }

  let decoded = storagePath.trim();
  try { decoded = decodeURIComponent(decoded); } catch (_) {}

  // 1. Path traversal and illegal character check
  if (decoded.includes('..') || decoded.includes('\\') || /[\x00-\x1F]/.test(decoded)) {
    return { valid: false, status: 400, error: 'Path traversal or illegal characters rejected' };
  }

  // 2. Normalize and check structure
  const relative = decoded.replace(/^storyboards\//, '').replace(/^\/+/, '');
  const segments = relative.split('/');
  if (segments.length < 2) {
    return { valid: false, status: 400, error: 'Invalid storage path structure: expected storyboards/{scriptId}/{filename}' };
  }

  const pathScriptId = segments[0];
  const filename = segments.slice(1).join('/');

  if (!/^[a-zA-Z0-9_.-]+$/.test(filename)) {
    return { valid: false, status: 400, error: 'Illegal characters in storage filename' };
  }

  // 3. Script isolation check
  if (pathScriptId !== scriptId) {
    return { valid: false, status: 403, error: `Cross-project access forbidden: storage path belongs to '${pathScriptId}', not '${scriptId}'` };
  }

  return { valid: true, scriptId, filename, cleanPath: relative };
}

export async function createSignedImageUrl(storagePath, expiresIn = 3600, scriptId = null) {
  const supabaseUrl = process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL;
  const secretKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!supabaseUrl || !secretKey || !storagePath) return null;

  if (scriptId) {
    const val = validateStoragePathOwnership(scriptId, storagePath);
    if (!val.valid) {
      console.warn(`[createSignedImageUrl] Blocked storage path for scriptId '${scriptId}':`, val.error);
      return null;
    }
  } else if (storagePath.includes('..') || storagePath.includes('\\') || /[\x00-\x1F]/.test(storagePath)) {
    return null;
  }

  // Clean storage path to ensure it starts with bucket subpath
  const cleanPath = storagePath.replace(/^storyboards\//, '');
  const signUrl = `${supabaseUrl}/storage/v1/object/sign/storyboards/${cleanPath}`;
  try {
    const res = await fetch(signUrl, {
      method: 'POST',
      headers: {
        'apikey': secretKey,
        'Authorization': `Bearer ${secretKey}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({ expiresIn })
    });
    if (res.ok) {
      const data = await res.json();
      if (data.signedURL) {
        return `${supabaseUrl}/storage/v1${data.signedURL}`;
      }
    }
  } catch (err) {
    console.warn('[Supabase Storage] Failed to generate signed URL:', err.message);
  }
  return null;
}

export async function uploadToSupabaseStorage(buffer, filename, scriptId = null) {
  const supabaseUrl = process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL;
  const secretKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!supabaseUrl || !secretKey || !scriptId) return null;

  const objectKey = `${scriptId}/${filename}`;
  const storagePath = `storyboards/${scriptId}/${filename}`;
  try {
    const uploadUrl = `${supabaseUrl}/storage/v1/object/storyboards/${objectKey}`;
    const res = await fetch(uploadUrl, {
      method: 'POST',
      headers: {
        'apikey': secretKey,
        'Authorization': `Bearer ${secretKey}`,
        'Content-Type': filename.endsWith('.png') ? 'image/png' : 'image/jpeg',
        'x-upsert': 'true'
      },
      body: buffer
    });
    if (res.ok) {
      recordGeneratedAsset(scriptId, filename);
      const signedUrl = await createSignedImageUrl(objectKey, 3600, scriptId);
      return {
        storagePath,
        signedUrl,
        filename
      };
    }
  } catch (err) {
    console.warn('[Supabase Storage] Notice:', err.message);
  }
  return null;
}

export async function uploadShotImage(buffer, extension = 'jpg', scriptId = null) {
  if (!buffer || buffer.length < 10) {
    throw new Error("Invalid or empty image buffer");
  }
  const isPng = buffer[0] === 0x89 && buffer[1] === 0x50 && buffer[2] === 0x4E && buffer[3] === 0x47;
  const isJpg = buffer[0] === 0xFF && buffer[1] === 0xD8;
  const isWebp = buffer[8] === 0x57 && buffer[9] === 0x45 && buffer[10] === 0x42 && buffer[11] === 0x50;
  const ext = isPng ? 'png' : (isWebp ? 'webp' : (isJpg ? 'jpg' : extension));
  const persistentUrl = saveImageToPersistentStorage(buffer, ext);
  const filename = path.basename(persistentUrl);
  if (scriptId && filename) {
    recordGeneratedAsset(scriptId, filename);
  }

  const supabaseResult = scriptId ? await uploadToSupabaseStorage(buffer, filename, scriptId) : null;
  const storagePath = supabaseResult?.storagePath || null;
  const signedUrl = supabaseResult?.signedUrl || null;

  return {
    success: true,
    imageUrl: signedUrl || persistentUrl,
    cloudStorageUrl: signedUrl || null,
    storagePath,
    signedUrl,
    persistentUrl,
    filename,
    bytes: buffer.length
  };
}

export async function recoverMissingImage(filename) {
  try {
    loadPersistedStoryboards();
    let targetSourceUrl = null;

    // Scan all storyboards and shot revision histories for matching filename
    for (const sb of (db.storyboards || [])) {
      for (const s of (sb.shots || [])) {
        if ((s.imageUrl && s.imageUrl.includes(filename)) || (s.sourceUrl && s.sourceUrl.includes(filename))) {
          targetSourceUrl = s.sourceUrl || s.cdnUrl;
          break;
        }
        if (Array.isArray(s.history)) {
          for (const h of s.history) {
            if ((h.previousImageUrl && h.previousImageUrl.includes(filename)) || (h.previousSourceUrl && h.previousSourceUrl.includes(filename))) {
              targetSourceUrl = h.previousSourceUrl || h.sourceUrl;
              break;
            }
          }
        }
        if (targetSourceUrl) break;
      }
      if (targetSourceUrl) break;
    }

    if (!targetSourceUrl) return null;

    console.log(`[Storage Self-Healing] Recovering missing image ${filename} from CDN: ${targetSourceUrl}`);
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 35000);

    const resp = await fetch(targetSourceUrl, {
      headers: { 'User-Agent': 'SCRIPTORA/1.0.4' },
      signal: controller.signal
    });
    clearTimeout(timeoutId);

    if (!resp.ok) return null;

    const arrayBuf = await resp.arrayBuffer();
    const buf = Buffer.from(arrayBuf);
    if (buf.length < 5000) return null;

    const targetPath = path.resolve(STORAGE_DIR, filename);
    const dir = path.dirname(targetPath);
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(targetPath, buf);

    try {
      const publicPath = path.resolve(BASE_PROJECT_DIR, 'frontend', 'public', 'assets', 'storyboard', 'generated', filename);
      const pDir = path.dirname(publicPath);
      if (!fs.existsSync(pDir)) fs.mkdirSync(pDir, { recursive: true });
      fs.writeFileSync(publicPath, buf);
    } catch (_) {}

    return targetPath;
  } catch (err) {
    console.warn(`[Storage Self-Healing] Failed to recover ${filename}:`, err.message);
    return null;
  }
}

export function persistStoryboardDb(targetScriptId = null) {
  // Always persist per-script storyboard shards to durable cloud store when enabled
  if (getPersistenceMode() !== 'memory') {
    if (targetScriptId) {
      persistStoryboardState(targetScriptId);
    } else {
      const scriptIds = new Set([
        ...(db.storyboards || []).map(sb => sb.scriptId),
        ...(db.storyboardRecycleBin || []).map(r => r.scriptId)
      ].filter(Boolean));
      for (const sid of scriptIds) {
        persistStoryboardState(sid);
      }
    }
  }

  try {
    const filePath = getStoryboardsFilePath();
    const dir = path.dirname(filePath);
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(filePath, JSON.stringify(db.storyboards || [], null, 2), 'utf8');
  } catch (err) {
    console.warn('[Storyboard Storage] Failed to persist storyboards to disk:', err.message);
  }
}

let storyboardsLoadedFromDisk = false;
export function loadPersistedStoryboards(force = false) {
  if (storyboardsLoadedFromDisk && !force) return;
  if (getPersistenceMode() !== 'memory') {
    storyboardsLoadedFromDisk = true;
    return;
  }
  try {
    const filePath = getStoryboardsFilePath();
    if (fs.existsSync(filePath)) {
      const raw = fs.readFileSync(filePath, 'utf8');
      const loaded = JSON.parse(raw);
      if (Array.isArray(loaded) && loaded.length > 0) {
        if (!db.storyboards || force) db.storyboards = [];
        for (const item of loaded) {
          const idx = db.storyboards.findIndex(s => s.id === item.id);
          if (idx !== -1) {
            db.storyboards[idx] = item;
          } else {
            db.storyboards.push(item);
          }
        }
      }
    }
    storyboardsLoadedFromDisk = true;
  } catch (err) {
    console.warn('[Storyboard Storage] Failed to load storyboards from disk:', err.message);
  }
}


function buildProceduralConceptSvg(params = {}, width = 1200, height = 675) {
  const esc = (s = '') => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const shotSize = esc(params.shotSize || "Medium Shot");
  const cameraAngle = esc(params.cameraAngle || "Eye Level");
  const sceneHeading = esc((params.sceneHeading || "SCENE 1").slice(0, 54));
  const promptText = esc((params.prompt || params.description || "Storyboard Concept Frame").slice(0, 84));
  const shotNumber = esc(params.shotNumber || "1A");
  const aspectRatio = esc(params.aspectRatio || "2.39:1");
  const focalLength = esc(params.focalLength || "35mm");
  const svg = `<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 ${width} ${height}' width='${width}' height='${height}'>` +
    `<rect width='${width}' height='${height}' fill='#0f172a'/>` +
    `<rect x='40' y='40' width='${width - 80}' height='${height - 80}' fill='none' stroke='#334155' stroke-width='2' stroke-dasharray='10 8'/>` +
    `<line x1='${width / 3}' y1='40' x2='${width / 3}' y2='${height - 40}' stroke='#1e293b' stroke-width='1.5'/>` +
    `<line x1='${(width * 2) / 3}' y1='40' x2='${(width * 2) / 3}' y2='${height - 40}' stroke='#1e293b' stroke-width='1.5'/>` +
    `<line x1='40' y1='${height / 3}' x2='${width - 40}' y2='${height / 3}' stroke='#1e293b' stroke-width='1.5'/>` +
    `<line x1='40' y1='${(height * 2) / 3}' x2='${width - 40}' y2='${(height * 2) / 3}' stroke='#1e293b' stroke-width='1.5'/>` +
    `<rect x='340' y='190' width='520' height='260' rx='10' fill='#1e293b' stroke='#475569' stroke-width='2'/>` +
    `<text x='600' y='150' text-anchor='middle' fill='#60a5fa' font-family='monospace' font-size='22' font-weight='700'>SHOT ${shotNumber} · ${shotSize.toUpperCase()} · ${cameraAngle.toUpperCase()}</text>` +
    `<text x='600' y='305' text-anchor='middle' fill='#f8fafc' font-family='system-ui, sans-serif' font-size='26' font-weight='600'>${sceneHeading}</text>` +
    `<text x='600' y='352' text-anchor='middle' fill='#94a3b8' font-family='monospace' font-size='18'>${aspectRatio} · ${focalLength}</text>` +
    `<text x='600' y='525' text-anchor='middle' fill='#cbd5e1' font-family='system-ui, sans-serif' font-size='19'>${promptText}</text>` +
    `</svg>`;
  return `data:image/svg+xml;utf8,${encodeURIComponent(svg)}`;
}

export function getStoryboards(scriptId) {
  if (!scriptId) return [];
  ensureStoryboardsInitialized(scriptId);
  return db.storyboards.filter(sb => sb.scriptId === scriptId);
}

export function getStoryboardByScene(scriptId, sceneId = 'scene-1') {
  if (!scriptId) return null;
  ensureStoryboardsInitialized(scriptId);
  let sb = db.storyboards.find(s => s.scriptId === scriptId && (s.sceneId === sceneId || String(s.sceneNumber) === String(sceneId).replace('scene-', '')));
  
  if (!sb) {
    // Find matching scene from productionScenes or db.scripts
    const scenes = db.productionScenes.filter(s => s.scriptId === scriptId);
    const sceneNum = Number(String(sceneId).replace('scene-', '')) || 1;
    const scene = scenes.find(s => s.id === sceneId || s.sceneNumber === sceneNum) || {
      id: `scene-${sceneNum}`,
      sceneNumber: sceneNum,
      heading: `SCENE ${sceneNum} - UNTITLED`,
      intExt: 'INT',
      dayNight: 'DAY',
      snippet: 'Scene awaiting visual storyboard planning.'
    };

    const script = db.scripts.find(s => s.id === scriptId);

    sb = {
      id: `sb-${scriptId}-${scene.id}`,
      scriptId,
      sceneId: scene.id,
      sceneNumber: scene.sceneNumber,
      sceneHeading: scene.heading,
      intExt: scene.intExt || 'INT',
      dayNight: scene.dayNight || 'DAY',
      sourceVersion: script?.draft || "Draft 1.0",
      isVersionStale: false,
      aspectRatio: "2.39:1",
      visualStyle: "Storyboard Sketch",
      shots: [],
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString()
    };
    db.storyboards.push(sb);
  } else {
    // Check if source screenplay draft has diverged
    const script = db.scripts.find(s => s.id === scriptId);
    if (script && script.draft && sb.sourceVersion && script.draft !== sb.sourceVersion) {
      sb.isVersionStale = true;
      sb.currentScriptDraft = script.draft;
    } else {
      sb.isVersionStale = false;
    }
  }

  return sb;
}

export function saveStoryboard(scriptId, data) {
  ensureStoryboardsInitialized(scriptId);
  const sceneId = data.sceneId || (data.sceneNumber ? `scene-${data.sceneNumber}` : 'scene-1');
  let sb = db.storyboards.find(s => s.scriptId === scriptId && (s.sceneId === sceneId || s.id === data.id));

  if (sb) {
    Object.assign(sb, data, { updatedAt: new Date().toISOString() });
  } else {
    sb = {
      id: data.id || `sb-${scriptId}-${sceneId}`,
      scriptId,
      sceneId,
      sceneNumber: data.sceneNumber || Number(String(sceneId).replace('scene-', '')) || 1,
      sceneHeading: data.sceneHeading || "SCENE 1",
      sourceVersion: data.sourceVersion || "Draft 1.0",
      isVersionStale: false,
      aspectRatio: data.aspectRatio || "2.39:1",
      visualStyle: data.visualStyle || "Cinematic Concept Art",
      shots: data.shots || [],
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString()
    };
    db.storyboards.push(sb);
  }

  persistStoryboardDb();
  return sb;
}

export function addShot(scriptId, sceneId, shotData) {
  const sb = getStoryboardByScene(scriptId, sceneId);
  const nextOrder = sb.shots.length + 1;
  const shotLetter = String.fromCharCode(65 + ((nextOrder - 1) % 26));
  const shotNumber = shotData.shotNumber || `${sb.sceneNumber}${shotLetter}`;

  const newShot = {
    id: `shot-${Date.now()}-${Math.floor(Math.random() * 1000)}`,
    shotNumber,
    order: nextOrder,
    title: shotData.title || `Shot ${shotNumber}`,
    description: shotData.description || "",
    shotSize: shotData.shotSize || "Medium Shot",
    cameraAngle: shotData.cameraAngle || "Eye Level",
    cameraMovement: shotData.cameraMovement || "Static",
    focalLength: shotData.focalLength || "50mm Prime",
    lightingMood: shotData.lightingMood || (sb.dayNight === 'NIGHT' ? "Low-Key Shadow" : "Natural Daylight"),
    aspectRatio: shotData.aspectRatio || sb.aspectRatio || "2.39:1",
    visualStyle: shotData.visualStyle || sb.visualStyle || "Cinematic Concept Art",
    prompt: shotData.prompt || "",
    negativePrompt: shotData.negativePrompt || "",
    imageUrl: shotData.imageUrl || null,
    sourceUrl: shotData.sourceUrl || shotData.cdnUrl || null,
    cdnUrl: shotData.cdnUrl || shotData.sourceUrl || null,
    imageSource: shotData.imageSource || (shotData.imageUrl ? "imported" : null),
    provider: shotData.provider || null,
    quality: shotData.quality || "standard",
    costEstimate: shotData.costEstimate || null,
    approvalStatus: shotData.approvalStatus || "draft",
    approvalNotes: shotData.approvalNotes || "",
    approvedBy: shotData.approvedBy || null,
    approvedAt: shotData.approvedAt || null,
    directorNotes: shotData.directorNotes || "",
    characters: Array.isArray(shotData.characters) ? shotData.characters : [],
    location: shotData.location || "",
    continuity: {
      characterPosition: shotData.continuity?.characterPosition || "",
      screenDirection: shotData.continuity?.screenDirection || "Left to Right",
      eyeline: shotData.continuity?.eyeline || "Eye Level",
      lightingContinuity: shotData.continuity?.lightingContinuity || "",
      costumeState: shotData.continuity?.costumeState || "",
      propPlacement: shotData.continuity?.propPlacement || ""
    },
    history: [],
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString()
  };

  sb.shots.push(newShot);
  sb.updatedAt = new Date().toISOString();
  persistStoryboardDb();
  return { storyboard: sb, shot: newShot };
}

export function updateShot(scriptId, sceneId, shotId, updates, user = null) {
  const sb = getStoryboardByScene(scriptId, sceneId);
  const shot = sb.shots.find(s => s.id === shotId);
  if (!shot) throw new Error("Shot not found");

  if (!Array.isArray(shot.history)) {
    shot.history = [];
  }

  const updaterName = user?.displayName || user?.name || "Writer";

  // Track revision history if image or prompt changes
  if ((updates.imageUrl && updates.imageUrl !== shot.imageUrl) || (updates.prompt && updates.prompt !== shot.prompt)) {
    shot.history.push({
      previousImageUrl: shot.imageUrl,
      previousSourceUrl: shot.sourceUrl || shot.cdnUrl || null,
      previousPrompt: shot.prompt,
      provider: shot.provider || "scriptora-concept",
      generationType: updates.isVariation ? 'variation' : (updates.generationType || 'take'),
      variationType: updates.variationType || null,
      visualStyle: updates.visualStyle || shot.visualStyle || "Storyboard Sketch",
      quality: shot.quality || "hd",
      approvalStatus: shot.approvalStatus || "draft",
      sourceVersion: sb.sourceVersion || "Draft 1.0",
      timestamp: new Date().toISOString(),
      updatedBy: updaterName
    });
  }

  // Handle continuity updates safely
  if (updates.continuity) {
    updates.continuity = { ...shot.continuity, ...updates.continuity };
  }

  Object.assign(shot, updates, { updatedAt: new Date().toISOString() });
  sb.updatedAt = new Date().toISOString();
  persistStoryboardDb();
  return { storyboard: sb, shot };
}

export function restoreShotVersion(scriptId, sceneId, shotId, historyIndex, user = null) {
  const sb = getStoryboardByScene(scriptId, sceneId);
  const shot = sb.shots.find(s => s.id === shotId);
  if (!shot) throw new Error("Shot not found");
  if (!Array.isArray(shot.history) || !shot.history[historyIndex]) {
    throw new Error("Historical version not found");
  }

  const updaterName = user?.displayName || user?.name || "Writer";
  const hist = shot.history[historyIndex];
  // Retain current image before restoring
  shot.history.push({
    previousImageUrl: shot.imageUrl,
    previousPrompt: shot.prompt,
    provider: shot.provider || "scriptora-concept",
    quality: shot.quality || "hd",
    approvalStatus: shot.approvalStatus || "draft",
    sourceVersion: sb.sourceVersion || "Draft 1.0",
    timestamp: new Date().toISOString(),
    updatedBy: updaterName
  });

  shot.imageUrl = hist.previousImageUrl;
  if (hist.previousPrompt) shot.prompt = hist.previousPrompt;
  if (hist.provider) shot.provider = hist.provider;
  if (hist.approvalStatus) shot.approvalStatus = hist.approvalStatus;
  shot.updatedAt = new Date().toISOString();
  sb.updatedAt = new Date().toISOString();
  persistStoryboardDb();
  return { storyboard: sb, shot };
}

function normalizeRecycleBinEntry(item) {
  if (!item || typeof item !== 'object') return item;
  const resolvedType = item.itemType || item.type || (item.storyboard || Array.isArray(item.shots) ? 'scene' : 'shot');
  const shotObj = item.shot || item.data || null;
  const sceneObj = item.storyboard || item.data || null;
  const resolvedSceneId = item.sceneId || item.originalSceneId || shotObj?.sceneId || sceneObj?.sceneId || 'scene-1';
  const normalizedShot = shotObj ? { ...shotObj } : null;
  if (normalizedShot) {
    delete normalizedShot.isDeleted;
    delete normalizedShot.deletedAt;
  }
  return {
    ...item,
    type: resolvedType,
    itemType: resolvedType,
    sceneId: resolvedSceneId,
    originalSceneId: item.originalSceneId || resolvedSceneId,
    title: item.title || (resolvedType === 'scene'
      ? (sceneObj?.sceneHeading || item.sceneHeading || 'Scene')
      : (normalizedShot?.title || `Shot ${normalizedShot?.shotNumber || ''}`)),
    shotNumber: item.shotNumber || normalizedShot?.shotNumber || '',
    shot: resolvedType === 'shot' ? normalizedShot : item.shot,
    data: resolvedType === 'shot' ? normalizedShot : (sceneObj || item.data)
  };
}

function collectShotAssetRefs(shot) {
  const refs = [];
  if (!shot || typeof shot !== 'object') return refs;
  [shot.imageUrl, shot.storagePath, shot.persistentUrl, shot.sourceUrl].forEach(v => {
    if (typeof v === 'string' && v.trim()) refs.push(v.trim());
  });
  if (Array.isArray(shot.history)) {
    shot.history.forEach(h => {
      [h?.imageUrl, h?.previousImageUrl, h?.storagePath, h?.previousStoragePath].forEach(v => {
        if (typeof v === 'string' && v.trim()) refs.push(v.trim());
      });
    });
  }
  return refs;
}

function annotateStoryboardBinEntry(item) {
  const parent = (db.scripts || []).find(s => s.id === item.scriptId);
  return {
    ...normalizeRecycleBinEntry(item),
    parentScriptId: item.scriptId,
    parentScriptTitle: parent?.title || item.parentScriptTitle || 'Untitled Screenplay',
    parentInRecycleBin: Boolean(parent && (parent.inRecycleBin || parent.deletedAt))
  };
}

function reactivateParentScriptForStoryboard(scriptId) {
  const parent = (db.scripts || []).find(s => s.id === scriptId);
  if (parent && (parent.inRecycleBin || parent.deletedAt)) {
    parent.inRecycleBin = false;
    parent.deletedAt = null;
    parent.deletedBy = null;
    parent.updated = 'Just now';
    parent.updatedAt = new Date().toISOString();
    const hasOtherActiveCurrent = (db.scripts || []).some(s =>
      s.ownerId === parent.ownerId && s.id !== scriptId && !s.inRecycleBin && !s.deletedAt && s.isCurrentDraft
    );
    if (!hasOtherActiveCurrent) {
      parent.isCurrentDraft = true;
    }
    persistScriptState(scriptId);
  }
  return parent || null;
}

function isFilenameReferencedElsewhere(_scriptId, filename) {
  if (!filename) return false;
  for (const sb of (db.storyboards || [])) {
    for (const shot of (sb.shots || [])) {
      if (collectShotAssetRefs(shot).some(ref => ref.includes(filename))) {
        return true;
      }
    }
  }
  for (const binItem of (db.storyboardRecycleBin || [])) {
    const candidateShots = binItem.shot
      ? [binItem.shot]
      : (Array.isArray(binItem.storyboard?.shots) ? binItem.storyboard.shots : (Array.isArray(binItem.shots) ? binItem.shots : []));
    if (candidateShots.some(sh => collectShotAssetRefs(sh).some(ref => ref.includes(filename)))) {
      return true;
    }
  }
  for (const sp of Object.values(db.screenplays || {})) {
    for (const sc of sp?.scenes || []) {
      for (const b of sc?.blocks || []) {
        const ref = b?.url || b?.content || '';
        if (typeof ref === 'string' && ref.includes(filename)) return true;
      }
    }
  }
  return false;
}

function cleanupUnreferencedLocalAssetsForBinItem(scriptId, binItem) {
  const candidateShots = binItem?.shot
    ? [binItem.shot]
    : (Array.isArray(binItem?.storyboard?.shots) ? binItem.storyboard.shots : (Array.isArray(binItem?.shots) ? binItem.shots : []));
  for (const shot of candidateShots) {
    for (const ref of collectShotAssetRefs(shot)) {
      if (!ref.includes('/storyboard/images/')) continue;
      const cleanName = path.basename(ref.split('?')[0]);
      if (!cleanName || !/^[a-zA-Z0-9_.-]+$/.test(cleanName)) continue;
      if (isFilenameReferencedElsewhere(scriptId, cleanName)) continue;
      [
        path.resolve(STORAGE_DIR, cleanName),
        path.resolve(BASE_PROJECT_DIR, 'frontend', 'public', 'assets', 'storyboard', 'generated', cleanName),
        path.resolve(BASE_PROJECT_DIR, 'assets', 'storyboard', 'generated', cleanName)
      ].forEach(targetPath => {
        try {
          if (fs.existsSync(targetPath) && fs.statSync(targetPath).isFile()) {
            fs.unlinkSync(targetPath);
          }
        } catch (_) {}
      });
    }
  }
}

export function deleteShot(scriptId, sceneId, shotId) {
  let sb = getStoryboardByScene(scriptId, sceneId);
  let idx = sb.shots.findIndex(s => s.id === shotId);
  if (idx === -1) {
    const fallbackSb = (db.storyboards || []).find(s => s.scriptId === scriptId && Array.isArray(s.shots) && s.shots.some(sh => sh.id === shotId));
    if (fallbackSb) {
      sb = fallbackSb;
      idx = sb.shots.findIndex(s => s.id === shotId);
    }
  }
  if (idx === -1) throw new Error("Shot not found");

  const removed = sb.shots.splice(idx, 1)[0];
  // Re-number remaining shots order
  sb.shots.forEach((s, i) => {
    s.order = i + 1;
  });
  sb.updatedAt = new Date().toISOString();

  const cleanShot = { ...removed };
  delete cleanShot.isDeleted;
  delete cleanShot.deletedAt;

  // Soft-delete to Recycle Bin preserving full image version history
  if (!Array.isArray(db.storyboardRecycleBin)) {
    db.storyboardRecycleBin = [];
  }
  const uniqueSuffix = `${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
  const recycleItem = normalizeRecycleBinEntry({
    id: `rb-shot-${cleanShot.id}-${uniqueSuffix}`,
    type: 'shot',
    itemType: 'shot',
    scriptId,
    sceneId: sb.sceneId,
    originalSceneId: sb.sceneId,
    sceneNumber: sb.sceneNumber,
    sceneHeading: sb.sceneHeading,
    shotNumber: cleanShot.shotNumber || '',
    title: cleanShot.title || `Shot ${cleanShot.shotNumber || ''}`,
    shot: cleanShot,
    data: cleanShot,
    deletedAt: new Date().toISOString()
  });
  db.storyboardRecycleBin.unshift(recycleItem);
  persistStoryboardDb(scriptId);

  return { success: true, removedId: shotId, storyboard: sb, recycleItem };
}

export function softDeleteScene(scriptId, sceneId) {
  ensureStoryboardsInitialized(scriptId);
  if (!Array.isArray(db.storyboardRecycleBin)) {
    db.storyboardRecycleBin = [];
  }
  const idx = db.storyboards.findIndex(s => s.scriptId === scriptId && (s.sceneId === sceneId || String(s.sceneNumber) === String(sceneId).replace('scene-', '')));
  if (idx === -1) throw new Error("Scene storyboard not found");

  const removedSb = db.storyboards.splice(idx, 1)[0];
  const uniqueSuffix = `${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
  const recycleItem = normalizeRecycleBinEntry({
    id: `rb-scene-${removedSb.sceneId || removedSb.id}-${uniqueSuffix}`,
    type: 'scene',
    itemType: 'scene',
    scriptId,
    sceneId: removedSb.sceneId,
    originalSceneId: removedSb.sceneId,
    sceneNumber: removedSb.sceneNumber,
    sceneHeading: removedSb.sceneHeading,
    title: removedSb.sceneHeading || `Scene ${removedSb.sceneNumber || ''}`,
    storyboard: { ...removedSb },
    data: { ...removedSb },
    deletedAt: new Date().toISOString()
  });
  db.storyboardRecycleBin.unshift(recycleItem);
  persistStoryboardDb(scriptId);

  return { success: true, removedId: sceneId, recycleItem };
}

export function getRecycleBin(scriptId = null) {
  if (!Array.isArray(db.storyboardRecycleBin)) {
    db.storyboardRecycleBin = [];
  }
  if (!scriptId) return [];
  return db.storyboardRecycleBin
    .filter(item => item.scriptId === scriptId)
    .map(annotateStoryboardBinEntry);
}

export function getUserRecycleBin(user, checkAccessFn = null) {
  if (!Array.isArray(db.storyboardRecycleBin)) {
    db.storyboardRecycleBin = [];
  }
  if (!user || !user.id) return [];
  return db.storyboardRecycleBin
    .filter(item => {
      if (typeof checkAccessFn === 'function') {
        return checkAccessFn(user, item.scriptId, 'Viewer').allowed;
      }
      return true;
    })
    .sort((a, b) => new Date(b.deletedAt || 0) - new Date(a.deletedAt || 0))
    .map(annotateStoryboardBinEntry);
}

function restoreNormalizedStoryboardBinItem(scriptId, item) {
  if (item.type === 'shot') {
    const targetSceneId = item.sceneId || item.originalSceneId || 'scene-1';
    const sb = getStoryboardByScene(scriptId, targetSceneId);
    const sourceShot = item.shot || item.data || {};
    const restoredShot = { ...sourceShot };
    delete restoredShot.isDeleted;
    delete restoredShot.deletedAt;
    restoredShot.restoredAt = new Date().toISOString();
    restoredShot.updatedAt = restoredShot.restoredAt;
    if (!restoredShot.id) {
      restoredShot.id = `shot-${Date.now()}-${Math.floor(Math.random() * 1000)}`;
    }
    const existingShotIdx = sb.shots.findIndex(s => s.id === restoredShot.id);
    if (existingShotIdx !== -1) {
      sb.shots[existingShotIdx] = restoredShot;
    } else {
      sb.shots.push(restoredShot);
    }
    sb.shots.forEach((s, i) => {
      s.order = i + 1;
    });
    sb.updatedAt = new Date().toISOString();
    persistStoryboardDb(scriptId);
    return { success: true, type: 'shot', restored: restoredShot, storyboard: sb };
  } else if (item.type === 'scene') {
    ensureStoryboardsInitialized(scriptId);
    const rawSb = item.storyboard || item.data || {};
    const targetSceneId = rawSb.sceneId || item.sceneId || item.originalSceneId || 'scene-1';
    const existingIdx = db.storyboards.findIndex(s => s.scriptId === scriptId && s.sceneId === targetSceneId);
    const rawShots = (Array.isArray(rawSb.shots) ? rawSb.shots : (Array.isArray(item.shots) ? item.shots : []));

    if (existingIdx !== -1) {
      const existingSb = db.storyboards[existingIdx];
      const mergedMap = new Map((existingSb.shots || []).map(s => [s.id, s]));
      for (const s of rawShots) {
        const clean = { ...s };
        delete clean.isDeleted;
        delete clean.deletedAt;
        clean.restoredAt = new Date().toISOString();
        if (!mergedMap.has(clean.id)) mergedMap.set(clean.id, clean);
      }
      existingSb.shots = Array.from(mergedMap.values()).map((s, i) => ({ ...s, order: i + 1 }));
      existingSb.updatedAt = new Date().toISOString();
      persistStoryboardDb(scriptId);
      return { success: true, type: 'scene', restored: existingSb, storyboard: existingSb };
    }

    const restoredSb = {
      ...rawSb,
      scriptId,
      sceneId: targetSceneId,
      shots: rawShots.map((s, i) => {
        const clean = { ...s };
        delete clean.isDeleted;
        delete clean.deletedAt;
        clean.order = i + 1;
        return clean;
      }),
      restoredAt: new Date().toISOString(),
      updatedAt: new Date().toISOString()
    };
    db.storyboards.push(restoredSb);
    persistStoryboardDb(scriptId);
    return { success: true, type: 'scene', restored: restoredSb, storyboard: restoredSb };
  }

  throw new Error("Unknown item type in Recycle Bin");
}

export function restoreRecycleBinItem(scriptId, itemId, { restoreParent = false } = {}) {
  if (!Array.isArray(db.storyboardRecycleBin)) {
    db.storyboardRecycleBin = [];
  }
  const idx = db.storyboardRecycleBin.findIndex(item => item.id === itemId && item.scriptId === scriptId);
  if (idx === -1) throw new Error("Item not found in Recycle Bin");

  const parent = (db.scripts || []).find(s => s.id === scriptId);
  const wasParentDeleted = Boolean(parent && (parent.inRecycleBin || parent.deletedAt));
  if (wasParentDeleted && !restoreParent) {
    const err = new Error(
      `Parent screenplay "${parent.title}" is currently in the Recycle Bin. Restore "${parent.title}" together with this storyboard item?`
    );
    err.status = 409;
    err.code = 'PARENT_SCRIPT_IN_RECYCLE_BIN';
    err.parentScriptId = parent.id;
    err.parentScriptTitle = parent.title;
    throw err;
  }

  if (wasParentDeleted && restoreParent) {
    reactivateParentScriptForStoryboard(scriptId);
  }

  const item = normalizeRecycleBinEntry(db.storyboardRecycleBin.splice(idx, 1)[0]);
  const res = restoreNormalizedStoryboardBinItem(scriptId, item);
  return {
    ...res,
    scriptId,
    parentRestored: Boolean(wasParentDeleted && restoreParent),
    restoredParentTitle: wasParentDeleted && restoreParent ? parent.title : null
  };
}

export function restoreAllStoryboardRecycleBin({ user = null, scriptId = null, restoreParent = false, checkAccessFn = null } = {}) {
  if (!Array.isArray(db.storyboardRecycleBin)) db.storyboardRecycleBin = [];
  const targets = db.storyboardRecycleBin.filter(item => {
    if (scriptId && item.scriptId !== scriptId) return false;
    if (user && typeof checkAccessFn === 'function') {
      return checkAccessFn(user, item.scriptId, 'Editor').allowed;
    }
    return true;
  });

  if (targets.length === 0) {
    return { success: true, restoredCount: 0, restoredParents: [], failures: [] };
  }

  const missingParents = new Map();
  for (const item of targets) {
    const parent = (db.scripts || []).find(s => s.id === item.scriptId);
    if (parent && (parent.inRecycleBin || parent.deletedAt)) {
      missingParents.set(parent.id, { scriptId: parent.id, title: parent.title });
    }
  }
  if (missingParents.size > 0 && !restoreParent) {
    const parentList = [...missingParents.values()];
    const names = parentList.map(p => `"${p.title}"`).join(', ');
    const err = new Error(`Parent screenplay (${names}) is in the Recycle Bin. Restore required parent screenplay(s) together with these storyboard items?`);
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
      const parent = reactivateParentScriptForStoryboard(pInfo.scriptId);
      if (parent) restoredParents.push({ id: parent.id, title: parent.title });
    }
  }

  const targetIds = new Set(targets.map(t => t.id));
  const remaining = [];
  let restoredCount = 0;
  const failures = [];

  for (const rawItem of db.storyboardRecycleBin) {
    if (!targetIds.has(rawItem.id)) {
      remaining.push(rawItem);
      continue;
    }
    try {
      const item = normalizeRecycleBinEntry(rawItem);
      restoreNormalizedStoryboardBinItem(rawItem.scriptId, item);
      restoredCount += 1;
    } catch (err) {
      remaining.push(rawItem);
      failures.push({ itemId: rawItem.id, error: err?.message || 'Failed to restore' });
    }
  }
  db.storyboardRecycleBin = remaining;
  for (const sid of new Set(targets.map(t => t.scriptId))) {
    persistStoryboardDb(sid);
  }
  return { success: true, restoredCount, restoredParents, failures };
}

export function bulkDeleteStoryboardRecycleBinItems(items = [], { user = null, checkAccessFn = null } = {}) {
  if (!Array.isArray(db.storyboardRecycleBin)) db.storyboardRecycleBin = [];
  const normalized = Array.isArray(items) ? items : [];
  const deletedIds = [];
  const deniedIds = [];
  const touchedScripts = new Set();

  for (const pair of normalized) {
    const itemId = typeof pair === 'string' ? pair : pair?.itemId;
    const reqScriptId = typeof pair === 'object' ? pair?.scriptId : null;
    if (!itemId) continue;

    const idx = db.storyboardRecycleBin.findIndex(
      entry => entry.id === itemId && (!reqScriptId || entry.scriptId === reqScriptId)
    );
    if (idx === -1) continue;
    const target = db.storyboardRecycleBin[idx];
    if (user && typeof checkAccessFn === 'function') {
      const access = checkAccessFn(user, target.scriptId, 'Editor');
      if (!access.allowed) {
        deniedIds.push(itemId);
        continue;
      }
    }
    const removed = db.storyboardRecycleBin.splice(idx, 1)[0];
    cleanupUnreferencedLocalAssetsForBinItem(removed.scriptId, removed);
    deletedIds.push(itemId);
    touchedScripts.add(removed.scriptId);
  }

  for (const sid of touchedScripts) {
    persistStoryboardDb(sid);
  }
  return { success: true, deletedCount: deletedIds.length, deletedIds, deniedIds };
}

export function permanentlyDeleteRecycleBinItem(scriptId, itemId) {
  if (!Array.isArray(db.storyboardRecycleBin)) {
    db.storyboardRecycleBin = [];
  }
  const idx = db.storyboardRecycleBin.findIndex(item => item.id === itemId && item.scriptId === scriptId);
  if (idx === -1) throw new Error("Item not found in Recycle Bin");

  const removed = db.storyboardRecycleBin.splice(idx, 1)[0];
  cleanupUnreferencedLocalAssetsForBinItem(scriptId, removed);
  persistStoryboardDb(scriptId);
  return { success: true, removedId: itemId };
}

export function emptyRecycleBin(scriptId, { user = null, checkAccessFn = null } = {}) {
  if (!Array.isArray(db.storyboardRecycleBin)) {
    db.storyboardRecycleBin = [];
  }
  const toRemove = [];
  const keep = [];
  for (const item of db.storyboardRecycleBin) {
    const matchesScript = scriptId ? item.scriptId === scriptId : true;
    const hasPerm = !user || typeof checkAccessFn !== 'function' || checkAccessFn(user, item.scriptId, 'Editor').allowed;
    if (matchesScript && hasPerm) {
      toRemove.push(item);
    } else {
      keep.push(item);
    }
  }
  db.storyboardRecycleBin = keep;
  const purgedCount = toRemove.length;
  const touchedScripts = new Set();
  for (const item of toRemove) {
    cleanupUnreferencedLocalAssetsForBinItem(item.scriptId, item);
    touchedScripts.add(item.scriptId);
  }
  for (const sid of touchedScripts) {
    persistStoryboardDb(sid);
  }
  return { success: true, purgedCount };
}

export function getStoryboardPreferences() {
  if (!db.settings.storyboard) {
    db.settings.storyboard = {
      defaultStyle: "Concept Art",
      defaultAspectRatio: "2.39:1",
      defaultShotSize: "Medium Shot",
      defaultCameraAngle: "Eye Level",
      defaultLens: "50mm Prime",
      defaultLighting: "Auto / Scene-based",
      experienceLevel: "Intermediate"
    };
  }
  return db.settings.storyboard;
}

export function saveStoryboardPreferences(prefs = {}) {
  const current = getStoryboardPreferences();
  db.settings.storyboard = {
    ...current,
    ...prefs
  };
  return db.settings.storyboard;
}

export function resetStoryboardPreferences() {
  db.settings.storyboard = {
    defaultStyle: "Concept Art",
    defaultAspectRatio: "2.39:1",
    defaultShotSize: "Medium",
    defaultCameraAngle: "Eye Level",
    defaultLens: "50mm",
    defaultLighting: "Auto / Scene-based",
    visualStyle: "Concept Art",
    aspectRatio: "2.39:1",
    shotSize: "Medium",
    cameraAngle: "Eye Level",
    lens: "50mm",
    lighting: "Auto / Scene-based",
    experienceLevel: "Intermediate"
  };
  return db.settings.storyboard;
}

export function reorderShots(scriptId, sceneId, shotIds = []) {
  const sb = getStoryboardByScene(scriptId, sceneId);
  const idMap = new Map(sb.shots.map(s => [s.id, s]));
  const reordered = [];

  for (const id of shotIds) {
    if (idMap.has(id)) {
      reordered.push(idMap.get(id));
      idMap.delete(id);
    }
  }

  // Append any unmentioned shots
  for (const remaining of idMap.values()) {
    reordered.push(remaining);
  }

  // Update order index
  reordered.forEach((s, idx) => {
    s.order = idx + 1;
  });

  sb.shots = reordered;
  sb.updatedAt = new Date().toISOString();
  persistStoryboardDb();
  return { storyboard: sb };
}

export function approveShot(scriptId, sceneId, shotId, status = 'approved', notes = '', user = null, role = 'Owner') {
  const sb = getStoryboardByScene(scriptId, sceneId);
  const shot = sb.shots.find(s => s.id === shotId);
  if (!shot) throw new Error("Shot not found");

  const approverName = user?.displayName || user?.name || "Writer";
  shot.approvalStatus = status;
  shot.approvalNotes = notes || shot.approvalNotes || "";
  shot.approvedBy = `${approverName} (${role || 'Editor'})`;
  shot.approvedAt = new Date().toISOString();
  shot.updatedAt = new Date().toISOString();
  sb.updatedAt = new Date().toISOString();
  persistStoryboardDb();

  return { storyboard: sb, shot };
}

export function batchApproveShots(scriptId, sceneId, shotIds = [], status = 'approved', notes = '', user = null, role = 'Owner') {
  const sb = getStoryboardByScene(scriptId, sceneId);
  const affected = [];
  const approverName = user?.displayName || user?.name || "Writer";

  for (const s of sb.shots) {
    if (shotIds.includes(s.id)) {
      s.approvalStatus = status;
      if (notes) s.approvalNotes = notes;
      s.approvedBy = `${approverName} (${role || 'Editor'})`;
      s.approvedAt = new Date().toISOString();
      s.updatedAt = new Date().toISOString();
      affected.push(s.id);
    }
  }

  sb.updatedAt = new Date().toISOString();
  persistStoryboardDb();
  return { storyboard: sb, affectedCount: affected.length };
}

// ---------------------------------------------------------------------------
// ASYNCHRONOUS GENERATION JOBS STORE & MANAGER
// ---------------------------------------------------------------------------

const generationJobs = new Map();

export function createGenerationJob(scriptId, params = {}) {
  const jobId = `job_${Date.now()}_${Math.random().toString(36).substring(2, 9)}`;
  const job = {
    id: jobId,
    scriptId,
    sceneId: params.sceneId || null,
    shotId: params.shotId || null,
    shotNumber: params.shotNumber || '1A',
    status: 'queued', // 'queued' | 'processing' | 'completed' | 'failed'
    progress: 10,
    statusMessage: 'Generation job queued...',
    params,
    result: null,
    error: null,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString()
  };
  generationJobs.set(jobId, job);

  // Auto clean-up jobs older than 30 minutes
  const thirtyMinsAgo = Date.now() - 30 * 60 * 1000;
  for (const [id, j] of generationJobs.entries()) {
    if (new Date(j.createdAt).getTime() < thirtyMinsAgo) {
      generationJobs.delete(id);
    }
  }

  // Trigger async execution
  processGenerationJob(jobId).catch(err => {
    console.error(`[Storyboard Job ${jobId}] Execution error:`, err);
  });

  return { jobId, status: 'queued', estimatedSeconds: 9 };
}

async function processGenerationJob(jobId) {
  const job = generationJobs.get(jobId);
  if (!job) return;

  job.status = 'processing';
  job.progress = 30;
  job.statusMessage = 'Connecting to FLUX.1 generation engine...';
  job.updatedAt = new Date().toISOString();

  try {
    const result = await generateShotImage(job.params);
    job.status = 'completed';
    job.progress = 100;
    job.statusMessage = 'Storyboard frame generated successfully';
    job.result = result;
    job.updatedAt = new Date().toISOString();
  } catch (err) {
    job.status = 'failed';
    job.progress = 100;
    job.error = err.message || 'Generation failed';
    job.statusMessage = `Failed: ${job.error}`;
    job.updatedAt = new Date().toISOString();
  }
}

export function getGenerationJob(jobId) {
  return generationJobs.get(jobId) || null;
}

// ---------------------------------------------------------------------------
// AI PROVIDERS, GENERATION & ADAPTER ENGINE
// ---------------------------------------------------------------------------

export function getAiProviders() {
  const hasOpenAiKey = Boolean(process.env.OPENAI_API_KEY && process.env.OPENAI_API_KEY.trim() !== "");
  const hasGeminiKey = Boolean((process.env.GEMINI_API_KEY || process.env.GOOGLE_AI_API_KEY) && (process.env.GEMINI_API_KEY || process.env.GOOGLE_AI_API_KEY).trim() !== "");
  const hasStabilityKey = Boolean(process.env.STABILITY_API_KEY && process.env.STABILITY_API_KEY.trim() !== "");
  const hasNvidiaKey = Boolean(process.env.NVIDIA_API_KEY && process.env.NVIDIA_API_KEY.trim() !== "");

  return [
    {
      id: "pollinations-flux",
      name: "Pollinations AI (FLUX.1)",
      model: "flux",
      isConfigured: true,
      pricingType: "free",
      costPerImage: 0.0,
      costLabel: "Free (No Key Required)",
      requiresApiKey: false,
      aspectRatios: ["16:9", "2.39:1", "1:1", "4:3", "9:16"],
      styles: [
        "Cinematic Concept Art",
        "Photorealistic / Live Action",
        "Storyboard Ink",
        "Pencil Sketch",
        "3D Animation",
        "Anime / Illustration",
        "Storyboard Sketch",
        "Graphic Novel",
        "Noir / High Contrast B&W",
        "Watercolor",
        "Vintage Film",
        "Cyberpunk / Neon"
      ],
      description: "High-fidelity photorealistic and cinematic storyboard frame generation via Black Forest Labs FLUX.1 engine."
    },
    {
      id: "scriptora-concept",
      name: "SCRIPTORA Concept Engine",
      model: "v2.4 High-Res Vector & Composition",
      isConfigured: true,
      pricingType: "free",
      costPerImage: 0.0,
      costLabel: "Free (Built-in)",
      requiresApiKey: false,
      aspectRatios: ["2.39:1", "16:9", "4:3", "9:16"],
      styles: [
        "Cinematic Concept Art",
        "Storyboard Ink",
        "Pencil Sketch",
        "Photorealistic / Live Action",
        "3D Animation",
        "Anime / Illustration"
      ],
      description: "Fast, cinematic vector canvas with camera crosshairs, aspect ratio letterboxing, stylized character silhouettes, and directional lighting."
    },
    {
      id: "nvidia-nim",
      name: "NVIDIA NIM (FLUX.1-dev)",
      model: "black-forest-labs/flux.1-dev",
      isConfigured: hasNvidiaKey,
      pricingType: "free",
      costPerImage: 0.0,
      costLabel: "Free Tier (NVIDIA Developer)",
      requiresApiKey: true,
      envVarName: "NVIDIA_API_KEY",
      aspectRatios: ["16:9", "2.39:1", "1:1", "4:3", "9:16"],
      styles: [
        "Cinematic Concept Art",
        "Photorealistic / Live Action",
        "Storyboard Ink",
        "Pencil Sketch",
        "3D Animation",
        "Anime / Illustration",
        "Storyboard Sketch",
        "Graphic Novel",
        "Noir / High Contrast B&W",
        "Watercolor",
        "Vintage Film",
        "Cyberpunk / Neon"
      ],
      description: "High-fidelity cinematic visual storyboard frame synthesis via official NVIDIA NIM Cloud Functions (FLUX.1-dev)."
    },
    {
      id: "openai-dalle3",
      name: "OpenAI DALL-E 3",
      model: "dall-e-3",
      isConfigured: hasOpenAiKey,
      pricingType: "paid",
      costPerImage: 0.040,
      costLabel: "$0.040 (Standard) / $0.080 (HD)",
      requiresApiKey: true,
      envVarName: "OPENAI_API_KEY",
      aspectRatios: ["16:9", "2.39:1", "1:1", "9:16"],
      styles: ["Photorealistic / Live Action", "Cinematic Concept Art", "Pencil Sketch", "3D Animation"],
      description: "High-fidelity photorealistic rendering and complex composition synthesis via OpenAI API."
    },
    {
      id: "gemini-imagen3",
      name: "Google Imagen 3",
      model: "imagen-3.0-generate-002",
      isConfigured: hasGeminiKey,
      pricingType: "paid",
      costPerImage: 0.030,
      costLabel: "$0.030 per image",
      requiresApiKey: true,
      envVarName: "GEMINI_API_KEY",
      aspectRatios: ["16:9", "4:3", "1:1", "9:16"],
      styles: ["Cinematic Concept Art", "Photorealistic / Live Action", "Storyboard Ink"],
      description: "Photorealistic film still generation using Google Vertex/Gemini Imagen 3."
    },
    {
      id: "stability-sdxl",
      name: "Stability AI SDXL",
      model: "stable-diffusion-xl-1024-v1-0",
      isConfigured: hasStabilityKey,
      pricingType: "paid",
      costPerImage: 0.018,
      costLabel: "$0.018 per image",
      requiresApiKey: true,
      envVarName: "STABILITY_API_KEY",
      aspectRatios: ["16:9", "2.39:1", "4:3", "9:16"],
      styles: ["Storyboard Ink", "Pencil Sketch", "Cinematic Concept Art", "Anime / Illustration"],
      description: "Versatile storyboard and concept illustration synthesis via Stability AI."
    }
  ];
}

export async function generateShotImage(params = {}) {
  const {
    provider = "pollinations-flux",
    prompt = "",
    shotSize = "Medium Shot",
    cameraAngle = "Eye Level",
    focalLength = "50mm Prime",
    lightingMood = "Natural Daylight",
    aspectRatio = "2.39:1",
    visualStyle = "Cinematic Concept Art",
    sceneHeading = "SCENE 1",
    shotNumber = "1A"
  } = params;

  const providers = getAiProviders();
  const selectedProvider = providers.find(p => p.id === provider) || providers[0];

  // If a paid external provider is selected without server credentials, return clear, honest error
  if (selectedProvider.requiresApiKey && !selectedProvider.isConfigured) {
    throw new Error(
      `Provider '${selectedProvider.name}' is not configured: ${selectedProvider.envVarName} is missing in the backend server environment. ` +
      `Please configure your API key in backend/.env or choose Pollinations AI (Free / FLUX.1) or SCRIPTORA Concept Engine.`
    );
  }

  // 1. Real AI Image Generation via Pollinations (Black Forest Labs FLUX.1 Engine)
  if (provider === "pollinations-flux" || provider === "pollinations" || (!provider && !selectedProvider.requiresApiKey)) {
    const preferences = getStoryboardPreferences();
    const built = buildStoryboardGenerationPrompt(params, preferences);
    const {
      pollinationsUrl: url,
      width,
      height,
      seed,
      model,
      fullPrompt,
      cleanUserPrompt,
      effectiveSettings
    } = built;

    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 35000);

    try {
      const resp = await fetch(url, {
        method: "GET",
        headers: {
          "Accept": "image/*, application/json",
          "User-Agent": "SCRIPTORA-Storyboard/1.0"
        },
        signal: controller.signal
      });

      clearTimeout(timeoutId);

      if (!resp.ok) {
        const text = await resp.text().catch(() => "");
        let errJson = null;
        try { errJson = JSON.parse(text); } catch (_) {}
        const errorMsg = errJson?.error?.message || errJson?.message || text || `HTTP ${resp.status} ${resp.statusText}`;
        if (resp.status === 402 || resp.status === 429 || errorMsg.includes("limit") || errorMsg.includes("45 seconds")) {
          throw new Error("Pollinations free tier rate limit reached (1 image per 45s). Please wait a moment and click Retry.");
        }
        throw new Error(`Pollinations AI error (${resp.status}): ${errorMsg}`);
      }

      const contentType = resp.headers.get("content-type") || "";
      if (contentType.includes("application/json")) {
        const json = await resp.json().catch(() => ({}));
        throw new Error(json.error?.message || json.message || "Pollinations returned non-image response");
      }

      const arrayBuf = await resp.arrayBuffer();
      const buf = Buffer.from(arrayBuf);
      if (buf.length < 5000) {
        throw new Error("Received invalid or corrupted image data from Pollinations AI.");
      }

      // Verify JPEG or PNG magic bytes
      const isPng = buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4E && buf[3] === 0x47;
      const mime = isPng ? "image/png" : "image/jpeg";
      const ext = isPng ? "png" : "jpg";

      // Save to server-side persistent storage on disk
      const persistentUrl = saveImageToPersistentStorage(buf, ext);
      const filename = path.basename(persistentUrl);
      if (params.scriptId) {
        recordGeneratedAsset(params.scriptId, filename);
      }
      const base64Data = buf.toString("base64");
      const dataUri = `data:${mime};base64,${base64Data}`;

      const supabaseResult = params.scriptId ? await uploadToSupabaseStorage(buf, filename, params.scriptId) : null;
      const storagePath = supabaseResult?.storagePath || null;
      const signedUrl = supabaseResult?.signedUrl || null;

      return {
        imageUrl: signedUrl || persistentUrl,
        persistentUrl,
        cloudStorageUrl: signedUrl || null,
        storagePath,
        signedUrl,
        filename,
        sourceUrl: url,
        cdnUrl: url,
        dataUri,
        provider: "pollinations-flux",
        model: model || "flux",
        quality: effectiveSettings.quality || params.quality || "Standard Draft",
        costEstimate: "Free (Pollinations AI)",
        prompt: cleanUserPrompt,
        fullPrompt,
        visualStyle: effectiveSettings.visualStyle,
        aspectRatio: effectiveSettings.aspectRatio,
        shotSize: effectiveSettings.shotSize,
        cameraAngle: effectiveSettings.cameraAngle,
        lens: effectiveSettings.lens,
        focalLength: effectiveSettings.lens,
        lighting: effectiveSettings.lighting,
        lightingMood: effectiveSettings.lighting,
        shotType: effectiveSettings.shotType,
        cameraMovement: effectiveSettings.cameraMovement,
        screenDirection: effectiveSettings.screenDirection,
        shotTitle: effectiveSettings.shotTitle,
        directorNotes: effectiveSettings.directorNotes,
        effectiveSettings,
        seed,
        width,
        height,
        timestamp: new Date().toISOString()
      };
    } catch (err) {
      clearTimeout(timeoutId);
      if (err.name === 'AbortError') {
        throw new Error("Pollinations AI generation timed out (35s). Please click Retry.");
      }
      throw err;
    }
  }

  // If NVIDIA NIM is requested
  if (provider === "nvidia-nim") {
    if (!process.env.NVIDIA_API_KEY) {
      throw new Error("NVIDIA API key not configured in backend/.env. Please use Pollinations AI (FLUX.1).");
    }

    const apiKey = process.env.NVIDIA_API_KEY.trim();
    const endpoint = "https://ai.api.nvidia.com/v1/genai/black-forest-labs/flux.1-dev";

    let width = 1024;
    let height = 1024;
    if (aspectRatio === "16:9" || aspectRatio === "2.39:1") {
      width = 1344;
      height = 768;
    } else if (aspectRatio === "9:16") {
      width = 768;
      height = 1344;
    } else if (aspectRatio === "4:3") {
      width = 1024;
      height = 768;
    }

    const fullPrompt = `${visualStyle} cinematic storyboard film still frame for ${sceneHeading}: ${prompt}. Camera: ${shotSize}, ${cameraAngle}, ${focalLength}. Lighting: ${lightingMood}. High detail production storyboard illustration.`;

    // Fast 20-second timeout to prevent 65-second user freeze
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 20000);

    try {
      const resp = await fetch(endpoint, {
        method: "POST",
        headers: {
          "Authorization": `Bearer ${apiKey}`,
          "Content-Type": "application/json",
          "Accept": "application/json"
        },
        body: JSON.stringify({
          prompt: fullPrompt,
          mode: "base",
          cfg_scale: 5,
          width,
          height,
          steps: 20,
          seed: params.seed || Math.floor(Math.random() * 1000000)
        }),
        signal: controller.signal
      });

      clearTimeout(timeoutId);

      // Async handling: HTTP 202 Accepted
      if (resp.status === 202) {
        const reqId = resp.headers.get("nvcf-reqid") || (await resp.json().catch(() => ({}))).id;
        if (reqId) {
          const pollUrl = `https://api.nvcf.nvidia.com/v2/nvcf/pexec/status/${reqId}`;
          const startTime = Date.now();
          while (Date.now() - startTime < 15000) {
            await new Promise(r => setTimeout(r, 2000));
            try {
              const pollController = new AbortController();
              const pollTimer = setTimeout(() => pollController.abort(), 6000);
              const pollRes = await fetch(pollUrl, {
                headers: {
                  "Authorization": `Bearer ${apiKey}`,
                  "Accept": "application/json"
                },
                signal: pollController.signal
              }).finally(() => clearTimeout(pollTimer));
              if (pollRes.status === 200) {
                const pollData = await pollRes.json();
                const b64 = pollData.artifacts?.[0]?.base64 || pollData.b64_json;
                if (b64) {
                  return {
                    imageUrl: `data:image/jpeg;base64,${b64}`,
                    provider: "nvidia-nim",
                    model: "black-forest-labs/flux.1-dev",
                    shotType: i === 0 ? "Establishing Shot" : (i === 1 ? "Dialogue Shot" : (i === 2 ? "Reaction Shot" : "Insert / Detail Shot")),
      quality: params.quality || "Standard Draft",
                    costEstimate: "Free (NVIDIA Developer Tier)",
                    prompt
                  };
                }
              } else if (pollRes.status !== 202) {
                break;
              }
            } catch (_) {
              break;
            }
          }
        }
      }

      if (resp.ok) {
        const json = await resp.json().catch(() => ({}));
        const b64 = json.artifacts?.[0]?.base64 || json.b64_json || json.data?.[0]?.b64_json;
        if (b64) {
          return {
            imageUrl: `data:image/jpeg;base64,${b64}`,
            provider: "nvidia-nim",
            model: "black-forest-labs/flux.1-dev",
            shotType: i === 0 ? "Establishing Shot" : (i === 1 ? "Dialogue Shot" : (i === 2 ? "Reaction Shot" : "Insert / Detail Shot")),
      quality: params.quality || "Standard Draft",
            costEstimate: "Free (NVIDIA Developer Tier)",
            prompt
          };
        } else if (json.data?.[0]?.url) {
          return {
            imageUrl: json.data[0].url,
            provider: "nvidia-nim",
            model: "black-forest-labs/flux.1-dev",
            shotType: i === 0 ? "Establishing Shot" : (i === 1 ? "Dialogue Shot" : (i === 2 ? "Reaction Shot" : "Insert / Detail Shot")),
      quality: params.quality || "Standard Draft",
            costEstimate: "Free (NVIDIA Developer Tier)",
            prompt
          };
        }
      }

      // If NVIDIA returned an error status or missing image data:
      throw new Error(
        (resp.status === 402 || resp.status === 403)
          ? "NVIDIA cloud developer credits paused or restricted. Please choose Pollinations AI (FLUX.1)."
          : `NVIDIA NIM cloud service returned HTTP ${resp.status}. Please use Pollinations AI (FLUX.1).`
      );
    } catch (err) {
      clearTimeout(timeoutId);
      if (err.name === 'AbortError') {
        throw new Error("NVIDIA NIM cloud queue latency exceeded 20s. Please switch to Pollinations AI (FLUX.1).");
      }
      throw err;
    }
  }

  // If OpenAI API key is genuinely configured, call OpenAI DALL-E 3
  if (provider === "openai-dalle3" && process.env.OPENAI_API_KEY) {
    try {
      const resp = await fetch("https://api.openai.com/v1/images/generations", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Authorization": `Bearer ${process.env.OPENAI_API_KEY}`
        },
        body: JSON.stringify({
          model: "dall-e-3",
          prompt: `${visualStyle} film still storyboard for ${sceneHeading}: ${prompt}. Camera: ${shotSize}, ${cameraAngle}, ${focalLength}. Lighting: ${lightingMood}. Cinematic aspect ratio ${aspectRatio}.`,
          n: 1,
          size: aspectRatio === "9:16" ? "1024x1792" : "1792x1024",
          quality: params.quality === "hd" ? "hd" : "standard"
        })
      });
      const json = await resp.json();
      if (json.data && json.data[0]?.url) {
        return {
          imageUrl: json.data[0].url,
          provider: "openai-dalle3",
          shotType: i === 0 ? "Establishing Shot" : (i === 1 ? "Dialogue Shot" : (i === 2 ? "Reaction Shot" : "Insert / Detail Shot")),
      quality: params.quality || "Standard Draft",
          costEstimate: params.quality === "hd" ? "$0.080" : "$0.040",
          prompt
        };
      } else {
        throw new Error(json.error?.message || "Failed to generate image with OpenAI");
      }
    } catch (err) {
      throw new Error(`OpenAI DALL-E 3 generation failed: ${err.message}`);
    }
  }

  // If Google Imagen 3 is configured
  if (provider === "gemini-imagen3" && (process.env.GEMINI_API_KEY || process.env.GOOGLE_AI_API_KEY)) {
    const key = process.env.GEMINI_API_KEY || process.env.GOOGLE_AI_API_KEY;
    try {
      const resp = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/imagen-3.0-generate-002:predict?key=${key}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          instances: [{
            prompt: `${visualStyle} cinematic storyboard frame for ${sceneHeading}: ${prompt}. Lens: ${focalLength}, framing: ${shotSize}, camera: ${cameraAngle}, lighting: ${lightingMood}. Aspect ratio ${aspectRatio}.`
          }],
          parameters: {
            sampleCount: 1,
            aspectRatio: aspectRatio === "9:16" ? "9:16" : (aspectRatio === "4:3" ? "4:3" : "16:9")
          }
        })
      });
      const json = await resp.json();
      if (json.predictions?.[0]?.bytesBase64Encoded) {
        return {
          imageUrl: `data:image/png;base64,${json.predictions[0].bytesBase64Encoded}`,
          provider: "gemini-imagen3",
          shotType: i === 0 ? "Establishing Shot" : (i === 1 ? "Dialogue Shot" : (i === 2 ? "Reaction Shot" : "Insert / Detail Shot")),
      quality: params.quality || "Standard Draft",
          costEstimate: "$0.030",
          prompt
        };
      } else {
        throw new Error(json.error?.message || "Failed to generate image with Google Imagen 3");
      }
    } catch (err) {
      throw new Error(`Google Imagen 3 generation failed: ${err.message}`);
    }
  }

  // If Stability AI SDXL is configured
  if (provider === "stability-sdxl" && process.env.STABILITY_API_KEY) {
    try {
      const resp = await fetch("https://api.stability.ai/v1/generation/stable-diffusion-xl-1024-v1-0/text-to-image", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Accept": "application/json",
          "Authorization": `Bearer ${process.env.STABILITY_API_KEY}`
        },
        body: JSON.stringify({
          text_prompts: [
            { text: `${visualStyle} storyboard, ${sceneHeading}: ${prompt}. ${shotSize}, ${cameraAngle}, ${focalLength}, ${lightingMood}`, weight: 1.0 }
          ],
          cfg_scale: 7,
          height: aspectRatio === "9:16" ? 1344 : (aspectRatio === "4:3" ? 896 : 768),
          width: aspectRatio === "9:16" ? 768 : (aspectRatio === "4:3" ? 1152 : 1344),
          samples: 1
        })
      });
      const json = await resp.json();
      if (json.artifacts?.[0]?.base64) {
        return {
          imageUrl: `data:image/png;base64,${json.artifacts[0].base64}`,
          provider: "stability-sdxl",
          shotType: i === 0 ? "Establishing Shot" : (i === 1 ? "Dialogue Shot" : (i === 2 ? "Reaction Shot" : "Insert / Detail Shot")),
      quality: params.quality || "Standard Draft",
          costEstimate: "$0.018",
          prompt
        };
      } else {
        throw new Error(json.message || "Failed to generate image with Stability AI");
      }
    } catch (err) {
      throw new Error(`Stability AI generation failed: ${err.message}`);
    }
  }

  // Built-in SCRIPTORA Concept Engine (Photorealistic Hand-Drawn Graphite Storyboard Sketch)
  return renderConceptEngineSketch(params);
}

export function renderConceptEngineSketch(params = {}) {
  const {
    prompt = ""
  } = params;
  const generatedImage = buildProceduralConceptSvg(params);

  return {
    imageUrl: generatedImage,
    provider: "scriptora-concept",
    quality: "hd",
    costEstimate: "Free (Built-in)",
    prompt
  };
}

export async function generateSceneSequence(scriptId, sceneId, params = {}) {
  const sb = getStoryboardByScene(scriptId, sceneId);
  const scenes = db.productionScenes.filter(s => s.scriptId === scriptId);
  const sceneNum = Number(String(sceneId).replace('scene-', '')) || sb?.sceneNumber || 1;
  const scene = scenes.find(s => s.id === sceneId || s.sceneNumber === sceneNum) || {
    heading: sb?.sceneHeading || `SCENE ${sceneNum}`,
    intExt: sb?.intExt || "INT",
    dayNight: sb?.dayNight || "DAY",
    snippet: "Cinematic sequence progression.",
    cast: []
  };

  const style = params.visualStyle || sb.visualStyle || "Cinematic Concept Art";
  const ratio = params.aspectRatio || sb.aspectRatio || "2.39:1";
  const provider = params.provider || "scriptora-concept";

  const userPrompt = params.prompt || params.userPrompt || '';
  const visualFocus = userPrompt || (scene.heading ? `Scene at ${scene.heading}` : 'Cinematic sequence');

  // Synthesize a coherent 4-shot progression grounded in the actual scene action beats
  const beats = [
    {
      shotNumber: `${sceneNum}A`,
      title: "Establishing Spatial Geometry",
      description: `Wide environmental establishing view: ${visualFocus}. Establishes spatial depth, environmental lighting (${scene.dayNight.toLowerCase()}), and visual geography.`,
      shotSize: "Wide Shot",
      cameraAngle: "High Angle",
      cameraMovement: "Crane / Jib",
      focalLength: "24mm Wide",
      lightingMood: scene.dayNight === 'NIGHT' ? "Low-Key Shadow" : "High Contrast Daylight",
      prompt: `Cinematic wide establishing shot of ${visualFocus}. Atmospheric perspective, 24mm anamorphic lens, high production value.`
    },
    {
      shotNumber: `${sceneNum}B`,
      title: "Character Blocking & Entry",
      description: `Medium shot capturing key action and subjects: ${visualFocus}.`,
      shotSize: "Medium Two-Shot",
      cameraAngle: "Eye Level",
      cameraMovement: "Tracking Dolly",
      focalLength: "50mm Prime",
      lightingMood: "Practical Rim Lighting",
      prompt: `Cinematic medium shot of ${visualFocus}. 50mm lens, shallow depth of field, focused subject blocking.`
    },
    {
      shotNumber: `${sceneNum}C`,
      title: "Critical Dramatic Focal Beat",
      description: `Dramatic close-up reaction highlighting emotional stakes and character resolve: ${visualFocus}.`,
      shotSize: "Close-Up",
      cameraAngle: "Dutch Angle",
      cameraMovement: "Static",
      focalLength: "85mm Portrait",
      lightingMood: scene.dayNight === 'NIGHT' ? "Cyan Strobe" : "Warm Eye Catchlight",
      prompt: `Dramatic close-up on ${visualFocus}. Intense facial expression, rim lighting, 85mm portrait bokeh.`
    },
    {
      shotNumber: `${sceneNum}D`,
      title: "Prop & Action Detail Insert",
      description: `Tight macro insert focusing on critical tactile detail or action element: ${visualFocus}.`,
      shotSize: "Extreme Close-Up",
      cameraAngle: "Low Angle",
      cameraMovement: "Static",
      focalLength: "35mm Macro",
      lightingMood: "Chiaroscuro Beam",
      prompt: `Extreme close-up macro insert shot: key physical detail of ${visualFocus}. Scratched metal textures, focused cinematic lighting.`
    }
  ];

  const requestedCount = Math.max(1, Math.min(4, Number(params.shotCount || params.count || 4)));
  const beatsToGenerate = beats.slice(0, requestedCount);

  const proposedShots = [];
  for (let i = 0; i < beatsToGenerate.length; i++) {
    const b = beatsToGenerate[i];
    let imgData = null;
    try {
      const generated = await generateShotImage({
        scriptId,
        provider,
        prompt: b.prompt,
        title: b.title,
        shotTitle: b.title,
        shotType: i === 0 ? "Establishing Shot" : (i === 1 ? "Dialogue Shot" : (i === 2 ? "Reaction Shot" : "Insert / Detail Shot")),
        shotSize: b.shotSize,
        cameraAngle: b.cameraAngle,
        cameraMovement: b.cameraMovement,
        focalLength: b.focalLength,
        lens: b.focalLength,
        lightingMood: b.lightingMood,
        lighting: b.lightingMood,
        aspectRatio: ratio,
        visualStyle: style,
        sceneHeading: scene.heading,
        shotNumber: b.shotNumber,
        quality: params.quality || "Standard Draft"
      });
      imgData = generated.imageUrl;
    } catch (_) {
      // If external provider fails or is unconfigured, create fallback concept image so user is not blocked
      imgData = generateProceduralConceptFrame({
        prompt: b.prompt,
        shotSize: b.shotSize,
        cameraAngle: b.cameraAngle,
        cameraMovement: b.cameraMovement,
        focalLength: b.focalLength,
        lightingMood: b.lightingMood,
        aspectRatio: ratio,
        visualStyle: style,
        sceneHeading: scene.heading,
        shotNumber: b.shotNumber,
        description: b.description,
        cast: scene.cast,
        characters: scene.cast
      });
    }

    proposedShots.push({
      id: `prop-shot-${Date.now()}-${i}`,
      shotNumber: b.shotNumber,
      order: i + 1,
      title: b.title,
      description: b.description,
      shotSize: b.shotSize,
      cameraAngle: b.cameraAngle,
      cameraMovement: b.cameraMovement,
      focalLength: b.focalLength,
      lightingMood: b.lightingMood,
      aspectRatio: ratio,
      visualStyle: style,
      prompt: b.prompt,
      imageUrl: imgData,
      imageSource: "ai",
      provider,
      shotType: i === 0 ? "Establishing Shot" : (i === 1 ? "Dialogue Shot" : (i === 2 ? "Reaction Shot" : "Insert / Detail Shot")),
      quality: params.quality || "Standard Draft",
      costEstimate: provider === "scriptora-concept" ? "Free (Built-in)" : "$0.040",
      approvalStatus: "proposed",
      approvalNotes: "AI proposed sequence beat. Review and approve to confirm.",
      approvedBy: null,
      approvedAt: null,
      directorNotes: `Maintain consistent eyeline and color grading palette across ${b.shotNumber}.`,
      characters: scene.cast || [],
      location: scene.heading,
      continuity: {
        characterPosition: i % 2 === 0 ? "Screen Left" : "Screen Right",
        screenDirection: "Left to Right",
        eyeline: i % 2 === 0 ? "Looking Screen Right" : "Looking Screen Left",
        lightingContinuity: scene.dayNight === 'NIGHT' ? "Low key, cyan rim" : "Direct desert sun",
        costumeState: "Production baseline",
        propPlacement: "Standard tactical staging"
      },
      history: []
    });
  }

  return {
    sceneHeading: scene.heading,
    sceneNumber: sceneNum,
    proposedShots
  };
}

// Procedural SVG Canvas Generator for SCRIPTORA Concept Engine
function generateProceduralConceptFrame(opts = {}) {
  const {
    shotSize = "Medium Shot",
    cameraAngle = "Eye Level",
    cameraMovement = "Static",
    focalLength = "50mm Prime",
    lightingMood = "Daylight",
    aspectRatio = "2.39:1",
    visualStyle = "Storyboard Sketch",
    sceneHeading = "SCENE 1",
    shotNumber = "1A",
    prompt = "",
    description = "",
    cast = [],
    characters = [],
    screenDirection = "Left to Right"
  } = opts;

  let width = 1200;
  let height = 502; // 2.39:1 default
  if (aspectRatio === "16:9") height = 675;
  if (aspectRatio === "4:3") height = 900;
  if (aspectRatio === "9:16") { width = 675; height = 1200; }

  const vStyle = (visualStyle || "").toLowerCase();
  const isComic = vStyle.includes("comic") || vStyle.includes("graphic novel");
  const isAnime = vStyle.includes("anime") || vStyle.includes("manga");
  const isWatercolor = vStyle.includes("water");
  const isNoir = vStyle.includes("noir");
  const isStick = vStyle.includes("stick");
  const isVector = vStyle.includes("vector") || vStyle.includes("flat");
  const isAnimation3D = vStyle.includes("3d") || vStyle.includes("animation");
  const isPhoto = vStyle.includes("photo") || vStyle.includes("commercial");
  const isCinematic = vStyle.includes("cinematic") || vStyle.includes("realism");
  const isSketch = vStyle.includes("sketch") || vStyle.includes("ink") || vStyle.includes("pencil") || vStyle.includes("storyboard") || vStyle.includes("charcoal");
  const isConcept = vStyle.includes("concept") || (!isSketch && !isCinematic && !isPhoto && !isComic && !isAnime && !isWatercolor && !isNoir && !isStick && !isVector && !isAnimation3D);

  const fullText = `${sceneHeading} ${prompt} ${description}`.toLowerCase();
  const isNight = fullText.includes("night") || fullText.includes("dusk") || (lightingMood || "").toLowerCase().includes("night");
  const isDutch = (cameraAngle || "").toLowerCase().includes("dutch");
  const isLow = (cameraAngle || "").toLowerCase().includes("low");
  const isHigh = (cameraAngle || "").toLowerCase().includes("high");
  const isBird = (cameraAngle || "").toLowerCase().includes("bird");

  // Environmental context detection
  const isOutpost = fullText.includes("outpost") || fullText.includes("gate") || fullText.includes("desert") || fullText.includes("mojave") || fullText.includes("checkpoint") || fullText.includes("road") || fullText.includes("ext");
  const isInterior = fullText.includes("shed") || fullText.includes("customs") || fullText.includes("interior") || fullText.includes("int") || fullText.includes("room") || fullText.includes("office");
  const isReactor = fullText.includes("reactor") || fullText.includes("nuclear") || fullText.includes("core") || fullText.includes("power") || fullText.includes("lab");

  // Shot size detection
  const sizeLower = (shotSize || "").toLowerCase();
  const isExtremeClose = sizeLower.includes("extreme close") || sizeLower.includes("macro") || sizeLower.includes("insert");
  const isClose = !isExtremeClose && (sizeLower.includes("close-up") || sizeLower.includes("close up"));
  const isTwoShot = !isClose && !isExtremeClose && (sizeLower.includes("two-shot") || sizeLower.includes("two shot") || ((cast && cast.length >= 2) || (characters && characters.length >= 2)));

  // Palette configuration based on style
  let paperBg = "#fafaf9"; // Off-white clean storyboard artist paper
  let inkColor = "#18181b"; // Deep black ink
  let inkMuted = "#52525b"; // Midtone graphite
  let pencilHatch = "#a1a1aa"; // Soft pencil hatching
  let accentColor = "#0284c7"; // SCRIPTORA blue for camera director markings
  let panelBg = "#ffffff";

  if (isComic) {
    paperBg = "#fef08a";
    panelBg = "#f8fafc";
    inkColor = "#000000";
    inkMuted = "#2563eb";
    pencilHatch = "#dc2626";
    accentColor = "#e11d48";
  } else if (isAnime) {
    paperBg = "#090d16";
    panelBg = "#030712";
    inkColor = "#38bdf8";
    inkMuted = "#818cf8";
    pencilHatch = "#c084fc";
    accentColor = "#06b6d4";
  } else if (isWatercolor) {
    paperBg = "#fdfbf7";
    panelBg = "#fefce8";
    inkColor = "#1e293b";
    inkMuted = "#0284c7";
    pencilHatch = "#fb7185";
    accentColor = "#38bdf8";
  } else if (isNoir) {
    paperBg = "#09090b";
    panelBg = "#000000";
    inkColor = "#ffffff";
    inkMuted = "#71717a";
    pencilHatch = "#a1a1aa";
    accentColor = "#ffffff";
  } else if (isStick) {
    paperBg = "#ffffff";
    panelBg = "#fafafa";
    inkColor = "#09090b";
    inkMuted = "#3f3f46";
    pencilHatch = "#71717a";
    accentColor = "#2563eb";
  } else if (isVector) {
    paperBg = "#f0fdf4";
    panelBg = "#e0f2fe";
    inkColor = "#0f172a";
    inkMuted = "#0369a1";
    pencilHatch = "#059669";
    accentColor = "#10b981";
  } else if (isAnimation3D) {
    paperBg = "#1c1917";
    panelBg = "#292524";
    inkColor = "#fed7aa";
    inkMuted = "#f97316";
    pencilHatch = "#fbbf24";
    accentColor = "#ea580c";
  } else if (isConcept) {
    paperBg = isNight ? "#0f172a" : "#451a03";
    panelBg = isNight ? "#1e293b" : "#78350f";
    inkColor = isNight ? "#f8fafc" : "#fef3c7";
    inkMuted = isNight ? "#94a3b8" : "#fde68a";
    pencilHatch = isNight ? "#38bdf8" : "#f59e0b";
    accentColor = "#f59e0b";
  } else if (isCinematic) {
    paperBg = "#0a1128";
    panelBg = "#020617";
    inkColor = "#f1f5f9";
    inkMuted = "#64748b";
    pencilHatch = "#38bdf8";
    accentColor = "#00d2ff";
  } else if (isPhoto) {
    paperBg = isNight ? "#090d16" : "#334155";
    panelBg = isNight ? "#020617" : "#1e293b";
    inkColor = "#ffffff";
    inkMuted = "#94a3b8";
    pencilHatch = "#cbd5e1";
    accentColor = "#38bdf8";
  }

  // Horizon line calculation based on camera angle
  let horizonY = Math.round(height * 0.55);
  if (isLow) horizonY = Math.round(height * 0.74);
  if (isHigh) horizonY = Math.round(height * 0.30);
  if (isBird) horizonY = Math.round(height * 0.16);

  const dutchTransform = isDutch ? `transform='rotate(4 ${width / 2} ${height / 2})'` : "";

  // Cast characters
  const allCast = (cast && cast.length) ? cast : ((characters && characters.length) ? characters : []);
  const char1 = allCast[0] || "PROTAGONIST";
  const char2 = allCast[1] || "SUPPORT";

  // Sub-renderer for Environment
  function renderEnvironment() {
    if (isOutpost) {
      return `
        <!-- ENVIRONMENT: Desert Outpost & Security Checkpoint -->
        <!-- Distant Mesas & Mountain Ridge -->
        <path d='M 16 ${horizonY} Q 140 ${horizonY - 45} 280 ${horizonY - 20} T 600 ${horizonY - 55} T 950 ${horizonY - 30} T ${width - 16} ${horizonY}' fill='none' stroke='${inkColor}' stroke-width='1.5'/>
        <path d='M 300 ${horizonY} L 360 ${horizonY - 60} L 480 ${horizonY - 60} L 540 ${horizonY}' fill='none' stroke='${inkColor}' stroke-width='1.8'/>
        <polygon points='360,${horizonY - 60} 480,${horizonY - 60} 540,${horizonY} 300,${horizonY}' fill='url(#pShade)' opacity='0.25'/>

        <!-- Desert Road Leading to Checkpoint -->
        <polygon points='${Math.round(width * 0.46)},${horizonY} ${Math.round(width * 0.54)},${horizonY} ${Math.round(width * 0.7)},${height - 56} ${Math.round(width * 0.3)},${height - 56}' fill='url(#pDots)' opacity='0.35'/>
        <line x1='${Math.round(width * 0.3)}' y1='${height - 56}' x2='${Math.round(width * 0.46)}' y2='${horizonY}' stroke='${inkColor}' stroke-width='2'/>
        <line x1='${Math.round(width * 0.7)}' y1='${height - 56}' x2='${Math.round(width * 0.54)}' y2='${horizonY}' stroke='${inkColor}' stroke-width='2'/>
        <line x1='${Math.round(width * 0.5)}' y1='${height - 56}' x2='${Math.round(width * 0.5)}' y2='${horizonY}' stroke='${inkColor}' stroke-width='1.5' stroke-dasharray='14,10'/>

        <!-- Guard Tower on Left -->
        <g stroke='${inkColor}' stroke-width='2' fill='none'>
          <line x1='${Math.round(width * 0.12)}' y1='${height - 56}' x2='${Math.round(width * 0.16)}' y2='${horizonY - 90}'/>
          <line x1='${Math.round(width * 0.22)}' y1='${height - 56}' x2='${Math.round(width * 0.19)}' y2='${horizonY - 90}'/>
          <line x1='${Math.round(width * 0.13)}' y1='${Math.round(height * 0.65)}' x2='${Math.round(width * 0.21)}' y2='${Math.round(height * 0.65)}'/>
          <line x1='${Math.round(width * 0.14)}' y1='${Math.round(height * 0.5)}' x2='${Math.round(width * 0.2)}' y2='${Math.round(height * 0.5)}'/>
          <line x1='${Math.round(width * 0.12)}' y1='${height - 56}' x2='${Math.round(width * 0.2)}' y2='${Math.round(height * 0.5)}' stroke-width='1.2' stroke-dasharray='3,3'/>
          <line x1='${Math.round(width * 0.22)}' y1='${height - 56}' x2='${Math.round(width * 0.14)}' y2='${Math.round(height * 0.5)}' stroke-width='1.2' stroke-dasharray='3,3'/>

          <!-- Observation Cabin & Floodlights -->
          <rect x='${Math.round(width * 0.15)}' y='${horizonY - 130}' width='${Math.round(width * 0.06)}' height='40' fill='${panelBg}' stroke='${inkColor}' stroke-width='2'/>
          <polygon points='${Math.round(width * 0.145)},${horizonY - 130} ${Math.round(width * 0.215)},${horizonY - 130} ${Math.round(width * 0.18)},${horizonY - 145}' fill='url(#pShade)'/>
          <circle cx='${Math.round(width * 0.18)}' cy='${horizonY - 135}' r='4' fill='${inkColor}'/>
          <line x1='${Math.round(width * 0.18)}' y1='${horizonY - 135}' x2='${Math.round(width * 0.42)}' y2='${height - 120}' stroke='${pencilHatch}' stroke-width='1' stroke-dasharray='5,5'/>
          <line x1='${Math.round(width * 0.18)}' y1='${horizonY - 135}' x2='${Math.round(width * 0.56)}' y2='${height - 80}' stroke='${pencilHatch}' stroke-width='1' stroke-dasharray='5,5'/>
        </g>

        <!-- Checkpoint Booth & Boom Arm on Right -->
        <g stroke='${inkColor}' stroke-width='2'>
          <rect x='${Math.round(width * 0.65)}' y='${horizonY - 30}' width='${Math.round(width * 0.12)}' height='${height - 56 - (horizonY - 30)}' fill='${panelBg}'/>
          <polygon points='${Math.round(width * 0.65)},${horizonY - 30} ${Math.round(width * 0.77)},${horizonY - 30} ${Math.round(width * 0.79)},${horizonY - 45} ${Math.round(width * 0.63)},${horizonY - 45}' fill='url(#pShade)'/>
          <rect x='${Math.round(width * 0.67)}' y='${horizonY + 10}' width='${Math.round(width * 0.08)}' height='${Math.round(height * 0.14)}' fill='none' stroke='${inkColor}' stroke-width='1.5'/>
          <line x1='${Math.round(width * 0.71)}' y1='${horizonY + 10}' x2='${Math.round(width * 0.71)}' y2='${horizonY + 10 + Math.round(height * 0.14)}' stroke-width='1.2'/>

          <!-- Barrier Post & Boom Arm with stripes -->
          <rect x='${Math.round(width * 0.62)}' y='${horizonY + 40}' width='14' height='60' fill='${inkColor}'/>
          <line x1='${Math.round(width * 0.62)}' y1='${horizonY + 50}' x2='${Math.round(width * 0.32)}' y2='${horizonY + 54}' stroke='${inkColor}' stroke-width='5'/>
          <line x1='${Math.round(width * 0.62)}' y1='${horizonY + 50}' x2='${Math.round(width * 0.32)}' y2='${horizonY + 54}' stroke='${panelBg}' stroke-width='3' stroke-dasharray='16,12'/>
        </g>
      `;
    }

    if (isInterior) {
      return `
        <!-- ENVIRONMENT: Interior Customs Shed / Tactical Room -->
        <!-- Ceiling Truss Rafters & Suspended Tubes -->
        <line x1='16' y1='36' x2='${width - 16}' y2='36' stroke='${inkColor}' stroke-width='2.5'/>
        <line x1='${Math.round(width * 0.25)}' y1='36' x2='${Math.round(width * 0.25)}' y2='70' stroke='${inkColor}' stroke-width='1.5'/>
        <rect x='${Math.round(width * 0.2)}' y='70' width='${Math.round(width * 0.1)}' height='10' fill='${panelBg}' stroke='${inkColor}' stroke-width='1.5'/>
        <line x1='${Math.round(width * 0.75)}' y1='36' x2='${Math.round(width * 0.75)}' y2='70' stroke='${inkColor}' stroke-width='1.5'/>
        <rect x='${Math.round(width * 0.7)}' y='70' width='${Math.round(width * 0.1)}' height='10' fill='${panelBg}' stroke='${inkColor}' stroke-width='1.5'/>

        <!-- Doorway Frame in Rear Bulkhead -->
        <rect x='${Math.round(width * 0.44)}' y='${horizonY - 70}' width='${Math.round(width * 0.12)}' height='${height - 56 - (horizonY - 70)}' fill='none' stroke='${inkColor}' stroke-width='2'/>

        <!-- Holographic Workstation / Tactical Table -->
        <polygon points='${Math.round(width * 0.35)},${height - 110} ${Math.round(width * 0.65)},${height - 110} ${Math.round(width * 0.7)},${height - 56} ${Math.round(width * 0.3)},${height - 56}' fill='${panelBg}' stroke='${inkColor}' stroke-width='2'/>
        <ellipse cx='${Math.round(width * 0.5)}' cy='${height - 100}' rx='48' ry='11' fill='none' stroke='${accentColor}' stroke-width='1.8' stroke-dasharray='6,3'/>
        <ellipse cx='${Math.round(width * 0.5)}' cy='${height - 100}' rx='24' ry='5' fill='none' stroke='${accentColor}' stroke-width='1.2'/>
        <!-- Hologram Projection Wireframe -->
        <line x1='${Math.round(width * 0.5)}' y1='${height - 100}' x2='${Math.round(width * 0.42)}' y2='${height - 170}' stroke='${accentColor}' stroke-width='1' stroke-dasharray='4,4'/>
        <line x1='${Math.round(width * 0.5)}' y1='${height - 100}' x2='${Math.round(width * 0.58)}' y2='${height - 170}' stroke='${accentColor}' stroke-width='1' stroke-dasharray='4,4'/>
        <rect x='${Math.round(width * 0.42)}' y='${height - 200}' width='${Math.round(width * 0.16)}' height='28' fill='none' stroke='${accentColor}' stroke-width='1.4' stroke-dasharray='5,3'/>
        <text x='${Math.round(width * 0.5)}' y='${height - 182}' text-anchor='middle' fill='${accentColor}' font-family='monospace' font-size='10' font-weight='bold'>AQUEDUCT SCHEMATIC</text>
      `;
    }

    if (isReactor) {
      return `
        <!-- ENVIRONMENT: Industrial Reactor Core / Underground Plant -->
        <rect x='${Math.round(width * 0.38)}' y='${horizonY - 140}' width='${Math.round(width * 0.24)}' height='${height - 56 - (horizonY - 140)}' fill='none' stroke='${inkColor}' stroke-width='2.5'/>
        <ellipse cx='${Math.round(width * 0.5)}' cy='${horizonY - 140}' rx='${Math.round(width * 0.12)}' ry='20' fill='${panelBg}' stroke='${inkColor}' stroke-width='2'/>
        <!-- Heavy Coolant Conduits -->
        <path d='M 16 ${horizonY - 60} Q ${Math.round(width * 0.2)} ${horizonY - 60} ${Math.round(width * 0.38)} ${horizonY - 30}' fill='none' stroke='${inkColor}' stroke-width='6'/>
        <path d='M ${width - 16} ${horizonY - 60} Q ${Math.round(width * 0.8)} ${horizonY - 60} ${Math.round(width * 0.62)} ${horizonY - 30}' fill='none' stroke='${inkColor}' stroke-width='6'/>
        <circle cx='${Math.round(width * 0.5)}' cy='${horizonY - 40}' r='30' fill='none' stroke='${accentColor}' stroke-width='2' stroke-dasharray='8,4'/>
      `;
    }

    // Default Cinematic Set
    return `
      <!-- ENVIRONMENT: General Architectural Set -->
      <rect x='${Math.round(width * 0.18)}' y='${horizonY - 110}' width='${Math.round(width * 0.25)}' height='${height - 56 - (horizonY - 110)}' fill='${panelBg}' stroke='${inkColor}' stroke-width='2'/>
      <line x1='${Math.round(width * 0.18)}' y1='${horizonY - 35}' x2='${Math.round(width * 0.43)}' y2='${horizonY - 35}' stroke='${inkColor}' stroke-width='1.5'/>
      <rect x='${Math.round(width * 0.22)}' y='${horizonY - 90}' width='${Math.round(width * 0.08)}' height='35' fill='none' stroke='${inkColor}' stroke-width='1.5'/>
    `;
  }

  // Sub-renderer for Character Blocking
  function renderBlocking() {
    if (isExtremeClose) {
      return `
        <!-- EXTREME CLOSE-UP (Macro / Action Insert / Control Dial) -->
        <g stroke='${inkColor}' stroke-width='2.4' fill='none'>
          <circle cx='${Math.round(width * 0.5)}' cy='${Math.round(height * 0.45)}' r='110' stroke='${inkColor}' stroke-width='3' fill='url(#pShade)' opacity='0.25'/>
          <circle cx='${Math.round(width * 0.5)}' cy='${Math.round(height * 0.45)}' r='70' stroke='${accentColor}' stroke-width='2' stroke-dasharray='10,5'/>
          <circle cx='${Math.round(width * 0.5)}' cy='${Math.round(height * 0.45)}' r='30' fill='${panelBg}' stroke='${inkColor}' stroke-width='2'/>
          <!-- Hand Sketch Reaching In -->
          <path d='M ${Math.round(width * 0.25)} ${height - 56} Q ${Math.round(width * 0.38)} ${Math.round(height * 0.55)} ${Math.round(width * 0.46)} ${Math.round(height * 0.46)}' stroke-width='5' stroke='${inkColor}'/>
          <path d='M ${Math.round(width * 0.46)} ${Math.round(height * 0.46)} L ${Math.round(width * 0.5)} ${Math.round(height * 0.44)}' stroke-width='3' stroke='${inkColor}'/>
          <!-- Lens Reticle Crosshairs -->
          <line x1='${Math.round(width * 0.5) - 130}' y1='${Math.round(height * 0.45)}' x2='${Math.round(width * 0.5) + 130}' y2='${Math.round(height * 0.45)}' stroke='${accentColor}' stroke-width='1' stroke-dasharray='4,4'/>
          <line x1='${Math.round(width * 0.5)}' y1='${Math.round(height * 0.45) - 130}' x2='${Math.round(width * 0.5)}' y2='${Math.round(height * 0.45) + 130}' stroke='${accentColor}' stroke-width='1' stroke-dasharray='4,4'/>
          <text x='${Math.round(width * 0.5)}' y='${Math.round(height * 0.45) + 95}' text-anchor='middle' fill='${inkColor}' font-family='sans-serif' font-size='12' font-weight='bold'>[ TIGHT MACRO INSERT ]</text>
        </g>
      `;
    }

    if (isClose) {
      return `
        <!-- CLOSE-UP (Dramatic Reaction / Portrait) -->
        <g stroke='${inkColor}' stroke-width='2.2' fill='none'>
          <!-- Head Silhouette & Features -->
          <ellipse cx='${Math.round(width * 0.52)}' cy='${Math.round(height * 0.38)}' rx='75' ry='95' fill='${panelBg}' stroke='${inkColor}' stroke-width='2.5'/>
          <path d='M ${Math.round(width * 0.45)} ${Math.round(height * 0.26)} Q ${Math.round(width * 0.52)} ${Math.round(height * 0.2)} ${Math.round(width * 0.59)} ${Math.round(height * 0.26)} L ${Math.round(width * 0.6)} ${Math.round(height * 0.34)}' stroke-width='3'/>
          <polygon points='${Math.round(width * 0.52)},${Math.round(height * 0.24)} ${Math.round(width * 0.58)},${Math.round(height * 0.28)} ${Math.round(width * 0.58)},${Math.round(height * 0.46)} ${Math.round(width * 0.52)},${Math.round(height * 0.46)}' fill='url(#pCrossHatch)' opacity='0.4'/>

          <!-- Facial Construction Cross Guidelines -->
          <line x1='${Math.round(width * 0.47)}' y1='${Math.round(height * 0.37)}' x2='${Math.round(width * 0.57)}' y2='${Math.round(height * 0.37)}' stroke='${pencilHatch}' stroke-width='1' stroke-dasharray='3,3'/>
          <line x1='${Math.round(width * 0.52)}' y1='${Math.round(height * 0.3)}' x2='${Math.round(width * 0.52)}' y2='${Math.round(height * 0.48)}' stroke='${pencilHatch}' stroke-width='1' stroke-dasharray='3,3'/>

          <!-- Eyes, Nose, Mouth -->
          <line x1='${Math.round(width * 0.48)}' y1='${Math.round(height * 0.36)}' x2='${Math.round(width * 0.50)}' y2='${Math.round(height * 0.36)}' stroke-width='2.5'/>
          <circle cx='${Math.round(width * 0.49)}' cy='${Math.round(height * 0.36)}' r='2.5' fill='${inkColor}'/>
          <line x1='${Math.round(width * 0.54)}' y1='${Math.round(height * 0.36)}' x2='${Math.round(width * 0.56)}' y2='${Math.round(height * 0.36)}' stroke-width='2.5'/>
          <circle cx='${Math.round(width * 0.55)}' cy='${Math.round(height * 0.36)}' r='2.5' fill='${inkColor}'/>
          <path d='M ${Math.round(width * 0.52)} ${Math.round(height * 0.37)} L ${Math.round(width * 0.525)} ${Math.round(height * 0.42)} L ${Math.round(width * 0.515)} ${Math.round(height * 0.42)}' stroke-width='1.8'/>
          <line x1='${Math.round(width * 0.5)}' y1='${Math.round(height * 0.45)}' x2='${Math.round(width * 0.54)}' y2='${Math.round(height * 0.45)}' stroke-width='2.2'/>

          <!-- Neck & Shoulders -->
          <path d='M ${Math.round(width * 0.48)} ${Math.round(height * 0.48)} L ${Math.round(width * 0.46)} ${Math.round(height * 0.56)} L ${Math.round(width * 0.32)} ${height - 56}' stroke-width='2.5'/>
          <path d='M ${Math.round(width * 0.56)} ${Math.round(height * 0.48)} L ${Math.round(width * 0.58)} ${Math.round(height * 0.56)} L ${Math.round(width * 0.72)} ${height - 56}' stroke-width='2.5'/>

          <!-- Character Badge -->
          <rect x='${Math.round(width * 0.46)}' y='${height - 84}' width='${Math.round(width * 0.12)}' height='20' rx='4' fill='${panelBg}' stroke='${accentColor}' stroke-width='1.2'/>
          <text x='${Math.round(width * 0.52)}' y='${height - 70}' text-anchor='middle' fill='${accentColor}' font-family='sans-serif' font-size='10' font-weight='bold'>[ ${char1} ]</text>
        </g>
      `;
    }

    if (isTwoShot) {
      return `
        <!-- MEDIUM TWO-SHOT (Characters Interacting / Dialogue / Blocking) -->
        <!-- Character 1 (Left) -->
        <g stroke='${inkColor}' stroke-width='2' fill='none'>
          <ellipse cx='${Math.round(width * 0.36)}' cy='${Math.round(height * 0.38)}' rx='36' ry='46' fill='${panelBg}' stroke='${inkColor}' stroke-width='2.2'/>
          <circle cx='${Math.round(width * 0.38)}' cy='${Math.round(height * 0.37)}' r='2.5' fill='${inkColor}'/>
          <path d='M ${Math.round(width * 0.34)} ${Math.round(height * 0.43)} L ${Math.round(width * 0.28)} ${Math.round(height * 0.55)} L ${Math.round(width * 0.26)} ${height - 56}' stroke-width='2.2'/>
          <path d='M ${Math.round(width * 0.38)} ${Math.round(height * 0.43)} L ${Math.round(width * 0.43)} ${Math.round(height * 0.55)} L ${Math.round(width * 0.44)} ${height - 56}' stroke-width='2.2'/>
          <path d='M ${Math.round(width * 0.4)} ${Math.round(height * 0.52)} Q ${Math.round(width * 0.45)} ${Math.round(height * 0.52)} ${Math.round(width * 0.48)} ${Math.round(height * 0.48)}' stroke-width='2.4'/>
          <polygon points='${Math.round(width * 0.28)},${Math.round(height * 0.55)} ${Math.round(width * 0.42)},${Math.round(height * 0.55)} ${Math.round(width * 0.43)},${height - 56} ${Math.round(width * 0.27)},${height - 56}' fill='url(#pShade)' opacity='0.25'/>
          <text x='${Math.round(width * 0.36)}' y='${Math.round(height * 0.3)}' text-anchor='middle' fill='${accentColor}' font-family='sans-serif' font-size='10' font-weight='bold'>${char1}</text>
        </g>

        <!-- Eyeline Indicator Vector Between Characters -->
        <line x1='${Math.round(width * 0.39)}' y1='${Math.round(height * 0.37)}' x2='${Math.round(width * 0.59)}' y2='${Math.round(height * 0.37)}' stroke='${accentColor}' stroke-width='1.2' stroke-dasharray='4,4'/>
        <polygon points='${Math.round(width * 0.59)},${Math.round(height * 0.37)} ${Math.round(width * 0.56)},${Math.round(height * 0.35)} ${Math.round(width * 0.56)},${Math.round(height * 0.39)}' fill='${accentColor}'/>

        <!-- Character 2 (Right) -->
        <g stroke='${inkColor}' stroke-width='2' fill='none'>
          <ellipse cx='${Math.round(width * 0.63)}' cy='${Math.round(height * 0.38)}' rx='36' ry='46' fill='${panelBg}' stroke='${inkColor}' stroke-width='2.2'/>
          <circle cx='${Math.round(width * 0.61)}' cy='${Math.round(height * 0.37)}' r='2.5' fill='${inkColor}'/>
          <path d='M ${Math.round(width * 0.61)} ${Math.round(height * 0.43)} L ${Math.round(width * 0.56)} ${Math.round(height * 0.55)} L ${Math.round(width * 0.55)} ${height - 56}' stroke-width='2.2'/>
          <path d='M ${Math.round(width * 0.65)} ${Math.round(height * 0.43)} L ${Math.round(width * 0.71)} ${Math.round(height * 0.55)} L ${Math.round(width * 0.72)} ${height - 56}' stroke-width='2.2'/>
          <polygon points='${Math.round(width * 0.56)},${Math.round(height * 0.55)} ${Math.round(width * 0.71)},${Math.round(height * 0.55)} ${Math.round(width * 0.72)},${height - 56} ${Math.round(width * 0.55)},${height - 56}' fill='url(#pCrossHatch)' opacity='0.3'/>
          <text x='${Math.round(width * 0.63)}' y='${Math.round(height * 0.3)}' text-anchor='middle' fill='${accentColor}' font-family='sans-serif' font-size='10' font-weight='bold'>${char2}</text>
        </g>
      `;
    }

    // Default: Wide establishing / full figure blocking
    return `
      <!-- WIDE ESTABLISHING FIGURE BLOCKING -->
      <g stroke='${inkColor}' stroke-width='1.8' fill='${inkColor}'>
        <circle cx='${Math.round(width * 0.48)}' cy='${horizonY + 20}' r='9'/>
        <line x1='${Math.round(width * 0.48)}' y1='${horizonY + 29}' x2='${Math.round(width * 0.48)}' y2='${horizonY + 68}' stroke-width='3.5'/>
        <line x1='${Math.round(width * 0.48)}' y1='${horizonY + 68}' x2='${Math.round(width * 0.46)}' y2='${horizonY + 110}' stroke-width='2.8'/>
        <line x1='${Math.round(width * 0.48)}' y1='${horizonY + 68}' x2='${Math.round(width * 0.50)}' y2='${horizonY + 110}' stroke-width='2.8'/>
        <text x='${Math.round(width * 0.48)}' y='${horizonY + 6}' text-anchor='middle' fill='${inkColor}' font-family='sans-serif' font-size='9' font-weight='bold'>${char1}</text>
      </g>

      <!-- Movement Vector Arrow -->
      <g stroke='${accentColor}' stroke-width='2' fill='${accentColor}'>
        <line x1='${Math.round(width * 0.44)}' y1='${horizonY + 120}' x2='${Math.round(width * 0.56)}' y2='${horizonY + 120}' stroke-dasharray='5,3'/>
        <polygon points='${Math.round(width * 0.56)},${horizonY + 120} ${Math.round(width * 0.53)},${horizonY + 116} ${Math.round(width * 0.53)},${horizonY + 124}'/>
        <text x='${Math.round(width * 0.5)}' y='${horizonY + 135}' text-anchor='middle' fill='${accentColor}' font-family='sans-serif' font-size='9' font-weight='bold'>WALK VECTOR (${screenDirection})</text>
      </g>
    `;
  }

  // Assemble Master SVG
  const svg = `<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 ${width} ${height}' width='${width}' height='${height}'>
    <defs>
      <!-- Pencil cross-hatch pattern -->
      <pattern id='pCrossHatch' width='10' height='10' patternUnits='userSpaceOnUse'>
        <line x1='0' y1='0' x2='10' y2='10' stroke='${pencilHatch}' stroke-width='0.7' opacity='0.4'/>
        <line x1='10' y1='0' x2='0' y2='10' stroke='${pencilHatch}' stroke-width='0.7' opacity='0.4'/>
      </pattern>
      <!-- Diagonal shade pattern -->
      <pattern id='pShade' width='6' height='6' patternUnits='userSpaceOnUse'>
        <line x1='0' y1='6' x2='6' y2='0' stroke='${inkMuted}' stroke-width='0.8' opacity='0.35'/>
      </pattern>
      <!-- Halftone sketch dots -->
      <pattern id='pDots' width='12' height='12' patternUnits='userSpaceOnUse'>
        <circle cx='6' cy='6' r='1.2' fill='${pencilHatch}' opacity='0.35'/>
      </pattern>
    </defs>

    <!-- Canvas Paper Background -->
    <rect width='${width}' height='${height}' fill='${paperBg}'/>

    <!-- Inner Storyboard Panel Frame -->
    <rect x='14' y='14' width='${width - 28}' height='${height - 28}' fill='${panelBg}' stroke='${inkColor}' stroke-width='2.2' rx='4'/>

    <!-- Storyboard Registration Crosshairs -->
    <g stroke='${inkColor}' stroke-width='1.5' opacity='0.6'>
      <line x1='18' y1='28' x2='38' y2='28'/><line x1='28' y1='18' x2='28' y2='38'/>
      <line x1='${width - 38}' y1='28' x2='${width - 18}' y2='28'/><line x1='${width - 28}' y1='18' x2='${width - 28}' y2='38'/>
      <line x1='18' y1='${height - 68}' x2='38' y2='${height - 68}'/><line x1='28' y1='${height - 78}' x2='28' y2='${height - 58}'/>
      <line x1='${width - 38}' y1='${height - 68}' x2='${width - 18}' y2='${height - 68}'/><line x1='${width - 28}' y1='${height - 78}' x2='${width - 28}' y2='${height - 58}'/>
    </g>

    <!-- Rule of Thirds Guides -->
    <g stroke='${pencilHatch}' stroke-width='0.75' stroke-dasharray='4,4' opacity='0.3'>
      <line x1='${Math.round(width * 0.33)}' y1='16' x2='${Math.round(width * 0.33)}' y2='${height - 56}'/>
      <line x1='${Math.round(width * 0.66)}' y1='16' x2='${Math.round(width * 0.66)}' y2='${height - 56}'/>
      <line x1='16' y1='${Math.round(height * 0.33)}' x2='${width - 16}' y2='${Math.round(height * 0.33)}'/>
      <line x1='16' y1='${Math.round(height * 0.66)}' x2='${width - 16}' y2='${Math.round(height * 0.66)}'/>
    </g>

    <!-- Main Sketch Scene (with perspective & camera angle transform) -->
    <g ${dutchTransform}>
      <!-- Perspective Grid Lines converging to horizon -->
      <g stroke='${pencilHatch}' stroke-width='0.8' opacity='0.35'>
        <line x1='${Math.round(width * 0.5)}' y1='${horizonY}' x2='0' y2='${height - 56}'/>
        <line x1='${Math.round(width * 0.5)}' y1='${horizonY}' x2='${Math.round(width * 0.25)}' y2='${height - 56}'/>
        <line x1='${Math.round(width * 0.5)}' y1='${horizonY}' x2='${Math.round(width * 0.75)}' y2='${height - 56}'/>
        <line x1='${Math.round(width * 0.5)}' y1='${horizonY}' x2='${width}' y2='${height - 56}'/>
      </g>

      <!-- Horizon line -->
      <line x1='16' y1='${horizonY}' x2='${width - 16}' y2='${horizonY}' stroke='${inkColor}' stroke-width='1.4' opacity='0.6'/>

      ${renderEnvironment()}
      ${renderBlocking()}
    </g>

    <!-- DIRECTOR CAMERA TELEMETRY OVERLAY -->
    <!-- Top-Left Camera Slate -->
    <rect x='22' y='22' width='140' height='26' rx='5' fill='${inkColor}' fill-opacity='0.9'/>
    <circle cx='34' cy='35' r='4' fill='#ef4444'/>
    <text x='46' y='40' fill='white' font-family='monospace' font-size='11' font-weight='bold'>REC · ${shotNumber}</text>

    <!-- Top-Right Optical Lens Slate -->
    <rect x='${width - 250}' y='22' width='228' height='44' rx='5' fill='${inkColor}' fill-opacity='0.9'/>
    <text x='${width - 34}' y='38' text-anchor='end' fill='${accentColor}' font-family='monospace' font-size='11' font-weight='bold'>${aspectRatio} · ${focalLength}</text>
    <text x='${width - 34}' y='55' text-anchor='end' fill='white' font-family='sans-serif' font-size='9'>${shotSize} · ${cameraAngle}</text>

    <!-- Storyboard Bottom Action Banner -->
    <rect x='14' y='${height - 48}' width='${width - 28}' height='34' fill='${inkColor}' fill-opacity='0.92' rx='2'/>
    <text x='26' y='${height - 27}' fill='white' font-family='sans-serif' font-size='11' font-weight='bold'>${sceneHeading}</text>
    <text x='${Math.round(width * 0.45)}' y='${height - 27}' fill='#e2e8f0' font-family='sans-serif' font-size='10' font-style='italic'>${(description || prompt || "Cinematic composition").slice(0, 55)}...</text>
    <text x='${width - 26}' y='${height - 27}' text-anchor='end' fill='${accentColor}' font-family='sans-serif' font-size='10' font-weight='bold'>${visualStyle.toUpperCase()}</text>
  </svg>`;

  return `data:image/svg+xml;utf8,${encodeURIComponent(svg)}`;
}

function ensureStoryboardsInitialized(scriptId) {
  loadPersistedStoryboards();
  if (!db.storyboards) {
    db.storyboards = [];
  }
}
