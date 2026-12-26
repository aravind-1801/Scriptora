import * as api from '../services/api.js';
import { store } from '../state/store.js';
import { showToast } from './toast.js';
import { openModal, closeModal } from '../utils/popupPosition.js';
import {
  renderRecycleBinIcon,
  bindRecycleBinSelection,
  isParentInRecycleBinError,
  confirmRestoreWithParent
} from '../utils/recycleBinInteractions.js';
import { attachHoldToConfirm } from '../utils/microinteractions.js';

function esc(val) {
  return String(val ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function formatDeletedAt(iso) {
  if (!iso) return 'Recently';
  try {
    return new Date(iso).toLocaleString(undefined, {
      month: 'short',
      day: 'numeric',
      hour: 'numeric',
      minute: '2-digit'
    });
  } catch {
    return 'Recently';
  }
}

/**
 * Mounts an independent Pre-production Recycle Bin modal & live count badge
 * scoped strictly to moduleType across all user scripts (including deleted parents).
 */
export function mountProductionRecycleBin({
  buttonId,
  badgeId,
  scriptId = null,
  moduleType,
  scope = null,
  title = 'Recycle Bin',
  subtitle,
  emptyLabel = 'No deleted items in this recycle bin.',
  onRestored = null
}) {
  const effectiveScope = scope || (scriptId ? 'script' : 'user');
  const scopedScriptId = effectiveScope === 'script' ? scriptId : null;
  const openBtn = document.getElementById(buttonId);
  const badgeEl = badgeId ? document.getElementById(badgeId) : null;
  if (!openBtn || !moduleType) {
    return { refreshBadge: async () => {} };
  }

  const modalId = `prod-rb-modal-${moduleType}`;
  document.getElementById(modalId)?.remove();

  const modalEl = document.createElement('div');
  modalEl.id = modalId;
  modalEl.className = 'scriptora-modal-overlay fixed inset-0 z-[120] bg-slate-900/50 backdrop-blur-xs hidden flex';
  modalEl.innerHTML = `
    <div class="scriptora-modal-card w-full sm:max-w-lg bg-white rounded-2xl p-5 shadow-xl flex flex-col gap-3 max-h-[88vh]">
      <div class="flex items-center justify-between border-b border-slate-100 pb-3 shrink-0">
        <div class="flex items-center gap-2.5 min-w-0">
          <div class="w-9 h-9 rounded-xl bg-red-50 text-red-600 flex items-center justify-center shrink-0 border border-red-100">
            ${renderRecycleBinIcon('w-5 h-5', 'text-red-600')}
          </div>
          <div class="min-w-0">
            <h3 class="font-bold text-base text-slate-900 truncate">${esc(title)}</h3>
          </div>
        </div>
        <button type="button" class="prod-rb-close w-8 h-8 rounded-full flex items-center justify-center text-slate-400 hover:bg-slate-100 cursor-pointer shrink-0">
          <span class="material-symbols-outlined text-[18px]">close</span>
        </button>
      </div>

      <!-- Bulk Actions & Long-Press Selection Toolbar -->
      <div class="prod-rb-toolbar flex flex-wrap items-center justify-between gap-2 bg-slate-50/90 border border-slate-200/80 rounded-xl px-3 py-2 shrink-0">
        <div class="prod-rb-normal-actions flex items-center justify-between gap-2 w-full">
          <span class="text-[11px] text-slate-500 truncate">Check or long-press items to select</span>
          <div class="flex items-center gap-1.5 shrink-0">
            <button type="button" class="prod-rb-select-mode h-7 px-2.5 rounded-lg border border-slate-200 bg-white hover:bg-slate-100 disabled:opacity-40 text-[11px] font-semibold text-slate-700 cursor-pointer disabled:cursor-not-allowed" disabled>
              Select
            </button>
            <button type="button" class="prod-rb-restore-all h-7 px-2.5 rounded-lg bg-blue-600 hover:bg-blue-700 disabled:opacity-40 text-white text-[11px] font-semibold flex items-center gap-1 cursor-pointer disabled:cursor-not-allowed" disabled>
              <span class="material-symbols-outlined text-[14px]">restore</span>
              <span>Restore All</span>
            </button>
          </div>
        </div>
        <div class="prod-rb-selection-bar hidden flex flex-wrap items-center justify-between gap-2 w-full">
          <div class="flex items-center gap-2">
            <span class="prod-rb-selected-count px-2 py-0.5 rounded-full bg-blue-100 text-blue-800 text-[11px] font-bold">0 selected</span>
            <button type="button" class="prod-rb-select-all text-[11px] font-semibold text-blue-600 hover:underline cursor-pointer">Select All</button>
          </div>
          <div class="flex items-center gap-1.5">
            <button type="button" class="prod-rb-bulk-delete h-7 px-2.5 rounded-lg bg-rose-600 hover:bg-rose-700 disabled:opacity-40 text-white text-[11px] font-semibold flex items-center gap-1 cursor-pointer disabled:cursor-not-allowed" disabled>
              <span class="material-symbols-outlined text-[14px]">delete_forever</span>
              <span>Delete Selected (<span class="prod-rb-bulk-num">0</span>)</span>
            </button>
            <button type="button" class="prod-rb-cancel-select h-7 px-2.5 rounded-lg bg-white border border-slate-200 hover:bg-slate-100 text-slate-700 text-[11px] font-semibold cursor-pointer">
              Cancel
            </button>
          </div>
        </div>
      </div>

      <div class="prod-rb-list flex-1 overflow-y-auto divide-y divide-slate-100 border border-slate-100 rounded-xl bg-slate-50/40 min-h-[130px]">
        <div class="p-8 text-center text-xs text-slate-400">Loading deleted items...</div>
      </div>

      <div class="flex items-center justify-between gap-2 pt-2 border-t border-slate-100 shrink-0">
        <span class="prod-rb-count-note text-[11px] text-slate-500">0 item(s)</span>
        <div class="flex items-center gap-2">
          <button type="button" class="prod-rb-empty h-9 px-3 rounded-xl bg-rose-50 text-rose-600 hover:bg-rose-100 disabled:opacity-40 text-xs font-semibold cursor-pointer disabled:cursor-not-allowed flex items-center gap-1" disabled>
            <span class="material-symbols-outlined text-[15px]">delete_forever</span>
            <span>Empty Bin</span>
          </button>
          <button type="button" class="prod-rb-close h-9 px-3.5 rounded-xl bg-slate-100 text-slate-700 hover:bg-slate-200 text-xs font-semibold cursor-pointer">Done</button>
        </div>
      </div>
    </div>
  `;
  document.body.appendChild(modalEl);

  const listEl = modalEl.querySelector('.prod-rb-list');
  const countNote = modalEl.querySelector('.prod-rb-count-note');
  const emptyBtn = modalEl.querySelector('.prod-rb-empty');
  const restoreAllBtn = modalEl.querySelector('.prod-rb-restore-all');
  const selectModeBtn = modalEl.querySelector('.prod-rb-select-mode');
  const normalActionsEl = modalEl.querySelector('.prod-rb-normal-actions');
  const selectionBarEl = modalEl.querySelector('.prod-rb-selection-bar');
  const selectedCountEl = modalEl.querySelector('.prod-rb-selected-count');
  const selectAllBtn = modalEl.querySelector('.prod-rb-select-all');
  const bulkDeleteBtn = modalEl.querySelector('.prod-rb-bulk-delete');
  const bulkNumEl = modalEl.querySelector('.prod-rb-bulk-num');
  const cancelSelectBtn = modalEl.querySelector('.prod-rb-cancel-select');

  let currentItems = [];
  const selectedKeys = new Set(); // stored as `${scriptId}::${binId}`
  let forceSelectionMode = false;

  const makeKey = (item) => `${item.scriptId || scriptId}::${item.id}`;
  const parseKey = (key) => {
    const idx = String(key || '').lastIndexOf('::');
    if (idx === -1) return { scriptId, binId: key };
    return { scriptId: key.slice(0, idx), binId: key.slice(idx + 2) };
  };

  function updateBadge(count) {
    if (!badgeEl) return;
    badgeEl.textContent = String(count);
    badgeEl.classList.toggle('hidden', count <= 0);
  }

  function syncSelectionUI() {
    const isSelectActive = forceSelectionMode || selectedKeys.size > 0;
    normalActionsEl?.classList.toggle('hidden', isSelectActive);
    selectionBarEl?.classList.toggle('hidden', !isSelectActive);
    if (selectedCountEl) selectedCountEl.textContent = `${selectedKeys.size} selected`;
    if (bulkNumEl) bulkNumEl.textContent = String(selectedKeys.size);
    if (bulkDeleteBtn) bulkDeleteBtn.disabled = selectedKeys.size === 0;
    if (selectAllBtn) {
      selectAllBtn.textContent = (selectedKeys.size === currentItems.length && currentItems.length > 0) ? 'Deselect All' : 'Select All';
    }
    listEl?.querySelectorAll('.prod-rb-row').forEach(row => {
      const k = row.getAttribute('data-rb-key');
      const checked = selectedKeys.has(k);
      row.classList.toggle('bg-blue-50/70', checked);
      row.classList.toggle('ring-1', checked);
      row.classList.toggle('ring-blue-300', checked);
      const cb = row.querySelector('.rb-row-checkbox');
      if (cb) cb.checked = checked;
    });
  }

  async function refreshBadge() {
    try {
      const items = await api.getProductionRecycleBin(scriptId, moduleType, { scope: effectiveScope });
      updateBadge(items.length);
    } catch {}
  }

  async function loadAndRender() {
    listEl.innerHTML = `<div class="p-8 text-center text-xs text-slate-400">Loading deleted items...</div>`;
    try {
      const items = await api.getProductionRecycleBin(scriptId, moduleType, { scope: effectiveScope });
      currentItems = items;
      for (const k of [...selectedKeys]) {
        if (!items.some(it => makeKey(it) === k)) selectedKeys.delete(k);
      }
      if (items.length === 0) forceSelectionMode = false;

      updateBadge(items.length);
      if (countNote) countNote.textContent = `${items.length} item${items.length === 1 ? '' : 's'}`;
      if (emptyBtn) emptyBtn.disabled = items.length === 0;
      if (restoreAllBtn) restoreAllBtn.disabled = items.length === 0;
      if (selectModeBtn) selectModeBtn.disabled = items.length === 0;

      if (items.length === 0) {
        listEl.innerHTML = `
          <div class="p-8 flex flex-col items-center justify-center text-center gap-1.5">
            ${renderRecycleBinIcon('w-7 h-7', 'text-red-600')}
            <p class="text-xs font-semibold text-slate-600">Recycle Bin is empty</p>
            <p class="text-[11px] text-slate-400">${esc(emptyLabel)}</p>
          </div>
        `;
        syncSelectionUI();
        return;
      }

      listEl.innerHTML = items.map(item => {
        const key = makeKey(item);
        const itemSid = item.scriptId || scriptId;
        const checked = selectedKeys.has(key);
        const displayTitle = item.title || item.payload?.name || item.entityId || 'Deleted item';
        const displaySubtitle = item.subtitle || (item.payload?.category ? `${item.payload.category}${item.payload.sceneNumber ? ` · Scene ${item.payload.sceneNumber}` : ''}` : '');
        const parentBadge = item.parentInRecycleBin
          ? `<span class="px-1.5 py-0.5 rounded bg-amber-50 text-amber-800 text-[9px] font-semibold border border-amber-200">Parent deleted: ${esc(item.parentScriptTitle || 'Screenplay')}</span>`
          : (item.parentScriptTitle && itemSid !== scriptId
            ? `<span class="px-1.5 py-0.5 rounded bg-slate-100 text-slate-600 text-[9px] font-semibold">${esc(item.parentScriptTitle)}</span>`
            : '');
        return `
          <div class="prod-rb-row p-3 ${checked ? 'bg-blue-50/70 ring-1 ring-blue-300' : 'bg-white'} flex flex-col gap-2.5 select-none transition-colors" data-rb-key="${esc(key)}" data-script-id="${esc(itemSid)}" data-bin-id="${esc(item.id)}">
            <div class="flex items-start gap-2.5 min-w-0 w-full">
              <input type="checkbox" class="rb-row-checkbox mt-0.5 w-4 h-4 rounded border-slate-300 accent-blue-600 shrink-0 cursor-pointer" ${checked ? 'checked' : ''} aria-label="Select ${esc(displayTitle)}" />
              <div class="min-w-0 flex-1">
                <div class="flex items-center gap-1.5 flex-wrap">
                  <p class="text-xs font-bold text-slate-900 break-words leading-snug">${esc(displayTitle)}</p>
                  ${parentBadge}
                </div>
                <p class="text-[11px] text-slate-500 mt-0.5 leading-snug">${esc(displaySubtitle ? `${displaySubtitle} · ` : '')}Deleted ${esc(formatDeletedAt(item.deletedAt))}</p>
              </div>
            </div>
            <div class="grid grid-cols-2 gap-2 w-full">
              <button type="button" class="prod-rb-restore w-full h-9 px-3 rounded-lg bg-blue-50 hover:bg-blue-100 active:scale-95 text-blue-700 text-xs font-semibold flex items-center justify-center gap-1.5 cursor-pointer border border-blue-200 transition-all" data-script-id="${esc(itemSid)}" data-bin-id="${esc(item.id)}">
                <span class="material-symbols-outlined text-[15px]">restore_from_trash</span>
                <span>Restore</span>
              </button>
              <button type="button" class="prod-rb-perm w-full h-9 px-3 rounded-lg bg-rose-50 hover:bg-rose-100 active:scale-95 text-rose-600 text-xs font-semibold flex items-center justify-center gap-1.5 cursor-pointer border border-rose-200 transition-all" data-script-id="${esc(itemSid)}" data-bin-id="${esc(item.id)}">
                <span class="material-symbols-outlined text-[15px]">delete_forever</span>
                <span>Delete</span>
              </button>
            </div>
          </div>
        `;
      }).join('');

      bindRecycleBinSelection({
        containerEl: listEl,
        rowSelector: '.prod-rb-row',
        getKey: (row) => row.getAttribute('data-rb-key'),
        selectionSet: selectedKeys,
        isSelectionModeFn: () => forceSelectionMode || selectedKeys.size > 0,
        onSelectionChange: syncSelectionUI
      });

      listEl.querySelectorAll('.prod-rb-restore').forEach(btn => {
        btn.onclick = async () => {
          const itemSid = btn.getAttribute('data-script-id') || scriptId;
          const binId = btn.getAttribute('data-bin-id');
          btn.disabled = true;
          try {
            let res;
            try {
              res = await api.restoreProductionRecycleBinItem(itemSid, binId, { restoreParent: false });
            } catch (err) {
              if (isParentInRecycleBinError(err) && confirmRestoreWithParent(err, { isBulk: false })) {
                res = await api.restoreProductionRecycleBinItem(itemSid, binId, { restoreParent: true });
                await store.refreshScripts().catch(() => {});
              } else {
                throw err;
              }
            }
            selectedKeys.delete(`${itemSid}::${binId}`);
            showToast(res?.parentRestored
              ? `Restored "${res.restoredParentTitle || 'parent screenplay'}" and selected item`
              : 'Item restored successfully');
            await loadAndRender();
            if (typeof onRestored === 'function') {
              await onRestored(res);
            }
          } catch (err) {
            if (!isParentInRecycleBinError(err)) {
              showToast(err?.message || 'Unable to restore item', 'error');
            }
            btn.disabled = false;
          }
        };
      });

      listEl.querySelectorAll('.prod-rb-perm').forEach(btn => {
        btn.onclick = async () => {
          const itemSid = btn.getAttribute('data-script-id') || scriptId;
          const binId = btn.getAttribute('data-bin-id');
          if (!confirm('Permanently delete this item from the Recycle Bin? This cannot be undone.')) {
            return;
          }
          btn.disabled = true;
          try {
            await api.permanentlyDeleteProductionRecycleBinItem(itemSid, binId);
            selectedKeys.delete(`${itemSid}::${binId}`);
            showToast('Item permanently deleted');
            await loadAndRender();
          } catch (err) {
            showToast(err?.message || 'Unable to delete item permanently', 'error');
            btn.disabled = false;
          }
        };
      });

      syncSelectionUI();
    } catch (err) {
      listEl.innerHTML = `<div class="p-6 text-center text-xs text-rose-600">${esc(err?.message || 'Unable to load recycle bin')}</div>`;
    }
  }

  if (selectModeBtn) {
    selectModeBtn.onclick = () => {
      forceSelectionMode = true;
      syncSelectionUI();
    };
  }
  if (cancelSelectBtn) {
    cancelSelectBtn.onclick = () => {
      forceSelectionMode = false;
      selectedKeys.clear();
      syncSelectionUI();
    };
  }
  if (selectAllBtn) {
    selectAllBtn.onclick = () => {
      if (selectedKeys.size === currentItems.length && currentItems.length > 0) {
        selectedKeys.clear();
      } else {
        currentItems.forEach(it => selectedKeys.add(makeKey(it)));
      }
      syncSelectionUI();
    };
  }

  if (bulkDeleteBtn) {
    bulkDeleteBtn.onclick = async () => {
      const count = selectedKeys.size;
      if (count === 0) return;
      if (!confirm(`Permanently delete ${count} selected item(s) from the Recycle Bin? Parent screenplays will remain intact. This cannot be undone.`)) {
        return;
      }
      bulkDeleteBtn.disabled = true;
      try {
        const pairs = [...selectedKeys].map(parseKey);
        await api.bulkDeleteProductionRecycleBinItems(pairs);
        selectedKeys.clear();
        forceSelectionMode = false;
        showToast(`${count} item(s) permanently deleted`);
        await loadAndRender();
      } catch (err) {
        showToast(err?.message || 'Unable to delete selected items', 'error');
        bulkDeleteBtn.disabled = false;
      }
    };
  }

  if (restoreAllBtn) {
    restoreAllBtn.onclick = async () => {
      const count = currentItems.length;
      if (count === 0) return;
      if (!confirm(`Restore all ${count} item(s) from this Recycle Bin?`)) {
        return;
      }
      restoreAllBtn.disabled = true;
      const origHtml = restoreAllBtn.innerHTML;
      restoreAllBtn.innerHTML = '<span>Restoring...</span>';
      try {
        let res;
        try {
          res = await api.restoreAllProductionRecycleBin({ scriptId: scopedScriptId, moduleType, restoreParent: false });
        } catch (err) {
          if (isParentInRecycleBinError(err) && confirmRestoreWithParent(err, { isBulk: true })) {
            res = await api.restoreAllProductionRecycleBin({ scriptId: scopedScriptId, moduleType, restoreParent: true });
            await store.refreshScripts().catch(() => {});
          } else {
            throw err;
          }
        }
        selectedKeys.clear();
        forceSelectionMode = false;
        const n = res?.restoredCount ?? count;
        showToast(`Restored ${n} item(s) successfully`);
        await loadAndRender();
        if (typeof onRestored === 'function') {
          await onRestored(res);
        }
      } catch (err) {
        if (!isParentInRecycleBinError(err)) {
          showToast(err?.message || 'Unable to restore all items', 'error');
        }
      } finally {
        restoreAllBtn.disabled = false;
        restoreAllBtn.innerHTML = origHtml;
      }
    };
  }

  openBtn.onclick = () => {
    selectedKeys.clear();
    forceSelectionMode = false;
    openModal(modalEl);
    loadAndRender();
  };
  modalEl.querySelectorAll('.prod-rb-close').forEach(btn => {
    btn.onclick = () => closeModal(modalEl);
  });
  modalEl.onclick = (e) => {
    if (e.target === modalEl) closeModal(modalEl);
  };
  if (emptyBtn) {
    emptyBtn.title = 'Permanently empty Recycle Bin';
    emptyBtn.onclick = async () => {
      if (currentItems.length === 0) return;
      if (!confirm(`Empty this Recycle Bin? All ${currentItems.length} item(s) inside it will be permanently deleted. Your parent screenplay(s) will not be deleted.`)) {
        return;
      }
      emptyBtn.disabled = true;
      try {
        await api.emptyProductionRecycleBin(scopedScriptId, moduleType, { scope: effectiveScope });
        selectedKeys.clear();
        forceSelectionMode = false;
        showToast('Recycle Bin emptied');
        await loadAndRender();
      } catch (err) {
        showToast(err?.message || 'Failed to empty recycle bin', 'error');
        emptyBtn.disabled = false;
      }
    };
  }

  refreshBadge();
  return { refreshBadge };
}
