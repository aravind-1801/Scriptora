/**
 * SCRIPTORA — Deterministic Production Breakdown Pre-Fill Extractor
 *
 * Rules:
 * - Zero invented elements: every extracted item traces directly to an explicit
 *   scene block and carries sourceSnippet, sceneId, sceneNumber, and rule id.
 * - All heuristic physical element matches (Props, Vehicles, Costumes, Practical FX,
 *   Animals) are marked status: 'Needs Review' for production verification.
 * - Preserves existing manual additions, user corrections, and confirmed records.
 */

import { cleanCharacterCue, parseSluglineParts } from './screenplayAnalytics.js';

export const SUPPORTED_PRODUCTION_CATEGORIES = Object.freeze([
  'Cast',
  'Locations',
  'Props',
  'Vehicles',
  'Costumes',
  'Practical FX',
  'Animals'
]);

const GAZETTEERS = Object.freeze({
  Vehicles: [
    'ambulance', 'bicycle', 'bike', 'boat', 'bus', 'cab', 'car', 'chopper', 'cruiser',
    'ferry', 'helicopter', 'jeep', 'limo', 'limousine', 'minivan', 'motorcycle',
    'pickup', 'police car', 'sedan', 'ship', 'submarine', 'suv', 'taxi', 'train',
    'truck', 'van', 'yacht'
  ],
  Costumes: [
    'apron', 'armor', 'backpack', 'badge', 'blazer', 'boots', 'cap', 'coat', 'dress',
    'gown', 'hat', 'helmet', 'hoodie', 'jacket', 'lab coat', 'mask', 'overcoat',
    'raincoat', 'robe', 'scarf', 'shirt', 'shoes', 'sneakers', 'suit', 'sunglasses',
    'tie', 'trench coat', 'tuxedo', 'uniform', 'vest', 'watch', 'wedding ring'
  ],
  'Practical FX': [
    'blanket of fog', 'blast', 'blood', 'debris', 'downpour', 'explosion', 'fire',
    'flames', 'fog', 'glass shatters', 'gunshot', 'lightning', 'muzzle flash',
    'pyrotechnics', 'rain', 'shatter', 'smoke', 'sparks', 'splatter', 'squib',
    'storm', 'thunder', 'wind machine', 'windshield shatters'
  ],
  Animals: [
    'bird', 'cat', 'crow', 'deer', 'dog', 'eagle', 'goat', 'hawk', 'horse', 'hound',
    'owl', 'parrot', 'pigeon', 'puppy', 'rabbit', 'rat', 'raven', 'sheep', 'snake',
    'wolf'
  ],
  Props: [
    'bag', 'blueprint', 'book', 'bottle', 'box', 'briefcase', 'camera', 'candle',
    'cellphone', 'cell phone', 'chair', 'cigarette', 'clipboard', 'coffee cup',
    'coffee mug', 'compass', 'crowbar', 'cup', 'dagger', 'diary', 'dossier',
    'envelope', 'file', 'flashlight', 'folder', 'glass', 'glasses', 'gun', 'hammer',
    'handcuffs', 'id card', 'journal', 'key', 'keys', 'knife', 'lamp', 'laptop',
    'letter', 'lighter', 'lockbox', 'luggage', 'map', 'medical kit', 'microphone',
    'mirror', 'mug', 'newspaper', 'notebook', 'package', 'passport', 'pen', 'phone',
    'photo', 'photograph', 'pistol', 'radio', 'revolver', 'rifle', 'ring', 'rope',
    'scalpel', 'shotgun', 'smartphone', 'suitcase', 'syringe', 'tablet', 'tape recorder',
    'telescope', 'ticket', 'torch', 'usb drive', 'wallet', 'walkie-talkie', 'weapon',
    'whiskey bottle', 'wrist watch'
  ]
});

function buildPhraseRegex(terms) {
  const escaped = [...terms]
    .sort((a, b) => b.length - a.length)
    .map(t => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\s+/g, '\\s+'));
  return new RegExp(`\\b(${escaped.join('|')})s?\\b`, 'gi');
}

const COMPILED_GAZETTEERS = Object.fromEntries(
  Object.entries(GAZETTEERS).map(([cat, list]) => [cat, buildPhraseRegex(list)])
);

function titleCase(str) {
  return String(str || '')
    .toLowerCase()
    .replace(/\b([a-z])/g, (_, ch) => ch.toUpperCase());
}

function normalizeEntityKey(name) {
  return String(name || '')
    .trim()
    .replace(/\s+/g, ' ')
    .replace(/^[.,;:!?\-]+|[.,;:!?\-]+$/g, '')
    .toUpperCase();
}

function makeDeterministicId(scriptId, category, normalizedKey) {
  const cleanKey = `${category}:${normalizedKey}`.toLowerCase();
  let h = 0x811c9dc5;
  for (let i = 0; i < cleanKey.length; i++) {
    h ^= cleanKey.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return `det-${(scriptId || 'scr').slice(0, 8)}-${(h >>> 0).toString(36)}`;
}

/**
 * Deterministically extract and CONSOLIDATE grounded production breakdown
 * elements screenplay-wide (one entity record per category + canonical name,
 * retaining all associated scenes, sceneIds, blockIds, and evidence passages).
 */
export function extractProductionBreakdownDeterministic(screenplay, scriptId = null) {
  const scenesRaw = Array.isArray(screenplay?.scenes) ? screenplay.scenes : [];
  const entityMap = new Map(); // `${category}:${normName}` -> consolidated item
  const sceneSummaries = [];
  const notes = [];

  const addItem = (entry) => {
    const normName = normalizeEntityKey(entry.name);
    if (!normName) return;
    const dedupKey = `${entry.category}:${normName}`;
    const evidenceEntry = {
      sceneNumber: Number(entry.sceneNumber || 1),
      sceneId: entry.sceneId || `scene-${entry.sceneNumber || 1}`,
      blockId: entry.sourceBlockId || null,
      blockType: entry.sourceBlockType || null,
      snippet: String(entry.sourceSnippet || ''),
      rule: entry.extractionRule || 'deterministic_rule',
      confidence: typeof entry.confidence === 'number' ? entry.confidence : 0.65,
    };

    if (entityMap.has(dedupKey)) {
      const existing = entityMap.get(dedupKey);
      if (!existing.scenes.includes(evidenceEntry.sceneNumber)) {
        existing.scenes.push(evidenceEntry.sceneNumber);
        existing.scenes.sort((a, b) => a - b);
      }
      if (!existing.sceneIds.includes(evidenceEntry.sceneId)) {
        existing.sceneIds.push(evidenceEntry.sceneId);
      }
      const alreadyHasSnippet = existing.evidence.some(
        ev => ev.sceneNumber === evidenceEntry.sceneNumber && ev.snippet === evidenceEntry.snippet
      );
      if (!alreadyHasSnippet) {
        existing.evidence.push(evidenceEntry);
      }
      if (evidenceEntry.blockId && !existing.sourceBlockIds.includes(evidenceEntry.blockId)) {
        existing.sourceBlockIds.push(evidenceEntry.blockId);
      }
      // Keep earliest scene for legacy sceneNumber/sceneId compatibility
      existing.sceneNumber = existing.scenes[0];
      existing.sceneId = existing.sceneIds[0];
      existing.confidence = Math.max(existing.confidence || 0, evidenceEntry.confidence);
      existing.extractionConfidence = existing.confidence;
      return;
    }

    entityMap.set(dedupKey, {
      id: makeDeterministicId(scriptId, entry.category, normName),
      scriptId,
      canonicalName: normName,
      ...entry,
      scenes: [evidenceEntry.sceneNumber],
      sceneIds: [evidenceEntry.sceneId],
      sourceBlockIds: evidenceEntry.blockId ? [evidenceEntry.blockId] : [],
      evidence: [evidenceEntry],
    });
  };

  scenesRaw.forEach((sc, idx) => {
    const sceneNumber = Number(sc?.number || idx + 1);
    const sceneId = sc?.id || `scene-${sceneNumber}`;
    const blocks = Array.isArray(sc?.blocks) ? sc.blocks : [];
    const firstSceneBlock = blocks.find(b => b?.type === 'scene' && String(b?.content || '').trim());
    const slugline = (sc?.slugline && String(sc.slugline).trim()) || String(firstSceneBlock?.content || '').trim();
    const hasAnyContent = Boolean(slugline) || blocks.some(b => String(b?.content || '').trim().length > 0);
    if (!hasAnyContent && scenesRaw.length === 1) return;

    const slugParts = parseSluglineParts(slugline);
    const sceneCharacters = new Set();
    const sceneNotes = [];

    // 1. Location & INT/EXT & DAY/NIGHT from slugline
    if (slugline) {
      const intExtLabel = slugParts.intExt === 'INT_EXT'
        ? 'INT./EXT.'
        : (slugParts.intExt === 'OTHER' ? 'UNSPECIFIED' : `${slugParts.intExt}.`);

      if (slugParts.location && slugParts.location !== 'UNSPECIFIED') {
        addItem({
          sceneId,
          sceneNumber,
          scenes: [sceneNumber],
          category: 'Locations',
          name: titleCase(slugParts.location),
          description: `${intExtLabel} · ${slugParts.timeOfDay}`,
          context: intExtLabel,
          lighting: slugParts.timeOfDay,
          locationStatus: 'Identified from Slugline',
          sourceBlockId: firstSceneBlock?.id || null,
          sourceBlockType: 'scene',
          sourceSnippet: slugline,
          extractionRule: 'PROD_LOC_SLUGLINE',
          extractionConfidence: slugParts.hasStandardPrefix ? 0.98 : 0.72,
          confidence: slugParts.hasStandardPrefix ? 0.98 : 0.72,
          status: 'Needs Review',
          isHumanConfirmed: false,
          provenance: 'deterministic_rule',
          uncertain: !slugParts.hasStandardPrefix || slugParts.timeOfDay === 'UNSPECIFIED'
        });
      }

      if (slugParts.todBucket === 'NIGHT') {
        sceneNotes.push({
          sceneNumber,
          sceneId,
          slugline,
          rule: 'NOTE_NIGHT_SHOOT',
          note: `Night sequence (${slugParts.timeOfDay}) — schedule night lighting / curfew check.`,
          sourceSnippet: slugline
        });
      }
      if (slugParts.intExt === 'EXT') {
        sceneNotes.push({
          sceneNumber,
          sceneId,
          slugline,
          rule: 'NOTE_EXTERIOR_WEATHER',
          note: 'Exterior shoot — verify weather cover set and sound conditions.',
          sourceSnippet: slugline
        });
      }
    }

    // 2. Blocks scan for Characters & Explicit Physical Elements & Notes
    let blockWordTotal = 0;
    for (const block of blocks) {
      const bType = block?.type || 'action';
      const content = String(block?.content || '').trim();
      if (!content) continue;
      blockWordTotal += content.split(/\s+/).length;

      // Cast from Character cue
      if (bType === 'character') {
        const cleanChar = cleanCharacterCue(content);
        if (cleanChar && cleanChar.length >= 2) {
          sceneCharacters.add(cleanChar);
          const isVoiceOnly = /\((V\.O\.|O\.S\.|O\.C\.|FILTERED)\)/i.test(content);
          addItem({
            sceneId,
            sceneNumber,
            scenes: [sceneNumber],
            category: 'Cast',
            name: titleCase(cleanChar),
            characterRole: isVoiceOnly ? 'Speaking (Off-Camera / V.O.)' : 'Speaking Role',
            description: isVoiceOnly ? 'Extracted from off-screen/V.O. cue' : 'Extracted from speaking character cue',
            castingStatus: 'Open / Unassigned',
            assignedActor: '',
            sourceBlockId: block?.id || null,
            sourceBlockType: bType,
            sourceSnippet: content,
            extractionRule: 'PROD_CAST_CUE',
            extractionConfidence: 0.96,
            confidence: 0.96,
            status: 'Needs Review',
            isHumanConfirmed: false,
            provenance: 'deterministic_rule',
            uncertain: false
          });
        }
      }

      // Explicit script notes [[...]] or note blocks
      if (bType === 'note' || /^\[\[.*\]\]$/.test(content)) {
        sceneNotes.push({
          sceneNumber,
          sceneId,
          slugline: slugline || `Scene ${sceneNumber}`,
          rule: 'NOTE_EXPLICIT_SCRIPT',
          note: content.replace(/^\[\[|\]\]$/g, '').trim(),
          sourceSnippet: content.slice(0, 140)
        });
      }

      // Gazetteer extraction strictly on physical description lines (action, shot, parenthetical)
      if (bType === 'action' || bType === 'shot' || bType === 'parenthetical' || bType === 'scene') {
        for (const [category, regex] of Object.entries(COMPILED_GAZETTEERS)) {
          regex.lastIndex = 0;
          let m;
          while ((m = regex.exec(content)) !== null) {
            const matchedPhrase = m[1];
            addItem({
              sceneId,
              sceneNumber,
              scenes: [sceneNumber],
              category,
              name: titleCase(matchedPhrase),
              description: `Explicitly referenced in ${bType} line: "${content.slice(0, 90)}${content.length > 90 ? '...' : ''}"`,
              sourceBlockId: block?.id || null,
              sourceBlockType: bType,
              sourceSnippet: content.slice(0, 160),
              extractionRule: `PROD_GAZETTEER_${category.toUpperCase().replace(/[^A-Z]/g, '_')}`,
              extractionConfidence: 0.65,
              confidence: 0.65,
              status: 'Needs Review',
              isHumanConfirmed: false,
              provenance: 'deterministic_rule',
              uncertain: true
            });
          }
        }
      }
    }

    if (sceneCharacters.size >= 4) {
      sceneNotes.push({
        sceneNumber,
        sceneId,
        slugline: slugline || `Scene ${sceneNumber}`,
        rule: 'NOTE_MULTI_CAST',
        note: `${sceneCharacters.size} speaking characters in scene — verify cast blocking & hair/makeup turnaround.`,
        sourceSnippet: [...sceneCharacters].slice(0, 6).join(', ')
      });
    }

    sceneNotes.forEach(n => notes.push(n));

    sceneSummaries.push({
      sceneId,
      sceneNumber,
      slugline: slugline || `SCENE ${sceneNumber}`,
      interiorExterior: slugParts.intExt,
      location: slugParts.location,
      dayNight: slugParts.timeOfDay,
      dayNightBucket: slugParts.todBucket,
      speakingCharacters: [...sceneCharacters],
      estPages: Number(Math.max(0.125, blockWordTotal / 180).toFixed(2)),
      productionNotes: sceneNotes
    });
  });

  const items = [...entityMap.values()].sort((a, b) => a.sceneNumber - b.sceneNumber || a.category.localeCompare(b.category) || a.name.localeCompare(b.name));
  const byCategory = {};
  for (const item of items) {
    byCategory[item.category] = (byCategory[item.category] || 0) + 1;
  }

  return {
    provenance: 'deterministic_rule_extraction',
    extractedAt: new Date().toISOString(),
    totalExtracted: items.length,
    uncertainCount: items.filter(i => i.uncertain).length,
    byCategory,
    items,
    sceneSummaries,
    productionNotes: notes
  };
}
