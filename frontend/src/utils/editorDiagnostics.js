import { parseScreenplay, lintScreenplay, screenplayToFountainText } from '../engine/screenplayParser.js';
import { computeScreenplayHashSync } from '../engine/screenplayAnalytics.js';

function normalizeSceneHeadingToken(raw) {
  const cleaned = String(raw || '').trim().replace(/\s+/g, ' ');
  return cleaned.toUpperCase();
}

function normalizeTransitionToken(raw) {
  const cleaned = String(raw || '').trim().replace(/\s+/g, ' ').toUpperCase();
  if (/^(CUT TO|DISSOLVE TO|SMASH CUT TO|MATCH CUT TO|JUMP CUT TO|SLAM TO|WIPE TO|FADE IN|IRIS IN|IRIS OUT|BACK TO)$/.test(cleaned)) {
    return `${cleaned}:`;
  }
  return cleaned;
}

export function buildLineToBlockMap(screenplay) {
  const lineMap = [];
  if (!screenplay || !Array.isArray(screenplay.scenes)) return lineMap;

  const pushLines = (text, meta) => {
    const subLines = String(text || '').split('\n');
    for (let i = 0; i < subLines.length; i++) {
      lineMap.push({ ...meta, text: subLines[i] });
    }
  };

  screenplay.scenes.forEach((sc, idx) => {
    const sceneNumber = sc.sceneNumber || idx + 1;
    const blocks = Array.isArray(sc.blocks) ? sc.blocks : [];
    const hasSceneBlock = blocks.some(b => b.type === 'scene' && String(b.content || '').trim());
    const heading = sc.heading || sc.slugline || '';

    if (!hasSceneBlock && heading && String(heading).trim()) {
      if (lineMap.length > 0) lineMap.push({ sceneId: sc.id, sceneNumber, blockId: blocks[0]?.id || null, text: '' });
      lineMap.push({ sceneId: sc.id, sceneNumber, blockId: blocks[0]?.id || null, text: String(heading).trim() });
      lineMap.push({ sceneId: sc.id, sceneNumber, blockId: blocks[0]?.id || null, text: '' });
    }

    for (const blk of blocks) {
      const text = String(blk?.content || '').replace(/\r\n/g, '\n').trim();
      if (!text) continue;
      const bType = blk.type || 'action';
      const meta = { sceneId: sc.id, sceneNumber, blockId: blk.id, blockType: bType };

      if (bType === 'scene' || bType === 'transition' || bType === 'note' || (bType !== 'character' && bType !== 'parenthetical' && bType !== 'dialogue' && bType !== 'dual')) {
        if (lineMap.length > 0 && lineMap[lineMap.length - 1].text !== '') {
          lineMap.push({ ...meta, text: '' });
        }
        const outText = bType === 'note' && !text.startsWith('[[') ? `[[${text}]]` : text;
        pushLines(outText, meta);
        lineMap.push({ ...meta, text: '' });
      } else if (bType === 'character') {
        if (lineMap.length > 0 && lineMap[lineMap.length - 1].text !== '') {
          lineMap.push({ ...meta, text: '' });
        }
        pushLines(text, meta);
      } else if (bType === 'parenthetical') {
        const parenText = text.startsWith('(') ? text : `(${text})`;
        pushLines(parenText, meta);
      } else {
        pushLines(text, meta);
      }
    }
  });
  return lineMap;
}

export function detectSafeQuickFixes(screenplay) {
  const fixes = [];
  if (!screenplay || !Array.isArray(screenplay.scenes)) return fixes;

  screenplay.scenes.forEach((sc, idx) => {
    const sceneNumber = sc.sceneNumber || idx + 1;
    for (const blk of (sc.blocks || [])) {
      const raw = String(blk.content || '');
      const trimmed = raw.trim();
      if (!trimmed) continue;

      if (blk.type === 'scene-heading') {
        const normalized = normalizeSceneHeadingToken(trimmed);
        if (normalized !== raw && /^(INT\.|EXT\.|INT\.\/EXT\.|I\/E\.|EST\.)/i.test(trimmed)) {
          fixes.push({
            fixId: `fix_heading_${blk.id}`,
            rule_id: 'SAFE_HEADING_NORMALIZATION',
            severity: 'WARNING',
            sceneId: sc.id,
            sceneNumber,
            blockId: blk.id,
            reliableLocation: true,
            title: `Scene #${sceneNumber}: Normalize scene heading casing/spacing`,
            before: raw,
            after: normalized
          });
        }
      } else if (blk.type === 'transition') {
        const normalized = normalizeTransitionToken(trimmed);
        if (normalized !== raw) {
          fixes.push({
            fixId: `fix_trans_${blk.id}`,
            rule_id: 'SAFE_TRANSITION_NORMALIZATION',
            severity: 'INFO',
            sceneId: sc.id,
            sceneNumber,
            blockId: blk.id,
            reliableLocation: true,
            title: `Scene #${sceneNumber}: Normalize transition formatting`,
            before: raw,
            after: normalized
          });
        }
      } else if (raw !== trimmed && (raw.startsWith('  ') || raw.endsWith('  '))) {
        // Only trim leading/trailing multi-space padding without altering dialogue/action words
        fixes.push({
          fixId: `fix_ws_${blk.id}`,
          rule_id: 'SAFE_WHITESPACE_TRIM',
          severity: 'INFO',
          sceneId: sc.id,
          sceneNumber,
          blockId: blk.id,
          reliableLocation: true,
          title: `Scene #${sceneNumber}: Trim extraneous leading/trailing spaces`,
          before: raw,
          after: trimmed
        });
      }
    }
  });
  return fixes;
}

export function applyQuickFixToScreenplay(screenplay, fix) {
  if (!screenplay || !Array.isArray(screenplay.scenes) || !fix || !fix.blockId) return false;
  for (const sc of screenplay.scenes) {
    for (const blk of (sc.blocks || [])) {
      if (blk.id === fix.blockId && String(blk.content || '') === fix.before) {
        blk.content = fix.after;
        if (blk.type === 'scene-heading') {
          sc.heading = fix.after;
          sc.slugline = fix.after;
        }
        return true;
      }
    }
  }
  return false;
}

export function formatWriterFriendlyDiagnostic(finding) {
  const f = finding || {};
  const scenePrefix = f.sceneNumber ? `Scene ${f.sceneNumber}: ` : '';
  const rawMsg = String(f.message || '').trim();
  const rule = String(f.rule_id || '').toUpperCase();
  const cat = String(f.category || '').toLowerCase();

  // Extract character name only if explicitly quoted in the linter's actual finding
  const charMatch = rawMsg.match(/['"]([A-Z0-9 ._-]{2,32})['"]/);
  const charName = charMatch ? charMatch[1].trim() : null;

  let title = 'Formatting Check';
  let summary = rawMsg;

  if (rule.includes('SCENE') || cat.includes('scene') || /scene heading|slugline/i.test(rawMsg)) {
    title = 'Scene Heading';
    summary = f.sceneNumber
      ? `Scene ${f.sceneNumber}: The scene heading appears incomplete or needs formatting.`
      : 'This scene heading appears incomplete or needs formatting.';
  } else if (rule.includes('CHAR') || cat.includes('character') || /character cue|uppercase cue/i.test(rawMsg)) {
    title = 'Character & Dialogue';
    if (/lacks an adjacent dialogue/i.test(rawMsg) && charName) {
      summary = `${scenePrefix}Character ${charName} may be missing a dialogue line.`;
    } else if (charName) {
      summary = `${scenePrefix}Character cue formatting for ${charName} needs attention.`;
    } else {
      summary = `${scenePrefix}Character name formatting needs attention.`;
    }
  } else if (rule.includes('DIALOGUE') || cat.includes('dialogue') || /dialogue/i.test(rawMsg)) {
    title = 'Dialogue';
    summary = charName
      ? `${scenePrefix}Dialogue formatting for ${charName} needs attention.`
      : `${scenePrefix}Dialogue formatting needs attention.`;
  } else if (rule.includes('TRANSITION') || cat.includes('transition') || /transition/i.test(rawMsg)) {
    title = 'Transition';
    summary = `${scenePrefix}Check whether a transition is needed or properly formatted here.`;
  } else if (rule.includes('CONTINUITY') || cat.includes('continuity')) {
    title = 'Continuity';
    summary = f.sceneNumber
      ? `Check continuity around Scene ${f.sceneNumber}.`
      : 'Check scene continuity here.';
  } else if (/exceeds \d+ characters|line.*length/i.test(rawMsg)) {
    title = 'Line Length';
    summary = `${scenePrefix}This line is quite long; consider breaking it for readability.`;
  } else if (rawMsg) {
    summary = scenePrefix && !rawMsg.startsWith('Scene ') ? `${scenePrefix}${rawMsg}` : rawMsg;
  }

  return {
    title,
    summary,
    suggestion: f.suggestion ? String(f.suggestion).trim() : ''
  };
}

export function computeEditorDiagnostics(screenplay, savedHash = null) {
  const currentHash = computeScreenplayHashSync(screenplay);
  const fountainText = screenplayToFountainText(screenplay || { scenes: [] });
  const parsed = parseScreenplay(fountainText, 'fountain');
  const rawFindings = lintScreenplay(fountainText, parsed, 'fountain');
  const lineMap = buildLineToBlockMap(screenplay);
  const quickFixes = detectSafeQuickFixes(screenplay);

  const findings = rawFindings.map((f, idx) => {
    const ln = Number.isInteger(f.line_number) && f.line_number >= 1 ? f.line_number : null;
    const mapped = ln && lineMap[ln - 1] ? lineMap[ln - 1] : null;
    const reliableLocation = Boolean(mapped && (mapped.blockId || mapped.sceneId));
    const friendly = formatWriterFriendlyDiagnostic({ ...f, sceneNumber: mapped?.sceneNumber || null });
    return {
      id: `diag_${idx}_${f.rule_id}`,
      rule_id: f.rule_id,
      severity: f.severity || 'INFO',
      category: f.category || 'Formatting',
      title: friendly.title,
      message: friendly.summary,
      technicalMessage: f.message,
      suggestion: friendly.suggestion || '',
      line_number: ln,
      sceneId: mapped?.sceneId || null,
      sceneNumber: mapped?.sceneNumber || null,
      blockId: mapped?.blockId || null,
      reliableLocation
    };
  });

  const errorCount = findings.filter(f => f.severity === 'ERROR').length;
  const warningCount = findings.filter(f => f.severity === 'WARNING').length + quickFixes.filter(q => q.severity === 'WARNING').length;
  const infoCount = findings.filter(f => f.severity === 'INFO').length + quickFixes.filter(q => q.severity === 'INFO').length;

  return {
    currentHash,
    savedHash,
    isOutdatedRelativeToSaved: Boolean(savedHash && savedHash !== currentHash),
    errorCount,
    warningCount,
    infoCount,
    findings,
    quickFixes,
    computedAt: new Date().toISOString()
  };
}
