import { renderHeader } from '../components/header.js';
import { renderBottomNav } from '../components/bottomNav.js';
import { store } from '../state/store.js';
import * as api from '../services/api.js';
import { isLocalMode } from '../services/dataMode.js';
import { showToast } from '../components/toast.js';
import { sanitizeCharacterList, cleanCharacterName } from '../utils/characters.js';
import {
  resolveScreenplaySync,
  resolveAnalysisSync,
  resolveProductionExtractionSync
} from '../utils/intelligenceClient.js';
import { sendAiChatMessage } from '../services/aiChatClient.js';

export const vectorDetails = {
  pacing: {
    title: 'Pacing Telemetry',
    score: null,
    icon: 'speed',
    badge: 'Deterministic Telemetry',
    desc: 'Measured scene word progression, length variance, and transition frequency.',
    questions: ['Show scene length distribution and runs', 'Show dialogue-to-action ratios', 'Which scenes are longest?'],
    findings: []
  },
  dialogue: {
    title: 'Dialogue Metrics',
    score: null,
    icon: 'chat',
    badge: 'Deterministic Telemetry',
    desc: 'Dialogue word volume, speaking density, block length averages, and speaker distribution.',
    questions: ['Show top speaking characters', 'What is the average dialogue length?', 'Compare dialogue vs action share'],
    findings: []
  },
  emotion: {
    title: 'Emotion Analysis',
    score: null,
    icon: 'favorite',
    badge: 'Not Supported Yet',
    desc: 'Emotional trajectory & sentiment classification require licensed screenplay training data and human gold labels (not yet available).',
    questions: ['Show measured dialogue density instead', 'Check Scene 1 telemetry'],
    findings: []
  },
  'character-arc': {
    title: 'Character Distribution',
    score: null,
    icon: 'alt_route',
    badge: 'Partial Deterministic',
    desc: 'Measured character appearances across scenes & quartiles (Psychological arc ML pending).',
    questions: ['Show character appearances by scene', 'Compare dialogue share across cast'],
    findings: []
  },
  continuity: {
    title: 'Continuity Checks',
    score: null,
    icon: 'linear_scale',
    badge: 'Deterministic Heuristic',
    desc: 'Heading INT/EXT consistency, time-of-day jumps, and character cue spelling similarity.',
    questions: ['Check time-of-day consistency', 'Show INT/EXT location split', 'Check character cue spelling'],
    findings: []
  },
  'story-structure': {
    title: 'Segment Balance',
    score: null,
    icon: 'account_tree',
    badge: 'Partial Deterministic',
    desc: 'Positional quartile word distribution & scene length breakdown (Plot beat ML pending).',
    questions: ['Show positional quartile breakdown', 'Show consecutive long or short scene runs'],
    findings: []
  },
  theme: {
    title: 'Theme Analysis',
    score: null,
    icon: 'lightbulb',
    badge: 'Not Supported Yet',
    desc: 'Thematic motifs & moral thesis inference require licensed screenplay training data and human gold labels (not yet available).',
    questions: ['Show top locations and cast facts'],
    findings: []
  },
  cinema: {
    title: 'Cinema & Visuals',
    score: null,
    icon: 'videocam',
    badge: 'Not Supported Yet',
    desc: 'Subjective visual style scoring requires licensed screenplay training data and human gold labels (not yet available).',
    questions: ['Show action word density by scene'],
    findings: []
  },
  scene: {
    title: 'Scene Breakdown Telemetry',
    score: null,
    icon: 'movie',
    badge: 'Measured Facts',
    desc: 'Per-scene measured word count, dialogue ratio, cast, and setting facts.',
    questions: ['Show Scene 1 measured telemetry', 'Show longest scene stats'],
    findings: []
  },
  formatting: {
    title: 'Formatting & P2 Linter',
    score: null,
    icon: 'rule',
    badge: 'P2 Rules (ds_27 CC0-1.0)',
    desc: 'Fountain 1.1 & FDX structural validation, slugline prefix checks, and cue extensions.',
    questions: ['Show formatting diagnostics', 'List lint warnings'],
    findings: []
  },
  production: {
    title: 'Production Extraction',
    score: null,
    icon: 'movie_creation',
    badge: 'Deterministic Pre-Fill',
    desc: 'Rule-based extraction of Cast, Locations, Props, Vehicles, Costumes, FX & Animals.',
    questions: ['Show extracted production elements', 'Show INT/EXT and DAY/NIGHT counts'],
    findings: []
  }
};

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export function getScreenplayData(scriptId) {
  return resolveScreenplaySync(scriptId);
}

export function getAvailableScenes(screenplay) {
  const scenes = [];
  if (screenplay && Array.isArray(screenplay.scenes) && screenplay.scenes.length > 0) {
    screenplay.scenes.forEach((sc, idx) => {
      const num = sc.number || idx + 1;
      const slug = (sc.slugline && sc.slugline.trim()) ||
        sc.blocks?.find(b => b.type === 'scene')?.content?.trim() ||
        `SCENE ${num}`;
      const blocks = Array.isArray(sc.blocks) ? sc.blocks : [];
      const hasContent = Boolean(sc.slugline?.trim()) || blocks.some(b => String(b?.content || '').trim());
      if (!hasContent && screenplay.scenes.length === 1) return;
      scenes.push({
        id: sc.id || `scene-${num}`,
        number: num,
        slugline: slug,
        blocks
      });
    });
  }
  return scenes;
}

export function getAvailableCharacters(screenplay, analysis = null) {
  if (analysis?.metrics?.characterDialogueDistribution?.length > 0) {
    return analysis.metrics.characterDialogueDistribution.map(c => ({
      name: c.name,
      dialogueWords: c.dialogueWords,
      sceneCount: c.sceneCount,
      role: c.dialogueBlocks > 0 ? 'Speaking Role' : 'Listed Character'
    }));
  }

  const candidates = [];
  if (screenplay) {
    (screenplay.characters || []).forEach(c => {
      const name = typeof c === 'string' ? c : (c.name || '');
      if (name) candidates.push(name);
    });
    (screenplay.scenes || []).forEach(sc => {
      (sc.blocks || []).forEach(b => {
        if (b.type === 'character' && b.content) candidates.push(b.content);
      });
    });
  }
  return sanitizeCharacterList(candidates).map(name => ({ name, role: 'Character' }));
}

export function getSceneDetails(sceneNum, availableScenes = [], analysis = null) {
  const scMetric = analysis?.metrics?.sceneWordCounts?.find(s => Number(s.sceneNumber) === Number(sceneNum));
  const rawSc = availableScenes.find(s => Number(s.number) === Number(sceneNum));

  if (!scMetric && !rawSc) {
    return {
      number: sceneNum,
      heading: `SCENE ${String(sceneNum).padStart(2, '0')} · No authored content`,
      meta: 'Empty Draft',
      settingFact: 'No authored scene heading found.',
      compositionFact: '0 words · 0 dialogue blocks · 0 action lines.',
      castFact: 'No speaking character cues found.',
      snippetFact: 'Open Editor to write screenplay content in this scene.',
      findings: []
    };
  }

  const words = scMetric?.words ?? 0;
  const dWords = scMetric?.dialogueWords ?? 0;
  const aWords = scMetric?.actionWords ?? 0;
  const estPages = scMetric?.estPages ?? Math.max(0.125, Number((words / 180).toFixed(2)));
  const slug = scMetric?.slugline || rawSc?.slugline || `SCENE ${sceneNum}`;
  const chars = scMetric?.charactersPresent || [];
  const sampleBlock = (rawSc?.blocks || []).find(b => b.type !== 'scene' && String(b.content || '').trim());

  return {
    number: sceneNum,
    heading: `SCENE ${String(sceneNum).padStart(2, '0')} · ${slug}`,
    meta: `${scMetric?.intExt || 'OTHER'} · ${scMetric?.timeOfDay || 'UNSPECIFIED'} · ~${estPages} pg (${words}w)`,
    settingFact: `Location: ${scMetric?.location || 'UNSPECIFIED'} · Prefix: ${scMetric?.intExt || 'OTHER'} · Time: ${scMetric?.timeOfDay || 'UNSPECIFIED'}.`,
    compositionFact: `${words} total words (${dWords} dialogue words across ${scMetric?.dialogueBlocks || 0} block(s), ${aWords} action words, D:A ratio ${scMetric?.dialogueToActionRatio ?? 'N/A'}).`,
    castFact: chars.length > 0 ? `${chars.length} speaking character(s): ${chars.join(', ')}.` : '0 speaking character cues in this scene.',
    snippetFact: sampleBlock ? `"${String(sampleBlock.content).trim().slice(0, 140)}" (${sampleBlock.type})` : 'No dialogue or action blocks yet.',
    findings: [
      {
        scene: `SCENE ${String(sceneNum).padStart(2, '0')} · ~${estPages} pg`,
        tag: 'Measured Fact',
        title: `${slug} (${words} words)`,
        desc: `${dWords} dialogue words · ${aWords} action words · Cast: ${chars.join(', ') || 'None'}.`,
        targetScene: sceneNum
      }
    ]
  };
}

export function getCharacterDetails(charName, screenplay, analysis = null) {
  const norm = cleanCharacterName(charName || '');
  const key = norm.toUpperCase();
  const entry = analysis?.metrics?.characterDialogueDistribution?.find(c => c.name === key) || null;
  const prog = analysis?.telemetry?.characterPresenceProgression?.find(c => c.name === key) || null;

  if (!key || (!entry && (!screenplay?.scenes || screenplay.scenes.length === 0))) {
    return {
      name: norm || 'None',
      role: 'No Characters',
      scenesCount: '0 scenes tracked',
      qSummary: 'No character dialogue blocks detected in active screenplay.',
      shareText: '0% of dialogue',
      spanText: 'N/A',
      avgWordsPerBlock: '0',
      quartileBars: [0, 0, 0, 0],
      synthesis: 'Add character cues and dialogue in the Editor to track deterministic speaker distribution.',
      findings: []
    };
  }

  const scenesPresent = entry?.scenesPresent || [];
  const avgPerBlock = entry?.dialogueBlocks > 0 ? (entry.dialogueWords / entry.dialogueBlocks).toFixed(1) : '0.0';
  const qBars = prog?.quartileScenes || [0, 0, 0, 0];

  return {
    name: key,
    role: entry?.dialogueBlocks > 0 ? 'Speaking Role' : 'Character',
    scenesCount: `${entry?.sceneCount || 0} scene${entry?.sceneCount === 1 ? '' : 's'} tracked`,
    qSummary: `Quartile Scene Appearances: Q1=${qBars[0]}, Q2=${qBars[1]}, Q3=${qBars[2]}, Q4=${qBars[3]}`,
    shareText: `${entry?.sharePct ?? 0}% dialogue share (${entry?.dialogueWords ?? 0} words across ${entry?.dialogueBlocks ?? 0} block(s))`,
    spanText: entry?.firstScene && entry?.lastScene ? `Scenes ${entry.firstScene} to ${entry.lastScene}` : 'N/A',
    avgWordsPerBlock: avgPerBlock,
    quartileBars: qBars,
    synthesis: `Measured presence only: ${key} speaks ${entry?.dialogueWords ?? 0} words (${entry?.sharePct ?? 0}% of script dialogue) across ${entry?.sceneCount ?? 0} scene(s). Deep psychological arc scoring requires licensed screenplay training data and human gold labels (not yet available).`,
    findings: scenesPresent.slice(0, 6).map(scNum => ({
      scene: `SCENE ${String(scNum).padStart(2, '0')}`,
      tag: 'Speaker Presence',
      title: `${key} appears in Scene ${scNum}`,
      desc: `Tracked deterministically from character cue in Scene ${scNum}.`,
      targetScene: scNum
    }))
  };
}

function buildVectorFindings(type, analysis, extraction, currentSceneData, currentCharData) {
  const m = analysis?.metrics || {};
  const t = analysis?.telemetry || {};
  const fmt = analysis?.formatting || {};
  const cont = analysis?.continuity || {};

  if (type === 'formatting') {
    return (fmt.findings || []).slice(0, 12).map(f => ({
      scene: `Line ${f.line_number ?? '?'}`,
      tag: `${f.severity} · ${f.rule_id}`,
      title: f.message,
      desc: f.suggestion || 'Verify formatting rule in Editor.',
      targetScene: 1
    }));
  }

  if (type === 'continuity') {
    return (cont.issues || []).slice(0, 12).map(i => ({
      scene: `SCENE ${String(i.sceneNumber).padStart(2, '0')}`,
      tag: `${i.severity} · ${i.code}`,
      title: i.message,
      desc: 'Detected deterministically from scene headings and character roster.',
      targetScene: i.sceneNumber || 1
    }));
  }

  if (type === 'pacing') {
    const items = [];
    (t.consecutiveLongSceneDetection || []).forEach(r => {
      items.push({
        scene: `Scenes ${r.startScene}–${r.endScene}`,
        tag: 'Long-Scene Run',
        title: `${r.length} consecutive long scenes (${r.totalWords} words total)`,
        desc: `Measured run exceeding long-scene word threshold (${m.sceneLengthDistribution?.longSceneWordThreshold}w).`,
        targetScene: r.startScene
      });
    });
    (t.consecutiveShortSceneDetection || []).forEach(r => {
      items.push({
        scene: `Scenes ${r.startScene}–${r.endScene}`,
        tag: 'Short-Scene Run',
        title: `${r.length} consecutive short scenes (${r.totalWords} words total)`,
        desc: `Rapid multi-scene beat sequence below short-scene threshold (${m.sceneLengthDistribution?.shortSceneWordThreshold}w).`,
        targetScene: r.startScene
      });
    });
    const longest = [...(m.sceneWordCounts || [])].sort((a, b) => b.words - a.words).slice(0, 3);
    longest.forEach(sc => {
      items.push({
        scene: `SCENE ${String(sc.sceneNumber).padStart(2, '0')}`,
        tag: 'Measured Peak Length',
        title: `${sc.slugline} (${sc.words} words)`,
        desc: `${sc.dialogueWords} dialogue words · ${sc.actionWords} action words · D:A ${sc.dialogueToActionRatio ?? 'N/A'}.`,
        targetScene: sc.sceneNumber
      });
    });
    return items;
  }

  if (type === 'dialogue') {
    return (m.characterDialogueDistribution || []).slice(0, 6).map(ch => ({
      scene: ch.firstScene ? `SCENE ${String(ch.firstScene).padStart(2, '0')}` : 'Cast Roster',
      tag: `${ch.sharePct}% Dialogue Share`,
      title: `${ch.name} — ${ch.dialogueWords} words`,
      desc: `${ch.dialogueBlocks} dialogue block(s) across ${ch.sceneCount} scene(s).`,
      targetScene: ch.firstScene || 1
    }));
  }

  if (type === 'production') {
    return (extraction?.items || []).slice(0, 12).map(it => ({
      scene: `SCENE ${String(it.sceneNumber).padStart(2, '0')}`,
      tag: `${it.category} · ${it.uncertain ? 'Needs Review' : 'Rule Match'}`,
      title: it.name,
      desc: `Source snippet: "${it.sourceSnippet || ''}" (${it.extractionRule}).`,
      targetScene: it.sceneNumber || 1
    }));
  }

  if (type === 'scene') return currentSceneData.findings || [];
  if (type === 'character-arc') return currentCharData.findings || [];

  return [];
}

function renderRealPacingChart(progression = [], medianWords = 0) {
  if (!progression || progression.length === 0) {
    return '<div class="p-6 text-center text-xs text-slate-400">No authored scenes to plot yet. Write or import a screenplay to visualize scene word progression.</div>';
  }
  const maxW = Math.max(10, ...progression.map(s => s.words));
  const width = 640;
  const height = 190;
  const padX = 48;
  const padTop = 28;
  const padBot = 26;
  const usableW = width - padX * 2;
  const usableH = height - padTop - padBot;

  const coords = progression.map((sc, idx) => {
    const x = progression.length === 1
      ? width / 2
      : padX + (idx / (progression.length - 1)) * usableW;
    const y = padTop + usableH - (sc.words / maxW) * usableH;
    return { ...sc, x: Number(x.toFixed(1)), y: Number(y.toFixed(1)), idx };
  });

  const linePoints = coords.map(c => `${c.x},${c.y}`).join(' ');
  const areaPath = coords.length > 1
    ? `M ${coords[0].x} ${height - padBot} L ${coords.map(c => `${c.x} ${c.y}`).join(' L ')} L ${coords[coords.length - 1].x} ${height - padBot} Z`
    : '';
  const medianY = Number((padTop + usableH - (medianWords / maxW) * usableH).toFixed(1));

  return `
    <svg class="w-full h-full" preserveAspectRatio="xMidYMid meet" viewBox="0 0 ${width} ${height}">
      <defs>
        <linearGradient id="realPacingGrad" x1="0%" x2="0%" y1="0%" y2="100%">
          <stop offset="0%" stop-color="#2563eb" stop-opacity="0.24"></stop>
          <stop offset="100%" stop-color="#2563eb" stop-opacity="0.0"></stop>
        </linearGradient>
      </defs>
      <line stroke="#cbd5e1" stroke-dasharray="4 4" stroke-width="1" x1="${padX}" x2="${width - padX}" y1="${medianY}" y2="${medianY}"></line>
      <text x="${width - padX}" y="14" fill="#64748b" font-size="10" font-family="Inter" font-weight="600" text-anchor="end">Median: ${medianWords}w</text>
      ${areaPath ? `<path d="${areaPath}" fill="url(#realPacingGrad)"></path>` : ''}
      ${coords.length > 1 ? `<polyline fill="none" stroke="#2563eb" stroke-linecap="round" stroke-linejoin="round" stroke-width="2.4" points="${linePoints}"></polyline>` : ''}
      ${coords.map((c, i) => {
        const showLabel = progression.length <= 14 || c.lengthBucket === 'long' || i === 0 || i === progression.length - 1;
        const placeBelow = c.y > height - padBot - 20;
        const labelY = placeBelow ? Math.min(height - 6, c.y + 16) : Math.max(22, c.y - 10);
        const anchor = i === 0 ? 'start' : (i === progression.length - 1 ? 'end' : 'middle');
        const labelX = i === 0 ? Math.max(6, c.x - 10) : (i === progression.length - 1 ? Math.min(width - 6, c.x + 10) : c.x);
        return `
        <g class="cursor-pointer group" data-jump-scene="${c.sceneNumber}">
          <title>Scene ${c.sceneNumber}: ${escapeHtml(c.slugline)} (${c.words} words)</title>
          <circle cx="${c.x}" cy="${c.y}" fill="${c.lengthBucket === 'long' ? '#1d4ed8' : '#ffffff'}" r="4.5" stroke="#2563eb" stroke-width="2"></circle>
          ${showLabel
            ? `<text fill="#475569" font-family="Inter" font-size="10" font-weight="600" text-anchor="${anchor}" x="${labelX}" y="${labelY}">Sc.${c.sceneNumber} (${c.words}w)</text>`
            : ''}
        </g>`;
      }).join('')}
    </svg>
  `;
}

function renderUnsupportedPanel(title, reason) {
  return `
    <section class="bg-white rounded-2xl p-5 shadow-xs border border-slate-200/80 flex flex-col gap-3">
      <div class="flex items-center justify-between gap-2">
        <div class="flex items-center gap-2">
          <span class="material-symbols-outlined text-slate-400 text-[20px]">science</span>
          <h2 class="font-heading font-bold text-sm sm:text-base text-slate-900 tracking-tight">${escapeHtml(title)}</h2>
        </div>
        <span class="px-2.5 py-1 rounded-full bg-slate-100 text-slate-600 text-[11px] font-semibold">Not Yet Supported</span>
      </div>
      <div class="p-4 rounded-xl bg-slate-50 border border-slate-200/70 text-xs text-slate-600 leading-relaxed space-y-2">
        <p><strong class="text-slate-800">Honest Capability Boundary:</strong> ${escapeHtml(reason)}</p>
        <p class="text-[11px] text-slate-500">SCRIPTORA displays only verifiable deterministic measurements and formatting rules. No placeholder graphs or fabricated scores are generated for this vector.</p>
      </div>
    </section>
  `;
}

function renderMainVisualContent(type, analysis, extraction, screenplayContext = {}) {
  const m = analysis?.metrics || {};
  const t = analysis?.telemetry || {};
  const fmt = analysis?.formatting || {};
  const cont = analysis?.continuity || {};
  const adv = analysis?.advanced || {};
  const activeScriptId = analysis?.script?.id || '';
  const { availableScenes = [], currentSceneData = {}, availableChars = [], currentCharData = {} } = screenplayContext;

  switch (type) {
    case 'pacing': {
      const dist = m.sceneLengthDistribution || {};
      const progression = t.sceneWordCountProgression || [];
      return `
        <section class="bg-white rounded-2xl p-5 shadow-xs border border-slate-200/80 flex flex-col gap-3">
          <div class="flex items-center justify-between">
            <div class="flex items-center gap-2">
              <span class="material-symbols-outlined text-blue-600 text-[20px]">show_chart</span>
              <h2 class="font-heading font-bold text-sm sm:text-base text-slate-900 tracking-tight">Scene Word-Count Progression</h2>
            </div>
            <span class="px-2.5 py-1 rounded-full bg-blue-50 text-blue-700 text-xs font-semibold">${m.totalScenes || 0} Scenes · ${m.totalWords || 0} Words</span>
          </div>
          <div class="relative w-full h-44 lg:h-56 my-1 select-none bg-slate-50/60 rounded-xl p-2 border border-slate-100 overflow-hidden">
            ${renderRealPacingChart(progression, dist.median || 0)}
          </div>
          <div class="grid grid-cols-2 sm:grid-cols-4 gap-2 text-xs">
            <div class="p-2.5 rounded-xl bg-slate-50 border border-slate-100">
              <span class="text-[10px] font-bold uppercase text-slate-400 block">D:A Ratio</span>
              <span class="font-mono font-bold text-slate-900">${t.dialogueToActionRatio ?? 0}</span>
            </div>
            <div class="p-2.5 rounded-xl bg-slate-50 border border-slate-100">
              <span class="text-[10px] font-bold uppercase text-slate-400 block">Mean / Median</span>
              <span class="font-mono font-bold text-slate-900">${dist.mean || 0}w / ${dist.median || 0}w</span>
            </div>
            <div class="p-2.5 rounded-xl bg-slate-50 border border-slate-100">
              <span class="text-[10px] font-bold uppercase text-slate-400 block">StdDev / CV</span>
              <span class="font-mono font-bold text-slate-900">${dist.stdDev || 0}w (${dist.coefficientOfVariation || 0})</span>
            </div>
            <div class="p-2.5 rounded-xl bg-slate-50 border border-slate-100">
              <span class="text-[10px] font-bold uppercase text-slate-400 block">Transitions</span>
              <span class="font-mono font-bold text-slate-900">${t.sceneTransitionFrequency?.explicitTransitions || 0} (${t.sceneTransitionFrequency?.transitionsPerScene || 0}/sc)</span>
            </div>
          </div>
          <p class="text-[11px] text-slate-500 bg-slate-50 p-2.5 rounded-xl border border-slate-100">
            <strong>Telemetry Disclaimer:</strong> These values measure quantitative word counts, variance (${dist.min || 0}w–${dist.max || 0}w), and consecutive long (${t.consecutiveLongSceneDetection?.length || 0}) or short (${t.consecutiveShortSceneDetection?.length || 0}) scene runs—not subjective artistic pacing quality.
          </p>
        </section>
      `;
    }

    case 'dialogue': {
      const progression = t.sceneWordCountProgression || [];
      const maxDlg = Math.max(1, ...progression.map(s => s.dialogueWords));
      const avg = m.averageDialogueLength || {};
      const topChars = (m.characterDialogueDistribution || []).slice(0, 6);
      return `
        <section class="bg-white rounded-2xl p-5 shadow-xs border border-slate-200/80 flex flex-col gap-3">
          <div class="flex items-center justify-between">
            <div class="flex items-center gap-2">
              <span class="material-symbols-outlined text-blue-600 text-[20px]">chat</span>
              <h2 class="font-heading font-bold text-sm sm:text-base text-slate-900 tracking-tight">Dialogue Distribution by Scene</h2>
            </div>
            <span class="px-2.5 py-1 rounded-full bg-slate-100 text-slate-700 text-xs font-semibold">${avg.totalDialogueExchanges || 0} Exchanges · ${m.totalDialogueWords || 0}w</span>
          </div>
          <div class="bg-slate-50/60 rounded-xl p-3 border border-slate-100">
            ${progression.length === 0
              ? '<p class="text-xs text-slate-400 text-center py-6">No authored scenes to measure.</p>'
              : `<div class="h-28 w-full flex items-end gap-1 px-1">
                  ${progression.slice(0, 32).map(sc => {
                    const pct = sc.dialogueWords > 0 ? Math.max(8, Math.round((sc.dialogueWords / maxDlg) * 100)) : 3;
                    return `<div class="flex-1 flex flex-col items-center justify-end h-full cursor-pointer group" data-jump-scene="${sc.sceneNumber}" title="Scene ${sc.sceneNumber}: ${sc.dialogueWords} dialogue words">
                      <div class="w-full ${sc.dialogueWords > 0 ? 'bg-blue-600 group-hover:bg-blue-700' : 'bg-slate-200'} rounded-t-sm" style="height:${pct}%;"></div>
                    </div>`;
                  }).join('')}
                </div>`
            }
          </div>
          <div class="grid grid-cols-3 gap-2 text-xs">
            <div class="p-2.5 rounded-xl bg-slate-50 border border-slate-100">
              <span class="text-[10px] font-bold uppercase text-slate-400 block">Density</span>
              <span class="font-mono font-bold text-slate-900">${((t.dialogueDensity || 0) * 100).toFixed(1)}%</span>
            </div>
            <div class="p-2.5 rounded-xl bg-slate-50 border border-slate-100">
              <span class="text-[10px] font-bold uppercase text-slate-400 block">Words / Block</span>
              <span class="font-mono font-bold text-slate-900">${avg.wordsPerDialogueBlock || 0}</span>
            </div>
            <div class="p-2.5 rounded-xl bg-slate-50 border border-slate-100">
              <span class="text-[10px] font-bold uppercase text-slate-400 block">Speakers</span>
              <span class="font-mono font-bold text-slate-900">${m.speakingCharacters || 0} / ${m.uniqueCharacters || 0}</span>
            </div>
          </div>
          ${topChars.length > 0 ? `
            <div class="space-y-2 pt-2 border-t border-slate-100">
              <span class="text-[10px] font-bold uppercase tracking-wider text-slate-500">Speaker Word Share</span>
              ${topChars.map(c => `
                <div class="space-y-0.5 text-xs">
                  <div class="flex justify-between">
                    <span class="font-semibold text-slate-800">${escapeHtml(c.name)}</span>
                    <span class="font-mono text-slate-600">${c.dialogueWords}w (${c.sharePct}%)</span>
                  </div>
                  <div class="w-full h-1.5 rounded-full bg-slate-100 overflow-hidden">
                    <div class="h-full bg-blue-600 rounded-full" style="width:${Math.min(100, c.sharePct)}%"></div>
                  </div>
                </div>
              `).join('')}
            </div>` : ''}
          ${(adv.dialogueIntelligence?.characterPatterns || []).length > 0 ? `
            <div class="space-y-2 pt-2 border-t border-slate-100">
              <div class="flex items-center justify-between">
                <span class="text-[10px] font-bold uppercase tracking-wider text-slate-500">Dialogue Patterns (Measured)</span>
                <span class="text-[10px] text-slate-400">TTR &amp; Repetition</span>
              </div>
              ${adv.dialogueIntelligence.characterPatterns.slice(0, 5).map(cp => `
                <div class="p-2.5 rounded-xl bg-slate-50 border border-slate-100 text-xs flex flex-col gap-1">
                  <div class="flex items-center justify-between">
                    <strong class="text-slate-900">${escapeHtml(cp.name)}</strong>
                    <span class="font-mono text-[11px] text-slate-600">Q: ${Math.round((cp.questionRate || 0) * 100)}% · !: ${Math.round((cp.exclamationRate || 0) * 100)}%${cp.lexicalDiversityTTR !== null ? ` · TTR: ${cp.lexicalDiversityTTR}` : ''}</span>
                  </div>
                  ${cp.topRepeatedBigrams?.length ? `<div class="text-[11px] text-slate-500">Repeated: ${cp.topRepeatedBigrams.map(b => `"${escapeHtml(b.phrase)}" (${b.count}x)`).join(', ')}</div>` : ''}
                  ${cp.longestBlock?.words > 0 && activeScriptId && cp.longestBlock.sceneId ? `<a href="/editor/${encodeURIComponent(activeScriptId)}?sceneId=${encodeURIComponent(cp.longestBlock.sceneId)}" class="text-[11px] text-blue-600 hover:text-blue-700 font-medium no-underline">Longest block (${cp.longestBlock.words}w) in Scene #${cp.longestBlock.sceneNumber} →</a>` : ''}
                </div>
              `).join('')}
              <p class="text-[10px] text-slate-400">${escapeHtml(adv.dialogueIntelligence?.limitation || '')}</p>
            </div>` : ''}
        </section>
      `;
    }

    case 'formatting': {
      const sh = m.sceneHeadingDistribution || {};
      const pct = Math.round((fmt.conformanceRate || 0) * 100);
      return `
        <section class="bg-white rounded-2xl p-5 shadow-xs border border-slate-200/80 flex flex-col gap-4">
          <div class="flex items-center justify-between">
            <div class="flex items-center gap-2">
              <span class="material-symbols-outlined text-blue-600 text-[20px]">rule</span>
              <h2 class="font-heading font-bold text-sm sm:text-base text-slate-900 tracking-tight">P2 Formatting &amp; Linter Conformance</h2>
            </div>
            <span class="px-2.5 py-1 rounded-full bg-emerald-50 text-emerald-700 text-xs font-semibold">${escapeHtml(fmt.ruleSetVersion || 'p2-js')}</span>
          </div>
          <div class="grid grid-cols-2 sm:grid-cols-4 gap-2 text-xs">
            <div class="p-3 rounded-xl bg-slate-50 border border-slate-100">
              <span class="text-[10px] font-bold uppercase text-slate-400 block">Conformance</span>
              <span class="font-mono font-bold text-lg text-slate-900">${pct}%</span>
            </div>
            <div class="p-3 rounded-xl bg-slate-50 border border-slate-100">
              <span class="text-[10px] font-bold uppercase text-slate-400 block">Elements</span>
              <span class="font-mono font-bold text-lg text-slate-900">${fmt.elementCount || 0}</span>
            </div>
            <div class="p-3 rounded-xl bg-slate-50 border border-slate-100">
              <span class="text-[10px] font-bold uppercase text-slate-400 block">Errors / Warn</span>
              <span class="font-mono font-bold text-lg text-slate-900">${fmt.errorCount || 0} / ${fmt.warningCount || 0}</span>
            </div>
            <div class="p-3 rounded-xl bg-slate-50 border border-slate-100">
              <span class="text-[10px] font-bold uppercase text-slate-400 block">Std Headings</span>
              <span class="font-mono font-bold text-lg text-slate-900">${sh.standardHeadings || 0}/${sh.totalHeadings || 0}</span>
            </div>
          </div>
          <p class="text-[11px] text-slate-500">Rule Provenance: ${escapeHtml(fmt.provenance || 'ds_27_screenplay_format_conventions (CC0-1.0)')}.</p>
        </section>
      `;
    }

    case 'continuity': {
      const ie = m.interiorExteriorDistribution || {};
      const dn = m.dayNightDistribution || {};
      return `
        <section class="bg-white rounded-2xl p-5 shadow-xs border border-slate-200/80 flex flex-col gap-4">
          <div class="flex items-center justify-between">
            <div class="flex items-center gap-2">
              <span class="material-symbols-outlined text-blue-600 text-[20px]">linear_scale</span>
              <h2 class="font-heading font-bold text-sm sm:text-base text-slate-900 tracking-tight">Deterministic Setting &amp; Entity Continuity</h2>
            </div>
            <span class="px-2.5 py-1 rounded-full bg-slate-100 text-slate-700 text-xs font-semibold">${cont.issuesCount || 0} Flags</span>
          </div>
          <div class="grid grid-cols-2 gap-2 text-xs">
            <div class="p-3 rounded-xl bg-slate-50 border border-slate-100">
              <span class="font-bold text-slate-900 block">Locations (${m.sceneHeadingDistribution?.uniqueLocationsCount || 0})</span>
              <span class="text-[11px] text-slate-500">INT: ${ie.INT || 0} · EXT: ${ie.EXT || 0} · INT/EXT: ${ie.INT_EXT || 0}</span>
            </div>
            <div class="p-3 rounded-xl bg-slate-50 border border-slate-100">
              <span class="font-bold text-slate-900 block">Time-of-Day Distribution</span>
              <span class="text-[11px] text-slate-500">DAY: ${dn.DAY || 0} · NIGHT: ${dn.NIGHT || 0} · Unspec: ${dn.OTHER_OR_UNSPECIFIED || 0}</span>
            </div>
          </div>
          ${(adv.continuityIntelligence?.locationVariants || []).length > 0 ? `
            <div class="space-y-1.5 pt-2 border-t border-slate-100">
              <span class="text-[10px] font-bold uppercase tracking-wider text-amber-700">Possible Location Variants (Needs Review)</span>
              ${adv.continuityIntelligence.locationVariants.slice(0, 5).map(lv => `
                <div class="p-2.5 rounded-xl bg-amber-50/60 border border-amber-200 text-xs flex items-center justify-between gap-2">
                  <span><strong>${escapeHtml(lv.locationA)}</strong> (Sc ${lv.scenesA.join(',')}) vs <strong>${escapeHtml(lv.locationB)}</strong> (Sc ${lv.scenesB.join(',')})</span>
                </div>
              `).join('')}
            </div>` : ''}
        </section>
      `;
    }

    case 'character-arc':
      return `
        <section class="bg-white rounded-2xl p-5 shadow-xs border border-slate-200/80 flex flex-col gap-4">
          <div class="flex items-center justify-between gap-2">
            <div class="flex items-center gap-2">
              <span class="material-symbols-outlined text-blue-600 text-[20px]">alt_route</span>
              <h2 class="font-heading font-bold text-sm sm:text-base text-slate-900 tracking-tight">Character Appearance &amp; Dialogue Telemetry</h2>
            </div>
            <span id="char-role-badge" class="px-2.5 py-1 rounded-full bg-amber-50 text-amber-700 border border-amber-200 text-xs font-semibold shrink-0">${escapeHtml(currentCharData.role || 'Character')}</span>
          </div>
          <div class="flex items-center justify-between gap-2" id="char-arc-selector-row">
            <div class="flex items-center gap-2">
              <span class="text-[10px] font-bold uppercase tracking-wider text-slate-400 font-mono">Character</span>
              <div class="relative inline-flex items-center shrink-0">
                <select id="analysis-char-selector" class="h-7 pl-2.5 pr-6 rounded-lg bg-white border border-slate-200 text-slate-800 text-xs font-semibold appearance-none cursor-pointer focus:outline-none">
                  ${availableChars.length > 0
                    ? availableChars.map(c => `<option value="${escapeHtml(c.name)}" ${c.name.toUpperCase() === (currentCharData.name || '').toUpperCase() ? 'selected' : ''}>${escapeHtml(c.name)}</option>`).join('')
                    : '<option value="">No characters yet</option>'}
                </select>
                <span class="material-symbols-outlined text-[14px] text-slate-500 absolute right-1.5 pointer-events-none">expand_more</span>
              </div>
            </div>
            <span class="text-[11px] text-slate-500 font-medium" id="char-scenes-count">${escapeHtml(currentCharData.scenesCount)}</span>
          </div>
          <div class="grid grid-cols-1 sm:grid-cols-3 gap-2 text-xs">
            <div class="p-3 rounded-xl bg-slate-50 border border-slate-100">
              <span class="text-[10px] font-bold uppercase text-slate-400 block">Dialogue Share</span>
              <span id="char-share-text" class="font-semibold text-slate-900">${escapeHtml(currentCharData.shareText)}</span>
            </div>
            <div class="p-3 rounded-xl bg-slate-50 border border-slate-100">
              <span class="text-[10px] font-bold uppercase text-slate-400 block">Scene Span</span>
              <span id="char-span-text" class="font-semibold text-slate-900">${escapeHtml(currentCharData.spanText)}</span>
            </div>
            <div class="p-3 rounded-xl bg-slate-50 border border-slate-100">
              <span class="text-[10px] font-bold uppercase text-slate-400 block">Avg Words / Block</span>
              <span id="char-avg-words" class="font-mono font-bold text-slate-900">${escapeHtml(currentCharData.avgWordsPerBlock)}</span>
            </div>
          </div>
          <div class="p-3 rounded-xl bg-slate-50 border border-slate-100 text-xs text-slate-600" id="char-q-summary">
            ${escapeHtml(currentCharData.qSummary)}
          </div>
          <p id="char-synthesis-desc" class="text-[11px] text-slate-500 leading-relaxed">${escapeHtml(currentCharData.synthesis)}</p>
          ${(adv.characterIntelligence?.coOccurrencePairs || []).length > 0 ? `
            <div class="space-y-1.5 pt-2 border-t border-slate-100">
              <span class="text-[10px] font-bold uppercase tracking-wider text-slate-500">Scene Co-Occurrence Pairs (Measured)</span>
              <div class="grid grid-cols-1 sm:grid-cols-2 gap-1.5 text-xs">
                ${adv.characterIntelligence.coOccurrencePairs.slice(0, 6).map(p => `
                  <div class="px-2.5 py-1.5 rounded-lg bg-slate-50 border border-slate-100 flex items-center justify-between">
                    <span class="font-medium text-slate-800 truncate">${escapeHtml(p.charA)} + ${escapeHtml(p.charB)}</span>
                    <span class="font-mono text-[11px] text-blue-700 shrink-0">${p.sharedSceneCount} sc</span>
                  </div>
                `).join('')}
              </div>
              <p class="text-[10px] text-slate-400">${escapeHtml(adv.characterIntelligence?.limitation || '')}</p>
            </div>` : ''}
        </section>
      `;

    case 'story-structure': {
      const q = t.positionalQuartileWords || {};
      const totalW = Math.max(1, q.totalWords || 0);
      const qPcts = [q.q1Words || 0, q.q2Words || 0, q.q3Words || 0, q.q4Words || 0].map(w => Math.round((w / totalW) * 100));
      const dist = m.sceneLengthDistribution || {};
      return `
        <section class="bg-white rounded-2xl p-5 shadow-xs border border-slate-200/80 flex flex-col gap-4">
          <div class="flex items-center justify-between">
            <div class="flex items-center gap-2">
              <span class="material-symbols-outlined text-blue-600 text-[20px]">account_tree</span>
              <h2 class="font-heading font-bold text-sm sm:text-base text-slate-900 tracking-tight">Positional Segment Distribution</h2>
            </div>
            <span class="px-2.5 py-1 rounded-full bg-amber-50 text-amber-700 border border-amber-200 text-xs font-semibold">Positional Facts Only</span>
          </div>
          <div class="space-y-2 text-xs">
            <div class="flex justify-between text-[11px] font-semibold text-slate-600">
              <span>Seg 1 (${qPcts[0]}%)</span>
              <span>Seg 2 (${qPcts[1]}%)</span>
              <span>Seg 3 (${qPcts[2]}%)</span>
              <span>Seg 4 (${qPcts[3]}%)</span>
            </div>
            <div class="w-full h-3 rounded-full bg-slate-200 flex overflow-hidden">
              <div class="h-full bg-blue-300" style="width:${qPcts[0]}%"></div>
              <div class="h-full bg-blue-500" style="width:${qPcts[1]}%"></div>
              <div class="h-full bg-blue-600" style="width:${qPcts[2]}%"></div>
              <div class="h-full bg-indigo-700" style="width:${qPcts[3]}%"></div>
            </div>
          </div>
          <div class="grid grid-cols-3 gap-2 text-xs">
            <div class="p-2.5 rounded-xl bg-slate-50 border border-slate-100">
              <span class="text-[10px] font-bold uppercase text-slate-400 block">Short Scenes</span>
              <span class="font-mono font-bold text-slate-900">${dist.shortScenesCount || 0}</span>
            </div>
            <div class="p-2.5 rounded-xl bg-slate-50 border border-slate-100">
              <span class="text-[10px] font-bold uppercase text-slate-400 block">Medium Scenes</span>
              <span class="font-mono font-bold text-slate-900">${dist.mediumScenesCount || 0}</span>
            </div>
            <div class="p-2.5 rounded-xl bg-slate-50 border border-slate-100">
              <span class="text-[10px] font-bold uppercase text-slate-400 block">Long Scenes</span>
              <span class="font-mono font-bold text-slate-900">${dist.longScenesCount || 0}</span>
            </div>
          </div>
          <p class="text-[11px] text-slate-500">This chart divides existing scenes into 4 equal positional quartiles. Automated Act/Turning-Point plot prediction requires licensed screenplay training data and human gold labels (not yet available).</p>
          ${adv.structureAnalysis?.hasExplicitActs ? `
            <div class="space-y-1.5 pt-2 border-t border-slate-100">
              <span class="text-[10px] font-bold uppercase tracking-wider text-emerald-700">Explicit Act Markers Detected (Measured)</span>
              <div class="grid grid-cols-2 sm:grid-cols-3 gap-2 text-xs">
                ${adv.structureAnalysis.acts.map(a => `
                  <div class="p-2 rounded-lg bg-emerald-50/50 border border-emerald-200">
                    <strong class="text-slate-900 block truncate">${escapeHtml(a.label)}</strong>
                    <span class="text-[11px] text-slate-600">Sc ${a.startScene}–${a.endScene} (${a.sceneCount} sc · ${a.wordCount}w)</span>
                  </div>
                `).join('')}
              </div>
            </div>` : ''}
          ${(adv.recurringElements?.topSceneTerms || []).length > 0 ? `
            <div class="space-y-1.5 pt-2 border-t border-slate-100">
              <span class="text-[10px] font-bold uppercase tracking-wider text-slate-500">Exploratory Recurring Terms (Heuristic)</span>
              <div class="flex flex-wrap gap-1.5">
                ${adv.recurringElements.topSceneTerms.slice(0, 10).map(rt => `
                  <span class="px-2 py-0.5 rounded-full bg-slate-100 text-slate-700 text-[11px]">${escapeHtml(rt.term)} (${rt.sceneCount} sc)</span>
                `).join('')}
              </div>
              <p class="text-[10px] text-slate-400">${escapeHtml(adv.recurringElements?.disclaimer || '')}</p>
            </div>` : ''}
        </section>
      `;
    }

    case 'production': {
      const bc = extraction?.byCategory || {};
      const scriptId = analysis?.script?.id || '';
      return `
        <section class="bg-white rounded-2xl p-5 shadow-xs border border-slate-200/80 flex flex-col gap-4">
          <div class="flex items-center justify-between">
            <div class="flex items-center gap-2">
              <span class="material-symbols-outlined text-blue-600 text-[20px]">movie_creation</span>
              <h2 class="font-heading font-bold text-sm sm:text-base text-slate-900 tracking-tight">Deterministic Production Extraction Preview</h2>
            </div>
            <span class="px-2.5 py-1 rounded-full bg-blue-50 text-blue-700 text-xs font-semibold">${extraction?.totalExtracted || 0} Elements</span>
          </div>
          <div class="grid grid-cols-3 sm:grid-cols-4 gap-2 text-xs">
            ${['Cast', 'Locations', 'Props', 'Vehicles', 'Costumes', 'Practical FX', 'Animals'].map(cat => `
              <div class="bg-slate-50 rounded-xl p-2.5 border border-slate-200/70">
                <span class="text-[10px] font-bold uppercase text-slate-400 block">${cat}</span>
                <span class="font-heading text-base font-bold text-slate-900">${bc[cat] || 0}</span>
              </div>
            `).join('')}
          </div>
          <div class="flex items-center justify-between gap-2 p-3 rounded-xl bg-amber-50/70 border border-amber-200/80 text-xs text-amber-900">
            <span>Extracted items carry originating scene snippets and are marked <strong>Needs Review</strong> until confirmed.</span>
            <a href="/production/breakdown?scriptId=${encodeURIComponent(scriptId)}" class="shrink-0 px-3 py-1.5 rounded-lg bg-blue-600 text-white font-semibold no-underline">Open Breakdown</a>
          </div>
        </section>
      `;
    }

    case 'scene':
      return `
        <section class="bg-white rounded-2xl p-5 shadow-xs border border-slate-200/80 flex flex-col gap-4">
          <div class="p-4 rounded-xl bg-slate-50 border border-slate-200/80 flex flex-col gap-2">
            <div class="flex items-center justify-between gap-2">
              <div class="flex items-center gap-2">
                <span class="text-[10px] font-bold uppercase tracking-wider text-blue-600 font-mono">Target Scene</span>
                <div class="relative inline-flex items-center shrink-0">
                  <select id="analysis-scene-selector" class="h-7 pl-2.5 pr-6 rounded-lg bg-white border border-slate-200 text-slate-800 text-xs font-semibold appearance-none cursor-pointer focus:outline-none">
                    ${availableScenes.length > 0
                      ? availableScenes.map(s => `<option value="${s.number}" ${String(s.number) === String(currentSceneData.number) ? 'selected' : ''}>Scene ${s.number}</option>`).join('')
                      : '<option value="1">Scene 1 (Empty)</option>'}
                  </select>
                  <span class="material-symbols-outlined text-[14px] text-slate-500 absolute right-1.5 pointer-events-none">expand_more</span>
                </div>
              </div>
              <span id="target-scene-meta" class="text-[11px] font-medium text-slate-500 truncate">${escapeHtml(currentSceneData.meta)}</span>
            </div>
            <h2 id="target-scene-heading" class="font-heading font-bold text-base text-slate-900 tracking-tight">${escapeHtml(currentSceneData.heading)}</h2>
          </div>

          <div class="flex flex-col divide-y divide-slate-100 rounded-xl border border-slate-200/80 bg-white overflow-hidden">
            <div class="p-3.5">
              <span class="text-[10px] font-bold uppercase tracking-wider text-slate-400">SETTING &amp; HEADING FACTS</span>
              <p id="target-scene-setting" class="text-xs text-slate-800 font-medium mt-0.5">${escapeHtml(currentSceneData.settingFact)}</p>
            </div>
            <div class="p-3.5">
              <span class="text-[10px] font-bold uppercase tracking-wider text-slate-400">MEASURED WORD &amp; DIALOGUE COMPOSITION</span>
              <p id="target-scene-composition" class="text-xs text-slate-800 font-medium mt-0.5">${escapeHtml(currentSceneData.compositionFact)}</p>
            </div>
            <div class="p-3.5">
              <span class="text-[10px] font-bold uppercase tracking-wider text-slate-400">SPEAKING CAST TRACKED</span>
              <p id="target-scene-cast" class="text-xs text-slate-800 font-medium mt-0.5">${escapeHtml(currentSceneData.castFact)}</p>
            </div>
          </div>

          <div class="p-3 rounded-xl bg-slate-50 border border-slate-100 text-xs text-slate-700" id="target-scene-snippet">
            ${escapeHtml(currentSceneData.snippetFact)}
          </div>
        </section>
      `;

    case 'emotion':
      return renderUnsupportedPanel('Emotion & Catharsis Classification', 'Emotional valence, subtext empathy, and catharsis curves require licensed screenplay training data and human gold labels (not yet available).');
    case 'theme':
      return renderUnsupportedPanel('Thematic Spine & Motif Analysis', 'Thematic inference requires licensed screenplay training data or explicit user-consented external LLM integration (not yet available).');
    case 'cinema':
      return renderUnsupportedPanel('Cinema & Visual Aesthetic Analysis', 'Subjective camera/visual intentionality scoring requires specialized commercial vision/language models.');
    default:
      return '';
  }
}

export function renderIndividualAnalysisScreen(type = 'pacing', from = null, returnScriptId = null) {
  const baseDetail = vectorDetails[type] || vectorDetails.pacing;
  const detail = { ...baseDetail };

  const storedReturn = sessionStorage.getItem('scriptora_prod_return');
  let urlParams;
  try {
    const loc = window.location.hash.includes('?') ? window.location.hash.split('?')[1] : window.location.search;
    urlParams = new URLSearchParams(loc || '');
  } catch (e) {
    urlParams = new URLSearchParams();
  }
  const isFromEditor = from === 'editor' || urlParams.get('from') === 'editor' || Boolean(storedReturn);
  const targetScriptId = returnScriptId || urlParams.get('scriptId') || (storedReturn ? storedReturn.replace('/editor/', '') : null) || store.state.selectedScriptId || store.state.scripts[0]?.id || null;
  const editorReturnUrl = targetScriptId ? `/editor/${targetScriptId}` : '/workspace';
  const scriptId = targetScriptId;
  const script = store.state.scripts.find(s => s.id === scriptId) || store.state.activeScript || (scriptId ? {
    id: scriptId,
    title: 'Untitled Screenplay',
    draft: 'Draft 1.0',
    pages: 1
  } : null);

  if (!script) {
    return `
      ${renderHeader('Intelligence', detail.title)}
      <main class="flex-1 flex flex-col relative w-full pt-16 pb-20 bg-surface">
        <div class="flex flex-col items-center justify-center flex-1 max-w-md mx-auto px-4 text-center py-16">
          <div class="w-16 h-16 rounded-2xl bg-blue-50 border border-blue-100 flex items-center justify-center text-blue-600 mb-4">
            <span class="material-symbols-outlined text-3xl">${detail.icon}</span>
          </div>
          <h2 class="text-xl font-bold text-slate-900 mb-1">No Screenplay Selected</h2>
          <p class="text-xs text-slate-500 mb-6">Create or select a screenplay in your workspace to run ${detail.title.toLowerCase()}.</p>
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
  const extraction = resolveProductionExtractionSync(screenplay, scriptId);
  const availableScenes = getAvailableScenes(screenplay);
  const availableChars = getAvailableCharacters(screenplay, analysis);

  const selectedSceneNum = Number(store.state.currentSceneId || availableScenes[0]?.number || 1);
  const selectedCharName = availableChars[0]?.name || '';

  const currentSceneData = getSceneDetails(selectedSceneNum, availableScenes, analysis);
  const currentCharData = getCharacterDetails(selectedCharName, screenplay, analysis);

  const scoreKeyMap = {
    pacing: 'pacing',
    dialogue: 'dialogue',
    emotion: 'emotion',
    'character-arc': 'characterArc',
    continuity: 'continuity',
    'story-structure': 'storyStructure',
    theme: 'theme',
    cinema: 'cinema',
    formatting: 'formatting',
    production: 'production'
  };
  const hasContent = (analysis?.summary?.wordCount || 0) > 0;
  const rawScore = type === 'scene'
    ? (availableScenes.length > 0 ? 100 : 0)
    : (scoreKeyMap[type] ? analysis?.scores?.[scoreKeyMap[type]] : null);
  const displayScore = rawScore === null ? 'N/A' : (hasContent ? rawScore : 0);

  detail.findings = buildVectorFindings(type, analysis, extraction, currentSceneData, currentCharData);

  const fromParamClean = from || urlParams.get('from');
  let backUrl = '/intelligence/analysis';
  if (isFromEditor) backUrl = editorReturnUrl;
  else if (fromParamClean === 'dashboard' || fromParamClean?.includes('/intelligence/dashboard')) backUrl = '/intelligence/dashboard';
  else if (fromParamClean && fromParamClean.startsWith('/')) backUrl = fromParamClean;

  return `
    ${renderHeader(isFromEditor ? 'Editor' : 'Intelligence', detail.title)}

    <main class="flex-1 flex flex-col relative w-full pt-16 pb-20 bg-surface">
      <div class="flex flex-col w-full max-w-2xl lg:max-w-[1120px] mx-auto px-4 sm:px-6 lg:px-8 pt-2.5 pb-8 space-y-4 fade-in">

        <div class="flex items-center justify-between gap-3">
          <div class="flex items-center gap-2.5 min-w-0">
            <button id="analysis-back-btn" data-scriptora-back="true" data-back-fallback="${backUrl}" class="w-8 h-8 rounded-xl bg-slate-100 hover:bg-slate-200/80 text-slate-700 hover:text-slate-900 transition-colors flex items-center justify-center shrink-0 cursor-pointer" aria-label="Back" title="Back">
              <span class="material-symbols-outlined text-[18px]">arrow_back</span>
            </button>
            <div class="flex flex-col min-w-0">
              <div class="flex items-center gap-1.5">
                <span class="material-symbols-outlined text-blue-600 text-[18px] shrink-0">${detail.icon}</span>
                <h1 class="font-heading text-lg sm:text-xl font-bold text-slate-900 tracking-tight truncate">${detail.title}</h1>
              </div>
              <p id="analysis-header-desc" class="text-xs text-slate-500 mt-0.5 truncate">${escapeHtml(detail.desc)}</p>
            </div>
          </div>
          <span class="px-2.5 py-1 rounded-full bg-emerald-50 border border-emerald-200 text-emerald-700 text-[11px] font-semibold shrink-0">${escapeHtml(detail.badge)}</span>
        </div>

        <div class="flex flex-col gap-2">
          <div class="relative flex items-center bg-white border border-slate-200 rounded-xl px-3 py-2 shadow-xs focus-within:border-blue-600 transition-colors">
            <span class="material-symbols-outlined text-[18px] text-blue-600 mr-2 shrink-0">query_stats</span>
            <input id="vector-ai-input" class="w-full bg-transparent text-xs text-slate-900 placeholder:text-slate-400 focus:outline-none" placeholder="Ask about this vector's measured telemetry..." type="text">
            <button id="vector-ai-submit" class="w-7 h-7 rounded-lg bg-blue-600 text-white flex items-center justify-center shrink-0 hover:bg-blue-700 active:scale-95 transition-all ml-1">
              <span class="material-symbols-outlined text-[16px]">arrow_forward</span>
            </button>
          </div>
          <div class="flex items-center gap-2 overflow-x-auto scrollbar-none py-1">
            ${detail.questions.map(q => `<button type="button" class="query-pill shrink-0 px-3 py-1.5 rounded-full bg-white border border-slate-200 text-xs text-slate-700 hover:bg-slate-50 transition-colors shadow-xs" data-query="${escapeHtml(q)}">${escapeHtml(q)}</button>`).join('')}
          </div>
          <div id="vector-ai-answer" class="hidden bg-white border border-blue-100 rounded-xl p-3 text-xs text-slate-700 shadow-xs leading-relaxed whitespace-pre-wrap"></div>
        </div>

        <div class="bg-white rounded-2xl py-4 px-6 shadow-xs border border-slate-200/80 flex items-center justify-between">
          <div class="flex items-baseline gap-1.5">
            <span class="font-heading font-extrabold text-3xl sm:text-4xl ${displayScore === 'N/A' ? 'text-slate-400' : 'text-blue-600'} tracking-tight">${displayScore}</span>
            <span class="text-xs font-semibold text-slate-400">${displayScore === 'N/A' ? 'Not Supported Yet' : '/ 100 Telemetry Index'}</span>
          </div>
          <span class="text-[11px] font-mono text-slate-400">${escapeHtml(script.title)} · ${analysis?.summary?.wordCount || 0}w</span>
        </div>

        ${renderMainVisualContent(type, analysis, extraction, { availableScenes, currentSceneData, availableChars, currentCharData })}

        <div class="flex flex-col gap-3" id="analysis-findings-container">
          <div class="flex items-center justify-between">
            <span class="text-xs font-bold uppercase tracking-wider text-slate-500 font-heading">Tracked Evidence &amp; Findings</span>
            <span id="findings-count-tag" class="text-[11px] text-slate-400 font-medium">${detail.findings.length} items</span>
          </div>
          <div id="findings-list" class="flex flex-col gap-3">
            ${detail.findings.length === 0
              ? `<div class="bg-white rounded-xl p-4 border border-slate-200/80 text-xs text-slate-500">No issues or tracked items recorded for this vector.</div>`
              : detail.findings.map(f => `
                <div class="bg-white rounded-xl p-4 border border-slate-200/80 shadow-xs flex flex-col gap-2.5">
                  <div class="flex items-center justify-between">
                    <span class="text-[11px] font-mono font-semibold px-2 py-0.5 rounded bg-slate-100 text-slate-700">${escapeHtml(f.scene)}</span>
                    <span class="text-[11px] font-medium text-slate-400">${escapeHtml(f.tag)}</span>
                  </div>
                  <div class="flex flex-col">
                    <h3 class="text-xs sm:text-sm font-bold text-slate-900">${escapeHtml(f.title)}</h3>
                    <p class="text-xs text-slate-600 mt-1 leading-relaxed">${escapeHtml(f.desc)}</p>
                  </div>
                  <div class="pt-2 flex justify-end border-t border-slate-100">
                    <button type="button" class="btn-open-editor-scene px-3.5 py-1.5 rounded-lg bg-blue-600 hover:bg-blue-700 active:scale-95 text-white font-medium text-xs flex items-center gap-1.5 shadow-xs transition-all" data-scene="${f.targetScene}">
                      <span class="material-symbols-outlined text-[15px]">edit_note</span>
                      <span>Open in Editor (Scene ${f.targetScene})</span>
                    </button>
                  </div>
                </div>`).join('')}
          </div>
        </div>

      </div>
    </main>

    ${renderBottomNav('intelligence')}
  `;
}

export function attachIndividualAnalysisEvents(type, navigate, from = null, returnScriptId = null) {
  const storedReturn = sessionStorage.getItem('scriptora_prod_return');
  let urlParams;
  try {
    const loc = window.location.hash.includes('?') ? window.location.hash.split('?')[1] : window.location.search;
    urlParams = new URLSearchParams(loc || '');
  } catch (e) {
    urlParams = new URLSearchParams();
  }
  const isFromEditor = from === 'editor' || urlParams.get('from') === 'editor' || Boolean(storedReturn);
  const targetScriptId = returnScriptId || urlParams.get('scriptId') || (storedReturn ? storedReturn.replace('/editor/', '') : null) || store.state.selectedScriptId || store.state.scripts?.[0]?.id || null;
  const editorReturnUrl = targetScriptId ? `/editor/${targetScriptId}` : '/workspace';
  const scriptId = targetScriptId;
  const fallbackBackUrl = isFromEditor ? editorReturnUrl : (from === 'dashboard' ? '/intelligence/dashboard' : '/intelligence/analysis');

  if (scriptId && !resolveScreenplaySync(scriptId)) {
    api.getScreenplay(scriptId).then(sp => {
      if (sp && Array.isArray(sp.scenes)) {
        store.setState({ screenplay: sp });
        navigate(`/intelligence/analysis/${type}`, true);
      }
    }).catch(() => {});
  }

  const script = store.state.scripts?.find(s => s.id === scriptId) || null;
  const screenplay = resolveScreenplaySync(scriptId);
  const analysis = resolveAnalysisSync(script, screenplay);
  const availableScenes = getAvailableScenes(screenplay);

  const backBtn = document.getElementById('analysis-back-btn');
  if (backBtn) {
    backBtn.onclick = (e) => {
      e.preventDefault();
      if (isFromEditor) sessionStorage.removeItem('scriptora_prod_return');
      const targetBack = backBtn.getAttribute('data-back-fallback') || fallbackBackUrl;
      if (window.scriptoraRouter) window.scriptoraRouter.back(targetBack);
      else navigate(targetBack);
    };
  }

  function bindEditorButtons() {
    document.querySelectorAll('.btn-open-editor-scene').forEach(btn => {
      btn.onclick = () => {
        if (!scriptId) return navigate('/workspace');
        const sceneNum = btn.getAttribute('data-scene');
        store.setState({ currentSceneId: Number(sceneNum) });
        navigate(`/editor/${scriptId}?scene=${sceneNum}`);
      };
    });
  }
  bindEditorButtons();

  function renderFindingsList(findings) {
    const findingsContainer = document.getElementById('findings-list');
    const countTag = document.getElementById('findings-count-tag');
    if (countTag) countTag.textContent = `${findings.length} items`;
    if (!findingsContainer) return;
    findingsContainer.innerHTML = findings.length === 0
      ? '<div class="bg-white rounded-xl p-4 border border-slate-200/80 text-xs text-slate-500">No items recorded.</div>'
      : findings.map(f => `
        <div class="bg-white rounded-xl p-4 border border-slate-200/80 shadow-xs flex flex-col gap-2.5">
          <div class="flex items-center justify-between">
            <span class="text-[11px] font-mono font-semibold px-2 py-0.5 rounded bg-slate-100 text-slate-700">${escapeHtml(f.scene)}</span>
            <span class="text-[11px] font-medium text-slate-400">${escapeHtml(f.tag)}</span>
          </div>
          <div class="flex flex-col">
            <h3 class="text-xs sm:text-sm font-bold text-slate-900">${escapeHtml(f.title)}</h3>
            <p class="text-xs text-slate-600 mt-1 leading-relaxed">${escapeHtml(f.desc)}</p>
          </div>
          <div class="pt-2 flex justify-end border-t border-slate-100">
            <button type="button" class="btn-open-editor-scene px-3.5 py-1.5 rounded-lg bg-blue-600 hover:bg-blue-700 text-white font-medium text-xs flex items-center gap-1.5" data-scene="${f.targetScene}">
              <span class="material-symbols-outlined text-[15px]">edit_note</span>
              <span>Open in Editor (Scene ${f.targetScene})</span>
            </button>
          </div>
        </div>
      `).join('');
    bindEditorButtons();
  }

  const sceneSelector = document.getElementById('analysis-scene-selector');
  if (sceneSelector) {
    sceneSelector.onchange = (e) => {
      const num = parseInt(e.target.value, 10);
      store.setState({ currentSceneId: num });
      const scData = getSceneDetails(num, availableScenes, analysis);
      const setEl = (id, val) => { const el = document.getElementById(id); if (el) el.textContent = val; };
      setEl('target-scene-meta', scData.meta);
      setEl('target-scene-heading', scData.heading);
      setEl('target-scene-setting', scData.settingFact);
      setEl('target-scene-composition', scData.compositionFact);
      setEl('target-scene-cast', scData.castFact);
      setEl('target-scene-snippet', scData.snippetFact);
      renderFindingsList(scData.findings);
    };
  }

  const charSelector = document.getElementById('analysis-char-selector');
  if (charSelector) {
    charSelector.onchange = (e) => {
      const charData = getCharacterDetails(e.target.value, screenplay, analysis);
      const setEl = (id, val) => { const el = document.getElementById(id); if (el) el.textContent = val; };
      setEl('char-role-badge', charData.role);
      setEl('char-scenes-count', charData.scenesCount);
      setEl('char-share-text', charData.shareText);
      setEl('char-span-text', charData.spanText);
      setEl('char-avg-words', charData.avgWordsPerBlock);
      setEl('char-q-summary', charData.qSummary);
      setEl('char-synthesis-desc', charData.synthesis);
      renderFindingsList(charData.findings);
    };
  }

  document.querySelectorAll('[data-jump-scene]').forEach(el => {
    el.onclick = () => {
      if (!scriptId) return navigate('/workspace');
      const sc = el.getAttribute('data-jump-scene');
      store.setState({ currentSceneId: Number(sc) });
      showToast(`Jumping to Scene ${sc} in Editor`);
      navigate(`/editor/${scriptId}?scene=${sc}`);
    };
  });

  const input = document.getElementById('vector-ai-input');
  const submit = document.getElementById('vector-ai-submit');
  const answerBox = document.getElementById('vector-ai-answer');

  const moduleConvKey = api.getUserStorageKey(`ai_conv_${scriptId || 'global'}_${vectorKey || 'general'}`);

  function formatOrchestratorAnswer(orch) {
    let text = String(orch?.answer || '').trim();
    const ev = Array.isArray(orch?.evidence) ? orch.evidence : [];
    if (ev.length > 0) {
      const refs = ev.slice(0, 3).map(e => {
        const scLabel = e.scene_number ? `Scene ${e.scene_number}` : (e.scene_heading || e.scene_id || 'Scene');
        return e.quote ? `• ${scLabel}: "${String(e.quote).slice(0, 100)}"` : `• ${scLabel}`;
      });
      text += `\n\nEvidence:\n${refs.join('\n')}`;
    }
    const caps = Array.isArray(orch?.capabilities_invoked) ? orch.capabilities_invoked : [];
    if (orch?.source_label || caps.length) {
      text += `\n\n[${orch.source_label || 'INFO'}${caps.length ? ` · ${caps.join(', ')}` : ''}]`;
    }
    return text;
  }

  async function ask(q) {
    if (!q || !answerBox) return;
    answerBox.classList.remove('hidden');
    answerBox.classList.add('whitespace-pre-wrap');
    answerBox.textContent = 'Analyzing via central AI orchestrator...';
    let ans = '';
    try {
      const activeConvId = localStorage.getItem(moduleConvKey) || null;
      const categoryMap = {
        character: 'character_arc',
        characters: 'character_arc',
        arc: 'character_arc',
        scene: 'structure',
      };
      const normCat = categoryMap[vectorKey] || vectorKey || 'general';
      const orch = await sendAiChatMessage({
        message: q,
        scriptId,
        conversationId: activeConvId,
        category: normCat,
      });
      if (orch?.conversation_id) localStorage.setItem(moduleConvKey, orch.conversation_id);
      ans = formatOrchestratorAnswer(orch);
    } catch (_) {
      ans = await api.queryIntelligence(q, scriptId);
    }
    answerBox.textContent = ans;
  }

  if (submit && input) {
    submit.onclick = () => ask(input.value.trim());
    input.onkeydown = (e) => { if (e.key === 'Enter') ask(input.value.trim()); };
  }

  document.querySelectorAll('.query-pill').forEach(pill => {
    pill.onclick = () => {
      const q = pill.getAttribute('data-query');
      if (input) input.value = q;
      ask(q);
    };
  });
}
