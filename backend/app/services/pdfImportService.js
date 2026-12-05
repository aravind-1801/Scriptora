/**
 * SCRIPTORA — Real Backend Screenplay PDF Extraction, OCR Fallback & Temporary Import Session Service
 *
 * Pipeline:
 * 1. Validate PDF magic header, size (<= 25 MB), encryption, corruption, page limit (<= 250 pages).
 * 2. Extract positioned text runs (x, y, font size/style, rotation) per page using `pdfjs-dist`.
 * 3. Extract embedded raster images cleanly via XObject decoding + `@napi-rs/canvas`, ignoring tiny
 *    artifacts and repeated page-header/watermark logos.
 * 4. For sparse/scanned pages with minimal text layer, render via `@napi-rs/canvas` and run
 *    `tesseract.js` OCR with line bounding boxes to preserve screenplay column alignment.
 * 5. Feed pages into deterministic `structureExtractedPdfToScreenplay` and store ONLY a short-lived
 *    preview session (with zero raw PDF retention after parse/confirm/cancel).
 */

import crypto from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { structureExtractedPdfToScreenplay, buildNativeScreenplayFromClassified } from './screenplayPdfStructurer.js';
import * as scriptService from './scriptService.js';
import * as screenplayService from './screenplayService.js';

let cachedPdfjsLib = null;
let cachedCreateCanvas = undefined;

async function getPdfJsLib() {
  if (!cachedPdfjsLib) {
    cachedPdfjsLib = await import('pdfjs-dist/legacy/build/pdf.mjs');
  }
  return cachedPdfjsLib;
}

async function getCreateCanvas() {
  if (cachedCreateCanvas !== undefined) return cachedCreateCanvas;
  try {
    const mod = await import('@napi-rs/canvas');
    cachedCreateCanvas = mod.createCanvas || mod.default?.createCanvas || null;
  } catch {
    cachedCreateCanvas = null;
  }
  return cachedCreateCanvas;
}

export const MAX_PDF_BYTES = 25 * 1024 * 1024; // 25 MB
export const MAX_PDF_PAGES = 250;
const PREVIEW_TTL_MS = 15 * 60 * 1000;
const MAX_PENDING_SESSIONS = 40;

const pendingImportSessions = new Map();

function pruneExpiredSessions() {
  const now = Date.now();
  for (const [token, sess] of pendingImportSessions.entries()) {
    if (now - sess.createdAt > PREVIEW_TTL_MS) {
      pendingImportSessions.delete(token);
    }
  }
  while (pendingImportSessions.size > MAX_PENDING_SESSIONS) {
    const oldestKey = pendingImportSessions.keys().next().value;
    if (oldestKey) pendingImportSessions.delete(oldestKey);
    else break;
  }
}

export class PdfImportValidationError extends Error {
  constructor(message, code = 'PDF_INVALID', status = 400) {
    super(message);
    this.name = 'PdfImportValidationError';
    this.code = code;
    this.status = status;
  }
}

/**
 * Validates raw uploaded buffer before handing off to pdfjs.
 */
export function validatePdfBuffer(buffer, filename = '') {
  if (!buffer || buffer.length === 0) {
    throw new PdfImportValidationError('The uploaded PDF file is empty (0 bytes).', 'PDF_EMPTY', 400);
  }
  if (buffer.length > MAX_PDF_BYTES) {
    throw new PdfImportValidationError(
      `PDF exceeds the 25 MB upload limit (${(buffer.length / (1024 * 1024)).toFixed(1)} MB uploaded).`,
      'PDF_TOO_LARGE',
      413
    );
  }
  const head = buffer.subarray(0, Math.min(1024, buffer.length)).toString('latin1');
  if (!head.includes('%PDF-')) {
    throw new PdfImportValidationError(
      `"${filename || 'file'}" does not have a valid PDF file header (%PDF-). Please select a valid screenplay PDF.`,
      'PDF_INVALID_FORMAT',
      400
    );
  }
}

function getFontFlags(fontName = '', styles = {}) {
  const styleObj = styles?.[fontName] || {};
  const family = String(styleObj.fontFamily || fontName || '').toLowerCase();
  return {
    isBold: /bold|black|heavy|demi/.test(family),
    isItalic: /italic|oblique|slant/.test(family)
  };
}

/**
 * Merges pdfjs text items on a page into visual lines preserving large horizontal column splits (dual dialogue).
 */
function extractLinesFromTextContent(textContent, viewport) {
  const styles = textContent?.styles || {};
  const rawTokens = [];

  for (const item of textContent?.items || []) {
    if (!item || typeof item.str !== 'string') continue;
    const text = item.str.replace(/[\u200B-\u200D\uFEFF]/g, '');
    if (!text) continue;

    const tx = item.transform || [1, 0, 0, 1, 0, 0];
    // Transform matrix skew check: rotated diagonal watermarks have large tx[1]/tx[2]
    const skew = Math.max(Math.abs(tx[1] || 0), Math.abs(tx[2] || 0));
    const fontSize = Math.hypot(tx[0] || 0, tx[1] || 0) || item.height || 12;
    const isRotatedWatermark = skew > Math.max(2.5, fontSize * 0.25);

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
      isWatermark: isRotatedWatermark,
      source: 'text',
      ocrConfidence: null
    });
  }

  // Sort top-to-bottom, then left-to-right
  rawTokens.sort((a, b) => {
    if (Math.abs(a.yPt - b.yPt) > 3.2) return a.yPt - b.yPt;
    return a.xPt - b.xPt;
  });

  const lines = [];
  for (const tok of rawTokens) {
    if (!tok.text.trim()) continue;
    if (tok.isWatermark) {
      lines.push({
        ...tok,
        text: tok.text.trim()
      });
      continue;
    }

    // Group tokens sharing same Y baseline, UNLESS separated by a large dual-dialogue horizontal gutter (>= 90pt)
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

/**
 * Safely resolves an XObject image from pdfjs page object registries and encodes to PNG data URL.
 */
async function resolvePdfObjWithTimeout(store, name, timeoutMs = 1500) {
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
        const val = store.get(name);
        clearTimeout(timer);
        settled = true;
        resolve(val);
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

function encodePdfImageObjToPng(imgObj, createCanvasFn) {
  if (!createCanvasFn || !imgObj || !imgObj.data || !imgObj.width || !imgObj.height) return null;
  const { width, height, data, kind } = imgObj;
  // Filter tiny spacer pixels / vector divider strips
  if (width < 48 || height < 48) return null;

  const rgba = new Uint8ClampedArray(width * height * 4);
  if (kind === 3 || data.length === width * height * 4) {
    // RGBA_32BPP
    rgba.set(data.subarray(0, rgba.length));
  } else if (kind === 2 || data.length === width * height * 3) {
    // RGB_24BPP
    for (let i = 0, p = 0; i < width * height && p + 2 < data.length; i++, p += 3) {
      const o = i * 4;
      rgba[o] = data[p];
      rgba[o + 1] = data[p + 1];
      rgba[o + 2] = data[p + 2];
      rgba[o + 3] = 255;
    }
  } else if (kind === 1 || data.length === width * height) {
    // GRAYSCALE_1BPP (or 8-bit gray)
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

  // Scale oversized raw embedded bitmaps down smoothly to <= 1200px width for fast preview/storage
  const maxDim = 1200;
  const scale = width > maxDim || height > maxDim ? Math.min(maxDim / width, maxDim / height) : 1;
  const targetW = Math.max(1, Math.round(width * scale));
  const targetH = Math.max(1, Math.round(height * scale));

  const srcCanvas = createCanvasFn(width, height);
  const srcCtx = srcCanvas.getContext('2d');
  const imgData = srcCtx.createImageData(width, height);
  imgData.data.set(rgba);
  srcCtx.putImageData(imgData, 0, 0);

  let outBuffer;
  if (scale < 1) {
    const dstCanvas = createCanvasFn(targetW, targetH);
    const dstCtx = dstCanvas.getContext('2d');
    dstCtx.drawImage(srcCanvas, 0, 0, targetW, targetH);
    outBuffer = dstCanvas.toBuffer('image/jpeg', 85);
    return {
      mimeType: 'image/jpeg',
      widthPx: targetW,
      heightPx: targetH,
      buffer: outBuffer,
      dataUrl: `data:image/jpeg;base64,${outBuffer.toString('base64')}`,
      hash: crypto.createHash('sha256').update(outBuffer).digest('hex')
    };
  }

  outBuffer = srcCanvas.toBuffer('image/png');
  return {
    mimeType: 'image/png',
    widthPx: width,
    heightPx: height,
    buffer: outBuffer,
    dataUrl: `data:image/png;base64,${outBuffer.toString('base64')}`,
    hash: crypto.createHash('sha256').update(outBuffer).digest('hex')
  };
}

function multiplyTransform(m1, m2) {
  return [
    m1[0] * m2[0] + m1[1] * m2[2],
    m1[0] * m2[1] + m1[1] * m2[3],
    m1[2] * m2[0] + m1[3] * m2[2],
    m1[2] * m2[1] + m1[3] * m2[3],
    m1[4] * m2[0] + m1[5] * m2[2] + m2[4],
    m1[4] * m2[1] + m1[5] * m2[3] + m2[5]
  ];
}

async function extractPageImages(page, viewport, pageNumber, skipLargeFullPageBg = false, pdfjsLib = null, createCanvasFn = null) {
  if (!createCanvasFn) return [];
  const opList = await page.getOperatorList().catch(() => null);
  if (!opList) return [];

  const OPS = pdfjsLib?.OPS || {};
  const ctmStack = [];
  let ctm = [1, 0, 0, 1, 0, 0];
  const images = [];
  const seenNames = new Set();

  for (let i = 0; i < opList.fnArray.length; i++) {
    const fn = opList.fnArray[i];
    const args = opList.argsArray[i];

    if (fn === OPS.save) {
      ctmStack.push([...ctm]);
    } else if (fn === OPS.restore) {
      if (ctmStack.length > 0) ctm = ctmStack.pop();
    } else if (fn === OPS.transform && Array.isArray(args) && args.length >= 6) {
      ctm = multiplyTransform(args, ctm);
    } else if (fn === OPS.paintImageXObject && args?.[0]) {
      const objName = args[0];
      if (seenNames.has(objName)) continue;
      seenNames.add(objName);

      // Compute approximate top-left Y position in PDF points
      const drawHeight = Math.abs(ctm[3] || 0);
      const drawWidth = Math.abs(ctm[0] || 0);
      // Full-page scanned image covering >= 85% of page area is not an inline storyboard figure
      if (skipLargeFullPageBg && drawWidth >= viewport.width * 0.82 && drawHeight >= viewport.height * 0.82) {
        continue;
      }

      const rawObj = objName.startsWith('g_')
        ? await resolvePdfObjWithTimeout(page.commonObjs, objName)
        : await resolvePdfObjWithTimeout(page.objs, objName);

      const encoded = encodePdfImageObjToPng(rawObj, createCanvasFn);
      if (!encoded) continue;

      const pdfBottomY = ctm[5] ?? 0;
      const topY = Math.max(0, (viewport.height || 792) - (pdfBottomY + drawHeight));
      images.push({
        id: `pdf-img-p${pageNumber}-${images.length + 1}`,
        pageNumber,
        yPt: topY,
        ...encoded
      });
    } else if (fn === OPS.paintInlineImageXObject && args?.[0]) {
      const drawHeight = Math.abs(ctm[3] || 0);
      const drawWidth = Math.abs(ctm[0] || 0);
      if (skipLargeFullPageBg && drawWidth >= viewport.width * 0.82 && drawHeight >= viewport.height * 0.82) {
        continue;
      }
      const encoded = encodePdfImageObjToPng(args[0], createCanvasFn);
      if (!encoded) continue;
      const topY = Math.max(0, (viewport.height || 792) - ((ctm[5] ?? 0) + drawHeight));
      images.push({
        id: `pdf-img-p${pageNumber}-${images.length + 1}`,
        pageNumber,
        yPt: topY,
        ...encoded
      });
    }
  }

  return images;
}

/**
 * Renders a scanned/sparse page to PNG and runs Tesseract OCR retaining bbox coordinates.
 */
async function ocrPageViaCanvas(page, worker, pageNumber, scale = 2.0, createCanvasFn = null) {
  if (!createCanvasFn) {
    throw new Error('Server raster canvas unavailable for OCR rendering.');
  }
  const viewport = page.getViewport({ scale });
  const canvas = createCanvasFn(Math.ceil(viewport.width), Math.ceil(viewport.height));
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);

  await page.render({ canvasContext: ctx, viewport, canvas }).promise;
  const pngBuffer = canvas.toBuffer('image/png');
  const result = await worker.recognize(pngBuffer, {}, { blocks: true });

  const lines = [];
  const rawBlocks = result?.data?.blocks || [];
  for (const blk of rawBlocks) {
    for (const para of blk.paragraphs || []) {
      for (const ln of para.lines || []) {
        const text = String(ln.text || '').replace(/\s+/g, ' ').trim();
        if (!text) continue;
        const bbox = ln.bbox || { x0: 140, y0: 100, x1: 600, y1: 120 };
        lines.push({
          text,
          xPt: bbox.x0 / scale,
          yPt: bbox.y0 / scale,
          endXPt: bbox.x1 / scale,
          widthPt: Math.max(10, (bbox.x1 - bbox.x0) / scale),
          heightPt: Math.max(8, (bbox.y1 - bbox.y0) / scale),
          fontSize: 12,
          fontName: 'OCR-Courier',
          isBold: false,
          isItalic: false,
          isWatermark: false,
          source: 'ocr',
          ocrConfidence: typeof ln.confidence === 'number' ? ln.confidence : null
        });
      }
    }
  }

  lines.sort((a, b) => a.yPt - b.yPt || a.xPt - b.xPt);
  return lines;
}

/**
 * Parses an uploaded PDF Buffer, extracts text/layout/images + OCR fallback,
 * converts to native SCRIPTORA screenplay preview, and creates a short-lived preview token.
 */
export async function parsePdfForImportPreview({
  buffer,
  filename = 'screenplay.pdf',
  userId,
  includeTitlePage = true,
  enableOcr = true,
  onProgress = null
}) {
  pruneExpiredSessions();
  validatePdfBuffer(buffer, filename);

  // Use short-lived temp file check & explicit buffer scoping so raw PDF never lingers
  let pdfDoc = null;
  let ocrWorker = null;
  const ocrErrors = [];

  try {
    const pdfjsLib = await getPdfJsLib();
    const createCanvasFn = await getCreateCanvas();

    const loadingTask = pdfjsLib.getDocument({
      data: new Uint8Array(buffer),
      verbosity: 0,
      isEvalSupported: false,
      useSystemFonts: true
    });

    try {
      pdfDoc = await loadingTask.promise;
    } catch (err) {
      const msg = String(err?.message || '');
      if (err?.name === 'PasswordException' || /password/i.test(msg)) {
        throw new PdfImportValidationError(
          'This PDF is encrypted or password-protected. Unlock the PDF before importing into SCRIPTORA.',
          'PDF_ENCRYPTED',
          422
        );
      }
      throw new PdfImportValidationError(
        `Unable to read PDF structure (${msg || 'corrupted or unsupported PDF'}).`,
        'PDF_CORRUPTED',
        422
      );
    }

    const totalPages = pdfDoc.numPages || 0;
    if (totalPages === 0) {
      throw new PdfImportValidationError('The uploaded PDF contains zero pages.', 'PDF_EMPTY', 400);
    }
    if (totalPages > MAX_PDF_PAGES) {
      throw new PdfImportValidationError(
        `This PDF has ${totalPages} pages, which exceeds the ${MAX_PDF_PAGES}-page screenplay import cap.`,
        'PDF_TOO_MANY_PAGES',
        422
      );
    }

    const extractedPages = [];
    const imageHashCount = new Map();

    for (let pageNum = 1; pageNum <= totalPages; pageNum++) {
      if (typeof onProgress === 'function') {
        onProgress({ stage: 'extracting', page: pageNum, totalPages });
      }
      const page = await pdfDoc.getPage(pageNum);
      const viewport = page.getViewport({ scale: 1.0 });
      const textContent = await page.getTextContent({ includeMarkedContent: false });
      let lines = extractLinesFromTextContent(textContent, viewport);

      const meaningfulChars = lines
        .filter(l => !l.isWatermark)
        .map(l => l.text.replace(/\s+/g, ''))
        .join('').length;

      let usedOcr = false;
      const isSparseText = meaningfulChars < 16;

      if (isSparseText && enableOcr && process.env.DISABLE_OCR_FALLBACK !== 'true') {
        try {
          if (typeof onProgress === 'function') {
            onProgress({ stage: 'ocr', page: pageNum, totalPages });
          }
          if (createCanvasFn) {
            if (!ocrWorker) {
              const tess = await import('tesseract.js');
              const createWorkerFn = tess.createWorker || tess.default?.createWorker;
              const cachePath = path.join(os.tmpdir(), 'scriptora-tesseract-cache');
              fs.mkdirSync(cachePath, { recursive: true });
              ocrWorker = await createWorkerFn('eng', 1, {
                cachePath,
                logger: () => {}
              });
            }
            const ocrLines = await ocrPageViaCanvas(page, ocrWorker, pageNum, 2.0, createCanvasFn);
            if (ocrLines.length > 0) {
              lines = ocrLines;
              usedOcr = true;
            }
          } else {
            ocrErrors.push({
              pageNumber: pageNum,
              reason: 'Canvas rendering unavailable on server host'
            });
          }
        } catch (ocrErr) {
          ocrErrors.push({
            pageNumber: pageNum,
            reason: ocrErr?.message || 'OCR engine unavailable offline'
          });
        }
      }

      // Extract non-full-page embedded images
      const pageImages = await extractPageImages(page, viewport, pageNum, usedOcr || isSparseText, pdfjsLib, createCanvasFn);
      for (const img of pageImages) {
        imageHashCount.set(img.hash, (imageHashCount.get(img.hash) || 0) + 1);
      }

      extractedPages.push({
        pageNumber: pageNum,
        widthPt: viewport.width || 612,
        heightPt: viewport.height || 792,
        usedOcr,
        lines,
        images: pageImages
      });
    }

    // Deduplicate identical images repeated across >= 3 pages (watermark / header logos)
    const repeatedLogoThreshold = totalPages >= 4 ? 3 : Infinity;
    for (const p of extractedPages) {
      p.images = (p.images || []).filter(img => (imageHashCount.get(img.hash) || 0) < repeatedLogoThreshold);
    }

    const totalTextLines = extractedPages.reduce((sum, p) => sum + (p.lines?.length || 0), 0);
    const totalImages = extractedPages.reduce((sum, p) => sum + (p.images?.length || 0), 0);

    if (totalTextLines === 0 && totalImages === 0) {
      if (ocrErrors.length > 0) {
        throw new PdfImportValidationError(
          `This PDF appears to be scanned/image-only with no text layer, and OCR could not complete (${ocrErrors[0].reason}).`,
          'PDF_OCR_FAILED',
          422
        );
      }
      throw new PdfImportValidationError(
        'No readable screenplay text or figures could be extracted from this PDF.',
        'PDF_NO_READABLE_CONTENT',
        422
      );
    }

    const structured = structureExtractedPdfToScreenplay(extractedPages, {
      filename,
      includeTitlePage
    });

    const previewToken = `imp_${crypto.randomBytes(16).toString('hex')}`;
    const imageMap = {};
    for (const p of extractedPages) {
      for (const img of p.images || []) {
        imageMap[img.dataUrl] = {
          buffer: img.buffer,
          mimeType: img.mimeType,
          id: img.id
        };
      }
    }

    pendingImportSessions.set(previewToken, {
      token: previewToken,
      userId,
      filename,
      createdAt: Date.now(),
      screenplay: structured.screenplay,
      imageMap
    });

    return {
      previewToken,
      filename,
      screenplay: structured.screenplay,
      titleDetection: structured.titleDetection,
      stats: structured.stats,
      uncertainItems: structured.uncertainItems,
      diagnostics: {
        ...structured.diagnostics,
        ocrErrors
      }
    };
  } finally {
    if (ocrWorker) {
      await ocrWorker.terminate().catch(() => {});
    }
    if (pdfDoc && typeof pdfDoc.destroy === 'function') {
      await pdfDoc.destroy().catch(() => {});
    }
  }
}

/**
 * Optionally uploads large extracted embedded PDF figures to Supabase Storage so JSON shards remain compact.
 */
async function persistImportedImageAsset(imgEntry, userId, scriptId) {
  const baseUrl = (process.env.SUPABASE_URL || '').replace(/\/+$/, '');
  const svcKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!baseUrl || !svcKey || process.env.NODE_ENV === 'test' && process.env.ENABLE_CLOUD_DB !== 'true') {
    return null;
  }

  const ext = imgEntry.mimeType === 'image/jpeg' ? 'jpg' : 'png';
  const objPath = `imported/${userId}/${scriptId}/${imgEntry.id}.${ext}`;
  try {
    const res = await fetch(`${baseUrl}/storage/v1/object/storyboards/${objPath}`, {
      method: 'POST',
      headers: {
        apikey: svcKey,
        Authorization: `Bearer ${svcKey}`,
        'Content-Type': imgEntry.mimeType,
        'x-upsert': 'true'
      },
      body: imgEntry.buffer
    });
    if (res.ok) {
      return `${baseUrl}/storage/v1/object/public/storyboards/${objPath}`;
    }
  } catch {}
  return null;
}

/**
 * Confirms a previewed PDF import, creating a genuine SCRIPTORA script & native screenplay project,
 * then immediately purges the temporary import session.
 */
export async function confirmPdfImportSession({
  previewToken,
  user,
  title,
  format = 'Feature',
  genre = 'Drama',
  draft,
  titlePage,
  scenes
}) {
  pruneExpiredSessions();
  if (!user || !user.id) {
    throw new PdfImportValidationError('Authentication required to create imported screenplay.', 'AUTH_REQUIRED', 401);
  }

  const session = previewToken ? pendingImportSessions.get(previewToken) : null;
  if (previewToken && session && session.userId && session.userId !== user.id) {
    throw new PdfImportValidationError('Unauthorized access to pending PDF import.', 'FORBIDDEN', 403);
  }

  const sourceScreenplay = session?.screenplay || null;
  const resolvedScenes = Array.isArray(scenes) && scenes.length > 0
    ? scenes
    : sourceScreenplay?.scenes;

  if (!Array.isArray(resolvedScenes) || resolvedScenes.length === 0) {
    throw new PdfImportValidationError(
      'Import preview expired or screenplay scenes are missing. Please upload the PDF again.',
      'IMPORT_SESSION_EXPIRED',
      410
    );
  }

  const finalTitle = String(title || titlePage?.title || sourceScreenplay?.title || 'Imported Screenplay').trim();
  const finalTitlePage = {
    ...(sourceScreenplay?.titlePage || {}),
    ...(titlePage || {}),
    title: finalTitle
  };
  finalTitlePage.contact = [finalTitlePage.phone, finalTitlePage.email, finalTitlePage.address]
    .filter(Boolean)
    .join(' · ') || finalTitlePage.contact || '';

  // Clean importReview metadata inside confirmed blocks unless user kept something useful, preserving clean native shape
  let wordCount = 0;
  const cleanedScenes = resolvedScenes.map((sc, sIdx) => {
    const blocks = (sc.blocks || []).map((b, bIdx) => {
      const textVal = b.type === 'dual'
        ? `${b.char1 || ''} ${b.dia1 || ''} ${b.char2 || ''} ${b.dia2 || ''}`
        : (b.content || '');
      wordCount += textVal.trim() ? textVal.trim().split(/\s+/).length : 0;
      const out = {
        ...b,
        id: b.id || `imp-s${sIdx + 1}-b${bIdx + 1}`
      };
      delete out.uncertain;
      delete out.uncertainReason;
      return out;
    });
    const firstSceneBlock = blocks.find(b => b.type === 'scene');
    return {
      id: sc.id || `scene-${sIdx + 1}`,
      number: sc.number || sIdx + 1,
      slugline: sc.slugline ?? firstSceneBlock?.content ?? '',
      blocks
    };
  });

  // Create new screenplay project without disturbing existing scripts
  const createdScript = scriptService.createScript({
    title: finalTitle,
    format,
    genre
  }, user);

  // If image blocks contain preview data URLs and cloud storage is available, offload binaries cleanly
  if (session?.imageMap) {
    for (const sc of cleanedScenes) {
      for (const b of sc.blocks) {
        if (b.type === 'image' && b.url && session.imageMap[b.url]) {
          const uploadedUrl = await persistImportedImageAsset(session.imageMap[b.url], user.id, createdScript.id);
          if (uploadedUrl) {
            b.url = uploadedUrl;
            b.content = uploadedUrl;
          }
        }
      }
    }
  }

  const builtMeta = buildNativeScreenplayFromClassified({
    blocks: cleanedScenes.flatMap(sc => sc.blocks),
    titlePage: finalTitlePage,
    draft: draft || sourceScreenplay?.draft || 'Draft 1.0'
  });

  const savedScreenplay = screenplayService.saveScreenplay(createdScript.id, {
    id: createdScript.id,
    title: finalTitle,
    draft: draft || sourceScreenplay?.draft || 'Draft 1.0',
    pageCount: builtMeta.screenplay.pageCount,
    wordCount,
    titlePage: finalTitlePage,
    scenes: cleanedScenes,
    importMetadata: {
      sourceFormat: 'pdf',
      sourceFilename: session?.filename || '',
      importedAt: new Date().toISOString()
    }
  });

  scriptService.updateScript(createdScript.id, {
    title: finalTitle,
    draft: draft || sourceScreenplay?.draft || 'Draft 1.0',
    pages: savedScreenplay.pageCount || builtMeta.screenplay.pageCount,
    wordCount,
    currentScene: cleanedScenes[0]?.slugline || 'Scene 1'
  });

  // Purge temporary import data immediately upon commit
  if (previewToken) {
    pendingImportSessions.delete(previewToken);
  }

  return {
    script: scriptService.getScript(createdScript.id),
    screenplay: savedScreenplay
  };
}

export function cancelPdfImportSession(previewToken, userId = null) {
  if (!previewToken) return { cancelled: true };
  const existing = pendingImportSessions.get(previewToken);
  if (existing && userId && existing.userId && existing.userId !== userId) {
    return { cancelled: false };
  }
  pendingImportSessions.delete(previewToken);
  return { cancelled: true };
}
