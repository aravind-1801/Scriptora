/**
 * SCRIPTORA — Client-Side Local PDF Extraction & Importer (IndexedDB Local Mode)
 *
 * Dynamically imports `pdfjs-dist` only when the user opens PDF Import in Local Mode,
 * extracts positioned lines, watermarks, and embedded figures via HTML5 Canvas, and feeds
 * them through the shared deterministic `structureExtractedPdfToScreenplay` converter.
 */

import { structureExtractedPdfToScreenplay, buildNativeScreenplayFromClassified } from '../utils/screenplayPdfStructurer.js';
import * as localRepo from './localRepository.js';

export const MAX_LOCAL_PDF_BYTES = 25 * 1024 * 1024;
export const MAX_LOCAL_PDF_PAGES = 250;

const localPreviewSessions = new Map();

function getFontFlags(fontName = '', styles = {}) {
  const styleObj = styles?.[fontName] || {};
  const family = String(styleObj.fontFamily || fontName || '').toLowerCase();
  return {
    isBold: /bold|black|heavy|demi/.test(family),
    isItalic: /italic|oblique|slant/.test(family)
  };
}

function extractLinesFromTextContent(textContent, viewport) {
  const styles = textContent?.styles || {};
  const rawTokens = [];

  for (const item of textContent?.items || []) {
    if (!item || typeof item.str !== 'string') continue;
    const text = item.str.replace(/[\u200B-\u200D\uFEFF]/g, '');
    if (!text) continue;

    const tx = item.transform || [1, 0, 0, 1, 0, 0];
    const skew = Math.max(Math.abs(tx[1] || 0), Math.abs(tx[2] || 0));
    const fontSize = Math.hypot(tx[0] || 0, tx[1] || 0) || item.height || 12;
    const isWatermark = skew > Math.max(2.5, fontSize * 0.25);

    const xPt = tx[4] ?? 0;
    const yPt = (viewport.height || 792) - (tx[5] ?? 0);
    const widthPt = Math.max(0, Number(item.width) || text.length * fontSize * 0.55);
    const { isBold, isItalic } = getFontFlags(item.fontName, styles);

    rawTokens.push({
      text,
      xPt,
      yPt,
      endXPt: xPt + widthPt,
      widthPt,
      heightPt: item.height || fontSize,
      fontSize,
      fontName: item.fontName || '',
      isBold,
      isItalic,
      isWatermark,
      source: 'text',
      ocrConfidence: null
    });
  }

  rawTokens.sort((a, b) => {
    if (Math.abs(a.yPt - b.yPt) > 3.2) return a.yPt - b.yPt;
    return a.xPt - b.xPt;
  });

  const lines = [];
  for (const tok of rawTokens) {
    if (!tok.text.trim()) continue;
    if (tok.isWatermark) {
      lines.push({ ...tok, text: tok.text.trim() });
      continue;
    }

    let matched = null;
    for (let i = lines.length - 1; i >= 0; i--) {
      const candidate = lines[i];
      if (candidate.isWatermark) continue;
      if (Math.abs(candidate.yPt - tok.yPt) > 3.5) {
        if (tok.yPt - candidate.yPt > 8) break;
        continue;
      }
      const gapX = tok.xPt - candidate.endXPt;
      if (gapX >= -8 && gapX <= 82) {
        matched = candidate;
        break;
      }
    }

    if (!matched) {
      lines.push({
        text: tok.text.replace(/\s+$/g, '').trimStart(),
        xPt: tok.xPt,
        yPt: tok.yPt,
        endXPt: tok.endXPt,
        widthPt: tok.widthPt,
        heightPt: tok.heightPt,
        fontSize: tok.fontSize,
        fontName: tok.fontName,
        isBold: tok.isBold,
        isItalic: tok.isItalic,
        isWatermark: false,
        source: 'text',
        ocrConfidence: null
      });
    } else {
      const gapX = tok.xPt - matched.endXPt;
      const needsSpace = gapX > Math.max(2.2, (matched.fontSize || 12) * 0.18) && !matched.text.endsWith(' ') && !tok.text.startsWith(' ');
      matched.text = `${matched.text}${needsSpace ? ' ' : ''}${tok.text.trimStart()}`.replace(/\s+$/g, '');
      matched.endXPt = Math.max(matched.endXPt, tok.endXPt);
      matched.widthPt = matched.endXPt - matched.xPt;
      matched.isBold = matched.isBold || tok.isBold;
      matched.isItalic = matched.isItalic || tok.isItalic;
    }
  }

  return lines.map(l => ({ ...l, text: l.text.trim() })).filter(l => l.text.length > 0);
}

function encodeBrowserImageObjToDataUrl(imgObj) {
  if (!imgObj || !imgObj.data || !imgObj.width || !imgObj.height) return null;
  const { width, height, data, kind } = imgObj;
  if (width < 48 || height < 48) return null;

  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;

  const imgData = ctx.createImageData(width, height);
  const rgba = imgData.data;

  if (kind === 3 || data.length === width * height * 4) {
    rgba.set(data.subarray(0, rgba.length));
  } else if (kind === 2 || data.length === width * height * 3) {
    for (let i = 0, p = 0; i < width * height && p + 2 < data.length; i++, p += 3) {
      const o = i * 4;
      rgba[o] = data[p];
      rgba[o + 1] = data[p + 1];
      rgba[o + 2] = data[p + 2];
      rgba[o + 3] = 255;
    }
  } else if (kind === 1 || data.length === width * height) {
    for (let i = 0; i < width * height && i < data.length; i++) {
      const v = data[i];
      const o = i * 4;
      rgba[o] = v;
      rgba[o + 1] = v;
      rgba[o + 2] = v;
      rgba[o + 3] = 255;
    }
  } else {
    return null;
  }

  ctx.putImageData(imgData, 0, 0);
  const dataUrl = canvas.toDataURL('image/png');
  return {
    mimeType: 'image/png',
    widthPx: width,
    heightPx: height,
    dataUrl,
    hash: `${width}x${height}:${dataUrl.slice(0, 64)}`
  };
}

async function resolvePdfObjBrowser(store, name, timeoutMs = 1500) {
  return new Promise((resolve) => {
    let settled = false;
    const timer = setTimeout(() => {
      if (!settled) {
        settled = true;
        resolve(null);
      }
    }, timeoutMs);
    try {
      if (store.has(name)) {
        clearTimeout(timer);
        settled = true;
        resolve(store.get(name));
        return;
      }
      store.get(name, (val) => {
        if (!settled) {
          clearTimeout(timer);
          settled = true;
          resolve(val || null);
        }
      });
    } catch {
      clearTimeout(timer);
      if (!settled) {
        settled = true;
        resolve(null);
      }
    }
  });
}

async function loadPdfjs() {
  const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
  if (pdfjs.GlobalWorkerOptions && !pdfjs.GlobalWorkerOptions.workerSrc) {
    pdfjs.GlobalWorkerOptions.workerSrc = new URL(
      'pdfjs-dist/legacy/build/pdf.worker.mjs',
      import.meta.url
    ).toString();
  }
  return pdfjs;
}

export async function parseLocalPdfFile(file, { includeTitlePage = true, onProgress = null } = {}) {
  if (!file) throw new Error('Please choose a PDF file to import.');
  if (file.size === 0) throw new Error('The selected PDF file is empty (0 bytes).');
  if (file.size > MAX_LOCAL_PDF_BYTES) {
    throw new Error(`PDF exceeds the 25 MB upload limit (${(file.size / (1024 * 1024)).toFixed(1)} MB).`);
  }

  const arrayBuffer = await file.arrayBuffer();
  const bytes = new Uint8Array(arrayBuffer);
  const head = new TextDecoder('latin1').decode(bytes.subarray(0, Math.min(1024, bytes.length)));
  if (!head.includes('%PDF-')) {
    throw new Error(`"${file.name}" does not appear to be a valid PDF file.`);
  }

  const pdfjsLib = await loadPdfjs();
  let pdfDoc = null;

  try {
    try {
      pdfDoc = await pdfjsLib.getDocument({
        data: bytes,
        verbosity: 0,
        isEvalSupported: false
      }).promise;
    } catch (err) {
      if (err?.name === 'PasswordException' || /password/i.test(err?.message || '')) {
        throw new Error('This PDF is encrypted or password-protected. Please unlock it before importing.');
      }
      throw new Error(`Unable to read PDF structure (${err?.message || 'corrupted PDF'}).`);
    }

    const totalPages = pdfDoc.numPages || 0;
    if (totalPages === 0) throw new Error('The selected PDF contains zero pages.');
    if (totalPages > MAX_LOCAL_PDF_PAGES) {
      throw new Error(`PDF exceeds ${MAX_LOCAL_PDF_PAGES} pages (${totalPages} pages found).`);
    }

    const pages = [];
    const imageHashCount = new Map();
    const OPS = pdfjsLib.OPS || {};

    for (let pageNum = 1; pageNum <= totalPages; pageNum++) {
      onProgress?.({ stage: 'extracting', page: pageNum, totalPages });
      const page = await pdfDoc.getPage(pageNum);
      const viewport = page.getViewport({ scale: 1.0 });
      const textContent = await page.getTextContent({ includeMarkedContent: false });
      const lines = extractLinesFromTextContent(textContent, viewport);

      const pageImages = [];
      try {
        const opList = await page.getOperatorList();
        const seen = new Set();
        for (let i = 0; i < opList.fnArray.length; i++) {
          const fn = opList.fnArray[i];
          const args = opList.argsArray[i];
          if (fn === OPS.paintImageXObject && args?.[0] && !seen.has(args[0])) {
            seen.add(args[0]);
            const rawObj = args[0].startsWith('g_')
              ? await resolvePdfObjBrowser(page.commonObjs, args[0])
              : await resolvePdfObjBrowser(page.objs, args[0]);
            const encoded = encodeBrowserImageObjToDataUrl(rawObj);
            if (encoded) {
              imageHashCount.set(encoded.hash, (imageHashCount.get(encoded.hash) || 0) + 1);
              pageImages.push({
                id: `pdf-img-p${pageNum}-${pageImages.length + 1}`,
                pageNumber: pageNum,
                yPt: 300,
                ...encoded
              });
            }
          }
        }
      } catch {}

      pages.push({
        pageNumber: pageNum,
        widthPt: viewport.width || 612,
        heightPt: viewport.height || 792,
        usedOcr: false,
        lines,
        images: pageImages
      });
    }

    const repeatedThreshold = totalPages >= 4 ? 3 : Infinity;
    for (const p of pages) {
      p.images = (p.images || []).filter(img => (imageHashCount.get(img.hash) || 0) < repeatedThreshold);
    }

    const totalLines = pages.reduce((s, p) => s + p.lines.length, 0);
    const totalImages = pages.reduce((s, p) => s + p.images.length, 0);
    if (totalLines === 0 && totalImages === 0) {
      throw new Error('This PDF contains no selectable text layer (scanned/image-only). Connect to Cloud mode to run server-side OCR fallback.');
    }

    const structured = structureExtractedPdfToScreenplay(pages, {
      filename: file.name,
      includeTitlePage
    });

    const previewToken = `loc_imp_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
    localPreviewSessions.set(previewToken, {
      screenplay: structured.screenplay,
      filename: file.name
    });

    return {
      previewToken,
      filename: file.name,
      screenplay: structured.screenplay,
      titleDetection: structured.titleDetection,
      stats: structured.stats,
      uncertainItems: structured.uncertainItems,
      diagnostics: {
        ...structured.diagnostics,
        ocrErrors: []
      }
    };
  } finally {
    if (pdfDoc && typeof pdfDoc.destroy === 'function') {
      await pdfDoc.destroy().catch(() => {});
    }
  }
}

export async function confirmLocalPdfImport({
  previewToken,
  title,
  format = 'Feature',
  genre = 'Drama',
  draft,
  titlePage,
  scenes
}) {
  const session = previewToken ? localPreviewSessions.get(previewToken) : null;
  const resolvedScenes = Array.isArray(scenes) && scenes.length > 0 ? scenes : session?.screenplay?.scenes;
  if (!Array.isArray(resolvedScenes) || resolvedScenes.length === 0) {
    throw new Error('Import preview is missing or expired. Please select the PDF again.');
  }

  const finalTitle = String(title || titlePage?.title || session?.screenplay?.title || 'Imported Screenplay').trim();
  const cleanedScenes = resolvedScenes.map((sc, sIdx) => ({
    id: sc.id || `scene-${sIdx + 1}`,
    number: sc.number || sIdx + 1,
    slugline: sc.slugline ?? sc.blocks?.find(b => b.type === 'scene')?.content ?? '',
    blocks: (sc.blocks || []).map((b, bIdx) => {
      const next = { ...b, id: b.id || `imp-s${sIdx + 1}-b${bIdx + 1}` };
      delete next.uncertain;
      delete next.uncertainReason;
      return next;
    })
  }));

  const createdScript = await localRepo.createScript({
    title: finalTitle,
    format,
    genre
  });

  const finalTitlePage = {
    ...(session?.screenplay?.titlePage || {}),
    ...(titlePage || {}),
    title: finalTitle
  };
  finalTitlePage.contact = [finalTitlePage.phone, finalTitlePage.email, finalTitlePage.address]
    .filter(Boolean)
    .join(' · ') || finalTitlePage.contact || '';

  const built = buildNativeScreenplayFromClassified({
    blocks: cleanedScenes.flatMap(sc => sc.blocks),
    titlePage: finalTitlePage,
    draft: draft || session?.screenplay?.draft || 'Draft 1.0'
  });

  const savedScreenplay = await localRepo.saveScreenplay(createdScript.id, {
    ...built.screenplay,
    id: createdScript.id,
    title: finalTitle,
    draft: draft || session?.screenplay?.draft || 'Draft 1.0',
    titlePage: finalTitlePage,
    scenes: cleanedScenes
  });

  const updatedScript = await localRepo.updateScript(createdScript.id, {
    title: finalTitle,
    draft: savedScreenplay.draft,
    pages: savedScreenplay.pageCount || built.screenplay.pageCount,
    currentScene: cleanedScenes[0]?.slugline || 'Scene 1'
  });

  if (previewToken) localPreviewSessions.delete(previewToken);

  return {
    script: updatedScript || createdScript,
    screenplay: savedScreenplay
  };
}

export function cancelLocalPdfImport(previewToken) {
  if (previewToken) localPreviewSessions.delete(previewToken);
  return { cancelled: true };
}
