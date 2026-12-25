import { renderHeader } from '../components/header.js';
import { renderBottomNav } from '../components/bottomNav.js';
import { store } from '../state/store.js';
import * as api from '../services/api.js';
import { resolveScreenplaySync, resolveAnalysisSync } from '../utils/intelligenceClient.js';
import { isLocalMode } from '../services/dataMode.js';
import { readCachedAiInsight, readServerAiSummary, hydrateServerAiCacheSummary, getActiveOwnerScope } from '../utils/aiInsightCache.js';
import { ALL_AI_AUDIT_MODULES, getAutoAiModuleStatus, isModuleComplete, startAutoAiModuleAnalysis, getPipelineProgress } from '../utils/autoAiAnalysisRunner.js';
import { assembleAtomicScoreSnapshot } from '../utils/atomicScoreSnapshot.js';
import { renderRadarChartSvg } from '../utils/radarChart.js';

function aiBreakdownToAxes(cached, spec) {
  const bd = cached?.score_breakdown && typeof cached.score_breakdown === 'object' ? cached.score_breakdown : {};
  return spec.map(({ key, label }) => {
    const raw = bd[key];
    const val = (typeof raw === 'number' && Number.isFinite(raw) && raw >= 0 && raw <= 100) ? Math.round(raw) : null;
    return { label, value: val };
  });
}

export function renderIntelligenceGraphsScreen(scriptIdParam = null) {
  const scripts = store.state.scripts || [];
  const scriptId = scriptIdParam || store.state.selectedScriptId || scripts[0]?.id || null;
  const script = scripts.find(s => s.id === scriptId) || null;

  if (!script) {
    return `
      ${renderHeader('Intelligence', 'Web Graphs')}
      <main class="flex-1 flex flex-col relative w-full pt-16 pb-20 bg-surface">
        <div class="flex flex-col items-center justify-center flex-1 max-w-md mx-auto px-4 text-center py-16">
          <span class="material-symbols-outlined text-4xl text-blue-600 mb-3">radar</span>
          <h2 class="text-xl font-bold text-slate-900 mb-1">No Screenplay Selected</h2>
          <p class="text-xs text-slate-500 mb-5">Open or create a screenplay to view radar profiles.</p>
          <a href="/workspace" class="px-4 py-2 rounded-xl bg-blue-600 text-white text-xs font-semibold no-underline">Go to Workspace</a>
        </div>
      </main>
      ${renderBottomNav('intelligence')}
    `;
  }

  const screenplay = resolveScreenplaySync(scriptId);
  const analysis = resolveAnalysisSync(script, screenplay);
  const scores = analysis?.scores || {};
  const rp = analysis?.radarProfiles || {};
  const clientHash = analysis?.contentSha256 || 'default';
  const ownerId = getActiveOwnerScope(store);
  const hasContent = (analysis?.summary?.wordCount || 0) > 0;

  const serverSummary = hasContent ? readServerAiSummary({ ownerId, scriptId, clientRevisionHash: clientHash }) : null;
  const resolveModCache = (modKey) => {
    const localFull = hasContent ? readCachedAiInsight({ ownerId, scriptId, moduleKey: modKey, clientRevisionHash: clientHash }) : null;
    if (localFull && isModuleComplete(modKey, localFull)) return localFull;
    // Never accept summary-only server records without full manifest validation
    if (serverSummary && serverSummary[modKey] && isModuleComplete(modKey, serverSummary[modKey])) return serverSummary[modKey];
    return null;
  };
  const emotionCache = resolveModCache('emotion');
  const themeCache = resolveModCache('theme');
  const cinemaCache = resolveModCache('cinema');
  const contLive = hasContent
    ? getAutoAiModuleStatus({ ownerId, scriptId, clientRevisionHash: clientHash, moduleKey: 'continuity' })
    : null;
  const contValidatedScore = contLive?.status === 'ready' && isModuleComplete('continuity', contLive?.result) && typeof contLive?.result?.score === 'number'
    ? Math.min(96, Math.round(contLive.result.score))
    : null;

  const snap = hasContent
    ? assembleAtomicScoreSnapshot({ ownerId, scriptId, clientRevisionHash: clientHash, analysis })
    : { ready: false, scores: null };
  const overallAxes = [
    { label: 'Pacing', value: snap.ready ? snap.scores.pacing : null },
    { label: 'Dialogue', value: snap.ready ? snap.scores.dialogue : null },
    { label: 'Formatting', value: snap.ready ? snap.scores.formatting : null },
    { label: 'Continuity', value: snap.ready ? snap.scores.continuity : null },
    { label: 'Production', value: snap.ready ? snap.scores.production : null },
    { label: 'Character Presence', value: snap.ready ? snap.scores.characterArc : null },
    { label: 'Segment Balance', value: snap.ready ? snap.scores.storyStructure : null },
    { label: 'Emotion', value: snap.ready ? snap.scores.emotion : null },
    { label: 'Theme', value: snap.ready ? snap.scores.theme : null },
    { label: 'Cinema', value: snap.ready ? snap.scores.cinema : null },
  ];

  const availableOverallCount = overallAxes.filter(a => typeof a.value === 'number' && Number.isFinite(a.value)).length;

  const sections = [
    {
      key: 'pacing',
      title: 'Pacing',
      kind: 'Measured / Formula-Derived',
      axes: (rp.pacing || []).map(c => ({ label: c.label, value: c.value })),
      desc: 'Derived from scene-length rhythm (CV), dialogue/action balance, and consecutive run stability.',
    },
    {
      key: 'dialogue',
      title: 'Dialogue',
      kind: 'Measured / Formula-Derived',
      axes: (rp.dialogue || []).map(c => ({ label: c.label, value: c.value })),
      desc: 'Combines speech conciseness, speaker share balance, and measured dialogue density ratio.',
    },
    {
      key: 'formatting',
      title: 'Formatting',
      kind: 'Deterministic P2 Checks',
      axes: (rp.formatting || []).map(c => ({ label: c.label, value: c.value })),
      desc: 'Reflects the six P2 formatting checklist states (100 = Correct, 0 = Needs attention, — = Not checked).',
    },
    {
      key: 'continuity',
      title: 'Continuity',
      kind: 'Deterministic Heuristic',
      axes: (rp.continuity || []).map(c => ({ label: c.label, value: c.value })),
      desc: 'Issue-free indicator per category using warning (-10) and info (-3) weights.',
    },
    {
      key: 'production',
      title: 'Production',
      kind: 'Rule-Assisted Coverage',
      axes: (rp.production || []).map(c => ({ label: c.label, value: c.value })),
      desc: 'Measures standard heading coverage, location clarity, and Production Category Coverage across the 7 supported extractor categories.',
    },
    {
      key: 'character-arc',
      title: 'Character Presence',
      kind: 'Measured Distribution',
      axes: (rp.characterArc || []).map(c => ({ label: c.label, value: c.value })),
      desc: 'Evaluates lead character spread across quarters, dialogue share balance, and presence consistency.',
    },
    {
      key: 'story-structure',
      title: 'Segment Balance',
      kind: 'Positional Quarters',
      axes: (rp.storyStructure || []).map(c => ({ label: c.label, value: c.value })),
      desc: 'Measures word/scene distribution evenness and Q1–Q4 alignment against equal 25% targets (not story acts).',
    },
    {
      key: 'emotion',
      title: 'Emotion',
      kind: 'AI-Assisted Interpretation',
      isAi: true,
      axes: aiBreakdownToAxes(emotionCache, [
        { key: 'range', label: 'Range' },
        { key: 'progression', label: 'Progression' },
        { key: 'contrast', label: 'Contrast' },
        { key: 'tension_release', label: 'Tension Release' },
        { key: 'transitions', label: 'Transitions' },
      ]),
      desc: 'Written-screenplay component scores returned by Emotion AI analysis. Open Emotion to generate if unavailable.',
    },
    {
      key: 'theme',
      title: 'Theme',
      kind: 'AI-Assisted Interpretation',
      isAi: true,
      axes: aiBreakdownToAxes(themeCache, [
        { key: 'consistency', label: 'Consistency' },
        { key: 'development', label: 'Development' },
        { key: 'motifs', label: 'Motifs' },
        { key: 'conflict', label: 'Conflict' },
        { key: 'resolution', label: 'Resolution' },
      ]),
      desc: 'Written-screenplay component scores returned by Theme AI analysis. Open Theme to generate if unavailable.',
    },
    {
      key: 'cinema',
      title: 'Cinema',
      kind: 'AI-Assisted Interpretation',
      isAi: true,
      axes: aiBreakdownToAxes(cinemaCache, [
        { key: 'visual_specificity', label: 'Visual Specificity' },
        { key: 'physical_storytelling', label: 'Physical Action' },
        { key: 'atmosphere', label: 'Atmosphere' },
        { key: 'imagery', label: 'Imagery' },
        { key: 'cinematic_opportunities', label: 'Cinematic Beats' },
      ]),
      desc: 'Written-screenplay component scores returned by Cinema AI analysis. Open Cinema to generate if unavailable.',
    },
  ];

  return `
    ${renderHeader('Intelligence', 'Web Graphs')}

    <main class="flex-1 flex flex-col relative w-full pt-16 pb-24 bg-surface">
      <div class="scriptora-container pt-2.5 pb-8 space-y-4 fade-in">
        <div class="flex items-center justify-between gap-2">
          <div class="flex items-center gap-2.5 min-w-0">
            <button id="graphs-back-btn" data-scriptora-back="true" data-back-fallback="/intelligence/dashboard" class="w-8 h-8 rounded-xl bg-slate-100 hover:bg-slate-200/80 text-slate-700 flex items-center justify-center shrink-0 cursor-pointer" aria-label="Back">
              <span class="material-symbols-outlined text-[18px]">arrow_back</span>
            </button>
            <div class="flex flex-col min-w-0">
              <h1 class="page-heading font-heading font-bold text-xl sm:text-2xl text-slate-900 tracking-tight truncate">Web Graph Analysis</h1>
              <p class="text-xs text-slate-500 truncate">${script.title || 'Untitled Screenplay'}</p>
            </div>
          </div>
          <span class="px-2.5 py-1 rounded-full bg-blue-50 text-blue-700 border border-blue-200 text-[11px] font-semibold shrink-0">${availableOverallCount}/10 Axes</span>
        </div>

        <!-- Overall 10-Axis Radar Profile -->
        <section class="bg-white rounded-2xl p-4 sm:p-5 border border-slate-200/80 shadow-xs flex flex-col gap-3">
          <div class="flex items-center justify-between gap-2">
            <div class="flex items-center gap-2 min-w-0">
              <span class="material-symbols-outlined text-blue-600 text-[20px]">radar</span>
              <h2 class="font-heading font-bold text-sm sm:text-base text-slate-900 tracking-tight">Overall Screenplay Profile</h2>
            </div>
            <span class="text-[10px] font-semibold px-2 py-0.5 rounded bg-slate-100 text-slate-600 shrink-0">0–100 Scale</span>
          </div>
          <p class="text-xs text-slate-500 leading-relaxed">
            Comparative 10-axis profile of current-revision scores. Missing AI modules are shown as <strong>—</strong> and are never plotted as zero or bridged across gaps.
          </p>
          ${renderRadarChartSvg(overallAxes, { size: 360, ariaLabel: 'Overall 10-axis screenplay radar graph' })}
          ${availableOverallCount < 10 ? `<p class="text-[11px] text-amber-700 bg-amber-50/70 border border-amber-200/70 rounded-xl p-2.5">Showing ${availableOverallCount} of 10 categories. Open any unanalysed AI module (Emotion, Theme, Cinema) to populate its saved component scores here.</p>` : ''}
        </section>

        <!-- 10 Individual Vector Radar Graphs -->
        <div class="flex flex-col gap-3">
          ${sections.map(sec => {
            const hasAny = sec.axes.some(a => typeof a.value === 'number' && Number.isFinite(a.value));
            return `
              <section class="bg-white rounded-2xl p-4 sm:p-5 border border-slate-200/80 shadow-xs flex flex-col gap-2.5" id="graph-card-${sec.key}">
                <div class="flex items-center justify-between gap-2">
                  <div class="flex items-center gap-1.5 min-w-0">
                    <h3 class="font-heading font-bold text-sm sm:text-base text-slate-900 truncate">${sec.title}</h3>
                    ${sec.isAi ? '<span class="material-symbols-outlined text-[14px] text-blue-600 shrink-0" title="AI-Assisted">auto_awesome</span>' : ''}
                  </div>
                  <span class="text-[10px] font-semibold px-2 py-0.5 rounded-full bg-slate-100 text-slate-600 shrink-0">${sec.kind}</span>
                </div>
                <p class="text-xs text-slate-500 leading-relaxed">${sec.desc}</p>
                ${hasAny && sec.axes.length >= 3
                  ? renderRadarChartSvg(sec.axes, { size: 320, ariaLabel: `${sec.title} radar graph` })
                  : `<div class="p-4 rounded-xl bg-slate-50 border border-slate-200/70 text-xs text-slate-500 flex items-center justify-between gap-2">
                      <span>${sec.isAi ? 'Not yet analysed for the current screenplay revision.' : 'Not enough screenplay evidence to plot this graph yet.'}</span>
                      <a href="/intelligence/analysis/${sec.key}?from=/intelligence/graphs" class="shrink-0 px-3 py-1.5 rounded-lg bg-blue-600 text-white text-[11px] font-semibold no-underline">Open ${sec.title}</a>
                    </div>`}
              </section>
            `;
          }).join('')}
        </div>
      </div>
    </main>

    ${renderBottomNav('intelligence')}
  `;
}

export function attachIntelligenceGraphsEvents(navigate) {
  const scriptId = store.state.selectedScriptId || store.state.scripts?.[0]?.id || null;
  if (scriptId && !resolveScreenplaySync(scriptId)) {
    api.getScreenplay(scriptId).then(sp => {
      if (sp && Array.isArray(sp.scenes)) {
        store.setState({ screenplay: sp });
        navigate('/intelligence/graphs', true);
      }
    }).catch(() => {});
  } else if (scriptId && !isLocalMode()) {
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
      if (curPath === '/intelligence/graphs') {
        navigate('/intelligence/graphs', true);
      }
    }).catch(() => {});
  }
  const backBtn = document.getElementById('graphs-back-btn');
  if (backBtn) {
    backBtn.onclick = (e) => {
      e.preventDefault();
      if (window.scriptoraRouter) window.scriptoraRouter.back('/intelligence/dashboard');
      else navigate('/intelligence/dashboard');
    };
  }
}
