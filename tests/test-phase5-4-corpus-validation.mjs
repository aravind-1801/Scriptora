import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { parsedToScriptoraScreenplay } from '../backend/app/services/deterministic/screenplayParser.js';
import { analyzeScreenplayDeterministic } from '../backend/app/services/deterministic/screenplayAnalytics.js';

const BASE = path.resolve('scriptora_dataset', 'phase_5.4');
const NORM_DIR = path.join(BASE, 'normalized');
const COMM_DIR = path.join(BASE, 'commercial_approved');

let passed = 0;
let failed = 0;

function check(name, fn) {
  try {
    fn();
    console.log(`✓ ${name}`);
    passed++;
  } catch (err) {
    console.error(`✗ ${name}: ${err.message}`);
    failed++;
  }
}

// 1. Verify no prohibited / copyrighted / RESEARCH_ONLY files leaked into commercial_approved/
check('Zero Big Fish or prohibited research-only files in commercial_approved/', () => {
  const forbidden = ['big fish', 'scriptbase', 'mensa', 'ds_33', 'ds_34', 'juno', 'ismaelmousa'];
  function walk(dir) {
    for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, ent.name);
      const low = ent.name.toLowerCase();
      for (const bad of forbidden) {
        assert.ok(!low.includes(bad), `Forbidden artifact found: ${full}`);
      }
      if (ent.isDirectory()) walk(full);
    }
  }
  walk(COMM_DIR);
});

// 2. Verify normalized JSONL files exist and parse cleanly
const corpusPath = path.join(NORM_DIR, 'commercial_approved_corpus.jsonl');
const trainPath = path.join(NORM_DIR, 'commercial_train.jsonl');
const valPath = path.join(NORM_DIR, 'commercial_val.jsonl');
const testPath = path.join(NORM_DIR, 'commercial_test.jsonl');

let allRecords = [];
check('Normalized corpus JSONL exists and all records pass schema & commercial eligibility', () => {
  assert.ok(fs.existsSync(corpusPath), 'commercial_approved_corpus.jsonl missing');
  const lines = fs.readFileSync(corpusPath, 'utf8').trim().split('\n').filter(Boolean);
  assert.ok(lines.length >= 500, `Expected >= 500 commercial documents, got ${lines.length}`);
  const seenHashes = new Set();
  for (const line of lines) {
    const rec = JSON.parse(line);
    assert.equal(rec.usage_classification, 'COMMERCIAL_TRAINING_APPROVED', `Bad classification on ${rec.document_id}`);
    assert.ok(typeof rec.content === 'string' && rec.content.length > 0, `Empty content on ${rec.document_id}`);
    assert.ok(rec.content_sha256 && rec.content_sha256.length === 64, `Missing sha256 on ${rec.document_id}`);
    assert.ok(!seenHashes.has(rec.content_sha256), `Duplicate sha256 in normalized corpus: ${rec.document_id}`);
    seenHashes.add(rec.content_sha256);
    assert.ok(rec.group_id, `Missing group_id on ${rec.document_id}`);
    assert.ok(['train', 'val', 'test'].includes(rec.split), `Invalid split on ${rec.document_id}`);
    allRecords.push(rec);
  }
});

// 3. Verify zero group_id leakage across train/val/test
check('Zero group_id leakage across train/val/test splits', () => {
  const splitGroups = { train: new Set(), val: new Set(), test: new Set() };
  for (const [sp, p] of [['train', trainPath], ['val', valPath], ['test', testPath]]) {
    assert.ok(fs.existsSync(p), `${sp} JSONL missing`);
    const lines = fs.readFileSync(p, 'utf8').trim().split('\n').filter(Boolean);
    for (const line of lines) {
      const rec = JSON.parse(line);
      assert.equal(rec.split, sp);
      splitGroups[sp].add(rec.group_id);
    }
  }
  for (const g of splitGroups.train) {
    assert.ok(!splitGroups.val.has(g), `Leakage train<->val for group ${g}`);
    assert.ok(!splitGroups.test.has(g), `Leakage train<->test for group ${g}`);
  }
  for (const g of splitGroups.val) {
    assert.ok(!splitGroups.test.has(g), `Leakage val<->test for group ${g}`);
  }
});

// 4. Verify misleading score 91 fix in screenplayAnalytics.js
check('Misleading score 91 eliminated on 2-scene stub (proportional Structural Coverage)', () => {
  const stub = [
    'INT. HARBOR - NIGHT',
    '',
    'Rain falls across the dock.',
    '',
    'MAYA',
    'We leave at dawn.',
    '',
    'EXT. PIER - DAY',
    '',
    'MAYA',
    'The boat is gone.',
  ].join('\n');
  const res = analyzeScreenplayDeterministic(parsedToScriptoraScreenplay(stub, { fallbackTitle: 'Stub', format: 'fountain' }).screenplay);
  assert.ok(res.scores.overall > 0 && res.scores.overall < 60, `Expected proportional stub score in (0, 60), got ${res.scores.overall}`);
  const emptyRes = analyzeScreenplayDeterministic(parsedToScriptoraScreenplay('', { fallbackTitle: 'Empty', format: 'fountain' }).screenplay);
  assert.equal(emptyRes.scores.overall, 0, 'Empty script must score 0');
});

console.log(`\nPHASE5_4_VALIDATION_SUMMARY: passed=${passed}, failed=${failed}`);
process.exit(failed > 0 ? 1 : 0);
