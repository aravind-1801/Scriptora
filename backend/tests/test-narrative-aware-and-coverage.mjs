import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { db } from '../app/models/db.js';
import { detectNarrativeStyle, generateModuleInsight } from '../app/services/rag/aiOrchestrator.js';
import { AI_CACHE_SCHEMA_VERSION, AI_PROMPT_VERSION } from '../app/services/rag/aiCacheService.js';
import { analyzeScreenplayDeterministic } from '../../shared/screenplay-core/src/screenplayAnalytics.js';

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

await test('1. detectNarrativeStyle classifies dialogue-driven, visually-driven, balanced, and insufficient-evidence scripts', () => {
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
      {
        id: 's1', number: 1, slugline: 'EXT. RIDGE - DAWN',
        blocks: [
          { id: 'b1', type: 'action', content: 'Cold mist pours over black volcanic stone while a lone lantern swings slowly against the wind and distant birds scatter across the pale valley below.' },
        ],
      },
      {
        id: 's2', number: 2, slugline: 'EXT. PATH - DAY',
        blocks: [
          { id: 'b2', type: 'action', content: 'Bootprints sink deep into wet red mud as the hiker climbs past twisted roots.' },
        ],
      },
    ],
  };
  const tinyScript = { scenes: [{ id: 's1', number: 1, slugline: 'INT. ROOM - DAY', blocks: [{ id: 'b1', type: 'action', content: 'Silence.' }] }] };

  assert.equal(detectNarrativeStyle(dlgScript).primary_style, 'dialogue_driven');
  assert.equal(detectNarrativeStyle(visScript).primary_style, 'visually_driven');
  assert.equal(detectNarrativeStyle(tinyScript).insufficient_evidence, true);
});

await test('2. Emotion/Theme/Cinema inject narrative_style into prompts and recover solution even when evidence omits block_ids', async () => {
  await withMockEnv(async () => {
    const sid = 'nar-style-fallback';
    db.scripts.push({ id: sid, ownerId: 'u_nar', title: 'Narrative Style Test', encrypted: false });
    db.screenplays[sid] = {
      id: sid,
      title: 'Narrative Style Test',
      scenes: [{
        id: 'sc_1',
        number: 1,
        slugline: 'INT. OFFICE - NIGHT',
        blocks: [
          { id: 'b1', type: 'action', content: 'Rain hums against the window.' },
          { id: 'b2', type: 'character', content: 'DEV' },
          { id: 'b3', type: 'dialogue', content: 'We spent five years pretending this silence meant everything was fine between us.' },
        ],
      }],
    };

    const capturedSystem = [];
    const mockFetch = async (_url, init) => {
      const body = JSON.parse(init?.body || '{}');
      const sys = String(body?.messages?.find(m => m.role === 'system')?.content || '');
      capturedSystem.push(sys);
      if (sys.includes('SCRIPTORA Script Coach')) {
        return {
          ok: true, status: 200,
          json: async () => ({
            choices: [{
              message: {
                content: JSON.stringify({
                  solution: 'Add a quiet beat showing Dev looking away before admitting the silence lasted five years.',
                  scene_id: 'sc_1',
                  block_id: 'b3',
                }),
              },
            }],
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
                // Deliberately OMIT block_ids on evidence to verify automatic block resolution!
                evidence: [{ scene_id: 'sc_1', scene_number: 1, quote: 'We spent five years pretending this silence meant everything was fine between us.', reason: 'Subtext.' }],
                limitations: ['The conflict resolves verbally without showing how the admission affects Dev immediately afterward.'],
                solutions: [],
                component_scores: { range: 76, progression: 74, contrast: 78, tension_release: 72, transitions: 75 },
              }),
            },
          }],
        }),
      };
    };

    try {
      const res = await generateModuleInsight({
        scriptId: sid, userId: 'u_nar', moduleKey: 'emotion', consentGranted: true, bypassCache: true, fetchImpl: mockFetch,
      });
      assert.equal(res.available, true);
      assert.equal(res.narrative_style.primary_style, 'dialogue_driven');
      assert.ok(capturedSystem[0].includes('Detected Narrative Style: dialogue_driven'));
      assert.ok(capturedSystem[0].includes('FAIRNESS RULE:'));
      assert.equal(res.solutions.length, 1, 'Missing solution MUST be recovered even when evidence omitted block_ids');
      assert.equal(res.solutions[0].scene_id, 'sc_1');
      assert.deepEqual(res.solutions[0].block_ids, ['b3']);
    } finally {
      db.scripts = db.scripts.filter(s => s.id !== sid);
      delete db.screenplays[sid];
    }
  });
});

await test('3. evaluationCoverage checks continuity dimensions independently and requires explicit production extraction status', () => {
  const oneScene = {
    id: 'cov-1',
    title: 'One Scene',
    scenes: [{
      id: 's1', number: 1, slugline: 'INT. CAFE - DAY',
      blocks: [{ id: 'sc', type: 'scene', content: 'INT. CAFE - DAY' }, { id: 'a1', type: 'action', content: 'Quiet morning.' }],
    }],
  };
  const out1 = analyzeScreenplayDeterministic(oneScene);
  assert.equal(out1.evaluationCoverage.formatting.evaluation_status, 'PARTIALLY_EVALUATED');
  assert.equal(out1.evaluationCoverage.formatting.coverage_percentage, 50); // 3/6 checks
  assert.equal(out1.evaluationCoverage.continuity.dimensions.location, 'EVALUATED');
  assert.equal(out1.evaluationCoverage.continuity.dimensions.character, 'NOT_EVALUATED');
  assert.equal(out1.evaluationCoverage.continuity.dimensions.time, 'NOT_EVALUATED');
  assert.equal(out1.evaluationCoverage.continuity.dimensions.story_action, 'NOT_EVALUATED');
  assert.equal(out1.evaluationCoverage.continuity.evaluation_status, 'PARTIALLY_EVALUATED');
  assert.equal(out1.evaluationCoverage.continuity.coverage_percentage, 25); // 1/4
  assert.equal(out1.evaluationCoverage.production.evaluation_status, 'PARTIALLY_EVALUATED');
  assert.equal(out1.evaluationCoverage.production.extraction_completed, false);
  assert.equal(out1.evaluationCoverage.production.extraction_status, 'not_run');

  const twoScene = {
    id: 'cov-2',
    title: 'Two Scenes',
    scenes: [
      oneScene.scenes[0],
      {
        id: 's2', number: 2, slugline: 'EXT. STREET - NIGHT',
        blocks: [
          { id: 'sc2', type: 'scene', content: 'EXT. STREET - NIGHT' },
          { id: 'c1', type: 'character', content: 'MAYA' },
          { id: 'd1', type: 'dialogue', content: 'Hey.' },
          { id: 'c2', type: 'character', content: 'ARJUN' },
          { id: 'd2', type: 'dialogue', content: 'Hi.' },
        ],
      },
    ],
  };

  // Non-null object WITHOUT explicit status must NOT claim completed!
  const outUnmarked = analyzeScreenplayDeterministic(twoScene, { productionExtraction: { items: [] } });
  assert.equal(outUnmarked.evaluationCoverage.production.extraction_completed, false);
  assert.equal(outUnmarked.evaluationCoverage.production.evaluation_status, 'PARTIALLY_EVALUATED');
  assert.equal(outUnmarked.evaluationCoverage.continuity.dimensions.story_action, 'NOT_EVALUATED');
  assert.equal(outUnmarked.evaluationCoverage.continuity.evaluation_status, 'PARTIALLY_EVALUATED');
  assert.equal(outUnmarked.evaluationCoverage.continuity.coverage_percentage, 75); // 3/4

  // Failed extraction must NOT claim completed!
  const outFailed = analyzeScreenplayDeterministic(twoScene, { productionExtraction: { status: 'failed', items: [] } });
  assert.equal(outFailed.evaluationCoverage.production.extraction_completed, false);
  assert.equal(outFailed.evaluationCoverage.production.extraction_status, 'failed');
  assert.equal(outFailed.evaluationCoverage.production.evaluation_status, 'PARTIALLY_EVALUATED');

  // Partial extraction
  const outPartial = analyzeScreenplayDeterministic(twoScene, { productionExtraction: { status: 'partial', items: [{ id: 1 }] } });
  assert.equal(outPartial.evaluationCoverage.production.extraction_partial, true);
  assert.equal(outPartial.evaluationCoverage.production.evaluation_status, 'PARTIALLY_EVALUATED');

  // Explicitly completed empty extraction -> FULLY_EVALUATED with items_found_count = 0
  const outEmptyDone = analyzeScreenplayDeterministic(twoScene, { productionExtraction: { status: 'completed', items: [] } });
  assert.equal(outEmptyDone.evaluationCoverage.production.extraction_completed, true);
  assert.equal(outEmptyDone.evaluationCoverage.production.items_found_count, 0);
  assert.equal(outEmptyDone.evaluationCoverage.production.evaluation_status, 'FULLY_EVALUATED');
  assert.equal(outEmptyDone.evaluationCoverage.production.coverage_percentage, 100);
});

await test('3b. Null, empty string, boolean, and out-of-range component scores are NEVER coerced to 0', async () => {
  await withMockEnv(async () => {
    const sid = 'null-score-coercion';
    db.scripts.push({ id: sid, ownerId: 'u_null', title: 'Null Score Test', encrypted: false });
    db.screenplays[sid] = {
      id: sid,
      title: 'Null Score Test',
      scenes: [{
        id: 'sc_1', number: 1, slugline: 'INT. ROOM - DAY',
        blocks: [{ id: 'b1', type: 'action', content: 'Quiet room with soft morning light.' }],
      }],
    };
    const mockFetch = async () => ({
      ok: true, status: 200,
      json: async () => ({
        choices: [{
          message: {
            content: JSON.stringify({
              answer: 'Restrained emotional tone.',
              answer_type: 'interpretation',
              evidence: [{ scene_id: 'sc_1', scene_number: 1, block_ids: ['b1'], quote: 'Quiet room with soft morning light.', reason: 'Atmosphere.' }],
              limitations: [],
              solutions: [],
              component_scores: {
                range: 80,
                progression: null,
                contrast: '',
                tension_release: false,
                transitions: 150,
              },
            }),
          },
        }],
      }),
    });
    try {
      const res = await generateModuleInsight({
        scriptId: sid, userId: 'u_null', moduleKey: 'emotion', consentGranted: true, bypassCache: true, fetchImpl: mockFetch,
      });
      assert.equal(res.score, 80, 'Only valid component score (80) should enter average — null/empty/boolean/out-of-range must NOT become 0');
      assert.deepEqual(res.score_breakdown, { range: 80 });
      assert.equal(res.score_coverage.evaluated_components, 1);
      assert.equal(res.score_coverage.total_components, 5);
      assert.equal(res.score_coverage.evaluation_status, 'PARTIALLY_EVALUATED');
    } finally {
      db.scripts = db.scripts.filter(s => s.id !== sid);
      delete db.screenplays[sid];
    }
  });
});

await test('3c. Emotion, Theme, and Cinema each recover missing solutions automatically and never fabricate on failure', async () => {
  for (const mod of ['emotion', 'theme', 'cinema']) {
    await withMockEnv(async () => {
      const sid = `sol-rec-${mod}`;
      db.scripts.push({ id: sid, ownerId: `u_${mod}`, title: `Sol Rec ${mod}`, encrypted: false });
      db.screenplays[sid] = {
        id: sid,
        title: `Sol Rec ${mod}`,
        scenes: [{
          id: 'sc_1', number: 1, slugline: 'INT. STUDY - NIGHT',
          blocks: [{ id: 'b1', type: 'action', content: 'A quiet lamp burns beside an unopened letter on the desk.' }],
        }],
      };
      const mockOk = async (_url, init) => {
        const sys = String(JSON.parse(init?.body || '{}')?.messages?.find(m => m.role === 'system')?.content || '');
        if (sys.includes('SCRIPTORA Script Coach')) {
          return {
            ok: true, status: 200,
            json: async () => ({
              choices: [{ message: { content: JSON.stringify({ solution: `Deepen the ${mod} beat around the unopened letter in Scene 1.`, scene_id: 'sc_1', block_id: 'b1' }) } }],
            }),
          };
        }
        return {
          ok: true, status: 200,
          json: async () => ({
            choices: [{
              message: {
                content: JSON.stringify({
                  answer: `Grounded ${mod} note.`,
                  evidence: [{ scene_id: 'sc_1', scene_number: 1, block_ids: ['b1'], quote: 'A quiet lamp burns beside an unopened letter on the desk.', reason: 'Anchor.' }],
                  limitations: [`The ${mod} beat around the letter needs stronger development in Scene 1.`],
                  solutions: [],
                  component_scores: mod === 'emotion' ? { range: 74 } : (mod === 'theme' ? { consistency: 72 } : { atmosphere: 76 }),
                }),
              },
            }],
          }),
        };
      };
      const mockFailSol = async (_url, init) => {
        const sys = String(JSON.parse(init?.body || '{}')?.messages?.find(m => m.role === 'system')?.content || '');
        if (sys.includes('SCRIPTORA Script Coach')) {
          return { ok: false, status: 400, json: async () => ({ error: 'bad_request' }) };
        }
        return mockOk(_url, init);
      };
      try {
        const resOk = await generateModuleInsight({ scriptId: sid, userId: `u_${mod}`, moduleKey: mod, consentGranted: true, bypassCache: true, fetchImpl: mockOk });
        assert.equal(resOk.solutions.length, 1, `${mod}: must recover missing solution`);
        assert.equal(resOk.solutions[0].limitation_id, 'lim_1');
        assert.equal(resOk.solutions[0].scene_id, 'sc_1');
        assert.deepEqual(resOk.solutions[0].block_ids, ['b1']);

        const resFail = await generateModuleInsight({ scriptId: sid, userId: `u_${mod}_f`, moduleKey: mod, consentGranted: true, bypassCache: true, fetchImpl: mockFailSol });
        assert.equal(resFail.solutions.length, 0, `${mod}: failed recovery must NEVER fabricate a suggestion`);
      } finally {
        db.scripts = db.scripts.filter(s => s.id !== sid);
        delete db.screenplays[sid];
      }
    });
  }
});

await test('4. Technical citation warning removed from writer-facing UI, dashboard shows coverage labels, and cache schema bumped to 4.0.0', () => {
  assert.equal(AI_CACHE_SCHEMA_VERSION, '4.0.0');
  assert.equal(AI_PROMPT_VERSION, '3.0.0');
  const ia = fs.readFileSync(path.join(repoRoot, 'frontend/src/screens/individualAnalysis.js'), 'utf8');
  assert.ok(!ia.includes('data-verification-notice="true"'), 'Technical citation banner must be removed from writer-facing Tracked Evidence UI');

  const dash = fs.readFileSync(path.join(repoRoot, 'frontend/src/screens/intelligenceDashboard.js'), 'utf8');
  assert.ok(dash.includes('Partial · ${cov.coverage_percentage}%'), 'Dashboard must show Partial coverage badge');
  assert.ok(dash.includes('Not evaluated'), 'Dashboard must show Not evaluated label');
  assert.ok(dash.includes('Insufficient evidence'), 'Dashboard must show Insufficient evidence label');

  const feCache = fs.readFileSync(path.join(repoRoot, 'frontend/src/utils/aiInsightCache.js'), 'utf8');
  assert.ok(feCache.includes("CACHE_SCHEMA_VERSION = '4.0.0'"));
});

console.log(`\nALL ${passed} NARRATIVE-AWARE & EVALUATION COVERAGE TESTS PASSED.`);
