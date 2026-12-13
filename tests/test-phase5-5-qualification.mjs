import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';

const P55 = path.resolve('scriptora_dataset', 'phase_5.5');
const P55_META = path.join(P55, 'metadata');
const PKG = path.join(P55, 'annotation_pilot_package');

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

// Fail-closed qualification helper matching Phase 5.5 policy
function qualifyRecordFailClosed(rec) {
  if (!rec || !rec.dataset_license || rec.dataset_license === 'UNKNOWN') return 'LICENCE_UNVERIFIED';
  if (!rec.underlying_text_license || rec.underlying_text_license.startsWith('UNVERIFIED')) return 'LICENCE_UNVERIFIED';
  if (rec.copyright_status === 'POST_1928_OR_UNVERIFIED_FOREIGN_WORK' || rec.copyright_status === 'IA_RENEWAL_AND_FOREIGN_RIGHTS_UNVERIFIED') {
    return 'LICENCE_UNVERIFIED';
  }
  if (rec.dataset_license.includes('BY-SA') || rec.dataset_license.includes('NC')) return 'EXCLUDED_FROM_APPROVED_TIERS';
  if (!rec.commercial_ml_training_permitted) return 'LICENCE_UNVERIFIED';
  return 'COMMERCIAL_TRAINING_APPROVED';
}

function validateAnnotationProvenanceFailClosed(ann) {
  if (!ann || ann.provenance_status === 'AUTO_SILVER') {
    throw new Error('AUTO_SILVER cannot be promoted to gold');
  }
  if (ann.provenance_status === 'GOLD_HUMAN_ADJUDICATED' && (!ann.annotator_id || !ann.role)) {
    throw new Error('GOLD_HUMAN_ADJUDICATED requires explicit human annotator_id and role');
  }
  return true;
}

const registry = JSON.parse(fs.readFileSync(path.join(P55, 'record_level_eligibility_registry.json'), 'utf8'));

// 1. Missing licence evidence fails closed
check('Fail-closed rejects missing licence evidence', () => {
  assert.equal(qualifyRecordFailClosed({ dataset_license: 'UNKNOWN', underlying_text_license: 'UNKNOWN', commercial_ml_training_permitted: true }), 'LICENCE_UNVERIFIED');
});

// 2. Conflicting licence metadata (CC0 card vs unverified underlying translation) fails closed
check('Conflicting CC0 dataset card with unverified underlying text fails closed', () => {
  const romansh = registry.filter(r => r.source_dataset === 'hf_zurichnlp_romansh_theater_plays');
  assert.equal(romansh.length, 485);
  assert.ok(romansh.every(r => r.phase5_5_eligibility === 'LICENCE_UNVERIFIED' && r.commercial_ml_training_permitted === false));
});

// 3. Unverified underlying copyright (post-1928 DraCor + IA scans) fails closed
check('Post-1928 DraCor foreign plays and IA items downgraded to LICENCE_UNVERIFIED', () => {
  const post1928 = registry.filter(r => r.source_dataset.startsWith('dracor_') && Number(r.year) > 1928);
  assert.equal(post1928.length, 29);
  assert.ok(post1928.every(r => r.phase5_5_eligibility === 'LICENCE_UNVERIFIED' && r.tier === 'TIER_E_RESTRICTED_OR_UNVERIFIED'));
  const ia = registry.filter(r => r.source_dataset === 'internet_archive_photoplay_pre1928');
  assert.equal(ia.length, 15);
  assert.ok(ia.every(r => r.phase5_5_eligibility === 'LICENCE_UNVERIFIED'));
});

// 4. Content-type accuracy: stage plays and synthetic snippets are NOT classified as film/TV screenplays
check('Stage plays and synthetic snippets are never misclassified as screenplays', () => {
  const tierA = fs.readFileSync(path.join(P55_META, 'tier_a_screenplays.jsonl'), 'utf8').trim().split('\n').filter(Boolean).map(JSON.parse);
  assert.equal(tierA.length, 138);
  assert.ok(tierA.every(r => r.content_type === 'television_screenplay' && r.source_dataset === 'ds_32_ordinary_screenplays'));
});

// 5. Conditional material excluded from Tiers A/B/C
check('Conditional CC BY-SA material excluded from approved Tiers A, B, and C', () => {
  for (const fname of ['tier_a_screenplays.jsonl', 'tier_b_dramatic_texts.jsonl', 'tier_c_fixtures.jsonl']) {
    const rows = fs.readFileSync(path.join(P55_META, fname), 'utf8').trim().split('\n').filter(Boolean).map(JSON.parse);
    assert.ok(rows.every(r => r.source_dataset !== 'dracor_greek' && r.source_dataset !== 'dracor_rom'));
    assert.ok(rows.every(r => r.phase5_5_eligibility === 'COMMERCIAL_TRAINING_APPROVED'));
  }
});

// 6. Restricted Phase 4 assets excluded from all Phase 5.5 approved tiers
check('Restricted Phase 4 assets (ds_33, ds_34, MENSA, ScriptBase) excluded', () => {
  const forbidden = ['ds_33', 'ds_34', 'mensa', 'scriptbase', 'big fish'];
  for (const r of registry) {
    const idLow = `${r.document_id} ${r.source_dataset} ${r.title}`.toLowerCase();
    for (const bad of forbidden) {
      assert.ok(!idLow.includes(bad), `Prohibited asset found in registry: ${r.document_id}`);
    }
  }
});

// 7. Duplicate group_id leakage check across splits
check('Zero group_id leakage across train/val/test in approved records', () => {
  const groups = { train: new Set(), val: new Set(), test: new Set() };
  for (const r of registry) {
    if (r.phase5_5_eligibility === 'COMMERCIAL_TRAINING_APPROVED') {
      groups[r.split].add(r.group_id);
    }
  }
  for (const g of groups.train) {
    assert.ok(!groups.val.has(g) && !groups.test.has(g), `Group leakage on ${g}`);
  }
  for (const g of groups.val) {
    assert.ok(!groups.test.has(g), `Group leakage on ${g}`);
  }
});

// 8. Missing annotation provenance / AUTO_SILVER rejection
check('Annotation provenance validator rejects AUTO_SILVER and missing annotator_id', () => {
  assert.throws(() => validateAnnotationProvenanceFailClosed({ provenance_status: 'AUTO_SILVER', annotator_id: 'bot' }));
  assert.throws(() => validateAnnotationProvenanceFailClosed({ provenance_status: 'GOLD_HUMAN_ADJUDICATED', annotator_id: '', role: 'adjudicator' }));
  const goldRef = JSON.parse(fs.readFileSync(path.join(PKG, 'gold_reference_example.jsonl'), 'utf8').trim());
  assert.equal(validateAnnotationProvenanceFailClosed(goldRef), true);
});

console.log(`\nPHASE5_5_QUALIFICATION_SUMMARY: passed=${passed}, failed=${failed}`);
process.exit(failed > 0 ? 1 : 0);
