import * as api from '../services/api.js';
import { store } from '../state/store.js';
import { showToast } from './toast.js';
import { openModal, closeModal } from '../utils/popupPosition.js';
import { bindRecycleBinSelection, renderRecycleBinIcon } from '../utils/recycleBinInteractions.js';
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
      year: 'numeric',
      hour: 'numeric',
      minute: '2-digit'
    });
  } catch {
    return 'Recently';
  }
}

export function renderWorkspaceRecycleBinModalHtml() {
  return `
    <!-- Workspace Recycle Bin Modal (Connected Project Ecosystem Recovery) -->
    <div id="workspace-recycle-bin-modal" class="scriptora-modal-overlay fixed inset-0 z-50 bg-black/50 backdrop-blur-sm hidden flex">
      <div class="scriptora-modal-card w-full sm:max-w-lg bg-white rounded-2xl p-4 sm:p-5 shadow-xl flex flex-col gap-3 max-h-[88vh] overflow-hidden">
        <div class="flex items-center justify-between border-b border-slate-100 pb-3 shrink-0">
          <div class="flex items-center gap-2.5 min-w-0">
            <div class="w-9 h-9 rounded-xl bg-red-50 text-red-600 flex items-center justify-center shrink-0 border border-red-100">
              ${renderRecycleBinIcon('w-5 h-5', 'text-red-600')}
            </div>
            <div class="min-w-0">
              <h3 class="font-bold text-base text-slate-900 truncate">Recycle Bin</h3>
              <p class="text-[11px] text-slate-500 truncate">Restoring a screenplay recovers its complete production ecosystem</p>
            </div>
          </div>
          <button type="button" id="close-workspace-rb-modal" class="w-8 h-8 rounded-full flex items-center justify-center text-slate-400 hover:bg-slate-100 cursor-pointer shrink-0">
            <span class="material-symbols-outlined text-[18px]">close</span>
          </button>
        </div>

        <!-- Bulk Selection Action Bar (Revealed only when items are selected) -->
        <div id="ws-rb-selection-bar" class="hidden flex flex-col gap-2 bg-slate-50/90 border border-slate-200/80 rounded-xl px-3 py-2.5 shrink-0">
          <div class="flex items-center gap-2 flex-wrap">
            <span id="ws-rb-selected-count" class="px-2 py-0.5 rounded-full bg-blue-100 text-blue-800 text-[11px] font-bold">0 selected</span>
            <button type="button" id="btn-ws-rb-select-all" class="text-[11px] font-semibold text-blue-600 hover:underline cursor-pointer">Select All</button>
          </div>
          <div class="flex flex-wrap items-center gap-1.5">
            <button type="button" id="btn-ws-rb-bulk-restore" disabled class="h-8 px-2.5 rounded-lg bg-blue-600 hover:bg-blue-700 disabled:opacity-40 text-white text-[11px] font-semibold inline-flex items-center gap-1 cursor-pointer disabled:cursor-not-allowed transition-colors">
              <span class="material-symbols-outlined text-[14px]">restore</span>
              <span>Restore Selected (<span id="ws-rb-bulk-restore-num">0</span>)</span>
            </button>
            <button type="button" id="btn-ws-rb-bulk-delete" disabled class="h-8 px-2.5 rounded-lg bg-rose-600 hover:bg-rose-700 disabled:opacity-40 text-white text-[11px] font-semibold inline-flex items-center gap-1 cursor-pointer disabled:cursor-not-allowed transition-colors">
              <span class="material-symbols-outlined text-[14px]">delete_forever</span>
              <span>Delete Selected (<span id="ws-rb-bulk-num">0</span>)</span>
            </button>
            <button type="button" id="btn-ws-rb-cancel-select" class="h-8 px-2.5 rounded-lg bg-white border border-slate-200 hover:bg-slate-100 text-slate-700 text-[11px] font-semibold cursor-pointer transition-colors">
              Cancel
            </button>
          </div>
        </div>

        <div id="workspace-rb-list" class="flex-1 overflow-y-auto overflow-x-hidden divide-y divide-slate-100 border border-slate-100 rounded-xl bg-slate-50/40 min-h-[140px]">
          <div class="p-8 text-center text-xs text-slate-400">Loading deleted scripts...</div>
        </div>

        <div class="flex flex-col gap-2 pt-2.5 border-t border-slate-100 shrink-0">
          <div class="flex items-center justify-between gap-2">
            <span id="workspace-rb-count-note" class="text-[11px] text-slate-500 font-medium">0 deleted script(s)</span>
          </div>
          <div class="flex flex-wrap items-center justify-end gap-1.5 w-full">
            <button type="button" id="btn-ws-rb-restore-all" disabled class="flex-1 sm:flex-initial h-9 px-2.5 sm:px-3 rounded-xl bg-blue-600 hover:bg-blue-700 disabled:opacity-40 text-white text-[11px] sm:text-xs font-semibold cursor-pointer disabled:cursor-not-allowed inline-flex items-center justify-center gap-1 whitespace-nowrap transition-colors">
              <span class="material-symbols-outlined text-[15px]">restore</span>
              <span>Restore All</span>
            </button>
            <button type="button" id="btn-empty-workspace-rb" disabled class="flex-1 sm:flex-initial h-9 px-2.5 sm:px-3 rounded-xl bg-rose-50 text-rose-600 hover:bg-rose-100 border border-rose-200/80 disabled:opacity-40 text-[11px] sm:text-xs font-semibold cursor-pointer disabled:cursor-not-allowed inline-flex items-center justify-center gap-1 whitespace-nowrap transition-colors">
              <span class="material-symbols-outlined text-[15px]">delete_forever</span>
              <span>Empty Bin</span>
            </button>
            <button type="button" id="btn-done-workspace-rb" class="h-9 px-3 rounded-xl bg-slate-100 text-slate-700 hover:bg-slate-200 text-[11px] sm:text-xs font-semibold cursor-pointer whitespace-nowrap transition-colors">Done</button>
          </div>
        </div>
      </div>
    </div>
  `;
}

export function attachWorkspaceRecycleBinEvents(navigate) {
  const existingModals = Array.from(document.querySelectorAll('#workspace-recycle-bin-modal'));
  if (existingModals.length > 1) {
    existingModals.slice(0, -1).forEach(el => {
      try { el.remove(); } catch (_) {}
    });
  }
  const modal = document.getElementById('workspace-recycle-bin-modal');
  const openBtn = document.getElementById('btn-workspace-recycle-bin');
  const closeBtn = document.getElementById('close-workspace-rb-modal');
  const doneBtn = document.getElementById('btn-done-workspace-rb');
  const emptyBtn = document.getElementById('btn-empty-workspace-rb');
  const restoreAllBtn = document.getElementById('btn-ws-rb-restore-all');
  const selectionBarEl = document.getElementById('ws-rb-selection-bar');
  const selectedCountEl = document.getElementById('ws-rb-selected-count');
  const selectAllBtn = document.getElementById('btn-ws-rb-select-all');
  const bulkRestoreBtn = document.getElementById('btn-ws-rb-bulk-restore');
  const bulkRestoreNumEl = document.getElementById('ws-rb-bulk-restore-num');
  const bulkDeleteBtn = document.getElementById('btn-ws-rb-bulk-delete');
  const bulkNumEl = document.getElementById('ws-rb-bulk-num');
  const cancelSelectBtn = document.getElementById('btn-ws-rb-cancel-select');
  const listEl = document.getElementById('workspace-rb-list');
  const countNote = document.getElementById('workspace-rb-count-note');
  const badgeEl = document.getElementById('workspace-rb-badge');

  let currentItems = [];
  const selectedIds = new Set();
  let isActionBusy = false;
  let didRestoreInSession = false;

  function updateBadge(count) {
    if (!badgeEl) return;
    badgeEl.textContent = String(count);
    badgeEl.classList.toggle('hidden', count <= 0);
  }

  function syncSelectionUI() {
    const isSelectActive = selectedIds.size > 0;
    selectionBarEl?.classList.toggle('hidden', !isSelectActive);
    if (selectedCountEl) selectedCountEl.textContent = `${selectedIds.size} selected`;
    if (bulkRestoreNumEl) bulkRestoreNumEl.textContent = String(selectedIds.size);
    if (bulkNumEl) bulkNumEl.textContent = String(selectedIds.size);
    if (bulkRestoreBtn) bulkRestoreBtn.disabled = isActionBusy || selectedIds.size === 0;
    if (bulkDeleteBtn) bulkDeleteBtn.disabled = isActionBusy || selectedIds.size === 0;
    if (selectAllBtn) {
      selectAllBtn.textContent = (selectedIds.size === currentItems.length && currentItems.length > 0) ? 'Deselect All' : 'Select All';
    }
    listEl?.querySelectorAll('.ws-rb-row').forEach(row => {
      const id = row.getAttribute('data-script-id');
      const isChecked = selectedIds.has(id);
      row.classList.toggle('bg-blue-50/70', isChecked);
      row.classList.toggle('ring-1', isChecked);
      row.classList.toggle('ring-blue-300', isChecked);
      const cb = row.querySelector('.rb-row-checkbox');
      if (cb) cb.checked = isChecked;
    });
  }

  function closeRecycleBinModal() {
    if (!modal) return;
    closeModal(modal);
    if (didRestoreInSession) {
      didRestoreInSession = false;
      navigate('/workspace', true);
    }
  }

  async function refreshBadge() {
    try {
      const items = await api.getWorkspaceRecycleBin();
      updateBadge(items.length);
    } catch {}
  }

  async function loadAndRenderBin() {
    if (!listEl) return;
    listEl.innerHTML = `<div class="p-8 text-center text-xs text-slate-400">Loading deleted scripts...</div>`;
    try {
      const items = await api.getWorkspaceRecycleBin();
      currentItems = items;
      for (const id of [...selectedIds]) {
        if (!items.some(i => i.id === id)) selectedIds.delete(id);
      }

      updateBadge(items.length);
      if (countNote) countNote.textContent = `${items.length} deleted script${items.length === 1 ? '' : 's'}`;
      if (emptyBtn) emptyBtn.disabled = isActionBusy || items.length === 0;
      if (restoreAllBtn) restoreAllBtn.disabled = isActionBusy || items.length === 0;

      if (items.length === 0) {
        listEl.innerHTML = `
          <div class="p-8 flex flex-col items-center justify-center text-center gap-1.5">
            ${renderRecycleBinIcon('w-7 h-7', 'text-red-600')}
            <p class="text-xs font-semibold text-slate-600">Recycle Bin is empty</p>
            <p class="text-[11px] text-slate-400">Deleted screenplays and their linked production data remain here until restored or permanently removed.</p>
          </div>
        `;
        syncSelectionUI();
        return;
      }

      listEl.innerHTML = items.map(item => {
        const lc = item.linkedCounts || {};
        const ecoParts = [];
        if (lc.storyboards) ecoParts.push(`${lc.storyboards} storyboard scene(s)`);
        if (lc.breakdown) ecoParts.push(`${lc.breakdown} breakdown`);
        if (lc.schedule) ecoParts.push(`${lc.schedule} schedule day(s)`);
        if (lc.callSheets) ecoParts.push(`${lc.callSheets} call sheet(s)`);
        if (lc.documents) ecoParts.push(`${lc.documents} doc(s)/sides`);
        const ecoSummary = ecoParts.length > 0 ? `Includes: ${ecoParts.join(', ')}` : '';
        const checked = selectedIds.has(item.id);
        return `
          <div class="ws-rb-row p-3.5 ${checked ? 'bg-blue-50/70 ring-1 ring-blue-300' : 'bg-white'} flex flex-col gap-2.5 select-none transition-colors" data-script-id="${esc(item.id)}">
            <div class="flex items-start gap-2.5 min-w-0 w-full">
              <input type="checkbox" class="rb-row-checkbox mt-0.5 w-4 h-4 rounded border-slate-300 accent-blue-600 shrink-0 cursor-pointer" ${checked ? 'checked' : ''} aria-label="Select ${esc(item.title)}" />
              <div class="min-w-0 flex-1">
                <div class="flex items-center gap-1.5 flex-wrap">
                  <span class="text-xs font-bold text-slate-900 break-words leading-snug">${esc(item.title || 'Untitled Screenplay')}</span>
                  ${item.importedFromPdf ? `<span class="px-1.5 py-0.5 rounded bg-blue-50 text-blue-700 text-[10px] font-semibold border border-blue-100 shrink-0">Imported PDF</span>` : ''}
                </div>
                <p class="text-[11px] text-slate-500 mt-1 leading-relaxed break-words">
                  Deleted ${esc(formatDeletedAt(item.deletedAt))} · ${esc(item.scenesCount || 1)} scenes · ${esc(item.wordCount || 0)} words
                </p>
                ${ecoSummary ? `<p class="text-[10px] text-blue-700 font-medium mt-1 leading-snug break-words">${esc(ecoSummary)}</p>` : ''}
              </div>
            </div>
            <div class="flex items-center sm:justify-end gap-2 pt-2 border-t border-slate-100 w-full">
              <button type="button" class="ws-rb-restore flex-1 sm:flex-initial h-8 px-3 rounded-lg bg-blue-50 hover:bg-blue-100 text-blue-700 text-[11px] font-semibold inline-flex items-center justify-center gap-1 cursor-pointer border border-blue-200 transition-colors" data-id="${esc(item.id)}">
                <span class="material-symbols-outlined text-[14px]">restore_from_trash</span>
                <span>Restore</span>
              </button>
              <button type="button" class="ws-rb-perm flex-1 sm:flex-initial h-8 px-3 rounded-lg bg-rose-50 hover:bg-rose-100 text-rose-600 text-[11px] font-semibold inline-flex items-center justify-center gap-1 cursor-pointer border border-rose-200 transition-colors" data-id="${esc(item.id)}">
                <span class="material-symbols-outlined text-[14px]">delete_forever</span>
                <span>Delete</span>
              </button>
            </div>
          </div>
        `;
      }).join('');

      bindRecycleBinSelection({
        containerEl: listEl,
        rowSelector: '.ws-rb-row',
        getKey: (row) => row.getAttribute('data-script-id'),
        selectionSet: selectedIds,
        isSelectionModeFn: () => selectedIds.size > 0,
        onSelectionChange: syncSelectionUI
      });

      listEl.querySelectorAll('.ws-rb-restore').forEach(btn => {
        btn.onclick = async () => {
          if (isActionBusy) return;
          const id = btn.getAttribute('data-id');
          isActionBusy = true;
          btn.disabled = true;
          try {
            const restored = await api.restoreWorkspaceScript(id);
            await store.refreshScripts();
            selectedIds.delete(id);
            const childCount = restored?._restoredCounts?.total || restored?._restoredChildrenCount || 0;
            showToast(childCount > 0 ? `Screenplay & ${childCount} linked production record(s) restored` : 'Screenplay restored');
            didRestoreInSession = false;
            closeModal(modal);
            navigate('/workspace', true);
          } catch (err) {
            showToast(err?.message || 'Unable to restore script', 'error');
            btn.disabled = false;
          } finally {
            isActionBusy = false;
          }
        };
      });

      listEl.querySelectorAll('.ws-rb-perm').forEach(btn => {
        attachHoldToConfirm(btn, {
          durationMs: 1200,
          onConfirm: async () => {
            if (isActionBusy) return;
            const id = btn.getAttribute('data-id');
            if (!confirm('Permanently delete this screenplay, its scenes, storyboards, and exclusively owned pre-production data? This cannot be undone.')) {
              return;
            }
            isActionBusy = true;
            btn.disabled = true;
            try {
              await api.permanentlyDeleteWorkspaceScript(id);
              selectedIds.delete(id);
              showToast('Screenplay permanently deleted');
              isActionBusy = false;
              await loadAndRenderBin();
            } catch (err) {
              showToast(err?.message || 'Unable to permanently delete script', 'error');
              btn.disabled = false;
            } finally {
              isActionBusy = false;
            }
          }
        });
      });

      syncSelectionUI();
    } catch (err) {
      listEl.innerHTML = `<div class="p-6 text-center text-xs text-rose-600">${esc(err?.message || 'Failed loading recycle bin')}</div>`;
    }
  }

  if (cancelSelectBtn) {
    cancelSelectBtn.onclick = () => {
      if (isActionBusy) return;
      selectedIds.clear();
      syncSelectionUI();
    };
  }
  if (selectAllBtn) {
    selectAllBtn.onclick = () => {
      if (isActionBusy) return;
      if (selectedIds.size === currentItems.length && currentItems.length > 0) {
        selectedIds.clear();
      } else {
        currentItems.forEach(i => selectedIds.add(i.id));
      }
      syncSelectionUI();
    };
  }

  if (bulkRestoreBtn) {
    bulkRestoreBtn.onclick = async () => {
      const idsToRestore = [...selectedIds].filter(id => currentItems.some(i => i.id === id));
      if (idsToRestore.length === 0 || isActionBusy) return;
      isActionBusy = true;
      bulkRestoreBtn.disabled = true;
      if (bulkDeleteBtn) bulkDeleteBtn.disabled = true;
      if (restoreAllBtn) restoreAllBtn.disabled = true;
      if (emptyBtn) emptyBtn.disabled = true;
      const origHtml = bulkRestoreBtn.innerHTML;
      bulkRestoreBtn.innerHTML = '<span class="material-symbols-outlined text-[14px]">restore</span><span>Restoring...</span>';

      const restoredIds = [];
      const failedIds = [];
      let totalChildCount = 0;

      try {
        for (const id of idsToRestore) {
          try {
            const restored = await api.restoreWorkspaceScript(id);
            restoredIds.push(id);
            selectedIds.delete(id);
            totalChildCount += Number(restored?._restoredCounts?.total || restored?._restoredChildrenCount || 0);
          } catch (_) {
            failedIds.push(id);
          }
        }

        if (restoredIds.length > 0) {
          didRestoreInSession = true;
          await store.refreshScripts();
        }

        if (failedIds.length > 0 && restoredIds.length > 0) {
          showToast(`Restored ${restoredIds.length} screenplay(s); ${failedIds.length} failed`, 'error');
          isActionBusy = false;
          await loadAndRenderBin();
        } else if (failedIds.length > 0) {
          showToast('Unable to restore selected screenplay(s)', 'error');
          isActionBusy = false;
          syncSelectionUI();
        } else {
          const allRestoredFromBin = restoredIds.length >= currentItems.length;
          showToast(
            totalChildCount > 0
              ? `Restored ${restoredIds.length} screenplay(s) & ${totalChildCount} linked production record(s)`
              : `Restored ${restoredIds.length} screenplay(s)`
          );
          isActionBusy = false;
          if (allRestoredFromBin) {
            didRestoreInSession = false;
            closeModal(modal);
            navigate('/workspace', true);
          } else {
            await loadAndRenderBin();
          }
        }
      } finally {
        isActionBusy = false;
        bulkRestoreBtn.innerHTML = origHtml;
        if (emptyBtn) emptyBtn.disabled = currentItems.length === 0;
        if (restoreAllBtn) restoreAllBtn.disabled = currentItems.length === 0;
        syncSelectionUI();
      }
    };
  }

  if (bulkDeleteBtn) {
    bulkDeleteBtn.onclick = async () => {
      const count = selectedIds.size;
      if (count === 0 || isActionBusy) return;
      if (!confirm(`Permanently delete ${count} selected screenplay(s) and their exclusively owned storyboards/pre-production assets? This cannot be undone.`)) {
        return;
      }
      isActionBusy = true;
      bulkDeleteBtn.disabled = true;
      if (bulkRestoreBtn) bulkRestoreBtn.disabled = true;
      try {
        await api.bulkDeleteWorkspaceScripts([...selectedIds]);
        selectedIds.clear();
        showToast(`${count} screenplay(s) permanently deleted`);
        isActionBusy = false;
        await loadAndRenderBin();
      } catch (err) {
        showToast(err?.message || 'Unable to delete selected scripts', 'error');
        isActionBusy = false;
        syncSelectionUI();
      }
    };
  }

  if (restoreAllBtn) {
    restoreAllBtn.onclick = async () => {
      const count = currentItems.length;
      if (count === 0 || isActionBusy) return;
      if (!confirm(`Restore all ${count} screenplay(s) and their complete connected production ecosystems back to Workspace?`)) {
        return;
      }
      isActionBusy = true;
      restoreAllBtn.disabled = true;
      if (emptyBtn) emptyBtn.disabled = true;
      const origHtml = restoreAllBtn.innerHTML;
      restoreAllBtn.innerHTML = '<span class="material-symbols-outlined text-[15px]">restore</span><span>Restoring...</span>';
      try {
        const res = await api.restoreAllWorkspaceScripts();
        await store.refreshScripts();
        selectedIds.clear();
        didRestoreInSession = false;
        const n = res?.restoredCount ?? count;
        showToast(`Restored ${n} screenplay(s) & linked production data`);
        closeModal(modal);
        navigate('/workspace', true);
      } catch (err) {
        showToast(err?.message || 'Unable to restore all screenplays', 'error');
      } finally {
        isActionBusy = false;
        restoreAllBtn.disabled = currentItems.length === 0;
        if (emptyBtn) emptyBtn.disabled = currentItems.length === 0;
        restoreAllBtn.innerHTML = origHtml;
      }
    };
  }

  if (openBtn && modal) {
    openBtn.onclick = () => {
      selectedIds.clear();
      didRestoreInSession = false;
      isActionBusy = false;
      openModal(modal);
      loadAndRenderBin();
    };
  }
  if (closeBtn && modal) closeBtn.onclick = closeRecycleBinModal;
  if (doneBtn && modal) doneBtn.onclick = closeRecycleBinModal;
  if (modal) {
    modal.onclick = (e) => {
      if (e.target === modal) closeRecycleBinModal();
    };
  }

  if (emptyBtn) {
    emptyBtn.title = 'Hold for 1.2s to permanently empty Recycle Bin';
    attachHoldToConfirm(emptyBtn, {
      durationMs: 1200,
      onConfirm: async () => {
        if (isActionBusy || currentItems.length === 0) return;
        if (!confirm(`Empty the Recycle Bin? All ${currentItems.length} deleted screenplay(s) and their exclusively owned storyboards, schedules, breakdowns, and documents will be permanently destroyed.`)) {
          return;
        }
        isActionBusy = true;
        emptyBtn.disabled = true;
        if (restoreAllBtn) restoreAllBtn.disabled = true;
        try {
          await api.emptyWorkspaceRecycleBin();
          selectedIds.clear();
          showToast('Recycle Bin emptied');
          isActionBusy = false;
          await loadAndRenderBin();
        } catch (err) {
          showToast(err?.message || 'Failed emptying recycle bin', 'error');
          isActionBusy = false;
          emptyBtn.disabled = currentItems.length === 0;
          if (restoreAllBtn) restoreAllBtn.disabled = currentItems.length === 0;
        }
      }
    });
  }

  refreshBadge();
}
