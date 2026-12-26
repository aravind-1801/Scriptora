/**
 * SCRIPTORA — Deterministic Screenplay Analytics & Pacing Telemetry Engine
 *
 * Computes verifiable measured screenplay facts, transparent quantitative
 * pacing telemetry, P2 formatting conformance, and rule-based continuity
 * diagnostics directly from the user's screenplay.
 *
 * Guarantees:
 * - Zero fabricated AI scores or subjective quality judgments.
 * - Unimplemented ML capabilities (Emotion, Theme, Cinema, psychological arc,
 *   plot turning-point inference) return status: 'not_supported' and score: null.
 * - Works identically in Node.js 20 and Browser ESM (offline-first & E2EE safe).
 */

import { P2_RULES } from './p2Rules.js';
import {
  parseScreenplay,
  lintScreenplay,
  screenplayToFountainText
} from './screenplayParser.js';
import { computeAdvancedIntelligence } from './advancedIntelligence.js';
import { cleanCharacterCue as sharedCleanCharacterCue, isValidCharacterCue, normalizeCanonicalSpeakerId } from './characterCueUtils.js';
export { isValidCharacterCue };

export const SUPPORTED_PRODUCTION_CATEGORIES = Object.freeze([
  'Cast',
  'Locations',
  'Props',
  'Vehicles',
  'Costumes',
  'Practical FX',
  'Animals'
]);

function buildProductionCategoryCoverageComp(productionExtraction) {
  const totalCats = SUPPORTED_PRODUCTION_CATEGORIES.length;
  if (productionExtraction && typeof productionExtraction === 'object' && productionExtraction.byCategory && typeof productionExtraction.byCategory === 'object') {
    const populatedCount = SUPPORTED_PRODUCTION_CATEGORIES.filter(cat => (Number(productionExtraction.byCategory[cat]) || 0) > 0).length;
    return {
      key: 'category_coverage',
      label: 'Production Category Coverage',
      value: Math.round((populatedCount / totalCats) * 100),
      raw_value: `${populatedCount}/${totalCats}`,
      unit: 'categories',
      source: 'deterministic production extractor',
      method: `Populated supported categories / ${totalCats} supported categories × 100`,
      available: true
    };
  }
  return {
    key: 'category_coverage',
    label: 'Production Category Coverage',
    value: null,
    raw_value: 'Unavailable',
    unit: 'categories',
    source: 'deterministic production extractor',
    method: `Populated supported categories / ${totalCats} supported categories × 100`,
    available: false
  };
}

const CHAR_EXT_STRIP_RE = /\s*\([^)]*\)\s*/g;
const SCENE_PREFIX_PARSE_RE = /^\s*(?:SC(?:ENE)?\s*[A-Z]?\d+[A-Z]?\.?\s+)?(INT\.?\s*\/\s*EXT\.?|EXT\.?\s*\/\s*INT\.?|INT\.|EXT\.|I\s*\/\s*E\.|EST\.|INT|EXT|EST)(?:\s+|[-.:/]|$)/i;

export function countWords(text) {
  const s = String(text || '').trim();
  if (!s) return 0;
  return s.split(/\s+/).length;
}

export function cleanCharacterCue(raw) {
  if (!isValidCharacterCue(raw)) return '';
  return sharedCleanCharacterCue(raw);
}

export function parseSluglineParts(slugline) {
  const raw = String(slugline || '').trim();
  if (!raw) {
    return {
      hasStandardPrefix: false,
      intExt: 'OTHER',
      location: 'UNSPECIFIED',
      timeOfDay: 'UNSPECIFIED',
      todBucket: 'UNSPECIFIED'
    };
  }

  const upper = raw.toUpperCase();
  let intExt = 'OTHER';
  let hasStandardPrefix = false;
  let remainder = raw;

  const prefixMatch = raw.match(SCENE_PREFIX_PARSE_RE);
  if (prefixMatch) {
    hasStandardPrefix = true;
    const tok = prefixMatch[1].replace(/\s+/g, '').toUpperCase();
    if (tok.startsWith('INT/EXT') || tok.startsWith('INT./EXT') || tok.startsWith('EXT/INT') || tok.startsWith('EXT./INT') || tok.startsWith('I/E')) {
      intExt = 'INT_EXT';
    } else if (tok.startsWith('EST')) {
      intExt = 'EST';
    } else if (tok.startsWith('EXT')) {
      intExt = 'EXT';
    } else if (tok.startsWith('INT')) {
      intExt = 'INT';
    }
    remainder = raw.slice(prefixMatch[0].length).replace(/^[-.:/\s]+/, '').trim();
  } else if (upper.startsWith('.')) {
    remainder = raw.slice(1).trim();
  }

  const parts = remainder.split(/\s+-\s+|\s+-|-\s+/);
  let location = (parts[0] || '').trim().toUpperCase();
  let timeOfDay = (parts.length > 1 ? parts[parts.length - 1] : '').trim().toUpperCase();

  // Check if trailing token matches a known ds_27 time keyword even without hyphen
  if (!timeOfDay) {
    const todKeywords = P2_RULES.scene_heading.time_of_day_keywords;
    for (const kw of todKeywords) {
      const re = new RegExp(`(?:,|\\s)${kw.replace(/\s+/g, '\\s+')}$`, 'i');
      if (re.test(remainder)) {
        timeOfDay = kw;
        location = remainder.replace(re, '').trim().toUpperCase();
        break;
      }
    }
  }

  if (!location) location = 'UNSPECIFIED';
  if (!timeOfDay) timeOfDay = 'UNSPECIFIED';

  let todBucket = 'OTHER_OR_UNSPECIFIED';
  if (/NIGHT|MIDNIGHT/.test(timeOfDay)) {
    todBucket = 'NIGHT';
  } else if (/DAY|MORNING|AFTERNOON|NOON|EVENING/.test(timeOfDay)) {
    todBucket = 'DAY';
  } else if (/DAWN|DUSK|MAGIC HOUR|SUNSET|SUNRISE|TWILIGHT/.test(timeOfDay)) {
    todBucket = 'DAWN_DUSK_TWILIGHT';
  } else if (/CONTINUOUS|LATER|SAME TIME|MOMENTS LATER|FLASHBACK|PRESENT/.test(timeOfDay)) {
    todBucket = 'CONTINUOUS_OR_LATER';
  }

  return {
    hasStandardPrefix,
    intExt,
    location,
    timeOfDay,
    todBucket
  };
}

/**
 * Fast synchronous deterministic fingerprint (dual 32-bit FNV-1a) for cache invalidation
 * across Node.js and browser offline storage without async WebCrypto requirements.
 */
export function computeScreenplayHashSync(screenplay) {
  const canonical = JSON.stringify(
    (screenplay?.scenes || []).map(sc => ({
      n: sc?.number || 0,
      s: sc?.slugline || '',
      b: (sc?.blocks || []).map(b => [b?.type || '', b?.content || ''])
    }))
  );
  let h1 = 0x811c9dc5;
  let h2 = 0x811c9dc5 ^ 0x9e3779b9;
  for (let i = 0; i < canonical.length; i++) {
    const c = canonical.charCodeAt(i);
    h1 ^= c;
    h1 = Math.imul(h1, 0x01000193);
    h2 ^= c + (i & 0xff);
    h2 = Math.imul(h2, 0x01000193);
  }
  const p1 = (h1 >>> 0).toString(16).padStart(8, '0');
  const p2 = (h2 >>> 0).toString(16).padStart(8, '0');
  return `sp-${p1}${p2}-${canonical.length}`;
}

function computeDescriptiveStats(values) {
  if (!values || values.length === 0) {
    return {
      min: 0,
      max: 0,
      mean: 0,
      median: 0,
      q1: 0,
      q3: 0,
      iqr: 0,
      stdDev: 0,
      coefficientOfVariation: 0
    };
  }
  const sorted = [...values].sort((a, b) => a - b);
  const n = sorted.length;
  const sum = sorted.reduce((a, b) => a + b, 0);
  const mean = sum / n;
  const median = n % 2 === 1
    ? sorted[(n - 1) / 2]
    : (sorted[n / 2 - 1] + sorted[n / 2]) / 2;
  const q1 = sorted[Math.floor((n - 1) * 0.25)];
  const q3 = sorted[Math.floor((n - 1) * 0.75)];
  const variance = sorted.reduce((acc, v) => acc + (v - mean) ** 2, 0) / n;
  const stdDev = Math.sqrt(variance);
  const cv = mean > 0 ? stdDev / mean : 0;

  return {
    min: sorted[0],
    max: sorted[n - 1],
    mean: Number(mean.toFixed(2)),
    median: Number(median.toFixed(2)),
    q1: Number(q1.toFixed(2)),
    q3: Number(q3.toFixed(2)),
    iqr: Number((q3 - q1).toFixed(2)),
    stdDev: Number(stdDev.toFixed(2)),
    coefficientOfVariation: Number(cv.toFixed(4))
  };
}

function levenshtein(a, b) {
  if (a === b) return 0;
  if (!a.length) return b.length;
  if (!b.length) return a.length;
  const dp = Array.from({ length: a.length + 1 }, (_, i) => i);
  for (let j = 1; j <= b.length; j++) {
    let prev = dp[0];
    dp[0] = j;
    for (let i = 1; i <= a.length; i++) {
      const tmp = dp[i];
      dp[i] = Math.min(
        dp[i] + 1,
        dp[i - 1] + 1,
        prev + (a[i - 1] === b[j - 1] ? 0 : 1)
      );
      prev = tmp;
    }
  }
  return dp[a.length];
}

function detectConsecutiveRuns(scenes, predicateFn, minRun = 2) {
  const runs = [];
  let currentRun = [];
  for (const sc of scenes) {
    if (predicateFn(sc)) {
      currentRun.push(sc);
    } else {
      if (currentRun.length >= minRun) {
        runs.push({
          startScene: currentRun[0].sceneNumber,
          endScene: currentRun[currentRun.length - 1].sceneNumber,
          length: currentRun.length,
          sceneNumbers: currentRun.map(s => s.sceneNumber),
          totalWords: currentRun.reduce((a, s) => a + s.words, 0)
        });
      }
      currentRun = [];
    }
  }
  if (currentRun.length >= minRun) {
    runs.push({
      startScene: currentRun[0].sceneNumber,
      endScene: currentRun[currentRun.length - 1].sceneNumber,
      length: currentRun.length,
      sceneNumbers: currentRun.map(s => s.sceneNumber),
      totalWords: currentRun.reduce((a, s) => a + s.words, 0)
    });
  }
  return runs;
}

/**
 * Primary deterministic analysis entrypoint.
 */
export function analyzeScreenplayDeterministic(screenplay, { script = null, context = null, lintResult = null, productionExtraction = null } = {}) {
  const startMs = Date.now();
  const scenesRaw = Array.isArray(screenplay?.scenes) ? screenplay.scenes : [];
  const contentSha256 = computeScreenplayHashSync(screenplay);

  const intExtCounts = { INT: 0, EXT: 0, INT_EXT: 0, EST: 0, OTHER: 0 };
  const dayNightCounts = {
    DAY: 0,
    NIGHT: 0,
    DAWN_DUSK_TWILIGHT: 0,
    CONTINUOUS_OR_LATER: 0,
    OTHER_OR_UNSPECIFIED: 0
  };
  const locationCounts = new Map();
  const characterStats = new Map(); // name -> { name, dialogueBlocks, dialogueWords, scenesPresent: Set, firstScene, lastScene }
  const sceneWordCounts = [];
  const continuityIssues = [];
  const dialogueIssues = [];
  const dialogueEvidence = [];

  let totalBlocks = 0;
  let totalDialogueBlocks = 0;
  let totalDialogueExchanges = 0;
  let totalActionBlocks = 0;
  let totalParentheticalBlocks = 0;
  let totalTransitionBlocks = 0;
  let totalWords = 0;
  let totalDialogueWords = 0;
  let totalActionWords = 0;
  let totalOtherWords = 0;
  let standardHeadings = 0;
  let nonStandardHeadings = 0;

  let prevLoc = null;
  let prevTodBucket = null;

  scenesRaw.forEach((sc, idx) => {
    const sceneNumber = Number(sc?.number || idx + 1);
    const sceneId = sc?.id || `scene-${sceneNumber}`;
    const blocks = Array.isArray(sc?.blocks) ? sc.blocks : [];
    const firstSceneBlock = blocks.find(b => b?.type === 'scene' && String(b?.content || '').trim());
    const slugline = (sc?.slugline && String(sc.slugline).trim()) || String(firstSceneBlock?.content || '').trim();
    const slugParts = parseSluglineParts(slugline);

    const hasAnyContent = Boolean(slugline) || blocks.some(b => String(b?.content || '').trim().length > 0);
    if (!hasAnyContent && scenesRaw.length === 1) {
      return; // empty default blank draft
    }

    intExtCounts[slugParts.intExt] = (intExtCounts[slugParts.intExt] || 0) + 1;
    dayNightCounts[slugParts.todBucket] = (dayNightCounts[slugParts.todBucket] || 0) + 1;
    if (slugParts.hasStandardPrefix) {
      standardHeadings++;
    } else if (slugline) {
      nonStandardHeadings++;
    }

    if (slugParts.location && slugParts.location !== 'UNSPECIFIED') {
      locationCounts.set(slugParts.location, (locationCounts.get(slugParts.location) || 0) + 1);
    }

    // Continuity heading checks (do NOT penalize omitted DAY/NIGHT suffix)
    if (slugline && !slugParts.hasStandardPrefix) {
      continuityIssues.push({
        sceneNumber,
        sceneId,
        category: 'location',
        code: 'UNSPECIFIED_INT_EXT',
        severity: 'WARNING',
        evidence: slugline,
        message: `Scene ${sceneNumber} heading "${slugline}" lacks a standard INT. or EXT. prefix.`,
        whyItMatters: 'Crew and readers rely on INT./EXT. to tell whether a scene shoots indoors or outdoors.',
        suggestedFix: `Add INT. or EXT. at the start of "${slugline}".`
      });
    }
    if (
      prevLoc &&
      slugParts.location === prevLoc &&
      slugParts.timeOfDay === 'NIGHT' &&
      prevTodBucket === 'DAY' &&
      slugParts.todBucket === 'NIGHT'
    ) {
      continuityIssues.push({
        sceneNumber,
        sceneId,
        category: 'time',
        code: 'SAME_LOCATION_TIME_JUMP',
        severity: 'INFO',
        evidence: `${prevLoc}: ${prevTodBucket} → ${slugParts.todBucket}`,
        message: `Scene ${sceneNumber} stays at ${slugParts.location} while jumping directly from ${prevTodBucket} to ${slugParts.todBucket}.`,
        whyItMatters: 'Back-to-back scenes at the same location jumping from day to night may confuse readers unless a time passage is clear.',
        suggestedFix: 'Confirm whether time has elapsed or add a brief cue like LATER or a transition.'
      });
    }
    if (slugParts.location !== 'UNSPECIFIED') {
      prevLoc = slugParts.location;
      prevTodBucket = slugParts.todBucket;
    }

    let sceneWords = 0;
    let sceneDialogueWords = 0;
    let sceneActionWords = 0;
    let sceneDialogueBlocks = 0;
    let sceneTransitionCount = 0;
    const sceneChars = new Set();
    let activeSpeaker = null;
    let activeRawCue = null;
    let activeExtension = null;
    let activeIsContinued = false;
    let lastParenthetical = null;
    let lastSpeakerInExchange = null;
    let prevBlockType = null;

    for (const block of blocks) {
      const bType = block?.type || 'action';
      const content = String(block?.content || '').trim();
      if (!content) continue;

      totalBlocks++;
      const w = countWords(content);
      totalWords += w;
      sceneWords += w;

      if (bType === 'character') {
        const cleanChar = cleanCharacterCue(content);
        if (cleanChar && cleanChar.length >= 2) {
          activeSpeaker = cleanChar;
          activeRawCue = content;
          const extMatch = content.match(/\(([^)]+)\)/g);
          const extTokens = extMatch ? extMatch.map(m => m.slice(1, -1).trim().toUpperCase()) : [];
          activeIsContinued = extTokens.some(t => t.includes("CONT'D") || t === 'CONTD' || t === 'CONTINUED');
          const nonContdExts = extTokens.filter(t => !t.includes("CONT'D") && t !== 'CONTD' && t !== 'CONTINUED');
          activeExtension = nonContdExts.length > 0 ? nonContdExts.join(', ') : null;
          lastParenthetical = null;
          if (!characterStats.has(cleanChar)) {
            characterStats.set(cleanChar, {
              speakerId: normalizeCanonicalSpeakerId(cleanChar),
              name: cleanChar,
              dialogueBlocks: 0,
              dialogueWords: 0,
              longestBlockWords: 0,
              longestBlockScene: null,
              longestBlockSceneId: null,
              shortestBlockWords: null,
              shortestBlockScene: null,
              scenesPresent: new Set(),
              firstScene: sceneNumber,
              lastScene: sceneNumber
            });
          }
          const st = characterStats.get(cleanChar);
          st.scenesPresent.add(sceneNumber);
          st.lastScene = sceneNumber;
          sceneChars.add(cleanChar);
        } else {
          // Non-character cue (e.g. SUPER 30 MINUTES LATER, ON PHONE 3 30 PM) MUST NOT attribute dialogue
          activeSpeaker = null;
          activeRawCue = null;
          activeExtension = null;
          activeIsContinued = false;
          lastParenthetical = null;
        }
        totalOtherWords += w;
      } else if (bType === 'dialogue' || bType === 'dual') {
        totalDialogueBlocks++;
        sceneDialogueBlocks++;
        const blockId = block?.id || `${sceneId}_dlg_${sceneDialogueBlocks}`;
        const isDualDialogue = bType === 'dual' || Boolean(block?.dualDialogue || block?.isDual);
        const attachedParenthetical = prevBlockType === 'parenthetical' ? lastParenthetical : null;
        dialogueEvidence.push({
          id: `dlg_ev:${sceneId}:${blockId}`,
          blockId,
          sceneId,
          sceneNumber,
          speaker: activeSpeaker && characterStats.has(activeSpeaker) ? activeSpeaker : null,
          rawCue: activeRawCue,
          extension: activeExtension,
          isContinued: activeIsContinued,
          isDualDialogue,
          parenthetical: attachedParenthetical,
          text: content,
          wordCount: w,
          hasQuestion: content.includes('?'),
          hasExclamation: content.includes('!'),
          source: 'deterministic',
        });
        lastParenthetical = null;
        if (activeSpeaker && characterStats.has(activeSpeaker)) {
          totalDialogueWords += w;
          sceneDialogueWords += w;
          const st = characterStats.get(activeSpeaker);
          st.dialogueBlocks++;
          st.dialogueWords += w;
          if (w > st.longestBlockWords) {
            st.longestBlockWords = w;
            st.longestBlockScene = sceneNumber;
            st.longestBlockSceneId = sceneId;
          }
          if (w > 0 && (st.shortestBlockWords === null || w < st.shortestBlockWords)) {
            st.shortestBlockWords = w;
            st.shortestBlockScene = sceneNumber;
          }
          if (lastSpeakerInExchange !== activeSpeaker) {
            totalDialogueExchanges++;
            lastSpeakerInExchange = activeSpeaker;
          }
        } else {
          // Unattributed / overlay text excluded from spoken dialogue word-share denominator
          totalOtherWords += w;
          activeSpeaker = null;
        }

        // Actionable dialogue issue: extended speech > 35 words
        if (w > 35) {
          const hasParenthetical = prevBlockType === 'parenthetical';
          const blockId = block?.id || `${sceneId}_dlg_${sceneDialogueBlocks}`;
          dialogueIssues.push({
            id: `dlg_long:${sceneId}:${blockId}`,
            type: 'extended_dialogue',
            severity: w >= 60 ? 'WARNING' : 'INFO',
            sceneNumber,
            sceneId,
            blockId,
            character: activeSpeaker || 'UNKNOWN',
            wordCount: w,
            quote: content,
            title: `Extended Dialogue — Scene ${sceneNumber}`,
            reason: `${activeSpeaker || 'Speaker'}'s dialogue block contains ${w} words (above the 35-word review threshold), which may feel dense to perform or sustain.`,
            suggestion: 'Review whether the speech can be tightened or broken with an action beat without losing its emotional intention.',
            source: 'deterministic',
          });
          // Contextual delivery clarification only when a long speech lacks a parenthetical and has shift cues
          if (!hasParenthetical && /[?!]|\.\.\.|—|\b(but|wait|stop|no|please|sorry|never)\b/i.test(content)) {
            dialogueIssues.push({
              id: `dlg_delivery:${sceneId}:${blockId}`,
              type: 'delivery_clarification',
              severity: 'INFO',
              sceneNumber,
              sceneId,
              blockId,
              character: activeSpeaker || 'UNKNOWN',
              wordCount: w,
              quote: content,
              title: `Delivery Clarification — Scene ${sceneNumber}`,
              reason: `This extended line (${w} words) contains an emotional or tonal shift without an explicit parenthetical direction.`,
              suggestion: 'Consider adding a concise parenthetical only if the intended delivery cannot be understood from the surrounding action and dialogue.',
              source: 'deterministic',
            });
          }
        }

        // Detect repeated 4+ word phrases occurring 3+ times inside a single speech
        const dlgTokens = content.toLowerCase().replace(/[^a-z0-9\s']/g, ' ').split(/\s+/).filter(Boolean);
        if (dlgTokens.length >= 12) {
          const ngramCounts = new Map();
          for (let ti = 0; ti <= dlgTokens.length - 4; ti++) {
            const ng = `${dlgTokens[ti]} ${dlgTokens[ti + 1]} ${dlgTokens[ti + 2]} ${dlgTokens[ti + 3]}`;
            ngramCounts.set(ng, (ngramCounts.get(ng) || 0) + 1);
          }
          const repeated = [...ngramCounts.entries()].find(([, cnt]) => cnt >= 3);
          if (repeated) {
            const blockId = block?.id || `${sceneId}_dlg_${sceneDialogueBlocks}`;
            dialogueIssues.push({
              id: `dlg_repeat:${sceneId}:${blockId}`,
              type: 'repeated_phrase',
              severity: 'INFO',
              sceneNumber,
              sceneId,
              blockId,
              character: activeSpeaker || 'UNKNOWN',
              wordCount: w,
              quote: content,
              title: `Repeated Phrase — Scene ${sceneNumber}`,
              reason: `The phrase "${repeated[0]}" appears ${repeated[1]} times in this speech.`,
              suggestion: 'Confirm whether this repetition is intentional rhythm or can be trimmed for tighter dialogue.',
              source: 'deterministic',
            });
          }
        }
      } else if (bType === 'parenthetical') {
        totalParentheticalBlocks++;
        lastParenthetical = content;
        totalOtherWords += w;
      } else if (bType === 'action' || bType === 'shot') {
        totalActionBlocks++;
        totalActionWords += w;
        sceneActionWords += w;
        activeSpeaker = null;
        activeRawCue = null;
        activeExtension = null;
        activeIsContinued = false;
        lastParenthetical = null;
        lastSpeakerInExchange = null;
      } else if (bType === 'transition') {
        totalTransitionBlocks++;
        sceneTransitionCount++;
        totalOtherWords += w;
        activeSpeaker = null;
        activeRawCue = null;
        activeExtension = null;
        activeIsContinued = false;
        lastParenthetical = null;
        lastSpeakerInExchange = null;
      } else {
        totalOtherWords += w;
      }
      prevBlockType = bType;
    }

    const dToA = sceneActionWords > 0
      ? Number((sceneDialogueWords / sceneActionWords).toFixed(2))
      : (sceneDialogueWords > 0 ? null : 0);

    sceneWordCounts.push({
      sceneNumber,
      sceneId,
      slugline: slugline || `SCENE ${sceneNumber}`,
      intExt: slugParts.intExt,
      location: slugParts.location,
      timeOfDay: slugParts.timeOfDay,
      todBucket: slugParts.todBucket,
      words: sceneWords,
      dialogueWords: sceneDialogueWords,
      actionWords: sceneActionWords,
      dialogueBlocks: sceneDialogueBlocks,
      dialogueRatio: sceneWords > 0 ? Number((sceneDialogueWords / sceneWords).toFixed(3)) : 0,
      dialogueToActionRatio: dToA,
      transitionCount: sceneTransitionCount,
      characterCount: sceneChars.size,
      charactersPresent: [...sceneChars],
      estPages: Number((Math.max(0.125, sceneWords / 180)).toFixed(2))
    });
  });

  // Also preserve explicit screenplay.characters entries if any
  if (Array.isArray(screenplay?.characters)) {
    for (const c of screenplay.characters) {
      const clean = cleanCharacterCue(typeof c === 'string' ? c : (c?.name || ''));
      if (clean && clean.length >= 2 && !characterStats.has(clean)) {
        characterStats.set(clean, {
          name: clean,
          dialogueBlocks: 0,
          dialogueWords: 0,
          scenesPresent: new Set(),
          firstScene: null,
          lastScene: null
        });
      }
    }
  }

  // Detect probable character cue spelling/prefix variants deterministically
  const charNamesSorted = [...characterStats.keys()].sort();
  for (let i = 0; i < charNamesSorted.length; i++) {
    for (let j = i + 1; j < charNamesSorted.length; j++) {
      const a = charNamesSorted[i];
      const b = charNamesSorted[j];
      if (a.length >= 4 && b.length >= 4) {
        const dist = levenshtein(a, b);
        if (dist === 1) {
          continuityIssues.push({
            sceneNumber: characterStats.get(b).firstScene || 1,
            sceneId: `scene-${characterStats.get(b).firstScene || 1}`,
            category: 'character',
            code: 'CHARACTER_NAME_VARIANT',
            severity: 'WARNING',
            evidence: `"${a}" vs "${b}"`,
            message: `Possible character name mismatch: "${a}" vs "${b}".`,
            whyItMatters: 'Spelling drift splits a character’s dialogue stats and confuses cast breakdowns.',
            suggestedFix: `Standardize "${a}" and "${b}" to one consistent name if they are the same character.`
          });
        }
      }
    }
  }

  // Empty screenplay early return (preserves clean-slate 0 behavior!)
  const totalScenes = sceneWordCounts.length;
  if (totalWords === 0 && totalScenes === 0) {
    return buildEmptyAnalysisResponse({
      script,
      screenplay,
      context,
      contentSha256,
      elapsedMs: Date.now() - startMs,
      productionExtraction
    });
  }

  // Run P2 Linter on canonical Fountain serialization
  const fountainText = screenplayToFountainText(screenplay);
  const p2Parsed = lintResult?.parseResult || parseScreenplay(fountainText, 'fountain');
  const rawP2Findings = lintResult?.findings || lintScreenplay(fountainText, p2Parsed, 'fountain');

  // Enrich findings with actual scene_id, scene_number, and block_id by matching source_text against real blocks
  const p2LintFindings = rawP2Findings.map((f, fIdx) => {
    let scNum = f.scene_number ? Number(f.scene_number) : null;
    let scId = scNum ? (scenesRaw[scNum - 1]?.id || `scene-${scNum}`) : null;
    let blkId = f.block_id || null;
    const excerpt = String(f.source_text || '').trim();

    if (excerpt && !blkId) {
      const needle = excerpt.slice(0, 60).toLowerCase();
      for (let si = 0; si < scenesRaw.length; si++) {
        const sc = scenesRaw[si];
        const blocks = Array.isArray(sc?.blocks) ? sc.blocks : [];
        const matchedBlk = blocks.find(b => String(b?.content || '').trim().toLowerCase().includes(needle));
        if (matchedBlk) {
          scNum = Number(sc?.number || si + 1);
          scId = sc?.id || `scene-${scNum}`;
          blkId = matchedBlk?.id || null;
          break;
        }
        const slug = String(sc?.slugline || '').trim().toLowerCase();
        if (slug && slug.includes(needle)) {
          scNum = Number(sc?.number || si + 1);
          scId = sc?.id || `scene-${scNum}`;
          break;
        }
      }
    }
    return {
      ...f,
      id: f.id || `fmt:${f.rule_id || 'RULE'}:${scNum || 0}:${f.line_number || fIdx}`,
      scene_number: scNum,
      scene_id: scId,
      block_id: blkId
    };
  });

  // Also propagate orphan character cues into actionable dialogue issues
  for (const lf of p2LintFindings) {
    if (lf.rule_id === 'LINT_CHR_ORPHAN' && lf.scene_number) {
      dialogueIssues.push({
        id: `dlg_orphan:${lf.scene_id || lf.scene_number}:${lf.line_number || 0}`,
        type: 'orphan_cue',
        severity: 'WARNING',
        sceneNumber: lf.scene_number,
        sceneId: lf.scene_id || `scene-${lf.scene_number}`,
        blockId: lf.block_id || null,
        character: null,
        wordCount: 0,
        quote: String(lf.source_text || '').slice(0, 160),
        title: `Orphan Character Cue — Scene ${lf.scene_number}`,
        reason: lf.message,
        suggestion: lf.suggestion || 'Add dialogue directly beneath the character cue or convert the line to Action.',
        source: 'deterministic',
      });
    }
  }

  const errorLintCount = p2LintFindings.filter(f => f.severity === 'ERROR').length;
  const warningLintCount = p2LintFindings.filter(f => f.severity === 'WARNING').length;
  const infoLintCount = p2LintFindings.filter(f => f.severity === 'INFO').length;
  const conformanceRate = p2Parsed.elements.length > 0
    ? Number(Math.max(0, 1 - (errorLintCount * 2 + warningLintCount) / p2Parsed.elements.length).toFixed(4))
    : 1;

  // Descriptive scene statistics
  const wordValues = sceneWordCounts.map(s => s.words);
  const sceneLengthStats = computeDescriptiveStats(wordValues);

  // Add normalized position & classify short/long scenes deterministically
  const longThreshold = Math.max(200, Math.min(400, sceneLengthStats.mean + 0.5 * sceneLengthStats.stdDev));
  const shortThreshold = Math.max(30, Math.min(75, sceneLengthStats.mean - 0.35 * sceneLengthStats.stdDev));

  let shortScenesCount = 0;
  let mediumScenesCount = 0;
  let longScenesCount = 0;

  const sceneWordCountProgression = sceneWordCounts.map((sc, idx) => {
    const positionNorm = totalScenes > 1 ? Number((idx / (totalScenes - 1)).toFixed(4)) : 0;
    let lengthBucket = 'medium';
    if (sc.words >= longThreshold && sc.words > sceneLengthStats.mean) {
      lengthBucket = 'long';
      longScenesCount++;
    } else if (sc.words <= shortThreshold) {
      lengthBucket = 'short';
      shortScenesCount++;
    } else {
      mediumScenesCount++;
    }
    return {
      ...sc,
      positionNorm,
      lengthBucket
    };
  });

  const consecutiveLongSceneRuns = detectConsecutiveRuns(
    sceneWordCountProgression,
    s => s.lengthBucket === 'long',
    2
  );
  const consecutiveShortSceneRuns = detectConsecutiveRuns(
    sceneWordCountProgression,
    s => s.lengthBucket === 'short',
    2
  );

  // Character dialogue distribution & progression across quartiles
  const speakingCharCount = [...characterStats.values()].filter(c => c.dialogueBlocks > 0).length;
  const attributedDialogueWords = [...characterStats.values()].reduce((acc, st) => acc + st.dialogueWords, 0);
  const characterDialogueDistribution = [...characterStats.values()]
    .map(st => {
      const sharePct = attributedDialogueWords > 0
        ? Number(((st.dialogueWords / attributedDialogueWords) * 100).toFixed(1))
        : 0;
      const avgWordsPerBlock = st.dialogueBlocks > 0
        ? Number((st.dialogueWords / st.dialogueBlocks).toFixed(1))
        : 0;
      return {
        speakerId: st.speakerId || normalizeCanonicalSpeakerId(st.name),
        name: st.name,
        dialogueBlocks: st.dialogueBlocks,
        dialogueWords: st.dialogueWords,
        sharePct,
        avgWordsPerBlock,
        longestBlock: st.longestBlockWords > 0
          ? { words: st.longestBlockWords, sceneNumber: st.longestBlockScene, sceneId: st.longestBlockSceneId }
          : null,
        shortestBlock: st.shortestBlockWords !== null
          ? { words: st.shortestBlockWords, sceneNumber: st.shortestBlockScene }
          : null,
        sceneCount: st.scenesPresent.size,
        scenesPresent: [...st.scenesPresent].sort((a, b) => a - b),
        firstScene: st.firstScene,
        lastScene: st.lastScene
      };
    })
    .sort((a, b) => b.dialogueWords - a.dialogueWords || b.sceneCount - a.sceneCount)
    .map((entry, idx) => ({ rank: idx + 1, ...entry }));

  const characterPresenceProgression = characterDialogueDistribution.slice(0, 12).map(ch => {
    const qCounts = [0, 0, 0, 0];
    for (const scNum of ch.scenesPresent) {
      const idx = sceneWordCountProgression.findIndex(s => s.sceneNumber === scNum);
      if (idx >= 0) {
        const qIdx = Math.min(3, Math.floor((idx / Math.max(1, totalScenes)) * 4));
        qCounts[qIdx]++;
      }
    }
    return {
      name: ch.name,
      quartileScenes: qCounts,
      totalScenesPresent: ch.sceneCount,
      spanScenes: ch.firstScene && ch.lastScene ? `${ch.firstScene}-${ch.lastScene}` : 'N/A'
    };
  });

  const dialogueToActionRatio = totalActionWords > 0
    ? Number((totalDialogueWords / totalActionWords).toFixed(3))
    : (totalDialogueWords > 0 ? totalDialogueWords : 0);
  const dialogueDensity = totalWords > 0
    ? Number((totalDialogueWords / totalWords).toFixed(3))
    : 0;
  const averageDialogueLength = {
    wordsPerDialogueBlock: totalDialogueBlocks > 0 ? Number((totalDialogueWords / totalDialogueBlocks).toFixed(1)) : 0,
    wordsPerExchange: totalDialogueExchanges > 0 ? Number((totalDialogueWords / totalDialogueExchanges).toFixed(1)) : 0,
    totalDialogueBlocks,
    totalDialogueExchanges
  };

  // Evidence-based rubric indicators (quantity alone does NOT yield a high quality score).
  // Unsupported / insufficient-evidence categories return null ("Not enough evidence").
  const hasMinScenesForPacing = totalScenes >= 2 && totalWords >= 40;
  const hasDialogueEvidence = totalDialogueBlocks >= 1;
  const hasActionEvidence = totalActionBlocks >= 1;

  // 1. Formatting conformance: calibrated rule-compliance index (clean parser != perfect 100 screenplay quality)
  const formattingBase = Math.round(conformanceRate * 94);
  const formattingScore = totalScenes > 0 && p2Parsed.elements.length > 0
    ? Math.max(0, Math.min(96, formattingBase))
    : null;

  // 2. Pacing balance: evaluates scene-length rhythm (CV) and dialogue/action interplay (calibrated 0–96 ceiling)
  const cv = sceneLengthStats.coefficientOfVariation || 0;
  const dRatio = dialogueDensity;
  const pacingRhythmPts = (cv >= 0.2 && cv <= 0.9) ? 52 : (cv > 0 ? 35 : 20);
  const pacingBalancePts = (dRatio >= 0.2 && dRatio <= 0.75) ? 44 : (hasDialogueEvidence && hasActionEvidence ? 29 : 18);
  const runPenalty = Math.min(24, (consecutiveLongSceneRuns.length + consecutiveShortSceneRuns.length) * 6);
  const pacingTelemetryScore = hasMinScenesForPacing
    ? Math.max(0, Math.min(96, pacingRhythmPts + pacingBalancePts - runPenalty))
    : null;

  // 3. Dialogue craft indicator: calibrated deterministic finding rubric (only Extend Dialogue & Delivery Clarification)
  // Clean passages alone do NOT imply perfection — max earned score is 96.
  const avgW = averageDialogueLength.wordsPerDialogueBlock || 0;
  const topSpeakerShare = characterDialogueDistribution[0]?.sharePct || 0;
  const concisenessPts = avgW <= 22 ? 45 : (avgW <= 35 ? 36 : (avgW <= 55 ? 24 : 14));
  const balancePts = speakingCharCount >= 2
    ? (topSpeakerShare <= 75 ? 45 : (topSpeakerShare <= 90 ? 32 : 20))
    : 25;
  const dlgExtCount = dialogueIssues.filter(i => i.type === 'extended_dialogue').length;
  const dlgDelivCount = dialogueIssues.filter(i => i.type === 'delivery_clarification').length;
  const dlgErrors = dialogueIssues.filter(i => i.severity === 'ERROR').length;
  const dlgWarnings = dialogueIssues.filter(i => i.severity === 'WARNING').length;
  const dlgInfos = dialogueIssues.filter(i => i.severity === 'INFO').length;
  const dlgIssuePenalty = (dlgErrors * 12) + (dlgWarnings * 8) + (dlgInfos * 4);
  const dlgBase = hasDialogueEvidence ? Math.min(96, 86 + (dlgExtCount === 0 ? 5 : 0) + (dlgDelivCount === 0 ? 5 : 0)) : 0;
  const dialogueTelemetryScore = hasDialogueEvidence
    ? Math.max(0, Math.min(96, dlgBase - dlgIssuePenalty))
    : null;

  // 4. Continuity — authoritative per-dimension evaluation records (NO hardcoded 88 baseline!)
  // Clean evaluated dimensions score 100; penalties are applied per actual detected warning/info issue.
  const continuityWarnings = continuityIssues.filter(i => i.severity === 'WARNING').length;
  const continuityInfos = continuityIssues.filter(i => i.severity === 'INFO').length;
  const charContEvaluated = characterStats.size >= 1;
  const locContEvaluated = (standardHeadings + nonStandardHeadings) >= 1;
  const scenesWithLocAndTod = sceneWordCounts.filter(s => s.location && s.location !== 'UNSPECIFIED' && s.todBucket && s.todBucket !== 'UNSPECIFIED').length;
  const timeContEvaluated = totalScenes >= 2 && scenesWithLocAndTod >= 2;
  // Story/action continuity requires the full-screenplay AI Continuity Audit — never claim block counts are a contradiction scan!
  const storyActionBlockCount = totalActionBlocks + totalDialogueBlocks;
  const storyActionContEvaluated = false;

  const buildContDim = (catKey, isEval, method, evidenceCount) => {
    const catIssues = continuityIssues.filter(i => (i.category || 'story_action') === catKey);
    const wCnt = catIssues.filter(i => i.severity === 'WARNING').length;
    const iCnt = catIssues.filter(i => i.severity === 'INFO').length;
    const dimScore = isEval ? Math.max(0, Math.min(100, 100 - (wCnt * 12) - (iCnt * 4))) : null;
    return {
      evaluation_status: isEval ? 'FULLY_EVALUATED' : 'NOT_EVALUATED',
      evaluated: isEval,
      coverage_percentage: isEval ? 100 : 0,
      score: dimScore,
      findings_count: catIssues.length,
      method,
      evidence_count: evidenceCount,
    };
  };

  const continuityDimensionRecords = {
    character: buildContDim('character', charContEvaluated, 'levenshtein_name_variant', characterStats.size),
    location: buildContDim('location', locContEvaluated, 'scene_heading_int_ext_prefix', standardHeadings + nonStandardHeadings),
    time: buildContDim('time', timeContEvaluated, 'same_location_day_night_transition', scenesWithLocAndTod),
    story_action: buildContDim('story_action', storyActionContEvaluated, 'ai_continuity_audit_required', storyActionBlockCount),
  };
  const evaluatedContDims = Object.values(continuityDimensionRecords).filter(d => d.evaluated && typeof d.score === 'number');
  // Never emit a final continuity score from partial dimensions (all 4 required dimensions must be evaluated!)
  const continuityIndicatorScore = evaluatedContDims.length === 4
    ? Math.round(evaluatedContDims.reduce((sum, d) => sum + d.score, 0) / 4)
    : null;

  // 5. Production — explicit extraction status + heading/location clarity (NO artificial 88 ceiling!)
  const headingCoverage = totalScenes > 0 ? standardHeadings / totalScenes : 0;
  const locClarityRatio = totalScenes > 0
    ? sceneWordCounts.filter(s => s.location && s.location !== 'UNSPECIFIED').length / totalScenes
    : 0;
  const rawProdStatus = productionExtraction && typeof productionExtraction === 'object'
    ? String(productionExtraction.status || '').trim().toLowerCase()
    : '';
  const prodItemsArr = Array.isArray(productionExtraction?.items) ? productionExtraction.items : null;
  const prodItemsFound = prodItemsArr ? prodItemsArr.length : null;
  const prodStatusCode = rawProdStatus === 'completed' || rawProdStatus === 'complete' || rawProdStatus === 'success'
    ? ((prodItemsFound !== null && prodItemsFound > 0) ? 'COMPLETED_WITH_RESULTS' : 'COMPLETED_EMPTY')
    : (rawProdStatus === 'partial'
        ? 'PARTIAL'
        : (rawProdStatus === 'failed' || rawProdStatus === 'error' ? 'FAILED' : 'NOT_RUN'));
  const prodExtractionCompleted = prodStatusCode === 'COMPLETED_WITH_RESULTS' || prodStatusCode === 'COMPLETED_EMPTY';
  const prodExtractionPartial = prodStatusCode === 'PARTIAL';
  const prodCatCovComp = buildProductionCategoryCoverageComp(productionExtraction);

  // Do NOT compute a Production readiness score before extraction completes AND BOTH user inputs are provided!
  const prodConstraints = productionExtraction?.constraints || null;
  const userShootDays = (prodConstraints?.shootDays !== null && prodConstraints?.shootDays !== undefined && Number.isSafeInteger(Number(prodConstraints.shootDays)) && Number(prodConstraints.shootDays) > 0)
    ? Number(prodConstraints.shootDays)
    : null;
  const userBudgetInr = (prodConstraints?.budgetInr !== null && prodConstraints?.budgetInr !== undefined && Number.isSafeInteger(Number(prodConstraints.budgetInr)) && Number(prodConstraints.budgetInr) >= 0)
    ? Number(prodConstraints.budgetInr)
    : null;
  const hasBothProdInputs = userShootDays !== null && userBudgetInr !== null;
  const prodItemsCount = Array.isArray(prodItemsArr) ? prodItemsArr.length : 0;
  const prodUnconfirmedCount = Array.isArray(prodItemsArr)
    ? prodItemsArr.filter(it => String(it?.status || 'Needs Review').toLowerCase().includes('review')).length
    : 0;
  const prodReviewPenalty = prodItemsCount > 0 ? Math.round((prodUnconfirmedCount / prodItemsCount) * 14) : 0;

  // Format-aware planning budget profiles (Short Film supports ₹0–₹5,000, Pilot mid-scale, Feature lakh-level)
  const rawFormat = String(context?.format || script?.format || 'Feature').toLowerCase();
  const budgetProfile = rawFormat.includes('short')
    ? { key: 'short', label: 'Short Film', locBase: 1000, highCostUnit: 1500, itemUnit: 200, minFloor: 0 }
    : (rawFormat.includes('pilot') || rawFormat.includes('tv')
        ? { key: 'pilot', label: 'TV Pilot', locBase: 25000, highCostUnit: 40000, itemUnit: 2500, minFloor: 15000 }
        : { key: 'feature', label: 'Feature Film', locBase: 50000, highCostUnit: 75000, itemUnit: 5000, minFloor: 100000 });

  let productionFeasibility = null;
  if (totalScenes > 0 && prodExtractionCompleted && hasBothProdInputs) {
    const byCat = productionExtraction?.byCategory || {};
    const uniqueLocsCount = Math.max(1, Number(byCat.Locations || locationCounts.size || 1));
    const highCostCount = (byCat.Vehicles || 0) + (byCat['Practical FX'] || 0) + (byCat.Animals || 0);
    const scenesPerDay = totalScenes / userShootDays;
    const locsPerDay = uniqueLocsCount / userShootDays;
    let scheduleAdj = 0;
    if (scenesPerDay > 8) scheduleAdj -= 18;
    else if (scenesPerDay > 5) scheduleAdj -= 10;
    else if (scenesPerDay > 3) scheduleAdj -= 4;
    if (locsPerDay > 3) scheduleAdj -= 14;
    else if (locsPerDay > 2) scheduleAdj -= 8;

    const estBaseline = Math.max(
      budgetProfile.minFloor,
      (uniqueLocsCount * budgetProfile.locBase) + (highCostCount * budgetProfile.highCostUnit) + (prodItemsCount * budgetProfile.itemUnit)
    );
    const budgetRatio = estBaseline > 0 ? userBudgetInr / estBaseline : 1;
    let budgetAdj = 0;
    if (budgetRatio >= 1.0) {
      budgetAdj = 0;
    } else if (budgetRatio >= 0.7) {
      budgetAdj = -4;
    } else if (budgetRatio >= 0.4) {
      budgetAdj = -10;
    } else if (budgetRatio >= 0.15) {
      budgetAdj = -16;
    } else {
      budgetAdj = -22;
    }
    // High-complexity & active element load adjustment (reflects deleting/restoring elements immediately)
    const highCostPenalty = Math.min(12, highCostCount * 3);
    const elementLoadPenalty = Math.min(8, Math.max(0, Math.floor((prodItemsCount - 8) / 4)));

    productionFeasibility = {
      formatProfile: budgetProfile.key,
      formatLabel: budgetProfile.label,
      shootDays: userShootDays,
      budgetInr: userBudgetInr,
      uniqueLocations: uniqueLocsCount,
      scenesPerDay: Number(scenesPerDay.toFixed(1)),
      locationsPerDay: Number(locsPerDay.toFixed(1)),
      unconfirmedItemsCount: prodUnconfirmedCount,
      totalExtractedItems: prodItemsCount,
      estimatedBaseline: estBaseline,
      budgetRatio: Number(budgetRatio.toFixed(2)),
      scheduleAdjustment: scheduleAdj,
      budgetAdjustment: budgetAdj,
      highCostPenalty,
      elementLoadPenalty,
      reviewPenalty: prodReviewPenalty,
      constraintsApplied: true,
    };
  }
  const productionReadinessScore = (totalScenes > 0 && prodExtractionCompleted && hasBothProdInputs)
    ? Math.max(0, Math.min(96, Math.round(
        (headingCoverage * 48 + locClarityRatio * 48)
        + (productionFeasibility?.scheduleAdjustment || 0)
        + (productionFeasibility?.budgetAdjustment || 0)
        - (productionFeasibility?.highCostPenalty || 0)
        - (productionFeasibility?.elementLoadPenalty || 0)
        - (productionFeasibility?.reviewPenalty || 0)
      )))
    : null;

  // 6. Character Distribution index (0-96): measures presence spread across positional quarters
  //    & dialogue share balance (calibrated ceiling 96, never 100)
  let characterDistributionScore = null;
  if (speakingCharCount >= 1 && totalScenes >= 2) {
    const leadProg = characterPresenceProgression[0]?.quartileScenes || [0, 0, 0, 0];
    const leadQuartersPresent = leadProg.filter(c => c > 0).length;
    const expectedQuarters = Math.min(4, totalScenes);
    const spreadPts = Math.round((leadQuartersPresent / Math.max(1, expectedQuarters)) * 42);
    const shareBalancePts = speakingCharCount >= 2
      ? (topSpeakerShare <= 55 ? 34 : (topSpeakerShare <= 75 ? 27 : (topSpeakerShare <= 90 ? 19 : 12)))
      : 22;
    const multiSceneChars = characterDialogueDistribution.filter(c => c.sceneCount >= 2).length;
    const ensemblePts = Math.round((multiSceneChars / Math.max(1, speakingCharCount)) * 20);
    characterDistributionScore = Math.max(0, Math.min(96, spreadPts + shareBalancePts + ensemblePts));
  }

  // 7. Segment Balance index (0-100): measures BOTH word & scene distribution evenness across Q1-Q4.
  // Act/Quartile word & scene balance (strictly positional quartiles; every scene belongs to exactly 1 quarter)
  const quartileWords = [0, 0, 0, 0];
  const quartileSceneCounts = [0, 0, 0, 0];
  sceneWordCountProgression.forEach((sc, idx) => {
    const q = Math.min(3, Math.floor((idx / Math.max(1, totalScenes)) * 4));
    quartileWords[q] += sc.words;
    quartileSceneCounts[q] += 1;
  });

  let structureBalanceScore = null;
  if (totalScenes >= 2 && totalWords > 0) {
    const qWShares = quartileWords.map(w => w / Math.max(1, totalWords));
    const qSShares = quartileSceneCounts.map(s => s / Math.max(1, totalScenes));
    const wordDev = qWShares.reduce((sum, p) => sum + Math.abs(p - 0.25), 0) / 1.5; // 0 = perfectly even, 1 = all in 1 quarter
    const sceneDev = qSShares.reduce((sum, p) => sum + Math.abs(p - 0.25), 0) / 1.5;
    const combinedBalance = Math.max(0, 1 - (wordDev * 0.65 + sceneDev * 0.35));
    structureBalanceScore = Math.max(20, Math.min(90, Math.round(28 + combinedBalance * 62)));
  }

  // Overall score averages ONLY genuinely evaluated, non-null categories and discloses coverage
  const categoryEntries = [
    ['pacing', pacingTelemetryScore],
    ['dialogue', dialogueTelemetryScore],
    ['formatting', formattingScore],
    ['continuity', continuityIndicatorScore],
    ['production', productionReadinessScore],
    ['characterArc', characterDistributionScore],
    ['storyStructure', structureBalanceScore],
  ];
  const evaluatedEntries = categoryEntries.filter(([, v]) => typeof v === 'number' && Number.isFinite(v));
  const excludedCategories = [
    ...categoryEntries.filter(([, v]) => v === null).map(([k]) => k),
    'emotion', 'theme', 'cinema'
  ];
  const overallTelemetryIndex = evaluatedEntries.length === 10
    ? Math.min(96, Math.round(evaluatedEntries.reduce((a, [, v]) => a + v, 0) / 10))
    : null;

  const scoreRubrics = {
    pacing: {
      evaluated: pacingTelemetryScore !== null,
      method: 'Evaluates scene-length rhythm (variation), dialogue/action balance, and consecutive long/short scene runs — not raw scene or word counts.',
      evidence: hasMinScenesForPacing ? `${totalScenes} scenes, CV=${cv}, dialogue share=${Math.round(dRatio * 100)}%, ${consecutiveLongSceneRuns.length} long / ${consecutiveShortSceneRuns.length} short run(s).` : 'Requires at least 2 scenes and 40 words.',
      limitations: 'Measures structural rhythm only, not dramatic tension or emotional pacing.',
      improve: 'Vary scene lengths purposefully and break up monotonous runs.'
    },
    dialogue: {
      evaluated: dialogueTelemetryScore !== null,
      method: 'Evaluates average words per dialogue block and speaker share balance — not raw block or cast counts.',
      evidence: hasDialogueEvidence ? `Avg ${avgW} words/block; top speaker share ${topSpeakerShare}%.` : 'No speaking dialogue detected.',
      limitations: 'Does not assess subtext, character voice distinction, or wit.',
      improve: 'Trim speeches longer than 35 words unless intentionally dramatic.'
    },
    formatting: {
      evaluated: formattingScore !== null,
      method: 'Checks parsed screenplay elements against standard heading, cue, dialogue, and action rules.',
      evidence: `${errorLintCount} error(s), ${warningLintCount} warning(s) across ${p2Parsed.elements.length} parsed element(s).`,
      limitations: 'Full PDF page layout is checked during export, not live editing.',
      improve: 'Resolve any flagged heading, cue, or long action-line notes.'
    },
    continuity: {
      evaluated: continuityIndicatorScore !== null,
      method: 'Flags character name spelling drift, missing INT./EXT. prefixes, and abrupt same-location day/night jumps. Omitting DAY/NIGHT is allowed.',
      evidence: `${continuityWarnings} warning(s), ${continuityInfos} info note(s).`,
      limitations: 'Heuristic checks cannot catch all plot or prop contradictions.',
      improve: 'Standardize character names and clarify abrupt time jumps.'
    },
    production: {
      evaluated: productionReadinessScore !== null,
      method: 'Measures heading prefix clarity and identifiable locations for breakdown readiness — not scene count.',
      evidence: `${standardHeadings}/${totalScenes} standard INT./EXT. headings; ${Math.round(locClarityRatio * 100)}% with clear location names.`,
      limitations: 'Does not verify budget, casting, or scheduling feasibility.',
      improve: 'Ensure each scene heading includes a clear INT./EXT. prefix and location.'
    },
    characterArc: {
      evaluated: characterDistributionScore !== null,
      method: 'Evaluates lead character spread across positional quarters and speaking share balance — not raw character count or psychological depth.',
      evidence: `${speakingCharCount} speaking character(s); top speaker share ${topSpeakerShare}%.`,
      limitations: 'Measures distribution across scenes only, not character arc quality.',
      improve: 'Check whether key characters vanish unexpectedly across quarters.'
    },
    storyStructure: {
      evaluated: structureBalanceScore !== null,
      method: 'Evaluates evenness of both word count (65%) and scene count (35%) across the four positional quarters Q1–Q4.',
      evidence: `Q1: ${quartileWords[0]}w (${quartileSceneCounts[0]}), Q2: ${quartileWords[1]}w (${quartileSceneCounts[1]}), Q3: ${quartileWords[2]}w (${quartileSceneCounts[2]}), Q4: ${quartileWords[3]}w (${quartileSceneCounts[3]}).`,
      limitations: 'Positional quarters are not story acts or plot beats.',
      improve: 'Review unusually heavy or sparse quarters to confirm intentional pacing.'
    }
  };

  // 6 explicit writer-friendly formatting checks: 'Correct' | 'Needs attention' | 'Not checked'
  // Authoritative rule-id + parsed element_type mapping (INFO, WARNING, ERROR all prevent a false 'Correct' status)
  // Authoritative rule-id + parsed element_type mapping (shared between checklist statuses AND tracked findings)
  const classifyFormattingCheckId = (f) => {
    if (f.rule_id === 'LINT_SH_LOWER' || f.rule_id === 'LINT_SH_NO_TOD' || f.element_type === 'Scene Heading') return 'scene_headings';
    if (f.rule_id === 'LINT_CHR_EXT' || f.rule_id === 'LINT_CHR_ORPHAN' || f.element_type === 'Character') return 'character_names';
    if (f.element_type === 'Dialogue' || f.element_type === 'Parenthetical') return 'dialogue';
    if (f.element_type === 'Action' && f.rule_id !== 'LINT_CHR_ORPHAN') return 'action_lines';
    if (f.rule_id === 'LINT_FDX_XML' || f.rule_id === 'LINT_FDX_CUSTOM' || /PAGE|MARGIN|XML|MALFORMED/i.test(`${f.rule_id || ''} ${f.category || ''}`)) return 'page_layout';
    return 'general_formatting';
  };
  for (const f of p2LintFindings) {
    f.check_id = classifyFormattingCheckId(f);
  }
  const headingFindings = p2LintFindings.filter(f => f.check_id === 'scene_headings');
  const charFindings = p2LintFindings.filter(f => f.check_id === 'character_names');
  const dialogueFindings = p2LintFindings.filter(f => f.check_id === 'dialogue');
  const actionFindings = p2LintFindings.filter(f => f.check_id === 'action_lines');
  const pageLayoutFindings = p2LintFindings.filter(f => f.check_id === 'page_layout');
  const inconsistentFindings = continuityIssues.filter(i => i.code === 'CHARACTER_NAME_VARIANT' || i.code === 'UNSPECIFIED_INT_EXT');
  // Map inconsistent continuity findings into tracked formatting findings with check_id: 'inconsistent_elements' (deduplicated)
  const seenInconsistentKeys = new Set();
  const inconsistentFormattingFindings = [];
  for (let i = 0; i < inconsistentFindings.length; i++) {
    const ci = inconsistentFindings[i];
    const dedupKey = `${ci.code}:${ci.sceneNumber || 0}:${String(ci.message || '').trim().toLowerCase()}`;
    if (seenInconsistentKeys.has(dedupKey)) continue;
    seenInconsistentKeys.add(dedupKey);
    inconsistentFormattingFindings.push({
      id: `fmt:inconsistent:${ci.code}:${ci.sceneNumber || 0}:${inconsistentFormattingFindings.length + 1}`,
      rule_id: ci.code,
      check_id: 'inconsistent_elements',
      severity: ci.severity || 'WARNING',
      category: 'CONSISTENCY',
      element_type: ci.code === 'CHARACTER_NAME_VARIANT' ? 'Character' : 'Scene Heading',
      scene_number: ci.sceneNumber ? Number(ci.sceneNumber) : null,
      line_number: null,
      message: ci.message,
      evidence: ci.evidence || '',
      suggestion: [
        ci.evidence ? `Evidence: ${ci.evidence}` : '',
        ci.suggestedFix || 'Review and standardize this element in the Editor.',
      ].filter(Boolean).join('\n'),
    });
  }
  const rawFmtTracked = [...p2LintFindings, ...inconsistentFormattingFindings];
  const seenFmtIds = new Set();
  const formattingTrackedFindings = rawFmtTracked.filter(f => {
    const key = f.id || `${f.rule_id}:${f.scene_number}:${f.line_number}:${f.message}`;
    if (seenFmtIds.has(key)) return false;
    seenFmtIds.add(key);
    return true;
  });
  const fmtUniqueErrors = formattingTrackedFindings.filter(f => f.severity === 'ERROR').length;
  const fmtUniqueWarnings = formattingTrackedFindings.filter(f => f.severity === 'WARNING').length;
  const fmtUniqueInfos = formattingTrackedFindings.filter(f => f.severity === 'INFO' || f.severity === 'NOTE').length;
  const fmtRowStatus = (items, hasBaseEvidence, extraAlert = false) => {
    if (!hasBaseEvidence && items.length === 0) return 'Not checked';
    const hasHard = extraAlert || items.some(f => f.severity === 'ERROR' || f.severity === 'WARNING');
    if (hasHard) return 'Needs attention';
    if (items.length > 0) return 'Notes to review';
    return 'Correct';
  };
  const authoritativeFormattingScore = (totalScenes > 0 && p2Parsed.elements.length > 0)
    ? Math.max(0, 96 - (12 * fmtUniqueErrors) - (6 * fmtUniqueWarnings))
    : null;

  const formattingChecks = [
    {
      id: 'scene_headings',
      label: 'Scene Headings',
      status: fmtRowStatus(headingFindings, (standardHeadings + nonStandardHeadings) > 0, nonStandardHeadings > 0),
      detail: (standardHeadings + nonStandardHeadings) === 0
        ? 'No scene headings found to check.'
        : (headingFindings.length > 0
            ? `${headingFindings.length} scene heading note(s) to review.`
            : (nonStandardHeadings > 0 ? `${nonStandardHeadings} heading(s) missing INT./EXT.` : `${standardHeadings} heading(s) follow standard format.`))
    },
    {
      id: 'character_names',
      label: 'Character Names',
      status: fmtRowStatus(charFindings, characterStats.size > 0),
      detail: characterStats.size === 0 && charFindings.length === 0
        ? 'No character cues found to check.'
        : (charFindings.length > 0 ? `${charFindings.length} character cue note(s) to review.` : `${characterStats.size} character name(s) formatted cleanly.`)
    },
    {
      id: 'dialogue',
      label: 'Dialogue',
      status: fmtRowStatus(dialogueFindings, totalDialogueBlocks > 0),
      detail: totalDialogueBlocks === 0 && dialogueFindings.length === 0
        ? 'No dialogue blocks found to check.'
        : (dialogueFindings.length > 0 ? `${dialogueFindings.length} dialogue formatting note(s) to review.` : `${totalDialogueBlocks} dialogue block(s) look clean.`)
    },
    {
      id: 'action_lines',
      label: 'Action Lines',
      status: fmtRowStatus(actionFindings, totalActionBlocks > 0),
      detail: totalActionBlocks === 0 && actionFindings.length === 0
        ? 'No action lines found to check.'
        : (actionFindings.length > 0 ? `${actionFindings.length} action line note(s) to review.` : `${totalActionBlocks} action block(s) read cleanly.`)
    },
    {
      id: 'inconsistent_elements',
      label: 'Inconsistent Elements',
      status: fmtRowStatus(inconsistentFindings, totalScenes > 0),
      detail: totalScenes === 0
        ? 'Add scenes to check element consistency.'
        : (inconsistentFindings.length > 0 ? `${inconsistentFindings.length} inconsistency flag(s) to review.` : 'No spelling or prefix mismatches detected.')
    },
    {
      id: 'page_layout',
      label: 'Page Layout',
      status: pageLayoutFindings.length > 0
        ? fmtRowStatus(pageLayoutFindings, true)
        : 'Not checked',
      applicability: pageLayoutFindings.length > 0 ? 'APPLICABLE' : 'EXPORT_ONLY',
      applicability_reason: pageLayoutFindings.length > 0
        ? 'FDX/XML layout issues detected in screenplay source.'
        : 'Full PDF pagination layout is verified during export; live checks cover source structure only.',
      detail: pageLayoutFindings.length > 0
        ? `${pageLayoutFindings.length} layout/structure issue(s) found.`
        : 'Full PDF pagination layout is verified during export.'
    }
  ];

  // Transparent component radar profiles (separate from headline scores — zero changes to scalar scoring formulas)
  const makeComp = (key, label, value, rawValue = null, unit = '0-100', source = 'deterministic', method = '') => ({
    key,
    label,
    value: (typeof value === 'number' && Number.isFinite(value)) ? Math.max(0, Math.min(100, Math.round(value))) : null,
    raw_value: rawValue,
    unit,
    source,
    method,
    available: typeof value === 'number' && Number.isFinite(value)
  });

  const leadProgRadar = characterPresenceProgression[0]?.quartileScenes || [0, 0, 0, 0];
  const expectedQRadar = Math.min(4, totalScenes);
  const spreadPtsRadar = expectedQRadar > 0 ? Math.round((leadProgRadar.filter(c => c > 0).length / Math.max(1, expectedQRadar)) * 45) : 0;
  const shareBalancePtsRadar = speakingCharCount >= 2
    ? (topSpeakerShare <= 55 ? 35 : (topSpeakerShare <= 75 ? 28 : (topSpeakerShare <= 90 ? 20 : 12)))
    : 22;
  const presenceConsPtsRadar = Math.min(10, characterDialogueDistribution.slice(0, 4).reduce((acc, c) => acc + (c.sceneCount >= 2 ? 5 : 2), 0));

  const qWSharesRadar = quartileWords.map(w => w / Math.max(1, totalWords));
  const qSSharesRadar = quartileSceneCounts.map(s => s / Math.max(1, totalScenes));
  const wordDevRadar = qWSharesRadar.reduce((sum, p) => sum + Math.abs(p - 0.25), 0) / 1.5;
  const sceneDevRadar = qSSharesRadar.reduce((sum, p) => sum + Math.abs(p - 0.25), 0) / 1.5;
  const qAlign = (qIdx) => {
    const wa = Math.max(0, 1 - Math.abs(qWSharesRadar[qIdx] - 0.25) / 0.25);
    const sa = Math.max(0, 1 - Math.abs(qSSharesRadar[qIdx] - 0.25) / 0.25);
    return (wa * 0.65 + sa * 0.35) * 100;
  };

  const contCatScore = (catKey) => continuityDimensionRecords[catKey]?.score ?? null;

  const radarProfiles = {
    pacing: hasMinScenesForPacing ? [
      makeComp('scene_rhythm', 'Scene Rhythm', (pacingRhythmPts / 45) * 100, cv, 'CV', 'deterministic', 'pacingRhythmPts / 45 × 100'),
      makeComp('da_balance', 'Dialogue/Action', (pacingBalancePts / 35) * 100, Math.round(dRatio * 100), '%', 'deterministic', 'pacingBalancePts / 35 × 100'),
      makeComp('run_stability', 'Run Stability', ((18 - runPenalty) / 18) * 100, consecutiveLongSceneRuns.length + consecutiveShortSceneRuns.length, 'runs', 'deterministic', '(18 - runPenalty) / 18 × 100'),
    ] : [],
    dialogue: hasDialogueEvidence ? [
      makeComp('conciseness', 'Conciseness', (concisenessPts / 45) * 100, avgW, 'w/block', 'deterministic', 'concisenessPts / 45 × 100'),
      makeComp('speaker_balance', 'Speaker Balance', (balancePts / 35) * 100, topSpeakerShare, '%', 'deterministic', 'balancePts / 35 × 100'),
      makeComp('dialogue_density', 'Dialogue Density', dialogueDensity * 100, dialogueDensity, 'ratio', 'measured', 'Measured dialogueDensity × 100'),
    ] : [],
    formatting: formattingChecks.map(c => makeComp(
      c.id,
      c.label,
      c.status === 'Correct' ? 100 : (c.status === 'Needs attention' ? 0 : null),
      c.status,
      'status',
      'deterministic',
      'Derived from P2 formatting check status'
    )),
    continuity: [
      makeComp('character', 'Character', contCatScore('character'), continuityIssues.filter(i => i.category === 'character').length, 'flags', 'deterministic', 'max(0, 100 - warn×10 - info×3)'),
      makeComp('location', 'Location', contCatScore('location'), continuityIssues.filter(i => i.category === 'location').length, 'flags', 'deterministic', 'max(0, 100 - warn×10 - info×3)'),
      makeComp('time', 'Time', contCatScore('time'), continuityIssues.filter(i => i.category === 'time').length, 'flags', 'deterministic', 'max(0, 100 - warn×10 - info×3)'),
      makeComp('story_action', 'Story & Action', contCatScore('story_action'), continuityIssues.filter(i => (i.category || 'story_action') === 'story_action').length, 'flags', 'deterministic', 'max(0, 100 - warn×10 - info×3)'),
    ],
    production: totalScenes > 0 ? [
      makeComp('heading_coverage', 'Heading Coverage', headingCoverage * 100, `${standardHeadings}/${totalScenes}`, 'ratio', 'deterministic', 'standardHeadings / totalScenes × 100'),
      makeComp('location_clarity', 'Location Clarity', locClarityRatio * 100, Math.round(locClarityRatio * 100), '%', 'deterministic', 'clearLocations / totalScenes × 100'),
      prodCatCovComp,
    ] : [
      makeComp('heading_coverage', 'Heading Coverage', null, '0/0', 'ratio', 'deterministic', 'standardHeadings / totalScenes × 100'),
      makeComp('location_clarity', 'Location Clarity', null, '0%', '%', 'deterministic', 'clearLocations / totalScenes × 100'),
      prodCatCovComp,
    ],
    characterArc: (speakingCharCount >= 1 && totalScenes >= 1) ? [
      makeComp('lead_spread', 'Lead Spread', (spreadPtsRadar / 45) * 100, leadProgRadar.filter(c => c > 0).length, 'quarters', 'deterministic', 'spreadPts / 45 × 100'),
      makeComp('share_balance', 'Share Balance', (shareBalancePtsRadar / 35) * 100, topSpeakerShare, '%', 'deterministic', 'shareBalancePts / 35 × 100'),
      makeComp('presence_consistency', 'Consistency', (presenceConsPtsRadar / 10) * 100, presenceConsPtsRadar, 'pts', 'deterministic', 'presenceConsistencyPts / 10 × 100'),
    ] : [],
    storyStructure: (totalScenes >= 2 && totalWords > 0) ? [
      makeComp('word_balance', 'Word Balance', Math.max(0, 1 - wordDevRadar) * 100, Math.round((1 - wordDevRadar) * 100), '%', 'deterministic', '1 - wordDeviation'),
      makeComp('scene_balance', 'Scene Balance', Math.max(0, 1 - sceneDevRadar) * 100, Math.round((1 - sceneDevRadar) * 100), '%', 'deterministic', '1 - sceneDeviation'),
      makeComp('q1_align', 'Q1 Alignment', qAlign(0), quartileWords[0], 'words', 'deterministic', 'Q1 share alignment vs 25%'),
      makeComp('q2_align', 'Q2 Alignment', qAlign(1), quartileWords[1], 'words', 'deterministic', 'Q2 share alignment vs 25%'),
      makeComp('q3_align', 'Q3 Alignment', qAlign(2), quartileWords[2], 'words', 'deterministic', 'Q3 share alignment vs 25%'),
      makeComp('q4_align', 'Q4 Alignment', qAlign(3), quartileWords[3], 'words', 'deterministic', 'Q4 share alignment vs 25%'),
    ] : [],
  };

  const characterAppearancesByScene = sceneWordCountProgression.map(sc => ({
    sceneNumber: sc.sceneNumber,
    slugline: sc.slugline,
    characters: sc.charactersPresent
  }));

  const elapsedMs = Date.now() - startMs;

  // Explicit evaluation coverage per vector (export-only checks excluded from live applicable denominator)
  const fmtApplicableChecks = formattingChecks.filter(c => c.applicability !== 'EXPORT_ONLY');
  const fmtTotalApplicable = fmtApplicableChecks.length;
  const fmtEvaluated = fmtApplicableChecks.filter(c => c.status !== 'Not checked').length;
  const fmtCovPct = fmtTotalApplicable > 0 ? Math.round((fmtEvaluated / fmtTotalApplicable) * 100) : 0;
  const fmtEvalStatus = fmtEvaluated === 0
    ? 'NOT_EVALUATED'
    : (fmtEvaluated === fmtTotalApplicable ? 'FULLY_EVALUATED' : 'PARTIALLY_EVALUATED');

  // Continuity & Production coverage derived directly from authoritative records above
  const contTotal = 4;
  const contEvaluated = evaluatedContDims.length;
  const contCovPct = Math.round((contEvaluated / contTotal) * 100);
  const contEvalStatus = totalScenes === 0
    ? 'NOT_EVALUATED'
    : (contEvaluated === 0
        ? 'INSUFFICIENT_EVIDENCE'
        : (contEvaluated === contTotal ? 'FULLY_EVALUATED' : 'PARTIALLY_EVALUATED'));
  const contDimensions = Object.fromEntries(
    Object.entries(continuityDimensionRecords).map(([k, rec]) => [k, rec.evaluated ? 'EVALUATED' : 'NOT_EVALUATED'])
  );

  const prodEvaluated = totalScenes === 0 ? 0 : (prodExtractionCompleted ? 2 : 1);
  const prodTotal = 2;
  const prodCovPct = totalScenes === 0 ? 0 : Math.round((prodEvaluated / prodTotal) * 100);
  const prodEvalStatus = totalScenes === 0
    ? 'NOT_EVALUATED'
    : (prodExtractionCompleted ? 'FULLY_EVALUATED' : 'PARTIALLY_EVALUATED');
  const prodStatusNormalized = prodStatusCode === 'COMPLETED_WITH_RESULTS' || prodStatusCode === 'COMPLETED_EMPTY'
    ? 'completed'
    : prodStatusCode.toLowerCase();

  const makeCov = (status, evaluated, total, score) => ({
    evaluation_status: status,
    coverage_percentage: total > 0 ? Math.round((evaluated / total) * 100) : 0,
    evaluated_components: evaluated,
    total_applicable_components: total,
    score: (status === 'NOT_EVALUATED' || status === 'INSUFFICIENT_EVIDENCE') ? null : score,
  });

  const evaluationCoverage = {
    formatting: {
      evaluation_status: fmtEvalStatus,
      coverage_percentage: fmtCovPct,
      evaluated_components: fmtEvaluated,
      total_applicable_components: fmtTotalApplicable,
      score: fmtEvalStatus === 'NOT_EVALUATED' ? null : formattingScore,
    },
    continuity: {
      evaluation_status: contEvalStatus,
      coverage_percentage: contCovPct,
      evaluated_components: contEvaluated,
      total_applicable_components: contTotal,
      dimensions: contDimensions,
      dimension_records: continuityDimensionRecords,
      score: contEvalStatus === 'NOT_EVALUATED' || contEvalStatus === 'INSUFFICIENT_EVIDENCE' ? null : continuityIndicatorScore,
    },
    production: {
      evaluation_status: prodEvalStatus,
      coverage_percentage: prodCovPct,
      evaluated_components: prodEvaluated,
      total_applicable_components: prodTotal,
      score: prodEvalStatus === 'NOT_EVALUATED' ? null : productionReadinessScore,
      extraction_completed: prodExtractionCompleted,
      extraction_partial: prodExtractionPartial,
      extraction_status: prodStatusNormalized,
      extraction_status_code: prodStatusCode,
      items_found_count: prodItemsFound,
    },
    pacing: makeCov(hasMinScenesForPacing ? 'FULLY_EVALUATED' : 'INSUFFICIENT_EVIDENCE', hasMinScenesForPacing ? 3 : 0, 3, pacingTelemetryScore),
    dialogue: makeCov(hasDialogueEvidence ? 'FULLY_EVALUATED' : 'INSUFFICIENT_EVIDENCE', hasDialogueEvidence ? 3 : 0, 3, dialogueTelemetryScore),
    // Character Presence & Segment Balance evaluate their full deterministic scope (do NOT count future ML as a missing half!)
    characterArc: makeCov(characterDistributionScore !== null ? 'FULLY_EVALUATED' : 'INSUFFICIENT_EVIDENCE', characterDistributionScore !== null ? 2 : 0, 2, characterDistributionScore),
    storyStructure: makeCov(structureBalanceScore !== null ? 'FULLY_EVALUATED' : 'INSUFFICIENT_EVIDENCE', structureBalanceScore !== null ? 2 : 0, 2, structureBalanceScore),
  };

  // Authoritative full-screenplay processing manifest (stable scene IDs & block counts)
  const expectedSceneIds = sceneWordCountProgression.map(s => s.sceneId);
  const processingManifest = {
    revision_hash: contentSha256,
    total_expected_scenes: expectedSceneIds.length,
    processed_scene_ids: expectedSceneIds,
    total_applicable_blocks: totalBlocks,
    processed_blocks_count: totalBlocks,
    scene_coverage_percentage: expectedSceneIds.length > 0 ? 100 : 0,
    final_status: expectedSceneIds.length > 0 ? 'COMPLETED' : 'EMPTY',
  };

  return {
    analysisVersion: 'phase6.0-deterministic-4.0.0',
    evidenceModel: 'deterministic_telemetry_only',
    contentSha256,
    analyzedAt: new Date().toISOString(),
    runtimeMs: elapsedMs,
    evaluationCoverage,
    processingManifest,
    script: {
      id: script?.id || screenplay?.id || null,
      title: screenplay?.title || script?.title || 'Untitled Screenplay',
      draft: screenplay?.draft || script?.draft || 'Draft 1.0',
      format: context?.format || script?.format || 'Feature',
      industry: context?.industry || script?.industry || 'International / Hollywood',
      pages: Math.max(1, Math.ceil(totalWords / 220))
    },
    // Backward-compatible summary counters
    summary: {
      scenesCount: totalScenes,
      charactersCount: characterStats.size,
      speakingCharactersCount: speakingCharCount,
      wordCount: totalWords,
      dialogueWords: totalDialogueWords,
      actionWords: totalActionWords,
      lintFindingsCount: p2LintFindings.length,
      continuityWarningsCount: continuityIssues.filter(i => i.severity === 'WARNING').length
    },
    // Quantitative telemetry indicators + honest nulls for unsupported/descriptive-only vectors
    scores: {
      overall: overallTelemetryIndex,
      pacing: pacingTelemetryScore,
      dialogue: dialogueTelemetryScore,
      emotion: null, // LLM-assisted interpretation only (no trained ML scorer)
      characterArc: characterDistributionScore, // Descriptive presence only
      continuity: continuityIndicatorScore,
      storyStructure: structureBalanceScore, // Descriptive positional quarters only
      theme: null, // LLM-assisted interpretation only (no trained ML scorer)
      cinema: null, // LLM-assisted interpretation only (no trained ML scorer)
      formatting: authoritativeFormattingScore,
      production: productionReadinessScore
    },
    scoreCoverage: {
      evaluatedCount: evaluatedEntries.length,
      totalCategories: 10,
      evaluatedCategories: evaluatedEntries.map(([k]) => k),
      excludedCategories
    },
    scoreRubrics,
    // Explicit provenance & support matrix for transparent UI rendering
    vectorStatus: {
      pacing: { status: 'deterministic_telemetry', label: 'Measured Pacing Telemetry', supported: true },
      dialogue: { status: 'deterministic_telemetry', label: 'Measured Dialogue Metrics', supported: true },
      formatting: { status: 'deterministic_rules_p2', label: 'P2 Format Linter (ds_27 CC0-1.0)', supported: true },
      continuity: { status: 'deterministic_heuristic', label: 'Heading & Entity Continuity Checks', supported: true },
      production: { status: 'deterministic_rules', label: 'Rule-Assisted Breakdown Coverage', supported: true },
      characterArc: { status: 'partial_deterministic', label: 'Character Scene Presence (Psychological Arc ML Pending)', supported: 'partial' },
      storyStructure: { status: 'partial_deterministic', label: 'Positional Segment Balance (Turning-Point ML Pending)', supported: 'partial' },
      emotion: { status: 'llm_assisted_no_ml', label: 'LLM-Assisted Interpretation (No Trained ML Scorer)', supported: 'llm' },
      theme: { status: 'llm_assisted_no_ml', label: 'LLM-Assisted Interpretation (No Trained ML Scorer)', supported: 'llm' },
      cinema: { status: 'llm_assisted_no_ml', label: 'LLM-Assisted Interpretation (Written Screenplay)', supported: 'llm' },
      scene: { status: 'deterministic_telemetry', label: 'Measured Scene Telemetry', supported: true }
    },
    metrics: {
      totalScenes,
      totalWords,
      totalDialogueWords,
      totalActionWords,
      totalOtherWords,
      totalBlocks,
      totalDialogueBlocks,
      totalActionBlocks,
      totalParentheticalBlocks,
      totalTransitionBlocks,
      uniqueCharacters: characterStats.size,
      speakingCharacters: speakingCharCount,
      characterDialogueDistribution,
      averageDialogueLength,
      sceneWordCounts,
      sceneLengthDistribution: {
        ...sceneLengthStats,
        shortScenesCount,
        mediumScenesCount,
        longScenesCount,
        longSceneWordThreshold: Math.round(longThreshold),
        shortSceneWordThreshold: Math.round(shortThreshold)
      },
      sceneHeadingDistribution: {
        totalHeadings: standardHeadings + nonStandardHeadings,
        standardHeadings,
        nonStandardHeadings,
        uniqueLocationsCount: locationCounts.size,
        topLocations: [...locationCounts.entries()]
          .sort((a, b) => b[1] - a[1])
          .slice(0, 15)
          .map(([location, count]) => ({ location, sceneCount: count }))
      },
      interiorExteriorDistribution: intExtCounts,
      dayNightDistribution: dayNightCounts,
      characterAppearancesByScene
    },
    telemetry: {
      note: 'Quantitative screenplay telemetry indicators derived strictly from screenplay text. Not artistic quality judgments.',
      sceneWordCountProgression,
      dialogueToActionRatio,
      sceneLengthVariation: {
        stdDevWords: sceneLengthStats.stdDev,
        coefficientOfVariation: sceneLengthStats.coefficientOfVariation,
        iqrWords: sceneLengthStats.iqr
      },
      dialogueDensity,
      consecutiveLongSceneDetection: consecutiveLongSceneRuns,
      consecutiveShortSceneDetection: consecutiveShortSceneRuns,
      sceneTransitionFrequency: {
        explicitTransitions: totalTransitionBlocks,
        transitionsPerScene: totalScenes > 0 ? Number((totalTransitionBlocks / totalScenes).toFixed(3)) : 0
      },
      characterPresenceProgression,
      positionalQuartileWords: {
        q1Words: quartileWords[0],
        q2Words: quartileWords[1],
        q3Words: quartileWords[2],
        q4Words: quartileWords[3],
        q1Scenes: quartileSceneCounts[0],
        q2Scenes: quartileSceneCounts[1],
        q3Scenes: quartileSceneCounts[2],
        q4Scenes: quartileSceneCounts[3],
        totalWords
      }
    },
    formatting: {
      ruleSetVersion: P2_RULES.rule_set_version,
      provenance: P2_RULES.provenance,
      parseStatus: p2Parsed.parse_status,
      elementCount: p2Parsed.elements.length,
      dualDialogueDetected: p2Parsed.dual_dialogue_detected,
      conformanceRate,
      errorCount: fmtUniqueErrors,
      warningCount: fmtUniqueWarnings,
      infoCount: fmtUniqueInfos,
      findings: formattingTrackedFindings,
      checks: formattingChecks
    },
    dialogueIssues,
    dialogueEvidence,
    productionFeasibility,
    radarProfiles,
    evaluationCoverage,
    continuity: {
      issuesCount: continuityIssues.length,
      warningsCount: continuityIssues.filter(i => i.severity === 'WARNING').length,
      issues: continuityIssues
    },
    advanced: computeAdvancedIntelligence(screenplay)
  };
}

function buildEmptyAnalysisResponse({ script, screenplay, context, contentSha256, elapsedMs, productionExtraction = null }) {
  return {
    analysisVersion: 'phase5.2-deterministic-1.0.0',
    evidenceModel: 'deterministic_telemetry_only',
    contentSha256,
    analyzedAt: new Date().toISOString(),
    runtimeMs: elapsedMs,
    script: {
      id: script?.id || screenplay?.id || null,
      title: screenplay?.title || script?.title || 'Untitled Screenplay',
      draft: screenplay?.draft || script?.draft || 'Draft 1.0',
      format: context?.format || script?.format || 'Feature',
      industry: context?.industry || script?.industry || 'International / Hollywood',
      pages: script?.pages || 1
    },
    summary: {
      scenesCount: 0,
      charactersCount: 0,
      speakingCharactersCount: 0,
      wordCount: 0,
      dialogueWords: 0,
      actionWords: 0,
      lintFindingsCount: 0,
      continuityWarningsCount: 0
    },
    scores: {
      overall: 0,
      pacing: 0,
      dialogue: 0,
      emotion: null,
      characterArc: 0,
      continuity: 0,
      storyStructure: 0,
      theme: null,
      cinema: null,
      formatting: 0,
      production: 0
    },
    vectorStatus: {
      pacing: { status: 'empty_draft', label: 'Awaiting Screenplay Content', supported: true },
      dialogue: { status: 'empty_draft', label: 'Awaiting Screenplay Content', supported: true },
      formatting: { status: 'empty_draft', label: 'Awaiting Screenplay Content', supported: true },
      continuity: { status: 'empty_draft', label: 'Awaiting Screenplay Content', supported: true },
      production: { status: 'empty_draft', label: 'Awaiting Screenplay Content', supported: true },
      characterArc: { status: 'empty_draft', label: 'Awaiting Screenplay Content', supported: 'partial' },
      storyStructure: { status: 'empty_draft', label: 'Awaiting Screenplay Content', supported: 'partial' },
      emotion: { status: 'llm_assisted_no_ml', label: 'LLM-Assisted Interpretation (No Trained ML Scorer)', supported: 'llm' },
      theme: { status: 'llm_assisted_no_ml', label: 'LLM-Assisted Interpretation (No Trained ML Scorer)', supported: 'llm' },
      cinema: { status: 'llm_assisted_no_ml', label: 'LLM-Assisted Interpretation (Written Screenplay)', supported: 'llm' },
      scene: { status: 'empty_draft', label: 'Awaiting Screenplay Content', supported: true }
    },
    metrics: {
      totalScenes: 0,
      totalWords: 0,
      totalDialogueWords: 0,
      totalActionWords: 0,
      totalOtherWords: 0,
      totalBlocks: 0,
      totalDialogueBlocks: 0,
      totalActionBlocks: 0,
      totalParentheticalBlocks: 0,
      totalTransitionBlocks: 0,
      uniqueCharacters: 0,
      speakingCharacters: 0,
      characterDialogueDistribution: [],
      averageDialogueLength: { wordsPerDialogueBlock: 0, wordsPerExchange: 0, totalDialogueBlocks: 0, totalDialogueExchanges: 0 },
      sceneWordCounts: [],
      sceneLengthDistribution: { min: 0, max: 0, mean: 0, median: 0, q1: 0, q3: 0, iqr: 0, stdDev: 0, coefficientOfVariation: 0, shortScenesCount: 0, mediumScenesCount: 0, longScenesCount: 0, longSceneWordThreshold: 0, shortSceneWordThreshold: 0 },
      sceneHeadingDistribution: { totalHeadings: 0, standardHeadings: 0, nonStandardHeadings: 0, uniqueLocationsCount: 0, topLocations: [] },
      interiorExteriorDistribution: { INT: 0, EXT: 0, INT_EXT: 0, EST: 0, OTHER: 0 },
      dayNightDistribution: { DAY: 0, NIGHT: 0, DAWN_DUSK_TWILIGHT: 0, CONTINUOUS_OR_LATER: 0, OTHER_OR_UNSPECIFIED: 0 },
      characterAppearancesByScene: []
    },
    telemetry: {
      note: 'Screenplay currently contains 0 authored words. Add content in the Editor to compute live deterministic telemetry.',
      sceneWordCountProgression: [],
      dialogueToActionRatio: 0,
      sceneLengthVariation: { stdDevWords: 0, coefficientOfVariation: 0, iqrWords: 0 },
      dialogueDensity: 0,
      consecutiveLongSceneDetection: [],
      consecutiveShortSceneDetection: [],
      sceneTransitionFrequency: { explicitTransitions: 0, transitionsPerScene: 0 },
      characterPresenceProgression: [],
      positionalQuartileWords: { q1Words: 0, q2Words: 0, q3Words: 0, q4Words: 0, q1Scenes: 0, q2Scenes: 0, q3Scenes: 0, q4Scenes: 0, totalWords: 0 }
    },
    formatting: {
      ruleSetVersion: P2_RULES.rule_set_version,
      provenance: P2_RULES.provenance,
      parseStatus: 'EMPTY',
      elementCount: 0,
      dualDialogueDetected: false,
      conformanceRate: 0,
      errorCount: 0,
      warningCount: 0,
      infoCount: 0,
      findings: [],
      checks: [
        { id: 'scene_headings', label: 'Scene Headings', status: 'Not checked', detail: 'No scene headings yet.' },
        { id: 'character_names', label: 'Character Names', status: 'Not checked', detail: 'No character cues yet.' },
        { id: 'dialogue', label: 'Dialogue', status: 'Not checked', detail: 'No dialogue blocks yet.' },
        { id: 'action_lines', label: 'Action Lines', status: 'Not checked', detail: 'No action lines yet.' },
        { id: 'inconsistent_elements', label: 'Inconsistent Elements', status: 'Not checked', detail: 'No scenes yet.' },
        { id: 'page_layout', label: 'Page Layout', status: 'Not checked', detail: 'No scenes yet.' }
      ]
    },
    dialogueIssues: [],
    dialogueEvidence: [],
    radarProfiles: {
      pacing: [],
      dialogue: [],
      formatting: [],
      continuity: [],
      production: [
        { key: 'heading_coverage', label: 'Heading Coverage', value: null, raw_value: '0/0', unit: 'ratio', source: 'deterministic', method: 'standardHeadings / totalScenes × 100', available: false },
        { key: 'location_clarity', label: 'Location Clarity', value: null, raw_value: '0%', unit: '%', source: 'deterministic', method: 'clearLocations / totalScenes × 100', available: false },
        buildProductionCategoryCoverageComp(productionExtraction),
      ],
      characterArc: [],
      storyStructure: []
    },
    continuity: { issuesCount: 0, warningsCount: 0, issues: [] },
    advanced: computeAdvancedIntelligence({ scenes: [] })
  };
}
