/**
 * SCRIPTORA — Phase 6.4 Advanced Deterministic Screenplay Intelligence
 *
 * Pure-JavaScript, zero-ML, evidence-backed analytical layer shared identically
 * between backend and frontend. Never modifies screenplay content and never
 * fabricates psychological, thematic, or commercial quality scores.
 */

import { cleanCharacterCue, isValidCharacterCue } from './characterCueUtils.js';

const STOPWORDS = new Set([
  'the', 'and', 'for', 'that', 'with', 'this', 'from', 'have', 'they', 'what',
  'when', 'where', 'which', 'will', 'would', 'there', 'their', 'about', 'into',
  'your', 'just', 'like', 'know', 'then', 'them', 'some', 'time', 'only', 'over',
  'back', 'here', 'been', 'more', 'than', 'were', 'when', 'into', 'down', 'away',
  'around', 'through', 'before', 'after', 'still', 'right', 'look', 'looks', 'into'
]);

function countWordsSimple(text) {
  const s = String(text || '').trim();
  return s ? s.split(/\s+/).length : 0;
}

function levenshtein(a, b) {
  const s1 = String(a || '');
  const s2 = String(b || '');
  if (s1 === s2) return 0;
  if (!s1.length) return s2.length;
  if (!s2.length) return s1.length;
  const prev = Array.from({ length: s2.length + 1 }, (_, i) => i);
  for (let i = 1; i <= s1.length; i++) {
    let curr = [i];
    for (let j = 1; j <= s2.length; j++) {
      const cost = s1[i - 1] === s2[j - 1] ? 0 : 1;
      curr[j] = Math.min(curr[j - 1] + 1, prev[j] + 1, prev[j - 1] + cost);
    }
    for (let j = 0; j <= s2.length; j++) prev[j] = curr[j];
  }
  return prev[s2.length];
}

function cleanCue(raw) {
  if (!isValidCharacterCue(raw)) return '';
  return cleanCharacterCue(raw);
}

export function computeAdvancedIntelligence(screenplay, baseMetrics = {}) {
  const scenes = Array.isArray(screenplay?.scenes) ? screenplay.scenes : [];
  const totalScenes = scenes.length;
  if (totalScenes === 0) {
    return {
      schemaVersion: 'phase6.4-deterministic-1.0',
      evidenceFindings: [],
      structureAnalysis: { hasExplicitActs: false, acts: [], note: 'Empty screenplay.' },
      characterIntelligence: { profiles: [], coOccurrencePairs: [], participationNotes: [] },
      dialogueIntelligence: { characterPatterns: [], repeatedPhrases: [], dialogueHeavyScenes: [], dialogueLightScenes: [] },
      continuityIntelligence: { locationVariants: [], propTracking: [], timelineNotes: [] },
      recurringElements: { disclaimer: 'Textual repetition only; does not establish theme or authorial intent.', topSceneTerms: [] }
    };
  }

  // 1. Explicit Act / Sequence Detection
  const explicitActs = [];
  let currentAct = null;
  scenes.forEach((sc, idx) => {
    const sNum = sc.sceneNumber || idx + 1;
    const blocks = Array.isArray(sc.blocks) ? sc.blocks : [];
    for (const blk of blocks) {
      const txt = String(blk?.content || '').trim();
      if (
        blk?.type === 'act' ||
        /^(ACT\s+[IVX0-9]+|SEQUENCE\s+[A-Z0-9]+|TEASER|COLD\s+OPEN|TAG|PART\s+[IVX0-9]+)\b/i.test(txt)
      ) {
        currentAct = {
          label: txt.slice(0, 60).toUpperCase(),
          startScene: sNum,
          endScene: sNum,
          sceneCount: 0,
          wordCount: 0
        };
        explicitActs.push(currentAct);
      }
    }
    const scWords = blocks.reduce((acc, b) => acc + countWordsSimple(b?.content), 0);
    if (currentAct) {
      currentAct.endScene = sNum;
      currentAct.sceneCount += 1;
      currentAct.wordCount += scWords;
    }
  });

  const structureAnalysis = {
    hasExplicitActs: explicitActs.length > 0,
    acts: explicitActs,
    confidenceLabel: explicitActs.length > 0 ? 'Measured' : 'Heuristic',
    note: explicitActs.length > 0
      ? `Detected ${explicitActs.length} explicit act/sequence marker(s) in screenplay blocks.`
      : 'No explicit ACT/SEQUENCE markers found. Use positional quartiles as a structural guide rather than definitive act boundaries.'
  };

  // 2. Character Profiles, Co-Occurrence & Dialogue Patterns
  const charMap = new Map();
  const coOccurMap = new Map();
  const scenePropMentions = new Map();
  const locationMap = new Map();
  const termSceneMap = new Map();
  const sceneDialogueList = [];

  scenes.forEach((sc, idx) => {
    const sNum = sc.sceneNumber || idx + 1;
    const sId = sc.id || `scene-${sNum}`;
    const heading = String(sc.heading || sc.slugline || '').trim();
    const locMatch = heading.replace(/^(INT\.\/EXT\.|I\/E\.|INT\.|EXT\.|EST\.)\s*/i, '').split(/\s+-\s+/)[0].trim().toUpperCase();
    if (locMatch) {
      if (!locationMap.has(locMatch)) locationMap.set(locMatch, []);
      locationMap.get(locMatch).push(sNum);
    }

    const blocks = Array.isArray(sc.blocks) ? sc.blocks : [];
    const presentChars = new Set();
    let activeSpeaker = null;
    let scDialogueWords = 0;
    let scActionWords = 0;
    const sceneTerms = new Set();

    for (const blk of blocks) {
      const bType = String(blk?.type || '').toLowerCase();
      const txt = String(blk?.content || '').trim();
      if (!txt) continue;

      // Collect non-stopword content terms for exploratory repetition
      const tokens = txt.toLowerCase().replace(/[^\p{L}\p{N}\s'-]/gu, ' ').split(/\s+/).filter(w => w.length >= 4 && !STOPWORDS.has(w));
      for (const tok of tokens) sceneTerms.add(tok);

      if (bType === 'character') {
        const cname = cleanCue(txt);
        if (cname) {
          activeSpeaker = cname;
          presentChars.add(cname);
          if (!charMap.has(cname)) {
            charMap.set(cname, {
              name: cname,
              scenes: new Set(),
              dialogueBlocks: 0,
              dialogueWords: 0,
              questions: 0,
              exclamations: 0,
              vocab: new Set(),
              bigrams: new Map(),
              longestBlock: { words: 0, sceneNumber: sNum, sceneId: sId, excerpt: '' }
            });
          }
          charMap.get(cname).scenes.add(sNum);
        } else {
          activeSpeaker = null;
        }
      } else if (bType === 'dialogue' && activeSpeaker) {
        const wc = countWordsSimple(txt);
        scDialogueWords += wc;
        const cEntry = charMap.get(activeSpeaker);
        if (cEntry) {
          cEntry.dialogueBlocks += 1;
          cEntry.dialogueWords += wc;
          if (txt.includes('?')) cEntry.questions += 1;
          if (txt.includes('!')) cEntry.exclamations += 1;
          if (wc > cEntry.longestBlock.words) {
            cEntry.longestBlock = {
              words: wc,
              sceneNumber: sNum,
              sceneId: sId,
              excerpt: txt.slice(0, 140)
            };
          }
          const dWords = txt.toLowerCase().replace(/[^\p{L}\p{N}\s'-]/gu, ' ').split(/\s+/).filter(Boolean);
          for (let i = 0; i < dWords.length; i++) {
            cEntry.vocab.add(dWords[i]);
            if (i + 1 < dWords.length) {
              const bg = `${dWords[i]} ${dWords[i + 1]}`;
              if (!STOPWORDS.has(dWords[i]) || !STOPWORDS.has(dWords[i + 1])) {
                cEntry.bigrams.set(bg, (cEntry.bigrams.get(bg) || 0) + 1);
              }
            }
          }
        }
      } else if (bType === 'action' || bType === 'text') {
        scActionWords += countWordsSimple(txt);
        activeSpeaker = null;
      } else if (bType !== 'parenthetical') {
        activeSpeaker = null;
      }
    }

    for (const tok of sceneTerms) {
      if (!termSceneMap.has(tok)) termSceneMap.set(tok, []);
      termSceneMap.get(tok).push(sNum);
    }

    sceneDialogueList.push({
      sceneNumber: sNum,
      sceneId: sId,
      heading: heading || `Scene ${sNum}`,
      dialogueWords: scDialogueWords,
      actionWords: scActionWords
    });

    const sortedChars = [...presentChars].sort();
    for (let i = 0; i < sortedChars.length; i++) {
      for (let j = i + 1; j < sortedChars.length; j++) {
        const key = `${sortedChars[i]}|||${sortedChars[j]}`;
        if (!coOccurMap.has(key)) coOccurMap.set(key, []);
        coOccurMap.get(key).push(sNum);
      }
    }
  });

  const totalDialogueWordsAll = [...charMap.values()].reduce((a, c) => a + c.dialogueWords, 0);

  const profiles = [...charMap.values()]
    .map(c => {
      const sortedScenes = [...c.scenes].sort((a, b) => a - b);
      let maxGap = 0;
      for (let i = 1; i < sortedScenes.length; i++) {
        const gap = sortedScenes[i] - sortedScenes[i - 1] - 1;
        if (gap > maxGap) maxGap = gap;
      }
      return {
        name: c.name,
        appearancesCount: sortedScenes.length,
        firstScene: sortedScenes[0] || null,
        lastScene: sortedScenes[sortedScenes.length - 1] || null,
        scenes: sortedScenes,
        longestAbsenceGapScenes: maxGap,
        dialogueLines: c.dialogueBlocks,
        dialogueWords: c.dialogueWords,
        dialogueSharePct: totalDialogueWordsAll > 0 ? Number(((c.dialogueWords / totalDialogueWordsAll) * 100).toFixed(1)) : 0,
        avgWordsPerBlock: c.dialogueBlocks > 0 ? Number((c.dialogueWords / c.dialogueBlocks).toFixed(1)) : 0,
        questionRate: c.dialogueBlocks > 0 ? Number((c.questions / c.dialogueBlocks).toFixed(2)) : 0,
        exclamationRate: c.dialogueBlocks > 0 ? Number((c.exclamations / c.dialogueBlocks).toFixed(2)) : 0,
        lexicalDiversityTTR: c.dialogueWords >= 40 ? Number((c.vocab.size / c.dialogueWords).toFixed(3)) : null,
        longestBlock: c.longestBlock,
        topRepeatedBigrams: [...c.bigrams.entries()]
          .filter(([, cnt]) => cnt >= 3)
          .sort((a, b) => b[1] - a[1])
          .slice(0, 5)
          .map(([phrase, count]) => ({ phrase, count }))
      };
    })
    .sort((a, b) => b.dialogueWords - a.dialogueWords || b.appearancesCount - a.appearancesCount);

  const coOccurrencePairs = [...coOccurMap.entries()]
    .map(([key, scNums]) => {
      const [charA, charB] = key.split('|||');
      return {
        charA,
        charB,
        sharedSceneCount: scNums.length,
        sharedScenes: scNums
      };
    })
    .sort((a, b) => b.sharedSceneCount - a.sharedSceneCount)
    .slice(0, 20);

  // 3. Location Heading Variant Detection (Levenshtein <= 2)
  const locKeys = [...locationMap.keys()];
  const locationVariants = [];
  for (let i = 0; i < locKeys.length; i++) {
    for (let j = i + 1; j < locKeys.length; j++) {
      const a = locKeys[i];
      const b = locKeys[j];
      if (a.length >= 5 && b.length >= 5 && levenshtein(a, b) <= 2) {
        locationVariants.push({
          locationA: a,
          scenesA: locationMap.get(a),
          locationB: b,
          scenesB: locationMap.get(b)
        });
      }
    }
  }

  // 4. Exploratory Recurring Elements
  const minSceneThreshold = totalScenes >= 6 ? 3 : Math.min(2, totalScenes);
  const topSceneTerms = [...termSceneMap.entries()]
    .filter(([, scNums]) => scNums.length >= minSceneThreshold)
    .sort((a, b) => b[1].length - a[1].length)
    .slice(0, 15)
    .map(([term, scNums]) => ({ term, sceneCount: scNums.length, scenes: scNums }));

  // 5. Standardized 12-Field Evidence-Backed Findings
  const evidenceFindings = [];

  for (const lv of locationVariants.slice(0, 5)) {
    evidenceFindings.push({
      id: `loc_var_${lv.locationA}_${lv.locationB}`,
      title: 'Possible location heading naming variation',
      explanation: `"${lv.locationA}" and "${lv.locationB}" differ by <= 2 characters.`,
      severity: 'WARNING',
      category: 'Continuity',
      evidence: `Found "${lv.locationA}" in scene(s) ${lv.scenesA.join(', ')} and "${lv.locationB}" in scene(s) ${lv.scenesB.join(', ')}.`,
      sceneNumber: lv.scenesB[0],
      sceneId: scenes[lv.scenesB[0] - 1]?.id || null,
      character: null,
      excerpt: `${lv.locationA} vs ${lv.locationB}`,
      derivation: 'Levenshtein edit-distance <= 2 across parsed scene heading locations.',
      confidenceLabel: 'Needs Review',
      limitations: 'Two distinct locations with similar names (e.g., PIER 1 vs PIER 2) may be intentional.',
      suggestedQuestion: 'Should these two headings use the same location name?'
    });
  }

  for (const p of profiles) {
    if (totalScenes >= 8 && p.longestAbsenceGapScenes >= 5) {
      evidenceFindings.push({
        id: `char_gap_${p.name}`,
        title: `Extended absence for ${p.name}`,
        explanation: `${p.name} has a ${p.longestAbsenceGapScenes}-scene gap between appearances.`,
        severity: 'INFO',
        category: 'Character Participation',
        evidence: `${p.name} appears in ${p.appearancesCount} scene(s) (${p.scenes.join(', ')}), with a ${p.longestAbsenceGapScenes}-scene gap.`,
        sceneNumber: p.firstScene,
        sceneId: scenes[(p.firstScene || 1) - 1]?.id || null,
        character: p.name,
        excerpt: `Appearances: Scenes ${p.scenes.join(', ')}`,
        derivation: 'Calculated maximum consecutive scene index gap between speaking cues.',
        confidenceLabel: 'Measured',
        limitations: 'Non-speaking background appearances in action lines are not counted unless a speaking cue occurs.',
        suggestedQuestion: `Is ${p.name}'s absence intentional for this section?`
      });
    }
    if (p.topRepeatedBigrams.length > 0) {
      const topBg = p.topRepeatedBigrams[0];
      evidenceFindings.push({
        id: `rep_phrase_${p.name}`,
        title: `Repeated dialogue phrase for ${p.name}`,
        explanation: `${p.name} repeats "${topBg.phrase}" ${topBg.count} times across dialogue blocks.`,
        severity: 'INFO',
        category: 'Dialogue Patterns',
        evidence: `Phrase "${topBg.phrase}" counted ${topBg.count} times in ${p.dialogueLines} dialogue blocks.`,
        sceneNumber: p.firstScene,
        sceneId: scenes[(p.firstScene || 1) - 1]?.id || null,
        character: p.name,
        excerpt: `"${topBg.phrase}" (${topBg.count}x)`,
        derivation: 'Exact bigram frequency count across non-stopword dialogue tokens.',
        confidenceLabel: 'Measured',
        limitations: 'Catchphrases or deliberate verbal motifs are intentional and not errors.',
        suggestedQuestion: `Is "${topBg.phrase}" an intentional verbal motif for ${p.name}?`
      });
    }
  }

  const dialogueHeavyScenes = [...sceneDialogueList]
    .filter(s => s.dialogueWords >= 40 && s.dialogueWords > s.actionWords * 2)
    .sort((a, b) => b.dialogueWords - a.dialogueWords)
    .slice(0, 5);
  const dialogueLightScenes = [...sceneDialogueList]
    .filter(s => s.actionWords >= 25 && s.dialogueWords === 0)
    .slice(0, 5);

  return {
    schemaVersion: 'phase6.4-deterministic-1.0',
    evidenceFindings,
    structureAnalysis,
    characterIntelligence: {
      profiles,
      coOccurrencePairs,
      limitation: 'Scene co-occurrence reflects shared speaking scenes only; does not infer relationship sentiment.'
    },
    dialogueIntelligence: {
      characterPatterns: profiles.map(p => ({
        name: p.name,
        dialogueLines: p.dialogueLines,
        dialogueWords: p.dialogueWords,
        avgWordsPerBlock: p.avgWordsPerBlock,
        questionRate: p.questionRate,
        exclamationRate: p.exclamationRate,
        lexicalDiversityTTR: p.lexicalDiversityTTR,
        longestBlock: p.longestBlock,
        topRepeatedBigrams: p.topRepeatedBigrams
      })),
      dialogueHeavyScenes,
      dialogueLightScenes,
      limitation: 'Vocabulary TTR requires >= 40 dialogue words and does not measure artistic voice quality.'
    },
    continuityIntelligence: {
      locationVariants,
      timelineNote: 'Day/Night shifts and flashbacks may be intentional; review flagged scenes manually.'
    },
    recurringElements: {
      confidenceLabel: 'Heuristic',
      disclaimer: 'Exploratory textual repetition across scenes only. Repetition does not prove a theme or symbol.',
      topSceneTerms
    }
  };
}
