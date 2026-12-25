import { store } from '../state/store.js';
import * as api from '../services/api.js';
import { isLocalMode } from '../services/dataMode.js';
import * as localRepo from '../services/localRepository.js';
import { showToast } from '../components/toast.js';
import { LOGO_URL } from '../utils/brand.js';
import { computeEditorDiagnostics, applyQuickFixToScreenplay } from '../utils/editorDiagnostics.js';
import { computeScreenplayHashSync } from '../engine/screenplayAnalytics.js';
import { openModal, closeModal } from '../utils/popupPosition.js';
import { openReviewPopup, openHistoryPopup } from '../components/collaboratorsReviewSection.js';
import { applyConflictResolutions } from '../utils/screenplayDiff.js';
import {
  resolveInitialAutoSave,
  buildAutoSavePrefKey,
  runEditorBeforeLeaveGuard
} from '../utils/editorAutosaveAndExit.js';
import {
  getActiveCollaborators,
  computeReviewFingerprint,
  computeHistoryFingerprint,
  evaluateActivityIndicators
} from '../utils/collabActivityTracker.js';
import {
  isValidCharacterName,
  cleanCharacterName,
  sanitizeCharacterList,
  STANDARD_CHARACTER_EXTENSIONS,
  COMMON_PARENTHETICALS,
  extractCharacterExtension,
  hasContinuationMarker,
  formatCharacterCue
} from '../utils/characters.js';

// In-memory active screenplay state per editor session
let currentScreenplay = null;
let currentEditorScriptId = null;
let activeBlockId = null;
let saveDebounceTimer = null;
let isSaving = false;
let hasUnsavedChanges = false;
let modelRevision = 0;
let pendingSaveRequested = false;
let blockIdSeq = 0;
let pageChromeResizeObserver = null;
let editorResizeHandler = null;
let sceneNumbersEnabled = true;

export function generateUniqueBlockId(prefix = 'b') {
  blockIdSeq += 1;
  return `${prefix}-${Date.now().toString(36)}-${blockIdSeq.toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
}
let focusModeActive = false;
let activeLanguage = 'EN';
let findMatches = [];
let currentFindIndex = -1;
let savedScrollBeforeFind = null;
let savedActiveBlockBeforeFind = null;
let savedActiveBlockBeforeImage = null;
let diagnosticsDebounceTimer = null;
let diagnosticsSeq = 0;
let lastSavedDiagnosticsHash = null;
let previousEditorScrollY = null;
let previousEditorBlockId = null;
let scheduleDiagnosticsRefresh = () => {};
let triggerImmediateDiagnosticsRefresh = () => {};
let autoSaveEnabled = false;
let activeDocumentTab = 'screenplay'; // 'screenplay' or 'titlepage'
let editorToolbarExpanded = false; // Master visibility control for secondary toolbar rows (Default: collapsed)
let canEditScreenplay = true;
let currentUserRole = 'Owner';
let lastSyncedBaseScreenplay = null;

// Screenplay State-Based Undo / Redo Engine
let undoStack = [];
let redoStack = [];
const MAX_UNDO_STACK_SIZE = 60;
let isPerformingUndoRedo = false;
let typingBurstActive = false;
let typingBurstTimer = null;

// Hierarchical Navigation Stack (Prompts 23, 23A, 23B)
const editorNavStack = [];

// Standard Screenplay Transitions (Prompt: Mobile Screenplay Editor Automatic Transitions)
export const STANDARD_TRANSITIONS = [
  'CUT TO:',
  'CUT TO BLACK.',
  'FADE IN:',
  'FADE OUT.',
  'FADE TO BLACK.',
  'DISSOLVE TO:',
  'MATCH CUT TO:',
  'JUMP CUT TO:',
  'SMASH CUT TO:',
  'SLAM TO:',
  'SLAM TO BLACK.',
  'INTERCUT WITH:',
  'WIPE TO:',
  'IRIS IN:',
  'IRIS OUT:',
  'BACK TO:',
  'CONTINUOUS',
  'END'
];

let lastSpaceNavHandledTimestamp = 0;
const spaceNavHistory = [];

export function cleanScreenplayContent(content) {
  if (content == null) return '';
  if (typeof content !== 'string') content = String(content);

  let cleaned = content;
  // Decode any multi-escaped &amp;nbsp; or &amp;amp;nbsp; to &nbsp;
  cleaned = cleaned.replace(/&(?:amp;)+nbsp;?/gi, '&nbsp;');
  cleaned = cleaned.replace(/&#(?:160|xA0);/gi, ' ');

  // Repeatedly remove trailing <br>, &nbsp;, \u00A0, and trailing whitespace from the end of the block
  let prev;
  do {
    prev = cleaned;
    cleaned = cleaned.replace(/(?:<br\s*\/?>|&nbsp;?|\u00A0|\s)+$/gi, '');
  } while (cleaned !== prev);

  // Any non-breaking space or &nbsp; remaining in the middle of text becomes a standard space
  cleaned = cleaned.replace(/(?:&nbsp;?|\u00A0)+/gi, ' ');

  return cleaned;
}

export function isBlockContentEmpty(editableEl) {
  if (!editableEl) return true;
  const raw = editableEl.innerText || editableEl.textContent || '';
  const clean = raw.replace(/&(?:amp;)*nbsp;?/gi, '').replace(/[\u200B\u00A0\r\n\t ]/g, '').trim();
  return clean.length === 0;
}

export function isMobileContext() {
  return window.innerWidth <= 768 ||
    ('ontouchstart' in window) ||
    (navigator.maxTouchPoints && navigator.maxTouchPoints > 0) ||
    /Android|webOS|iPhone|iPad|iPod|BlackBerry|IEMobile|Opera Mini/i.test(navigator.userAgent);
}

function handleSpaceNavigation(blockEl, editableEl) {
  const now = Date.now();
  if (now - lastSpaceNavHandledTimestamp < 150) {
    return true; // Already handled in this key event sequence
  }

  const type = blockEl.getAttribute('data-block-type') || 'action';
  if (!['action', 'text', 'character', 'transition'].includes(type)) {
    return false;
  }

  if (!isBlockContentEmpty(editableEl)) {
    return false;
  }

  // Intended cycle: Action -> Character -> Transition -> Action
  let nextType = 'action';
  if (type === 'action' || type === 'text') {
    nextType = 'character';
  } else if (type === 'character') {
    nextType = 'transition';
  } else if (type === 'transition') {
    nextType = 'action';
  }

  lastSpaceNavHandledTimestamp = now;
  spaceNavHistory.push({
    blockId: blockEl.getAttribute('data-block-id'),
    prevType: type,
    newType: nextType
  });

  // Ensure content is strictly empty with proper contenteditable placeholder
  editableEl.innerHTML = '<br>';
  convertBlockType(blockEl, nextType);
  highlightElementButton(nextType);
  hasUnsavedChanges = true;
  if (autoSaveEnabled) scheduleAutosave();
  scheduleDiagnosticsRefresh();

  return true;
}

// Standard ISO A4 screenplay page capacity (~54 lines of Courier Prime 12pt at 96 DPI: 794 x 1123px)
// Physical A4: 210mm x 297mm (595.28pt x 841.89pt). Printable height = 297mm - 2*25.4mm = 246.2mm = 9.69in.
// 9.69in * 6 lines/in (standard 12pt Courier pitch) = ~54 lines per page.
// Single source of truth for both editor pagination and PDF export across all devices.
import {
  A4_PAGE_CAPACITY_LINES,
  getPageCapacityLines,
  countScreenplayTextLines,
  estimateBlockLines,
  paginateScreenplayBlocks
} from '../utils/pagination.js';

export {
  A4_PAGE_CAPACITY_LINES,
  getPageCapacityLines,
  countScreenplayTextLines,
  estimateBlockLines,
  paginateScreenplayBlocks
};

export function renderEditorScreen(scriptId, targetScene = null) {
  const script = store.state.scripts?.find(s => s.id === scriptId) || store.state.activeScript || {
    id: scriptId || 'script_01',
    title: 'Untitled Screenplay',
    draft: 'Draft 1.0',
    pages: 1
  };

  const userInitials = store.state.currentUser?.initials || (store.state.currentUser?.displayName || store.state.currentUser?.name || store.state.currentUser?.email || 'U').slice(0, 2).toUpperCase();

  let dynamicLabel = null;
  if (window.scriptoraRouter) {
    const prev = window.scriptoraRouter.peekPreviousRoute?.();
    if (prev) dynamicLabel = window.scriptoraRouter.getRouteLabel(prev);
  }
  const backLabel = dynamicLabel || 'Workspace';

  return `
    <div id="editor-root" class="flex flex-col min-h-screen bg-slate-100 text-slate-900 w-full relative select-text antialiased">
      
      <!-- ========================================================= -->
      <!-- STATIC TOP HEADER (STICKY: Never scrolls with screenplay) -->
      <!-- ========================================================= -->
      <header id="editor-fixed-header" class="shrink-0 sticky top-0 left-0 right-0 z-40 bg-white/95 backdrop-blur-md border-b border-slate-200/90 shadow-[0_1px_4px_rgba(0,0,0,0.04)] transition-all">
        
        <!-- ROW 1: TOP APP HEADER (Order: Back, Title & Save Status, Auto-Save, Save Icon, Collab) -->
        <div class="h-12 px-3 flex items-center justify-between max-w-5xl mx-auto">
          <div class="flex items-center gap-2 min-w-0">
            <!-- Back button -->
            <button aria-label="Back to ${backLabel}" id="editor-back-btn" data-scriptora-back="true" data-back-fallback="/workspace" class="inline-flex items-center gap-1 px-2 py-1 rounded-lg text-slate-600 hover:text-slate-900 hover:bg-slate-100 active:scale-95 transition-all text-xs font-semibold shrink-0 cursor-pointer" title="Back to ${backLabel}">
              <span class="material-symbols-outlined text-[18px]">arrow_back</span>
              <span class="hidden sm:inline" id="editor-back-label">${backLabel}</span>
            </button>
            
            <!-- Script Title & Save status -->
            <div class="flex items-center gap-2 select-none min-w-0">
              <div class="flex flex-col min-w-0 leading-tight">
                <span class="font-heading font-bold text-xs sm:text-sm text-slate-900 truncate" id="editor-script-title">${script.title}</span>
                <span class="text-[10px] text-slate-500 truncate font-mono" id="editor-save-status">Saved</span>
              </div>
            </div>
          </div>

          <!-- Right Controls: Unified Save + Auto-Save Pill, Collaborate, Settings Toggle -->
          <div class="flex items-center gap-1.5 sm:gap-2 shrink-0">
            
            <!-- Combined Save & Auto-Save Control -->
            <div class="inline-flex items-center rounded-lg bg-slate-50 text-slate-700 font-caption text-xs border border-slate-200 hover:border-slate-300 transition-all overflow-hidden h-7">
              <button id="editor-save-btn" class="flex items-center justify-center pl-2 pr-1.5 h-full text-blue-600 hover:text-blue-700 hover:bg-slate-100 active:scale-95 transition-all" title="Save screenplay now (Ctrl+S)" aria-label="Save Screenplay">
                <span class="material-symbols-outlined text-[16px] text-blue-600" id="editor-save-icon">save</span>
              </button>
              <span class="w-[1px] h-3.5 bg-slate-200 shrink-0"></span>
              <button id="btn-toggle-autosave" class="flex items-center gap-1.5 pl-1.5 pr-2.5 h-full hover:bg-slate-100 active:scale-95 transition-all text-xs font-medium text-slate-700 hover:text-slate-900" title="Toggle Auto-save (Current: ${autoSaveEnabled ? 'ON' : 'OFF'})">
                <span class="w-1.5 h-1.5 rounded-full ${autoSaveEnabled ? 'bg-emerald-500 animate-pulse' : 'bg-slate-400'}" id="autosave-dot"></span>
                <span id="autosave-toggle-label">${autoSaveEnabled ? 'Auto' : 'Off'}</span>
              </button>
            </div>

            <!-- Master Toolbar Visibility Toggle [⋮] -->
            <button id="btn-toggle-editor-toolbar" class="relative w-7 h-7 flex items-center justify-center ${editorToolbarExpanded ? 'text-blue-600 bg-blue-50 border-blue-200/90' : 'text-slate-600 hover:text-slate-900 bg-slate-50 border-slate-200 hover:bg-slate-100'} rounded-lg border active:scale-95 transition-all shrink-0" title="${editorToolbarExpanded ? 'Collapse Editor Toolbars (Writing Mode)' : 'Expand Editor Toolbars (Tools & Formatting)'}" aria-label="Toggle Editor Toolbars">
              <span class="material-symbols-outlined text-[18px]">more_vert</span>
              <span id="editor-toolbar-activity-dot" class="hidden absolute -top-0.5 -right-0.5 w-[7px] h-[7px] rounded-full bg-blue-600 ring-2 ring-white pointer-events-none" aria-hidden="true"></span>
            </button>

            <!-- Collaborate Link -->
            <a href="/profile/collaborators?from=editor&scriptId=${scriptId}" id="editor-collab-btn" aria-label="Collaborators" class="w-7 h-7 flex items-center justify-center text-slate-600 hover:text-slate-900 rounded-lg hover:bg-slate-100 transition-colors no-underline" title="Collaborators">
              <span class="material-symbols-outlined text-[18px]">group</span>
            </a>
          </div>
        </div>

        <!-- COLLAPSIBLE SECONDARY TOOLBAR ROWS (Master Visibility via Header [⋮]) -->
        <div id="editor-collapsible-toolbars" class="${editorToolbarExpanded ? '' : 'hidden'} w-full transition-all duration-200">
          
          <!-- ROW A: HORIZONTAL EDITOR TOOLBAR ([⚙] Settings replaces old three-dot) -->
          <div id="editor-toolbar-strip" class="w-full bg-slate-50 border-t border-slate-200/80 transition-all">
            <div class="max-w-5xl mx-auto px-3 py-1.5 flex items-center gap-1.5 overflow-x-auto scrollbar-none text-nowrap toolbar-scroll">
            
            <!-- [⚙] Settings Icon Button (Formerly three-dot, opens Screenplay Tools & Settings) -->
            <button id="editor-more-menu-btn" class="flex items-center justify-center w-7 h-7 rounded-lg bg-white border border-slate-200 text-slate-700 hover:bg-slate-100 active:scale-95 transition-all shrink-0" title="Screenplay Tools & Settings">
              <span class="material-symbols-outlined text-[17px]">settings</span>
            </button>

          <!-- Review & History (hidden by default until active collaborator membership is confirmed) -->
          <button id="btn-editor-review" class="hidden relative h-7 flex items-center gap-1 px-2.5 rounded-lg bg-white text-slate-700 font-caption text-xs border border-slate-200 hover:bg-slate-100 active:scale-95 transition-all shrink-0" title="Review Proposals &amp; Working Drafts" aria-label="Review Proposals and Working Drafts">
            <span class="material-symbols-outlined text-[15px] text-blue-600">rate_review</span>
            <span>Review</span>
            <span id="editor-review-activity-dot" class="hidden absolute -top-0.5 -right-0.5 w-[6px] h-[6px] rounded-full bg-blue-600 ring-2 ring-white pointer-events-none" aria-hidden="true"></span>
          </button>
          <button id="btn-editor-history" class="hidden relative h-7 flex items-center gap-1 px-2.5 rounded-lg bg-white text-slate-700 font-caption text-xs border border-slate-200 hover:bg-slate-100 active:scale-95 transition-all shrink-0" title="Official Revision History" aria-label="Official Revision History">
            <span class="material-symbols-outlined text-[15px] text-blue-600">history</span>
            <span>History</span>
            <span id="editor-history-activity-dot" class="hidden absolute -top-0.5 -right-0.5 w-[6px] h-[6px] rounded-full bg-blue-600 ring-2 ring-white pointer-events-none" aria-hidden="true"></span>
          </button>

          <!-- Diagnostics Drawer Toggle -->
          <button id="btn-editor-diagnostics" class="h-7 flex items-center gap-1 px-2.5 rounded-lg bg-white text-slate-700 font-caption text-xs border border-slate-200 hover:bg-slate-100 active:scale-95 transition-all shrink-0" title="Screenplay Lint &amp; Safe Quick Fixes">
            <span class="material-symbols-outlined text-[15px] text-blue-600">rule</span>
            <span>Diagnostics</span>
            <span id="editor-diag-badge" class="hidden px-1.5 py-0.2 rounded-full bg-amber-100 text-amber-800 text-[10px] font-bold">0</span>
          </button>

          <!-- Beat Sheets & Index Cards -->
          <button id="btn-editor-planning" class="h-7 flex items-center gap-1 px-2.5 rounded-lg bg-white text-slate-700 font-caption text-xs border border-slate-200 hover:bg-slate-100 active:scale-95 transition-all shrink-0" title="Beat Sheets &amp; Index Card Planning">
            <span class="material-symbols-outlined text-[15px] text-blue-600">view_kanban</span>
            <span>Beats</span>
          </button>

          <!-- Export -->
          <button id="exportModalBtn" class="h-7 flex items-center gap-1 px-2.5 rounded-lg bg-white text-slate-700 font-caption text-xs border border-slate-200 hover:bg-slate-100 active:scale-95 transition-all shrink-0">
            <span class="material-symbols-outlined text-[15px] text-blue-600">ios_share</span>
            <span>Export</span>
          </button>

          <!-- Draft Version button -->
          <button id="versionsModalBtn" class="h-7 flex items-center gap-1 px-2.5 rounded-lg bg-white text-slate-700 font-caption text-xs border border-slate-200 hover:bg-slate-100 active:scale-95 transition-all shrink-0 whitespace-nowrap" title="Draft / Version History">
            <span class="material-symbols-outlined text-[15px] text-blue-600">history</span>
            <span id="currentVersionTag">${script.draft || 'Draft 1.0'}</span>
          </button>

          <!-- Title Page button -->
          <button id="btn-quick-title-page" class="h-7 flex items-center gap-1 px-2.5 rounded-lg bg-white text-slate-700 font-caption text-xs border border-slate-200 hover:bg-slate-100 active:scale-95 transition-all shrink-0" title="Screenplay Title Page Document">
            <span class="material-symbols-outlined text-[15px] text-blue-600">article</span>
            <span>Title Page</span>
          </button>

          <!-- Scene #s Toggle -->
          <button id="sceneNumberToggle" class="h-7 flex items-center gap-1 px-2.5 rounded-lg bg-blue-50 text-blue-700 font-caption text-xs font-semibold border border-blue-200/80 active:scale-95 transition-all shrink-0">
            <span class="material-symbols-outlined text-[15px]">pin</span>
            <span id="sceneNumberToggleText">Scene #s: On</span>
          </button>

          <!-- Find / Replace -->
          <button id="btn-quick-find" class="h-7 flex items-center gap-1 px-2.5 rounded-lg bg-white text-slate-700 font-caption text-xs border border-slate-200 hover:bg-slate-100 active:scale-95 transition-all shrink-0">
            <span class="material-symbols-outlined text-[15px] text-slate-600">find_replace</span>
            <span>Find</span>
          </button>

          <!-- Focus Mode -->
          <button id="focusModeToggle" class="h-7 flex items-center gap-1 px-2.5 rounded-lg bg-white text-slate-700 font-caption text-xs border border-slate-200 hover:bg-slate-100 active:scale-95 transition-all shrink-0">
            <span class="material-symbols-outlined text-[15px]">center_focus_strong</span>
            <span id="focusModeText">Focus</span>
          </button>

          <!-- Language -->
          <button id="langToggleBtn" class="h-7 flex items-center gap-1 px-2.5 rounded-lg bg-white text-slate-700 font-caption text-xs border border-slate-200 hover:bg-slate-100 active:scale-95 transition-all shrink-0">
            <span class="material-symbols-outlined text-[15px] text-blue-600">translate</span>
            <span id="langToggleText">EN / தமிழ்</span>
          </button>
            </div>
        </div>

        <!-- ROW B: SECONDARY ACCESSORY CONTROLS (Scene Jump, B/I/U/S, Undo/Redo) -->
        <div id="editor-secondary-accessory-bar" class="w-full bg-slate-50 border-t border-slate-200/70 transition-all">
          <div class="max-w-5xl mx-auto px-3 py-1.5 flex items-center justify-between gap-2">
          <div class="flex items-center gap-1.5 sm:gap-2 overflow-x-auto scrollbar-none min-w-0">
            <!-- Compact Scene Selector: small length for proper alignment -->
            <div class="relative w-28 sm:w-32 shrink-0">
              <select id="navSceneSelect" class="w-full h-7 pl-2.5 pr-6 rounded-lg bg-blue-600 hover:bg-blue-700 text-white text-[11px] font-semibold truncate appearance-none cursor-pointer focus:outline-none transition-colors">
                <option value="">Scene 1 ▾</option>
              </select>
              <span class="material-symbols-outlined text-[14px] text-white absolute right-1.5 top-1/2 -translate-y-1/2 pointer-events-none">expand_more</span>
            </div>

            <!-- Text formatting: B, I, U, S (symbol only, compact using standard app Material Symbols) -->
            <div class="flex items-center gap-1 shrink-0 ml-1" id="text-formatting-group">
              <button type="button" id="btn-format-bold" class="format-toggle-btn w-6 sm:w-7 h-6 sm:h-7 rounded-md sm:rounded-lg bg-slate-100 hover:bg-slate-200 text-slate-800 flex items-center justify-center border border-slate-200/90 active:scale-95 transition-all cursor-pointer" title="Bold Selected Text (Ctrl+B)">
                <span class="material-symbols-outlined text-[16px] sm:text-[17px] leading-none shrink-0 font-bold pointer-events-none">format_bold</span>
              </button>
              <button type="button" id="btn-format-italic" class="format-toggle-btn w-6 sm:w-7 h-6 sm:h-7 rounded-md sm:rounded-lg bg-slate-100 hover:bg-slate-200 text-slate-800 flex items-center justify-center border border-slate-200/90 active:scale-95 transition-all cursor-pointer" title="Italic Selected Text (Ctrl+I)">
                <span class="material-symbols-outlined text-[16px] sm:text-[17px] leading-none shrink-0 pointer-events-none">format_italic</span>
              </button>
              <button type="button" id="btn-format-underline" class="format-toggle-btn w-6 sm:w-7 h-6 sm:h-7 rounded-md sm:rounded-lg bg-slate-100 hover:bg-slate-200 text-slate-800 flex items-center justify-center border border-slate-200/90 active:scale-95 transition-all cursor-pointer" title="Underline Selected Text (Ctrl+U)">
                <span class="material-symbols-outlined text-[16px] sm:text-[17px] leading-none shrink-0 pointer-events-none">format_underlined</span>
              </button>
              <button type="button" id="btn-format-strike" class="format-toggle-btn w-6 sm:w-7 h-6 sm:h-7 rounded-md sm:rounded-lg bg-slate-100 hover:bg-slate-200 text-slate-800 flex items-center justify-center border border-slate-200/90 active:scale-95 transition-all cursor-pointer" title="Strikethrough Selected Text">
                <span class="material-symbols-outlined text-[16px] sm:text-[17px] leading-none shrink-0 pointer-events-none">strikethrough_s</span>
              </button>
            </div>
          </div>

          <!-- Undo / Redo controls in sub-row -->
          <div class="flex items-center gap-1 shrink-0">
            <button id="btn-undo" class="w-7 h-7 rounded-lg bg-white border border-slate-200 hover:bg-slate-100 flex items-center justify-center text-slate-700 active:scale-95 transition-all" title="Undo (Ctrl+Z)">
              <span class="material-symbols-outlined text-[16px]">undo</span>
            </button>
            <button id="btn-redo" class="w-7 h-7 rounded-lg bg-white border border-slate-200 hover:bg-slate-100 flex items-center justify-center text-slate-700 active:scale-95 transition-all" title="Redo (Ctrl+Y)">
              <span class="material-symbols-outlined text-[16px]">redo</span>
            </button>
          </div>
          </div>
        </div>
      </div>

      <!-- ALWAYS-VISIBLE SCREENPLAY ELEMENT NAVIGATOR (PRIMARY WRITING CONTROL) -->
      <!-- Permanently visible below secondary toolbar area; completely independent of three-dot toggle -->
      <div id="editor-accessory-tray" class="w-full bg-white border-t border-slate-200/80 transition-all">
        <div class="max-w-5xl mx-auto px-3 py-1 flex flex-col gap-1">
        <!-- Professional Horizontal Element & Tool Bar (Icon above name, compact width, controlled scroll, NO text overlap!) -->
        <div class="flex items-center gap-1.5 overflow-x-auto scrollbar-none py-1 px-0.5 toolbar-scroll touch-pan-x" id="element-bar">
          <!-- 1. Scene -->
          <button class="element-btn flex flex-col items-center justify-center min-w-[44px] max-w-[52px] h-11 px-1 py-0.5 rounded-lg text-slate-700 bg-slate-50 hover:bg-slate-100 hover:text-blue-600 transition-colors shrink-0" data-type="scene" title="Convert to Scene Heading">
            <span class="material-symbols-outlined text-[18px] shrink-0">movie</span>
            <span class="text-[9px] font-medium leading-none mt-1 truncate">Scene</span>
          </button>
          <!-- 2. Action / Act -->
          <button class="element-btn flex flex-col items-center justify-center min-w-[44px] max-w-[52px] h-11 px-1 py-0.5 rounded-lg text-white bg-blue-600 shadow-2xs font-semibold shrink-0" data-type="action" title="Convert to Action (Act)">
            <span class="material-symbols-outlined text-[18px] shrink-0">edit_note</span>
            <span class="text-[9px] leading-none mt-1 truncate">Act</span>
          </button>
          <!-- 3. Character -->
          <button class="element-btn flex flex-col items-center justify-center min-w-[44px] max-w-[52px] h-11 px-1 py-0.5 rounded-lg text-slate-700 bg-slate-50 hover:bg-slate-100 hover:text-blue-600 transition-colors shrink-0" data-type="character" title="Convert to Character cue">
            <span class="material-symbols-outlined text-[18px] shrink-0">person</span>
            <span class="text-[9px] font-medium leading-none mt-1 truncate">Char</span>
          </button>
          <!-- 4. Dialogue -->
          <button class="element-btn flex flex-col items-center justify-center min-w-[44px] max-w-[52px] h-11 px-1 py-0.5 rounded-lg text-slate-700 bg-slate-50 hover:bg-slate-100 hover:text-blue-600 transition-colors shrink-0" data-type="dialogue" title="Convert to Dialogue (Dia)">
            <span class="material-symbols-outlined text-[18px] shrink-0">chat_bubble</span>
            <span class="text-[9px] font-medium leading-none mt-1 truncate">Dia</span>
          </button>
          <!-- 5. Parenthetical -->
          <button class="element-btn flex flex-col items-center justify-center min-w-[44px] max-w-[52px] h-11 px-1 py-0.5 rounded-lg text-slate-700 bg-slate-50 hover:bg-slate-100 hover:text-blue-600 transition-colors shrink-0" data-type="parenthetical" title="Insert Parenthetical ()">
            <span class="material-symbols-outlined text-[18px] shrink-0">format_quote</span>
            <span class="text-[9px] font-medium leading-none mt-1 truncate">Para</span>
          </button>
          <!-- 6. Transition -->
          <button class="element-btn flex flex-col items-center justify-center min-w-[44px] max-w-[52px] h-11 px-1 py-0.5 rounded-lg text-slate-700 bg-slate-50 hover:bg-slate-100 hover:text-blue-600 transition-colors shrink-0" data-type="transition" title="Convert to Transition">
            <span class="material-symbols-outlined text-[18px] shrink-0">double_arrow</span>
            <span class="text-[9px] font-medium leading-none mt-1 truncate">Trans</span>
          </button>
          <!-- 7. Shot -->
          <button class="element-btn flex flex-col items-center justify-center min-w-[44px] max-w-[52px] h-11 px-1 py-0.5 rounded-lg text-slate-700 bg-slate-50 hover:bg-slate-100 hover:text-blue-600 transition-colors shrink-0" data-type="shot" title="Insert Shot (CLOSE ON:, WIDE SHOT:)">
            <span class="material-symbols-outlined text-[18px] shrink-0">videocam</span>
            <span class="text-[9px] font-medium leading-none mt-1 truncate">Shot</span>
          </button>
          <!-- 8. Text -->
          <button class="element-btn flex flex-col items-center justify-center min-w-[44px] max-w-[52px] h-11 px-1 py-0.5 rounded-lg text-slate-700 bg-slate-50 hover:bg-slate-100 hover:text-blue-600 transition-colors shrink-0" data-type="text" title="General Text">
            <span class="material-symbols-outlined text-[18px] shrink-0">title</span>
            <span class="text-[9px] font-medium leading-none mt-1 truncate">Text</span>
          </button>
          <!-- 9. Note -->
          <button class="element-btn flex flex-col items-center justify-center min-w-[44px] max-w-[52px] h-11 px-1 py-0.5 rounded-lg text-slate-700 bg-slate-50 hover:bg-slate-100 hover:text-blue-600 transition-colors shrink-0" data-type="note" title="Production / Script Note">
            <span class="material-symbols-outlined text-[18px] shrink-0">sticky_note_2</span>
            <span class="text-[9px] font-medium leading-none mt-1 truncate">Note</span>
          </button>
          <!-- 10. Outline -->
          <button class="element-btn flex flex-col items-center justify-center min-w-[44px] max-w-[52px] h-11 px-1 py-0.5 rounded-lg text-slate-700 bg-slate-50 hover:bg-slate-100 hover:text-blue-600 transition-colors shrink-0" data-type="outline" title="Outline Beat">
            <span class="material-symbols-outlined text-[18px] shrink-0">format_list_bulleted</span>
            <span class="text-[9px] font-medium leading-none mt-1 truncate">Outline</span>
          </button>
          <!-- 11. Act -->
          <button class="element-btn flex flex-col items-center justify-center min-w-[44px] max-w-[52px] h-11 px-1 py-0.5 rounded-lg text-slate-700 bg-slate-50 hover:bg-slate-100 hover:text-blue-600 transition-colors shrink-0" data-type="act" title="Act Heading (ACT I, ACT II)">
            <span class="material-symbols-outlined text-[18px] shrink-0">bookmark</span>
            <span class="text-[9px] font-medium leading-none mt-1 truncate">Act</span>
          </button>
          <!-- 12. End Act -->
          <button class="element-btn flex flex-col items-center justify-center min-w-[44px] max-w-[52px] h-11 px-1 py-0.5 rounded-lg text-slate-700 bg-slate-50 hover:bg-slate-100 hover:text-blue-600 transition-colors shrink-0" data-type="endact" title="End of Act Marker">
            <span class="material-symbols-outlined text-[18px] shrink-0">bookmark_remove</span>
            <span class="text-[9px] font-medium leading-none mt-1 truncate">End Act</span>
          </button>
          <!-- 13. Sequence -->
          <button class="element-btn flex flex-col items-center justify-center min-w-[44px] max-w-[52px] h-11 px-1 py-0.5 rounded-lg text-slate-700 bg-slate-50 hover:bg-slate-100 hover:text-blue-600 transition-colors shrink-0" data-type="sequence" title="Screenplay Sequence">
            <span class="material-symbols-outlined text-[18px] shrink-0">view_timeline</span>
            <span class="text-[9px] font-medium leading-none mt-1 truncate">Seq</span>
          </button>
          <!-- 14. Dual Dialogue -->
          <button class="element-btn flex flex-col items-center justify-center min-w-[44px] max-w-[52px] h-11 px-1 py-0.5 rounded-lg text-slate-700 bg-slate-50 hover:bg-slate-100 hover:text-blue-600 transition-colors shrink-0" data-type="dual" title="Dual Dialogue (Simultaneous)">
            <span class="material-symbols-outlined text-[18px] shrink-0">forum</span>
            <span class="text-[9px] font-medium leading-none mt-1 truncate">Dual</span>
          </button>
          <!-- 15. Lyrics -->
          <button class="element-btn flex flex-col items-center justify-center min-w-[44px] max-w-[52px] h-11 px-1 py-0.5 rounded-lg text-slate-700 bg-slate-50 hover:bg-slate-100 hover:text-blue-600 transition-colors shrink-0" data-type="lyrics" title="Song / Musical Lyrics">
            <span class="material-symbols-outlined text-[18px] shrink-0">music_note</span>
            <span class="text-[9px] font-medium leading-none mt-1 truncate">Lyrics</span>
          </button>
          <!-- 16. Image -->
          <button class="element-btn flex flex-col items-center justify-center min-w-[44px] max-w-[52px] h-11 px-1 py-0.5 rounded-lg text-slate-700 bg-slate-50 hover:bg-slate-100 hover:text-blue-600 transition-colors shrink-0" data-type="image" title="Insert Storyboard Image">
            <span class="material-symbols-outlined text-[18px] shrink-0">image</span>
            <span class="text-[9px] font-medium leading-none mt-1 truncate">Image</span>
          </button>
          <!-- 17. Undo -->
          <button class="element-btn flex flex-col items-center justify-center min-w-[44px] max-w-[52px] h-11 px-1 py-0.5 rounded-lg text-slate-700 bg-slate-50 hover:bg-slate-100 hover:text-blue-600 transition-colors shrink-0" data-type="undo" title="Undo">
            <span class="material-symbols-outlined text-[18px] shrink-0">undo</span>
            <span class="text-[9px] font-medium leading-none mt-1 truncate">Undo</span>
          </button>
          <!-- 18. Redo -->
          <button class="element-btn flex flex-col items-center justify-center min-w-[44px] max-w-[52px] h-11 px-1 py-0.5 rounded-lg text-slate-700 bg-slate-50 hover:bg-slate-100 hover:text-blue-600 transition-colors shrink-0" data-type="redo" title="Redo">
            <span class="material-symbols-outlined text-[18px] shrink-0">redo</span>
            <span class="text-[9px] font-medium leading-none mt-1 truncate">Redo</span>
          </button>
        </div>
        </div>
      </div>

        <!-- DOCUMENT TABS (Screenplay & Title Page parallel views as in reference) -->
        <div id="editor-document-tabs" class="w-full bg-slate-100 border-t border-slate-200/80 text-xs">
          <div class="max-w-5xl mx-auto px-3 pt-1 flex items-center gap-1.5 overflow-x-auto scrollbar-none">
          <button id="doc-tab-screenplay" class="doc-tab-btn flex items-center gap-1.5 px-3 py-1.5 font-medium border-b-2 border-blue-600 text-blue-700 bg-white rounded-t-lg transition-all">
            <span class="material-symbols-outlined text-[14px]">description</span>
            <span class="truncate max-w-[150px]" id="doc-tab-title-label">${script.title || 'Screenplay'}</span>
          </button>
          <div id="doc-tab-titlepage-wrap" class="flex items-center rounded-t-lg transition-all border-b-2 border-transparent bg-slate-200/60 hover:bg-slate-200 text-slate-600 hover:text-slate-900 group">
            <button id="doc-tab-titlepage" type="button" class="doc-tab-btn flex items-center gap-1.5 pl-3 pr-1 py-1.5 font-medium cursor-pointer bg-transparent border-0 outline-none text-inherit">
              <span class="material-symbols-outlined text-[14px]">article</span>
              <span>Title Page</span>
            </button>
            <button id="doc-tab-titlepage-close" type="button" class="w-5 h-5 flex items-center justify-center rounded-full hover:bg-slate-300 text-slate-400 hover:text-slate-800 mr-1.5 transition-colors cursor-pointer bg-transparent border-0 outline-none active:scale-95" title="Close Title Page" aria-label="Close Title Page">
              <span class="material-symbols-outlined text-[13px] pointer-events-none">close</span>
            </button>
          </div>
          </div>
        </div>

      </header>

      <!-- COMPACT COLLAPSIBLE DIAGNOSTICS DRAWER (Phase 5.7) -->
      <section id="editor-diagnostics-drawer" class="hidden fixed top-24 right-3 z-40 w-[calc(100vw-1.5rem)] max-w-md bg-white/95 backdrop-blur-md border border-slate-200 rounded-2xl shadow-xl p-3 flex flex-col gap-2.5 max-h-[68vh]">
        <div class="flex items-center justify-between border-b border-slate-100 pb-2">
          <div class="flex items-center gap-2 min-w-0">
            <span class="material-symbols-outlined text-[17px] text-blue-600">rule</span>
            <span class="font-heading font-bold text-xs text-slate-900">Diagnostics</span>
            <span id="diag-freshness-pill" class="px-2 py-0.5 rounded-full text-[10px] font-semibold bg-emerald-50 text-emerald-700 border border-emerald-200">Saved Analysis</span>
          </div>
          <div class="flex items-center gap-1">
            <button id="btn-diag-return-pos" type="button" class="hidden px-2 py-1 rounded-lg text-[10px] font-semibold bg-blue-50 text-blue-700 hover:bg-blue-100 cursor-pointer" title="Return to previous editor position">Back to Pos</button>
            <button id="btn-diag-close" type="button" class="w-6 h-6 rounded-lg hover:bg-slate-100 flex items-center justify-center text-slate-500 cursor-pointer" aria-label="Close Diagnostics">
              <span class="material-symbols-outlined text-[16px]">close</span>
            </button>
          </div>
        </div>
        <div id="diag-counts-bar" class="flex items-center gap-2 text-[11px] font-medium">
          <span class="px-2 py-0.5 rounded bg-rose-50 text-rose-700 border border-rose-200">Errors: <strong id="diag-cnt-err">0</strong></span>
          <span class="px-2 py-0.5 rounded bg-amber-50 text-amber-700 border border-amber-200">Warnings: <strong id="diag-cnt-warn">0</strong></span>
          <span class="px-2 py-0.5 rounded bg-slate-50 text-slate-600 border border-slate-200">Info: <strong id="diag-cnt-info">0</strong></span>
        </div>
        <div id="diag-list-container" class="overflow-y-auto flex flex-col gap-2 pr-1 text-xs"></div>
      </section>

      <!-- ========================================================= -->
      <!-- FIND & REPLACE COMPACT FLOATING POPUP OVERLAY             -->
      <!-- ========================================================= -->
      <div id="findReplaceModal" class="scriptora-modal-overlay fixed inset-0 z-50 bg-black/25 backdrop-blur-2xs hidden flex">
        <div id="findReplaceCard" class="scriptora-modal-card bg-white border border-slate-200 rounded-2xl shadow-2xl p-4 w-full max-w-sm flex flex-col gap-3 animate-in fade-in zoom-in-95">
          <div class="flex items-center justify-between border-b border-slate-100 pb-2">
            <div class="flex items-center gap-1.5 font-bold text-slate-800 text-xs">
              <span class="material-symbols-outlined text-[17px] text-blue-600">find_replace</span>
              <span>Find & Replace</span>
            </div>
            <div class="flex items-center gap-2">
              <span id="findMatchesCount" class="text-[11px] font-mono text-slate-500">0 of 0</span>
              <button id="closeFindBtn" class="w-6 h-6 rounded-full hover:bg-slate-100 flex items-center justify-center text-slate-400 hover:text-slate-700 transition-colors" title="Close">
                <span class="material-symbols-outlined text-[16px]">close</span>
              </button>
            </div>
          </div>

          <!-- Find input -->
          <div class="flex items-center bg-slate-50 border border-slate-200 rounded-lg px-2.5 py-1.5 focus-within:border-blue-500 focus-within:bg-white transition-colors">
            <span class="material-symbols-outlined text-[16px] text-slate-400 mr-1.5">search</span>
            <input type="text" id="findInput" placeholder="Find text..." class="bg-transparent outline-none w-full text-xs text-slate-900" />
            <div class="flex items-center gap-0.5 ml-1">
              <button id="findPrevBtn" class="w-6 h-6 rounded hover:bg-slate-200 flex items-center justify-center text-slate-600" title="Previous match">
                <span class="material-symbols-outlined text-[16px]">keyboard_arrow_up</span>
              </button>
              <button id="findNextBtn" class="w-6 h-6 rounded hover:bg-slate-200 flex items-center justify-center text-slate-600" title="Next match">
                <span class="material-symbols-outlined text-[16px]">keyboard_arrow_down</span>
              </button>
            </div>
          </div>

          <!-- Replace input -->
          <div class="flex items-center bg-slate-50 border border-slate-200 rounded-lg px-2.5 py-1.5 focus-within:border-blue-500 focus-within:bg-white transition-colors">
            <span class="material-symbols-outlined text-[16px] text-slate-400 mr-1.5">edit</span>
            <input type="text" id="replaceInput" placeholder="Replace with..." class="bg-transparent outline-none w-full text-xs text-slate-900" />
          </div>

          <!-- Action buttons -->
          <div class="flex items-center justify-end gap-2 pt-1 border-t border-slate-100">
            <button id="replaceBtn" class="px-3 py-1.5 rounded-lg bg-slate-100 hover:bg-slate-200 text-slate-700 text-xs font-semibold active:scale-95 transition-all">Replace</button>
            <button id="replaceAllBtn" class="px-3 py-1.5 rounded-lg bg-blue-600 hover:bg-blue-700 text-white text-xs font-semibold shadow-xs active:scale-95 transition-all">Replace All</button>
          </div>
        </div>
      </div>

      <!-- ========================================================= -->
      <!-- CONTINUOUS A4-STYLE MULTI-PAGE SCREENPLAY WORKSPACE      -->
      <!-- Single vertical scroll container, Header stays fixed      -->
      <main id="editor-main-scroll" class="flex-1 w-full pb-10 sm:pb-16 overflow-y-auto min-h-0 flex flex-col items-center pt-1 sm:pt-3 bg-[#eceff3]">
        
        <!-- Document 1: Continuous A4 Sheets Container (Unified Screenplay Editing & Selection Surface) -->
        <div id="screenplay-stage" class="w-full max-w-5xl relative flex flex-col items-center">
          <div id="screenplay-pages-container" class="w-full max-w-5xl flex flex-col items-center gap-6 sm:gap-8 pt-1 sm:pt-3 pb-8 sm:pb-12 px-0 sm:px-4 outline-none" contenteditable="true" spellcheck="false" data-scene-numbers="${sceneNumbersEnabled ? 'on' : 'off'}">
            <div class="w-full flex items-center justify-center py-20 text-slate-400">
              <span class="material-symbols-outlined animate-spin text-[28px] mr-2">progress_activity</span>
              <span>Loading screenplay studio...</span>
            </div>
          </div>
          <div id="screenplay-chrome-overlay" aria-hidden="true"></div>
        </div>

        <!-- Document 2: Screenplay Title Page (Parallel document view as in reference) -->
        <div id="title-page-container" class="w-full max-w-5xl hidden flex flex-col items-center py-6 px-0 sm:px-4">
          <div class="screenplay-page-sheet screenplay-title-page-sheet bg-white shadow-md border border-slate-200/90 w-full max-w-[794px] min-h-[1123px] flex flex-col justify-between font-courier text-slate-900 rounded-md relative select-text" style="font-family: 'Courier Prime', 'Courier New', Courier, monospace; font-size: 12pt; line-height: 1.4;">
            <!-- Close Title Page button at top right -->
            <button id="btn-close-titlepage-sheet" type="button" class="absolute top-4 right-4 w-8 h-8 rounded-full bg-slate-100 hover:bg-slate-200 text-slate-500 hover:text-slate-800 flex items-center justify-center transition-all shadow-2xs cursor-pointer active:scale-95" title="Close Title Page (Return to Screenplay)" aria-label="Close Title Page">
              <span class="material-symbols-outlined text-[18px]">close</span>
            </button>
            
            <!-- Generous top whitespace (1/3 of the page) -->
            <div class="h-32 sm:h-44"></div>

            <!-- Centered Screenplay Title & Author Block (Horizontally centered relative to actual page) -->
            <div class="flex flex-col items-center text-center my-auto w-full" style="font-family: 'Courier Prime', 'Courier New', Courier, monospace; font-size: 12pt; line-height: 1.4;">
              <div id="tp-doc-title" contenteditable="true" spellcheck="false" class="tp-field w-full text-center uppercase outline-none focus:bg-blue-50/40 rounded px-2 py-0.5 transition-colors cursor-text select-text font-bold" data-placeholder="SCREENPLAY TITLE" style="font-family: 'Courier Prime', 'Courier New', Courier, monospace; font-size: 12pt; line-height: 1.4; color: #0f172a;"></div>
              
              <div class="my-6 w-full text-center">
                <div id="tp-doc-by" contenteditable="true" spellcheck="false" class="tp-field w-full text-center outline-none focus:bg-blue-50/40 rounded px-2 py-0.5 transition-colors cursor-text select-text" data-placeholder="Written by" style="font-family: 'Courier Prime', 'Courier New', Courier, monospace; font-size: 12pt; line-height: 1.4; color: #0f172a;">Written by</div>
              </div>

              <div id="tp-doc-author" contenteditable="true" spellcheck="false" class="tp-field w-full text-center outline-none focus:bg-blue-50/40 rounded px-2 py-0.5 transition-colors cursor-text select-text font-bold" data-placeholder="Author Name" style="font-family: 'Courier Prime', 'Courier New', Courier, monospace; font-size: 12pt; line-height: 1.4; color: #0f172a;"></div>
            </div>

            <!-- Bottom Left Contact Block (Positioned at 1.5 in left margin line) -->
            <div class="flex flex-col items-start text-left mt-auto pt-20 w-full" style="font-family: 'Courier Prime', 'Courier New', Courier, monospace; font-size: 12pt; line-height: 1.4;">
              <div id="tp-doc-phone" contenteditable="true" spellcheck="false" class="tp-field min-w-[220px] max-w-full text-left outline-none focus:bg-blue-50/40 rounded px-1 py-0.5 transition-colors cursor-text select-text" data-placeholder="Phone" style="font-family: 'Courier Prime', 'Courier New', Courier, monospace; font-size: 12pt; line-height: 1.4; color: #0f172a;"></div>
              <div id="tp-doc-email" contenteditable="true" spellcheck="false" class="tp-field min-w-[220px] max-w-full text-left outline-none focus:bg-blue-50/40 rounded px-1 py-0.5 transition-colors cursor-text select-text" data-placeholder="E-mail" style="font-family: 'Courier Prime', 'Courier New', Courier, monospace; font-size: 12pt; line-height: 1.4; color: #0f172a;"></div>
              <div id="tp-doc-address" contenteditable="true" spellcheck="false" class="tp-field min-w-[220px] max-w-full text-left outline-none focus:bg-blue-50/40 rounded px-1 py-0.5 transition-colors cursor-text select-text" data-placeholder="Address" style="font-family: 'Courier Prime', 'Courier New', Courier, monospace; font-size: 12pt; line-height: 1.4; color: #0f172a;"></div>
            </div>
          </div>
        </div>

      </main>

      <!-- Stationary Bottom Toolbar (Outside the paper, non-overlapping, with mobile pb-safe) -->
      <footer id="editor-telemetry-bar" class="w-full shrink-0 border-t border-slate-200/90 bg-white/95 backdrop-blur-md px-3 sm:px-6 py-2 pb-safe z-30 flex items-center justify-center select-none shadow-xs">
        <div class="w-full max-w-5xl flex flex-wrap items-center justify-between gap-2 text-slate-500 font-caption text-xs">
          <div class="flex items-center gap-2">
            <span class="flex items-center gap-1 font-mono">
              <span class="material-symbols-outlined text-[14px]">format_shapes</span>
              <span id="telemetry-font">Courier Prime 12pt</span>
            </span>
            <span>•</span>
            <span class="bg-slate-100 px-2 py-0.5 rounded text-slate-700 font-medium" id="tamilLangBadge">Tamil IME: Ready</span>
          </div>

          <!-- Professional A4 Document Zoom Controls -->
          <div class="flex items-center gap-1 bg-slate-100/90 p-0.5 rounded-lg border border-slate-200/80">
            <button id="btn-zoom-out" type="button" class="p-1 rounded hover:bg-white text-slate-600 hover:text-blue-600 transition-all cursor-pointer" title="Zoom Out">
              <span class="material-symbols-outlined text-[15px]">zoom_out</span>
            </button>
            <span id="label-zoom-level" class="text-[10px] font-mono font-semibold px-1 text-slate-700 min-w-[34px] text-center">100%</span>
            <button id="btn-zoom-in" type="button" class="p-1 rounded hover:bg-white text-slate-600 hover:text-blue-600 transition-all cursor-pointer" title="Zoom In">
              <span class="material-symbols-outlined text-[15px]">zoom_in</span>
            </button>
            <button id="btn-zoom-fit-width" type="button" class="px-1.5 py-0.5 text-[10px] font-medium rounded hover:bg-white text-slate-600 hover:text-blue-600 transition-all cursor-pointer hidden sm:inline-flex items-center gap-0.5" title="Fit Width">
              <span class="material-symbols-outlined text-[13px]">fit_screen</span>
              <span>Fit</span>
            </button>
            <button id="btn-zoom-reset" type="button" class="p-1 rounded hover:bg-white text-slate-600 hover:text-blue-600 transition-all cursor-pointer" title="Reset Zoom (100%)">
              <span class="material-symbols-outlined text-[15px]">restart_alt</span>
            </button>
          </div>

          <div class="flex items-center gap-2 font-mono">
            <span id="telemetry-page-count">Page 1 of 1</span>
            <span>•</span>
            <span id="telemetry-word-count">0 words</span>
          </div>
        </div>
      </footer>

      <!-- ========================================================= -->
      <!-- AUTOCOMPLETE POPUP (Anchor to active line)                -->
      <!-- ========================================================= -->
      <div id="editor-autocomplete-dropdown" class="fixed z-50 bg-white border border-slate-200/90 rounded-xl shadow-xl py-1 min-w-[220px] max-w-[calc(100vw-32px)] max-h-56 overflow-y-auto hidden text-xs font-mono select-none transition-all">
        <!-- Autocomplete items rendered here -->
      </div>

      <!-- ========================================================= -->
      <!-- THREE-DOT MENU MODAL / DRAWER (Section 21)                -->
      <!-- ========================================================= -->
      <div id="editorMoreMenuModal" class="scriptora-modal-overlay fixed inset-0 z-50 bg-black/40 backdrop-blur-2xs hidden flex">
        <div class="scriptora-modal-card w-full max-w-sm bg-white rounded-2xl shadow-2xl border border-slate-200 overflow-hidden flex flex-col animate-in fade-in zoom-in-95 duration-150">
          <div class="flex items-center justify-between px-4 py-3 border-b border-slate-100 bg-slate-50/70">
            <div class="flex items-center gap-2">
              <span class="material-symbols-outlined text-[18px] text-blue-600">construction</span>
              <h3 class="font-bold text-sm text-slate-900 font-heading">Screenplay Tools</h3>
            </div>
            <button id="closeMoreMenuBtn" class="w-7 h-7 rounded-full flex items-center justify-center text-slate-400 hover:bg-slate-200/60">
              <span class="material-symbols-outlined text-[18px]">close</span>
            </button>
          </div>

          <div class="p-3 divide-y divide-slate-100 text-xs overflow-y-auto max-h-[75vh]">
            
            <!-- DOCUMENT -->
            <div class="py-2 flex flex-col gap-1">
              <span class="text-[10px] font-bold text-slate-400 uppercase tracking-wider px-2">Document</span>
              <button id="menu-btn-title-page" class="w-full flex items-center gap-2.5 px-2.5 py-1.5 rounded-lg hover:bg-slate-100 text-slate-800 text-left">
                <span class="material-symbols-outlined text-[16px] text-slate-600">description</span>
                <span class="flex-1 font-medium">Title Page Editor</span>
                <span class="text-[10px] text-slate-400">Cover & Credits</span>
              </button>
              <button id="menu-btn-find-replace" class="w-full flex items-center gap-2.5 px-2.5 py-1.5 rounded-lg hover:bg-slate-100 text-slate-800 text-left">
                <span class="material-symbols-outlined text-[16px] text-slate-600">find_replace</span>
                <span class="flex-1 font-medium">Find / Replace</span>
                <span class="text-[10px] text-slate-400">Ctrl+F</span>
              </button>
            </div>

            <!-- VIEW & DISPLAY -->
            <div class="py-2 flex flex-col gap-1">
              <span class="text-[10px] font-bold text-slate-400 uppercase tracking-wider px-2">View & Display</span>
              <button id="menu-btn-focus-mode" class="w-full flex items-center gap-2.5 px-2.5 py-1.5 rounded-lg hover:bg-slate-100 text-slate-800 text-left">
                <span class="material-symbols-outlined text-[16px] text-slate-600">center_focus_strong</span>
                <span class="flex-1 font-medium">Toggle Focus Mode</span>
                <span id="menuFocusState" class="text-[10px] text-blue-600 font-semibold">Off</span>
              </button>
              <button id="menu-btn-go-page" class="w-full flex items-center gap-2.5 px-2.5 py-1.5 rounded-lg hover:bg-slate-100 text-slate-800 text-left">
                <span class="material-symbols-outlined text-[16px] text-slate-600">auto_stories</span>
                <span class="flex-1 font-medium">Go to Page...</span>
              </button>
            </div>

            <!-- PAGE MANAGEMENT -->
            <div class="py-2 flex flex-col gap-1">
              <span class="text-[10px] font-bold text-slate-400 uppercase tracking-wider px-2">Page Management</span>
              <button id="menu-btn-page-break" class="w-full flex items-center gap-2.5 px-2.5 py-1.5 rounded-lg hover:bg-slate-100 text-slate-800 text-left transition-colors">
                <span class="material-symbols-outlined text-[16px] text-blue-600">insert_page_break</span>
                <span class="flex-1 font-medium">Page Break</span>
                <span class="text-[10px] text-slate-400">Ctrl+Enter</span>
              </button>
              <button id="menu-btn-insert-page" class="w-full flex items-center gap-2.5 px-2.5 py-1.5 rounded-lg hover:bg-slate-100 text-slate-800 text-left transition-colors">
                <span class="material-symbols-outlined text-[16px] text-blue-600">note_add</span>
                <span class="flex-1 font-medium">Insert Page</span>
                <span class="text-[10px] text-slate-400">At Cursor</span>
              </button>
              <button id="menu-btn-page-before" class="w-full flex items-center gap-2.5 px-2.5 py-1.5 rounded-lg hover:bg-slate-100 text-slate-800 text-left transition-colors">
                <span class="material-symbols-outlined text-[16px] text-slate-600">arrow_upward</span>
                <span class="flex-1 font-medium">Add Page Before</span>
                <span class="text-[10px] text-slate-400">Prepend</span>
              </button>
              <button id="menu-btn-page-at-end" class="w-full flex items-center gap-2.5 px-2.5 py-1.5 rounded-lg hover:bg-slate-100 text-slate-800 text-left transition-colors">
                <span class="material-symbols-outlined text-[16px] text-slate-600">arrow_downward</span>
                <span class="flex-1 font-medium">Add Page at End</span>
                <span class="text-[10px] text-slate-400">Append</span>
              </button>
            </div>

            <!-- FORMAT / PAGE -->
            <div class="py-2 flex flex-col gap-1">
              <span class="text-[10px] font-bold text-slate-400 uppercase tracking-wider px-2">Format / Page</span>
              <button id="menu-btn-scene-numbers" class="w-full flex items-center gap-2.5 px-2.5 py-1.5 rounded-lg hover:bg-slate-100 text-slate-800 text-left">
                <span class="material-symbols-outlined text-[16px] text-slate-600">pin</span>
                <span class="flex-1 font-medium">Scene Numbering (Left side)</span>
                <span id="menuSceneNumState" class="text-[10px] text-blue-600 font-semibold">Enabled</span>
              </button>
              <button id="menu-btn-preferences" class="w-full flex items-center gap-2.5 px-2.5 py-1.5 rounded-lg hover:bg-slate-100 text-slate-800 text-left">
                <span class="material-symbols-outlined text-[16px] text-slate-600">tune</span>
                <span class="flex-1 font-medium">Editor Preferences</span>
                <span class="text-[10px] text-slate-400">Margins, Spacing</span>
              </button>
            </div>

            <!-- PROJECT -->
            <div class="py-2 flex flex-col gap-1">
              <span class="text-[10px] font-bold text-slate-400 uppercase tracking-wider px-2">Project</span>
              <button id="menu-btn-production" class="w-full flex items-center gap-2.5 px-2.5 py-1.5 rounded-lg hover:bg-slate-100 text-slate-800 text-left">
                <span class="material-symbols-outlined text-[16px] text-blue-600">movie</span>
                <span class="flex-1 font-medium">Production Telemetry</span>
              </button>
              <button id="menu-btn-export" class="w-full flex items-center gap-2.5 px-2.5 py-1.5 rounded-lg hover:bg-slate-100 text-slate-800 text-left">
                <span class="material-symbols-outlined text-[16px] text-blue-600">ios_share</span>
                <span class="flex-1 font-medium">Export Screenplay (PDF / FDX)</span>
              </button>
            </div>

            <!-- VERSION -->
            <div class="py-2 flex flex-col gap-1">
              <span class="text-[10px] font-bold text-slate-400 uppercase tracking-wider px-2">Versions</span>
              <button id="menu-btn-versions" class="w-full flex items-center gap-2.5 px-2.5 py-1.5 rounded-lg hover:bg-slate-100 text-slate-800 text-left">
                <span class="material-symbols-outlined text-[16px] text-blue-600">history</span>
                <span class="flex-1 font-medium">Version History</span>
              </button>
              <button id="menu-btn-compare" class="w-full flex items-center gap-2.5 px-2.5 py-1.5 rounded-lg hover:bg-slate-100 text-slate-800 text-left">
                <span class="material-symbols-outlined text-[16px] text-blue-600">compare_arrows</span>
                <span class="flex-1 font-medium">Compare Versions</span>
              </button>
            </div>

            <!-- LANGUAGE -->
            <div class="py-2 flex flex-col gap-1">
              <span class="text-[10px] font-bold text-slate-400 uppercase tracking-wider px-2">Language</span>
              <div class="grid grid-cols-3 gap-1 pt-1">
                <button class="lang-choice-btn py-1 rounded bg-blue-600 text-white font-semibold text-center" data-lang="EN">English</button>
                <button class="lang-choice-btn py-1 rounded bg-slate-100 text-slate-700 hover:bg-slate-200 text-center" data-lang="TA">தமிழ்</button>
                <button class="lang-choice-btn py-1 rounded bg-slate-100 text-slate-700 hover:bg-slate-200 text-center" data-lang="TL">Tanglish</button>
              </div>
            </div>

          </div>
        </div>
      </div>

      <!-- ========================================================= -->
      <!-- INSERT STORYBOARD IMAGE MODAL                             -->
      <!-- ========================================================= -->
      <div id="imageModal" class="scriptora-modal-overlay fixed inset-0 z-50 bg-black/40 backdrop-blur-2xs hidden flex">
        <div class="scriptora-modal-card bg-white border border-slate-200 rounded-2xl shadow-2xl p-4 w-full max-w-sm flex flex-col gap-3">
          <div class="flex items-center justify-between border-b border-slate-100 pb-2">
            <div class="flex items-center gap-1.5 font-bold text-slate-800 text-xs">
              <span class="material-symbols-outlined text-[18px] text-blue-600">image</span>
              <span>Insert Storyboard Image</span>
            </div>
            <button id="closeImageModal" class="w-6 h-6 rounded-full hover:bg-slate-100 flex items-center justify-center text-slate-400 hover:text-slate-700 transition-colors">
              <span class="material-symbols-outlined text-[16px]">close</span>
            </button>
          </div>

          <div class="flex flex-col gap-2.5">
            <!-- Quick Preset Visuals -->
            <div class="flex flex-col gap-1">
              <span class="text-[10px] font-bold text-slate-400 uppercase tracking-wider">Quick Visual Presets</span>
              <div class="grid grid-cols-3 gap-1.5" id="imgPresetsRow">
                <button type="button" class="img-preset-btn p-1 rounded-lg border border-slate-200 hover:border-blue-500 bg-slate-50 flex flex-col items-center gap-1 text-[10px] text-slate-600 transition-all cursor-pointer" data-url="https://images.unsplash.com/photo-1536440136628-849c177e76a1?w=800&auto=format&fit=crop&q=80" data-caption="INT. CUSTOMS OFFICE - Concept Lighting">
                  <img src="https://images.unsplash.com/photo-1536440136628-849c177e76a1?w=160&auto=format&fit=crop&q=60" class="w-full h-10 object-cover rounded pointer-events-none" />
                  <span class="truncate w-full text-center font-medium">Interior</span>
                </button>
                <button type="button" class="img-preset-btn p-1 rounded-lg border border-slate-200 hover:border-blue-500 bg-slate-50 flex flex-col items-center gap-1 text-[10px] text-slate-600 transition-all cursor-pointer" data-url="https://images.unsplash.com/photo-1518709268805-4e9042af9f23?w=800&auto=format&fit=crop&q=80" data-caption="EXT. INDUSTRIAL SECTOR - Wide Framing">
                  <img src="https://images.unsplash.com/photo-1518709268805-4e9042af9f23?w=160&auto=format&fit=crop&q=60" class="w-full h-10 object-cover rounded pointer-events-none" />
                  <span class="truncate w-full text-center font-medium">Exterior</span>
                </button>
                <button type="button" class="img-preset-btn p-1 rounded-lg border border-slate-200 hover:border-blue-500 bg-slate-50 flex flex-col items-center gap-1 text-[10px] text-slate-600 transition-all cursor-pointer" data-url="https://images.unsplash.com/photo-1485846234645-a62644f84728?w=800&auto=format&fit=crop&q=80" data-caption="CHARACTER FOCUS - High Tension Beat">
                  <img src="https://images.unsplash.com/photo-1485846234645-a62644f84728?w=160&auto=format&fit=crop&q=60" class="w-full h-10 object-cover rounded pointer-events-none" />
                  <span class="truncate w-full text-center font-medium">Character</span>
                </button>
              </div>
            </div>

            <div class="flex items-center gap-2 my-0.5">
              <div class="h-[1px] bg-slate-200 flex-1"></div>
              <span class="text-[10px] text-slate-400 font-medium">OR CUSTOM IMAGE</span>
              <div class="h-[1px] bg-slate-200 flex-1"></div>
            </div>

            <label class="text-[11px] font-semibold text-slate-600">Image URL</label>
            <input type="url" id="imgUrlInput" placeholder="https://example.com/storyboard.jpg" class="w-full text-xs px-2.5 py-1.5 rounded-lg border border-slate-200 outline-none focus:border-blue-500 bg-slate-50" />
            
            <label class="flex items-center justify-center gap-1.5 px-3 py-2 rounded-lg border border-dashed border-slate-300 hover:border-blue-500 hover:bg-blue-50/50 cursor-pointer text-xs text-slate-600 transition-all">
              <span class="material-symbols-outlined text-[18px] text-blue-600">cloud_upload</span>
              <span id="imgUploadLabel">Choose local image...</span>
              <input type="file" id="imgFileInput" accept="image/*" class="hidden" />
            </label>

            <!-- Preview box -->
            <div id="imgPreviewContainer" class="hidden w-full h-24 rounded-lg bg-slate-100 overflow-hidden relative border border-slate-200">
              <img id="imgPreviewThumb" src="" alt="Preview" class="w-full h-full object-cover" />
              <button type="button" id="clearImgPreviewBtn" class="absolute top-1 right-1 w-5 h-5 rounded-full bg-slate-900/70 text-white flex items-center justify-center text-[10px]">✕</button>
            </div>

            <label class="text-[11px] font-semibold text-slate-600 mt-0.5">Caption (optional)</label>
            <input type="text" id="imgCaptionInput" placeholder="Scene visual concept..." class="w-full text-xs px-2.5 py-1.5 rounded-lg border border-slate-200 outline-none focus:border-blue-500 bg-slate-50" />
          </div>

          <div class="flex items-center justify-end gap-2 pt-2 border-t border-slate-100">
            <button id="cancelImageBtn" class="px-3.5 py-1.5 rounded-lg text-slate-600 hover:bg-slate-100 text-xs font-medium">Cancel</button>
            <button id="insertImageBtn" class="px-4 py-1.5 rounded-lg bg-blue-600 hover:bg-blue-700 text-white text-xs font-semibold shadow-xs">Insert</button>
          </div>
        </div>
      </div>

      <!-- ========================================================= -->
      <!-- EDITOR PREFERENCES MODAL                                  -->
      <!-- ========================================================= -->
      <div id="preferencesModal" class="scriptora-modal-overlay fixed inset-0 z-50 bg-black/50 backdrop-blur-sm hidden flex">
        <div class="scriptora-modal-card w-full max-w-md bg-white rounded-2xl shadow-2xl flex flex-col overflow-hidden border border-slate-200">
          <div class="flex items-center justify-between px-5 py-3.5 border-b border-slate-100 bg-slate-50/70">
            <div class="flex items-center gap-2">
              <div class="w-8 h-8 rounded-full bg-blue-50 text-blue-600 flex items-center justify-center">
                <span class="material-symbols-outlined text-[20px]">tune</span>
              </div>
              <h3 class="font-heading font-bold text-base text-slate-900">Editor Preferences</h3>
            </div>
            <button id="closePrefModal" class="w-8 h-8 rounded-full flex items-center justify-center text-slate-400 hover:bg-slate-100">
              <span class="material-symbols-outlined text-[20px]">close</span>
            </button>
          </div>

          <div class="p-5 flex flex-col gap-4 overflow-y-auto text-xs">
            <label class="flex items-center justify-between p-2.5 rounded-xl border border-slate-200 hover:bg-slate-50 cursor-pointer">
              <div class="flex flex-col">
                <span class="font-semibold text-slate-800">Smart Formatting Automation</span>
                <span class="text-[11px] text-slate-500">Auto Enter/Tab flow between Scene, Action, Character & Dialogue</span>
              </div>
              <input type="checkbox" id="prefSmartFormat" checked class="w-4 h-4 accent-blue-600 rounded">
            </label>

            <label class="flex items-center justify-between p-2.5 rounded-xl border border-slate-200 hover:bg-slate-50 cursor-pointer">
              <div class="flex flex-col">
                <span class="font-semibold text-slate-800">Show Scene Numbers</span>
                <span class="text-[11px] text-slate-500">Display automatic scene numbers on the LEFT side</span>
              </div>
              <input type="checkbox" id="prefSceneNumbers" checked class="w-4 h-4 accent-blue-600 rounded">
            </label>

            <div class="flex flex-col gap-1.5">
              <label class="font-semibold text-slate-700">Line Spacing</label>
              <select id="prefLineSpacing" class="bg-slate-50 border border-slate-200 rounded-lg px-3 py-1.5 text-xs text-slate-900 outline-none">
                <option value="1.0">Single (1.0)</option>
                <option value="1.5" selected>Standard (1.5)</option>
                <option value="2.0">Double (2.0)</option>
              </select>
            </div>

            <div class="flex flex-col gap-1.5">
              <label class="font-semibold text-slate-700">Editor Typography Font Size</label>
              <select id="prefFontSize" class="bg-slate-50 border border-slate-200 rounded-lg px-3 py-1.5 text-xs text-slate-900 outline-none">
                <option value="12pt" selected>Courier Prime 12pt (Industry Standard)</option>
                <option value="14pt">Courier Prime 14pt (Large Readability)</option>
              </select>
            </div>
          </div>

          <div class="px-5 py-3 bg-slate-50 border-t border-slate-100 flex items-center justify-end gap-2">
            <button id="savePrefBtn" class="px-4 py-2 rounded-lg bg-blue-600 text-white text-xs font-semibold shadow-xs hover:bg-blue-700">Apply Settings</button>
          </div>
        </div>
      </div>

      <!-- ========================================================= -->
      <!-- EXPORT MODAL                                              -->
      <!-- ========================================================= -->
      <div id="exportModal" class="scriptora-modal-overlay fixed inset-0 z-50 bg-black/50 backdrop-blur-sm hidden flex">
        <div class="scriptora-modal-card w-full sm:max-w-md bg-white rounded-2xl shadow-xl flex flex-col overflow-hidden">
          <div class="flex items-center justify-between px-5 py-3.5 border-b border-slate-100">
            <div class="flex items-center gap-2">
              <div class="w-8 h-8 rounded-full bg-blue-50 text-blue-600 flex items-center justify-center">
                <span class="material-symbols-outlined text-[20px]">ios_share</span>
              </div>
              <div>
                <h3 class="font-heading font-bold text-base text-slate-900 leading-tight">Export Screenplay</h3>
                <p class="text-[11px] text-slate-500 mt-0.5">${script.title} · ${script.draft || 'Draft 1.0'}</p>
              </div>
            </div>
            <button id="closeExportModal" aria-label="Close export dialog" class="w-8 h-8 rounded-full flex items-center justify-center text-slate-400 hover:bg-slate-100">
              <span class="material-symbols-outlined text-[20px]">close</span>
            </button>
          </div>

          <div class="p-5 flex flex-col gap-4 overflow-y-auto">
            <div class="flex flex-col gap-1.5">
              <label for="exportFormatSelect" class="text-xs font-semibold text-slate-700">Export Format</label>
              <div class="relative">
                <select id="exportFormatSelect" class="w-full bg-slate-50 border border-slate-200 rounded-lg px-3 py-2 text-sm text-slate-900 outline-none focus:border-blue-600 cursor-pointer">
                  <option value="pdf">PDF Document (.pdf) - Industry Standard</option>
                  <option value="fdx">Final Draft (.fdx)</option>
                  <option value="fountain">Fountain (.fountain)</option>
                  <option value="docx">Microsoft Word (.docx)</option>
                  <option value="txt">Plain Text Screenplay (.txt)</option>
                </select>
              </div>
            </div>

            <div class="flex flex-col gap-2.5 pt-1">
              <p class="text-xs font-semibold text-slate-700">Screenplay Options</p>
              <label class="flex items-center gap-2.5 cursor-pointer text-xs text-slate-700">
                <input type="checkbox" id="optSceneNumbers" checked class="w-4 h-4 accent-blue-600 rounded">
                <span>Include scene numbers (18, 19, etc.)</span>
              </label>
              <label class="flex items-center gap-2.5 cursor-pointer text-xs text-slate-700">
                <input type="checkbox" id="optTitlePage" checked class="w-4 h-4 accent-blue-600 rounded">
                <span>Include title page & metadata</span>
              </label>
              <label class="flex items-center gap-2.5 cursor-pointer text-xs text-slate-700">
                <input type="checkbox" id="optRevisionInfo" checked class="w-4 h-4 accent-blue-600 rounded">
                <span>Include revision information & date</span>
              </label>
            </div>

            <!-- Page-Related Export Settings -->
            <div class="flex flex-col gap-2 pt-2 border-t border-slate-100">
              <p class="text-xs font-semibold text-slate-700">Page Export Settings</p>
              
              <!-- Page Range -->
              <div class="flex flex-col gap-1.5">
                <label for="exportPageRangeSelect" class="text-[11px] font-medium text-slate-600">Page Range</label>
                <div class="flex items-center gap-2">
                  <select id="exportPageRangeSelect" class="flex-1 bg-slate-50 border border-slate-200 rounded-lg px-2.5 py-1.5 text-xs text-slate-800 outline-none focus:border-blue-600 cursor-pointer">
                    <option value="all">All Pages</option>
                    <option value="current">Current Page Only</option>
                    <option value="custom">Custom Range...</option>
                  </select>
                  <input type="text" id="exportCustomRangeInput" placeholder="e.g. 1-3, 5" class="hidden w-28 bg-slate-50 border border-slate-200 rounded-lg px-2.5 py-1.5 text-xs text-slate-800 outline-none focus:border-blue-600 font-mono" />
                </div>
              </div>

              <!-- Page Options Checkboxes -->
              <label class="flex items-center gap-2.5 cursor-pointer text-xs text-slate-700">
                <input type="checkbox" id="optPageNumbers" checked class="w-4 h-4 accent-blue-600 rounded">
                <span>Include page headers & numbers (Top Right)</span>
              </label>
              <label class="flex items-center gap-2.5 cursor-pointer text-xs text-slate-700">
                <input type="checkbox" id="optPreservePageBreaks" checked class="w-4 h-4 accent-blue-600 rounded">
                <span>Preserve explicit page breaks</span>
              </label>
              <label class="flex items-center gap-2.5 cursor-pointer text-xs text-slate-700">
                <input type="checkbox" id="optStandardMargins" checked class="w-4 h-4 accent-blue-600 rounded">
                <span>Standard Writers Guild A4 margins (1.5" Left, 1.0" Right)</span>
              </label>
              <label class="flex items-center gap-2.5 cursor-pointer text-xs text-slate-700">
                <input type="checkbox" id="optEmptyPageFirst" class="w-4 h-4 accent-blue-600 rounded">
                <span>Add an empty page at the beginning (First page)</span>
              </label>
              <label class="flex items-center gap-2.5 cursor-pointer text-xs text-slate-700">
                <input type="checkbox" id="optEmptyPageLast" class="w-4 h-4 accent-blue-600 rounded">
                <span>Add an empty page at the end (Last page)</span>
              </label>
            </div>

            <div id="exportProgressArea" class="hidden flex flex-col gap-2 p-3 bg-slate-50 rounded-lg border border-slate-100">
              <div class="flex items-center gap-2 text-xs font-medium text-slate-800" id="exportStatusLabel">
                <span class="material-symbols-outlined text-[18px] animate-spin text-blue-600">progress_activity</span>
                <span id="exportStatusText">Preparing screenplay...</span>
              </div>
              <div class="w-full bg-slate-200 h-1.5 rounded-full overflow-hidden">
                <div id="exportProgressBar" class="bg-blue-600 h-full transition-all duration-300 w-1/3"></div>
              </div>
            </div>
          </div>

          <div class="px-5 py-3 bg-slate-50 border-t border-slate-100 flex items-center justify-end gap-2">
            <button id="cancelExportBtn" class="px-3.5 py-1.5 rounded-lg text-slate-600 hover:bg-slate-100 text-xs font-medium">Cancel</button>
            <button id="startExportBtn" class="px-4 py-2 rounded-lg bg-blue-600 text-white text-xs font-semibold flex items-center gap-1.5 shadow-xs hover:bg-blue-700">
              <span class="material-symbols-outlined text-[18px]">file_download</span>
              <span>Export</span>
            </button>
          </div>
        </div>
      </div>

      <!-- ========================================================= -->
      <!-- VERSIONS MODAL                                            -->
      <!-- ========================================================= -->
      <div id="versionsModal" class="scriptora-modal-overlay fixed inset-0 z-50 bg-black/50 backdrop-blur-sm hidden flex">
        <div class="scriptora-modal-card w-full sm:max-w-lg bg-white rounded-2xl shadow-xl flex flex-col overflow-hidden">
          <div class="flex items-center justify-between px-5 py-3.5 border-b border-slate-100">
            <div class="flex items-center gap-2">
              <div class="w-8 h-8 rounded-full bg-blue-50 text-blue-600 flex items-center justify-center">
                <span class="material-symbols-outlined text-[20px]">history</span>
              </div>
              <div>
                <h3 class="font-heading font-bold text-base text-slate-900 leading-tight">Versions & History</h3>
                <p class="text-[11px] text-slate-500 mt-0.5">${script.title}</p>
              </div>
            </div>
            <button id="closeVersionsModal" class="w-8 h-8 rounded-full flex items-center justify-center text-slate-400 hover:bg-slate-100">
              <span class="material-symbols-outlined text-[20px]">close</span>
            </button>
          </div>

          <div class="px-5 py-2.5 bg-slate-50 border-b border-slate-100 flex items-center justify-between gap-2">
            <button id="openNewVersionPrompt" class="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-blue-600 text-white text-xs font-semibold shadow-xs hover:bg-blue-700">
              <span class="material-symbols-outlined text-[16px]">add</span>
              <span>Create New Version</span>
            </button>
            <button id="openCompareBtn" class="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-slate-200 hover:bg-slate-300 text-slate-800 text-xs font-medium transition-colors">
              <span class="material-symbols-outlined text-[16px]">compare_arrows</span>
              <span>Compare Versions</span>
            </button>
          </div>

          <div class="p-4 overflow-y-auto flex flex-col gap-2.5 max-h-[420px]" id="versionsListContainer">
            <!-- Versions rendered dynamically -->
          </div>
        </div>
      </div>

      <!-- ========================================================= -->
      <!-- NEW VERSION SNAPSHOT MODAL                                -->
      <!-- ========================================================= -->
      <div id="newVersionModal" class="scriptora-modal-overlay fixed inset-0 z-50 bg-black/60 backdrop-blur-sm hidden flex">
        <div class="scriptora-modal-card w-full max-w-sm bg-white rounded-2xl shadow-xl flex flex-col overflow-hidden">
          <div class="flex items-center justify-between px-4 py-3 border-b border-slate-100">
            <h3 class="font-bold text-sm text-slate-900">Create New Version Snapshot</h3>
            <button id="closeNewVersionModal" class="w-7 h-7 rounded-full flex items-center justify-center text-slate-400 hover:bg-slate-100">
              <span class="material-symbols-outlined text-[18px]">close</span>
            </button>
          </div>
          <div class="p-4 flex flex-col gap-3">
            <div class="flex flex-col gap-1">
              <label class="text-[11px] font-semibold text-slate-700">Version Label</label>
              <input type="text" id="newVersionNameInput" value="Draft 2.0" class="bg-slate-50 border border-slate-200 rounded-lg px-3 py-1.5 text-xs text-slate-900 focus:outline-none focus:border-blue-600">
            </div>
            <div class="flex flex-col gap-1">
              <label class="text-[11px] font-semibold text-slate-700">Snapshot Notes</label>
              <textarea id="newVersionNotesInput" rows="2" placeholder="e.g. Approved revision after studio table read..." class="bg-slate-50 border border-slate-200 rounded-lg px-3 py-1.5 text-xs text-slate-900 focus:outline-none focus:border-blue-600 resize-none"></textarea>
            </div>
          </div>
          <div class="px-4 py-2.5 bg-slate-50 border-t border-slate-100 flex justify-end gap-2">
            <button id="cancelNewVersionBtn" class="px-3 py-1 rounded-lg text-slate-600 text-xs">Cancel</button>
            <button id="saveNewVersionBtn" class="px-3.5 py-1.5 rounded-lg bg-blue-600 text-white text-xs font-semibold shadow-xs hover:bg-blue-700">Create Snapshot</button>
          </div>
        </div>
      </div>

      <!-- ========================================================= -->
      <!-- COMPARE / DIFF MODAL                                      -->
      <!-- ========================================================= -->
      <div id="compareModal" class="scriptora-modal-overlay fixed inset-0 z-50 bg-black/60 backdrop-blur-sm hidden flex">
        <div class="scriptora-modal-card w-full sm:max-w-2xl bg-white rounded-2xl shadow-xl flex flex-col overflow-hidden">
          <div class="flex items-center justify-between px-5 py-3 border-b border-slate-100">
            <div class="flex items-center gap-2">
              <div class="w-8 h-8 rounded-full bg-blue-50 text-blue-600 flex items-center justify-center">
                <span class="material-symbols-outlined text-[20px]">compare_arrows</span>
              </div>
              <div>
                <h3 class="font-bold text-base text-slate-900 leading-tight">Semantic Script Diff</h3>
                <p class="text-[11px] text-slate-500 mt-0.5">${script.title} · ${script.draft || 'Current Draft'}</p>
              </div>
            </div>
            <button id="closeCompareModal" class="w-8 h-8 rounded-full flex items-center justify-center text-slate-400 hover:bg-slate-100">
              <span class="material-symbols-outlined text-[20px]">close</span>
            </button>
          </div>

          <div class="p-6 text-center text-xs text-slate-500">
            Save at least two version snapshots to inspect line-by-line additions, deletions, and dialogue revisions.
          </div>

          <div class="px-5 py-3 bg-slate-50 border-t border-slate-100 flex items-center justify-between">
            <span class="text-xs text-slate-500">Filtered by screenplay semantic blocks</span>
            <button id="closeCompareBtn2" class="px-4 py-1.5 rounded-lg bg-slate-200 hover:bg-slate-300 text-slate-800 text-xs font-semibold">Done</button>
          </div>
        </div>
      </div>

    </div>
  `;
}

// =========================================================================
// =========================================================================
// HIERARCHICAL NAVIGATION STACK & EVENTS (Prompts 23, 23A, 23B)
// =========================================================================
export function pushEditorSubView({ id, name, close, restore }) {
  try {
    window.history.pushState({ editorSubViewId: id, editorSubViewName: name }, '');
  } catch (err) {}
  editorNavStack.push({ id, name, close, restore });
}

export function closeEditorSubViewByName(id) {
  const idx = editorNavStack.findIndex(item => item.id === id);
  if (idx !== -1) {
    if (idx === editorNavStack.length - 1) {
      const top = editorNavStack.pop();
      if (top && typeof top.close === 'function') top.close();
      const parent = editorNavStack[editorNavStack.length - 1];
      if (parent && typeof parent.restore === 'function') parent.restore();
    } else {
      const removed = editorNavStack.splice(idx, 1)[0];
      if (removed && typeof removed.close === 'function') removed.close();
    }
    try {
      window.history.back();
    } catch (e) {}
  }
}

export function handleEditorBack() {
  if (activeDocumentTab === 'titlepage') {
    closeTitlePageDoc();
    return true;
  }
  if (editorNavStack.length > 0) {
    const top = editorNavStack.pop();
    if (top && typeof top.close === 'function') {
      top.close();
    }
    const parent = editorNavStack[editorNavStack.length - 1];
    if (parent && typeof parent.restore === 'function') {
      parent.restore();
    }
    return true; // Successfully closed one hierarchy level; keep editor open!
  }
  return false; // Root editor reached; proceed to workspace
}

// =========================================================================
// ATTACH EDITOR EVENTS & PROFESSIONAL LOGIC
// =========================================================================
export async function attachEditorEvents(scriptId, navigate) {
  // Clear any existing stack on clean session enter
  currentEditorScriptId = scriptId;
  editorNavStack.length = 0;

  const editorBackHandler = () => {
    hideAutocomplete();
    const rogueAc = document.getElementById('editor-autocomplete-dropdown');
    if (rogueAc) rogueAc.remove();

    if (activeDocumentTab === 'titlepage') {
      closeTitlePageDoc();
      return true;
    }
    if (editorNavStack.length > 0) {
      return handleEditorBack();
    }
    if (canEditScreenplay && hasUnsavedChanges && typeof window.__scriptoraEditorBeforeLeave === 'function') {
      const targetDest = window.scriptoraRouter?.getRouteFallback?.(`/editor/${scriptId}`) || '/workspace';
      return window.__scriptoraEditorBeforeLeave(() => {
        if (window.scriptoraRouter) {
          window.scriptoraRouter._bypassLeaveGuard = true;
          try {
            window.scriptoraRouter.navigate(targetDest, true);
          } finally {
            window.scriptoraRouter._bypassLeaveGuard = false;
          }
        } else {
          navigate(targetDest);
        }
      });
    }
    return false;
  };

  // Intercept browser Back & phone system Back gestures via router popstate hook
  window.__scriptoraEditorPopstate = (_ev, poppedDest = null) => {
    hideAutocomplete();
    const rogueAc = document.getElementById('editor-autocomplete-dropdown');
    if (rogueAc) rogueAc.remove();

    if (activeDocumentTab === 'titlepage') {
      closeTitlePageDoc();
      window.history.pushState({ ...(window.history.state || {}), scriptoraPath: `/editor/${scriptId}` }, '', `#/editor/${scriptId}`);
      return true;
    }
    if (editorNavStack.length > 0) {
      const handled = handleEditorBack();
      if (handled) {
        window.history.pushState({ ...(window.history.state || {}), scriptoraPath: `/editor/${scriptId}` }, '', `#/editor/${scriptId}`);
        return true;
      }
    }
    if (canEditScreenplay && hasUnsavedChanges && typeof window.__scriptoraEditorBeforeLeave === 'function') {
      const dest = poppedDest || window.scriptoraRouter?.getRouteFallback?.(`/editor/${scriptId}`) || '/workspace';
      // Restore editor URL immediately so Cancel leaves browser history intact.
      const editorHashUrl = `#/editor/${scriptId}`;
      window.history.pushState({ ...(window.history.state || {}), scriptoraPath: `/editor/${scriptId}` }, '', editorHashUrl);
      window.__scriptoraEditorBeforeLeave(() => {
        if (window.scriptoraRouter) {
          window.scriptoraRouter._bypassLeaveGuard = true;
          try {
            window.scriptoraRouter.navigate(dest, true);
          } finally {
            window.scriptoraRouter._bypassLeaveGuard = false;
          }
        } else {
          navigate(dest);
        }
      });
      return true;
    }
    return false;
  };

  if (window.scriptoraRouter) {
    window.scriptoraRouter.registerBackHandler(editorBackHandler);
  }

  // 1. Back button (Uses Hierarchical Stack: closes subview/tab first, only leaves at root)
  const onSyncResolved = (ev) => {
    const det = ev?.detail || {};
    if (det.scriptId === scriptId && !hasUnsavedChanges) {
      updateSaveStatus(det.isProposalPending ? 'Saved · Awaiting Owner Review' : 'Saved');
    }
  };
  window.addEventListener('scriptora:sync-resolved', onSyncResolved);

  const backBtn = document.getElementById('editor-back-btn');
  if (backBtn) {
    backBtn.onclick = (e) => {
      e?.preventDefault();
      e?.stopPropagation();
      hideAutocomplete();
      document.querySelectorAll('#editor-autocomplete-dropdown, .scriptora-popup').forEach(el => {
        try { el.remove(); } catch (_) {}
      });
      if (window.scriptoraRouter) {
        window.scriptoraRouter.back('/workspace');
      } else {
        if (!editorBackHandler()) {
          navigate('/workspace');
        }
      }
    };
  }

  // Review & History independent popups from Editor secondary toolbar (attach immediately before async load)
  const editorReviewBtn = document.getElementById('btn-editor-review');
  const editorHistoryBtn = document.getElementById('btn-editor-history');
  const resolveEditorScriptObj = () => currentScreenplay || (store.state.scripts || []).find(s => s.id === scriptId) || { id: scriptId, title: 'Screenplay' };
  if (editorReviewBtn) {
    editorReviewBtn.onclick = () => openReviewPopup({ scriptId, activeScript: resolveEditorScriptObj(), navigate });
  }
  if (editorHistoryBtn) {
    editorHistoryBtn.onclick = () => openHistoryPopup({ scriptId, activeScript: resolveEditorScriptObj(), navigate });
  }
  setupEditorCollabIndicators(scriptId);

  // 2. Ensure E2EE key unwrapped on this device before loading screenplay
  const e2eeKeyState = await api.ensureE2EEScreenplayKey(scriptId, store.state.currentUser).catch(() => ({ enabled: false, hasKey: false }));
  const isE2EEEnabledForScript = Boolean(e2eeKeyState?.enabled);

  // Load Screenplay Model
  currentScreenplay = await api.getScreenplay(scriptId);
  try {
    const editorParams = new URLSearchParams(window.location.search || '');
    const requestedDraftId = editorParams.get('draftId');
    let targetDraftId = requestedDraftId;
    if (!targetDraftId) {
      const propListRes = await api.getProposals(scriptId).catch(() => null);
      if (propListRes?.role === 'Editor' && Array.isArray(propListRes.proposals)) {
        const activeProposal = propListRes.proposals.find(p => p.status === 'pending' || p.status === 'draft');
        if (activeProposal?.id) targetDraftId = activeProposal.id;
      }
    }
    if (targetDraftId) {
      const dRes = await api.getProposalDetail(scriptId, targetDraftId).catch(() => null);
      if ((dRes?.proposal?.status === 'pending' || dRes?.proposal?.status === 'draft') && Array.isArray(dRes?.proposal?.payload?.scenes)) {
        currentScreenplay = { ...currentScreenplay, ...dRes.proposal.payload, id: scriptId, revision: dRes.proposal.baseRevision || currentScreenplay?.revision };
      }
    }
  } catch (_) {}
  if (currentScreenplay && (!currentScreenplay.id || currentScreenplay.id === 'undefined' || currentScreenplay.id === 'null')) {
    currentScreenplay.id = scriptId;
  }
  if (currentScreenplay?.scenes) {
    currentScreenplay.scenes.forEach(sc => {
      if (sc.blocks) {
        sc.blocks.forEach(b => {
          if (b.content) b.content = cleanScreenplayContent(b.content);
          if (b.char1) b.char1 = cleanScreenplayContent(b.char1);
          if (b.dia1) b.dia1 = cleanScreenplayContent(b.dia1);
          if (b.char2) b.char2 = cleanScreenplayContent(b.char2);
          if (b.dia2) b.dia2 = cleanScreenplayContent(b.dia2);
        });
      }
    });
  }

  // Safeguard: Ensure screenplay has no random/placeholder content
  if (currentScreenplay) {
    const hasRandom = (currentScreenplay.scenes || []).some(sc => {
      const s = (sc.slugline || '').toUpperCase();
      if (s.includes("WRITER'S ROOM") || s.includes("STUDIO - DAY") || s.includes("NEW SCENE - DAY")) return true;
      return (sc.blocks || []).some(b => {
        const c = b.content || '';
        return c.includes("Sunlight cuts through dust motes") ||
               c.includes("A blank script page waits") ||
               c.includes("Type your screenplay action here");
      });
    });
    if (hasRandom) {
      currentScreenplay.scenes = [
        {
          id: 'scene-1',
          number: 1,
          slugline: '',
          blocks: [{ id: `b-${Date.now()}-1`, type: 'scene', content: '' }]
        }
      ];
      currentScreenplay.wordCount = 0;
      api.saveScreenplay(scriptId, currentScreenplay);
    }
  }

  if (currentScreenplay) {
    lastSyncedBaseScreenplay = JSON.parse(JSON.stringify({ scenes: currentScreenplay.scenes || [], title: currentScreenplay.title || '' }));
  }
  renderScreenplayPages();
  populateNavigators();
  resetUndoRedoHistory();

  // Synchronize dynamic script title and draft tag immediately with actual loaded screenplay
  if (currentScreenplay) {
    const titleEl = document.getElementById('editor-script-title');
    if (titleEl && currentScreenplay.title) {
      titleEl.textContent = currentScreenplay.title;
    }
    const docTabTitle = document.getElementById('doc-tab-title-label');
    if (docTabTitle && currentScreenplay.title) {
      docTabTitle.textContent = currentScreenplay.title;
    }
    const versionTag = document.getElementById('currentVersionTag');
    if (versionTag && currentScreenplay.draft) {
      versionTag.textContent = currentScreenplay.draft;
    }
  }

  // Screenplay permissions & role enforcement (fail closed if lookup fails)
  try {
    const userPerms = await api.getUserPermissions(scriptId);
    if (userPerms && !userPerms.permissionLookupFailed && userPerms.role) {
      currentUserRole = userPerms.role;
      canEditScreenplay = userPerms.permissions ? Boolean(userPerms.permissions['screenplay.edit']) : false;
    } else {
      currentUserRole = 'Read-Only';
      canEditScreenplay = false;
    }
  } catch {
    canEditScreenplay = false;
    currentUserRole = 'Read-Only';
  }
  // Role-based autosave default with per-user & per-screenplay preference persistence.
  // Owner defaults ON when no preference exists; Collaborator defaults OFF when no preference exists.
  const autoSaveUid = store.state.currentUser?.id || store.state.currentUser?.uid || 'anon';
  const autoSavePrefKey = buildAutoSavePrefKey(autoSaveUid, scriptId);
  let autoSaveToggledInSession = false;

  const applyAutoSaveUi = (enabled) => {
    const dotEl = document.getElementById('autosave-dot');
    const lblEl = document.getElementById('autosave-toggle-label');
    const btnEl = document.getElementById('btn-toggle-autosave');
    if (dotEl) dotEl.className = `w-1.5 h-1.5 rounded-full ${enabled ? 'bg-emerald-500 animate-pulse' : 'bg-slate-400'}`;
    if (lblEl) lblEl.textContent = enabled ? 'Auto' : 'Off';
    if (btnEl) btnEl.title = `Toggle Auto-save (Current: ${enabled ? 'ON' : 'OFF'})`;
  };

  if (isLocalMode()) {
    const cachedScriptPref = localRepo.getCachedAutoSaveForScript(autoSaveUid, scriptId);
    const legacyLocalPref = cachedScriptPref === null && currentUserRole === 'Owner'
      ? localRepo.getCachedAutoSave()
      : cachedScriptPref;
    autoSaveEnabled = resolveInitialAutoSave({ role: currentUserRole, storedValue: legacyLocalPref });
    localRepo.getAutoSavePreferenceForScript(autoSaveUid, scriptId).then(persisted => {
      if (autoSaveToggledInSession || currentEditorScriptId !== scriptId) return;
      if (persisted !== null && persisted !== autoSaveEnabled) {
        autoSaveEnabled = persisted;
        applyAutoSaveUi(autoSaveEnabled);
      }
    }).catch(() => {});
  } else {
    try {
      const savedPref = localStorage.getItem(autoSavePrefKey);
      autoSaveEnabled = resolveInitialAutoSave({ role: currentUserRole, storedValue: savedPref });
    } catch (_) {
      autoSaveEnabled = resolveInitialAutoSave({ role: currentUserRole, storedValue: null });
    }
  }
  applyAutoSaveUi(autoSaveEnabled);
  window.__scriptoraMarkAutoSaveToggled = () => { autoSaveToggledInSession = true; };

  // E2EE key-missing notice or non-Owner export & capture deterrence policy
  if (isE2EEEnabledForScript && !e2eeKeyState?.hasKey && !isLocalMode()) {
    canEditScreenplay = false;
    showToast('E2EE is enabled for this screenplay, but your device does not have the unwrapped key yet. Ask the Owner to open Collaborators.', 'warning');
  }
  // Export is strictly Owner-only (regardless of E2EE state)
  if (currentUserRole !== 'Owner') {
    const expBtn = document.getElementById('exportModalBtn');
    const menuExpBtn = document.getElementById('menu-btn-export');
    [expBtn, menuExpBtn].forEach(b => {
      if (b) {
        b.setAttribute('aria-disabled', 'true');
        b.classList.add('opacity-50');
        b.title = 'Export is restricted for collaborators. Please ask the screenplay Owner to export.';
      }
    });
  }

  // If user role does not have edit permission, display read-only indicator
  if (!canEditScreenplay) {
    const mainContainer = document.querySelector('main');
    if (mainContainer && !document.getElementById('editor-readonly-banner')) {
      const banner = document.createElement('div');
      banner.id = 'editor-readonly-banner';
      banner.className = 'w-full bg-amber-500/90 text-slate-950 font-bold text-xs px-4 py-2 flex items-center justify-between shadow-xs sticky top-0 z-40 border-b border-amber-600';
      banner.innerHTML = `
        <div class="flex items-center gap-1.5">
          <span class="material-symbols-outlined text-[16px]">visibility</span>
          <span>Viewing in Read-Only Mode (Role: ${currentUserRole})</span>
        </div>
        <span class="text-[10px] font-medium uppercase tracking-wider bg-black/10 px-2 py-0.5 rounded">Edits Disabled</span>
      `;
      mainContainer.prepend(banner);
    }
    // Prevent edits
    document.querySelectorAll('.script-block-content, [contenteditable="true"]').forEach(el => {
      el.setAttribute('contenteditable', 'false');
    });
  }

  // 3. Setup Manual Save & Status Machine
  const saveBtn = document.getElementById('editor-save-btn');
  if (saveBtn) {
    saveBtn.onclick = () => performSave(true);
  }

  // 4. Auto-save toggle setup (Section 2)
  setupAutoSaveToggle();

  // 4b. Master Toolbar Collapse / Expand ([⋮] in header)
  setupToolbarCollapseToggle();

  // 4c. Collaborators & Profile Navigation with Return Tracking
  const collabBtn = document.getElementById('editor-collab-btn');
  if (collabBtn) {
    collabBtn.onclick = (e) => {
      e.preventDefault();
      store.setState({ editorReturnScriptId: scriptId, editorReturnUrl: `/editor/${scriptId}` });
      sessionStorage.setItem('scriptora_editor_return', `/editor/${scriptId}`);
      sessionStorage.setItem('scriptora_from_editor', 'true');
      navigate(`/profile/collaborators?from=editor&scriptId=${scriptId}`);
    };
  }

  const profileBtn = document.getElementById('editor-profile-btn');
  if (profileBtn) {
    profileBtn.onclick = (e) => {
      e.preventDefault();
      store.setState({ editorReturnScriptId: scriptId, editorReturnUrl: `/editor/${scriptId}` });
      sessionStorage.setItem('scriptora_editor_return', `/editor/${scriptId}`);
      sessionStorage.setItem('scriptora_from_editor', 'true');
      navigate(`/profile?from=editor&scriptId=${scriptId}`);
    };
  }

  // 5. Global Keyboard Shortcuts (Ctrl+S / Cmd+S, Ctrl+F / Cmd+F)
  window.removeEventListener('keydown', handleGlobalKeydown);
  window.addEventListener('keydown', handleGlobalKeydown);

  // Unsaved-changes 3-button exit guard + native beforeunload protection
  let exitModalOpen = false;
  function showUnsavedExitModal(onProceed) {
    if (exitModalOpen) return;
    exitModalOpen = true;
    const overlay = document.createElement('div');
    overlay.id = 'unsaved-exit-modal';
    overlay.className = 'fixed inset-0 z-[100] bg-slate-900/50 backdrop-blur-xs flex items-center justify-center p-4';
    overlay.innerHTML = `
      <div class="bg-white rounded-2xl border border-slate-200 shadow-xl w-full max-w-sm p-5 flex flex-col gap-3">
        <div class="flex items-center gap-2 text-slate-900">
          <span class="material-symbols-outlined text-amber-500 text-[22px]">warning</span>
          <h3 class="font-heading font-bold text-base">You have unsaved changes</h3>
        </div>
        <p class="text-xs text-slate-600 leading-relaxed">Your latest screenplay changes haven't been saved. What would you like to do?</p>
        <div id="unsaved-exit-error" class="hidden text-xs text-rose-600 bg-rose-50 border border-rose-200 rounded-lg px-2.5 py-1.5"></div>
        <div class="flex items-center justify-end gap-2 pt-1">
          <button id="btn-unsaved-cancel" type="button" class="px-3 py-1.5 rounded-lg border border-slate-200 text-xs font-medium text-slate-700 hover:bg-slate-50">Cancel</button>
          <button id="btn-unsaved-dont-save" type="button" class="px-3 py-1.5 rounded-lg border border-rose-200 bg-rose-50 text-xs font-semibold text-rose-700 hover:bg-rose-100">Don't Save</button>
          <button id="btn-unsaved-save" type="button" class="px-3.5 py-1.5 rounded-lg bg-blue-600 text-xs font-semibold text-white hover:bg-blue-700">Save</button>
        </div>
      </div>
    `;
    document.body.appendChild(overlay);
    const cleanupModal = () => {
      exitModalOpen = false;
      overlay.remove();
    };
    overlay.querySelector('#btn-unsaved-cancel').onclick = () => cleanupModal();
    overlay.querySelector('#btn-unsaved-dont-save').onclick = () => {
      hasUnsavedChanges = false;
      clearTimeout(saveDebounceTimer);
      cleanupModal();
      onProceed();
    };
    overlay.querySelector('#btn-unsaved-save').onclick = async () => {
      const saveB = overlay.querySelector('#btn-unsaved-save');
      const errBox = overlay.querySelector('#unsaved-exit-error');
      saveB.disabled = true;
      saveB.textContent = 'Saving...';
      try {
        const res = await performSave(true);
        if (res && res.success !== false && !hasUnsavedChanges) {
          cleanupModal();
          onProceed();
        } else {
          errBox.textContent = res?.error || 'Save failed. Your changes are still open in the Editor.';
          errBox.classList.remove('hidden');
          saveB.disabled = false;
          saveB.textContent = 'Save';
        }
      } catch (err) {
        errBox.textContent = err?.message || 'Save failed. Your changes are still open in the Editor.';
        errBox.classList.remove('hidden');
        saveB.disabled = false;
        saveB.textContent = 'Save';
      }
    };
  }

  window.__scriptoraEditorBeforeLeave = (proceed) => {
    return runEditorBeforeLeaveGuard({
      canEdit: canEditScreenplay,
      hasUnsavedChanges,
      modalOpen: exitModalOpen,
      showModal: showUnsavedExitModal,
      proceed,
    });
  };

  const handleBeforeUnload = (e) => {
    if (canEditScreenplay && hasUnsavedChanges) {
      e.preventDefault();
      e.returnValue = '';
    }
  };
  window.addEventListener('beforeunload', handleBeforeUnload);

  window.__scriptoraEditorCleanup = () => {
    window.removeEventListener('keydown', handleGlobalKeydown);
    window.removeEventListener('beforeunload', handleBeforeUnload);
    window.__scriptoraEditorBeforeLeave = null;
    window.__scriptoraEditorPopstate = null;
    window.__scriptoraMarkAutoSaveToggled = null;
    if (typeof window.__scriptoraStopCollabPoll === 'function') {
      window.__scriptoraStopCollabPoll();
      window.__scriptoraStopCollabPoll = null;
    }
    if (editorResizeHandler) {
      window.removeEventListener('resize', editorResizeHandler);
      editorResizeHandler = null;
    }
    if (pageChromeResizeObserver) {
      try { pageChromeResizeObserver.disconnect(); } catch (_) {}
      pageChromeResizeObserver = null;
    }
  };

  // 6. Horizontal Toolbar & Three-dot Menu
  setupToolbarAndMenu(scriptId, navigate);

  // 7. Navigation Selectors
  setupNavigationSelectors();

  // 8. Element Bar (Screenplay tools 1-18) & Text Formatting Controls (B, I, U, S)
  setupElementBar();
  setupTextFormattingControls();
  setupSelectionFloatingToolbar();
  setupDocumentZoomControls();

  // 9. Document Tabs & Title Page parallel view (Prompt 24)
  setupDocumentTabs();
  initTitlePageDocEvents();

  // 10. Find & Replace compact floating popup modal
  setupFindReplace();

  // 11. Modals (Image modal, Preferences, Export, Versions, Compare)
  setupModals(scriptId);

  // 12. Autocomplete dropdown setup
  setupAutocomplete();

  // 13. Mobile/Tablet Virtual Keyboard viewport sync
  if (window.visualViewport) {
    const syncViewportForKeyboard = () => {
      const editorRoot = document.getElementById('editor-root');
      if (!editorRoot) return;
      const vv = window.visualViewport;
      if (vv && vv.height > 180) {
        editorRoot.style.height = `${Math.round(vv.height)}px`;
        editorRoot.style.maxHeight = `${Math.round(vv.height)}px`;
      }
      if (activeBlockId) {
        const activeBlockEl = document.getElementById(activeBlockId);
        if (activeBlockEl && document.activeElement && document.getElementById('screenplay-pages-container')?.contains(document.activeElement)) {
          try { activeBlockEl.scrollIntoView({ block: 'nearest', behavior: 'auto' }); } catch (_) {}
        }
      }
    };
    window.visualViewport.addEventListener('resize', syncViewportForKeyboard);
    window.scriptoraRouter?.registerCleanup?.(() => {
      window.visualViewport?.removeEventListener('resize', syncViewportForKeyboard);
      const editorRoot = document.getElementById('editor-root');
      if (editorRoot) {
        editorRoot.style.height = '';
        editorRoot.style.maxHeight = '';
      }
    });
  }
}

function handleGlobalKeydown(e) {
  const container = document.getElementById('screenplay-pages-container');
  if (!container) return;

  const activeEl = document.activeElement;
  const inTextField = activeEl && (activeEl.tagName === 'INPUT' || activeEl.tagName === 'TEXTAREA' || activeEl.isContentEditable && !container.contains(activeEl) && activeEl !== container);

  if (!inTextField && (e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z' && !e.shiftKey) {
    e.preventDefault();
    executeUndo();
    return;
  }
  if (!inTextField && (e.ctrlKey || e.metaKey) && (e.key.toLowerCase() === 'y' || (e.key.toLowerCase() === 'z' && e.shiftKey))) {
    e.preventDefault();
    executeRedo();
    return;
  }
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
    e.preventDefault();
    performSave(true);
    return;
  }
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'f') {
    e.preventDefault();
    toggleFindReplace(true);
    return;
  }
  if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
    e.preventDefault();
    insertPageBreak();
    return;
  }
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'a') {
    if (container === activeEl || container.contains(activeEl) || container.contains(window.getSelection()?.anchorNode)) {
      e.preventDefault();
      selectAllScreenplayText();
    }
  }
}

// =========================================================================
// AUTO-SAVE ON/OFF TOGGLE (Section 2 & 3)
// =========================================================================
function setupAutoSaveToggle() {
  const toggleBtn = document.getElementById('btn-toggle-autosave');
  const dot = document.getElementById('autosave-dot');
  const label = document.getElementById('autosave-toggle-label');

  if (toggleBtn) {
    toggleBtn.onclick = (e) => {
      e.stopPropagation();
      autoSaveEnabled = !autoSaveEnabled;
      if (typeof window.__scriptoraMarkAutoSaveToggled === 'function') {
        window.__scriptoraMarkAutoSaveToggled();
      }
      const uid = store.state.currentUser?.id || store.state.currentUser?.uid || 'anon';
      const sid = currentEditorScriptId || 'global';
      if (isLocalMode()) {
        localRepo.setAutoSavePreferenceForScript(uid, sid, autoSaveEnabled).catch(() => {});
      } else {
        try {
          localStorage.setItem(buildAutoSavePrefKey(uid, sid), String(autoSaveEnabled));
        } catch (_) {}
      }

      if (autoSaveEnabled) {
        if (dot) dot.className = 'w-1.5 h-1.5 rounded-full bg-emerald-500 animate-pulse';
        if (label) label.textContent = 'Auto';
        toggleBtn.title = 'Toggle Auto-save (Current: ON)';
        showToast('Auto-save enabled');
        if (hasUnsavedChanges) {
          scheduleAutosave();
        }
      } else {
        if (dot) dot.className = 'w-1.5 h-1.5 rounded-full bg-slate-400';
        if (label) label.textContent = 'Off';
        toggleBtn.title = 'Toggle Auto-save (Current: OFF)';
        clearTimeout(saveDebounceTimer);
        showToast('Auto-save disabled · Tap floppy to save');
      }
    };
  }
}

// =========================================================================
// MASTER TOOLBAR COLLAPSE / EXPAND TOGGLE (Section 2, 3, 4, 15)
// =========================================================================
export function updateEditorHeaderOffset() {
  const scrollEl = document.getElementById('editor-main-scroll');
  if (!scrollEl) return;
  scrollEl.style.paddingTop = '12px';
  scrollEl.style.paddingBottom = focusModeActive ? '32px' : '88px';
}

function setupToolbarCollapseToggle() {
  const toggleBtn = document.getElementById('btn-toggle-editor-toolbar');
  const collapsibleArea = document.getElementById('editor-collapsible-toolbars');

  // Measure and align header offset on initialization and window resize
  updateEditorHeaderOffset();
  let lastResizeCapacity = getPageCapacityLines();
  if (editorResizeHandler) {
    window.removeEventListener('resize', editorResizeHandler);
  }
  editorResizeHandler = () => {
    updateEditorHeaderOffset();
    syncPageChromeOverlay();
    const currentCap = getPageCapacityLines();
    if (currentCap !== lastResizeCapacity) {
      lastResizeCapacity = currentCap;
      if (currentScreenplay) {
    lastSyncedBaseScreenplay = JSON.parse(JSON.stringify({ scenes: currentScreenplay.scenes || [], title: currentScreenplay.title || '' }));
  }
  renderScreenplayPages();
    }
  };
  window.addEventListener('resize', editorResizeHandler);

  if (toggleBtn) {
    toggleBtn.onclick = (e) => {
      e.preventDefault();
      e.stopPropagation();
      editorToolbarExpanded = !editorToolbarExpanded;

      if (editorToolbarExpanded) {
        if (collapsibleArea) collapsibleArea.classList.remove('hidden');
        toggleBtn.classList.remove('text-slate-600', 'hover:text-slate-900', 'bg-slate-50', 'bg-white', 'border-slate-200', 'hover:bg-slate-100', 'hover:bg-slate-50');
        toggleBtn.classList.add('text-blue-600', 'bg-blue-50', 'border-blue-200/90', 'shadow-2xs');
        toggleBtn.title = 'Collapse Editor Toolbars (Writing Mode)';
      } else {
        if (collapsibleArea) collapsibleArea.classList.add('hidden');
        toggleBtn.classList.remove('text-blue-600', 'bg-blue-50', 'border-blue-200/90');
        toggleBtn.classList.add('text-slate-600', 'hover:text-slate-900', 'bg-slate-50', 'border-slate-200', 'hover:bg-slate-100', 'shadow-2xs');
        toggleBtn.title = 'Expand Editor Toolbars (Tools & Formatting)';
      }

      // Smoothly reflow screenplay without jumping or resetting cursor/scroll
      updateEditorHeaderOffset();
    };
  }
}

async function setupEditorCollabIndicators(scriptId) {
  if (typeof window.__scriptoraStopCollabPoll === 'function') {
    window.__scriptoraStopCollabPoll();
    window.__scriptoraStopCollabPoll = null;
  }

  const reviewBtn = document.getElementById('btn-editor-review');
  const historyBtn = document.getElementById('btn-editor-history');
  const toggleBtn = document.getElementById('btn-toggle-editor-toolbar');
  const reviewDot = document.getElementById('editor-review-activity-dot');
  const historyDot = document.getElementById('editor-history-activity-dot');
  const threeDot = document.getElementById('editor-toolbar-activity-dot');

  const applyDotState = ({ showReviewDot = false, showHistoryDot = false, showThreeDot = false, hasCollaborators = false } = {}) => {
    if (reviewBtn) {
      reviewBtn.classList.toggle('hidden', !hasCollaborators);
      reviewBtn.setAttribute('aria-label', showReviewDot ? 'Review Proposals and Working Drafts (new activity)' : 'Review Proposals and Working Drafts');
    }
    if (historyBtn) {
      historyBtn.classList.toggle('hidden', !hasCollaborators);
      historyBtn.setAttribute('aria-label', showHistoryDot ? 'Official Revision History (new activity)' : 'Official Revision History');
    }
    if (reviewDot) reviewDot.classList.toggle('hidden', !(hasCollaborators && showReviewDot));
    if (historyDot) historyDot.classList.toggle('hidden', !(hasCollaborators && showHistoryDot));
    if (threeDot) threeDot.classList.toggle('hidden', !(hasCollaborators && showThreeDot));
    if (toggleBtn) {
      toggleBtn.setAttribute('aria-label', (hasCollaborators && showThreeDot) ? 'Toggle Editor Toolbars (new collaboration activity)' : 'Toggle Editor Toolbars');
    }
  };

  applyDotState({ hasCollaborators: false });
  if (!scriptId || isLocalMode()) return;

  const uid = store.state.currentUser?.id || store.state.currentUser?.uid || 'anon';
  const cacheKey = `scriptora_collab_cache:${uid}:${scriptId}`;
  let hasCollaborators = false;
  try {
    const collabRes = await api.getCollaborators(scriptId);
    const collabList = Array.isArray(collabRes) ? collabRes : (collabRes?.collaborators || []);
    const active = getActiveCollaborators(collabList);
    hasCollaborators = active.length > 0;
    try { localStorage.setItem(cacheKey, JSON.stringify({ count: active.length, ts: Date.now() })); } catch (_) {}
  } catch (_) {
    try {
      const cached = JSON.parse(localStorage.getItem(cacheKey) || 'null');
      hasCollaborators = Number(cached?.count || 0) > 0;
    } catch (_) {
      hasCollaborators = false;
    }
  }

  if (currentEditorScriptId !== scriptId) return;
  applyDotState({ hasCollaborators });
  if (!hasCollaborators) return;

  let stopped = false;
  let pollInFlight = false;
  let lastReviewFp = null;
  let lastHistoryFp = null;

  async function refreshIndicators() {
    if (stopped || pollInFlight || currentEditorScriptId !== scriptId) return;
    if (!document.getElementById('btn-toggle-editor-toolbar')) {
      stop();
      return;
    }
    pollInFlight = true;
    try {
      const revRes = await api.getOfficialRevisions(scriptId).catch(() => null);
      if (stopped || currentEditorScriptId !== scriptId) return;
      const role = revRes?.role || 'Viewer';
      const prevHistoryFp = lastHistoryFp;
      if (revRes && !revRes.error) {
        lastHistoryFp = computeHistoryFingerprint(revRes);
      }

      // Live canonical screenplay synchronization when Owner saves a new official revision
      if (prevHistoryFp !== null && lastHistoryFp !== null && lastHistoryFp !== prevHistoryFp && role !== 'Owner') {
        const latestSp = await api.getScreenplay(scriptId).catch(() => null);
        if (latestSp && !latestSp.error && Array.isArray(latestSp.scenes) && !stopped && currentEditorScriptId === scriptId) {
          if (!hasUnsavedChanges || !canEditScreenplay) {
            currentScreenplay = latestSp;
            lastSyncedBaseScreenplay = JSON.parse(JSON.stringify({ scenes: latestSp.scenes || [], title: latestSp.title || '' }));
            try { renderScreenplayPages(); } catch (_) {}
            showToast('Updated to the Owner\'s latest official revision.', 'info');
          } else {
            lastSyncedBaseScreenplay = JSON.parse(JSON.stringify({ scenes: latestSp.scenes || [], title: latestSp.title || '' }));
            showToast('Owner saved a new official revision. Your unsaved edits are preserved.', 'warning');
          }
        }
      }

      if (role === 'Owner' || role === 'Editor') {
        const propRes = await api.getProposals(scriptId).catch(() => null);
        if (stopped || currentEditorScriptId !== scriptId) return;
        if (propRes && !propRes.error && Array.isArray(propRes.proposals)) {
          lastReviewFp = computeReviewFingerprint(propRes.proposals, propRes.role || role);
        }
      } else {
        lastReviewFp = 'no-access';
      }

      const state = evaluateActivityIndicators({
        userId: uid,
        scriptId,
        reviewFingerprint: lastReviewFp,
        historyFingerprint: lastHistoryFp,
        hasCollaborators: true
      });
      applyDotState({ ...state, hasCollaborators: true });
    } catch (_) {
    } finally {
      pollInFlight = false;
    }
  }

  const onVisibleOrOnline = () => {
    if (!document.hidden) refreshIndicators();
  };
  const onSeenEvent = (e) => {
    if (e?.detail?.scriptId !== scriptId) return;
    const state = evaluateActivityIndicators({
      userId: uid,
      scriptId,
      reviewFingerprint: lastReviewFp,
      historyFingerprint: lastHistoryFp,
      hasCollaborators: true
    });
    applyDotState({ ...state, hasCollaborators: true });
  };

  const timer = setInterval(() => {
    if (!document.hidden) refreshIndicators();
  }, 2500);

  document.addEventListener('visibilitychange', onVisibleOrOnline);
  window.addEventListener('focus', onVisibleOrOnline);
  window.addEventListener('online', onVisibleOrOnline);
  window.addEventListener('scriptora:collab-activity-seen', onSeenEvent);

  function stop() {
    stopped = true;
    clearInterval(timer);
    document.removeEventListener('visibilitychange', onVisibleOrOnline);
    window.removeEventListener('focus', onVisibleOrOnline);
    window.removeEventListener('online', onVisibleOrOnline);
    window.removeEventListener('scriptora:collab-activity-seen', onSeenEvent);
  }

  window.__scriptoraStopCollabPoll = stop;
  await refreshIndicators();
}

// =========================================================================
// DOCUMENT TABS & TITLE PAGE PARALLEL VIEW (Prompt 24: 19-20 & Title Page Fix)
// =========================================================================
export function closeTitlePageDoc() {
  if (activeDocumentTab === 'titlepage') {
    switchDocumentTab('screenplay');
  }
}

function setupDocumentTabs() {
  const tabScreenplay = document.getElementById('doc-tab-screenplay');
  const tabTitlePage = document.getElementById('doc-tab-titlepage');
  const btnQuickTP = document.getElementById('btn-quick-title-page');
  const btnMenuTP = document.getElementById('menu-btn-title-page');
  const closeTabBtn = document.getElementById('doc-tab-titlepage-close');
  const closeSheetBtn = document.getElementById('btn-close-titlepage-sheet');

  if (tabScreenplay) {
    tabScreenplay.onclick = () => closeTitlePageDoc();
  }
  if (tabTitlePage) {
    tabTitlePage.onclick = (e) => {
      e.preventDefault();
      switchDocumentTab('titlepage');
    };
  }
  if (closeTabBtn) {
    closeTabBtn.onclick = (e) => {
      e.preventDefault();
      e.stopPropagation();
      closeTitlePageDoc();
    };
  }
  if (closeSheetBtn) {
    closeSheetBtn.onclick = (e) => {
      e.preventDefault();
      e.stopPropagation();
      closeTitlePageDoc();
    };
  }
  if (btnQuickTP) {
    btnQuickTP.onclick = () => switchDocumentTab('titlepage');
  }
  if (btnMenuTP) {
    btnMenuTP.onclick = () => {
      closeEditorSubViewByName('moreMenu');
      switchDocumentTab('titlepage');
    };
  }
}

export function switchDocumentTab(tab) {
  if (activeDocumentTab === tab) return;
  activeDocumentTab = tab;
  const screenplayStage = document.getElementById('screenplay-stage');
  const screenplayContainer = document.getElementById('screenplay-pages-container');
  const titlePageContainer = document.getElementById('title-page-container');
  const tabScreenplayBtn = document.getElementById('doc-tab-screenplay');
  const tabTitlePageWrap = document.getElementById('doc-tab-titlepage-wrap');

  if (tab === 'titlepage') {
    if (screenplayStage) screenplayStage.classList.add('hidden');
    if (screenplayContainer) screenplayContainer.classList.add('hidden');
    if (titlePageContainer) {
      titlePageContainer.classList.remove('hidden');
      titlePageContainer.classList.add('flex');
    }
    if (tabTitlePageWrap) {
      tabTitlePageWrap.className = 'flex items-center rounded-t-lg transition-all border-b-2 border-blue-600 bg-white text-blue-700 shadow-2xs group';
    }
    if (tabScreenplayBtn) {
      tabScreenplayBtn.className = 'doc-tab-btn flex items-center gap-1.5 px-3 py-1 font-medium border-b-2 border-transparent text-slate-600 hover:text-slate-900 bg-slate-200/60 hover:bg-slate-200 rounded-t-lg transition-all';
    }
    populateTitlePageDoc();
  } else {
    if (titlePageContainer) {
      titlePageContainer.classList.add('hidden');
      titlePageContainer.classList.remove('flex');
    }
    if (screenplayStage) screenplayStage.classList.remove('hidden');
    if (screenplayContainer) screenplayContainer.classList.remove('hidden');
    syncPageChromeOverlay();
    if (tabScreenplayBtn) {
      tabScreenplayBtn.className = 'doc-tab-btn flex items-center gap-1.5 px-3 py-1 font-medium border-b-2 border-blue-600 text-blue-700 bg-white rounded-t-lg transition-all shadow-2xs';
    }
    if (tabTitlePageWrap) {
      tabTitlePageWrap.className = 'flex items-center rounded-t-lg transition-all border-b-2 border-transparent text-slate-600 hover:text-slate-900 bg-slate-200/60 hover:bg-slate-200 group';
    }
  }
  updateEditorHeaderOffset();
}

function populateTitlePageDoc() {
  if (!currentScreenplay) return;
  const tp = currentScreenplay.titlePage || {};
  const tEl = document.getElementById('tp-doc-title');
  const bEl = document.getElementById('tp-doc-by');
  const aEl = document.getElementById('tp-doc-author');
  const pEl = document.getElementById('tp-doc-phone');
  const eEl = document.getElementById('tp-doc-email');
  const adEl = document.getElementById('tp-doc-address');

  const titleVal = tp.title || currentScreenplay.title || '';
  if (tEl) {
    tEl.innerText = titleVal;
    if (!titleVal) tEl.innerHTML = '';
  }

  const byVal = tp.by !== undefined ? tp.by : 'Written by';
  if (bEl) {
    bEl.innerText = byVal;
    if (!byVal) bEl.innerHTML = '';
  }

  const authorVal = tp.author || '';
  if (aEl) {
    aEl.innerText = authorVal;
    if (!authorVal) aEl.innerHTML = '';
  }

  let phoneVal = tp.phone || '';
  if (!phoneVal && tp.contact) {
    const parts = tp.contact.split('·').map(p => p.trim());
    const phonePart = parts.find(p => p.includes('+') || /\d{3}/.test(p));
    if (phonePart) phoneVal = phonePart;
  }
  if (pEl) {
    pEl.innerText = phoneVal;
    if (!phoneVal) pEl.innerHTML = '';
  }

  let emailVal = tp.email || '';
  if (!emailVal && tp.contact && tp.contact.includes('@')) {
    const emailMatch = tp.contact.match(/[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/);
    if (emailMatch) emailVal = emailMatch[0];
  }
  if (eEl) {
    eEl.innerText = emailVal;
    if (!emailVal) eEl.innerHTML = '';
  }

  const addressVal = tp.address || '';
  if (adEl) {
    adEl.innerText = addressVal;
    if (!addressVal) adEl.innerHTML = '';
  }
}

function initTitlePageDocEvents() {
  const tEl = document.getElementById('tp-doc-title');
  const bEl = document.getElementById('tp-doc-by');
  const aEl = document.getElementById('tp-doc-author');
  const pEl = document.getElementById('tp-doc-phone');
  const eEl = document.getElementById('tp-doc-email');
  const adEl = document.getElementById('tp-doc-address');

  const onTpInput = () => {
    if (!currentScreenplay) return;
    recordTypingUndoSnapshot();
    if (!currentScreenplay.titlePage) currentScreenplay.titlePage = {};
    
    const titleVal = tEl ? tEl.innerText.trim() : '';
    const byVal = bEl ? bEl.innerText.trim() : '';
    const authorVal = aEl ? aEl.innerText.trim() : '';
    const phoneVal = pEl ? pEl.innerText.trim() : '';
    const emailVal = eEl ? eEl.innerText.trim() : '';
    const addressVal = adEl ? adEl.innerText.trim() : '';

    currentScreenplay.titlePage.title = titleVal;
    currentScreenplay.titlePage.by = byVal || 'Written by';
    currentScreenplay.titlePage.author = authorVal;
    currentScreenplay.titlePage.phone = phoneVal;
    currentScreenplay.titlePage.email = emailVal;
    currentScreenplay.titlePage.address = addressVal;
    currentScreenplay.titlePage.contact = [phoneVal, emailVal, addressVal].filter(Boolean).join(' · ');

    if (titleVal) {
      currentScreenplay.title = titleVal;
      const titleLabel = document.getElementById('editor-script-title');
      const tabLabel = document.getElementById('doc-tab-title-label');
      if (titleLabel) titleLabel.textContent = titleVal;
      if (tabLabel) tabLabel.textContent = titleVal;
    }

    hasUnsavedChanges = true;
    updateSaveStatus('Unsaved');
    if (autoSaveEnabled) scheduleAutosave();
  };

  [tEl, bEl, aEl, pEl, eEl, adEl].forEach(el => {
    if (!el) return;
    el.oninput = onTpInput;
    el.onblur = () => {
      if (el.innerText.trim() === '') {
        el.innerHTML = '';
      }
      onTpInput();
    };
  });
}


// =========================================================================
// =========================================================================
// NATURAL A4 MULTI-PAGE SCREENPLAY RENDERING & DYNAMIC PAGINATION
// Driven by authoritative pagination engine in utils/pagination.js.
// =========================================================================

let dynamicPaginationDebounce = null;
export function scheduleDynamicPaginationCheck() {
  if (dynamicPaginationDebounce) clearTimeout(dynamicPaginationDebounce);
  dynamicPaginationDebounce = setTimeout(() => {
    checkAndApplyDynamicPagination();
  }, 250);
}

function checkAndApplyDynamicPagination() {
  if (!currentScreenplay) return;
  const container = document.getElementById('screenplay-pages-container');
  if (!container) return;

  const newPages = paginateScreenplayBlocks(currentScreenplay, A4_PAGE_CAPACITY_LINES);
  const currentSheets = Array.from(container.querySelectorAll('.screenplay-page-sheet:not(.screenplay-title-page-sheet)'));

  // Check if page count or distribution changed
  let changed = newPages.length !== currentSheets.length;
  if (!changed) {
    for (let i = 0; i < newPages.length; i++) {
      const page = newPages[i];
      const sheet = currentSheets[i];
      const domBlockIds = Array.from(sheet.querySelectorAll('.screenplay-block')).map(b => b.getAttribute('data-block-id'));
      const newBlockIds = page.items.map(it => it.block.id);
      if (domBlockIds.length !== newBlockIds.length || !domBlockIds.every((id, idx) => id === newBlockIds[idx])) {
        changed = true;
        break;
      }
    }
  }

  if (changed) {
    const focusedId = activeBlockId;
    let caretPos = null;
    if (focusedId) {
      const el = document.getElementById(focusedId);
      const ed = el ? getBlockEditable(el) : null;
      if (ed) caretPos = getCaretCharacterOffsetWithin(ed);
    }

    if (currentScreenplay) {
    lastSyncedBaseScreenplay = JSON.parse(JSON.stringify({ scenes: currentScreenplay.scenes || [], title: currentScreenplay.title || '' }));
  }
  renderScreenplayPages();

    if (focusedId) {
      const el = document.getElementById(focusedId);
      const ed = el ? getBlockEditable(el) : null;
      if (ed) {
        activeBlockId = focusedId;
        if (caretPos !== null) {
          setCaretCharacterOffsetWithin(ed, caretPos);
        } else {
          setCursorAtEnd(ed);
        }
      }
    }
  } else {
    updateTelemetry();
  }
}

function syncPageChromeOverlay() {
  const stage = document.getElementById('screenplay-stage');
  const container = document.getElementById('screenplay-pages-container');
  const overlay = document.getElementById('screenplay-chrome-overlay');
  if (!stage || !container || !overlay) return;

  const stageRect = stage.getBoundingClientRect();
  if (stageRect.width === 0 && stageRect.height === 0) return;

  const scale = currentDocumentZoom || 1;
  const fragments = [];

  container.querySelectorAll('.screenplay-page-sheet:not(.screenplay-title-page-sheet)').forEach((sheet) => {
    const pageNum = parseInt(sheet.getAttribute('data-page-num'), 10) || 1;
    const bottomMargin = sheet.querySelector('.screenplay-page-bottom-margin');
    if (bottomMargin) {
      const bmRect = bottomMargin.getBoundingClientRect();
      const top = (bmRect.top - stageRect.top) / scale;
      const left = (bmRect.left - stageRect.left) / scale;
      const width = bmRect.width / scale;
      const height = bmRect.height / scale;

      fragments.push(`
        <div class="flex items-center justify-between text-[11px] font-sans" style="position:absolute;top:${top}px;left:${left}px;width:${width}px;height:${height}px;padding-top:12px;pointer-events:none;">
          <button type="button" class="btn-page-add-before px-2 py-1 rounded hover:bg-slate-100 text-slate-500 hover:text-slate-800 flex items-center gap-1 transition-all cursor-pointer" data-page-num="${pageNum}" title="Add a new page before Page ${pageNum}" style="pointer-events:auto;">
            <span class="material-symbols-outlined text-[14px]">arrow_upward</span>
            <span class="hidden sm:inline">Add Page Before</span>
          </button>
          <button type="button" class="btn-page-add-after px-2 py-1 rounded hover:bg-slate-100 text-slate-500 hover:text-slate-800 flex items-center gap-1 transition-all cursor-pointer" data-page-num="${pageNum}" title="Insert Page after Page ${pageNum}" style="pointer-events:auto;">
            <span class="material-symbols-outlined text-[14px]">add</span>
            <span class="hidden sm:inline">Insert Page</span>
          </button>
        </div>
      `);
    }
  });

  container.querySelectorAll('.screenplay-block[data-block-type="pagebreak"]').forEach((pb) => {
    const bId = pb.getAttribute('data-block-id');
    const r = pb.getBoundingClientRect();
    const top = (r.top - stageRect.top) / scale + Math.max(0, (r.height / scale - 24) / 2);
    const left = (r.right - stageRect.left) / scale - 32;
    fragments.push(`
      <button type="button" class="btn-remove-pagebreak p-0.5 rounded text-slate-400 hover:text-rose-600 hover:bg-rose-50 transition-colors cursor-pointer" data-block-id="${bId}" title="Remove Page Break" style="position:absolute;top:${top}px;left:${left}px;width:24px;height:24px;display:flex;align-items:center;justify-content:center;pointer-events:auto;">
        <span class="material-symbols-outlined text-[16px]">close</span>
      </button>
    `);
  });

  container.querySelectorAll('.screenplay-block[data-block-type="image"]').forEach((imgBlock) => {
    const bId = imgBlock.getAttribute('data-block-id');
    const sId = imgBlock.getAttribute('data-scene-id');
    const r = imgBlock.getBoundingClientRect();
    const top = (r.top - stageRect.top) / scale + 12;
    const left = (r.right - stageRect.left) / scale - 36;
    fragments.push(`
      <button type="button" class="btn-delete-img-block w-6 h-6 rounded-full bg-slate-900/80 hover:bg-red-600 text-white flex items-center justify-center transition-colors shadow-md text-xs font-bold cursor-pointer" data-block-id="${bId}" data-scene-id="${sId}" title="Delete image" style="position:absolute;top:${top}px;left:${left}px;pointer-events:auto;">✕</button>
    `);
  });

  overlay.innerHTML = fragments.join('');

  overlay.querySelectorAll('.btn-page-add-before').forEach(btn => {
    btn.onclick = (e) => {
      e.stopPropagation();
      const pageNum = parseInt(btn.getAttribute('data-page-num'), 10) || 1;
      addPageBefore(pageNum);
    };
  });
  overlay.querySelectorAll('.btn-page-add-after').forEach(btn => {
    btn.onclick = (e) => {
      e.stopPropagation();
      const pageNum = parseInt(btn.getAttribute('data-page-num'), 10) || 1;
      insertPageAfterPage(pageNum);
    };
  });
  overlay.querySelectorAll('.btn-remove-pagebreak').forEach(btn => {
    btn.onclick = (e) => {
      e.stopPropagation();
      const bId = btn.getAttribute('data-block-id');
      if (bId) removePageBreak(bId);
    };
  });
  overlay.querySelectorAll('.btn-delete-img-block').forEach(btn => {
    btn.onclick = (e) => {
      e.stopPropagation();
      const bId = btn.getAttribute('data-block-id');
      const sId = btn.getAttribute('data-scene-id');
      if (bId && sId) deleteBlock(sId, bId);
    };
  });
}

function renderScreenplayPages() {
  const container = document.getElementById('screenplay-pages-container');
  if (!container || !currentScreenplay) return;

  const pages = paginateScreenplayBlocks(currentScreenplay, A4_PAGE_CAPACITY_LINES);

  // Render each continuous A4 sheet without contenteditable="false" islands inside the text flow
  container.innerHTML = pages.map(page => `
    <div class="screenplay-page-sheet w-full max-w-[794px] min-h-[1123px] bg-white rounded-md sm:rounded-lg shadow-md border border-slate-200/90 flex flex-col font-courier text-[12pt] leading-[1.25] text-slate-900 relative transition-all" data-page-num="${page.pageNumber}">
      
      <!-- Top Page Header (Visual spacer; page number rendered via CSS ::after) -->
      <div class="screenplay-page-top-margin w-full h-7 pb-2 shrink-0" data-page-label="${page.pageNumber}." aria-hidden="true"></div>

      <!-- Screenplay Blocks naturally flowing across this A4 page (Full usable vertical area) -->
      <div class="page-blocks-wrapper flex flex-col flex-1 w-full min-h-0 cursor-text">
        ${page.items.map(it => renderBlockHtml(it.block, it.sceneNumber, it.sceneId)).join('')}
      </div>

      <!-- Bottom Page Boundary spacer (Page controls live in external #screenplay-chrome-overlay) -->
      <div class="screenplay-page-bottom-margin w-full pt-4 pb-2 mt-auto border-t border-dashed border-slate-200 shrink-0 h-10" data-page-footer="— PAGE ${page.pageNumber} —" aria-hidden="true"></div>

    </div>
  `).join('');

  container.setAttribute('contenteditable', canEditScreenplay ? 'true' : 'false');
  container.setAttribute('spellcheck', 'false');
  container.setAttribute('data-scene-numbers', sceneNumbersEnabled ? 'on' : 'off');

  attachBlockListeners();
  updateTelemetry();

  if (typeof ResizeObserver !== 'undefined' && !pageChromeResizeObserver) {
    pageChromeResizeObserver = new ResizeObserver(() => {
      syncPageChromeOverlay();
    });
    pageChromeResizeObserver.observe(container);
  }
  syncPageChromeOverlay();
  if (typeof requestAnimationFrame === 'function') {
    requestAnimationFrame(syncPageChromeOverlay);
  }
}

// =========================================================================
// PAGE MANAGEMENT ENGINE (Prompt Add-on)
// =========================================================================
function removePageBreak(blockId) {
  commitTypingBurst();
  recordUndoSnapshot();
  let found = false;
  (currentScreenplay.scenes || []).forEach(scene => {
    const idx = (scene.blocks || []).findIndex(b => b.id === blockId);
    if (idx !== -1) {
      scene.blocks.splice(idx, 1);
      found = true;
    }
  });
  if (found) {
    hasUnsavedChanges = true;
    if (currentScreenplay) {
    lastSyncedBaseScreenplay = JSON.parse(JSON.stringify({ scenes: currentScreenplay.scenes || [], title: currentScreenplay.title || '' }));
  }
  renderScreenplayPages();
    showToast('Page break removed');
    if (autoSaveEnabled) scheduleAutosave();
  }
}

function insertPageBreak(targetBlockId = null) {
  commitTypingBurst();
  recordUndoSnapshot();
  const blockId = targetBlockId || activeBlockId;
  const scenes = currentScreenplay.scenes || [];
  if (scenes.length === 0) return;

  const pbBlock = {
    id: 'pb-' + Date.now(),
    type: 'pagebreak',
    content: 'PAGE BREAK'
  };

  let inserted = false;
  if (blockId) {
    for (let s of scenes) {
      const idx = (s.blocks || []).findIndex(b => b.id === blockId);
      if (idx !== -1) {
        s.blocks.splice(idx + 1, 0, pbBlock);
        inserted = true;
        break;
      }
    }
  }

  if (!inserted) {
    const lastScene = scenes[scenes.length - 1];
    if (!lastScene.blocks) lastScene.blocks = [];
    lastScene.blocks.push(pbBlock);
  }

  hasUnsavedChanges = true;
  if (currentScreenplay) {
    lastSyncedBaseScreenplay = JSON.parse(JSON.stringify({ scenes: currentScreenplay.scenes || [], title: currentScreenplay.title || '' }));
  }
  renderScreenplayPages();
  showToast('Page break inserted');
  if (autoSaveEnabled) scheduleAutosave();
}

function insertPage(targetBlockId = null) {
  const blockId = targetBlockId || activeBlockId;
  const scenes = currentScreenplay.scenes || [];
  if (scenes.length === 0) {
    addPageAtEnd();
    return;
  }

  const pbBlock = {
    id: 'pb-' + Date.now(),
    type: 'pagebreak',
    content: 'PAGE BREAK'
  };
  const newActionBlock = {
    id: 'b-' + Date.now(),
    type: 'action',
    content: ''
  };

  let targetScene = null;
  let insertIdx = -1;

  if (blockId) {
    for (let s of scenes) {
      const idx = (s.blocks || []).findIndex(b => b.id === blockId);
      if (idx !== -1) {
        targetScene = s;
        insertIdx = idx + 1;
        break;
      }
    }
  }

  if (!targetScene) {
    targetScene = scenes[scenes.length - 1];
    insertIdx = targetScene.blocks.length;
  }

  targetScene.blocks.splice(insertIdx, 0, pbBlock, newActionBlock);
  hasUnsavedChanges = true;
  if (currentScreenplay) {
    lastSyncedBaseScreenplay = JSON.parse(JSON.stringify({ scenes: currentScreenplay.scenes || [], title: currentScreenplay.title || '' }));
  }
  renderScreenplayPages();

  setTimeout(() => {
    const el = document.getElementById(newActionBlock.id);
    if (el) {
      const ed = getBlockEditable(el);
      if (ed) setCursorAtEnd(ed);
      el.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }
  }, 50);

  showToast('New page inserted');
  if (autoSaveEnabled) scheduleAutosave();
}

function insertPageAfterPage(pageNum) {
  const sheet = document.querySelector(`.screenplay-page-sheet[data-page-num="${pageNum}"]`);
  let lastBlockId = null;
  if (sheet) {
    const blocks = sheet.querySelectorAll('.screenplay-block');
    if (blocks.length > 0) {
      lastBlockId = blocks[blocks.length - 1].getAttribute('data-block-id');
    }
  }
  insertPage(lastBlockId);
}

function addPageAtEnd() {
  commitTypingBurst();
  recordUndoSnapshot();
  const scenes = currentScreenplay.scenes || [];
  const nextSceneNum = scenes.length + 1;
  const newScene = {
    id: 'scene-' + Date.now(),
    number: nextSceneNum,
    slugline: `INT. SCENE ${nextSceneNum} - DAY`,
    blocks: [
      { id: 'pb-' + Date.now(), type: 'pagebreak', content: 'PAGE BREAK' },
      { id: 'b-' + Date.now() + '-1', type: 'scene', content: `INT. SCENE ${nextSceneNum} - DAY` },
      { id: 'b-' + Date.now() + '-2', type: 'action', content: '' }
    ]
  };
  scenes.push(newScene);
  hasUnsavedChanges = true;
  if (currentScreenplay) {
    lastSyncedBaseScreenplay = JSON.parse(JSON.stringify({ scenes: currentScreenplay.scenes || [], title: currentScreenplay.title || '' }));
  }
  renderScreenplayPages();

  setTimeout(() => {
    const el = document.getElementById(newScene.blocks[1].id);
    if (el) {
      const ed = getBlockEditable(el);
      if (ed) setCursorAtEnd(ed);
      el.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }
  }, 80);

  const totalPages = document.querySelectorAll('#screenplay-pages-container .screenplay-page-sheet:not(.screenplay-title-page-sheet)').length || 1;
  showToast(`Added Page at End (Page ${totalPages})`);
  if (autoSaveEnabled) scheduleAutosave();
}

function addPageBefore(targetPageNum = null) {
  commitTypingBurst();
  recordUndoSnapshot();
  let pageNum = targetPageNum;
  if (!pageNum) {
    if (activeBlockId) {
      const bEl = document.getElementById(activeBlockId);
      const sheet = bEl ? bEl.closest('.screenplay-page-sheet') : null;
      if (sheet) pageNum = parseInt(sheet.getAttribute('data-page-num'), 10);
    }
  }
  if (!pageNum) pageNum = 1;

  const scenes = currentScreenplay.scenes || [];
  if (scenes.length === 0) {
    addPageAtEnd();
    return;
  }

  if (pageNum <= 1) {
    const newScene = {
      id: 'scene-' + Date.now(),
      number: 1,
      slugline: 'INT. SCENE 1 - DAY',
      blocks: [
        { id: 'b-' + Date.now() + '-1', type: 'scene', content: 'INT. SCENE 1 - DAY' },
        { id: 'b-' + Date.now() + '-2', type: 'action', content: '' },
        { id: 'pb-' + Date.now() + '-3', type: 'pagebreak', content: 'PAGE BREAK' }
      ]
    };
    scenes.unshift(newScene);
    scenes.forEach((sc, idx) => { sc.number = idx + 1; });
    hasUnsavedChanges = true;
    if (currentScreenplay) {
    lastSyncedBaseScreenplay = JSON.parse(JSON.stringify({ scenes: currentScreenplay.scenes || [], title: currentScreenplay.title || '' }));
  }
  renderScreenplayPages();
    populateNavigators();

    setTimeout(() => {
      const el = document.getElementById(newScene.blocks[0].id);
      if (el) {
        const ed = getBlockEditable(el);
        if (ed) setCursorAtEnd(ed);
        el.scrollIntoView({ behavior: 'smooth', block: 'center' });
      }
    }, 80);

    showToast('Added Page Before (Page 1)');
    if (autoSaveEnabled) scheduleAutosave();
    return;
  }

  const targetSheet = document.querySelector(`.screenplay-page-sheet[data-page-num="${pageNum}"]`);
  let firstBlockId = null;
  if (targetSheet) {
    const firstBlockEl = targetSheet.querySelector('.screenplay-block');
    if (firstBlockEl) firstBlockId = firstBlockEl.getAttribute('data-block-id');
  }

  let targetScene = null;
  let targetIdx = -1;

  if (firstBlockId) {
    for (let s of scenes) {
      const idx = (s.blocks || []).findIndex(b => b.id === firstBlockId);
      if (idx !== -1) {
        targetScene = s;
        targetIdx = idx;
        break;
      }
    }
  }

  if (!targetScene) {
    targetScene = scenes[0];
    targetIdx = 0;
  }

  const pbBlockBefore = { id: 'pb-' + Date.now() + '-a', type: 'pagebreak', content: 'PAGE BREAK' };
  const newActionBlock = { id: 'b-' + Date.now() + '-b', type: 'action', content: '' };
  const pbBlockAfter = { id: 'pb-' + Date.now() + '-c', type: 'pagebreak', content: 'PAGE BREAK' };

  targetScene.blocks.splice(targetIdx, 0, pbBlockBefore, newActionBlock, pbBlockAfter);
  hasUnsavedChanges = true;
  if (currentScreenplay) {
    lastSyncedBaseScreenplay = JSON.parse(JSON.stringify({ scenes: currentScreenplay.scenes || [], title: currentScreenplay.title || '' }));
  }
  renderScreenplayPages();

  setTimeout(() => {
    const el = document.getElementById(newActionBlock.id);
    if (el) {
      const ed = getBlockEditable(el);
      if (ed) setCursorAtEnd(ed);
      el.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }
  }, 80);

  showToast(`Added Page Before (Page ${pageNum})`);
  if (autoSaveEnabled) scheduleAutosave();
}

function renderBlockHtml(block, sceneNumber, sceneId) {
  const isPageBreak = block.type === 'pagebreak';
  const isScene = block.type === 'scene';
  const isChar = block.type === 'character';
  const isParen = block.type === 'parenthetical';
  const isDia = block.type === 'dialogue';
  const isTrans = block.type === 'transition';
  const isShot = block.type === 'shot';
  const isText = block.type === 'text';
  const isNote = block.type === 'note';
  const isOutline = block.type === 'outline';
  const isAct = block.type === 'act';
  const isEndAct = block.type === 'endact';
  const isSequence = block.type === 'sequence';
  const isDual = block.type === 'dual';
  const isLyrics = block.type === 'lyrics';
  const isImage = block.type === 'image';
  const isAction = block.type === 'action' || (!isPageBreak && !isScene && !isChar && !isParen && !isDia && !isTrans && !isShot && !isText && !isNote && !isOutline && !isAct && !isEndAct && !isSequence && !isDual && !isLyrics && !isImage);

  if (isPageBreak) {
    return `
      <div id="${block.id}" data-block-id="${block.id}" data-scene-id="${sceneId}" data-block-type="pagebreak" class="screenplay-block screenplay-pagebreak-divider my-3 flex items-center justify-center px-3 py-2 text-slate-400 bg-slate-50 border border-dashed border-slate-300 rounded-lg transition-all outline-none"></div>
    `;
  }

  if (isScene) {
    const formatted = renderFormattedContent(block.content);
    return `
      <div id="${block.id}" data-block-id="${block.id}" data-scene-id="${sceneId}" data-block-type="scene" data-scene-number="${sceneNumber}" class="screenplay-block screenplay-block-text font-bold text-slate-900 first:mt-0 mt-4 mb-2 tracking-wider uppercase outline-none focus:bg-blue-50/50 rounded px-1 cursor-text min-h-[1.25em] leading-[1.25] w-full" spellcheck="false">${formatted || '<br>'}</div>
    `;
  }

  if (isAction) {
    const formatted = renderFormattedContent(block.content);
    return `
      <div id="${block.id}" data-block-id="${block.id}" data-scene-id="${sceneId}" data-block-type="action" class="screenplay-block screenplay-block-text text-slate-900 text-left mb-3.5 leading-relaxed outline-none focus:bg-blue-50/50 rounded px-1 cursor-text w-full max-w-[60ch] min-h-[1.25em]" spellcheck="false">${formatted || '<br>'}</div>
    `;
  }

  if (isChar) {
    const formatted = renderFormattedContent(block.content);
    return `
      <div id="${block.id}" data-block-id="${block.id}" data-scene-id="${sceneId}" data-block-type="character" class="screenplay-block screenplay-block-text uppercase font-bold tracking-wider text-slate-900 text-left mt-3.5 mb-0 outline-none focus:bg-blue-50/50 rounded px-1 cursor-text ml-[37%] max-w-[28ch] min-h-[1.25em]" spellcheck="false">${formatted || '<br>'}</div>
    `;
  }

  if (isParen) {
    const formatted = renderFormattedContent(block.content);
    return `
      <div id="${block.id}" data-block-id="${block.id}" data-scene-id="${sceneId}" data-block-type="parenthetical" class="screenplay-block screenplay-block-text italic text-slate-600 text-left mb-0 outline-none focus:bg-blue-50/50 rounded px-1 cursor-text ml-[26%] max-w-[24ch] min-h-[1.25em]" spellcheck="false">${formatted || '<br>'}</div>
    `;
  }

  if (isDia) {
    const formatted = renderFormattedContent(block.content);
    return `
      <div id="${block.id}" data-block-id="${block.id}" data-scene-id="${sceneId}" data-block-type="dialogue" class="screenplay-block screenplay-block-text text-left text-slate-900 mb-3.5 leading-relaxed outline-none focus:bg-blue-50/50 rounded px-1 cursor-text ml-[17%] max-w-[36ch] min-h-[1.25em]" spellcheck="false">${formatted || '<br>'}</div>
    `;
  }

  if (isTrans) {
    const formatted = renderFormattedContent(block.content);
    return `
      <div id="${block.id}" data-block-id="${block.id}" data-scene-id="${sceneId}" data-block-type="transition" class="screenplay-block screenplay-block-text w-full text-right uppercase font-bold tracking-wider text-slate-900 mt-2 mb-4 outline-none focus:bg-blue-50/50 rounded px-1 cursor-text min-h-[1.25em]" spellcheck="false">${formatted || '<br>'}</div>
    `;
  }

  if (isShot) {
    return `
      <div id="${block.id}" data-block-id="${block.id}" data-scene-id="${sceneId}" data-block-type="shot" class="screenplay-block screenplay-block-text uppercase font-bold tracking-wider text-slate-900 text-left my-2.5 outline-none focus:bg-blue-50/50 rounded px-1 cursor-text w-full max-w-[60ch]" spellcheck="false">${renderFormattedContent(block.content || 'CLOSE ON:')}</div>
    `;
  }

  if (isText) {
    return `
      <div id="${block.id}" data-block-id="${block.id}" data-scene-id="${sceneId}" data-block-type="text" class="screenplay-block screenplay-block-text text-slate-900 text-left mb-3.5 leading-relaxed outline-none focus:bg-blue-50/50 rounded px-1 cursor-text" spellcheck="false">${renderFormattedContent(block.content)}</div>
    `;
  }

  if (isNote) {
    return `
      <div id="${block.id}" data-block-id="${block.id}" data-scene-id="${sceneId}" data-block-type="note" class="screenplay-block screenplay-block-text text-amber-900 bg-amber-50/80 border-l-4 border-amber-400 p-2 my-2.5 rounded-r font-mono text-xs outline-none focus:ring-1 focus:ring-amber-400 cursor-text select-text" spellcheck="false">${renderFormattedContent(block.content || '[[ NOTE: Script comment... ]]')}</div>
    `;
  }

  if (isOutline) {
    return `
      <div id="${block.id}" data-block-id="${block.id}" data-scene-id="${sceneId}" data-block-type="outline" class="screenplay-block screenplay-block-text text-slate-500 uppercase tracking-widest font-sans font-bold text-xs my-2 border-b border-slate-200 pb-1 outline-none focus:bg-blue-50/50 rounded px-1 cursor-text" spellcheck="false">${renderFormattedContent(block.content || 'OUTLINE BEAT')}</div>
    `;
  }

  if (isAct) {
    return `
      <div id="${block.id}" data-block-id="${block.id}" data-scene-id="${sceneId}" data-block-type="act" class="screenplay-block screenplay-block-text text-center uppercase font-bold tracking-widest text-slate-900 my-4 text-base outline-none focus:bg-blue-50/50 rounded px-1 cursor-text underline decoration-2 underline-offset-4" spellcheck="false">${renderFormattedContent(block.content || 'ACT I')}</div>
    `;
  }

  if (isEndAct) {
    return `
      <div id="${block.id}" data-block-id="${block.id}" data-scene-id="${sceneId}" data-block-type="endact" class="screenplay-block screenplay-block-text text-center uppercase font-bold tracking-widest text-slate-900 my-4 text-sm outline-none focus:bg-blue-50/50 rounded px-1 cursor-text" spellcheck="false">${renderFormattedContent(block.content || 'END OF ACT I')}</div>
    `;
  }

  if (isSequence) {
    return `
      <div id="${block.id}" data-block-id="${block.id}" data-scene-id="${sceneId}" data-block-type="sequence" class="screenplay-block screenplay-block-text uppercase font-bold tracking-wide text-slate-800 my-3 text-sm outline-none focus:bg-blue-50/50 rounded px-1 cursor-text" spellcheck="false">${renderFormattedContent(block.content || 'SEQUENCE 1')}</div>
    `;
  }

  if (isDual) {
    return `
      <div id="${block.id}" data-block-id="${block.id}" data-scene-id="${sceneId}" data-block-type="dual" class="screenplay-block screenplay-dual-dialogue-grid">
        <div class="flex flex-col">
          <div class="screenplay-block-text text-center font-bold uppercase text-slate-900 outline-none focus:bg-blue-50/50 rounded px-1 cursor-text" spellcheck="false">${renderFormattedContent(block.char1 || 'CHARACTER A')}</div>
          <div class="screenplay-block-text text-left text-slate-900 text-xs sm:text-sm mt-1 outline-none focus:bg-blue-50/50 rounded px-1 cursor-text" spellcheck="false">${renderFormattedContent(block.dia1 || 'Dialogue A')}</div>
        </div>
        <div class="flex flex-col">
          <div class="screenplay-block-text text-center font-bold uppercase text-slate-900 outline-none focus:bg-blue-50/50 rounded px-1 cursor-text" spellcheck="false">${renderFormattedContent(block.char2 || 'CHARACTER B')}</div>
          <div class="screenplay-block-text text-left text-slate-900 text-xs sm:text-sm mt-1 outline-none focus:bg-blue-50/50 rounded px-1 cursor-text" spellcheck="false">${renderFormattedContent(block.dia2 || 'Dialogue B')}</div>
        </div>
      </div>
    `;
  }

  if (isLyrics) {
    return `
      <div id="${block.id}" data-block-id="${block.id}" data-scene-id="${sceneId}" data-block-type="lyrics" class="screenplay-block screenplay-block-text text-center italic text-slate-800 my-2.5 outline-none focus:bg-blue-50/50 rounded px-1 cursor-text" spellcheck="false">${renderFormattedContent(block.content || '♫ Musical lyrics... ♫')}</div>
    `;
  }

  if (isImage) {
    const safeUrl = block.url || block.content || 'https://images.unsplash.com/photo-1536440136628-849c177e76a1?w=800&auto=format&fit=crop&q=80';
    const safeCaption = escapeHtml(block.caption || '');
    return `
      <div id="${block.id}" data-block-id="${block.id}" data-scene-id="${sceneId}" data-block-type="image" class="screenplay-block my-4 flex flex-col items-center group relative border border-slate-200 rounded-xl overflow-hidden bg-slate-50 p-2.5 shadow-2xs transition-all">
        <div class="w-full flex items-center justify-center min-h-[180px] max-h-[420px] rounded-lg bg-slate-100 overflow-hidden relative border border-slate-200/60">
          <img src="${safeUrl}" alt="${safeCaption || 'Storyboard'}" class="max-h-[400px] w-auto max-w-full object-contain rounded-md shadow-xs bg-white pointer-events-none" onerror="this.onerror=null; this.src='https://images.unsplash.com/photo-1536440136628-849c177e76a1?w=800&auto=format&fit=crop&q=80';" loading="eager" />
        </div>
        <div class="screenplay-block-text text-[11px] font-sans text-slate-600 italic mt-2 text-center outline-none px-2 py-0.5 rounded focus:bg-white w-full cursor-text" data-placeholder="Add a storyboard caption...">${safeCaption || 'Storyboard visual concept'}</div>
      </div>
    `;
  }

  return `
    <div id="${block.id}" data-block-id="${block.id}" data-scene-id="${sceneId}" data-block-type="action" class="screenplay-block screenplay-block-text text-slate-900 text-left mb-3 leading-relaxed outline-none focus:bg-blue-50/50 rounded px-1 cursor-text" spellcheck="false">${renderFormattedContent(block.content)}</div>
  `;
}

export function renderFormattedContent(text) {
  if (!text) return '';
  const cleaned = cleanScreenplayContent(text);
  if (!cleaned) return '';
  if (!/<[a-z][\s\S]*>/i.test(cleaned)) {
    return escapeHtml(cleaned);
  }
  try {
    const parser = new DOMParser();
    const doc = parser.parseFromString(`<body>${cleaned}</body>`, 'text/html');
    const allowedTags = new Set(['B', 'STRONG', 'I', 'EM', 'U', 'S', 'STRIKE', 'DEL', 'BR', 'SPAN']);
    
    function sanitize(node) {
      const children = Array.from(node.childNodes);
      for (const child of children) {
        if (child.nodeType === Node.ELEMENT_NODE) {
          if (child.tagName === 'SPAN') {
            const isLineThrough = child.style?.textDecoration?.includes('line-through') || child.style?.textDecorationLine?.includes('line-through');
            if (isLineThrough) {
              const sTag = document.createElement('s');
              sTag.innerHTML = child.innerHTML;
              node.replaceChild(sTag, child);
              sanitize(sTag);
              continue;
            }
          }
          if (!allowedTags.has(child.tagName)) {
            const textNode = document.createTextNode(child.textContent || '');
            node.replaceChild(textNode, child);
          } else {
            while (child.attributes.length > 0) {
              child.removeAttribute(child.attributes[0].name);
            }
            sanitize(child);
          }
        }
      }
    }
    sanitize(doc.body);
    return cleanScreenplayContent(doc.body.innerHTML);
  } catch (_) {
    return escapeHtml(cleaned);
  }
}

function escapeHtml(text) {
  if (!text) return '';
  return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

// =========================================================================
// BLOCK INPUT & CURSOR INTEGRITY & SENTENCE AUTO-CAPITALIZATION
// =========================================================================

// Sentence Auto-Capitalization for Action & Dialogue lines:
// Capitalizes first word at the beginning and after full stops (and sentence terminators)
export function capitalizeSentenceStarters(text) {
  if (!text || typeof text !== 'string') return text;

  // 1. Beginning of line/paragraph (ignoring leading whitespace and optional quotes/parentheses)
  let result = text.replace(/^(\s*["'“‘(]*)([a-z\u00E0-\u00FC])/u, (m, prefix, char) => {
    return prefix + char.toUpperCase();
  });

  // 2. After a full stop (or ! or ?) followed by optional closing punctuation, whitespace and optional opening quotes/brackets
  result = result.replace(/([.!?]["'”’)]*\s+["'“‘(]*)([a-z\u00E0-\u00FC])/gu, (m, prefix, char) => {
    return prefix + char.toUpperCase();
  });

  // 3. After newline / paragraph break
  result = result.replace(/(\n\s*["'“‘(]*)([a-z\u00E0-\u00FC])/gu, (m, prefix, char) => {
    return prefix + char.toUpperCase();
  });

  return result;
}

function getCaretCharacterOffsetWithin(element, targetNode = null, targetOffset = null) {
  let caretOffset = 0;
  if (!element) return 0;
  if (targetNode !== null && targetOffset !== null) {
    try {
      const range = document.createRange();
      range.selectNodeContents(element);
      range.setEnd(targetNode, targetOffset);
      return range.toString().length;
    } catch (_) {
      return 0;
    }
  }
  const sel = window.getSelection();
  if (sel && sel.rangeCount > 0) {
    const range = sel.getRangeAt(0);
    const preCaretRange = range.cloneRange();
    preCaretRange.selectNodeContents(element);
    preCaretRange.setEnd(range.endContainer, range.endOffset);
    caretOffset = preCaretRange.toString().length;
  }
  return caretOffset;
}

function setCaretCharacterOffsetWithin(element, offset) {
  const sel = window.getSelection();
  if (!sel) return;
  const range = document.createRange();

  if (offset <= 0) {
    range.selectNodeContents(element);
    range.collapse(true);
    sel.removeAllRanges();
    sel.addRange(range);
    return;
  }

  let currentOffset = 0;
  let found = false;

  function traverseNodes(node) {
    if (found) return;
    if (node.nodeType === Node.TEXT_NODE) {
      const len = node.nodeValue.length;
      if (currentOffset + len >= offset) {
        range.setStart(node, Math.min(offset - currentOffset, len));
        range.collapse(true);
        found = true;
        return;
      }
      currentOffset += len;
    } else {
      for (let i = 0; i < node.childNodes.length; i++) {
        traverseNodes(node.childNodes[i]);
        if (found) return;
      }
    }
  }

  traverseNodes(element);
  if (!found) {
    range.selectNodeContents(element);
    range.collapse(false);
  }
  sel.removeAllRanges();
  sel.addRange(range);
}

// =========================================================================
// SCRIPTORA CONTINUOUS DOCUMENT-WIDE SELECTION, CLIPBOARD & INPUT ENGINE
// =========================================================================

let selectionChangeHandlerRef = null;

export function getBlockEditable(blockEl) {
  if (!blockEl) return null;
  if (blockEl.classList && blockEl.classList.contains('screenplay-block-text')) return blockEl;
  return blockEl.querySelector('.screenplay-block-text') || blockEl;
}

export function getFirstTextNode(el) {
  if (!el) return null;
  if (el.nodeType === Node.TEXT_NODE) return el;
  for (let child of el.childNodes) {
    const found = getFirstTextNode(child);
    if (found) return found;
  }
  return null;
}

export function getLastTextNode(el) {
  if (!el) return null;
  if (el.nodeType === Node.TEXT_NODE) return el;
  for (let i = el.childNodes.length - 1; i >= 0; i--) {
    const found = getLastTextNode(el.childNodes[i]);
    if (found) return found;
  }
  return null;
}

export function getBlockPlainText(blockEl) {
  const ed = getBlockEditable(blockEl);
  if (!ed) return '';
  return (ed.innerText !== undefined ? ed.innerText : (ed.textContent || '')).replace(/\u00A0/g, ' ').replace(/\n$/, '');
}

export function getNodeAndOffsetAtCharacterOffset(element, offset) {
  if (!element) return null;
  let currentOffset = 0;
  let result = null;

  function traverse(node) {
    if (result) return;
    if (node.nodeType === Node.TEXT_NODE) {
      const len = node.nodeValue.length;
      if (currentOffset + len >= offset) {
        result = { node, offset: Math.min(offset - currentOffset, len) };
        return;
      }
      currentOffset += len;
    } else {
      for (let i = 0; i < node.childNodes.length; i++) {
        traverse(node.childNodes[i]);
        if (result) return;
      }
    }
  }

  traverse(element);
  if (!result) {
    const lastNode = getLastTextNode(element) || element;
    result = { node: lastNode, offset: lastNode.nodeType === Node.TEXT_NODE ? lastNode.nodeValue.length : 0 };
  }
  return result;
}

export function selectAllScreenplayText() {
  const container = document.getElementById('screenplay-pages-container');
  if (!container) return;
  const blocks = Array.from(container.querySelectorAll('.screenplay-block:not([data-block-type="pagebreak"])'));
  if (blocks.length === 0) return;

  const firstBlock = blocks[0];
  const lastBlock = blocks[blocks.length - 1];
  const firstEd = getBlockEditable(firstBlock) || firstBlock;
  const lastEd = getBlockEditable(lastBlock) || lastBlock;

  const firstNode = getFirstTextNode(firstEd) || firstEd;
  const lastNode = getLastTextNode(lastEd) || lastEd;

  try {
    const range = document.createRange();
    range.setStart(firstNode, 0);
    range.setEnd(lastNode, lastNode.nodeType === Node.TEXT_NODE ? lastNode.textContent.length : lastNode.childNodes.length);

    const sel = window.getSelection();
    sel.removeAllRanges();
    sel.addRange(range);
  } catch (_) {}
}

function resolveRangeEndpointBlock(node, allBlocks, range, fromEnd = false) {
  if (!node || allBlocks.length === 0) return null;
  const el = node.nodeType === Node.ELEMENT_NODE ? node : node.parentElement;
  const direct = el?.closest?.('.screenplay-block:not([data-block-type="pagebreak"])');
  if (direct && allBlocks.includes(direct)) return direct;

  if (!fromEnd) {
    return allBlocks.find(b => {
      try { return range.intersectsNode(b); } catch (_) { return false; }
    }) || allBlocks[0];
  }
  for (let i = allBlocks.length - 1; i >= 0; i--) {
    try {
      if (range.intersectsNode(allBlocks[i])) return allBlocks[i];
    } catch (_) {}
  }
  return allBlocks[allBlocks.length - 1];
}

function getNormalizedSelectionSpan(sel, container) {
  if (!sel || sel.rangeCount === 0 || !container) return null;
  const range = sel.getRangeAt(0);
  const allBlocks = Array.from(container.querySelectorAll('.screenplay-block:not([data-block-type="pagebreak"])'));
  if (allBlocks.length === 0) return null;

  let startBlock = resolveRangeEndpointBlock(range.startContainer, allBlocks, range, false);
  let endBlock = resolveRangeEndpointBlock(range.endContainer, allBlocks, range, true);
  if (!startBlock || !endBlock) return null;

  let idxA = allBlocks.indexOf(startBlock);
  let idxB = allBlocks.indexOf(endBlock);
  if (idxA === -1 || idxB === -1) return null;

  let startNode = range.startContainer;
  let startNodeOffset = range.startOffset;
  let endNode = range.endContainer;
  let endNodeOffset = range.endOffset;

  if (idxA > idxB) {
    [startBlock, endBlock] = [endBlock, startBlock];
    [idxA, idxB] = [idxB, idxA];
    [startNode, endNode] = [endNode, startNode];
    [startNodeOffset, endNodeOffset] = [endNodeOffset, startNodeOffset];
  }

  const firstEd = getBlockEditable(startBlock);
  const lastEd = getBlockEditable(endBlock);
  let firstOffset = firstEd ? getCaretCharacterOffsetWithin(firstEd, startNode, startNodeOffset) : 0;
  let lastOffset = lastEd ? getCaretCharacterOffsetWithin(lastEd, endNode, endNodeOffset) : 0;
  if (startBlock === endBlock && firstOffset > lastOffset) {
    [firstOffset, lastOffset] = [lastOffset, firstOffset];
  }

  return {
    range,
    allBlocks,
    firstBlock: startBlock,
    lastBlock: endBlock,
    firstIdx: idxA,
    lastIdx: idxB,
    firstEd,
    lastEd,
    firstOffset,
    lastOffset,
    isMultiBlock: startBlock !== endBlock
  };
}

function findModelBlockLocation(blockId) {
  if (!currentScreenplay?.scenes || !blockId) return null;
  for (let sIdx = 0; sIdx < currentScreenplay.scenes.length; sIdx++) {
    const sc = currentScreenplay.scenes[sIdx];
    const bIdx = (sc.blocks || []).findIndex(b => b.id === blockId);
    if (bIdx !== -1) {
      return { scene: sc, sceneIdx: sIdx, block: sc.blocks[bIdx], blockIdx: bIdx };
    }
  }
  return null;
}

export function deleteCharacterRange(sel, options = {}) {
  if (!sel || sel.isCollapsed || sel.rangeCount === 0) return null;
  const container = document.getElementById('screenplay-pages-container');
  const range = sel.getRangeAt(0);
  if (!container) {
    range.deleteContents();
    return { blockId: activeBlockId, offset: 0 };
  }

  const span = getNormalizedSelectionSpan(sel, container);
  if (!span) {
    range.deleteContents();
    return { blockId: activeBlockId, offset: 0 };
  }

  if (!options.skipUndo) {
    commitTypingBurst();
    recordUndoSnapshot();
  }

  const { firstBlock, lastBlock, firstIdx, lastIdx, firstEd, lastEd, firstOffset, lastOffset, allBlocks } = span;

  if (firstBlock === lastBlock) {
    const firstText = getBlockPlainText(firstBlock);
    const keepBefore = firstText.slice(0, Math.max(0, firstOffset));
    const keepAfter = firstText.slice(Math.max(0, lastOffset));
    const mergedPlain = keepBefore + keepAfter;
    const firstId = firstBlock.getAttribute('data-block-id');

    if (firstEd) {
      firstEd.textContent = mergedPlain;
      if (!mergedPlain) firstEd.innerHTML = '<br>';
      updateBlockModel(firstBlock, escapeHtml(mergedPlain));
      setCaretCharacterOffsetWithin(firstEd, keepBefore.length);
    } else {
      range.deleteContents();
    }

    activeBlockId = firstId;
    modelRevision++;
    scheduleDiagnosticsRefresh();
    hasUnsavedChanges = true;
    updateSaveStatus('Unsaved');
    if (autoSaveEnabled) scheduleAutosave();
    updateTelemetry();
    return { blockId: firstId, offset: keepBefore.length };
  }

  const firstText = getBlockPlainText(firstBlock);
  const lastText = getBlockPlainText(lastBlock);
  const keepBefore = firstText.slice(0, Math.max(0, firstOffset));
  const keepAfter = lastText.slice(Math.max(0, lastOffset));

  const firstId = firstBlock.getAttribute('data-block-id');
  const lastId = lastBlock.getAttribute('data-block-id');

  const toDeleteIds = new Set();
  for (let i = firstIdx + 1; i < lastIdx; i++) {
    toDeleteIds.add(allBlocks[i].getAttribute('data-block-id'));
  }

  // Also remove any page breaks located between firstBlock and lastBlock in document order
  const allDOMBlocks = Array.from(container.querySelectorAll('.screenplay-block'));
  const domIdxA = allDOMBlocks.indexOf(firstBlock);
  const domIdxB = allDOMBlocks.indexOf(lastBlock);
  if (domIdxA !== -1 && domIdxB !== -1) {
    const minD = Math.min(domIdxA, domIdxB);
    const maxD = Math.max(domIdxA, domIdxB);
    for (let i = minD + 1; i < maxD; i++) {
      const midId = allDOMBlocks[i].getAttribute('data-block-id');
      if (midId && midId !== firstId && midId !== lastId) {
        toDeleteIds.add(midId);
      }
    }
  }

  const firstType = firstBlock.getAttribute('data-block-type');
  const lastType = lastBlock.getAttribute('data-block-type');
  const shouldMerge = (firstType === lastType) || (firstType === 'action' && lastType === 'dialogue') || !keepAfter;

  if (shouldMerge) {
    toDeleteIds.add(lastId);
  }

  (currentScreenplay.scenes || []).forEach(sc => {
    if (!sc.blocks) return;
    sc.blocks = sc.blocks.filter(b => !toDeleteIds.has(b.id));
    const bFirst = sc.blocks.find(x => x.id === firstId);
    if (bFirst) {
      const nextContent = shouldMerge ? (keepBefore + keepAfter) : keepBefore;
      bFirst.content = escapeHtml(nextContent);
      if (bFirst.type === 'scene') {
        const parsed = parseSceneHeading(nextContent);
        bFirst.intExt = parsed.intExt;
        bFirst.location = parsed.location;
        bFirst.time = parsed.time;
        sc.slugline = nextContent;
        sc.location = parsed.location;
        sc.time = parsed.time;
      }
    }
    if (!shouldMerge) {
      const bLast = sc.blocks.find(x => x.id === lastId);
      if (bLast) {
        bLast.content = escapeHtml(keepAfter);
      }
    }
  });

  // Remove scenes left completely empty when multiple scenes exist
  if (currentScreenplay.scenes.length > 1) {
    const surviving = currentScreenplay.scenes.filter(sc => Array.isArray(sc.blocks) && sc.blocks.length > 0);
    if (surviving.length > 0) {
      currentScreenplay.scenes = surviving;
      currentScreenplay.scenes.forEach((sc, idx) => { sc.number = idx + 1; });
    }
  }
  if (currentScreenplay.scenes.length === 1 && (!currentScreenplay.scenes[0].blocks || currentScreenplay.scenes[0].blocks.length === 0)) {
    const fallbackId = generateUniqueBlockId();
    currentScreenplay.scenes[0].blocks = [{ id: fallbackId, type: 'action', content: '' }];
  }

  modelRevision++;
  hasUnsavedChanges = true;
  updateSaveStatus('Unsaved');
  if (autoSaveEnabled) scheduleAutosave();

  if (currentScreenplay) {
    lastSyncedBaseScreenplay = JSON.parse(JSON.stringify({ scenes: currentScreenplay.scenes || [], title: currentScreenplay.title || '' }));
  }
  renderScreenplayPages();
  populateNavigators();
  updateTelemetry();

  const targetEl = document.getElementById(firstId) || document.querySelector('.screenplay-block:not([data-block-type="pagebreak"])');
  const resolvedId = targetEl?.getAttribute('data-block-id') || firstId;
  if (targetEl) {
    const ed = getBlockEditable(targetEl);
    if (ed) {
      activeBlockId = resolvedId;
      ed.focus({ preventScroll: true });
      setCaretCharacterOffsetWithin(ed, keepBefore.length);
      highlightElementButton(targetEl.getAttribute('data-block-type') || 'action');
    }
  }

  return { blockId: resolvedId, offset: keepBefore.length };
}

export function extractPlainTextFromClipboardHtml(html) {
  if (!html || typeof html !== 'string') return '';
  try {
    const doc = new DOMParser().parseFromString(html, 'text/html');
    const body = doc.body;
    if (!body) return '';

    const BLOCK_TAGS = new Set([
      'ADDRESS', 'ARTICLE', 'ASIDE', 'BLOCKQUOTE', 'DIV', 'DL', 'DT', 'DD',
      'FIELDSET', 'FIGCAPTION', 'FIGURE', 'FOOTER', 'FORM', 'H1', 'H2', 'H3',
      'H4', 'H5', 'H6', 'HEADER', 'HGROUP', 'HR', 'LI', 'MAIN', 'NAV', 'OL',
      'P', 'PRE', 'SECTION', 'TABLE', 'TR', 'UL'
    ]);

    const parts = [];
    const walk = (node) => {
      if (node.nodeType === Node.TEXT_NODE) {
        parts.push(node.nodeValue || '');
        return;
      }
      if (node.nodeType !== Node.ELEMENT_NODE) return;
      const tag = node.tagName;
      if (tag === 'STYLE' || tag === 'SCRIPT' || tag === 'META' || tag === 'LINK') return;
      if (tag === 'BR') {
        parts.push('\n');
        return;
      }
      const isBlock = BLOCK_TAGS.has(tag);
      if (isBlock && parts.length > 0 && !parts[parts.length - 1].endsWith('\n')) {
        parts.push('\n');
      }
      for (const child of node.childNodes) {
        walk(child);
      }
      if (isBlock && parts.length > 0 && !parts[parts.length - 1].endsWith('\n')) {
        parts.push('\n');
      }
    };

    walk(body);
    return parts.join('').replace(/\u00A0/g, ' ').replace(/\r\n?/g, '\n');
  } catch (_) {
    return html.replace(/<br\s*\/?>/gi, '\n').replace(/<\/(p|div|li|h[1-6]|tr)>/gi, '\n').replace(/<[^>]+>/g, '');
  }
}

function classifyPastedLine(line, prevType, hasNextLine, defaultType, hadBlankLineBefore) {
  const trimmed = line.trim();
  if (!trimmed) return defaultType || 'action';

  // Fountain forced syntax (P2 ds_27 rules)
  if (/^\.(?!\.).+/.test(trimmed)) return 'scene';
  if (/^!/.test(trimmed)) return 'action';
  if (/^@(?!.*:$).+/.test(trimmed) && hasNextLine) return 'character';
  if (/^>.*[^<]$/.test(trimmed) || trimmed === '>') return 'transition';
  if (/^\[\[.*\]\]$/.test(trimmed) || /^#{1,6}\s*.+/.test(trimmed) || (/^=/.test(trimmed) && !/^={3,}/.test(trimmed))) return 'note';

  // Scene Heading
  if (/^(INT\.|EXT\.|INT\.\/EXT\.|EXT\.\/INT\.|INT\/EXT\.|I\/E\.?|EST\.)(\s|$|-)/i.test(trimmed)) {
    return 'scene';
  }

  // Transition
  if (
    /^(FADE IN:|FADE OUT\.?|FADE TO BLACK\.?|CUT TO BLACK\.?|SMASH CUT TO:|MATCH CUT TO:|DISSOLVE TO:|WIPE TO:|CUT TO:|BACK TO:|IRIS IN:|IRIS OUT\.?)$/i.test(trimmed) ||
    (/^[A-Z0-9\s.'-]+TO:$/.test(trimmed) && trimmed.length <= 42)
  ) {
    return 'transition';
  }

  // Parenthetical
  if (/^\([^)]{1,140}\)$/.test(trimmed)) {
    return 'parenthetical';
  }

  // Camera Shot
  if (/^(ANGLE ON|CLOSE ON|CLOSE UP|WIDE SHOT|EXTREME CLOSE UP|INSERT|POV|BACK TO SCENE|TWO SHOT|MONTAGE|SERIES OF SHOTS)\b/i.test(trimmed) && trimmed === trimmed.toUpperCase()) {
    return 'shot';
  }

  // Character Cue (uppercase short line followed by dialogue/parenthetical)
  const strippedCue = trimmed.replace(/\s*\((V\.O\.|O\.S\.|O\.C\.|CONT'D|CONTINUING|PRE-LAP|FILTER|ON PHONE|ON TV|SUBTITLED)\)\s*/gi, '').trim();
  const hasLetter = /[A-Z]/.test(strippedCue);
  const looksLikeCue =
    hasNextLine &&
    prevType !== 'character' &&
    prevType !== 'parenthetical' &&
    hasLetter &&
    strippedCue.length >= 1 &&
    strippedCue.length <= 45 &&
    trimmed === trimmed.toUpperCase() &&
    !/[.!?:]$/.test(strippedCue);

  if (looksLikeCue) {
    return 'character';
  }

  if (prevType === 'character' || prevType === 'parenthetical') {
    return 'dialogue';
  }

  if (prevType === 'dialogue' && !hadBlankLineBefore) {
    return 'dialogue';
  }

  if (defaultType && defaultType !== 'scene' && defaultType !== 'character' && defaultType !== 'transition') {
    return hadBlankLineBefore ? 'action' : defaultType;
  }

  return 'action';
}

export function parsePastedTextToBlocks(rawText, rawHtml = '', defaultType = 'action') {
  let sourceText = typeof rawText === 'string' ? rawText : '';
  const hasNewlineInPlain = /[\r\n]/.test(sourceText);
  if ((!sourceText || (!hasNewlineInPlain && /<(p|div|li|br|h[1-6])\b/i.test(rawHtml || ''))) && rawHtml) {
    const htmlText = extractPlainTextFromClipboardHtml(rawHtml);
    if (htmlText && htmlText.length >= sourceText.length) {
      sourceText = htmlText;
    }
  }

  const normalized = sourceText.replace(/\u00A0/g, ' ').replace(/\r\n?/g, '\n');
  if (!normalized) return [];

  const rawLines = normalized.split('\n');
  const entries = [];
  let pendingBlank = false;
  for (let i = 0; i < rawLines.length; i++) {
    const line = rawLines[i].replace(/\s+$/g, '');
    if (line.trim().length === 0) {
      pendingBlank = true;
      continue;
    }
    entries.push({ text: line.trim(), hadBlankBefore: pendingBlank });
    pendingBlank = false;
  }

  if (entries.length === 0 && !normalized.includes('\n')) {
    return [{ type: defaultType || 'action', text: normalized }];
  }

  if (entries.length === 1 && !normalized.includes('\n')) {
    return [{ type: defaultType || 'action', text: rawLines[0] }];
  }

  const blocks = [];
  let prevType = defaultType;
  for (let i = 0; i < entries.length; i++) {
    const entry = entries[i];
    const hasNext = i + 1 < entries.length;
    const type = classifyPastedLine(entry.text, prevType, hasNext, defaultType, entry.hadBlankBefore);
    blocks.push({ type, text: entry.text });
    prevType = type;
  }
  return blocks;
}

export function applyPastedContent(rawText, rawHtml = '', options = {}) {
  if (!currentScreenplay) return false;
  const container = document.getElementById('screenplay-pages-container');
  const sel = window.getSelection();

  let firstId = null;
  let lastId = null;
  let firstOffset = 0;
  let lastOffset = 0;
  let firstType = 'action';
  let lastType = 'action';
  let firstText = '';
  let lastText = '';
  const toDeleteIds = new Set();

  if (container && sel && sel.rangeCount > 0) {
    const span = getNormalizedSelectionSpan(sel, container);
    if (span) {
      firstId = span.firstBlock.getAttribute('data-block-id');
      lastId = span.lastBlock.getAttribute('data-block-id');
      firstOffset = span.firstOffset;
      lastOffset = span.lastOffset;
      firstType = span.firstBlock.getAttribute('data-block-type') || 'action';
      lastType = span.lastBlock.getAttribute('data-block-type') || firstType;
      firstText = getBlockPlainText(span.firstBlock);
      lastText = span.firstBlock === span.lastBlock ? firstText : getBlockPlainText(span.lastBlock);

      for (let i = span.firstIdx + 1; i < span.lastIdx; i++) {
        toDeleteIds.add(span.allBlocks[i].getAttribute('data-block-id'));
      }
      const allDOMBlocks = Array.from(container.querySelectorAll('.screenplay-block'));
      const domA = allDOMBlocks.indexOf(span.firstBlock);
      const domB = allDOMBlocks.indexOf(span.lastBlock);
      if (domA !== -1 && domB !== -1) {
        const minD = Math.min(domA, domB);
        const maxD = Math.max(domA, domB);
        for (let i = minD + 1; i < maxD; i++) {
          const midId = allDOMBlocks[i].getAttribute('data-block-id');
          if (midId && midId !== firstId && midId !== lastId) {
            toDeleteIds.add(midId);
          }
        }
      }
      if (lastId && lastId !== firstId) {
        toDeleteIds.add(lastId);
      }
    }
  }

  if (!firstId && activeBlockId) {
    const loc = findModelBlockLocation(activeBlockId);
    if (loc) {
      firstId = loc.block.id;
      lastId = firstId;
      firstType = loc.block.type || 'action';
      lastType = firstType;
      const el = document.getElementById(firstId);
      firstText = el ? getBlockPlainText(el) : (loc.block.content || '').replace(/<[^>]+>/g, '');
      lastText = firstText;
      firstOffset = firstText.length;
      lastOffset = firstText.length;
    }
  }

  if (!firstId) {
    const fallbackScene = currentScreenplay.scenes?.[0];
    const fallbackBlock = fallbackScene?.blocks?.[0];
    if (!fallbackBlock) return false;
    firstId = fallbackBlock.id;
    lastId = firstId;
    firstType = fallbackBlock.type || 'action';
    lastType = firstType;
    const el = document.getElementById(firstId);
    firstText = el ? getBlockPlainText(el) : (fallbackBlock.content || '').replace(/<[^>]+>/g, '');
    lastText = firstText;
    firstOffset = firstText.length;
    lastOffset = firstText.length;
  }

  const parsedBlocks = options.preserveSingleBlock
    ? [{ type: firstType, text: String(rawText || '') }]
    : parsePastedTextToBlocks(rawText, rawHtml, firstType);

  if (!parsedBlocks || parsedBlocks.length === 0) return false;

  commitTypingBurst();
  recordUndoSnapshot();

  const keepBefore = firstText.slice(0, Math.max(0, firstOffset));
  const keepAfter = lastText.slice(Math.max(0, lastOffset));

  // Fast path: single-line inline paste within one block
  if (parsedBlocks.length === 1 && firstId === lastId && parsedBlocks[0].type !== 'scene') {
    const mergedPlain = keepBefore + parsedBlocks[0].text + keepAfter;
    const targetEl = document.getElementById(firstId);
    const ed = targetEl ? getBlockEditable(targetEl) : null;
    const caretTarget = keepBefore.length + parsedBlocks[0].text.length;

    if (ed) {
      ed.textContent = mergedPlain;
      if (!mergedPlain) ed.innerHTML = '<br>';
      updateBlockModel(targetEl, escapeHtml(mergedPlain));
      setCaretCharacterOffsetWithin(ed, caretTarget);
    } else {
      const loc = findModelBlockLocation(firstId);
      if (loc) loc.block.content = escapeHtml(mergedPlain);
    }

    activeBlockId = firstId;
    modelRevision++;
    scheduleDiagnosticsRefresh();
    hasUnsavedChanges = true;
    updateSaveStatus('Unsaved');
    if (autoSaveEnabled) scheduleAutosave();
    scheduleTelemetryUpdate();
    scheduleDynamicPaginationCheck();
    return true;
  }

  // Atomic multi-block / multi-page paste into currentScreenplay.scenes
  (currentScreenplay.scenes || []).forEach(sc => {
    if (sc.blocks) {
      sc.blocks = sc.blocks.filter(b => !toDeleteIds.has(b.id));
    }
  });
  if (currentScreenplay.scenes.length > 1) {
    const surviving = currentScreenplay.scenes.filter(sc => Array.isArray(sc.blocks) && sc.blocks.length > 0);
    if (surviving.length > 0) {
      currentScreenplay.scenes = surviving;
    }
  }

  const anchorLoc = findModelBlockLocation(firstId);
  if (!anchorLoc) return false;

  const anchorScene = anchorLoc.scene;
  const anchorBlock = anchorLoc.block;
  const trailingExistingBlocks = anchorScene.blocks.slice(anchorLoc.blockIdx + 1);
  const headExistingBlocks = anchorScene.blocks.slice(0, anchorLoc.blockIdx);

  const builtModelBlocks = parsedBlocks.map(item => ({
    id: generateUniqueBlockId(),
    type: item.type || 'action',
    content: escapeHtml(item.text)
  }));

  let caretBlockId = null;
  let caretOffset = 0;

  if (keepBefore.trim().length === 0) {
    builtModelBlocks[0].id = anchorBlock.id;
    caretBlockId = builtModelBlocks[builtModelBlocks.length - 1].id;
    caretOffset = parsedBlocks[parsedBlocks.length - 1].text.length;
  } else {
    anchorBlock.content = escapeHtml(keepBefore.replace(/\s+$/, ''));
    headExistingBlocks.push(anchorBlock);
    caretBlockId = builtModelBlocks[builtModelBlocks.length - 1].id;
    caretOffset = parsedBlocks[parsedBlocks.length - 1].text.length;
  }

  if (keepAfter.length > 0) {
    const lastInserted = builtModelBlocks[builtModelBlocks.length - 1];
    const lastPlain = parsedBlocks[parsedBlocks.length - 1].text;
    if (lastInserted.type === 'scene' || lastInserted.type === 'transition' || lastInserted.type === 'character') {
      builtModelBlocks.push({
        id: generateUniqueBlockId(),
        type: lastType === 'scene' ? 'action' : (lastType || 'action'),
        content: escapeHtml(keepAfter.trimStart())
      });
    } else {
      lastInserted.content = escapeHtml(lastPlain + keepAfter);
    }
  }

  const combinedSequence = [...headExistingBlocks, ...builtModelBlocks, ...trailingExistingBlocks];
  const splitScenes = [];
  let workingBlocks = [];
  combinedSequence.forEach((blk, idx) => {
    if (blk.type === 'scene' && idx > 0 && workingBlocks.length > 0) {
      splitScenes.push(workingBlocks);
      workingBlocks = [blk];
    } else {
      workingBlocks.push(blk);
    }
  });
  if (workingBlocks.length > 0) {
    splitScenes.push(workingBlocks);
  }

  const updateSceneSlugMeta = (sc) => {
    const firstSceneBlk = sc.blocks.find(b => b.type === 'scene');
    if (firstSceneBlk) {
      const plain = (firstSceneBlk.content || '').replace(/<[^>]+>/g, '');
      const parsed = parseSceneHeading(plain);
      firstSceneBlk.intExt = parsed.intExt;
      firstSceneBlk.location = parsed.location;
      firstSceneBlk.time = parsed.time;
      sc.slugline = plain;
      sc.location = parsed.location;
      sc.time = parsed.time;
    }
  };

  anchorScene.blocks = splitScenes[0] || [];
  updateSceneSlugMeta(anchorScene);

  if (splitScenes.length > 1) {
    const newScenes = splitScenes.slice(1).map(grp => {
      const sc = {
        id: generateUniqueBlockId('scene'),
        number: 1,
        actId: anchorScene.actId || currentScreenplay.acts?.[0]?.id || 'act-1',
        slugline: '',
        blocks: grp
      };
      updateSceneSlugMeta(sc);
      return sc;
    });
    currentScreenplay.scenes.splice(anchorLoc.sceneIdx + 1, 0, ...newScenes);
  }

  currentScreenplay.scenes.forEach((sc, idx) => { sc.number = idx + 1; });

  modelRevision++;
  hasUnsavedChanges = true;
  updateSaveStatus('Unsaved');
  if (autoSaveEnabled) scheduleAutosave();

  if (currentScreenplay) {
    lastSyncedBaseScreenplay = JSON.parse(JSON.stringify({ scenes: currentScreenplay.scenes || [], title: currentScreenplay.title || '' }));
  }
  renderScreenplayPages();
  populateNavigators();
  updateTelemetry();

  if (caretBlockId) {
    const targetEl = document.getElementById(caretBlockId);
    if (targetEl) {
      const ed = getBlockEditable(targetEl);
      if (ed) {
        activeBlockId = caretBlockId;
        ed.focus({ preventScroll: true });
        setCaretCharacterOffsetWithin(ed, caretOffset);
        highlightElementButton(targetEl.getAttribute('data-block-type') || 'action');
        try { targetEl.scrollIntoView({ behavior: 'auto', block: 'nearest' }); } catch (_) {}
      }
    }
  }

  return true;
}

export function setupMultiBlockSelectionEngine() {
  // Native OS/browser document-wide selection is enabled directly on #screenplay-pages-container.
}

export function attachContainerListeners() {
  const container = document.getElementById('screenplay-pages-container');
  if (!container) return;

  if (!selectionChangeHandlerRef) {
    selectionChangeHandlerRef = () => {
      const activeContainer = document.getElementById('screenplay-pages-container');
      if (!activeContainer) return;
      const sel = window.getSelection();
      if (!sel || sel.rangeCount === 0) {
        hideSelectionFloatingToolbar();
        return;
      }
      const node = sel.anchorNode;
      if (!node) {
        hideSelectionFloatingToolbar();
        return;
      }
      const el = node.nodeType === Node.ELEMENT_NODE ? node : node.parentElement;
      if (!el || !activeContainer.contains(el)) {
        hideSelectionFloatingToolbar();
        return;
      }
      updateSelectionFloatingToolbar(sel, activeContainer);

      const block = el.closest('.screenplay-block:not([data-block-type="pagebreak"])');
      if (block) {
        const bId = block.getAttribute('data-block-id');
        if (bId) {
          activeBlockId = bId;
          highlightElementButton(block.getAttribute('data-block-type') || 'action');
          syncElementBarWithCursor();
        }
      }
    };
    document.addEventListener('selectionchange', selectionChangeHandlerRef);
  }

  if (container.__scriptoraContainerListenersAttached) return;
  container.__scriptoraContainerListenersAttached = true;

  const syncActiveBlockFromSelection = () => {
    const sel = window.getSelection();
    if (!sel || sel.rangeCount === 0) return;
    const node = sel.anchorNode;
    if (!node) return;
    const el = node.nodeType === Node.ELEMENT_NODE ? node : node.parentElement;
    if (!el || !container.contains(el)) return;
    const block = el.closest('.screenplay-block');
    if (block) {
      const bId = block.getAttribute('data-block-id');
      if (bId) {
        activeBlockId = bId;
        const type = block.getAttribute('data-block-type') || 'action';
        highlightElementButton(type);
        syncElementBarWithCursor();
      }
    }
  };

  container.addEventListener('click', (e) => {
    const sel = window.getSelection();
    const hasTextSelection = sel && !sel.isCollapsed && sel.rangeCount > 0 && sel.toString().length > 0;
    if (hasTextSelection) {
      syncActiveBlockFromSelection();
      return;
    }

    if (e.target.classList.contains('screenplay-page-sheet') || e.target.classList.contains('page-blocks-wrapper')) {
      const page = e.target.closest('.screenplay-page-sheet');
      const blocks = page ? Array.from(page.querySelectorAll('.screenplay-block:not([data-block-type="pagebreak"])')) : [];
      if (blocks.length > 0) {
        let closest = blocks[0];
        let minDist = Infinity;
        blocks.forEach(b => {
          const rect = b.getBoundingClientRect();
          const dist = Math.abs(rect.top + rect.height / 2 - e.clientY);
          if (dist < minDist) {
            minDist = dist;
            closest = b;
          }
        });
        const ed = getBlockEditable(closest);
        if (ed) {
          setCursorAtEnd(ed);
          activeBlockId = closest.getAttribute('data-block-id');
          highlightElementButton(closest.getAttribute('data-block-type') || 'action');
          return;
        }
      }
    }

    const clickedBlock = e.target.closest?.('.screenplay-block');
    if (clickedBlock) {
      const type = clickedBlock.getAttribute('data-block-type') || 'action';
      const ed = getBlockEditable(clickedBlock);
      if (type === 'transition' && ed && isBlockContentEmpty(ed)) {
        triggerAutocomplete(clickedBlock, ed);
      }
    }
    syncActiveBlockFromSelection();
  });

  container.addEventListener('focusin', (e) => {
    const block = e.target?.closest?.('.screenplay-block');
    if (block) {
      activeBlockId = block.getAttribute('data-block-id');
      const type = block.getAttribute('data-block-type') || 'action';
      highlightElementButton(type);
      const ed = getBlockEditable(block);
      if (type === 'transition' && ed && isBlockContentEmpty(ed)) {
        triggerAutocomplete(block, ed);
      } else if (type !== 'transition') {
        hideAutocomplete();
      }
    }
  });

  container.addEventListener('focusout', (e) => {
    const sel = window.getSelection();
    const hasActiveSelection = sel && !sel.isCollapsed && sel.rangeCount > 0 && sel.toString().length > 0;
    const prevBlock = e.target?.closest?.('.screenplay-block');

    if (!hasActiveSelection && prevBlock) {
      const type = prevBlock.getAttribute('data-block-type') || 'action';
      const ed = getBlockEditable(prevBlock);
      if (ed) {
        if (type === 'character') {
          commitCharacterToMemory(cleanScreenplayContent(ed.innerText));
        } else if (type === 'scene') {
          const parsed = parseSceneHeading(cleanScreenplayContent(ed.innerText));
          if (parsed.location) commitLocationToMemory(parsed.location);
        }
      }
    }

    setTimeout(() => {
      const activeEl = document.activeElement;
      if (!activeEl || (!activeEl.closest('#editor-autocomplete-dropdown') && !activeEl.closest('#screenplay-pages-container'))) {
        hideAutocomplete();
      }
    }, 150);
  });

  container.addEventListener('paste', (e) => {
    e.preventDefault();
    const clipboardData = e.clipboardData || window.clipboardData;
    const plain = clipboardData?.getData('text/plain') || '';
    const html = clipboardData?.getData('text/html') || '';
    if (!plain && !html) return;
    applyPastedContent(plain, html);
  });

  container.addEventListener('cut', (e) => {
    const sel = window.getSelection();
    if (!sel || sel.isCollapsed || sel.rangeCount === 0) return;
    const selectedText = sel.toString();
    if (!selectedText) return;
    if (e.clipboardData) {
      e.preventDefault();
      e.clipboardData.setData('text/plain', selectedText);
      deleteCharacterRange(sel);
    }
  });

  container.addEventListener('drop', (e) => {
    e.preventDefault();
  });

  container.addEventListener('keydown', (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z' && !e.shiftKey) {
      e.preventDefault();
      executeUndo();
      return;
    }
    if ((e.ctrlKey || e.metaKey) && (e.key.toLowerCase() === 'y' || (e.key.toLowerCase() === 'z' && e.shiftKey))) {
      e.preventDefault();
      executeRedo();
      return;
    }

    const sel = window.getSelection();
    if (!sel || sel.rangeCount === 0) return;

    const span = getNormalizedSelectionSpan(sel, container);
    const block = span?.firstBlock || (() => {
      const node = sel.anchorNode;
      const el = node?.nodeType === Node.ELEMENT_NODE ? node : node?.parentElement;
      return el?.closest?.('.screenplay-block');
    })();
    if (!block) return;

    const type = block.getAttribute('data-block-type');
    if (type === 'pagebreak' && (e.key === 'Backspace' || e.key === 'Delete')) {
      e.preventDefault();
      const bId = block.getAttribute('data-block-id');
      if (bId) removePageBreak(bId);
      return;
    }

    const editable = getBlockEditable(block);
    if (!editable) return;

    if (sel && !sel.isCollapsed && span?.isMultiBlock) {
      if ((e.key === 'Backspace' || e.key === 'Delete') && !e.ctrlKey && !e.metaKey) {
        e.preventDefault();
        deleteCharacterRange(sel);
        return;
      }
      if (e.key === 'Enter' && !e.shiftKey && !e.ctrlKey && !e.metaKey) {
        e.preventDefault();
        const res = deleteCharacterRange(sel);
        const activeEl = res?.blockId ? document.getElementById(res.blockId) : document.getElementById(activeBlockId);
        if (activeEl) {
          const ed = getBlockEditable(activeEl);
          if (ed) {
            handleBlockKeydown(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }), activeEl, ed);
          }
        }
        return;
      }
      if (e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey) {
        e.preventDefault();
        applyPastedContent(e.key, '', { preserveSingleBlock: true });
        return;
      }
    }

    handleBlockKeydown(e, block, editable);
  });

  // Delegated beforeinput on container to intercept mobile virtual keyboard Enter, multi-block deletion & special inputs
  container.addEventListener('beforeinput', (e) => {
    if (e.defaultPrevented) return;
    if (e.inputType === 'insertFromPaste' || e.inputType === 'deleteByCut') return;

    const sel = window.getSelection();
    if (!sel || sel.rangeCount === 0) return;

    const span = getNormalizedSelectionSpan(sel, container);
    if (span && !sel.isCollapsed && span.isMultiBlock) {
      if (e.inputType === 'deleteContentBackward' || e.inputType === 'deleteContentForward') {
        e.preventDefault();
        deleteCharacterRange(sel);
        return;
      }
      if (e.inputType === 'insertText' && typeof e.data === 'string') {
        e.preventDefault();
        applyPastedContent(e.data, '', { preserveSingleBlock: true });
        return;
      }
      if (e.inputType === 'insertParagraph' || e.inputType === 'insertLineBreak') {
        e.preventDefault();
        const res = deleteCharacterRange(sel);
        const targetBlock = res?.blockId ? document.getElementById(res.blockId) : null;
        if (targetBlock) {
          const ed = getBlockEditable(targetBlock);
          if (ed) handleBlockKeydown(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }), targetBlock, ed);
        }
        return;
      }
    }

    const node = sel.anchorNode;
    if (!node) return;
    const el = node.nodeType === Node.ELEMENT_NODE ? node : node.parentElement;
    if (!el || !container.contains(el)) return;
    const block = el.closest('.screenplay-block');
    if (!block) return;
    const editable = getBlockEditable(block);
    if (!editable) return;

    // 1. Mobile Virtual Keyboard Enter / Line Break key -> contextual screenplay transitions
    if (e.inputType === 'insertParagraph' || e.inputType === 'insertLineBreak') {
      e.preventDefault();
      handleBlockKeydown(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }), block, editable);
      return;
    }

    // 2. Space on empty block
    if (e.data === ' ' || (e.inputType === 'insertText' && e.data === ' ')) {
      if (isBlockContentEmpty(editable)) {
        if (handleSpaceNavigation(block, editable)) {
          e.preventDefault();
          return;
        }
      }
    }

    // 3. Auto-detect "(" on empty dialogue or action block -> parenthetical
    const bType = block.getAttribute('data-block-type') || 'action';
    if ((bType === 'dialogue' || bType === 'action') && isBlockContentEmpty(editable)) {
      if (e.data === '(' || (e.inputType === 'insertText' && e.data === '(')) {
        e.preventDefault();
        convertBlockType(block, 'parenthetical');
        const updatedBlock = document.getElementById(block.getAttribute('data-block-id'));
        if (updatedBlock) {
          const ed = getBlockEditable(updatedBlock);
          if (ed) {
            ed.innerText = '()';
            updateBlockModel(updatedBlock, '()');
            setCaretCharacterOffsetWithin(ed, 1);
            highlightElementButton('parenthetical');
            triggerAutocomplete(updatedBlock, ed);
          }
        }
        return;
      }
    }
  });

  // IME Composition guards for Android keyboards & multilingual IMEs
  let isImeComposing = false;
  container.addEventListener('compositionstart', () => {
    isImeComposing = true;
  });
  container.addEventListener('compositionend', () => {
    isImeComposing = false;
    const sel = window.getSelection();
    if (sel && sel.rangeCount > 0) {
      const node = sel.anchorNode;
      const el = node?.nodeType === Node.ELEMENT_NODE ? node : node?.parentElement;
      const block = el?.closest('.screenplay-block');
      if (block) {
        const ed = getBlockEditable(block);
        if (ed) {
          updateBlockModel(block, ed.innerHTML);
          triggerAutocomplete(block, ed);
        }
      }
    }
    scheduleDynamicPaginationCheck();
  });

  container.addEventListener('input', (e) => {
    recordTypingUndoSnapshot();
    hasUnsavedChanges = true;
    updateSaveStatus('Unsaved');
    if (autoSaveEnabled) scheduleAutosave();

    if (e.isComposing || isImeComposing) {
      const sel = window.getSelection();
      if (sel && sel.rangeCount > 0) {
        const node = sel.anchorNode;
        const el = node?.nodeType === Node.ELEMENT_NODE ? node : node?.parentElement;
        const block = el?.closest('.screenplay-block');
        if (block) {
          const ed = getBlockEditable(block);
          if (ed) updateBlockModel(block, ed.innerHTML);
        }
      }
      return;
    }

    const sel = window.getSelection();
    if (!sel || sel.rangeCount === 0) return;
    const node = sel.anchorNode;
    if (!node) return;
    const el = node.nodeType === Node.ELEMENT_NODE ? node : node.parentElement;
    if (!el || !container.contains(el)) return;
    const block = el.closest('.screenplay-block');
    if (!block) return;
    const editable = getBlockEditable(block);
    if (!editable) return;

    const type = block.getAttribute('data-block-type') || 'action';

    if (isBlockContentEmpty(editable) && (e.data === ' ' || editable.innerText === ' ' || editable.innerHTML === '&nbsp;' || editable.innerHTML === ' ')) {
      if (handleSpaceNavigation(block, editable)) {
        editable.innerHTML = '<br>';
        return;
      }
    }

    if (type === 'dialogue' || type === 'action') {
      const trimmedText = (editable.innerText || '').trim();
      if (trimmedText === '(' || (e.data === '(' && isBlockContentEmpty(editable))) {
        convertBlockType(block, 'parenthetical');
        const updatedBlock = document.getElementById(block.getAttribute('data-block-id'));
        if (updatedBlock) {
          const ed = getBlockEditable(updatedBlock);
          if (ed) {
            ed.innerText = '()';
            updateBlockModel(updatedBlock, '()');
            setCaretCharacterOffsetWithin(ed, 1);
            highlightElementButton('parenthetical');
            triggerAutocomplete(updatedBlock, ed);
          }
        }
        return;
      }
    }

    if (type === 'scene' || type === 'character' || type === 'transition' || type === 'shot') {
      const originalText = editable.innerText;
      const upperText = originalText.toUpperCase();
      if (upperText !== originalText) {
        const caretOffset = getCaretCharacterOffsetWithin(editable);
        editable.innerText = upperText;
        setCaretCharacterOffsetWithin(editable, caretOffset);
      }
    } else if (type === 'action' || type === 'dialogue') {
      const hasRichTags = !!editable.querySelector('b, i, u, s, strong, em, strike, del');
      if (!hasRichTags) {
        const originalText = editable.innerText;
        if (originalText.length === 1 && originalText !== originalText.toUpperCase()) {
          editable.innerText = originalText.toUpperCase();
          setCaretCharacterOffsetWithin(editable, 1);
        } else if (/[.!?]\s+$/.test(originalText)) {
          const formattedText = capitalizeSentenceStarters(originalText);
          if (formattedText !== originalText) {
            const caretOffset = getCaretCharacterOffsetWithin(editable);
            editable.innerText = formattedText;
            setCaretCharacterOffsetWithin(editable, caretOffset);
          }
        }
      }
    }

    let contentToUpdate = editable.innerHTML;
    contentToUpdate = contentToUpdate.replace(/&(?:amp;)+nbsp;?/gi, ' ');
    contentToUpdate = contentToUpdate.replace(/&nbsp;?/gi, ' ');
    contentToUpdate = contentToUpdate.replace(/\u00A0/g, ' ');

    updateBlockModel(block, contentToUpdate);
    triggerAutocomplete(block, editable);
    scheduleTelemetryUpdate();
    scheduleDynamicPaginationCheck();
  });
}

function attachBlockListeners() {
  document.querySelectorAll('.btn-delete-img-block').forEach(btn => {
    btn.onclick = (e) => {
      e.stopPropagation();
      const bId = btn.getAttribute('data-block-id');
      const sId = btn.getAttribute('data-scene-id');
      if (bId && sId) deleteBlock(sId, bId);
    };
  });

  document.querySelectorAll('.btn-remove-pagebreak').forEach(btn => {
    btn.onclick = (e) => {
      e.stopPropagation();
      const bId = btn.getAttribute('data-block-id');
      if (bId) removePageBreak(bId);
    };
  });

  document.querySelectorAll('.btn-page-add-before').forEach(btn => {
    btn.onclick = (e) => {
      e.stopPropagation();
      const pageNum = parseInt(btn.getAttribute('data-page-num'), 10) || 1;
      addPageBefore(pageNum);
    };
  });

  document.querySelectorAll('.btn-page-add-after').forEach(btn => {
    btn.onclick = (e) => {
      e.stopPropagation();
      const pageNum = parseInt(btn.getAttribute('data-page-num'), 10) || 1;
      insertPageAfterPage(pageNum);
    };
  });

  attachContainerListeners();
}

// Scene Heading Structured Parser (Section 8)
export function parseSceneHeading(text) {
  const prefixMatch = text.match(/^(INT\.\/EXT\.|INT\.|EXT\.|I\/E\.)\s*/i);
  const intExt = prefixMatch ? prefixMatch[1].toUpperCase() : 'INT.';
  const remainder = prefixMatch ? text.slice(prefixMatch[0].length) : text;
  const parts = remainder.split(/\s+-\s*|\s+-/);
  const location = (parts[0] || '').trim().toUpperCase();
  const time = (parts[1] || '').trim().toUpperCase();

  return { intExt, location, time };
}

// Memory Commit: Only commit ACTUAL COMPLETED entities, never keystroke prefixes! (Prompt 23: 4-8, 35)
export function commitCharacterToMemory(rawName) {
  if (!currentScreenplay) return;
  const clean = cleanCharacterName(rawName);
  if (!isValidCharacterName(clean)) return;

  if (!Array.isArray(currentScreenplay.characters)) {
    currentScreenplay.characters = [];
  }

  // Prune any accidental prefixes or typing fragments of this completed name
  currentScreenplay.characters = currentScreenplay.characters.filter(c => {
    const cClean = cleanCharacterName(c);
    if (!isValidCharacterName(cClean)) return false;
    if (clean.startsWith(cClean) && cClean.length < clean.length) return false;
    if (clean.length >= 5 && cClean.length <= 4 && clean.startsWith(cClean.slice(0, 3))) return false;
    return true;
  });

  if (!currentScreenplay.characters.includes(clean)) {
    currentScreenplay.characters.push(clean);
  }
}

export function commitLocationToMemory(rawLoc) {
  if (!currentScreenplay) return;
  const clean = (rawLoc || '').trim().toUpperCase();
  if (!clean || clean.length < 2) return;

  if (!Array.isArray(currentScreenplay.locations)) {
    currentScreenplay.locations = [];
  }

  currentScreenplay.locations = currentScreenplay.locations.filter(l => {
    if (clean.startsWith(l) && l.length < clean.length) {
      const existsElsewhere = currentScreenplay.scenes?.some(sc =>
        sc.blocks?.some(b => b.type === 'scene' && parseSceneHeading(b.content).location === l)
      );
      return existsElsewhere;
    }
    return true;
  });

  if (!currentScreenplay.locations.includes(clean)) {
    currentScreenplay.locations.push(clean);
  }
}

function updateBlockModel(blockEl, text) {
  if (!currentScreenplay) return;
  const blockId = blockEl.getAttribute('data-block-id');
  const sceneId = blockEl.getAttribute('data-scene-id');
  const scene = currentScreenplay.scenes.find(s => s.id === sceneId);
  if (!scene) return;
  const b = scene.blocks.find(x => x.id === blockId);
  if (b) {
    const cleanedText = cleanScreenplayContent(text);
    if (b.type === 'image') {
      b.caption = cleanedText;
    } else {
      b.content = cleanedText;
    }
    modelRevision++;
    scheduleDiagnosticsRefresh();

    // Structured metadata for scene heading (Does NOT push keystrokes to memory!)
    if (b.type === 'scene') {
      const plainText = (cleanedText || '').replace(/<[^>]+>/g, '');
      const parsed = parseSceneHeading(plainText);
      b.intExt = parsed.intExt;
      b.location = parsed.location;
      b.time = parsed.time;
      scene.slugline = plainText;
      scene.location = parsed.location;
      scene.time = parsed.time;
    }
  }
}

// Delete block from model & DOM (Prompt 23: 10-14)
function deleteBlock(sceneId, blockId) {
  if (!currentScreenplay) return;
  commitTypingBurst();
  recordUndoSnapshot();
  const scene = currentScreenplay.scenes.find(s => s.id === sceneId);
  if (!scene) return;
  const bIdx = scene.blocks.findIndex(b => b.id === blockId);
  if (bIdx !== -1) {
    scene.blocks.splice(bIdx, 1);
    hasUnsavedChanges = true;
    if (autoSaveEnabled) scheduleAutosave();
    scheduleDiagnosticsRefresh();
  }

  // Remove empty scenes if more than 1 scene exists
  if (scene.blocks.length === 0 && currentScreenplay.scenes.length > 1) {
    const sIdx = currentScreenplay.scenes.findIndex(s => s.id === sceneId);
    if (sIdx !== -1) {
      currentScreenplay.scenes.splice(sIdx, 1);
      currentScreenplay.scenes.forEach((sc, i) => { sc.number = i + 1; });
      populateNavigators();
    }
  } else if (scene.blocks.length === 0) {
    // Keep at least one empty block
    scene.blocks.push({ id: generateUniqueBlockId(), type: 'action', content: '' });
  }
  modelRevision++;

  const el = document.getElementById(blockId);
  if (el) el.remove();
  updateTelemetry();
}

// =========================================================================
// CONTINUOUS CURSOR, BACKSPACE & DELETE NAVIGATION ACROSS BLOCKS (Sections 10-14)
// =========================================================================
function handleBlockKeydown(e, blockEl, editableEl) {
  const type = blockEl.getAttribute('data-block-type');
  const sceneId = blockEl.getAttribute('data-scene-id');
  const blockId = blockEl.getAttribute('data-block-id');

  // Check if autocomplete dropdown is open
  const acDropdown = document.getElementById('editor-autocomplete-dropdown');
  if (acDropdown && !acDropdown.classList.contains('hidden')) {
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      navigateAutocomplete(1);
      return;
    }
    if (e.key === 'ArrowUp') {
      e.preventDefault();
      navigateAutocomplete(-1);
      return;
    }
    if (e.key === 'Enter' || e.key === 'Tab') {
      const activeAc = acDropdown.querySelector('.autocomplete-item.active');
      if (activeAc) {
        e.preventDefault();
        activeAc.click();
        return;
      }
    }
    if (e.key === 'Escape') {
      hideAutocomplete();
      return;
    }
  }

  // Auto-detect opening parenthesis on empty dialogue line -> transform to parenthetical
  if (type === 'dialogue' && (e.key === '(' || e.key === '（') && isBlockContentEmpty(editableEl)) {
    e.preventDefault();
    convertBlockType(blockEl, 'parenthetical');
    const updatedBlock = document.getElementById(blockId);
    if (updatedBlock) {
      const ed = getBlockEditable(updatedBlock);
      if (ed) {
        ed.innerText = '()';
        updateBlockModel(updatedBlock, '()');
        setCaretCharacterOffsetWithin(ed, 1);
        highlightElementButton('parenthetical');
        triggerAutocomplete(updatedBlock, ed);
      }
    }
    return;
  }

  // Space key mobile navigation on empty lines: Action -> Character -> Transition -> Action
  if (e.key === ' ' || e.code === 'Space') {
    if (isBlockContentEmpty(editableEl)) {
      if (handleSpaceNavigation(blockEl, editableEl)) {
        e.preventDefault();
        return;
      }
    }
  }

  // Screenplay State Undo / Redo Shortcuts: Ctrl+Z / Ctrl+Y / Ctrl+Shift+Z
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z' && !e.shiftKey) {
    if (spaceNavHistory.length > 0) {
      const lastNav = spaceNavHistory[spaceNavHistory.length - 1];
      if (lastNav.blockId === blockId && isBlockContentEmpty(editableEl)) {
        spaceNavHistory.pop();
        e.preventDefault();
        convertBlockType(blockEl, lastNav.prevType);
        return;
      }
    }
    e.preventDefault();
    executeUndo();
    return;
  }
  if ((e.ctrlKey || e.metaKey) && (e.key.toLowerCase() === 'y' || (e.key.toLowerCase() === 'z' && e.shiftKey))) {
    e.preventDefault();
    executeRedo();
    return;
  }

  // Formatting keyboard shortcuts: Ctrl+B, Ctrl+I, Ctrl+U
  if ((e.ctrlKey || e.metaKey) && !e.altKey) {
    const k = e.key.toLowerCase();
    if (k === 'b') {
      e.preventDefault();
      applyTextFormatting('bold');
      return;
    }
    if (k === 'i') {
      e.preventDefault();
      applyTextFormatting('italic');
      return;
    }
    if (k === 'u') {
      e.preventDefault();
      applyTextFormatting('underline');
      return;
    }
  }

  // When active typing formatting is toggled on or off with collapsed cursor
  if (!e.ctrlKey && !e.metaKey && !e.altKey && e.key && e.key.length === 1) {
    ['bold', 'italic', 'underline', 'strikeThrough'].forEach(cmd => {
      if (typingOverrides[cmd] === true && !document.queryCommandState(cmd)) {
        try { document.execCommand(cmd, false, null); } catch (_) {}
      } else if (typingOverrides[cmd] === false && document.queryCommandState(cmd)) {
        try { document.execCommand(cmd, false, null); } catch (_) {}
      }
    });
    Object.assign(typingOverrides, { bold: null, italic: null, underline: null, strikeThrough: null });
  }

  // Ctrl+Enter: Insert Page Break
  if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
    e.preventDefault();
    insertPageBreak(blockId);
    return;
  }

  // Active character-level selection handling across single/multiple lines & pages
  const selKey = window.getSelection();
  if (selKey && !selKey.isCollapsed && selKey.toString().length > 0) {
    const container = document.getElementById('screenplay-pages-container');
    const span = getNormalizedSelectionSpan(selKey, container);
    if (span?.isMultiBlock) {
      if ((e.key === 'Backspace' || e.key === 'Delete') && !e.ctrlKey && !e.metaKey) {
        e.preventDefault();
        deleteCharacterRange(selKey);
        return;
      }
      if (e.key === 'Enter' && !e.shiftKey && !e.ctrlKey && !e.metaKey) {
        e.preventDefault();
        const res = deleteCharacterRange(selKey);
        const activeEl = res?.blockId ? document.getElementById(res.blockId) : document.getElementById(activeBlockId);
        if (activeEl) {
          const ed = getBlockEditable(activeEl);
          if (ed) {
            handleBlockKeydown(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }), activeEl, ed);
          }
        }
        return;
      }
      if (e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey) {
        e.preventDefault();
        applyPastedContent(e.key, '', { preserveSingleBlock: true });
        return;
      }
    }
  }

  // Intelligent Parenthesis: Backspace between empty parentheses "()" -> delete both "(" and ")"
  if (e.key === 'Backspace' && !e.ctrlKey && !e.metaKey) {
    const rawText = editableEl.innerText;
    const offset = getCaretCharacterOffsetWithin(editableEl);
    const sel = window.getSelection();
    if (sel && sel.isCollapsed && offset > 0 && offset < rawText.length) {
      if (rawText.charAt(offset - 1) === '(' && rawText.charAt(offset) === ')') {
        e.preventDefault();
        const before = rawText.slice(0, offset - 1);
        const after = rawText.slice(offset + 1);
        const newText = before + after;
        editableEl.innerText = newText;
        updateBlockModel(blockEl, newText);
        setCaretCharacterOffsetWithin(editableEl, offset - 1);
        hideAutocomplete();
        return;
      }
    }
  }

  // 1. BACKSPACE AT OFFSET 0: Never trap cursor at start of line! (Prompt 23: 10-14)
  if (e.key === 'Backspace' && !e.ctrlKey && !e.metaKey) {
    const offset = getCaretCharacterOffsetWithin(editableEl);
    const sel = window.getSelection();
    const isCollapsed = !sel || sel.isCollapsed;

    if (offset === 0 && isCollapsed) {
      const allBlocks = Array.from(document.querySelectorAll('.screenplay-block'));
      const currentIdx = allBlocks.indexOf(blockEl);

      if (currentIdx > 0) {
        e.preventDefault();
        const prevBlockEl = allBlocks[currentIdx - 1];
        const prevEditable = getBlockEditable(prevBlockEl);
        const currentText = editableEl.innerText.trim();

        // If current block is empty (or parenthetical '()')
        if (currentText === '' || (type === 'parenthetical' && (currentText === '()' || currentText === ''))) {
          deleteBlock(sceneId, blockId);
          if (prevEditable) {
            prevEditable.focus();
            setCursorAtEnd(prevEditable);
          }
          return;
        }

        // If current block has content: merge if same block type
        const prevType = prevBlockEl.getAttribute('data-block-type');
        if (prevEditable && ((type === 'action' && prevType === 'action') || (type === 'dialogue' && prevType === 'dialogue') || (type === 'text' && prevType === 'text'))) {
          const prevLen = prevEditable.innerText.length;
          const merged = prevEditable.innerText + (prevEditable.innerText ? ' ' : '') + editableEl.innerText;
          prevEditable.innerText = merged;
          updateBlockModel(prevBlockEl, merged);
          deleteBlock(sceneId, blockId);
          prevEditable.focus();
          setCaretCharacterOffsetWithin(prevEditable, prevLen + (prevEditable.innerText ? 1 : 0));
          return;
        }

        // Otherwise (different block types), move cursor to end of previous block without destroying structure
        if (prevEditable) {
          prevEditable.focus();
          setCursorAtEnd(prevEditable);
          return;
        }
      }
    }
  }

  // 2. DELETE KEY AT END OF BLOCK: Move or merge forward
  if (e.key === 'Delete' && !e.ctrlKey && !e.metaKey) {
    const offset = getCaretCharacterOffsetWithin(editableEl);
    const sel = window.getSelection();
    const isCollapsed = !sel || sel.isCollapsed;

    if (offset >= editableEl.innerText.length && isCollapsed) {
      const allBlocks = Array.from(document.querySelectorAll('.screenplay-block'));
      const currentIdx = allBlocks.indexOf(blockEl);

      if (currentIdx < allBlocks.length - 1) {
        const nextBlockEl = allBlocks[currentIdx + 1];
        const nextEditable = getBlockEditable(nextBlockEl);
        const nextSceneId = nextBlockEl.getAttribute('data-scene-id');
        const nextBlockId = nextBlockEl.getAttribute('data-block-id');
        const nextType = nextBlockEl.getAttribute('data-block-type');
        const nextText = (nextEditable ? nextEditable.innerText : '').trim();

        if (nextText === '' || (nextType === 'parenthetical' && (nextText === '()' || nextText === ''))) {
          e.preventDefault();
          deleteBlock(nextSceneId, nextBlockId);
          return;
        }

        if (nextEditable && ((type === 'action' && nextType === 'action') || (type === 'dialogue' && nextType === 'dialogue') || (type === 'text' && nextType === 'text'))) {
          e.preventDefault();
          const currLen = editableEl.innerText.length;
          const merged = editableEl.innerText + (editableEl.innerText ? ' ' : '') + nextEditable.innerText;
          editableEl.innerText = merged;
          updateBlockModel(blockEl, merged);
          deleteBlock(nextSceneId, nextBlockId);
          setCaretCharacterOffsetWithin(editableEl, currLen + (editableEl.innerText ? 1 : 0));
          return;
        }

        if (nextEditable) {
          e.preventDefault();
          nextEditable.focus();
          setCaretCharacterOffsetWithin(nextEditable, 0);
          return;
        }
      }
    }
  }

  // 3. CONTINUOUS ARROW KEY NAVIGATION ACROSS BLOCKS (Prompt 23: 12-13)
  if (e.key === 'ArrowLeft') {
    const offset = getCaretCharacterOffsetWithin(editableEl);
    const sel = window.getSelection();
    if (offset === 0 && (!sel || sel.isCollapsed)) {
      const allBlocks = Array.from(document.querySelectorAll('.screenplay-block'));
      const currentIdx = allBlocks.indexOf(blockEl);
      if (currentIdx > 0) {
        e.preventDefault();
        const prevBlockEl = allBlocks[currentIdx - 1];
        const prevEd = getBlockEditable(prevBlockEl);
        if (prevEd) {
          setCursorAtEnd(prevEd);
        }
      }
    }
  }

  if (e.key === 'ArrowRight') {
    const offset = getCaretCharacterOffsetWithin(editableEl);
    const sel = window.getSelection();
    if (offset >= editableEl.innerText.length && (!sel || sel.isCollapsed)) {
      const allBlocks = Array.from(document.querySelectorAll('.screenplay-block'));
      const currentIdx = allBlocks.indexOf(blockEl);
      if (currentIdx < allBlocks.length - 1) {
        e.preventDefault();
        const nextBlockEl = allBlocks[currentIdx + 1];
        const nextEd = getBlockEditable(nextBlockEl);
        if (nextEd) {
          setCaretCharacterOffsetWithin(nextEd, 0);
        }
      }
    }
  }

  // Intelligent Parenthesis Auto-pairing & Extension Trigger for "("
  if (e.key === '(' && !e.ctrlKey && !e.metaKey && !e.altKey) {
    const sel = window.getSelection();
    const isCollapsed = !sel || sel.isCollapsed;

    // Case A: Empty character or dialogue line -> convert to parenthetical with ()
    if ((type === 'character' || type === 'dialogue') && isBlockContentEmpty(editableEl)) {
      e.preventDefault();
      convertBlockType(blockEl, 'parenthetical');
      return;
    }

    // Case B: In a parenthetical block -> auto-pair ()
    if (type === 'parenthetical' && isCollapsed) {
      const rawText = editableEl.innerText;
      if (!rawText.includes(')')) {
        e.preventDefault();
        const offset = getCaretCharacterOffsetWithin(editableEl);
        const before = rawText.slice(0, offset);
        const after = rawText.slice(offset);
        const newText = before + '()' + after;
        editableEl.innerText = newText;
        updateBlockModel(blockEl, newText);
        setCaretCharacterOffsetWithin(editableEl, offset + 1);
        triggerAutocomplete(blockEl, editableEl);
        return;
      }
    }

    // Case C: In character block -> user types "(" after character name, e.g. "ARUN("
    if (type === 'character' && isCollapsed) {
      const rawText = editableEl.innerText;
      const offset = getCaretCharacterOffsetWithin(editableEl);
      if (!rawText.includes('(')) {
        e.preventDefault();
        const before = rawText.slice(0, offset).trimEnd();
        const after = rawText.slice(offset).trimStart();
        // Insert clean space before "(" and ensure closing ")"
        const newText = before + ' (' + (after.includes(')') ? after : after + ')');
        editableEl.innerText = newText;
        updateBlockModel(blockEl, newText);
        const parenPos = newText.indexOf('(');
        setCaretCharacterOffsetWithin(editableEl, parenPos + 1);
        triggerAutocomplete(blockEl, editableEl);
        return;
      }
    }
  }

  // Intelligent Parenthesis: Overtype closing parenthesis ")"
  if (e.key === ')' && !e.ctrlKey && !e.metaKey && !e.altKey) {
    const rawText = editableEl.innerText;
    const offset = getCaretCharacterOffsetWithin(editableEl);
    const sel = window.getSelection();
    if (sel && sel.isCollapsed && offset < rawText.length && rawText.charAt(offset) === ')') {
      e.preventDefault();
      setCaretCharacterOffsetWithin(editableEl, offset + 1);
      return;
    }
  }

  // TAB key handling: Complete screenplay-formatting cycle
  // 1. Scene Heading -> Character
  // 2. Character -> Dialogue
  // 3. Dialogue -> Transition
  // 4. Transition -> Scene Heading (repeating cycle; Action -> Character preserved)
  if (e.key === 'Tab') {
    e.preventDefault();
    hideAutocomplete();
    cycleScreenplayBlockType(blockEl, e.shiftKey);
    return;
  }

function splitEditableAtCursor(editableEl) {
  if (!editableEl) return { beforeHtml: '', afterHtml: '', didSplit: false };
  const sel = window.getSelection();
  if (!sel || sel.rangeCount === 0 || !editableEl.contains(sel.anchorNode)) {
    const existing = cleanScreenplayContent(editableEl.innerHTML);
    return { beforeHtml: existing, afterHtml: '', didSplit: false };
  }
  const range = sel.getRangeAt(0);
  const beforeRange = document.createRange();
  beforeRange.selectNodeContents(editableEl);
  beforeRange.setEnd(range.startContainer, range.startOffset);

  const afterRange = document.createRange();
  afterRange.selectNodeContents(editableEl);
  afterRange.setStart(range.endContainer, range.endOffset);

  const beforeDiv = document.createElement('div');
  beforeDiv.appendChild(beforeRange.cloneContents());
  const afterDiv = document.createElement('div');
  afterDiv.appendChild(afterRange.cloneContents());

  const beforeHtml = (beforeDiv.innerText.length === 0 && !beforeDiv.querySelector('br'))
    ? ''
    : cleanScreenplayContent(beforeDiv.innerHTML);
  const rawAfter = cleanScreenplayContent(afterDiv.innerHTML).replace(/^(?:<br\s*\/?>)+/i, '');
  const afterHtml = (afterDiv.innerText.length === 0 && !afterDiv.querySelector('br'))
    ? ''
    : rawAfter;

  return {
    beforeHtml,
    afterHtml,
    didSplit: afterHtml.length > 0 || !range.collapsed
  };
}

  // ENTER key handling: Contextual screenplay transition flow
  if (e.key === 'Enter' && !e.shiftKey) {
    hideAutocomplete();
    const { beforeHtml, afterHtml, didSplit } = splitEditableAtCursor(editableEl);
    const applyBeforeSplit = () => {
      if (!didSplit) return;
      editableEl.innerHTML = beforeHtml || '<br>';
      updateBlockModel(blockEl, beforeHtml);
    };
    const nextCursorMode = afterHtml ? 'start' : 'end';

    // 1. SCENE -> ACTION
    if (type === 'scene') {
      e.preventDefault();
      applyBeforeSplit();
      const parsed = parseSceneHeading(editableEl.innerText);
      if (parsed.location) commitLocationToMemory(parsed.location);
      insertNewBlockAfter(sceneId, blockId, 'action', afterHtml, { cursorAt: nextCursorMode });
      return;
    }

    // 2. CHARACTER -> DIALOGUE or PARENTHETICAL (with Automatic Continuation CONT'D - Section 10)
    if (type === 'character') {
      e.preventDefault();
      applyBeforeSplit();
      const rawText = editableEl.innerText.trim();
      const baseName = cleanCharacterName(rawText);
      const userExt = extractCharacterExtension(rawText);
      const userAlreadyHasContd = hasContinuationMarker(rawText);

      // Check if user entered an actor parenthetical (e.g. "ARUN (sadly)" or "ARUN (sadly")
      const parenMatch = rawText.match(/\(([^)]+)\)?$/);
      const parenContent = parenMatch ? parenMatch[1].trim() : null;
      const isActorParen = parenContent && !['V.O.', 'VO', 'O.S.', 'OS', 'O.C.', 'OC', "CONT'D", 'CONTD'].includes(parenContent.toUpperCase());

      if (isActorParen && baseName) {
        // User typed "ARUN (sadly)" or "ARUN (sadly" on the character line:
        // Set clean character cue, insert parenthetical below it, and insert dialogue below that in 1 step!
        const priorAppearance = getPreviousCharacterAppearanceInScene(sceneId, blockId, baseName);
        const finalCue = (priorAppearance && !userAlreadyHasContd) ? formatCharacterCue(baseName, null, true) : baseName;
        editableEl.innerText = finalCue;
        updateBlockModel(blockEl, finalCue);
        commitCharacterToMemory(baseName);

        const formattedParen = `(${parenContent.toLowerCase().replace(/^\(+|\)+$/g, '')})`;
        const parenBlock = insertNewBlockAfter(sceneId, blockId, 'parenthetical', formattedParen);
        if (parenBlock) {
          insertNewBlockAfter(sceneId, parenBlock.id, 'dialogue', '');
        }
        return;
      }

      // Check for returning appearance in the current scene (Section 10)
      const priorAppearance = getPreviousCharacterAppearanceInScene(sceneId, blockId, baseName);
      let finalCue = rawText;

      // Extensions (V.O., O.S., etc.) apply ONLY if explicitly entered by the user on THIS line.
      // Never inherit extensions from previous dialogue blocks.
      const extToUse = userExt || null;

      if (isValidCharacterName(baseName) && priorAppearance && !userAlreadyHasContd) {
        // Character is returning in the scene: append (CONT'D).
        // If the user explicitly entered an extension (e.g. V.O.), it becomes NAME (V.O.) (CONT'D).
        // Otherwise, it is simply NAME (CONT'D).
        finalCue = formatCharacterCue(baseName, extToUse, true);
      } else if (isValidCharacterName(baseName) && !priorAppearance && extToUse) {
        finalCue = formatCharacterCue(baseName, extToUse, false);
      } else if (!userAlreadyHasContd && baseName) {
        finalCue = baseName;
      }

      editableEl.innerText = finalCue;
      updateBlockModel(blockEl, finalCue);
      commitCharacterToMemory(baseName);
      insertNewBlockAfter(sceneId, blockId, 'dialogue', afterHtml, { cursorAt: nextCursorMode });
      return;
    }

    // 3. DIALOGUE -> ACTION
    if (type === 'dialogue') {
      e.preventDefault();
      applyBeforeSplit();
      insertNewBlockAfter(sceneId, blockId, 'action', afterHtml, { cursorAt: nextCursorMode });
      return;
    }

    // 4. PARENTHETICAL -> DIALOGUE
    if (type === 'parenthetical') {
      e.preventDefault();
      hideAutocomplete();
      applyBeforeSplit();
      let text = (editableEl.innerText || '').trim();
      let inner = text.replace(/^\(+/, '').replace(/\)+$/, '').trim();
      let formatted = inner.length > 0 ? `(${inner})` : '()';
      editableEl.innerText = formatted;
      updateBlockModel(blockEl, formatted);
      insertNewBlockAfter(sceneId, blockId, 'dialogue', afterHtml, { cursorAt: nextCursorMode });
      return;
    }

    // 5. TRANSITION -> NEXT SCENE (Does NOT force a new page!)
    if (type === 'transition') {
      e.preventDefault();
      applyBeforeSplit();
      createNewSceneAfter(sceneId, blockId, afterHtml);
      return;
    }

    // 6. SHOT / NOTE / OUTLINE -> ACTION
    if (type === 'shot' || type === 'note' || type === 'outline') {
      e.preventDefault();
      applyBeforeSplit();
      insertNewBlockAfter(sceneId, blockId, 'action', afterHtml, { cursorAt: nextCursorMode });
      return;
    }

    // 7. ACT / END ACT / SEQUENCE -> NEW SCENE HEADING
    if (type === 'act' || type === 'endact' || type === 'sequence') {
      e.preventDefault();
      applyBeforeSplit();
      insertNewBlockAfter(sceneId, blockId, 'scene', afterHtml, { cursorAt: nextCursorMode });
      return;
    }

    // 8. LYRICS -> continue LYRICS
    if (type === 'lyrics') {
      e.preventDefault();
      applyBeforeSplit();
      insertNewBlockAfter(sceneId, blockId, 'lyrics', afterHtml, { cursorAt: nextCursorMode });
      return;
    }

    // 9. ACTION / TEXT -> continue ACTION
    if (type === 'action' || type === 'text') {
      e.preventDefault();
      applyBeforeSplit();
      insertNewBlockAfter(sceneId, blockId, type, afterHtml, { cursorAt: nextCursorMode });
      return;
    }
  }
}

// Insert new block directly as next line with contextual navigation flow
function insertNewBlockAfter(sceneId, targetBlockId, newType, initialContent, options = {}) {
  const scene = currentScreenplay?.scenes?.find(s => s.id === sceneId);
  if (!scene) return null;
  const targetIdx = scene.blocks.findIndex(b => b.id === targetBlockId);
  const placeCursor = options.cursorAt === 'start' ? setCursorAtStart : setCursorAtEnd;

  // If next block is already of target type and currently empty, seamlessly focus it (only when not splitting text)
  if (!initialContent && targetIdx !== -1 && scene.blocks[targetIdx + 1] && scene.blocks[targetIdx + 1].type === newType && !scene.blocks[targetIdx + 1].content.trim()) {
    const existingNext = scene.blocks[targetIdx + 1];
    const existingEl = document.getElementById(existingNext.id);
    if (existingEl) {
      const ed = getBlockEditable(existingEl);
      if (ed) {
        activeBlockId = existingNext.id;
        setCursorAtEnd(ed);
        highlightElementButton(newType);
        try {
          existingEl.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
        } catch (_) {}
        return existingNext;
      }
    }
  }

  commitTypingBurst();
  recordUndoSnapshot();

  const newBlockId = generateUniqueBlockId();
  const newBlock = {
    id: newBlockId,
    type: newType,
    content: initialContent || ''
  };
  modelRevision++;

  if (targetIdx !== -1) {
    scene.blocks.splice(targetIdx + 1, 0, newBlock);
  } else {
    scene.blocks.push(newBlock);
  }

  // Insert seamlessly right as next line into the DOM without full page refresh
  const targetEl = document.getElementById(targetBlockId);
  const pageBlocksWrapper = targetEl ? targetEl.closest('.page-blocks-wrapper') : null;

  if (targetEl && pageBlocksWrapper) {
    const tempDiv = document.createElement('div');
    tempDiv.innerHTML = renderBlockHtml(newBlock, scene.number, scene.id);
    const newEl = tempDiv.firstElementChild;
    targetEl.insertAdjacentElement('afterend', newEl);
    updateTelemetry();

    // Focus the new line immediately with 60fps smooth cursor placement
    const ed = getBlockEditable(newEl);
    if (ed) {
      activeBlockId = newBlockId;
      placeCursor(ed);
      highlightElementButton(newType);
      try {
        newEl.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
      } catch (_) {}
    }

    // Check line capacity: re-paginate only if page sheet exceeds line capacity
    const currentBlocks = pageBlocksWrapper.querySelectorAll('.screenplay-block');
    let totalLines = 0;
    currentBlocks.forEach(b => {
      const bType = b.getAttribute('data-block-type');
      const text = b.innerText || '';
      totalLines += estimateBlockLines({ type: bType, content: text });
    });

    const capacity = getPageCapacityLines();
    if (totalLines > capacity) {
      if (currentScreenplay) {
    lastSyncedBaseScreenplay = JSON.parse(JSON.stringify({ scenes: currentScreenplay.scenes || [], title: currentScreenplay.title || '' }));
  }
  renderScreenplayPages();
      setTimeout(() => {
        const el = document.getElementById(newBlockId);
        if (el) {
          const ed2 = getBlockEditable(el);
          if (ed2) {
            activeBlockId = newBlockId;
            placeCursor(ed2);
            highlightElementButton(newType);
            try {
              el.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
            } catch (_) {}
          }
        }
      }, 20);
    }
  } else {
    if (currentScreenplay) {
    lastSyncedBaseScreenplay = JSON.parse(JSON.stringify({ scenes: currentScreenplay.scenes || [], title: currentScreenplay.title || '' }));
  }
  renderScreenplayPages();
    setTimeout(() => {
      const el = document.getElementById(newBlockId);
      if (el) {
        const ed = getBlockEditable(el);
        if (ed) {
          activeBlockId = newBlockId;
          placeCursor(ed);
          highlightElementButton(newType);
          try {
            el.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
          } catch (_) {}
        }
      }
    }, 20);
  }
  return newBlock;
}

function recalculateSceneNumbers() {
  if (!currentScreenplay || !Array.isArray(currentScreenplay.scenes)) return;
  const hasAnySceneHeading = currentScreenplay.scenes.some(sc =>
    Array.isArray(sc.blocks) && sc.blocks.some(b => b.type === 'scene')
  );
  if (!hasAnySceneHeading) {
    currentScreenplay.scenes.forEach((sc, idx) => { sc.number = idx + 1; });
    return;
  }
  let actualNum = 0;
  currentScreenplay.scenes.forEach((sc) => {
    const hasHeading = Array.isArray(sc.blocks) && sc.blocks.some(b => b.type === 'scene');
    if (hasHeading) {
      actualNum += 1;
      sc.number = actualNum;
    } else {
      sc.number = 0;
    }
  });
}

// Create new scene after transition WITHOUT FORCING A NEW PAGE (Section 11 & 23)
function createNewSceneAfter(sceneId, fromBlockId = null, initialTrailingHtml = '') {
  const sceneIdx = currentScreenplay.scenes.findIndex(s => s.id === sceneId);
  const nextSceneNum = currentScreenplay.scenes.length + 1;
  const newSceneId = generateUniqueBlockId('scene');
  const newHeadingBlockId = generateUniqueBlockId();
  modelRevision++;

  let trailingBlocks = [];
  if (fromBlockId && sceneIdx !== -1) {
    const curScene = currentScreenplay.scenes[sceneIdx];
    const bIdx = curScene.blocks ? curScene.blocks.findIndex(b => b.id === fromBlockId) : -1;
    if (bIdx !== -1 && bIdx < curScene.blocks.length - 1) {
      trailingBlocks = curScene.blocks.splice(bIdx + 1);
    }
  }

  const newScene = {
    id: newSceneId,
    number: nextSceneNum,
    actId: currentScreenplay.acts?.[0]?.id || 'act-1',
    slugline: '',
    blocks: [
      { id: newHeadingBlockId, type: 'scene', content: initialTrailingHtml || '' },
      ...trailingBlocks
    ]
  };

  if (sceneIdx !== -1) {
    currentScreenplay.scenes.splice(sceneIdx + 1, 0, newScene);
  } else {
    currentScreenplay.scenes.push(newScene);
  }

  // Renumber only actual scenes (FADE IN / preamble-only blocks do not increment scene count)
  recalculateSceneNumbers();

  if (currentScreenplay) {
    lastSyncedBaseScreenplay = JSON.parse(JSON.stringify({ scenes: currentScreenplay.scenes || [], title: currentScreenplay.title || '' }));
  }
  renderScreenplayPages();
  populateNavigators();
  resetUndoRedoHistory();

  // Synchronize dynamic script title and draft tag immediately with actual loaded screenplay
  if (currentScreenplay) {
    const titleEl = document.getElementById('editor-script-title');
    if (titleEl && currentScreenplay.title) {
      titleEl.textContent = currentScreenplay.title;
    }
    const docTabTitle = document.getElementById('doc-tab-title-label');
    if (docTabTitle && currentScreenplay.title) {
      docTabTitle.textContent = currentScreenplay.title;
    }
    const versionTag = document.getElementById('currentVersionTag');
    if (versionTag && currentScreenplay.draft) {
      versionTag.textContent = currentScreenplay.draft;
    }
  }

  setTimeout(() => {
    const headingEl = document.getElementById(newHeadingBlockId);
    if (headingEl) {
      const ed = getBlockEditable(headingEl);
      if (ed) {
        activeBlockId = newHeadingBlockId;
        setCursorAtEnd(ed);
        highlightElementButton('scene');
        triggerAutocomplete(headingEl, ed);
      }
    }
  }, 30);
}

// Complete Screenplay-formatting Tab Cycle:
// 1. Scene Heading -> Character
// 2. Character -> Dialogue
// 3. Dialogue -> Transition
// 4. Transition -> Scene Heading (and repeat)
// Preserves Action -> Character from existing flow
export function cycleScreenplayBlockType(blockEl, reverse = false) {
  if (!blockEl) return false;
  const type = blockEl.getAttribute('data-block-type') || 'action';

  let nextType;
  if (reverse) {
    if (type === 'scene') {
      nextType = 'transition';
    } else if (type === 'transition') {
      nextType = 'dialogue';
    } else if (type === 'dialogue') {
      nextType = 'character';
    } else if (type === 'character') {
      nextType = 'scene';
    } else if (type === 'action' || type === 'text') {
      nextType = 'scene';
    } else if (type === 'parenthetical') {
      nextType = 'character';
    } else {
      nextType = 'scene';
    }
  } else {
    if (type === 'scene') {
      nextType = 'character';
    } else if (type === 'character') {
      nextType = 'dialogue';
    } else if (type === 'dialogue') {
      nextType = 'transition';
    } else if (type === 'transition') {
      nextType = 'scene';
    } else if (type === 'action' || type === 'text') {
      nextType = 'character';
    } else if (type === 'parenthetical') {
      nextType = 'dialogue';
    } else if (type === 'shot') {
      nextType = 'character';
    } else {
      nextType = 'character';
    }
  }

  if (nextType) {
    convertBlockType(blockEl, nextType);
    return true;
  }
  return false;
}

// Convert existing block to a new type (Section 9: Parenthetical starts as () with cursor at (|))
function convertBlockType(blockEl, newType) {
  const blockId = blockEl.getAttribute('data-block-id');
  const sceneId = blockEl.getAttribute('data-scene-id');
  const scene = currentScreenplay.scenes.find(s => s.id === sceneId);
  if (!scene) return;
  const b = scene.blocks.find(x => x.id === blockId);
  if (!b) return;

  commitTypingBurst();
  recordUndoSnapshot();

  b.type = newType;
  if (newType === 'character' || newType === 'scene' || newType === 'transition') {
    b.content = b.content.toUpperCase();
  }
  if (newType === 'action' || newType === 'dialogue') {
    b.content = capitalizeSentenceStarters(b.content);
  }
  
  // Section 9: Parenthetical creates () without spaces, cursor placed exactly between ()
  if (newType === 'parenthetical') {
    let clean = b.content.replace(/^\(+|\)+$/g, '').trim();
    if (clean) {
      b.content = `(${clean})`;
    } else {
      b.content = '()';
    }
  }

  hasUnsavedChanges = true;
  if (autoSaveEnabled) scheduleAutosave();
  scheduleDiagnosticsRefresh();

  // If converting to/from scene, re-render pages to ensure scene numbers & grouping are recalculated;
  // otherwise, replace block element in-place for instant 60 FPS transitions without tearing down the DOM
  if (newType === 'scene' || blockEl.getAttribute('data-block-type') === 'scene') {
    if (currentScreenplay) {
    lastSyncedBaseScreenplay = JSON.parse(JSON.stringify({ scenes: currentScreenplay.scenes || [], title: currentScreenplay.title || '' }));
  }
  renderScreenplayPages();
  } else {
    const newHtml = renderBlockHtml(b, scene.number, scene.id);
    const temp = document.createElement('div');
    temp.innerHTML = newHtml;
    const newBlockEl = temp.firstElementChild;
    blockEl.replaceWith(newBlockEl);
  }
  modelRevision++;

  setTimeout(() => {
    const el = document.getElementById(blockId);
    if (el) {
      const ed = getBlockEditable(el);
      if (ed) {
        if (newType === 'parenthetical' && ed.innerText === '()') {
          // Place cursor EXACTLY between () at index 1: (|)
          const textNode = ed.firstChild;
          if (textNode) {
            const range = document.createRange();
            const sel = window.getSelection();
            range.setStart(textNode, 1);
            range.collapse(true);
            sel.removeAllRanges();
            sel.addRange(range);
          }
        } else {
          setCursorAtEnd(ed);
        }
        highlightElementButton(newType);
        if (newType === 'transition') {
          triggerAutocomplete(el, ed);
        } else {
          hideAutocomplete();
        }
      }
    }
    if (newType === 'scene' || newType === 'character') {
      populateNavigators();
    }
  }, 25);
}

function setCursorAtEnd(el) {
  if (!el) return;
  const range = document.createRange();
  const sel = window.getSelection();
  range.selectNodeContents(el);
  range.collapse(false);
  sel.removeAllRanges();
  sel.addRange(range);
  if (typeof el.focus === 'function') {
    try {
      el.focus({ preventScroll: true });
    } catch (_) {}
  }
}

function setCursorAtStart(el) {
  if (!el) return;
  const range = document.createRange();
  const sel = window.getSelection();
  range.selectNodeContents(el);
  range.collapse(true);
  sel.removeAllRanges();
  sel.addRange(range);
  if (typeof el.focus === 'function') {
    try {
      el.focus({ preventScroll: true });
    } catch (_) {}
  }
}

// =========================================================================
// INTELLIGENT AUTOCOMPLETE (Section 7: Scene Time only after " - ", Section 13, 17, 18, 19)
// =========================================================================
function setupAutocomplete() {
  if (window.__scriptoraAutocompleteAttached) return;
  window.__scriptoraAutocompleteAttached = true;

  const handleOutsideDismissal = (e) => {
    if (!e.target.closest('#editor-autocomplete-dropdown') && !e.target.closest('.screenplay-block')) {
      hideAutocomplete();
    }
  };

  document.addEventListener('click', handleOutsideDismissal, { capture: true });
  document.addEventListener('pointerdown', handleOutsideDismissal, { capture: true });
  document.addEventListener('touchstart', handleOutsideDismissal, { capture: true, passive: true });

  const updateAcPos = () => {
    const dropdown = document.getElementById('editor-autocomplete-dropdown');
    if (dropdown && !dropdown.classList.contains('hidden') && activeBlockId) {
      const activeEl = document.getElementById(activeBlockId);
      if (activeEl) {
        const ed = getBlockEditable(activeEl);
        positionAutocomplete(dropdown, ed);
      }
    }
  };

  // Capture scrolling across any scroll container in the window or document
  window.addEventListener('scroll', updateAcPos, { capture: true, passive: true });
  document.addEventListener('selectionchange', () => {
    const dropdown = document.getElementById('editor-autocomplete-dropdown');
    if (dropdown && !dropdown.classList.contains('hidden')) {
      updateAcPos();
    }
  });

  if (window.visualViewport) {
    window.visualViewport.addEventListener('resize', updateAcPos);
    window.visualViewport.addEventListener('scroll', updateAcPos);
  }
}

function hideAutocomplete() {
  document.querySelectorAll('#editor-autocomplete-dropdown').forEach(dropdown => {
    dropdown.classList.add('hidden');
    dropdown.style.display = 'none';
    dropdown.innerHTML = '';
  });
}

function getActiveCaretOrBlockRect(editableEl) {
  if (!editableEl) return null;
  const sel = window.getSelection();
  if (sel && sel.rangeCount > 0) {
    try {
      const range = sel.getRangeAt(0);
      if (editableEl.contains(range.startContainer) || editableEl === range.startContainer) {
        const clientRects = range.getClientRects();
        if (clientRects && clientRects.length > 0) {
          const cr = clientRects[clientRects.length - 1];
          if (cr && cr.height > 0 && cr.top > 0) {
            return {
              top: cr.top,
              bottom: cr.bottom,
              left: cr.left,
              right: cr.right,
              width: cr.width,
              height: cr.height
            };
          }
        }
        const b = range.getBoundingClientRect();
        if (b && b.height > 0 && b.top > 0) {
          return {
            top: b.top,
            bottom: b.bottom,
            left: b.left,
            right: b.right,
            width: b.width,
            height: b.height
          };
        }
      }
    } catch (_) {}
  }
  const elRect = editableEl.getBoundingClientRect();
  return {
    top: elRect.top,
    bottom: elRect.bottom,
    left: elRect.left,
    right: elRect.right,
    width: elRect.width,
    height: elRect.height
  };
}

function positionAutocomplete(dropdown, editableEl) {
  if (!dropdown || !editableEl) return;

  // Keep dropdown inside editor root so it stays scoped and never leaks to other routes
  const editorRoot = document.getElementById('editor-root') || document.body;
  if (dropdown.parentElement !== editorRoot) {
    editorRoot.appendChild(dropdown);
  }

  const anchorRect = getActiveCaretOrBlockRect(editableEl);
  if (!anchorRect) return;

  // Visual Viewport metrics (crucial on mobile when virtual keyboard appears)
  const vv = window.visualViewport;
  const viewportTop = vv ? vv.offsetTop : 0;
  const viewportLeft = vv ? vv.offsetLeft : 0;
  const viewportHeight = vv ? vv.height : window.innerHeight;
  const viewportWidth = vv ? vv.width : window.innerWidth;

  // Top editor stationary header bounding check
  const topToolbar = document.getElementById('editor-fixed-header') || document.getElementById('editor-header-nav');
  const toolbarBottom = topToolbar ? topToolbar.getBoundingClientRect().bottom : (viewportTop + 56);

  // If the active line has been scrolled offscreen, hide the dropdown
  if (anchorRect.bottom < toolbarBottom + 4 || anchorRect.top > (viewportTop + viewportHeight - 16)) {
    hideAutocomplete();
    return;
  }

  const dropdownWidth = Math.min(270, viewportWidth - 24);
  dropdown.style.width = `${dropdownWidth}px`;
  dropdown.style.display = 'block';
  dropdown.classList.remove('hidden');
  
  const preferredHeight = Math.min(220, dropdown.scrollHeight || 180);
  const spaceBelow = (viewportTop + viewportHeight) - anchorRect.bottom - 8;
  const spaceAbove = anchorRect.top - Math.max(toolbarBottom, viewportTop) - 8;

  // Vertical placement: Below cursor by default, flip above if constrained
  let topPos;
  let maxH = preferredHeight;
  const placeAbove = spaceBelow < preferredHeight && spaceAbove > spaceBelow;

  if (placeAbove) {
    maxH = Math.max(80, Math.min(preferredHeight, spaceAbove));
    topPos = anchorRect.top - maxH - 6;
  } else {
    maxH = Math.max(80, Math.min(preferredHeight, spaceBelow));
    topPos = anchorRect.bottom + 6;
  }

  // Constrain within visible viewport boundaries
  topPos = Math.max(Math.max(toolbarBottom, viewportTop) + 4, Math.min(viewportTop + viewportHeight - maxH - 8, topPos));
  dropdown.style.maxHeight = `${Math.round(maxH)}px`;
  dropdown.style.overflowY = 'auto';

  // Horizontal placement: Align beside active caret or line
  const blockEl = editableEl.closest('.screenplay-block');
  const type = blockEl ? blockEl.getAttribute('data-block-type') : null;
  let leftPos;

  if (type === 'transition') {
    leftPos = Math.max(viewportLeft + 12, anchorRect.right - dropdownWidth);
  } else {
    leftPos = anchorRect.left;
    if (leftPos + dropdownWidth > viewportLeft + viewportWidth - 12) {
      leftPos = viewportLeft + viewportWidth - dropdownWidth - 12;
    }
    if (leftPos < viewportLeft + 12) {
      leftPos = viewportLeft + 12;
    }
  }

  dropdown.style.top = `${Math.round(topPos)}px`;
  dropdown.style.left = `${Math.round(leftPos)}px`;
}

// Helper to find previous appearance of character within the same scene (Section 10)
export function getPreviousCharacterAppearanceInScene(sceneId, currentBlockId, rawName) {
  if (!currentScreenplay?.scenes) return null;
  const scene = currentScreenplay.scenes.find(s => s.id === sceneId);
  if (!scene || !Array.isArray(scene.blocks)) return null;

  const targetBase = cleanCharacterName(rawName);
  if (!targetBase) return null;

  const currentIdx = scene.blocks.findIndex(b => b.id === currentBlockId);
  const blocksToScan = currentIdx !== -1 ? scene.blocks.slice(0, currentIdx) : scene.blocks;

  // Search reverse from current block upwards within the SAME scene
  for (let i = blocksToScan.length - 1; i >= 0; i--) {
    const b = blocksToScan[i];
    if (b.type === 'character' && b.content) {
      const prevBase = cleanCharacterName(b.content);
      if (prevBase === targetBase) {
        return {
          baseName: prevBase,
          extension: extractCharacterExtension(b.content),
          hasContd: hasContinuationMarker(b.content),
          fullContent: b.content
        };
      }
    }
  }
  return null;
}

// Helper to get only user-created or active screenplay characters (Prompt 23: 4-8)
function getKnownCharacters() {
  if (!currentScreenplay) return [];
  const candidates = [];

  (currentScreenplay.scenes || []).forEach(scene => {
    (scene.blocks || []).forEach(b => {
      if (b.type === 'character' && b.content) {
        candidates.push(b.content);
      }
    });
  });

  (currentScreenplay.characters || []).forEach(c => {
    if (c) candidates.push(c);
  });

  return sanitizeCharacterList(candidates);
}

function getKnownLocations() {
  if (!currentScreenplay) return [];
  const set = new Set();

  (currentScreenplay.scenes || []).forEach(scene => {
    (scene.blocks || []).forEach(b => {
      if (b.type === 'scene') {
        const parsed = parseSceneHeading(b.content);
        if (parsed.location && parsed.location.length >= 2) {
          set.add(parsed.location);
        }
      }
    });
  });

  (currentScreenplay.locations || []).forEach(l => {
    const clean = (l || '').trim().toUpperCase();
    if (clean && clean.length >= 2) set.add(clean);
  });

  const list = Array.from(set);
  return list.filter(item => {
    const isPrefixOfLonger = list.some(other => other !== item && other.startsWith(item));
    if (isPrefixOfLonger) {
      const hasDirectBlock = currentScreenplay.scenes?.some(sc =>
        sc.blocks?.some(b => b.type === 'scene' && parseSceneHeading(b.content).location === item)
      );
      return hasDirectBlock;
    }
    return true;
  });
}

function triggerAutocomplete(blockEl, editableEl) {
  const type = blockEl.getAttribute('data-block-type');
  const text = editableEl.innerText;
  const dropdown = document.getElementById('editor-autocomplete-dropdown');
  if (!dropdown) return;

  let suggestions = [];

  // 1. SCENE HEADING AUTOCOMPLETE
  if (type === 'scene') {
    const upper = text.toUpperCase();

    // Scene Time dropdown: ONLY after user types a space followed by a "-"
    const hyphenMatch = text.match(/\s+-\s*([A-Za-z]*)$/);
    if (hyphenMatch) {
      const timeQuery = (hyphenMatch[1] || '').toUpperCase();
      const standardTimes = ['DAY', 'NIGHT', 'MORNING', 'EVENING', 'DAWN', 'DUSK', 'CONTINUOUS', 'LATER'];
      const matchingTimes = standardTimes.filter(t => t.startsWith(timeQuery));
      
      const baseHeading = text.replace(/\s+-\s*[A-Za-z]*$/, ' - ');
      suggestions = matchingTimes.map(t => ({ label: t, val: baseHeading + t }));
    }
    // Start of scene line: I / IN / INT -> INT., INT./EXT., I/E. (and E / EX / EXT -> EXT.)
    else if (upper === 'I' || upper === 'IN' || upper === 'INT') {
      suggestions = ['INT.', 'INT./EXT.', 'I/E.'].map(p => ({ label: p, val: p + ' ' }));
    } else if (upper === 'E' || upper === 'EX' || upper === 'EXT') {
      suggestions = ['EXT.', 'INT./EXT.', 'I/E.'].map(p => ({ label: p, val: p + ' ' }));
    }
    // Location memory: only suggest locations actually in known locations
    else if (/^(INT\.|EXT\.|INT\.\/EXT\.|I\/E\.)\s+([A-Za-z0-9 ]*)$/i.test(text)) {
      const m = text.match(/^(INT\.|EXT\.|INT\.\/EXT\.|I\/E\.)\s+([A-Za-z0-9 ]*)$/i);
      const prefix = m[1].toUpperCase() + ' ';
      const locQuery = (m[2] || '').trim().toUpperCase();
      if (locQuery.length > 0) {
        const locations = getKnownLocations();
        const matches = locations.filter(l => l.startsWith(locQuery));
        suggestions = matches.map(l => ({ label: l, val: `${prefix}${l}` }));
      }
    }
  }

  // 2. CHARACTER AUTOCOMPLETE & EXTENSIONS (Section 1 & 10)
  else if (type === 'character') {
    const parenIdx = text.indexOf('(');

    if (parenIdx !== -1) {
      // User entered character name followed by "(" -> STRICTLY Character Extension Autocomplete (ONLY 4 OPTIONS: V.O., O.S., O.C., CONT'D)
      const rawName = text.slice(0, parenIdx).trim();
      const baseName = cleanCharacterName(rawName);
      if (baseName && baseName.length >= 1) {
        const queryAfterParen = text.slice(parenIdx + 1).replace(/\)$/, '').trim().toUpperCase();

        const matchedExtensions = STANDARD_CHARACTER_EXTENSIONS.filter(ext => {
          if (!queryAfterParen) return true;
          const normQ = queryAfterParen.replace(/[^A-Z]/g, '');
          const normCode = ext.code.replace(/[^A-Z]/g, '');
          return ext.code.toUpperCase().startsWith(queryAfterParen) ||
                 (normQ.length > 0 && normCode.startsWith(normQ)) ||
                 ext.desc.toUpperCase().startsWith(queryAfterParen);
        });

        const sceneId = blockEl.getAttribute('data-scene-id');
        const blockId = blockEl.getAttribute('data-block-id');
        const prior = getPreviousCharacterAppearanceInScene(sceneId, blockId, baseName);
        const isContd = !!prior;

        suggestions = matchedExtensions.map(ext => {
          let formattedCue;
          if (ext.code === "CONT'D") {
            formattedCue = formatCharacterCue(baseName, null, true);
          } else {
            formattedCue = formatCharacterCue(baseName, ext.code, isContd);
          }

          return {
            type: 'character-extension',
            extCode: ext.code,
            baseName: baseName,
            isContd: isContd,
            label: `${ext.code} — ${ext.desc}`,
            shortLabel: ext.code,
            desc: ext.desc,
            val: formattedCue
          };
        });
      }
    } else {
      // Normal character name autocomplete: suggest only clean character names (Section 10)
      const upper = text.trim().toUpperCase();
      if (upper.length > 0) {
        const chars = getKnownCharacters();
        const matches = chars.filter(c => c.startsWith(upper));

        suggestions = matches.map(c => {
          return {
            type: 'character-name',
            baseName: c,
            label: c,
            val: c
          };
        });
      }
    }
  }

  // 3. PARENTHETICAL AUTOCOMPLETE (Section 2)
  else if (type === 'parenthetical') {
    const raw = text.replace(/^\(+|\)+$/g, '').trim().toLowerCase();
    const matches = raw.length > 0
      ? COMMON_PARENTHETICALS.filter(p => p.startsWith(raw))
      : COMMON_PARENTHETICALS;
    if (matches.length > 0) {
      suggestions = matches.map(p => ({
        type: 'parenthetical',
        label: `(${p})`,
        val: `(${p})`
      }));
    }
  }

  // 4. TRANSITION AUTOCOMPLETE (Automatic & Case-Insensitive Letter Search)
  else if (type === 'transition') {
    const cleanText = (text || '').replace(/[\u200B\u00A0\r\n\t]/g, '').trim();
    const upper = cleanText.toUpperCase();
    const baseList = Array.isArray(currentScreenplay?.transitions) && currentScreenplay.transitions.length > 0
      ? Array.from(new Set([...STANDARD_TRANSITIONS, ...currentScreenplay.transitions]))
      : STANDARD_TRANSITIONS;

    if (upper.length === 0) {
      // Empty line: show full predefined standard transition list immediately
      suggestions = baseList.map(t => ({ label: t, val: t }));
    } else {
      // Rank exact-prefix matches first, then other containing matches
      const prefixMatches = baseList.filter(t => t.toUpperCase().startsWith(upper));
      const containsMatches = baseList.filter(t => !t.toUpperCase().startsWith(upper) && t.toUpperCase().includes(upper));
      const allMatches = [...prefixMatches, ...containsMatches];
      suggestions = allMatches.map(t => ({ label: t, val: t }));
    }
  }

  if (suggestions.length === 0) {
    hideAutocomplete();
    return;
  }

  // Render suggestion items with comfortable touch targets and Courier styling
  dropdown.innerHTML = suggestions.map((item, idx) => {
    const label = typeof item === 'object' ? item.label : item;
    const val = typeof item === 'object' ? item.val : item;
    const isExt = item.type === 'character-extension';
    const isParen = item.type === 'parenthetical' || item.type === 'character-parenthetical';

    let innerHtml = '';
    if (isExt) {
      innerHtml = `
        <div class="flex items-center gap-2">
          <span class="font-bold tracking-wide text-blue-700">${item.shortLabel}</span>
          <span class="text-[11px] text-slate-500 font-sans">— ${item.desc}</span>
        </div>
        <span class="text-[10px] text-slate-400 font-sans hidden sm:inline">Enter ↵</span>
      `;
    } else if (isParen) {
      innerHtml = `
        <span class="tracking-wide italic text-slate-700 font-mono">${label}</span>
        <span class="text-[10px] text-slate-400 font-sans hidden sm:inline">Enter ↵</span>
      `;
    } else {
      innerHtml = `
        <span class="tracking-wide">${label}</span>
        <span class="text-[10px] text-slate-400 font-sans hidden sm:inline">Enter ↵</span>
      `;
    }

    return `
      <div class="autocomplete-item px-3 py-2 sm:py-1.5 hover:bg-blue-50 active:bg-blue-100 text-slate-800 hover:text-blue-700 cursor-pointer flex items-center justify-between font-mono text-xs border-b border-slate-50 last:border-b-0 ${idx === 0 ? 'active bg-blue-50/70 text-blue-700 font-semibold' : ''}" data-val="${val}" data-type="${item.type || ''}" data-idx="${idx}">
        ${innerHtml}
      </div>
    `;
  }).join('');

  dropdown.classList.remove('hidden');
  positionAutocomplete(dropdown, editableEl);

  dropdown.querySelectorAll('.autocomplete-item').forEach(el => {
    el.addEventListener('pointerdown', (ev) => {
      ev.preventDefault();
    });
    el.onclick = (ev) => {
      ev.stopPropagation();
      commitTypingBurst();
      recordUndoSnapshot();
      const idx = parseInt(el.getAttribute('data-idx'), 10);
      const item = suggestions[idx] || {};
      const val = el.getAttribute('data-val');
      const itemType = el.getAttribute('data-type');
      const sceneId = blockEl.getAttribute('data-scene-id');
      const blockId = blockEl.getAttribute('data-block-id');

      if (itemType === 'character-extension') {
        editableEl.innerText = val;
        updateBlockModel(blockEl, val);
        if (item.baseName) {
          commitCharacterToMemory(item.baseName);
        }
        hideAutocomplete();
        // Automatically insert dialogue on next line and position cursor at start
        insertNewBlockAfter(sceneId, blockId, 'dialogue', '');
      } else if (itemType === 'character-parenthetical') {
        const cleanCue = item.baseName || cleanCharacterName(editableEl.innerText);
        editableEl.innerText = cleanCue;
        updateBlockModel(blockEl, cleanCue);
        if (cleanCue) {
          commitCharacterToMemory(cleanCue);
        }
        hideAutocomplete();
        // Insert parenthetical block directly after character cue
        const parenBlock = insertNewBlockAfter(sceneId, blockId, 'parenthetical', val);
        // And automatically transition to dialogue immediately in 1 flow!
        if (parenBlock) {
          insertNewBlockAfter(sceneId, parenBlock.id, 'dialogue', '');
        }
      } else if (itemType === 'parenthetical' || type === 'parenthetical') {
        const raw = val || '';
        const inner = raw.replace(/^\(+|\)+$/g, '').trim();
        const formattedVal = inner ? `(${inner})` : '()';
        editableEl.innerText = formattedVal;
        updateBlockModel(blockEl, formattedVal);
        hideAutocomplete();
        // Automatically move to dialogue line immediately!
        insertNewBlockAfter(sceneId, blockId, 'dialogue', '');
      } else if (type === 'character') {
        editableEl.innerText = val;
        updateBlockModel(blockEl, val);
        commitCharacterToMemory(item.baseName || val);
        hideAutocomplete();
        setCursorAtEnd(editableEl);
      } else if (type === 'scene') {
        const normalized = String(val || '').replace(/^(INT\.|EXT\.|INT\.\/EXT\.|I\/E\.)\s+/i, (m, p) => `${p.toUpperCase()} `);
        const displayVal = normalized.endsWith(' ')
          ? normalized.slice(0, -1) + '\u00A0'
          : normalized;
        editableEl.textContent = displayVal;
        updateBlockModel(blockEl, normalized);
        const parsed = parseSceneHeading(normalized);
        if (parsed.location) commitLocationToMemory(parsed.location);
        hideAutocomplete();
        setCursorAtEnd(editableEl);
      } else {
        editableEl.innerText = val;
        updateBlockModel(blockEl, val);
        hideAutocomplete();
        setCursorAtEnd(editableEl);
      }

      hasUnsavedChanges = true;
      if (autoSaveEnabled) scheduleAutosave();
    };
  });
}

function navigateAutocomplete(dir) {
  const dropdown = document.getElementById('editor-autocomplete-dropdown');
  if (!dropdown) return;
  const items = dropdown.querySelectorAll('.autocomplete-item');
  if (items.length === 0) return;
  let activeIdx = Array.from(items).findIndex(el => el.classList.contains('active'));
  if (activeIdx !== -1) items[activeIdx].classList.remove('active', 'bg-blue-50/70', 'text-blue-700', 'font-semibold');
  activeIdx = (activeIdx + dir + items.length) % items.length;
  items[activeIdx].classList.add('active', 'bg-blue-50/70', 'text-blue-700', 'font-semibold');
  items[activeIdx].scrollIntoView({ block: 'nearest' });
}

// =========================================================================
// REAL SAVE & DEBOUNCED AUTOSAVE (Section 1, 2, 3)
// =========================================================================
async function performSave(isManual = false) {
  if (!currentScreenplay) return { success: false };
  if (isSaving) {
    pendingSaveRequested = true;
    return { success: false, queued: true };
  }
  if (!canEditScreenplay) {
    isSaving = false;
    updateSaveStatus('Read-only');
    if (isManual) {
      showToast(`Viewing as ${currentUserRole || 'Viewer'} (Read-only mode)`, 'error');
    }
    return { success: false };
  }
  isSaving = true;
  pendingSaveRequested = false;
  const saveStartRevision = modelRevision;
  updateSaveStatus('Syncing changes...');

  // Ensure all action and dialogue blocks have sentence capitalization before save, and all blocks are cleaned
  if (currentScreenplay.scenes) {
    currentScreenplay.scenes.forEach(scene => {
      if (scene.blocks) {
        scene.blocks.forEach(b => {
          if (b.content) {
            b.content = cleanScreenplayContent(b.content);
            if (b.type === 'action' || b.type === 'dialogue') {
              b.content = capitalizeSentenceStarters(b.content);
            }
          }
          if (b.char1) b.char1 = cleanScreenplayContent(b.char1);
          if (b.dia1) b.dia1 = cleanScreenplayContent(b.dia1);
          if (b.char2) b.char2 = cleanScreenplayContent(b.char2);
          if (b.dia2) b.dia2 = cleanScreenplayContent(b.dia2);
        });
      }
    });
  }

  let saveResult = { success: false };
  try {
    const targetScriptId = (currentScreenplay.id && currentScreenplay.id !== 'undefined' && currentScreenplay.id !== 'null')
      ? currentScreenplay.id
      : (currentEditorScriptId || store.state.selectedScriptId);
    if (targetScriptId) currentScreenplay.id = targetScriptId;
    const navSelVal = document.getElementById('navSceneSelect')?.value || '';
    const navSceneObj = (currentScreenplay.scenes || []).find(s => s.id === navSelVal);
    const activeSceneNum = Number(navSceneObj?.number || store.state.currentSceneId || 1);
    const validSceneNum = (currentScreenplay.scenes || []).some(s => Number(s.number) === activeSceneNum) ? activeSceneNum : 1;
    currentScreenplay.currentScene = `Scene ${validSceneNum}`;
    const res = await api.saveScreenplay(targetScriptId, currentScreenplay, {
      role: currentUserRole,
      baseScreenplay: lastSyncedBaseScreenplay
    });
    if (res?.screenplay?.scenes && currentScreenplay) {
      currentScreenplay.scenes = res.screenplay.scenes;
      if (res.reconciled) {
        renderScreenplayPages();
      }
    }
    if (targetScriptId && Array.isArray(store.state.scripts)) {
      const idx = store.state.scripts.findIndex(s => s.id === targetScriptId);
      if (idx !== -1) {
        store.state.scripts[idx] = {
          ...store.state.scripts[idx],
          currentScene: currentScreenplay.currentScene,
          updated: 'Just now'
        };
      }
    }
    const syncedCleanly = modelRevision === saveStartRevision;
    if (res?.screenplay?.revision && currentScreenplay) {
      currentScreenplay.revision = res.screenplay.revision;
    }
    if (!res?.offlineQueued && !res?.isProposalPending && currentScreenplay) {
      lastSyncedBaseScreenplay = JSON.parse(JSON.stringify({ scenes: currentScreenplay.scenes || [], title: currentScreenplay.title || '' }));
    }
    if (res?.offlineQueued) {
      const isBrowserOffline = typeof navigator !== 'undefined' && navigator.onLine === false;
      updateSaveStatus(isBrowserOffline ? 'Saved locally' : 'Sync failed · Changes preserved locally');
      if (isManual) {
        showToast(isBrowserOffline ? 'Saved locally — will sync when back online' : 'Sync failed — changes preserved locally and will retry', isBrowserOffline ? 'info' : 'warning');
      }
      saveResult = { success: true, offlineQueued: true };
    } else if (res?.isProposalPending) {
      hasUnsavedChanges = false;
      lastSavedDiagnosticsHash = computeScreenplayHashSync(currentScreenplay);
      updateSaveStatus('Saved · Awaiting Owner Review');
      triggerImmediateDiagnosticsRefresh();
      if (isManual) showToast('Saved · Awaiting Owner Review');
      saveResult = { success: true, isProposalPending: true };
    } else if (syncedCleanly) {
      hasUnsavedChanges = false;
      lastSavedDiagnosticsHash = computeScreenplayHashSync(currentScreenplay);
      updateSaveStatus('Saved');
      triggerImmediateDiagnosticsRefresh();
      if (isManual) showToast('Saved');
      saveResult = { success: true };
    } else {
      hasUnsavedChanges = true;
      updateSaveStatus('Unsaved');
      pendingSaveRequested = true;
      saveResult = { success: true, stale: true };
    }
  } catch (err) {
    hasUnsavedChanges = true;
    if (err?.status === 409) {
      updateSaveStatus('Conflict needs attention');
      showScreenplayConflictModal(targetScriptId, err);
    } else if (String(err?.message || '').toLowerCase().includes('encryption key') || String(err?.message || '').toLowerCase().includes('e2ee')) {
      updateSaveStatus('Waiting for encryption key access');
      if (isManual) showToast(err.message, 'warning');
    } else {
      updateSaveStatus('Sync failed · Changes preserved locally');
      if (isManual) {
        showToast(err?.message || "Couldn't save changes · Tap retry", 'error');
      }
    }
    saveResult = { success: false, error: err };
  } finally {
    isSaving = false;
    if (pendingSaveRequested && canEditScreenplay && saveResult.success) {
      pendingSaveRequested = false;
      performSave(false);
    } else if (!saveResult.success) {
      pendingSaveRequested = false;
    }
  }
  return saveResult;
}

function showScreenplayConflictModal(targetScriptId, err) {
  if (typeof document === 'undefined' || document.getElementById('screenplay-conflict-modal')) return;
  const serverRev = err?.serverRevision ?? '?';
  const localRev = currentScreenplay?.revision ?? '?';
  const threeWay = err?.threeWayMerge || null;
  const conflicts = Array.isArray(threeWay?.conflicts) ? threeWay.conflicts : [];
  const hasBlockConflicts = conflicts.length > 0;

  const html = `
    <div id="screenplay-conflict-modal" class="scriptora-modal-overlay fixed inset-0 z-50 bg-slate-900/45 backdrop-blur-xs hidden flex items-center justify-center p-4">
      <div class="scriptora-modal-card bg-white rounded-2xl border border-slate-200 shadow-2xl w-full ${hasBlockConflicts ? 'max-w-2xl' : 'max-w-md'} max-h-[88dvh] flex flex-col overflow-hidden p-5 gap-3">
        <div class="flex items-center justify-between border-b border-slate-100 pb-2 shrink-0">
          <div class="flex items-center gap-2">
            <span class="material-symbols-outlined text-rose-600 text-[20px]">warning</span>
            <h3 class="font-heading font-bold text-base text-slate-900">Overlapping Screenplay Edit</h3>
          </div>
          <button type="button" id="btn-close-sp-conflict" class="w-7 h-7 rounded-lg hover:bg-slate-100 text-slate-500 cursor-pointer" aria-label="Close">✕</button>
        </div>
        <p class="text-xs text-slate-600 leading-relaxed shrink-0">
          ${hasBlockConflicts
            ? `Another session saved <strong>Revision ${serverRev}</strong> while you were editing <strong>Revision ${localRev}</strong>. Choose which version to keep for each overlapping block below.`
            : `A newer version of this screenplay (<strong>Revision ${serverRev}</strong>) was saved elsewhere while you were editing <strong>Revision ${localRev}</strong>. Your local edits are preserved and have not been overwritten.`}
        </p>
        ${hasBlockConflicts ? `
          <div id="sp-conflict-list" class="overflow-y-auto flex-1 flex flex-col gap-2.5 pr-1">
            ${conflicts.map(c => `
              <div class="rounded-xl border border-rose-200 bg-rose-50/40 p-3 flex flex-col gap-2">
                <div class="text-xs font-bold text-slate-900">${c.sceneHeading || 'Scene'}</div>
                <div class="grid grid-cols-1 sm:grid-cols-2 gap-2 text-xs">
                  <div class="p-2 rounded-lg bg-white border border-blue-200">
                    <div class="text-[10px] font-bold text-blue-700 mb-1">Server (Rev ${serverRev})</div>
                    <div class="text-slate-800 whitespace-pre-wrap">${String(c.ownerVersion?.content || '')}</div>
                  </div>
                  <div class="p-2 rounded-lg bg-white border border-emerald-200">
                    <div class="text-[10px] font-bold text-emerald-700 mb-1">Your Local Edit</div>
                    <div class="text-slate-800 whitespace-pre-wrap">${String(c.proposalVersion?.content || '')}</div>
                  </div>
                </div>
                <div class="flex flex-wrap items-center gap-3 text-xs">
                  <label class="inline-flex items-center gap-1 cursor-pointer"><input type="radio" name="sp_conf_${c.conflictId}" value="owner"> Keep Server</label>
                  <label class="inline-flex items-center gap-1 cursor-pointer"><input type="radio" name="sp_conf_${c.conflictId}" value="proposal"> Keep Mine</label>
                  <label class="inline-flex items-center gap-1 cursor-pointer"><input type="radio" name="sp_conf_${c.conflictId}" value="both"> Keep Both</label>
                </div>
              </div>
            `).join('')}
          </div>
          <div class="flex items-center justify-end gap-2 pt-2 border-t border-slate-100 shrink-0">
            <button type="button" id="btn-sp-conflict-download" class="py-1.5 px-3 rounded-xl border border-slate-200 bg-slate-50 hover:bg-slate-100 text-slate-700 text-xs font-semibold cursor-pointer">Backup JSON</button>
            <button type="button" id="btn-sp-conflict-resolve" class="py-1.5 px-3.5 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-xs font-semibold cursor-pointer">Apply &amp; Save</button>
          </div>
        ` : `
          <div class="flex flex-col gap-2 pt-1">
            <button type="button" id="btn-sp-conflict-download" class="w-full py-2 px-3 rounded-xl border border-slate-200 bg-slate-50 hover:bg-slate-100 text-slate-700 text-xs font-semibold cursor-pointer">Download Local Backup (JSON)</button>
            <button type="button" id="btn-sp-conflict-reload" class="w-full py-2 px-3 rounded-xl border border-blue-200 bg-blue-50 hover:bg-blue-100 text-blue-700 text-xs font-semibold cursor-pointer">Load Latest Server Version (Discard Local)</button>
            <button type="button" id="btn-sp-conflict-overwrite" class="w-full py-2 px-3 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-xs font-semibold cursor-pointer">Keep My Local Version &amp; Overwrite Server</button>
          </div>
        `}
      </div>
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
  overlay.querySelector('#btn-close-sp-conflict').onclick = close;
  overlay.querySelector('#btn-sp-conflict-download').onclick = () => {
    const blob = new Blob([JSON.stringify(currentScreenplay, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${(currentScreenplay?.title || 'screenplay').replace(/[^a-zA-Z0-9_-]+/g, '_')}_local_backup.json`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
    showToast('Downloaded local backup JSON');
  };
  if (hasBlockConflicts) {
    overlay.querySelector('#btn-sp-conflict-resolve').onclick = async () => {
      const resolutions = {};
      for (const c of conflicts) {
        const checked = overlay.querySelector(`input[name="sp_conf_${c.conflictId}"]:checked`);
        if (!checked) {
          showToast('Please choose a resolution for each overlapping block.', 'warning');
          return;
        }
        resolutions[c.conflictId] = checked.value;
      }
      const resolved = applyConflictResolutions(threeWay, resolutions);
      currentScreenplay.scenes = resolved.scenes;
      currentScreenplay.revision = err.remoteScreenplay?.revision || serverRev;
      try {
        const saveRes = await api.saveScreenplay(targetScriptId, currentScreenplay, {
          role: currentUserRole,
          expectedRevision: currentScreenplay.revision,
          baseScreenplay: err.remoteScreenplay || lastSyncedBaseScreenplay
        });
        if (saveRes?.screenplay?.revision) currentScreenplay.revision = saveRes.screenplay.revision;
        lastSyncedBaseScreenplay = JSON.parse(JSON.stringify({ scenes: currentScreenplay.scenes || [], title: currentScreenplay.title || '' }));
        renderScreenplayPages();
        hasUnsavedChanges = false;
        updateSaveStatus('Saved');
        close();
        showToast('Conflicts resolved and saved');
      } catch (saveErr) {
        showToast(saveErr?.message || 'Failed saving resolved screenplay', 'error');
      }
    };
    return;
  }
  overlay.querySelector('#btn-sp-conflict-reload').onclick = () => {
    if (err?.serverScreenplay) {
      currentScreenplay = err.serverScreenplay;
      hasUnsavedChanges = false;
      if (currentScreenplay) {
    lastSyncedBaseScreenplay = JSON.parse(JSON.stringify({ scenes: currentScreenplay.scenes || [], title: currentScreenplay.title || '' }));
  }
  renderScreenplayPages();
      populateNavigators();
      updateSaveStatus('Saved');
      showToast(`Loaded server Revision ${serverRev}`);
    }
    close();
  };
  overlay.querySelector('#btn-sp-conflict-overwrite').onclick = async () => {
    close();
    try {
      const res = await api.saveScreenplay(targetScriptId, currentScreenplay, { forceOverwrite: true });
      if (res?.screenplay?.revision) currentScreenplay.revision = res.screenplay.revision;
      hasUnsavedChanges = false;
      updateSaveStatus('Saved');
      showToast('Saved local version to server');
    } catch (saveErr) {
      showToast(saveErr?.message || 'Overwrite failed', 'error');
    }
  };
}

function scheduleAutosave() {
  scheduleDiagnosticsRefresh();
  if (!autoSaveEnabled) return; // Respect Auto-save OFF (Section 2)
  clearTimeout(saveDebounceTimer);
  saveDebounceTimer = setTimeout(async () => {
    if (hasUnsavedChanges && autoSaveEnabled) {
      const res = await performSave(false);
      if (res?.success && !res?.offlineQueued && !res?.isProposalPending && !hasUnsavedChanges) {
        updateSaveStatus('Autosaved just now');
      }
    }
  }, 1500);
}

function updateSaveStatus(status) {
  const statusEl = document.getElementById('editor-save-status');
  const saveIcon = document.getElementById('editor-save-icon');

  if (statusEl) statusEl.textContent = status;

  if (status === 'Saving...') {
    if (saveIcon) {
      saveIcon.textContent = 'progress_activity';
      saveIcon.classList.add('animate-spin');
    }
  } else if (status === 'Saved' || status === 'Autosaved just now') {
    if (saveIcon) {
      saveIcon.textContent = 'save';
      saveIcon.classList.remove('animate-spin');
    }
  } else if (status === 'Unsaved') {
    if (saveIcon) {
      saveIcon.textContent = 'save';
      saveIcon.classList.remove('animate-spin');
    }
  } else if (status === 'Save failed') {
    if (saveIcon) {
      saveIcon.textContent = 'warning';
      saveIcon.classList.remove('animate-spin');
    }
  }
}

// =========================================================================
// COMPACT SCENE SELECTOR & NAVIGATORS (Section 5 & 6)
// =========================================================================
function populateNavigators() {
  if (!currentScreenplay) return;

  const sceneSelect = document.getElementById('navSceneSelect');
  if (sceneSelect) {
    const scenes = currentScreenplay.scenes || [];
    const activeVal = sceneSelect.value || (store.state.currentSceneId ? `scene-${store.state.currentSceneId}` : (scenes[0]?.id || ''));
    sceneSelect.innerHTML = scenes.map(s => `
      <option value="${s.id}" ${s.id === activeVal ? 'selected' : ''}>Scene ${s.number} ▾</option>
    `).join('') || '<option value="">Scene 1 ▾</option>';
    if (activeVal) sceneSelect.value = activeVal;
  }
}

function setupNavigationSelectors() {
  const sceneSelect = document.getElementById('navSceneSelect');

  // Scene jump: scroll to scene heading
  if (sceneSelect) {
    sceneSelect.onchange = (e) => {
      const sceneId = e.target.value;
      if (!sceneId) return;
      scrollToScene(sceneId);
      const scObj = currentScreenplay?.scenes?.find(s => s.id === sceneId);
      if (scObj) {
        store.setState({ currentSceneId: scObj.number });
      }
    };
  }

  // Scroll synchronization: update scene selector dropdown as user scrolls through scenes
  const scrollContainer = document.getElementById('editor-main-scroll');
  if (scrollContainer && !scrollContainer.__sceneSyncAttached) {
    scrollContainer.__sceneSyncAttached = true;
    let sceneScrollTimer = null;
    scrollContainer.addEventListener('scroll', () => {
      clearTimeout(sceneScrollTimer);
      sceneScrollTimer = setTimeout(() => {
        const sceneBlocks = Array.from(document.querySelectorAll('.screenplay-block[data-block-type="scene"]'));
        if (sceneBlocks.length === 0) return;
        const containerTop = scrollContainer.getBoundingClientRect().top + 90;
        let visibleScene = sceneBlocks[0];
        for (const sb of sceneBlocks) {
          const rect = sb.getBoundingClientRect();
          if (rect.top <= containerTop) {
            visibleScene = sb;
          } else {
            break;
          }
        }
        if (visibleScene) {
          const sId = visibleScene.getAttribute('data-scene-id');
          if (sId && sceneSelect && sceneSelect.value !== sId) {
            sceneSelect.value = sId;
            const scObj = currentScreenplay?.scenes?.find(s => s.id === sId);
            if (scObj) {
              store.setState({ currentSceneId: scObj.number });
            }
          }
        }
      }, 80);
    }, { passive: true });
  }

  // Deep-link jump to exact block (or scene fallback) on load if specified in URL query or store
  let targetScene = null;
  let targetBlockId = null;
  try {
    const loc = window.location.hash.includes('?') ? window.location.hash.split('?')[1] : window.location.search;
    const p = new URLSearchParams(loc || '');
    if (p.get('scene')) targetScene = p.get('scene');
    if (p.get('block')) targetBlockId = p.get('block');
  } catch (e) {}
  if (!targetScene && store.state.currentSceneId) {
    targetScene = store.state.currentSceneId;
  }

  if (targetBlockId) {
    setTimeout(() => {
      const exactBlock = document.getElementById(targetBlockId) || document.querySelector(`[data-block-id="${targetBlockId}"]`);
      if (exactBlock) {
        exactBlock.scrollIntoView({ behavior: 'smooth', block: 'center' });
        exactBlock.classList.add('bg-blue-50/70', 'ring-2', 'ring-blue-300');
        setTimeout(() => exactBlock.classList.remove('bg-blue-50/70', 'ring-2', 'ring-blue-300'), 1800);
        return;
      }
      if (targetScene && currentScreenplay?.scenes) {
        const matched = currentScreenplay.scenes.find(s => String(s.number) === String(targetScene) || s.id === String(targetScene) || s.id === `scene-${targetScene}`);
        if (matched) scrollToScene(matched.id);
      }
    }, 250);
  } else if (targetScene && currentScreenplay?.scenes) {
    const matched = currentScreenplay.scenes.find(s => String(s.number) === String(targetScene) || s.id === String(targetScene) || s.id === `scene-${targetScene}`);
    if (matched) {
      if (sceneSelect) sceneSelect.value = matched.id;
      setTimeout(() => scrollToScene(matched.id), 250);
    }
  }
}

function scrollToScene(sceneId) {
  const sceneBlock = document.querySelector(`[data-scene-id="${sceneId}"][data-block-type="scene"]`) || document.querySelector(`[data-scene-id="${sceneId}"]`);
  if (sceneBlock) {
    sceneBlock.scrollIntoView({ behavior: 'smooth', block: 'center' });
    sceneBlock.classList.add('bg-blue-50/50');
    setTimeout(() => sceneBlock.classList.remove('bg-blue-50/50'), 1500);
  }
}

// =========================================================================
// =========================================================================
// ELEMENT BAR CONVERSIONS & FORMATTING TOOLS (Prompt 24: 1-18)
// =========================================================================
function setupElementBar() {
  const bar = document.getElementById('element-bar');
  if (!bar) return;

  bar.querySelectorAll('.element-btn').forEach(btn => {
    btn.onpointerdown = (e) => {
      const targetType = btn.getAttribute('data-type');
      if (targetType === 'undo' || targetType === 'redo') {
        e.preventDefault();
      }
    };
    btn.onclick = (e) => {
      e.preventDefault();
      const targetType = btn.getAttribute('data-type');
      handleToolbarToolClick(targetType);
    };
  });

  if (!window.__scriptoraElementBarSyncAttached) {
    window.__scriptoraElementBarSyncAttached = true;
    document.addEventListener('selectionchange', syncElementBarWithCursor, { passive: true });
    document.addEventListener('focusin', syncElementBarWithCursor, { passive: true });
    document.addEventListener('pointerup', syncElementBarWithCursor, { passive: true });
    document.addEventListener('touchend', () => setTimeout(syncElementBarWithCursor, 40), { passive: true });
    document.addEventListener('keyup', syncElementBarWithCursor, { passive: true });
  }

  setTimeout(syncElementBarWithCursor, 50);
}

export const typingOverrides = {
  bold: null,
  italic: null,
  underline: null,
  strikeThrough: null
};

let formattingControlsInitialized = false;

export function isFormatActive(cmd) {
  const sel = window.getSelection();
  if (!sel || sel.rangeCount === 0) return false;

  const anchor = sel.anchorNode;
  const el = anchor?.nodeType === Node.ELEMENT_NODE ? anchor : anchor?.parentElement;
  if (!el) return false;

  const blockEl = el.closest('.screenplay-block');
  if (!blockEl) return false;

  // If text is highlighted, native queryCommandState is fully accurate
  if (!sel.isCollapsed && sel.toString().trim().length > 0) {
    try {
      return document.queryCommandState(cmd);
    } catch (_) {
      return false;
    }
  }

  // When cursor is collapsed:
  const bType = blockEl.getAttribute('data-block-type');
  const isInherentlyBold = (bType === 'scene' || bType === 'character' || bType === 'transition');

  try {
    if (cmd === 'bold') {
      if (isInherentlyBold) {
        // Only active if explicitly wrapped in an inline <b> or <strong> tag
        const tag = el.closest('b, strong');
        return !!tag && tag !== blockEl;
      }
      return document.queryCommandState('bold');
    }

    if (cmd === 'strikeThrough') {
      const tag = el.closest('s, strike, del');
      if (tag) return true;
      return document.queryCommandState('strikeThrough');
    }

    if (cmd === 'italic') {
      return document.queryCommandState('italic');
    }

    if (cmd === 'underline') {
      return document.queryCommandState('underline');
    }
  } catch (_) {
    return false;
  }

  return false;
}

export function applyTextFormatting(cmd) {
  let activeEl = document.activeElement;
  let blockEl = activeEl ? activeEl.closest('.screenplay-block') : null;
  let editable = blockEl ? getBlockEditable(blockEl) : null;

  if (!editable && activeBlockId) {
    const b = document.getElementById(activeBlockId);
    if (b) {
      blockEl = b;
      editable = getBlockEditable(b);
    }
  }

  if (!editable) {
    const firstBlock = document.querySelector('.screenplay-block');
    if (firstBlock) {
      blockEl = firstBlock;
      editable = getBlockEditable(firstBlock);
    }
  }

  if (editable && document.activeElement !== editable) {
    editable.focus();
  }

  const sel = window.getSelection();
  const hasTextSelected = sel && !sel.isCollapsed && sel.rangeCount > 0 && sel.toString().trim().length > 0;

  if (hasTextSelected) {
    commitTypingBurst();
    recordUndoSnapshot();
    // 1. Highlighted text: execute command directly on selection
    try {
      document.execCommand(cmd, false, null);
    } catch (_) {}
    if (blockEl && editable) {
      updateBlockModel(blockEl, editable.innerHTML);
    }
    hasUnsavedChanges = true;
    if (autoSaveEnabled) scheduleAutosave();
    typingOverrides[cmd] = null;
    updateTextFormatButtonStates();
  } else {
    // 2. Collapsed cursor: clean toggle on/off
    const currentlyActive = typingOverrides[cmd] !== null ? typingOverrides[cmd] : isFormatActive(cmd);
    const nextState = !currentlyActive;
    typingOverrides[cmd] = nextState;

    try {
      document.execCommand(cmd, false, null);
    } catch (_) {}

    updateTextFormatButtonStates();
  }
}

// =========================================================================
// SCREENPLAY STATE-BASED UNDO / REDO ENGINE
// =========================================================================
function getActiveCaretOffset() {
  if (!activeBlockId) return 0;
  const el = document.getElementById(activeBlockId);
  const ed = el ? getBlockEditable(el) : null;
  return ed ? getCaretCharacterOffsetWithin(ed) : 0;
}

function createScreenplaySnapshot() {
  if (!currentScreenplay) return null;
  return {
    screenplay: {
      scenes: JSON.parse(JSON.stringify(currentScreenplay.scenes || [])),
      titlePage: currentScreenplay.titlePage ? JSON.parse(JSON.stringify(currentScreenplay.titlePage)) : null,
      title: currentScreenplay.title || ''
    },
    activeBlockId: activeBlockId || null,
    caretOffset: getActiveCaretOffset()
  };
}

export function recordUndoSnapshot() {
  if (isPerformingUndoRedo || !currentScreenplay || !canEditScreenplay) return;
  const snapshot = createScreenplaySnapshot();
  if (!snapshot) return;

  // Avoid recording identical consecutive states
  if (undoStack.length > 0) {
    const last = undoStack[undoStack.length - 1];
    if (JSON.stringify(last.screenplay) === JSON.stringify(snapshot.screenplay)) {
      return;
    }
  }

  undoStack.push(snapshot);
  if (undoStack.length > MAX_UNDO_STACK_SIZE) {
    undoStack.shift();
  }
  redoStack = [];
  updateUndoRedoButtonStates();
}

export function recordTypingUndoSnapshot() {
  if (isPerformingUndoRedo || !currentScreenplay || !canEditScreenplay) return;
  if (!typingBurstActive) {
    recordUndoSnapshot();
    typingBurstActive = true;
  }
  if (typingBurstTimer) clearTimeout(typingBurstTimer);
  typingBurstTimer = setTimeout(() => {
    typingBurstActive = false;
  }, 700);
}

export function commitTypingBurst() {
  if (typingBurstTimer) {
    clearTimeout(typingBurstTimer);
    typingBurstTimer = null;
  }
  typingBurstActive = false;
}

export function resetUndoRedoHistory() {
  undoStack = [];
  redoStack = [];
  commitTypingBurst();
  updateUndoRedoButtonStates();
}

export function getUndoStackDepth() {
  return undoStack.length;
}

export function getRedoStackDepth() {
  return redoStack.length;
}

export function executeUndo() {
  if (!canEditScreenplay) return;
  commitTypingBurst();

  if (undoStack.length === 0) {
    updateUndoRedoButtonStates();
    return;
  }

  // Preserve current document state onto redo stack before restoring
  const currentSnapshot = createScreenplaySnapshot();
  if (currentSnapshot) {
    redoStack.push(currentSnapshot);
    if (redoStack.length > MAX_UNDO_STACK_SIZE) {
      redoStack.shift();
    }
  }

  const previousSnapshot = undoStack.pop();
  modelRevision++;
  applyUndoRedoSnapshot(previousSnapshot);
}

export function executeRedo() {
  if (!canEditScreenplay) return;
  commitTypingBurst();

  if (redoStack.length === 0) {
    updateUndoRedoButtonStates();
    return;
  }

  // Preserve current document state onto undo stack before restoring
  const currentSnapshot = createScreenplaySnapshot();
  if (currentSnapshot) {
    undoStack.push(currentSnapshot);
    if (undoStack.length > MAX_UNDO_STACK_SIZE) {
      undoStack.shift();
    }
  }

  const nextSnapshot = redoStack.pop();
  modelRevision++;
  applyUndoRedoSnapshot(nextSnapshot);
}

function applyUndoRedoSnapshot(snapshot) {
  if (!snapshot || !snapshot.screenplay || !currentScreenplay) return;
  isPerformingUndoRedo = true;
  try {
    currentScreenplay.scenes = JSON.parse(JSON.stringify(snapshot.screenplay.scenes || []));
    if (snapshot.screenplay.titlePage) {
      currentScreenplay.titlePage = JSON.parse(JSON.stringify(snapshot.screenplay.titlePage));
    }
    if (snapshot.screenplay.title) {
      currentScreenplay.title = snapshot.screenplay.title;
    }

    if (currentScreenplay) {
    lastSyncedBaseScreenplay = JSON.parse(JSON.stringify({ scenes: currentScreenplay.scenes || [], title: currentScreenplay.title || '' }));
  }
  renderScreenplayPages();
    populateTitlePageDoc();
    populateNavigators();

    // Restore active block focus & caret position
    if (snapshot.activeBlockId) {
      const el = document.getElementById(snapshot.activeBlockId);
      if (el) {
        activeBlockId = snapshot.activeBlockId;
        const ed = getBlockEditable(el);
        if (ed) {
          const type = el.getAttribute('data-block-type') || 'action';
          highlightElementButton(type);
          ed.focus();
          if (typeof snapshot.caretOffset === 'number') {
            setCaretCharacterOffsetWithin(ed, snapshot.caretOffset);
          } else {
            setCursorAtEnd(ed);
          }
        }
      }
    }

    hasUnsavedChanges = true;
    updateSaveStatus('Unsaved');
    if (autoSaveEnabled) scheduleAutosave();
    updateTextFormatButtonStates();
    updateTelemetry();
    updateUndoRedoButtonStates();
  } finally {
    isPerformingUndoRedo = false;
  }
}

export function updateUndoRedoButtonStates() {
  const canUndo = undoStack.length > 0;
  const canRedo = redoStack.length > 0;

  const undoBtn = document.getElementById('btn-undo');
  const redoBtn = document.getElementById('btn-redo');
  const elementUndoBtn = document.querySelector('.element-btn[data-type="undo"]');
  const elementRedoBtn = document.querySelector('.element-btn[data-type="redo"]');

  [undoBtn, elementUndoBtn].forEach(btn => {
    if (btn) {
      if (canUndo) {
        btn.classList.remove('opacity-40', 'cursor-not-allowed');
        btn.removeAttribute('disabled');
      } else {
        btn.classList.add('opacity-40');
      }
    }
  });

  [redoBtn, elementRedoBtn].forEach(btn => {
    if (btn) {
      if (canRedo) {
        btn.classList.remove('opacity-40', 'cursor-not-allowed');
        btn.removeAttribute('disabled');
      } else {
        btn.classList.add('opacity-40');
      }
    }
  });
}

function hideSelectionFloatingToolbar() {
  const bar = document.getElementById('editor-selection-toolbar');
  if (bar) bar.classList.remove('is-visible');
}

function updateSelectionFloatingToolbar(sel, container) {
  const bar = document.getElementById('editor-selection-toolbar');
  if (!bar) return;
  if (!sel || sel.isCollapsed || sel.rangeCount === 0 || !sel.toString().trim()) {
    bar.classList.remove('is-visible');
    return;
  }
  const range = sel.getRangeAt(0);
  if (!container.contains(range.commonAncestorContainer)) {
    bar.classList.remove('is-visible');
    return;
  }
  const rect = range.getBoundingClientRect();
  if (!rect || (rect.width === 0 && rect.height === 0)) {
    bar.classList.remove('is-visible');
    return;
  }

  const topHeader = document.getElementById('editor-fixed-header');
  const minTop = (topHeader ? topHeader.getBoundingClientRect().bottom : 56) + 8;
  const barHeight = 36;
  const showBelow = rect.top - barHeight - 8 < minTop;
  const top = showBelow
    ? Math.min(window.innerHeight - barHeight - 12, rect.bottom + 8)
    : Math.max(minTop, rect.top - barHeight - 8);
  const left = Math.max(76, Math.min(window.innerWidth - 76, rect.left + rect.width / 2));

  bar.style.top = `${Math.round(top)}px`;
  bar.style.left = `${Math.round(left)}px`;
  bar.classList.add('is-visible');
}

function setupSelectionFloatingToolbar() {
  document.getElementById('editor-selection-toolbar')?.remove();
  const bar = document.createElement('div');
  bar.id = 'editor-selection-toolbar';
  bar.setAttribute('role', 'toolbar');
  bar.setAttribute('aria-label', 'Selection formatting');
  bar.className = 'bg-white border border-slate-200 shadow-lg rounded-xl px-1.5 py-1 flex items-center gap-0.5';
  bar.innerHTML = `
    <button type="button" data-sel-cmd="bold" class="w-7 h-7 rounded-lg flex items-center justify-center text-slate-700 hover:bg-slate-100 text-xs font-bold cursor-pointer" title="Bold" aria-label="Bold">B</button>
    <button type="button" data-sel-cmd="italic" class="w-7 h-7 rounded-lg flex items-center justify-center text-slate-700 hover:bg-slate-100 text-xs italic font-serif cursor-pointer" title="Italic" aria-label="Italic">I</button>
    <button type="button" data-sel-cmd="underline" class="w-7 h-7 rounded-lg flex items-center justify-center text-slate-700 hover:bg-slate-100 text-xs underline cursor-pointer" title="Underline" aria-label="Underline">U</button>
  `;
  bar.addEventListener('mousedown', (e) => e.preventDefault());
  bar.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-sel-cmd]');
    if (!btn) return;
    e.preventDefault();
    handleToolbarToolClick(btn.getAttribute('data-sel-cmd'));
  });
  document.body.appendChild(bar);

  const mainScroll = document.getElementById('editor-main-scroll');
  const onScrollHide = () => hideSelectionFloatingToolbar();
  mainScroll?.addEventListener('scroll', onScrollHide, { passive: true });

  window.scriptoraRouter?.registerCleanup?.(() => {
    mainScroll?.removeEventListener('scroll', onScrollHide);
    bar.remove();
  });
}

function handleToolbarToolClick(type) {
  // 1. Text formatting commands (Operate on selection or future typing)
  if (type === 'bold') {
    applyTextFormatting('bold');
    return;
  }
  if (type === 'italic') {
    applyTextFormatting('italic');
    return;
  }
  if (type === 'underline') {
    applyTextFormatting('underline');
    return;
  }
  if (type === 'strike') {
    applyTextFormatting('strikeThrough');
    return;
  }
  if (type === 'undo') {
    executeUndo();
    return;
  }
  if (type === 'redo') {
    executeRedo();
    return;
  }

  // 2. Storyboard Image insertion modal
  if (type === 'image') {
    if (!activeBlockId) {
      const visibleBlocks = Array.from(document.querySelectorAll('.screenplay-block'));
      const middleY = window.innerHeight / 2;
      for (const el of visibleBlocks) {
        const rect = el.getBoundingClientRect();
        if (rect.top <= middleY && rect.bottom >= middleY) {
          activeBlockId = el.getAttribute('data-block-id');
          break;
        }
      }
    }
    savedActiveBlockBeforeImage = activeBlockId;
    toggleImageModal(true);
    return;
  }

  // 3. Screenplay elements conversion
  if (!activeBlockId) {
    const firstBlock = document.querySelector('.screenplay-block');
    if (firstBlock) {
      activeBlockId = firstBlock.getAttribute('data-block-id');
    }
  }

  if (activeBlockId) {
    const blockEl = document.getElementById(activeBlockId);
    if (blockEl) {
      convertBlockType(blockEl, type);
      highlightElementButton(type);
    }
  }
}

export function highlightElementButton(type) {
  const bar = document.getElementById('element-bar');
  if (!bar) return;
  bar.querySelectorAll('.element-btn').forEach(btn => {
    const bType = btn.getAttribute('data-type');
    if (bType === type) {
      btn.className = 'element-btn flex flex-col items-center justify-center min-w-[44px] max-w-[52px] h-11 px-1 py-0.5 rounded-lg text-white bg-blue-600 shadow-2xs font-semibold shrink-0';
    } else {
      btn.className = 'element-btn flex flex-col items-center justify-center min-w-[44px] max-w-[52px] h-11 px-1 py-0.5 rounded-lg text-slate-700 bg-slate-50 hover:bg-slate-100 hover:text-blue-600 transition-colors shrink-0';
    }
  });
}

export function syncElementBarWithCursor() {
  const bar = document.getElementById('element-bar');
  if (!bar) return;

  let targetBlock = null;

  // 1. Check document.activeElement (most authoritative when focused)
  const activeEl = document.activeElement;
  if (activeEl && typeof activeEl.closest === 'function') {
    targetBlock = activeEl.closest('.screenplay-block');
  }

  // 2. Check window selection
  if (!targetBlock) {
    const sel = window.getSelection();
    if (sel && sel.rangeCount > 0 && sel.anchorNode) {
      const node = sel.anchorNode;
      const el = node.nodeType === Node.ELEMENT_NODE ? node : node.parentElement;
      if (el && typeof el.closest === 'function') {
        targetBlock = el.closest('.screenplay-block');
      }
    }
  }

  // 3. Fallback to activeBlockId
  if (!targetBlock && activeBlockId) {
    targetBlock = document.getElementById(activeBlockId);
  }

  if (targetBlock) {
    const blockId = targetBlock.getAttribute('data-block-id');
    const type = targetBlock.getAttribute('data-block-type') || 'action';
    if (blockId && blockId !== activeBlockId) {
      activeBlockId = blockId;
    }
    highlightElementButton(type);
  }
}

let currentDocumentZoom = 1.0;
export function setupDocumentZoomControls() {
  const stage = document.getElementById('screenplay-stage');
  const container = document.getElementById('screenplay-pages-container');
  const scrollContainer = document.getElementById('editor-main-scroll');
  const lbl = document.getElementById('label-zoom-level');
  if ((!stage && !container) || !lbl) return;

  const applyZoom = (zoom) => {
    currentDocumentZoom = Math.min(1.75, Math.max(0.5, Math.round(zoom * 100) / 100));
    const targetEl = stage || container;
    targetEl.style.transform = currentDocumentZoom === 1.0 ? '' : `scale(${currentDocumentZoom})`;
    targetEl.style.transformOrigin = 'top center';
    lbl.textContent = `${Math.round(currentDocumentZoom * 100)}%`;
    syncPageChromeOverlay();
  };

  document.getElementById('btn-zoom-in')?.addEventListener('click', (e) => {
    e.preventDefault();
    applyZoom(currentDocumentZoom + 0.1);
  });
  document.getElementById('btn-zoom-out')?.addEventListener('click', (e) => {
    e.preventDefault();
    applyZoom(currentDocumentZoom - 0.1);
  });
  document.getElementById('btn-zoom-reset')?.addEventListener('click', (e) => {
    e.preventDefault();
    applyZoom(1.0);
  });
  document.getElementById('btn-zoom-fit-width')?.addEventListener('click', (e) => {
    e.preventDefault();
    if (scrollContainer) {
      const availWidth = scrollContainer.clientWidth - 32;
      const sheetWidth = 900;
      const fitZoom = Math.min(1.2, Math.max(0.6, availWidth / sheetWidth));
      applyZoom(fitZoom);
    }
  });
}

// =========================================================================
// TEXT FORMATTING CONTROLS (Bold, Italic, Underline, Strike)
// =========================================================================
export function setupTextFormattingControls() {
  const bBtn = document.getElementById('btn-format-bold');
  const iBtn = document.getElementById('btn-format-italic');
  const uBtn = document.getElementById('btn-format-underline');
  const sBtn = document.getElementById('btn-format-strike');

  const configs = [
    { btn: bBtn, cmd: 'bold' },
    { btn: iBtn, cmd: 'italic' },
    { btn: uBtn, cmd: 'underline' },
    { btn: sBtn, cmd: 'strikeThrough' }
  ];

  configs.forEach(({ btn, cmd }) => {
    if (!btn) return;
    btn.onmousedown = (e) => {
      e.preventDefault();
      e.stopPropagation();
    };

    btn.onclick = (e) => {
      e.preventDefault();
      e.stopPropagation();
      applyTextFormatting(cmd);
    };
  });

  if (!formattingControlsInitialized) {
    formattingControlsInitialized = true;
    document.addEventListener('selectionchange', () => {
      updateTextFormatButtonStates();
    });
  }

  const mainScroll = document.getElementById('editor-main-scroll');
  if (mainScroll) {
    mainScroll.addEventListener('keyup', updateTextFormatButtonStates);
    mainScroll.addEventListener('mouseup', updateTextFormatButtonStates);
    mainScroll.addEventListener('scroll', updateTelemetryOnScroll, { passive: true });
  }
}

export function updateTextFormatButtonStates() {
  const bBtn = document.getElementById('btn-format-bold');
  const iBtn = document.getElementById('btn-format-italic');
  const uBtn = document.getElementById('btn-format-underline');
  const sBtn = document.getElementById('btn-format-strike');
  if (!bBtn || !iBtn || !uBtn || !sBtn) return;

  const activeClass = 'format-toggle-btn w-6 sm:w-7 h-6 sm:h-7 rounded-md sm:rounded-lg bg-blue-600 hover:bg-blue-700 text-white flex items-center justify-center border border-blue-600 shadow-2xs font-semibold active:scale-95 transition-all cursor-pointer';
  const inactiveClass = 'format-toggle-btn w-6 sm:w-7 h-6 sm:h-7 rounded-md sm:rounded-lg bg-slate-100 hover:bg-slate-200 text-slate-800 flex items-center justify-center border border-slate-200/90 active:scale-95 transition-all cursor-pointer';

  try {
    const sel = window.getSelection();
    let isB = false;
    let isI = false;
    let isU = false;
    let isS = false;

    if (sel && !sel.isCollapsed && sel.rangeCount > 0 && sel.toString().trim().length > 0) {
      isB = isFormatActive('bold');
      isI = isFormatActive('italic');
      isU = isFormatActive('underline');
      isS = isFormatActive('strikeThrough');
    } else {
      isB = typingOverrides.bold !== null ? typingOverrides.bold : isFormatActive('bold');
      isI = typingOverrides.italic !== null ? typingOverrides.italic : isFormatActive('italic');
      isU = typingOverrides.underline !== null ? typingOverrides.underline : isFormatActive('underline');
      isS = typingOverrides.strikeThrough !== null ? typingOverrides.strikeThrough : isFormatActive('strikeThrough');
    }

    bBtn.className = isB ? activeClass : inactiveClass;
    iBtn.className = isI ? activeClass : inactiveClass;
    uBtn.className = isU ? activeClass : inactiveClass;
    sBtn.className = isS ? activeClass : inactiveClass;
  } catch (_) {}
}

// =========================================================================
// HORIZONTAL TOOLBAR & THREE-DOT MENU (Prompt 23, 23A: Section 21)
// =========================================================================
function setupToolbarAndMenu(scriptId, navigate) {
  const moreMenuBtn = document.getElementById('editor-more-menu-btn');
  const moreMenuModal = document.getElementById('editorMoreMenuModal');
  const closeMoreMenuBtn = document.getElementById('closeMoreMenuBtn');

  function toggleMoreMenu(open) {
    if (!moreMenuModal) return;
    if (open) {
      moreMenuModal.classList.remove('hidden');
      moreMenuModal.classList.add('flex');
      pushEditorSubView({
        id: 'moreMenu',
        name: 'Screenplay Tools',
        close: () => {
          moreMenuModal.classList.add('hidden');
          moreMenuModal.classList.remove('flex');
        },
        restore: () => {
          moreMenuModal.classList.remove('hidden');
          moreMenuModal.classList.add('flex');
        }
      });
    } else {
      moreMenuModal.classList.add('hidden');
      moreMenuModal.classList.remove('flex');
      const idx = editorNavStack.findIndex(x => x.id === 'moreMenu');
      if (idx !== -1) editorNavStack.splice(idx, 1);
    }
  }

  if (moreMenuBtn) moreMenuBtn.onclick = () => toggleMoreMenu(true);
  if (closeMoreMenuBtn) closeMoreMenuBtn.onclick = () => closeEditorSubViewByName('moreMenu');
  if (moreMenuModal) {
    moreMenuModal.onclick = (e) => {
      if (e.target === moreMenuModal) closeEditorSubViewByName('moreMenu');
    };
  }

  // Scene Navigator from Three-dot menu
  const menuSceneNav = document.getElementById('menu-btn-scene-navigator');
  if (menuSceneNav) {
    menuSceneNav.onclick = () => {
      closeEditorSubViewByName('moreMenu');
      const sceneSelect = document.getElementById('navSceneSelect');
      if (sceneSelect) sceneSelect.focus();
    };
  }

  // Character Navigator from Three-dot menu
  const menuCharNav = document.getElementById('menu-btn-char-navigator');
  if (menuCharNav) {
    menuCharNav.onclick = () => {
      closeEditorSubViewByName('moreMenu');
      const chars = getKnownCharacters();
      const charName = prompt(`Select character to navigate to:\n${chars.join(', ')}`, chars[0] || 'HILL');
      if (charName) {
        for (const scene of currentScreenplay.scenes) {
          for (const block of scene.blocks) {
            if (block.type === 'character' && block.content.toUpperCase().includes(charName.trim().toUpperCase())) {
              const el = document.getElementById(block.id);
              if (el) {
                el.scrollIntoView({ behavior: 'smooth', block: 'center' });
                el.classList.add('bg-blue-100/60');
                setTimeout(() => el.classList.remove('bg-blue-100/60'), 1500);
                return;
              }
            }
          }
        }
      }
    };
  }

  // Scene #s Toggle
  const sceneNumToggle = document.getElementById('sceneNumberToggle');
  const sceneNumText = document.getElementById('sceneNumberToggleText');
  const menuSceneNumState = document.getElementById('menuSceneNumState');
  const menuSceneNumBtn = document.getElementById('menu-btn-scene-numbers');

  function toggleSceneNumbers() {
    sceneNumbersEnabled = !sceneNumbersEnabled;
    if (sceneNumText) sceneNumText.textContent = `Scene #s: ${sceneNumbersEnabled ? 'On' : 'Off'}`;
    if (menuSceneNumState) menuSceneNumState.textContent = sceneNumbersEnabled ? 'Enabled' : 'Disabled';
    const pagesContainer = document.getElementById('screenplay-pages-container');
    if (pagesContainer) {
      pagesContainer.setAttribute('data-scene-numbers', sceneNumbersEnabled ? 'on' : 'off');
    }
    showToast(`Scene numbers ${sceneNumbersEnabled ? 'enabled (left side)' : 'hidden'}`);
  }

  if (sceneNumToggle) sceneNumToggle.onclick = toggleSceneNumbers;
  if (menuSceneNumBtn) {
    menuSceneNumBtn.onclick = () => {
      toggleSceneNumbers();
      closeEditorSubViewByName('moreMenu');
    };
  }

  // Focus Mode Toggle (Prompt 23: 1 & Prompt 23A)
  const focusBtn = document.getElementById('focusModeToggle');
  const focusText = document.getElementById('focusModeText');
  const menuFocusBtn = document.getElementById('menu-btn-focus-mode');
  const menuFocusState = document.getElementById('menuFocusState');

  function toggleFocusMode(desiredState = null) {
    focusModeActive = desiredState !== null ? desiredState : !focusModeActive;
    if (focusText) focusText.textContent = focusModeActive ? 'Exit Focus' : 'Focus';
    if (menuFocusState) menuFocusState.textContent = focusModeActive ? 'Active' : 'Off';
    const collapsibleArea = document.getElementById('editor-collapsible-toolbars');
    const tabs = document.getElementById('editor-document-tabs');
    const headerEl = document.getElementById('editor-fixed-header');

    if (focusModeActive) {
      if (typeof window.setScriptoraFullScreen === 'function') {
        window.setScriptoraFullScreen(true);
      }
      if (headerEl) headerEl.style.top = '0px';
    } else {
      if (typeof window.setScriptoraFullScreen === 'function') {
        window.setScriptoraFullScreen(false);
      }
      if (headerEl) headerEl.style.top = '0px';
    }

    if (collapsibleArea) collapsibleArea.style.display = focusModeActive ? 'none' : '';
    if (tabs) tabs.style.display = focusModeActive ? 'none' : 'flex';
    updateEditorHeaderOffset();

    if (focusModeActive) {
      pushEditorSubView({
        id: 'focusMode',
        name: 'Focus Mode',
        close: () => toggleFocusMode(false)
      });
      showToast('Focus Mode active (distraction-free)');
    } else {
      const idx = editorNavStack.findIndex(x => x.id === 'focusMode');
      if (idx !== -1) editorNavStack.splice(idx, 1);
      showToast('Exited Focus Mode');
    }
  }

  if (focusBtn) focusBtn.onclick = () => toggleFocusMode();
  if (menuFocusBtn) {
    menuFocusBtn.onclick = () => {
      closeEditorSubViewByName('moreMenu');
      toggleFocusMode();
    };
  }

  // Language Toggle
  const langBtn = document.getElementById('langToggleBtn');
  const langText = document.getElementById('langToggleText');
  const tamilBadge = document.getElementById('tamilLangBadge');

  function setLanguage(lang) {
    activeLanguage = lang;
    if (langText) langText.textContent = lang === 'TA' ? 'தமிழ் / EN' : (lang === 'TL' ? 'Tanglish' : 'EN / தமிழ்');
    if (tamilBadge) {
      tamilBadge.textContent = lang === 'TA' ? 'தமிழ் விசைப்பலகை: இயங்குகிறது' : (lang === 'TL' ? 'Tanglish: Active' : 'Tamil IME: Ready');
    }
    showToast(`Screenplay language set to ${lang === 'TA' ? 'Tamil' : (lang === 'TL' ? 'Tanglish' : 'English')}`);
  }

  if (langBtn) {
    langBtn.onclick = () => {
      const next = activeLanguage === 'EN' ? 'TA' : (activeLanguage === 'TA' ? 'TL' : 'EN');
      setLanguage(next);
    };
  }

  document.querySelectorAll('.lang-choice-btn').forEach(btn => {
    btn.onclick = () => {
      setLanguage(btn.getAttribute('data-lang'));
      closeEditorSubViewByName('moreMenu');
    };
  });

  // Production button (Settings menu)
  const menuProdBtn = document.getElementById('menu-btn-production');
  const openProductionFromEditor = () => {
    const targetScriptId = scriptId || store.state.selectedScriptId || store.state.scripts?.[0]?.id || null;
    if (targetScriptId) {
      sessionStorage.setItem('scriptora_prod_return', `/editor/${targetScriptId}`);
      navigate(`/production?from=editor&scriptId=${encodeURIComponent(targetScriptId)}`);
    } else {
      navigate('/production?from=editor');
    }
  };

  const diagBtn = document.getElementById('btn-editor-diagnostics');
  const diagDrawer = document.getElementById('editor-diagnostics-drawer');
  const diagCloseBtn = document.getElementById('btn-diag-close');
  const diagReturnBtn = document.getElementById('btn-diag-return-pos');
  const planningBtn = document.getElementById('btn-editor-planning');

  if (planningBtn) {
    planningBtn.onclick = () => {
      const targetScriptId = scriptId || store.state.selectedScriptId || store.state.scripts?.[0]?.id || null;
      if (targetScriptId) {
        navigate(`/production/planning?from=editor&scriptId=${encodeURIComponent(targetScriptId)}`);
      }
    };
  }

  function applyInlineDiagnosticIndicators(diag) {
    const allBlocks = document.querySelectorAll('#screenplay-pages-container [data-block-id]');
    allBlocks.forEach(el => {
      el.classList.remove('diag-inline-error', 'diag-inline-warning', 'diag-inline-info', 'border-l-2', 'border-rose-500', 'border-amber-500', 'border-slate-400');
      el.removeAttribute('data-diag-severity');
    });
    if (!diag) return;
    const byBlock = new Map();
    const rank = { ERROR: 3, WARNING: 2, INFO: 1 };
    const collect = (item) => {
      if (!item?.reliableLocation || !item?.blockId) return;
      const prev = byBlock.get(item.blockId);
      if (!prev || (rank[item.severity] || 0) > (rank[prev.severity] || 0)) {
        byBlock.set(item.blockId, item);
      }
    };
    (diag.findings || []).forEach(collect);
    (diag.quickFixes || []).forEach(collect);

    for (const [blkId, item] of byBlock.entries()) {
      const el = document.querySelector(`#screenplay-pages-container [data-block-id="${blkId}"]`);
      if (!el) continue;
      const sev = item.severity || 'INFO';
      el.setAttribute('data-diag-severity', sev);
      el.classList.add('border-l-2');
      if (sev === 'ERROR') {
        el.classList.add('diag-inline-error', 'border-rose-500');
      } else if (sev === 'WARNING') {
        el.classList.add('diag-inline-warning', 'border-amber-500');
      } else {
        el.classList.add('diag-inline-info', 'border-slate-400');
      }
      if (!el.getAttribute('title')) {
        el.setAttribute('title', `${sev}: ${item.message || item.title || ''}`);
      }
    }
  }

  function renderDiagnosticsDrawer() {
    if (!currentScreenplay) return;
    const seq = ++diagnosticsSeq;
    const diag = computeEditorDiagnostics(currentScreenplay, lastSavedDiagnosticsHash);
    if (seq !== diagnosticsSeq) return;
    applyInlineDiagnosticIndicators(diag);

    const badge = document.getElementById('editor-diag-badge');
    const totalIssues = diag.errorCount + diag.warningCount;
    if (badge) {
      badge.textContent = String(totalIssues);
      badge.classList.toggle('hidden', totalIssues === 0);
    }
    const errEl = document.getElementById('diag-cnt-err');
    const warnEl = document.getElementById('diag-cnt-warn');
    const infoEl = document.getElementById('diag-cnt-info');
    if (errEl) errEl.textContent = String(diag.errorCount);
    if (warnEl) warnEl.textContent = String(diag.warningCount);
    if (infoEl) infoEl.textContent = String(diag.infoCount);

    const freshEl = document.getElementById('diag-freshness-pill');
    if (freshEl) {
      if (hasUnsavedChanges || diag.isOutdatedRelativeToSaved) {
        freshEl.textContent = 'Live Draft (Unsaved Edits)';
        freshEl.className = 'px-2 py-0.5 rounded-full text-[10px] font-semibold bg-amber-50 text-amber-800 border border-amber-200';
      } else {
        freshEl.textContent = 'Saved Analysis';
        freshEl.className = 'px-2 py-0.5 rounded-full text-[10px] font-semibold bg-emerald-50 text-emerald-700 border border-emerald-200';
      }
    }

    const listEl = document.getElementById('diag-list-container');
    if (!listEl) return;

    if (diag.findings.length === 0 && diag.quickFixes.length === 0) {
      listEl.innerHTML = '<div class="text-slate-500 py-4 text-center">No deterministic formatting issues detected.</div>';
      return;
    }

    const itemsHtml = [];
    for (const qf of diag.quickFixes) {
      itemsHtml.push(`
        <div class="p-2.5 rounded-xl border border-blue-200 bg-blue-50/50 flex flex-col gap-1.5">
          <div class="flex items-center justify-between gap-2">
            <span class="font-semibold text-blue-900">${qf.title}</span>
            <span class="px-1.5 py-0.5 rounded text-[10px] font-bold bg-blue-100 text-blue-800">Safe Fix</span>
          </div>
          <div class="font-mono text-[10px] bg-white rounded p-1.5 border border-slate-200">
            <div class="text-rose-700 line-through">${qf.before}</div>
            <div class="text-emerald-700">${qf.after}</div>
          </div>
          <div class="flex items-center gap-2">
            <button type="button" class="diag-jump-btn px-2 py-1 rounded-lg bg-white border border-slate-200 text-[11px] font-medium text-slate-700 hover:bg-slate-50 cursor-pointer" data-block-id="${qf.blockId}" data-scene-id="${qf.sceneId}">Jump to Line</button>
            <button type="button" class="diag-apply-fix-btn px-2 py-1 rounded-lg bg-blue-600 text-white text-[11px] font-semibold hover:bg-blue-700 cursor-pointer" data-fix-id="${qf.fixId}">Apply Fix (Undoable)</button>
          </div>
        </div>
      `);
    }

    for (const f of diag.findings) {
      const sevCls = f.severity === 'ERROR'
        ? 'bg-rose-50 text-rose-700 border-rose-200'
        : f.severity === 'WARNING'
          ? 'bg-amber-50 text-amber-800 border-amber-200'
          : 'bg-slate-100 text-slate-700 border-slate-200';
      const locLabel = f.sceneNumber ? `Scene ${f.sceneNumber}` : (f.line_number ? `Line ${f.line_number}` : 'Document');
      itemsHtml.push(`
        <div class="p-2.5 rounded-xl border border-slate-200 bg-white flex flex-col gap-1">
          <div class="flex items-center justify-between gap-2">
            <div class="flex items-center gap-1.5">
              <span class="px-1.5 py-0.5 rounded text-[10px] font-bold border ${sevCls}">${f.severity}</span>
              <span class="text-xs font-bold text-slate-900">${f.title || f.category || 'Formatting'}</span>
            </div>
            <span class="text-[10px] text-slate-500 font-medium">${locLabel}</span>
          </div>
          <div class="text-xs text-slate-800">${f.message}</div>
          ${f.suggestion ? `<div class="text-[11px] text-slate-500">${f.suggestion}</div>` : ''}
          ${f.reliableLocation ? `<div><button type="button" class="diag-jump-btn mt-1 px-2 py-1 rounded-lg bg-slate-50 border border-slate-200 text-[11px] font-medium text-blue-700 hover:bg-blue-50 cursor-pointer" data-block-id="${f.blockId || ''}" data-scene-id="${f.sceneId || ''}" data-scene-number="${f.sceneNumber || ''}" data-line-number="${f.line_number || ''}">Jump to Location</button></div>` : ''}
        </div>
      `);
    }

    listEl.innerHTML = itemsHtml.join('');

    listEl.querySelectorAll('.diag-jump-btn').forEach(btn => {
      btn.onclick = () => {
        if (activeDocumentTab === 'titlepage') {
          switchDocumentTab('screenplay');
        }
        const scrollEl = document.getElementById('editor-main-scroll');
        previousEditorScrollY = scrollEl ? scrollEl.scrollTop : window.scrollY;
        const activeEl = document.activeElement?.closest?.('[data-block-id]');
        previousEditorBlockId = activeEl?.getAttribute?.('data-block-id') || null;
        if (diagReturnBtn) diagReturnBtn.classList.remove('hidden');

        const blkId = btn.getAttribute('data-block-id');
        const scId = btn.getAttribute('data-scene-id');
        const scNum = btn.getAttribute('data-scene-number');
        const lineNum = Number(btn.getAttribute('data-line-number') || 0);

        let target = (blkId && document.querySelector(`#screenplay-pages-container [data-block-id="${blkId}"]`))
          || (scId && document.querySelector(`#screenplay-pages-container [data-scene-id="${scId}"]`))
          || (scNum && document.querySelector(`#screenplay-pages-container [data-scene-number="${scNum}"]`));

        if (!target && lineNum > 0) {
          const allBlocks = document.querySelectorAll('#screenplay-pages-container .screenplay-block');
          if (allBlocks.length > 0) {
            target = allBlocks[Math.min(allBlocks.length - 1, Math.max(0, lineNum - 1))];
          }
        }

        if (target) {
          document.querySelectorAll('.diag-active-highlight').forEach(el => el.classList.remove('diag-active-highlight', 'ring-2', 'ring-blue-500', 'bg-blue-50/40'));
          target.classList.add('diag-active-highlight', 'ring-2', 'ring-blue-500', 'bg-blue-50/40');
          if (window.innerWidth < 768) {
            const drawer = document.getElementById('editor-diagnostics-drawer');
            if (drawer) drawer.classList.add('hidden');
          }
          requestAnimationFrame(() => {
            target.scrollIntoView({ behavior: 'smooth', block: 'center' });
            try {
              target.focus({ preventScroll: true });
            } catch (_) {}
          });
        } else {
          showToast('Target block is not currently rendered in viewport.');
        }
      };
    });

    listEl.querySelectorAll('.diag-apply-fix-btn').forEach(btn => {
      btn.onclick = () => {
        const fid = btn.getAttribute('data-fix-id');
        const fix = diag.quickFixes.find(q => q.fixId === fid);
        if (!fix) return;
        recordUndoSnapshot();
        const applied = applyQuickFixToScreenplay(currentScreenplay, fix);
        if (applied) {
          hasUnsavedChanges = true;
          if (currentScreenplay) {
    lastSyncedBaseScreenplay = JSON.parse(JSON.stringify({ scenes: currentScreenplay.scenes || [], title: currentScreenplay.title || '' }));
  }
  renderScreenplayPages();
          if (autoSaveEnabled) scheduleAutosave();
          renderDiagnosticsDrawer();
          showToast('Applied deterministic formatting fix (Ctrl+Z to undo)');
        }
      };
    });
  }

  triggerImmediateDiagnosticsRefresh = function triggerImmediateDiagnosticsRefreshImpl() {
    if (diagnosticsDebounceTimer) clearTimeout(diagnosticsDebounceTimer);
    renderDiagnosticsDrawer();
  };

  scheduleDiagnosticsRefresh = function scheduleDiagnosticsRefreshImpl() {
    if (diagnosticsDebounceTimer) clearTimeout(diagnosticsDebounceTimer);
    const freshEl = document.getElementById('diag-freshness-pill');
    if (freshEl) {
      freshEl.textContent = 'Outdated — Refreshing...';
      freshEl.className = 'px-2 py-0.5 rounded-full text-[10px] font-semibold bg-slate-100 text-slate-600 border border-slate-200';
    }
    diagnosticsDebounceTimer = setTimeout(() => {
      renderDiagnosticsDrawer();
    }, 400);
  };

  if (currentScreenplay) {
    lastSavedDiagnosticsHash = computeScreenplayHashSync(currentScreenplay);
  }

  if (diagBtn && diagDrawer) {
    diagBtn.onclick = () => {
      diagDrawer.classList.toggle('hidden');
      if (!diagDrawer.classList.contains('hidden')) {
        renderDiagnosticsDrawer();
      }
    };
  }
  if (diagCloseBtn && diagDrawer) {
    diagCloseBtn.onclick = () => diagDrawer.classList.add('hidden');
  }
  if (diagReturnBtn) {
    diagReturnBtn.onclick = () => {
      if (previousEditorBlockId) {
        const prevBlk = document.querySelector(`[data-block-id="${previousEditorBlockId}"]`);
        if (prevBlk) {
          prevBlk.scrollIntoView({ behavior: 'smooth', block: 'center' });
          return;
        }
      }
      if (previousEditorScrollY !== null) {
        window.scrollTo({ top: previousEditorScrollY, behavior: 'smooth' });
      }
    };
  }

  const jumpSceneId = typeof window !== 'undefined' ? new URLSearchParams(window.location.search || '').get('sceneId') : null;
  if (jumpSceneId) {
    setTimeout(() => {
      const targetSceneEl = document.querySelector(`[data-scene-id="${jumpSceneId}"]`);
      if (targetSceneEl) {
        targetSceneEl.scrollIntoView({ behavior: 'smooth', block: 'center' });
      }
    }, 150);
  }
  if (menuProdBtn) {
    menuProdBtn.onclick = () => {
      closeEditorSubViewByName('moreMenu');
      openProductionFromEditor();
    };
  }

  // Go to Page menu
  const menuGoPage = document.getElementById('menu-btn-go-page');
  if (menuGoPage) {
    menuGoPage.onclick = () => {
      closeEditorSubViewByName('moreMenu');
      const totalPages = document.querySelectorAll('#screenplay-pages-container .screenplay-page-sheet:not(.screenplay-title-page-sheet)').length || 1;
      const pageStr = prompt(`Enter page number to jump to (1-${totalPages}):`, '1');
      if (pageStr) {
        const pageSheet = document.querySelector(`[data-page-num="${pageStr}"]`);
        if (pageSheet) pageSheet.scrollIntoView({ behavior: 'smooth', block: 'start' });
      }
    };
  }

  // Page Management Menu Buttons (Prompt Add-on)
  const menuPageBreak = document.getElementById('menu-btn-page-break');
  if (menuPageBreak) {
    menuPageBreak.onclick = () => {
      closeEditorSubViewByName('moreMenu');
      insertPageBreak();
    };
  }

  const menuInsertPage = document.getElementById('menu-btn-insert-page');
  if (menuInsertPage) {
    menuInsertPage.onclick = () => {
      closeEditorSubViewByName('moreMenu');
      insertPage();
    };
  }

  const menuPageBefore = document.getElementById('menu-btn-page-before');
  if (menuPageBefore) {
    menuPageBefore.onclick = () => {
      closeEditorSubViewByName('moreMenu');
      addPageBefore();
    };
  }

  const menuPageAtEnd = document.getElementById('menu-btn-page-at-end');
  if (menuPageAtEnd) {
    menuPageAtEnd.onclick = () => {
      closeEditorSubViewByName('moreMenu');
      addPageAtEnd();
    };
  }

  // Undo / Redo in sub-row
  const undoBtn = document.getElementById('btn-undo');
  const redoBtn = document.getElementById('btn-redo');
  if (undoBtn) {
    undoBtn.onpointerdown = (e) => e.preventDefault();
    undoBtn.onclick = (e) => {
      e.preventDefault();
      executeUndo();
    };
  }
  if (redoBtn) {
    redoBtn.onpointerdown = (e) => e.preventDefault();
    redoBtn.onclick = (e) => {
      e.preventDefault();
      executeRedo();
    };
  }
}

// =========================================================================
// FIND & REPLACE COMPACT FLOATING POPUP OVERLAY (Prompt 23: 15-18)
// =========================================================================
function setupFindReplace() {
  const quickFindBtn = document.getElementById('btn-quick-find');
  const menuFindBtn = document.getElementById('menu-btn-find-replace');
  const closeFindBtn = document.getElementById('closeFindBtn');
  const findInput = document.getElementById('findInput');
  const replaceInput = document.getElementById('replaceInput');
  const findNextBtn = document.getElementById('findNextBtn');
  const findPrevBtn = document.getElementById('findPrevBtn');
  const replaceBtn = document.getElementById('replaceBtn');
  const replaceAllBtn = document.getElementById('replaceAllBtn');
  const findModal = document.getElementById('findReplaceModal');

  if (quickFindBtn) quickFindBtn.onclick = () => toggleFindReplace(true);
  if (menuFindBtn) {
    menuFindBtn.onclick = () => {
      closeEditorSubViewByName('moreMenu');
      toggleFindReplace(true);
    };
  }
  if (closeFindBtn) closeFindBtn.onclick = () => closeEditorSubViewByName('findModal');
  if (findModal) {
    findModal.onclick = (e) => {
      if (e.target === findModal) closeEditorSubViewByName('findModal');
    };
  }

  if (findInput) {
    findInput.oninput = () => executeFind(findInput.value);
  }

  if (findNextBtn) findNextBtn.onclick = () => stepFind(1);
  if (findPrevBtn) findPrevBtn.onclick = () => stepFind(-1);

  if (replaceBtn) {
    replaceBtn.onclick = () => {
      const q = findInput.value;
      const rep = replaceInput.value;
      if (!q || currentFindIndex === -1 || !findMatches[currentFindIndex]) return;
      const match = findMatches[currentFindIndex];
      match.block.content = match.block.content.replace(q, rep);
      if (currentScreenplay) {
    lastSyncedBaseScreenplay = JSON.parse(JSON.stringify({ scenes: currentScreenplay.scenes || [], title: currentScreenplay.title || '' }));
  }
  renderScreenplayPages();
      executeFind(q);
      hasUnsavedChanges = true;
      if (autoSaveEnabled) scheduleAutosave();
      showToast('Replaced 1 occurrence');
    };
  }

  if (replaceAllBtn) {
    replaceAllBtn.onclick = () => {
      const q = findInput.value;
      const rep = replaceInput.value;
      if (!q) return;
      let count = 0;
      currentScreenplay.scenes.forEach(s => {
        s.blocks.forEach(b => {
          if (b.content && b.content.includes(q)) {
            b.content = b.content.split(q).join(rep);
            count++;
          }
        });
      });
      if (currentScreenplay) {
    lastSyncedBaseScreenplay = JSON.parse(JSON.stringify({ scenes: currentScreenplay.scenes || [], title: currentScreenplay.title || '' }));
  }
  renderScreenplayPages();
      executeFind(q);
      hasUnsavedChanges = true;
      if (autoSaveEnabled) scheduleAutosave();
      showToast(`Replaced ${count} occurrences`);
    };
  }
}

export function toggleFindReplace(open) {
  const modal = document.getElementById('findReplaceModal');
  if (!modal) return;
  if (open) {
    savedScrollBeforeFind = document.getElementById('editor-main-scroll')?.scrollTop || 0;
    savedActiveBlockBeforeFind = activeBlockId;
    modal.classList.remove('hidden');
    modal.classList.add('flex');
    pushEditorSubView({
      id: 'findModal',
      name: 'Find & Replace',
      close: () => toggleFindReplace(false)
    });
    setTimeout(() => {
      document.getElementById('findInput')?.focus();
    }, 40);
  } else {
    modal.classList.add('hidden');
    modal.classList.remove('flex');
    clearFindHighlights();
    const scrollContainer = document.getElementById('editor-main-scroll');
    if (scrollContainer && savedScrollBeforeFind !== null) {
      scrollContainer.scrollTop = savedScrollBeforeFind;
    }
    if (savedActiveBlockBeforeFind) {
      const el = document.getElementById(savedActiveBlockBeforeFind);
      const ed = getBlockEditable(el);
      if (ed) setCursorAtEnd(ed);
    }
    const idx = editorNavStack.findIndex(x => x.id === 'findModal');
    if (idx !== -1) editorNavStack.splice(idx, 1);
  }
}

function executeFind(query) {
  findMatches = [];
  currentFindIndex = -1;
  const countEl = document.getElementById('findMatchesCount');
  if (!query || !currentScreenplay) {
    if (countEl) countEl.textContent = '0 of 0';
    clearFindHighlights();
    return;
  }

  currentScreenplay.scenes.forEach(scene => {
    scene.blocks.forEach(block => {
      if (block.content && block.content.toLowerCase().includes(query.toLowerCase())) {
        findMatches.push({ block, sceneId: scene.id });
      }
    });
  });

  if (countEl) {
    countEl.textContent = findMatches.length > 0 ? `1 of ${findMatches.length}` : '0 of 0';
  }

  if (findMatches.length > 0) {
    stepFind(0);
  }
}

function stepFind(dir) {
  if (findMatches.length === 0) return;
  currentFindIndex = (currentFindIndex + dir + findMatches.length) % findMatches.length;
  const match = findMatches[currentFindIndex];
  const countEl = document.getElementById('findMatchesCount');
  if (countEl) countEl.textContent = `${currentFindIndex + 1} of ${findMatches.length}`;

  const el = document.getElementById(match.block.id);
  if (el) {
    el.scrollIntoView({ behavior: 'smooth', block: 'center' });
    clearFindHighlights();
    el.classList.add('bg-yellow-100');
  }
}

function clearFindHighlights() {
  document.querySelectorAll('.screenplay-block').forEach(el => {
    el.classList.remove('bg-yellow-100');
  });
}

// =========================================================================
// STORYBOARD IMAGE MODAL (Prompt 24: 13)
// =========================================================================
export function toggleImageModal(open) {
  const modal = document.getElementById('imageModal');
  if (!modal) return;
  if (open) {
    if (activeBlockId) savedActiveBlockBeforeImage = activeBlockId;
    modal.classList.remove('hidden');
    modal.classList.add('flex');
    pushEditorSubView({
      id: 'imageModal',
      name: 'Insert Image',
      close: () => toggleImageModal(false)
    });
  } else {
    modal.classList.add('hidden');
    modal.classList.remove('flex');
    const idx = editorNavStack.findIndex(x => x.id === 'imageModal');
    if (idx !== -1) editorNavStack.splice(idx, 1);
  }
}

// =========================================================================
// MODALS WITH HIERARCHICAL STACK (Preferences, Export, Versions, Compare)
// =========================================================================
function setupModals(scriptId) {
  // 1. Storyboard Image Modal
  const imgModal = document.getElementById('imageModal');
  const closeImg = document.getElementById('closeImageModal');
  const cancelImg = document.getElementById('cancelImageBtn');
  const insertImg = document.getElementById('insertImageBtn');
  const imgFileInput = document.getElementById('imgFileInput');
  const imgUploadLabel = document.getElementById('imgUploadLabel');
  const imgUrlInput = document.getElementById('imgUrlInput');
  const imgCaptionInput = document.getElementById('imgCaptionInput');
  const imgPreviewContainer = document.getElementById('imgPreviewContainer');
  const imgPreviewThumb = document.getElementById('imgPreviewThumb');
  const clearImgPreviewBtn = document.getElementById('clearImgPreviewBtn');
  let selectedImageDataUrl = '';

  function showPreview(url) {
    if (imgPreviewContainer && imgPreviewThumb) {
      if (url) {
        imgPreviewThumb.src = url;
        imgPreviewContainer.classList.remove('hidden');
      } else {
        imgPreviewContainer.classList.add('hidden');
        imgPreviewThumb.src = '';
      }
    }
  }

  function resizeImageIfNeeded(dataUrl, callback) {
    const img = new Image();
    img.onload = () => {
      const maxWidth = 900;
      const maxHeight = 600;
      let width = img.width;
      let height = img.height;

      if (width > maxWidth || height > maxHeight) {
        if (width / height > maxWidth / maxHeight) {
          height = Math.round((height * maxWidth) / width);
          width = maxWidth;
        } else {
          width = Math.round((width * maxHeight) / height);
          height = maxHeight;
        }
      }

      const canvas = document.createElement('canvas');
      canvas.width = width;
      canvas.height = height;
      const ctx = canvas.getContext('2d');
      ctx.drawImage(img, 0, 0, width, height);
      callback(canvas.toDataURL('image/jpeg', 0.85));
    };
    img.onerror = () => callback(dataUrl);
    img.src = dataUrl;
  }

  if (closeImg) closeImg.onclick = () => closeEditorSubViewByName('imageModal');
  if (cancelImg) cancelImg.onclick = () => closeEditorSubViewByName('imageModal');
  if (imgModal) {
    imgModal.onclick = (e) => {
      if (e.target === imgModal) closeEditorSubViewByName('imageModal');
    };
  }

  // Quick Preset buttons
  document.querySelectorAll('.img-preset-btn').forEach(btn => {
    btn.onclick = () => {
      const presetUrl = btn.getAttribute('data-url');
      const presetCaption = btn.getAttribute('data-caption');
      if (imgUrlInput) imgUrlInput.value = presetUrl;
      if (imgCaptionInput && !imgCaptionInput.value) imgCaptionInput.value = presetCaption;
      selectedImageDataUrl = presetUrl;
      showPreview(presetUrl);
    };
  });

  if (imgUrlInput) {
    imgUrlInput.oninput = () => {
      const val = imgUrlInput.value.trim();
      if (val) {
        selectedImageDataUrl = '';
        showPreview(val);
      } else if (!selectedImageDataUrl) {
        showPreview('');
      }
    };
  }

  if (clearImgPreviewBtn) {
    clearImgPreviewBtn.onclick = () => {
      selectedImageDataUrl = '';
      if (imgUrlInput) imgUrlInput.value = '';
      if (imgFileInput) imgFileInput.value = '';
      if (imgUploadLabel) imgUploadLabel.textContent = 'Choose local image...';
      showPreview('');
    };
  }

  if (imgFileInput) {
    imgFileInput.onchange = (e) => {
      const file = e.target.files?.[0];
      if (file) {
        if (imgUploadLabel) imgUploadLabel.textContent = file.name;
        const reader = new FileReader();
        reader.onload = (ev) => {
          resizeImageIfNeeded(ev.target.result, (optimized) => {
            selectedImageDataUrl = optimized;
            showPreview(optimized);
          });
        };
        reader.readAsDataURL(file);
      }
    };
  }

  if (insertImg) {
    insertImg.onclick = () => {
      commitTypingBurst();
      recordUndoSnapshot();
      const urlInput = imgUrlInput?.value.trim();
      const caption = imgCaptionInput?.value.trim();
      let finalUrl = selectedImageDataUrl || urlInput;
      
      // If user clicks insert without selecting an image, default to a high-quality storyboard visual
      if (!finalUrl) {
        finalUrl = 'https://images.unsplash.com/photo-1536440136628-849c177e76a1?w=800&auto=format&fit=crop&q=80';
      }

      const imgBlock = {
        id: generateUniqueBlockId(),
        type: 'image',
        url: finalUrl,
        content: finalUrl,
        caption: caption || ''
      };
      modelRevision++;
    scheduleDiagnosticsRefresh();

      const targetBlockId = savedActiveBlockBeforeImage || activeBlockId;
      let targetScene = null;
      let insertIdx = -1;

      // 1. First attempt: match active block in screenplay
      if (currentScreenplay.scenes && currentScreenplay.scenes.length > 0) {
        if (targetBlockId) {
          for (const sc of currentScreenplay.scenes) {
            const bIdx = (sc.blocks || []).findIndex(b => b.id === targetBlockId);
            if (bIdx !== -1) {
              targetScene = sc;
              insertIdx = bIdx + 1;
              break;
            }
          }
        }

        // 2. Second attempt: match scene dropdown or store.state.currentSceneId
        if (!targetScene) {
          const navSceneSelect = document.getElementById('navSceneSelect');
          const activeSceneId = navSceneSelect?.value || (store.state.currentSceneId ? `scene-${store.state.currentSceneId}` : null);
          if (activeSceneId) {
            targetScene = currentScreenplay.scenes.find(s => s.id === activeSceneId || String(s.number) === String(store.state.currentSceneId));
          }
        }

        // 3. Third attempt: match scene currently in the middle of viewport
        if (!targetScene) {
          const visibleBlocks = Array.from(document.querySelectorAll('.screenplay-block'));
          const middleY = window.innerHeight / 2;
          for (const el of visibleBlocks) {
            const rect = el.getBoundingClientRect();
            if (rect.top <= middleY && rect.bottom >= middleY) {
              const scId = el.getAttribute('data-scene-id');
              targetScene = currentScreenplay.scenes.find(s => s.id === scId);
              const bId = el.getAttribute('data-block-id');
              if (targetScene && bId) {
                const bIdx = (targetScene.blocks || []).findIndex(b => b.id === bId);
                if (bIdx !== -1) insertIdx = bIdx + 1;
              }
              break;
            }
          }
        }

        // 4. Fallback to first scene
        if (!targetScene) {
          targetScene = currentScreenplay.scenes[0];
        }

        if (!targetScene.blocks) targetScene.blocks = [];
        if (insertIdx !== -1 && insertIdx <= targetScene.blocks.length) {
          targetScene.blocks.splice(insertIdx, 0, imgBlock);
        } else {
          targetScene.blocks.push(imgBlock);
        }
      } else {
        currentScreenplay.scenes = [{
          id: 'scene-1',
          number: 1,
          slugline: 'INT. SCENE - DAY',
          blocks: [imgBlock]
        }];
      }

      // Reset modal inputs for next use
      selectedImageDataUrl = '';
      if (imgFileInput) imgFileInput.value = '';
      if (imgUrlInput) imgUrlInput.value = '';
      if (imgCaptionInput) imgCaptionInput.value = '';
      if (imgUploadLabel) imgUploadLabel.textContent = 'Upload local image file...';
      showPreview('');

      if (currentScreenplay) {
    lastSyncedBaseScreenplay = JSON.parse(JSON.stringify({ scenes: currentScreenplay.scenes || [], title: currentScreenplay.title || '' }));
  }
  renderScreenplayPages();
      hasUnsavedChanges = true;
      if (autoSaveEnabled) scheduleAutosave();
      showToast('Storyboard image inserted');
      closeEditorSubViewByName('imageModal');

      setTimeout(() => {
        const newEl = document.getElementById(imgBlock.id);
        if (newEl) {
          newEl.scrollIntoView({ behavior: 'smooth', block: 'center' });
          newEl.classList.add('ring-2', 'ring-blue-500');
          setTimeout(() => newEl.classList.remove('ring-2', 'ring-blue-500'), 1500);
        }
      }, 80);
    };
  }

  // 2. Preferences Modal
  const prefModal = document.getElementById('preferencesModal');
  const btnMenuPref = document.getElementById('menu-btn-preferences');
  const closePref = document.getElementById('closePrefModal');
  const savePref = document.getElementById('savePrefBtn');

  function togglePref(open) {
    if (!prefModal) return;
    if (open) {
      prefModal.classList.remove('hidden');
      prefModal.classList.add('flex');
      pushEditorSubView({
        id: 'preferencesModal',
        name: 'Preferences',
        close: () => togglePref(false)
      });
    } else {
      prefModal.classList.add('hidden');
      prefModal.classList.remove('flex');
      const idx = editorNavStack.findIndex(x => x.id === 'preferencesModal');
      if (idx !== -1) editorNavStack.splice(idx, 1);
    }
  }

  if (btnMenuPref) {
    btnMenuPref.onclick = () => {
      // Close more menu first but keep it as parent if desired
      closeEditorSubViewByName('moreMenu');
      togglePref(true);
    };
  }
  if (closePref) closePref.onclick = () => closeEditorSubViewByName('preferencesModal');
  if (prefModal) {
    prefModal.onclick = (e) => {
      if (e.target === prefModal) closeEditorSubViewByName('preferencesModal');
    };
  }

  if (savePref) {
    savePref.onclick = () => {
      const sceneNums = document.getElementById('prefSceneNumbers')?.checked;
      const lineSpacing = document.getElementById('prefLineSpacing')?.value;
      const fontSize = document.getElementById('prefFontSize')?.value;

      sceneNumbersEnabled = sceneNums;
      const pagesContainer = document.getElementById('screenplay-pages-container');
      if (pagesContainer) {
        pagesContainer.setAttribute('data-scene-numbers', sceneNumbersEnabled ? 'on' : 'off');
      }
      
      const sheet = document.querySelector('.screenplay-page-sheet');
      if (sheet) {
        sheet.style.lineHeight = lineSpacing === '2.0' ? '30px' : (lineSpacing === '1.0' ? '20px' : '24px');
        sheet.style.fontSize = fontSize === '14pt' ? '16px' : '15px';
      }

      closeEditorSubViewByName('preferencesModal');
      showToast('Preferences applied');
    };
  }

// =========================================================================
// AUTHENTIC SCREENPLAY PDF 1.4 GENERATOR (A4 Vector Standard)
// =========================================================================
function escapePdfText(str) {
  if (!str) return '';
  return str
    .replace(/\\/g, '\\\\')
    .replace(/\(/g, '\\(')
    .replace(/\)/g, '\\)')
    .replace(/[\r\n]+/g, ' ')
    .replace(/[^\x20-\x7E]/g, (ch) => {
      const map = {
        '—': '--', '–': '-', '“': '"', '”': '"', '‘': "'", '’': "'",
        '…': '...', '·': '-', '•': '*'
      };
      return map[ch] || ' ';
    });
}

function wrapPdfText(text, maxChars) {
  if (!text) return [];
  const paras = String(text).split(/\r?\n/);
  const lines = [];
  for (const para of paras) {
    const words = para.trim().split(/\s+/).filter(Boolean);
    if (words.length === 0) {
      if (lines.length > 0) lines.push('');
      continue;
    }
    let cur = '';
    for (const w of words) {
      if (!cur) cur = w;
      else if ((cur + ' ' + w).length <= maxChars) cur += ' ' + w;
      else { lines.push(cur); cur = w; }
    }
    if (cur) lines.push(cur);
  }
  while (lines.length > 0 && lines[lines.length - 1] === '') lines.pop();
  return lines;
}

function generateScreenplayPdfBlob(screenplay, targetPageNumbers, options = {}) {
  const {
    includeTitlePage = true,
    includePageNumbers = true,
    sceneNumbers = true,
    preservePageBreaks = true,
    emptyPageFirst = false,
    emptyPageLast = false,
    pageSheets = []
  } = options;

  const pdfPages = [];

  // Standard A4 Layout in Points (72 points = 1 inch, 210mm x 297mm = 595.28 x 841.89 pt)
  const PAGE_WIDTH = 595.28;
  const PAGE_HEIGHT = 841.89;
  const CENTER_X = PAGE_WIDTH / 2; // 297.64 pt
  const LEFT_MARGIN = 108.0; // 1.5 in from left page edge
  const RIGHT_MARGIN_X = 525.0; // 1.0 in from right page edge boundary
  const TOP_CONTENT_Y = 770.0; // 1.0 in (72pt) below top edge (841.89pt)
  const BOTTOM_MARGIN_Y = 72.0; // Strict 1.0 in (72pt) bottom margin floor
  const LINE_HEIGHT_12 = 12.5; // 12pt Courier vertical line pitch (54 lines = 675pt <= 698pt usable)
  const PARAGRAPH_GAP = 12.5; // single blank line separation

  const getTextWidth = (text, size = 12) => (text ? text.length : 0) * (size * 0.6);
  const getCenterX = (text, size = 12) => Math.round(CENTER_X - getTextWidth(text, size) / 2);
  const getRightX = (text, size = 12, rightBound = RIGHT_MARGIN_X) => Math.round(rightBound - getTextWidth(text, size));

  // 1. Title Page (Symmetric page centering, Courier 12pt, bottom-left contact info)
  let titlePageAdded = false;
  if (includeTitlePage && screenplay.titlePage && (targetPageNumbers.has(1) || options.rangeType === 'all')) {
    const tp = screenplay.titlePage;
    const titleVal = (tp.title || screenplay.title || 'UNTITLED SCREENPLAY').toUpperCase();
    const titleLines = wrapPdfText(titleVal, 35);
    const tpLines = [];

    // Title centered in upper portion of sheet (~520pt)
    let curY = 520;
    titleLines.forEach(tl => {
      tpLines.push({ text: tl, x: getCenterX(tl, 12), y: curY, font: 'F2', size: 12 });
      curY -= LINE_HEIGHT_12;
    });

    // Vertical gap between Title and Writer Credit
    curY -= 24;
    const byText = tp.by !== undefined ? tp.by : 'Written by';
    if (byText) {
      tpLines.push({ text: byText, x: getCenterX(byText, 12), y: curY, font: 'F1', size: 12 });
      curY -= (LINE_HEIGHT_12 + 4);
    }

    const authorText = tp.author || 'Author';
    if (authorText) {
      tpLines.push({ text: authorText, x: getCenterX(authorText, 12), y: curY, font: 'F2', size: 12 });
    }

    // Contact Information positioned separately in lower-left portion at 1.5in (108pt) left margin
    let phoneVal = (tp.phone || '').trim();
    if (!phoneVal && tp.contact) {
      const parts = tp.contact.split('·').map(p => p.trim());
      const phonePart = parts.find(p => p.includes('+') || /\d{3}/.test(p));
      if (phonePart) phoneVal = phonePart;
    }
    if (phoneVal && !phoneVal.toLowerCase().startsWith('phone')) {
      phoneVal = `Phone: ${phoneVal}`;
    }

    let emailVal = (tp.email || '').trim();
    if (!emailVal && tp.contact && tp.contact.includes('@')) {
      const emailMatch = tp.contact.match(/[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/);
      if (emailMatch) emailVal = emailMatch[0];
    }
    if (emailVal && !emailVal.toLowerCase().startsWith('e-mail') && !emailVal.toLowerCase().startsWith('email')) {
      emailVal = `E-mail: ${emailVal}`;
    }

    const contactLines = [];
    if (phoneVal) contactLines.push(phoneVal);
    if (emailVal) contactLines.push(emailVal);
    if (tp.address) {
      const addrLines = wrapPdfText(tp.address.trim(), 40);
      contactLines.push(...addrLines);
    } else if (!phoneVal && !emailVal && tp.contact) {
      const rawParts = tp.contact.split('·').map(p => p.trim()).filter(Boolean);
      contactLines.push(...rawParts);
    }

    let contactY = Math.max(130, BOTTOM_MARGIN_Y + Math.max(0, contactLines.length - 1) * LINE_HEIGHT_12);
    contactLines.forEach(cl => {
      tpLines.push({ text: cl, x: LEFT_MARGIN, y: contactY, font: 'F1', size: 12 });
      contactY -= LINE_HEIGHT_12;
    });

    pdfPages.push(tpLines);
    titlePageAdded = true;
  }

  // 2. Continuous A4 Screenplay Pages (Derived with exact same pagination rules as editor)
  const pagesData = (pageSheets && pageSheets.length > 0)
    ? pageSheets.filter(sheet => !(sheet.classList && sheet.classList.contains('screenplay-title-page-sheet'))).map(sheet => ({
        pageNum: parseInt(sheet.getAttribute('data-page-num'), 10) || 1,
        blocks: Array.from(sheet.querySelectorAll('.screenplay-block')).map(bEl => ({
          type: bEl.getAttribute('data-block-type'),
          text: (getBlockEditable(bEl)?.innerText || bEl.innerText || '').trim(),
          sceneNumber: bEl.getAttribute('data-scene-number')?.trim() || '',
          caption: getBlockEditable(bEl)?.innerText?.trim() || 'Storyboard Image'
        }))
      }))
    : paginateScreenplayBlocks(screenplay, A4_PAGE_CAPACITY_LINES).map(p => ({
        pageNum: p.pageNumber,
        blocks: p.items.map(it => ({
          type: it.block.type,
          text: (it.block.content || '').replace(/<[^>]+>/g, '').trim(),
          sceneNumber: String(it.sceneNumber || ''),
          caption: (it.block.content || '').replace(/<[^>]+>/g, '').trim() || 'Storyboard Image'
        }))
      }));

  let nextPageNum = 1;
  pagesData.forEach(page => {
    const requestedNum = page.pageNum;
    if (!targetPageNumbers.has(requestedNum)) return;

    let pageLines = [];
    let hasActualContent = false;
    let y = TOP_CONTENT_Y;
    const isAllRange = options.rangeType === 'all';
    const currentDisplayNum = isAllRange ? Math.max(nextPageNum, requestedNum) : requestedNum;
    nextPageNum = currentDisplayNum;

    const beginPdfPage = (num) => {
      pageLines = [];
      hasActualContent = false;
      if (includePageNumbers) {
        const pageNumStr = `${num}.`;
        pageLines.push({
          text: pageNumStr,
          x: getRightX(pageNumStr, 12, RIGHT_MARGIN_X),
          y: 805,
          font: 'F1',
          size: 12
        });
      }
      y = TOP_CONTENT_Y;
    };

    const flushAndContinuePdfPage = () => {
      if (hasActualContent) {
        pdfPages.push(pageLines);
        nextPageNum += 1;
      }
      beginPdfPage(nextPageNum);
    };

    const ensureBlockFit = (lineCount = 1, wantsGap = false) => {
      const gapCost = (wantsGap && hasActualContent) ? PARAGRAPH_GAP : 0;
      const neededHeight = gapCost + Math.max(0, lineCount - 1) * LINE_HEIGHT_12;
      if (hasActualContent && (y - neededHeight) < BOTTOM_MARGIN_Y) {
        flushAndContinuePdfPage();
        return false; // new page top doesn't need leading paragraph gap
      }
      if (wantsGap && hasActualContent) {
        y -= PARAGRAPH_GAP;
      }
      return true;
    };

    const emitLine = (text, x, font = 'F1', size = 12) => {
      if (y < BOTTOM_MARGIN_Y && hasActualContent) {
        flushAndContinuePdfPage();
      }
      if (text !== '') {
        pageLines.push({ text, x, y, font, size });
        hasActualContent = true;
      }
      y -= LINE_HEIGHT_12;
    };

    beginPdfPage(currentDisplayNum);

    page.blocks.forEach(b => {
      const bType = b.type;

      if (bType === 'pagebreak') {
        if (preservePageBreaks) {
          ensureBlockFit(1, true);
          const pbRule = '----------------------------------------';
          emitLine(pbRule, getCenterX(pbRule, 12), 'F1', 12);
        }
        return;
      }

      if (bType === 'scene') {
        const text = (b.text || '').toUpperCase();
        const sNum = sceneNumbers ? b.sceneNumber : '';
        const sceneLines = wrapPdfText(text, 57);
        if (sceneLines.length === 0) return;

        // Keep scene heading + at least 1 trailing line inside bottom margin
        ensureBlockFit(Math.min(sceneLines.length + 1, 3), true);
        sceneLines.forEach((line, idx) => {
          if (idx === 0 && sNum) {
            if (y < BOTTOM_MARGIN_Y && hasActualContent) flushAndContinuePdfPage();
            pageLines.push({ text: sNum, x: 76, y, font: 'F2', size: 12 });
          }
          emitLine(line, LEFT_MARGIN, 'F2', 12);
        });
      } else if (bType === 'character') {
        const text = (b.text || '').toUpperCase();
        if (!text) return;
        // Prevent orphan character cue on last line of page
        ensureBlockFit(2, true);
        emitLine(text, 266, 'F2', 12);
      } else if (bType === 'parenthetical') {
        let text = b.text || '';
        if (!text) return;
        if (!text.startsWith('(')) text = '(' + text;
        if (!text.endsWith(')')) text = text + ')';
        const parenLines = wrapPdfText(text, 26);
        ensureBlockFit(Math.min(parenLines.length, 2), false);
        parenLines.forEach(line => emitLine(line, 223, 'F1', 12));
      } else if (bType === 'dialogue') {
        const text = b.text || '';
        if (!text) return;
        const diaLines = wrapPdfText(text, 35);
        ensureBlockFit(1, false);
        diaLines.forEach(line => emitLine(line, 180, 'F1', 12));
      } else if (bType === 'transition') {
        const text = (b.text || '').toUpperCase();
        if (!text) return;
        ensureBlockFit(1, true);
        emitLine(text, getRightX(text, 12, RIGHT_MARGIN_X), 'F2', 12);
      } else if (bType === 'shot') {
        const text = (b.text || '').toUpperCase();
        if (!text) return;
        ensureBlockFit(1, true);
        emitLine(text, LEFT_MARGIN, 'F2', 12);
      } else if (bType === 'image') {
        const caption = b.caption || 'Storyboard Image';
        ensureBlockFit(1, true);
        emitLine(`[STORYBOARD: ${caption}]`, LEFT_MARGIN, 'F1', 12);
      } else {
        const text = b.text || '';
        if (!text) return;
        const actionLines = wrapPdfText(text, 58);
        if (actionLines.length === 0) return;
        ensureBlockFit(1, true);
        actionLines.forEach(line => emitLine(line, LEFT_MARGIN, 'F1', 12));
      }
    });

    // Only push page if it has actual content
    if (hasActualContent) {
      pdfPages.push(pageLines);
      nextPageNum += 1;
    }
  });

  if (pdfPages.length === 0) {
    const fallbackLines = [
      { text: screenplay.title || 'Screenplay', x: LEFT_MARGIN, y: 750, font: 'F2', size: 12 }
    ];
    if (includePageNumbers) {
      fallbackLines.push({ text: '1.', x: getRightX('1.', 12, RIGHT_MARGIN_X), y: 805, font: 'F1', size: 12 });
    }
    pdfPages.push(fallbackLines);
  }

  // Strip accidental trailing empty pages (pages with 0 content lines or only a page number header at y=805)
  const isPageEmpty = (p) => !p || p.length === 0 || p.every(item => item.y === 805 || !item.text || item.text.trim() === '');
  while (pdfPages.length > (titlePageAdded ? 1 : 1) && isPageEmpty(pdfPages[pdfPages.length - 1])) {
    pdfPages.pop();
  }

  // User-requested empty pages: ONLY if explicitly chosen in export options
  if (emptyPageFirst) {
    pdfPages.unshift([]);
  }
  if (emptyPageLast) {
    pdfPages.push([]);
  }

  // Construct PDF 1.4 Binary Document (A4 MediaBox: 595.28 x 841.89 pt)
  const totalPages = pdfPages.length;
  const pageObjIds = [];
  const contentObjIds = [];
  let currentId = 4;
  for (let i = 0; i < totalPages; i++) {
    currentId++;
    pageObjIds.push(currentId);
    currentId++;
    contentObjIds.push(currentId);
  }

  const allObjects = [];
  allObjects[1] = '<< /Type /Catalog /Pages 2 0 R >>';
  allObjects[2] = `<< /Type /Pages /Kids [${pageObjIds.map(id => id + ' 0 R').join(' ')}] /Count ${totalPages} /MediaBox [0 0 595.28 841.89] >>`;
  allObjects[3] = '<< /Type /Font /Subtype /Type1 /BaseFont /Courier /Encoding /WinAnsiEncoding >>';
  allObjects[4] = '<< /Type /Font /Subtype /Type1 /BaseFont /Courier-Bold /Encoding /WinAnsiEncoding >>';

  for (let i = 0; i < totalPages; i++) {
    const pId = pageObjIds[i];
    const cId = contentObjIds[i];
    allObjects[pId] = `<< /Type /Page /Parent 2 0 R /Resources << /Font << /F1 3 0 R /F2 4 0 R >> >> /Contents ${cId} 0 R >>`;

    const streamOps = [];
    const lines = pdfPages[i] || [];
    for (const item of lines) {
      const font = item.font || 'F1';
      const size = item.size || 12;
      const x = item.x || LEFT_MARGIN;
      const y = item.y || 750;
      const safe = escapePdfText(item.text);
      streamOps.push(`BT /${font} ${size} Tf ${x.toFixed(2)} ${y.toFixed(2)} Td (${safe}) Tj ET`);
    }
    const stream = streamOps.join('\n');
    const encoder = new TextEncoder();
    const streamBytes = encoder.encode(stream);
    allObjects[cId] = `<< /Length ${streamBytes.length} >>\nstream\n${stream}\nendstream`;
  }

  const encoder = new TextEncoder();
  const header = '%PDF-1.4\n%\xE2\xE3\xCF\xD3\n';
  const headerBytes = encoder.encode(header);
  let totalBytes = headerBytes.length;

  const offsets = [];
  const objectBuffers = [];

  for (let i = 1; i <= currentId; i++) {
    offsets[i] = totalBytes;
    const objStr = `${i} 0 obj\n${allObjects[i]}\nendobj\n`;
    const objBytes = encoder.encode(objStr);
    objectBuffers.push(objBytes);
    totalBytes += objBytes.length;
  }

  const xrefOffset = totalBytes;
  let xrefStr = `xref\n0 ${currentId + 1}\n0000000000 65535 f \n`;
  for (let i = 1; i <= currentId; i++) {
    xrefStr += `${String(offsets[i]).padStart(10, '0')} 00000 n \n`;
  }

  xrefStr += `trailer\n<< /Size ${currentId + 1} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF`;
  const xrefBytes = encoder.encode(xrefStr);

  return new Blob([headerBytes, ...objectBuffers, xrefBytes], { type: 'application/pdf' });
}

  // 3. Export Modal
  const exportModal = document.getElementById('exportModal');
  const exportBtn = document.getElementById('exportModalBtn');
  const menuExportBtn = document.getElementById('menu-btn-export');
  const closeExportModal = document.getElementById('closeExportModal');
  const cancelExportBtn = document.getElementById('cancelExportBtn');
  const startExportBtn = document.getElementById('startExportBtn');
  const exportProgressArea = document.getElementById('exportProgressArea');
  const exportProgressBar = document.getElementById('exportProgressBar');
  const exportStatusText = document.getElementById('exportStatusText');

  function toggleExport(open) {
    if (!exportModal) return;
    if (open && currentUserRole !== 'Owner') {
      showToast('Export is restricted for collaborators. Please ask the screenplay Owner to export.', 'error');
      return;
    }
    if (open && isE2EEEnabledForScript && currentUserRole !== 'Owner') {
      showToast('Export is restricted for collaborators. Please ask the screenplay Owner to export.', 'error');
      return;
    }
    if (open) {
      exportModal.classList.remove('hidden');
      exportModal.classList.add('flex');
      pushEditorSubView({
        id: 'exportModal',
        name: 'Export',
        close: () => toggleExport(false)
      });
    } else {
      exportModal.classList.add('hidden');
      exportModal.classList.remove('flex');
      exportProgressArea?.classList.add('hidden');
      const idx = editorNavStack.findIndex(x => x.id === 'exportModal');
      if (idx !== -1) editorNavStack.splice(idx, 1);
    }
  }

  if (exportBtn) exportBtn.onclick = () => toggleExport(true);
  if (menuExportBtn) {
    menuExportBtn.onclick = () => {
      closeEditorSubViewByName('moreMenu');
      toggleExport(true);
    };
  }
  if (closeExportModal) closeExportModal.onclick = () => closeEditorSubViewByName('exportModal');
  if (cancelExportBtn) cancelExportBtn.onclick = () => closeEditorSubViewByName('exportModal');
  if (exportModal) {
    exportModal.onclick = (e) => {
      if (e.target === exportModal) closeEditorSubViewByName('exportModal');
    };
  }

  const exportRangeSelect = document.getElementById('exportPageRangeSelect');
  const customRangeInput = document.getElementById('exportCustomRangeInput');
  if (exportRangeSelect && customRangeInput) {
    exportRangeSelect.onchange = () => {
      customRangeInput.classList.toggle('hidden', exportRangeSelect.value !== 'custom');
      if (exportRangeSelect.value === 'custom') customRangeInput.focus();
    };
  }

  if (startExportBtn) {
    startExportBtn.onclick = () => {
      const format = document.getElementById('exportFormatSelect')?.value || 'pdf';
      const rangeType = document.getElementById('exportPageRangeSelect')?.value || 'all';
      const customRangeStr = document.getElementById('exportCustomRangeInput')?.value || '';
      const optIncludePageNum = document.getElementById('optPageNumbers')?.checked !== false;
      const optPreserveBreaks = document.getElementById('optPreservePageBreaks')?.checked !== false;
      const optStandardMargins = document.getElementById('optStandardMargins')?.checked !== false;
      const optSceneNum = document.getElementById('optSceneNumbers')?.checked !== false;
      const optEmptyPageFirst = document.getElementById('optEmptyPageFirst')?.checked === true;
      const optEmptyPageLast = document.getElementById('optEmptyPageLast')?.checked === true;

      let pageSheets = Array.from(document.querySelectorAll('#screenplay-pages-container .screenplay-page-sheet:not(.screenplay-title-page-sheet)'));
      if (pageSheets.length === 0) {
        pageSheets = Array.from(document.querySelectorAll('.screenplay-page-sheet:not(.screenplay-title-page-sheet)'));
      }
      if (pageSheets.length === 0) {
        if (currentScreenplay) {
    lastSyncedBaseScreenplay = JSON.parse(JSON.stringify({ scenes: currentScreenplay.scenes || [], title: currentScreenplay.title || '' }));
  }
  renderScreenplayPages();
        pageSheets = Array.from(document.querySelectorAll('#screenplay-pages-container .screenplay-page-sheet:not(.screenplay-title-page-sheet)'));
      }
      const totalPages = pageSheets.length || 1;

      let targetPageNumbers = new Set();
      if (rangeType === 'all') {
        for (let p = 1; p <= totalPages; p++) targetPageNumbers.add(p);
      } else if (rangeType === 'current') {
        let curP = 1;
        if (activeBlockId) {
          const bEl = document.getElementById(activeBlockId);
          const sheet = bEl ? bEl.closest('.screenplay-page-sheet') : null;
          if (sheet) curP = parseInt(sheet.getAttribute('data-page-num'), 10) || 1;
        }
        targetPageNumbers.add(curP);
      } else if (rangeType === 'custom') {
        const parts = customRangeStr.split(',');
        parts.forEach(part => {
          part = part.trim();
          if (part.includes('-')) {
            const [start, end] = part.split('-').map(n => parseInt(n.trim(), 10));
            if (!isNaN(start) && !isNaN(end)) {
              for (let i = Math.max(1, start); i <= Math.min(totalPages, end); i++) targetPageNumbers.add(i);
            }
          } else {
            const num = parseInt(part, 10);
            if (!isNaN(num) && num >= 1 && num <= totalPages) targetPageNumbers.add(num);
          }
        });
        if (targetPageNumbers.size === 0) {
          for (let p = 1; p <= totalPages; p++) targetPageNumbers.add(p);
        }
      }

      exportProgressArea.classList.remove('hidden');
      exportProgressBar.style.width = '35%';
      exportStatusText.textContent = optStandardMargins 
        ? 'Applying standard A4 margins (1.5" left, 1.0" right) & Courier Prime...' 
        : 'Formatting Courier Prime typography and page layout...';

      setTimeout(() => {
        exportProgressBar.style.width = '80%';
        exportStatusText.textContent = `Compiling standard ${format.toUpperCase()} for pages [${Array.from(targetPageNumbers).join(', ')}]...`;
      }, 500);

      setTimeout(() => {
        exportProgressBar.style.width = '100%';
        exportStatusText.textContent = `Completed! Starting download...`;

        let exportBody = '';
        if (optEmptyPageFirst) {
          exportBody += `\f\n`;
        }

        if (document.getElementById('optTitlePage')?.checked && currentScreenplay.titlePage && (targetPageNumbers.has(1) || rangeType === 'all')) {
          const tp = currentScreenplay.titlePage;
          exportBody += `${tp.title || currentScreenplay.title}\n\n`;
          exportBody += `${tp.by || 'Written by'}\n\n`;
          exportBody += `${tp.author || 'Author'}\n\n`;
          if (tp.phone) exportBody += `${tp.phone}\n`;
          if (tp.email) exportBody += `${tp.email}\n`;
          if (tp.address) exportBody += `${tp.address}\n`;
          if (!tp.phone && !tp.email && !tp.address && tp.contact) {
            exportBody += `${tp.contact}\n`;
          }
          exportBody += `\n\n================================================================================\n\f\n`;
        }

        // Export blocks grouped by page
        pageSheets.forEach((sheet, sheetIdx) => {
          const pageNum = parseInt(sheet.getAttribute('data-page-num'), 10) || (sheetIdx + 1);
          if (!targetPageNumbers.has(pageNum)) return;

          let sheetBody = '';
          if (optIncludePageNum) {
            sheetBody += `\n\t\t\t\t\t\t\t\t\t\t\t${pageNum}.\n\n`;
          }

          let hasContent = false;
          const blocksInSheet = sheet.querySelectorAll('.screenplay-block');
          blocksInSheet.forEach(bEl => {
            const bType = bEl.getAttribute('data-block-type');
            if (bType === 'pagebreak') {
              if (optPreserveBreaks) sheetBody += `\n[=== PAGE BREAK ===]\n\n`;
              return;
            }

            let content = '';
            if (bType === 'scene') {
              const editable = getBlockEditable(bEl);
              content = editable ? editable.innerText.trim() : bEl.innerText.trim();
              const sNum = optSceneNum ? (bEl.getAttribute('data-scene-number')?.trim() || '') : '';
              if (content) {
                sheetBody += `\n\n${sNum ? sNum + '. ' : ''}${content}\n\n`;
                hasContent = true;
              }
            } else if (bType === 'character') {
              content = bEl.innerText.trim();
              if (content) {
                sheetBody += `\n\t\t\t${content}\n`;
                hasContent = true;
              }
            } else if (bType === 'parenthetical') {
              content = bEl.innerText.trim();
              if (content) {
                sheetBody += `\t\t${content.startsWith('(') ? content : '(' + content + ')'}\n`;
                hasContent = true;
              }
            } else if (bType === 'dialogue') {
              content = bEl.innerText.trim();
              if (content) {
                sheetBody += `\t${content}\n`;
                hasContent = true;
              }
            } else if (bType === 'transition') {
              content = bEl.innerText.trim();
              if (content) {
                sheetBody += `\n\t\t\t\t\t\t${content}\n\n`;
                hasContent = true;
              }
            } else {
              content = bEl.innerText.trim();
              if (content) {
                sheetBody += `${content}\n\n`;
                hasContent = true;
              }
            }
          });

          if (hasContent) {
            exportBody += sheetBody + `\n\f\n`;
          }
        });

        if (!optEmptyPageLast) {
          exportBody = exportBody.replace(/[\s\f]+$/, '');
        } else {
          if (!exportBody.endsWith('\f\n') && !exportBody.endsWith('\f')) {
            exportBody += `\n\f\n`;
          }
        }

        let blob;
        if (format === 'pdf') {
          blob = generateScreenplayPdfBlob(currentScreenplay, targetPageNumbers, {
            includeTitlePage: document.getElementById('optTitlePage')?.checked !== false,
            includePageNumbers: optIncludePageNum,
            sceneNumbers: optSceneNum,
            preservePageBreaks: optPreserveBreaks,
            emptyPageFirst: optEmptyPageFirst,
            emptyPageLast: optEmptyPageLast,
            pageSheets: pageSheets,
            rangeType: rangeType
          });
        } else {
          blob = new Blob([exportBody], { type: 'text/plain' });
        }
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        const pageRangeSuffix = rangeType === 'all' ? 'All_Pages' : `Pages_${Array.from(targetPageNumbers).join('-')}`;
        a.download = `${currentScreenplay.title.replace(/[^a-zA-Z0-9]/g, '_')}_${currentScreenplay.draft || 'Draft'}_${pageRangeSuffix}.${format}`;
        document.body.appendChild(a);
        a.click();
        a.remove();

        showToast(`Exported "${a.download}" successfully`);
        setTimeout(() => closeEditorSubViewByName('exportModal'), 800);
      }, 1000);
    };
  }

  // 4. Versions Modal (Hierarchical Stack: Versions -> Compare or New Version)
  const versionsModal = document.getElementById('versionsModal');
  const versionsBtn = document.getElementById('versionsModalBtn');
  const menuVersionsBtn = document.getElementById('menu-btn-versions');
  const closeVersionsModal = document.getElementById('closeVersionsModal');
  const versionsContainer = document.getElementById('versionsListContainer');

  function toggleVersions(open) {
    if (!versionsModal) return;
    if (open) {
      versionsModal.classList.remove('hidden');
      versionsModal.classList.add('flex');
      loadVersions();
      pushEditorSubView({
        id: 'versionsModal',
        name: 'Versions',
        close: () => {
          versionsModal.classList.add('hidden');
          versionsModal.classList.remove('flex');
        },
        restore: () => {
          versionsModal.classList.remove('hidden');
          versionsModal.classList.add('flex');
          loadVersions();
        }
      });
    } else {
      versionsModal.classList.add('hidden');
      versionsModal.classList.remove('flex');
      const idx = editorNavStack.findIndex(x => x.id === 'versionsModal');
      if (idx !== -1) editorNavStack.splice(idx, 1);
    }
  }

  async function loadVersions() {
    const list = await api.getVersions(scriptId);
    if (!versionsContainer) return;
    versionsContainer.innerHTML = list.map(v => `
      <div class="p-3 rounded-xl border ${v.isCurrent ? 'border-2 border-blue-600 bg-blue-50/30' : 'border-slate-200 bg-white hover:bg-slate-50'} transition-colors flex flex-col gap-1.5">
        <div class="flex items-center justify-between">
          <div class="flex items-center gap-2">
            <span class="font-heading font-bold text-sm text-slate-900">${v.name}</span>
            <span class="px-2 py-0.5 rounded-full ${v.isCurrent ? 'bg-blue-600 text-white font-semibold' : 'bg-slate-100 text-slate-600 font-medium'} text-[10px]">${v.tag}</span>
          </div>
          <span class="text-[11px] text-slate-400 font-caption">${v.timestamp}</span>
        </div>
        <p class="text-xs text-slate-600">${v.notes || 'Point-in-time snapshot.'}</p>
        <div class="flex items-center justify-between text-[11px] text-slate-500 pt-1 border-t border-slate-100">
          <span>Edited by ${v.author}</span>
          <div class="flex items-center gap-2">
            <span class="font-medium text-slate-700">${v.stats}</span>
            ${!v.isCurrent ? `<button class="restore-version-btn text-blue-600 font-semibold hover:underline" data-vname="${v.name}">Restore</button>` : ''}
          </div>
        </div>
      </div>
    `).join('');

    document.querySelectorAll('.restore-version-btn').forEach(btn => {
      btn.onclick = () => {
        const vname = btn.getAttribute('data-vname');
        showToast(`Restored version "${vname}"`);
        document.getElementById('currentVersionTag').textContent = vname;
        closeEditorSubViewByName('versionsModal');
      };
    });
  }

  if (versionsBtn) versionsBtn.onclick = () => toggleVersions(true);
  if (menuVersionsBtn) {
    menuVersionsBtn.onclick = () => {
      closeEditorSubViewByName('moreMenu');
      toggleVersions(true);
    };
  }
  if (closeVersionsModal) closeVersionsModal.onclick = () => closeEditorSubViewByName('versionsModal');
  if (versionsModal) {
    versionsModal.onclick = (e) => {
      if (e.target === versionsModal) closeEditorSubViewByName('versionsModal');
    };
  }

  // 5. New Version Snapshot Modal (Child of Versions Modal)
  const newVModal = document.getElementById('newVersionModal');
  const openNewVPrompt = document.getElementById('openNewVersionPrompt');
  const closeNewVModal = document.getElementById('closeNewVersionModal');
  const cancelNewVBtn = document.getElementById('cancelNewVersionBtn');
  const saveNewVBtn = document.getElementById('saveNewVersionBtn');

  function openNewVersionSnapshot() {
    versionsModal.classList.add('hidden');
    newVModal.classList.remove('hidden');
    newVModal.classList.add('flex');
    pushEditorSubView({
      id: 'newVersionModal',
      name: 'New Version',
      close: () => {
        newVModal.classList.add('hidden');
        newVModal.classList.remove('flex');
      }
    });
  }

  if (openNewVPrompt) openNewVPrompt.onclick = openNewVersionSnapshot;
  if (closeNewVModal) closeNewVModal.onclick = () => closeEditorSubViewByName('newVersionModal');
  if (cancelNewVBtn) cancelNewVBtn.onclick = () => closeEditorSubViewByName('newVersionModal');

  if (saveNewVBtn) {
    saveNewVBtn.onclick = async () => {
      const name = document.getElementById('newVersionNameInput')?.value.trim();
      const notes = document.getElementById('newVersionNotesInput')?.value.trim();
      if (!name) return;
      await api.createVersion(scriptId, { name, notes });
      showToast(`Created version snapshot "${name}"`);
      document.getElementById('currentVersionTag').textContent = name;
      closeEditorSubViewByName('newVersionModal');
    };
  }

  // 6. Compare Modal (Child of Versions Modal)
  const compareModal = document.getElementById('compareModal');
  const openCompareBtn = document.getElementById('openCompareBtn');
  const menuCompareBtn = document.getElementById('menu-btn-compare');
  const closeCompareModal = document.getElementById('closeCompareModal');
  const closeCompareBtn2 = document.getElementById('closeCompareBtn2');

  function openCompareView() {
    versionsModal.classList.add('hidden');
    compareModal.classList.remove('hidden');
    compareModal.classList.add('flex');
    pushEditorSubView({
      id: 'compareModal',
      name: 'Compare Versions',
      close: () => {
        compareModal.classList.add('hidden');
        compareModal.classList.remove('flex');
      }
    });
  }

  if (openCompareBtn) openCompareBtn.onclick = openCompareView;
  if (menuCompareBtn) {
    menuCompareBtn.onclick = () => {
      closeEditorSubViewByName('moreMenu');
      openCompareView();
    };
  }
  if (closeCompareModal) closeCompareModal.onclick = () => closeEditorSubViewByName('compareModal');
  if (closeCompareBtn2) closeCompareBtn2.onclick = () => closeEditorSubViewByName('compareModal');
  if (compareModal) {
    compareModal.onclick = (e) => {
      if (e.target === compareModal) closeEditorSubViewByName('compareModal');
    };
  }
}

let telemetryDebounceTimer = null;
function scheduleTelemetryUpdate() {
  clearTimeout(telemetryDebounceTimer);
  telemetryDebounceTimer = setTimeout(() => {
    updateTelemetry();
  }, 300);
}

export function updateTelemetryOnScroll() {
  const pageSheets = Array.from(document.querySelectorAll('#screenplay-pages-container .screenplay-page-sheet:not(.screenplay-title-page-sheet)'));
  if (pageSheets.length === 0) return;
  const pageEl = document.getElementById('telemetry-page-count');
  if (!pageEl) return;

  const scrollEl = document.getElementById('editor-main-scroll');
  const scrollMid = scrollEl ? scrollEl.scrollTop + scrollEl.clientHeight / 3 : window.innerHeight / 3;

  let activePage = 1;
  for (const sheet of pageSheets) {
    const rect = sheet.getBoundingClientRect();
    if (rect.top <= scrollMid) {
      activePage = parseInt(sheet.getAttribute('data-page-num'), 10) || 1;
    }
  }
  pageEl.textContent = `Page ${activePage} of ${pageSheets.length}`;
}

function updateTelemetry() {
  if (!currentScreenplay) return;
  let words = 0;
  currentScreenplay.scenes.forEach(s => {
    s.blocks.forEach(b => {
      if (b.content) {
        words += b.content.trim().split(/\s+/).filter(Boolean).length;
      }
    });
  });

  const pageSheets = document.querySelectorAll('#screenplay-pages-container .screenplay-page-sheet:not(.screenplay-title-page-sheet)');
  const pageCount = pageSheets.length || 1;
  const pageEl = document.getElementById('telemetry-page-count');
  const wordEl = document.getElementById('telemetry-word-count');

  let curPageNum = 1;
  if (activeBlockId) {
    const activeEl = document.getElementById(activeBlockId);
    const sheet = activeEl ? activeEl.closest('.screenplay-page-sheet') : null;
    if (sheet) {
      curPageNum = parseInt(sheet.getAttribute('data-page-num'), 10) || 1;
    }
  }

  if (pageEl) pageEl.textContent = `Page ${curPageNum} of ${pageCount}`;
  if (wordEl) wordEl.textContent = `${words.toLocaleString()} words`;
}
