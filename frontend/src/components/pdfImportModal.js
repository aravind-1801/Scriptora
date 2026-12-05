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

const BLOCK_TYPE_OPTIONS = [
  { value: 'scene', label: 'Scene Heading' },
  { value: 'action', label: 'Action' },
  { value: 'character', label: 'Character Cue' },
  { value: 'parenthetical', label: 'Parenthetical' },
  { value: 'dialogue', label: 'Dialogue' },
  { value: 'transition', label: 'Transition' },
  { value: 'shot', label: 'Shot Heading' },
  { value: 'note', label: 'Note' },
  { value: 'act', label: 'Act Heading' },
  { value: 'lyrics', label: 'Lyrics' }
];

export function renderPdfImportModalHtml() {
  return `
    <!-- Import Screenplay PDF Modal -->
    <div id="import-pdf-modal" class="scriptora-modal-overlay fixed inset-0 z-50 bg-black/50 backdrop-blur-sm hidden flex">
      <div class="scriptora-modal-card w-full sm:max-w-2xl bg-white rounded-2xl p-5 shadow-xl flex flex-col gap-3.5 max-h-[90vh]">
        <div class="flex items-center justify-between border-b border-slate-100 pb-3 shrink-0">
          <div class="flex items-center gap-2.5 min-w-0">
            <div class="w-9 h-9 rounded-xl bg-indigo-50 text-indigo-600 flex items-center justify-center shrink-0 border border-indigo-100">
              <span class="material-symbols-outlined text-[20px]">upload_file</span>
            </div>
            <div class="min-w-0">
              <h3 class="font-bold text-base text-slate-900 truncate">Import Screenplay PDF</h3>
              <p class="text-[11px] text-slate-500 truncate">Converts PDF structure into an editable SCRIPTORA screenplay project</p>
            </div>
          </div>
          <button type="button" id="close-import-pdf-modal" class="w-8 h-8 rounded-full flex items-center justify-center text-slate-400 hover:bg-slate-100 cursor-pointer shrink-0">
            <span class="material-symbols-outlined text-[18px]">close</span>
          </button>
        </div>

        <!-- Step 1: Select & Parse PDF -->
        <div id="import-pdf-step-upload" class="flex flex-col gap-3 overflow-y-auto pr-0.5">
          <input type="file" id="import-pdf-file-input" accept="application/pdf,.pdf" class="hidden" />

          <label for="import-pdf-file-input" id="import-pdf-dropzone" class="w-full border-2 border-dashed border-slate-200 hover:border-indigo-400 hover:bg-indigo-50/30 rounded-2xl p-6 flex flex-col items-center justify-center text-center cursor-pointer transition-all">
            <div class="w-11 h-11 rounded-xl bg-indigo-50 text-indigo-600 flex items-center justify-center mb-2.5">
              <span class="material-symbols-outlined text-[24px]">picture_as_pdf</span>
            </div>
            <p id="import-pdf-selected-name" class="text-xs sm:text-sm font-semibold text-slate-900">Choose a Screenplay PDF</p>
            <p id="import-pdf-selected-meta" class="text-[11px] text-slate-500 mt-1">Supports standard text PDFs, title pages, embedded images &amp; scanned PDFs (OCR). Max 25 MB / 250 pages.</p>
          </label>

          <div class="grid grid-cols-1 sm:grid-cols-2 gap-2.5 bg-slate-50 rounded-xl p-3 border border-slate-100">
            <label class="flex items-start gap-2 text-xs text-slate-700 cursor-pointer">
              <input type="checkbox" id="opt-import-title-page" checked class="mt-0.5 accent-indigo-600 rounded" />
              <span><strong class="block font-semibold text-slate-800">Detect Title Page</strong><span class="text-[11px] text-slate-500">Parse cover page separately from Scene 1</span></span>
            </label>
            <label class="flex items-start gap-2 text-xs text-slate-700 cursor-pointer">
              <input type="checkbox" id="opt-import-ocr" checked class="mt-0.5 accent-indigo-600 rounded" />
              <span><strong class="block font-semibold text-slate-800">OCR Fallback (Scanned PDF)</strong><span class="text-[11px] text-slate-500">Extract text from image-only PDF pages</span></span>
            </label>
          </div>

          <div id="import-pdf-progress" class="hidden bg-indigo-50/70 border border-indigo-100 rounded-xl p-3 flex flex-col gap-1.5">
            <div class="flex items-center justify-between text-xs font-semibold text-indigo-800">
              <span id="import-pdf-progress-label">Analyzing screenplay PDF...</span>
              <span class="material-symbols-outlined text-[16px] animate-spin">progress_activity</span>
            </div>
            <div class="w-full h-1.5 rounded-full bg-indigo-100 overflow-hidden">
              <div id="import-pdf-progress-bar" class="h-full bg-indigo-600 transition-all duration-300 w-1/3"></div>
            </div>
          </div>

          <div id="import-pdf-error" class="hidden rounded-xl bg-rose-50 border border-rose-200 px-3 py-2.5 text-xs text-rose-700 font-medium"></div>

          <div class="flex items-center gap-2 pt-1">
            <button type="button" id="cancel-import-pdf-step1" class="flex-1 h-10 rounded-xl bg-slate-100 text-slate-700 text-xs font-semibold hover:bg-slate-200 cursor-pointer">Cancel</button>
            <button type="button" id="btn-parse-pdf-import" disabled class="flex-1 h-10 rounded-xl bg-indigo-600 disabled:bg-slate-300 text-white text-xs font-semibold hover:bg-indigo-700 shadow-xs cursor-pointer disabled:cursor-not-allowed">
              Analyze &amp; Preview Script
            </button>
          </div>
        </div>

        <!-- Step 2: Structured Editable Preview & Confirmation -->
        <div id="import-pdf-step-preview" class="hidden flex flex-col gap-3 overflow-y-auto pr-0.5 flex-1">
          <!-- Stats Summary Bar -->
          <div id="import-pdf-stats-bar" class="grid grid-cols-3 sm:grid-cols-6 gap-1.5 bg-slate-50 border border-slate-200/80 rounded-xl p-2.5 text-center"></div>

          <div id="import-pdf-notices" class="hidden flex flex-col gap-1.5"></div>

          <!-- Project Metadata -->
          <div class="grid grid-cols-1 sm:grid-cols-3 gap-2">
            <div class="flex flex-col gap-1 sm:col-span-1">
              <label class="text-[11px] font-semibold text-slate-600">Project Title</label>
              <input type="text" id="imp-meta-title" class="w-full px-2.5 py-1.5 text-xs border border-slate-200 rounded-lg text-slate-900 focus:outline-none focus:border-indigo-600" />
            </div>
            <div class="flex flex-col gap-1">
              <label class="text-[11px] font-semibold text-slate-600">Format</label>
              <select id="imp-meta-format" class="w-full px-2 py-1.5 text-xs border border-slate-200 rounded-lg bg-white text-slate-900">
                <option value="Feature">Feature Film</option>
                <option value="Short">Short Film</option>
                <option value="Pilot">Television Pilot</option>
              </select>
            </div>
            <div class="flex flex-col gap-1">
              <label class="text-[11px] font-semibold text-slate-600">Genre</label>
              <select id="imp-meta-genre" class="w-full px-2 py-1.5 text-xs border border-slate-200 rounded-lg bg-white text-slate-900">
                <option value="Drama">Drama</option>
                <option value="Thriller">Thriller</option>
                <option value="Sci-Fi">Sci-Fi</option>
                <option value="Comedy">Comedy</option>
                <option value="Action">Action</option>
              </select>
            </div>
          </div>

          <!-- Editable Title Page Preview -->
          <details id="import-pdf-tp-details" class="rounded-xl border border-slate-200 bg-white overflow-hidden">
            <summary class="px-3 py-2 bg-slate-50 text-xs font-semibold text-slate-700 cursor-pointer flex items-center justify-between select-none">
              <span class="flex items-center gap-1.5">
                <span class="material-symbols-outlined text-[16px] text-indigo-600">article</span>
                <span id="imp-tp-summary-label">Title Page Fields</span>
              </span>
              <span class="text-[11px] text-slate-400">Edit before import</span>
            </summary>
            <div class="p-3 grid grid-cols-1 sm:grid-cols-2 gap-2 border-t border-slate-100">
              <input type="text" id="imp-tp-title" placeholder="Screenplay Title" class="px-2.5 py-1.5 text-xs border border-slate-200 rounded-lg" />
              <input type="text" id="imp-tp-by" placeholder="Written by" class="px-2.5 py-1.5 text-xs border border-slate-200 rounded-lg" />
              <input type="text" id="imp-tp-author" placeholder="Author Name(s)" class="px-2.5 py-1.5 text-xs border border-slate-200 rounded-lg" />
              <input type="text" id="imp-tp-draft" placeholder="Draft 1.0" class="px-2.5 py-1.5 text-xs border border-slate-200 rounded-lg" />
              <input type="text" id="imp-tp-email" placeholder="Email" class="px-2.5 py-1.5 text-xs border border-slate-200 rounded-lg" />
              <input type="text" id="imp-tp-phone" placeholder="Phone" class="px-2.5 py-1.5 text-xs border border-slate-200 rounded-lg" />
              <input type="text" id="imp-tp-address" placeholder="Address / Copyright / Representation" class="px-2.5 py-1.5 text-xs border border-slate-200 rounded-lg sm:col-span-2" />
            </div>
          </details>

          <!-- Structured Screenplay Block Review & Quick Correction -->
          <div class="flex flex-col gap-1.5">
            <div class="flex items-center justify-between">
              <span class="text-xs font-semibold text-slate-700">Structured Blocks Preview</span>
              <span id="imp-blocks-showing-label" class="text-[11px] text-slate-400"></span>
            </div>
            <div id="import-pdf-blocks-preview" class="max-h-64 overflow-y-auto border border-slate-200 rounded-xl divide-y divide-slate-100 bg-slate-50/40"></div>
          </div>

          <div class="flex items-center gap-2 pt-2 border-t border-slate-100 shrink-0">
            <button type="button" id="btn-back-pdf-import" class="px-3.5 h-10 rounded-xl bg-slate-100 text-slate-700 text-xs font-semibold hover:bg-slate-200 cursor-pointer">Back</button>
            <button type="button" id="cancel-import-pdf-step2" class="px-3.5 h-10 rounded-xl border border-slate-200 bg-white text-slate-700 text-xs font-semibold hover:bg-slate-50 cursor-pointer">Cancel</button>
            <button type="button" id="btn-confirm-pdf-import" class="flex-1 h-10 rounded-xl bg-blue-600 text-white text-xs font-semibold hover:bg-blue-700 shadow-xs cursor-pointer flex items-center justify-center gap-1.5">
              <span class="material-symbols-outlined text-[16px]">check_circle</span>
              <span>Create Screenplay</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  `;
}

export function attachPdfImportModalEvents(navigate) {
  const existingModals = Array.from(document.querySelectorAll('#import-pdf-modal'));
  if (existingModals.length > 1) {
    existingModals.slice(0, -1).forEach(el => {
      try { el.remove(); } catch (_) {}
    });
  }
  const modal = document.getElementById('import-pdf-modal');
  const openBtn = document.getElementById('btn-import-pdf-card');
  const closeBtn = document.getElementById('close-import-pdf-modal');
  const cancel1Btn = document.getElementById('cancel-import-pdf-step1');
  const cancel2Btn = document.getElementById('cancel-import-pdf-step2');
  const backBtn = document.getElementById('btn-back-pdf-import');
  const fileInput = document.getElementById('import-pdf-file-input');
  const dropzone = document.getElementById('import-pdf-dropzone');
  const parseBtn = document.getElementById('btn-parse-pdf-import');
  const confirmBtn = document.getElementById('btn-confirm-pdf-import');
  const stepUpload = document.getElementById('import-pdf-step-upload');
  const stepPreview = document.getElementById('import-pdf-step-preview');
  const errorBox = document.getElementById('import-pdf-error');
  const progressBox = document.getElementById('import-pdf-progress');
  const progressLabel = document.getElementById('import-pdf-progress-label');
  const progressBar = document.getElementById('import-pdf-progress-bar');

  let selectedFile = null;
  let currentPreview = null;

  function showError(msg) {
    if (!errorBox) return;
    if (msg) {
      errorBox.textContent = msg;
      errorBox.classList.remove('hidden');
    } else {
      errorBox.textContent = '';
      errorBox.classList.add('hidden');
    }
  }

  function setStep(step) {
    if (step === 'preview') {
      stepUpload?.classList.add('hidden');
      stepPreview?.classList.remove('hidden');
    } else {
      stepPreview?.classList.add('hidden');
      stepUpload?.classList.remove('hidden');
    }
  }

  async function cleanupAndClose() {
    if (currentPreview?.previewToken) {
      await api.cancelPdfImport(currentPreview.previewToken);
    }
    currentPreview = null;
    selectedFile = null;
    if (fileInput) fileInput.value = '';
    const nameEl = document.getElementById('import-pdf-selected-name');
    const metaEl = document.getElementById('import-pdf-selected-meta');
    if (nameEl) nameEl.textContent = 'Choose a Screenplay PDF';
    if (metaEl) metaEl.textContent = 'Supports standard text PDFs, title pages, embedded images & scanned PDFs (OCR). Max 25 MB / 250 pages.';
    if (parseBtn) parseBtn.disabled = true;
    progressBox?.classList.add('hidden');
    showError('');
    setStep('upload');
    closeModal(modal);
  }

  function handleFileSelected(file) {
    showError('');
    if (!file) return;
    selectedFile = file;
    const nameEl = document.getElementById('import-pdf-selected-name');
    const metaEl = document.getElementById('import-pdf-selected-meta');
    if (nameEl) nameEl.textContent = file.name;
    if (metaEl) metaEl.textContent = `${(file.size / 1024).toFixed(1)} KB · Ready to analyze`;
    if (parseBtn) parseBtn.disabled = false;
  }

  function renderPreviewData(preview) {
    currentPreview = preview;
    const sp = preview.screenplay || {};
    const stats = preview.stats || {};
    const tp = sp.titlePage || {};

    const statsBar = document.getElementById('import-pdf-stats-bar');
    if (statsBar) {
      statsBar.innerHTML = [
        { k: 'Scenes', v: stats.scenes ?? sp.scenes?.length ?? 1 },
        { k: 'Dialogue', v: stats.dialogueBlocks ?? 0 },
        { k: 'Action', v: stats.actionBlocks ?? 0 },
        { k: 'Images', v: stats.images ?? 0 },
        { k: 'Est. Pages', v: stats.estimatedPages ?? sp.pageCount ?? 1 },
        { k: 'Review Flags', v: stats.uncertainBlocks ?? 0 }
      ].map(item => `
        <div class="bg-white rounded-lg py-1.5 px-1 border border-slate-100">
          <div class="text-xs font-bold text-slate-900">${esc(item.v)}</div>
          <div class="text-[10px] text-slate-500">${esc(item.k)}</div>
        </div>
      `).join('');
    }

    const notices = document.getElementById('import-pdf-notices');
    if (notices) {
      const msgs = [];
      if (preview.diagnostics?.ocrPages?.length) {
        msgs.push(`<div class="rounded-lg bg-blue-50 border border-blue-200 px-2.5 py-1.5 text-[11px] text-blue-800">OCR applied on scanned page(s): ${esc(preview.diagnostics.ocrPages.join(', '))}. Please verify recognized names &amp; dialogue.</div>`);
      }
      if ((preview.uncertainItems || []).length > 0) {
        msgs.push(`<div class="rounded-lg bg-amber-50 border border-amber-200 px-2.5 py-1.5 text-[11px] text-amber-800">${preview.uncertainItems.length} block(s) had ambiguous formatting or low OCR confidence and are highlighted in amber below for optional adjustment.</div>`);
      }
      if (preview.diagnostics?.ocrErrors?.length) {
        msgs.push(`<div class="rounded-lg bg-rose-50 border border-rose-200 px-2.5 py-1.5 text-[11px] text-rose-700">OCR notice: ${esc(preview.diagnostics.ocrErrors[0].reason)}</div>`);
      }
      notices.innerHTML = msgs.join('');
      notices.classList.toggle('hidden', msgs.length === 0);
    }

    const setVal = (id, val) => {
      const el = document.getElementById(id);
      if (el) el.value = val ?? '';
    };
    setVal('imp-meta-title', sp.title || tp.title || 'Imported Screenplay');
    setVal('imp-tp-title', tp.title || sp.title || '');
    setVal('imp-tp-by', tp.by || 'Written by');
    setVal('imp-tp-author', tp.author || '');
    setVal('imp-tp-draft', sp.draft || 'Draft 1.0');
    setVal('imp-tp-email', tp.email || '');
    setVal('imp-tp-phone', tp.phone || '');
    setVal('imp-tp-address', tp.address || '');

    const tpSummary = document.getElementById('imp-tp-summary-label');
    if (tpSummary) {
      tpSummary.textContent = preview.titleDetection?.isTitlePageDetected
        ? 'Title Page Detected (Page 1)'
        : 'Title Page Metadata (No Cover Page Detected)';
    }

    const listEl = document.getElementById('import-pdf-blocks-preview');
    const showingLabel = document.getElementById('imp-blocks-showing-label');
    if (listEl) {
      const flatRefs = [];
      (sp.scenes || []).forEach((sc, sIdx) => {
        (sc.blocks || []).forEach((b, bIdx) => {
          flatRefs.push({ sIdx, bIdx, block: b });
        });
      });
      const maxShown = 120;
      const sliced = flatRefs.slice(0, maxShown);
      if (showingLabel) {
        showingLabel.textContent = flatRefs.length > maxShown
          ? `Showing first ${maxShown} of ${flatRefs.length} blocks (all ${flatRefs.length} will import)`
          : `${flatRefs.length} blocks ready to import`;
      }

      listEl.innerHTML = sliced.map(({ sIdx, bIdx, block }) => {
        const isImage = block.type === 'image';
        const isDual = block.type === 'dual';
        const isFlagged = Boolean(block.uncertain);
        const typeSelect = (!isImage && !isDual) ? `
          <select class="imp-block-type-select text-[10px] font-semibold px-1.5 py-0.5 rounded border border-slate-200 bg-white text-slate-700" data-s="${sIdx}" data-b="${bIdx}">
            ${BLOCK_TYPE_OPTIONS.map(o => `<option value="${o.value}" ${block.type === o.value ? 'selected' : ''}>${o.label}</option>`).join('')}
          </select>
        ` : `<span class="text-[10px] font-semibold px-1.5 py-0.5 rounded bg-indigo-100 text-indigo-700 uppercase">${esc(block.type)}</span>`;

        const bodyControl = isImage
          ? `<div class="flex items-center gap-2 mt-1"><img src="${esc(block.url)}" alt="Figure" class="w-16 h-12 object-cover rounded border border-slate-200" /><span class="text-[11px] text-slate-600">${esc(block.caption || 'Embedded Figure')}</span></div>`
          : isDual
            ? `<div class="grid grid-cols-2 gap-2 mt-1 text-[11px] font-mono"><div class="bg-white p-1.5 rounded border border-slate-200"><b>${esc(block.char1)}</b><div>${esc(block.dia1)}</div></div><div class="bg-white p-1.5 rounded border border-slate-200"><b>${esc(block.char2)}</b><div>${esc(block.dia2)}</div></div></div>`
            : `<textarea class="imp-block-content-edit w-full mt-1 px-2 py-1 text-xs font-mono border border-slate-200 rounded bg-white text-slate-800 resize-y" rows="${Math.min(4, Math.max(1, Math.ceil((block.content || '').length / 64)))}" data-s="${sIdx}" data-b="${bIdx}">${esc(block.content)}</textarea>`;

        return `
          <div class="p-2.5 ${isFlagged ? 'bg-amber-50/70' : ''}">
            <div class="flex items-center justify-between gap-2">
              ${typeSelect}
              ${isFlagged ? `<span class="text-[10px] text-amber-800 font-medium">${esc(block.uncertainReason || 'Review formatting')}</span>` : ''}
            </div>
            ${bodyControl}
          </div>
        `;
      }).join('');

      listEl.querySelectorAll('.imp-block-type-select').forEach(sel => {
        sel.onchange = () => {
          const s = Number(sel.getAttribute('data-s'));
          const b = Number(sel.getAttribute('data-b'));
          const blk = currentPreview?.screenplay?.scenes?.[s]?.blocks?.[b];
          if (blk) {
            blk.type = sel.value;
            if (blk.type === 'scene') {
              currentPreview.screenplay.scenes[s].slugline = blk.content;
            }
          }
        };
      });

      listEl.querySelectorAll('.imp-block-content-edit').forEach(ta => {
        ta.oninput = () => {
          const s = Number(ta.getAttribute('data-s'));
          const b = Number(ta.getAttribute('data-b'));
          const blk = currentPreview?.screenplay?.scenes?.[s]?.blocks?.[b];
          if (blk) {
            blk.content = ta.value;
            if (blk.type === 'scene') {
              currentPreview.screenplay.scenes[s].slugline = ta.value;
            }
          }
        };
      });
    }

    setStep('preview');
  }

  if (openBtn && modal) {
    openBtn.onclick = () => {
      showError('');
      setStep('upload');
      openModal(modal);
    };
  }
  if (closeBtn) closeBtn.onclick = () => cleanupAndClose();
  if (cancel1Btn) cancel1Btn.onclick = () => cleanupAndClose();
  if (cancel2Btn) cancel2Btn.onclick = () => cleanupAndClose();
  if (backBtn) {
    backBtn.onclick = async () => {
      if (currentPreview?.previewToken) {
        await api.cancelPdfImport(currentPreview.previewToken);
        currentPreview = null;
      }
      setStep('upload');
    };
  }
  if (modal) {
    modal.onclick = (e) => {
      if (e.target === modal) cleanupAndClose();
    };
  }

  if (fileInput) {
    fileInput.onchange = (e) => handleFileSelected(e.target.files?.[0]);
  }
  if (dropzone) {
    dropzone.ondragover = (e) => {
      e.preventDefault();
      dropzone.classList.add('border-indigo-500', 'bg-indigo-50/40');
    };
    dropzone.ondragleave = () => {
      dropzone.classList.remove('border-indigo-500', 'bg-indigo-50/40');
    };
    dropzone.ondrop = (e) => {
      e.preventDefault();
      dropzone.classList.remove('border-indigo-500', 'bg-indigo-50/40');
      const file = e.dataTransfer?.files?.[0];
      if (file) handleFileSelected(file);
    };
  }

  if (parseBtn) {
    parseBtn.onclick = async () => {
      if (!selectedFile) return;
      showError('');
      parseBtn.disabled = true;
      progressBox?.classList.remove('hidden');
      if (progressLabel) progressLabel.textContent = 'Validating & extracting screenplay PDF...';
      if (progressBar) progressBar.style.width = '35%';

      try {
        const includeTitlePage = document.getElementById('opt-import-title-page')?.checked !== false;
        const enableOcr = document.getElementById('opt-import-ocr')?.checked !== false;
        const preview = await api.parsePdfForImport(selectedFile, {
          includeTitlePage,
          enableOcr,
          onProgress: (p) => {
            if (p?.stage === 'extracting' && p.totalPages > 0) {
              const pct = Math.min(90, Math.round((p.page / p.totalPages) * 80) + 10);
              if (progressLabel) progressLabel.textContent = `Parsing page ${p.page} of ${p.totalPages}...`;
              if (progressBar) progressBar.style.width = `${pct}%`;
            } else if (p?.stage === 'uploading') {
              if (progressLabel) progressLabel.textContent = 'Uploading PDF & extracting screenplay layout...';
              if (progressBar) progressBar.style.width = '55%';
            }
          }
        });
        if (progressBar) progressBar.style.width = '100%';
        progressBox?.classList.add('hidden');
        renderPreviewData(preview);
      } catch (err) {
        progressBox?.classList.add('hidden');
        showError(err?.message || 'Unable to parse the selected PDF.');
      } finally {
        parseBtn.disabled = !selectedFile;
      }
    };
  }

  if (confirmBtn) {
    confirmBtn.onclick = async () => {
      if (!currentPreview) return;
      confirmBtn.disabled = true;
      const prevHtml = confirmBtn.innerHTML;
      confirmBtn.textContent = 'Creating Screenplay...';

      try {
        const title = document.getElementById('imp-meta-title')?.value?.trim() || currentPreview.screenplay?.title || 'Imported Screenplay';
        const format = document.getElementById('imp-meta-format')?.value || 'Feature';
        const genre = document.getElementById('imp-meta-genre')?.value || 'Drama';
        const draft = document.getElementById('imp-tp-draft')?.value?.trim() || 'Draft 1.0';

        // Re-sync block scene grouping cleanly if user converted any block to 'scene'
        const allEditedBlocks = (currentPreview.screenplay?.scenes || []).flatMap(sc => sc.blocks || []);
        const rebuiltScenes = [];
        let activeScene = null;
        let scNum = 0;
        for (const blk of allEditedBlocks) {
          if (blk.type === 'scene') {
            scNum += 1;
            activeScene = {
              id: `scene-${scNum}`,
              number: scNum,
              slugline: blk.content || '',
              blocks: [{ ...blk }]
            };
            rebuiltScenes.push(activeScene);
          } else {
            if (!activeScene) {
              scNum += 1;
              activeScene = {
                id: `scene-${scNum}`,
                number: scNum,
                slugline: '',
                blocks: []
              };
              rebuiltScenes.push(activeScene);
            }
            activeScene.blocks.push({ ...blk });
          }
        }

        const titlePage = {
          title: document.getElementById('imp-tp-title')?.value?.trim() || title,
          by: document.getElementById('imp-tp-by')?.value?.trim() || 'Written by',
          author: document.getElementById('imp-tp-author')?.value?.trim() || '',
          email: document.getElementById('imp-tp-email')?.value?.trim() || '',
          phone: document.getElementById('imp-tp-phone')?.value?.trim() || '',
          address: document.getElementById('imp-tp-address')?.value?.trim() || ''
        };

        const result = await api.confirmPdfImport({
          previewToken: currentPreview.previewToken,
          title,
          format,
          genre,
          draft,
          titlePage,
          scenes: rebuiltScenes
        });

        currentPreview = null;
        await store.refreshScripts();
        if (result?.script?.id) {
          await store.selectScript(result.script.id);
        }
        closeModal(modal);
        showToast(`Imported "${result?.script?.title || title}" into Editor`);
        if (result?.script?.id) {
          navigate(`/editor/${result.script.id}`);
        }
      } catch (err) {
        showToast(err?.message || 'Failed creating screenplay from PDF.', 'error');
      } finally {
        confirmBtn.disabled = false;
        confirmBtn.innerHTML = prevHtml;
      }
    };
  }
}
