import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';
import { db } from '../models/db.js';
import { parseScreenplay, lintScreenplay, screenplayToFountainText } from './deterministic/screenplayParser.js';
import { extractProductionBreakdownDeterministic } from './deterministic/productionExtractor.js';

let cachedCanvasMod = null;
async function getCanvasModule() {
  if (cachedCanvasMod !== null) return cachedCanvasMod;
  try {
    cachedCanvasMod = await import('@napi-rs/canvas');
  } catch {
    cachedCanvasMod = false;
  }
  return cachedCanvasMod;
}

function hasNonAscii(str) {
  return /[^\x20-\x7E]/.test(String(str || ''));
}

async function renderUnicodeCellPng(text, maxWidthPt, fontSizePt = 7.5, bgHex = '#ffffff', fgHex = '#1e293b') {
  const mod = await getCanvasModule();
  if (!mod || !mod.createCanvas) return null;
  const scale = 3;
  const pxW = Math.max(40, Math.round(maxWidthPt * scale));
  const pxH = Math.max(22, Math.round((fontSizePt + 7) * scale));
  const canvas = mod.createCanvas(pxW, pxH);
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = bgHex;
  ctx.fillRect(0, 0, pxW, pxH);
  ctx.fillStyle = fgHex;
  ctx.font = `${Math.round(fontSizePt * scale)}px "Nirmala UI", "Noto Sans Tamil", "Noto Sans Malayalam", "Noto Sans Devanagari", "Segoe UI", sans-serif`;
  ctx.textBaseline = 'middle';
  let str = String(text || '').replace(/[\r\n]+/g, ' ').trim();
  while (str.length > 1 && ctx.measureText(str).width > pxW - 6) {
    str = str.slice(0, -1);
  }
  ctx.fillText(str, 2, pxH / 2);
  return { png: canvas.toBuffer('image/png'), w: maxWidthPt, h: fontSizePt + 7 };
}

export const PDF_EXPORT_TYPES = [
  'complete_breakdown',
  'scene_breakdown',
  'cast_list',
  'location_list',
  'props_elements',
  'needs_review',
  'lint_report'
];

export const CSV_EXPORT_TYPES = [
  'scene_breakdown',
  'cast_breakdown',
  'location_breakdown',
  'props_elements'
];

export function escapeCsvCell(val) {
  if (val === null || val === undefined) return '';
  const s = String(val);
  if (/[",\r\n]/.test(s)) {
    return `"${s.replace(/"/g, '""')}"`;
  }
  return s;
}

export function rowsToUtf8Csv(headers, rows) {
  const lines = [headers.map(escapeCsvCell).join(',')];
  for (const row of rows) {
    lines.push(row.map(escapeCsvCell).join(','));
  }
  return '\uFEFF' + lines.join('\r\n');
}

function sanitizePdfStr(str) {
  return String(str ?? '')
    .replace(/[\r\n]+/g, ' ')
    .replace(/[^\x20-\x7E]/g, ' ')
    .trim();
}

export function buildExportDataset(scriptId, { screenplayOverride = null, breakdownOverride = null } = {}) {
  const script = db.scripts.find(s => s.id === scriptId) || { id: scriptId, title: 'Untitled Screenplay', draft: 'Draft 1.0' };
  const screenplay = screenplayOverride || db.screenplays?.[scriptId] || { id: scriptId, title: script.title, scenes: [] };
  const scenes = Array.isArray(screenplay.scenes) ? screenplay.scenes : [];

  const storedBreakdown = Array.isArray(breakdownOverride)
    ? breakdownOverride
    : db.productionBreakdown.filter(b => b.scriptId === scriptId && !b.deletedAt);

  const detExtraction = extractProductionBreakdownDeterministic(screenplay);
  const detItems = Array.isArray(detExtraction?.items) ? detExtraction.items : [];
  const breakdown = storedBreakdown.length > 0 ? storedBreakdown : detItems.map(it => ({
    ...it,
    status: it.status || 'Needs Review'
  }));

  const fountainText = screenplayToFountainText(screenplay);
  const parsed = parseScreenplay(fountainText, 'fountain');
  const lintFindings = lintScreenplay(fountainText, parsed, 'fountain');

  const isPartial = scenes.length === 0 || (storedBreakdown.length === 0 && scenes.length > 0);
  const needsReviewCount = breakdown.filter(b => (b.status || 'Needs Review') !== 'Confirmed').length;

  return {
    script,
    screenplay,
    scenes,
    breakdown,
    lintFindings,
    isPartial,
    needsReviewCount,
    generatedAt: new Date().toISOString().slice(0, 10)
  };
}

export function buildCsvExport(data, exportType) {
  const { scenes, breakdown } = data;
  if (exportType === 'scene_breakdown') {
    const headers = ['Scene Number', 'Slugline', 'Location', 'Time of Day', 'Elements Count', 'Needs Review Count'];
    const rows = scenes.map((sc, idx) => {
      const sNum = sc.sceneNumber || idx + 1;
      const scItems = breakdown.filter(b => Array.isArray(b.scenes) ? b.scenes.includes(sNum) : Number(b.sceneNumber) === sNum);
      const nr = scItems.filter(b => (b.status || 'Needs Review') !== 'Confirmed').length;
      return [sNum, sc.heading || sc.slugline || `SCENE ${sNum}`, sc.location || '', sc.timeOfDay || '', scItems.length, nr];
    });
    return { filename: `SceneBreakdown_${data.script.id}.csv`, content: rowsToUtf8Csv(headers, rows) };
  }

  if (exportType === 'cast_breakdown') {
    const castItems = breakdown.filter(b => b.category === 'Cast');
    const headers = ['Character', 'Scenes', 'Review Status', 'Source Snippet'];
    const rows = castItems.map(b => [
      b.name || '',
      (b.scenes || (b.sceneNumber ? [b.sceneNumber] : [])).join('; '),
      b.status || 'Needs Review',
      b.sourceSnippet || b.description || ''
    ]);
    return { filename: `CastBreakdown_${data.script.id}.csv`, content: rowsToUtf8Csv(headers, rows) };
  }

  if (exportType === 'location_breakdown') {
    const locItems = breakdown.filter(b => b.category === 'Locations');
    const headers = ['Location', 'Scenes', 'Review Status', 'Notes'];
    const rows = locItems.map(b => [
      b.name || '',
      (b.scenes || (b.sceneNumber ? [b.sceneNumber] : [])).join('; '),
      b.status || 'Needs Review',
      b.notes || b.description || b.sourceSnippet || ''
    ]);
    return { filename: `LocationBreakdown_${data.script.id}.csv`, content: rowsToUtf8Csv(headers, rows) };
  }

  if (exportType === 'props_elements') {
    const propItems = breakdown.filter(b => b.category !== 'Cast' && b.category !== 'Locations');
    const headers = ['Category', 'Element', 'Scenes', 'Review Status', 'Source Snippet'];
    const rows = propItems.map(b => [
      b.category || 'Props',
      b.name || '',
      (b.scenes || (b.sceneNumber ? [b.sceneNumber] : [])).join('; '),
      b.status || 'Needs Review',
      b.sourceSnippet || b.description || ''
    ]);
    return { filename: `PropsAndElements_${data.script.id}.csv`, content: rowsToUtf8Csv(headers, rows) };
  }

  throw new Error(`Unsupported CSV export type: ${exportType}`);
}

function getTableSpecForPdf(data, exportType) {
  const { scenes, breakdown, lintFindings } = data;
  const fmtScenes = (b) => {
    const arr = Array.isArray(b.scenes) && b.scenes.length > 0 ? b.scenes : (b.sceneNumber ? [b.sceneNumber] : []);
    return arr.length > 0 ? arr.map(s => `#${s}`).join(', ') : 'N/A';
  };

  switch (exportType) {
    case 'complete_breakdown':
      return {
        title: 'COMPLETE PRODUCTION BREAKDOWN',
        columns: ['CATEGORY', 'ELEMENT', 'SCENES', 'STATUS', 'SOURCE / NOTES'],
        widths: [82, 145, 65, 82, 166],
        rows: breakdown.map(b => [b.category || 'Props', b.name || '', fmtScenes(b), b.status || 'Needs Review', b.sourceSnippet || b.description || b.notes || ''])
      };
    case 'scene_breakdown':
      return {
        title: 'SCENE-BY-SCENE BREAKDOWN',
        columns: ['SCENE', 'HEADING / SLUGLINE', 'BLOCKS', 'TAGGED', 'NEEDS REVIEW'],
        widths: [50, 260, 65, 75, 90],
        rows: scenes.map((sc, idx) => {
          const sNum = sc.sceneNumber || idx + 1;
          const scItems = breakdown.filter(b => Array.isArray(b.scenes) ? b.scenes.includes(sNum) : Number(b.sceneNumber) === sNum);
          const nr = scItems.filter(b => (b.status || 'Needs Review') !== 'Confirmed').length;
          return [`#${sNum}`, sc.heading || sc.slugline || `SCENE ${sNum}`, String((sc.blocks || []).length), String(scItems.length), String(nr)];
        })
      };
    case 'cast_list':
      return {
        title: 'CAST LIST',
        columns: ['CHARACTER', 'SCENES', 'REVIEW STATUS', 'SOURCE SNIPPET'],
        widths: [155, 95, 95, 195],
        rows: breakdown.filter(b => b.category === 'Cast').map(b => [b.name || '', fmtScenes(b), b.status || 'Needs Review', b.sourceSnippet || b.description || ''])
      };
    case 'location_list':
      return {
        title: 'LOCATION LIST',
        columns: ['LOCATION', 'SCENES', 'REVIEW STATUS', 'NOTES'],
        widths: [190, 95, 95, 160],
        rows: breakdown.filter(b => b.category === 'Locations').map(b => [b.name || '', fmtScenes(b), b.status || 'Needs Review', b.notes || b.description || ''])
      };
    case 'props_elements':
      return {
        title: 'PROPS & PRODUCTION ELEMENTS',
        columns: ['CATEGORY', 'ELEMENT', 'SCENES', 'STATUS', 'SOURCE SNIPPET'],
        widths: [85, 145, 65, 85, 160],
        rows: breakdown.filter(b => b.category !== 'Cast' && b.category !== 'Locations').map(b => [b.category || 'Props', b.name || '', fmtScenes(b), b.status || 'Needs Review', b.sourceSnippet || b.description || ''])
      };
    case 'needs_review':
      return {
        title: 'NEEDS REVIEW ITEMS',
        columns: ['CATEGORY', 'ELEMENT', 'SCENES', 'STATUS', 'SOURCE SNIPPET'],
        widths: [85, 145, 65, 85, 160],
        rows: breakdown.filter(b => (b.status || 'Needs Review') !== 'Confirmed').map(b => [b.category || 'Props', b.name || '', fmtScenes(b), b.status || 'Needs Review', b.sourceSnippet || b.description || ''])
      };
    case 'lint_report':
      return {
        title: 'SCREENPLAY LINT REPORT',
        columns: ['SEVERITY', 'RULE ID', 'LOCATION', 'MESSAGE'],
        widths: [70, 120, 85, 265],
        rows: lintFindings.map(f => [f.severity || 'INFO', f.rule_id || 'LINT', f.sceneNumber ? `Scene #${f.sceneNumber}` : (f.line ? `Line ${f.line}` : 'Document'), f.message || ''])
      };
    default:
      throw new Error(`Unsupported PDF export type: ${exportType}`);
  }
}

export async function buildPdfExportBytes(data, exportType) {
  const spec = getTableSpecForPdf(data, exportType);
  const pdfDoc = await PDFDocument.create();
  const fontReg = await pdfDoc.embedFont(StandardFonts.Helvetica);
  const fontBold = await pdfDoc.embedFont(StandardFonts.HelveticaBold);

  const pageWidth = 612;
  const pageHeight = 792;
  const marginX = 36;
  const contentWidth = pageWidth - marginX * 2;
  const rowsPerPage = 24;
  const totalRows = spec.rows.length;
  const totalPages = Math.max(1, Math.ceil(totalRows / rowsPerPage));

  for (let p = 0; p < totalPages; p++) {
    const page = pdfDoc.addPage([pageWidth, pageHeight]);
    // Header banner
    page.drawRectangle({ x: marginX, y: 730, width: contentWidth, height: 36, color: rgb(0.08, 0.14, 0.25) });
    page.drawText(sanitizePdfStr(`SCRIPTORA -- ${spec.title}`), { x: marginX + 10, y: 749, size: 10, font: fontBold, color: rgb(1, 1, 1) });
    const sub = `${data.script.title || 'Untitled'} (${data.script.draft || 'Draft 1.0'}) | Generated: ${data.generatedAt}${data.isPartial ? ' | PARTIAL ANALYSIS' : ''}`;
    page.drawText(sanitizePdfStr(sub).slice(0, 88), { x: marginX + 10, y: 736, size: 7.5, font: fontReg, color: rgb(0.75, 0.85, 1) });
    page.drawText(`Page ${p + 1} of ${totalPages}`, { x: pageWidth - marginX - 65, y: 745, size: 8, font: fontBold, color: rgb(1, 1, 1) });

    // Table header (repeats on every page)
    let y = 704;
    page.drawRectangle({ x: marginX, y, width: contentWidth, height: 18, color: rgb(0.93, 0.94, 0.97) });
    let cx = marginX + 4;
    for (let c = 0; c < spec.columns.length; c++) {
      page.drawText(sanitizePdfStr(spec.columns[c]), { x: cx, y: y + 5, size: 7.5, font: fontBold, color: rgb(0.2, 0.25, 0.35) });
      cx += spec.widths[c];
    }

    const slice = spec.rows.slice(p * rowsPerPage, (p + 1) * rowsPerPage);
    if (slice.length === 0) {
      y -= 26;
      page.drawText('No records available for this export view.', { x: marginX + 6, y, size: 9, font: fontReg, color: rgb(0.45, 0.48, 0.55) });
    } else {
      for (const row of slice) {
        y -= 24;
        page.drawRectangle({ x: marginX, y, width: contentWidth, height: 22, borderColor: rgb(0.88, 0.9, 0.94), borderWidth: 0.5 });
        let rx = marginX + 4;
        for (let c = 0; c < spec.columns.length; c++) {
          const rawCell = String(row[c] ?? '').replace(/[\r\n]+/g, ' ').trim();
          const cellW = Math.max(36, spec.widths[c] - 6);
          if (hasNonAscii(rawCell)) {
            const shaped = await renderUnicodeCellPng(rawCell, cellW, 7.5);
            if (shaped) {
              const pngImg = await pdfDoc.embedPng(shaped.png);
              page.drawImage(pngImg, { x: rx, y: y + 3, width: shaped.w, height: shaped.h });
            } else {
              page.drawText('[Unicode - see attached UTF-8 JSON/CSV]', { x: rx, y: y + 7, size: 6.5, font: fontReg, color: rgb(0.5, 0.3, 0.2) });
            }
          } else {
            const maxChars = Math.max(8, Math.floor(spec.widths[c] / 4.6));
            const txt = sanitizePdfStr(rawCell).slice(0, maxChars);
            page.drawText(txt, { x: rx, y: y + 7, size: 7.5, font: fontReg, color: rgb(0.15, 0.18, 0.22) });
          }
          rx += spec.widths[c];
        }
      }
    }

    // Footer
    page.drawLine({ start: { x: marginX, y: 48 }, end: { x: pageWidth - marginX, y: 48 }, thickness: 0.6, color: rgb(0.8, 0.82, 0.86) });
    page.drawText(`SCRIPTORA Deterministic Pre-Production Export | Needs Review items: ${data.needsReviewCount}`, {
      x: marginX, y: 36, size: 7.5, font: fontReg, color: rgb(0.45, 0.48, 0.54)
    });
    page.drawText(`Page ${p + 1} of ${totalPages}`, { x: pageWidth - marginX - 55, y: 36, size: 7.5, font: fontReg, color: rgb(0.45, 0.48, 0.54) });
  }

  // Attach exact UTF-8 JSON source for lossless extraction alongside shaped visual glyphs
  const utf8Source = JSON.stringify({ title: data.script.title, exportType, rows: spec.rows }, null, 2);
  await pdfDoc.attach(Buffer.from(utf8Source, 'utf8'), 'scriptora_utf8_source.json', {
    mimeType: 'application/json',
    description: 'Lossless UTF-8 Unicode source rows for multilingual PDF export'
  });

  const bytes = await pdfDoc.save();
  return { filename: `${exportType}_${data.script.id}.pdf`, bytes: Buffer.from(bytes) };
}
