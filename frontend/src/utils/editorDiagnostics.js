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
  if (screenplay.title) {
    lineMap.push({ sceneId: null, sceneNumber: null, blockId: null });
    lineMap.push({ sceneId: null, sceneNumber: null, blockId: null });
  }
  screenplay.scenes.forEach((sc, idx) => {
    const sceneNumber = sc.sceneNumber || idx + 1;
    const heading = sc.heading || sc.slugline || '';
    if (heading) {
      lineMap.push({ sceneId: sc.id, sceneNumber, blockId: sc.blocks?.[0]?.id || null, text: heading });
      lineMap.push({ sceneId: sc.id, sceneNumber, blockId: sc.blocks?.[0]?.id || null, text: '' });
    }
    for (const blk of (sc.blocks || [])) {
      const content = String(blk.content || '');
      if (blk.type === 'scene-heading' && heading && content.trim().toUpperCase() === heading.trim().toUpperCase()) {
        continue;
      }
      const subLines = content.split('\n');
      for (let i = 0; i < subLines.length; i++) {
        lineMap.push({ sceneId: sc.id, sceneNumber, blockId: blk.id, blockType: blk.type, text: subLines[i] });
      }
      lineMap.push({ sceneId: sc.id, sceneNumber, blockId: blk.id, text: '' });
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
    return {
      id: `diag_${idx}_${f.rule_id}`,
      rule_id: f.rule_id,
      severity: f.severity || 'INFO',
      category: f.category || 'Formatting',
      message: f.message,
      suggestion: f.suggestion || '',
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
