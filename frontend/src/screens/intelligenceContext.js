import { renderHeader } from '../components/header.js';
import { renderBottomNav } from '../components/bottomNav.js';
import { store } from '../state/store.js';
import * as api from '../services/api.js';
import { showToast } from '../components/toast.js';
import { resolveScreenplaySync, resolveAnalysisSync } from '../utils/intelligenceClient.js';
import { computeScreenplayHashSync } from '../engine/screenplayAnalytics.js';
import { startAutoAiModuleAnalysis, ALL_AI_AUDIT_MODULES } from '../utils/autoAiAnalysisRunner.js';
import { readProductionConstraints, writeProductionConstraints, subscribeProductionConstraints, sanitizeShootDays, sanitizeBudgetInr, MAX_SHOOT_DAYS, MAX_BUDGET_INR } from '../utils/productionConstraints.js';
import { isLocalMode } from '../services/dataMode.js';
import { getActiveOwnerScope } from '../utils/aiInsightCache.js';
import { getCanonicalAuthToken } from '../services/aiChatClient.js';

export function renderIntelligenceContextScreen() {
  const scripts = store.state.scripts || [];
  const scriptId = store.state.selectedScriptId || scripts[0]?.id || null;
  const script = scripts.find(s => s.id === scriptId) || null;

  if (!script) {
    return `
      ${renderHeader('Intelligence', 'Context Calibration')}
      <main class="flex-1 flex flex-col relative w-full pt-16 pb-20 bg-surface">
        <div class="flex flex-col items-center justify-center flex-1 max-w-md mx-auto px-4 text-center py-16">
          <div class="w-16 h-16 rounded-2xl bg-blue-50 border border-blue-100 flex items-center justify-center text-blue-600 mb-4">
            <span class="material-symbols-outlined text-3xl">tune</span>
          </div>
          <h2 class="text-xl font-bold text-slate-900 mb-1">No Screenplays Yet</h2>
          <p class="text-xs text-slate-500 mb-6">Create a screenplay in your workspace to calibrate formatting and market runtime standards.</p>
          <a href="/workspace" class="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-xs font-semibold shadow-sm transition-all no-underline">
            <span class="material-symbols-outlined text-[18px]">add</span>
            Go to Workspace
          </a>
        </div>
      </main>
      ${renderBottomNav('intelligence')}
    `;
  }

  const context = script.context || {
    format: script.format || 'Feature',
    industry: script.industry || 'International / Hollywood',
    hours: 2,
    minutes: 0,
    seconds: 0
  };

  return `
    ${renderHeader('Intelligence', 'Context Calibration')}

    <main class="flex-1 flex flex-col relative w-full pt-16 pb-28 bg-surface">
      <div class="flex flex-col w-full max-w-2xl lg:max-w-[1120px] mx-auto px-4 sm:px-6 lg:px-8 pt-2.5 pb-8 space-y-5 fade-in">
        
        <!-- Header Block with Back Navigation -->
        <div class="flex items-center justify-between gap-3">
          <div class="flex items-center gap-2.5 min-w-0">
            <button id="intelligence-context-back-btn" data-scriptora-back="true" data-back-fallback="/intelligence" class="w-8 h-8 rounded-xl bg-slate-100 hover:bg-slate-200/80 text-slate-700 hover:text-slate-900 transition-colors flex items-center justify-center shrink-0 cursor-pointer" aria-label="Back" title="Back">
              <span class="material-symbols-outlined text-[18px]">arrow_back</span>
            </button>
            <div class="flex flex-col min-w-0">
              <h1 class="page-heading font-heading font-bold text-2xl sm:text-3xl text-slate-900 tracking-tight truncate">Context Calibration</h1>
              <p class="text-xs text-slate-500 mt-0.5">Calibrate story analysis</p>
            </div>
          </div>
          <div class="flex items-center gap-1.5 bg-blue-50 border border-blue-100 px-2.5 py-1 rounded-full shadow-xs shrink-0">
            <span class="w-1.5 h-1.5 rounded-full bg-blue-600"></span>
            <span class="text-xs text-blue-700 font-medium truncate max-w-[140px]">${script.title}</span>
          </div>
        </div>

        <!-- Section 1: Project Type Selection -->
        <section class="flex flex-col gap-2">
          <div class="flex items-center justify-between">
            <label class="text-xs font-bold text-slate-700 uppercase tracking-wider">What are you making?</label>
            <span class="text-[11px] text-slate-400">Required</span>
          </div>
          <div class="grid grid-cols-3 gap-2" id="format-picker">
            <button type="button" data-format="Short" class="format-card relative flex flex-col items-center justify-center p-3 rounded-xl ${context.format === 'Short' ? 'bg-blue-50 border-2 border-blue-600' : 'bg-white border border-slate-200'} transition-all cursor-pointer hover:bg-slate-50">
              <div class="w-8 h-8 rounded-full bg-slate-100 flex items-center justify-center mb-1 text-slate-600">
                <span class="material-symbols-outlined text-[18px]">movie</span>
              </div>
              <span class="text-xs font-bold text-slate-900">Short</span>
              <span class="text-[10px] text-slate-500">~15–30m</span>
            </button>

            <button type="button" data-format="Pilot" class="format-card relative flex flex-col items-center justify-center p-3 rounded-xl ${context.format === 'Pilot' ? 'bg-blue-50 border-2 border-blue-600' : 'bg-white border border-slate-200'} transition-all cursor-pointer hover:bg-slate-50">
              <div class="w-8 h-8 rounded-full bg-slate-100 flex items-center justify-center mb-1 text-slate-600">
                <span class="material-symbols-outlined text-[18px]">live_tv</span>
              </div>
              <span class="text-xs font-bold text-slate-900">Pilot</span>
              <span class="text-[10px] text-slate-500">~45–60m</span>
            </button>

            <button type="button" data-format="Feature" class="format-card relative flex flex-col items-center justify-center p-3 rounded-xl ${context.format === 'Feature' ? 'bg-blue-50 border-2 border-blue-600' : 'bg-white border border-slate-200'} transition-all cursor-pointer hover:bg-slate-50">
              <div class="w-8 h-8 rounded-full bg-slate-100 flex items-center justify-center mb-1 text-slate-600">
                <span class="material-symbols-outlined text-[18px]">theaters</span>
              </div>
              <span class="text-xs font-bold text-slate-900">Feature</span>
              <span class="text-[10px] text-slate-500">~90–120m</span>
            </button>
          </div>
        </section>

        <!-- Section 2: Industry / Cinematic Grammar -->
        <section class="flex flex-col gap-2">
          <label class="text-xs font-bold text-slate-700 uppercase tracking-wider">Cinematic Tradition & Grammar</label>
          <div class="relative">
            <select id="industry-select" class="w-full bg-white border border-slate-200 rounded-xl px-3.5 py-2.5 text-xs text-slate-900 outline-none focus:border-blue-600 cursor-pointer appearance-none shadow-xs">
              <option value="International / Hollywood" ${context.industry === 'International / Hollywood' ? 'selected' : ''}>International / Hollywood Standard (3-Act Spec)</option>
              <option value="Tamil Cinema" ${context.industry === 'Tamil Cinema' ? 'selected' : ''}>Tamil Cinema (Interval Block & Dual Peak Structure)</option>
              <option value="Malayalam Cinema" ${context.industry === 'Malayalam Cinema' ? 'selected' : ''}>Malayalam Cinema (Character-driven Realism)</option>
              <option value="Telugu Cinema" ${context.industry === 'Telugu Cinema' ? 'selected' : ''}>Telugu Cinema (Heroic Mythos & Commercial Cadence)</option>
              <option value="Hindi Cinema" ${context.industry === 'Hindi Cinema' ? 'selected' : ''}>Hindi Cinema (Narrative Melodrama & Ensemble)</option>
              <option value="Indie / Festival" ${context.industry === 'Indie / Festival' ? 'selected' : ''}>Indie / Festival (Poetic / Open-ended Form)</option>
            </select>
            <span class="material-symbols-outlined text-slate-400 absolute right-3 top-1/2 -translate-y-1/2 pointer-events-none text-[18px]">expand_more</span>
          </div>
        </section>

        <!-- Section 3: Planned Duration / Runtime -->
        <section class="flex flex-col gap-2">
          <div class="flex items-center justify-between">
            <label class="text-xs font-bold text-slate-700 uppercase tracking-wider">Planned Runtime</label>
            <span class="text-[11px] font-mono text-blue-600 font-semibold" id="pacing-projection">~96 standard script pages</span>
          </div>

          <div class="grid grid-cols-3 gap-3 bg-white p-3.5 rounded-2xl border border-slate-200 shadow-xs">
            <!-- Hours -->
            <div class="flex flex-col items-center gap-1.5">
              <span class="text-[10px] uppercase font-bold text-slate-400">Hours</span>
              <div class="flex items-center gap-1 sm:gap-2">
                <button type="button" class="stepper-btn w-7 h-7 rounded-lg bg-slate-100 hover:bg-slate-200 text-slate-700 flex items-center justify-center text-xs font-bold" data-unit="hr" data-delta="-1">-</button>
                <input type="text" inputmode="numeric" pattern="[0-9]*" maxlength="2" id="val-hr" value="${String(context.hours !== undefined ? context.hours : 1).padStart(2, '0')}" class="font-mono text-base font-bold text-slate-900 w-8 h-7 text-center bg-transparent rounded border border-transparent hover:border-slate-300 focus:border-blue-500 focus:bg-white focus:outline-none focus:ring-1 focus:ring-blue-500 cursor-pointer select-all transition-all" title="Click to edit hours" aria-label="Hours">
                <button type="button" class="stepper-btn w-7 h-7 rounded-lg bg-slate-100 hover:bg-slate-200 text-slate-700 flex items-center justify-center text-xs font-bold" data-unit="hr" data-delta="1">+</button>
              </div>
            </div>

            <!-- Minutes -->
            <div class="flex flex-col items-center gap-1.5">
              <span class="text-[10px] uppercase font-bold text-slate-400">Minutes</span>
              <div class="flex items-center gap-1 sm:gap-2">
                <button type="button" class="stepper-btn w-7 h-7 rounded-lg bg-slate-100 hover:bg-slate-200 text-slate-700 flex items-center justify-center text-xs font-bold" data-unit="min" data-delta="-1">-</button>
                <input type="text" inputmode="numeric" pattern="[0-9]*" maxlength="2" id="val-min" value="${String(context.minutes !== undefined ? context.minutes : 36).padStart(2, '0')}" class="font-mono text-base font-bold text-slate-900 w-8 h-7 text-center bg-transparent rounded border border-transparent hover:border-slate-300 focus:border-blue-500 focus:bg-white focus:outline-none focus:ring-1 focus:ring-blue-500 cursor-pointer select-all transition-all" title="Click to edit minutes" aria-label="Minutes">
                <button type="button" class="stepper-btn w-7 h-7 rounded-lg bg-slate-100 hover:bg-slate-200 text-slate-700 flex items-center justify-center text-xs font-bold" data-unit="min" data-delta="1">+</button>
              </div>
            </div>

            <!-- Seconds -->
            <div class="flex flex-col items-center gap-1.5">
              <span class="text-[10px] uppercase font-bold text-slate-400">Seconds</span>
              <div class="flex items-center gap-1 sm:gap-2">
                <button type="button" class="stepper-btn w-7 h-7 rounded-lg bg-slate-100 hover:bg-slate-200 text-slate-700 flex items-center justify-center text-xs font-bold" data-unit="sec" data-delta="-1">-</button>
                <input type="text" inputmode="numeric" pattern="[0-9]*" maxlength="2" id="val-sec" value="${String(context.seconds !== undefined ? context.seconds : 0).padStart(2, '0')}" class="font-mono text-base font-bold text-slate-900 w-8 h-7 text-center bg-transparent rounded border border-transparent hover:border-slate-300 focus:border-blue-500 focus:bg-white focus:outline-none focus:ring-1 focus:ring-blue-500 cursor-pointer select-all transition-all" title="Click to edit seconds" aria-label="Seconds">
                <button type="button" class="stepper-btn w-7 h-7 rounded-lg bg-slate-100 hover:bg-slate-200 text-slate-700 flex items-center justify-center text-xs font-bold" data-unit="sec" data-delta="1">+</button>
              </div>
            </div>
          </div>
        </section>

        <!-- Section 4: Production Planning Constraints (compact blue section, horizontally aligned) -->
        <section class="flex flex-col gap-2 bg-blue-50/70 border border-blue-200/80 rounded-2xl p-3.5" id="ctx-production-section">
          <label class="text-xs font-bold text-blue-900 uppercase tracking-wider">Production</label>
          <p class="text-[11px] text-blue-900/75 leading-snug">Leave these fields blank to automatically assess production planning using screenplay details and extracted production elements. Enter your actual values to include schedule and budget feasibility.</p>
          <div class="grid grid-cols-2 gap-2.5 items-end">
            <label class="flex flex-col gap-1 min-w-0">
              <span class="text-[11px] font-semibold text-blue-900/90 leading-tight truncate">Shoot Days (Optional)</span>
              <input id="ctx-shoot-days-input" type="text" inputmode="numeric" pattern="[0-9]*" autocomplete="off" placeholder="Optional" value="${(() => {
                const spInit = resolveScreenplaySync(scriptId);
                const revInit = spInit && Array.isArray(spInit.scenes) ? computeScreenplayHashSync(spInit) : 'default';
                const c = readProductionConstraints({ ownerId: getActiveOwnerScope(store), scriptId, revisionHash: revInit });
                return c.shootDays !== null && c.shootDays !== undefined ? String(c.shootDays) : '';
              })()}" class="w-full h-9 min-w-0 px-3 rounded-lg bg-white border border-blue-200/90 text-xs font-medium text-slate-900 placeholder:text-slate-400 focus:outline-none focus:border-blue-600 focus:ring-1 focus:ring-blue-500/30 transition-all shadow-2xs" aria-label="Shoot Days (Optional)" />
            </label>
            <label class="flex flex-col gap-1 min-w-0">
              <span class="text-[11px] font-semibold text-blue-900/90 leading-tight truncate">Available Budget (₹) (Optional)</span>
              <div class="relative flex items-center w-full min-w-0">
                <span class="absolute left-3 text-xs font-semibold text-blue-700 pointer-events-none">₹</span>
                <input id="ctx-budget-inr-input" type="text" inputmode="numeric" pattern="[0-9]*" autocomplete="off" placeholder="Optional" value="${(() => {
                  const spInit = resolveScreenplaySync(scriptId);
                  const revInit = spInit && Array.isArray(spInit.scenes) ? computeScreenplayHashSync(spInit) : 'default';
                  const c = readProductionConstraints({ ownerId: getActiveOwnerScope(store), scriptId, revisionHash: revInit });
                  return c.budgetInr !== null && c.budgetInr !== undefined ? String(c.budgetInr) : '';
                })()}" class="w-full h-9 min-w-0 pl-6 pr-3 rounded-lg bg-white border border-blue-200/90 text-xs font-medium text-slate-900 placeholder:text-slate-400 focus:outline-none focus:border-blue-600 focus:ring-1 focus:ring-blue-500/30 transition-all shadow-2xs" aria-label="Available Budget (₹) (Optional)" />
              </div>
            </label>
          </div>
        </section>

        <!-- Proceed to Analysis Action Button -->
        <div class="pt-1.5">
          <button type="button" id="btn-submit-context" class="w-full h-11 rounded-xl bg-blue-600 hover:bg-blue-700 active:scale-[0.99] transition-all text-white font-medium text-xs sm:text-sm flex items-center justify-center gap-2 shadow-xs cursor-pointer">
            <span class="truncate font-semibold">Calibrate & Proceed to Analysis</span>
            <span class="material-symbols-outlined text-[16px]">arrow_forward</span>
          </button>
        </div>

      </div>

    </main>

    ${renderBottomNav('intelligence')}
  `;
}

export function attachIntelligenceContextEvents(navigate) {
  const scripts = store.state.scripts || [];
  const scriptId = store.state.selectedScriptId || scripts[0]?.id || null;
  const script = scripts.find(s => s.id === scriptId) || {};
  const context = script.context || {};
  let selectedFormat = context.format || script.format || 'Feature';
  let hours = context.hours !== undefined ? context.hours : 1;
  let minutes = context.minutes !== undefined ? context.minutes : 36;
  let seconds = context.seconds !== undefined ? context.seconds : 0;

  // Format cards selection
  document.querySelectorAll('.format-card').forEach(btn => {
    btn.onclick = () => {
      selectedFormat = btn.getAttribute('data-format');
      document.querySelectorAll('.format-card').forEach(b => {
        b.className = "format-card relative flex flex-col items-center justify-center p-3 rounded-xl bg-white border border-slate-200 transition-all cursor-pointer hover:bg-slate-50";
      });
      btn.className = "format-card relative flex flex-col items-center justify-center p-3 rounded-xl bg-blue-50 border-2 border-blue-600 transition-all cursor-pointer";

      if (selectedFormat === 'Short') {
        hours = 0; minutes = 25; seconds = 0;
      } else if (selectedFormat === 'Pilot') {
        hours = 0; minutes = 50; seconds = 30;
      } else {
        hours = 1; minutes = 45; seconds = 0;
      }
      updateDuration();
    };
  });

  function updateDuration() {
    const pad = (n) => String(n).padStart(2, '0');
    const hrEl = document.getElementById('val-hr');
    const minEl = document.getElementById('val-min');
    const secEl = document.getElementById('val-sec');

    if (hrEl) hrEl.value = pad(hours);
    if (minEl) minEl.value = pad(minutes);
    if (secEl) secEl.value = pad(seconds);

    const totalMinutes = (hours * 60) + minutes + Math.round(seconds / 60);
    const proj = document.getElementById('pacing-projection');
    if (proj) proj.textContent = `~${totalMinutes} standard script pages`;
  }

  // Steppers: EXACTLY ±1 per press, bounded clock style: Hours 00-09, Minutes 00-59, Seconds 00-59
  document.querySelectorAll('.stepper-btn').forEach(btn => {
    btn.onclick = () => {
      const unit = btn.getAttribute('data-unit');
      const delta = parseInt(btn.getAttribute('data-delta'), 10) || 0;
      if (unit === 'hr') hours = Math.max(0, Math.min(9, hours + delta));
      if (unit === 'min') minutes = Math.max(0, Math.min(59, minutes + delta));
      if (unit === 'sec') seconds = Math.max(0, Math.min(59, seconds + delta));
      updateDuration();
    };
  });

  // Direct numeric input editing for Hours, Minutes, Seconds
  const timeInputs = [
    { id: 'val-hr', max: 9, get: () => hours, set: (v) => { hours = v; } },
    { id: 'val-min', max: 59, get: () => minutes, set: (v) => { minutes = v; } },
    { id: 'val-sec', max: 59, get: () => seconds, set: (v) => { seconds = v; } }
  ];

  timeInputs.forEach(({ id, max, set, get }) => {
    const input = document.getElementById(id);
    if (!input) return;

    input.onfocus = () => {
      input.select();
    };

    input.oninput = () => {
      let raw = input.value.replace(/\D/g, '');
      if (raw === '') {
        set(0);
      } else {
        let num = parseInt(raw, 10);
        if (isNaN(num)) num = 0;
        if (num > max) {
          num = max;
          input.value = String(num);
        } else {
          input.value = raw.slice(0, 2);
        }
        set(num);
      }
      const totalMinutes = (hours * 60) + minutes + Math.round(seconds / 60);
      const proj = document.getElementById('pacing-projection');
      if (proj) proj.textContent = `~${totalMinutes} standard script pages`;
    };

    input.onblur = () => {
      let raw = input.value.replace(/\D/g, '');
      let num = parseInt(raw, 10);
      if (isNaN(num)) num = 0;
      num = Math.max(0, Math.min(max, num));
      set(num);
      input.value = String(num).padStart(2, '0');
      updateDuration();
    };

    input.onkeydown = (e) => {
      if (e.key === 'Enter') {
        input.blur();
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        const current = get();
        const next = Math.min(max, current + 1);
        set(next);
        input.value = String(next).padStart(2, '0');
        updateDuration();
      } else if (e.key === 'ArrowDown') {
        e.preventDefault();
        const current = get();
        const next = Math.max(0, current - 1);
        set(next);
        input.value = String(next).padStart(2, '0');
        updateDuration();
      }
    };
  });

  // Bidirectional Calibration <-> Production live synchronization
  const ctxDaysInput = document.getElementById('ctx-shoot-days-input');
  const ctxBudgetInput = document.getElementById('ctx-budget-inr-input');
  const ctxOwnerId = getActiveOwnerScope(store);
  const ctxSpNow = resolveScreenplaySync(scriptId);
  const ctxRevHash = ctxSpNow && Array.isArray(ctxSpNow.scenes) ? computeScreenplayHashSync(ctxSpNow) : 'default';
  let ctxDaysDirty = false;
  let ctxBudgetDirty = false;
  let ctxSaveSeq = 0;
  const ctxMountToken = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  window.__scriptoraCtxMountToken = ctxMountToken;
  const isCtxStillActive = () => (
    window.__scriptoraCtxMountToken === ctxMountToken &&
    Boolean(document.getElementById('ctx-production-section'))
  );

  const syncCtxFieldFromStore = (c) => {
    if (!c) return;
    if (!ctxDaysDirty && ctxDaysInput) {
      ctxDaysInput.value = c.shootDays !== null && c.shootDays !== undefined ? String(c.shootDays) : '';
    }
    if (!ctxBudgetDirty && ctxBudgetInput) {
      ctxBudgetInput.value = c.budgetInr !== null && c.budgetInr !== undefined ? String(c.budgetInr) : '';
    }
  };

  // Subscribe to updates originating from Production screen
  if (window.__scriptoraCtxConstraintsUnsub) {
    try { window.__scriptoraCtxConstraintsUnsub(); } catch (_) {}
  }
  window.__scriptoraCtxConstraintsUnsub = subscribeProductionConstraints((detail) => {
    if (!isCtxStillActive()) return;
    if (detail.source === 'calibration') return;
    if (detail.scriptId !== scriptId || detail.revisionHash !== ctxRevHash || detail.ownerId !== ctxOwnerId) return;
    ctxDaysDirty = false;
    ctxBudgetDirty = false;
    syncCtxFieldFromStore(detail.constraints);
  });

  // Hydrate latest canonical constraints from backend on Calibration mount
  if (!isLocalMode() && ctxRevHash && ctxRevHash !== 'default') {
    api.fetchProductionConstraints(scriptId, ctxRevHash).then((res) => {
      if (!isCtxStillActive() || !res?.constraints) return;
      const c = res.constraints;
      const srvDays = sanitizeShootDays(c.shootDays, MAX_SHOOT_DAYS);
      const srvBudget = sanitizeBudgetInr(c.budgetInr, MAX_BUDGET_INR);
      writeProductionConstraints({
        ownerId: ctxOwnerId,
        scriptId,
        revisionHash: ctxRevHash,
        shootDays: srvDays,
        budgetInr: srvBudget,
        estimatedRequiredDays: c.estimatedRequiredDays ?? null,
        estimatedTotalCostInr: c.estimatedTotalCostInr ?? null,
        updatedAt: c.updatedAt || undefined,
        status: c.status || 'SAVED',
        source: 'hydration',
        emitEvent: false,
      });
      syncCtxFieldFromStore({ shootDays: srvDays, budgetInr: srvBudget });
    }).catch(() => {});
  }

  const persistCtxLive = (patch) => {
    if (!ctxRevHash || ctxRevHash === 'default') return;
    const saved = writeProductionConstraints({
      ownerId: ctxOwnerId,
      scriptId,
      revisionHash: ctxRevHash,
      ...patch,
      source: 'calibration',
      emitEvent: true,
    });
    if (!isLocalMode()) {
      const seq = ++ctxSaveSeq;
      api.saveProductionConstraintsRemote(scriptId, {
        revisionHash: ctxRevHash,
        ...patch,
        markApplied: false,
      }).then((remote) => {
        if (seq !== ctxSaveSeq || !isCtxStillActive() || !remote?.constraints) return;
        writeProductionConstraints({
          ownerId: ctxOwnerId,
          scriptId,
          revisionHash: ctxRevHash,
          shootDays: remote.constraints.shootDays,
          budgetInr: remote.constraints.budgetInr,
          estimatedRequiredDays: remote.constraints.estimatedRequiredDays,
          estimatedTotalCostInr: remote.constraints.estimatedTotalCostInr,
          updatedAt: remote.constraints.updatedAt,
          status: remote.constraints.status,
          source: 'calibration',
          emitEvent: false,
        });
      }).catch(() => {
        // Keep local user input intact on transient save error
      });
    }
    return saved;
  };

  if (ctxDaysInput) {
    ctxDaysInput.oninput = () => {
      ctxDaysDirty = true;
      const digitsOnly = String(ctxDaysInput.value || '').replace(/[^0-9]/g, '');
      const cleanVal = sanitizeShootDays(digitsOnly, MAX_SHOOT_DAYS);
      ctxDaysInput.value = digitsOnly === '' ? '' : (cleanVal !== null ? String(cleanVal) : digitsOnly);
      persistCtxLive({ shootDays: cleanVal });
    };
  }
  if (ctxBudgetInput) {
    ctxBudgetInput.oninput = () => {
      ctxBudgetDirty = true;
      const digitsOnly = String(ctxBudgetInput.value || '').replace(/[^0-9]/g, '');
      const cleanVal = sanitizeBudgetInr(digitsOnly, MAX_BUDGET_INR);
      ctxBudgetInput.value = digitsOnly === '' ? '' : (cleanVal !== null ? String(cleanVal) : digitsOnly);
      persistCtxLive({ budgetInr: cleanVal });
    };
  }

  // Submit
  const submitBtn = document.getElementById('btn-submit-context');
  if (submitBtn) {
    submitBtn.onclick = async () => {
      const industry = document.getElementById('industry-select')?.value || 'International / Hollywood';
      submitBtn.innerHTML = `<span class="material-symbols-outlined text-[16px] animate-spin">progress_activity</span><span>Calibrating SCRIPTORA...</span>`;
      submitBtn.disabled = true;

      const pad = (n) => String(n).padStart(2, '0');
      const contextData = {
        format: selectedFormat,
        industry,
        hours,
        minutes,
        seconds,
        plannedDuration: `${pad(hours)}:${pad(minutes)}:${pad(seconds)}`
      };

      await api.updateIntelligenceContext(scriptId, contextData);
      // Persist Production constraints (preserving 0 and null, never wiping existing optional estimates) & kick off sequential AI pipeline
      try {
        const spNow = resolveScreenplaySync(scriptId);
        const scrNow = store.state.scripts?.find(s => s.id === scriptId) || null;
        const computedHash = spNow && Array.isArray(spNow.scenes) ? computeScreenplayHashSync(spNow) : null;
        const rawDays = document.getElementById('ctx-shoot-days-input')?.value;
        const rawBudget = document.getElementById('ctx-budget-inr-input')?.value;
        const cleanDays = sanitizeShootDays(rawDays, MAX_SHOOT_DAYS);
        const cleanBudget = sanitizeBudgetInr(rawBudget, MAX_BUDGET_INR);
        if (computedHash && computedHash !== 'default') {
          writeProductionConstraints({
            ownerId: getActiveOwnerScope(store),
            scriptId,
            revisionHash: computedHash,
            shootDays: cleanDays,
            budgetInr: cleanBudget,
            source: 'calibration',
            emitEvent: true,
          });
          if (!isLocalMode()) {
            await api.saveProductionConstraintsRemote(scriptId, {
              revisionHash: computedHash,
              shootDays: cleanDays,
              budgetInr: cleanBudget,
              markApplied: false,
            }).catch(() => {});
          }
          startAutoAiModuleAnalysis({
            store,
            scriptId,
            script: scrNow,
            clientRevisionHash: computedHash,
            modules: ALL_AI_AUDIT_MODULES,
            token: getCanonicalAuthToken(),
          });
        } else {
          showToast('Could not determine screenplay revision; open a screenplay to run AI analysis.', 'warning');
        }
      } catch (_) {}
      showToast('Narrative parameters calibrated');
      navigate('/intelligence/dashboard');
    };
  }
}
