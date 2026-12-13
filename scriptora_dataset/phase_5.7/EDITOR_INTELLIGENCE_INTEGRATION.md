# SCRIPTORA — Editor Intelligence Integration Specification

## 1. Diagnostic Navigation (`editorDiagnostics.js` + `editor.js`)
- `computeEditorDiagnostics(screenplay, savedHash)` runs deterministic `parseScreenplay` + `lintScreenplay` and builds a line-to-block map (`buildLineToBlockMap`) across `screenplay.scenes[].blocks[]`.
- Findings with valid `line_number` mapped to a `blockId`/`sceneId` receive `reliableLocation: true` and render a **Jump to Location** button that scrolls to `[data-block-id]` / `[data-scene-id]`, applies a blue highlight ring, and enables **Back to Pos** to restore prior scroll/block focus.
- Findings without reliable location metadata render with `reliableLocation: false` and no jump button (no invented positions).

## 2. Safe Deterministic Quick Fixes
- `detectSafeQuickFixes(screenplay)` emits previewable fixes ONLY for unambiguous formatting tokens:
  - `SAFE_HEADING_NORMALIZATION`: normalizes lowercase/extra-spaced `INT./EXT.` headings.
  - `SAFE_TRANSITION_NORMALIZATION`: normalizes transition casing/trailing colon (`cut to` -> `CUT TO:`).
  - `SAFE_WHITESPACE_TRIM`: trims extraneous leading/trailing multi-space padding.
- **Safety Guarantees:** Never rewrites dialogue, action paragraphs, or character names; displays before/after diff preview; records an undo snapshot via `recordUndoSnapshot()` before applying.

## 3. Analysis Freshness & Debouncing
- Edits trigger `scheduleDiagnosticsRefresh()` (`900ms` debounce) guarded by `diagnosticsSeq` to prevent stale overwrites.
- Header pill distinguishes **`Saved Analysis`** from **`Live Draft (Unsaved Edits)`** and **`Outdated — Refreshing...`**.
