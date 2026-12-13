# SCRIPTORA — Editor Diagnostic Finalization Report

## 1. Inline Indicators (`editor.js`)
- `applyInlineDiagnosticIndicators(diag)` clears prior classes and applies compact left-border severity indicators (`border-l-2 border-rose-500` for `ERROR`, `border-amber-500` for `WARNING`, `border-slate-400` for `INFO`) plus `data-diag-severity` and hover tooltips onto `[data-block-id]` elements.
- Strictly synchronized with `renderDiagnosticsDrawer()` and `scheduleDiagnosticsRefresh()` (`900ms` debounce, sequence-guarded by `diagnosticsSeq`).
- Never invents source line mappings: findings with `reliableLocation === false` omit jump controls and inline block badges.

## 2. Navigation & Quick-Fix Safety
- Clicking **Jump to Location** records `previousEditorScrollY` and `previousEditorBlockId`, scrolls smoothly to `[data-block-id]` / `[data-scene-id]`, applies a temporary highlight ring, and enables **Back to Pos**.
- Safe quick fixes remain strictly limited to `SAFE_HEADING_NORMALIZATION`, `SAFE_TRANSITION_NORMALIZATION`, and `SAFE_WHITESPACE_TRIM` with before/after diff preview and `recordUndoSnapshot()` undo support — never rewriting dialogue, action, or character names.
