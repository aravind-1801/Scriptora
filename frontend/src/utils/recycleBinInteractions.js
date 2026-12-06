/**
 * Shared Recycle Bin interaction helpers:
 * - Unified red Trash Bin SVG icon matching the exact SCRIPTORA Recycle Bin emblem
 * - Mobile touch/pointer long-press to enter multi-selection mode (never auto-deletes)
 * - Desktop checkbox selection + Select All / Deselect / Cancel Selection
 * - Parent-dependency restoration confirmation when restoring children of deleted screenplays
 */

export function renderRecycleBinIcon(sizeClass = 'w-4 h-4', colorClass = 'text-red-600') {
  return `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" class="recycle-bin-icon ${sizeClass} ${colorClass} shrink-0" aria-hidden="true"><path d="M4 6.5h16"/><path d="M9 6.5V4h6v2.5"/><path d="M6 6.5V19a2 2 0 0 0 2 2h8a2 2 0 0 0 2-2V6.5"/><path d="M10 10.5v6.5"/><path d="M14 10.5v6.5"/></svg>`;
}

export function bindRecycleBinSelection({
  containerEl,
  rowSelector,
  getKey,
  checkboxSelector = '.rb-row-checkbox',
  selectionSet,
  isSelectionModeFn = () => selectionSet.size > 0,
  onSelectionChange,
  longPressMs = 450
}) {
  if (!containerEl) return;

  containerEl.querySelectorAll(checkboxSelector).forEach((cb) => {
    cb.onclick = (e) => e.stopPropagation();
    cb.onchange = () => {
      const row = cb.closest(rowSelector);
      const key = row ? getKey(row) : '';
      if (!key) return;
      if (cb.checked) selectionSet.add(key);
      else selectionSet.delete(key);
      onSelectionChange?.();
    };
  });

  containerEl.querySelectorAll(rowSelector).forEach((row) => {
    const key = getKey(row);
    if (!key) return;

    let timerId = null;
    let startX = 0;
    let startY = 0;
    let longPressed = false;

    const clearTimer = () => {
      if (timerId !== null) {
        clearTimeout(timerId);
        timerId = null;
      }
    };

    const startHold = (x, y, target) => {
      if (target?.closest('button, a, input, select, textarea, label')) return;
      clearTimer();
      longPressed = false;
      startX = x;
      startY = y;
      timerId = setTimeout(() => {
        timerId = null;
        longPressed = true;
        row.dataset.rbSuppressClick = '1';
        selectionSet.add(key);
        try { navigator.vibrate?.(14); } catch (_) {}
        onSelectionChange?.();
      }, longPressMs);
    };

    const moveHold = (x, y) => {
      if (timerId === null) return;
      if (Math.hypot(x - startX, y - startY) > 8) {
        clearTimer();
      }
    };

    row.addEventListener('touchstart', (e) => {
      const t = e.touches?.[0];
      if (t) startHold(t.clientX, t.clientY, e.target);
    }, { passive: true });
    row.addEventListener('touchmove', (e) => {
      const t = e.touches?.[0];
      if (t) moveHold(t.clientX, t.clientY);
    }, { passive: true });
    row.addEventListener('touchend', clearTimer);
    row.addEventListener('touchcancel', clearTimer);

    row.addEventListener('pointerdown', (e) => {
      if (e.pointerType === 'touch') return; // handled by touch events above
      if (e.button !== 0) return;
      startHold(e.clientX, e.clientY, e.target);
    });
    row.addEventListener('pointermove', (e) => {
      if (e.pointerType === 'touch') return;
      moveHold(e.clientX, e.clientY);
    });
    row.addEventListener('pointerup', clearTimer);
    row.addEventListener('pointercancel', clearTimer);

    row.addEventListener('click', (e) => {
      if (row.dataset.rbSuppressClick === '1' || longPressed) {
        delete row.dataset.rbSuppressClick;
        longPressed = false;
        return;
      }
      if (e.target?.closest('button, a, input, select, textarea')) return;
      if (isSelectionModeFn()) {
        if (selectionSet.has(key)) selectionSet.delete(key);
        else selectionSet.add(key);
        onSelectionChange?.();
      }
    });
  });
}

export function isParentInRecycleBinError(err) {
  return Boolean(
    err &&
    (err.code === 'PARENT_SCRIPT_IN_RECYCLE_BIN' ||
      (err.status === 409 && /parent screenplay/i.test(String(err.message || ''))))
  );
}

export function confirmRestoreWithParent(err, { isBulk = false } = {}) {
  const title = err?.parentScriptTitle || 'the parent screenplay';
  const msg = isBulk
    ? `One or more items belong to deleted screenplay "${title}" in the Workspace Recycle Bin.\n\nProduction records cannot exist without their parent screenplay.\nRestore "${title}" and the selected item(s) together?`
    : `Parent screenplay "${title}" is currently in the Recycle Bin.\n\nTo avoid orphaned production records, "${title}" must also be restored.\nRestore "${title}" together with this item?`;
  return confirm(msg);
}
