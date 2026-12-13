# SCRIPTORA — Unicode PDF Support Report

## 1. Font & Shaping Strategy
- **ASCII / Latin Cells:** Rendered as crisp selectable Type-1 `/Helvetica` vector text in both `pdf-lib` (`exportService.js`) and `pdfExport.js`.
- **Non-ASCII & Complex Indic Scripts (Tamil, Malayalam, Hindi Devanagari, combining marks, mixed English+Indic):**
  - **Backend (`exportService.js`):** Uses `@napi-rs/canvas` (`^0.1.78`, already in `backend/package.json` optionalDependencies; Skia + HarfBuzz + system `Nirmala UI` / `Noto Sans` / `Segoe UI`) at 3× Retina DPI -> embedded as lossless PNG XObjects via `pdfDoc.embedPng()`, plus embeds `scriptora_utf8_source.json` via `pdfDoc.attach()` for lossless UTF-8 extraction.
  - **Frontend Offline (`pdfExport.js` + `exportClient.js`):** Uses the browser's built-in HarfBuzz `<canvas>` shaper at 3× DPI -> embedded as JPEG `/XObject /Subtype /Image /Filter /DCTDecode` in `compilePdfDocument()`. Zero external runtime font downloads, zero paid APIs, and zero bundle bloat.
  - **Fallback Behavior:** If a headless environment lacks `<canvas>` or `@napi-rs/canvas`, cells emit an explicit `[Unicode - use CSV/Browser]` notice rather than silently transliterating text.

## 2. Script Coverage & Verified Results
- **Verified in `tests/test-phase5-8-closure.mjs`:** Tamil (`தமிழ் திரைக்கதை — மாயா`), Malayalam (`മലയാളം തിരക്കഥ — കടൽ`), Hindi Devanagari (`हिन्दी पटकथा — संयुक्त अक्षर: क्ष त्र ज्ञ श्री`), combining marks, and 30-row multi-page (`>= 2` pages) PDF + CSV exports (`cast_breakdown`, `location_breakdown`, `props_elements`).
- **Known Limitation:** Shaped non-ASCII cells embedded as 3× DPI images are visually sharp in PDF readers, while selectable/extractable UTF-8 text lives in the attached `scriptora_utf8_source.json` and UTF-8 BOM CSV exports (rather than raw PDF CID-font `/ToUnicode` streams).
