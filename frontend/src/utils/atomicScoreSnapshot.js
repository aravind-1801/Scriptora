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
const publishedSnapshots = new Map(); // `${ownerId}:${scriptId}:${clientRevisionHash}:${constraintsKey}` -> snapshot

function snapshotScopeKey(ownerId, scriptId, clientRevisionHash, constraintsKey) {
  return `${String(ownerId || 'local')}:${String(scriptId || '')}:${String(clientRevisionHash || '')}:${String(constraintsKey || 'none:none')}`;
}

export function getPublishedSnapshot({ ownerId = 'local', scriptId, clientRevisionHash, constraintsKey = null }) {
  if (!scriptId || !clientRevisionHash) return null;
  if (constraintsKey) {
    return publishedSnapshots.get(snapshotScopeKey(ownerId, scriptId, clientRevisionHash, constraintsKey)) || null;
  }
  const prefix = `${String(ownerId || 'local')}:${String(scriptId)}:${String(clientRevisionHash)}:`;
  let latest = null;
  for (const [k, snap] of publishedSnapshots.entries()) {
    if (k.startsWith(prefix) && (!latest || (snap.publishedAt || 0) >= (latest.publishedAt || 0))) {
      latest = snap;
    }
  }
  return latest;
}

export function publishAtomicSnapshot(snapshot) {
  if (!snapshot || snapshot.ready !== true || !snapshot.scriptId || !snapshot.clientRevisionHash) return null;
  const frozen = Object.freeze({
    ...snapshot,
    scores: Object.freeze({ ...(snapshot.scores || {}) }),
    continuityDimScores: snapshot.continuityDimScores ? Object.freeze({ ...snapshot.continuityDimScores }) : null,
  });
  const key = snapshotScopeKey(frozen.ownerId, frozen.scriptId, frozen.clientRevisionHash, frozen.constraintsKey);
  publishedSnapshots.set(key, frozen);
  emitAtomicSnapshot(frozen);
  return frozen;
}

export function subscribeAtomicSnapshot(callback) {
  if (typeof callback !== 'function' || typeof window === 'undefined' || typeof window.addEventListener !== 'function') {
    return () => {};
  }
  const handler = (ev) => {
    if (ev?.detail) callback(ev.detail);
  };
  window.addEventListener('scriptora:atomic-snapshot', handler);
  return () => window.removeEventListener('scriptora:atomic-snapshot', handler);
}

export function clearPublishedSnapshotsForTest() {
  publishedSnapshots.clear();
}

function clampQualityScore(val) {
  if (typeof val !== 'number' || !Number.isFinite(val)) return null;
  if (val < 0) return 0;
  return Math.min(MAX_QUALITY_SCORE, Math.round(val));
}

/**
 * Authoritative Continuity 4-dimension severity-weighted rubric:
 * 4 dimensions × 24 pts max = 96/100 max.
 * Unique finding deductions per dimension: ERROR -8, WARNING -4, INFO -1 (floor 0).
 */
export function computeContinuityScore96(findings = []) {
  const dims = ['character', 'location', 'time', 'story_action'];
  const dimScores = Object.fromEntries(dims.map(d => [d, 24]));
  const seen = new Set();
  for (const f of (Array.isArray(findings) ? findings : [])) {
    const uid = f.id || `${f.category || 'story_action'}:${f.severity || 'INFO'}:${f.explanation || f.message || ''}`;
    if (seen.has(uid)) continue;
    seen.add(uid);
    const cat = dims.includes(f.category) ? f.category : 'story_action';
    const sev = String(f.severity || 'INFO').toUpperCase();
    const pen = sev === 'ERROR' ? 8 : (sev === 'WARNING' ? 4 : 1);
    dimScores[cat] = Math.max(0, dimScores[cat] - pen);
  }
  const total = dims.reduce((sum, d) => sum + dimScores[d], 0);
  return { total, dimScores };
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
  let continuityDimScores = null;
  for (const mod of AI_REQUIRED_MODULES) {
    const st = getAutoAiModuleStatus({ ownerId, scriptId, clientRevisionHash, moduleKey: mod });
    if (st?.status !== 'ready' || !st.result || !isModuleComplete(mod, st.result)) {
      return { ready: false, reason: `incomplete_${mod}`, scores: null, overall: null, applicableCount: 0, totalMetrics: 10 };
    }
    if (mod === 'continuity') {
      // Authoritative 96-point 4-dimension rubric — NEVER trust raw LLM score!
      const contCalc = computeContinuityScore96(Array.isArray(st.result.findings) ? st.result.findings : []);
      aiResults.continuity = contCalc.total;
      continuityDimScores = contCalc.dimScores;
    } else {
      const sc = clampQualityScore(st.result.score);
      if (sc === null) {
        return { ready: false, reason: `invalid_score_${mod}`, scores: null, overall: null, applicableCount: 0, totalMetrics: 10 };
      }
      aiResults[mod] = sc;
    }
  }

  const detScores = analysis.scores || {};
  const resolvedConstraints = constraints || readProductionConstraints({ ownerId, scriptId, revisionHash: clientRevisionHash });
  const hasBothProdInputs = (
    resolvedConstraints?.shootDays !== null && resolvedConstraints?.shootDays !== undefined &&
    resolvedConstraints?.budgetInr !== null && resolvedConstraints?.budgetInr !== undefined
  );

  // If user configured both Production inputs, Production calculation MUST succeed (never silently fall back to 9/9!)
  const prodScore = hasBothProdInputs ? clampQualityScore(detScores.production) : null;
  if (hasBothProdInputs && prodScore === null) {
    return { ready: false, reason: 'incomplete_production', scores: null, overall: null, applicableCount: 0, totalMetrics: 10 };
  }

  const scores = {
    pacing: clampQualityScore(detScores.pacing),
    dialogue: clampQualityScore(detScores.dialogue),
    formatting: clampQualityScore(detScores.formatting),
    continuity: aiResults.continuity,
    production: prodScore,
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
    continuityDimScores,
    overall,
    applicableCount: included.length,
    totalMetrics: useTen ? 10 : 9,
    rubricVersion: '7.0.0',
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
