/**
 * SCRIPTORA — Pure-JavaScript XGBoost Multi-Class Tree Evaluator.
 *
 * Evaluates portable JSON tree dumps exported directly from `xgboost.XGBClassifier`
 * (`multi:softprob`) with ZERO Python runtime required on Render Node.js.
 * Validates artifact SHA-256, feature-schema SHA-256, and exact feature order.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import { validateCommercialManifest } from './commercialModelRegistry.js';

function evalNode(node, features) {
  let cur = node;
  while (cur && cur.l === undefined) {
    const val = features[cur.f];
    if (val === null || val === undefined || !Number.isFinite(val)) {
      cur = cur.m === 0 ? cur.y : cur.n;
    } else if (val < cur.t) {
      cur = cur.y;
    } else {
      cur = cur.n;
    }
  }
  return cur ? cur.l : 0;
}

function softmax(logits) {
  let maxL = -Infinity;
  for (let i = 0; i < logits.length; i++) if (logits[i] > maxL) maxL = logits[i];
  const exps = logits.map(l => Math.exp(l - maxL));
  const sum = exps.reduce((a, b) => a + b, 0) || 1;
  return exps.map(e => e / sum);
}

export function loadApprovedXgbModel(artifactPath, expectedManifest) {
  validateCommercialManifest(expectedManifest, { taskScope: 'storyboard_shot_size_multiclass' });
  const rawBytes = fs.readFileSync(artifactPath);
  const actualSha = crypto.createHash('sha256').update(rawBytes).digest('hex');
  if (actualSha !== expectedManifest.artifact_sha256) {
    throw new Error(`XGB_INTEGRITY_ERROR: artifact SHA mismatch (${actualSha} != ${expectedManifest.artifact_sha256}).`);
  }
  const artifact = JSON.parse(rawBytes.toString('utf8'));
  const schemaCanonical = JSON.stringify({
    classes: artifact.classes,
    feature_names: artifact.feature_names,
  })
    .replace(/:/g, ': ')
    .replace(/,/g, ', ');
  const schemaSha = crypto.createHash('sha256').update(schemaCanonical, 'utf8').digest('hex');
  if (schemaSha !== expectedManifest.feature_schema_sha256 || artifact.feature_schema_sha256 !== expectedManifest.feature_schema_sha256) {
    throw new Error(`XGB_SCHEMA_ERROR: feature schema hash mismatch.`);
  }
  return {
    manifest: expectedManifest,
    artifact,
    predict(featureValues) {
      const fnames = artifact.feature_names;
      if (!Array.isArray(featureValues) || featureValues.length !== fnames.length) {
        throw new Error(`XGB_INPUT_ERROR: expected ${fnames.length} features (${fnames.join(', ')}).`);
      }
      const clean = featureValues.map(v => {
        const n = Number(v);
        return Number.isFinite(n) ? n : NaN;
      });
      const numClass = artifact.num_class;
      const logits = Array.isArray(artifact.base_scores) && artifact.base_scores.length === numClass
        ? artifact.base_scores.map(Number)
        : new Array(numClass).fill(0);
      // XGBoost multi:softprob stores trees interleaved by class per boosting round
      for (let i = 0; i < artifact.trees.length; i++) {
        logits[i % numClass] += evalNode(artifact.trees[i], clean);
      }
      const probs = softmax(logits);
      let bestIdx = 0;
      for (let i = 1; i < probs.length; i++) {
        if (probs[i] > probs[bestIdx]) bestIdx = i;
      }
      const probabilities = {};
      for (let i = 0; i < numClass; i++) {
        probabilities[artifact.classes[i]] = Number(probs[i].toFixed(6));
      }
      return {
        model_id: artifact.model_id,
        version: artifact.version,
        predicted_class: artifact.classes[bestIdx],
        confidence: Number(probs[bestIdx].toFixed(4)),
        probabilities,
        label: 'ML-generated production suggestion based on director-authored storyboard training examples.',
        source_label: 'ML_PREDICTION',
      };
    },
  };
}

export function extractScreenplaySceneFeatures(scene = {}) {
  const blocks = Array.isArray(scene.blocks) ? scene.blocks : [];
  let actionLen = 0;
  let dialogueLen = 0;
  const chars = new Set();
  for (const b of blocks) {
    const t = String(b?.text || '').trim();
    const type = String(b?.type || '').toLowerCase();
    if (type === 'dialogue') {
      dialogueLen += t.length;
      if (b?.character) chars.add(String(b.character).trim().toUpperCase());
    } else {
      actionLen += t.length;
    }
  }
  const totalLen = actionLen + dialogueLen;
  const combinedText = blocks.map(b => String(b?.text || '')).join(' ');
  const cjk = (combinedText.match(/[\u4e00-\u9fff]/g) || []).length;
  const ascii = (combinedText.match(/[A-Za-z0-9]+/g) || []).length;
  const wordCount = ascii + Math.round(cjk / 2);
  const heading = String(scene.heading || '').toUpperCase();
  const isInterior = (/\bINT\b|内景|室内|车内|房间/.test(heading)) ? 1 : 0;
  return [
    totalLen,
    wordCount,
    dialogueLen,
    actionLen,
    dialogueLen / Math.max(totalLen, 1),
    Math.min(chars.size, 20),
    dialogueLen > 0 ? 1 : 0,
    isInterior,
  ];
}
