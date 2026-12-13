import { compilePdfDocument, downloadPdfBlob, truncatePdfText } from '../services/pdfExport.js';
import { resolveScreenplaySync } from './intelligenceClient.js';
import { parseScreenplay, lintScreenplay, screenplayToFountainText } from '../engine/screenplayParser.js';
import { extractProductionBreakdownDeterministic } from '../engine/productionExtractor.js';

export function escapeCsvCell(val) {
  if (val === null || val === undefined) return '';
  const s = String(val);
  if (/[",\r\n]/.test(s)) {
    return `"${s.replace(/"/g, '""')}"`;
  }
  return s;
}

export function buildUtf8Csv(headers, rows) {
  const lines = [headers.map(escapeCsvCell).join(',')];
  for (const row of rows) {
    lines.push(row.map(escapeCsvCell).join(','));
  }
  return '\uFEFF' + lines.join('\r\n');
}

export function downloadTextFile(content, filename, mime = 'text/csv;charset=utf-8') {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  return blob;
}

export function prepareExportPayload(script, breakdownItems = []) {
  const screenplay = resolveScreenplaySync(script?.id) || { id: script?.id, title: script?.title, scenes: [] };
  const scenes = Array.isArray(screenplay.scenes) ? screenplay.scenes : [];
  const activeBreakdown = (Array.isArray(breakdownItems) && breakdownItems.length > 0)
    ? breakdownItems
    : (extractProductionBreakdownDeterministic(screenplay)?.items || []).map(it => ({
        ...it,
        status: it.status || 'Needs Review'
      }));

  const fountainText = screenplayToFountainText(screenplay);
  const parsed = parseScreenplay(fountainText, 'fountain');
  const lintFindings = lintScreenplay(fountainText, parsed, 'fountain');
  const needsReviewCount = activeBreakdown.filter(b => (b.status || 'Needs Review') !== 'Confirmed').length;
  const isPartial = scenes.length === 0 || (breakdownItems.length === 0 && scenes.length > 0);

  return {
    script: script || { id: 'script', title: 'Screenplay', draft: 'Draft 1.0' },
    scenes,
    breakdown: activeBreakdown,
    lintFindings,
    needsReviewCount,
    isPartial,
    generatedAt: new Date().toISOString().slice(0, 10)
  };
}

export function exportClientCsv(payload, csvType) {
  const { script, scenes, breakdown } = payload;
  const safeId = (script.title || script.id || 'screenplay').replace(/[^a-zA-Z0-9_-]+/g, '_');
  const fmtScenes = (b) => {
    const arr = Array.isArray(b.scenes) && b.scenes.length > 0 ? b.scenes : (b.sceneNumber ? [b.sceneNumber] : []);
    return arr.join('; ');
  };

  if (csvType === 'scene_breakdown') {
    const headers = ['Scene Number', 'Slugline', 'Location', 'Time of Day', 'Elements Count', 'Needs Review Count'];
    const rows = scenes.map((sc, idx) => {
      const sNum = sc.sceneNumber || idx + 1;
      const scItems = breakdown.filter(b => Array.isArray(b.scenes) ? b.scenes.includes(sNum) : Number(b.sceneNumber) === sNum);
      const nr = scItems.filter(b => (b.status || 'Needs Review') !== 'Confirmed').length;
      return [sNum, sc.heading || sc.slugline || `SCENE ${sNum}`, sc.location || '', sc.timeOfDay || '', scItems.length, nr];
    });
    const csv = buildUtf8Csv(headers, rows);
    downloadTextFile(csv, `${safeId}_SceneBreakdown.csv`);
    return csv;
  }

  if (csvType === 'cast_breakdown') {
    const headers = ['Character', 'Scenes', 'Review Status', 'Source Snippet'];
    const rows = breakdown.filter(b => b.category === 'Cast').map(b => [b.name || '', fmtScenes(b), b.status || 'Needs Review', b.sourceSnippet || b.description || '']);
    const csv = buildUtf8Csv(headers, rows);
    downloadTextFile(csv, `${safeId}_CastBreakdown.csv`);
    return csv;
  }

  if (csvType === 'location_breakdown') {
    const headers = ['Location', 'Scenes', 'Review Status', 'Notes'];
    const rows = breakdown.filter(b => b.category === 'Locations').map(b => [b.name || '', fmtScenes(b), b.status || 'Needs Review', b.notes || b.description || b.sourceSnippet || '']);
    const csv = buildUtf8Csv(headers, rows);
    downloadTextFile(csv, `${safeId}_LocationBreakdown.csv`);
    return csv;
  }

  const headers = ['Category', 'Element', 'Scenes', 'Review Status', 'Source Snippet'];
  const rows = breakdown.filter(b => b.category !== 'Cast' && b.category !== 'Locations').map(b => [b.category || 'Props', b.name || '', fmtScenes(b), b.status || 'Needs Review', b.sourceSnippet || b.description || '']);
  const csv = buildUtf8Csv(headers, rows);
  downloadTextFile(csv, `${safeId}_PropsAndElements.csv`);
  return csv;
}

export function hasNonAscii(str) {
  return /[^\x20-\x7E]/.test(String(str || ''));
}

export function renderUnicodeCellJpeg(text, maxWidthPt = 140, fontSizePt = 8, colorRgb = [0.12, 0.15, 0.2]) {
  if (typeof document === 'undefined') return null;
  const scale = 3;
  const pxW = Math.max(40, Math.round(maxWidthPt * scale));
  const pxH = Math.max(24, Math.round((fontSizePt + 7) * scale));
  const canvas = document.createElement('canvas');
  canvas.width = pxW;
  canvas.height = pxH;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;

  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, pxW, pxH);
  ctx.fillStyle = `rgb(${Math.round(colorRgb[0] * 255)}, ${Math.round(colorRgb[1] * 255)}, ${Math.round(colorRgb[2] * 255)})`;
  ctx.font = `${Math.round(fontSizePt * scale)}px "Nirmala UI", "Noto Sans Tamil", "Noto Sans Malayalam", "Noto Sans Devanagari", "Segoe UI", sans-serif`;
  ctx.textBaseline = 'middle';

  let str = String(text || '').replace(/[\r\n]+/g, ' ').trim();
  while (str.length > 1 && ctx.measureText(str).width > pxW - 6) {
    str = str.slice(0, -1);
  }
  ctx.fillText(str, 2, pxH / 2);

  const dataUrl = canvas.toDataURL('image/jpeg', 0.92);
  const b64 = dataUrl.split(',')[1];
  if (!b64) return null;
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return { jpegBytes: bytes, imgW: pxW, imgH: pxH, w: maxWidthPt, h: fontSizePt + 7 };
}

export function exportClientPdf(payload, pdfType) {
  const { script, scenes, breakdown, lintFindings, needsReviewCount, isPartial, generatedAt } = payload;
  const title = script.title || 'Screenplay';
  const draft = script.draft || 'Draft 1.0';
  const fmtScenes = (b) => {
    const arr = Array.isArray(b.scenes) && b.scenes.length > 0 ? b.scenes : (b.sceneNumber ? [b.sceneNumber] : []);
    return arr.length > 0 ? arr.map(s => `#${s}`).join(', ') : 'N/A';
  };

  let headerTitle = 'COMPLETE PRODUCTION BREAKDOWN';
  let cols = ['CATEGORY', 'ELEMENT', 'SCENES', 'STATUS', 'DETAILS'];
  let xs = [42, 122, 268, 330, 405];
  let rows = [];

  if (pdfType === 'complete_breakdown') {
    rows = breakdown.map(b => [b.category || 'Props', b.name || '', fmtScenes(b), b.status || 'Needs Review', b.sourceSnippet || b.description || b.notes || '']);
  } else if (pdfType === 'scene_breakdown') {
    headerTitle = 'SCENE-BY-SCENE BREAKDOWN';
    cols = ['SCENE', 'HEADING / SLUGLINE', 'BLOCKS', 'TAGGED', 'NEEDS REVIEW'];
    xs = [42, 95, 345, 415, 485];
    rows = scenes.map((sc, idx) => {
      const sNum = sc.sceneNumber || idx + 1;
      const scItems = breakdown.filter(b => Array.isArray(b.scenes) ? b.scenes.includes(sNum) : Number(b.sceneNumber) === sNum);
      const nr = scItems.filter(b => (b.status || 'Needs Review') !== 'Confirmed').length;
      return [`#${sNum}`, sc.heading || sc.slugline || `SCENE ${sNum}`, String((sc.blocks || []).length), String(scItems.length), String(nr)];
    });
  } else if (pdfType === 'cast_list') {
    headerTitle = 'CAST LIST';
    cols = ['CHARACTER', 'SCENES', 'STATUS', 'SOURCE SNIPPET', ''];
    rows = breakdown.filter(b => b.category === 'Cast').map(b => [b.name || '', fmtScenes(b), b.status || 'Needs Review', b.sourceSnippet || b.description || '', '']);
  } else if (pdfType === 'location_list') {
    headerTitle = 'LOCATION LIST';
    cols = ['LOCATION', 'SCENES', 'STATUS', 'NOTES', ''];
    rows = breakdown.filter(b => b.category === 'Locations').map(b => [b.name || '', fmtScenes(b), b.status || 'Needs Review', b.notes || b.description || '', '']);
  } else if (pdfType === 'props_elements') {
    headerTitle = 'PROPS & PRODUCTION ELEMENTS';
    rows = breakdown.filter(b => b.category !== 'Cast' && b.category !== 'Locations').map(b => [b.category || 'Props', b.name || '', fmtScenes(b), b.status || 'Needs Review', b.sourceSnippet || b.description || '']);
  } else if (pdfType === 'needs_review') {
    headerTitle = 'NEEDS REVIEW ITEMS';
    rows = breakdown.filter(b => (b.status || 'Needs Review') !== 'Confirmed').map(b => [b.category || 'Props', b.name || '', fmtScenes(b), b.status || 'Needs Review', b.sourceSnippet || b.description || '']);
  } else if (pdfType === 'lint_report') {
    headerTitle = 'SCREENPLAY LINT REPORT';
    cols = ['SEVERITY', 'RULE ID', 'LOCATION', 'MESSAGE', ''];
    xs = [42, 108, 225, 300, 560];
    rows = lintFindings.map(f => [f.severity || 'INFO', f.rule_id || 'LINT', f.sceneNumber ? `Scene #${f.sceneNumber}` : (f.line ? `Line ${f.line}` : 'Document'), f.message || '', '']);
  }

  const perPage = 20;
  const totalPages = Math.max(1, Math.ceil(rows.length / perPage));
  const pages = [];

  for (let p = 0; p < totalPages; p++) {
    const pVectors = [];
    const pTexts = [];
    const pImages = [];
    pVectors.push({ type: 'rect', x: 36, y: 734, w: 540, h: 34, fill: [0.08, 0.14, 0.25] });
    pTexts.push({ text: `SCRIPTORA -- ${headerTitle}`, x: 44, y: 752, font: 'F2', size: 10, color: [1, 1, 1] });
    const subLine = `${title} (${draft}) | Date: ${generatedAt}${isPartial ? ' | PARTIAL ANALYSIS' : ''}`;
    if (hasNonAscii(subLine)) {
      const img = renderUnicodeCellJpeg(subLine, 440, 8, [0.1, 0.15, 0.25]);
      if (img) pImages.push({ ...img, x: 44, y: 737 });
    } else {
      pTexts.push({ text: subLine, x: 44, y: 740, font: 'F1', size: 7.5, color: [0.75, 0.85, 1] });
    }
    pTexts.push({ text: `Page ${p + 1} of ${totalPages}`, x: 505, y: 747, font: 'F2', size: 8.5, color: [1, 1, 1] });

    let y = 706;
    pVectors.push({ type: 'rect', x: 36, y, w: 540, h: 18, fill: [0.93, 0.94, 0.96], stroke: [0.8, 0.83, 0.88], lineWidth: 0.7 });
    for (let c = 0; c < cols.length; c++) {
      if (cols[c]) pTexts.push({ text: cols[c], x: xs[c], y: y + 5, font: 'F2', size: 7.5, color: [0.25, 0.3, 0.38] });
    }

    const slice = rows.slice(p * perPage, (p + 1) * perPage);
    if (slice.length === 0) {
      y -= 26;
      pTexts.push({ text: 'No records available for this export view.', x: 44, y, font: 'F1', size: 9, color: [0.45, 0.48, 0.55] });
    } else {
      for (const row of slice) {
        y -= 23;
        pVectors.push({ type: 'rect', x: 36, y, w: 540, h: 21, fill: [1, 1, 1], stroke: [0.88, 0.9, 0.93], lineWidth: 0.5 });
        for (let c = 0; c < cols.length; c++) {
          if (!cols[c]) continue;
          const maxW = (c + 1 < cols.length && xs[c + 1] > xs[c]) ? (xs[c + 1] - xs[c] - 8) : (568 - xs[c]);
          const cellText = String(row[c] || '');
          if (hasNonAscii(cellText)) {
            const img = renderUnicodeCellJpeg(cellText, Math.max(40, maxW), 7.5, [0.15, 0.18, 0.22]);
            if (img) {
              pImages.push({ ...img, x: xs[c], y: y + 3 });
            } else {
              pTexts.push({ text: '[Unicode text - use CSV/Browser]', x: xs[c], y: y + 7, font: 'F1', size: 7, color: [0.5, 0.3, 0.2] });
            }
          } else {
            pTexts.push({ text: truncatePdfText(cellText, Math.max(40, maxW), 7.5, 'F1'), x: xs[c], y: y + 7, font: 'F1', size: 7.5, color: [0.15, 0.18, 0.22] });
          }
        }
      }
    }

    pVectors.push({ type: 'line', x1: 36, y1: 50, x2: 576, y2: 50, stroke: [0.8, 0.8, 0.8], lineWidth: 0.7 });
    pTexts.push({ text: `SCRIPTORA Deterministic Export | Needs Review items: ${needsReviewCount}`, x: 36, y: 38, font: 'F2', size: 7.5, color: [0.4, 0.45, 0.5] });
    pTexts.push({ text: `Page ${p + 1} of ${totalPages}`, x: 510, y: 38, font: 'F1', size: 7.5, color: [0.4, 0.45, 0.5] });
    pages.push({ vectors: pVectors, texts: pTexts, images: pImages });
  }

  const blob = compilePdfDocument(pages);
  const safeId = title.replace(/[^a-zA-Z0-9_-]+/g, '_');
  downloadPdfBlob(blob, `${pdfType}_${safeId}.pdf`);
  return blob;
}
