# SCRIPTORA — Production Export Specification

## 1. Supported Export Formats & Views
- **PDF Exports (`format=pdf`):**
  1. `complete_breakdown`: All extracted/stored breakdown items across categories.
  2. `scene_breakdown`: Scene-by-scene table (Scene #, Heading, Blocks, Tagged count, Needs Review count).
  3. `cast_list`: Cast characters, scene appearances, review status, source snippets.
  4. `location_list`: Locations, scene appearances, review status, notes.
  5. `props_elements`: Non-cast/non-location elements (Props, Vehicles, Costumes, Practical FX, Stunts, Animals, Sound, Hair & Makeup).
  6. `needs_review`: Filtered view of unconfirmed items (`status !== 'Confirmed'`).
  7. `lint_report`: Deterministic P2 lint findings with severity, rule ID, location, and message.
- **CSV Exports (`format=csv`):**
  - `scene_breakdown`, `cast_breakdown`, `location_breakdown`, `props_elements`.
  - UTF-8 BOM (`\uFEFF`), RFC-4180 quoting for commas, double quotes (`""`), and newlines (`\r\n`).

## 2. PDF Layout & Data Integrity
- Multi-page pagination with repeating table headers on every page, SCRIPTORA branding banner, screenplay title, draft, generation date, `Page X of Y` footer, and `PARTIAL ANALYSIS` banner when scenes=0 or unconfirmed deterministic preview is used.
- `Needs Review` items are never silently promoted to `Confirmed`.
- Backend endpoint `GET /api/production/:id/export` enforces authentication and `Viewer` project access.

## 3. Known Limitations
- Client-side PDF 1.4 vector engine (`pdfExport.js` / `exportClient.js`) transliterates non-ASCII characters to ASCII equivalents for Type-1 Helvetica compatibility; backend `pdf-lib` and all CSV exports preserve full UTF-8 data.
