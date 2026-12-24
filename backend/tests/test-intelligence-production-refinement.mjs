import assert from 'node:assert/strict';
import { extractProductionBreakdownDeterministic } from '../../shared/screenplay-core/src/productionExtractor.js';
import { analyzeScreenplayDeterministic } from '../../shared/screenplay-core/src/screenplayAnalytics.js';
import { formatSceneListLabel, formatSceneCountLabel, getProductionCategoryStyle } from '../../frontend/src/utils/productionCategoryStyles.js';
import { generateModuleInsight } from '../app/services/rag/aiOrchestrator.js';
import { db } from '../app/models/db.js';

let passed = 0;
async function test(name, fn) {
  await fn();
  passed += 1;
  console.log(`PASS: ${passed}. ${name}`);
}

const makeMultiSceneScript = (sceneNums) => ({
  id: 'script-consol-test',
  title: 'Consolidation Test',
  scenes: sceneNums.map(n => ({
    id: `scene-${n}`,
    number: n,
    slugline: `INT. SMALL TEMPLE - NIGHT`,
    blocks: [
      { id: `b-${n}-1`, type: 'scene_heading', content: `INT. SMALL TEMPLE - NIGHT` },
      { id: `b-${n}-2`, type: 'action', content: `A blue bike sits near the temple door.` },
      { id: `b-${n}-3`, type: 'character', content: `ANUGRAHA` },
      { id: `b-${n}-4`, type: 'dialogue', content: `We need to finish this before sunrise in scene ${n}.` },
    ],
  })),
});

await test('Screenplay-wide consolidation merges repeated entities across scenes with stable IDs', () => {
  const sp1 = makeMultiSceneScript([2, 4, 5]);
  const sp2 = makeMultiSceneScript([5, 2, 4]); // reordered
  const ex1 = extractProductionBreakdownDeterministic(sp1, 'script-consol-test');
  const ex2 = extractProductionBreakdownDeterministic(sp2, 'script-consol-test');

  const anu1 = ex1.items.filter(i => i.category === 'Cast' && i.name.toUpperCase() === 'ANUGRAHA');
  const anu2 = ex2.items.filter(i => i.category === 'Cast' && i.name.toUpperCase() === 'ANUGRAHA');

  assert.equal(anu1.length, 1, 'ANUGRAHA appearing in 3 scenes must consolidate into 1 Cast entry');
  assert.deepEqual(anu1[0].scenes, [2, 4, 5], 'Consolidated entity must list all scene numbers sorted');
  assert.equal(anu1[0].sceneNumber, 2, 'Legacy sceneNumber must point to earliest scene');
  assert(Array.isArray(anu1[0].evidence) && anu1[0].evidence.length >= 3, 'Must preserve per-scene evidence quotes');
  assert.equal(anu1[0].id, anu2[0].id, 'Entity ID must be stable regardless of scene order');

  const loc1 = ex1.items.filter(i => i.category === 'Locations' && i.name.toUpperCase().includes('SMALL TEMPLE'));
  assert.equal(loc1.length, 1, 'Repeated location must consolidate into 1 Locations entry');
  assert.deepEqual(loc1[0].scenes, [2, 4, 5]);
});

await test('Category style & full-word scene label helpers produce clean labels without abbreviations', () => {
  assert.equal(formatSceneCountLabel(0), '0 scenes');
  assert.equal(formatSceneCountLabel(1), '1 scene');
  assert.equal(formatSceneCountLabel(3), '3 scenes');
  assert.equal(formatSceneListLabel([2]), 'Scene 2');
  assert.equal(formatSceneListLabel([5, 2, 4, 2]), 'Scenes 2, 4, 5');
  assert.equal(formatSceneListLabel([]), 'Scene 1');
  const vehicleStyle = getProductionCategoryStyle('Vehicles');
  assert(vehicleStyle.badgeClass.includes('violet'), 'Vehicles badge should match Production Tools violet color');
});

await test('Deterministic Character Distribution & Segment Balance return valid 0-100 scores', () => {
  const sp = makeMultiSceneScript([1, 2, 3, 4]);
  const out = analyzeScreenplayDeterministic(sp, { script: { id: 'script-consol-test' } });
  assert(typeof out.scores.characterArc === 'number' && out.scores.characterArc >= 20 && out.scores.characterArc <= 90);
  assert(typeof out.scores.storyStructure === 'number' && out.scores.storyStructure >= 20 && out.scores.storyStructure <= 90);
  assert.equal(out.scoreCoverage.evaluatedCount, 7);
});

await test('generateModuleInsight returns backend-validated 0-100 score, score_breakdown, and content_sha256', async () => {
  const sid = 'script-mod-score-test';
  const prevKey = process.env.SCRIPTORA_LLM_API_KEY;
  const prevProv = process.env.SCRIPTORA_LLM_PROVIDER;
  process.env.SCRIPTORA_LLM_API_KEY = 'test-fake-key-for-mock-fetch';
  process.env.SCRIPTORA_LLM_PROVIDER = 'groq';
  db.scripts.push({ id: sid, ownerId: 'u_score', title: 'Score Test', encrypted: false });
  db.screenplays[sid] = makeMultiSceneScript([1, 2, 3, 4]);

  const mockFetch = async () => ({
    ok: true,
    status: 200,
    json: async () => ({
      choices: [{
        message: {
          content: JSON.stringify({
            answer: 'Strong emotional escalation across scenes 1 to 4.',
            evidence: [{ scene_number: 2, quote: 'We need to finish this before sunrise in scene 2.' }],
            limitations: ['Interpretive assessment only.'],
            component_scores: {
              range: 74,
              progression: 82,
              contrast: 68,
              tension_release: 76,
              transitions: 70,
            },
          }),
        },
      }],
    }),
  });

  try {
    const res = await generateModuleInsight({
      scriptId: sid,
      userId: 'u_score',
      moduleKey: 'emotion',
      isE2ee: false,
      consentGranted: true,
      fetchImpl: mockFetch,
    });
    assert.equal(res.available, true);
    assert(typeof res.score === 'number' && res.score >= 0 && res.score <= 100, 'score must be validated 0-100 number');
    assert(res.score_breakdown && typeof res.score_breakdown === 'object', 'score_breakdown must be returned');
    assert(typeof res.content_sha256 === 'string' && res.content_sha256.length >= 8, 'content_sha256 must be returned for caching');
  } finally {
    db.scripts = db.scripts.filter(s => s.id !== sid);
    delete db.screenplays[sid];
    if (prevKey === undefined) delete process.env.SCRIPTORA_LLM_API_KEY; else process.env.SCRIPTORA_LLM_API_KEY = prevKey;
    if (prevProv === undefined) delete process.env.SCRIPTORA_LLM_PROVIDER; else process.env.SCRIPTORA_LLM_PROVIDER = prevProv;
  }
});

console.log(`\nALL ${passed} INTELLIGENCE & PRODUCTION REFINEMENT TESTS PASSED`);
