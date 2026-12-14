/**
 * SCRIPTORA — Screenplay-Aware Structural Diff & Three-Way Conflict Engine
 *
 * Pure ESM utility shared by Collaborators Review, Official History Comparison,
 * and Proposal Acceptance. Operates strictly on decrypted screenplay structures
 * on authorised clients.
 */

function normText(s) {
  return String(s ?? '').replace(/\r\n/g, '\n');
}

function normType(t) {
  return String(t || 'action').trim().toLowerCase();
}

function sceneHeadingOf(sc) {
  if (!sc) return 'UNTITLED SCENE';
  if (sc.slugline && String(sc.slugline).trim()) return String(sc.slugline).trim();
  if (sc.heading && String(sc.heading).trim()) return String(sc.heading).trim();
  const firstSceneBlock = (sc.blocks || []).find(b => normType(b.type) === 'scene');
  if (firstSceneBlock?.content) return String(firstSceneBlock.content).trim();
  return `SCENE ${sc.number || ''}`.trim();
}

function normalizeScenes(sp) {
  const raw = Array.isArray(sp?.scenes) ? sp.scenes : [];
  return raw.map((sc, sIdx) => ({
    id: sc?.id || null,
    number: sc?.number || sIdx + 1,
    heading: sceneHeadingOf(sc),
    slugline: sc?.slugline || sceneHeadingOf(sc),
    blocks: (Array.isArray(sc?.blocks) ? sc.blocks : []).map((b, bIdx) => ({
      id: b?.id || null,
      type: normType(b?.type),
      content: normText(b?.content),
      index: bIdx
    }))
  }));
}

/**
 * Computes a longest-common-subsequence alignment between two arrays using a key fn,
 * returning matched index pairs [{ aIdx, bIdx }].
 */
function lcsMatch(arrA, arrB, keyFn) {
  const n = arrA.length;
  const m = arrB.length;
  const dp = Array.from({ length: n + 1 }, () => new Array(m + 1).fill(0));
  for (let i = n - 1; i >= 0; i--) {
    const ka = keyFn(arrA[i], i);
    for (let j = m - 1; j >= 0; j--) {
      if (ka && ka === keyFn(arrB[j], j)) {
        dp[i][j] = 1 + dp[i + 1][j + 1];
      } else {
        dp[i][j] = Math.max(dp[i + 1][j], dp[i][j + 1]);
      }
    }
  }
  const pairs = [];
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    const ka = keyFn(arrA[i], i);
    const kb = keyFn(arrB[j], j);
    if (ka && ka === kb) {
      pairs.push({ aIdx: i, bIdx: j });
      i++;
      j++;
    } else if (dp[i + 1][j] >= dp[i][j + 1]) {
      i++;
    } else {
      j++;
    }
  }
  return pairs;
}

/**
 * Matches blocks between two scenes:
 * 1. Exact stable block.id match
 * 2. Exact (type + content) LCS match (handles repeated identical dialogue/character cues safely)
 * 3. Positional pairing for modified blocks (unmatched A[i] paired with unmatched B[j] in same gap)
 */
function alignBlocks(blocksA, blocksB) {
  const matchedA = new Map(); // aIdx -> bIdx
  const matchedB = new Map(); // bIdx -> aIdx

  // Pass 1: Stable IDs
  const bById = new Map();
  blocksB.forEach((b, idx) => {
    if (b.id) bById.set(b.id, idx);
  });
  blocksA.forEach((a, aIdx) => {
    if (a.id && bById.has(a.id)) {
      const bIdx = bById.get(a.id);
      matchedA.set(aIdx, bIdx);
      matchedB.set(bIdx, aIdx);
    }
  });

  // Pass 2: Unmatched blocks -> LCS on exact (type + content)
  const remA = blocksA.map((b, idx) => ({ b, idx })).filter(x => !matchedA.has(x.idx));
  const remB = blocksB.map((b, idx) => ({ b, idx })).filter(x => !matchedB.has(x.idx));
  const exactPairs = lcsMatch(remA, remB, x => `${x.b.type}::${x.b.content}`);
  for (const p of exactPairs) {
    const aIdx = remA[p.aIdx].idx;
    const bIdx = remB[p.bIdx].idx;
    matchedA.set(aIdx, bIdx);
    matchedB.set(bIdx, aIdx);
  }

  // Pass 3: Pair remaining unmatched blocks in the same relative gap as modifications
  const unA = blocksA.map((b, idx) => ({ b, idx })).filter(x => !matchedA.has(x.idx));
  const unB = blocksB.map((b, idx) => ({ b, idx })).filter(x => !matchedB.has(x.idx));

  // Build ordered diff entries
  const entries = [];
  const usedB = new Set();

  // Check for reordered exact/id matches: a match (aIdx -> bIdx) is reordered if its relative order inverted
  let lastMatchedB = -1;
  const reorderedA = new Set();
  for (let aIdx = 0; aIdx < blocksA.length; aIdx++) {
    if (!matchedA.has(aIdx)) continue;
    const bIdx = matchedA.get(aIdx);
    if (bIdx < lastMatchedB) {
      reorderedA.add(aIdx);
    } else {
      lastMatchedB = bIdx;
    }
  }

  let aCursor = 0;
  let bCursor = 0;
  while (aCursor < blocksA.length || bCursor < blocksB.length) {
    const aMatched = aCursor < blocksA.length && matchedA.has(aCursor);
    const bMatched = bCursor < blocksB.length && matchedB.has(bCursor);

    if (aCursor < blocksA.length && !aMatched && bCursor < blocksB.length && !bMatched) {
      // Both unmatched at same position -> modified block!
      const ba = blocksA[aCursor];
      const bb = blocksB[bCursor];
      entries.push({
        status: 'modified',
        blockId: bb.id || ba.id || `mod_${aCursor}_${bCursor}`,
        oldType: ba.type,
        newType: bb.type,
        type: bb.type,
        oldContent: ba.content,
        newContent: bb.content,
        oldIndex: aCursor,
        newIndex: bCursor
      });
      usedB.add(bCursor);
      aCursor++;
      bCursor++;
      continue;
    }

    if (aCursor < blocksA.length && !aMatched) {
      const ba = blocksA[aCursor];
      entries.push({
        status: 'deleted',
        blockId: ba.id || `del_${aCursor}`,
        oldType: ba.type,
        type: ba.type,
        oldContent: ba.content,
        newContent: '',
        oldIndex: aCursor,
        newIndex: null
      });
      aCursor++;
      continue;
    }

    if (bCursor < blocksB.length && !bMatched) {
      const bb = blocksB[bCursor];
      entries.push({
        status: 'added',
        blockId: bb.id || `add_${bCursor}`,
        newType: bb.type,
        type: bb.type,
        oldContent: '',
        newContent: bb.content,
        oldIndex: null,
        newIndex: bCursor
      });
      usedB.add(bCursor);
      bCursor++;
      continue;
    }

    // Both matched
    const ba = blocksA[aCursor];
    const targetBIdx = matchedA.get(aCursor);
    const bb = blocksB[targetBIdx];
    const textChanged = ba.content !== bb.content || ba.type !== bb.type;
    const isReordered = reorderedA.has(aCursor);

    if (textChanged) {
      entries.push({
        status: 'modified',
        blockId: bb.id || ba.id || `blk_${aCursor}`,
        oldType: ba.type,
        newType: bb.type,
        type: bb.type,
        oldContent: ba.content,
        newContent: bb.content,
        oldIndex: aCursor,
        newIndex: targetBIdx
      });
    } else if (isReordered) {
      entries.push({
        status: 'reordered',
        blockId: bb.id || ba.id || `blk_${aCursor}`,
        type: bb.type,
        oldContent: ba.content,
        newContent: bb.content,
        oldIndex: aCursor,
        newIndex: targetBIdx
      });
    } else {
      entries.push({
        status: 'unchanged',
        blockId: bb.id || ba.id || `blk_${aCursor}`,
        type: bb.type,
        oldContent: ba.content,
        newContent: bb.content,
        oldIndex: aCursor,
        newIndex: targetBIdx
      });
    }
    usedB.add(targetBIdx);
    aCursor++;
    while (bCursor < blocksB.length && usedB.has(bCursor)) {
      bCursor++;
    }
  }

  return entries;
}

function matchScenes(scenesA, scenesB) {
  const matchedA = new Map();
  const matchedB = new Map();

  // Pass 1: Match by stable scene ID
  const bById = new Map();
  scenesB.forEach((s, idx) => {
    if (s.id) bById.set(s.id, idx);
  });
  scenesA.forEach((sa, aIdx) => {
    if (sa.id && bById.has(sa.id)) {
      const bIdx = bById.get(sa.id);
      matchedA.set(aIdx, bIdx);
      matchedB.set(bIdx, aIdx);
    }
  });

  // Pass 2: Match remaining by normalized heading via LCS
  const remA = scenesA.map((s, idx) => ({ s, idx })).filter(x => !matchedA.has(x.idx));
  const remB = scenesB.map((s, idx) => ({ s, idx })).filter(x => !matchedB.has(x.idx));
  const hPairs = lcsMatch(remA, remB, x => x.s.heading.toUpperCase());
  for (const p of hPairs) {
    matchedA.set(remA[p.aIdx].idx, remB[p.bIdx].idx);
    matchedB.set(remB[p.bIdx].idx, remA[p.aIdx].idx);
  }

  // Detect reordered scenes
  let lastB = -1;
  const reorderedScenes = new Set();
  for (let aIdx = 0; aIdx < scenesA.length; aIdx++) {
    if (!matchedA.has(aIdx)) continue;
    const bIdx = matchedA.get(aIdx);
    if (bIdx < lastB) reorderedScenes.add(aIdx);
    else lastB = bIdx;
  }

  return { matchedA, matchedB, reorderedScenes };
}

export function diffScreenplays(baseSp, targetSp) {
  const scenesA = normalizeScenes(baseSp);
  const scenesB = normalizeScenes(targetSp);
  const { matchedA, matchedB, reorderedScenes } = matchScenes(scenesA, scenesB);

  const summary = {
    addedBlocks: 0,
    deletedBlocks: 0,
    modifiedBlocks: 0,
    reorderedBlocks: 0,
    affectedScenes: 0
  };
  const sceneDiffs = [];
  const usedB = new Set();

  for (let aIdx = 0; aIdx < scenesA.length; aIdx++) {
    const sa = scenesA[aIdx];
    if (!matchedA.has(aIdx)) {
      const blocks = sa.blocks.map((b, idx) => ({
        status: 'deleted',
        blockId: b.id || `del_${aIdx}_${idx}`,
        type: b.type,
        oldContent: b.content,
        newContent: '',
        oldIndex: idx,
        newIndex: null
      }));
      summary.deletedBlocks += blocks.length;
      summary.affectedScenes += 1;
      sceneDiffs.push({
        sceneKey: sa.id || `del_scene_${aIdx}`,
        sceneNumber: sa.number,
        heading: sa.heading,
        changeType: 'deleted',
        changeCount: blocks.length,
        oldIndex: aIdx,
        newIndex: null,
        blocks
      });
      continue;
    }

    const bIdx = matchedA.get(aIdx);
    usedB.add(bIdx);
    const sb = scenesB[bIdx];
    const blocks = alignBlocks(sa.blocks, sb.blocks);
    let added = 0;
    let deleted = 0;
    let modified = 0;
    let reordered = 0;
    for (const blk of blocks) {
      if (blk.status === 'added') added++;
      else if (blk.status === 'deleted') deleted++;
      else if (blk.status === 'modified') modified++;
      else if (blk.status === 'reordered') reordered++;
    }
    const isSceneReordered = reorderedScenes.has(aIdx);
    const totalChanges = added + deleted + modified + reordered + (isSceneReordered ? 1 : 0);
    summary.addedBlocks += added;
    summary.deletedBlocks += deleted;
    summary.modifiedBlocks += modified;
    summary.reorderedBlocks += reordered;
    if (totalChanges > 0) summary.affectedScenes += 1;

    let changeType = 'unchanged';
    if (added + deleted + modified + reordered > 0) changeType = 'modified';
    else if (isSceneReordered) changeType = 'reordered';

    sceneDiffs.push({
      sceneKey: sb.id || sa.id || `scene_${bIdx}`,
      sceneNumber: sb.number,
      heading: sb.heading,
      changeType,
      changeCount: totalChanges,
      oldIndex: aIdx,
      newIndex: bIdx,
      blocks
    });
  }

  for (let bIdx = 0; bIdx < scenesB.length; bIdx++) {
    if (usedB.has(bIdx)) continue;
    const sb = scenesB[bIdx];
    const blocks = sb.blocks.map((b, idx) => ({
      status: 'added',
      blockId: b.id || `add_${bIdx}_${idx}`,
      type: b.type,
      oldContent: '',
      newContent: b.content,
      oldIndex: null,
      newIndex: idx
    }));
    summary.addedBlocks += blocks.length;
    summary.affectedScenes += 1;
    sceneDiffs.push({
      sceneKey: sb.id || `add_scene_${bIdx}`,
      sceneNumber: sb.number,
      heading: sb.heading,
      changeType: 'added',
      changeCount: blocks.length,
      oldIndex: null,
      newIndex: bIdx,
      blocks
    });
  }

  sceneDiffs.sort((a, b) => (a.newIndex ?? 9999) - (b.newIndex ?? 9999) || (a.oldIndex ?? 0) - (b.oldIndex ?? 0));
  return { summary, scenes: sceneDiffs };
}

/**
 * Three-way structural merge:
 * A = baseSp (proposal base revision)
 * B = ownerSp (current official revision)
 * C = proposalSp (editor's submitted proposal)
 */
export function threeWayMergeScreenplays(baseSp, ownerSp, proposalSp) {
  const baseScenes = normalizeScenes(baseSp);
  const ownerScenes = normalizeScenes(ownerSp);
  const propScenes = normalizeScenes(proposalSp);

  const ownerDiff = diffScreenplays(baseSp, ownerSp);
  const propDiff = diffScreenplays(baseSp, proposalSp);

  // Fast path: if Owner has not changed anything since base, proposal applies cleanly!
  const ownerChanged =
    ownerDiff.summary.addedBlocks +
    ownerDiff.summary.deletedBlocks +
    ownerDiff.summary.modifiedBlocks +
    ownerDiff.summary.reorderedBlocks +
    ownerDiff.summary.affectedScenes;

  if (ownerChanged === 0) {
    return {
      mergedScreenplay: {
        ...(proposalSp || {}),
        scenes: propScenes.map(s => ({
          id: s.id || `scene-${s.number}`,
          number: s.number,
          slugline: s.slugline,
          blocks: s.blocks.map(b => ({ ...(b.id ? { id: b.id } : {}), type: b.type, content: b.content }))
        }))
      },
      conflicts: [],
      autoMergedCount: propDiff.summary.addedBlocks + propDiff.summary.deletedBlocks + propDiff.summary.modifiedBlocks,
      summary: propDiff.summary
    };
  }

  // Three-way merge per scene (preserving Owner's scene ordering when scenes are reordered)
  const { matchedA: ownMatch, matchedB: ownMatchRev } = matchScenes(baseScenes, ownerScenes);
  const { matchedA: propMatch } = matchScenes(baseScenes, propScenes);

  const mergedScenes = [];
  const conflicts = [];
  let autoMergedCount = 0;

  const mergeMatchedBaseScene = (i) => {
    const baseSc = baseScenes[i];
    const ownIdx = ownMatch.get(i);
    const propIdx = propMatch.get(i);
    const ownSc = ownIdx !== undefined ? ownerScenes[ownIdx] : null;
    const propSc = propIdx !== undefined ? propScenes[propIdx] : null;

    if (!ownSc && !propSc) return;
    if (!ownSc && propSc) {
      const propEdits = alignBlocks(baseSc.blocks, propSc.blocks).some(b => b.status !== 'unchanged');
      if (propEdits) {
        const conflictId = `conf_scene_${i}`;
        conflicts.push({
          conflictId,
          sceneKey: baseSc.id || `scene_${i}`,
          sceneHeading: baseSc.heading,
          blockId: null,
          type: 'scene_delete_vs_edit',
          original: { type: 'scene', content: baseSc.heading },
          ownerVersion: { type: 'deleted', content: '(Scene deleted by Owner)', deleted: true },
          proposalVersion: { type: 'scene', content: propSc.heading },
          _propScene: propSc
        });
        mergedScenes.push({
          _sceneConflictId: conflictId,
          id: propSc.id || baseSc.id || `scene-${i + 1}`,
          number: mergedScenes.length + 1,
          slugline: propSc.slugline,
          blocks: []
        });
      }
      return;
    }
    if (ownSc && !propSc) {
      const ownEdits = alignBlocks(baseSc.blocks, ownSc.blocks).some(b => b.status !== 'unchanged');
      if (ownEdits) {
        const conflictId = `conf_scene_${i}`;
        conflicts.push({
          conflictId,
          sceneKey: baseSc.id || `scene_${i}`,
          sceneHeading: ownSc.heading,
          blockId: null,
          type: 'scene_edit_vs_delete',
          original: { type: 'scene', content: baseSc.heading },
          ownerVersion: { type: 'scene', content: ownSc.heading },
          proposalVersion: { type: 'deleted', content: '(Scene deleted in Proposal)', deleted: true },
          _ownerScene: ownSc
        });
        mergedScenes.push({
          _sceneConflictId: conflictId,
          id: ownSc.id || baseSc.id || `scene-${i + 1}`,
          number: mergedScenes.length + 1,
          slugline: ownSc.slugline,
          blocks: ownSc.blocks.map(b => ({ ...(b.id ? { id: b.id } : {}), type: b.type, content: b.content }))
        });
      } else {
        autoMergedCount++;
      }
      return;
    }

    // Both ownSc and propSc exist: merge blocks relative to baseSc
    const ownBlocksDiff = alignBlocks(baseSc.blocks, ownSc.blocks);
    const propBlocksDiff = alignBlocks(baseSc.blocks, propSc.blocks);

    const ownByOldIdx = new Map();
    const ownAdditionsAfter = new Map();
    let lastOwnOld = -1;
    for (const d of ownBlocksDiff) {
      if (d.oldIndex !== null) {
        ownByOldIdx.set(d.oldIndex, d);
        lastOwnOld = d.oldIndex;
      } else if (d.status === 'added') {
        const arr = ownAdditionsAfter.get(lastOwnOld) || [];
        arr.push({ id: d.blockId, type: d.type, content: d.newContent });
        ownAdditionsAfter.set(lastOwnOld, arr);
      }
    }

    const propByOldIdx = new Map();
    const propAdditionsAfter = new Map();
    let lastPropOld = -1;
    for (const d of propBlocksDiff) {
      if (d.oldIndex !== null) {
        propByOldIdx.set(d.oldIndex, d);
        lastPropOld = d.oldIndex;
      } else if (d.status === 'added') {
        const arr = propAdditionsAfter.get(lastPropOld) || [];
        arr.push({ id: d.blockId, type: d.type, content: d.newContent });
        propAdditionsAfter.set(lastPropOld, arr);
      }
    }

    const mergedBlocks = [];
    const pushAdditions = (afterIdx) => {
      for (const b of (ownAdditionsAfter.get(afterIdx) || [])) mergedBlocks.push(b);
      for (const b of (propAdditionsAfter.get(afterIdx) || [])) {
        mergedBlocks.push(b);
        autoMergedCount++;
      }
    };

    pushAdditions(-1);
    for (let bIdx = 0; bIdx < baseSc.blocks.length; bIdx++) {
      const baseB = baseSc.blocks[bIdx];
      const od = ownByOldIdx.get(bIdx);
      const pd = propByOldIdx.get(bIdx);
      const oChanged = od && od.status !== 'unchanged';
      const pChanged = pd && pd.status !== 'unchanged';

      if (!oChanged && !pChanged) {
        mergedBlocks.push({ ...(baseB.id ? { id: baseB.id } : {}), type: baseB.type, content: baseB.content });
      } else if (oChanged && !pChanged) {
        if (od.status !== 'deleted') {
          mergedBlocks.push({ ...(od.blockId ? { id: od.blockId } : {}), type: od.newType || od.type, content: od.newContent });
        }
      } else if (!oChanged && pChanged) {
        autoMergedCount++;
        if (pd.status !== 'deleted') {
          mergedBlocks.push({ ...(pd.blockId ? { id: pd.blockId } : {}), type: pd.newType || pd.type, content: pd.newContent });
        }
      } else {
        const sameStatus = od.status === pd.status;
        const sameText = od.newContent === pd.newContent && (od.newType || od.type) === (pd.newType || pd.type);
        if (sameStatus && sameText) {
          if (od.status !== 'deleted') {
            mergedBlocks.push({ ...(od.blockId ? { id: od.blockId } : {}), type: od.newType || od.type, content: od.newContent });
          }
        } else {
          const conflictId = `conf_${i}_${bIdx}`;
          conflicts.push({
            conflictId,
            sceneIndex: mergedScenes.length,
            blockIndex: mergedBlocks.length,
            sceneKey: baseSc.id || `scene_${i}`,
            sceneHeading: ownSc.heading,
            blockId: baseB.id || `blk_${i}_${bIdx}`,
            type: 'block_conflict',
            original: { type: baseB.type, content: baseB.content },
            ownerVersion: { type: od.status === 'deleted' ? 'deleted' : (od.newType || od.type), content: od.status === 'deleted' ? '(Deleted by Owner)' : od.newContent, deleted: od.status === 'deleted' },
            proposalVersion: { type: pd.status === 'deleted' ? 'deleted' : (pd.newType || pd.type), content: pd.status === 'deleted' ? '(Deleted in Proposal)' : pd.newContent, deleted: pd.status === 'deleted' }
          });
          mergedBlocks.push({
            ...(od.blockId ? { id: od.blockId } : {}),
            type: od.status === 'deleted' ? baseB.type : (od.newType || od.type),
            content: od.status === 'deleted' ? '' : od.newContent,
            _conflictId: conflictId
          });
        }
      }
      pushAdditions(bIdx);
    }

    mergedScenes.push({
      id: ownSc.id || propSc.id || `scene-${i + 1}`,
      number: mergedScenes.length + 1,
      slugline: ownSc.slugline || propSc.slugline,
      blocks: mergedBlocks
    });
  };

  // Walk in Owner's scene order so reordered scenes stay in Owner's order,
  // while still processing base scenes deleted by Owner (for scene_delete_vs_edit).
  const processedBase = new Set();
  for (let ownIdx = 0; ownIdx < ownerScenes.length; ownIdx++) {
    if (ownMatchRev.has(ownIdx)) {
      const baseIdx = ownMatchRev.get(ownIdx);
      processedBase.add(baseIdx);
      mergeMatchedBaseScene(baseIdx);
    } else {
      const sc = ownerScenes[ownIdx];
      mergedScenes.push({
        id: sc.id || `scene-${mergedScenes.length + 1}`,
        number: mergedScenes.length + 1,
        slugline: sc.slugline,
        blocks: sc.blocks.map(b => ({ ...(b.id ? { id: b.id } : {}), type: b.type, content: b.content }))
      });
    }
  }
  for (let baseIdx = 0; baseIdx < baseScenes.length; baseIdx++) {
    if (!processedBase.has(baseIdx)) {
      mergeMatchedBaseScene(baseIdx);
    }
  }

  // Append newly added scenes from Proposal
  const usedPropSet = new Set([...propMatch.values()]);
  propScenes.forEach((sc, idx) => {
    if (!usedPropSet.has(idx)) {
      autoMergedCount += sc.blocks.length;
      mergedScenes.push({
        id: sc.id || `scene-${mergedScenes.length + 1}`,
        number: mergedScenes.length + 1,
        slugline: sc.slugline,
        blocks: sc.blocks.map(b => ({ ...(b.id ? { id: b.id } : {}), type: b.type, content: b.content }))
      });
    }
  });

  const mergedScreenplay = {
    ...(ownerSp || {}),
    scenes: mergedScenes.map((s, idx) => ({ ...s, number: idx + 1 }))
  };
  const finalDiff = diffScreenplays(ownerSp, mergedScreenplay);

  return {
    mergedScreenplay,
    conflicts,
    autoMergedCount,
    summary: finalDiff.summary
  };
}

export function applyConflictResolutions(mergeResult, resolutions = {}) {
  const sp = JSON.parse(JSON.stringify(mergeResult.mergedScreenplay));
  const confById = new Map((mergeResult.conflicts || []).map(c => [c.conflictId, c]));

  const resolvedScenes = [];
  for (const sc of (sp.scenes || [])) {
    if (sc._sceneConflictId) {
      const c = confById.get(sc._sceneConflictId);
      const choice = resolutions[sc._sceneConflictId] || 'owner';
      if (c?.type === 'scene_delete_vs_edit') {
        if ((choice === 'proposal' || choice === 'both') && c._propScene) {
          resolvedScenes.push({
            id: c._propScene.id || sc.id,
            number: resolvedScenes.length + 1,
            slugline: c._propScene.slugline,
            blocks: (c._propScene.blocks || []).map(b => ({ ...(b.id ? { id: b.id } : {}), type: b.type, content: b.content }))
          });
        }
      } else if (c?.type === 'scene_edit_vs_delete') {
        if ((choice === 'owner' || choice === 'both') && c._ownerScene) {
          resolvedScenes.push({
            id: c._ownerScene.id || sc.id,
            number: resolvedScenes.length + 1,
            slugline: c._ownerScene.slugline,
            blocks: (c._ownerScene.blocks || []).map(b => ({ ...(b.id ? { id: b.id } : {}), type: b.type, content: b.content }))
          });
        }
      }
      continue;
    }

    const nextBlocks = [];
    for (const blk of (sc.blocks || [])) {
      if (!blk._conflictId) {
        nextBlocks.push(blk);
        continue;
      }
      const c = confById.get(blk._conflictId);
      const choice = resolutions[blk._conflictId] || 'owner';
      if (choice === 'owner') {
        if (!c?.ownerVersion?.deleted) {
          nextBlocks.push({ ...(blk.id ? { id: blk.id } : {}), type: c.ownerVersion.type, content: c.ownerVersion.content });
        }
      } else if (choice === 'proposal') {
        if (!c?.proposalVersion?.deleted) {
          nextBlocks.push({ ...(blk.id ? { id: blk.id } : {}), type: c.proposalVersion.type, content: c.proposalVersion.content });
        }
      } else if (choice === 'both') {
        if (!c?.ownerVersion?.deleted) {
          nextBlocks.push({ ...(blk.id ? { id: blk.id } : {}), type: c.ownerVersion.type, content: c.ownerVersion.content });
        }
        if (!c?.proposalVersion?.deleted) {
          nextBlocks.push({ type: c.proposalVersion.type, content: c.proposalVersion.content });
        }
      }
    }
    sc.blocks = nextBlocks;
    sc.number = resolvedScenes.length + 1;
    resolvedScenes.push(sc);
  }
  sp.scenes = resolvedScenes;
  return sp;
}
