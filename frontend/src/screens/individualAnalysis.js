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
  resolveProductionExtractionSync,
  resolveProductionResourcesSync
} from '../utils/intelligenceClient.js';
import {
  computeLineItemTotal,
  aggregateProductionResourceCosts,
  normalizeResourceCosting
} from '../../../shared/screenplay-core/src/resourceCosting.js';
import { sendAiChatMessage } from '../services/aiChatClient.js';
import { ensureUnifiedAiConsent, getAccountAiConsent, revokeAccountAiConsent, getRagConsent, revokeRagConsent } from '../services/intelligenceRagClient.js';
import { computeImportToolbarState } from '../utils/importToolbarState.js';
import { readCachedAiInsight, writeCachedAiInsight, readCachedSolution, writeCachedSolution, getActiveOwnerScope } from '../utils/aiInsightCache.js';
import { getAutoAiModuleStatus, isModuleComplete, startAutoAiModuleAnalysis, getPipelineProgress, ALL_AI_AUDIT_MODULES } from '../utils/autoAiAnalysisRunner.js';
import { getProductionCategoryStyle, formatSceneListLabel, formatSceneCountLabel } from '../utils/productionCategoryStyles.js';
import { attachFormattingChecklistNavigation } from '../utils/formattingChecklistNav.js';
import { readProductionConstraints, writeProductionConstraints, subscribeProductionConstraints, sanitizeShootDays, sanitizePositiveInt, sanitizeBudgetInr, MAX_SHOOT_DAYS, MAX_BUDGET_INR } from '../utils/productionConstraints.js';
import { assembleAtomicScoreSnapshot, emitAtomicSnapshot, publishAtomicSnapshot, subscribeAtomicSnapshot } from '../utils/atomicScoreSnapshot.js';
import { awaitActiveLegacyMigration } from '../utils/productionLegacyMigration.js';
import { mountProductionRecycleBin } from '../components/productionRecycleBinModal.js';
import { renderRecycleBinIcon } from '../utils/recycleBinInteractions.js';
export { computeImportToolbarState };

function renderQuarterBarsHtml(qBars = [0, 0, 0, 0]) {
  const safe = [0, 1, 2, 3].map(i => Number(qBars?.[i] || 0));
  const maxV = Math.max(1, ...safe);
  return safe.map((count, i) => {
    const pct = count > 0 ? Math.max(14, Math.round((count / maxV) * 100)) : 4;
    return `
      <div class="flex-1 flex flex-col items-center gap-1 min-w-0">
        <span class="text-[10px] font-semibold text-slate-700 tabular-nums whitespace-nowrap">${formatSceneCountLabel(count)}</span>
        <div class="w-full h-16 flex items-end bg-slate-100 rounded-md overflow-hidden p-0.5">
          <div class="w-full ${count > 0 ? 'bg-blue-600' : 'bg-slate-200'} rounded-sm transition-all" style="height:${pct}%;"></div>
        </div>
        <span class="text-[10px] font-semibold text-slate-500">Q${i + 1}</span>
      </div>`;
  }).join('');
}

function getAuthTokenSafe() {
  try {
    return (
      localStorage.getItem('scriptora_auth_token') ||
      localStorage.getItem('scriptora_token') ||
      localStorage.getItem('token') ||
      null
    );
  } catch {
    return null;
  }
}

function promptModuleAiConsentModal(scriptTitle) {
  return new Promise((resolve) => {
    const existing = document.getElementById('module-ai-consent-modal');
    if (existing) existing.remove();
    const wrap = document.createElement('div');
    wrap.id = 'module-ai-consent-modal';
    wrap.className = 'scriptora-modal-overlay fixed inset-0 z-50 bg-slate-900/50 backdrop-blur-xs flex';
    wrap.innerHTML = `
      <div class="scriptora-modal-card w-full max-w-sm bg-white rounded-2xl p-5 flex flex-col gap-3 shadow-xl border border-slate-200">
        <div class="flex items-center gap-2 text-slate-900">
          <span class="material-symbols-outlined text-blue-600 text-[20px]">verified_user</span>
          <h3 class="font-heading font-bold text-sm">External AI Analysis Consent</h3>
        </div>
        <p class="text-xs text-slate-600 leading-relaxed">
          To analyze <strong>${escapeHtml(scriptTitle || 'this screenplay')}</strong> with Emotion, Theme, or Cinema AI, relevant screenplay passages will be sent to SCRIPTORA's configured external AI provider.
        </p>
        <p class="text-[11px] text-slate-500 leading-relaxed">
          Consent is saved per user and screenplay. You can revoke it anytime right from this screen.
        </p>
        <div class="flex items-center justify-end gap-2 pt-1">
          <button id="btn-module-consent-cancel" type="button" class="px-3 py-1.5 rounded-lg border border-slate-200 text-xs font-medium text-slate-700 hover:bg-slate-50 cursor-pointer">Cancel</button>
          <button id="btn-module-consent-allow" type="button" class="px-3.5 py-1.5 rounded-lg bg-blue-600 text-xs font-semibold text-white hover:bg-blue-700 cursor-pointer">Allow &amp; Analyze</button>
        </div>
      </div>`;
    document.body.appendChild(wrap);
    const finish = (val) => { wrap.remove(); resolve(val); };
    wrap.querySelector('#btn-module-consent-cancel').onclick = () => finish(false);
    wrap.querySelector('#btn-module-consent-allow').onclick = () => finish(true);
    wrap.addEventListener('click', (e) => { if (e.target === wrap) finish(false); });
  });
}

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
    badge: 'LLM-Assisted Interpretation',
    desc: 'LLM-assisted emotional tone & shift analysis grounded in screenplay scenes when authorized. (Trained ML scoring unavailable.)',
    questions: ['Analyze emotional shifts across scenes', 'Where is tension highest in the dialogue?'],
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
    badge: 'LLM-Assisted Interpretation',
    desc: 'LLM-assisted analysis of thematic threads and core conflicts grounded in screenplay passages when authorized. (Trained ML scoring unavailable.)',
    questions: ['What central conflict drives the story?', 'Which scenes reinforce the core theme?'],
    findings: []
  },
  cinema: {
    title: 'Cinema & Visuals',
    score: null,
    icon: 'videocam',
    badge: 'LLM-Assisted Interpretation',
    desc: 'LLM-assisted review of visual and cinematic potential in the written screenplay (not footage analysis). (Trained ML scoring unavailable.)',
    questions: ['Which scenes have the strongest visual imagery?', 'Where can action replace exposition?'],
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

function buildAiModuleFindings(moduleKey, result = null, state = 'ready') {
  const modLabel = moduleKey === 'emotion' ? 'Emotion' : (moduleKey === 'theme' ? 'Theme' : 'Cinema');
  if (state === 'loading') {
    return [{
      scene: `${modLabel} Analysis`,
      tag: 'Loading',
      tagClass: 'bg-blue-50 text-blue-700 border border-blue-200',
      title: 'Collecting screenplay references',
      desc: 'Validating scene citations and preparing coverage notes from your screenplay.',
      targetScene: null,
      hideEditorButton: true,
    }];
  }
  if (state === 'local_mode') {
    return [{
      scene: 'Local Workspace',
      tag: 'Privacy Mode',
      tagClass: 'bg-amber-50 text-amber-700 border border-amber-200',
      title: 'External AI analysis paused on Local Workspace',
      desc: 'Your Local Workspace screenplay stays strictly on this device and was not sent to an external provider.',
      targetScene: null,
      hideEditorButton: true,
    }];
  }
  if (state === 'consent_required') {
    return [{
      scene: 'Authorization',
      tag: 'Consent Required',
      tagClass: 'bg-amber-50 text-amber-700 border border-amber-200',
      title: 'AI analysis authorization required',
      desc: 'No screenplay content was sent to an external provider. Authorize AI analysis to generate grounded findings.',
      targetScene: null,
      hideEditorButton: true,
    }];
  }
  if (state === 'unavailable' || state === 'error' || !result || result.available !== true) {
    return [{
      scene: `${modLabel} Analysis`,
      tag: 'Unavailable',
      tagClass: 'bg-slate-100 text-slate-600 border border-slate-200',
      title: 'AI evidence could not be loaded',
      desc: String(result?.text || result?.message || 'AI analysis is currently unavailable. Please try again later.'),
      targetScene: null,
      hideEditorButton: true,
    }];
  }

  const findings = [];
  // Defensively strip any technical diagnostics, citation/retrieval notices, or placeholder strings
  const isTechnicalOrDiagnosticText = (txt) => /unverified citation|filtered (?:\d+ )?(?:unverified|citation)|verification note|backend (?:verification|review)|no verifiable screenplay quotation|retrieved screenplay passage|fallback references|coverage note|citation validation|rag retrieval|embedding|provider error/i.test(String(txt || ''));
  const isPlaceholderLimitation = (txt) => {
    const clean = String(txt || '').trim().replace(/[.!]+$/g, '').replace(/\s+/g, ' ').toLowerCase();
    if (!clean || clean.length < 12) return true;
    return /^(concise screenplay limitation|specific screenplay weakness|some (emotional|thematic|cinematic) limitations? exist|theme development could improve|cinematic opportunities are limited|no (significant )?limitations?( identified)?|n\/a|none)$/i.test(clean);
  };
  const isMetaSolution = (txt) => /^(review the referenced scenes directly in the editor|check the citations?|review the retrieved passages?|technical coverage\/verification note|no writing suggestion required)/i.test(String(txt || '').trim());

  const normLimExact = (txt) => String(txt || '').trim().replace(/\s+/g, ' ').toLowerCase();
  const rawItems = Array.isArray(result.limitation_items) && result.limitation_items.length > 0
    ? result.limitation_items
    : (Array.isArray(result.limitations) ? result.limitations.map((t, i) => ({ limitation_id: `lim_${i + 1}`, text: t })) : []);

  const limSeen = new Set();
  const canonicalItems = [];
  for (const raw of rawItems) {
    if (raw?.is_technical === true) continue;
    const clean = String(raw?.description || raw?.text || '').trim();
    if (!clean || isTechnicalOrDiagnosticText(clean) || isPlaceholderLimitation(clean)) continue;
    const key = normLimExact(clean);
    if (limSeen.has(key)) continue;
    limSeen.add(key);
    canonicalItems.push({
      limitation_id: String(raw?.limitation_id || `lim_${canonicalItems.length + 1}`),
      text: clean,
    });
  }

  const rawSolutions = Array.isArray(result.solutions) ? result.solutions : [];
  // Match primarily by stable limitation_id; exact normalized text as controlled fallback only.
  const solById = new Map();
  const solByNorm = new Map();
  for (const s of rawSolutions) {
    if (!s || s.is_technical === true) continue;
    const solText = String(s.description || s.suggestion || '').trim();
    if (!solText || isMetaSolution(solText) || isTechnicalOrDiagnosticText(solText)) continue;
    if (s.limitation_id) solById.set(String(s.limitation_id), s);
    if (s.limitation) solByNorm.set(normLimExact(s.limitation), s);
  }

  const seenSolutionTexts = new Set();
  const itemsWithSolutions = canonicalItems.map(item => {
    const match = solById.get(item.limitation_id) || solByNorm.get(normLimExact(item.text)) || null;
    let suggestionText = String(match?.description || match?.suggestion || '').trim();
    if (suggestionText) {
      const sKey = normLimExact(suggestionText);
      if (seenSolutionTexts.has(sKey) || isMetaSolution(suggestionText)) {
        suggestionText = '';
      } else {
        seenSolutionTexts.add(sKey);
      }
    }
    return {
      limitation_id: item.limitation_id,
      text: item.text,
      isTechnical: false,
      sceneNumber: match?.scene_number ? Number(match.scene_number) : null,
      suggestion: suggestionText,
      revisedText: suggestionText ? String(match?.proposed_revision || match?.revised_text || '').trim() : '',
    };
  });

  const providerLabel = result.provider
    ? `Source: ${String(result.provider).charAt(0).toUpperCase()}${String(result.provider).slice(1)}`
    : 'Source: AI';

  const verificationNotice = result.verification_notice
    ? String(result.verification_notice).trim()
    : ((Array.isArray(result.rejected_citations) && result.rejected_citations.length > 0) || result.evidence_source === 'retrieved_fallback' || result.evidence_source === 'canonical_fallback'
        ? 'Some analysis references could not be verified. This result may be incomplete.'
        : '');

  findings.push({
    scene: '',
    tag: '',
    title: 'Limitations',
    desc: itemsWithSolutions.length === 0 ? 'No significant limitations identified.' : '',
    footer: providerLabel,
    verificationNotice,
    isSimplifiedLimitationsCard: true,
    limitationItems: itemsWithSolutions,
    targetScene: null,
    hideEditorButton: true,
  });

  return findings;
}

function renderFindingCardHtml(f, idx) {
  if (f.isSimplifiedLimitationsCard) {
    const items = Array.isArray(f.limitationItems) ? f.limitationItems : [];
    const solutionEntries = items
      .map((it, i) => ({ num: i + 1, suggestion: it.suggestion, revisedText: it.revisedText }))
      .filter(e => Boolean(e.suggestion));
    const showSolutionsBox = solutionEntries.length > 0;
    return `
      <div class="bg-white rounded-xl p-4 border border-slate-200/80 shadow-xs flex flex-col gap-3">
        <div class="flex flex-col gap-2">
          <h3 class="text-sm font-bold text-slate-900">Limitations</h3>
          ${items.length === 0
            ? `<p class="text-xs text-slate-600 leading-relaxed">${escapeHtml(f.desc || 'No significant limitations identified.')}</p>`
            : `<ol class="list-decimal list-inside flex flex-col gap-1.5 text-xs text-slate-700 leading-relaxed">
                ${items.map(it => `<li class="pl-0.5">${escapeHtml(it.text)}</li>`).join('')}
              </ol>`}
        </div>
        ${showSolutionsBox ? `
        <div class="p-3.5 rounded-xl bg-blue-50/70 border border-blue-200/80 flex flex-col gap-2">
          <h4 class="text-xs font-bold text-blue-900 tracking-tight">Suggested Solutions</h4>
          <ol class="list-none flex flex-col gap-2 text-xs text-slate-700 leading-relaxed">
            ${solutionEntries.map(e => `<li class="pl-0.5"><span class="font-semibold text-blue-900 mr-1">${e.num}.</span>${escapeHtml(e.suggestion)}${e.revisedText ? `<span class="block text-[11px] text-slate-600 italic border-l-2 border-blue-300 pl-2 mt-1">"${escapeHtml(e.revisedText)}"</span>` : ''}</li>`).join('')}
          </ol>
        </div>` : ''}
        ${f.footer ? `<p class="text-[11px] text-slate-400 pt-2 border-t border-slate-100">${escapeHtml(f.footer)}</p>` : ''}
      </div>
    `;
  }
  return `
    <div class="bg-white rounded-xl p-4 border border-slate-200/80 shadow-xs flex flex-col gap-2.5"${f.findingId ? ` data-finding-id="${escapeHtml(f.findingId)}"` : ''}${f.checkId ? ` data-check-id="${escapeHtml(f.checkId)}"` : ''}${f.productionImportable ? ` data-evidence-card="true" data-evidence-id="${escapeHtml(f.evidenceId || f.importItem?.evidenceId || '')}"` : ''}>
      <div class="flex items-center justify-between gap-2">
        <div class="flex items-center gap-2 min-w-0">
          ${f.productionImportable ? `<input type="checkbox" class="finding-import-cb rounded border-slate-300 text-blue-600 focus:ring-blue-500 shrink-0" data-import-idx="${idx}" data-evidence-id="${escapeHtml(f.evidenceId || f.importItem?.evidenceId || '')}" />` : ''}
          <span class="text-[11px] font-semibold px-2 py-0.5 rounded bg-slate-100 text-slate-700 shrink-0">${escapeHtml(f.scene)}</span>
        </div>
        ${f.tag ? `<span class="text-[11px] font-semibold px-2 py-0.5 rounded-md ${f.tagClass || 'bg-slate-100 text-slate-600'} shrink-0">${escapeHtml(f.tag)}</span>` : ''}
      </div>
      <div class="flex flex-col">
        <h3 class="text-xs sm:text-sm font-bold text-slate-900">${escapeHtml(f.title)}</h3>
        <p class="text-xs text-slate-600 mt-1 leading-relaxed whitespace-pre-line">${escapeHtml(f.desc)}</p>
      </div>
      ${((!f.hideEditorButton && f.targetScene) || f.productionImportable) ? `
      <div class="pt-2 flex items-center justify-end gap-2 border-t border-slate-100">
        ${f.productionImportable ? `
        <button type="button" class="btn-delete-single-evidence hidden flex-1 sm:flex-initial sm:min-w-[116px] h-8 px-3.5 rounded-lg bg-rose-50 hover:bg-rose-100 active:scale-95 text-rose-700 border border-rose-200 font-semibold text-xs items-center justify-center gap-1.5 transition-all cursor-pointer" data-evidence-id="${escapeHtml(f.evidenceId || f.importItem?.evidenceId || '')}">
          <span class="material-symbols-outlined text-[15px]">delete</span>
          <span>Delete</span>
        </button>` : ''}
        ${(!f.hideEditorButton && f.targetScene) ? `
        <button type="button" class="btn-open-editor-scene h-8 px-3.5 rounded-lg bg-blue-600 hover:bg-blue-700 active:scale-95 text-white font-medium text-xs flex items-center justify-center gap-1.5 shadow-xs transition-all" data-scene="${f.targetScene}"${f.blockId ? ` data-block-id="${escapeHtml(f.blockId)}"` : ''}>
          <span class="material-symbols-outlined text-[15px]">edit_note</span>
          <span>Open in Editor (Scene ${f.targetScene})</span>
        </button>` : ''}
      </div>` : ''}
    </div>
  `;
}

function buildDialogueEvidenceFromScreenplay(screenplay) {
  if (!screenplay || !Array.isArray(screenplay.scenes)) return [];
  const items = [];
  for (const scene of screenplay.scenes) {
    const scNum = Number(scene?.number || 1);
    const scId = scene?.id || `scene-${scNum}`;
    const blocks = Array.isArray(scene?.blocks) ? scene.blocks : [];
    let activeSpeaker = null;
    let activeExt = null;
    let activeContd = false;
    let lastParen = null;
    let prevType = null;
    let dlgIdx = 0;
    for (const block of blocks) {
      const bType = block?.type || 'action';
      const content = String(block?.content || '').trim();
      if (!content) continue;
      if (bType === 'character') {
        const clean = content.replace(/\([^)]*\)/g, '').replace(/\s+/g, ' ').trim();
        const isHeading = /^(?:INT|EXT|INT\/EXT|I\/E)[\.\s]/i.test(content);
        const isTrans = /:\s*$|^FADE\s+(?:IN|OUT)|^CUT\s+TO|^DISSOLVE\s+TO|^SMASH\s+CUT|^MATCH\s+CUT/i.test(content);
        const isOverlay = /^(?:SUPER|TITLE|CHYRON|ON\s+PHONE|ON\s+SCREEN|INTERCUT|MONTAGE|BACK\s+TO|LATER|TIME\s+CARD)\b/i.test(content);
        if (clean.length >= 2 && !isHeading && !isTrans && !isOverlay) {
          activeSpeaker = clean;
          const exts = (content.match(/\(([^)]+)\)/g) || []).map(x => x.slice(1, -1).trim().toUpperCase());
          activeContd = exts.some(t => t.includes("CONT'D") || t === 'CONTD' || t === 'CONTINUED');
          const otherExts = exts.filter(t => !t.includes("CONT'D") && t !== 'CONTD' && t !== 'CONTINUED');
          activeExt = otherExts.length > 0 ? otherExts.join(', ') : null;
        } else {
          activeSpeaker = null;
          activeExt = null;
          activeContd = false;
        }
        lastParen = null;
      } else if (bType === 'parenthetical') {
        lastParen = content;
      } else if (bType === 'dialogue' || bType === 'dual') {
        dlgIdx++;
        const blockId = block?.id || `${scId}_dlg_${dlgIdx}`;
        items.push({
          id: `dlg_ev:${scId}:${blockId}`,
          blockId,
          sceneId: scId,
          sceneNumber: scNum,
          speaker: activeSpeaker,
          extension: activeExt,
          isContinued: activeContd,
          isDualDialogue: bType === 'dual' || Boolean(block?.dualDialogue || block?.isDual),
          parenthetical: prevType === 'parenthetical' ? lastParen : null,
          text: content,
          wordCount: content.split(/\s+/).filter(Boolean).length,
        });
        lastParen = null;
      } else if (bType === 'action' || bType === 'shot' || bType === 'transition') {
        activeSpeaker = null;
        activeExt = null;
        activeContd = false;
        lastParen = null;
      }
      prevType = bType;
    }
  }
  return items;
}

function buildVectorFindings(type, analysis, extraction, currentSceneData, currentCharData, screenplay = null) {
  const m = analysis?.metrics || {};
  const t = analysis?.telemetry || {};
  const fmt = analysis?.formatting || {};
  const cont = analysis?.continuity || {};

  if (type === 'formatting') {
    return (fmt.findings || []).map(f => {
      const scNum = f.scene_number ? Number(f.scene_number) : null;
      const hasLine = f.line_number !== null && f.line_number !== undefined;
      return {
        findingId: f.id || `fmt:${f.rule_id || 'RULE'}:${scNum || 0}:${f.line_number || 0}`,
        checkId: f.check_id || 'general_formatting',
        blockId: f.block_id || null,
        scene: scNum
          ? (hasLine ? `Scene ${String(scNum).padStart(2, '0')} · Line ${f.line_number}` : `Scene ${String(scNum).padStart(2, '0')}`)
          : (hasLine ? `Line ${f.line_number}` : 'Screenplay'),
        tag: `${f.severity} · ${f.rule_id}`,
        tagClass: f.severity === 'ERROR'
          ? 'bg-rose-50 text-rose-700 border border-rose-200'
          : (f.severity === 'WARNING' ? 'bg-amber-50 text-amber-700 border border-amber-200' : 'bg-sky-50 text-sky-700 border border-sky-200'),
        title: f.message,
        desc: [
          f.element_type ? `Element: ${f.element_type}` : '',
          f.source_text ? `Source: "${String(f.source_text).trim()}"` : '',
          f.suggestion || 'Verify formatting rule in Editor.'
        ].filter(Boolean).join('\n'),
        targetScene: scNum,
        hideEditorButton: !scNum
      };
    });
  }

  if (type === 'continuity') {
    return (cont.issues || []).slice(0, 12).map(i => ({
      scene: `SCENE ${String(i.sceneNumber).padStart(2, '0')}`,
      tag: `${(i.category || 'story_action').replace('_', ' & ').toUpperCase()} · ${i.severity}`,
      title: i.message,
      desc: [
        i.evidence ? `Evidence: ${i.evidence}` : '',
        i.whyItMatters ? `Why it matters: ${i.whyItMatters}` : '',
        i.suggestedFix ? `Suggested fix: ${i.suggestedFix}` : ''
      ].filter(Boolean).join('\n'),
      targetScene: i.sceneNumber || 1,
      productionImportable: false
    }));
  }

  if (type === 'pacing') {
    const items = [];
    (t.consecutiveLongSceneDetection || []).forEach(r => {
      items.push({
        scene: `Scenes ${r.startScene}–${r.endScene}`,
        tag: 'Long-Scene Run',
        tagClass: 'bg-amber-50 text-amber-700 border border-amber-200',
        title: `${r.length} consecutive long scenes (${r.totalWords} words total)`,
        desc: `Measured run exceeding long-scene word threshold (${m.sceneLengthDistribution?.longSceneWordThreshold} words). Review whether pacing stays engaging across this stretch.`,
        targetScene: r.startScene
      });
    });
    (t.consecutiveShortSceneDetection || []).forEach(r => {
      items.push({
        scene: `Scenes ${r.startScene}–${r.endScene}`,
        tag: 'Short-Scene Run',
        tagClass: 'bg-sky-50 text-sky-700 border border-sky-200',
        title: `${r.length} consecutive short scenes (${r.totalWords} words total)`,
        desc: `Rapid multi-scene beat sequence below short-scene threshold (${m.sceneLengthDistribution?.shortSceneWordThreshold} words). Confirm whether quick cuts are intentional.`,
        targetScene: r.startScene
      });
    });
    return items;
  }

  if (type === 'dialogue') {
    // Only two visible tracked finding types: Extend the Dialogue & Delivery Clarification
    const issues = (Array.isArray(analysis?.dialogueIssues) ? analysis.dialogueIssues : [])
      .filter(di => di.type === 'extended_dialogue' || di.type === 'delivery_clarification');
    return issues.map(di => ({
      findingId: di.id || null,
      blockId: di.blockId || null,
      scene: `Scene ${String(di.sceneNumber || 1).padStart(2, '0')}`,
      tag: di.type === 'extended_dialogue' ? 'Extend the Dialogue' : 'Delivery Clarification',
      tagClass: di.severity === 'WARNING'
        ? 'bg-amber-50 text-amber-700 border border-amber-200'
        : 'bg-sky-50 text-sky-700 border border-sky-200',
      title: di.title || (di.type === 'extended_dialogue' ? `Extend the Dialogue — Scene ${di.sceneNumber || 1}` : `Delivery Clarification — Scene ${di.sceneNumber || 1}`),
      desc: [
        di.quote ? `"${String(di.quote).trim()}"` : '',
        di.reason ? di.reason : '',
        di.suggestion ? `Suggestion: ${di.suggestion}` : ''
      ].filter(Boolean).join('\n\n'),
      targetScene: di.sceneNumber || 1,
      hideEditorButton: !di.sceneNumber
    }));
  }

  if (type === 'production') {
    const ownerIdDel = getActiveOwnerScope(store);
    const revHashDel = analysis?.contentSha256 || 'default';
    const delKey = `scriptora_prod_deleted_v1:${ownerIdDel}:${analysis?.script?.id || ''}:${revHashDel}`;
    let deletedIds = new Set();
    try {
      if (typeof localStorage !== 'undefined') {
        const raw = localStorage.getItem(delKey);
        if (raw) deletedIds = new Set(JSON.parse(raw));
      }
    } catch (_) {}

    const allItems = (extraction?.items || []).filter(it => !deletedIds.has(it.id));
    const pf = analysis?.productionFeasibility;
    const suggestionLines = Array.isArray(pf?.suggestions) && pf.suggestions.length > 0
      ? pf.suggestions
      : [
          'Breakdown readiness has not been assessed because screenplay extraction data is incomplete.',
          'Schedule feasibility has not been assessed because required shooting days are not yet estimated.',
          'Budget feasibility has not been assessed because estimated production costs are unavailable.',
        ];
    const suggestionsCard = {
      scene: pf?.coverageLabel || 'Not assessed',
      tag: 'Suggestions',
      tagClass: 'bg-blue-50 text-blue-700 border border-blue-200',
      title: 'Production Suggestions',
      desc: suggestionLines.join('\n'),
      targetScene: null,
      hideEditorButton: true,
      productionImportable: false,
      isProductionSuggestionsCard: true,
    };

    const elementCards = allItems.map(it => {
      const catStyle = getProductionCategoryStyle(it.category);
      const sceneLabel = formatSceneListLabel(it.scenes || [it.sceneNumber || 1]);
      return {
        scene: sceneLabel,
        tag: catStyle.label,
        tagClass: catStyle.badgeClass,
        category: it.category,
        title: it.name,
        desc: it.sourceSnippet ? `Source snippet: "${it.sourceSnippet}"` : '',
        targetScene: it.sceneNumber || 1,
        productionImportable: true,
        evidenceId: it.id,
        importItem: {
          evidenceId: it.id,
          name: it.name,
          category: it.category,
          sceneNumber: it.sceneNumber || 1,
          scenes: it.scenes || [it.sceneNumber || 1],
          sourceSnippet: it.sourceSnippet || '',
          extractionRule: it.extractionRule || 'rule_match',
          status: 'Needs Review'
        }
      };
    });
    return [suggestionsCard, ...elementCards];
  }

  if (type === 'scene') {
    const scNum = currentSceneData.number || 1;
    const scItems = (extraction?.items || []).filter(it => {
      const arr = Array.isArray(it.scenes) && it.scenes.length > 0 ? it.scenes : [it.sceneNumber];
      return arr.some(n => Number(n) === Number(scNum));
    });
    return scItems.slice(0, 24).map(it => {
      const catStyle = getProductionCategoryStyle(it.category);
      const sceneLabel = formatSceneListLabel(it.scenes || [it.sceneNumber || scNum]);
      return {
        scene: sceneLabel,
        tag: catStyle.label,
        tagClass: catStyle.badgeClass,
        category: it.category,
        title: it.name,
        desc: it.sourceSnippet ? `Source snippet: "${it.sourceSnippet}"` : 'Detected in this scene.',
        targetScene: it.sceneNumber || scNum,
        productionImportable: true,
        evidenceId: it.id,
        importItem: {
          evidenceId: it.id,
          name: it.name,
          category: it.category,
          sceneNumber: it.sceneNumber || scNum,
          scenes: it.scenes || [it.sceneNumber || scNum],
          sourceSnippet: it.sourceSnippet || '',
          extractionRule: it.extractionRule || 'rule_match',
          status: 'Needs Review'
        }
      };
    });
  }
  if (type === 'character-arc') return currentCharData.findings || [];

  if (type === 'story-structure') {
    const pq = t.positionalQuartileWords || {};
    const prog = Array.isArray(t.sceneWordCountProgression) ? t.sceneWordCountProgression : (Array.isArray(m.sceneWordCountProgression) ? m.sceneWordCountProgression : []);
    const totalScenes = prog.length || Number(m.totalScenes) || 0;
    const totalWords = Number(pq.totalWords ?? m.totalWords ?? 0) || 0;
    const quarterSceneNums = [[], [], [], []];
    prog.forEach((sc, idx) => {
      const q = Math.min(3, Math.floor((idx / Math.max(1, totalScenes)) * 4));
      quarterSceneNums[q].push(Number(sc.sceneNumber) || idx + 1);
    });
    const qWords = [Number(pq.q1Words) || 0, Number(pq.q2Words) || 0, Number(pq.q3Words) || 0, Number(pq.q4Words) || 0];
    const qScenes = [
      Number(pq.q1Scenes ?? quarterSceneNums[0].length) || 0,
      Number(pq.q2Scenes ?? quarterSceneNums[1].length) || 0,
      Number(pq.q3Scenes ?? quarterSceneNums[2].length) || 0,
      Number(pq.q4Scenes ?? quarterSceneNums[3].length) || 0,
    ];
    return [0, 1, 2, 3].map(qIdx => {
      const scenesInQ = quarterSceneNums[qIdx];
      const w = qWords[qIdx];
      const scCount = qScenes[qIdx];
      const wPct = totalWords > 0 ? Math.round((w / totalWords) * 100) : 0;
      const sPct = totalScenes > 0 ? Math.round((scCount / totalScenes) * 100) : 0;
      const firstScene = scenesInQ.length > 0 ? scenesInQ[0] : null;
      const sceneListLabel = scenesInQ.length > 0 ? formatSceneListLabel(scenesInQ) : 'No scenes assigned';
      return {
        scene: `Q${qIdx + 1} · ${sceneListLabel}`,
        tag: 'Measured Quarter',
        tagClass: 'bg-blue-50 text-blue-700 border border-blue-200',
        title: `Segment Q${qIdx + 1} — ${w.toLocaleString()} word${w === 1 ? '' : 's'} (${scCount} scene${scCount === 1 ? '' : 's'})`,
        desc: scCount > 0
          ? `${wPct}% of total screenplay words and ${sPct}% of total scenes (${sceneListLabel}).`
          : '0% of total screenplay words and 0% of total scenes. This positional quarter is empty in the current draft.',
        targetScene: firstScene,
        hideEditorButton: firstScene === null,
      };
    });
  }

  if (type === 'emotion' || type === 'theme' || type === 'cinema') {
    return buildAiModuleFindings(type, null, 'loading');
  }

  return [];
}

function renderRealPacingChart(progression = [], medianWords = 0) {
  if (!progression || progression.length === 0) {
    return '<div class="p-6 text-center text-xs text-slate-400">No authored scenes to plot yet. Write or import a screenplay to visualize scene word progression.</div>';
  }
  const maxW = Math.max(10, ...progression.map(s => s.words));
  const minSvgW = Math.max(520, progression.length * 46);
  const width = minSvgW;
  const height = 196;
  const padLeft = 42;
  const padRight = 24;
  const padTop = 22;
  const padBot = 30;
  const usableW = width - padLeft - padRight;
  const usableH = height - padTop - padBot;

  const coords = progression.map((sc, idx) => {
    const x = progression.length === 1
      ? padLeft + usableW / 2
      : padLeft + (idx / (progression.length - 1)) * usableW;
    const y = padTop + usableH - (sc.words / maxW) * usableH;
    return { ...sc, x: Number(x.toFixed(1)), y: Number(y.toFixed(1)), idx };
  });

  const linePoints = coords.map(c => `${c.x},${c.y}`).join(' ');
  const areaPath = coords.length > 1
    ? `M ${coords[0].x} ${height - padBot} L ${coords.map(c => `${c.x} ${c.y}`).join(' L ')} L ${coords[coords.length - 1].x} ${height - padBot} Z`
    : '';
  const medianY = Number((padTop + usableH - (medianWords / maxW) * usableH).toFixed(1));

  return `
    <div class="w-full overflow-x-auto pb-1">
      <svg style="min-width:${Math.min(width, 960)}px; width:100%; height:180px;" viewBox="0 0 ${width} ${height}">
        <defs>
          <linearGradient id="realPacingGrad" x1="0%" x2="0%" y1="0%" y2="100%">
            <stop offset="0%" stop-color="#2563eb" stop-opacity="0.22"></stop>
            <stop offset="100%" stop-color="#2563eb" stop-opacity="0.0"></stop>
          </linearGradient>
        </defs>
        <text x="6" y="${padTop + 6}" fill="#64748b" font-size="10" font-family="Inter" font-weight="600">High</text>
        <text x="6" y="${height - padBot}" fill="#64748b" font-size="10" font-family="Inter" font-weight="600">Low</text>
        <line stroke="#e2e8f0" stroke-width="1" x1="${padLeft}" x2="${width - padRight}" y1="${padTop}" y2="${padTop}"></line>
        <line stroke="#cbd5e1" stroke-dasharray="4 4" stroke-width="1" x1="${padLeft}" x2="${width - padRight}" y1="${medianY}" y2="${medianY}"></line>
        <line stroke="#e2e8f0" stroke-width="1" x1="${padLeft}" x2="${width - padRight}" y1="${height - padBot}" y2="${height - padBot}"></line>
        <text x="${width - padRight}" y="13" fill="#64748b" font-size="10" font-family="Inter" font-weight="500" text-anchor="end">Typical scene: ${medianWords} words</text>
        ${areaPath ? `<path d="${areaPath}" fill="url(#realPacingGrad)"></path>` : ''}
        ${coords.length > 1 ? `<polyline fill="none" stroke="#2563eb" stroke-linecap="round" stroke-linejoin="round" stroke-width="2.2" points="${linePoints}"></polyline>` : ''}
        ${coords.map(c => `
          <g class="cursor-pointer group" data-jump-scene="${c.sceneNumber}">
            <title>Scene ${c.sceneNumber}: ${escapeHtml(c.slugline)} (${c.words} words)</title>
            <circle cx="${c.x}" cy="${c.y}" fill="${c.lengthBucket === 'long' ? '#1d4ed8' : '#ffffff'}" r="4.5" stroke="#2563eb" stroke-width="2"></circle>
            <text fill="#64748b" font-family="Inter" font-size="10" font-weight="600" text-anchor="middle" x="${c.x}" y="${height - 10}">S${c.sceneNumber}</text>
          </g>`).join('')}
      </svg>
    </div>
  `;
}

function renderAiModulePanel(moduleKey, title, desc) {
  return `
    <section class="bg-white rounded-2xl p-5 shadow-xs border border-slate-200/80 flex flex-col gap-3" id="ai-module-panel" data-module-key="${escapeHtml(moduleKey)}">
      <div class="flex items-center gap-2">
        <span class="material-symbols-outlined text-blue-600 text-[20px]">auto_awesome</span>
        <h2 class="font-heading font-bold text-sm sm:text-base text-slate-900 tracking-tight">${escapeHtml(title)}</h2>
      </div>
      <p class="text-xs text-slate-600 leading-relaxed">${escapeHtml(desc)}</p>
      <div id="module-insight-output" class="p-3.5 rounded-xl bg-slate-50 border border-slate-200/70 text-xs text-slate-700 leading-relaxed whitespace-pre-wrap">Loading analysis...</div>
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
      const daLabel = (m.totalDialogueWords || 0) > (m.totalActionWords || 0) * 1.4
        ? 'Dialogue-heavy'
        : ((m.totalActionWords || 0) > (m.totalDialogueWords || 0) * 1.4 ? 'Action-heavy' : 'Balanced');
      const variationLabel = (dist.coefficientOfVariation || 0) > 0.65
        ? 'Wide variation'
        : ((dist.coefficientOfVariation || 0) > 0.3 ? 'Moderate variation' : 'Steady length');
      return `
        <section class="bg-white rounded-2xl p-5 shadow-xs border border-slate-200/80 flex flex-col gap-3">
          <div class="flex items-center justify-between gap-2">
            <div class="flex items-center gap-2">
              <span class="material-symbols-outlined text-blue-600 text-[20px]">show_chart</span>
              <h2 class="font-heading font-bold text-sm sm:text-base text-slate-900 tracking-tight">Scene Word-Count Progression</h2>
            </div>
            <span class="px-2.5 py-1 rounded-full bg-blue-50 text-blue-700 text-xs font-semibold shrink-0">${m.totalScenes || 0} Scenes · ${m.totalWords || 0} Words</span>
          </div>
          <div class="relative w-full my-1 select-none bg-slate-50/60 rounded-xl p-2 border border-slate-100">
            ${renderRealPacingChart(progression, dist.median || 0)}
          </div>
          <div class="grid grid-cols-2 sm:grid-cols-4 gap-2 text-xs">
            <div class="p-2.5 rounded-xl bg-slate-50 border border-slate-100">
              <span class="text-[10px] font-bold uppercase text-slate-400 block">Dialogue vs Action</span>
              <span class="font-semibold text-slate-900">${daLabel}</span>
              <span class="block text-[10px] text-slate-500 mt-0.5">${m.totalDialogueWords || 0}w / ${m.totalActionWords || 0}w</span>
            </div>
            <div class="p-2.5 rounded-xl bg-slate-50 border border-slate-100">
              <span class="text-[10px] font-bold uppercase text-slate-400 block">Typical Scene Length</span>
              <span class="font-semibold text-slate-900">~${Math.round(dist.median || 0)} words</span>
              <span class="block text-[10px] text-slate-500 mt-0.5">Range ${dist.min || 0}–${dist.max || 0}w</span>
            </div>
            <div class="p-2.5 rounded-xl bg-slate-50 border border-slate-100">
              <span class="text-[10px] font-bold uppercase text-slate-400 block">Scene Length Variation</span>
              <span class="font-semibold text-slate-900">${variationLabel}</span>
              <span class="block text-[10px] text-slate-500 mt-0.5">${t.consecutiveLongSceneDetection?.length || 0} long · ${t.consecutiveShortSceneDetection?.length || 0} short runs</span>
            </div>
            <div class="p-2.5 rounded-xl bg-slate-50 border border-slate-100">
              <span class="text-[10px] font-bold uppercase text-slate-400 block">Explicit Transitions</span>
              <span class="font-semibold text-slate-900">${t.sceneTransitionFrequency?.explicitTransitions || 0} total</span>
              <span class="block text-[10px] text-slate-500 mt-0.5">CUT TO, FADE, etc.</span>
            </div>
          </div>
          <p class="text-[11px] text-slate-500 bg-slate-50 p-2.5 rounded-xl border border-slate-100">
            This chart tracks scene word counts from High to Low. It shows scene-length rhythm only—not dramatic tension, suspense, or emotional pacing. Tap any scene dot to jump to it in the Editor.
          </p>
        </section>
      `;
    }

    case 'dialogue': {
      const progression = t.sceneWordCountProgression || [];
      const maxDlg = Math.max(1, ...progression.map(s => s.dialogueWords));
      const avg = m.averageDialogueLength || {};
      const allSpeakers = (m.characterDialogueDistribution || []).filter(c => (c.dialogueWords || 0) > 0);
      const charPatterns = adv.dialogueIntelligence?.characterPatterns || [];
      const topPatterns = charPatterns.slice(0, 5);
      const extraPatterns = charPatterns.slice(5);
      return `
        <section class="bg-white rounded-2xl p-5 shadow-xs border border-slate-200/80 flex flex-col gap-3">
          <div class="flex items-center justify-between">
            <div class="flex items-center gap-2">
              <span class="material-symbols-outlined text-blue-600 text-[20px]">chat</span>
              <h2 class="font-heading font-bold text-sm sm:text-base text-slate-900 tracking-tight">Dialogue Distribution by Scene</h2>
            </div>
            <span class="px-2.5 py-1 rounded-full bg-slate-100 text-slate-700 text-xs font-semibold">${avg.totalDialogueExchanges || 0} Exchanges · ${m.totalDialogueWords || 0}w</span>
          </div>
          <div class="bg-slate-50/60 rounded-xl p-3 border border-slate-100 overflow-x-auto">
            ${progression.length === 0
              ? '<p class="text-xs text-slate-400 text-center py-6">No authored scenes to measure.</p>'
              : `<div class="flex items-end gap-2 px-1" style="min-width:${Math.max(280, progression.length * 32)}px;">
                  ${progression.map(sc => {
                    const pct = sc.dialogueWords > 0 ? Math.max(8, Math.round((sc.dialogueWords / maxDlg) * 100)) : 4;
                    return `<button type="button" class="flex-1 min-w-[24px] flex flex-col items-center justify-end gap-1 cursor-pointer group bg-transparent border-0 p-0" data-jump-scene="${sc.sceneNumber}" title="Scene ${sc.sceneNumber}: ${sc.dialogueWords} dialogue words — tap to open in Editor">
                      <div class="w-full h-24 flex items-end">
                        <div class="w-full ${sc.dialogueWords > 0 ? 'bg-blue-600 group-hover:bg-blue-700' : 'bg-slate-200'} rounded-t-sm transition-colors" style="height:${pct}%;"></div>
                      </div>
                      <span class="text-[10px] font-semibold text-slate-500 group-hover:text-blue-700 leading-none">S${sc.sceneNumber}</span>
                    </button>`;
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
          ${allSpeakers.length > 0 ? `
            <div class="space-y-2 pt-2 border-t border-slate-100">
              <div class="flex items-baseline justify-between gap-2">
                <div>
                  <span class="text-[10px] font-bold uppercase tracking-wider text-slate-500 block">Dialogue Word Share</span>
                  <span class="text-[11px] text-slate-400">Who speaks the most in this screenplay</span>
                </div>
                <span class="text-[10px] text-slate-400 shrink-0">${allSpeakers.length} speaking</span>
              </div>
              <div class="max-h-72 overflow-y-auto pr-1 space-y-2">
                <div class="grid grid-cols-[24px_1fr_auto] gap-2 text-[10px] font-semibold uppercase tracking-wider text-slate-400 px-0.5">
                  <span>#</span>
                  <span>Character</span>
                  <span>Words · Share</span>
                </div>
                ${allSpeakers.map((c, idx) => `
                  <div class="space-y-1 text-xs">
                    <div class="grid grid-cols-[24px_1fr_auto] items-center gap-2 px-0.5">
                      <span class="font-mono text-[11px] text-slate-400 tabular-nums">${c.rank || idx + 1}</span>
                      <span class="font-semibold text-slate-800 truncate">${escapeHtml(c.name)}</span>
                      <span class="font-mono text-slate-600 tabular-nums whitespace-nowrap">${c.dialogueWords}w (${c.sharePct}%)</span>
                    </div>
                    <div class="w-full h-1.5 rounded-full bg-slate-100 overflow-hidden">
                      <div class="h-full bg-blue-600 rounded-full" style="width:${Math.min(100, c.sharePct)}%"></div>
                    </div>
                  </div>
                `).join('')}
              </div>
            </div>` : ''}
          ${charPatterns.length > 0 ? `
            <div class="space-y-2 pt-2 border-t border-slate-100">
              <div class="flex items-center justify-between">
                <span class="text-[10px] font-bold uppercase tracking-wider text-slate-500">Dialogue Patterns (Measured)</span>
                <span class="text-[10px] text-slate-400">TTR &amp; Repetition</span>
              </div>
              ${topPatterns.map(cp => `
                <div class="p-2.5 rounded-xl bg-slate-50 border border-slate-100 text-xs flex flex-col gap-1">
                  <div class="flex items-center justify-between gap-2">
                    <strong class="text-slate-900 truncate">${escapeHtml(cp.name)}</strong>
                    <span class="font-mono text-[11px] text-slate-600 shrink-0">Q: ${Math.round((cp.questionRate || 0) * 100)}% · !: ${Math.round((cp.exclamationRate || 0) * 100)}%${cp.lexicalDiversityTTR !== null ? ` · TTR: ${cp.lexicalDiversityTTR}` : ''}</span>
                  </div>
                  ${cp.topRepeatedBigrams?.length ? `<div class="text-[11px] text-slate-500">Repeated: ${cp.topRepeatedBigrams.map(b => `"${escapeHtml(b.phrase)}" (${b.count}x)`).join(', ')}</div>` : ''}
                  ${cp.longestBlock?.words > 0 && activeScriptId && cp.longestBlock.sceneId ? `<a href="/editor/${encodeURIComponent(activeScriptId)}?sceneId=${encodeURIComponent(cp.longestBlock.sceneId)}" class="text-[11px] text-blue-600 hover:text-blue-700 font-medium no-underline">Longest block (${cp.longestBlock.words}w) in Scene #${cp.longestBlock.sceneNumber} →</a>` : ''}
                </div>
              `).join('')}
              ${extraPatterns.length > 0 ? `
                <details class="pt-1">
                  <summary class="text-[11px] font-semibold text-blue-600 cursor-pointer">Show ${extraPatterns.length} more speaking character${extraPatterns.length === 1 ? '' : 's'}</summary>
                  <div class="space-y-2 mt-2">
                    ${extraPatterns.map(cp => `
                      <div class="p-2.5 rounded-xl bg-slate-50 border border-slate-100 text-xs flex flex-col gap-1">
                        <div class="flex items-center justify-between gap-2">
                          <strong class="text-slate-900 truncate">${escapeHtml(cp.name)}</strong>
                          <span class="font-mono text-[11px] text-slate-600 shrink-0">Q: ${Math.round((cp.questionRate || 0) * 100)}% · !: ${Math.round((cp.exclamationRate || 0) * 100)}%${cp.lexicalDiversityTTR !== null ? ` · TTR: ${cp.lexicalDiversityTTR}` : ''}</span>
                        </div>
                        ${cp.longestBlock?.words > 0 && activeScriptId && cp.longestBlock.sceneId ? `<a href="/editor/${encodeURIComponent(activeScriptId)}?sceneId=${encodeURIComponent(cp.longestBlock.sceneId)}" class="text-[11px] text-blue-600 hover:text-blue-700 font-medium no-underline">Longest block (${cp.longestBlock.words}w) in Scene #${cp.longestBlock.sceneNumber} →</a>` : ''}
                      </div>
                    `).join('')}
                  </div>
                </details>` : ''}
              <p class="text-[10px] text-slate-400">${escapeHtml(adv.dialogueIntelligence?.limitation || '')}</p>
            </div>` : ''}
        </section>
      `;
    }

    case 'formatting': {
      const checks = Array.isArray(fmt.checks) ? fmt.checks : [];
      const statusBadge = (st) => {
        if (st === 'Correct') return '<span class="px-2 py-0.5 rounded-full bg-emerald-50 text-emerald-700 border border-emerald-200 text-[10px] font-semibold shrink-0">Correct</span>';
        if (st === 'Needs attention') return '<span class="px-2 py-0.5 rounded-full bg-amber-50 text-amber-700 border border-amber-200 text-[10px] font-semibold shrink-0">Needs attention</span>';
        if (st === 'Notes to review') return '<span class="px-2 py-0.5 rounded-full bg-sky-50 text-sky-700 border border-sky-200 text-[10px] font-semibold shrink-0">Notes to review</span>';
        return '<span class="px-2 py-0.5 rounded-full bg-slate-100 text-slate-500 border border-slate-200 text-[10px] font-semibold shrink-0">Not checked</span>';
      };
      return `
        <section class="bg-white rounded-2xl p-5 shadow-xs border border-slate-200/80 flex flex-col gap-3">
          <div class="flex items-center justify-between gap-2">
            <div class="flex items-center gap-2">
              <span class="material-symbols-outlined text-blue-600 text-[20px]">rule</span>
              <h2 class="font-heading font-bold text-sm sm:text-base text-slate-900 tracking-tight">Formatting Checklist</h2>
            </div>
            <span class="px-2.5 py-1 rounded-full bg-slate-100 text-slate-600 text-[11px] font-semibold shrink-0">${fmt.errorCount || 0} Errors · ${fmt.warningCount || 0} Warnings · ${fmt.infoCount || 0} Notes</span>
          </div>
          <div class="divide-y divide-slate-100 rounded-xl border border-slate-200/70 overflow-hidden">
            ${(() => {
              const linkedCheckIds = new Set((fmt.findings || []).map(f => f.check_id).filter(Boolean));
              return checks.map(c => {
                const isActionable = (c.status === 'Needs attention' || c.status === 'Notes to review') && linkedCheckIds.has(c.id);
                return isActionable
                  ? `<div class="fmt-check-row p-3 bg-white hover:bg-slate-50 flex items-center justify-between gap-3 cursor-pointer transition-colors" role="button" tabindex="0" data-fmt-check-id="${escapeHtml(c.id)}" data-fmt-status="${escapeHtml(c.status)}" aria-label="Jump to ${escapeHtml(c.label)} findings">
                      <div class="min-w-0">
                        <div class="text-xs font-semibold text-slate-900">${escapeHtml(c.label)}</div>
                        <div class="text-[11px] text-slate-500 mt-0.5">${escapeHtml(c.detail)}</div>
                      </div>
                      ${statusBadge(c.status)}
                    </div>`
                  : `<div class="p-3 bg-white flex items-center justify-between gap-3" data-fmt-check-id="${escapeHtml(c.id)}" data-fmt-status="${escapeHtml(c.status)}">
                      <div class="min-w-0">
                        <div class="text-xs font-semibold text-slate-900">${escapeHtml(c.label)}</div>
                        <div class="text-[11px] text-slate-500 mt-0.5">${escapeHtml(c.detail)}</div>
                      </div>
                      ${statusBadge(c.status)}
                    </div>`;
              }).join('');
            })()}
          </div>
          <p class="text-[11px] text-slate-500">Checks evaluate standard screenplay conventions. Items marked "Not checked" require content or export layout inspection.</p>
        </section>
      `;
    }

    case 'continuity': {
      const ownerIdCont = getActiveOwnerScope(store);
      const revHashCont = analysis?.contentSha256 || 'default';
      const contLive = getAutoAiModuleStatus({ ownerId: ownerIdCont, scriptId: analysis?.script?.id || '', clientRevisionHash: revHashCont, moduleKey: 'continuity' });
      const contAuditReady = contLive?.status === 'ready' && isModuleComplete('continuity', contLive?.result);
      const issues = contAuditReady && Array.isArray(contLive?.result?.findings) ? contLive.result.findings : [];
      const categories = [
        { key: 'character', label: 'Character', icon: 'person', desc: 'Name consistency & cue spelling' },
        { key: 'location', label: 'Location', icon: 'location_on', desc: 'INT./EXT. prefix & setting clarity' },
        { key: 'time', label: 'Time', icon: 'schedule', desc: 'Day/night jumps at same location' },
        { key: 'story_action', label: 'Story & Action', icon: 'auto_stories', desc: 'Action & prop continuity notes' },
      ];
      return `
        <section class="bg-white rounded-2xl p-5 shadow-xs border border-slate-200/80 flex flex-col gap-3">
          <div class="flex items-center justify-between gap-2">
            <div class="flex items-center gap-2">
              <span class="material-symbols-outlined text-blue-600 text-[20px]">linear_scale</span>
              <h2 class="font-heading font-bold text-sm sm:text-base text-slate-900 tracking-tight">Continuity Review</h2>
            </div>
            <span id="cont-total-flags-badge" class="px-2.5 py-1 rounded-full bg-slate-100 text-slate-700 text-xs font-semibold shrink-0">${contAuditReady ? `${issues.length} Flag${issues.length === 1 ? '' : 's'}` : 'Not evaluated'}</span>
          </div>
          <div class="grid grid-cols-2 gap-2 text-xs">
            ${categories.map(cat => {
              const catIssues = issues.filter(i => (i.category || 'story_action') === cat.key);
              const badgeText = !contAuditReady ? 'Not evaluated' : (catIssues.length > 0 ? `${catIssues.length} Flag${catIssues.length === 1 ? '' : 's'}` : 'OK');
              const badgeColor = !contAuditReady ? 'text-slate-400' : (catIssues.length > 0 ? 'text-amber-700' : 'text-emerald-700');
              return `
                <div class="p-3 rounded-xl bg-slate-50 border border-slate-100 flex flex-col gap-1">
                  <div class="flex items-center justify-between">
                    <span class="inline-flex items-center gap-1 font-semibold text-slate-800"><span class="material-symbols-outlined text-[15px] text-blue-600">${cat.icon}</span>${cat.label}</span>
                    <span data-cont-dim-badge="${cat.key}" class="text-[11px] font-bold ${badgeColor}">${badgeText}</span>
                  </div>
                  <span class="text-[10px] text-slate-500">${cat.desc}</span>
                </div>
              `;
            }).join('')}
          </div>
          ${(adv.continuityIntelligence?.locationVariants || []).length > 0 ? `
            <div class="space-y-1.5 pt-2 border-t border-slate-100">
              <span class="text-[10px] font-bold uppercase tracking-wider text-amber-700">Possible Location Variants</span>
              ${adv.continuityIntelligence.locationVariants.slice(0, 5).map(lv => `
                <div class="p-2.5 rounded-xl bg-amber-50/60 border border-amber-200 text-xs">
                  <strong>${escapeHtml(lv.locationA)}</strong> (Sc ${lv.scenesA.join(',')}) vs <strong>${escapeHtml(lv.locationB)}</strong> (Sc ${lv.scenesB.join(',')})
                </div>
              `).join('')}
            </div>` : ''}
          <p class="text-[11px] text-slate-500">Omitting DAY/NIGHT in a scene heading is allowed and is not penalized.</p>
        </section>
      `;
    }

    case 'character-arc':
      return `
        <section class="bg-white rounded-2xl p-5 shadow-xs border border-slate-200/80 flex flex-col gap-4">
          <div class="flex items-center justify-between gap-2">
            <div class="flex items-center gap-2">
              <span class="material-symbols-outlined text-blue-600 text-[20px]">alt_route</span>
              <h2 class="font-heading font-bold text-sm sm:text-base text-slate-900 tracking-tight min-w-0">Character Appearance &amp; Dialogue Telemetry</h2>
            </div>
          </div>
          <div class="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2 min-w-0" id="char-arc-selector-row">
            <div class="flex items-center gap-2 min-w-0">
              <span class="text-[10px] font-bold uppercase tracking-wider text-slate-400 shrink-0">Character</span>
              <div class="relative inline-flex items-center min-w-0 max-w-full">
                <select id="analysis-char-selector" class="h-7 pl-2.5 pr-6 rounded-lg bg-white border border-slate-200 text-slate-800 text-xs font-semibold appearance-none cursor-pointer focus:outline-none max-w-full">
                  ${availableChars.length > 0
                    ? availableChars.map(c => `<option value="${escapeHtml(c.name)}" ${c.name.toUpperCase() === (currentCharData.name || '').toUpperCase() ? 'selected' : ''}>${escapeHtml(c.name)}</option>`).join('')
                    : '<option value="">No characters yet</option>'}
                </select>
                <span class="material-symbols-outlined text-[14px] text-slate-500 absolute right-1.5 pointer-events-none">expand_more</span>
              </div>
            </div>
            <span class="text-[11px] text-slate-500 font-medium whitespace-nowrap shrink-0" id="char-scenes-count">${escapeHtml(currentCharData.scenesCount)}</span>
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
          <div class="p-3 rounded-xl bg-slate-50 border border-slate-100 space-y-2">
            <div class="flex items-center justify-between gap-2">
              <span class="text-[10px] font-bold uppercase tracking-wider text-slate-500">Scene Appearances Across 4 Quarters</span>
              <span class="text-[10px] text-slate-400">Positional presence</span>
            </div>
            <div id="char-q-chart" class="flex items-end gap-2">
              ${renderQuarterBarsHtml(currentCharData.quartileBars)}
            </div>
            <div class="text-[11px] text-slate-600 pt-1 border-t border-slate-200/60" id="char-q-summary">
              ${escapeHtml(currentCharData.qSummary)}
            </div>
          </div>
          <p id="char-synthesis-desc" class="text-[11px] text-slate-500 leading-relaxed">${escapeHtml(currentCharData.synthesis)}</p>
          ${(adv.characterIntelligence?.coOccurrencePairs || []).length > 0 ? `
            <div class="space-y-1.5 pt-2 border-t border-slate-100">
              <span class="text-[10px] font-bold uppercase tracking-wider text-slate-500">Scene Co-Occurrence Pairs (Measured)</span>
              <div class="grid grid-cols-1 sm:grid-cols-2 gap-1.5 text-xs">
                ${adv.characterIntelligence.coOccurrencePairs.slice(0, 6).map(p => `
                  <div class="px-2.5 py-1.5 rounded-lg bg-slate-50 border border-slate-100 flex items-center justify-between">
                    <span class="font-medium text-slate-800 truncate">${escapeHtml(p.charA)} + ${escapeHtml(p.charB)}</span>
                    <span class="text-[11px] font-semibold text-blue-700 shrink-0 whitespace-nowrap">${formatSceneCountLabel(p.sharedSceneCount)}</span>
                  </div>
                `).join('')}
              </div>
              <p class="text-[10px] text-slate-400">${escapeHtml(adv.characterIntelligence?.limitation || '')}</p>
            </div>` : ''}
        </section>
      `;

    case 'story-structure': {
      const q = t.positionalQuartileWords || {};
      const qWords = [q.q1Words || 0, q.q2Words || 0, q.q3Words || 0, q.q4Words || 0];
      const qScenes = [q.q1Scenes || 0, q.q2Scenes || 0, q.q3Scenes || 0, q.q4Scenes || 0];
      const sumW = qWords.reduce((a, b) => a + b, 0);
      const totalW = Math.max(1, sumW);
      const qPcts = qWords.map(w => (sumW > 0 ? Math.round((w / totalW) * 100) : 0));
      const maxQW = Math.max(1, ...qWords);
      const dist = m.sceneLengthDistribution || {};
      return `
        <section class="bg-white rounded-2xl p-5 shadow-xs border border-slate-200/80 flex flex-col gap-4">
          <div class="flex items-center justify-between gap-2">
            <div class="flex items-center gap-2">
              <span class="material-symbols-outlined text-blue-600 text-[20px]">account_tree</span>
              <h2 class="font-heading font-bold text-sm sm:text-base text-slate-900 tracking-tight">Positional Segment Distribution</h2>
            </div>
          </div>
          <div class="grid grid-cols-4 gap-2 pt-1">
            ${[0, 1, 2, 3].map(i => {
              const hPct = qWords[i] > 0 ? Math.max(12, Math.round((qWords[i] / maxQW) * 100)) : 4;
              return `
                <div class="flex flex-col items-center gap-1 p-2 rounded-xl bg-slate-50 border border-slate-100">
                  <span class="text-[11px] font-bold text-slate-900 tabular-nums">${qPcts[i]}%</span>
                  <div class="w-full h-16 flex items-end bg-slate-100 rounded-md p-0.5">
                    <div class="w-full ${['bg-blue-300', 'bg-blue-500', 'bg-blue-600', 'bg-indigo-700'][i]} rounded-sm" style="height:${hPct}%;"></div>
                  </div>
                  <span class="text-[10px] font-bold text-slate-700">Q${i + 1}</span>
                  <span class="text-[10px] text-slate-600 tabular-nums leading-tight text-center">${qWords[i]} words</span>
                  <span class="text-[10px] text-slate-500 tabular-nums leading-tight text-center">${formatSceneCountLabel(qScenes[i])}</span>
                </div>`;
            }).join('')}
          </div>
          <div class="text-[11px] text-slate-500 text-center">
            Total across 4 segments: <strong class="text-slate-700">${sumW} words</strong> · <strong class="text-slate-700">${m.totalScenes || 0} scenes</strong>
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
              <span class="font-bold text-slate-900">${dist.shortScenesCount || 0}</span>
              <span class="block text-[10px] text-slate-500 mt-0.5">&le; ${dist.shortSceneWordThreshold || 0} words</span>
            </div>
            <div class="p-2.5 rounded-xl bg-slate-50 border border-slate-100">
              <span class="text-[10px] font-bold uppercase text-slate-400 block">Medium Scenes</span>
              <span class="font-bold text-slate-900">${dist.mediumScenesCount || 0}</span>
              <span class="block text-[10px] text-slate-500 mt-0.5">${(dist.shortSceneWordThreshold || 0) + 1}–${(dist.longSceneWordThreshold || 0) - 1}w</span>
            </div>
            <div class="p-2.5 rounded-xl bg-slate-50 border border-slate-100">
              <span class="text-[10px] font-bold uppercase text-slate-400 block">Long Scenes</span>
              <span class="font-bold text-slate-900">${dist.longScenesCount || 0}</span>
              <span class="block text-[10px] text-slate-500 mt-0.5">&ge; ${dist.longSceneWordThreshold || 0} words</span>
            </div>
          </div>
          <p class="text-[11px] text-slate-500">These 4 segments are equal <strong>positional quarters</strong> of your screenplay length—not story acts or plot beats.</p>
          ${adv.structureAnalysis?.hasExplicitActs ? `
            <div class="space-y-1.5 pt-2 border-t border-slate-100">
              <span class="text-[10px] font-bold uppercase tracking-wider text-emerald-700">Explicit Act Markers Detected (Measured)</span>
              <div class="grid grid-cols-2 sm:grid-cols-3 gap-2 text-xs">
                ${adv.structureAnalysis.acts.map(a => `
                  <div class="p-2 rounded-lg bg-emerald-50/50 border border-emerald-200">
                    <strong class="text-slate-900 block truncate">${escapeHtml(a.label)}</strong>
                    <span class="text-[11px] text-slate-600">Scenes ${a.startScene}–${a.endScene} (${a.sceneCount} scene${a.sceneCount === 1 ? '' : 's'} · ${a.wordCount} words)</span>
                  </div>
                `).join('')}
              </div>
            </div>` : ''}
          ${(adv.recurringElements?.topSceneTerms || []).length > 0 ? `
            <div class="space-y-1.5 pt-2 border-t border-slate-100">
              <span class="text-[10px] font-bold uppercase tracking-wider text-slate-500">Frequently Repeated Words</span>
              <div class="flex flex-wrap gap-1.5">
                ${adv.recurringElements.topSceneTerms.slice(0, 10).map(rt => `
                  <span class="px-2 py-0.5 rounded-full bg-slate-100 text-slate-700 text-[11px]">${escapeHtml(rt.term)} · ${rt.sceneCount} scene${rt.sceneCount === 1 ? '' : 's'}</span>
                `).join('')}
              </div>
              <p class="text-[10px] text-slate-400">Word repetition helps spot echoes across scenes, though frequency alone does not confirm a story theme or motif.</p>
            </div>` : ''}
        </section>
      `;
    }

    case 'production': {
      const bc = extraction?.byCategory || {};
      const scriptId = analysis?.script?.id || '';
      const ownerIdProd = getActiveOwnerScope(store);
      const revHashProd = analysis?.contentSha256 || 'default';
      const savedConstraints = readProductionConstraints({ ownerId: ownerIdProd, scriptId, revisionHash: revHashProd });
      const pfInit = analysis?.productionFeasibility;
      const bdDim = pfInit?.dimensions?.breakdown;
      const scDim = pfInit?.dimensions?.schedule;
      const bgDim = pfInit?.dimensions?.budget;
      const fmtDim = (d) => (d?.assessed && typeof d.score === 'number') ? `${d.score}` : 'Not assessed';
      return `
        <section class="bg-white rounded-2xl p-5 shadow-xs border border-slate-200/80 flex flex-col gap-4">
          <div class="flex items-center justify-between">
            <div class="flex items-center gap-2">
              <span class="material-symbols-outlined text-blue-600 text-[20px]">movie_creation</span>
              <h2 class="font-heading font-bold text-sm sm:text-base text-slate-900 tracking-tight">Deterministic Production Extraction Preview</h2>
            </div>
            <span id="prod-extraction-count-badge" class="px-2.5 py-1 rounded-full bg-blue-50 text-blue-700 text-xs font-semibold">${extraction?.totalExtracted || 0} Elements</span>
          </div>
          <div class="grid grid-cols-3 sm:grid-cols-4 gap-2 text-xs">
            ${['Cast', 'Locations', 'Props', 'Vehicles', 'Costumes', 'Practical FX', 'Animals'].map(cat => `
              <div class="bg-slate-50 rounded-xl p-2.5 border border-slate-200/70">
                <span class="text-[10px] font-bold uppercase text-slate-400 block">${cat}</span>
                <span class="font-heading text-base font-bold text-slate-900" data-prod-cat-count="${cat}">${bc[cat] || 0}</span>
              </div>
            `).join('')}
          </div>
          <div class="flex flex-col gap-2.5 bg-blue-50/70 border border-blue-200/80 rounded-2xl p-3.5" id="prod-constraints-box">
            <div class="flex items-center justify-between gap-2">
              <label class="text-xs font-bold text-blue-900 uppercase tracking-wider">Production Planning Readiness</label>
              <span id="prod-coverage-label" class="text-[10px] font-semibold text-blue-700">${escapeHtml(pfInit?.coverageLabel || 'Not assessed')}</span>
            </div>
            <p class="text-[11px] text-blue-900/75 leading-snug">Leave these fields blank to automatically assess production planning using screenplay details and extracted production elements. Enter your actual values to include schedule and budget feasibility.</p>
            <div class="grid grid-cols-2 gap-2.5 items-end">
              <label class="flex flex-col gap-1 min-w-0">
                <span class="text-[11px] font-semibold text-blue-900/90 leading-tight truncate">Shoot Days (Optional)</span>
                <input id="prod-shoot-days-input" type="text" inputmode="numeric" pattern="[0-9]*" autocomplete="off" placeholder="Optional" value="${savedConstraints.shootDays !== null && savedConstraints.shootDays !== undefined ? String(savedConstraints.shootDays) : ''}" class="w-full h-9 min-w-0 px-3 rounded-lg bg-white border border-blue-200/90 text-xs font-medium text-slate-900 placeholder:text-slate-400 focus:outline-none focus:border-blue-600 focus:ring-1 focus:ring-blue-500/30 transition-all shadow-2xs" aria-label="Shoot Days (Optional)" />
              </label>
              <label class="flex flex-col gap-1 min-w-0">
                <span class="text-[11px] font-semibold text-blue-900/90 leading-tight truncate">Available Budget (₹) (Optional)</span>
                <div class="relative flex items-center w-full min-w-0">
                  <span class="absolute left-3 text-xs font-semibold text-blue-700 pointer-events-none">₹</span>
                  <input id="prod-budget-inr-input" type="text" inputmode="numeric" pattern="[0-9]*" autocomplete="off" placeholder="Optional" value="${savedConstraints.budgetInr !== null && savedConstraints.budgetInr !== undefined ? String(savedConstraints.budgetInr) : ''}" class="w-full h-9 min-w-0 pl-6 pr-3 rounded-lg bg-white border border-blue-200/90 text-xs font-medium text-slate-900 placeholder:text-slate-400 focus:outline-none focus:border-blue-600 focus:ring-1 focus:ring-blue-500/30 transition-all shadow-2xs" aria-label="Available Budget (₹) (Optional)" />
                </div>
              </label>
              <label class="flex flex-col gap-1 min-w-0">
                <span class="text-[11px] font-semibold text-blue-900/80 leading-tight truncate">Est. Required Days</span>
                <input id="prod-est-required-days-input" type="text" inputmode="numeric" pattern="[0-9]*" autocomplete="off" placeholder="Optional" value="${savedConstraints.estimatedRequiredDays ?? ''}" class="w-full h-9 min-w-0 px-3 rounded-lg bg-white border border-blue-200/90 text-xs font-medium text-slate-900 placeholder:text-slate-400 focus:outline-none focus:border-blue-600 focus:ring-1 focus:ring-blue-500/30 transition-all shadow-2xs" aria-label="Estimated Required Shoot Days (Optional)" />
              </label>
              <label class="flex flex-col gap-1 min-w-0">
                <span class="text-[11px] font-semibold text-blue-900/80 leading-tight truncate">Est. Total Cost (₹)</span>
                <div class="relative flex items-center w-full min-w-0">
                  <span class="absolute left-3 text-xs font-semibold text-blue-700 pointer-events-none">₹</span>
                  <input id="prod-est-total-cost-input" type="text" inputmode="numeric" pattern="[0-9]*" autocomplete="off" placeholder="Optional" value="${savedConstraints.estimatedTotalCostInr !== null && savedConstraints.estimatedTotalCostInr !== undefined ? savedConstraints.estimatedTotalCostInr : ''}" class="w-full h-9 min-w-0 pl-6 pr-3 rounded-lg bg-white border border-blue-200/90 text-xs font-medium text-slate-900 placeholder:text-slate-400 focus:outline-none focus:border-blue-600 focus:ring-1 focus:ring-blue-500/30 transition-all shadow-2xs" aria-label="Estimated Total Production Cost in Indian Rupees (Optional)" />
                </div>
              </label>
            </div>
            <div class="grid grid-cols-3 gap-1.5 pt-1 text-[10px]">
              <div class="bg-white/80 rounded-lg p-2 border border-blue-100">
                <span class="text-slate-500 block font-semibold">Auto Readiness · 60%</span>
                <span id="prod-dim-breakdown" class="font-bold text-slate-900">${escapeHtml(fmtDim(bdDim))}</span>
              </div>
              <div class="bg-white/80 rounded-lg p-2 border border-blue-100">
                <span class="text-slate-500 block font-semibold">Schedule · 20%</span>
                <span id="prod-dim-schedule" class="font-bold text-slate-900">${escapeHtml(fmtDim(scDim))}</span>
              </div>
              <div class="bg-white/80 rounded-lg p-2 border border-blue-100">
                <span class="text-slate-500 block font-semibold">Budget · 20%</span>
                <span id="prod-dim-budget" class="font-bold text-slate-900">${escapeHtml(fmtDim(bgDim))}</span>
              </div>
            </div>
            <div class="flex items-center justify-between text-[10px] px-0.5 text-blue-900/80">
              <span class="font-semibold">Production Complexity (informational):</span>
              <span id="prod-complexity-badge" class="font-bold">${escapeHtml(pfInit?.complexity?.level || 'Not assessed')}</span>
            </div>
            <button type="button" id="btn-prod-analyze-again" class="hidden w-full h-9 mt-0.5 rounded-lg bg-blue-600 hover:bg-blue-700 active:scale-[0.99] text-white text-xs font-semibold transition-all cursor-pointer">
              Analyze Again
            </button>
          </div>

          <div class="flex flex-col gap-2.5 bg-slate-50/70 border border-slate-200/80 rounded-2xl p-3.5" id="prod-resources-cost-box">
            <div class="flex items-center justify-between gap-2 flex-wrap">
              <div class="flex items-center gap-2 min-w-0">
                <span class="text-xs font-bold text-slate-800 uppercase tracking-wider">Budget Line Items</span>
                <span id="prod-res-cost-summary" class="text-[10px] font-semibold px-2 py-0.5 rounded-full bg-white border border-slate-200 text-slate-600">No priced items</span>
              </div>
              <div class="flex items-center gap-1.5 shrink-0">
                <button type="button" id="btn-prod-resources-recycle-bin" class="h-7 px-2 rounded-lg bg-white hover:bg-slate-50 border border-slate-200 text-slate-700 text-[11px] font-semibold inline-flex items-center gap-1 cursor-pointer" title="Resources Recycle Bin">
                  ${renderRecycleBinIcon('w-3.5 h-3.5', 'text-red-600')}
                  <span id="prod-resources-recycle-bin-badge" class="hidden px-1 rounded-full bg-rose-100 text-rose-700 text-[9px] font-bold">0</span>
                </button>
                <button type="button" id="btn-prod-res-add" class="h-7 px-2.5 rounded-lg bg-blue-600 hover:bg-blue-700 text-white text-[11px] font-semibold inline-flex items-center gap-1 cursor-pointer">
                  <span class="material-symbols-outlined text-[14px]">add</span>
                  <span>Add Cost</span>
                </button>
              </div>
            </div>

            <div id="prod-res-cost-form" class="hidden bg-white rounded-xl p-3 border border-blue-200/80 flex flex-col gap-2.5">
              <input type="hidden" id="prod-res-edit-id" value="" />
              <div class="grid grid-cols-2 gap-2">
                <label class="flex flex-col gap-1 min-w-0">
                  <span class="text-[10px] font-semibold text-slate-600">Resource Name</span>
                  <input id="prod-res-name" type="text" placeholder="e.g. Camera package" class="w-full h-8 px-2.5 rounded-lg bg-white border border-slate-200 text-xs text-slate-900 focus:outline-none focus:border-blue-600" />
                </label>
                <label class="flex flex-col gap-1 min-w-0">
                  <span class="text-[10px] font-semibold text-slate-600">Category</span>
                  <select id="prod-res-category" class="w-full h-8 px-2 rounded-lg bg-white border border-slate-200 text-xs text-slate-900 focus:outline-none focus:border-blue-600">
                    <option value="Crew">Crew</option>
                    <option value="Equipment">Equipment</option>
                    <option value="Location">Location</option>
                    <option value="Transport">Transport</option>
                    <option value="Props">Props</option>
                    <option value="Other">Other</option>
                  </select>
                </label>
              </div>
              <label class="inline-flex items-center gap-1.5 text-[11px] font-medium text-slate-700 cursor-pointer select-none">
                <input id="prod-res-included" type="checkbox" class="rounded border-slate-300 text-blue-600 focus:ring-blue-500" checked />
                <span>Include in budget</span>
              </label>
              <div class="grid grid-cols-2 gap-2">
                <label class="flex flex-col gap-1 min-w-0">
                  <span class="text-[10px] font-semibold text-slate-600">Basis</span>
                  <select id="prod-res-basis" class="w-full h-8 px-2 rounded-lg bg-white border border-slate-200 text-xs text-slate-900 focus:outline-none focus:border-blue-600">
                    <option value="fixed">Fixed</option>
                    <option value="per_unit">Per Unit</option>
                    <option value="per_day">Per Day</option>
                  </select>
                </label>
                <label class="flex flex-col gap-1 min-w-0">
                  <span class="text-[10px] font-semibold text-slate-600">Amount (₹)</span>
                  <div class="relative flex items-center w-full min-w-0">
                    <span class="absolute left-2.5 text-[11px] font-semibold text-slate-500 pointer-events-none">₹</span>
                    <input id="prod-res-amount" type="text" inputmode="numeric" pattern="[0-9]*" autocomplete="off" placeholder="Enter amount" class="w-full h-8 pl-5 pr-2 rounded-lg bg-white border border-slate-200 text-xs text-slate-900 focus:outline-none focus:border-blue-600" />
                  </div>
                </label>
                <label id="prod-res-qty-wrap" class="hidden flex-col gap-1 min-w-0">
                  <span class="text-[10px] font-semibold text-slate-600">Quantity</span>
                  <input id="prod-res-qty" type="text" inputmode="numeric" pattern="[0-9]*" autocomplete="off" placeholder="1" value="1" class="w-full h-8 px-2.5 rounded-lg bg-white border border-slate-200 text-xs text-slate-900 focus:outline-none focus:border-blue-600" />
                </label>
                <label id="prod-res-days-wrap" class="hidden flex-col gap-1 min-w-0">
                  <span class="text-[10px] font-semibold text-slate-600">Days</span>
                  <input id="prod-res-days" type="text" inputmode="numeric" pattern="[0-9]*" autocomplete="off" placeholder="1" value="1" class="w-full h-8 px-2.5 rounded-lg bg-white border border-slate-200 text-xs text-slate-900 focus:outline-none focus:border-blue-600" />
                </label>
              </div>
              <div class="flex items-center justify-between gap-2 pt-1 border-t border-slate-100">
                <span id="prod-res-line-preview" class="text-[11px] font-bold text-blue-700">Total: —</span>
                <div class="flex items-center gap-1.5">
                  <button type="button" id="btn-prod-res-cancel" class="h-7 px-2.5 rounded-lg bg-white border border-slate-200 text-slate-700 text-[11px] font-semibold cursor-pointer">Cancel</button>
                  <button type="button" id="btn-prod-res-save" class="h-7 px-3 rounded-lg bg-blue-600 hover:bg-blue-700 text-white text-[11px] font-semibold cursor-pointer">Save</button>
                </div>
              </div>
            </div>

            <div id="prod-res-cost-list" class="flex flex-col gap-1.5 text-xs">
              <p class="text-[11px] text-slate-500">No resource costs added yet. Manual Est. Total Cost (₹) is used if entered.</p>
            </div>
          </div>
        </section>
      `;
    }

    case 'scene': {
      const scNum = currentSceneData.number || 1;
      const scItems = (extraction?.items || []).filter(it => Number(it.sceneNumber) === Number(scNum));
      const propsList = scItems.filter(i => i.category === 'Props').map(i => i.name);
      const otherList = scItems
        .filter(i => ['Costumes', 'Vehicles', 'Animals', 'Practical FX'].includes(i.category))
        .map(i => `${i.name} (${i.category})`);
      return `
        <section class="bg-white rounded-2xl p-5 shadow-xs border border-slate-200/80 flex flex-col gap-3">
          <div class="flex items-center justify-between gap-2">
            <div class="flex items-center gap-2">
              <span class="text-[10px] font-bold uppercase tracking-wider text-blue-600">Scene</span>
              <div class="relative inline-flex items-center shrink-0">
                <select id="analysis-scene-selector" class="h-7 pl-2.5 pr-6 rounded-lg bg-white border border-slate-200 text-slate-800 text-xs font-semibold appearance-none cursor-pointer focus:outline-none">
                  ${availableScenes.length > 0
                    ? availableScenes.map(s => `<option value="${s.number}" ${String(s.number) === String(scNum) ? 'selected' : ''}>Scene ${s.number}</option>`).join('')
                    : '<option value="1">Scene 1 (Empty)</option>'}
                </select>
                <span class="material-symbols-outlined text-[14px] text-slate-500 absolute right-1.5 pointer-events-none">expand_more</span>
              </div>
            </div>
            <span id="target-scene-meta" class="text-[11px] font-medium text-slate-500 truncate">${escapeHtml(currentSceneData.meta)}</span>
          </div>
          <h2 id="target-scene-heading" class="font-heading font-bold text-sm sm:text-base text-slate-900 tracking-tight">${escapeHtml(currentSceneData.heading)}</h2>

          <div class="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
            <div class="p-3 rounded-xl bg-slate-50 border border-slate-200/70">
              <span class="text-[10px] font-bold uppercase tracking-wider text-slate-400">1. Location &amp; Setting</span>
              <p id="target-scene-setting" class="text-xs text-slate-800 font-medium mt-1">${escapeHtml(currentSceneData.settingFact)}</p>
            </div>
            <div class="p-3 rounded-xl bg-slate-50 border border-slate-200/70">
              <span class="text-[10px] font-bold uppercase tracking-wider text-slate-400">2. Speaking Characters</span>
              <p id="target-scene-cast" class="text-xs text-slate-800 font-medium mt-1">${escapeHtml(currentSceneData.castFact)}</p>
            </div>
            <div class="p-3 rounded-xl bg-slate-50 border border-slate-200/70">
              <span class="text-[10px] font-bold uppercase tracking-wider text-slate-400">3. Props</span>
              <p id="target-scene-props" class="text-xs text-slate-800 font-medium mt-1">${propsList.length ? escapeHtml(propsList.join(', ')) : 'No props detected in this scene.'}</p>
            </div>
            <div class="p-3 rounded-xl bg-slate-50 border border-slate-200/70">
              <span class="text-[10px] font-bold uppercase tracking-wider text-slate-400">4. Other Production Elements</span>
              <p id="target-scene-other" class="text-xs text-slate-800 font-medium mt-1">${otherList.length ? escapeHtml(otherList.join(', ')) : 'No costumes, vehicles, animals, or FX detected.'}</p>
            </div>
          </div>
        </section>
      `;
    }

    case 'emotion':
      return renderAiModulePanel('emotion', 'Emotional Tone & Shifts', 'Reviews emotional beats, tension shifts, and vulnerability grounded directly in your screenplay scenes.');
    case 'theme':
      return renderAiModulePanel('theme', 'Themes & Core Conflict', 'Identifies recurring story questions, character choices, and thematic threads supported by screenplay passages.');
    case 'cinema':
      return renderAiModulePanel('cinema', 'Visual & Cinematic Storytelling', 'Highlights visual imagery, atmosphere, and show-don’t-tell opportunities grounded in your written scenes.');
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
  // Atomic publication gate: initial score header reads ONLY from the complete snapshot!
  const initSnap = hasContent
    ? assembleAtomicScoreSnapshot({ ownerId: getActiveOwnerScope(store), scriptId, clientRevisionHash: analysis?.contentSha256 || 'default', analysis })
    : { ready: false, scores: null };
  const hasProdSavedInputs = type === 'production' && typeof analysis?.scores?.production === 'number' && Number.isFinite(analysis.scores.production);
  const rawScore = (type === 'scene')
    ? null
    : (hasProdSavedInputs
        ? Math.max(0, Math.min(96, Math.round(analysis.scores.production)))
        : (!initSnap.ready
            ? null
            : (scoreKeyMap[type] ? (initSnap.scores?.[scoreKeyMap[type]] ?? null) : null)));
  const displayScore = rawScore === null ? '—' : (hasContent ? rawScore : 0);

  detail.findings = buildVectorFindings(type, analysis, extraction, currentSceneData, currentCharData, screenplay);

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

        ${type === 'scene' ? '' : `
        <div class="bg-white rounded-2xl py-4 px-6 shadow-xs border border-slate-200/80 flex items-center justify-between gap-2">
          <div class="flex items-baseline gap-1.5">
            <span id="analysis-main-score-value" class="font-heading font-extrabold text-3xl sm:text-4xl ${displayScore === '—' ? 'text-slate-400' : 'text-blue-600'} tracking-tight">${displayScore}</span>
            <span id="analysis-main-score-label" class="text-xs font-semibold text-slate-400">${displayScore === '—' ? (['emotion', 'theme', 'cinema'].includes(type) ? 'Loading...' : 'Not evaluated') : '/ 100'}</span>
          </div>
          <span class="text-[11px] text-slate-400 truncate">${escapeHtml(script.title)}</span>
        </div>`}

        ${renderMainVisualContent(type, analysis, extraction, { availableScenes, currentSceneData, availableChars, currentCharData })}

        <div class="flex flex-col gap-3" id="analysis-findings-container">
          <div class="flex items-center justify-between gap-2">
            <div class="flex items-center gap-2">
              <span class="text-xs font-bold uppercase tracking-wider text-slate-500 font-heading">Tracked Evidence &amp; Findings</span>
              <span id="findings-count-tag" class="text-[11px] text-slate-400 font-medium">${detail.findings.length} item${detail.findings.length === 1 ? '' : 's'}</span>
            </div>
            ${type === 'production' ? `
            <button type="button" id="btn-prod-evidence-recycle-bin" class="anim-trash-btn inline-flex items-center gap-1.5 bg-white hover:bg-slate-50 border border-slate-200 text-slate-700 text-[11px] px-2.5 py-1.5 rounded-xl font-semibold shadow-2xs transition-colors cursor-pointer shrink-0" title="Production Evidence Recycle Bin">
              ${renderRecycleBinIcon('w-3.5 h-3.5', 'text-red-600')}
              <span class="hidden sm:inline">Recycle Bin</span>
              <span id="prod-evidence-recycle-bin-badge" class="hidden px-1.5 py-0.2 rounded-full bg-rose-100 text-rose-700 text-[10px] font-bold">0</span>
            </button>` : ''}
          </div>
          <div id="findings-import-toolbar" class="hidden w-full flex flex-col gap-2 py-2.5 px-3 rounded-xl bg-blue-50/60 border border-blue-100">
            <div class="flex items-center justify-start gap-2 flex-wrap">
              <label class="inline-flex items-center gap-1.5 text-[11px] font-medium text-slate-700 cursor-pointer select-none h-7">
                <input type="checkbox" id="findings-select-all" class="rounded border-slate-300 text-blue-600 focus:ring-blue-500" />
                <span>Select all</span>
              </label>
              <button type="button" id="btn-import-selected-breakdown" disabled class="h-7 px-3 rounded-lg bg-blue-600 disabled:bg-slate-200 disabled:text-slate-400 hover:bg-blue-700 text-white text-[11px] font-semibold inline-flex items-center justify-center transition-colors cursor-pointer disabled:cursor-not-allowed">
                Add 0 to Script Breakdown
              </button>
            </div>
            <div class="flex items-center justify-start gap-2 flex-wrap">
              <button type="button" id="btn-delete-selected-production" disabled class="h-7 px-3 rounded-lg bg-rose-600 disabled:bg-rose-200 disabled:text-rose-50 hover:bg-rose-700 text-white text-[11px] font-semibold inline-flex items-center justify-center gap-1 transition-colors cursor-pointer disabled:cursor-not-allowed shadow-2xs">
                <span class="material-symbols-outlined text-[14px]">delete_forever</span>
                <span>Delete Selected (<span id="prod-bulk-delete-count">0</span>)</span>
              </button>
              <button type="button" id="btn-cancel-selection-production" class="h-7 px-3 rounded-lg bg-white hover:bg-slate-50 border border-slate-200 text-slate-700 text-[11px] font-semibold inline-flex items-center justify-center transition-colors cursor-pointer shrink-0">
                Cancel
              </button>
            </div>
          </div>
          <div id="findings-list" class="flex flex-col gap-3">
            ${detail.findings.length === 0
              ? `<div class="bg-white rounded-xl p-4 border border-slate-200/80 text-xs text-slate-500">${type === 'dialogue' ? 'No verified Dialogue findings.' : (type === 'continuity' ? 'Continuity audit is not yet complete.' : 'No items recorded for this view.')}</div>`
              : detail.findings.map((f, idx) => renderFindingCardHtml(f, idx)).join('')}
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
  const availableChars = getAvailableCharacters(screenplay, analysis);
  const currentSceneData = getSceneDetails(Number(store.state.currentSceneId || availableScenes[0]?.number || 1), availableScenes, analysis);
  const currentCharData = getCharacterDetails(availableChars[0]?.name || '', screenplay, analysis);
  let prodRecycleBinCtrl = null;
  let performEvidenceDelete = null;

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
        const blockId = btn.getAttribute('data-block-id') || '';
        store.setState({ currentSceneId: Number(sceneNum) });
        const qs = blockId
          ? `?scene=${encodeURIComponent(sceneNum)}&block=${encodeURIComponent(blockId)}`
          : `?scene=${encodeURIComponent(sceneNum)}`;
        navigate(`/editor/${scriptId}${qs}`);
      };
    });
  }
  bindEditorButtons();

  const extractionNow = resolveProductionExtractionSync(screenplay, scriptId);
  let currentFindings = buildVectorFindings(
    type,
    analysis,
    extractionNow,
    getSceneDetails(Number(store.state.currentSceneId || availableScenes[0]?.number || 1), availableScenes, analysis),
    getCharacterDetails(availableChars[0]?.name || '', screenplay, analysis),
    screenplay
  );
  const importToolbar = document.getElementById('findings-import-toolbar');
  const selectAllCb = document.getElementById('findings-select-all');
  const importBtn = document.getElementById('btn-import-selected-breakdown');

  function syncImportSelectionState() {
    const cbs = [...document.querySelectorAll('.finding-import-cb')];
    const selectedIds = cbs
      .filter(cb => cb.checked)
      .map(cb => cb.getAttribute('data-evidence-id') || '')
      .filter(Boolean);
    const state = computeImportToolbarState(currentFindings, selectedIds);
    if (importToolbar) {
      importToolbar.classList.toggle('hidden', !state.visible);
    }
    if (importBtn) {
      importBtn.disabled = state.importDisabled;
      importBtn.textContent = state.buttonLabel;
    }
    if (selectAllCb) {
      selectAllCb.checked = state.selectAllChecked;
      selectAllCb.disabled = !state.visible;
    }
    const deleteBtn = document.getElementById('btn-delete-selected-production');
    const deleteCountEl = document.getElementById('prod-bulk-delete-count');
    if (deleteCountEl) deleteCountEl.textContent = String(selectedIds.length);
    if (deleteBtn) {
      deleteBtn.disabled = selectedIds.length === 0;
    }
    const cancelSelBtn = document.getElementById('btn-cancel-selection-production');
    if (cancelSelBtn) {
      cancelSelBtn.onclick = () => {
        document.querySelectorAll('.finding-import-cb').forEach(cb => { cb.checked = false; });
        syncImportSelectionState();
      };
    }
    // Show per-card Delete button strictly ONLY when that card's checkbox is checked
    cbs.forEach(cb => {
      const card = cb.closest('[data-evidence-card]');
      const singleDelBtn = card?.querySelector('.btn-delete-single-evidence');
      if (!singleDelBtn) return;
      singleDelBtn.classList.toggle('hidden', !cb.checked);
      singleDelBtn.classList.toggle('inline-flex', Boolean(cb.checked));
    });
  }

  function bindSingleDeleteButtons() {
    document.querySelectorAll('.btn-delete-single-evidence').forEach(btn => {
      btn.onclick = async () => {
        const evidenceId = btn.getAttribute('data-evidence-id') || '';
        if (!evidenceId || typeof performEvidenceDelete !== 'function') return;
        await performEvidenceDelete([evidenceId], btn);
      };
    });
  }

  function bindImportCheckboxes() {
    document.querySelectorAll('.finding-import-cb').forEach(cb => {
      cb.onchange = syncImportSelectionState;
    });
    bindSingleDeleteButtons();
    syncImportSelectionState();
  }

  function renderFindingsList(findings) {
    currentFindings = Array.isArray(findings) ? findings : [];
    const findingsContainer = document.getElementById('findings-list');
    const countTag = document.getElementById('findings-count-tag');
    if (countTag) countTag.textContent = `${currentFindings.length} item${currentFindings.length === 1 ? '' : 's'}`;
    if (type === 'production') {
      const activeItems = currentFindings.filter(f => f.productionImportable);
      const prodBadge = document.getElementById('prod-extraction-count-badge');
      if (prodBadge) {
        prodBadge.textContent = `${activeItems.length} Element${activeItems.length === 1 ? '' : 's'}`;
      }
      const liveCatCounts = { Cast: 0, Locations: 0, Props: 0, Vehicles: 0, Costumes: 0, 'Practical FX': 0, Animals: 0 };
      for (const f of activeItems) {
        const cat = f.category || f.importItem?.category;
        if (cat && Object.prototype.hasOwnProperty.call(liveCatCounts, cat)) {
          liveCatCounts[cat]++;
        }
      }
      Object.entries(liveCatCounts).forEach(([cat, cnt]) => {
        const el = document.querySelector(`[data-prod-cat-count="${cat}"]`);
        if (el) el.textContent = String(cnt);
      });
    }
    if (!findingsContainer) return;
    findingsContainer.innerHTML = currentFindings.length === 0
      ? `<div class="bg-white rounded-xl p-4 border border-slate-200/80 text-xs text-slate-500">${type === 'dialogue' ? 'No verified Dialogue findings.' : (type === 'continuity' ? 'No verified Continuity issues found.' : 'No items recorded for this view.')}</div>`
      : currentFindings.map((f, idx) => renderFindingCardHtml(f, idx)).join('');
    bindEditorButtons();
    bindImportCheckboxes();
    bindSolutionButtons();
  }

  // Bind clickable & keyboard-accessible Formatting Checklist rows -> scroll & highlight exact findings
  if (type === 'formatting') {
    attachFormattingChecklistNavigation(document, {
      onNoMatch: () => showToast('No detailed finding cards are linked to this check yet.', 'info'),
    });
  }

  function bindSolutionButtons() {
    const ownerId = getActiveOwnerScope(store);
    const clientRevHash = analysis?.contentSha256 || 'default';
    document.querySelectorAll('.btn-get-limitation-solution').forEach(btn => {
      const limId = btn.getAttribute('data-limitation-id') || 'general';
      const outEl = document.querySelector(`.limitation-solution-output[data-solution-for="${CSS.escape ? CSS.escape(limId) : limId}"]`);
      const cachedSol = readCachedSolution({ ownerId, scriptId, moduleKey: type, clientRevisionHash: clientRevHash, limitationId: limId });
      if (cachedSol && outEl) {
        outEl.classList.remove('hidden');
        outEl.textContent = cachedSol;
      }
      btn.onclick = async () => {
        if (!outEl || !scriptId) return;
        const already = readCachedSolution({ ownerId, scriptId, moduleKey: type, clientRevisionHash: clientRevHash, limitationId: limId });
        if (already) {
          outEl.classList.remove('hidden');
          outEl.textContent = already;
          return;
        }
        if (isLocalMode()) {
          outEl.classList.remove('hidden');
          outEl.textContent = 'External AI solutions require a cloud-connected screenplay. Your Local Workspace screenplay remains on this device.';
          return;
        }
        btn.disabled = true;
        const origText = btn.textContent;
        btn.textContent = 'Generating...';
        outEl.classList.remove('hidden');
        outEl.textContent = 'Preparing grounded screenplay suggestion...';
        try {
          const token = getAuthTokenSafe();
          const consent = await ensureUnifiedAiConsent({
            scriptId,
            scriptTitle: script?.title || 'Screenplay',
            isE2ee: Boolean(script?.isE2ee || script?.encrypted),
            token,
          });
          if (!consent.granted) {
            outEl.textContent = 'AI authorization required before generating a solution. No screenplay content was sent.';
            return;
          }
          const solRes = await api.fetchModuleSolution(scriptId, {
            module: type,
            limitationId: limId,
            limitationText: btn.getAttribute('data-solution-prompt') || '',
            targetSceneId: btn.getAttribute('data-target-scene-id') || null,
            targetSceneNumber: btn.getAttribute('data-target-scene-num') ? Number(btn.getAttribute('data-target-scene-num')) : null,
            targetBlockId: btn.getAttribute('data-target-block-id') || null,
            evidenceQuote: btn.getAttribute('data-evidence-quote') || null,
          });
          const solText = String(solRes?.solution || '').trim();
          if (solRes?.available && solText) {
            writeCachedSolution({ ownerId, scriptId, moduleKey: type, clientRevisionHash: clientRevHash, limitationId: limId, solution: solText });
            outEl.textContent = solText;
          } else {
            outEl.textContent = solRes?.text || 'Could not generate a grounded solution right now. Please try again later.';
          }
        } catch (err) {
          outEl.textContent = err?.message || 'Could not reach the AI solution service right now.';
        } finally {
          btn.disabled = false;
          btn.textContent = origText;
        }
      };
    });
  }

  function renderSelectedSceneState(sceneNum) {
    store.setState({ currentSceneId: sceneNum });
    const scData = getSceneDetails(sceneNum, availableScenes, analysis);
    const setEl = (id, val) => { const el = document.getElementById(id); if (el) el.textContent = val; };
    setEl('target-scene-meta', scData.meta);
    setEl('target-scene-heading', scData.heading);
    setEl('target-scene-setting', scData.settingFact);
    setEl('target-scene-cast', scData.castFact);
    const scItems = (extractionNow?.items || []).filter(it => Number(it.sceneNumber) === Number(sceneNum));
    const propsList = scItems.filter(i => i.category === 'Props').map(i => i.name);
    const otherList = scItems
      .filter(i => ['Costumes', 'Vehicles', 'Animals', 'Practical FX'].includes(i.category))
      .map(i => `${i.name} (${i.category})`);
    setEl('target-scene-props', propsList.length ? propsList.join(', ') : 'No props detected in this scene.');
    setEl('target-scene-other', otherList.length ? otherList.join(', ') : 'No costumes, vehicles, animals, or FX detected.');

    const updatedFindings = buildVectorFindings(
      type,
      analysis,
      extractionNow,
      scData,
      getCharacterDetails(availableChars[0]?.name || '', screenplay, analysis),
      screenplay
    );
    renderFindingsList(updatedFindings);
  }

  const sceneSelector = document.getElementById('analysis-scene-selector');
  if (sceneSelector) {
    sceneSelector.onchange = (e) => {
      const num = parseInt(e.target.value, 10);
      renderSelectedSceneState(num);
    };
  }

  // Production Shoot Days & Budget (INR) inputs — Analyze Again button appears ONLY when dirty/unapplied.
  // Typing NEVER recalculates or publishes scores; only clicking Analyze Again validates, persists, recalculates, and emits atomic snapshot.
  const applyLiveProductionScore = (updatedAnalysis, constraintsObj = null) => {
    if (type !== 'production' || !updatedAnalysis) return;
    const pf = updatedAnalysis?.productionFeasibility;
    const scoreEl = document.getElementById('analysis-main-score-value');
    const labelEl = document.getElementById('analysis-main-score-label');
    const liveScore = (typeof updatedAnalysis?.scores?.production === 'number' && Number.isFinite(updatedAnalysis.scores.production))
      ? Math.max(0, Math.min(96, Math.round(updatedAnalysis.scores.production)))
      : null;

    if (scoreEl) {
      if (liveScore !== null) {
        scoreEl.textContent = String(liveScore);
        scoreEl.className = 'font-heading font-extrabold text-3xl sm:text-4xl text-blue-600 tracking-tight';
        if (labelEl) labelEl.textContent = '/ 100';
      } else {
        scoreEl.textContent = '—';
        scoreEl.className = 'font-heading font-extrabold text-3xl sm:text-4xl text-slate-400 tracking-tight';
        if (labelEl) labelEl.textContent = 'Not evaluated';
      }
    }

    const covEl = document.getElementById('prod-coverage-label');
    if (covEl) covEl.textContent = pf?.coverageLabel || 'Not assessed';
    const fmtDim = (d) => (d?.assessed && typeof d.score === 'number') ? `${d.score}` : 'Not assessed';
    const bdEl = document.getElementById('prod-dim-breakdown');
    const scEl = document.getElementById('prod-dim-schedule');
    const bgEl = document.getElementById('prod-dim-budget');
    if (bdEl) bdEl.textContent = fmtDim(pf?.dimensions?.breakdown);
    if (scEl) scEl.textContent = fmtDim(pf?.dimensions?.schedule);
    if (bgEl) bgEl.textContent = fmtDim(pf?.dimensions?.budget);
    const compEl = document.getElementById('prod-complexity-badge');
    if (compEl) compEl.textContent = pf?.complexity?.level || 'Not assessed';

    // Update the Production Suggestions card text & badge in place (preserves checked checkboxes!)
    const suggestionsLines = Array.isArray(pf?.suggestions) ? pf.suggestions : [];
    const findingsList = document.getElementById('findings-list');
    const firstCard = findingsList?.firstElementChild;
    if (firstCard && firstCard.querySelector('h3')?.textContent?.trim() === 'Production Suggestions') {
      const descEl = firstCard.querySelector('p');
      if (descEl && suggestionsLines.length > 0) descEl.textContent = suggestionsLines.join('\n');
      const covBadge = firstCard.querySelector('span');
      if (covBadge) covBadge.textContent = pf?.coverageLabel || 'Not assessed';
    }

    const nextSnap = assembleAtomicScoreSnapshot({
      ownerId: getActiveOwnerScope(store),
      scriptId,
      clientRevisionHash: updatedAnalysis?.contentSha256 || 'default',
      analysis: updatedAnalysis,
      constraints: constraintsObj || null,
    });
    if (nextSnap.ready) {
      publishAtomicSnapshot(nextSnap);
    }
  };

  if (type === 'production' && scriptId) {
    const daysInput = document.getElementById('prod-shoot-days-input');
    const budgetInput = document.getElementById('prod-budget-inr-input');
    const reqDaysInput = document.getElementById('prod-est-required-days-input');
    const estCostInput = document.getElementById('prod-est-total-cost-input');
    const analyzeAgainBtn = document.getElementById('btn-prod-analyze-again');
    const deleteBtn = document.getElementById('btn-delete-selected-production');
    const ownerIdProd = getActiveOwnerScope(store);
    const revHashProd = analysis?.contentSha256 || 'default';
    const delKey = `scriptora_prod_deleted_v1:${ownerIdProd}:${scriptId}:${revHashProd}`;

    const initialSaved = readProductionConstraints({ ownerId: ownerIdProd, scriptId, revisionHash: revHashProd });
    // lastApplied is used ONLY to track whether changes need persistence — NEVER for live preview calculation!
    let lastApplied = {
      shootDays: initialSaved?.shootDays ?? null,
      budgetInr: initialSaved?.budgetInr ?? null,
      estimatedRequiredDays: initialSaved?.estimatedRequiredDays ?? null,
      estimatedTotalCostInr: initialSaved?.estimatedTotalCostInr ?? null,
    };
    let daysDirty = false;
    let budgetDirty = false;
    let reqDaysDirty = false;
    let estCostDirty = false;
    let liveResources = resolveProductionResourcesSync(scriptId);
    let liveRecalcSeq = 0;

    const readCurrentInputConstraints = () => ({
      shootDays: sanitizeShootDays(daysInput?.value, MAX_SHOOT_DAYS),
      budgetInr: sanitizeBudgetInr(budgetInput?.value, MAX_BUDGET_INR),
      estimatedRequiredDays: sanitizePositiveInt(reqDaysInput?.value, MAX_SHOOT_DAYS),
      estimatedTotalCostInr: sanitizeBudgetInr(estCostInput?.value, MAX_BUDGET_INR),
    });

    const recalculateProductionLive = () => {
      const seq = ++liveRecalcSeq;
      const liveConstraints = readCurrentInputConstraints();
      const updatedAnalysis = resolveAnalysisSync(script, screenplay, liveConstraints, liveResources);
      if (seq !== liveRecalcSeq) return updatedAnalysis; // discard stale calculation
      applyLiveProductionScore(updatedAnalysis, liveConstraints);
      return updatedAnalysis;
    };

    const mountToken = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    window.__scriptoraProdMountToken = mountToken;
    const isStillActiveProdMount = () => {
      if (window.__scriptoraProdMountToken !== mountToken) return false;
      if (store.state.selectedScriptId && store.state.selectedScriptId !== scriptId) return false;
      if (getActiveOwnerScope(store) !== ownerIdProd) return false;
      return Boolean(document.getElementById('prod-constraints-box'));
    };

    const syncAnalyzeAgainVisibility = () => {
      if (!analyzeAgainBtn) return;
      const cur = readCurrentInputConstraints();
      const changed = (
        cur.shootDays !== lastApplied.shootDays ||
        cur.budgetInr !== lastApplied.budgetInr ||
        cur.estimatedRequiredDays !== lastApplied.estimatedRequiredDays ||
        cur.estimatedTotalCostInr !== lastApplied.estimatedTotalCostInr
      );
      analyzeAgainBtn.classList.toggle('hidden', !changed);
    };

    const sanitizeField = (el, kind, onDirty) => {
      if (!el) return;
      el.oninput = () => {
        onDirty();
        const digitsOnly = String(el.value || '').replace(/[^0-9]/g, '');
        if (kind === 'budget') {
          const cleanVal = sanitizeBudgetInr(digitsOnly, MAX_BUDGET_INR);
          el.value = digitsOnly === '' ? '' : (cleanVal !== null ? String(cleanVal) : digitsOnly);
        } else if (kind === 'days_allow_zero') {
          const cleanVal = sanitizeShootDays(digitsOnly, MAX_SHOOT_DAYS);
          el.value = digitsOnly === '' ? '' : (cleanVal !== null ? String(cleanVal) : digitsOnly);
        } else {
          const cleanVal = sanitizePositiveInt(digitsOnly, MAX_SHOOT_DAYS);
          el.value = digitsOnly === '' ? '' : (cleanVal !== null ? String(cleanVal) : digitsOnly);
        }
        const live = readCurrentInputConstraints();
        writeProductionConstraints({
          ownerId: ownerIdProd,
          scriptId,
          revisionHash: revHashProd,
          ...live,
          source: 'production',
          emitEvent: true,
        });
        recalculateProductionLive();
        syncAnalyzeAgainVisibility();
      };
    };
    sanitizeField(daysInput, 'days_allow_zero', () => { daysDirty = true; });
    sanitizeField(budgetInput, 'budget', () => { budgetDirty = true; });
    sanitizeField(reqDaysInput, 'days_pos', () => { reqDaysDirty = true; });
    sanitizeField(estCostInput, 'budget', () => { estCostDirty = true; });
    syncAnalyzeAgainVisibility();

    // Subscribe to bidirectional updates originating from Calibration screen
    if (window.__scriptoraProdConstraintsUnsub) {
      try { window.__scriptoraProdConstraintsUnsub(); } catch (_) {}
    }
    window.__scriptoraProdConstraintsUnsub = subscribeProductionConstraints((detail) => {
      if (!isStillActiveProdMount()) return;
      if (detail.source === 'production') return;
      if (detail.scriptId !== scriptId || detail.revisionHash !== revHashProd || detail.ownerId !== ownerIdProd) return;
      const c = detail.constraints;
      if (!c) return;
      if (daysInput) daysInput.value = c.shootDays !== null && c.shootDays !== undefined ? String(c.shootDays) : '';
      if (budgetInput) budgetInput.value = c.budgetInr !== null && c.budgetInr !== undefined ? String(c.budgetInr) : '';
      if (reqDaysInput) reqDaysInput.value = c.estimatedRequiredDays !== null && c.estimatedRequiredDays !== undefined ? String(c.estimatedRequiredDays) : '';
      if (estCostInput) estCostInput.value = c.estimatedTotalCostInr !== null && c.estimatedTotalCostInr !== undefined ? String(c.estimatedTotalCostInr) : '';
      daysDirty = false;
      budgetDirty = false;
      reqDaysDirty = false;
      estCostDirty = false;
      recalculateProductionLive();
      syncAnalyzeAgainVisibility();
    });

    // Automatic non-blocking server hydration on Production mount (joins any active legacy migration first)
    if (!isLocalMode() && revHashProd && revHashProd !== 'default') {
      (async () => {
        try {
          await awaitActiveLegacyMigration(ownerIdProd);
          if (!isStillActiveProdMount()) return;
          const [constraintsRes, deletedRes] = await Promise.allSettled([
            api.fetchProductionConstraints(scriptId, revHashProd),
            api.fetchDeletedProductionEvidence(scriptId, revHashProd),
          ]);
          if (!isStillActiveProdMount()) return;

          if (constraintsRes.status === 'fulfilled' && constraintsRes.value?.configured && constraintsRes.value?.constraints) {
            const c = constraintsRes.value.constraints;
            const srvDays = sanitizeShootDays(c.shootDays, MAX_SHOOT_DAYS);
            const srvBudget = sanitizeBudgetInr(c.budgetInr, MAX_BUDGET_INR);
            const srvReqDays = sanitizePositiveInt(c.estimatedRequiredDays, MAX_SHOOT_DAYS);
            const srvEstCost = sanitizeBudgetInr(c.estimatedTotalCostInr, MAX_BUDGET_INR);
            writeProductionConstraints({
              ownerId: ownerIdProd,
              scriptId,
              revisionHash: revHashProd,
              shootDays: srvDays,
              budgetInr: srvBudget,
              estimatedRequiredDays: srvReqDays,
              estimatedTotalCostInr: srvEstCost,
              updatedAt: c.updatedAt || undefined,
              status: c.status || 'SAVED',
              source: 'hydration',
              emitEvent: false,
            });
            if (!daysDirty && daysInput) daysInput.value = srvDays !== null ? String(srvDays) : '';
            if (!budgetDirty && budgetInput) budgetInput.value = srvBudget !== null ? String(srvBudget) : '';
            if (!reqDaysDirty && reqDaysInput) reqDaysInput.value = srvReqDays !== null ? String(srvReqDays) : '';
            if (!estCostDirty && estCostInput) estCostInput.value = srvEstCost !== null ? String(srvEstCost) : '';
            lastApplied = {
              shootDays: srvDays,
              budgetInr: srvBudget,
              estimatedRequiredDays: srvReqDays,
              estimatedTotalCostInr: srvEstCost,
            };
            recalculateProductionLive();
            syncAnalyzeAgainVisibility();
          }

          if (deletedRes.status === 'fulfilled' && Array.isArray(deletedRes.value?.deletedIds)) {
            const serverDeletedIds = [...new Set(deletedRes.value.deletedIds.map(x => String(x || '').trim()).filter(Boolean))];
            try {
              if (typeof localStorage !== 'undefined') {
                localStorage.setItem(delKey, JSON.stringify(serverDeletedIds));
              }
            } catch (_) {}
            const refreshedAnalysis = recalculateProductionLive();
            const refreshedFindings = buildVectorFindings('production', refreshedAnalysis, extractionNow, currentSceneData, currentCharData, screenplay);
            renderFindingsList(refreshedFindings);
          }
        } catch (_) {
          // Preserve existing local fallback values and findings without crashing
        }
      })();
    }

    if (analyzeAgainBtn) {
      analyzeAgainBtn.onclick = async () => {
        const cur = readCurrentInputConstraints();
        analyzeAgainBtn.disabled = true;
        try {
          if (!isLocalMode()) {
            const remoteRes = await api.saveProductionConstraintsRemote(scriptId, {
              revisionHash: revHashProd,
              shootDays: cur.shootDays,
              budgetInr: cur.budgetInr,
              estimatedRequiredDays: cur.estimatedRequiredDays,
              estimatedTotalCostInr: cur.estimatedTotalCostInr,
              markApplied: true,
            });
            if (!remoteRes || !remoteRes.configured) {
              throw new Error(remoteRes?.error || 'Could not persist Production constraints to server.');
            }
          }
          writeProductionConstraints({
            ownerId: ownerIdProd,
            scriptId,
            revisionHash: revHashProd,
            ...cur,
            status: 'APPLIED',
            source: 'production',
            emitEvent: true,
          });
          lastApplied = { ...cur };
          const updatedAnalysis = recalculateProductionLive();
          const updatedFindings = buildVectorFindings('production', updatedAnalysis, extractionNow, currentSceneData, currentCharData, screenplay);
          renderFindingsList(updatedFindings);
          syncAnalyzeAgainVisibility();
          showToast('Production planning inputs saved.');
        } catch (err) {
          showToast(err?.message || 'Could not save Production constraints.', 'error');
        } finally {
          analyzeAgainBtn.disabled = false;
        }
      };
    }

    performEvidenceDelete = async (targetIds, triggerBtn = null) => {
      const uniqueIds = [...new Set((targetIds || []).map(x => String(x || '').trim()).filter(Boolean))];
      if (uniqueIds.length === 0) return;
      const ok = typeof window !== 'undefined' && typeof window.confirm === 'function'
        ? window.confirm(`Delete ${uniqueIds.length} selected extracted element(s)? Your screenplay text will not be modified.`)
        : true;
      if (!ok) return;
      if (triggerBtn) triggerBtn.disabled = true;
      try {
        if (!isLocalMode()) {
          const elementsById = {};
          for (const it of (extractionNow?.items || [])) {
            if (uniqueIds.includes(it.id)) {
              elementsById[it.id] = { name: it.name, category: it.category, sceneNumber: it.sceneNumber, sourceSnippet: it.sourceSnippet };
            }
          }
          const delRes = await api.deleteProductionEvidenceRemote(scriptId, uniqueIds, {
            revisionHash: revHashProd,
            elementsById,
          });
          if (!delRes || typeof delRes.deletedCount !== 'number') {
            throw new Error('Could not persist deletion on server.');
          }
        }
        let deleted = new Set();
        try {
          if (typeof localStorage !== 'undefined') {
            const raw = localStorage.getItem(delKey);
            if (raw) deleted = new Set(JSON.parse(raw));
          }
        } catch (_) {}
        for (const id of uniqueIds) deleted.add(id);
        try {
          if (typeof localStorage !== 'undefined') {
            localStorage.setItem(delKey, JSON.stringify([...deleted]));
          }
        } catch (_) {}
        const updatedAnalysis = recalculateProductionLive();
        const updatedFindings = buildVectorFindings('production', updatedAnalysis, extractionNow, currentSceneData, currentCharData, screenplay);
        renderFindingsList(updatedFindings);
        if (prodRecycleBinCtrl) prodRecycleBinCtrl.refreshBadge();
        showToast(`Deleted ${uniqueIds.length} extracted element(s) to Recycle Bin.`);
      } catch (err) {
        showToast(err?.message || 'Could not delete selected element(s).', 'error');
      } finally {
        if (triggerBtn) triggerBtn.disabled = false;
      }
    };

    if (deleteBtn) {
      deleteBtn.onclick = async () => {
        const selectedIds = [...document.querySelectorAll('.finding-import-cb')]
          .filter(cb => cb.checked)
          .map(cb => cb.getAttribute('data-evidence-id') || '')
          .filter(Boolean);
        await performEvidenceDelete(selectedIds, deleteBtn);
      };
    }

    bindSingleDeleteButtons();

    const resRbCtrl = mountProductionRecycleBin({
      buttonId: 'btn-prod-resources-recycle-bin',
      badgeId: 'prod-resources-recycle-bin-badge',
      scriptId,
      moduleType: 'resources',
      scope: 'script',
      title: 'Resources Recycle Bin',
      emptyLabel: 'No deleted resources in this recycle bin.',
      onRestored: async () => {
        if (!isStillActiveProdMount()) return;
        const fresh = await api.getProductionResources(scriptId).catch(() => liveResources);
        liveResources = Array.isArray(fresh) ? fresh : [];
        renderResourceCostList();
        recalculateProductionLive();
      }
    });

    const resSummaryEl = document.getElementById('prod-res-cost-summary');
    const resListEl = document.getElementById('prod-res-cost-list');
    const resFormEl = document.getElementById('prod-res-cost-form');
    const resAddBtn = document.getElementById('btn-prod-res-add');
    const resCancelBtn = document.getElementById('btn-prod-res-cancel');
    const resSaveBtn = document.getElementById('btn-prod-res-save');
    const resEditIdEl = document.getElementById('prod-res-edit-id');
    const resNameEl = document.getElementById('prod-res-name');
    const resCatEl = document.getElementById('prod-res-category');
    const resIncludedEl = document.getElementById('prod-res-included');
    const resBasisEl = document.getElementById('prod-res-basis');
    const resAmtEl = document.getElementById('prod-res-amount');
    const resQtyWrap = document.getElementById('prod-res-qty-wrap');
    const resQtyEl = document.getElementById('prod-res-qty');
    const resDaysWrap = document.getElementById('prod-res-days-wrap');
    const resDaysEl = document.getElementById('prod-res-days');
    const resPreviewEl = document.getElementById('prod-res-line-preview');
    let resOpSeq = 0;

    const syncResBasisFields = () => {
      const basis = resBasisEl?.value || 'fixed';
      if (resQtyWrap) resQtyWrap.classList.toggle('hidden', basis === 'fixed');
      if (resQtyWrap) resQtyWrap.classList.toggle('flex', basis !== 'fixed');
      if (resDaysWrap) resDaysWrap.classList.toggle('hidden', basis !== 'per_day');
      if (resDaysWrap) resDaysWrap.classList.toggle('flex', basis === 'per_day');
      const rawAmt = String(resAmtEl?.value || '').trim();
      const total = rawAmt !== ''
        ? computeLineItemTotal({
            amountInr: rawAmt,
            basis,
            quantity: basis === 'fixed' ? 1 : (resQtyEl?.value || ''),
            days: basis === 'per_day' ? (resDaysEl?.value || '') : null,
          })
        : null;
      if (resPreviewEl) resPreviewEl.textContent = total !== null ? `Total: ₹${total.toLocaleString('en-IN')}` : 'Total: —';
    };

    const resetResForm = () => {
      if (resEditIdEl) resEditIdEl.value = '';
      if (resNameEl) resNameEl.value = '';
      if (resCatEl) resCatEl.value = 'Crew';
      if (resIncludedEl) resIncludedEl.checked = true;
      if (resBasisEl) resBasisEl.value = 'fixed';
      if (resAmtEl) resAmtEl.value = '';
      if (resQtyEl) resQtyEl.value = '1';
      if (resDaysEl) resDaysEl.value = '1';
      syncResBasisFields();
    };

    const renderResourceCostList = () => {
      const summary = aggregateProductionResourceCosts(liveResources, scriptId);
      if (resSummaryEl) {
        if (summary.calculationSource === 'line_items' && summary.estimatedTotalCostInr !== null) {
          resSummaryEl.textContent = `₹${summary.estimatedTotalCostInr.toLocaleString('en-IN')} (${summary.includedLineItemCount} item${summary.includedLineItemCount === 1 ? '' : 's'})`;
          resSummaryEl.className = 'text-[10px] font-semibold px-2 py-0.5 rounded-full bg-blue-50 border border-blue-200 text-blue-700';
        } else {
          resSummaryEl.textContent = 'No priced items';
          resSummaryEl.className = 'text-[10px] font-semibold px-2 py-0.5 rounded-full bg-white border border-slate-200 text-slate-600';
        }
      }
      if (!resListEl) return;
      if (!Array.isArray(liveResources) || liveResources.length === 0) {
        resListEl.innerHTML = `<p class="text-[11px] text-slate-500">No resource costs added yet. Manual Est. Total Cost (₹) is used if entered.</p>`;
        return;
      }
      resListEl.innerHTML = liveResources.map(r => {
        const c = r.costing;
        const total = c ? computeLineItemTotal(c) : null;
        const isInc = Boolean(c?.includedInBudget);
        const basisText = !c
          ? 'Unpriced'
          : (c.basis === 'fixed'
              ? `Fixed · ₹${Number(c.amountInr ?? 0).toLocaleString('en-IN')}`
              : (c.basis === 'per_unit'
                  ? `₹${Number(c.amountInr ?? 0).toLocaleString('en-IN')} × ${c.quantity || 1}`
                  : `₹${Number(c.amountInr ?? 0).toLocaleString('en-IN')} × ${c.quantity || 1} × ${c.days || 1}d`));
        return `
          <div class="bg-white rounded-xl p-2.5 border border-slate-200/80 flex items-center justify-between gap-2">
            <div class="flex items-center gap-2 min-w-0 flex-1">
              <input type="checkbox" class="prod-res-toggle rounded border-slate-300 text-blue-600 shrink-0 cursor-pointer" data-res-id="${escapeHtml(r.id)}" ${isInc ? 'checked' : ''} ${total === null ? 'disabled' : ''} title="Include in budget" />
              <div class="min-w-0 flex-1">
                <p class="font-semibold text-slate-900 text-xs truncate">${escapeHtml(r.name || 'Resource')}</p>
                <p class="text-[10px] text-slate-500 truncate">${escapeHtml(r.category || 'Resource')} · ${escapeHtml(basisText)}</p>
              </div>
            </div>
            <div class="flex items-center gap-1.5 shrink-0">
              <span class="text-[11px] font-bold ${isInc && total !== null ? 'text-blue-700' : 'text-slate-400'}">${total !== null ? `₹${total.toLocaleString('en-IN')}` : '—'}</span>
              <button type="button" class="prod-res-edit text-[10px] font-semibold text-slate-600 hover:text-blue-700 px-1.5 py-0.5 rounded border border-slate-200 cursor-pointer" data-res-id="${escapeHtml(r.id)}">Edit</button>
              <button type="button" class="prod-res-del text-[10px] font-semibold text-rose-600 hover:bg-rose-50 px-1.5 py-0.5 rounded border border-rose-200 cursor-pointer" data-res-id="${escapeHtml(r.id)}">Delete</button>
            </div>
          </div>`;
      }).join('');

      resListEl.querySelectorAll('.prod-res-toggle').forEach(cb => {
        cb.onchange = async () => {
          const rid = cb.getAttribute('data-res-id');
          const target = liveResources.find(x => x.id === rid);
          if (!target || !target.costing) return;
          const nextCosting = { ...target.costing, includedInBudget: Boolean(cb.checked) };
          const seq = ++resOpSeq;
          target.costing = nextCosting;
          renderResourceCostList();
          recalculateProductionLive();
          try {
            const saved = await api.updateProductionResource(scriptId, rid, { costing: nextCosting });
            if (seq !== resOpSeq || !isStillActiveProdMount()) return;
            const idx = liveResources.findIndex(x => x.id === rid);
            if (idx !== -1 && saved?.id) liveResources[idx] = saved;
            renderResourceCostList();
            recalculateProductionLive();
          } catch (err) {
            showToast(err?.message || 'Could not update resource inclusion.', 'error');
          }
        };
      });

      resListEl.querySelectorAll('.prod-res-edit').forEach(btn => {
        btn.onclick = () => {
          const rid = btn.getAttribute('data-res-id');
          const r = liveResources.find(x => x.id === rid);
          if (!r || !resFormEl) return;
          if (resEditIdEl) resEditIdEl.value = r.id;
          if (resNameEl) resNameEl.value = r.name || '';
          if (resCatEl) resCatEl.value = r.category || 'Crew';
          if (resIncludedEl) resIncludedEl.checked = r.costing ? Boolean(r.costing.includedInBudget) : true;
          if (resBasisEl) resBasisEl.value = r.costing?.basis || 'fixed';
          if (resAmtEl) resAmtEl.value = r.costing?.amountInr !== null && r.costing?.amountInr !== undefined ? String(r.costing.amountInr) : '';
          if (resQtyEl) resQtyEl.value = String(r.costing?.quantity || 1);
          if (resDaysEl) resDaysEl.value = String(r.costing?.days || 1);
          syncResBasisFields();
          resFormEl.classList.remove('hidden');
        };
      });

      resListEl.querySelectorAll('.prod-res-del').forEach(btn => {
        btn.onclick = async () => {
          const rid = btn.getAttribute('data-res-id');
          if (!rid) return;
          const ok = typeof window !== 'undefined' && typeof window.confirm === 'function'
            ? window.confirm('Move this resource to the Resources Recycle Bin?')
            : true;
          if (!ok) return;
          btn.disabled = true;
          try {
            await api.deleteProductionResource(scriptId, rid);
            liveResources = liveResources.filter(x => x.id !== rid);
            renderResourceCostList();
            recalculateProductionLive();
            resRbCtrl.refreshBadge();
            showToast('Resource moved to Recycle Bin.');
          } catch (err) {
            showToast(err?.message || 'Could not delete resource.', 'error');
            btn.disabled = false;
          }
        };
      });
    };

    if (resAddBtn && resFormEl) {
      resAddBtn.onclick = () => {
        resetResForm();
        resFormEl.classList.remove('hidden');
      };
    }
    if (resCancelBtn && resFormEl) {
      resCancelBtn.onclick = () => {
        resetResForm();
        resFormEl.classList.add('hidden');
      };
    }
    [resBasisEl, resAmtEl, resQtyEl, resDaysEl].forEach(el => {
      if (!el) return;
      el.oninput = syncResBasisFields;
      el.onchange = syncResBasisFields;
    });
    if (resSaveBtn && resFormEl) {
      resSaveBtn.onclick = async () => {
        const name = String(resNameEl?.value || '').trim();
        if (!name) {
          showToast('Enter a resource name.', 'warning');
          return;
        }
        const basis = resBasisEl?.value || 'fixed';
        const rawAmt = String(resAmtEl?.value || '').trim();
        const costingInput = rawAmt === '' && !resIncludedEl?.checked
          ? null
          : {
              includedInBudget: Boolean(resIncludedEl?.checked),
              amountInr: rawAmt,
              basis,
              quantity: basis === 'fixed' ? 1 : (resQtyEl?.value || ''),
              days: basis === 'per_day' ? (resDaysEl?.value || '') : null,
            };
        const check = normalizeResourceCosting(costingInput, { strict: false });
        if (!check.valid) {
          showToast(check.error || 'Enter valid costing values.', 'warning');
          return;
        }
        const payload = {
          name,
          category: resCatEl?.value || 'Crew',
          costing: check.costing,
        };
        const editId = String(resEditIdEl?.value || '').trim();
        const seq = ++resOpSeq;
        resSaveBtn.disabled = true;
        try {
          let saved;
          if (editId) {
            saved = await api.updateProductionResource(scriptId, editId, payload);
            if (seq !== resOpSeq || !isStillActiveProdMount()) return;
            const idx = liveResources.findIndex(x => x.id === editId);
            if (idx !== -1) liveResources[idx] = saved;
            else if (saved?.id) liveResources.push(saved);
          } else {
            saved = await api.createProductionResource(scriptId, payload);
            if (seq !== resOpSeq || !isStillActiveProdMount()) return;
            liveResources = [...liveResources.filter(x => x.id !== saved?.id), saved];
          }
          resetResForm();
          resFormEl.classList.add('hidden');
          renderResourceCostList();
          recalculateProductionLive();
          showToast(editId ? 'Resource cost updated.' : 'Resource cost added.');
        } catch (err) {
          showToast(err?.message || 'Could not save resource cost.', 'error');
        } finally {
          resSaveBtn.disabled = false;
        }
      };
    }

    renderResourceCostList();
    if (!isLocalMode()) {
      resRbCtrl.refreshBadge();
      api.getProductionResources(scriptId).then(remoteList => {
        if (!isStillActiveProdMount() || !Array.isArray(remoteList)) return;
        liveResources = remoteList;
        renderResourceCostList();
        recalculateProductionLive();
      }).catch(() => {});
    }

    prodRecycleBinCtrl = mountProductionRecycleBin({
      buttonId: 'btn-prod-evidence-recycle-bin',
      badgeId: 'prod-evidence-recycle-bin-badge',
      scriptId,
      moduleType: 'extracted_evidence',
      scope: 'script',
      title: 'Evidence Recycle Bin',
      emptyLabel: 'No deleted extracted elements in this recycle bin.',
      onRestored: async () => {
        try {
          if (!isLocalMode() && revHashProd && revHashProd !== 'default') {
            const deletedRes = await api.fetchDeletedProductionEvidence(scriptId, revHashProd);
            if (Array.isArray(deletedRes?.deletedIds)) {
              const serverDeletedIds = [...new Set(deletedRes.deletedIds.map(x => String(x || '').trim()).filter(Boolean))];
              if (typeof localStorage !== 'undefined') {
                localStorage.setItem(delKey, JSON.stringify(serverDeletedIds));
              }
            }
          }
        } catch (_) {}
        if (!isStillActiveProdMount()) return;
        const refreshedAnalysis = recalculateProductionLive();
        const refreshedFindings = buildVectorFindings('production', refreshedAnalysis, extractionNow, currentSceneData, currentCharData, screenplay);
        renderFindingsList(refreshedFindings);
      }
    });
    if (!isLocalMode()) {
      prodRecycleBinCtrl.refreshBadge();
    }
  }

  const charSelector = document.getElementById('analysis-char-selector');
  if (charSelector) {
    charSelector.onchange = (e) => {
      const charData = getCharacterDetails(e.target.value, screenplay, analysis);
      const setEl = (id, val) => { const el = document.getElementById(id); if (el) el.textContent = val; };
      setEl('char-scenes-count', charData.scenesCount);
      setEl('char-share-text', charData.shareText);
      setEl('char-span-text', charData.spanText);
      setEl('char-avg-words', charData.avgWordsPerBlock);
      setEl('char-q-summary', charData.qSummary);
      setEl('char-synthesis-desc', charData.synthesis);
      const qChart = document.getElementById('char-q-chart');
      if (qChart) qChart.innerHTML = renderQuarterBarsHtml(charData.quartileBars);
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

  const moduleConvKey = api.getUserStorageKey(`ai_conv_${scriptId || 'global'}_${type || 'general'}`);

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
    return text;
  }

  async function ask(q) {
    if (!q || !answerBox) return;
    answerBox.classList.remove('hidden');
    answerBox.classList.add('whitespace-pre-wrap');
    answerBox.textContent = 'Analyzing your screenplay...';
    let ans = '';
    if (isLocalMode()) {
      const localAns = await api.queryIntelligence(q, scriptId);
      ans = `Local-only Answer (deterministic — external AI requires cloud & consent):\n\n${localAns}`;
    } else {
      try {
        if (scriptId) {
          const consent = await ensureUnifiedAiConsent({
            scriptId,
            scriptTitle: script?.title || 'this screenplay',
            isE2ee: Boolean(script?.isE2ee || script?.encrypted),
            token: getAuthTokenSafe(),
          });
          if (!consent.granted) {
            answerBox.textContent = consent.cancelled
              ? 'AI authorization cancelled. No screenplay content was sent to an external provider.'
              : 'Could not verify AI authorization. No screenplay content was sent.';
            return;
          }
        }
        const activeConvId = localStorage.getItem(moduleConvKey) || null;
        const categoryMap = {
          character: 'character_arc',
          characters: 'character_arc',
          'character-arc': 'character_arc',
          arc: 'character_arc',
          'story-structure': 'structure',
          scene: 'structure',
        };
        const normCat = categoryMap[type] || type || 'general';
        const orch = await sendAiChatMessage({
          message: q,
          scriptId,
          conversationId: activeConvId,
          category: normCat,
        });
        if (orch?.conversation_id) localStorage.setItem(moduleConvKey, orch.conversation_id);
        ans = formatOrchestratorAnswer(orch);
      } catch (qErr) {
        const fallback = await api.queryIntelligence(q, scriptId);
        const note = qErr?.status === 401
          ? 'Authentication required — please sign in again.'
          : 'External AI unavailable.';
        ans = fallback
          ? `Deterministic Fact (${note} Showing local measured reply instead of LLM interpretation):\n\n${fallback}`
          : `AI Unavailable: ${note}`;
      }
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

  // AI Module automatic loading (Emotion, Theme, Cinema) with content-hash caching & unified consent
  const insightOut = document.getElementById('module-insight-output');
  const scoreValEl = document.getElementById('analysis-main-score-value');
  const scoreLabelEl = document.getElementById('analysis-main-score-label');
  const isAiModule = ['emotion', 'theme', 'cinema'].includes(type);

  const paintModuleScore = (val) => {
    // Atomic publication gate: never paint an individual AI score before the full snapshot is ready!
    const ownerIdSnap = getActiveOwnerScope(store);
    const revHashSnap = analysis?.contentSha256 || 'default';
    const snapNow = assembleAtomicScoreSnapshot({ ownerId: ownerIdSnap, scriptId, clientRevisionHash: revHashSnap, analysis });
    if (!snapNow.ready) return;
    const rounded = snapNow.scores?.[type] ?? (Number.isFinite(Number(val)) ? Math.min(96, Math.max(0, Math.round(Number(val)))) : null);
    if (rounded === null) return;
    if (scoreValEl) {
      scoreValEl.textContent = String(rounded);
      scoreValEl.classList.remove('text-slate-400');
      scoreValEl.classList.add('text-blue-600');
    }
    if (scoreLabelEl) scoreLabelEl.textContent = '/ 100';
  };

  const formatModuleInsightText = (res) => String(res?.answer || '').trim();

  if (isAiModule && insightOut && scriptId) {
    const ownerId = getActiveOwnerScope(store);
    const clientRevHash = analysis?.contentSha256 || 'default';
    const expectedScriptId = scriptId;
    const expectedType = type;
    const inFlightKey = `${ownerId}:${expectedScriptId}:${expectedType}:${clientRevHash}`;

    const isStillActiveView = () => {
      const panel = document.getElementById('ai-module-panel');
      if (!panel || panel.getAttribute('data-module-key') !== expectedType) return false;
      if (store.state.selectedScriptId && store.state.selectedScriptId !== expectedScriptId) return false;
      return true;
    };

    // Always read persistent revision-keyed cache and strictly validate completion before trusting
    const rawCached = readCachedAiInsight({ ownerId, scriptId: expectedScriptId, moduleKey: expectedType, clientRevisionHash: clientRevHash });
    const cached = rawCached && isModuleComplete(expectedType, rawCached) ? rawCached : null;
    const liveAutoStatus = getAutoAiModuleStatus({ ownerId, scriptId: expectedScriptId, clientRevisionHash: clientRevHash, moduleKey: expectedType });

    if (cached) {
      insightOut.textContent = formatModuleInsightText(cached);
      if (cached.score != null) paintModuleScore(cached.score);
      renderFindingsList(buildAiModuleFindings(expectedType, cached, 'ready'));
    } else if (liveAutoStatus.status === 'loading') {
      insightOut.textContent = 'Analyzing screenplay scenes...';
      if (scoreLabelEl && scoreValEl?.textContent === '—') scoreLabelEl.textContent = 'Analyzing...';
      renderFindingsList(buildAiModuleFindings(expectedType, null, 'loading'));
      const onModuleDone = (ev) => {
        const detail = ev?.detail;
        if (!detail || detail.scriptId !== expectedScriptId || detail.moduleKey !== expectedType) return;
        if (!isStillActiveView()) return;
        const liveOut = document.getElementById('module-insight-output');
        if (detail.status === 'ready' && detail.result) {
          if (liveOut) liveOut.textContent = formatModuleInsightText(detail.result);
          if (detail.result.score != null) paintModuleScore(detail.result.score);
          renderFindingsList(buildAiModuleFindings(expectedType, detail.result, 'ready'));
        } else if (detail.status === 'error' || detail.status === 'consent_required') {
          if (liveOut) liveOut.textContent = detail.error || 'AI analysis is currently unavailable.';
          if (scoreLabelEl && scoreValEl?.textContent === '—') scoreLabelEl.textContent = 'Unavailable';
          renderFindingsList(buildAiModuleFindings(expectedType, detail.result, detail.status));
        }
      };
      window.addEventListener('scriptora:ai-module-status', onModuleDone);
      window.scriptoraRouter?.registerCleanup?.(() => window.removeEventListener('scriptora:ai-module-status', onModuleDone));
    } else if (isLocalMode()) {
      insightOut.textContent = 'External AI analysis requires a cloud-connected screenplay. Your Local Workspace screenplay stays on this device and was not uploaded.';
      if (scoreLabelEl && scoreValEl?.textContent === '—') scoreLabelEl.textContent = 'Local only';
      renderFindingsList(buildAiModuleFindings(expectedType, null, 'local_mode'));
    } else {
      renderFindingsList(buildAiModuleFindings(expectedType, null, 'loading'));
      window.__scriptoraModuleInsightInFlight = window.__scriptoraModuleInsightInFlight || new Set();
      if (!window.__scriptoraModuleInsightInFlight.has(inFlightKey)) {
        window.__scriptoraModuleInsightInFlight.add(inFlightKey);
        insightOut.textContent = 'Analyzing screenplay scenes...';
        if (scoreLabelEl && scoreValEl?.textContent === '—') scoreLabelEl.textContent = 'Analyzing...';

        (async () => {
          try {
            const token = getAuthTokenSafe();
            const isE2eeScript = Boolean(script?.isE2ee || script?.encrypted);
            const consent = await ensureUnifiedAiConsent({
              scriptId: expectedScriptId,
              scriptTitle: script?.title || 'Screenplay',
              isE2ee: isE2eeScript,
              token,
            });
            if (!isStillActiveView()) return;
            if (!consent.granted) {
              insightOut.textContent = consent.cancelled
                ? 'AI analysis requires authorization. No screenplay content was sent to an external provider.'
                : 'Could not save AI authorization. No screenplay content was sent.';
              if (scoreLabelEl && scoreValEl?.textContent === '—') scoreLabelEl.textContent = 'Not evaluated';
              renderFindingsList(buildAiModuleFindings(expectedType, null, 'consent_required'));
              return;
            }

            // Route exclusively through the central pipeline coordinator (no direct bypass call!)
            await startAutoAiModuleAnalysis({
              store,
              scriptId: expectedScriptId,
              script,
              clientRevisionHash: clientRevHash,
              modules: [expectedType],
              token,
            });
            const liveOut = document.getElementById('module-insight-output');
            if (!liveOut || !isStillActiveView()) return;

            const updatedState = getAutoAiModuleStatus({ ownerId, scriptId: expectedScriptId, clientRevisionHash: clientRevHash, moduleKey: expectedType });
            const saved = updatedState?.result || null;
            if (updatedState?.status === 'ready' && saved && isModuleComplete(expectedType, saved)) {
              liveOut.textContent = formatModuleInsightText(saved);
              if (saved.score != null) paintModuleScore(Math.min(96, Math.round(saved.score)));
              else if (scoreLabelEl && scoreValEl?.textContent === '—') scoreLabelEl.textContent = 'Not evaluated';
              renderFindingsList(buildAiModuleFindings(expectedType, saved, 'ready'));
            } else {
              liveOut.textContent = saved?.text || 'AI analysis is currently unavailable. Please try again later.';
              if (scoreLabelEl && scoreValEl?.textContent === '—') scoreLabelEl.textContent = 'Unavailable';
              const failState = saved?.source === 'consent_required' ? 'consent_required' : 'unavailable';
              renderFindingsList(buildAiModuleFindings(expectedType, saved, failState));
            }
          } catch (err) {
            if (!isStillActiveView()) return;
            const liveOut = document.getElementById('module-insight-output');
            if (liveOut) liveOut.textContent = err?.message || 'Could not reach the AI analysis service right now.';
            if (scoreLabelEl && scoreValEl?.textContent === '—') scoreLabelEl.textContent = 'Unavailable';
            renderFindingsList(buildAiModuleFindings(expectedType, err, 'error'));
          } finally {
            window.__scriptoraModuleInsightInFlight.delete(inFlightKey);
          }
        })();
      }
    }
  }

  // Dialogue is strictly deterministic — no separate AI/LLM audit request is made here.

  // Full-screenplay Continuity Audit integration — reuses Enter Analysis cache first (0 redundant provider calls!)
  if (type === 'continuity' && scriptId && !isLocalMode() && (analysis?.summary?.wordCount || 0) > 0) {
    const ownerId = getActiveOwnerScope(store);
    const clientRevHash = analysis?.contentSha256 || 'default';
    const expectedScriptId = scriptId;
    const contInFlightKey = `${ownerId}:${expectedScriptId}:continuity_audit:${clientRevHash}`;
    const mergeContinuityFindings = (detFindings, aiAudit) => {
      const merged = [...(detFindings || [])];
      const aiList = Array.isArray(aiAudit?.findings) ? aiAudit.findings : [];
      if (aiList.length === 0 && aiAudit?.available) {
        const sceneCount = aiAudit?.processing_manifest?.processed_scene_ids?.length || analysis?.summary?.scenesCount || 0;
        merged.push({
          scene: 'Full Screenplay',
          tag: 'Audit Complete',
          tagClass: 'bg-emerald-50 text-emerald-700 border border-emerald-200',
          title: 'No qualifying continuity issues found',
          desc: `Reviewed all ${sceneCount} scene(s) across Character, Location, Time, and Story & Action continuity.`,
          targetScene: null,
          hideEditorButton: true,
        });
        return merged;
      }
      for (const f of aiList) {
        const evList = Array.isArray(f.evidence) ? f.evidence : [];
        const scNums = Array.isArray(f.scene_numbers) && f.scene_numbers.length > 0
          ? f.scene_numbers
          : [...new Set(evList.map(e => Number(e.scene_number)).filter(Boolean))];
        const firstScene = scNums[0] || 1;
        const quoteLines = evList.map(e => `Scene ${e.scene_number}: "${e.quote}"`).join('\n');
        merged.push({
          scene: scNums.length > 1 ? `SCENES ${scNums.join(' & ')}` : `SCENE ${String(firstScene).padStart(2, '0')}`,
          tag: `${String(f.category || 'story_action').replace('_', ' & ').toUpperCase()} · ${f.severity || 'WARNING'}`,
          tagClass: f.severity === 'ERROR'
            ? 'bg-rose-50 text-rose-700 border border-rose-200'
            : (f.severity === 'WARNING' ? 'bg-amber-50 text-amber-700 border border-amber-200' : 'bg-sky-50 text-sky-700 border border-sky-200'),
          title: f.explanation || 'Continuity contradiction detected',
          desc: [
            quoteLines,
            f.why_it_matters ? `Why it matters: ${f.why_it_matters}` : '',
            f.suggestion ? `Suggested fix: ${f.suggestion}` : '',
          ].filter(Boolean).join('\n'),
          targetScene: firstScene,
          productionImportable: false,
        });
      }
      return merged;
    };

    const rawCachedCont = readCachedAiInsight({ ownerId, scriptId: expectedScriptId, moduleKey: 'continuity', clientRevisionHash: clientRevHash })
      || readCachedAiInsight({ ownerId, scriptId: expectedScriptId, moduleKey: 'continuity_audit', clientRevisionHash: clientRevHash });
    const cachedCont = rawCachedCont && isModuleComplete('continuity', rawCachedCont) ? rawCachedCont : null;
    if (cachedCont) {
      const detOnly = buildVectorFindings('continuity', analysis, extractionNow, currentSceneData, currentCharData, screenplay);
      renderFindingsList(mergeContinuityFindings(detOnly, cachedCont));
    } else {
      window.__scriptoraModuleInsightInFlight = window.__scriptoraModuleInsightInFlight || new Set();
      if (!window.__scriptoraModuleInsightInFlight.has(contInFlightKey)) {
        window.__scriptoraModuleInsightInFlight.add(contInFlightKey);
        (async () => {
          try {
            const consent = await ensureUnifiedAiConsent({
              scriptId: expectedScriptId,
              scriptTitle: script?.title || 'Screenplay',
              isE2ee: Boolean(script?.isE2ee || script?.encrypted),
              token: getAuthTokenSafe(),
            });
            if (!consent.granted) return;
            // Route Continuity through the full central pipeline coordinator (no single-module bypass!)
            await startAutoAiModuleAnalysis({
              store,
              scriptId: expectedScriptId,
              script,
              clientRevisionHash: clientRevHash,
              modules: ALL_AI_AUDIT_MODULES,
              token: getAuthTokenSafe(),
            });
            if (store.state.selectedScriptId && store.state.selectedScriptId !== expectedScriptId) return;
            const updatedCont = getAutoAiModuleStatus({ ownerId, scriptId: expectedScriptId, clientRevisionHash: clientRevHash, moduleKey: 'continuity' });
            const res = updatedCont?.status === 'ready' && isModuleComplete('continuity', updatedCont?.result) ? updatedCont.result : null;
            if (res) {
              const aiList = Array.isArray(res.findings) ? res.findings : [];
              const totalBadge = document.getElementById('cont-total-flags-badge');
              if (totalBadge) totalBadge.textContent = `${aiList.length} Flag${aiList.length === 1 ? '' : 's'}`;
              ['character', 'location', 'time', 'story_action'].forEach(dimKey => {
                const dimBadge = document.querySelector(`[data-cont-dim-badge="${dimKey}"]`);
                if (!dimBadge) return;
                const cnt = aiList.filter(i => (i.category || 'story_action') === dimKey).length;
                dimBadge.textContent = cnt > 0 ? `${cnt} Flag${cnt === 1 ? '' : 's'}` : 'OK';
                dimBadge.className = `text-[11px] font-bold ${cnt > 0 ? 'text-amber-700' : 'text-emerald-700'}`;
              });
            }
            const detOnly = buildVectorFindings('continuity', analysis, extractionNow, currentSceneData, currentCharData, screenplay);
            renderFindingsList(mergeContinuityFindings(detOnly, res));
          } finally {
            window.__scriptoraModuleInsightInFlight.delete(contInFlightKey);
          }
        })();
      }
    }
  }

  // Bind checkboxes and authoritative bulk import handler (single assignment prevents duplicate listeners)
  bindImportCheckboxes();
  if (selectAllCb) {
    selectAllCb.onchange = () => {
      const checked = selectAllCb.checked;
      document.querySelectorAll('.finding-import-cb').forEach(cb => { cb.checked = checked; });
      syncImportSelectionState();
    };
  }
  if (importBtn) {
    importBtn.onclick = async () => {
      if (!scriptId) return;
      const evidenceIds = [...document.querySelectorAll('.finding-import-cb')]
        .filter(cb => cb.checked)
        .map(cb => {
          const idx = Number(cb.getAttribute('data-import-idx'));
          return cb.getAttribute('data-evidence-id') || currentFindings[idx]?.evidenceId || currentFindings[idx]?.importItem?.evidenceId || '';
        })
        .filter(Boolean);
      if (evidenceIds.length === 0) return;

      importBtn.disabled = true;
      importBtn.textContent = 'Adding...';
      try {
        const res = await api.importBreakdownEvidence(scriptId, evidenceIds);
        const added = Number(res?.addedCount || 0);
        const already = Number(res?.alreadyAddedCount || 0);
        const skippedDel = Number(res?.skippedSoftDeletedCount || 0);
        const rejected = Array.isArray(res?.rejectedIds) ? res.rejectedIds.length : 0;

        const parts = [`Added ${added}`];
        if (already > 0) parts.push(`${already} already present`);
        if (skippedDel > 0) parts.push(`${skippedDel} skipped (in Recycle Bin)`);
        if (rejected > 0) parts.push(`${rejected} rejected`);
        showToast(parts.join(' · '));

        const addedSet = new Set((res?.addedItems || []).map(i => String(i.evidenceId || i.id || '')));
        const alreadySet = new Set((res?.alreadyAddedIds || []).map(String));
        currentFindings = currentFindings.map(f => {
          const fid = String(f.evidenceId || f.importItem?.evidenceId || '');
          if (addedSet.has(fid)) return { ...f, tag: `${f.importItem?.category || 'Item'} · Added (Needs Review)` };
          if (alreadySet.has(fid)) return { ...f, tag: `${f.importItem?.category || 'Item'} · Already in Breakdown` };
          return f;
        });
        renderFindingsList(currentFindings);
      } catch (_) {
        showToast('Could not import items right now. Please try again.', 'error');
      } finally {
        syncImportSelectionState();
      }
    };
  }
}
