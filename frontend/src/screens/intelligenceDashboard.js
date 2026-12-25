import { renderHeader } from '../components/header.js';
import { renderBottomNav } from '../components/bottomNav.js';
import { store } from '../state/store.js';
import * as api from '../services/api.js';
import { showToast } from '../components/toast.js';
import { openModal, closeModal } from '../utils/popupPosition.js';
import { resolveScreenplaySync, resolveAnalysisSync } from '../utils/intelligenceClient.js';
import { sendAiChatMessage, getCanonicalAuthToken } from '../services/aiChatClient.js';
import { ensureUnifiedAiConsent } from '../services/intelligenceRagClient.js';
import { isLocalMode } from '../services/dataMode.js';
import { readCachedAiInsight as readPersistentAiInsight, readServerAiSummary, hydrateServerAiCacheSummary, getActiveOwnerScope } from '../utils/aiInsightCache.js';
import { ALL_AI_AUDIT_MODULES, getAutoAiModuleStatus, isModuleComplete, startAutoAiModuleAnalysis, retrySingleAutoAiModule } from '../utils/autoAiAnalysisRunner.js';

function formatVectorBadge(statusObj) {
  if (!statusObj || statusObj.supported === false) {
    return '<span class="text-[9px] font-semibold px-1.5 py-0.5 rounded bg-slate-100 text-slate-500 border border-slate-200">Not Evaluated</span>';
  }
  if (statusObj.supported === 'llm') {
    return '<span class="text-[9px] font-semibold px-1.5 py-0.5 rounded bg-blue-50 text-blue-700 border border-blue-200">LLM-Assisted</span>';
  }
  if (statusObj.supported === 'partial') {
    return '<span class="text-[9px] font-semibold px-1.5 py-0.5 rounded bg-amber-50 text-amber-700 border border-amber-200">Descriptive</span>';
  }
  return '<span class="text-[9px] font-semibold px-1.5 py-0.5 rounded bg-emerald-50 text-emerald-700 border border-emerald-200">Evaluated</span>';
}

export function renderIntelligenceDashboardScreen() {
  const scripts = store.state.scripts || [];
  const scriptId = store.state.selectedScriptId || scripts[0]?.id || null;
  const script = scripts.find(s => s.id === scriptId) || null;

  if (!script) {
    return `
      ${renderHeader('Intelligence', 'Overview')}
      <main class="flex-1 flex flex-col relative w-full pt-16 pb-20 bg-surface">
        <div class="flex flex-col items-center justify-center flex-1 max-w-md mx-auto px-4 text-center py-16">
          <div class="w-16 h-16 rounded-2xl bg-blue-50 border border-blue-100 flex items-center justify-center text-blue-600 mb-4">
            <span class="material-symbols-outlined text-3xl">insights</span>
          </div>
          <h2 class="text-xl font-bold text-slate-900 mb-1">No Screenplays Yet</h2>
          <p class="text-xs text-slate-500 mb-6">Create or import a screenplay in your workspace to compute live deterministic screenplay telemetry.</p>
          <a href="/workspace" class="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-xs font-semibold shadow-sm transition-all no-underline">
            <span class="material-symbols-outlined text-[18px]">add</span>
            Go to Workspace
          </a>
        </div>
      </main>
      ${renderBottomNav('intelligence')}
    `;
  }

  const screenplay = resolveScreenplaySync(scriptId);
  const analysis = resolveAnalysisSync(script, screenplay);
  const scores = analysis?.scores || { overall: 0 };
  const summary = analysis?.summary || {};
  const metrics = analysis?.metrics || {};
  const telemetry = analysis?.telemetry || {};
  const vStatus = analysis?.vectorStatus || {};
  const evalCov = analysis?.evaluationCoverage || {};
  const ie = metrics.interiorExteriorDistribution || {};
  const dn = metrics.dayNightDistribution || {};
  const hasContent = (summary.wordCount || 0) > 0;
  const overallDisplay = hasContent && scores.overall !== null && scores.overall !== undefined ? scores.overall : (hasContent ? '—' : 0);
  const evalCount = analysis?.scoreCoverage?.evaluatedCount ?? 0;

  const ownerId = getActiveOwnerScope(store);
  const readCachedAiScore = (moduleKey) => {
    const clientRevHash = analysis?.contentSha256 || 'default';
    const localRec = readPersistentAiInsight({ ownerId, scriptId, moduleKey, clientRevisionHash: clientRevHash });
    if (localRec && isModuleComplete(moduleKey, localRec) && typeof localRec.score === 'number' && Number.isFinite(localRec.score)) {
      return Math.round(localRec.score);
    }
    // Never accept a summary-only server cache record as proof of a completed audit.
    const srv = readServerAiSummary({ ownerId, scriptId, clientRevisionHash: clientRevHash });
    const srvRec = srv && srv[moduleKey];
    if (srvRec && isModuleComplete(moduleKey, srvRec) && typeof srvRec.score === 'number' && Number.isFinite(srvRec.score)) {
      return Math.round(srvRec.score);
    }
    return null;
  };

  const categories = [
    { name: 'Pacing', key: 'pacing', rubricKey: 'pacing', score: hasContent ? (scores.pacing ?? null) : null, status: vStatus.pacing, icon: 'speed', isAiModule: false },
    { name: 'Dialogue', key: 'dialogue', rubricKey: 'dialogue', score: hasContent ? (scores.dialogue ?? null) : null, status: vStatus.dialogue, icon: 'chat', isAiModule: false },
    { name: 'Formatting', key: 'formatting', rubricKey: 'formatting', score: hasContent ? (scores.formatting ?? null) : null, status: vStatus.formatting, icon: 'rule', isAiModule: false },
    { name: 'Continuity', key: 'continuity', rubricKey: 'continuity', score: hasContent ? (scores.continuity ?? null) : null, status: vStatus.continuity, icon: 'linear_scale', isAiModule: false },
    { name: 'Production', key: 'production', rubricKey: 'production', score: hasContent ? (scores.production ?? null) : null, status: vStatus.production, icon: 'movie_creation', isAiModule: false },
    { name: 'Character Presence', key: 'character-arc', rubricKey: 'characterArc', score: hasContent ? (scores.characterArc ?? null) : null, status: vStatus.characterArc, icon: 'alt_route', isAiModule: false },
    { name: 'Segment Balance', key: 'story-structure', rubricKey: 'storyStructure', score: hasContent ? (scores.storyStructure ?? null) : null, status: vStatus.storyStructure, icon: 'account_tree', isAiModule: false },
    { name: 'Emotion', key: 'emotion', rubricKey: 'emotion', score: hasContent ? readCachedAiScore('emotion') : null, status: vStatus.emotion, icon: 'favorite', isAiModule: true },
    { name: 'Theme', key: 'theme', rubricKey: 'theme', score: hasContent ? readCachedAiScore('theme') : null, status: vStatus.theme, icon: 'lightbulb', isAiModule: true },
    { name: 'Cinema', key: 'cinema', rubricKey: 'cinema', score: hasContent ? readCachedAiScore('cinema') : null, status: vStatus.cinema, icon: 'videocam', isAiModule: true }
  ];

  return `
    ${renderHeader('Intelligence', 'Script Analysis')}

    <main class="flex-1 flex flex-col relative w-full pt-16 pb-24 bg-surface">
      <div class="scriptora-container pt-2.5 pb-8 space-y-4 fade-in">

        <!-- Section Title & Telemetry Header -->
        <div class="flex flex-wrap items-center justify-between gap-2">
          <div class="flex items-center gap-2.5 min-w-0">
            <button id="intelligence-dashboard-back-btn" data-scriptora-back="true" data-back-fallback="/intelligence/context" class="w-8 h-8 rounded-xl bg-slate-100 hover:bg-slate-200/80 text-slate-700 hover:text-slate-900 transition-colors flex items-center justify-center shrink-0 cursor-pointer" aria-label="Back" title="Back">
              <span class="material-symbols-outlined text-[18px]">arrow_back</span>
            </button>
            <div class="flex flex-col min-w-0">
              <h1 class="page-heading font-heading font-bold text-2xl sm:text-3xl text-slate-900 tracking-tight truncate">Intelligence</h1>
              <p class="text-xs text-slate-500 mt-0.5">Script metrics & diagnostics</p>
            </div>
          </div>
          <button id="btn-scoring-help" type="button" class="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-xs font-medium bg-white text-slate-600 hover:text-blue-700 hover:border-blue-200 border border-slate-200 shrink-0 cursor-pointer transition-colors" title="How scoring works">
            <span class="material-symbols-outlined text-[15px] text-blue-600">visibility</span>
            <span>How Scoring Works</span>
          </button>
        </div>

        <!-- 1. Script Title Card -->
        <div class="bg-slate-50 border border-slate-200/80 rounded-2xl p-4 shadow-xs flex flex-col">
          <div class="flex items-center justify-between">
            <span class="px-2 py-0.5 rounded text-[10px] font-bold tracking-wide uppercase bg-blue-100/80 text-blue-700 font-heading">ACTIVE PROJECT</span>
            <button class="flex items-center gap-1 text-xs text-slate-500 hover:text-slate-800 transition-colors" id="script-selector-trigger" type="button">
              <span class="material-symbols-outlined text-[15px]">schedule</span>
              <span>${script.updated || 'Recently updated'}</span>
              <span class="material-symbols-outlined text-[15px] text-slate-400">unfold_more</span>
            </button>
          </div>
          <div class="mt-2 min-w-0">
            <h2 class="text-lg font-bold text-slate-900 font-heading break-words">${script.title}</h2>
            <p class="text-xs text-slate-500 mt-0.5 break-words" id="dash-script-meta">${script.draft || 'Draft 1.0'} · ${script.format || 'Feature'} · ${analysis?.script?.pages || script.pages || 1} pages · ${summary.scenesCount || 0} scenes · ${summary.wordCount || 0} words</p>
          </div>

          <!-- Measured Screenplay Facts Strip -->
          <div class="grid grid-cols-2 sm:grid-cols-4 gap-2 mt-3 pt-3 border-t border-slate-200/70 text-center" id="dash-measured-facts">
            <div class="bg-white rounded-xl p-2 border border-slate-200/60">
              <span class="block text-[10px] font-semibold uppercase text-slate-400">Scenes</span>
              <span class="font-mono font-bold text-sm text-slate-900">${metrics.totalScenes || 0}</span>
            </div>
            <div class="bg-white rounded-xl p-2 border border-slate-200/60">
              <span class="block text-[10px] font-semibold uppercase text-slate-400">Characters</span>
              <span class="font-mono font-bold text-sm text-slate-900">${metrics.uniqueCharacters || 0}</span>
            </div>
            <div class="bg-white rounded-xl p-2 border border-slate-200/60">
              <span class="block text-[10px] font-semibold uppercase text-slate-400">D:A Ratio</span>
              <span class="font-mono font-bold text-sm text-slate-900">${hasContent ? (telemetry.dialogueToActionRatio ?? 0) : '0'}</span>
            </div>
            <div class="bg-white rounded-xl p-2 border border-slate-200/60">
              <span class="block text-[10px] font-semibold uppercase text-slate-400">INT / EXT</span>
              <span class="font-mono font-bold text-sm text-slate-900">${ie.INT || 0} / ${ie.EXT || 0}</span>
            </div>
          </div>
        </div>

        <!-- 2. Deterministic Query Box & Brief Generators -->
        <div class="flex flex-col gap-2.5">
          <div class="relative flex items-center bg-white border border-slate-200 rounded-xl px-3 py-2 shadow-xs focus-within:border-blue-600 transition-colors">
            <span class="material-symbols-outlined text-[19px] text-blue-600 shrink-0 mr-2">query_stats</span>
            <input class="flex-1 bg-transparent text-xs sm:text-sm text-slate-900 placeholder:text-slate-400 focus:outline-none min-w-0" id="ai-query-input" placeholder="Query measured stats, pacing, dialogue, formatting, or Scene N..." type="text">
            <button aria-label="Send" class="w-7 h-7 rounded-lg bg-blue-600 text-white flex items-center justify-center shrink-0 hover:bg-blue-700 active:scale-95 transition-all ml-1.5" id="ai-query-submit" type="button">
              <span class="material-symbols-outlined text-[16px]">arrow_forward</span>
            </button>
          </div>

          <div class="grid grid-cols-1 sm:grid-cols-2 gap-2">
            <button class="w-full py-1.5 px-3 bg-white hover:bg-slate-50 border border-slate-200 active:scale-[0.99] rounded-full text-xs font-medium text-slate-700 flex items-center justify-center gap-1.5 transition-colors shadow-xs" id="btn-gen-logline" type="button">
              <span class="material-symbols-outlined text-[15px] text-blue-600 shrink-0">description</span>
              <span>Generate Logline</span>
            </button>
            <button class="w-full py-1.5 px-3 bg-white hover:bg-slate-50 border border-slate-200 active:scale-[0.99] rounded-full text-xs font-medium text-slate-700 flex items-center justify-center gap-1.5 transition-colors shadow-xs" id="btn-gen-synopsis" type="button">
              <span class="material-symbols-outlined text-[15px] text-blue-600 shrink-0">summarize</span>
              <span>Generate Synopsis</span>
            </button>
          </div>

          <!-- Query / Brief Output Container -->
          <div class="hidden bg-white border border-blue-100 rounded-xl p-3.5 shadow-xs transition-all flex flex-col gap-2" id="ai-generated-container">
            <div class="flex items-center justify-between gap-2 pb-1.5 border-b border-slate-100">
              <div class="flex items-center gap-2 min-w-0">
                <span class="material-symbols-outlined text-[17px] text-blue-600 shrink-0">analytics</span>
                <span class="text-xs font-bold uppercase tracking-wider text-slate-700 font-heading truncate" id="ai-generated-title">Logline</span>
              </div>
              <div class="flex items-center gap-1.5 shrink-0">
                <button class="hidden inline-flex items-center justify-center text-slate-600 hover:text-blue-700 px-2 py-1 rounded-lg bg-slate-50 border border-slate-200 text-[11px] font-medium cursor-pointer" id="ai-regen-btn" type="button" title="Regenerate">Regenerate</button>
                <button class="hidden inline-flex items-center justify-center text-slate-600 hover:text-blue-700 px-2 py-1 rounded-lg bg-slate-50 border border-slate-200 text-[11px] font-medium cursor-pointer" id="ai-edit-btn" type="button" title="Edit">Edit</button>
                <button class="hidden inline-flex items-center justify-center text-white bg-blue-600 hover:bg-blue-700 px-2 py-1 rounded-lg text-[11px] font-medium cursor-pointer" id="ai-save-btn" type="button" title="Save">Save</button>
                <button class="inline-flex items-center justify-center text-blue-600 hover:text-blue-700 p-1.5 rounded-lg bg-blue-50 border border-blue-100 cursor-pointer" id="ai-copy-btn" type="button" aria-label="Copy" title="Copy">
                  <span class="material-symbols-outlined text-[15px]" id="ai-copy-icon">content_copy</span>
                </button>
                <button aria-label="Dismiss" class="text-slate-400 hover:text-slate-600 p-0.5 rounded" id="ai-close-btn" type="button">
                  <span class="material-symbols-outlined text-[16px]">close</span>
                </button>
              </div>
            </div>
            <p class="text-xs text-slate-600 leading-relaxed whitespace-pre-wrap" id="ai-generated-body"></p>
            <textarea id="ai-edit-textarea" rows="3" class="hidden w-full text-xs text-slate-800 bg-slate-50 border border-slate-200 rounded-lg p-2.5 focus:outline-none focus:border-blue-600 resize-y leading-relaxed"></textarea>
          </div>
        </div>

        <!-- 3. Deterministic Telemetry Index Card -->
        <div class="bg-white rounded-2xl border border-slate-200/80 p-4 shadow-xs flex flex-col gap-4">
          <div class="flex items-center justify-between border-b border-slate-100 pb-2.5">
            <h2 class="text-sm sm:text-base font-bold text-slate-900 font-heading tracking-tight">Intelligence Overview</h2>
          </div>

          <div class="flex items-center gap-4 p-4 rounded-xl bg-slate-50 border border-slate-100">
            <div class="relative w-20 h-20 shrink-0 flex items-center justify-center">
              <svg class="w-full h-full -rotate-90" viewBox="0 0 72 72">
                <circle class="text-slate-200" cx="36" cy="36" fill="none" r="30" stroke="currentColor" stroke-width="6"></circle>
                <circle id="dash-overall-ring" class="text-blue-600" cx="36" cy="36" fill="none" r="30" stroke="currentColor" stroke-dasharray="188.5" stroke-dashoffset="${(188.5 - (188.5 * Math.min(100, Math.max(0, Number(overallDisplay) || 0))) / 100).toFixed(1)}" stroke-linecap="round" stroke-width="6"></circle>
              </svg>
              <div class="absolute flex flex-col items-center justify-center">
                <span id="dash-overall-value" class="text-2xl font-bold text-slate-900 leading-none tracking-tight font-heading">${overallDisplay}</span>
                <span class="text-[10px] uppercase font-semibold text-slate-400 leading-none mt-1">/100</span>
              </div>
            </div>
            <div class="flex flex-col min-w-0 flex-1">
              <div class="flex items-center gap-1.5">
                <span class="text-base font-bold text-slate-900 font-heading">Structural Coverage</span>
                <span class="material-symbols-outlined text-emerald-600 text-[17px]">verified</span>
              </div>
              <p id="dash-overall-summary" class="text-xs text-slate-500 mt-1 leading-relaxed">
                ${hasContent
                  ? `Deterministic Structural Coverage Index: Scene depth (${summary.scenesCount ?? metrics.totalScenes ?? 0}/12), Word depth (${summary.wordCount ?? metrics.totalWords ?? 0}/1500), P2 Formatting (${scores.formatting ?? 0}%), Continuity (${scores.continuity ?? 0}%). ${dn.DAY || 0} Day · ${dn.NIGHT || 0} Night scenes.`
                  : 'Author or expand screenplay scenes in the Editor to compute real screenplay telemetry (no fabricated baseline scores).'}
              </p>
            </div>
          </div>

          <!-- Transparent Category Indicators -->
          <div class="flex flex-col divide-y divide-slate-100" id="dash-category-list">
            ${categories.map(m => {
              // Dialogue is deterministic — only Emotion, Theme, Cinema, and Continuity run AI audits
              const hasAiAudit = m.isAiModule || m.key === 'continuity';
              const liveState = hasAiAudit && hasContent
                ? getAutoAiModuleStatus({ ownerId, scriptId, clientRevisionHash: analysis?.contentSha256 || 'default', moduleKey: m.key })
                : null;
              const isLoadingAi = m.isAiModule && liveState?.status === 'loading';
              const isLoadingAudit = !m.isAiModule && hasAiAudit && liveState?.status === 'loading';
              const isErrorAi = hasAiAudit && (liveState?.status === 'error' || liveState?.status === 'consent_required');
              const cov = m.isAiModule ? null : (evalCov[m.rubricKey] || null);
              const covStatus = cov?.evaluation_status || null;
              const isContinuityComplete = m.key === 'continuity' && liveState?.status === 'ready';
              const aiContScore = isContinuityComplete && typeof liveState?.result?.score === 'number' && Number.isFinite(liveState.result.score)
                ? Math.round(liveState.result.score)
                : null;
              const isPartialCov = !isContinuityComplete && covStatus === 'PARTIALLY_EVALUATED' && (cov?.coverage_percentage ?? 0) < 100;
              const isUnscoredCov = !isContinuityComplete && (isPartialCov || covStatus === 'NOT_EVALUATED' || covStatus === 'INSUFFICIENT_EVIDENCE');
              const effectiveScore = isLoadingAi ? null : (isContinuityComplete ? aiContScore : (isUnscoredCov ? null : m.score));
              const isUnsupported = effectiveScore === null;
              const widthPct = isUnsupported ? 0 : Math.min(100, Math.max(0, Number(effectiveScore) || 0));
              const scoreDisplay = isLoadingAi
                ? '<span class="material-symbols-outlined text-[15px] text-blue-600 animate-spin" title="Analyzing...">progress_activity</span>'
                : (isUnsupported ? '—' : effectiveScore);
              const subTextHtml = isLoadingAi || isLoadingAudit
                ? '<span class="font-medium text-blue-600">Analyzing…</span>'
                : (isErrorAi || isContinuityComplete || m.isAiModule
                    ? ''
                    : (isPartialCov
                        ? `<span class="font-medium text-amber-600">Partial · ${cov.coverage_percentage}%</span>`
                        : (covStatus === 'NOT_EVALUATED'
                            ? '<span class="text-slate-400">Not evaluated</span>'
                            : (covStatus === 'INSUFFICIENT_EVIDENCE'
                                ? '<span class="text-slate-400">Insufficient evidence</span>'
                                : ''))));
              const retryIconSvg = '<svg class="w-4 h-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 12a9 9 0 0 1 9-9 9.75 9.75 0 0 1 6.74 2.74L21 8"/><path d="M21 3v5h-5"/><path d="M21 12a9 9 0 0 1-9 9 9.75 9.75 0 0 1-6.74-2.74L3 16"/><path d="M8 16H3v5"/></svg>';
              return `
                <a href="/intelligence/analysis/${m.key}?from=/intelligence/dashboard" class="py-2.5 px-1 sm:px-2 sm:-mx-2 rounded-xl flex items-center justify-between gap-2 sm:gap-2.5 hover:bg-slate-50 transition-colors no-underline group cursor-pointer" data-dash-cat-row="${m.key}">
                  <div class="flex items-center gap-2 w-32 sm:w-44 shrink-0">
                    <span class="material-symbols-outlined text-[17px] text-slate-400 group-hover:text-blue-600 transition-colors">${m.icon}</span>
                    <div class="min-w-0 flex flex-col">
                      <span class="text-xs sm:text-sm font-medium text-slate-700 group-hover:text-slate-900 transition-colors truncate">${m.name}</span>
                      <span class="text-[10px] leading-tight" data-dash-cat-subtitle="${m.key}">${subTextHtml}</span>
                    </div>
                  </div>
                  <div class="hidden sm:flex shrink-0">${formatVectorBadge(m.status)}</div>
                  <div class="flex-1 h-2 rounded-full bg-slate-100 overflow-hidden">
                    <div class="h-full ${isUnsupported ? 'bg-slate-200' : 'bg-blue-600'} rounded-full transition-all duration-300" style="width: ${widthPct}%;" data-dash-cat-bar="${m.key}"></div>
                  </div>
                  <span class="text-xs sm:text-sm font-bold ${isUnsupported ? 'text-slate-400' : 'text-slate-900'} w-8 sm:w-10 shrink-0 text-right tabular-nums flex items-center justify-end" data-dash-cat-score="${m.key}">${scoreDisplay}</span>
                  ${isErrorAi
                    ? `<button type="button" class="btn-retry-ai-module w-6 h-6 rounded-md text-slate-500 hover:text-blue-600 hover:bg-slate-100 flex items-center justify-center shrink-0 cursor-pointer transition-colors" data-retry-ai-module="${m.key}" aria-label="Retry ${m.name} analysis" title="Retry ${m.name} analysis" ${isLoadingAi || isLoadingAudit ? 'disabled' : ''}>${retryIconSvg}</button>`
                    : (!isUnsupported ? `<button type="button" class="score-eye-btn w-6 h-6 rounded-md hover:bg-blue-50 text-slate-400 hover:text-blue-600 flex items-center justify-center shrink-0" data-score-key="${m.key}" data-score-name="${m.name}" data-score-val="${effectiveScore}" title="Explain ${m.name} score" aria-label="Explain ${m.name} score"><span class="material-symbols-outlined text-[15px]">visibility</span></button>` : '<span class="w-6 shrink-0"></span>')}
                </a>
              `;
            }).join('')}
          </div>

        </div>

        <!-- 4. Primary & Secondary CTA Buttons -->
        <div class="flex flex-col gap-2 pt-1 pb-4">
          <a href="/intelligence/analysis" class="w-full py-3 bg-blue-600 hover:bg-blue-700 active:scale-[0.99] text-white font-medium rounded-xl text-xs sm:text-sm flex items-center justify-center gap-2 shadow-xs transition-all no-underline" id="btn-analyse-individual">
            <span class="material-symbols-outlined text-[19px]">insights</span>
            <span>Explore Individual Vectors</span>
          </a>
          <a href="/intelligence/graphs?scriptId=${encodeURIComponent(script.id)}" class="w-full py-2.5 bg-white border border-blue-200 hover:bg-blue-50 text-blue-700 font-medium rounded-xl text-xs sm:text-sm flex items-center justify-center gap-2 transition-colors no-underline" id="btn-explore-web-graphs">
            <span class="material-symbols-outlined text-[18px] text-blue-600">radar</span>
            <span>Explore Web Graphs</span>
          </a>
          <a href="/editor/${script.id}" class="w-full py-2.5 bg-white border border-slate-200 hover:bg-slate-50 text-slate-700 font-medium rounded-xl text-xs sm:text-sm flex items-center justify-center gap-1.5 transition-colors no-underline">
            <span class="material-symbols-outlined text-[16px] text-slate-500">edit_document</span>
            <span>Back to Editor</span>
          </a>
        </div>

      </div>

      <!-- Quick Script Switcher Modal -->
      <div id="script-switcher-modal" class="scriptora-modal-overlay fixed inset-0 z-50 bg-slate-900/40 backdrop-blur-sm hidden flex">
        <div class="scriptora-modal-card w-full max-w-lg bg-white rounded-2xl p-4 flex flex-col gap-3 shadow-xl">
          <div class="flex items-center justify-between pb-2 border-b border-slate-100">
            <span class="text-xs font-bold uppercase tracking-wider text-slate-600 font-heading">Switch Screenplay</span>
            <button id="close-script-switcher-modal" class="w-7 h-7 rounded-full flex items-center justify-center text-slate-400 hover:bg-slate-100">
              <span class="material-symbols-outlined text-[18px]">close</span>
            </button>
          </div>
          <div class="flex flex-col gap-2 max-h-60 overflow-y-auto">
            ${store.state.scripts.map(s => `
              <div class="script-switch-opt p-3 rounded-xl ${s.id === script.id ? 'bg-blue-50 border border-blue-200' : 'bg-white border border-slate-200 hover:bg-slate-50'} flex items-center justify-between cursor-pointer" data-id="${s.id}">
                <div class="flex flex-col">
                  <span class="text-xs font-bold text-slate-900 uppercase font-heading">${s.title}</span>
                  <span class="text-[11px] text-slate-500 mt-0.5">${s.format || 'Feature'} · ${s.pages || 1} pages · ${s.draft || 'Draft 1.0'}</span>
                </div>
                ${s.id === script.id ? `<span class="material-symbols-outlined text-blue-600 text-[18px]">check_circle</span>` : ''}
              </div>
            `).join('')}
          </div>
        </div>
      </div>

    </main>

    ${renderBottomNav('intelligence')}
  `;
}

export function attachIntelligenceDashboardEvents(navigate) {
  const scripts = store.state.scripts || [];
  const scriptId = store.state.selectedScriptId || scripts[0]?.id || null;

  const loglineBtn = document.getElementById('btn-gen-logline');
  const synopsisBtn = document.getElementById('btn-gen-synopsis');
  const aiContainer = document.getElementById('ai-generated-container');
  const aiTitle = document.getElementById('ai-generated-title');
  const aiBody = document.getElementById('ai-generated-body');
  const aiClose = document.getElementById('ai-close-btn');
  const aiCopy = document.getElementById('ai-copy-btn');
  const aiCopyIcon = document.getElementById('ai-copy-icon');
  const queryInput = document.getElementById('ai-query-input');
  const querySubmit = document.getElementById('ai-query-submit');

  // Hydrate server screenplay if not yet cached in memory/localStorage
  if (scriptId && !resolveScreenplaySync(scriptId)) {
    api.getScreenplay(scriptId).then(sp => {
      if (sp && Array.isArray(sp.scenes)) {
        store.setState({ screenplay: sp });
        // Refresh dashboard smoothly if user is still on dashboard
        const ring = document.getElementById('dash-overall-value');
        if (ring && window.scriptoraRouter?.normalizePath(window.location.hash.slice(1) || window.location.pathname) === '/intelligence/dashboard') {
          navigate('/intelligence/dashboard', true);
        }
      }
    }).catch(() => {});
  } else if (scriptId) {
    // Sync server/local analysis cache cleanly in background
    api.getIntelligenceAnalysis(scriptId).catch(() => {});
  }

  // Listen for live automatic AI module completion events and update rows immediately without blocking
  if (scriptId && typeof window !== 'undefined') {
    const expectedScriptId = scriptId;
    const onAiStatus = (ev) => {
      const detail = ev?.detail;
      if (!detail || detail.scriptId !== expectedScriptId) return;
      if (store.state.selectedScriptId && store.state.selectedScriptId !== expectedScriptId) return;
      const rowBar = document.querySelector(`[data-dash-cat-bar="${detail.moduleKey}"]`);
      const rowScore = document.querySelector(`[data-dash-cat-score="${detail.moduleKey}"]`);
      const rowSub = document.querySelector(`[data-dash-cat-subtitle="${detail.moduleKey}"]`);
      const isAiThree = ['emotion', 'theme', 'cinema'].includes(detail.moduleKey);
      if (!rowBar || !rowScore) return;
      if (detail.status === 'loading') {
        if (isAiThree) {
          rowBar.style.width = '0%';
          rowBar.className = 'h-full bg-slate-200 rounded-full transition-all duration-300';
          rowScore.innerHTML = '<span class="material-symbols-outlined text-[15px] text-blue-600 animate-spin" title="Analyzing...">progress_activity</span>';
        }
        if (rowSub) rowSub.innerHTML = '<span class="font-medium text-blue-600">Analyzing…</span>';
        const retryBtn = document.querySelector(`[data-retry-ai-module="${detail.moduleKey}"]`);
        if (retryBtn) retryBtn.remove();
      } else if (detail.status === 'ready') {
        if (typeof detail.result?.score === 'number' && Number.isFinite(detail.result.score)) {
          const s = Math.max(0, Math.min(100, Math.round(detail.result.score)));
          rowBar.style.width = `${s}%`;
          rowBar.className = 'h-full bg-blue-600 rounded-full transition-all duration-300';
          rowScore.className = 'text-xs sm:text-sm font-bold text-slate-900 w-8 sm:w-10 shrink-0 text-right tabular-nums flex items-center justify-end';
          rowScore.textContent = String(s);
        }
        if (rowSub) rowSub.innerHTML = '';
        const retryBtn = document.querySelector(`[data-retry-ai-module="${detail.moduleKey}"]`);
        if (retryBtn) retryBtn.remove();
      } else if (detail.status === 'error' || detail.status === 'consent_required') {
        if (isAiThree) {
          rowBar.style.width = '0%';
          rowBar.className = 'h-full bg-slate-200 rounded-full transition-all duration-300';
          rowScore.className = 'text-xs sm:text-sm font-bold text-slate-400 w-8 sm:w-10 shrink-0 text-right tabular-nums flex items-center justify-end';
          rowScore.textContent = '—';
        }
        if (rowSub) rowSub.innerHTML = '';
        const rowEl = document.querySelector(`[data-dash-cat-row="${detail.moduleKey}"]`);
        if (rowEl && !rowEl.querySelector(`[data-retry-ai-module="${detail.moduleKey}"]`)) {
          const trailing = rowEl.lastElementChild;
          const modLabel = detail.moduleKey.charAt(0).toUpperCase() + detail.moduleKey.slice(1);
          const btn = document.createElement('button');
          btn.type = 'button';
          btn.className = 'btn-retry-ai-module w-6 h-6 rounded-md text-slate-500 hover:text-blue-600 hover:bg-slate-100 flex items-center justify-center shrink-0 cursor-pointer transition-colors';
          btn.setAttribute('data-retry-ai-module', detail.moduleKey);
          btn.setAttribute('aria-label', `Retry ${modLabel} analysis`);
          btn.setAttribute('title', `Retry ${modLabel} analysis`);
          btn.innerHTML = '<svg class="w-4 h-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 12a9 9 0 0 1 9-9 9.75 9.75 0 0 1 6.74 2.74L21 8"/><path d="M21 3v5h-5"/><path d="M21 12a9 9 0 0 1-9 9 9.75 9.75 0 0 1-6.74-2.74L3 16"/><path d="M8 16H3v5"/></svg>';
          if (trailing && trailing.tagName === 'SPAN' && trailing.classList.contains('w-6')) {
            trailing.replaceWith(btn);
          } else {
            rowEl.appendChild(btn);
          }
          btn.onclick = (e) => {
            e.preventDefault();
            e.stopPropagation();
            const spNow = resolveScreenplaySync(scriptId);
            const scrNow = store.state.scripts?.find(s => s.id === scriptId) || null;
            const revNow = analysis?.contentSha256 || (spNow ? resolveAnalysisSync(scrNow, spNow)?.contentSha256 : null);
            if (!revNow || revNow === 'default') return;
            btn.disabled = true;
            retrySingleAutoAiModule({
              store,
              scriptId,
              script: scrNow,
              clientRevisionHash: revNow,
              moduleKey: detail.moduleKey,
              token: getCanonicalAuthToken(),
            }).catch(() => {});
          };
        } else {
          const retryBtn = document.querySelector(`[data-retry-ai-module="${detail.moduleKey}"]`);
          if (retryBtn) retryBtn.disabled = false;
        }
      }
    };
    window.addEventListener('scriptora:ai-module-status', onAiStatus);
    window.scriptoraRouter?.registerCleanup?.(() => window.removeEventListener('scriptora:ai-module-status', onAiStatus));

    // Automatically bootstrap or resume any missing/incomplete AI audits on dashboard mount or reload
    // (Listener is registered FIRST above; runner skips complete/in-flight modules automatically!)
    if (!isLocalMode()) {
      const spBoot = resolveScreenplaySync(scriptId);
      const scrBoot = store.state.scripts?.find(s => s.id === scriptId) || null;
      const anBoot = spBoot ? resolveAnalysisSync(scrBoot, spBoot) : null;
      const revBoot = anBoot?.contentSha256 || null;
      if (spBoot && revBoot && revBoot !== 'default' && (anBoot?.summary?.wordCount || 0) > 0) {
        startAutoAiModuleAnalysis({
          store,
          scriptId,
          script: scrBoot,
          clientRevisionHash: revBoot,
          modules: ALL_AI_AUDIT_MODULES,
          token: getCanonicalAuthToken(),
        }).catch(() => {});
      }
    }

    // Bind single-module Retry buttons (retries ONLY the failed module)
    document.querySelectorAll('.btn-retry-ai-module').forEach(btn => {
      btn.onclick = (e) => {
        e.preventDefault();
        e.stopPropagation();
        const modKey = btn.getAttribute('data-retry-ai-module');
        if (!modKey) return;
        const spNow = resolveScreenplaySync(scriptId);
        const scrNow = store.state.scripts?.find(s => s.id === scriptId) || null;
        const anNow = resolveAnalysisSync(scrNow, spNow);
        const revHash = anNow?.contentSha256 || null;
        if (!revHash || revHash === 'default') {
          showToast('Screenplay revision unavailable. Please reopen the screenplay.', 'error');
          return;
        }
        btn.disabled = true;
        retrySingleAutoAiModule({
          store,
          scriptId,
          script: scrNow,
          clientRevisionHash: revHash,
          moduleKey: modKey,
          token: getCanonicalAuthToken(),
        });
      };
    });
  }

  // Hydrate lightweight durable AI cache summary (cross-browser scores; zero AI generation).
  if (scriptId && !isLocalMode()) {
    const spNow = resolveScreenplaySync(scriptId);
    const scrNow = store.state.scripts?.find(s => s.id === scriptId) || null;
    const anNow = resolveAnalysisSync(scrNow, spNow);
    const expectedScriptId = scriptId;
    const expectedRev = anNow?.contentSha256 || 'default';
    hydrateServerAiCacheSummary({
      ownerId: getActiveOwnerScope(store),
      scriptId: expectedScriptId,
      clientRevisionHash: expectedRev,
      fetchSummaryFn: api.fetchAiCacheSummary,
    }).then(({ updated }) => {
      if (!updated) return;
      if (store.state.selectedScriptId && store.state.selectedScriptId !== expectedScriptId) return;
      const curPath = window.scriptoraRouter?.normalizePath(window.location.hash.slice(1) || window.location.pathname);
      if (curPath === '/intelligence/dashboard' || curPath === '/intelligence/overview') {
        navigate('/intelligence/dashboard', true);
      }
    }).catch(() => {});
  }

  let activeBriefType = null;
  let briefRequestInFlight = false;
  const aiRegen = document.getElementById('ai-regen-btn');
  const aiEdit = document.getElementById('ai-edit-btn');
  const aiSave = document.getElementById('ai-save-btn');
  const aiTextarea = document.getElementById('ai-edit-textarea');

  const promptBriefConsentModal = (titleText) => new Promise((resolve) => {
    const existing = document.getElementById('brief-ai-consent-modal');
    if (existing) existing.remove();
    const wrap = document.createElement('div');
    wrap.id = 'brief-ai-consent-modal';
    wrap.className = 'scriptora-modal-overlay fixed inset-0 z-50 bg-slate-900/50 backdrop-blur-xs flex';
    wrap.innerHTML = `
      <div class="scriptora-modal-card w-full max-w-sm bg-white rounded-2xl p-5 flex flex-col gap-3 shadow-xl border border-slate-200">
        <div class="flex items-center gap-2 text-slate-900">
          <span class="material-symbols-outlined text-blue-600 text-[20px]">verified_user</span>
          <h3 class="font-heading font-bold text-sm">External AI Consent Required</h3>
        </div>
        <p class="text-xs text-slate-600 leading-relaxed">
          Generating a Logline or Synopsis for <strong>${titleText}</strong> sends screenplay content to SCRIPTORA's configured external AI provider.
        </p>
        <div class="flex items-center justify-end gap-2 pt-1">
          <button id="btn-brief-consent-cancel" type="button" class="px-3 py-1.5 rounded-lg border border-slate-200 text-xs font-medium text-slate-700 hover:bg-slate-50 cursor-pointer">Cancel</button>
          <button id="btn-brief-consent-allow" type="button" class="px-3.5 py-1.5 rounded-lg bg-blue-600 text-xs font-semibold text-white hover:bg-blue-700 cursor-pointer">Allow &amp; Generate</button>
        </div>
      </div>`;
    document.body.appendChild(wrap);
    const done = (v) => { wrap.remove(); resolve(v); };
    wrap.querySelector('#btn-brief-consent-cancel').onclick = () => done(false);
    wrap.querySelector('#btn-brief-consent-allow').onclick = () => done(true);
    wrap.addEventListener('click', (e) => { if (e.target === wrap) done(false); });
  });

  async function renderBrief(type, regenerate = false) {
    if (!aiContainer || !scriptId || briefRequestInFlight) return;
    activeBriefType = type;
    const activeScript = store.state.scripts?.find(s => s.id === scriptId) || null;
    const savedLocalText = typeof activeScript?.[type] === 'string' ? activeScript[type].trim() : '';
    const hasSavedBrief = savedLocalText && !/^Imported from /i.test(savedLocalText);

    aiContainer.classList.remove('hidden');
    aiTitle.textContent = type === 'logline' ? 'Logline' : 'Synopsis';
    aiBody.classList.remove('hidden');
    if (aiTextarea) aiTextarea.classList.add('hidden');
    if (aiSave) aiSave.classList.add('hidden');
    if (aiRegen) aiRegen.classList.remove('hidden');
    if (aiEdit) aiEdit.classList.remove('hidden');

    // Display user-saved text immediately without calling external AI.
    if (!regenerate && hasSavedBrief) {
      aiBody.textContent = savedLocalText;
      return;
    }

    if (isLocalMode()) {
      aiBody.textContent = hasSavedBrief
        ? savedLocalText
        : 'External AI generation requires a cloud-connected screenplay and explicit consent. Your Local Workspace screenplay stays on this device.';
      return;
    }

    briefRequestInFlight = true;
    if (loglineBtn) loglineBtn.disabled = true;
    if (synopsisBtn) synopsisBtn.disabled = true;
    if (aiRegen) aiRegen.disabled = true;

    try {
      const token = getCanonicalAuthToken();
      const consent = await ensureUnifiedAiConsent({
        scriptId,
        scriptTitle: activeScript?.title || 'this screenplay',
        isE2ee: Boolean(activeScript?.isE2ee || activeScript?.encrypted),
        token,
      });
      if (!consent.granted) {
        aiBody.textContent = hasSavedBrief
          ? savedLocalText
          : (consent.cancelled
              ? 'AI authorization cancelled. No screenplay content was sent to an external provider.'
              : 'Could not verify AI authorization. No screenplay content was sent.');
        return;
      }

      aiBody.textContent = regenerate ? 'Regenerating from full screenplay...' : 'Generating from full screenplay...';
      const brief = await api.generateIntelligenceBrief(scriptId, type, { regenerate });
      if (brief?.available && brief?.text) {
        aiBody.textContent = brief.text;
      } else if (hasSavedBrief && regenerate) {
        // Never overwrite saved text when regeneration fails.
        aiBody.textContent = savedLocalText;
        showToast(brief?.text || 'Regeneration unavailable; kept your saved text.', 'warning');
      } else {
        aiBody.textContent = brief?.text || 'AI generation is currently unavailable. Please check the AI provider configuration.';
      }
    } catch (err) {
      if (hasSavedBrief && regenerate) {
        aiBody.textContent = savedLocalText;
        showToast('Could not regenerate right now; kept your saved text.', 'warning');
      } else {
        aiBody.textContent = err?.message || 'Could not reach the AI service right now.';
      }
    } finally {
      briefRequestInFlight = false;
      if (loglineBtn) loglineBtn.disabled = false;
      if (synopsisBtn) synopsisBtn.disabled = false;
      if (aiRegen) aiRegen.disabled = false;
    }
  }

  if (loglineBtn) loglineBtn.onclick = () => renderBrief('logline', false);
  if (synopsisBtn) synopsisBtn.onclick = () => renderBrief('synopsis', false);
  if (aiRegen) aiRegen.onclick = () => { if (activeBriefType) renderBrief(activeBriefType, true); };
  if (aiEdit && aiTextarea) {
    aiEdit.onclick = () => {
      aiTextarea.value = aiBody.textContent || '';
      aiBody.classList.add('hidden');
      aiTextarea.classList.remove('hidden');
      if (aiSave) aiSave.classList.remove('hidden');
      aiTextarea.focus();
    };
  }
  if (aiSave && aiTextarea) {
    aiSave.onclick = async () => {
      if (!activeBriefType || !scriptId) return;
      const savedText = aiTextarea.value.trim();
      await api.saveIntelligenceBrief(scriptId, activeBriefType, savedText);
      aiBody.textContent = savedText;
      aiTextarea.classList.add('hidden');
      aiBody.classList.remove('hidden');
      aiSave.classList.add('hidden');
      showToast(`${activeBriefType === 'logline' ? 'Logline' : 'Synopsis'} saved`);
    };
  }
  if (aiClose) aiClose.onclick = () => aiContainer.classList.add('hidden');

  const scoringHelpBtn = document.getElementById('btn-scoring-help');
  const openScoreExplainModal = (title, value, body) => {
    const existing = document.getElementById('score-explain-modal');
    if (existing) existing.remove();
    const wrap = document.createElement('div');
    wrap.id = 'score-explain-modal';
    wrap.className = 'scriptora-modal-overlay fixed inset-0 z-50 bg-slate-900/40 backdrop-blur-sm flex';
    wrap.innerHTML = `
      <div class="scriptora-modal-card w-full max-w-sm bg-white rounded-2xl p-4 flex flex-col gap-3 shadow-xl">
        <div class="flex items-center justify-between pb-2 border-b border-slate-100">
          <div class="flex items-center gap-2">
            <span class="material-symbols-outlined text-blue-600 text-[18px]">visibility</span>
            <span class="text-xs font-bold uppercase tracking-wider text-slate-700 font-heading">${title}</span>
          </div>
          <button id="close-score-explain" type="button" class="w-7 h-7 rounded-full flex items-center justify-center text-slate-400 hover:bg-slate-100">
            <span class="material-symbols-outlined text-[18px]">close</span>
          </button>
        </div>
        ${value !== null ? `<div class="text-2xl font-bold text-blue-600 font-heading">${value}<span class="text-xs font-medium text-slate-400 ml-1">/ 100</span></div>` : ''}
        <p class="text-xs text-slate-600 leading-relaxed">${body}</p>
      </div>`;
    document.body.appendChild(wrap);
    wrap.querySelector('#close-score-explain')?.addEventListener('click', () => wrap.remove());
    wrap.addEventListener('click', (e) => { if (e.target === wrap) wrap.remove(); });
  };

  if (scoringHelpBtn) {
    scoringHelpBtn.onclick = () => openScoreExplainModal(
      'How Scoring Works',
      null,
      'Evaluated scores use a calibrated 40–90 range for typical drafts rather than defaulting to 100. Scores below 40 or above 90 require strong evidence. The overall score averages only evaluated categories; Emotion, Theme, and Cinema are analyzed separately via AI when enabled.'
    );
  }

  const curScript = store.state.scripts?.find(s => s.id === scriptId) || null;
  const curScreenplay = resolveScreenplaySync(scriptId);
  const curAnalysis = resolveAnalysisSync(curScript, curScreenplay);
  const liveRubrics = curAnalysis?.scoreRubrics || {};

  const rubricKeyMap = {
    pacing: 'pacing',
    dialogue: 'dialogue',
    formatting: 'formatting',
    continuity: 'continuity',
    production: 'production',
    'character-arc': 'characterArc',
    'story-structure': 'storyStructure',
  };

  document.querySelectorAll('.score-eye-btn').forEach(btn => {
    btn.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      const key = btn.getAttribute('data-score-key');
      const name = btn.getAttribute('data-score-name');
      const val = btn.getAttribute('data-score-val');
      const r = liveRubrics[rubricKeyMap[key] || key];
      const text = r
        ? `How evaluated: ${r.method}\n\nEvidence: ${r.evidence}\n\nLimitations: ${r.limitations}\n\nTo improve: ${r.improve}`
        : 'Derived from measurable screenplay evidence.';
      openScoreExplainModal(`${name} Score`, val, text.replace(/\n/g, '<br/>'));
    });
  });
  if (aiCopy) {
    aiCopy.onclick = () => {
      navigator.clipboard?.writeText(aiBody.textContent || '');
      if (aiCopyIcon) {
        aiCopyIcon.textContent = 'check';
        setTimeout(() => { aiCopyIcon.textContent = 'content_copy'; }, 1800);
      }
      showToast('Copied to clipboard');
    };
  }

  if (querySubmit && queryInput) {
    const handleQuery = async () => {
      const q = queryInput.value.trim();
      if (!q) return;
      aiContainer.classList.remove('hidden');
      aiTitle.textContent = 'Screenplay Answer';
      aiBody.textContent = 'Inspecting screenplay blocks...';

      let answer = '';
      if (isLocalMode()) {
        const localAns = await api.queryIntelligence(q, scriptId);
        answer = `Local-only Answer (deterministic — external AI requires cloud & consent):\n\n${localAns}`;
      } else {
        try {
          if (scriptId) {
            const activeSc = store.state.scripts?.find(s => s.id === scriptId) || null;
            const consent = await ensureUnifiedAiConsent({
              scriptId,
              scriptTitle: activeSc?.title || 'this screenplay',
              isE2ee: Boolean(activeSc?.isE2ee || activeSc?.encrypted),
              token: getCanonicalAuthToken(),
            });
            if (!consent.granted) {
              aiBody.classList.add('whitespace-pre-wrap');
              aiBody.textContent = consent.cancelled
                ? 'AI authorization cancelled. No screenplay content was sent to an external provider.'
                : 'Could not verify AI authorization. No screenplay content was sent.';
              queryInput.value = '';
              return;
            }
          }
          const dashConvKey = api.getUserStorageKey(`ai_conv_${scriptId || 'global'}_dashboard`);
          const activeConvId = localStorage.getItem(dashConvKey) || null;
          const orch = await sendAiChatMessage({
            message: q,
            scriptId,
            conversationId: activeConvId,
            category: 'general',
          });
          if (orch?.conversation_id) localStorage.setItem(dashConvKey, orch.conversation_id);
          answer = String(orch?.answer || '').trim();
          const ev = Array.isArray(orch?.evidence) ? orch.evidence : [];
          if (ev.length > 0) {
            const refs = ev.slice(0, 3).map(e => {
              const scLabel = e.scene_number ? `Scene ${e.scene_number}` : (e.scene_heading || e.scene_id || 'Scene');
              return e.quote ? `• ${scLabel}: "${String(e.quote).slice(0, 100)}"` : `• ${scLabel}`;
            });
            answer += `\n\nEvidence:\n${refs.join('\n')}`;
          }
        } catch (qErr) {
          const fallback = await api.queryIntelligence(q, scriptId);
          const note = qErr?.status === 401
            ? 'Authentication required — please sign in again.'
            : 'External AI unavailable.';
          answer = fallback
            ? `Deterministic Fact (${note} Showing local measured reply instead of LLM interpretation):\n\n${fallback}`
            : `AI Unavailable: ${note}`;
        }
      }
      aiBody.classList.add('whitespace-pre-wrap');
      aiBody.textContent = answer;
      queryInput.value = '';
    };

    querySubmit.onclick = handleQuery;
    queryInput.onkeydown = (e) => {
      if (e.key === 'Enter') handleQuery();
    };
  }

  const modal = document.getElementById('script-switcher-modal');
  const trigger = document.getElementById('script-selector-trigger');
  const closeBtn = document.getElementById('close-script-switcher-modal');

  if (trigger) trigger.onclick = () => openModal(modal);
  if (closeBtn) closeBtn.onclick = () => closeModal(modal);
  if (modal) {
    modal.onclick = (e) => {
      if (e.target === modal) closeModal(modal);
    };
  }

  document.querySelectorAll('.script-switch-opt').forEach(opt => {
    opt.onclick = () => {
      const id = opt.getAttribute('data-id');
      store.selectScript(id);
      closeModal(modal);
      navigate('/intelligence/dashboard');
    };
  });
}
