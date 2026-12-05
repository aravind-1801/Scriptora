import assert from 'assert';
import { PDFDocument, StandardFonts, rgb, degrees } from 'pdf-lib';
import { createCanvas } from '@napi-rs/canvas';
import {
  parsePdfForImportPreview,
  confirmPdfImportSession,
  cancelPdfImportSession,
  MAX_PDF_BYTES,
  PdfImportValidationError
} from '../app/services/pdfImportService.js';
import { db, resetInMemoryDb } from '../app/models/db.js';
import * as scriptService from '../app/services/scriptService.js';
import * as screenplayService from '../app/services/screenplayService.js';

async function buildTextPdf(pageDrawers) {
  const doc = await PDFDocument.create();
  const courier = await doc.embedFont(StandardFonts.Courier);
  const courierBold = await doc.embedFont(StandardFonts.CourierBold);
  for (const drawer of pageDrawers) {
    const page = doc.addPage([612, 792]);
    await drawer({ doc, page, courier, courierBold, rgb, degrees });
  }
  return Buffer.from(await doc.save());
}

async function runTests() {
  resetInMemoryDb();
  const user = { id: 'user_pdf_tester', email: 'pdf@scriptora.studio', displayName: 'PDF Writer' };
  db.users.push(user);

  // Pre-existing script to verify import never overwrites or disturbs existing projects
  const existing = scriptService.createScript({ title: 'Existing Feature' }, user);
  assert(existing.id, 'Pre-existing script created');

  console.log('1. Testing Title Page + Multi-Page Screenplay + Watermark/Header/Footer + V.O./O.S./Dual Dialogue + Embedded Image...');
  const canvasImg = createCanvas(220, 140);
  const cCtx = canvasImg.getContext('2d');
  cCtx.fillStyle = '#1e293b';
  cCtx.fillRect(0, 0, 220, 140);
  cCtx.fillStyle = '#38bdf8';
  cCtx.fillRect(20, 20, 180, 100);
  const embeddedPngBytes = canvasImg.toBuffer('image/png');

  const logoCanvas = createCanvas(80, 80);
  const lCtx = logoCanvas.getContext('2d');
  lCtx.fillStyle = '#cbd5e1';
  lCtx.fillRect(10, 10, 60, 60);
  const logoBytes = logoCanvas.toBuffer('image/png');

  const multiPageBuffer = await buildTextPdf([
    // Page 1: Dedicated Title Page
    ({ page, courierBold, courier }) => {
      page.drawText('MIDNIGHT EXPRESS', { x: 220, y: 520, size: 16, font: courierBold });
      page.drawText('Written by', { x: 265, y: 470, size: 12, font: courier });
      page.drawText('Elena Vance', { x: 262, y: 450, size: 12, font: courier });
      page.drawText('elena@vancefilms.org', { x: 72, y: 120, size: 10, font: courier });
      page.drawText('+1 555 234 9988', { x: 72, y: 105, size: 10, font: courier });
      page.drawText('WGA Draft 2.0', { x: 72, y: 90, size: 10, font: courier });
    },
    // Page 2: Body start with diagonal watermark, header/footer, scene heading w/ scene numbers, action, VO, dual dialogue
    async ({ doc, page, courier, courierBold, rgb, degrees }) => {
      const embLogo = await doc.embedPng(logoBytes);
      page.drawImage(embLogo, { x: 500, y: 730, width: 52, height: 52 });
      page.drawText('MIDNIGHT EXPRESS - CONFIDENTIAL', { x: 180, y: 760, size: 9, font: courier });
      page.drawText('CONFIDENTIAL', { x: 180, y: 360, size: 42, font: courierBold, rotate: degrees(35), color: rgb(0.85, 0.85, 0.85) });
      page.drawText('2.', { x: 520, y: 760, size: 10, font: courier });

      page.drawText('1  INT. SIGNAL TOWER - NIGHT  1', { x: 108, y: 690, size: 12, font: courierBold });
      page.drawText('Rain hammers the glass. Inside, warning lights pulse amber', { x: 108, y: 660, size: 12, font: courier });
      page.drawText('across a wall of vintage analog switches.', { x: 108, y: 645, size: 12, font: courier });

      page.drawText('MAYA (V.O.)', { x: 250, y: 615, size: 12, font: courier });
      page.drawText('(on radio)', { x: 220, y: 600, size: 12, font: courier });
      page.drawText('Train seven is six minutes out.', { x: 180, y: 585, size: 12, font: courier });

      // Dual Dialogue
      page.drawText('MAYA', { x: 170, y: 540, size: 12, font: courier });
      page.drawText('LUKE', { x: 410, y: 540, size: 12, font: courier });
      page.drawText('Pull the switch!', { x: 130, y: 522, size: 12, font: courier });
      page.drawText('I am trying!', { x: 375, y: 522, size: 12, font: courier });

      page.drawText('(MORE)', { x: 265, y: 120, size: 11, font: courier });
      page.drawText('(CONTINUED)', { x: 460, y: 55, size: 10, font: courier });
    },
    // Page 3: Continuation + embedded genuine storyboard figure + transition
    async ({ doc, page, courier }) => {
      const embLogo = await doc.embedPng(logoBytes);
      page.drawImage(embLogo, { x: 500, y: 730, width: 52, height: 52 });
      const embFig = await doc.embedPng(embeddedPngBytes);
      page.drawImage(embFig, { x: 140, y: 380, width: 220, height: 140 });

      page.drawText('MIDNIGHT EXPRESS - CONFIDENTIAL', { x: 180, y: 760, size: 9, font: courier });
      page.drawText('3.', { x: 520, y: 760, size: 10, font: courier });
      page.drawText('CONTINUED:', { x: 108, y: 710, size: 11, font: courier });
      page.drawText('LUKE (CONT\'D)', { x: 250, y: 685, size: 12, font: courier });
      page.drawText('The lever is jammed!', { x: 180, y: 670, size: 12, font: courier });
      page.drawText('EXT. BRIDGE OVERPASS - DAWN', { x: 108, y: 580, size: 12, font: courier });
      page.drawText('Dawn breaks behind the steel truss.', { x: 108, y: 555, size: 12, font: courier });
      page.drawText('SMASH CUT TO:', { x: 420, y: 320, size: 12, font: courier });
    },
    // Page 4: Another repeated logo so logo repeats >= 3 pages and gets filtered as header watermark
    async ({ doc, page, courier }) => {
      const embLogo = await doc.embedPng(logoBytes);
      page.drawImage(embLogo, { x: 500, y: 730, width: 52, height: 52 });
      page.drawText('MIDNIGHT EXPRESS - CONFIDENTIAL', { x: 180, y: 760, size: 9, font: courier });
      page.drawText('4.', { x: 520, y: 760, size: 10, font: courier });
      page.drawText('FADE OUT.', { x: 450, y: 650, size: 12, font: courier });
    }
  ]);

  const preview1 = await parsePdfForImportPreview({
    buffer: multiPageBuffer,
    filename: 'midnight_express.pdf',
    userId: user.id
  });

  assert.strictEqual(preview1.titleDetection.isTitlePageDetected, true, 'Title page detected on Page 1');
  assert.strictEqual(preview1.screenplay.titlePage.title, 'MIDNIGHT EXPRESS');
  assert.strictEqual(preview1.screenplay.titlePage.author, 'Elena Vance');
  assert.strictEqual(preview1.screenplay.titlePage.email, 'elena@vancefilms.org');
  assert.strictEqual(preview1.screenplay.scenes.length, 2, 'Parsed 2 distinct scenes without turning Title Page into a scene');
  assert.strictEqual(preview1.screenplay.scenes[0].slugline, 'INT. SIGNAL TOWER - NIGHT');
  assert.strictEqual(preview1.screenplay.scenes[1].slugline, 'EXT. BRIDGE OVERPASS - DAWN');

  const scene1Blocks = preview1.screenplay.scenes[0].blocks;
  assert(scene1Blocks.some(b => b.type === 'action' && b.content.includes('warning lights pulse amber across a wall of vintage analog switches')), 'Wrapped action merged cleanly');
  assert(scene1Blocks.some(b => b.type === 'character' && b.content === 'MAYA (V.O.)'), 'Preserved character extension (V.O.)');
  assert(scene1Blocks.some(b => b.type === 'parenthetical' && b.content === '(on radio)'), 'Parsed parenthetical');
  assert(scene1Blocks.some(b => b.type === 'dual' && b.char1 === 'MAYA' && b.char2 === 'LUKE'), 'Parsed side-by-side dual dialogue');
  assert(!scene1Blocks.some(b => (b.content || '').includes('CONFIDENTIAL')), 'Diagonal watermark stripped');

  const scene2Blocks = preview1.screenplay.scenes[1].blocks;
  assert(scene2Blocks.some(b => b.type === 'image' && b.url.startsWith('data:image/')), 'Genuine embedded figure preserved as native image block');
  assert.strictEqual(scene2Blocks.filter(b => b.type === 'image').length, 1, 'Repeated 3x header logo watermark filtered cleanly');
  assert(scene2Blocks.some(b => b.type === 'transition' && b.content === 'SMASH CUT TO:'), 'Parsed transition');

  console.log('2. Testing Body-Only PDF (no title page)...');
  const bodyOnlyBuffer = await buildTextPdf([
    ({ page, courier }) => {
      page.drawText('FADE IN:', { x: 108, y: 700, size: 12, font: courier });
      page.drawText('INT. ARCHIVE VAULT - DAY', { x: 108, y: 670, size: 12, font: courier });
      page.drawText('Dust swirls in the beam of a flashlight.', { x: 108, y: 645, size: 12, font: courier });
      page.drawText('DETECTIVE COLE', { x: 250, y: 615, size: 12, font: courier });
      page.drawText('Someone beat us here.', { x: 180, y: 598, size: 12, font: courier });
    }
  ]);
  const previewBodyOnly = await parsePdfForImportPreview({
    buffer: bodyOnlyBuffer,
    filename: 'vault_opening.pdf',
    userId: user.id
  });
  assert.strictEqual(previewBodyOnly.titleDetection.isTitlePageDetected, false, 'Body-only page 1 not misclassified as title page');
  assert(previewBodyOnly.screenplay.scenes.some(s => s.slugline === 'INT. ARCHIVE VAULT - DAY'), 'Scene 1 preserved cleanly from Page 1');

  console.log('3. Testing Confirm Import creates native SCRIPTORA project + cleans temp session + preserves existing scripts...');
  const confirmed = await confirmPdfImportSession({
    previewToken: preview1.previewToken,
    user,
    format: 'Feature',
    genre: 'Thriller'
  });
  assert(confirmed.script.id && confirmed.script.id !== existing.id, 'Created new script ID without modifying existing script');
  assert.strictEqual(scriptService.getScriptsForUser(user).length, 2, 'Both existing and imported scripts coexist');
  assert.strictEqual(screenplayService.getScreenplay(confirmed.script.id).scenes.length, 2, 'Saved native scenes cleanly');

  await assert.rejects(
    confirmPdfImportSession({ previewToken: preview1.previewToken, user }),
    err => err.code === 'IMPORT_SESSION_EXPIRED',
    'Confirmed preview session was purged immediately'
  );

  // Cancel test
  const cancelledRes = cancelPdfImportSession(previewBodyOnly.previewToken, user.id);
  assert.strictEqual(cancelledRes.cancelled, true, 'Cancelled preview session cleanly');

  console.log('4. Testing Scanned / Image-Only PDF with genuine Tesseract OCR fallback...');
  const scanCanvas = createCanvas(1224, 1584); // 2x US Letter
  const sCtx = scanCanvas.getContext('2d');
  sCtx.fillStyle = '#ffffff';
  sCtx.fillRect(0, 0, 1224, 1584);
  sCtx.fillStyle = '#0f172a';
  sCtx.font = 'bold 24px monospace';
  sCtx.fillText('INT. ABANDONED STATION - NIGHT', 216, 180);
  sCtx.font = '24px monospace';
  sCtx.fillText('Steam rises off the cracked concrete platform.', 216, 240);
  sCtx.fillText('MARCUS', 510, 310);
  sCtx.fillText('Wait here until the signal turns green.', 350, 345);
  const scannedPng = scanCanvas.toBuffer('image/png');

  const scannedPdfBuffer = await buildTextPdf([
    async ({ doc, page }) => {
      const embScan = await doc.embedPng(scannedPng);
      page.drawImage(embScan, { x: 0, y: 0, width: 612, height: 792 });
    }
  ]);

  const scannedPreview = await parsePdfForImportPreview({
    buffer: scannedPdfBuffer,
    filename: 'scanned_scene.pdf',
    userId: user.id
  });
  assert.deepStrictEqual(scannedPreview.diagnostics.ocrPages, [1], 'OCR fallback triggered automatically on image-only page 1');
  const ocrCombinedText = JSON.stringify(scannedPreview.screenplay.scenes).toUpperCase();
  assert(ocrCombinedText.includes('ABANDONED STATION'), 'OCR recovered scene heading');
  assert(ocrCombinedText.includes('MARCUS'), 'OCR recovered character name');
  assert(ocrCombinedText.includes('SIGNAL TURNS GREEN'), 'OCR recovered dialogue');
  cancelPdfImportSession(scannedPreview.previewToken, user.id);

  console.log('5. Testing Invalid / Empty / Encrypted / Corrupted / Oversized PDF validation errors...');
  await assert.rejects(
    parsePdfForImportPreview({ buffer: Buffer.alloc(0), filename: 'empty.pdf', userId: user.id }),
    err => err instanceof PdfImportValidationError && err.code === 'PDF_EMPTY'
  );
  await assert.rejects(
    parsePdfForImportPreview({ buffer: Buffer.from('not a pdf at all'), filename: 'fake.pdf', userId: user.id }),
    err => err instanceof PdfImportValidationError && err.code === 'PDF_INVALID_FORMAT'
  );
  await assert.rejects(
    parsePdfForImportPreview({ buffer: Buffer.from('%PDF-1.4\n%%corrupted garbage bytes$$$'), filename: 'broken.pdf', userId: user.id }),
    err => err instanceof PdfImportValidationError && err.code === 'PDF_CORRUPTED'
  );
  await assert.rejects(
    parsePdfForImportPreview({ buffer: Buffer.alloc(MAX_PDF_BYTES + 10, 0x25), filename: 'huge.pdf', userId: user.id }),
    err => err instanceof PdfImportValidationError && err.code === 'PDF_TOO_LARGE'
  );
  // Minimal encrypted-dictionary PDF stub triggering PDFjs PasswordException
  const encryptedStub = Buffer.from(
    '%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj\n3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 612 792]>>endobj\n4 0 obj<</Filter/Standard/V 1/R 2/O(abc)/U(def)/P -4>>endobj\nxref\n0 5\n0000000000 65535 f \n0000000009 00000 n \n0000000056 00000 n \n0000000111 00000 n \n0000000180 00000 n \ntrailer<</Size 5/Root 1 0 R/Encrypt 4 0 R>>\nstartxref\n246\n%%EOF'
  );
  await assert.rejects(
    parsePdfForImportPreview({ buffer: encryptedStub, filename: 'locked.pdf', userId: user.id }),
    err => err instanceof PdfImportValidationError && err.code === 'PDF_ENCRYPTED'
  );

  // > 250 pages check
  const bigDoc = await PDFDocument.create();
  for (let i = 0; i < 252; i++) bigDoc.addPage([612, 792]);
  const bigBuffer = Buffer.from(await bigDoc.save());
  await assert.rejects(
    parsePdfForImportPreview({ buffer: bigBuffer, filename: 'too_many_pages.pdf', userId: user.id }),
    err => err instanceof PdfImportValidationError && err.code === 'PDF_TOO_MANY_PAGES'
  );

  console.log('ALL PHASE B PDF IMPORT ENGINE TESTS PASSED!');
}

runTests().catch((err) => {
  console.error('PDF IMPORT TEST FAILED:', err);
  process.exit(1);
});
