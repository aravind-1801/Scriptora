import { renderHeader } from '../components/header.js';
import { renderBottomNav } from '../components/bottomNav.js';
import { store } from '../state/store.js';
import * as api from '../services/api.js';
import { isLocalMode } from '../services/dataMode.js';
import { resolveScreenplaySync, resolveAnalysisSync, resolveProductionExtractionSync } from '../utils/intelligenceClient.js';

export function renderIndividualAnalysisSelectorScreen() {
  const scripts = store.state.scripts || [];
  const scriptId = store.state.selectedScriptId || scripts[0]?.id || null;
  const script = scripts.find(s => s.id === scriptId) || null;

  if (!script) {
    return `
      ${renderHeader('Intelligence', 'Analyse Individually')}
      <main class="flex-1 flex flex-col relative w-full pt-16 pb-20 bg-surface">
        <div class="flex flex-col items-center justify-center flex-1 max-w-md mx-auto px-4 text-center py-16">
          <div class="w-16 h-16 rounded-2xl bg-blue-50 border border-blue-100 flex items-center justify-center text-blue-600 mb-4">
            <span class="material-symbols-outlined text-3xl">psychology</span>
          </div>
          <h2 class="text-xl font-bold text-slate-900 mb-1">No Screenplays Yet</h2>
          <p class="text-xs text-slate-500 mb-6">Create a screenplay in your workspace to explore deterministic script intelligence and diagnostics.</p>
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
  const m = analysis?.metrics || {};
  const t = analysis?.telemetry || {};
  const fmt = analysis?.formatting || {};
  const cont = analysis?.continuity || {};
  const scores = analysis?.scores || {};
  const hasContent = (analysis?.summary?.wordCount || 0) > 0;
  const extraction = resolveProductionExtractionSync(screenplay, scriptId);

  const readCachedAiScore = (moduleKey) => {
    try {
      const hash = analysis?.contentSha256 || 'default';
      const raw = sessionStorage.getItem(`scriptora_mod_insight:${scriptId}:${moduleKey}:${hash}`);
      if (!raw) return null;
      const parsed = JSON.parse(raw);
      return typeof parsed?.score === 'number' && Number.isFinite(parsed.score) ? parsed.score : null;
    } catch {
      return null;
    }
  };
  const localWorkspace = isLocalMode();
  const tiles = [
    {
      type: 'pacing',
      title: 'Pacing',
      desc: 'Scene word progression, length variance, and transitions.',
      icon: 'speed',
      score: hasContent ? (scores.pacing ?? null) : null,
      badge: 'Evaluated',
      telemetry: hasContent ? `${m.totalScenes || 0} ${(m.totalScenes || 0) === 1 ? 'scene' : 'scenes'} · med ${Math.round(m.sceneLengthDistribution?.median || 0)}w` : '0 scenes authored'
    },
    {
      type: 'dialogue',
      title: 'Dialogue',
      desc: 'Dialogue volume, density, block length, and speaker share.',
      icon: 'chat',
      score: hasContent ? (scores.dialogue ?? null) : null,
      badge: 'Evaluated',
      telemetry: hasContent ? `${m.totalDialogueWords || 0}w · ${m.averageDialogueLength?.totalDialogueBlocks || 0} lines` : '0 dialogue lines'
    },
    {
      type: 'formatting',
      title: 'Formatting',
      desc: 'Standard heading, cue, dialogue, and action checks.',
      icon: 'rule',
      score: hasContent ? (scores.formatting ?? null) : null,
      badge: 'Checklist',
      telemetry: hasContent ? `${Math.round((fmt.conformanceRate || 0) * 100)}% pass (${fmt.warningCount || 0} notes)` : 'Ready to check'
    },
    {
      type: 'continuity',
      title: 'Continuity',
      desc: 'Character spelling, prefix clarity, and abrupt time jumps.',
      icon: 'linear_scale',
      score: hasContent ? (scores.continuity ?? null) : null,
      badge: 'Heuristic',
      telemetry: hasContent ? `${cont.issuesCount || 0} flagged item${cont.issuesCount === 1 ? '' : 's'}` : 'No scenes indexed'
    },
    {
      type: 'character-arc',
      title: 'Character Distribution',
      desc: 'Speaking roles, dialogue share, co-occurrence & 4-quarter presence.',
      icon: 'alt_route',
      score: hasContent ? (scores.characterArc ?? null) : null,
      badge: 'Measured',
      telemetry: hasContent ? `${m.speakingCharacters || 0} speaking · ${m.totalDialogueWords || 0} words` : '0 characters'
    },
    {
      type: 'story-structure',
      title: 'Segment Balance',
      desc: 'Positional 4-quarter word & scene distribution across your script.',
      icon: 'account_tree',
      score: hasContent ? (scores.storyStructure ?? null) : null,
      badge: 'Positional',
      telemetry: hasContent ? `4 quarters · ${m.totalWords || 0} words` : '0 scenes'
    },
    {
      type: 'scene',
      title: 'Scene Breakdown',
      desc: 'Per-scene location, speaking cast, props & production elements.',
      icon: 'movie',
      score: null,
      hideScoreSlot: true,
      badge: 'Facts',
      telemetry: hasContent ? `${m.totalScenes || 0} ${(m.totalScenes || 0) === 1 ? 'scene' : 'scenes'} ready` : '0 scenes'
    },
    {
      type: 'production',
      title: 'Production',
      desc: 'Extracted Cast, Locations, Props, Vehicles, Costumes, FX & Animals.',
      icon: 'movie_creation',
      score: hasContent ? (scores.production ?? null) : null,
      badge: 'Rule Pre-Fill',
      telemetry: hasContent ? `${extraction.totalExtracted || 0} entities (${m.sceneHeadingDistribution?.uniqueLocationsCount || 0} locations)` : '0 elements'
    },
    {
      type: 'emotion',
      title: 'Emotion',
      desc: 'Emotional tone, shifts, tension & scene-linked insights.',
      icon: 'favorite',
      score: hasContent ? readCachedAiScore('emotion') : null,
      isAiModule: true,
      badge: 'AI Analysis',
      telemetry: localWorkspace ? 'Local workspace' : (hasContent ? 'Auto-analyzed' : 'Add scenes')
    },
    {
      type: 'theme',
      title: 'Theme',
      desc: 'Thematic threads, conflicting beliefs & ending review.',
      icon: 'lightbulb',
      score: hasContent ? readCachedAiScore('theme') : null,
      isAiModule: true,
      badge: 'AI Analysis',
      telemetry: localWorkspace ? 'Local workspace' : (hasContent ? 'Auto-analyzed' : 'Add scenes')
    },
    {
      type: 'cinema',
      title: 'Cinema',
      desc: 'Visual storytelling potential in the written screenplay.',
      icon: 'videocam',
      score: hasContent ? readCachedAiScore('cinema') : null,
      isAiModule: true,
      badge: 'AI Analysis',
      telemetry: localWorkspace ? 'Local workspace' : (hasContent ? 'Auto-analyzed' : 'Add scenes')
    }
  ];

  return `
    ${renderHeader('Intelligence', 'Analyse Individually')}

    <main class="flex-1 flex flex-col relative w-full pt-16 pb-20 bg-surface">
      <div class="flex flex-col w-full max-w-2xl lg:max-w-[1120px] mx-auto px-4 sm:px-6 lg:px-8 pt-2.5 pb-8 space-y-4 fade-in">

        <div class="flex items-center justify-between gap-3">
          <div class="flex items-center gap-2.5 min-w-0">
            <button id="individual-analysis-selector-back-btn" data-scriptora-back="true" data-back-fallback="/intelligence/dashboard" class="w-8 h-8 rounded-xl bg-slate-100 hover:bg-slate-200/80 text-slate-700 hover:text-slate-900 transition-colors flex items-center justify-center shrink-0 cursor-pointer" aria-label="Back" title="Back">
              <span class="material-symbols-outlined text-[18px]">arrow_back</span>
            </button>
            <div class="flex flex-col min-w-0">
              <h1 class="page-heading font-heading font-bold text-2xl sm:text-3xl text-slate-900 tracking-tight truncate">Analyse Individually</h1>
              <p class="text-xs text-slate-500 mt-0.5">Targeted screenplay metrics</p>
            </div>
          </div>
          <div class="flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-blue-50 border border-blue-100 text-blue-700 shrink-0">
            <span class="w-1.5 h-1.5 rounded-full bg-blue-600"></span>
            <span class="text-xs font-medium truncate max-w-[140px]">${script.title}</span>
          </div>
        </div>

        <div class="relative w-full">
          <span class="material-symbols-outlined absolute left-3 top-1/2 -translate-y-1/2 text-[18px] text-slate-400">search</span>
          <input class="w-full h-10 pl-9 pr-3 rounded-xl bg-white text-slate-900 border border-slate-200 placeholder:text-slate-400 text-xs focus:outline-none focus:border-blue-600 shadow-xs" id="analysis-filter-input" placeholder="Filter vectors (e.g. pacing, dialogue, formatting)..." type="text">
        </div>

        <div class="grid grid-cols-2 gap-3" id="analysis-tiles-grid">
          ${tiles.map(tile => `
            <a href="/intelligence/analysis/${tile.type}" class="analysis-tile group flex flex-col justify-between p-3.5 rounded-xl bg-white border border-slate-200/80 shadow-xs hover:shadow-sm hover:border-blue-300 transition-all active:scale-[0.98] min-h-[154px] no-underline text-inherit cursor-pointer" data-keyword="${tile.title.toLowerCase()} ${tile.desc.toLowerCase()} ${tile.badge.toLowerCase()}">
              <div>
                <div class="flex items-center justify-between gap-1">
                  <div class="w-8 h-8 rounded-lg ${tile.isAiModule ? 'bg-blue-50 text-blue-600 group-hover:bg-blue-600 group-hover:text-white' : (tile.hideScoreSlot || tile.score !== null ? 'bg-blue-50 text-blue-600 group-hover:bg-blue-600 group-hover:text-white' : 'bg-slate-100 text-slate-400')} flex items-center justify-center transition-colors">
                    <span class="material-symbols-outlined text-[19px]">${tile.icon}</span>
                  </div>
                  <span class="text-[9px] font-semibold px-1.5 py-0.5 rounded ${tile.isAiModule ? 'bg-indigo-50 text-indigo-700' : 'bg-blue-50 text-blue-700'}">${tile.badge}</span>
                </div>
                <h2 class="font-heading font-bold text-slate-900 mt-2.5 text-sm leading-tight">${tile.title}</h2>
                <p class="text-[11px] text-slate-500 mt-1 line-clamp-2 leading-relaxed">${tile.desc}</p>
              </div>

              <div class="pt-2 flex items-center justify-between gap-1 border-t border-slate-100">
                <span class="text-[10px] text-slate-500 truncate">${tile.telemetry}</span>
                ${tile.hideScoreSlot
                  ? `<span class="material-symbols-outlined text-[15px] text-blue-600 shrink-0">${tile.isAiModule ? 'auto_awesome' : 'chevron_right'}</span>`
                  : `<span class="text-xs font-bold tabular-nums ${tile.score === null ? 'text-slate-400' : 'text-blue-600'} shrink-0">${tile.score === null ? '—' : tile.score}</span>`}
              </div>
            </a>
          `).join('')}
        </div>

      </div>
    </main>

    ${renderBottomNav('intelligence')}
  `;
}

export function attachIndividualAnalysisSelectorEvents(navigate) {
  const scripts = store.state.scripts || [];
  const scriptId = store.state.selectedScriptId || scripts[0]?.id || null;
  if (scriptId && !resolveScreenplaySync(scriptId)) {
    api.getScreenplay(scriptId).then(sp => {
      if (sp && Array.isArray(sp.scenes)) {
        store.setState({ screenplay: sp });
        navigate('/intelligence/analysis', true);
      }
    }).catch(() => {});
  }

  const filterInput = document.getElementById('analysis-filter-input');
  if (filterInput) {
    filterInput.oninput = (e) => {
      const term = e.target.value.toLowerCase().trim();
      document.querySelectorAll('#analysis-tiles-grid .analysis-tile').forEach(tile => {
        const kw = tile.getAttribute('data-keyword') || '';
        tile.style.display = kw.includes(term) ? 'flex' : 'none';
      });
    };
  }
}
