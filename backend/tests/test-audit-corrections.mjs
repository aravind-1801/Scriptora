import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { db } from '../app/models/db.js';
import {
  generateAiBrief,
  generateModuleInsight,
  buildFullScreenplayCoverageDigest,
  getOrchestratorCapabilities,
  AI_CONSENT_REQUIRED_MESSAGE,
} from '../app/services/rag/aiOrchestrator.js';
import {
  createBreakdownItem,
  importBreakdownEvidence,
} from '../app/services/productionService.js';
import { extractProductionBreakdownDeterministic } from '../../shared/screenplay-core/src/productionExtractor.js';
import { analyzeScreenplayDeterministic } from '../../shared/screenplay-core/src/screenplayAnalytics.js';
import { computeImportToolbarState } from '../../frontend/src/utils/importToolbarState.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '../..');

let passed = 0;
async function test(name, fn) {
  await fn();
  console.log(`PASS: ${name}`);
  passed++;
}

function makeMockFetch(capture) {
  return async (url, opts) => {
    capture.calls++;
    capture.prompts.push(String(opts?.body || ''));
    return {
      ok: true,
      status: 200,
      async json() {
        return {
          choices: [{
            message: {
              content: JSON.stringify({
                answer: 'Grounded mock AI response.',
                answer_type: 'interpretation',
                evidence: [],
                limitations: [],
              }),
            },
          }],
        };
      },
      async text() { return '{}'; },
    };
  };
}

const TEST_SCRIPT_ID = 'audit_script_001';
const TEST_E2EE_ID = 'audit_e2ee_001';
const TEST_LONG_ID = 'audit_long_30';

function cleanup() {
  db.scripts = db.scripts.filter(s => ![TEST_SCRIPT_ID, TEST_E2EE_ID, TEST_LONG_ID].includes(s.id));
  delete db.screenplays[TEST_SCRIPT_ID];
  delete db.screenplays[TEST_E2EE_ID];
  delete db.screenplays[TEST_LONG_ID];
  db.productionBreakdown = db.productionBreakdown.filter(b => ![TEST_SCRIPT_ID, TEST_E2EE_ID, TEST_LONG_ID].includes(b.scriptId));
  db.productionRecycleBin = (db.productionRecycleBin || []).filter(r => ![TEST_SCRIPT_ID, TEST_E2EE_ID, TEST_LONG_ID].includes(r.scriptId));
}

try {
  cleanup();

  db.scripts.push({ id: TEST_SCRIPT_ID, title: 'Audit Test Script', draft: 'Draft 2.0' });
  db.screenplays[TEST_SCRIPT_ID] = {
    id: TEST_SCRIPT_ID,
    title: 'Audit Test Script',
    draft: 'Draft 2.0',
    scenes: [
      {
        id: 'sc-a1',
        number: 1,
        slugline: 'INT. HARBOR OFFICE - NIGHT',
        blocks: [
          { id: 'b1', type: 'scene', content: 'INT. HARBOR OFFICE - NIGHT' },
          { id: 'b2', type: 'action', content: 'Riya grabs a rusty flashlight and opens the old journal.' },
          { id: 'b3', type: 'character', content: 'RIYA' },
          { id: 'b4', type: 'dialogue', content: 'The emotional truth is hidden in this ledger.' },
        ],
      },
      {
        id: 'sc-a2',
        number: 2,
        slugline: 'EXT. DOCK - DAWN',
        blocks: [
          { id: 'b5', type: 'scene', content: 'EXT. DOCK - DAWN' },
          { id: 'b6', type: 'action', content: 'A white sedan waits in the fog beside the boat.' },
          { id: 'b7', type: 'character', content: 'DEV' },
          { id: 'b8', type: 'dialogue', content: 'We leave before anyone hears the truth.' },
        ],
      },
    ],
  };

  db.scripts.push({ id: TEST_E2EE_ID, title: 'Secret E2EE', isE2ee: true });
  db.screenplays[TEST_E2EE_ID] = {
    id: TEST_E2EE_ID,
    title: 'Secret E2EE',
    scenes: db.screenplays[TEST_SCRIPT_ID].scenes,
  };

  const prevKey = process.env.SCRIPTORA_LLM_API_KEY;
  const prevProv = process.env.SCRIPTORA_LLM_PROVIDER;
  process.env.SCRIPTORA_LLM_API_KEY = 'test-fake-key-for-mock-fetch';
  process.env.SCRIPTORA_LLM_PROVIDER = 'groq';

  await test('1. Non-E2EE brief & module insight BLOCK external LLM when consent is false', async () => {
    const cap = { calls: 0, prompts: [] };
    const mockFetch = makeMockFetch(cap);
    const b = await generateAiBrief({
      scriptId: TEST_SCRIPT_ID,
      userId: 'u_audit',
      type: 'logline',
      isE2ee: false,
      consentGranted: false,
      regenerate: true,
      fetchImpl: mockFetch,
    });
    assert.equal(b.available, false);
    assert.equal(b.source, 'consent_required');
    assert.equal(b.text, AI_CONSENT_REQUIRED_MESSAGE);
    assert.equal(cap.calls, 0, 'Must make ZERO external LLM calls without consent');

    const m = await generateModuleInsight({
      scriptId: TEST_SCRIPT_ID,
      userId: 'u_audit',
      moduleKey: 'emotion',
      isE2ee: false,
      consentGranted: false,
      fetchImpl: mockFetch,
    });
    assert.equal(m.available, false);
    assert.equal(m.source, 'consent_required');
    assert.equal(cap.calls, 0, 'Must make ZERO external LLM calls for module insight without consent');
  });

  await test('2. E2EE brief & module insight BLOCK external LLM when consent is false', async () => {
    const cap = { calls: 0, prompts: [] };
    const mockFetch = makeMockFetch(cap);
    const b = await generateAiBrief({
      scriptId: TEST_E2EE_ID,
      userId: 'u_audit',
      type: 'synopsis',
      isE2ee: true,
      consentGranted: false,
      regenerate: true,
      fetchImpl: mockFetch,
    });
    assert.equal(b.available, false);
    assert.equal(b.reason, 'e2ee_consent_required');
    assert.equal(cap.calls, 0);
  });

  await test('3. Valid consent permits generation; revoked consent fails closed immediately', async () => {
    const cap = { calls: 0, prompts: [] };
    const mockFetch = makeMockFetch(cap);
    const ok = await generateAiBrief({
      scriptId: TEST_SCRIPT_ID,
      userId: 'u_audit',
      type: 'logline',
      isE2ee: false,
      consentGranted: true,
      regenerate: true,
      fetchImpl: mockFetch,
    });
    assert.equal(ok.available, true);
    assert.equal(ok.aiGenerated, true);
    assert(cap.calls >= 1);

    const beforeRevoked = cap.calls;
    const revoked = await generateAiBrief({
      scriptId: TEST_SCRIPT_ID,
      userId: 'u_audit',
      type: 'logline',
      isE2ee: false,
      consentGranted: false,
      regenerate: true,
      fetchImpl: mockFetch,
    });
    assert.equal(revoked.available, false);
    assert.equal(revoked.source, 'consent_required');
    assert.equal(cap.calls, beforeRevoked, 'Revoked consent must make zero new LLM calls');
  });

  await test('4. 30-scene screenplay digest covers ALL scenes including Scene 30 ending', async () => {
    const scenes = Array.from({ length: 30 }, (_, i) => ({
      id: `sc-l-${i + 1}`,
      number: i + 1,
      slugline: `INT. LOCATION ${i + 1} - DAY`,
      blocks: [
        { id: `bl-${i + 1}-1`, type: 'scene', content: `INT. LOCATION ${i + 1} - DAY` },
        {
          id: `bl-${i + 1}-2`,
          type: 'action',
          content: i === 29
            ? 'UNIQUE_FINAL_TWIST_RESOLVES_AT_THE_LIGHTHOUSE'
            : `Event number ${i + 1} unfolds.`,
        },
      ],
    }));
    db.scripts.push({ id: TEST_LONG_ID, title: 'Thirty Scene Epic' });
    db.screenplays[TEST_LONG_ID] = { id: TEST_LONG_ID, title: 'Thirty Scene Epic', scenes };

    const cov = buildFullScreenplayCoverageDigest(scenes, 14000);
    assert.equal(cov.scenes_total, 30);
    assert.equal(cov.scenes_covered, 30);
    assert.equal(cov.ending_included, true);
    assert.equal(cov.final_scene_number, 30);
    assert(cov.digest.includes('UNIQUE_FINAL_TWIST_RESOLVES_AT_THE_LIGHTHOUSE'));

    const cap = { calls: 0, prompts: [] };
    const res = await generateAiBrief({
      scriptId: TEST_LONG_ID,
      userId: 'u_audit',
      type: 'synopsis',
      consentGranted: true,
      regenerate: true,
      fetchImpl: makeMockFetch(cap),
    });
    assert.equal(res.available, true);
    assert.equal(res.coverage.scenes_covered, 30);
    assert(cap.prompts.some(p => p.includes('UNIQUE_FINAL_TWIST_RESOLVES_AT_THE_LIGHTHOUSE')), 'LLM prompt must contain Scene 30 ending');
  });

  if (prevKey === undefined) delete process.env.SCRIPTORA_LLM_API_KEY;
  else process.env.SCRIPTORA_LLM_API_KEY = prevKey;
  if (prevProv === undefined) delete process.env.SCRIPTORA_LLM_PROVIDER;
  else process.env.SCRIPTORA_LLM_PROVIDER = prevProv;

  await test('5. Authoritative evidence import preserves Needs Review, rejects invalid IDs, deduplicates, and respects Recycle Bin', () => {
    const manual = createBreakdownItem(TEST_SCRIPT_ID, {
      name: 'Manual Prop',
      category: 'Props',
      sceneNumber: 1,
    });
    assert.equal(manual.isHumanConfirmed, true, 'Manual createBreakdownItem behavior must remain unchanged');

    const extracted = extractProductionBreakdownDeterministic(db.screenplays[TEST_SCRIPT_ID], TEST_SCRIPT_ID);
    const props = extracted.items.filter(it => it.category === 'Props');
    assert(props.length >= 1, 'Expected at least 1 deterministic prop');
    const target = props[0];

    // First import: valid + invalid IDs
    const imp1 = importBreakdownEvidence(TEST_SCRIPT_ID, [target.id, 'bogus-id-999', 'wrong-script-id'], {
      userId: 'u_editor',
      userName: 'Editor User',
    });
    assert.equal(imp1.addedCount, 1);
    assert.equal(imp1.rejectedIds.length, 2);
    const added = imp1.addedItems[0];
    assert.equal(added.status, 'Needs Review');
    assert.equal(added.isHumanConfirmed, false);
    assert.equal(added.confirmedBy, null);
    assert.equal(added.confirmedAt, null);
    assert.equal(added.evidenceId, target.id);
    assert.equal(added.sourceVersion, 'Draft 2.0');
    assert(added.importedAt && added.sourceSnippet && added.extractionRule);

    // Second (duplicate/idempotent) import
    const imp2 = importBreakdownEvidence(TEST_SCRIPT_ID, [target.id], { userId: 'u_editor' });
    assert.equal(imp2.addedCount, 0);
    assert.equal(imp2.alreadyAddedCount, 1);

    // Confirm item manually, re-import must NOT overwrite confirmation
    const row = db.productionBreakdown.find(b => b.id === added.id);
    row.status = 'Confirmed';
    row.isHumanConfirmed = true;
    row.confirmedBy = 'Owner';
    const imp3 = importBreakdownEvidence(TEST_SCRIPT_ID, [target.id], { userId: 'u_editor' });
    assert.equal(imp3.addedCount, 0);
    assert.equal(imp3.alreadyAddedCount, 1);
    assert.equal(row.status, 'Confirmed');
    assert.equal(row.confirmedBy, 'Owner');

    // Soft-deleted item in Recycle Bin must NOT be silently re-added
    const otherItem = extracted.items.find(it => it.id !== target.id && it.category === 'Vehicles');
    if (otherItem) {
      db.productionRecycleBin.push({
        id: 'bin-soft-del-1',
        scriptId: TEST_SCRIPT_ID,
        moduleType: 'breakdown',
        entityId: otherItem.id,
        payload: { id: otherItem.id, evidenceId: otherItem.id, name: otherItem.name, category: otherItem.category, sceneNumber: otherItem.sceneNumber },
      });
      const imp4 = importBreakdownEvidence(TEST_SCRIPT_ID, [otherItem.id], { userId: 'u_editor' });
      assert.equal(imp4.addedCount, 0);
      assert.equal(imp4.skippedSoftDeletedCount, 1);
    }
  });

  await test('6. Scoring methodology keeps incomplete Continuity/Production null, evaluates 5 core deterministic categories (6 with extraction) & discloses rubrics', () => {
    const out = analyzeScreenplayDeterministic(db.screenplays[TEST_SCRIPT_ID], { script: { id: TEST_SCRIPT_ID } });
    assert(typeof out.scores.characterArc === 'number' && out.scores.characterArc >= 0 && out.scores.characterArc <= 100, 'characterArc must be a valid 0-100 deterministic index');
    assert(typeof out.scores.storyStructure === 'number' && out.scores.storyStructure >= 0 && out.scores.storyStructure <= 100, 'storyStructure must be a valid 0-100 deterministic index');
    assert.equal(out.scores.emotion, null);
    assert.equal(out.scores.theme, null);
    assert.equal(out.scores.cinema, null);
    assert.equal(out.scores.continuity, null, 'Continuity must remain null until all 4 dimensions (including story_action AI audit) are evaluated');
    assert.equal(out.scores.production, null, 'Production must remain null until extraction completes');
    assert.equal(out.scoreCoverage.evaluatedCount, 5, 'Without extraction or 4-dim continuity AI audit, exactly 5 deterministic categories are evaluated');
    const outWithExt = analyzeScreenplayDeterministic(db.screenplays[TEST_SCRIPT_ID], {
      script: { id: TEST_SCRIPT_ID },
      productionExtraction: { status: 'completed', items: [], constraints: { shootDays: 5, budgetInr: 250000 } },
    });
    assert(typeof outWithExt.scores.production === 'number' && outWithExt.scores.production < 100, 'Completed extraction + both inputs unlocks deterministic production score < 100');
    assert.equal(outWithExt.scoreCoverage.evaluatedCount, 6, 'With completed extraction + both inputs, 6 categories are evaluated (continuity still awaits 4-dim AI audit)');
    assert(out.scoreRubrics.pacing.method && out.scoreRubrics.pacing.evidence && out.scoreRubrics.pacing.limitations && out.scoreRubrics.pacing.improve);
    assert.equal(out.vectorStatus.emotion.status, 'llm_assisted_no_ml');
    assert.equal(out.vectorStatus.theme.status, 'llm_assisted_no_ml');
    assert.equal(out.vectorStatus.cinema.status, 'llm_assisted_no_ml');

    const caps = getOrchestratorCapabilities();
    const emo = caps.intelligence_modules.find(m => m.name === 'emotion');
    assert.equal(emo.status, 'llm_assisted_no_trained_ml_scorer');
    assert.equal(emo.ml_scoring_available, false);
  });

  await test('7. Scene selector, authoritative import route, and localRepository offline parity wired cleanly', () => {
    const ia = fs.readFileSync(path.join(repoRoot, 'frontend/src/screens/individualAnalysis.js'), 'utf8');
    assert(ia.includes('renderSelectedSceneState('), 'Scene selector must recompute scene boxes and importable findings');
    assert(ia.includes('api.importBreakdownEvidence('), 'UI must call authoritative importBreakdownEvidence');
    assert(ia.includes('LLM-Assisted Interpretation'), 'Emotion/Theme/Cinema badges must reflect LLM-assisted interpretation');

    const routes = fs.readFileSync(path.join(repoRoot, 'backend/app/routes/intelligenceRoutes.js'), 'utf8');
    assert(!routes.includes('body.consentGranted'), 'Routes must NEVER trust client-supplied consentGranted');

    const localRepo = fs.readFileSync(path.join(repoRoot, 'frontend/src/services/localRepository.js'), 'utf8');
    assert(localRepo.includes('export async function importLocalBreakdownEvidence'), 'Offline localRepository must support importLocalBreakdownEvidence');
    assert(localRepo.includes('getProductionRecycleBin'), 'Offline import must respect Recycle Bin');
  });

  // Restore mock LLM key for Tests A & B
  process.env.SCRIPTORA_LLM_API_KEY = 'test-fake-key-for-mock-fetch';
  process.env.SCRIPTORA_LLM_PROVIDER = 'groq';

  await test('Test A: E2EE & non-E2EE generateModuleInsight() block external LLM when consent is false', async () => {
    const cap = { calls: 0, prompts: [] };
    const mockFetch = makeMockFetch(cap);
    const e2eeMod = await generateModuleInsight({
      scriptId: TEST_E2EE_ID,
      userId: 'u_audit',
      moduleKey: 'theme',
      isE2ee: true,
      consentGranted: false,
      fetchImpl: mockFetch,
    });
    assert.equal(e2eeMod.available, false);
    assert.equal(e2eeMod.source, 'consent_required');
    assert.equal(e2eeMod.reason, 'e2ee_consent_required');
    assert.equal(cap.calls, 0);

    const nonE2eeMod = await generateModuleInsight({
      scriptId: TEST_SCRIPT_ID,
      userId: 'u_audit',
      moduleKey: 'cinema',
      isE2ee: false,
      consentGranted: false,
      fetchImpl: mockFetch,
    });
    assert.equal(nonE2eeMod.available, false);
    assert.equal(nonE2eeMod.source, 'consent_required');
    assert.equal(nonE2eeMod.reason, 'explicit_ai_consent_required');
    assert.equal(cap.calls, 0);
  });

  await test('Test B: Long scene (>3 blocks) & 30-scene late final block reach LLM prompt and report accurate coverage', async () => {
    const longSceneBlocks = [
      { id: 'ls-1', type: 'scene', content: 'INT. HALL - NIGHT' },
      { id: 'ls-2', type: 'action', content: 'Opening line one.' },
      { id: 'ls-3', type: 'dialogue', content: 'Opening line two.' },
      { id: 'ls-4', type: 'action', content: 'Opening line three.' },
      { id: 'ls-5', type: 'dialogue', content: 'Middle line four.' },
      { id: 'ls-6', type: 'action', content: 'Middle line five.' },
      { id: 'ls-7', type: 'dialogue', content: 'LATE_MID_SCENE_SECRET_REVELATION' },
      { id: 'ls-8', type: 'action', content: 'Aftermath line seven.' },
    ];
    const finalSceneBlocks = [
      { id: 'fs-1', type: 'scene', content: 'EXT. CLIFF - DAWN' },
      { id: 'fs-2', type: 'action', content: 'Waves crash below.' },
      { id: 'fs-3', type: 'dialogue', content: 'We waited all night.' },
      { id: 'fs-4', type: 'action', content: 'She opens the letter.' },
      { id: 'fs-5', type: 'dialogue', content: 'FINAL_BLOCK_TWIST_AT_DAWN' },
    ];
    const scenes = Array.from({ length: 30 }, (_, i) => {
      if (i === 14) return { id: 'sc-long-15', number: 15, slugline: 'INT. HALL - NIGHT', blocks: longSceneBlocks };
      if (i === 29) return { id: 'sc-end-30', number: 30, slugline: 'EXT. CLIFF - DAWN', blocks: finalSceneBlocks };
      return {
        id: `sc-lb-${i + 1}`,
        number: i + 1,
        slugline: `INT. ROOM ${i + 1} - DAY`,
        blocks: [
          { id: `lb-${i + 1}-1`, type: 'scene', content: `INT. ROOM ${i + 1} - DAY` },
          { id: `lb-${i + 1}-2`, type: 'action', content: `Beat ${i + 1}.` },
        ],
      };
    });

    const LONG_LATE_ID = 'audit_long_late_30';
    db.scripts.push({ id: LONG_LATE_ID, title: 'Long Late Ending' });
    db.screenplays[LONG_LATE_ID] = { id: LONG_LATE_ID, title: 'Long Late Ending', scenes };

    try {
      const cap = { calls: 0, prompts: [] };
      const res = await generateAiBrief({
        scriptId: LONG_LATE_ID,
        userId: 'u_audit',
        type: 'synopsis',
        consentGranted: true,
        regenerate: true,
        fetchImpl: makeMockFetch(cap),
      });
      assert.equal(res.available, true);
      assert.equal(res.coverage.scenes_represented, 30);
      assert.equal(res.coverage.blocks_processed, res.coverage.blocks_total);
      assert.equal(res.coverage.ending_included, true);
      assert.equal(res.coverage.batches_summarized, res.coverage.batches_total);
      assert.equal(res.coverage.truncated, false);
      assert.equal(res.coverage.coverage_complete, true);
      assert(cap.prompts.some(p => p.includes('LATE_MID_SCENE_SECRET_REVELATION')), 'Late mid-scene block must NOT be dropped');
      assert(cap.prompts[cap.prompts.length - 1].includes('FINAL_BLOCK_TWIST_AT_DAWN'), 'Final synthesis prompt MUST contain final block twist');
    } finally {
      db.scripts = db.scripts.filter(s => s.id !== LONG_LATE_ID);
      delete db.screenplays[LONG_LATE_ID];
    }
  });

  if (prevKey === undefined) delete process.env.SCRIPTORA_LLM_API_KEY;
  else process.env.SCRIPTORA_LLM_API_KEY = prevKey;
  if (prevProv === undefined) delete process.env.SCRIPTORA_LLM_PROVIDER;
  else process.env.SCRIPTORA_LLM_PROVIDER = prevProv;

  await test('Test C: Import toolbar stays in DOM and syncs cleanly across scene switches', () => {
    const emptyScene = [];
    const scene2 = [
      { productionImportable: true, evidenceId: 'ev-s2-a' },
      { productionImportable: true, evidenceId: 'ev-s2-b' },
    ];
    const scene3 = [
      { productionImportable: true, evidenceId: 'ev-s3-a' },
    ];

    // Initial scene has no importable findings
    const s1State = computeImportToolbarState(emptyScene, []);
    assert.equal(s1State.visible, false);
    assert.equal(s1State.importDisabled, true);

    // Switch to scene 2 with importable findings, none selected -> toolbar stays hidden until 1+ selected
    const s2State = computeImportToolbarState(scene2, []);
    assert.equal(s2State.hasImportable, true);
    assert.equal(s2State.visible, false);
    assert.equal(s2State.importableCount, 2);
    assert.equal(s2State.selectAllChecked, false);

    // Select all on scene 2 -> toolbar becomes visible
    const s2All = computeImportToolbarState(scene2, s2State.importableIds);
    assert.equal(s2All.visible, true);
    assert.equal(s2All.selectAllChecked, true);
    assert.equal(s2All.selectedCount, 2);
    assert.equal(s2All.buttonLabel, 'Add 2 to Script Breakdown');

    // Switch to scene 3 -> old scene 2 selections cleared / excluded -> toolbar hides again
    const s3State = computeImportToolbarState(scene3, s2All.selectedIds);
    assert.equal(s3State.selectedCount, 0);
    assert.equal(s3State.importDisabled, true);
    assert.equal(s3State.hasImportable, true);
    assert.equal(s3State.visible, false);

    // Verify DOM always renders #findings-import-toolbar and uses single .onchange bindings
    const ia = fs.readFileSync(path.join(repoRoot, 'frontend/src/screens/individualAnalysis.js'), 'utf8');
    assert(ia.includes('id="findings-import-toolbar"'), 'Import toolbar must always exist in DOM');
    assert(ia.includes('selectAllCb.onchange ='), 'Select all must use single onchange handler to prevent duplicate listeners');
  });

  console.log(`\nALL ${passed} AUDIT CORRECTION TESTS PASSED`);
} finally {
  cleanup();
}
