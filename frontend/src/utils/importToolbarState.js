/**
 * Pure state calculator for Intelligence -> Scene Breakdown import toolbar.
 * Decoupled from DOM/asset imports so scene-switching behavior is directly testable.
 */
export function computeImportToolbarState(findings = [], selectedEvidenceIds = []) {
  const importableIds = (Array.isArray(findings) ? findings : [])
    .filter(f => f && f.productionImportable && (f.evidenceId || f.importItem?.evidenceId))
    .map(f => String(f.evidenceId || f.importItem?.evidenceId));
  const importableSet = new Set(importableIds);
  const validSelected = [...new Set((Array.isArray(selectedEvidenceIds) ? selectedEvidenceIds : []).map(String))]
    .filter(id => importableSet.has(id));
  return {
    // Bulk toolbar stays completely hidden until at least one valid item is selected.
    visible: validSelected.length > 0,
    hasImportable: importableIds.length > 0,
    importableCount: importableIds.length,
    importableIds,
    selectedIds: validSelected,
    selectedCount: validSelected.length,
    selectAllChecked: importableIds.length > 0 && validSelected.length === importableIds.length,
    importDisabled: validSelected.length === 0,
    buttonLabel: `Add ${validSelected.length} to Script Breakdown`,
  };
}
