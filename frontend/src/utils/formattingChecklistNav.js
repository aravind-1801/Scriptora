/**
 * Pure DOM binder for Formatting Checklist -> Tracked Evidence navigation.
 * Kept dependency-free so it can be exercised directly by automated DOM tests.
 */
export function attachFormattingChecklistNavigation(rootDoc, { onNoMatch = null, highlightMs = 2200 } = {}) {
  if (!rootDoc || typeof rootDoc.querySelectorAll !== 'function') return 0;
  const rows = [...rootDoc.querySelectorAll('.fmt-check-row[data-fmt-check-id]')];
  let boundCount = 0;

  for (const row of rows) {
    const status = row.getAttribute('data-fmt-status');
    // Guard: never navigate for Correct / Not checked rows even if class is present
    if (status && status !== 'Needs attention') continue;

    const jumpToCheck = () => {
      const checkId = row.getAttribute('data-fmt-check-id');
      if (!checkId) return false;
      const matches = [...rootDoc.querySelectorAll(`#findings-list [data-check-id="${checkId}"]`)];
      if (matches.length === 0) {
        if (typeof onNoMatch === 'function') onNoMatch(checkId);
        return false;
      }
      if (typeof matches[0].scrollIntoView === 'function') {
        matches[0].scrollIntoView({ behavior: 'smooth', block: 'center' });
      }
      matches.forEach(card => {
        card.classList.add('ring-2', 'ring-blue-500', 'bg-blue-50/40', 'transition-all');
        setTimeout(() => card.classList.remove('ring-2', 'ring-blue-500', 'bg-blue-50/40'), highlightMs);
      });
      return true;
    };

    row.onclick = jumpToCheck;
    row.onkeydown = (e) => {
      if (e.key === 'Enter' || e.key === ' ') {
        if (typeof e.preventDefault === 'function') e.preventDefault();
        jumpToCheck();
      }
    };
    boundCount += 1;
  }

  return boundCount;
}
