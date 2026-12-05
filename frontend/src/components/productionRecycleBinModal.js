import * as api from '../services/api.js';
import { showToast } from './toast.js';
import { openModal, closeModal } from '../utils/popupPosition.js';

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
 * scoped strictly to (scriptId, moduleType).
 */
export function mountProductionRecycleBin({
  buttonId,
  badgeId,
  scriptId,
  moduleType,
  title,
  subtitle,
  emptyLabel = 'No deleted items in this recycle bin.',
  onRestored = null
}) {
  const openBtn = document.getElementById(buttonId);
  const badgeEl = badgeId ? document.getElementById(badgeId) : null;
  if (!openBtn || !scriptId || !moduleType) {
    return { refreshBadge: async () => {} };
  }

  const modalId = `prod-rb-modal-${moduleType}`;
  document.getElementById(modalId)?.remove();

  const modalEl = document.createElement('div');
  modalEl.id = modalId;
  modalEl.className = 'scriptora-modal-overlay fixed inset-0 z-[120] bg-slate-900/50 backdrop-blur-xs hidden flex';
  modalEl.innerHTML = `
    <div class="scriptora-modal-card w-full sm:max-w-lg bg-white rounded-2xl p-5 shadow-xl flex flex-col gap-3.5 max-h-[85vh]">
      <div class="flex items-center justify-between border-b border-slate-100 pb-3 shrink-0">
        <div class="flex items-center gap-2.5 min-w-0">
          <div class="w-9 h-9 rounded-xl bg-rose-50 text-rose-600 flex items-center justify-center shrink-0 border border-rose-100">
            <span class="material-symbols-outlined text-[20px]">delete_sweep</span>
          </div>
          <div class="min-w-0">
            <h3 class="font-bold text-base text-slate-900 truncate">${esc(title)}</h3>
            <p class="text-[11px] text-slate-500 truncate">${esc(subtitle)}</p>
          </div>
        </div>
        <button type="button" class="prod-rb-close w-8 h-8 rounded-full flex items-center justify-center text-slate-400 hover:bg-slate-100 cursor-pointer shrink-0">
          <span class="material-symbols-outlined text-[18px]">close</span>
        </button>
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

  function updateBadge(count) {
    if (!badgeEl) return;
    badgeEl.textContent = String(count);
    badgeEl.classList.toggle('hidden', count <= 0);
  }

  async function refreshBadge() {
    try {
      const items = await api.getProductionRecycleBin(scriptId, moduleType);
      updateBadge(items.length);
    } catch {}
  }

  async function loadAndRender() {
    listEl.innerHTML = `<div class="p-8 text-center text-xs text-slate-400">Loading deleted items...</div>`;
    try {
      const items = await api.getProductionRecycleBin(scriptId, moduleType);
      updateBadge(items.length);
      if (countNote) countNote.textContent = `${items.length} item${items.length === 1 ? '' : 's'}`;
      if (emptyBtn) emptyBtn.disabled = items.length === 0;

      if (items.length === 0) {
        listEl.innerHTML = `
          <div class="p-8 flex flex-col items-center justify-center text-center gap-1.5">
            <span class="material-symbols-outlined text-[28px] text-slate-300">recycling</span>
            <p class="text-xs font-semibold text-slate-600">Recycle Bin is empty</p>
            <p class="text-[11px] text-slate-400">${esc(emptyLabel)}</p>
          </div>
        `;
        return;
      }

      listEl.innerHTML = items.map(item => `
        <div class="p-3 bg-white flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
          <div class="min-w-0 flex-1">
            <p class="text-xs font-bold text-slate-900 truncate">${esc(item.title)}</p>
            <p class="text-[11px] text-slate-500 mt-0.5 truncate">${esc(item.subtitle ? `${item.subtitle} · ` : '')}Deleted ${esc(formatDeletedAt(item.deletedAt))}</p>
          </div>
          <div class="flex items-center gap-1.5 shrink-0">
            <button type="button" class="prod-rb-restore h-8 px-2.5 rounded-lg bg-blue-50 hover:bg-blue-100 text-blue-700 text-[11px] font-semibold flex items-center gap-1 cursor-pointer border border-blue-200" data-bin-id="${esc(item.id)}">
              <span class="material-symbols-outlined text-[14px]">restore_from_trash</span>
              <span>Restore</span>
            </button>
            <button type="button" class="prod-rb-perm h-8 px-2.5 rounded-lg bg-rose-50 hover:bg-rose-100 text-rose-600 text-[11px] font-semibold flex items-center gap-1 cursor-pointer border border-rose-200" data-bin-id="${esc(item.id)}">
              <span class="material-symbols-outlined text-[14px]">delete_forever</span>
              <span>Delete</span>
            </button>
          </div>
        </div>
      `).join('');

      listEl.querySelectorAll('.prod-rb-restore').forEach(btn => {
        btn.onclick = async () => {
          const binId = btn.getAttribute('data-bin-id');
          btn.disabled = true;
          try {
            const res = await api.restoreProductionRecycleBinItem(scriptId, binId);
            showToast('Item restored successfully');
            await loadAndRender();
            if (typeof onRestored === 'function') {
              await onRestored(res);
            }
          } catch (err) {
            showToast(err?.message || 'Unable to restore item', 'error');
            btn.disabled = false;
          }
        };
      });

      listEl.querySelectorAll('.prod-rb-perm').forEach(btn => {
        btn.onclick = async () => {
          const binId = btn.getAttribute('data-bin-id');
          if (!confirm('Permanently delete this item from the Recycle Bin? This cannot be undone.')) {
            return;
          }
          btn.disabled = true;
          try {
            await api.permanentlyDeleteProductionRecycleBinItem(scriptId, binId);
            showToast('Item permanently deleted');
            await loadAndRender();
          } catch (err) {
            showToast(err?.message || 'Unable to delete item permanently', 'error');
            btn.disabled = false;
          }
        };
      });
    } catch (err) {
      listEl.innerHTML = `<div class="p-6 text-center text-xs text-rose-600">${esc(err?.message || 'Unable to load recycle bin')}</div>`;
    }
  }

  openBtn.onclick = () => {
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
    emptyBtn.onclick = async () => {
      if (!confirm(`Empty the ${title}? All deleted items inside it will be permanently removed.`)) {
        return;
      }
      emptyBtn.disabled = true;
      try {
        await api.emptyProductionRecycleBin(scriptId, moduleType);
        showToast(`${title} emptied`);
        await loadAndRender();
      } catch (err) {
        showToast(err?.message || 'Failed to empty recycle bin', 'error');
      }
    };
  }

  refreshBadge();
  return { refreshBadge };
}
