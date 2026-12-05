/**
 * SCRIPTORA — Deterministic Screenplay PDF Layout & Structural Classifier
 *
 * Converts raw PDF page text runs (with coordinates, fonts, optional OCR confidence)
 * and extracted embedded images into SCRIPTORA's exact native Editor screenplay model:
 * {
 *   title, draft, pageCount, wordCount,
 *   titlePage: { title, by, author, phone, email, address, contact },
 *   scenes: [{ id, number, slugline, blocks: [...] }]
 * }
 *
 * Rules:
 * - Zero AI hallucination or rewriting: preserves extracted wording verbatim.
 * - Never loses text: ambiguous or low-confidence lines are flagged for review
 *   and kept completely editable inside native Editor blocks.
 */

const CHARACTER_EXTENSION_RE = /\s*\((?:V\.O\.|VO|O\.S\.|OS|O\.C\.|OC|CONT['’]?D|CONTD|FILTERED|PRE-LAP|PRELAP|ON\s+PHONE|INTO\s+PHONE|PHONE|RADIO|TV|SPEAKER|SUBTITLE|VOICE)\)\s*/gi;

const SCENE_PREFIX_RE = /^\s*(?:(?:SC(?:ENE)?\s*)?([A-Z]?\d+[A-Z]?)\.?\s+)?((?:INT\.?\s*\/\s*EXT\.?|EXT\.?\s*\/\s*INT\.?|I\s*\/\s*E\.?|INT\.?|EXT\.?|EST\.?)(?=\s|\.|\/|-|:|$).*)$/i;

const TRANSITION_PHRASE_RE = /^(?:FADE IN:|FADE OUT\.?|FADE TO BLACK\.?|CUT TO:|SMASH CUT TO:|MATCH CUT TO:|DISSOLVE TO:|WIPE TO:|IRIS IN:?|IRIS OUT\.?|TIME CUT:|BACK TO:|QUICK CUT:|JUMP CUT TO:|INTERCUT:?|INTERCUT WITH:|FREEZE FRAME:?|THE END\.?)$/i;

const SHOT_HEADING_RE = /^(?:CLOSE ON|CLOSE-UP|CLOSEUP|ANGLE ON|ANOTHER ANGLE|WIDER ANGLE|WIDE SHOT|POV|P\.O\.V\.|INSERT(?:\s*[-:])?|BACK TO SCENE|ESTABLISHING|SUPER:|TITLE:|MONTAGE(?:\s*[-:])?|SERIES OF SHOTS|END MONTAGE|END OF MONTAGE|FLASHBACK(?:\s*[-:])?|END FLASHBACK|DREAM SEQUENCE|INTERCUT)(?:\b|:)/i;

const ACT_HEADING_RE = /^(?:ACT\s+(?:ONE|TWO|THREE|FOUR|FIVE|SIX|[IVX]+|\d+)|END\s+OF\s+ACT\s+(?:ONE|TWO|THREE|FOUR|FIVE|SIX|[IVX]+|\d+)|TEASER|COLD\s+OPEN|TAG|PROLOGUE|EPILOGUE)\.?$/i;

const PAGE_NUMBER_ONLY_RE = /^(?:[-–—*\[\(]?\s*(?:PAGE\s*)?\d{1,4}\s*(?:OF\s+\d{1,4})?\s*[\.\-–—*\]\)]?)$/i;
const CONTINUATION_MARKER_RE = /^(?:\(?CONTINUED\)?:?|\(?MORE\)?|\(?CONT['’]?D\)?)$/i;

function normalizeWhitespace(str) {
  return String(str || '')
    .replace(/\u00A0/g, ' ')
    .replace(/[\u200B-\u200D\uFEFF]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function makeBlockId(index) {
  return `imp-b-${index}-${Math.random().toString(36).slice(2, 6)}`;
}

function countWordsInText(str) {
  const clean = normalizeWhitespace(str);
  return clean ? clean.split(/\s+/).length : 0;
}

function computeNumericMode(values, binSize = 4) {
  if (!values || values.length === 0) return 72;
  const counts = new Map();
  for (const val of values) {
    const bin = Math.round(val / binSize) * binSize;
    counts.set(bin, (counts.get(bin) || 0) + 1);
  }
  let bestBin = values[0];
  let bestCount = -1;
  for (const [bin, cnt] of counts.entries()) {
    if (cnt > bestCount || (cnt === bestCount && bin < bestBin)) {
      bestBin = bin;
      bestCount = cnt;
    }
  }
  return bestBin;
}

function computeMedian(values, fallback = 14) {
  if (!values || values.length === 0) return fallback;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)];
}

/**
 * Strips repeated headers, footers, page numbers, (MORE), (CONTINUED), and diagonal watermarks.
 */
function stripRunningNoise(pages) {
  const diagnostics = {
    strippedHeadersFooters: 0,
    strippedPageNumbers: 0,
    strippedContinuationMarkers: 0,
    strippedWatermarks: 0
  };

  // Build normalized frequency map of top/bottom band signatures across pages
  const edgeSignaturePages = new Map();
  const multiPageThreshold = Math.max(2, Math.floor(pages.length * 0.4));

  for (const page of pages) {
    const h = page.heightPt || 792;
    const seenOnPage = new Set();
    for (const line of page.lines || []) {
      const yNorm = (line.yPt || 0) / h;
      if (yNorm <= 0.10 || yNorm >= 0.89) {
        const sig = normalizeWhitespace(line.text).replace(/\d+/g, '#').toLowerCase();
        if (sig && sig.length >= 2 && sig.length <= 90 && !SCENE_PREFIX_RE.test(line.text)) {
          seenOnPage.add(sig);
        }
      }
    }
    for (const sig of seenOnPage) {
      edgeSignaturePages.set(sig, (edgeSignaturePages.get(sig) || 0) + 1);
    }
  }

  const cleanedPages = pages.map((page) => {
    const h = page.heightPt || 792;
    const keptLines = [];
    for (const line of page.lines || []) {
      const text = normalizeWhitespace(line.text);
      if (!text) continue;
      const yNorm = (line.yPt || 0) / h;
      const sig = text.replace(/\d+/g, '#').toLowerCase();

      if (line.isWatermark || ((line.fontSize || 12) >= 28 && /^(?:CONFIDENTIAL|DRAFT|WATERMARK|DO NOT COPY|PRIVATE|SAMPLE)$/i.test(text))) {
        diagnostics.strippedWatermarks += 1;
        continue;
      }

      if (CONTINUATION_MARKER_RE.test(text)) {
        diagnostics.strippedContinuationMarkers += 1;
        continue;
      }

      const inTopOrBottomEdge = yNorm <= 0.11 || yNorm >= 0.88;
      if (inTopOrBottomEdge && PAGE_NUMBER_ONLY_RE.test(text)) {
        diagnostics.strippedPageNumbers += 1;
        continue;
      }

      if (pages.length >= 3 && inTopOrBottomEdge && (edgeSignaturePages.get(sig) || 0) >= multiPageThreshold) {
        diagnostics.strippedHeadersFooters += 1;
        continue;
      }

      keptLines.push({ ...line, text });
    }
    return {
      ...page,
      lines: keptLines
    };
  });

  return { cleanedPages, diagnostics };
}

/**
 * Inspects Page 1 separately for screenplay Title Page fields without colliding with Page 2 scenes.
 */
export function detectTitlePage(cleanedPages, filename = '') {
  const fallbackTitle = String(filename || '')
    .replace(/\.pdf$/i, '')
    .replace(/[_-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim() || 'Imported Screenplay';

  const baseTitlePage = {
    title: fallbackTitle,
    by: 'Written by',
    author: '',
    phone: '',
    email: '',
    address: '',
    contact: ''
  };

  if (!cleanedPages || cleanedPages.length === 0) {
    return {
      isTitlePageDetected: false,
      confidence: 0,
      hasBodyOnPageOne: false,
      titlePage: baseTitlePage,
      draft: 'Draft 1.0'
    };
  }

  const p1 = cleanedPages[0];
  const lines = (p1.lines || []).filter(l => l.text && !PAGE_NUMBER_ONLY_RE.test(l.text));
  if (lines.length === 0) {
    return {
      isTitlePageDetected: false,
      confidence: 0,
      hasBodyOnPageOne: false,
      titlePage: baseTitlePage,
      draft: 'Draft 1.0'
    };
  }

  const hasSceneHeadingOnP1 = lines.some(l => SCENE_PREFIX_RE.test(l.text));
  const hasDialogueBodyOnP1 = lines.length > 20;
  const byIdx = lines.findIndex(l => /^(?:written\s+by|screenplay\s+by|teleplay\s+by|story\s+by|adapted\s+by|by)$/i.test(l.text));
  const hasEmail = lines.some(l => /[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}/i.test(l.text));
  const hasPhone = lines.some(l => /(?:\+?\d[\d\s().-]{6,}\d)/.test(l.text));
  const hasCopyrightOrDraft = lines.some(l => /(?:copyright|©|wga|registered|draft|rev\.|revision)/i.test(l.text));
  const hasFadeInOnly = lines.some(l => /^FADE\s+IN:?$/i.test(l.text));

  // If Page 1 already has a scene heading or dense body with FADE IN, it starts directly on screenplay body
  if (hasSceneHeadingOnP1 || (hasDialogueBodyOnP1 && hasFadeInOnly)) {
    return {
      isTitlePageDetected: false,
      confidence: 0.15,
      hasBodyOnPageOne: true,
      titlePage: baseTitlePage,
      draft: 'Draft 1.0'
    };
  }

  // Score likelihood of dedicated Title Page
  let score = 0;
  if (byIdx !== -1) score += 0.45;
  if (lines.length <= 18) score += 0.2;
  if (hasEmail) score += 0.2;
  if (hasPhone) score += 0.15;
  if (hasCopyrightOrDraft) score += 0.15;
  if (cleanedPages.length >= 2 && (cleanedPages[1].lines || []).some(l => SCENE_PREFIX_RE.test(l.text) || /^FADE\s+IN:?$/i.test(l.text))) {
    score += 0.25;
  }

  const isDetected = score >= 0.45 && lines.length <= 24;
  if (!isDetected) {
    return {
      isTitlePageDetected: false,
      confidence: Number(Math.min(1, score).toFixed(2)),
      hasBodyOnPageOne: true,
      titlePage: baseTitlePage,
      draft: 'Draft 1.0'
    };
  }

  const pageH = p1.heightPt || 792;
  let detectedTitle = '';
  let detectedBy = 'Written by';
  let detectedAuthor = '';
  let detectedEmail = '';
  let detectedPhone = '';
  let detectedDraft = 'Draft 1.0';
  const addressLines = [];

  if (byIdx !== -1) {
    detectedBy = lines[byIdx].text;
    const titleCandidates = lines
      .slice(0, byIdx)
      .filter(l => !/(?:draft|revision|copyright|wga|\d{4})/i.test(l.text) && (l.yPt || 0) < pageH * 0.65);
    if (titleCandidates.length > 0) {
      detectedTitle = titleCandidates.map(l => l.text).join(' ');
    }
    const afterBy = lines.slice(byIdx + 1);
    const authorCandidates = [];
    for (const l of afterBy) {
      if ((l.yPt || 0) > pageH * 0.68) break;
      if (/@/.test(l.text) || /(?:copyright|©|wga|draft|rev\.|registered|phone|tel)/i.test(l.text)) break;
      if (authorCandidates.length >= 2) break;
      authorCandidates.push(l.text);
    }
    if (authorCandidates.length > 0) {
      detectedAuthor = authorCandidates.join(' & ');
    }
  } else {
    const upperMid = lines.filter(l => (l.yPt || 0) <= pageH * 0.55);
    if (upperMid.length > 0) {
      // Pick largest font line in top-mid, else first prominent line
      const sortedByFont = [...upperMid].sort((a, b) => (b.fontSize || 12) - (a.fontSize || 12));
      detectedTitle = sortedByFont[0].text;
    }
  }

  for (const l of lines) {
    const t = l.text;
    const emailMatch = t.match(/[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/);
    if (emailMatch && !detectedEmail) {
      detectedEmail = emailMatch[0];
      continue;
    }
    const phoneMatch = t.match(/(?:\+?\d[\d\s().-]{6,}\d)/);
    if (phoneMatch && !detectedPhone && !/^(?:19|20)\d{2}$/.test(t.trim())) {
      detectedPhone = phoneMatch[0].trim();
      continue;
    }
    if (/(?:draft|revision|shooting\s+script)/i.test(t) && t.length <= 45) {
      detectedDraft = t;
      continue;
    }
    if ((l.yPt || 0) >= pageH * 0.65 && t !== detectedTitle && t !== detectedBy && t !== detectedAuthor) {
      addressLines.push(t);
    }
  }

  const resolvedTitle = detectedTitle || fallbackTitle;
  const resolvedAddress = addressLines.join(' · ');
  const contact = [detectedPhone, detectedEmail, resolvedAddress].filter(Boolean).join(' · ');

  return {
    isTitlePageDetected: true,
    confidence: Number(Math.min(1, score).toFixed(2)),
    hasBodyOnPageOne: false,
    draft: detectedDraft || 'Draft 1.0',
    titlePage: {
      title: resolvedTitle,
      by: detectedBy || 'Written by',
      author: detectedAuthor,
      phone: detectedPhone,
      email: detectedEmail,
      address: resolvedAddress,
      contact
    }
  };
}

function isLikelyCharacterCue(line, prevBlockType, nextLine, leftMarginPt, pageWidthPt) {
  const raw = line.text;
  if (!raw || raw.length > 46) return false;
  if (SCENE_PREFIX_RE.test(raw) || TRANSITION_PHRASE_RE.test(raw) || ACT_HEADING_RE.test(raw)) return false;
  if (/^\(.*\)$/.test(raw)) return false;

  const strippedExt = raw.replace(CHARACTER_EXTENSION_RE, '').trim();
  if (!strippedExt || strippedExt.length > 36) return false;

  // Exclude sentences ending with normal prose punctuation unless part of extension
  if (/[.!?,;]$/.test(strippedExt)) return false;

  const letters = strippedExt.replace(/[^a-zA-Z]/g, '');
  if (!letters || letters.length === 0) return false;
  const upperLetters = strippedExt.replace(/[^A-Z]/g, '');
  const upperRatio = upperLetters.length / letters.length;
  if (upperRatio < 0.85) return false;

  const dx = (line.xPt ?? leftMarginPt) - leftMarginPt;
  const centerNorm = (((line.xPt ?? leftMarginPt) + (line.endXPt ?? (line.xPt ?? leftMarginPt) + 80)) / 2) / (pageWidthPt || 612);
  const nextText = nextLine?.text || '';
  const nextLooksLikeSpeech = Boolean(nextText) && !SCENE_PREFIX_RE.test(nextText) && !TRANSITION_PHRASE_RE.test(nextText);

  if (SHOT_HEADING_RE.test(strippedExt) && dx < 60) return false;

  // Positional check: clearly indented beyond dialogue OR centered
  if (dx >= 95 || (dx >= 75 && nextLooksLikeSpeech) || (centerNorm >= 0.38 && centerNorm <= 0.68 && nextLooksLikeSpeech)) {
    return true;
  }

  // Fallback for flush-left or unformatted PDFs: ALL CAPS short cue immediately followed by dialogue/parenthetical
  if (nextLooksLikeSpeech && (/^\(.*\)/.test(nextText) || !isAllCapsLine(nextText))) {
    // Do not misclassify ALL CAPS action sluglines like "SMASH CUT TO:" or "A LOUD EXPLOSION" if prev was not blank/followed by lowercase prose
    if (prevBlockType === 'dialogue' || prevBlockType === 'parenthetical' || prevBlockType === 'action' || prevBlockType === 'scene' || prevBlockType === null) {
      if (strippedExt.split(/\s+/).length <= 4) {
        return true;
      }
    }
  }

  return false;
}

function isAllCapsLine(str) {
  const letters = String(str || '').replace(/[^a-zA-Z]/g, '');
  if (!letters) return false;
  return letters === letters.toUpperCase();
}

function parseSceneHeadingLine(rawText) {
  const m = rawText.match(SCENE_PREFIX_RE);
  if (!m) return null;
  const explicitNum = m[1] ? String(m[1]).trim() : null;
  let slug = normalizeWhitespace(m[2]);
  // Strip duplicated trailing scene number (e.g. "12  INT. OFFICE - NIGHT  12")
  if (explicitNum) {
    const escaped = explicitNum.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    slug = slug.replace(new RegExp(`\\s+${escaped}\\.?$`, 'i'), '').trim();
  }
  return {
    explicitSceneNumber: explicitNum,
    slugline: slug.toUpperCase()
  };
}

/**
 * Finds side-by-side dual dialogue pairs on a single page based on Y overlap & horizontal split.
 */
function groupDualDialoguePairs(lines, pageWidthPt) {
  const midX = (pageWidthPt || 612) * 0.48;
  const consumed = new Set();
  const events = [];

  for (let i = 0; i < lines.length; i++) {
    if (consumed.has(i)) continue;
    const line = lines[i];

    // Check if there is a parallel right-column line at approximately the same Y
    const partnerIdx = lines.findIndex((other, j) =>
      j > i &&
      !consumed.has(j) &&
      Math.abs((other.yPt || 0) - (line.yPt || 0)) <= 6 &&
      Math.min(line.xPt || 0, other.xPt || 0) < midX - 25 &&
      Math.max(line.xPt || 0, other.xPt || 0) >= midX - 10 &&
      Math.abs((other.xPt || 0) - (line.xPt || 0)) >= 90
    );

    if (partnerIdx === -1) {
      events.push({ kind: 'line', line, yPt: line.yPt || 0 });
      continue;
    }

    // Collect contiguous vertically aligned lines for left and right dialogue blocks
    const firstLeft = (line.xPt || 0) <= (lines[partnerIdx].xPt || 0) ? i : partnerIdx;
    const firstRight = firstLeft === i ? partnerIdx : i;
    const lHeader = lines[firstLeft];
    const rHeader = lines[firstRight];

    if (!isAllCapsLine(lHeader.text.replace(CHARACTER_EXTENSION_RE, '')) ||
        !isAllCapsLine(rHeader.text.replace(CHARACTER_EXTENSION_RE, '')) ||
        SCENE_PREFIX_RE.test(lHeader.text) ||
        SCENE_PREFIX_RE.test(rHeader.text)) {
      events.push({ kind: 'line', line, yPt: line.yPt || 0 });
      continue;
    }

    consumed.add(firstLeft);
    consumed.add(firstRight);

    const leftLines = [];
    const rightLines = [];
    let maxY = Math.max(lHeader.yPt || 0, rHeader.yPt || 0);

    for (let k = Math.min(firstLeft, firstRight) + 1; k < lines.length; k++) {
      if (consumed.has(k)) continue;
      const cand = lines[k];
      if ((cand.yPt || 0) - maxY > 28) break;
      if (SCENE_PREFIX_RE.test(cand.text)) break;

      if ((cand.endXPt || ((cand.xPt || 0) + 100)) < midX + 30 && (cand.xPt || 0) < midX) {
        leftLines.push(cand.text);
        consumed.add(k);
        maxY = Math.max(maxY, cand.yPt || 0);
      } else if ((cand.xPt || 0) >= midX - 20) {
        rightLines.push(cand.text);
        consumed.add(k);
        maxY = Math.max(maxY, cand.yPt || 0);
      }
    }

    if (leftLines.length > 0 && rightLines.length > 0) {
      events.push({
        kind: 'dual',
        yPt: lHeader.yPt || 0,
        char1: lHeader.text,
        dia1: leftLines.join(' '),
        char2: rHeader.text,
        dia2: rightLines.join(' ')
      });
    } else {
      consumed.delete(firstLeft);
      consumed.delete(firstRight);
      events.push({ kind: 'line', line, yPt: line.yPt || 0 });
    }
  }

  return events.sort((a, b) => a.yPt - b.yPt);
}

/**
 * Classifies cleaned body pages into ordered screenplay blocks, preserving layout & flagged uncertain items.
 */
export function classifyPagesToBlocks(bodyPages, options = {}) {
  const allBodyLines = bodyPages.flatMap(p => p.lines || []);
  const pageWidthPt = computeMedian(bodyPages.map(p => p.widthPt || 612), 612);

  // Learn dominant left margin from non-centered body lines
  const leftMarginCandidates = allBodyLines
    .map(l => l.xPt ?? 72)
    .filter(x => x < pageWidthPt * 0.35);
  const leftMarginPt = computeNumericMode(
    leftMarginCandidates.length ? leftMarginCandidates : allBodyLines.map(l => l.xPt ?? 72),
    4
  );

  // Median line vertical spacing for smart paragraph wrapping merge
  const yGaps = [];
  for (const p of bodyPages) {
    const ls = p.lines || [];
    for (let i = 1; i < ls.length; i++) {
      const gap = (ls[i].yPt || 0) - (ls[i - 1].yPt || 0);
      if (gap > 4 && gap < 45) yGaps.push(gap);
    }
  }
  const medianLineGap = computeMedian(yGaps, 13.5);
  const paragraphBreakGap = Math.max(medianLineGap * 1.52, 18);

  const classifiedBlocks = [];
  const uncertainItems = [];
  let blockCounter = 0;
  let lastBlock = null;
  let lastCharacterName = null;

  for (const page of bodyPages) {
    const pWidth = page.widthPt || pageWidthPt;
    const events = groupDualDialoguePairs(page.lines || [], pWidth);
    const pageImages = [...(page.images || [])].sort((a, b) => (a.yPt || 0) - (b.yPt || 0));
    let imgCursor = 0;

    // Interleave extracted page images by Y position
    const flushImagesBeforeY = (targetY) => {
      while (imgCursor < pageImages.length && (pageImages[imgCursor].yPt ?? Infinity) <= targetY) {
        const img = pageImages[imgCursor++];
        if (img.url || img.dataUrl) {
          blockCounter += 1;
          const imgBlock = {
            id: makeBlockId(blockCounter),
            type: 'image',
            content: img.url || img.dataUrl,
            url: img.url || img.dataUrl,
            caption: img.caption || `Imported Page ${page.pageNumber} Figure`
          };
          classifiedBlocks.push(imgBlock);
          lastBlock = imgBlock;
        }
      }
    };

    let prevEventY = null;

    for (let idx = 0; idx < events.length; idx++) {
      const ev = events[idx];
      flushImagesBeforeY(ev.yPt);

      if (ev.kind === 'dual') {
        blockCounter += 1;
        const dualBlock = {
          id: makeBlockId(blockCounter),
          type: 'dual',
          char1: ev.char1,
          dia1: ev.dia1,
          char2: ev.char2,
          dia2: ev.dia2
        };
        classifiedBlocks.push(dualBlock);
        lastBlock = dualBlock;
        prevEventY = ev.yPt;
        lastCharacterName = null;
        continue;
      }

      const line = ev.line;
      const rawText = normalizeWhitespace(line.text);
      if (!rawText) continue;

      const nextEv = events[idx + 1];
      const nextLine = nextEv?.kind === 'line' ? nextEv.line : null;
      const gapFromPrev = prevEventY !== null ? (ev.yPt - prevEventY) : Infinity;
      const dx = (line.xPt ?? leftMarginPt) - leftMarginPt;
      const rightEdgeRatio = (line.endXPt ?? ((line.xPt ?? leftMarginPt) + rawText.length * 6.5)) / pWidth;

      let type = 'action';
      let content = rawText;
      let sceneMeta = null;
      let uncertain = false;
      let uncertainReason = null;

      // 1. Scene Heading
      const sceneParsed = parseSceneHeadingLine(rawText);
      if (sceneParsed) {
        type = 'scene';
        content = sceneParsed.slugline;
        sceneMeta = sceneParsed.explicitSceneNumber;
        lastCharacterName = null;
      }
      // 2. Act / End Act
      else if (ACT_HEADING_RE.test(rawText)) {
        type = /^END\s+OF\s+ACT/i.test(rawText) ? 'endact' : 'act';
        content = rawText.toUpperCase();
        lastCharacterName = null;
      }
      // 3. Transition (known phrases or right-aligned ALL CAPS ending in ':')
      else if (
        TRANSITION_PHRASE_RE.test(rawText) ||
        ((dx > pWidth * 0.35 || rightEdgeRatio > 0.80) && isAllCapsLine(rawText) && /:$/.test(rawText) && rawText.length <= 36)
      ) {
        type = 'transition';
        content = rawText.toUpperCase();
        lastCharacterName = null;
      }
      // 4. Parenthetical (directly inside character/dialogue flow or indented parens)
      else if (/^\([^)]{1,90}\)?$/.test(rawText) && (
        lastBlock?.type === 'character' ||
        lastBlock?.type === 'dialogue' ||
        lastBlock?.type === 'parenthetical' ||
        dx >= 55
      )) {
        type = 'parenthetical';
        content = rawText.startsWith('(') ? rawText : `(${rawText}`;
        if (!content.endsWith(')') && !nextLine?.text?.endsWith(')')) {
          // multi-line parenthetical stays as parenthetical; second line handled below
        }
      }
      // 5. Continuation of an unclosed multi-line parenthetical
      else if (lastBlock?.type === 'parenthetical' && !lastBlock.content.trim().endsWith(')') && gapFromPrev <= paragraphBreakGap) {
        lastBlock.content = `${lastBlock.content} ${rawText}`;
        prevEventY = ev.yPt;
        continue;
      }
      // 6. Character Cue (including V.O., O.S., CONT'D extensions)
      else if (isLikelyCharacterCue(line, lastBlock?.type || null, nextLine, leftMarginPt, pWidth)) {
        const cleanCue = rawText.toUpperCase();
        const cueBase = cleanCue.replace(CHARACTER_EXTENSION_RE, '').trim();
        // If page break split same speaker with explicit (CONT'D) after previous dialogue block, preserve cue cleanly
        type = 'character';
        content = cleanCue;
        lastCharacterName = cueBase;
      }
      // 7. Shot Heading (non-dialogue ALL CAPS near left margin)
      else if (SHOT_HEADING_RE.test(rawText) && isAllCapsLine(rawText) && dx < 65) {
        type = 'shot';
        content = rawText.toUpperCase();
        lastCharacterName = null;
      }
      // 8. Dialogue (follows character or parenthetical, continues active dialogue, or resumes cross-page dialogue for lastCharacterName)
      else if (
        lastBlock?.type === 'character' ||
        lastBlock?.type === 'parenthetical' ||
        (lastBlock?.type === 'dialogue' && gapFromPrev <= paragraphBreakGap * 1.15 && (dx >= 28 || rightEdgeRatio < 0.78)) ||
        (prevEventY === null && lastCharacterName && dx >= 32 && rightEdgeRatio < 0.76)
      ) {
        type = 'dialogue';
      }
      // 9. Lyrics (musical symbols or explicit ♪ / ♫)
      else if (/^[♪♫].*[♪♫]?$/.test(rawText)) {
        type = 'lyrics';
      }
      // 10. Explicit Script Note [[ ... ]]
      else if (/^\[\[.*\]\]$/.test(rawText)) {
        type = 'note';
      }
      // 11. Action / Prose fallback + uncertainty detection
      else {
        type = 'action';
        if (dx >= 45 && dx <= 90 && lastBlock?.type === 'action' && gapFromPrev > paragraphBreakGap) {
          uncertain = true;
          uncertainReason = 'Indented block without preceding character cue — verify Action vs. Dialogue';
        }
      }

      if (line.source === 'ocr' && typeof line.ocrConfidence === 'number' && line.ocrConfidence < 55) {
        uncertain = true;
        uncertainReason = uncertainReason
          ? `${uncertainReason}; Low OCR confidence (${Math.round(line.ocrConfidence)}%)`
          : `Low OCR confidence (${Math.round(line.ocrConfidence)}%) — please verify text`;
      }

      // Smart multi-line wrapping merge for continuous prose inside Action or Dialogue
      const canMergeWithPrev =
        lastBlock &&
        lastBlock.type === type &&
        (type === 'action' || type === 'dialogue') &&
        prevEventY !== null &&
        gapFromPrev <= paragraphBreakGap &&
        !uncertain &&
        !lastBlock.uncertain;

      if (canMergeWithPrev) {
        // Avoid merging if previous line ends cleanly like a short dramatic beat (< 36 chars + terminal punctuation in action)
        const prevText = lastBlock.content || '';
        const prevShortBeat = type === 'action' && prevText.length < 36 && /[.!?]$/.test(prevText);
        if (!prevShortBeat) {
          lastBlock.content = `${prevText} ${content}`;
          prevEventY = ev.yPt;
          continue;
        }
      }

      blockCounter += 1;
      const newBlock = {
        id: makeBlockId(blockCounter),
        type,
        content
      };
      if (sceneMeta) newBlock.sceneNumberTag = sceneMeta;
      if (uncertain) {
        newBlock.uncertain = true;
        newBlock.uncertainReason = uncertainReason;
        uncertainItems.push({
          blockId: newBlock.id,
          pageNumber: page.pageNumber,
          type: newBlock.type,
          content: newBlock.content,
          reason: uncertainReason
        });
      }

      classifiedBlocks.push(newBlock);
      lastBlock = newBlock;
      prevEventY = ev.yPt;
      if (type !== 'dialogue' && type !== 'parenthetical' && type !== 'character') {
        lastCharacterName = null;
      }
    }

    flushImagesBeforeY(Infinity);
  }

  return {
    blocks: classifiedBlocks,
    uncertainItems
  };
}

/**
 * Estimates printable A4 screenplay pages matching SCRIPTORA Editor 54-line layout pitch.
 */
function estimateImportedPageCount(scenes = []) {
  let totalLines = 0;
  for (const sc of scenes) {
    for (const b of sc.blocks || []) {
      const len = String(b.content || '').trim().length;
      if (b.type === 'scene') totalLines += 3 + Math.ceil(len / 57);
      else if (b.type === 'action' || b.type === 'text') totalLines += 1 + Math.max(1, Math.ceil(len / 58));
      else if (b.type === 'character') totalLines += 2;
      else if (b.type === 'parenthetical') totalLines += Math.max(1, Math.ceil(len / 24));
      else if (b.type === 'dialogue') totalLines += Math.max(1, Math.ceil(len / 36));
      else if (b.type === 'transition') totalLines += 3;
      else if (b.type === 'image') totalLines += 10;
      else if (b.type === 'dual') totalLines += Math.max(Math.ceil((b.dia1 || '').length / 28), Math.ceil((b.dia2 || '').length / 28)) + 2;
      else totalLines += 2;
    }
  }
  return Math.max(1, Math.ceil(totalLines / 54));
}

/**
 * Groups linear classified blocks into SCRIPTORA native `scenes` and returns complete Editor screenplay payload.
 */
export function buildNativeScreenplayFromClassified({
  blocks = [],
  titlePage = {},
  draft = 'Draft 1.0',
  uncertainItems = [],
  extractionMeta = {}
}) {
  const scenes = [];
  let currentScene = null;
  let sceneNum = 0;
  let wordCount = 0;

  const ensureOpeningScene = () => {
    if (!currentScene) {
      sceneNum += 1;
      currentScene = {
        id: `scene-${sceneNum}`,
        number: sceneNum,
        slugline: '',
        blocks: []
      };
      scenes.push(currentScene);
    }
  };

  for (const rawBlock of blocks) {
    const cleanBlock = { ...rawBlock };
    delete cleanBlock.sceneNumberTag;

    wordCount += cleanBlock.type === 'dual'
      ? countWordsInText(`${cleanBlock.char1} ${cleanBlock.dia1} ${cleanBlock.char2} ${cleanBlock.dia2}`)
      : countWordsInText(cleanBlock.content);

    if (cleanBlock.type === 'scene') {
      sceneNum += 1;
      currentScene = {
        id: `scene-${sceneNum}`,
        number: sceneNum,
        slugline: cleanBlock.content || '',
        blocks: [
          {
            id: cleanBlock.id || makeBlockId(sceneNum),
            type: 'scene',
            content: cleanBlock.content || ''
          }
        ]
      };
      if (cleanBlock.uncertain) {
        currentScene.blocks[0].uncertain = true;
        currentScene.blocks[0].uncertainReason = cleanBlock.uncertainReason;
      }
      scenes.push(currentScene);
    } else {
      ensureOpeningScene();
      currentScene.blocks.push(cleanBlock);
    }
  }

  if (scenes.length === 0) {
    scenes.push({
      id: 'scene-1',
      number: 1,
      slugline: '',
      blocks: [{ id: makeBlockId(1), type: 'scene', content: '' }]
    });
  }

  const pageCount = estimateImportedPageCount(scenes);
  const title = (titlePage?.title || 'Imported Screenplay').trim();

  const stats = {
    scenes: scenes.filter(s => Boolean(s.slugline)).length || scenes.length,
    blocks: scenes.reduce((sum, s) => sum + (s.blocks?.length || 0), 0),
    dialogueBlocks: 0,
    characterCues: 0,
    actionBlocks: 0,
    transitions: 0,
    images: 0,
    uncertainBlocks: uncertainItems.length,
    wordCount,
    estimatedPages: pageCount
  };

  for (const s of scenes) {
    for (const b of s.blocks) {
      if (b.type === 'dialogue' || b.type === 'dual') stats.dialogueBlocks += 1;
      else if (b.type === 'character') stats.characterCues += 1;
      else if (b.type === 'action' || b.type === 'text') stats.actionBlocks += 1;
      else if (b.type === 'transition') stats.transitions += 1;
      else if (b.type === 'image') stats.images += 1;
    }
  }

  return {
    screenplay: {
      title,
      draft: draft || 'Draft 1.0',
      pageCount,
      wordCount,
      titlePage: {
        title,
        by: titlePage?.by !== undefined ? titlePage.by : 'Written by',
        author: titlePage?.author || '',
        phone: titlePage?.phone || '',
        email: titlePage?.email || '',
        address: titlePage?.address || '',
        contact: titlePage?.contact || [titlePage?.phone, titlePage?.email, titlePage?.address].filter(Boolean).join(' · ')
      },
      scenes,
      importMetadata: {
        sourceFormat: 'pdf',
        importedAt: new Date().toISOString(),
        ocrPages: extractionMeta.ocrPages || [],
        uncertainBlocks: uncertainItems.length
      }
    },
    stats,
    uncertainItems
  };
}

/**
 * Full deterministic structural conversion pipeline from extracted page lines & images.
 */
export function structureExtractedPdfToScreenplay(pages, { filename = '', includeTitlePage = true } = {}) {
  const { cleanedPages, diagnostics } = stripRunningNoise(pages || []);
  const titleDetection = detectTitlePage(cleanedPages, filename);

  const bodyPages = (includeTitlePage && titleDetection.isTitlePageDetected && cleanedPages.length > 1)
    ? cleanedPages.slice(1)
    : (titleDetection.isTitlePageDetected && cleanedPages.length === 1 ? [] : cleanedPages);

  const { blocks, uncertainItems } = classifyPagesToBlocks(bodyPages);
  const built = buildNativeScreenplayFromClassified({
    blocks,
    titlePage: titleDetection.titlePage,
    draft: titleDetection.draft,
    uncertainItems,
    extractionMeta: {
      ocrPages: pages.filter(p => p.usedOcr).map(p => p.pageNumber)
    }
  });

  return {
    ...built,
    titleDetection,
    diagnostics: {
      ...diagnostics,
      totalPdfPages: pages.length,
      ocrPages: pages.filter(p => p.usedOcr).map(p => p.pageNumber),
      textPages: pages.filter(p => !p.usedOcr && (p.lines || []).length > 0).map(p => p.pageNumber),
      emptyPages: pages.filter(p => (p.lines || []).length === 0 && (p.images || []).length === 0).map(p => p.pageNumber)
    }
  };
}
