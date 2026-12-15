import { renderHeader } from '../components/header.js';
import { renderBottomNav } from '../components/bottomNav.js';
import { store } from '../state/store.js';
import * as api from '../services/api.js';
import { isLocalMode } from '../services/dataMode.js';
import * as localRepo from '../services/localRepository.js';
import { showToast } from '../components/toast.js';
import { positionPopup, openModal, closeModal } from '../utils/popupPosition.js';
import { renderPdfImportModalHtml, attachPdfImportModalEvents } from '../components/pdfImportModal.js';
import { renderWorkspaceRecycleBinModalHtml, attachWorkspaceRecycleBinEvents } from '../components/workspaceRecycleBinModal.js';
import { renderRecycleBinIcon } from '../utils/recycleBinInteractions.js';
import { attachElasticScroll, attachSwipeToAction, triggerCompletionParticles } from '../utils/microinteractions.js';
function esc(val) {
  return String(val ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function getDraftSceneSnippet(draft) {
  if (!draft) return '';
  try {
    const sp = isLocalMode()
      ? localRepo.getCachedScreenplay(draft.id)
      : (() => {
          const saved = localStorage.getItem(api.getUserStorageKey(`screenplay_${draft.id}`));
          return saved ? JSON.parse(saved) : null;
        })();
    if (sp) {
      if (sp && Array.isArray(sp.scenes) && sp.scenes.length > 0) {
        const sceneMatch = String(draft.currentScene || '').trim().match(/^Scene\s*(\d+)$/i);
        const sceneNum = sceneMatch ? (parseInt(sceneMatch[1], 10) || 1) : 1;
        const targetScene = sp.scenes.find(s => s.number === sceneNum) || sp.scenes[0];
        if (targetScene && Array.isArray(targetScene.blocks)) {
          const contentBlock = targetScene.blocks.find(b => {
            if (b.type === 'scene') return false;
            return Boolean((b.content && b.content.trim()) || (b.dia1 && b.dia1.trim()) || (b.char1 && b.char1.trim()));
          });
          const text = (contentBlock?.content || contentBlock?.dia1 || contentBlock?.char1 || '').trim();
          if (text) {
            return `"${text.slice(0, 110)}..."`;
          }
        }
      }
    }
  } catch {}

  if (draft.logline) {
    return `"${draft.logline.slice(0, 110)}..."`;
  }
  return "Empty script — start writing your story.";
}

export function renderWorkspaceScreen() {
  // Purge any rogue dropdowns or floating overlays from the editor
  document.querySelectorAll('#editor-autocomplete-dropdown, .scriptora-popup, [data-scriptora-popup]').forEach(el => {
    try { el.remove(); } catch (_) {}
  });

  const scripts = store.state.scripts || [];
  const hasScripts = scripts.length > 0;
  // Device-scoped spotlight: reflect this device's selected screenplay independently
  const selectedId = store.state.selectedScriptId;
  const currentDraft = hasScripts ? (scripts.find(s => s && s.id === selectedId) || scripts[0] || null) : null;
  const sceneMatch = String(currentDraft?.currentScene || '').trim().match(/^Scene\s*(\d+)$/i);
  const sceneNum = sceneMatch ? (parseInt(sceneMatch[1], 10) || 1) : 1;
  const sceneLabel = `Scene ${sceneNum}`;

  return `
    ${renderHeader('Workspace', 'Your writing space.')}

    <main id="main-content" tabindex="-1" class="flex-1 flex flex-col relative w-full pt-16 pb-20 bg-surface focus:outline-none">
      <div class="scriptora-container pt-3 pb-8 fade-in">
        <div class="scriptora-grid">
        
        <!-- Header Title & Telemetry -->
        <div class="span-full flex items-center justify-between gap-2 py-1">
          <div class="flex flex-col min-w-0">
            <h1 class="page-heading font-heading font-bold text-2xl sm:text-3xl text-slate-900 tracking-tight truncate">Workspace</h1>
            <p class="text-xs text-slate-500 mt-0.5 truncate">Your writing space.</p>
          </div>
          <div class="flex items-center gap-1.5 shrink-0">
            <button type="button" id="btn-workspace-recycle-bin" class="anim-trash-btn inline-flex items-center gap-1.5 bg-white hover:bg-slate-50 border border-slate-200 text-slate-700 text-xs px-2.5 py-1.5 rounded-xl font-semibold shadow-2xs transition-colors cursor-pointer" title="Recycle Bin">
              ${renderRecycleBinIcon('w-4 h-4', 'text-red-600')}
              <span class="hidden sm:inline">Recycle Bin</span>
              <span id="workspace-rb-badge" class="hidden px-1.5 py-0.2 rounded-full bg-rose-100 text-rose-700 text-[10px] font-bold">0</span>
            </button>
            <div class="inline-flex items-center gap-1.5 bg-blue-50 text-blue-600 text-xs px-2.5 py-1.5 rounded-full font-medium">
              <span class="w-1.5 h-1.5 rounded-full bg-blue-600 animate-pulse"></span>
              <span>Sync active</span>
            </div>
          </div>
        </div>

        <div class="${hasScripts ? 'span-main' : 'span-full'} flex flex-col gap-4">
        <!-- Current Draft Spotlight Card (Only rendered when a valid current draft is available) -->
        ${currentDraft ? `
          <div class="w-full bg-white rounded-2xl p-4 border border-slate-100 shadow-sm">
            <div class="flex items-center justify-between">
              <span class="bg-blue-100/70 text-blue-700 text-[10px] uppercase font-bold tracking-wider px-2 py-0.5 rounded">CURRENT DRAFT</span>
              <span class="text-[11px] text-slate-500 flex items-center gap-1 font-medium">
                <span class="material-symbols-outlined text-[13px]">schedule</span>
                ${currentDraft.updated || 'Recently'}
              </span>
            </div>
            <h2 class="font-semibold text-base text-slate-900 mt-2 font-heading tracking-tight">${esc(currentDraft.title)}</h2>
            <p class="text-xs text-slate-500 mt-0.5">${esc(currentDraft.draft)} · ${esc(sceneLabel)} · ${currentDraft.pages || 1} pages</p>
            
            <div class="rounded-xl p-3 mt-3 bg-slate-50 border border-slate-100">
              <div class="flex items-center justify-between text-xs font-bold text-blue-600 uppercase tracking-wider">
                <span>${esc(sceneLabel.toUpperCase())}</span>
                <span class="material-symbols-outlined text-[15px] text-slate-400">movie</span>
              </div>
              <p class="font-mono italic text-[11px] text-slate-600 mt-1 line-clamp-2 leading-relaxed">
                ${esc(getDraftSceneSnippet(currentDraft))}
              </p>
            </div>

            <button type="button" id="btn-continue-writing" data-script-id="${currentDraft.id}" data-scene="${sceneNum}" class="w-full bg-blue-600 hover:bg-blue-700 active:scale-[0.99] text-white font-medium text-xs py-2.5 px-4 rounded-xl flex items-center justify-center gap-1.5 mt-3 shadow-xs transition-all">
              <span>Continue Writing</span>
              <span class="material-symbols-outlined text-[16px]">arrow_forward</span>
            </button>
          </div>
        ` : ''}

        <!-- New / Import Screenplay Action Cards -->
        ${!hasScripts ? `
          <!-- State A: Zero screenplays -->
          <div class="grid grid-cols-1 sm:grid-cols-2 gap-3 scriptora-empty-enter" id="workspace-empty-state">
            <button type="button" id="btn-new-screenplay-card" aria-label="Create New Screenplay" class="w-full group bg-white hover:bg-blue-50/40 active:scale-[0.99] rounded-2xl border-2 border-dashed border-blue-200/90 hover:border-blue-400 p-6 sm:py-8 sm:px-5 flex flex-col items-center justify-center text-center transition-all shadow-xs focus:outline-none focus:ring-2 focus:ring-blue-500/20 cursor-pointer">
              <div class="w-12 h-12 rounded-full bg-blue-50 text-blue-600 flex items-center justify-center mb-2.5 group-hover:scale-105 group-hover:bg-blue-100 transition-all shadow-xs">
                <span class="material-symbols-outlined text-[26px] font-bold">add</span>
              </div>
              <h3 class="font-heading font-bold text-base text-slate-900 tracking-tight">New Screenplay</h3>
              <p class="text-xs text-slate-500 font-medium mt-1">Start your next story.</p>
            </button>
            <button type="button" id="btn-import-pdf-card" aria-label="Import Script PDF" class="w-full group bg-white hover:bg-blue-50/40 active:scale-[0.99] rounded-2xl border-2 border-dashed border-blue-200/90 hover:border-blue-400 p-6 sm:py-8 sm:px-5 flex flex-col items-center justify-center text-center transition-all shadow-xs focus:outline-none focus:ring-2 focus:ring-blue-500/20 cursor-pointer">
              <div class="w-12 h-12 rounded-full bg-blue-50 text-blue-600 flex items-center justify-center mb-2.5 group-hover:scale-105 group-hover:bg-blue-100 transition-all shadow-xs">
                <span class="material-symbols-outlined text-[24px] font-bold">upload_file</span>
              </div>
              <h3 class="font-heading font-bold text-base text-slate-900 tracking-tight">Import Script (PDF)</h3>
              <p class="text-xs text-slate-500 font-medium mt-1">Parse PDF into editable scenes.</p>
            </button>
          </div>
          <div class="bg-slate-50 border border-slate-200/80 rounded-2xl p-4 flex flex-col gap-2" aria-label="Getting Started Guide">
            <div class="text-xs font-bold uppercase tracking-wider text-slate-500 font-heading">Writer Workflow</div>
            <div class="grid grid-cols-1 sm:grid-cols-3 gap-2.5 text-xs text-slate-600">
              <div class="bg-white rounded-xl border border-slate-200/70 p-2.5">
                <strong class="text-slate-900 block">1. Write or Import</strong>
                <span>Author in A4 Fountain format or import PDF/FDX drafts offline or online.</span>
              </div>
              <div class="bg-white rounded-xl border border-slate-200/70 p-2.5">
                <strong class="text-slate-900 block">2. Deterministic Diagnostics</strong>
                <span>Jump straight to lint issues, apply safe fixes, and inspect real telemetry.</span>
              </div>
              <div class="bg-white rounded-xl border border-slate-200/70 p-2.5">
                <strong class="text-slate-900 block">3. Plan &amp; Export</strong>
                <span>Organize Beat Sheets &amp; Index Cards and export Unicode PDF/CSV breakdowns.</span>
              </div>
            </div>
          </div>
        ` : `
          <!-- State B: Screenplays exist (Sleek compact horizontal cards) -->
          <div class="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
            <button type="button" id="btn-new-screenplay-card" aria-label="Create New Screenplay" class="w-full group bg-white hover:bg-blue-50/40 active:scale-[0.99] rounded-2xl border-2 border-dashed border-blue-200/90 hover:border-blue-400 px-4 py-3 sm:px-4 sm:py-3.5 flex items-center gap-3 transition-all shadow-xs focus:outline-none focus:ring-2 focus:ring-blue-500/20 cursor-pointer">
              <div class="w-10 h-10 rounded-xl bg-blue-50 text-blue-600 flex items-center justify-center shrink-0 group-hover:scale-105 group-hover:bg-blue-100 transition-all shadow-xs">
                <span class="material-symbols-outlined text-[22px] font-bold">add</span>
              </div>
              <div class="flex flex-col text-left min-w-0 flex-1">
                <h3 class="font-heading font-bold text-sm text-slate-900 tracking-tight leading-tight">New Screenplay</h3>
                <p class="text-[11px] text-slate-500 font-medium mt-0.5 leading-snug">Start your next story.</p>
              </div>
            </button>
            <button type="button" id="btn-import-pdf-card" aria-label="Import Script PDF" class="w-full group bg-white hover:bg-blue-50/40 active:scale-[0.99] rounded-2xl border-2 border-dashed border-blue-200/90 hover:border-blue-400 px-4 py-3 sm:px-4 sm:py-3.5 flex items-center gap-3 transition-all shadow-xs focus:outline-none focus:ring-2 focus:ring-blue-500/20 cursor-pointer">
              <div class="w-10 h-10 rounded-xl bg-blue-50 text-blue-600 flex items-center justify-center shrink-0 group-hover:scale-105 group-hover:bg-blue-100 transition-all shadow-xs">
                <span class="material-symbols-outlined text-[21px] font-bold">upload_file</span>
              </div>
              <div class="flex flex-col text-left min-w-0 flex-1">
                <h3 class="font-heading font-bold text-sm text-slate-900 tracking-tight leading-tight">Import Script (PDF)</h3>
                <p class="text-[11px] text-slate-500 font-medium mt-0.5 leading-snug">Convert PDF into editable script.</p>
              </div>
            </button>
          </div>
        `}

        </div>

        <!-- All Screenplays (Shown when screenplays exist) -->
        ${hasScripts ? `
        <div class="span-aside flex flex-col">
          <div class="flex items-center justify-between mb-2.5">
            <div class="flex items-center gap-2">
              <h3 class="text-sm font-bold text-slate-900 tracking-tight font-heading">Screenplays</h3>
              <span class="bg-slate-100 text-slate-600 text-[10px] px-2 py-0.5 rounded-full font-medium" id="total-scripts-badge">${scripts.length} total</span>
            </div>
            <button type="button" id="sort-scripts-btn" class="text-xs text-slate-500 hover:text-slate-800 flex items-center gap-0.5 font-medium">
              <span>Recent</span>
              <span class="material-symbols-outlined text-[15px]">expand_more</span>
            </button>
          </div>

          <!-- Search Bar -->
          <div class="relative mb-3">
            <span class="material-symbols-outlined text-[17px] text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none">search</span>
            <input type="text" id="screenplay-search" placeholder="Search screenplays..." class="w-full pl-9 pr-3 py-2 text-xs rounded-xl border border-slate-200 bg-white placeholder-slate-400 text-slate-900 focus:outline-none focus:border-blue-500 focus:ring-1 focus:ring-blue-500 shadow-xs">
          </div>

          <!-- Scripts Library Container -->
          <div class="bg-white rounded-xl border border-slate-100 shadow-sm divide-y divide-slate-100 overflow-hidden max-h-[60vh] overflow-y-auto no-scrollbar" id="screenplays-library-list">
            ${scripts.map(script => `
              <div data-script-id="${esc(script.id)}" class="scriptora-swipe-wrapper">
                <div class="scriptora-swipe-actions">
                  <button type="button" data-swipe-open class="px-3.5 bg-blue-600 text-white text-[11px] font-semibold flex items-center justify-center cursor-pointer" aria-label="Open ${esc(script.title)}">Open</button>
                  <button type="button" data-swipe-delete class="px-3.5 bg-red-600 text-white text-[11px] font-semibold flex items-center justify-center cursor-pointer" aria-label="Move ${esc(script.title)} to Recycle Bin">Delete</button>
                </div>
                <div data-script-id="${esc(script.id)}" class="script-item-row scriptora-swipe-foreground px-3.5 py-3 flex items-center justify-between hover:bg-slate-50 transition-colors cursor-pointer group">
                  <div class="flex items-center gap-3 min-w-0 pr-2 flex-1">
                    <div class="w-8 h-8 rounded-lg bg-slate-100 text-slate-600 flex items-center justify-center shrink-0 group-hover:bg-blue-50 group-hover:text-blue-600 transition-colors">
                      <span class="material-symbols-outlined text-[16px]">movie</span>
                    </div>
                    <div class="flex flex-col min-w-0">
                      <span class="text-xs font-semibold text-slate-900 truncate">${esc(script.title)}</span>
                      <span class="text-[11px] text-slate-500 truncate mt-0.5">${esc(script.draft)} · ${script.pages} pages · Edited ${esc(script.updated)}</span>
                    </div>
                  </div>

                  <div class="relative">
                    <button type="button" class="script-more-btn w-7 h-7 rounded-full flex items-center justify-center text-slate-400 hover:text-slate-600 hover:bg-slate-100 transition-colors" data-script-id="${esc(script.id)}" aria-label="More actions for ${esc(script.title)}">
                      <span class="material-symbols-outlined text-[18px]">more_vert</span>
                    </button>
                  </div>
                </div>
              </div>
            `).join('')}
          </div>

          <!-- Footer Actions -->
          <div class="flex items-center justify-between mt-3 px-1">
            <span class="text-[11px] text-slate-400">Showing all active scripts</span>
            <button type="button" id="btn-export-library" class="text-[11px] text-blue-600 hover:text-blue-700 font-medium inline-flex items-center gap-1 active:scale-95 transition-transform">
              <span class="material-symbols-outlined text-[14px]">download</span>
              <span>Export Library</span>
            </button>
          </div>
        </div>
        ` : ''}

        </div>
      </div>
    </main>

    <!-- New Script Modal -->
    <div id="new-script-modal" class="scriptora-modal-overlay fixed inset-0 z-50 bg-black/50 backdrop-blur-sm hidden flex">
      <div class="scriptora-modal-card w-full sm:max-w-md bg-white rounded-2xl p-5 shadow-xl flex flex-col gap-4">
        <div class="flex items-center justify-between border-b border-slate-100 pb-3">
          <div class="flex items-center gap-2">
            <div class="w-8 h-8 rounded-lg bg-blue-50 text-blue-600 flex items-center justify-center">
              <span class="material-symbols-outlined text-[20px]">movie_edit</span>
            </div>
            <h3 class="font-bold text-base text-slate-900">Create New Screenplay</h3>
          </div>
          <button type="button" id="close-new-script-modal" aria-label="Close modal" class="anim-close-btn w-8 h-8 rounded-full flex items-center justify-center text-slate-400 hover:bg-slate-100">
            <span class="material-symbols-outlined text-[18px]">close</span>
          </button>
        </div>

        <form id="form-new-script" class="flex flex-col gap-3">
          <div class="flex flex-col gap-1">
            <label class="text-xs font-semibold text-slate-700">Screenplay Title</label>
            <input type="text" id="new-script-title" placeholder="e.g. Echoes of Tomorrow" required class="w-full px-3 py-2 text-xs border border-slate-200 rounded-xl focus:outline-none focus:border-blue-600">
          </div>
          <div class="grid grid-cols-2 gap-2">
            <div class="flex flex-col gap-1">
              <label class="text-xs font-semibold text-slate-700">Format</label>
              <select id="new-script-format" class="w-full px-2.5 py-2 text-xs border border-slate-200 rounded-xl bg-white focus:outline-none focus:border-blue-600">
                <option value="Feature">Feature Film</option>
                <option value="Short">Short Film</option>
                <option value="Pilot">Television Pilot</option>
              </select>
            </div>
            <div class="flex flex-col gap-1">
              <label class="text-xs font-semibold text-slate-700">Genre</label>
              <select id="new-script-genre" class="w-full px-2.5 py-2 text-xs border border-slate-200 rounded-xl bg-white focus:outline-none focus:border-blue-600">
                <option value="Drama">Drama</option>
                <option value="Sci-Fi">Sci-Fi</option>
                <option value="Thriller">Thriller</option>
                <option value="Comedy">Comedy</option>
                <option value="Action">Action</option>
              </select>
            </div>
          </div>
          <div class="flex items-center gap-2 mt-2">
            <button type="button" id="cancel-new-script-btn" class="flex-1 py-2.5 rounded-xl bg-slate-100 text-slate-700 text-xs font-semibold hover:bg-slate-200">Cancel</button>
            <button type="submit" class="flex-1 py-2.5 rounded-xl bg-blue-600 text-white text-xs font-semibold hover:bg-blue-700 shadow-xs">Create & Write</button>
          </div>
        </form>
      </div>
    </div>

    <!-- Script Options Menu Popover -->
    <div id="script-menu-popover" class="fixed z-50 bg-white rounded-xl shadow-lg border border-slate-100 py-1.5 w-44 hidden">
      <button class="w-full text-left px-3 py-2 text-xs text-slate-700 hover:bg-slate-50 flex items-center gap-2" id="menu-opt-open">
        <span class="material-symbols-outlined text-[16px] text-blue-600">edit_document</span>
        <span>Open in Editor</span>
      </button>
      <button class="w-full text-left px-3 py-2 text-xs text-slate-700 hover:bg-slate-50 flex items-center gap-2" id="menu-opt-rename">
        <span class="material-symbols-outlined text-[16px] text-slate-500">drive_file_rename_outline</span>
        <span>Rename</span>
      </button>
      <button class="w-full text-left px-3 py-2 text-xs text-slate-700 hover:bg-slate-50 flex items-center gap-2" id="menu-opt-duplicate">
        <span class="material-symbols-outlined text-[16px] text-slate-500">content_copy</span>
        <span>Duplicate</span>
      </button>
      <button class="w-full text-left px-3 py-2 text-xs text-slate-700 hover:bg-slate-50 flex items-center gap-2" id="menu-opt-archive">
        <span class="material-symbols-outlined text-[16px] text-slate-500">archive</span>
        <span>Archive</span>
      </button>
      <div class="h-px bg-slate-100 my-1"></div>
      <button class="w-full text-left px-3 py-2 text-xs text-red-600 hover:bg-red-50 flex items-center gap-2" id="menu-opt-delete">
        <span class="material-symbols-outlined text-[16px] text-red-500">delete</span>
        <span>Delete Script</span>
      </button>
    </div>

    ${renderPdfImportModalHtml()}
    ${renderWorkspaceRecycleBinModalHtml()}

    ${renderBottomNav('workspace')}
  `;
}

export function attachWorkspaceEvents(navigate) {
  // Ensure no rogue editor popups or autocompletes persist on the workspace screen
  document.querySelectorAll('#editor-autocomplete-dropdown, .scriptora-popup').forEach(el => {
    try { el.remove(); } catch (_) {}
  });

  let targetScriptId = null;

  // Continue writing button
  const continueBtn = document.getElementById('btn-continue-writing');
  if (continueBtn) {
    continueBtn.onclick = async () => {
      const scriptId = continueBtn.getAttribute('data-script-id');
      const scene = continueBtn.getAttribute('data-scene') || '1';
      await store.selectScript(scriptId);
      navigate(`/editor/${scriptId}?scene=${scene}`);
    };
  }

  // Row clicks to open editor + Swipe-to-Action + Elastic list scroll
  const libraryListEl = document.getElementById('screenplays-library-list');
  if (libraryListEl) attachElasticScroll(libraryListEl);

  document.querySelectorAll('.scriptora-swipe-wrapper').forEach(wrapper => {
    const sid = wrapper.getAttribute('data-script-id');
    attachSwipeToAction(wrapper, {
      onOpen: async () => {
        await store.selectScript(sid);
        navigate(`/editor/${sid}`);
      },
      onDelete: async () => {
        if (confirm("Move this screenplay to Recycle Bin? You can restore it or delete it forever inside Recycle Bin.")) {
          await api.deleteScript(sid);
          await store.refreshScripts();
          showToast('Screenplay moved to Recycle Bin');
          navigate('/workspace', true);
        }
      }
    });
  });

  document.querySelectorAll('.script-item-row').forEach(row => {
    row.onclick = async (e) => {
      if (e.target.closest('.script-more-btn')) return;
      const wrapper = row.closest('.scriptora-swipe-wrapper');
      if (wrapper && wrapper.dataset.swipeOpenState === 'open') return;
      const scriptId = row.getAttribute('data-script-id');
      await store.selectScript(scriptId);
      navigate(`/editor/${scriptId}`);
    };
  });

  // Search input live filter (debounced 120ms to avoid DOM thrashing on long lists)
  const searchInput = document.getElementById('screenplay-search');
  if (searchInput) {
    let searchTimer = null;
    searchInput.oninput = (e) => {
      const term = e.target.value.toLowerCase().trim();
      if (searchTimer) clearTimeout(searchTimer);
      searchTimer = window.setTimeout(() => {
        const rows = document.querySelectorAll('#screenplays-library-list .scriptora-swipe-wrapper');
        rows.forEach(r => {
          const title = r.querySelector('.font-semibold')?.textContent.toLowerCase() || '';
          r.style.display = title.includes(term) ? 'block' : 'none';
        });
      }, 120);
    };
  }

  // New script & Recycle bin modals
  attachPdfImportModalEvents(navigate);
  attachWorkspaceRecycleBinEvents(navigate);
  const newScreenplayCard = document.getElementById('btn-new-screenplay-card');
  const newScriptBtn = document.getElementById('btn-new-script');
  const newScriptModal = document.getElementById('new-script-modal');
  const closeNewScriptModal = document.getElementById('close-new-script-modal');
  const cancelNewScriptBtn = document.getElementById('cancel-new-script-btn');
  const formNewScript = document.getElementById('form-new-script');

  function toggleNewScriptModal(open) {
    if (!newScriptModal) return;
    if (open) {
      openModal(newScriptModal);
      document.getElementById('new-script-title')?.focus();
    } else {
      closeModal(newScriptModal);
    }
  }

  if (newScreenplayCard) newScreenplayCard.onclick = () => toggleNewScriptModal(true);
  if (newScriptBtn) newScriptBtn.onclick = () => toggleNewScriptModal(true);
  if (closeNewScriptModal) closeNewScriptModal.onclick = () => toggleNewScriptModal(false);
  if (cancelNewScriptBtn) cancelNewScriptBtn.onclick = () => toggleNewScriptModal(false);
  if (newScriptModal) {
    newScriptModal.onclick = (e) => {
      if (e.target === newScriptModal) toggleNewScriptModal(false);
    };
  }

  if (formNewScript) {
    formNewScript.onsubmit = async (e) => {
      e.preventDefault();
      const title = document.getElementById('new-script-title').value.trim();
      const format = document.getElementById('new-script-format').value;
      const genre = document.getElementById('new-script-genre').value;
      if (!title) return;

      try {
        const script = await api.createScript({ title, format, genre });
        await store.refreshScripts();
        await store.selectScript(script.id);
        const submitBtn = formNewScript.querySelector('button[type="submit"]');
        if (submitBtn) triggerCompletionParticles(submitBtn);
        toggleNewScriptModal(false);
        showToast(`Created "${script.title}"`);
        navigate(`/editor/${script.id}`);
      } catch (err) {
        showToast(err.message, 'error');
      }
    };
  }

  // More menu popover
  const menuPopover = document.getElementById('script-menu-popover');
  let activeScriptMoreBtn = null;

  document.querySelectorAll('.script-more-btn').forEach(btn => {
    btn.onclick = (e) => {
      e.stopPropagation();
      targetScriptId = btn.getAttribute('data-script-id');
      activeScriptMoreBtn = btn;
      positionPopup(btn, menuPopover, { placement: 'bottom-end', offset: 4 });
      menuPopover.classList.remove('hidden');
    };
  });

  const onWindowScroll = () => {
    if (activeScriptMoreBtn && menuPopover && !menuPopover.classList.contains('hidden')) {
      positionPopup(activeScriptMoreBtn, menuPopover, { placement: 'bottom-end', offset: 4 });
    }
  };
  const onDocClick = (e) => {
    if (!e.target.closest('#script-menu-popover') && !e.target.closest('.script-more-btn')) {
      menuPopover?.classList.add('hidden');
      activeScriptMoreBtn = null;
    }
  };
  window.addEventListener('scroll', onWindowScroll, { passive: true });
  document.addEventListener('click', onDocClick);
  window.scriptoraRouter?.registerCleanup?.(() => {
    window.removeEventListener('scroll', onWindowScroll);
    document.removeEventListener('click', onDocClick);
  });

  // Popover Actions
  document.getElementById('menu-opt-open')?.addEventListener('click', () => {
    menuPopover.classList.add('hidden');
    if (targetScriptId) {
      store.selectScript(targetScriptId);
      navigate(`/editor/${targetScriptId}`);
    }
  });

  document.getElementById('menu-opt-rename')?.addEventListener('click', async () => {
    menuPopover.classList.add('hidden');
    const newName = prompt("Enter new title for this screenplay:");
    if (newName && newName.trim()) {
      await api.updateScript(targetScriptId, { title: newName.trim() });
      await store.refreshScripts();
      showToast('Screenplay renamed');
      navigate('/workspace');
    }
  });

  document.getElementById('menu-opt-duplicate')?.addEventListener('click', async () => {
    menuPopover.classList.add('hidden');
    await api.duplicateScript(targetScriptId);
    await store.refreshScripts();
    showToast('Screenplay duplicated');
    navigate('/workspace');
  });

  document.getElementById('menu-opt-archive')?.addEventListener('click', async () => {
    menuPopover.classList.add('hidden');
    await api.archiveScript(targetScriptId);
    await store.refreshScripts();
    showToast('Screenplay archived');
    navigate('/workspace');
  });

  document.getElementById('menu-opt-delete')?.addEventListener('click', async () => {
    menuPopover.classList.add('hidden');
    if (confirm("Move this screenplay to Recycle Bin? You can restore it or delete it forever inside Recycle Bin.")) {
      await api.deleteScript(targetScriptId);
      await store.refreshScripts();
      showToast('Screenplay moved to Recycle Bin');
      navigate('/workspace', true);
    }
  });

  // Export library button
  const exportLibBtn = document.getElementById('btn-export-library');
  if (exportLibBtn) {
    exportLibBtn.onclick = () => {
      const dataStr = "data:text/json;charset=utf-8," + encodeURIComponent(JSON.stringify(store.state.scripts, null, 2));
      const downloadAnchor = document.createElement('a');
      downloadAnchor.setAttribute("href", dataStr);
      downloadAnchor.setAttribute("download", `scriptora_library_${Date.now()}.json`);
      document.body.appendChild(downloadAnchor);
      downloadAnchor.click();
      downloadAnchor.remove();
      showToast('Exported library manifest (.json)');
    };
  }

  // Handle post-onboarding first action (?onboard=new | ?onboard=import)
  try {
    const hashQuery = window.location.hash.includes('?') ? window.location.hash.split('?')[1] : window.location.search;
    const onboardAction = new URLSearchParams(hashQuery).get('onboard');
    if (onboardAction === 'new') {
      toggleNewScriptModal(true);
    } else if (onboardAction === 'import') {
      document.getElementById('btn-import-pdf-card')?.click();
    }
  } catch (_) {}
}
