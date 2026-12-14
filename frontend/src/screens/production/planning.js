import { renderHeader } from '../../components/header.js';
import { renderBottomNav } from '../../components/bottomNav.js';
import { renderProdSubNav, cleanScriptParam, renderRequiresScriptScreen } from './prodNav.js';
import { store } from '../../state/store.js';
import * as api from '../../services/api.js';
import { showToast } from '../../components/toast.js';
import { resolveScreenplaySync } from '../../utils/intelligenceClient.js';
import { openModal, closeModal } from '../../utils/popupPosition.js';
import { mountProductionRecycleBin } from '../../components/productionRecycleBinModal.js';
import { renderRecycleBinIcon } from '../../utils/recycleBinInteractions.js';

const BEAT_COLORS = [
  { id: 'blue', label: 'Blue', hex: '#2563eb', badge: 'bg-blue-50 text-blue-700 border-blue-200 dark:bg-blue-950/40 dark:text-blue-300 dark:border-blue-800/60' },
  { id: 'emerald', label: 'Emerald', hex: '#10b981', badge: 'bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-950/40 dark:text-emerald-300 dark:border-emerald-800/60' },
  { id: 'amber', label: 'Amber', hex: '#f59e0b', badge: 'bg-amber-50 text-amber-800 border-amber-200 dark:bg-amber-950/40 dark:text-amber-300 dark:border-amber-800/60' },
  { id: 'rose', label: 'Rose', hex: '#f43f5e', badge: 'bg-rose-50 text-rose-700 border-rose-200 dark:bg-rose-950/40 dark:text-rose-300 dark:border-rose-800/60' },
  { id: 'violet', label: 'Violet', hex: '#8b5cf6', badge: 'bg-violet-50 text-violet-700 border-violet-200 dark:bg-violet-950/40 dark:text-violet-300 dark:border-violet-800/60' },
  { id: 'indigo', label: 'Indigo', hex: '#6366f1', badge: 'bg-indigo-50 text-indigo-700 border-indigo-200 dark:bg-indigo-950/40 dark:text-indigo-300 dark:border-indigo-800/60' },
  { id: 'cyan', label: 'Cyan', hex: '#06b6d4', badge: 'bg-cyan-50 text-cyan-700 border-cyan-200 dark:bg-cyan-950/40 dark:text-cyan-300 dark:border-cyan-800/60' },
  { id: 'orange', label: 'Orange', hex: '#f97316', badge: 'bg-orange-50 text-orange-700 border-orange-200 dark:bg-orange-950/40 dark:text-orange-300 dark:border-orange-800/60' },
  { id: 'slate', label: 'Slate', hex: '#64748b', badge: 'bg-slate-100 text-slate-700 border-slate-200 dark:bg-slate-800 dark:text-slate-300 dark:border-slate-700' }
];

const COLOR_MAP = Object.fromEntries(BEAT_COLORS.map(c => [c.id, c]));
function normalizeBeatColor(val) {
  const key = String(val || '').trim().toLowerCase();
  return COLOR_MAP[key] ? key : 'blue';
}

export function renderPlanningScreen(fromParam = null, scriptParam = null) {
  const urlParams = new URLSearchParams(window.location.search || '');
  const scripts = store.state.scripts || [];
  const requestedId = cleanScriptParam(scriptParam) || cleanScriptParam(urlParams.get('scriptId')) || cleanScriptParam(store.state.selectedScriptId);
  const activeScript = scripts.find(s => s.id === requestedId) || scripts[0] || null;
  const scriptId = activeScript?.id || null;
  const from = fromParam || urlParams.get('from');

  if (!scriptId) {
    return renderRequiresScriptScreen('Beat Sheets & Index Cards', 'Beat Planning', 'view_kanban', from || '/production', '');
  }

  return `
    <div class="min-h-screen bg-surface flex flex-col font-body text-slate-800 pb-20">
      ${renderHeader('Planning', 'Beat Sheets & Index Cards')}

      <main class="flex-1 w-full max-w-5xl lg:max-w-[1120px] mx-auto px-3 sm:px-4 lg:px-8 pt-16 pb-16 flex flex-col gap-3 fade-in">
        ${renderProdSubNav('Beat Planning', 'view_kanban', from || '/production', `
          <div class="flex items-center gap-2">
            <button type="button" id="btn-planning-recycle-bin" class="inline-flex items-center justify-center gap-1.5 px-2.5 py-1.5 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-slate-700 text-xs font-semibold shadow-2xs transition-all cursor-pointer" title="Beats Recycle Bin" aria-label="Beats Recycle Bin">
              ${renderRecycleBinIcon('w-[15px] h-[15px]', 'text-red-600')}
              <span class="hidden sm:inline">Recycle Bin</span>
              <span id="planning-rb-badge" class="hidden px-1.5 py-0.2 rounded-full bg-rose-100 text-rose-700 text-[10px] font-bold">0</span>
            </button>
            <div id="planning-view-toggle" class="inline-flex items-center rounded-xl border border-slate-200 bg-white p-0.5 shadow-2xs" role="group" aria-label="Beat view mode">
              <button type="button" id="btn-view-cards" class="px-2.5 py-1 rounded-lg text-xs font-semibold transition-colors cursor-pointer bg-blue-600 text-white" aria-pressed="true">Card View</button>
              <button type="button" id="btn-view-sheet" class="px-2.5 py-1 rounded-lg text-xs font-semibold transition-colors cursor-pointer text-slate-600 hover:bg-slate-50" aria-pressed="false">Beat Sheet</button>
            </div>
            <button type="button" id="btn-add-beat" class="inline-flex items-center justify-center gap-1 px-3 py-1.5 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-xs font-semibold cursor-pointer">
              <span class="material-symbols-outlined text-[16px]">add</span>
              <span>Add Beat</span>
            </button>
          </div>
        `)}

        <div class="bg-white rounded-2xl border border-slate-200/80 p-3 shadow-xs flex flex-wrap items-center justify-between gap-2 text-xs text-slate-600">
          <div class="flex items-center gap-2 flex-wrap">
            <strong class="text-slate-900">${activeScript?.title || 'Screenplay'}</strong>
            <span class="text-slate-400">·</span>
            <span id="planning-sync-pill" class="px-2 py-0.5 rounded-full text-[10px] font-semibold bg-slate-100 text-slate-600 border border-slate-200">Saving locally</span>
          </div>
          <a href="/editor/${scriptId}" class="text-blue-600 hover:text-blue-700 font-semibold no-underline">Open Editor →</a>
        </div>

        <div id="planning-conflict-banner" class="hidden bg-rose-50 border border-rose-200 rounded-2xl p-3 text-xs text-rose-900 flex flex-wrap items-center justify-between gap-2">
          <div id="planning-conflict-msg"><strong>Sync needs attention:</strong> One or more offline edits conflict with newer cloud changes.</div>
          <button type="button" id="btn-open-conflict-modal" class="px-3 py-1.5 rounded-xl bg-rose-600 hover:bg-rose-700 text-white text-xs font-semibold cursor-pointer">Resolve Conflicts</button>
        </div>

        <div id="planning-container" class="flex flex-col gap-3">
          <div class="text-xs text-slate-400 py-8 text-center">Loading planning beats...</div>
        </div>
      </main>

      ${renderBottomNav('production')}
    </div>
  `;
}

export async function attachPlanningEvents(navigate, fromParam = null, scriptParam = null) {
  const urlParams = new URLSearchParams(window.location.search || '');
  const scripts = store.state.scripts || [];
  const requestedId = cleanScriptParam(scriptParam) || cleanScriptParam(urlParams.get('scriptId')) || cleanScriptParam(store.state.selectedScriptId);
  const activeScript = scripts.find(s => s.id === requestedId) || scripts[0] || null;
  const scriptId = activeScript?.id || null;
  if (!scriptId) return;

  let viewMode = 'cards'; // 'cards' | 'list'
  let beats = [];

  const screenplay = resolveScreenplaySync(scriptId) || { scenes: [] };
  const scenes = Array.isArray(screenplay.scenes) ? screenplay.scenes : [];

  const container = document.getElementById('planning-container');
  const cardsViewBtn = document.getElementById('btn-view-cards');
  const sheetViewBtn = document.getElementById('btn-view-sheet');
  const addBtn = document.getElementById('btn-add-beat');

  function syncViewToggleUI() {
    const isSheet = viewMode === 'list';
    if (cardsViewBtn) {
      cardsViewBtn.setAttribute('aria-pressed', String(!isSheet));
      cardsViewBtn.className = !isSheet
        ? 'px-2.5 py-1 rounded-lg text-xs font-semibold transition-colors cursor-pointer bg-blue-600 text-white'
        : 'px-2.5 py-1 rounded-lg text-xs font-semibold transition-colors cursor-pointer text-slate-600 hover:bg-slate-50';
    }
    if (sheetViewBtn) {
      sheetViewBtn.setAttribute('aria-pressed', String(isSheet));
      sheetViewBtn.className = isSheet
        ? 'px-2.5 py-1 rounded-lg text-xs font-semibold transition-colors cursor-pointer bg-blue-600 text-white'
        : 'px-2.5 py-1 rounded-lg text-xs font-semibold transition-colors cursor-pointer text-slate-600 hover:bg-slate-50';
    }
  }

  const recycleBinCtl = mountProductionRecycleBin({
    buttonId: 'btn-planning-recycle-bin',
    badgeId: 'planning-rb-badge',
    scriptId,
    moduleType: 'planning',
    title: 'Beats Recycle Bin',
    subtitle: 'Deleted beat cards can be restored or permanently removed.',
    emptyLabel: 'No deleted beat cards in this recycle bin.',
    onRestored: async () => {
      await reloadBeats();
    }
  });

  const syncPill = document.getElementById('planning-sync-pill');
  const conflictBanner = document.getElementById('planning-conflict-banner');
  const conflictMsg = document.getElementById('planning-conflict-msg');
  const openConflictBtn = document.getElementById('btn-open-conflict-modal');

  async function refreshSyncIndicator() {
    const st = await api.getPlanningSyncStatus(scriptId);
    if (syncPill) {
      syncPill.textContent = st.label;
      if (st.code === 'conflict' || st.code === 'attention') {
        syncPill.className = 'px-2 py-0.5 rounded-full text-[10px] font-semibold bg-rose-50 text-rose-700 border border-rose-200';
      } else if (st.code === 'pending' || st.code === 'syncing' || st.code === 'offline') {
        syncPill.className = 'px-2 py-0.5 rounded-full text-[10px] font-semibold bg-amber-50 text-amber-800 border border-amber-200';
      } else if (st.code === 'local') {
        syncPill.className = 'px-2 py-0.5 rounded-full text-[10px] font-semibold bg-slate-100 text-slate-600 border border-slate-200';
      } else {
        syncPill.className = 'px-2 py-0.5 rounded-full text-[10px] font-semibold bg-emerald-50 text-emerald-700 border border-emerald-200';
      }
    }
    if (conflictBanner) {
      const showBanner = st.code === 'conflict' || st.code === 'attention';
      conflictBanner.classList.toggle('hidden', !showBanner);
      if (showBanner && conflictMsg) {
        if (st.code === 'attention') {
          const attOp = (st.queue || []).find(q => q.status === 'attention');
          conflictMsg.innerHTML = `<strong>Sync needs attention:</strong> ${attOp?.lastError || 'Permission or validation issue prevented cloud sync.'}`;
          if (openConflictBtn) openConflictBtn.classList.add('hidden');
        } else {
          conflictMsg.innerHTML = '<strong>Sync needs attention:</strong> One or more offline edits conflict with newer cloud changes.';
          if (openConflictBtn) openConflictBtn.classList.remove('hidden');
        }
      }
    }
    return st;
  }

  async function openConflictResolutionModal() {
    const st = await api.getPlanningSyncStatus(scriptId);
    const conflicts = (st.queue || []).filter(q => q.status === 'conflict');
    if (conflicts.length === 0) return;
    const op = conflicts[0];
    const cData = op.conflictData || {};
    const html = `
      <div id="planning-conflict-modal" class="fixed inset-0 z-50 bg-slate-900/40 backdrop-blur-xs flex items-center justify-center p-4">
        <div class="bg-white rounded-2xl border border-slate-200 shadow-xl w-full max-w-md p-5 flex flex-col gap-3">
          <div class="flex items-center justify-between border-b border-slate-100 pb-2">
            <h3 class="font-heading font-bold text-base text-slate-900">Resolve Sync Conflict (${op.type})</h3>
            <button type="button" id="btn-close-conflict-modal" class="w-7 h-7 rounded-lg hover:bg-slate-100 text-slate-500 cursor-pointer">✕</button>
          </div>
          <div class="text-xs text-slate-600">Reason: <strong>${cData.conflictReason || 'CONCURRENT_EDIT'}</strong></div>
          <div class="grid grid-cols-1 gap-2 text-xs">
            <div class="p-2.5 rounded-xl bg-blue-50 border border-blue-200">
              <div class="font-bold text-blue-900">Your Offline Version</div>
              <div class="text-slate-700 mt-0.5">${cData.localPayload?.title || op.beatId || '(Delete requested)'}</div>
            </div>
            <div class="p-2.5 rounded-xl bg-slate-50 border border-slate-200">
              <div class="font-bold text-slate-800">Cloud Version</div>
              <div class="text-slate-700 mt-0.5">${cData.serverBeat?.title || '(Deleted remotely)'}</div>
            </div>
          </div>
          <div class="flex flex-wrap items-center justify-end gap-2 pt-2">
            <button type="button" data-res="keep_cloud" class="conflict-res-btn px-3 py-1.5 rounded-xl border border-slate-200 text-xs font-semibold text-slate-700 cursor-pointer">Keep Cloud</button>
            ${op.type !== 'DELETE' ? `<button type="button" data-res="keep_both" class="conflict-res-btn px-3 py-1.5 rounded-xl border border-blue-200 bg-blue-50 text-xs font-semibold text-blue-700 cursor-pointer">Keep Both</button>` : ''}
            <button type="button" data-res="keep_local" class="conflict-res-btn px-3 py-1.5 rounded-xl bg-blue-600 text-white text-xs font-semibold cursor-pointer">Keep Local</button>
          </div>
        </div>
      </div>
    `;
    const wrap = document.createElement('div');
    wrap.innerHTML = html;
    const overlay = wrap.firstElementChild;
    openModal(overlay);
    overlay.querySelector('#btn-close-conflict-modal').onclick = () => {
      closeModal(overlay);
      overlay.remove();
    };
    overlay.querySelectorAll('.conflict-res-btn').forEach(btn => {
      btn.onclick = async () => {
        await api.resolvePlanningConflict(scriptId, op.operationId, btn.getAttribute('data-res'));
        closeModal(overlay);
        overlay.remove();
        showToast('Conflict resolved');
        await reloadBeats();
      };
    });
  }

  if (openConflictBtn) {
    openConflictBtn.onclick = () => openConflictResolutionModal();
  }

  async function reloadBeats(fallbackBeat = null) {
    const fetched = await api.getPlanningBeats(scriptId);
    beats = Array.isArray(fetched) ? fetched : [];
    if (fallbackBeat && !beats.some(b => b.id === fallbackBeat.id)) {
      beats = [...beats, fallbackBeat];
    }
    renderBeats();
    await refreshSyncIndicator();
  }

  function openBeatModal(existing = null) {
    const sceneOpts = [`<option value="">None (Unlinked)</option>`].concat(
      scenes.map((sc, i) => {
        const sNum = sc.sceneNumber || i + 1;
        const selected = existing?.sceneId === sc.id ? 'selected' : '';
        return `<option value="${sc.id}" data-snum="${sNum}" ${selected}>Scene #${sNum}: ${(sc.heading || sc.slugline || '').slice(0, 48)}</option>`;
      })
    ).join('');

    const selectedColorId = normalizeBeatColor(existing?.color);
    let currentColor = selectedColorId;
    const activeColorObj = COLOR_MAP[currentColor];

    const html = `
      <div id="beat-editor-modal" class="fixed inset-0 z-50 bg-slate-900/40 backdrop-blur-xs flex items-center justify-center p-4">
        <form id="beat-editor-form" class="bg-white rounded-2xl border border-slate-200 shadow-xl w-full max-w-md p-5 flex flex-col gap-3">
          <div class="flex items-center justify-between border-b border-slate-100 pb-2">
            <h3 class="font-heading font-bold text-base text-slate-900">${existing ? 'Edit Beat / Card' : 'New Beat / Index Card'}</h3>
            <button type="button" id="btn-close-beat-modal" class="w-7 h-7 rounded-lg hover:bg-slate-100 flex items-center justify-center text-slate-500 cursor-pointer">
              <span class="material-symbols-outlined text-[18px]">close</span>
            </button>
          </div>
          <label class="text-xs font-semibold text-slate-700">Title *
            <input id="beat-input-title" required maxlength="160" value="${existing?.title || ''}" class="mt-1 w-full px-3 py-2 rounded-xl border border-slate-200 text-xs" placeholder="e.g. Harbor Confrontation">
          </label>
          <label class="text-xs font-semibold text-slate-700">Description
            <textarea id="beat-input-desc" rows="3" class="mt-1 w-full px-3 py-2 rounded-xl border border-slate-200 text-xs" placeholder="Optional beat summary or dramatic turn...">${existing?.description || ''}</textarea>
          </label>
          <div class="relative">
            <span class="block text-xs font-semibold text-slate-700 mb-1">Color Label</span>
            <input type="hidden" id="beat-input-color" value="${currentColor}">
            <button type="button" id="beat-color-trigger" aria-haspopup="listbox" aria-expanded="false" class="w-full px-3 py-2 rounded-xl border border-slate-200 bg-white text-xs flex items-center justify-between gap-2 cursor-pointer hover:bg-slate-50 transition-colors">
              <span class="flex items-center gap-2">
                <span id="beat-color-trigger-swatch" class="w-4 h-4 rounded-full shrink-0 border border-black/10" style="background-color:${activeColorObj.hex}"></span>
                <span id="beat-color-trigger-label" class="font-medium text-slate-800">${activeColorObj.label}</span>
              </span>
              <span class="material-symbols-outlined text-[16px] text-slate-400">expand_more</span>
            </button>
            <div id="beat-color-popover" role="listbox" aria-label="Color Label Palette" class="hidden absolute left-0 right-0 mt-1.5 z-[60] rounded-2xl border border-slate-200 bg-white shadow-xl p-2.5 grid grid-cols-3 gap-2">
              ${BEAT_COLORS.map((c, idx) => `
                <button type="button" role="option" data-color-id="${c.id}" data-color-idx="${idx}" aria-selected="${c.id === currentColor}" class="beat-color-option flex flex-col items-center justify-center gap-1 py-2 px-1 rounded-xl border transition-all cursor-pointer ${c.id === currentColor ? 'border-blue-500 bg-blue-50/70 ring-1 ring-blue-500' : 'border-transparent hover:bg-slate-100'}">
                  <span class="w-5 h-5 rounded-full border border-black/15 shrink-0" style="background-color:${c.hex}"></span>
                  <span class="text-[11px] font-medium text-slate-700 leading-tight">${c.label}</span>
                </button>
              `).join('')}
            </div>
          </div>
          <label class="text-xs font-semibold text-slate-700">Linked Scene (Optional)
            <select id="beat-input-scene" class="mt-1 w-full px-3 py-2 rounded-xl border border-slate-200 text-xs bg-white">${sceneOpts}</select>
          </label>
          <label class="text-xs font-semibold text-slate-700">Tags (comma-separated)
            <input id="beat-input-tags" value="${(existing?.tags || []).join(', ')}" class="mt-1 w-full px-3 py-2 rounded-xl border border-slate-200 text-xs" placeholder="e.g. turning-point, maya">
          </label>
          <div class="flex items-center justify-end gap-2 pt-2">
            <button type="button" id="btn-cancel-beat-modal" class="px-3 py-2 rounded-xl border border-slate-200 text-xs font-semibold text-slate-600 cursor-pointer">Cancel</button>
            <button type="submit" class="px-4 py-2 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-xs font-semibold cursor-pointer">${existing ? 'Save Beat' : 'Create Beat'}</button>
          </div>
        </form>
      </div>
    `;
    const wrap = document.createElement('div');
    wrap.innerHTML = html;
    const overlay = wrap.firstElementChild;
    openModal(overlay);

    const colorInput = overlay.querySelector('#beat-input-color');
    const colorTrigger = overlay.querySelector('#beat-color-trigger');
    const colorPopover = overlay.querySelector('#beat-color-popover');
    const triggerSwatch = overlay.querySelector('#beat-color-trigger-swatch');
    const triggerLabel = overlay.querySelector('#beat-color-trigger-label');
    const colorOptions = Array.from(overlay.querySelectorAll('.beat-color-option'));

    const closeColorPopover = () => {
      if (!colorPopover.classList.contains('hidden')) {
        colorPopover.classList.add('hidden');
        colorTrigger.setAttribute('aria-expanded', 'false');
      }
    };
    const selectColor = (id) => {
      const normalized = normalizeBeatColor(id);
      const col = COLOR_MAP[normalized];
      currentColor = normalized;
      colorInput.value = normalized;
      triggerSwatch.style.backgroundColor = col.hex;
      triggerLabel.textContent = col.label;
      colorOptions.forEach(opt => {
        const isSel = opt.getAttribute('data-color-id') === normalized;
        opt.setAttribute('aria-selected', String(isSel));
        opt.className = `beat-color-option flex flex-col items-center justify-center gap-1 py-2 px-1 rounded-xl border transition-all cursor-pointer ${isSel ? 'border-blue-500 bg-blue-50/70 ring-1 ring-blue-500' : 'border-transparent hover:bg-slate-100'}`;
      });
      closeColorPopover();
      colorTrigger.focus();
    };

    colorTrigger.onclick = (e) => {
      e.stopPropagation();
      const willOpen = colorPopover.classList.contains('hidden');
      colorPopover.classList.toggle('hidden', !willOpen);
      colorTrigger.setAttribute('aria-expanded', String(willOpen));
      if (willOpen) {
        const selBtn = colorOptions.find(o => o.getAttribute('data-color-id') === currentColor) || colorOptions[0];
        selBtn?.focus();
      }
    };

    colorOptions.forEach((opt, idx) => {
      opt.onclick = (e) => {
        e.stopPropagation();
        selectColor(opt.getAttribute('data-color-id'));
      };
      opt.onkeydown = (e) => {
        if (e.key === 'Escape') {
          e.preventDefault();
          e.stopPropagation();
          closeColorPopover();
          colorTrigger.focus();
        } else if (e.key === 'ArrowRight') {
          e.preventDefault();
          colorOptions[(idx + 1) % colorOptions.length]?.focus();
        } else if (e.key === 'ArrowLeft') {
          e.preventDefault();
          colorOptions[(idx - 1 + colorOptions.length) % colorOptions.length]?.focus();
        } else if (e.key === 'ArrowDown') {
          e.preventDefault();
          colorOptions[(idx + 3) % colorOptions.length]?.focus();
        } else if (e.key === 'ArrowUp') {
          e.preventDefault();
          colorOptions[(idx - 3 + colorOptions.length) % colorOptions.length]?.focus();
        } else if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          selectColor(opt.getAttribute('data-color-id'));
        }
      };
    });

    const onOutsideClick = (e) => {
      if (!colorPopover.contains(e.target) && !colorTrigger.contains(e.target)) {
        closeColorPopover();
      }
    };
    const onEscapeKey = (e) => {
      if (e.key === 'Escape' && !colorPopover.classList.contains('hidden')) {
        e.stopPropagation();
        closeColorPopover();
        colorTrigger.focus();
      }
    };
    overlay.addEventListener('click', onOutsideClick);
    overlay.addEventListener('keydown', onEscapeKey);

    const close = () => {
      closeColorPopover();
      overlay.removeEventListener('click', onOutsideClick);
      overlay.removeEventListener('keydown', onEscapeKey);
      closeModal(overlay);
      overlay.remove();
    };
    overlay.querySelector('#btn-close-beat-modal').onclick = close;
    overlay.querySelector('#btn-cancel-beat-modal').onclick = close;
    overlay.querySelector('#beat-editor-form').onsubmit = async (e) => {
      e.preventDefault();
      const scSel = overlay.querySelector('#beat-input-scene');
      const opt = scSel.options[scSel.selectedIndex];
      const payload = {
        title: overlay.querySelector('#beat-input-title').value.trim(),
        description: overlay.querySelector('#beat-input-desc').value,
        ...(existing?.act ? { act: existing.act } : {}),
        color: normalizeBeatColor(colorInput.value),
        sceneId: scSel.value || null,
        sceneNumber: opt?.getAttribute('data-snum') ? Number(opt.getAttribute('data-snum')) : null,
        tags: overlay.querySelector('#beat-input-tags').value.split(',').map(s => s.trim()).filter(Boolean)
      };
      if (!payload.title) return;
      let savedBeat = null;
      if (existing) {
        savedBeat = await api.updatePlanningBeat(scriptId, existing.id, { ...payload, expectedUpdatedAt: existing.updatedAt });
        if (savedBeat) {
          beats = beats.map(b => (b.id === savedBeat.id ? savedBeat : b));
        }
        showToast('Updated beat');
      } else {
        savedBeat = await api.createPlanningBeat(scriptId, payload);
        if (savedBeat) {
          beats = [...beats.filter(b => b.id !== savedBeat.id), savedBeat];
        }
        showToast('Created beat');
      }
      close();
      renderBeats();
      await reloadBeats(savedBeat);
    };
  }

  function renderBeats() {
    const targetContainer = document.getElementById('planning-container') || container;
    if (!targetContainer) return;
    if (beats.length === 0) {
      targetContainer.innerHTML = `
        <div class="bg-white rounded-2xl border border-slate-200/80 p-8 text-center flex flex-col items-center gap-2">
          <span class="material-symbols-outlined text-3xl text-slate-300">view_kanban</span>
          <div class="text-sm font-bold text-slate-800">No beats or index cards yet</div>
          <p class="text-xs text-slate-500 max-w-sm">Create user-authored beats or index cards to plan your structure and link directly to screenplay scenes.</p>
          <button type="button" id="btn-empty-add-beat" class="mt-2 px-4 py-2 rounded-xl bg-blue-600 text-white text-xs font-semibold cursor-pointer">Create First Beat</button>
        </div>
      `;
      const emptyBtn = document.getElementById('btn-empty-add-beat');
      if (emptyBtn) emptyBtn.onclick = () => openBeatModal(null);
      return;
    }

    const isSheet = viewMode === 'list';
    const wrapperCls = isSheet
      ? 'flex flex-col divide-y divide-slate-200/80 bg-white rounded-2xl border border-slate-200/80 shadow-2xs overflow-hidden'
      : 'grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3';
    targetContainer.innerHTML = `<div class="${wrapperCls}">
      ${beats.map((b, idx) => {
        const cObj = COLOR_MAP[normalizeBeatColor(b.color)];
        const cCls = cObj.badge;
        if (isSheet) {
          return `
            <article class="p-3.5 sm:px-4 flex flex-col gap-2 hover:bg-slate-50/60 transition-colors" data-beat-id="${b.id}">
              <div class="flex items-start justify-between gap-2">
                <div class="flex items-center gap-2 flex-wrap min-w-0">
                  <span class="px-1.5 py-0.5 rounded text-[10px] font-bold border ${cCls} shrink-0">#${idx + 1}</span>
                  <h4 class="font-heading font-bold text-sm text-slate-900 leading-snug">${b.title}</h4>
                  ${b.act ? `<span class="px-1.5 py-0.5 rounded text-[10px] font-semibold bg-slate-100 text-slate-700">${b.act}</span>` : ''}
                </div>
                <div class="flex items-center gap-1 shrink-0">
                  <button type="button" class="beat-move-up w-6 h-6 rounded hover:bg-slate-100 text-slate-500 text-xs cursor-pointer" data-idx="${idx}" title="Move Up" ${idx === 0 ? 'disabled' : ''}>↑</button>
                  <button type="button" class="beat-move-down w-6 h-6 rounded hover:bg-slate-100 text-slate-500 text-xs cursor-pointer" data-idx="${idx}" title="Move Down" ${idx === beats.length - 1 ? 'disabled' : ''}>↓</button>
                  <button type="button" class="beat-edit-btn w-7 h-7 rounded-lg hover:bg-slate-100 text-slate-600 hover:text-slate-900 flex items-center justify-center transition-colors cursor-pointer" data-id="${b.id}" title="Edit Beat" aria-label="Edit Beat">
                    <span class="material-symbols-outlined text-[16px]">edit</span>
                  </button>
                  <button type="button" class="beat-del-btn w-7 h-7 rounded-lg hover:bg-rose-50 text-rose-600 hover:text-rose-700 flex items-center justify-center transition-colors cursor-pointer" data-id="${b.id}" title="Move to Recycle Bin" aria-label="Delete Beat">
                    <span class="material-symbols-outlined text-[16px]">delete</span>
                  </button>
                </div>
              </div>
              ${b.description ? `<p class="text-xs text-slate-600 leading-relaxed whitespace-pre-wrap pl-7">${b.description}</p>` : ''}
              <div class="flex items-center justify-between gap-2 flex-wrap pl-7 text-[11px]">
                <div class="flex items-center gap-1.5 flex-wrap">
                  ${Array.isArray(b.tags) && b.tags.length > 0 ? b.tags.map(t => `<span class="px-1.5 py-0.5 rounded bg-slate-50 border border-slate-200 text-[10px] text-slate-600">${t}</span>`).join('') : ''}
                </div>
                ${b.sceneId ? `<button type="button" class="beat-jump-scene text-blue-600 hover:text-blue-700 font-semibold cursor-pointer" data-scene-id="${b.sceneId}">Go to Scene #${b.sceneNumber || '?'}</button>` : '<span class="text-slate-400">Unlinked</span>'}
              </div>
            </article>
          `;
        }
        return `
          <article class="bg-white rounded-2xl border border-slate-200/80 p-3.5 shadow-2xs flex flex-col gap-2" data-beat-id="${b.id}">
            <div class="flex items-start justify-between gap-2">
              <div class="flex items-center gap-1.5 flex-wrap">
                <span class="px-1.5 py-0.5 rounded text-[10px] font-bold border ${cCls}">#${idx + 1}</span>
                ${b.act ? `<span class="px-1.5 py-0.5 rounded text-[10px] font-semibold bg-slate-100 text-slate-700">${b.act}</span>` : ''}
              </div>
              <div class="flex items-center gap-1 shrink-0">
                <button type="button" class="beat-move-up w-6 h-6 rounded hover:bg-slate-100 text-slate-500 text-xs cursor-pointer" data-idx="${idx}" title="Move Up" ${idx === 0 ? 'disabled' : ''}>↑</button>
                <button type="button" class="beat-move-down w-6 h-6 rounded hover:bg-slate-100 text-slate-500 text-xs cursor-pointer" data-idx="${idx}" title="Move Down" ${idx === beats.length - 1 ? 'disabled' : ''}>↓</button>
              </div>
            </div>
            <h4 class="font-heading font-bold text-sm text-slate-900 leading-snug">${b.title}</h4>
            ${b.description ? `<p class="text-xs text-slate-600 leading-relaxed whitespace-pre-wrap">${b.description}</p>` : ''}
            ${Array.isArray(b.tags) && b.tags.length > 0 ? `<div class="flex flex-wrap gap-1">${b.tags.map(t => `<span class="px-1.5 py-0.5 rounded bg-slate-50 border border-slate-200 text-[10px] text-slate-600">${t}</span>`).join('')}</div>` : ''}
            <div class="mt-auto pt-2 border-t border-slate-100 flex items-center justify-between gap-2 text-[11px]">
              ${b.sceneId ? `<button type="button" class="beat-jump-scene text-blue-600 hover:text-blue-700 font-semibold cursor-pointer" data-scene-id="${b.sceneId}">Go to Scene #${b.sceneNumber || '?'}</button>` : '<span class="text-slate-400">Unlinked</span>'}
              <div class="flex items-center gap-1">
                <button type="button" class="beat-edit-btn w-7 h-7 rounded-lg hover:bg-slate-100 text-slate-600 hover:text-slate-900 flex items-center justify-center transition-colors cursor-pointer" data-id="${b.id}" title="Edit Beat" aria-label="Edit Beat">
                  <span class="material-symbols-outlined text-[16px]">edit</span>
                </button>
                <button type="button" class="beat-del-btn w-7 h-7 rounded-lg hover:bg-rose-50 text-rose-600 hover:text-rose-700 flex items-center justify-center transition-colors cursor-pointer" data-id="${b.id}" title="Move to Recycle Bin" aria-label="Delete Beat">
                  <span class="material-symbols-outlined text-[16px]">delete</span>
                </button>
              </div>
            </div>
          </article>
        `;
      }).join('')}
    </div>`;

    targetContainer.querySelectorAll('.beat-edit-btn').forEach(btn => {
      btn.onclick = () => {
        const b = beats.find(x => x.id === btn.getAttribute('data-id'));
        if (b) openBeatModal(b);
      };
    });
    targetContainer.querySelectorAll('.beat-del-btn').forEach(btn => {
      btn.onclick = async () => {
        const b = beats.find(x => x.id === btn.getAttribute('data-id'));
        await api.deletePlanningBeat(scriptId, btn.getAttribute('data-id'), b?.updatedAt || null);
        showToast('Moved beat to Recycle Bin');
        await reloadBeats();
        await recycleBinCtl.refreshBadge();
      };
    });
    targetContainer.querySelectorAll('.beat-move-up').forEach(btn => {
      btn.onclick = async () => {
        const i = Number(btn.getAttribute('data-idx'));
        if (i <= 0) return;
        const ids = beats.map(b => b.id);
        [ids[i - 1], ids[i]] = [ids[i], ids[i - 1]];
        await api.reorderPlanningBeats(scriptId, ids);
        await reloadBeats();
      };
    });
    targetContainer.querySelectorAll('.beat-move-down').forEach(btn => {
      btn.onclick = async () => {
        const i = Number(btn.getAttribute('data-idx'));
        if (i >= beats.length - 1) return;
        const ids = beats.map(b => b.id);
        [ids[i], ids[i + 1]] = [ids[i + 1], ids[i]];
        await api.reorderPlanningBeats(scriptId, ids);
        await reloadBeats();
      };
    });
    targetContainer.querySelectorAll('.beat-jump-scene').forEach(btn => {
      btn.onclick = () => {
        const scId = btn.getAttribute('data-scene-id');
        navigate(`/editor/${scriptId}?sceneId=${encodeURIComponent(scId)}`);
      };
    });
  }

  if (cardsViewBtn) {
    cardsViewBtn.onclick = () => {
      if (viewMode === 'cards') return;
      viewMode = 'cards';
      syncViewToggleUI();
      renderBeats();
    };
  }
  if (sheetViewBtn) {
    sheetViewBtn.onclick = () => {
      if (viewMode === 'list') return;
      viewMode = 'list';
      syncViewToggleUI();
      renderBeats();
    };
  }
  syncViewToggleUI();
  if (addBtn) addBtn.onclick = () => openBeatModal(null);

  await reloadBeats();
  await recycleBinCtl.refreshBadge();

  const onSyncChanged = (ev) => {
    const evScriptId = ev?.detail?.scriptId;
    if (!evScriptId || evScriptId === scriptId) {
      refreshSyncIndicator();
      if (ev?.detail?.status?.code === 'synced' && beats.some(b => b.pending_sync)) {
        reloadBeats().catch(() => {});
      }
    }
  };
  window.addEventListener('scriptora:planning-sync-changed', onSyncChanged);
  if (window.scriptoraRouter?.registerCleanup) {
    window.scriptoraRouter.registerCleanup(() => {
      window.removeEventListener('scriptora:planning-sync-changed', onSyncChanged);
    });
  }
}
