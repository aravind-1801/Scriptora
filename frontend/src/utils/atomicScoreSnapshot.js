/**
 * SCRIPTORA — Authoritative Atomic Score Snapshot Assembler.
 *
 * Guarantees ALL applicable scores and the Overall Score are published TOGETHER
 * in one atomic update — never one by one while the AI pipeline is still running.
 *
 * Supports:
 * - 9/9 mode: When Production inputs are untouched, Overall Score is computed
 *   from the other 9 validated metrics (never blocking the dashboard indefinitely).
 * - 10/10 mode: When BOTH valid Production inputs (Shoot Days & Budget ₹) are
 *   provided, Production is included as the 10th metric.
 */
import { getAutoAiModuleStatus, isModuleComplete, getPipelineProgress } from './autoAiAnalysisRunner.js';
import { readProductionConstraints } from './productionConstraints.js';

const AI_REQUIRED_MODULES = Object.freeze(['emotion', 'theme', 'continuity', 'cinema']);
const MAX_QUALITY_SCORE = 96;

function clampQualityScore(val) {
  if (typeof val !== 'number' || !Number.isFinite(val)) return null;
  if (val < 0) return 0;
  return Math.min(MAX_QUALITY_SCORE, Math.round(val));
}

export function buildConstraintsKey(constraints) {
  const d = constraints?.shootDays;
  const b = constraints?.budgetInr;
  return `${d !== null && d !== undefined ? d : 'none'}:${b !== null && b !== undefined ? b : 'none'}`;
}

export function assembleAtomicScoreSnapshot({
  ownerId = 'local',
  scriptId,
  clientRevisionHash,
  analysis,
  constraints = null,
}) {
  if (!scriptId || !clientRevisionHash || clientRevisionHash === 'default' || !analysis) {
    return { ready: false, reason: 'missing_analysis_context', scores: null, overall: null, applicableCount: 0, totalMetrics: 10 };
  }

  // If the central sequential pipeline is actively running for this script/revision, hold publication!
  const prog = getPipelineProgress();
  if (prog && prog.running && prog.scriptId === scriptId && prog.clientRevisionHash === clientRevisionHash) {
    return { ready: false, reason: 'pipeline_running', scores: null, overall: null, applicableCount: 0, totalMetrics: 10 };
  }

  const aiResults = {};
  for (const mod of AI_REQUIRED_MODULES) {
    const st = getAutoAiModuleStatus({ ownerId, scriptId, clientRevisionHash, moduleKey: mod });
    if (st?.status !== 'ready' || !st.result || !isModuleComplete(mod, st.result)) {
      return { ready: false, reason: `incomplete_${mod}`, scores: null, overall: null, applicableCount: 0, totalMetrics: 10 };
    }
    const sc = clampQualityScore(st.result.score);
    if (sc === null) {
      return { ready: false, reason: `invalid_score_${mod}`, scores: null, overall: null, applicableCount: 0, totalMetrics: 10 };
    }
    aiResults[mod] = sc;
  }

  const detScores = analysis.scores || {};
  const resolvedConstraints = constraints || readProductionConstraints({ ownerId, scriptId, revisionHash: clientRevisionHash });
  const hasBothProdInputs = (
    resolvedConstraints?.shootDays !== null && resolvedConstraints?.shootDays !== undefined &&
    resolvedConstraints?.budgetInr !== null && resolvedConstraints?.budgetInr !== undefined
  );

  const scores = {
    pacing: clampQualityScore(detScores.pacing),
    dialogue: clampQualityScore(detScores.dialogue),
    formatting: clampQualityScore(detScores.formatting),
    continuity: aiResults.continuity,
    production: hasBothProdInputs ? clampQualityScore(detScores.production) : null,
    characterArc: clampQualityScore(detScores.characterArc),
    storyStructure: clampQualityScore(detScores.storyStructure),
    emotion: aiResults.emotion,
    theme: aiResults.theme,
    cinema: aiResults.cinema,
  };

  // Core 9 metrics (always required when Production is unconfigured)
  const coreNine = [
    scores.pacing, scores.dialogue, scores.formatting, scores.continuity,
    scores.characterArc, scores.storyStructure,
    scores.emotion, scores.theme, scores.cinema,
  ];
  const coreComplete = coreNine.every(v => typeof v === 'number' && Number.isFinite(v));
  if (!coreComplete) {
    return { ready: false, reason: 'incomplete_deterministic_metrics', scores: null, overall: null, applicableCount: 0, totalMetrics: 10 };
  }

  const useTen = hasBothProdInputs && typeof scores.production === 'number' && Number.isFinite(scores.production);
  const included = useTen ? [...coreNine, scores.production] : coreNine;
  const overall = clampQualityScore(included.reduce((a, b) => a + b, 0) / included.length);

  return {
    ready: true,
    ownerId: String(ownerId || 'local'),
    scriptId: String(scriptId),
    clientRevisionHash: String(clientRevisionHash),
    constraintsKey: buildConstraintsKey(resolvedConstraints),
    scores,
    overall,
    applicableCount: included.length,
    totalMetrics: useTen ? 10 : 9,
    publishedAt: Date.now(),
  };
}

export function emitAtomicSnapshot(snapshot) {
  try {
    if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function' && typeof CustomEvent !== 'undefined') {
      window.dispatchEvent(new CustomEvent('scriptora:atomic-snapshot', { detail: snapshot }));
    }
  } catch (_) {}
}
