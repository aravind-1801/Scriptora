/**
 * SCRIPTORA Phase 5.2 — P2 JavaScript Parity & Commercial Benchmark Verification
 *
 * Compares the pure-JS ESM screenplayParser + lintScreenplay directly against:
 *  - ds_28_screenplay_format_edge_cases (CC0-1.0, 72 Fountain cases)
 *  - ds_30_screenplay_interop_fixtures (MIT, 9 FDX + 7 Fountain fixtures)
 *  - Frozen Phase 4.4 Python predictions (p2_evaluation_predictions.csv & p2_raw_line_fixture_results.csv)
 *
 * Strictly zero restricted/RESEARCH_ONLY datasets touched.
 */

import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { parseScreenplay, lintScreenplay } from '../app/services/deterministic/screenplayParser.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, '..', '..');

const DS28_PATH = path.join(ROOT, 'scriptora_dataset', '09_annotations_and_labels', 'screenplay_format_edge_cases', 'data', 'cases.jsonl');
const DS30_PATH = path.join(ROOT, 'scriptora_dataset', '09_annotations_and_labels', 'screenplay_interop_fixtures', 'data', 'fixtures.jsonl');
const P2_PRED_CSV = path.join(ROOT, 'scriptora_dataset', 'phase_4.4', 'p2_formatting_evaluation', 'predictions', 'p2_evaluation_predictions.csv');
const P2_RAW_CSV = path.join(ROOT, 'scriptora_dataset', 'phase_4.4', 'p2_formatting_evaluation', 'metrics', 'p2_raw_line_fixture_results.csv');

function parseCsvSimple(text) {
  const rows = [];
  let row = [];
  let field = '';
  let inQuotes = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      row.push(field);
      field = '';
    } else if (ch === '\n') {
      row.push(field);
      if (row.length > 1 || row[0] !== '') rows.push(row);
      row = [];
      field = '';
    } else if (ch !== '\r') {
      field += ch;
    }
  }
  if (field.length > 0 || row.length > 0) {
    row.push(field);
    rows.push(row);
  }
  const headers = rows[0];
  return rows.slice(1).map(r => Object.fromEntries(headers.map((h, idx) => [h, r[idx] ?? ''])));
}

const ds28Cases = fs.readFileSync(DS28_PATH, 'utf8')
  .trim()
  .split(/\r?\n/)
  .map(line => JSON.parse(line));
const ds28Map = new Map(ds28Cases.map(c => [c.id, c]));

const ds30Fixtures = fs.readFileSync(DS30_PATH, 'utf8')
  .trim()
  .split(/\r?\n/)
  .map(line => JSON.parse(line));
const ds30Map = new Map(ds30Fixtures.map(f => [f.id, f]));

const p2PredRows = parseCsvSimple(fs.readFileSync(P2_PRED_CSV, 'utf8'));
const p2RawRows = parseCsvSimple(fs.readFileSync(P2_RAW_CSV, 'utf8'));

let pySequenceMatches = 0;
let pyStatusMatches = 0;
let pyDualMatches = 0;
let pyLintRuleMatches = 0;
let gtExactMatches = 0;
let tp = 0;
let fp = 0;
let fn = 0;
const discrepancies = [];

for (const ref of p2PredRows) {
  const sid = ref.source_record_id;
  let text = '';
  if (ref.source_id === 'ds_28_screenplay_format_edge_cases') {
    text = ds28Map.get(sid)?.fountain ?? '';
  } else if (ref.source_id === 'ds_30_screenplay_interop_fixtures') {
    text = ds30Map.get(sid)?.input ?? '';
  } else {
    throw new Error(`Unexpected non-commercial source_id in CSV: ${ref.source_id}`);
  }

  const parsed = parseScreenplay(text, ref.format);
  const lintFindings = lintScreenplay(text, parsed, ref.format);
  const jsSeq = parsed.element_sequence;
  const pyPredSeq = JSON.parse(ref.pred_sequence || '[]');
  const gtSeq = JSON.parse(ref.gt_sequence || '[]');
  const jsLintRules = lintFindings.map(f => f.rule_id).join(';');
  const pyLintRules = ref.lint_rule_ids || '';

  const seqSameAsPy = JSON.stringify(jsSeq) === JSON.stringify(pyPredSeq);
  const statusSameAsPy = parsed.parse_status === ref.parse_status;
  const dualSameAsPy = String(parsed.dual_dialogue_detected).toLowerCase() === String(ref.dual_dialogue_pred).toLowerCase();
  const lintSameAsPy = jsLintRules === pyLintRules;

  if (seqSameAsPy) pySequenceMatches++;
  if (statusSameAsPy) pyStatusMatches++;
  if (dualSameAsPy) pyDualMatches++;
  if (lintSameAsPy) pyLintRuleMatches++;

  if (!seqSameAsPy || !statusSameAsPy || !dualSameAsPy || !lintSameAsPy) {
    discrepancies.push({
      record_id: ref.record_id,
      source_record_id: sid,
      format: ref.format,
      jsStatus: parsed.parse_status,
      pyStatus: ref.parse_status,
      jsSeq,
      pyPredSeq,
      jsLintRules,
      pyLintRules
    });
  }

  if (JSON.stringify(jsSeq) === JSON.stringify(gtSeq)) gtExactMatches++;
  const maxLen = Math.max(gtSeq.length, jsSeq.length);
  for (let i = 0; i < maxLen; i++) {
    const g = gtSeq[i];
    const p = jsSeq[i];
    if (g !== undefined && g === p) {
      tp++;
    } else {
      if (g !== undefined) fn++;
      if (p !== undefined) fp++;
    }
  }
}

// Check 7 ds_30 Fountain raw_line structural fixtures
let rawPyMatches = 0;
const rawResults = [];
for (const ref of p2RawRows) {
  const fx = ds30Map.get(ref.source_record_id);
  const parsed = parseScreenplay(fx.input, 'fountain');
  const lint = lintScreenplay(fx.input, parsed, 'fountain');
  const typeSummary = {};
  for (const t of parsed.element_sequence) typeSummary[t] = (typeSummary[t] || 0) + 1;
  const pyTypeSummary = JSON.parse(ref.predicted_type_summary || '{}');
  const jsLintRules = lint.map(f => f.rule_id).join(';');

  const statusOk = parsed.parse_status === ref.parse_status;
  const countOk = parsed.elements.length === Number(ref.parsed_element_count);
  const omOk = parsed.unsupported_constructs.length === Number(ref.unsupported_construct_count);
  const dualOk = String(parsed.dual_dialogue_detected).toLowerCase() === String(ref.dual_dialogue_pred).toLowerCase();
  const typeSummaryOk = JSON.stringify(Object.entries(typeSummary).sort()) === JSON.stringify(Object.entries(pyTypeSummary).sort());
  const lintOk = jsLintRules === (ref.lint_rule_ids || '');
  const matchedAll = statusOk && countOk && omOk && dualOk && typeSummaryOk && lintOk;
  if (matchedAll) rawPyMatches++;
  rawResults.push({
    id: ref.source_record_id,
    title: ref.title,
    matchedAll,
    parseStatus: parsed.parse_status,
    elements: parsed.elements.length,
    omissions: parsed.unsupported_constructs.length,
    dual: parsed.dual_dialogue_detected
  });
}

const microP = tp / (tp + fp);
const microR = tp / (tp + fn);
const microF1 = (2 * microP * microR) / (microP + microR);

const summary = {
  elementLabelledTotal: p2PredRows.length,
  pySequenceParityCount: pySequenceMatches,
  pySequenceParityRate: Number((pySequenceMatches / p2PredRows.length).toFixed(6)),
  pyParseStatusParityCount: pyStatusMatches,
  pyDualDialogueParityCount: pyDualMatches,
  pyLintRuleParityCount: pyLintRuleMatches,
  gtExactSequenceMatches: gtExactMatches,
  gtExactSequenceRate: Number((gtExactMatches / p2PredRows.length).toFixed(6)),
  gtMicroF1: Number(microF1.toFixed(6)),
  rawFixturesTotal: p2RawRows.length,
  rawFixturesParityCount: rawPyMatches,
  discrepancies
};

console.log('=== PHASE 5.2 P2 JAVASCRIPT PARITY SUMMARY ===');
console.log(JSON.stringify(summary, null, 2));
console.log('=== RAW LINE FIXTURE PARITY ===');
console.log(JSON.stringify(rawResults, null, 2));

if (pySequenceMatches !== p2PredRows.length || pyStatusMatches !== p2PredRows.length || pyDualMatches !== p2PredRows.length || rawPyMatches !== p2RawRows.length) {
  console.error('FAILED: JS P2 parser diverged from frozen Phase 4.4 Python P2 output.');
  process.exit(1);
}
if (pyLintRuleMatches !== p2PredRows.length) {
  console.error('FAILED: JS P2 linter diverged from frozen Phase 4.4 Python P2 lint rules.');
  process.exit(1);
}
console.log('✓ 100% P2 JavaScript-vs-Python parity verified across all 88 commercial benchmark items.');
