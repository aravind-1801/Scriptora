/**
 * SCRIPTORA Phase 8 — Screenplay-Aware Canonical Evidence & Chunking Layer.
 *
 * Preserves stable identifiers (script_id, content_sha256, scene_id, block_id,
 * scene_number, character_ids, source_start, source_end) and exact original
 * source text for quotation validation.
 */
import crypto from 'node:crypto';

export function normalizeForSearch(text) {
  return String(text || '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s'-]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function sha256Text(text) {
  return crypto.createHash('sha256').update(String(text || ''), 'utf8').digest('hex');
}

export function chunkScreenplay(screenplay, { scriptId = 'unknown', ownerId = null, parserVersion = 'p8-chunker-1.0.0' } = {}) {
  const scenes = Array.isArray(screenplay?.scenes) ? screenplay.scenes : [];
  const fullTextParts = [];
  const chunks = [];
  const blocksById = new Map();
  let cursor = 0;

  scenes.forEach((scene, sIdx) => {
    const sceneNumber = scene.number || sIdx + 1;
    const sceneId = scene.id || `scene_${sceneNumber}`;
    const heading = String(scene.heading || scene.title || `SCENE ${sceneNumber}`).trim();
    const elements = Array.isArray(scene.blocks)
      ? scene.blocks
      : (Array.isArray(scene.elements) ? scene.elements : []);

    const sceneChars = new Set();
    const blockIds = [];
    const sceneLines = [heading];
    const sceneStart = cursor;
    cursor += heading.length + 1;
    fullTextParts.push(heading);

    elements.forEach((el, bIdx) => {
      const blockId = el.id || `${sceneId}_blk_${bIdx + 1}`;
      const elType = String(el.type || 'action').toLowerCase();
      const rawText = String(el.text || el.content || '');
      const speaker = el.character || (elType === 'character' ? rawText.trim() : null);
      if (speaker) sceneChars.add(String(speaker).trim().toUpperCase());

      const start = cursor;
      const end = start + rawText.length;
      cursor = end + 1;
      fullTextParts.push(rawText);
      sceneLines.push(speaker && elType === 'dialogue' ? `${speaker}: ${rawText}` : rawText);
      blockIds.push(blockId);

      const blockRecord = {
        script_id: scriptId,
        owner_id: ownerId,
        scene_id: sceneId,
        scene_number: sceneNumber,
        scene_heading: heading,
        block_id: blockId,
        element_type: elType,
        character_id: speaker ? String(speaker).trim().toUpperCase() : null,
        source_start: start,
        source_end: end,
        text: rawText,
        normalized_text: normalizeForSearch(rawText),
      };
      blocksById.set(blockId, blockRecord);
    });

    const sceneRaw = sceneLines.join('\n');
    const sceneEnd = cursor;
    chunks.push({
      chunk_id: `${scriptId}:${sceneId}`,
      script_id: scriptId,
      owner_id: ownerId,
      scene_id: sceneId,
      scene_number: sceneNumber,
      scene_heading: heading,
      block_ids: blockIds,
      character_ids: Array.from(sceneChars).sort(),
      element_type: 'scene',
      source_start: sceneStart,
      source_end: sceneEnd,
      text: sceneRaw,
      normalized_text: normalizeForSearch(sceneRaw),
      parser_version: parserVersion,
    });
  });

  const contentSha256 = sha256Text(fullTextParts.join('\n'));
  for (const ch of chunks) {
    ch.content_sha256 = contentSha256;
  }

  return {
    script_id: scriptId,
    owner_id: ownerId,
    content_sha256: contentSha256,
    parser_version: parserVersion,
    scene_count: chunks.length,
    block_count: blocksById.size,
    chunks,
    blocks: Array.from(blocksById.values()),
    blocksById,
  };
}
