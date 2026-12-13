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

const COLOR_BADGE = {
  blue: 'bg-blue-50 text-blue-700 border-blue-200',
  emerald: 'bg-emerald-50 text-emerald-700 border-emerald-200',
  amber: 'bg-amber-50 text-amber-800 border-amber-200',
  rose: 'bg-rose-50 text-rose-700 border-rose-200',
  slate: 'bg-slate-100 text-slate-700 border-slate-200'
};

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
            <button type="button" id="btn-planning-view-mode" class="px-2.5 py-1.5 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-slate-700 text-xs font-semibold cursor-pointer">Cards View</button>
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
            <span id="planning-sync-pill" class="px-2 py-0.5 rounded-full text-[10px] font-semibold bg-slate-100 text-slate-600 border border-slate-200">Loading...</span>
            <button type="button" id="btn-sync-planning-now" class="hidden px-2 py-0.5 rounded-lg border border-blue-200 bg-blue-50 text-blue-700 text-[10px] font-semibold hover:bg-blue-100 cursor-pointer">Sync Now</button>
          </div>
          <a href="/editor/${scriptId}" class="text-blue-600 hover:text-blue-700 font-semibold no-underline">Open Editor →</a>
        </div>

        <div id="planning-conflict-banner" class="hidden bg-rose-50 border border-rose-200 rounded-2xl p-3 text-xs text-rose-900 flex flex-wrap items-center justify-between gap-2">
          <div><strong>Sync conflict needs attention:</strong> One or more offline edits conflict with newer cloud changes.</div>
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
  const viewBtn = document.getElementById('btn-planning-view-mode');
  const addBtn = document.getElementById('btn-add-beat');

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
  const syncNowBtn = document.getElementById('btn-sync-planning-now');
  const conflictBanner = document.getElementById('planning-conflict-banner');
  const openConflictBtn = document.getElementById('btn-open-conflict-modal');

  async function refreshSyncIndicator() {
    const st = await api.getPlanningSyncStatus(scriptId);
    if (syncPill) {
      syncPill.textContent = st.label;
      if (st.code === 'conflict' || st.code === 'failed') {
        syncPill.className = 'px-2 py-0.5 rounded-full text-[10px] font-semibold bg-rose-50 text-rose-700 border border-rose-200';
      } else if (st.code === 'pending' || st.code === 'syncing' || st.code === 'offline') {
        syncPill.className = 'px-2 py-0.5 rounded-full text-[10px] font-semibold bg-amber-50 text-amber-800 border border-amber-200';
      } else {
        syncPill.className = 'px-2 py-0.5 rounded-full text-[10px] font-semibold bg-emerald-50 text-emerald-700 border border-emerald-200';
      }
    }
    if (syncNowBtn) {
      syncNowBtn.classList.toggle('hidden', st.code !== 'pending' && st.code !== 'failed');
    }
    if (conflictBanner) {
      conflictBanner.classList.toggle('hidden', st.code !== 'conflict');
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

  if (syncNowBtn) {
    syncNowBtn.onclick = async () => {
      await api.syncPlanningQueueNow(scriptId);
      await reloadBeats();
    };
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
          <div class="grid grid-cols-2 gap-2">
            <label class="text-xs font-semibold text-slate-700">Act / Sequence (Optional)
              <input id="beat-input-act" maxlength="80" value="${existing?.act || ''}" class="mt-1 w-full px-3 py-2 rounded-xl border border-slate-200 text-xs" placeholder="e.g. Sequence B">
            </label>
            <label class="text-xs font-semibold text-slate-700">Color Label
              <select id="beat-input-color" class="mt-1 w-full px-3 py-2 rounded-xl border border-slate-200 text-xs bg-white">
                ${['blue', 'emerald', 'amber', 'rose', 'slate'].map(c => `<option value="${c}" ${(existing?.color || 'blue') === c ? 'selected' : ''}>${c}</option>`).join('')}
              </select>
            </label>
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
    const close = () => {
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
        act: overlay.querySelector('#beat-input-act').value.trim(),
        color: overlay.querySelector('#beat-input-color').value,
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
        const cCls = COLOR_BADGE[b.color] || COLOR_BADGE.blue;
        if (isSheet) {
          return `
            <article class="p-3.5 sm:px-4 flex flex-col gap-2 hover:bg-slate-50/60 transition-colors" data-beat-id="${b.id}">
              <div class="flex items-start justify-between gap-2">
                <div class="flex items-center gap-2 flex-wrap min-w-0">
                  <span class="px-1.5 py-0.5 rounded text-[10px] font-bold border ${cCls} shrink-0">#${idx + 1}</span>
                  <h4 class="font-heading font-bold text-sm text-slate-900 leading-snug">${b.title}</h4>
                  ${b.act ? `<span class="px-1.5 py-0.5 rounded text-[10px] font-semibold bg-slate-100 text-slate-700">${b.act}</span>` : ''}
                  ${b.pending_sync ? `<span class="px-1.5 py-0.5 rounded text-[10px] font-semibold bg-amber-50 text-amber-700 border border-amber-200">Offline Sync Pending</span>` : ''}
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
                ${b.pending_sync ? `<span class="px-1.5 py-0.5 rounded text-[10px] font-semibold bg-amber-50 text-amber-700 border border-amber-200">Offline Sync Pending</span>` : ''}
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

  if (viewBtn) {
    viewBtn.onclick = () => {
      viewMode = viewMode === 'cards' ? 'list' : 'cards';
      viewBtn.textContent = viewMode === 'cards' ? 'Cards View' : 'Beat Sheet View';
      renderBeats();
    };
  }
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
