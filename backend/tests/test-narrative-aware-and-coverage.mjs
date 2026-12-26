import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { db } from '../app/models/db.js';
import { detectNarrativeStyle, generateModuleInsight, generateContinuityAudit } from '../app/services/rag/aiOrchestrator.js';
import { AI_CACHE_SCHEMA_VERSION, AI_PROMPT_VERSION } from '../app/services/rag/aiCacheService.js';
import { analyzeScreenplayDeterministic } from '../../shared/screenplay-core/src/screenplayAnalytics.js';
import { analyzeIntelligence } from '../app/services/intelligenceService.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '../..');

let passed = 0;
async function test(name, fn) {
  await fn();
  passed += 1;
  console.log(`PASS: ${passed}. ${name}`);
}

const withMockEnv = async (fn) => {
  const prevKey = process.env.SCRIPTORA_LLM_API_KEY;
  const prevProv = process.env.SCRIPTORA_LLM_PROVIDER;
  process.env.SCRIPTORA_LLM_API_KEY = 'test-fake-key-for-mock-fetch';
  process.env.SCRIPTORA_LLM_PROVIDER = 'groq';
  try {
    await fn();
  } finally {
    if (prevKey === undefined) delete process.env.SCRIPTORA_LLM_API_KEY;
    else process.env.SCRIPTORA_LLM_API_KEY = prevKey;
    if (prevProv === undefined) delete process.env.SCRIPTORA_LLM_PROVIDER;
    else process.env.SCRIPTORA_LLM_PROVIDER = prevProv;
  }
};

await test('1. detectNarrativeStyle classifies dialogue-driven, visually-driven, and insufficient-evidence scripts', () => {
  const dlgScript = {
    scenes: [{
      id: 's1', number: 1, slugline: 'INT. ROOM - DAY',
      blocks: [
        { id: 'b1', type: 'action', content: 'Two chairs face each other.' },
        { id: 'b2', type: 'character', content: 'A' },
        { id: 'b3', type: 'dialogue', content: 'I kept reading the letter every morning wondering whether we chose silence because it felt safer than saying the truth out loud.' },
      ],
    }],
  };
  const visScript = {
    scenes: [
      { id: 's1', number: 1, slugline: 'EXT. RIDGE - DAWN', blocks: [{ id: 'b1', type: 'action', content: 'Cold mist pours over black volcanic stone while a lone lantern swings slowly against the wind and distant birds scatter across the pale valley below.' }] },
      { id: 's2', number: 2, slugline: 'EXT. PATH - DAY', blocks: [{ id: 'b2', type: 'action', content: 'Bootprints sink deep into wet red mud as the hiker climbs past twisted roots.' }] },
    ],
  };
  const tinyScript = { scenes: [{ id: 's1', number: 1, slugline: 'INT. ROOM - DAY', blocks: [{ id: 'b1', type: 'action', content: 'Silence.' }] }] };

  assert.equal(detectNarrativeStyle(dlgScript).primary_style, 'dialogue_driven');
  assert.equal(detectNarrativeStyle(visScript).primary_style, 'visually_driven');
  assert.equal(detectNarrativeStyle(tinyScript).insufficient_evidence, true);
});

await test('2. Emotion/Theme/Cinema process ALL 15 scenes (no 12-scene truncation), inject narrative_style, and recover missing solutions', async () => {
  await withMockEnv(async () => {
    const sid = 'nar-full-15scenes';
    db.scripts.push({ id: sid, ownerId: 'u_nar15', title: 'Full 15 Scene Test', encrypted: false });
    const scenes = Array.from({ length: 15 }, (_, i) => ({
      id: `sc_${i + 1}`,
      number: i + 1,
      slugline: `INT. ROOM ${i + 1} - NIGHT`,
      blocks: [
        { id: `b_${i + 1}_1`, type: 'action', content: 'Rain falls.' },
        { id: `b_${i + 1}_2`, type: 'character', content: 'DEV' },
        { id: `b_${i + 1}_3`, type: 'dialogue', content: `We waited five years to speak honestly in scene ${i + 1}.` },
      ],
    }));
    db.screenplays[sid] = { id: sid, title: 'Full 15 Scene Test', scenes };

    const capturedSystem = [];
    const capturedUser = [];
    const mockFetch = async (_url, init) => {
      const body = JSON.parse(init?.body || '{}');
      const sys = String(body?.messages?.find(m => m.role === 'system')?.content || '');
      const usr = String(body?.messages?.find(m => m.role === 'user')?.content || '');
      capturedSystem.push(sys);
      capturedUser.push(usr);
      if (sys.includes('SCRIPTORA Script Coach')) {
        return {
          ok: true, status: 200,
          json: async () => ({
            choices: [{ message: { content: JSON.stringify({ solution: 'Add a quiet beat showing Dev looking away before speaking.', scene_id: 'sc_15', block_id: 'b_15_3' }) } }],
          }),
        };
      }
      return {
        ok: true, status: 200,
        json: async () => ({
          choices: [{
            message: {
              content: JSON.stringify({
                answer: 'Dialogue carries strong restrained emotion.',
                answer_type: 'interpretation',
                evidence: [{ scene_id: 'sc_15', scene_number: 15, quote: 'We waited five years to speak honestly in scene 15.', reason: 'Finale.' }],
                limitations: ['The conflict resolves verbally in Scene 15 without showing how it changes Dev afterward.'],
                solutions: [],
                component_scores: { range: 76, progression: 74, contrast: 78, tension_release: 72, transitions: 75 },
              }),
            },
          }],
        }),
      };
    };

    try {
      const res = await generateModuleInsight({ scriptId: sid, userId: 'u_nar15', moduleKey: 'emotion', consentGranted: true, bypassCache: true, fetchImpl: mockFetch });
      assert.equal(res.available, true);
      assert.ok(capturedUser[0].includes('scene_id=sc_15'), 'Final Scene 15 MUST be sent to AI (no 12-scene truncation)');
      assert.equal(res.processing_manifest.total_expected_scenes, 15);
      assert.equal(res.processing_manifest.processed_scene_ids.length, 15);
      assert.equal(res.processing_manifest.coverage_percentage, 100);
      assert.equal(res.narrative_style.primary_style, 'dialogue_driven');
      assert.ok(capturedSystem[0].includes('Detected Narrative Style: dialogue_driven'));
      assert.equal(res.solutions.length, 1);
      assert.equal(res.solutions[0].scene_id, 'sc_15');
      assert.deepEqual(res.solutions[0].block_ids, ['b_15_3']);
    } finally {
      db.scripts = db.scripts.filter(s => s.id !== sid);
      delete db.screenplays[sid];
    }
  });
});

await test('3. Deterministic coverage achieves 100% via intelligenceService (no hardcoded 88, no future-ML penalty, EXPORT_ONLY page_layout)', () => {
  const sid = 'det-full-cov';
  db.scripts.push({ id: sid, ownerId: 'u_det', title: 'Full Det Cov', encrypted: false });
  db.screenplays[sid] = {
    id: sid,
    title: 'Full Det Cov',
    scenes: [
      {
        id: 's1', number: 1, slugline: 'INT. CAFE - DAY',
        blocks: [
          { id: 'sc1', type: 'scene', content: 'INT. CAFE - DAY' },
          { id: 'a1', type: 'action', content: 'Quiet morning light falls over the wooden table.' },
          { id: 'c1', type: 'character', content: 'MAYA' },
          { id: 'd1', type: 'dialogue', content: 'We should leave before noon.' },
        ],
      },
      {
        id: 's2', number: 2, slugline: 'EXT. STREET - NIGHT',
        blocks: [
          { id: 'sc2', type: 'scene', content: 'EXT. STREET - NIGHT' },
          { id: 'a2', type: 'action', content: 'Wet pavement reflects a passing car.' },
          { id: 'c2', type: 'character', content: 'ARJUN' },
          { id: 'd2', type: 'dialogue', content: 'Wait for me by the bridge.' },
        ],
      },
    ],
  };

  try {
    const out = analyzeIntelligence(sid, { force: true });
    // Formatting: all 5 live applicable checks ran -> 100% coverage; page_layout explicitly EXPORT_ONLY
    assert.equal(out.evaluationCoverage.formatting.evaluation_status, 'FULLY_EVALUATED');
    assert.equal(out.evaluationCoverage.formatting.coverage_percentage, 100);
    assert.equal(out.formatting.checks.find(c => c.id === 'page_layout')?.applicability, 'EXPORT_ONLY');

    // Continuity: 3 deterministic dimensions evaluated, story_action honestly requires full-screenplay AI Continuity Audit
    assert.equal(out.evaluationCoverage.continuity.evaluation_status, 'PARTIALLY_EVALUATED');
    assert.equal(out.evaluationCoverage.continuity.coverage_percentage, 75);
    assert.equal(out.evaluationCoverage.continuity.dimensions.story_action, 'NOT_EVALUATED');
    assert.equal(out.evaluationCoverage.continuity.dimension_records.story_action.method, 'ai_continuity_audit_required');
    assert.equal(out.scores.continuity, null, 'Partial 3/4 deterministic continuity MUST return null (never 100 while story_action is NOT_EVALUATED)');

    // Production: intelligenceService passes completed extraction -> Breakdown Readiness assessed; Schedule/Budget remain NOT_ASSESSED until estimates exist
    assert.equal(out.evaluationCoverage.production.evaluation_status, 'FULLY_EVALUATED');
    assert.equal(out.evaluationCoverage.production.coverage_percentage, 100);
    assert.equal(out.evaluationCoverage.production.extraction_completed, true);
    assert.equal(out.productionFeasibility.dimensions.breakdown.status, 'ASSESSED');
    assert.equal(out.productionFeasibility.dimensions.schedule.status, 'NOT_ASSESSED');
    assert.equal(out.productionFeasibility.dimensions.budget.status, 'NOT_ASSESSED');
    assert.equal(out.productionFeasibility.coverageLabel, 'Breakdown readiness only');

    // Dialogue with real findings MUST deduct from score (never blindly award 100)
    const longDlgSp = {
      id: 'dlg-pen', title: 'Long Dialogue Test',
      scenes: [{
        id: 'sc_1', number: 1, slugline: 'INT. ROOM - DAY',
        blocks: [
          { id: 'c1', type: 'character', content: 'AARAV' },
          { id: 'd1', type: 'dialogue', content: 'One two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen twenty twentyone twentytwo twentythree twentyfour twentyfive twentysix twentyseven twentyeight twentynine thirty thirtyone thirtytwo thirtythree thirtyfour thirtyfive thirtysix thirtyseven!' },
        ],
      }],
    };
    const longDlgOut = analyzeScreenplayDeterministic(longDlgSp);
    assert.ok(longDlgOut.dialogueIssues.length >= 1, 'Expected real dialogue issue on 37-word speech');
    assert.ok(longDlgOut.scores.dialogue < 100, `Dialogue with genuine findings must score < 100, got ${longDlgOut.scores.dialogue}`);

    // Production constraints — explicit estimates drive Schedule & Budget Fit without invented baselines
    const oneInputOnly = analyzeScreenplayDeterministic(longDlgSp, {
      productionExtraction: {
        status: 'completed', items: [], byCategory: {},
        constraints: { shootDays: 3, budgetInr: null },
      },
    });
    assert.equal(oneInputOnly.productionFeasibility.dimensions.schedule.status, 'NOT_ASSESSED', 'Missing estimatedRequiredDays keeps Schedule NOT_ASSESSED');
    assert.equal(oneInputOnly.productionFeasibility.dimensions.budget.status, 'NOT_ASSESSED', 'Missing estimatedTotalCostInr keeps Budget NOT_ASSESSED');

    const shortZeroBudget = analyzeScreenplayDeterministic(longDlgSp, {
      context: { format: 'Short' },
      productionExtraction: {
        status: 'completed', items: [], byCategory: {},
        constraints: { shootDays: 2, budgetInr: 0, estimatedRequiredDays: 2, estimatedTotalCostInr: 0 },
      },
    });
    assert.ok(typeof shortZeroBudget.scores.production === 'number' && shortZeroBudget.scores.production < 100, 'Short Film ₹0 budget must be accepted cleanly and score < 100');

    const tightProd = analyzeScreenplayDeterministic(longDlgSp, {
      productionExtraction: {
        status: 'completed',
        items: [{ id: 'p1', category: 'Vehicles', name: 'Car', status: 'Confirmed' }],
        byCategory: { Vehicles: 1 },
        constraints: { shootDays: 1, budgetInr: 10000, estimatedRequiredDays: 4, estimatedTotalCostInr: 100000 },
      },
    });
    const comfortProd = analyzeScreenplayDeterministic(longDlgSp, {
      productionExtraction: {
        status: 'completed',
        items: [{ id: 'p1', category: 'Vehicles', name: 'Car', status: 'Confirmed' }],
        byCategory: { Vehicles: 1 },
        constraints: { shootDays: 10, budgetInr: 500000, estimatedRequiredDays: 4, estimatedTotalCostInr: 100000 },
      },
    });
    assert.ok(tightProd.scores.production < comfortProd.scores.production, `Tight constraints (${tightProd.scores.production}) must score below comfortable constraints (${comfortProd.scores.production})`);

    // Character Presence & Segment Balance: full deterministic scope -> 100% (no future ML missing-half penalty!)
    assert.equal(out.evaluationCoverage.characterArc.evaluation_status, 'FULLY_EVALUATED');
    assert.equal(out.evaluationCoverage.characterArc.coverage_percentage, 100);
    assert.equal(out.evaluationCoverage.storyStructure.evaluation_status, 'FULLY_EVALUATED');
    assert.equal(out.evaluationCoverage.storyStructure.coverage_percentage, 100);

    // Authoritative processing manifest
    assert.equal(out.processingManifest.scene_coverage_percentage, 100);
    assert.equal(out.processingManifest.final_status, 'COMPLETED');
  } finally {
    db.scripts = db.scripts.filter(s => s.id !== sid);
    delete db.screenplays[sid];
  }
});

await test('3b. Failed or unmarked production extraction cannot claim FULLY_EVALUATED', () => {
  const sp = {
    id: 'prod-fail', title: 'Prod Fail',
    scenes: [{ id: 's1', number: 1, slugline: 'INT. ROOM - DAY', blocks: [{ id: 'sc', type: 'scene', content: 'INT. ROOM - DAY' }] }],
  };
  assert.equal(analyzeScreenplayDeterministic(sp, { productionExtraction: { items: [] } }).evaluationCoverage.production.extraction_status_code, 'NOT_RUN');
  assert.equal(analyzeScreenplayDeterministic(sp, { productionExtraction: { items: [] } }).scores.production, null, 'Unrun production extraction must NOT return a score');
  assert.equal(analyzeScreenplayDeterministic(sp, { productionExtraction: { status: 'failed', items: [] } }).evaluationCoverage.production.extraction_status_code, 'FAILED');
  assert.equal(analyzeScreenplayDeterministic(sp, { productionExtraction: { status: 'failed', items: [] } }).scores.production, null, 'Failed production extraction must NOT return a score');
  assert.equal(analyzeScreenplayDeterministic(sp, { productionExtraction: { status: 'partial', items: [] } }).evaluationCoverage.production.extraction_status_code, 'PARTIAL');
  assert.equal(analyzeScreenplayDeterministic(sp, { productionExtraction: { status: 'partial', items: [] } }).scores.production, null, 'Partial production extraction must NOT return a score');
  assert.equal(analyzeScreenplayDeterministic(sp, { productionExtraction: { status: 'completed', items: [] } }).evaluationCoverage.production.extraction_status_code, 'COMPLETED_EMPTY');

  // Verify dialogueEvidence preserves all >30 blocks, extensions, CONT'D, parentheticals, dual dialogue, and blockIds
  const bigSp = {
    id: 'dlg-35', title: 'Big Dialogue Script',
    scenes: Array.from({ length: 35 }, (_, i) => ({
      id: `sc_${i + 1}`, number: i + 1, slugline: `INT. HALL ${i + 1} - DAY`,
      blocks: [
        { id: `ch_${i + 1}`, type: 'character', content: i % 3 === 0 ? "ANANYA (V.O.) (CONT'D)" : 'ROHAN' },
        ...(i % 2 === 0 ? [{ id: `pr_${i + 1}`, type: 'parenthetical', content: '(softly)' }] : []),
        { id: `dl_${i + 1}`, type: i % 5 === 0 ? 'dual' : 'dialogue', content: `Exact dialogue line ${i + 1}.` },
      ],
    })),
  };
  const bigOut = analyzeScreenplayDeterministic(bigSp);
  assert.equal(bigOut.dialogueEvidence.length, 35, 'All 35 dialogue blocks must be retained without truncation');
  assert.equal(bigOut.dialogueEvidence[0].blockId, 'dl_1');
  assert.equal(bigOut.dialogueEvidence[0].speaker, 'ANANYA');
  assert.equal(bigOut.dialogueEvidence[0].extension, 'V.O.');
  assert.equal(bigOut.dialogueEvidence[0].isContinued, true);
  assert.equal(bigOut.dialogueEvidence[0].isDualDialogue, true);
  assert.equal(bigOut.dialogueEvidence[0].parenthetical, '(softly)');
  assert.equal(bigOut.dialogueIssues.length, 0, 'Short clean dialogue lines must produce zero fabricated findings');
});

await test('4. Critical threshold (< 40 unrounded) flags Emotion, Theme, and Continuity; null component scores never coerced to 0', async () => {
  await withMockEnv(async () => {
    const sid = 'crit-threshold-test';
    db.scripts.push({ id: sid, ownerId: 'u_crit', title: 'Crit Test', encrypted: false });
    db.screenplays[sid] = {
      id: sid,
      title: 'Crit Test',
      scenes: [{ id: 'sc_1', number: 1, slugline: 'INT. ROOM - DAY', blocks: [{ id: 'b1', type: 'action', content: 'Quiet room with soft morning light.' }] }],
    };
    const mockCrit = async () => ({
      ok: true, status: 200,
      json: async () => ({
        choices: [{
          message: {
            content: JSON.stringify({
              answer: 'Pervasive emotional flatness supported by evidence.',
              evidence: [{ scene_id: 'sc_1', scene_number: 1, block_ids: ['b1'], quote: 'Quiet room with soft morning light.', reason: 'Static.' }],
              limitations: [],
              solutions: [],
              // Average = (39 + 40) / 2 = 39.5 -> rounds to 40, MUST still trigger is_critical = true!
              component_scores: { range: 39, progression: 40, contrast: null, tension_release: '', transitions: false },
            }),
          },
        }],
      }),
    });
    try {
      const res = await generateModuleInsight({ scriptId: sid, userId: 'u_crit', moduleKey: 'emotion', consentGranted: true, bypassCache: true, fetchImpl: mockCrit });
      assert.equal(res.raw_score, 39.5);
      assert.equal(res.score, 40);
      assert.equal(res.is_critical, true, 'Raw score 39.5 MUST trigger is_critical=true (never round up to hide critical warning!)');
      assert.equal(res.score_coverage.evaluated_components, 2);
      assert.equal(res.score_coverage.total_components, 5);
    } finally {
      db.scripts = db.scripts.filter(s => s.id !== sid);
      delete db.screenplays[sid];
    }
  });
});

await test('5. generateContinuityAudit processes all 4 dimensions, validates multi-scene evidence, and rejects fabricated quotes', async () => {
  await withMockEnv(async () => {
    const sid = 'cont-audit-test';
    db.scripts.push({ id: sid, ownerId: 'u_ca', title: 'Cont Audit Test', encrypted: false });
    db.screenplays[sid] = {
      id: sid,
      title: 'Cont Audit Test',
      scenes: [
        { id: 'sc_1', number: 1, slugline: 'INT. LAB - DAY', blocks: [{ id: 'b1', type: 'action', content: 'Arjun wears a torn blue jacket and locks the door.' }] },
        { id: 'sc_2', number: 2, slugline: 'EXT. ROOF - NIGHT', blocks: [{ id: 'b2', type: 'action', content: 'Arjun steps outside wearing a spotless white coat.' }] },
      ],
    };
    const mockFetch = async () => ({
      ok: true, status: 200,
      json: async () => ({
        choices: [{
          message: {
            content: JSON.stringify({
              summary: 'One wardrobe continuity issue detected between Scenes 1 and 2.',
              dimensions_evaluated: ['character', 'location', 'time', 'story_action'],
              findings: [
                {
                  finding_id: 'cont_1',
                  category: 'story_action',
                  severity: 'WARNING',
                  explanation: 'Jacket changes abruptly from torn blue to spotless white.',
                  why_it_matters: 'Confuses physical continuity across consecutive scenes.',
                  suggestion: 'Add a brief beat explaining the wardrobe change.',
                  evidence: [
                    { scene_id: 'sc_1', scene_number: 1, block_id: 'b1', quote: 'Arjun wears a torn blue jacket and locks the door.' },
                    { scene_id: 'sc_2', scene_number: 2, block_id: 'b2', quote: 'Arjun steps outside wearing a spotless white coat.' },
                  ],
                },
                {
                  finding_id: 'cont_bad',
                  category: 'character',
                  severity: 'ERROR',
                  explanation: 'Fake quote should be rejected.',
                  evidence: [{ scene_id: 'sc_1', scene_number: 1, block_id: 'b1', quote: 'Fabricated sentence not in script.' }],
                },
              ],
            }),
          },
        }],
      }),
    });
    try {
      const res = await generateContinuityAudit({ scriptId: sid, userId: 'u_ca', consentGranted: true, bypassCache: true, fetchImpl: mockFetch });
      assert.equal(res.available, true);
      assert.deepEqual(res.dimensions_evaluated, ['character', 'location', 'time', 'story_action']);
      assert.equal(res.findings.length, 1);
      assert.equal(res.rejected_findings.length, 1);
      assert.deepEqual(res.findings[0].scene_numbers, [1, 2]);
      assert.equal(res.score, 92); // 4×24 = 96 rubric: 96 - 4 warning = 92
      assert.equal(res.processing_manifest.coverage_percentage, 100);
      assert.equal(res.processing_manifest.total_expected_scenes, 2);
    } finally {
      db.scripts = db.scripts.filter(s => s.id !== sid);
      delete db.screenplays[sid];
    }
  });
});

await test('6. Schema versions bumped to 6.0.0 and technical citation notice stays removed from writer UI', () => {
  assert.equal(AI_CACHE_SCHEMA_VERSION, '6.0.0');
  assert.equal(AI_PROMPT_VERSION, '5.0.0');
  const ia = fs.readFileSync(path.join(repoRoot, 'frontend/src/screens/individualAnalysis.js'), 'utf8');
  assert.ok(!ia.includes('data-verification-notice="true"'));
  const feCache = fs.readFileSync(path.join(repoRoot, 'frontend/src/utils/aiInsightCache.js'), 'utf8');
  assert.ok(feCache.includes("CACHE_SCHEMA_VERSION = '7.0.0'"));
});

console.log(`\nALL ${passed} COMPLETE COVERAGE & EVIDENCE SCORING TESTS PASSED.`);
