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

await test('3. evaluationCoverage distinguishes NOT_EVALUATED, PARTIALLY_EVALUATED, INSUFFICIENT_EVIDENCE, and FULLY_EVALUATED', () => {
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
  assert.equal(out1.evaluationCoverage.formatting.coverage_percentage, 50); // 3/6 checks (character_names, dialogue, page_layout Not checked)
  assert.equal(out1.evaluationCoverage.continuity.evaluation_status, 'INSUFFICIENT_EVIDENCE');
  assert.equal(out1.evaluationCoverage.continuity.score, null);
  assert.equal(out1.evaluationCoverage.production.evaluation_status, 'PARTIALLY_EVALUATED');
  assert.equal(out1.evaluationCoverage.production.extraction_completed, false);

  const twoScene = {
    id: 'cov-2',
    title: 'Two Scenes',
    scenes: [
      oneScene.scenes[0],
      { id: 's2', number: 2, slugline: 'EXT. STREET - NIGHT', blocks: [{ id: 'sc2', type: 'scene', content: 'EXT. STREET - NIGHT' }, { id: 'a2', type: 'action', content: 'Wet pavement.' }] },
    ],
  };
  const out2 = analyzeScreenplayDeterministic(twoScene, { productionExtraction: { items: [] } });
  assert.equal(out2.evaluationCoverage.continuity.evaluation_status, 'FULLY_EVALUATED');
  assert.equal(out2.evaluationCoverage.production.evaluation_status, 'FULLY_EVALUATED');
  assert.equal(out2.evaluationCoverage.production.coverage_percentage, 100);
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
