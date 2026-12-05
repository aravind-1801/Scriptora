import * as api from '../services/api.js';
import { store } from '../state/store.js';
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
    <!-- Recycle Bin Modal (Separate from Storyboard Studio Recycle Bin) -->
    <div id="workspace-recycle-bin-modal" class="scriptora-modal-overlay fixed inset-0 z-50 bg-black/50 backdrop-blur-sm hidden flex">
      <div class="scriptora-modal-card w-full sm:max-w-lg bg-white rounded-2xl p-5 shadow-xl flex flex-col gap-3.5 max-h-[85vh]">
        <div class="flex items-center justify-between border-b border-slate-100 pb-3 shrink-0">
          <div class="flex items-center gap-2.5 min-w-0">
            <div class="w-9 h-9 rounded-xl bg-rose-50 text-rose-600 flex items-center justify-center shrink-0 border border-rose-100">
              <span class="material-symbols-outlined text-[20px]">delete_sweep</span>
            </div>
            <div class="min-w-0">
              <h3 class="font-bold text-base text-slate-900 truncate">Recycle Bin</h3>
              <p class="text-[11px] text-slate-500 truncate">Restore deleted screenplays &amp; imported PDF projects or delete permanently</p>
            </div>
          </div>
          <button type="button" id="close-workspace-rb-modal" class="w-8 h-8 rounded-full flex items-center justify-center text-slate-400 hover:bg-slate-100 cursor-pointer shrink-0">
            <span class="material-symbols-outlined text-[18px]">close</span>
          </button>
        </div>

        <div id="workspace-rb-list" class="flex-1 overflow-y-auto divide-y divide-slate-100 border border-slate-100 rounded-xl bg-slate-50/40 min-h-[140px]">
          <div class="p-8 text-center text-xs text-slate-400">Loading deleted scripts...</div>
        </div>

        <div class="flex items-center justify-between gap-2 pt-2 border-t border-slate-100 shrink-0">
          <span id="workspace-rb-count-note" class="text-[11px] text-slate-500">0 deleted script(s)</span>
          <div class="flex items-center gap-2">
            <button type="button" id="btn-empty-workspace-rb" disabled class="h-9 px-3 rounded-xl bg-rose-50 text-rose-600 hover:bg-rose-100 disabled:opacity-40 text-xs font-semibold cursor-pointer disabled:cursor-not-allowed flex items-center gap-1">
              <span class="material-symbols-outlined text-[15px]">delete_forever</span>
              <span>Empty Bin</span>
            </button>
            <button type="button" id="btn-done-workspace-rb" class="h-9 px-3.5 rounded-xl bg-slate-100 text-slate-700 hover:bg-slate-200 text-xs font-semibold cursor-pointer">Done</button>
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
  const listEl = document.getElementById('workspace-rb-list');
  const countNote = document.getElementById('workspace-rb-count-note');
  const badgeEl = document.getElementById('workspace-rb-badge');

  function updateBadge(count) {
    if (!badgeEl) return;
    badgeEl.textContent = String(count);
    badgeEl.classList.toggle('hidden', count <= 0);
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
      updateBadge(items.length);
      if (countNote) countNote.textContent = `${items.length} deleted script${items.length === 1 ? '' : 's'}`;
      if (emptyBtn) emptyBtn.disabled = items.length === 0;

      if (items.length === 0) {
        listEl.innerHTML = `
          <div class="p-8 flex flex-col items-center justify-center text-center gap-1.5">
            <span class="material-symbols-outlined text-[28px] text-slate-300">recycling</span>
            <p class="text-xs font-semibold text-slate-600">Recycle Bin is empty</p>
            <p class="text-[11px] text-slate-400">Deleted screenplays remain here until restored or permanently removed.</p>
          </div>
        `;
        return;
      }

      listEl.innerHTML = items.map(item => `
        <div class="p-3 bg-white flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
          <div class="min-w-0 flex-1">
            <div class="flex items-center gap-1.5 flex-wrap">
              <span class="text-xs font-bold text-slate-900 truncate">${esc(item.title || 'Untitled Screenplay')}</span>
              ${item.importedFromPdf ? `<span class="px-1.5 py-0.5 rounded bg-indigo-50 text-indigo-700 text-[10px] font-semibold border border-indigo-100">Imported PDF</span>` : ''}
            </div>
            <p class="text-[11px] text-slate-500 mt-0.5">
              Deleted ${esc(formatDeletedAt(item.deletedAt))} · ${esc(item.scenesCount || 1)} scenes · ${esc(item.pages || 1)}p · ${esc(item.wordCount || 0)} words
            </p>
          </div>
          <div class="flex items-center gap-1.5 shrink-0">
            <button type="button" class="ws-rb-restore h-8 px-2.5 rounded-lg bg-blue-50 hover:bg-blue-100 text-blue-700 text-[11px] font-semibold flex items-center gap-1 cursor-pointer border border-blue-200" data-id="${esc(item.id)}">
              <span class="material-symbols-outlined text-[14px]">restore_from_trash</span>
              <span>Restore</span>
            </button>
            <button type="button" class="ws-rb-perm h-8 px-2.5 rounded-lg bg-rose-50 hover:bg-rose-100 text-rose-600 text-[11px] font-semibold flex items-center gap-1 cursor-pointer border border-rose-200" data-id="${esc(item.id)}">
              <span class="material-symbols-outlined text-[14px]">delete_forever</span>
              <span>Delete</span>
            </button>
          </div>
        </div>
      `).join('');

      listEl.querySelectorAll('.ws-rb-restore').forEach(btn => {
        btn.onclick = async () => {
          const id = btn.getAttribute('data-id');
          btn.disabled = true;
          try {
            await api.restoreWorkspaceScript(id);
            await store.refreshScripts();
            showToast('Screenplay restored');
            closeModal(modal);
            navigate('/workspace', true);
          } catch (err) {
            showToast(err?.message || 'Unable to restore script', 'error');
            btn.disabled = false;
          }
        };
      });

      listEl.querySelectorAll('.ws-rb-perm').forEach(btn => {
        btn.onclick = async () => {
          const id = btn.getAttribute('data-id');
          if (!confirm('Permanently delete this screenplay, its scenes, versions, storyboards, and pre-production data? This cannot be undone.')) {
            return;
          }
          btn.disabled = true;
          try {
            await api.permanentlyDeleteWorkspaceScript(id);
            showToast('Screenplay permanently deleted');
            await loadAndRenderBin();
          } catch (err) {
            showToast(err?.message || 'Unable to permanently delete script', 'error');
            btn.disabled = false;
          }
        };
      });
    } catch (err) {
      listEl.innerHTML = `<div class="p-6 text-center text-xs text-rose-600">${esc(err?.message || 'Failed loading recycle bin')}</div>`;
    }
  }

  if (openBtn && modal) {
    openBtn.onclick = () => {
      openModal(modal);
      loadAndRenderBin();
    };
  }
  if (closeBtn && modal) closeBtn.onclick = () => closeModal(modal);
  if (doneBtn && modal) doneBtn.onclick = () => closeModal(modal);
  if (modal) {
    modal.onclick = (e) => {
      if (e.target === modal) closeModal(modal);
    };
  }

  if (emptyBtn) {
    emptyBtn.onclick = async () => {
      if (!confirm('Empty the Recycle Bin? All deleted screenplays inside it will be permanently destroyed.')) {
        return;
      }
      emptyBtn.disabled = true;
      try {
        await api.emptyWorkspaceRecycleBin();
        showToast('Recycle Bin emptied');
        await loadAndRenderBin();
      } catch (err) {
        showToast(err?.message || 'Failed emptying recycle bin', 'error');
      }
    };
  }

  // Non-blocking badge hydration
  refreshBadge();
}
