import * as api from '../services/api.js';
import { store } from '../state/store.js';
import { showToast } from './toast.js';
import { openModal, closeModal } from '../utils/popupPosition.js';
import {
  diffScreenplays,
  threeWayMergeScreenplays,
  applyConflictResolutions
} from '../utils/screenplayDiff.js';
import {
  computeReviewFingerprint,
  computeHistoryFingerprint,
  markReviewActivitySeen,
  markHistoryActivitySeen
} from '../utils/collabActivityTracker.js';
import { renderRecycleBinIcon, renderRecycleBinHeader } from '../utils/recycleBinInteractions.js';

function esc(v) {
  return String(v ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function fmtDate(iso) {
  if (!iso) return 'Just now';
  try {
    return new Date(iso).toLocaleString(undefined, {
      month: 'short',
      day: 'numeric',
      year: 'numeric',
      hour: 'numeric',
      minute: '2-digit'
    });
  } catch {
    return String(iso);
  }
}

function fmtChangeSummary(cs) {
  if (!cs) return 'No block changes recorded';
  const parts = [];
  if (cs.addedBlocks) parts.push(`+${cs.addedBlocks} added`);
  if (cs.deletedBlocks) parts.push(`-${cs.deletedBlocks} deleted`);
  if (cs.modifiedBlocks) parts.push(`~${cs.modifiedBlocks} modified`);
  if (cs.reorderedBlocks) parts.push(`↕${cs.reorderedBlocks} reordered`);
  if (cs.affectedScenes) parts.push(`${cs.affectedScenes} scene${cs.affectedScenes === 1 ? '' : 's'}`);
  return parts.length > 0 ? parts.join(' · ') : 'No changes';
}

function initialsOf(name) {
  const parts = String(name || 'U').trim().split(/\s+/);
  return ((parts[0]?.[0] || '') + (parts[1]?.[0] || '')).toUpperCase() || 'U';
}

function statusBadge(status) {
  const map = {
    draft: 'bg-slate-100 text-slate-700 border-slate-200',
    pending: 'bg-amber-50 text-amber-800 border-amber-200',
    accepted: 'bg-emerald-50 text-emerald-700 border-emerald-200',
    rejected: 'bg-rose-50 text-rose-700 border-rose-200',
    withdrawn: 'bg-slate-100 text-slate-500 border-slate-200'
  };
  const labelMap = {
    draft: 'Private Draft',
    pending: 'Pending Review',
    accepted: 'Accepted',
    rejected: 'Rejected',
    withdrawn: 'Withdrawn'
  };
  return `<span class="px-2 py-0.5 rounded-full text-[10px] font-semibold border ${map[status] || map.draft}">${labelMap[status] || status}</span>`;
}

function blockTypeClasses(type) {
  const t = String(type || 'action').toLowerCase();
  if (t === 'scene') return 'font-bold uppercase tracking-wide text-slate-900';
  if (t === 'character') return 'font-bold uppercase tracking-wider text-slate-800 pl-10 sm:pl-16';
  if (t === 'dialogue') return 'text-slate-800 pl-6 sm:pl-10 max-w-md';
  if (t === 'parenthetical') return 'italic text-slate-600 pl-8 sm:pl-12';
  if (t === 'transition') return 'font-semibold uppercase text-right text-slate-700';
  return 'text-slate-800';
}

function renderFormattedBlock(type, content) {
  return `<div class="font-mono text-xs leading-relaxed whitespace-pre-wrap ${blockTypeClasses(type)}">${esc(content)}</div>`;
}

function renderSceneComparisonHtml(sceneDiff) {
  if (!sceneDiff) {
    return `<div class="p-6 text-center text-xs text-slate-400">Select a scene on the left to inspect changes.</div>`;
  }
  const blocks = Array.isArray(sceneDiff.blocks) ? sceneDiff.blocks : [];
  if (blocks.length === 0) {
    return `<div class="p-6 text-center text-xs text-slate-400">No blocks in this scene.</div>`;
  }
  return `
    <div class="flex flex-col gap-2">
      ${blocks.map(b => {
        if (b.status === 'added') {
          return `
            <div class="rounded-xl border border-emerald-200 bg-emerald-50/80 px-3 py-2">
              <div class="text-[10px] font-bold uppercase tracking-wider text-emerald-700 mb-1">Added (${esc(b.type)})</div>
              ${renderFormattedBlock(b.type, b.newContent)}
            </div>
          `;
        }
        if (b.status === 'deleted') {
          return `
            <div class="rounded-xl border border-rose-200 bg-rose-50/80 px-3 py-2">
              <div class="text-[10px] font-bold uppercase tracking-wider text-rose-700 mb-1">Deleted (${esc(b.type)})</div>
              <div class="line-through opacity-80">${renderFormattedBlock(b.type, b.oldContent)}</div>
            </div>
          `;
        }
        if (b.status === 'modified') {
          return `
            <div class="rounded-xl border border-amber-200 bg-amber-50/40 p-2.5 flex flex-col gap-2">
              <div class="text-[10px] font-bold uppercase tracking-wider text-amber-800">Modified (${esc(b.newType || b.type)})</div>
              <div class="rounded-lg bg-rose-50/70 border border-rose-200/70 px-2.5 py-1.5">
                <div class="text-[10px] font-semibold text-rose-700 mb-0.5">Previous version</div>
                ${renderFormattedBlock(b.oldType || b.type, b.oldContent)}
              </div>
              <div class="rounded-lg bg-emerald-50/70 border border-emerald-200/70 px-2.5 py-1.5">
                <div class="text-[10px] font-semibold text-emerald-700 mb-0.5">Proposed version</div>
                ${renderFormattedBlock(b.newType || b.type, b.newContent)}
              </div>
            </div>
          `;
        }
        if (b.status === 'reordered') {
          return `
            <div class="rounded-xl border border-blue-200 bg-blue-50/50 px-3 py-2">
              <div class="text-[10px] font-bold uppercase tracking-wider text-blue-700 mb-1">Reordered (Position #${(b.oldIndex ?? 0) + 1} → #${(b.newIndex ?? 0) + 1})</div>
              ${renderFormattedBlock(b.type, b.newContent)}
            </div>
          `;
        }
        return `
          <div class="px-3 py-1 rounded-lg">
            ${renderFormattedBlock(b.type, b.newContent || b.oldContent)}
          </div>
        `;
      }).join('')}
    </div>
  `;
}

let activePopupCleanup = null;

export function closeReviewHistoryPopup() {
  if (typeof activePopupCleanup === 'function') {
    activePopupCleanup();
    activePopupCleanup = null;
  }
  const existing = document.getElementById('cr-popup-overlay');
  if (existing) existing.remove();
}

export async function openReviewPopup({ scriptId, activeScript, navigate, initialTab = null, proposalId = null } = {}) {
  return openReviewHistoryPopup({ mode: 'review', scriptId, activeScript, navigate, initialTab, proposalId });
}

export async function openHistoryPopup({ scriptId, activeScript, navigate, revision = null } = {}) {
  return openReviewHistoryPopup({ mode: 'history', scriptId, activeScript, navigate, revision });
}

export function handleReviewHistoryDeepLink({ scriptId, activeScript, navigate } = {}) {
  if (!scriptId) return false;
  const urlParams = new URLSearchParams(window.location.search || '');
  const deepTab = urlParams.get('tab');
  const deepProposalId = urlParams.get('proposalId');
  const deepRevision = urlParams.get('revision');

  if (deepTab === 'history' || deepRevision) {
    openHistoryPopup({ scriptId, activeScript, navigate, revision: deepRevision ? Number(deepRevision) : null });
    return true;
  }
  if (deepProposalId || ['review', 'reviewed', 'drafts', 'submissions'].includes(deepTab)) {
    openReviewPopup({ scriptId, activeScript, navigate, initialTab: deepTab, proposalId: deepProposalId });
    return true;
  }
  return false;
}

async function openReviewHistoryPopup({ mode, scriptId, activeScript, navigate, initialTab = null, proposalId = null, revision = null }) {
  if (!scriptId) return;
  closeReviewHistoryPopup();

  const isHistory = mode === 'history';
  const overlay = document.createElement('div');
  overlay.id = 'cr-popup-overlay';
  overlay.setAttribute('data-popup-mode', mode);
  overlay.setAttribute('role', 'dialog');
  overlay.setAttribute('aria-modal', 'true');
  overlay.setAttribute('aria-labelledby', 'cr-popup-title');
  overlay.className = 'fixed inset-0 z-[120] bg-slate-900/55 backdrop-blur-xs flex items-center justify-center p-3 sm:p-5';

  overlay.innerHTML = `
    <div id="cr-popup-card" class="bg-white rounded-2xl border border-slate-200/90 shadow-2xl w-full max-w-4xl max-h-[90dvh] flex flex-col overflow-hidden">
      <div class="px-4 sm:px-5 py-3.5 border-b border-slate-100 flex items-center justify-between gap-3 shrink-0">
        <div class="min-w-0">
          <h3 id="cr-popup-title" class="font-heading font-bold text-sm sm:text-base text-slate-900 flex items-center gap-1.5">
            <span class="material-symbols-outlined text-[18px] text-blue-600">${isHistory ? 'history' : 'rate_review'}</span>
            <span>${isHistory ? 'Official History' : 'Review Changes'}</span>
          </h3>
          <p class="text-[11px] text-slate-500 mt-0.5">${isHistory ? 'Official revision timeline' : 'Collaborator proposal review'}</p>
        </div>
        <div class="flex items-center gap-1.5 shrink-0">
          ${isHistory ? `
            <button type="button" id="cr-hist-trash-btn" title="History Recycle Bin" aria-label="History Recycle Bin" class="h-8 px-2.5 rounded-full border border-slate-200 bg-white hover:bg-rose-50/70 text-xs font-semibold text-slate-700 flex items-center gap-1.5 cursor-pointer shrink-0">
              ${renderRecycleBinIcon('w-4 h-4', 'text-red-600')}
              <span id="cr-hist-trash-badge" class="hidden px-1.5 py-0.5 rounded-full bg-rose-100 text-rose-700 text-[10px] font-bold leading-none">0</span>
            </button>
          ` : ''}
          <button type="button" id="cr-popup-close" aria-label="Close popup" class="w-8 h-8 rounded-lg hover:bg-slate-100 text-slate-500 hover:text-slate-800 flex items-center justify-center transition-colors shrink-0 cursor-pointer">
            <span class="material-symbols-outlined text-[18px]">close</span>
          </button>
        </div>
      </div>
      <div id="cr-popup-mount" class="${isHistory ? 'px-4 sm:px-5 pt-2.5 pb-4 sm:pb-5' : 'p-4 sm:p-5'} overflow-y-auto flex-1"></div>
    </div>
  `;

  document.body.appendChild(overlay);

  const onKeyDown = (e) => {
    if (e.key === 'Escape') {
      if (document.getElementById('cr-reject-modal')) return;
      closeReviewHistoryPopup();
    }
  };
  document.addEventListener('keydown', onKeyDown);
  window.addEventListener('popstate', closeReviewHistoryPopup);
  let pollController = null;
  activePopupCleanup = () => {
    document.removeEventListener('keydown', onKeyDown);
    window.removeEventListener('popstate', closeReviewHistoryPopup);
    if (pollController && typeof pollController.stop === 'function') pollController.stop();
  };

  overlay.addEventListener('click', (e) => {
    if (e.target === overlay) closeReviewHistoryPopup();
  });
  overlay.querySelector('#cr-popup-close').onclick = () => closeReviewHistoryPopup();

  const safeNavigate = (path) => {
    closeReviewHistoryPopup();
    if (typeof navigate === 'function') navigate(path);
  };

  return mountCollaboratorsReviewSection({
    containerId: 'cr-popup-mount',
    scriptId,
    activeScript,
    navigate: safeNavigate,
    mode,
    initialTab,
    initialProposalId: proposalId,
    initialRevision: revision,
    embeddedInPopup: true,
    onRegisterPollController: (ctrl) => { pollController = ctrl; }
  });
}

export async function mountCollaboratorsReviewSection({
  containerId,
  scriptId,
  activeScript,
  navigate,
  mode = 'all',
  initialTab = null,
  initialProposalId = null,
  initialRevision = null,
  embeddedInPopup = false,
  onRegisterPollController = null
}) {
  const mount = document.getElementById(containerId);
  if (!mount || !scriptId) return;

  const urlParams = new URLSearchParams(window.location.search || '');
  const deepTab = initialTab ?? urlParams.get('tab');
  const deepProposalId = initialProposalId ?? urlParams.get('proposalId');
  const deepRevision = initialRevision ?? urlParams.get('revision');

  let role = 'Viewer';
  let currentOfficialRevision = 1;
  let proposals = [];
  let revisions = [];
  let activeTab = mode === 'history' ? 'history' : 'pending';
  let activeProposalId = mode === 'history' ? null : (deepProposalId || null);
  let activeRevisionNum = mode === 'review' ? null : (deepRevision ? Number(deepRevision) : null);
  let selectedSceneKey = null;
  let reviewMode = null; // null | { kind: 'proposal', proposal, baseSp, propSp, diff } | { kind: 'history', revA, revB, spA, spB, diff }
  let loadError = null;
  let historyTrashCount = 0;
  let historySelectMode = false;
  let selectedHistoryRevs = new Set();
  let selectedHistoryTrashRevs = new Set();
  let showingHistoryRecycleBin = false;

  if (embeddedInPopup) {
    mount.innerHTML = `
      <section id="collab-review-section" data-mode="${esc(mode)}" class="flex flex-col gap-3.5">
        <div id="cr-tabs" class="flex flex-wrap items-center gap-1.5 ${mode === 'history' ? 'hidden' : ''}"></div>
        <div id="cr-body" class="flex flex-col ${mode === 'history' ? 'gap-2.5' : 'gap-3'}">
          <div class="text-xs text-slate-400 py-6 text-center">Loading ${mode === 'history' ? 'official revision history' : 'proposals and drafts'}...</div>
        </div>
      </section>
    `;
  } else {
    mount.innerHTML = `
      <section id="collab-review-section" data-mode="${esc(mode)}" class="bg-white rounded-2xl border border-slate-200/80 shadow-xs p-4 sm:p-5 flex flex-col gap-4">
        <div class="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 pb-3">
          <div>
            <h3 class="font-heading font-bold text-sm sm:text-base text-slate-900 flex items-center gap-1.5">
              <span class="material-symbols-outlined text-[18px] text-blue-600">rate_review</span>
              <span>Review & Changes</span>
            </h3>
            <p class="text-[11px] text-slate-500">Proposals, drafts and revision history</p>
          </div>
          <div id="cr-tabs" class="flex flex-wrap items-center gap-1.5"></div>
        </div>
        <div id="cr-body" class="flex flex-col ${mode === 'history' ? 'gap-2.5' : 'gap-3'}">
          <div class="text-xs text-slate-400 py-6 text-center">Loading review & revision history...</div>
        </div>
      </section>
    `;
  }

  const tabsEl = mount.querySelector('#cr-tabs');
  const bodyEl = mount.querySelector('#cr-body');

  function acknowledgeVisibleActivity() {
    if (loadError) return;
    const uid = store.state.currentUser?.id || store.state.currentUser?.uid || 'anon';
    if (mode === 'history' || activeTab === 'history') {
      const hFp = computeHistoryFingerprint({ currentOfficialRevision, revisions });
      markHistoryActivitySeen(uid, scriptId, hFp);
    } else if (role === 'Owner' || role === 'Editor') {
      const rFp = computeReviewFingerprint(proposals, role);
      markReviewActivitySeen(uid, scriptId, rFp);
    }
  }

  async function loadAllData() {
    await api.ensureE2EEScreenplayKey(scriptId).catch(() => {});
    loadError = null;
    try {
      const revRes = await api.getOfficialRevisions(scriptId);
      role = revRes?.role || role;
      currentOfficialRevision = revRes?.currentOfficialRevision || 1;
      revisions = Array.isArray(revRes?.revisions) ? revRes.revisions : [];
      historyTrashCount = Number(revRes?.trashCount) || 0;
    } catch (err) {
      loadError = err?.message || 'Unable to reach server for revision history.';
    }

    if (role === 'Owner' || role === 'Editor') {
      try {
        const propRes = await api.getProposals(scriptId);
        role = propRes?.role || role;
        currentOfficialRevision = propRes?.currentOfficialRevision || currentOfficialRevision;
        proposals = Array.isArray(propRes?.proposals) ? propRes.proposals : [];
      } catch (err) {
        if (!loadError) loadError = err?.message || 'Unable to reach server for proposals.';
      }
    } else {
      proposals = [];
    }

    // Determine default tab respecting independent popup mode
    if (mode === 'history') {
      activeTab = 'history';
    } else if (mode === 'review') {
      if (deepTab === 'review' && role === 'Owner') activeTab = 'pending';
      else if (deepTab === 'reviewed' && role === 'Owner') activeTab = 'reviewed';
      else if (deepTab === 'drafts' && role === 'Editor') activeTab = 'drafts';
      else if (deepTab === 'submissions' && role === 'Editor') activeTab = 'submissions';
      else if (!['pending', 'reviewed', 'drafts', 'submissions'].includes(activeTab)) {
        activeTab = role === 'Owner' ? 'pending' : (role === 'Editor' ? 'drafts' : 'restricted');
      }
    } else {
      if (deepTab === 'review' && role === 'Owner') activeTab = 'pending';
      else if (deepTab === 'reviewed' && role === 'Owner') activeTab = 'reviewed';
      else if (deepTab === 'drafts' && role === 'Editor') activeTab = 'drafts';
      else if (deepTab === 'submissions' && role === 'Editor') activeTab = 'submissions';
      else if (deepTab === 'history') activeTab = 'history';
      else if (!['pending', 'reviewed', 'drafts', 'submissions', 'history'].includes(activeTab) || (activeTab !== 'history' && role !== 'Owner' && role !== 'Editor')) {
        activeTab = role === 'Owner' ? 'pending' : (role === 'Editor' ? 'drafts' : 'history');
      }
    }

    if (activeProposalId && !reviewMode) {
      await openProposalWorkspace(activeProposalId);
      acknowledgeVisibleActivity();
      return;
    }
    if (activeRevisionNum && !reviewMode) {
      await openHistoryCompare(activeRevisionNum);
      acknowledgeVisibleActivity();
      return;
    }

    renderTabs();
    renderBody();
    acknowledgeVisibleActivity();
  }

  function renderTabs() {
    if (!tabsEl) return;
    const pendingCount = proposals.filter(p => p.status === 'pending').length;
    let defs = [];
    if (role === 'Owner') {
      defs = [
        { id: 'pending', label: `Pending${pendingCount > 0 ? ` (${pendingCount})` : ''}` },
        { id: 'reviewed', label: 'Reviewed' },
        ...(mode === 'all' ? [{ id: 'history', label: 'Official History' }] : [])
      ];
    } else if (role === 'Editor') {
      defs = [
        { id: 'drafts', label: 'My Drafts' },
        { id: 'submissions', label: 'My Submissions' },
        ...(mode === 'all' ? [{ id: 'history', label: 'Official History' }] : [])
      ];
    } else {
      defs = mode === 'review' ? [] : [{ id: 'history', label: 'Official History' }];
    }

    tabsEl.innerHTML = defs.map(d => `
      <button type="button" data-cr-tab="${d.id}" class="cr-tab-btn px-3 py-1.5 rounded-xl text-xs font-semibold transition-colors cursor-pointer ${activeTab === d.id && !reviewMode ? 'bg-blue-600 text-white' : 'bg-slate-100 text-slate-600 hover:bg-slate-200'}">
        ${esc(d.label)}
      </button>
    `).join('');

    tabsEl.querySelectorAll('.cr-tab-btn').forEach(btn => {
      btn.onclick = () => {
        reviewMode = null;
        activeProposalId = null;
        activeRevisionNum = null;
        selectedSceneKey = null;
        activeTab = btn.getAttribute('data-cr-tab');
        renderTabs();
        renderBody();
      };
    });
  }

  async function openProposalWorkspace(proposalId) {
    bodyEl.innerHTML = `<div class="text-xs text-slate-400 py-6 text-center">Decrypting and comparing proposal...</div>`;
    try {
      const pRes = await api.getProposalDetail(scriptId, proposalId);
      const proposal = pRes?.proposal;
      if (!proposal) throw new Error('Proposal not found.');
      const baseNum = proposal.baseRevision || 1;
      const baseRes = await api.getOfficialRevisionSnapshot(scriptId, baseNum).catch(() => null);
      const baseSp = baseRes?.revision?.payload || { scenes: [] };
      const propSp = proposal.payload || { scenes: [] };
      const diff = diffScreenplays(baseSp, propSp);
      const changedScenes = diff.scenes.filter(s => s.changeType !== 'unchanged');
      selectedSceneKey = changedScenes[0]?.sceneKey || diff.scenes[0]?.sceneKey || null;
      reviewMode = { kind: 'proposal', proposal, baseSp, propSp, diff };
      renderTabs();
      renderProposalWorkspace();
    } catch (err) {
      bodyEl.innerHTML = `<div class="p-4 rounded-xl bg-rose-50 border border-rose-200 text-xs text-rose-700">${esc(err?.message || 'Unable to load proposal.')}</div>`;
    }
  }

  async function openHistoryCompare(revNum, compareWithNum = null) {
    bodyEl.innerHTML = `<div class="text-xs text-slate-400 py-6 text-center">Loading revision comparison...</div>`;
    try {
      const sortedAsc = [...revisions].sort((a, b) => (a.revision || 0) - (b.revision || 0));
      const idx = sortedAsc.findIndex(r => Number(r.revision) === Number(revNum));
      const targetRev = sortedAsc[idx] || sortedAsc[sortedAsc.length - 1];
      if (!targetRev) throw new Error('Revision not found.');
      const prevRevNum = compareWithNum || (idx > 0 ? sortedAsc[idx - 1].revision : null);

      const targetSnap = await api.getOfficialRevisionSnapshot(scriptId, targetRev.revision);
      const spB = targetSnap?.revision?.payload || { scenes: [] };
      let spA = { scenes: [] };
      if (prevRevNum) {
        const baseSnap = await api.getOfficialRevisionSnapshot(scriptId, prevRevNum).catch(() => null);
        spA = baseSnap?.revision?.payload || { scenes: [] };
      }
      const diff = diffScreenplays(spA, spB);
      const changedScenes = diff.scenes.filter(s => s.changeType !== 'unchanged');
      selectedSceneKey = changedScenes[0]?.sceneKey || diff.scenes[0]?.sceneKey || null;
      reviewMode = { kind: 'history', revA: prevRevNum, revB: targetRev.revision, spA, spB, diff };
      renderTabs();
      renderHistoryWorkspace();
    } catch (err) {
      bodyEl.innerHTML = `<div class="p-4 rounded-xl bg-rose-50 border border-rose-200 text-xs text-rose-700">${esc(err?.message || 'Unable to compare revisions.')}</div>`;
    }
  }

  function renderSplitComparison(diff) {
    const scenes = diff?.scenes || [];
    const activeScene = scenes.find(s => s.sceneKey === selectedSceneKey) || scenes[0] || null;
    const changeLabel = {
      added: 'Added scene',
      deleted: 'Deleted scene',
      modified: 'Modified scene',
      reordered: 'Reordered scene',
      unchanged: 'Unchanged'
    };
    const changeBadgeCls = {
      added: 'bg-emerald-50 text-emerald-700 border-emerald-200',
      deleted: 'bg-rose-50 text-rose-700 border-rose-200',
      modified: 'bg-amber-50 text-amber-800 border-amber-200',
      reordered: 'bg-blue-50 text-blue-700 border-blue-200',
      unchanged: 'bg-slate-50 text-slate-500 border-slate-200'
    };

    return `
      <div class="grid grid-cols-1 lg:grid-cols-12 gap-3">
        <div class="lg:col-span-4 border border-slate-200/80 rounded-xl bg-slate-50/50 p-2.5 flex flex-col gap-1.5 max-h-[420px] overflow-y-auto">
          <div class="text-[11px] font-bold uppercase tracking-wider text-slate-500 px-1 pb-1">Changed Scenes (${scenes.filter(s => s.changeType !== 'unchanged').length})</div>
          ${scenes.length === 0 ? `<div class="text-xs text-slate-400 p-3 text-center">No scenes in screenplay.</div>` : scenes.map(sc => {
            const isSel = activeScene && sc.sceneKey === activeScene.sceneKey;
            return `
              <button type="button" data-scene-key="${esc(sc.sceneKey)}" class="cr-scene-btn text-left p-2.5 rounded-xl border transition-all cursor-pointer ${isSel ? 'bg-blue-50 border-blue-400 ring-1 ring-blue-400' : 'bg-white border-slate-200/80 hover:bg-slate-50'}">
                <div class="text-xs font-bold text-slate-900 truncate">${esc(sc.heading)}</div>
                <div class="flex items-center justify-between gap-2 mt-1">
                  <span class="px-1.5 py-0.5 rounded text-[10px] font-semibold border ${changeBadgeCls[sc.changeType] || changeBadgeCls.unchanged}">${changeLabel[sc.changeType] || sc.changeType}</span>
                  <span class="text-[10px] text-slate-500 font-semibold">${sc.changeCount} change${sc.changeCount === 1 ? '' : 's'}</span>
                </div>
              </button>
            `;
          }).join('')}
        </div>
        <div class="lg:col-span-8 border border-slate-200/80 rounded-xl bg-white p-3.5 max-h-[520px] overflow-y-auto">
          <div class="flex items-center justify-between gap-2 border-b border-slate-100 pb-2 mb-3">
            <div class="text-xs font-bold text-slate-900">${esc(activeScene?.heading || 'Screenplay Comparison')}</div>
            <span class="text-[10px] text-slate-500">Screenplay-aware structural diff</span>
          </div>
          ${renderSceneComparisonHtml(activeScene)}
        </div>
      </div>
    `;
  }

  function renderProposalWorkspace() {
    const { proposal, diff } = reviewMode;
    const isOwnerPending = role === 'Owner' && proposal.status === 'pending';
    const isEditorPending = role === 'Editor' && proposal.status === 'pending';

    bodyEl.innerHTML = `
      <div class="flex flex-col gap-3">
        <div class="flex flex-wrap items-center justify-between gap-2 bg-slate-50 border border-slate-200/80 rounded-xl p-3">
          <div class="flex flex-col gap-0.5">
            <div class="flex items-center gap-2 flex-wrap">
              <button type="button" id="cr-back-list" class="px-2 py-1 rounded-lg border border-slate-200 bg-white hover:bg-slate-100 text-xs font-semibold text-slate-700 cursor-pointer">← Back</button>
              <strong class="text-xs sm:text-sm text-slate-900">Proposal by ${esc(proposal.authorName)}</strong>
              ${statusBadge(proposal.status)}
            </div>
            <div class="text-[11px] text-slate-500 mt-1">
              Submitted ${esc(fmtDate(proposal.submittedAt || proposal.updatedAt))} · Based on Revision ${esc(proposal.baseRevision)} · ${esc(fmtChangeSummary(diff.summary))}
            </div>
            ${proposal.summary ? `<div class="text-xs text-slate-700 mt-1">${esc(proposal.summary)}</div>` : ''}
            ${proposal.feedback ? `<div class="mt-1.5 p-2 rounded-lg bg-rose-50 border border-rose-200 text-xs text-rose-800"><strong>Reviewer Feedback:</strong> ${esc(proposal.feedback)}</div>` : ''}
          </div>
          <div class="flex flex-wrap items-center gap-2">
            ${isOwnerPending ? `
              <button type="button" id="cr-btn-reject" class="px-3 py-1.5 rounded-xl border border-rose-200 bg-rose-50 hover:bg-rose-100 text-rose-700 text-xs font-semibold cursor-pointer">Reject Proposal</button>
              <button type="button" id="cr-btn-accept" class="px-3.5 py-1.5 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-xs font-semibold cursor-pointer">Accept Changes</button>
            ` : ''}
            ${isEditorPending ? `
              <button type="button" id="cr-btn-withdraw" class="px-3 py-1.5 rounded-xl border border-slate-200 bg-white hover:bg-slate-100 text-slate-700 text-xs font-semibold cursor-pointer">Withdraw Proposal</button>
            ` : ''}
            ${role === 'Editor' && proposal.status === 'rejected' ? `
              <button type="button" id="cr-btn-revise" class="px-3 py-1.5 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-xs font-semibold cursor-pointer">Create Revised Draft</button>
            ` : ''}
          </div>
        </div>
        <div id="cr-conflict-area"></div>
        ${renderSplitComparison(diff)}
      </div>
    `;

    bodyEl.querySelector('#cr-back-list').onclick = () => {
      reviewMode = null;
      activeProposalId = null;
      renderTabs();
      renderBody();
    };
    bodyEl.querySelectorAll('.cr-scene-btn').forEach(btn => {
      btn.onclick = () => {
        selectedSceneKey = btn.getAttribute('data-scene-key');
        renderProposalWorkspace();
      };
    });

    const acceptBtn = bodyEl.querySelector('#cr-btn-accept');
    if (acceptBtn) {
      acceptBtn.onclick = () => handleAcceptProposal(proposal);
    }
    const rejectBtn = bodyEl.querySelector('#cr-btn-reject');
    if (rejectBtn) {
      rejectBtn.onclick = () => openRejectModal(proposal);
    }
    const withdrawBtn = bodyEl.querySelector('#cr-btn-withdraw');
    if (withdrawBtn) {
      withdrawBtn.onclick = async () => {
        if (!confirm('Withdraw this pending proposal?')) return;
        await api.withdrawProposal(scriptId, proposal.id);
        showToast('Proposal withdrawn');
        reviewMode = null;
        activeProposalId = null;
        await loadAllData();
      };
    }
    const reviseBtn = bodyEl.querySelector('#cr-btn-revise');
    if (reviseBtn) {
      reviseBtn.onclick = async () => {
        const res = await api.createRevisedDraft(scriptId, proposal.id);
        showToast('Created revised draft');
        if (res?.proposal?.id) {
          navigate(`/editor/${scriptId}?draftId=${encodeURIComponent(res.proposal.id)}`);
        } else {
          await loadAllData();
        }
      };
    }
  }

  async function handleAcceptProposal(proposal) {
    try {
      const revList = await api.getOfficialRevisions(scriptId);
      const latestRevNum = revList.currentOfficialRevision || 1;
      const latestSnapRes = await api.getOfficialRevisionSnapshot(scriptId, latestRevNum);
      const ownerSp = latestSnapRes?.revision?.payload || { scenes: [] };
      const mergeRes = threeWayMergeScreenplays(reviewMode.baseSp, ownerSp, reviewMode.propSp);

      if (mergeRes.conflicts.length > 0) {
        renderConflictResolutionPanel(proposal, latestRevNum, mergeRes, ownerSp);
        return;
      }

      const finalDiff = diffScreenplays(ownerSp, mergeRes.mergedScreenplay);
      if (!confirm(`Accept changes and publish Official Revision ${latestRevNum + 1}? (${fmtChangeSummary(finalDiff.summary)})`)) {
        return;
      }

      await api.acceptProposal(scriptId, proposal.id, {
        expectedOfficialRevision: latestRevNum,
        expectedSnapshotVersion: proposal.currentSnapshotVersion || 1,
        payload: mergeRes.mergedScreenplay,
        changeSummary: finalDiff.summary
      });
      showToast(`Proposal accepted — published Revision ${latestRevNum + 1}`);
      reviewMode = null;
      activeProposalId = null;
      await loadAllData();
    } catch (err) {
      if (err?.status === 409 && err?.code === 'STALE_SNAPSHOT_VERSION') {
        showToast('Editor saved newer changes during review. Refreshing comparison...', 'warning');
        return openProposalWorkspace(proposal.id);
      }
      if (err?.status === 409 && err?.code === 'STALE_OFFICIAL_REVISION') {
        showToast('Official screenplay updated during review. Re-running conflict check...', 'warning');
        return handleAcceptProposal(proposal);
      }
      showToast(err?.message || 'Failed to accept proposal', 'error');
    }
  }

  function renderConflictResolutionPanel(proposal, latestRevNum, mergeRes, ownerSp = { scenes: [] }) {
    const area = bodyEl.querySelector('#cr-conflict-area');
    if (!area) return;
    const resolutions = {};

    area.innerHTML = `
      <div id="cr-3way-panel" class="rounded-xl border border-rose-300 bg-rose-50/70 p-4 flex flex-col gap-3">
        <div class="flex items-center justify-between gap-2">
          <div>
            <h4 class="text-xs sm:text-sm font-bold text-rose-900">Three-Way Conflict Resolution Required (${mergeRes.conflicts.length})</h4>
            <p class="text-[11px] text-rose-700">Official Revision ${latestRevNum} modified blocks that overlap with this proposal. Explicitly choose how to resolve each conflict before publishing.</p>
          </div>
        </div>
        ${mergeRes.conflicts.map(c => `
          <div class="rounded-xl border border-rose-200 bg-white p-3 flex flex-col gap-2" data-conflict-id="${esc(c.conflictId)}">
            <div class="text-xs font-bold text-slate-900">${esc(c.sceneHeading)}</div>
            <div class="grid grid-cols-1 sm:grid-cols-3 gap-2 text-xs">
              <div class="p-2 rounded-lg bg-slate-50 border border-slate-200">
                <div class="text-[10px] font-bold text-slate-500 mb-1">Original (Base)</div>
                ${renderFormattedBlock(c.original.type, c.original.content)}
              </div>
              <div class="p-2 rounded-lg bg-blue-50/60 border border-blue-200">
                <div class="text-[10px] font-bold text-blue-700 mb-1">Official Owner (Rev ${latestRevNum})</div>
                ${renderFormattedBlock(c.ownerVersion.type, c.ownerVersion.content)}
              </div>
              <div class="p-2 rounded-lg bg-emerald-50/60 border border-emerald-200">
                <div class="text-[10px] font-bold text-emerald-700 mb-1">Editor Proposal</div>
                ${renderFormattedBlock(c.proposalVersion.type, c.proposalVersion.content)}
              </div>
            </div>
            <div class="flex flex-wrap items-center gap-2 pt-1">
              <label class="inline-flex items-center gap-1 text-xs cursor-pointer"><input type="radio" name="res_${esc(c.conflictId)}" value="owner"> Keep Owner</label>
              <label class="inline-flex items-center gap-1 text-xs cursor-pointer"><input type="radio" name="res_${esc(c.conflictId)}" value="proposal"> Use Proposal</label>
              <label class="inline-flex items-center gap-1 text-xs cursor-pointer"><input type="radio" name="res_${esc(c.conflictId)}" value="both"> Keep Both</label>
            </div>
          </div>
        `).join('')}
        <div class="flex justify-end gap-2">
          <button type="button" id="cr-cancel-conflicts" class="px-3 py-1.5 rounded-xl border border-slate-200 bg-white text-xs font-semibold text-slate-700 cursor-pointer">Cancel</button>
          <button type="button" id="cr-confirm-conflicts" class="px-3.5 py-1.5 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-xs font-semibold cursor-pointer">Confirm & Publish Merged Revision</button>
        </div>
      </div>
    `;

    area.querySelector('#cr-cancel-conflicts').onclick = () => { area.innerHTML = ''; };
    area.querySelector('#cr-confirm-conflicts').onclick = async () => {
      for (const c of mergeRes.conflicts) {
        const checked = area.querySelector(`input[name="res_${c.conflictId}"]:checked`);
        if (!checked) {
          showToast('Please resolve all conflicts before publishing.', 'warning');
          return;
        }
        resolutions[c.conflictId] = checked.value;
      }
      const resolvedSp = applyConflictResolutions(mergeRes, resolutions);
      const finalDiff = diffScreenplays(ownerSp, resolvedSp);
      try {
        await api.acceptProposal(scriptId, proposal.id, {
          expectedOfficialRevision: latestRevNum,
          expectedSnapshotVersion: proposal.currentSnapshotVersion || 1,
          payload: resolvedSp,
          changeSummary: finalDiff.summary || mergeRes.summary
        });
        showToast(`Conflicts resolved — published Revision ${latestRevNum + 1}`);
        reviewMode = null;
        activeProposalId = null;
        await loadAllData();
      } catch (err) {
        if (err?.status === 409 && err?.code === 'STALE_SNAPSHOT_VERSION') {
          showToast('Editor saved newer changes during conflict resolution. Refreshing comparison...', 'warning');
          return openProposalWorkspace(proposal.id);
        }
        if (err?.status === 409 && err?.code === 'STALE_OFFICIAL_REVISION') {
          showToast('Official screenplay updated during conflict resolution. Re-running conflict check...', 'warning');
          return handleAcceptProposal(proposal);
        }
        showToast(err?.message || 'Failed to publish merged revision', 'error');
      }
    };
  }

  function openRejectModal(proposal) {
    const html = `
      <div id="cr-reject-modal" class="fixed inset-0 z-[130] bg-slate-900/50 backdrop-blur-xs flex items-center justify-center p-4">
        <form id="cr-reject-form" class="bg-white rounded-2xl border border-slate-200 shadow-xl w-full max-w-md p-5 flex flex-col gap-3">
          <div class="flex items-center justify-between border-b border-slate-100 pb-2">
            <h4 class="font-heading font-bold text-sm text-slate-900">Reject Proposal</h4>
            <button type="button" id="cr-reject-close" class="w-7 h-7 rounded-lg hover:bg-slate-100 text-slate-500 cursor-pointer">✕</button>
          </div>
          <p class="text-xs text-slate-600">Optionally provide feedback for ${esc(proposal.authorName)}. The submitted snapshot will remain preserved in Reviewed history.</p>
          <textarea id="cr-reject-feedback" rows="3" maxlength="2000" class="w-full px-3 py-2 rounded-xl border border-slate-200 text-xs" placeholder="Optional feedback for the Editor..."></textarea>
          <div class="flex justify-end gap-2 pt-1">
            <button type="button" id="cr-reject-cancel" class="px-3 py-1.5 rounded-xl border border-slate-200 text-xs font-semibold text-slate-700 cursor-pointer">Cancel</button>
            <button type="submit" class="px-3.5 py-1.5 rounded-xl bg-rose-600 hover:bg-rose-700 text-white text-xs font-semibold cursor-pointer">Reject</button>
          </div>
        </form>
      </div>
    `;
    const wrap = document.createElement('div');
    wrap.innerHTML = html;
    const overlay = wrap.firstElementChild;
    openModal(overlay);
    const close = () => { closeModal(overlay); overlay.remove(); };
    overlay.querySelector('#cr-reject-close').onclick = close;
    overlay.querySelector('#cr-reject-cancel').onclick = close;
    overlay.querySelector('#cr-reject-form').onsubmit = async (e) => {
      e.preventDefault();
      const fb = overlay.querySelector('#cr-reject-feedback').value.trim();
      await api.rejectProposal(scriptId, proposal.id, fb);
      close();
      showToast('Proposal rejected');
      reviewMode = null;
      activeProposalId = null;
      await loadAllData();
    };
  }

  function renderHistoryWorkspace() {
    const { revA, revB, spB, diff } = reviewMode;
    const sortedDesc = [...revisions].sort((a, b) => (b.revision || 0) - (a.revision || 0));
    const canRestore = Number(revB) < currentOfficialRevision && (role === 'Owner' || role === 'Editor');
    bodyEl.innerHTML = `
      <div class="flex flex-col gap-3">
        <div class="flex flex-wrap items-center justify-between gap-2 bg-slate-50 border border-slate-200/80 rounded-xl p-3">
          <div class="flex items-center gap-2 flex-wrap">
            <button type="button" id="cr-back-history" class="px-2 py-1 rounded-lg border border-slate-200 bg-white hover:bg-slate-100 text-xs font-semibold text-slate-700 cursor-pointer">← Back</button>
            <strong class="text-xs sm:text-sm text-slate-900">Revision ${esc(revB)} ${revA ? `vs Revision ${esc(revA)}` : '(Initial)'}</strong>
          </div>
          <div class="flex flex-wrap items-center gap-2">
            ${sortedDesc.length > 1 ? `
              <div class="flex items-center gap-1.5 text-xs">
                <span class="text-slate-500">Compare:</span>
                <select id="cr-hist-sel-a" class="px-2 py-1 rounded-lg border border-slate-200 bg-white text-xs">
                  ${sortedDesc.map(r => `<option value="${r.revision}" ${Number(r.revision) === Number(revA) ? 'selected' : ''}>Rev ${r.revision}</option>`).join('')}
                </select>
                <span>→</span>
                <select id="cr-hist-sel-b" class="px-2 py-1 rounded-lg border border-slate-200 bg-white text-xs">
                  ${sortedDesc.map(r => `<option value="${r.revision}" ${Number(r.revision) === Number(revB) ? 'selected' : ''}>Rev ${r.revision}</option>`).join('')}
                </select>
              </div>
            ` : ''}
            ${canRestore && role === 'Owner' ? `
              <button type="button" id="cr-hist-restore-this" class="px-3 py-1.5 rounded-xl bg-amber-500 hover:bg-amber-600 text-white text-xs font-semibold cursor-pointer">Restore this Revision</button>
            ` : ''}
            ${canRestore && role === 'Editor' ? `
              <button type="button" id="cr-hist-propose-this" class="px-3 py-1.5 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-xs font-semibold cursor-pointer">Propose this Revision</button>
            ` : ''}
          </div>
        </div>
        ${renderSplitComparison(diff)}
      </div>
    `;
    bodyEl.querySelector('#cr-back-history').onclick = () => {
      reviewMode = null;
      activeRevisionNum = null;
      renderTabs();
      renderBody();
    };
    bodyEl.querySelectorAll('.cr-scene-btn').forEach(btn => {
      btn.onclick = () => {
        selectedSceneKey = btn.getAttribute('data-scene-key');
        renderHistoryWorkspace();
      };
    });
    const selA = bodyEl.querySelector('#cr-hist-sel-a');
    const selB = bodyEl.querySelector('#cr-hist-sel-b');
    if (selA && selB) {
      const onChange = () => openHistoryCompare(Number(selB.value), Number(selA.value));
      selA.onchange = onChange;
      selB.onchange = onChange;
    }
    const restoreThisBtn = bodyEl.querySelector('#cr-hist-restore-this');
    if (restoreThisBtn) {
      restoreThisBtn.onclick = async () => {
        if (!confirm(`Restore Revision ${revB} by publishing a new Official Revision? All existing revisions will be preserved.`)) return;
        restoreThisBtn.disabled = true;
        try {
          await api.restoreOfficialRevision(scriptId, revB);
          showToast(`Restored Revision ${revB} as a new Official Revision`);
          reviewMode = null;
          activeRevisionNum = null;
          await loadAllData();
        } catch (err) {
          showToast(err?.message || 'Failed to restore revision', 'error');
          restoreThisBtn.disabled = false;
        }
      };
    }
    const proposeThisBtn = bodyEl.querySelector('#cr-hist-propose-this');
    if (proposeThisBtn) {
      proposeThisBtn.onclick = async () => {
        if (!Array.isArray(spB?.scenes)) {
          showToast('Unable to decrypt this historical revision without an authorised E2EE key.', 'error');
          return;
        }
        proposeThisBtn.disabled = true;
        try {
          await api.saveAutoPendingProposal(scriptId, {
            payload: { scenes: spB.scenes, title: spB.title || activeScript?.title || 'Screenplay' },
            summary: `Propose restore to Revision ${revB}`
          });
          showToast(`Proposed restore to Revision ${revB} — awaiting Owner Review`);
          reviewMode = null;
          activeRevisionNum = null;
          await loadAllData();
        } catch (err) {
          showToast(err?.message || 'Failed to propose revision restore', 'error');
          proposeThisBtn.disabled = false;
        }
      };
    }
  }

  function renderProposalCard(p, showReviewBtn = true) {
    return `
      <article class="rounded-xl border border-slate-200/80 bg-white p-3.5 flex flex-col gap-2 shadow-2xs" data-proposal-id="${esc(p.id)}">
        <div class="flex items-start justify-between gap-2">
          <div class="flex items-center gap-2.5 min-w-0">
            <div class="w-8 h-8 rounded-full bg-blue-50 text-blue-700 border border-blue-200 flex items-center justify-center text-xs font-bold shrink-0">${esc(initialsOf(p.authorName))}</div>
            <div class="min-w-0">
              <div class="flex items-center gap-2 flex-wrap">
                <span class="text-xs font-bold text-slate-900">${esc(p.authorName)}</span>
                ${statusBadge(p.status)}
              </div>
              <div class="text-[11px] text-slate-500">${esc(fmtDate(p.submittedAt || p.updatedAt))} · ${esc(activeScript?.title || 'Screenplay')}</div>
            </div>
          </div>
          ${showReviewBtn ? `
            <button type="button" data-open-prop="${esc(p.id)}" class="cr-open-prop px-3 py-1.5 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-xs font-semibold shrink-0 cursor-pointer">
              ${role === 'Owner' && p.status === 'pending' ? 'Review Proposal' : 'View Snapshot'}
            </button>
          ` : ''}
        </div>
        ${p.summary ? `<p class="text-xs text-slate-700">${esc(p.summary)}</p>` : ''}
        <div class="text-[11px] text-slate-500 font-medium">${esc(fmtChangeSummary(p.changeSummary))}</div>
        ${p.feedback ? `<div class="p-2 rounded-lg bg-rose-50 border border-rose-200 text-[11px] text-rose-800"><strong>Feedback:</strong> ${esc(p.feedback)}</div>` : ''}
        ${p.resultingRevision ? `<div class="text-[11px] text-emerald-700 font-semibold">Published as Official Revision ${esc(p.resultingRevision)}</div>` : ''}
      </article>
    `;
  }

  function renderBody() {
    if (!bodyEl) return;
    const errBanner = loadError
      ? `<div class="p-2.5 rounded-xl bg-amber-50 border border-amber-200 text-[11px] text-amber-800 flex items-center justify-between gap-2"><span>Unable to reach server (${esc(loadError)}) — showing last synced data.</span></div>`
      : '';

    if (activeTab === 'restricted' || (mode === 'review' && role !== 'Owner' && role !== 'Editor')) {
      bodyEl.innerHTML = `<div class="p-6 text-center text-xs text-slate-500 bg-slate-50 rounded-xl border border-slate-200/70">Proposal review and working drafts are available only to the Screenplay Owner and assigned Editors. Use <strong>History</strong> to inspect official revisions.</div>`;
      return;
    } else if (activeTab === 'pending') {
      const list = proposals.filter(p => p.status === 'pending');
      if (list.length === 0) {
        bodyEl.innerHTML = `<div class="p-6 text-center text-xs text-slate-500 bg-slate-50 rounded-xl border border-slate-200/70">No pending proposals waiting for review.</div>`;
        return;
      }
      bodyEl.innerHTML = `<div class="flex flex-col gap-2.5">${list.map(p => renderProposalCard(p, true)).join('')}</div>`;
    } else if (activeTab === 'reviewed') {
      const list = proposals.filter(p => p.status === 'accepted' || p.status === 'rejected');
      if (list.length === 0) {
        bodyEl.innerHTML = `<div class="p-6 text-center text-xs text-slate-500 bg-slate-50 rounded-xl border border-slate-200/70">No reviewed proposals yet.</div>`;
        return;
      }
      bodyEl.innerHTML = `<div class="flex flex-col gap-2.5">${list.map(p => renderProposalCard(p, true)).join('')}</div>`;
    } else if (activeTab === 'drafts') {
      const list = proposals.filter(p => p.status === 'draft');
      if (list.length === 0) {
        bodyEl.innerHTML = `
          <div class="p-6 text-center text-xs text-slate-500 bg-slate-50 rounded-xl border border-slate-200/70 flex flex-col items-center gap-2">
            <div>No private working drafts yet. Edits you make in the Screenplay Editor are saved here privately until submitted.</div>
            <button type="button" id="cr-start-draft" class="px-3.5 py-1.5 rounded-xl bg-blue-600 text-white text-xs font-semibold cursor-pointer">Open Screenplay Editor</button>
          </div>
        `;
        const startBtn = bodyEl.querySelector('#cr-start-draft');
        if (startBtn) startBtn.onclick = () => navigate(`/editor/${scriptId}`);
        return;
      }
      bodyEl.innerHTML = `<div class="flex flex-col gap-2.5">${list.map(d => `
        <article class="rounded-xl border border-slate-200/80 bg-white p-3.5 flex flex-wrap items-center justify-between gap-2" data-draft-id="${esc(d.id)}">
          <div>
            <div class="flex items-center gap-2">
              <span class="text-xs font-bold text-slate-900">${esc(d.summary || 'Working Draft')}</span>
              ${statusBadge('draft')}
            </div>
            <div class="text-[11px] text-slate-500 mt-0.5">Last modified ${esc(fmtDate(d.updatedAt))} · Based on Revision ${esc(d.baseRevision)}</div>
          </div>
          <div class="flex items-center gap-2">
            <button type="button" data-edit-draft="${esc(d.id)}" class="cr-edit-draft px-3 py-1.5 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-xs font-semibold text-slate-700 cursor-pointer">Continue Editing</button>
            <button type="button" data-submit-draft="${esc(d.id)}" class="cr-submit-draft px-3 py-1.5 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-xs font-semibold cursor-pointer">Submit for Review</button>
          </div>
        </article>
      `).join('')}</div>`;

      bodyEl.querySelectorAll('.cr-edit-draft').forEach(btn => {
        btn.onclick = () => navigate(`/editor/${scriptId}?draftId=${encodeURIComponent(btn.getAttribute('data-edit-draft'))}`);
      });
      bodyEl.querySelectorAll('.cr-submit-draft').forEach(btn => {
        btn.onclick = async () => {
          const id = btn.getAttribute('data-submit-draft');
          btn.disabled = true;
          try {
            await api.submitProposal(scriptId, id, {});
            showToast('Proposal submitted for Owner review');
            activeTab = 'submissions';
            await loadAllData();
          } catch (err) {
            showToast(err?.message || 'Failed to submit proposal', 'error');
            btn.disabled = false;
          }
        };
      });
    } else if (activeTab === 'submissions') {
      const list = proposals.filter(p => p.status !== 'draft');
      if (list.length === 0) {
        bodyEl.innerHTML = `<div class="p-6 text-center text-xs text-slate-500 bg-slate-50 rounded-xl border border-slate-200/70">No submitted proposals yet.</div>`;
        return;
      }
      bodyEl.innerHTML = `<div class="flex flex-col gap-2.5">${list.map(p => renderProposalCard(p, true)).join('')}</div>`;
    } else {
      // Official History (with Long-Press Multi-Select & Personal Recycle Bin)
      const headerTrashBtn = document.getElementById('cr-hist-trash-btn');
      const headerTrashBadge = document.getElementById('cr-hist-trash-badge');
      if (headerTrashBadge) {
        headerTrashBadge.textContent = String(historyTrashCount);
        headerTrashBadge.classList.toggle('hidden', !(historyTrashCount > 0));
      }
      if (headerTrashBtn) {
        headerTrashBtn.classList.toggle('hidden', showingHistoryRecycleBin);
        headerTrashBtn.onclick = () => { showingHistoryRecycleBin = true; renderBody(); };
      }

      if (showingHistoryRecycleBin) {
        bodyEl.innerHTML = `<div class="text-xs text-slate-400 py-6 text-center">Loading personal History Recycle Bin...</div>`;
        api.getTrashedRevisions(scriptId).then(res => {
          const items = Array.isArray(res?.items) ? res.items : [];

          function renderHistoryTrashView() {
            const hasSelection = selectedHistoryTrashRevs.size > 0;
            const allSelected = items.length > 0 && items.every(it => selectedHistoryTrashRevs.has(Number(it.revision)));
            const selectBarHtml = hasSelection ? `
              <div id="cr-hist-rb-select-bar" class="flex flex-wrap items-center justify-between gap-2 bg-slate-50/90 border border-slate-200/80 rounded-xl px-3 py-2 text-xs min-w-0">
                <span class="font-bold text-slate-700 shrink-0">${selectedHistoryTrashRevs.size} selected</span>
                <div class="flex flex-wrap items-center gap-1.5">
                  <button type="button" id="cr-hist-rb-select-all" class="h-8 px-2.5 rounded-lg bg-white border border-slate-200 text-slate-700 font-semibold hover:bg-slate-100 cursor-pointer whitespace-nowrap">${allSelected ? 'Deselect All' : 'Select All'}</button>
                  <button type="button" id="cr-hist-rb-bulk-restore" class="h-8 px-2.5 rounded-lg bg-blue-600 hover:bg-blue-700 text-white font-semibold inline-flex items-center gap-1 cursor-pointer whitespace-nowrap">
                    <span class="material-symbols-outlined text-[14px]">restore</span>
                    <span>Restore</span>
                  </button>
                  <button type="button" id="cr-hist-rb-bulk-delete" class="h-8 px-2.5 rounded-lg bg-rose-600 hover:bg-rose-700 text-white font-semibold inline-flex items-center gap-1 cursor-pointer whitespace-nowrap">
                    <span class="material-symbols-outlined text-[14px]">delete_forever</span>
                    <span>Delete</span>
                  </button>
                </div>
              </div>
            ` : '';

            bodyEl.innerHTML = `
              <div id="cr-hist-recycle-bin" class="flex flex-col gap-3 min-w-0">
                ${renderRecycleBinHeader({
                  title: 'Recycle Bin',
                  backButtonId: 'cr-hist-rb-back',
                  backLabel: 'Back to History',
                  countText: `${items.length} deleted revision(s)`
                })}
                ${selectBarHtml}
                ${items.length === 0 ? `
                  <div class="p-6 text-center text-xs text-slate-500 bg-slate-50 rounded-xl border border-slate-200/70">Your personal History Recycle Bin is empty.</div>
                ` : `<div class="flex flex-col gap-2">${items.map(it => {
                  const revNum = Number(it.revision);
                  const isSel = selectedHistoryTrashRevs.has(revNum);
                  return `
                  <article class="cr-hist-rb-card select-none rounded-xl border p-3 flex flex-col gap-2.5 transition-colors cursor-pointer min-w-0 ${isSel ? 'border-blue-500 bg-blue-50/40 ring-2 ring-blue-500/20' : 'border-slate-200/80 bg-white hover:bg-slate-50/60'}" data-rb-rev="${esc(it.revision)}">
                    <div class="flex items-start gap-2.5 min-w-0">
                      ${isSel ? `<div class="w-6 h-6 rounded-full bg-blue-600 text-white flex items-center justify-center shrink-0 mt-0.5"><span class="material-symbols-outlined text-[14px]">check</span></div>` : ''}
                      <div class="flex-1 min-w-0">
                        <div class="flex items-center gap-1.5 flex-wrap min-w-0">
                          <span class="px-2 py-0.5 rounded-lg bg-slate-100 text-slate-700 text-xs font-bold shrink-0">Revision ${esc(it.revision)}</span>
                          <span class="text-xs font-semibold text-slate-800" style="overflow-wrap:anywhere;">${esc(it.scriptTitle || 'Screenplay')}</span>
                          <span class="text-[11px] text-slate-500" style="overflow-wrap:anywhere;">by ${esc(it.authorName || 'Owner')}</span>
                        </div>
                        <div class="text-[11px] text-slate-500 mt-1 leading-relaxed" style="overflow-wrap:anywhere;">Created ${esc(fmtDate(it.revisionCreatedAt))} · Moved to Recycle Bin ${esc(fmtDate(it.deletedAt))}</div>
                      </div>
                    </div>
                    <div class="flex items-center gap-2 flex-wrap">
                      <button type="button" data-rb-restore="${esc(it.revision)}" class="cr-rb-restore flex-1 sm:flex-initial px-3 py-1.5 rounded-lg border border-blue-200 bg-blue-50 hover:bg-blue-100 text-xs font-semibold text-blue-700 inline-flex items-center justify-center gap-1 cursor-pointer">
                        <span class="material-symbols-outlined text-[14px]">restore</span>
                        <span>Restore</span>
                      </button>
                      <button type="button" data-rb-delete="${esc(it.revision)}" class="cr-rb-delete flex-1 sm:flex-initial px-3 py-1.5 rounded-lg border border-rose-200 bg-rose-50 hover:bg-rose-100 text-xs font-semibold text-rose-700 inline-flex items-center justify-center gap-1 cursor-pointer">
                        <span class="material-symbols-outlined text-[14px]">delete_forever</span>
                        <span>Delete</span>
                      </button>
                    </div>
                  </article>
                `; }).join('')}</div>`}
              </div>
            `;

            bodyEl.querySelector('#cr-hist-rb-back').onclick = () => {
              showingHistoryRecycleBin = false;
              selectedHistoryTrashRevs.clear();
              renderBody();
            };

            const rbSelectAllBtn = bodyEl.querySelector('#cr-hist-rb-select-all');
            if (rbSelectAllBtn) {
              rbSelectAllBtn.onclick = () => {
                if (allSelected) {
                  selectedHistoryTrashRevs.clear();
                } else {
                  items.forEach(it => selectedHistoryTrashRevs.add(Number(it.revision)));
                }
                renderHistoryTrashView();
              };
            }

            const rbBulkRestoreBtn = bodyEl.querySelector('#cr-hist-rb-bulk-restore');
            if (rbBulkRestoreBtn) {
              rbBulkRestoreBtn.onclick = async () => {
                const revs = [...selectedHistoryTrashRevs];
                if (revs.length === 0) return;
                try {
                  await api.restoreTrashedRevisions(scriptId, revs);
                  selectedHistoryTrashRevs.clear();
                  showToast(`Restored ${revs.length} revision(s) to your History`);
                  await loadAllData();
                } catch (err) {
                  showToast(err?.message || 'Failed to restore revisions', 'error');
                }
              };
            }

            const rbBulkDeleteBtn = bodyEl.querySelector('#cr-hist-rb-bulk-delete');
            if (rbBulkDeleteBtn) {
              rbBulkDeleteBtn.onclick = async () => {
                const revs = [...selectedHistoryTrashRevs];
                if (revs.length === 0) return;
                if (!confirm(`Permanently remove ${revs.length} revision(s) from your personal Recycle Bin? Collaborators will still see them.`)) return;
                try {
                  await api.permanentlyDeleteTrashedRevisions(scriptId, revs);
                  selectedHistoryTrashRevs.clear();
                  showToast(`Removed ${revs.length} revision(s) from your Recycle Bin`);
                  renderBody();
                } catch (err) {
                  showToast(err?.message || 'Failed to delete revisions', 'error');
                }
              };
            }

            bodyEl.querySelectorAll('.cr-hist-rb-card').forEach(card => {
              const rev = Number(card.getAttribute('data-rb-rev'));
              let lpTimer = null;
              let lpFired = false;
              let startX = 0;
              let startY = 0;
              const cancelLP = () => { if (lpTimer) { clearTimeout(lpTimer); lpTimer = null; } };
              card.addEventListener('pointerdown', (e) => {
                if (e.target.closest('button')) return;
                lpFired = false;
                startX = e.clientX;
                startY = e.clientY;
                lpTimer = setTimeout(() => {
                  lpFired = true;
                  if (selectedHistoryTrashRevs.has(rev)) selectedHistoryTrashRevs.delete(rev);
                  else selectedHistoryTrashRevs.add(rev);
                  renderHistoryTrashView();
                }, 420);
              });
              card.addEventListener('pointermove', (e) => {
                if (lpTimer && Math.hypot(e.clientX - startX, e.clientY - startY) > 10) cancelLP();
              });
              card.addEventListener('pointerup', cancelLP);
              card.addEventListener('pointercancel', cancelLP);
              card.addEventListener('pointerleave', cancelLP);
              card.addEventListener('click', (e) => {
                if (e.target.closest('button')) return;
                if (lpFired) { lpFired = false; return; }
                if (selectedHistoryTrashRevs.size > 0) {
                  if (selectedHistoryTrashRevs.has(rev)) selectedHistoryTrashRevs.delete(rev);
                  else selectedHistoryTrashRevs.add(rev);
                  renderHistoryTrashView();
                }
              });
            });

            bodyEl.querySelectorAll('.cr-rb-restore').forEach(btn => {
              btn.onclick = async () => {
                const rev = Number(btn.getAttribute('data-rb-restore'));
                try {
                  await api.restoreTrashedRevisions(scriptId, [rev]);
                  selectedHistoryTrashRevs.delete(rev);
                  showToast(`Restored Revision ${rev} to your History`);
                  await loadAllData();
                } catch (err) {
                  showToast(err?.message || 'Failed to restore revision', 'error');
                }
              };
            });
            bodyEl.querySelectorAll('.cr-rb-delete').forEach(btn => {
              btn.onclick = async () => {
                const rev = Number(btn.getAttribute('data-rb-delete'));
                if (!confirm(`Permanently remove Revision ${rev} from your personal Recycle Bin? Collaborators will still see it.`)) return;
                try {
                  await api.permanentlyDeleteTrashedRevisions(scriptId, [rev]);
                  selectedHistoryTrashRevs.delete(rev);
                  showToast(`Removed Revision ${rev} from your Recycle Bin`);
                  renderBody();
                } catch (err) {
                  showToast(err?.message || 'Failed to delete revision', 'error');
                }
              };
            });
          }

          renderHistoryTrashView();
        }).catch(err => {
          bodyEl.innerHTML = `<div class="p-4 rounded-xl bg-rose-50 border border-rose-200 text-xs text-rose-700">${esc(err?.message || 'Unable to load Recycle Bin')}</div>`;
        });
        return;
      }

      if (selectedHistoryRevs.size === 0) {
        historySelectMode = false;
      }
      const allHistorySelected = revisions.length > 0 && revisions.every(r => selectedHistoryRevs.has(Number(r.revision)));
      const topBarHtml = (historySelectMode && selectedHistoryRevs.size > 0) ? `
        <div id="cr-hist-select-bar" class="flex flex-wrap items-center justify-between gap-2 bg-slate-50/90 border border-slate-200/80 rounded-xl px-3 py-2 text-xs min-w-0">
          <span class="font-bold text-slate-700 shrink-0">${selectedHistoryRevs.size} selected</span>
          <div class="flex flex-wrap items-center gap-1.5">
            <button type="button" id="cr-hist-select-all" class="h-8 px-2.5 rounded-lg bg-white border border-slate-200 text-slate-700 font-semibold hover:bg-slate-100 cursor-pointer whitespace-nowrap">${allHistorySelected ? 'Deselect All' : 'Select All'}</button>
            <button type="button" id="cr-hist-move-trash" class="h-8 px-2.5 rounded-lg bg-rose-600 hover:bg-rose-700 text-white font-semibold inline-flex items-center gap-1 cursor-pointer whitespace-nowrap" ${selectedHistoryRevs.size === 0 ? 'disabled' : ''}>
              <span class="material-symbols-outlined text-[14px]">delete</span>
              <span>Delete</span>
            </button>
          </div>
        </div>
      ` : `
        <div class="min-w-0">
          <span class="text-[11px] text-slate-500 leading-snug block" style="overflow-wrap:anywhere;">Tap a revision to inspect · Long-press to select</span>
        </div>
      `;

      if (revisions.length === 0) {
        bodyEl.innerHTML = `${errBanner}${topBarHtml}<div class="p-6 text-center text-xs text-slate-500 bg-slate-50 rounded-xl border border-slate-200/70">No official revisions visible in your History.</div>`;
      } else {
        bodyEl.innerHTML = `${errBanner}${topBarHtml}<div class="flex flex-col gap-2">${revisions.map(r => {
          const isSelected = selectedHistoryRevs.has(Number(r.revision));
          const attribution = r.source === 'Accepted Collaborator Proposal'
            ? `Proposed by ${esc(r.authorName || 'Editor')} · Approved by ${esc(r.approvedByName || 'Owner')}`
            : (r.source === 'Historical Restore'
              ? `Restored by ${esc(r.authorName || 'Owner')}${r.restoredFromRevision ? ` (from Revision ${esc(r.restoredFromRevision)})` : ''}`
              : `Changed by ${esc(r.authorName || 'Owner')}`);
          return `
          <article tabindex="0" class="cr-hist-card select-none rounded-xl border p-3 flex flex-wrap items-center justify-between gap-2 transition-colors cursor-pointer ${isSelected ? 'border-blue-500 bg-blue-50/70 ring-1 ring-blue-400' : 'border-slate-200/80 bg-white hover:bg-slate-50/60'}" data-revision="${esc(r.revision)}">
            <div>
              <div class="flex items-center gap-2 flex-wrap">
                <span class="px-2 py-0.5 rounded-lg bg-blue-50 text-blue-700 border border-blue-200 text-xs font-bold">Revision ${esc(r.revision)}</span>
                <span class="text-xs font-semibold text-slate-800">${attribution}</span>
                <span class="text-[11px] text-slate-500">· ${esc(fmtDate(r.createdAt))}</span>
              </div>
              <div class="text-[11px] text-slate-500 mt-1">
                Source: <strong>${esc(r.source || 'Owner Edit')}</strong>${r.acceptedSnapshotVersion ? ` (Proposal v${esc(r.acceptedSnapshotVersion)})` : ''}
                ${r.changeSummary ? ` · ${esc(fmtChangeSummary(r.changeSummary))}` : ''}
              </div>
            </div>
            <div class="flex items-center gap-2">
              <button type="button" data-view-rev="${esc(r.revision)}" class="cr-view-rev px-3 py-1.5 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-xs font-semibold text-slate-700 cursor-pointer">View Changes</button>
              ${role === 'Owner' && Number(r.revision) < currentOfficialRevision ? `
                <button type="button" data-restore-rev="${esc(r.revision)}" class="cr-restore-rev px-2.5 py-1.5 rounded-xl border border-amber-200 bg-amber-50 hover:bg-amber-100 text-xs font-semibold text-amber-800 cursor-pointer">Restore</button>
              ` : ''}
            </div>
          </article>
        `; }).join('')}</div>`;
      }

      const selectAllHistBtn = bodyEl.querySelector('#cr-hist-select-all');
      if (selectAllHistBtn) {
        selectAllHistBtn.onclick = () => {
          if (allHistorySelected) {
            selectedHistoryRevs.clear();
            historySelectMode = false;
          } else {
            revisions.forEach(r => selectedHistoryRevs.add(Number(r.revision)));
          }
          renderBody();
        };
      }
      const moveTrashBtn = bodyEl.querySelector('#cr-hist-move-trash');
      if (moveTrashBtn) {
        moveTrashBtn.onclick = async () => {
          const revsToMove = [...selectedHistoryRevs];
          if (revsToMove.length === 0) return;
          try {
            await api.trashRevisions(scriptId, revsToMove);
            historySelectMode = false;
            selectedHistoryRevs.clear();
            showToast(`Moved ${revsToMove.length} revision(s) to your personal Recycle Bin`);
            await loadAllData();
          } catch (err) {
            showToast(err?.message || 'Failed to move revisions to Recycle Bin', 'error');
          }
        };
      }

      bodyEl.querySelectorAll('.cr-hist-card').forEach(card => {
        const rev = Number(card.getAttribute('data-revision'));
        let lpTimer = null;
        let lpFired = false;
        let startX = 0;
        let startY = 0;
        const cancelLP = () => { if (lpTimer) { clearTimeout(lpTimer); lpTimer = null; } };
        card.addEventListener('pointerdown', (e) => {
          if (e.target.closest('button')) return;
          lpFired = false;
          startX = e.clientX;
          startY = e.clientY;
          lpTimer = setTimeout(() => {
            lpFired = true;
            historySelectMode = true;
            selectedHistoryRevs.add(rev);
            renderBody();
          }, 480);
        });
        card.addEventListener('pointermove', (e) => {
          if (lpTimer && (Math.abs(e.clientX - startX) > 8 || Math.abs(e.clientY - startY) > 8)) cancelLP();
        });
        card.addEventListener('pointerup', cancelLP);
        card.addEventListener('pointercancel', cancelLP);
        card.addEventListener('pointerleave', cancelLP);
        card.addEventListener('click', (e) => {
          if (e.target.closest('button')) return;
          if (lpFired) { lpFired = false; return; }
          if (historySelectMode) {
            if (selectedHistoryRevs.has(rev)) selectedHistoryRevs.delete(rev);
            else selectedHistoryRevs.add(rev);
            renderBody();
          } else {
            openHistoryCompare(rev);
          }
        });
        card.addEventListener('keydown', (e) => {
          if (e.key === ' ' || (e.shiftKey && e.key === 'Enter')) {
            e.preventDefault();
            historySelectMode = true;
            if (selectedHistoryRevs.has(rev)) selectedHistoryRevs.delete(rev);
            else selectedHistoryRevs.add(rev);
            renderBody();
          }
        });
      });

      bodyEl.querySelectorAll('.cr-view-rev').forEach(btn => {
        btn.onclick = () => openHistoryCompare(Number(btn.getAttribute('data-view-rev')));
      });
      bodyEl.querySelectorAll('.cr-restore-rev').forEach(btn => {
        btn.onclick = async () => {
          const rev = Number(btn.getAttribute('data-restore-rev'));
          if (!confirm(`Restore Revision ${rev} by publishing a new Official Revision? Existing revision history will be preserved.`)) return;
          await api.restoreOfficialRevision(scriptId, rev);
          showToast(`Restored Revision ${rev} as new Official Revision`);
          await loadAllData();
        };
      });
    }

    bodyEl.querySelectorAll('.cr-open-prop').forEach(btn => {
      btn.onclick = () => openProposalWorkspace(btn.getAttribute('data-open-prop'));
    });
  }

  await loadAllData();

  // Cross-device incremental live refresh (2.5s when visible, paused when hidden, refreshes on focus/online)
  let pollInFlight = false;
  let stopped = false;
  async function pollForUpdates() {
    if (stopped || pollInFlight || (typeof document !== 'undefined' && document.hidden)) return;
    if (!document.body.contains(mount)) {
      stopPolling();
      return;
    }
    pollInFlight = true;
    try {
      const revRes = await api.getOfficialRevisions(scriptId).catch(() => null);
      const nextRevNum = revRes?.currentOfficialRevision || currentOfficialRevision;
      const revChanged = Array.isArray(revRes?.revisions) && (revRes.revisions.length !== revisions.length || nextRevNum !== currentOfficialRevision);

      let propChanged = false;
      let updatedOpenSnap = false;
      if (role === 'Owner' || role === 'Editor') {
        const propRes = await api.getProposals(scriptId).catch(() => null);
        if (Array.isArray(propRes?.proposals)) {
          const prevKey = proposals.map(p => `${p.id}:${p.status}:${p.currentSnapshotVersion || 1}:${p.updatedAt}`).join('|');
          const nextKey = propRes.proposals.map(p => `${p.id}:${p.status}:${p.currentSnapshotVersion || 1}:${p.updatedAt}`).join('|');
          if (prevKey !== nextKey) {
            propChanged = true;
            if (reviewMode?.kind === 'proposal' && reviewMode.proposal?.id) {
              const match = propRes.proposals.find(p => p.id === reviewMode.proposal.id);
              if (match && (match.currentSnapshotVersion || 1) !== (reviewMode.proposal.currentSnapshotVersion || 1)) {
                updatedOpenSnap = true;
              }
            }
            proposals = propRes.proposals;
          }
        }
      }

      if (revChanged) {
        currentOfficialRevision = nextRevNum;
        revisions = revRes.revisions;
      }

      if (updatedOpenSnap && reviewMode?.proposal?.id && !document.getElementById('cr-3way-panel')) {
        await openProposalWorkspace(reviewMode.proposal.id);
        acknowledgeVisibleActivity();
        showToast(`Updated to latest changes (v${reviewMode?.proposal?.currentSnapshotVersion || 1})`);
      } else if (!reviewMode && !historySelectMode && !showingHistoryRecycleBin && (revChanged || propChanged)) {
        renderTabs();
        renderBody();
        acknowledgeVisibleActivity();
      }
    } catch (_) {
    } finally {
      pollInFlight = false;
    }
  }

  const onVisibleOrOnline = () => { pollForUpdates(); };
  const pollTimer = setInterval(pollForUpdates, 2500);
  if (typeof document !== 'undefined') document.addEventListener('visibilitychange', onVisibleOrOnline);
  if (typeof window !== 'undefined') {
    window.addEventListener('focus', onVisibleOrOnline);
    window.addEventListener('online', onVisibleOrOnline);
  }
  function stopPolling() {
    stopped = true;
    clearInterval(pollTimer);
    if (typeof document !== 'undefined') document.removeEventListener('visibilitychange', onVisibleOrOnline);
    if (typeof window !== 'undefined') {
      window.removeEventListener('focus', onVisibleOrOnline);
      window.removeEventListener('online', onVisibleOrOnline);
    }
  }
  if (typeof onRegisterPollController === 'function') {
    onRegisterPollController({ stop: stopPolling });
  }
}
