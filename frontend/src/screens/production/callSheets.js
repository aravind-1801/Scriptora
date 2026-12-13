import { renderHeader } from '../../components/header.js';
import { renderBottomNav } from '../../components/bottomNav.js';
import { renderProdSubNav, cleanScriptParam, renderRequiresScriptScreen } from './prodNav.js';
import { store } from '../../state/store.js';
import * as api from '../../services/api.js';
import { isLocalMode } from '../../services/dataMode.js';
import { showToast } from '../../components/toast.js';
import { exportCallSheetPdf } from '../../services/pdfExport.js';
import { mountProductionRecycleBin } from '../../components/productionRecycleBinModal.js';
import { renderRecycleBinIcon } from '../../utils/recycleBinInteractions.js';

export function renderCallSheetsScreen(fromParam = null, scriptParam = null, csIdParam = null) {
  const urlParams = new URLSearchParams(window.location.search || '');
  const scripts = store.state.scripts || [];
  const requestedId = cleanScriptParam(scriptParam) || cleanScriptParam(urlParams.get('scriptId')) || cleanScriptParam(store.state.selectedScriptId);
  const activeScript = scripts.find(s => s.id === requestedId) || scripts[0] || null;
  const scriptId = activeScript?.id || null;
  const from = fromParam || urlParams.get('from');

  if (!scriptId) {
    return renderRequiresScriptScreen('Call Sheets Workspace', 'Call Sheets', 'assignment', from || '/production', `
      <button type="button" id="btn-callsheets-recycle-bin" class="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-slate-700 text-xs font-semibold shadow-2xs transition-all cursor-pointer" title="Recycle Bin">
        ${renderRecycleBinIcon('w-[15px] h-[15px]', 'text-red-600')}
        <span class="hidden sm:inline">Recycle Bin</span>
        <span id="callsheets-rb-badge" class="hidden px-1.5 py-0.2 rounded-full bg-rose-100 text-rose-700 text-[10px] font-bold">0</span>
      </button>
    `);
  }
  const csId = csIdParam || urlParams.get('csId');
  const isNew = urlParams.get('action') === 'new';
  const isEdit = urlParams.get('action') === 'edit';
  let defaultBack = '/production';
  if (isEdit) {
    defaultBack = `/production/call-sheets?scriptId=${scriptId}&csId=${csId}`;
  } else if (csId || isNew) {
    defaultBack = `/production/call-sheets?scriptId=${scriptId}`;
  } else {
    defaultBack = from || '/production';
  }
  const backUrl = defaultBack;

  return `
    <div class="min-h-screen bg-surface flex flex-col font-body text-slate-800 pb-20 select-none">
      ${renderHeader('Pre-Production', isEdit ? 'Edit Call Sheet' : csId ? 'Call Sheet Inspector' : isNew ? 'Create New Call Sheet' : 'Call Sheets Workspace')}

      <main class="flex-1 w-full max-w-5xl lg:max-w-[1120px] mx-auto px-3 sm:px-4 lg:px-8 pt-16 pb-16 flex flex-col gap-3 fade-in">
        ${renderProdSubNav(
          isEdit ? 'Edit Call Sheet' : csId ? 'Call Sheet Detail' : isNew ? 'New Call Sheet' : 'Call Sheets',
          isEdit ? 'edit_note' : 'assignment',
          backUrl,
          !csId && !isNew && !isEdit ? `
            <div class="flex items-center gap-2">
              <button type="button" id="btn-callsheets-recycle-bin" class="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-slate-700 text-xs font-semibold shadow-2xs transition-all cursor-pointer" title="Recycle Bin">
                ${renderRecycleBinIcon('w-[15px] h-[15px]', 'text-red-600')}
                <span class="hidden sm:inline">Recycle Bin</span>
                <span id="callsheets-rb-badge" class="hidden px-1.5 py-0.2 rounded-full bg-rose-100 text-rose-700 text-[10px] font-bold">0</span>
              </button>
              <a href="/production/call-sheets?scriptId=${scriptId}&action=new" class="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-xs font-semibold shadow-2xs transition-all">
                <span class="material-symbols-outlined text-[16px]">add</span>
                <span>New Call Sheet</span>
              </a>
            </div>
          ` : '',
          null,
          'Daily call sheets, crew calls and shooting details.'
        )}

        <div id="callsheet-view-container" class="flex flex-col gap-3">
          <div class="p-8 text-center text-slate-400 text-xs">Loading call sheet records...</div>
        </div>
      </main>

      ${renderBottomNav('production')}
    </div>
  `;
}

export async function attachCallSheetsEvents(navigate, fromParam = null, scriptParam = null, csIdParam = null, lifecycle = {}) {
  const modSignal = lifecycle?.signal || window.scriptoraRouter?.getActiveSignal?.();
  const urlParams = new URLSearchParams(window.location.search || '');
  const scripts = store.state.scripts || [];
  const requestedId = cleanScriptParam(scriptParam) || cleanScriptParam(urlParams.get('scriptId')) || cleanScriptParam(store.state.selectedScriptId);
  const activeScript = scripts.find(s => s.id === requestedId) || scripts[0] || null;
  const scriptId = activeScript?.id || null;
  if (!scriptId) {
    mountProductionRecycleBin({
      buttonId: 'btn-callsheets-recycle-bin',
      badgeId: 'callsheets-rb-badge',
      scriptId: null,
      moduleType: 'call-sheets',
      title: 'Recycle Bin',
      subtitle: 'Restore deleted call sheets, crew calls & shoot details',
      emptyLabel: 'Deleted call sheets appear here until restored or deleted forever.',
      onRestored: async (res) => {
        if (res?.parentRestored || res?.restoredParents?.length) {
          navigate('/production/call-sheets', true);
        }
      }
    });
    return;
  }
  const csId = csIdParam || urlParams.get('csId');
  const isNew = urlParams.get('action') === 'new';
  const isEdit = urlParams.get('action') === 'edit';

  const callSheetsBin = mountProductionRecycleBin({
    buttonId: 'btn-callsheets-recycle-bin',
    badgeId: 'callsheets-rb-badge',
    scriptId,
    moduleType: 'call-sheets',
    title: 'Recycle Bin',
    subtitle: 'Restore deleted call sheets, crew calls & shoot details',
    emptyLabel: 'Deleted call sheets appear here until restored or deleted forever.',
    onRestored: async (res) => {
      if (res?.parentRestored || res?.restoredParents?.length) {
        navigate(`/production/call-sheets?scriptId=${scriptId}`, true);
        return;
      }
      attachCallSheetsEvents(navigate, fromParam, scriptParam, csIdParam, lifecycle);
    }
  });

  const container = document.getElementById('callsheet-view-container');
  if (!container) return;

  const renderCallSheetsLoadError = (err) => {
    if (err?.isAborted || modSignal?.aborted || !container.isConnected) return;
    container.innerHTML = `
      <div class="bg-white rounded-2xl border border-amber-200 p-6 text-center flex flex-col items-center gap-2">
        <span class="material-symbols-outlined text-2xl text-amber-500">cloud_off</span>
        <h3 class="text-sm font-bold text-slate-900">Unable to load this content</h3>
        <p class="text-xs text-slate-500">Your account is still signed in. ${err?.message || 'Please try again.'}</p>
        <button type="button" id="btn-retry-callsheets" class="mt-1 px-3.5 py-1.5 rounded-xl bg-blue-600 text-white text-xs font-semibold cursor-pointer">Retry</button>
      </div>
    `;
    document.getElementById('btn-retry-callsheets')?.addEventListener('click', () => {
      attachCallSheetsEvents(navigate, fromParam, scriptParam, csIdParam, lifecycle);
    });
  };

  const resolvedScriptId = store.state.activeScript?.id || store.state.selectedScriptId;
  const userRole = isLocalMode()
    ? 'Owner'
    : ((typeof localStorage !== 'undefined' && localStorage.getItem(api.getUserStorageKey(`prod_role_${resolvedScriptId}`))) ||
       store.state.activeScriptPermissions?.role ||
       'Viewer');
  const isOwner = userRole === 'Owner';

  if (isEdit && csId) {
    // -------------------------------------------------------------------------
    // DEDICATED CALL SHEET EDIT SCREEN & REVISION WORKFLOW
    // -------------------------------------------------------------------------
    let cs = null;
    try {
      cs = await api.getProductionCallSheet(scriptId, csId);
    } catch (err) {
      renderCallSheetsLoadError(err);
      return;
    }
    if (modSignal?.aborted || !container.isConnected) return;
    if (!cs) {
      container.innerHTML = `<div class="p-8 text-center text-rose-500 text-xs">Call sheet not found.</div>`;
      return;
    }

    const isPublished = cs.status === 'Confirmed' || cs.isPublished;

    container.innerHTML = `
      <div class="bg-white rounded-2xl border border-slate-200/90 p-5 shadow-2xs flex flex-col gap-4">
        <!-- Edit Masthead & Revision Notice -->
        <div class="border-b border-slate-100 pb-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
          <div>
            <div class="flex items-center gap-2">
              <h2 class="font-heading font-bold text-base text-slate-900">Edit Call Sheet #${cs.callSheetNumber}</h2>
              <span class="px-2 py-0.5 rounded-full text-[10px] font-bold ${isPublished ? 'bg-amber-50 text-amber-800 border border-amber-200' : 'bg-blue-50 text-blue-700 border border-blue-200'}">
                ${isPublished ? 'Branch New Revision Draft' : 'Editing Draft'}
              </span>
            </div>
            <p class="text-xs text-slate-500 mt-0.5">${cs.shootDay} · Baseline: ${cs.version || 'Draft 1.0'} (Pinned)</p>
          </div>
          <div class="text-[11px] text-slate-400 font-mono">
            Source: Shooting Schedule Day ${cs.shootDay.replace(/[^0-9]/g, '').slice(0, 2) || '1'}
          </div>
        </div>

        ${isPublished ? `
          <div class="p-3 rounded-xl bg-amber-50/70 border border-amber-200 text-xs text-amber-900 flex items-start gap-2.5">
            <span class="material-symbols-outlined text-[18px] text-amber-600 shrink-0 mt-0.5">info</span>
            <div class="leading-relaxed">
              <span class="font-bold">Published Snapshot Protection:</span> This call sheet is an official published snapshot. Saving your edits will automatically create a new revised draft (<span class="font-semibold underline">Revision 2</span>) for approval without altering the locked historical snapshot.
            </div>
          </div>
        ` : ''}

        <form id="form-edit-callsheet" class="flex flex-col gap-4 text-xs">
          <!-- Day & Date -->
          <div class="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label class="font-semibold text-slate-700 block mb-1">Shooting Day Label</label>
              <input type="text" id="edit-cs-day" value="${cs.shootDay}" required class="w-full bg-slate-50 border border-slate-200 rounded-xl px-3 py-1.5 focus:outline-none focus:border-blue-600 font-medium">
            </div>
            <div>
              <label class="font-semibold text-slate-700 block mb-1">Shooting Date</label>
              <input type="text" id="edit-cs-date" value="${cs.shootDate}" required class="w-full bg-slate-50 border border-slate-200 rounded-xl px-3 py-1.5 focus:outline-none focus:border-blue-600 font-medium">
            </div>
          </div>

          <!-- Calls Schedule Grid -->
          <div class="p-3 bg-slate-50 rounded-xl border border-slate-100 flex flex-col gap-2">
            <span class="text-[10px] font-bold uppercase tracking-wider text-slate-500">Call Times & Wrap Estimates</span>
            <div class="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
              <div>
                <label class="font-semibold text-slate-700 block mb-1 text-[11px]">General Crew Call</label>
                <input type="text" id="edit-cs-crewcall" value="${cs.generalCrewCall}" required class="w-full bg-white border border-slate-200 rounded-lg px-2.5 py-1 text-xs focus:outline-none focus:border-blue-600">
              </div>
              <div>
                <label class="font-semibold text-slate-700 block mb-1 text-[11px]">Shooting Call</label>
                <input type="text" id="edit-cs-shootcall" value="${cs.shootingCall}" required class="w-full bg-white border border-slate-200 rounded-lg px-2.5 py-1 text-xs focus:outline-none focus:border-blue-600 text-blue-700 font-bold">
              </div>
              <div>
                <label class="font-semibold text-slate-700 block mb-1 text-[11px]">Breakfast Time</label>
                <input type="text" id="edit-cs-breakfast" value="${cs.breakfastTime}" class="w-full bg-white border border-slate-200 rounded-lg px-2.5 py-1 text-xs focus:outline-none focus:border-blue-600">
              </div>
              <div>
                <label class="font-semibold text-slate-700 block mb-1 text-[11px]">Estimated Wrap</label>
                <input type="text" id="edit-cs-wrap" value="${cs.estimatedWrap}" class="w-full bg-white border border-slate-200 rounded-lg px-2.5 py-1 text-xs focus:outline-none focus:border-blue-600">
              </div>
            </div>
          </div>

          <!-- Location & Basecamp -->
          <div class="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label class="font-semibold text-slate-700 block mb-1">Set Location & Facility</label>
              <input type="text" id="edit-cs-locname" value="${cs.locationName}" required class="w-full bg-slate-50 border border-slate-200 rounded-xl px-3 py-1.5 focus:outline-none focus:border-blue-600">
            </div>
            <div>
              <label class="font-semibold text-slate-700 block mb-1">Physical Address / Map GPS</label>
              <input type="text" id="edit-cs-address" value="${cs.locationAddress}" required class="w-full bg-slate-50 border border-slate-200 rounded-xl px-3 py-1.5 focus:outline-none focus:border-blue-600">
            </div>
          </div>

          <!-- Parking & Basecamp Notes -->
          <div>
            <label class="font-semibold text-slate-700 block mb-1">Parking & Crew Logistics Instructions</label>
            <textarea id="edit-cs-parking" rows="2" class="w-full bg-slate-50 border border-slate-200 rounded-xl px-3 py-1.5 focus:outline-none focus:border-blue-600 resize-none">${cs.parkingNotes}</textarea>
          </div>

          <!-- Nearest Hospital & Weather -->
          <div class="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label class="font-semibold text-rose-700 block mb-1">Nearest Emergency Hospital</label>
              <input type="text" id="edit-cs-hospital" value="${cs.nearestHospital}" required class="w-full bg-slate-50 border border-slate-200 rounded-xl px-3 py-1.5 focus:outline-none focus:border-blue-600">
            </div>
            <div>
              <label class="font-semibold text-slate-700 block mb-1">Weather Forecast & Conditions</label>
              <input type="text" id="edit-cs-weather" value="${cs.weatherSummary}" class="w-full bg-slate-50 border border-slate-200 rounded-xl px-3 py-1.5 focus:outline-none focus:border-blue-600">
            </div>
          </div>

          <!-- Special Requirements & Directives -->
          <div>
            <label class="font-semibold text-slate-700 block mb-1">Special Requirements & Department Directives</label>
            <textarea id="edit-cs-instructions" rows="2" class="w-full bg-slate-50 border border-slate-200 rounded-xl px-3 py-1.5 focus:outline-none focus:border-blue-600 resize-none">${cs.specialInstructions || 'Standard safety and PPE required.'}</textarea>
          </div>

          <!-- Action Buttons -->
          <div class="flex items-center justify-between pt-3 border-t border-slate-100">
            <a href="/production/call-sheets?scriptId=${scriptId}&csId=${cs.id}" class="px-4 py-2 rounded-xl text-slate-600 hover:bg-slate-100 font-medium">Cancel</a>
            <div class="flex items-center gap-2">
              <button type="submit" class="px-5 py-2 rounded-xl bg-blue-600 hover:bg-blue-700 text-white font-semibold shadow-2xs flex items-center gap-1.5 transition-all cursor-pointer">
                <span class="material-symbols-outlined text-[16px]">save</span>
                <span>${isPublished ? 'Save Revision Draft' : 'Save Changes'}</span>
              </button>
            </div>
          </div>
        </form>
      </div>
    `;

    const formEdit = document.getElementById('form-edit-callsheet');
    if (formEdit) {
      formEdit.onsubmit = async (e) => {
        e.preventDefault();
        const shootDay = document.getElementById('edit-cs-day')?.value || cs.shootDay;
        const shootDate = document.getElementById('edit-cs-date')?.value || cs.shootDate;
        const generalCrewCall = document.getElementById('edit-cs-crewcall')?.value || cs.generalCrewCall;
        const shootingCall = document.getElementById('edit-cs-shootcall')?.value || cs.shootingCall;
        const breakfastTime = document.getElementById('edit-cs-breakfast')?.value || cs.breakfastTime;
        const estimatedWrap = document.getElementById('edit-cs-wrap')?.value || cs.estimatedWrap;
        const locationName = document.getElementById('edit-cs-locname')?.value || cs.locationName;
        const locationAddress = document.getElementById('edit-cs-address')?.value || cs.locationAddress;
        const parkingNotes = document.getElementById('edit-cs-parking')?.value || cs.parkingNotes;
        const nearestHospital = document.getElementById('edit-cs-hospital')?.value || cs.nearestHospital;
        const weatherSummary = document.getElementById('edit-cs-weather')?.value || cs.weatherSummary;
        const specialInstructions = document.getElementById('edit-cs-instructions')?.value || cs.specialInstructions;

        await api.updateProductionCallSheet(scriptId, cs.id, {
          shootDay,
          shootDate,
          generalCrewCall,
          shootingCall,
          breakfastTime,
          estimatedWrap,
          locationName,
          locationAddress,
          parkingNotes,
          nearestHospital,
          weatherSummary,
          specialInstructions,
          isDraftRevision: isPublished
        });

        showToast(isPublished ? 'Saved as new revision draft' : 'Call Sheet updated successfully');
        navigate(`/production/call-sheets?scriptId=${scriptId}&csId=${cs.id}`);
      };
    }

  } else if (isNew) {
    // -------------------------------------------------------------------------
    // 1. CREATE NEW CALL SHEET (SCHEDULE-LINKED VS MANUAL)
    // -------------------------------------------------------------------------
    let schedule = [];
    try {
      schedule = (await api.getProductionSchedule(scriptId)) || [];
    } catch (err) {
      renderCallSheetsLoadError(err);
      return;
    }
    if (modSignal?.aborted || !container.isConnected) return;

    container.innerHTML = `
      <div class="bg-white rounded-2xl border border-slate-200/90 p-5 shadow-2xs flex flex-col gap-4">
        <div class="border-b border-slate-100 pb-3 flex items-center justify-between">
          <div>
            <h2 class="font-heading font-bold text-base text-slate-900">Create Production Call Sheet</h2>
            <p class="text-xs text-slate-500 mt-0.5">Select a confirmed shooting day or configure a standalone manual draft.</p>
          </div>
          <span class="px-2.5 py-1 rounded-xl bg-blue-50 text-blue-700 text-xs font-bold">${store.state.activeScript?.draft || 'Draft 1.0'}</span>
        </div>

        <!-- Creation Mode Tabs -->
        <div class="flex items-center gap-2 p-1 bg-slate-100 rounded-xl max-w-sm">
          <button type="button" id="tab-linked" class="flex-1 py-1 text-xs font-semibold rounded-lg ${schedule.length > 0 ? 'bg-white text-blue-700 shadow-2xs' : 'text-slate-600 hover:text-slate-900'}">
            Schedule-Linked
          </button>
          <button type="button" id="tab-manual" class="flex-1 py-1 text-xs font-medium rounded-lg ${schedule.length === 0 ? 'bg-white text-blue-700 shadow-2xs font-semibold' : 'text-slate-600 hover:text-slate-900'}">
            Standalone Manual
          </button>
        </div>

        <form id="form-create-callsheet" class="flex flex-col gap-3 text-xs">
          <!-- Linked Shoot Day Picker -->
          <div id="section-linked-day" class="${schedule.length === 0 ? 'hidden' : ''}">
            <label class="font-semibold text-slate-700 block mb-1">Select Confirmed Shoot Day</label>
            <select id="new-cs-day" class="w-full bg-slate-50 border border-slate-200 rounded-xl px-3 py-2 font-medium focus:outline-none cursor-pointer">
              ${schedule.length > 0
                ? schedule.map(d => `
                  <option value="${d.dayNumber}" data-title="${d.title}" data-loc="${d.location}" data-date="${d.date}">
                    Day ${d.dayNumber} · ${d.date} — ${d.title} (${d.location})
                  </option>
                `).join('')
                : '<option value="1">No shoot days scheduled yet</option>'
              }
            </select>
          </div>

          <div class="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label class="font-semibold text-slate-700 block mb-1">Shooting Date</label>
              <input type="text" id="new-cs-date" value="${schedule[0]?.date || ''}" placeholder="e.g. Monday, Nov 16, 2026" class="w-full bg-slate-50 border border-slate-200 rounded-xl px-3 py-1.5 focus:outline-none">
            </div>
            <div>
              <label class="font-semibold text-slate-700 block mb-1">General Crew Call Time</label>
              <input type="text" id="new-cs-crewcall" value="06:00 AM" placeholder="06:00 AM" class="w-full bg-slate-50 border border-slate-200 rounded-xl px-3 py-1.5 focus:outline-none">
            </div>
          </div>

          <div class="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label class="font-semibold text-slate-700 block mb-1">Location Name & Facility</label>
              <input type="text" id="new-cs-locname" value="${schedule[0]?.location || ''}" placeholder="Primary shooting location" class="w-full bg-slate-50 border border-slate-200 rounded-xl px-3 py-1.5 focus:outline-none">
            </div>
            <div>
              <label class="font-semibold text-slate-700 block mb-1">Physical Address / Map GPS</label>
              <input type="text" id="new-cs-address" value="" placeholder="Street address or GPS coordinates" class="w-full bg-slate-50 border border-slate-200 rounded-xl px-3 py-1.5 focus:outline-none">
            </div>
          </div>

          <div>
            <label class="font-semibold text-slate-700 block mb-1">Emergency Hospital & Contact</label>
            <input type="text" id="new-cs-hospital" value="" placeholder="Nearest hospital name, address, and phone" class="w-full bg-slate-50 border border-slate-200 rounded-xl px-3 py-1.5 focus:outline-none">
          </div>

          <div>
            <label class="font-semibold text-slate-700 block mb-1">Parking & Basecamp Instructions</label>
            <textarea id="new-cs-parking" rows="2" placeholder="Crew parking, shuttle, and basecamp access instructions..." class="w-full bg-slate-50 border border-slate-200 rounded-xl px-3 py-1.5 focus:outline-none resize-none"></textarea>
          </div>

          <div class="flex items-center justify-end gap-2 pt-3 border-t border-slate-100">
            <a href="/production/call-sheets?scriptId=${scriptId}" class="px-4 py-2 rounded-xl text-slate-600 hover:bg-slate-100 font-medium">Cancel</a>
            <button type="submit" class="px-5 py-2 rounded-xl bg-blue-600 hover:bg-blue-700 text-white font-semibold shadow-2xs">
              Generate Draft Call Sheet
            </button>
          </div>
        </form>
      </div>
    `;

    // Creation Tabs
    const tabLinked = document.getElementById('tab-linked');
    const tabManual = document.getElementById('tab-manual');
    const secLinked = document.getElementById('section-linked-day');

    if (tabLinked && tabManual) {
      tabLinked.onclick = () => {
        tabLinked.classList.add('bg-white', 'text-blue-700', 'shadow-2xs');
        tabManual.classList.remove('bg-white', 'text-blue-700', 'shadow-2xs');
        secLinked?.classList.remove('hidden');
      };
      tabManual.onclick = () => {
        tabManual.classList.add('bg-white', 'text-blue-700', 'shadow-2xs');
        tabLinked.classList.remove('bg-white', 'text-blue-700', 'shadow-2xs');
        secLinked?.classList.add('hidden');
      };
    }

    const form = document.getElementById('form-create-callsheet');
    if (form) {
      form.onsubmit = async (e) => {
        e.preventDefault();
        const shootDayNum = document.getElementById('new-cs-day')?.value || '1';
        const date = document.getElementById('new-cs-date')?.value;
        const crewCall = document.getElementById('new-cs-crewcall')?.value;
        const locName = document.getElementById('new-cs-locname')?.value;
        const address = document.getElementById('new-cs-address')?.value;
        const hospital = document.getElementById('new-cs-hospital')?.value;
        const parking = document.getElementById('new-cs-parking')?.value;

        const newSheet = await api.createProductionCallSheet(scriptId, {
          shootDay: `Day ${shootDayNum}`,
          shootDate: date,
          generalCrewCall: crewCall,
          shootingCall: "06:30 AM",
          locationName: locName,
          locationAddress: address,
          nearestHospital: hospital,
          parkingNotes: parking
        });
        showToast(`Created Call Sheet #${newSheet.callSheetNumber}`);
        navigate(`/production/call-sheets?scriptId=${scriptId}&csId=${newSheet.id}`);
      };
    }

  } else if (csId) {
    // -------------------------------------------------------------------------
    // 2. DEDICATED CALL SHEET DETAIL & OWNER PUBLISH WORKSPACE
    // -------------------------------------------------------------------------
    let cs = null;
    try {
      cs = await api.getProductionCallSheet(scriptId, csId);
    } catch (err) {
      renderCallSheetsLoadError(err);
      return;
    }
    if (modSignal?.aborted || !container.isConnected) return;
    if (!cs) {
      container.innerHTML = `<div class="p-8 text-center text-rose-500 text-xs">Call sheet not found.</div>`;
      return;
    }

    const isPublished = cs.status === 'Confirmed' || cs.isPublished;

    container.innerHTML = `
      <!-- Top Action Banner -->
      <div class="bg-white rounded-xl border border-slate-200/80 p-4 shadow-xs flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div class="flex items-center gap-2.5">
          <div class="w-8 h-8 rounded-lg bg-slate-100 text-slate-700 font-mono font-bold text-xs flex items-center justify-center shrink-0">
            #${cs.callSheetNumber}
          </div>
          <div>
            <div class="flex items-center gap-2">
              <h2 class="font-heading font-semibold text-sm text-slate-900">Call Sheet #${cs.callSheetNumber}</h2>
              <span class="px-2 py-0.5 rounded-md text-[10px] font-medium border ${isPublished ? 'bg-slate-50 text-slate-600 border-slate-200' : 'bg-amber-50 text-amber-700 border-amber-200'}">
                ${isPublished ? 'Published Snapshot' : 'Draft — Pending Owner Approval'}
              </span>
            </div>
            <p class="text-[11px] text-slate-500 mt-0.5">${cs.shootDay} · ${cs.shootDate}</p>
          </div>
        </div>

        <div class="flex items-center gap-2 shrink-0">
          <a href="/production/call-sheets?scriptId=${scriptId}&csId=${cs.id}&action=edit" id="btn-edit-callsheet" class="px-3 py-1.5 rounded-xl bg-blue-50 hover:bg-blue-100 text-blue-700 border border-blue-200/80 text-xs font-semibold flex items-center gap-1.5 transition-colors cursor-pointer" title="Edit Call Sheet fields and create revision">
            <span class="material-symbols-outlined text-[16px]">edit</span>
            <span>Edit</span>
          </a>
          <button id="btn-print-callsheet" class="px-3 py-1.5 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-800 text-xs font-semibold flex items-center gap-1.5 transition-colors cursor-pointer" title="Export genuine vector Call Sheet PDF">
            <span class="material-symbols-outlined text-[16px]">download</span>
            <span>Export PDF</span>
          </button>
          ${!isPublished && isOwner ? `
            <button id="btn-delete-callsheet" class="px-3 py-1.5 rounded-xl bg-rose-50 hover:bg-rose-100 text-rose-700 border border-rose-200/80 text-xs font-semibold flex items-center gap-1.5 transition-colors cursor-pointer" title="Delete draft call sheet">
              <span class="material-symbols-outlined text-[16px]">delete</span>
              <span>Delete Draft</span>
            </button>
            <button id="btn-publish-callsheet" class="px-4 py-1.5 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-xs font-semibold shadow-xs transition-all flex items-center gap-1.5 cursor-pointer">
              <span class="material-symbols-outlined text-[16px]">check_circle</span>
              <span>Approve & Publish</span>
            </button>
          ` : ''}
        </div>
      </div>

      <!-- Printable Call Sheet Container -->
      <div id="printable-callsheet" class="bg-white rounded-2xl border border-slate-200/80 p-6 shadow-xs flex flex-col gap-5 text-xs text-slate-800">
        <!-- Call Sheet Masthead -->
        <div class="border-b-2 border-slate-900 pb-3 flex flex-col sm:flex-row sm:items-end justify-between gap-3">
          <div>
            <span class="text-[10px] font-mono tracking-widest uppercase text-slate-400 font-bold">SCRIPTORA OFFICIAL CALL SHEET</span>
            <h1 class="font-heading font-extrabold text-xl text-slate-900 leading-tight">${store.state.activeScript?.title || 'SCREENPLAY'}</h1>
            <p class="text-xs text-slate-600 font-medium">Production Call Sheet · Baseline: ${cs.version || 'v1.0'}</p>
          </div>
          <div class="text-left sm:text-right">
            <div class="font-mono text-sm font-bold text-slate-900">${cs.shootDay.toUpperCase()}</div>
            <div class="text-xs text-slate-600 font-semibold">${cs.shootDate}</div>
          </div>
        </div>

        <!-- Times & Weather Grid -->
        <div class="grid grid-cols-2 sm:grid-cols-4 gap-2 bg-slate-50 p-3 rounded-xl border border-slate-100">
          <div>
            <span class="text-[10px] font-bold text-slate-400 uppercase">General Crew Call</span>
            <div class="font-heading font-bold text-sm text-slate-900">${cs.generalCrewCall}</div>
          </div>
          <div>
            <span class="text-[10px] font-bold text-slate-400 uppercase">Shooting Call</span>
            <div class="font-heading font-bold text-sm text-blue-700">${cs.shootingCall}</div>
          </div>
          <div>
            <span class="text-[10px] font-bold text-slate-400 uppercase">Breakfast</span>
            <div class="font-heading font-bold text-sm text-slate-900">${cs.breakfastTime}</div>
          </div>
          <div>
            <span class="text-[10px] font-bold text-slate-400 uppercase">Estimated Wrap</span>
            <div class="font-heading font-bold text-sm text-slate-900">${cs.estimatedWrap}</div>
          </div>
        </div>

        <!-- Location & Hospital Directives -->
        <div class="grid grid-cols-1 md:grid-cols-2 gap-3">
          <div class="p-3.5 rounded-xl border border-slate-200/80 flex flex-col gap-1">
            <span class="text-[10px] font-bold text-slate-400 uppercase flex items-center gap-1">
              <span class="material-symbols-outlined text-[14px] text-blue-600">location_on</span>
              <span>Set Location & Parking</span>
            </span>
            <div class="font-semibold text-slate-900 text-xs">${cs.locationName}</div>
            <p class="text-slate-600 text-[11px]">${cs.locationAddress}</p>
            <p class="text-slate-500 text-[11px] mt-1 italic">${cs.parkingNotes}</p>
          </div>
          <div class="p-3.5 rounded-xl border border-slate-200/80 bg-slate-50/50 flex flex-col gap-1">
            <span class="text-[10px] font-bold text-slate-500 uppercase flex items-center gap-1">
              <span class="material-symbols-outlined text-[14px] text-rose-600">local_hospital</span>
              <span>Nearest Emergency Hospital</span>
            </span>
            <p class="text-slate-800 text-[11px] font-medium leading-relaxed">${cs.nearestHospital}</p>
            <div class="text-[10px] text-slate-400 mt-1">Weather: ${cs.weatherSummary}</div>
          </div>
        </div>

        <!-- Scenes to Shoot Schedule Table -->
        <div>
          <h3 class="font-heading font-bold text-xs uppercase tracking-wider text-slate-700 mb-2">Scenes To Shoot</h3>
          <div class="border border-slate-200 rounded-xl overflow-hidden divide-y divide-slate-100">
            <div class="bg-slate-100/80 px-3 py-1.5 flex items-center justify-between text-[10px] font-bold text-slate-500 uppercase">
              <span class="w-16">Scene #</span>
              <span class="flex-1">Heading / Description</span>
              <span class="w-20 text-center">Pages</span>
              <span class="w-32 text-right">Cast Members</span>
            </div>
            ${(cs.scenes || []).map(s => `
              <div class="px-3 py-2 flex items-center justify-between text-xs hover:bg-slate-50 transition-colors">
                <a href="/production/schedule?scriptId=${scriptId}&sceneId=scene-${s.sceneNumber}&from=${encodeURIComponent(`/production/call-sheets?scriptId=${scriptId}&csId=${cs.id}`)}" class="w-16 font-mono font-bold text-blue-700 hover:underline" title="Inspect Scene Logistics in Schedule">Sc ${s.sceneNumber}</a>
                <div class="flex-1 min-w-0 pr-2">
                  <div class="font-semibold text-slate-900 truncate">${s.heading}</div>
                  <div class="text-[11px] text-slate-500 truncate">${s.desc}</div>
                </div>
                <span class="w-20 text-center font-mono text-[11px]">${s.pages}</span>
                <span class="w-32 text-right font-medium text-[11px] text-slate-700 truncate">${(s.cast || []).map(c => `<a href="/production/breakdown?scriptId=${scriptId}&category=Cast&character=${encodeURIComponent(c)}&from=${encodeURIComponent(`/production/call-sheets?scriptId=${scriptId}&csId=${cs.id}`)}" class="hover:underline font-semibold" title="Inspect ${c} in Breakdown">${c}</a>`).join(', ')}</span>
              </div>
            `).join('')}
          </div>
        </div>

        <!-- Cast & Talent Call Table -->
        <div>
          <h3 class="font-heading font-bold text-xs uppercase tracking-wider text-slate-700 mb-2">Cast & Talent Calls</h3>
          <div class="border border-slate-200 rounded-xl overflow-hidden divide-y divide-slate-100">
            <div class="bg-slate-100/80 px-3 py-1.5 flex items-center justify-between text-[10px] font-bold text-slate-500 uppercase">
              <span class="w-32">Character</span>
              <span class="flex-1">Actor</span>
              <span class="w-20 text-center">Pickup</span>
              <span class="w-20 text-center">H/MU</span>
              <span class="w-20 text-right">Set Call</span>
            </div>
            ${(cs.castCalls || []).map(c => `
              <div class="px-3 py-2 flex items-center justify-between text-xs hover:bg-slate-50 transition-colors">
                <a href="/production/breakdown?scriptId=${scriptId}&category=Cast&character=${encodeURIComponent(c.character)}&from=${encodeURIComponent(`/production/call-sheets?scriptId=${scriptId}&csId=${cs.id}`)}" class="w-32 font-bold text-slate-900 hover:text-blue-700 hover:underline" title="Inspect ${c.character} in Breakdown">${c.character}</a>
                <span class="flex-1 font-medium text-slate-700">${c.actor}</span>
                <span class="w-20 text-center font-mono text-[11px] text-slate-600">${c.pickup}</span>
                <span class="w-20 text-center font-mono text-[11px] text-slate-600">${c.hmuCall}</span>
                <span class="w-20 text-right font-mono font-bold text-blue-700">${c.onSet}</span>
              </div>
            `).join('')}
          </div>
        </div>

        <!-- Special Notes Footer -->
        <div class="p-3 bg-amber-50/50 border border-amber-200/80 rounded-xl">
          <span class="font-bold text-amber-900 uppercase text-[10px]">Safety & Production Directives:</span>
          <p class="text-amber-800 text-[11px] mt-0.5 leading-relaxed">${cs.specialInstructions}</p>
        </div>
      </div>
    `;

    // Vector PDF Export Trigger
    const printBtn = document.getElementById('btn-print-callsheet');
    if (printBtn) {
      printBtn.onclick = () => {
        try {
          const active = store.state.activeScript || (store.state.scripts || []).find(s => s.id === scriptId);
          exportCallSheetPdf(cs, {
            title: active?.title || 'Screenplay',
            company: active?.company || 'Production Studio',
            draft: active?.draft || 'Draft 1.0'
          });
          showToast(`Exported Call Sheet #${cs.callSheetNumber} PDF`);
        } catch (err) {
          console.error(err);
          showToast('Failed to generate Call Sheet PDF');
        }
      };
    }

    // Delete Draft Trigger
    const deleteBtn = document.getElementById('btn-delete-callsheet');
    if (deleteBtn) {
      deleteBtn.onclick = async () => {
        if (!confirm(`Move Call Sheet #${cs.callSheetNumber} to Recycle Bin?`)) return;
        const res = await api.deleteProductionCallSheet(scriptId, cs.id);
        if (res.success) {
          showToast(`Call Sheet #${cs.callSheetNumber} moved to Recycle Bin`);
          await callSheetsBin.refreshBadge();
          navigate(`/production/call-sheets?scriptId=${scriptId}`);
        } else {
          showToast(res.message || 'Failed to delete call sheet');
        }
      };
    }

    // Owner Approve & Publish Trigger
    const pubBtn = document.getElementById('btn-publish-callsheet');
    if (pubBtn) {
      pubBtn.onclick = async () => {
        if (!confirm('Approve and lock this call sheet as an official immutable snapshot?')) return;
        await api.publishProductionCallSheet(scriptId, cs.id);
        showToast('Call Sheet published & snapshot locked');
        navigate(`/production/call-sheets?scriptId=${scriptId}&csId=${cs.id}`);
      };
    }

  } else {
    // -------------------------------------------------------------------------
    // 3. CALL SHEETS MASTER CATALOGUE
    // -------------------------------------------------------------------------
    let sheets = [];
    try {
      sheets = (await api.getProductionCallSheets(scriptId)) || [];
    } catch (err) {
      renderCallSheetsLoadError(err);
      return;
    }
    if (modSignal?.aborted || !container.isConnected) return;

    container.innerHTML = `
      <div class="flex items-center justify-between">
        <h2 class="font-heading font-bold text-sm text-slate-900 uppercase tracking-wider flex items-center gap-1.5">
          <span class="material-symbols-outlined text-[18px] text-blue-600">assignment</span>
          <span>Call Sheets Catalogue (${sheets.length})</span>
        </h2>
      </div>

      ${sheets.length === 0 ? `
        <div class="bg-white rounded-2xl border border-dashed border-slate-300 p-10 text-center flex flex-col items-center justify-center gap-3">
          <div class="w-12 h-12 rounded-2xl bg-blue-50 text-blue-600 flex items-center justify-center">
            <span class="material-symbols-outlined text-2xl">assignment</span>
          </div>
          <div class="max-w-sm">
            <h3 class="font-heading font-bold text-sm text-slate-900">No Call Sheets Created Yet</h3>
            <p class="text-xs text-slate-500 mt-1">
              ${scriptId
                ? 'Create your first daily call sheet to coordinate crew call times, set locations, and emergency logistics.'
                : 'Create or select a screenplay in your Workspace to manage daily call sheets.'}
            </p>
          </div>
          ${scriptId ? `
            <a href="/production/call-sheets?scriptId=${scriptId}&action=new" class="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-xs font-semibold shadow-2xs transition-all no-underline">
              <span class="material-symbols-outlined text-[16px]">add</span>
              <span>Create First Call Sheet</span>
            </a>
          ` : `
            <a href="/workspace" class="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-xs font-semibold shadow-2xs transition-all no-underline">
              <span class="material-symbols-outlined text-[16px]">folder_open</span>
              <span>Go to Workspace</span>
            </a>
          `}
        </div>
      ` : `
      <div class="grid grid-cols-1 sm:grid-cols-2 gap-3">
        ${sheets.map(cs => {
          const isPub = cs.status === 'Confirmed' || cs.isPublished;
          return `
            <div class="cs-card bg-white rounded-2xl border border-slate-200/90 p-4 shadow-2xs hover:border-blue-300 hover:shadow-xs transition-all cursor-pointer flex flex-col justify-between group" data-id="${cs.id}">
              <div>
                <div class="flex items-center justify-between mb-3">
                  <div class="flex items-center gap-2.5 min-w-0">
                    <div class="w-8 h-8 rounded-lg bg-slate-100 text-slate-700 flex items-center justify-center font-mono font-bold text-xs shrink-0">
                      #${cs.callSheetNumber}
                    </div>
                    <div class="min-w-0">
                      <h3 class="font-heading font-semibold text-sm text-slate-900 group-hover:text-blue-600 transition-colors truncate">${cs.shootDay}</h3>
                      <p class="text-[11px] text-slate-500 truncate">${cs.shootDate}</p>
                    </div>
                  </div>
                  <span class="px-2 py-0.5 rounded-md text-[10px] font-medium shrink-0 ${isPub ? 'bg-slate-100 text-slate-700' : 'bg-amber-50/80 border border-amber-200 text-amber-800'}">
                    ${isPub ? 'Published' : 'Draft'}
                  </span>
                </div>

                <div class="space-y-1.5 text-xs text-slate-600 mt-2">
                  <div class="flex items-center gap-1.5">
                    <span class="material-symbols-outlined text-[15px] text-slate-400">schedule</span>
                    <span>General Call: <strong class="text-slate-800">${cs.generalCrewCall}</strong> · Set: <strong class="text-blue-600">${cs.shootingCall}</strong></span>
                  </div>
                  <div class="flex items-center gap-1.5 truncate">
                    <span class="material-symbols-outlined text-[15px] text-slate-400">location_on</span>
                    <span class="truncate">${cs.locationName}</span>
                  </div>
                </div>
              </div>

              <div class="pt-3 mt-3 border-t border-slate-100 flex items-center justify-between text-[11px] font-semibold text-blue-600">
                <span class="flex items-center gap-1">
                  <span>View Details</span>
                  <span class="material-symbols-outlined text-[16px] group-hover:translate-x-0.5 transition-transform">arrow_forward</span>
                </span>
                <div class="flex items-center gap-2" onclick="event.stopPropagation()">
                  <button class="btn-card-export p-1.5 rounded-lg text-slate-500 hover:text-slate-800 hover:bg-slate-100 transition-colors" data-id="${cs.id}" title="Direct Export PDF">
                    <span class="material-symbols-outlined text-[16px]">download</span>
                  </button>
                  ${!isPub && isOwner ? `
                    <button class="btn-card-delete p-1.5 rounded-lg text-rose-500 hover:text-rose-700 hover:bg-rose-50 transition-colors" data-id="${cs.id}" data-num="${cs.callSheetNumber}" title="Delete Draft">
                      <span class="material-symbols-outlined text-[16px]">delete</span>
                    </button>
                  ` : ''}
                </div>
              </div>
            </div>
          `;
        }).join('')}
      </div>
      `}
    `;

    container.querySelectorAll('.cs-card').forEach(card => {
      card.onclick = () => {
        const id = card.getAttribute('data-id');
        navigate(`/production/call-sheets?scriptId=${scriptId}&csId=${id}`);
      };
    });

    container.querySelectorAll('.btn-card-export').forEach(btn => {
      btn.onclick = (e) => {
        e.stopPropagation();
        const id = btn.getAttribute('data-id');
        const sheet = sheets.find(s => s.id === id);
        if (sheet) {
          const active = store.state.activeScript || (store.state.scripts || []).find(s => s.id === scriptId);
          exportCallSheetPdf(sheet, {
            title: active?.title || 'Screenplay',
            company: active?.company || 'Production Studio',
            draft: active?.draft || 'Draft 1.0'
          });
          showToast(`Exported Call Sheet #${sheet.callSheetNumber} PDF`);
        }
      };
    });

    container.querySelectorAll('.btn-card-delete').forEach(btn => {
      btn.onclick = async (e) => {
        e.stopPropagation();
        const id = btn.getAttribute('data-id');
        const num = btn.getAttribute('data-num');
        if (!confirm(`Move Call Sheet #${num} to Recycle Bin?`)) return;
        const res = await api.deleteProductionCallSheet(scriptId, id);
        if (res.success) {
          showToast(`Call Sheet #${num} moved to Recycle Bin`);
          await callSheetsBin.refreshBadge();
          attachCallSheetsEvents(navigate, fromParam, scriptParam);
        } else {
          showToast(res.message || 'Failed to delete');
        }
      };
    });
  }
}
