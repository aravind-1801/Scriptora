import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { analyzeScreenplayDeterministic } from '../../shared/screenplay-core/src/screenplayAnalytics.js';
import { db } from '../app/models/db.js';
import { generateModuleInsight } from '../app/services/rag/aiOrchestrator.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '../..');

let passed = 0;
async function test(name, fn) {
  await fn();
  console.log(`PASS: ${name}`);
  passed++;
}

function makeScenes(count, wordsPerScene = 20) {
  return Array.from({ length: count }, (_, i) => ({
    id: `sm-${i + 1}`,
    number: i + 1,
    slugline: `INT. ROOM ${i + 1} - DAY`,
    blocks: [
      { id: `b-${i + 1}-1`, type: 'scene', content: `INT. ROOM ${i + 1} - DAY` },
      { id: `b-${i + 1}-2`, type: 'action', content: Array(Math.max(1, wordsPerScene - 6)).fill('light').join(' ') },
      { id: `b-${i + 1}-3`, type: 'character', content: i % 2 === 0 ? 'ANANYA' : 'KARTHIK' },
      { id: `b-${i + 1}-4`, type: 'dialogue', content: 'We face the truth together now.' },
    ],
  }));
}

await test('1. Character Distribution handles speaking, zero-dialogue, co-occurrence, and 4-quarter presence', () => {
  const sp = {
    id: 'sp_char_test',
    title: 'Char Test',
    characters: ['SILENT_GUARD'],
    scenes: [
      {
        id: 'c1', number: 1, slugline: 'INT. HALL - DAY',
        blocks: [
          { id: 'cb1', type: 'scene', content: 'INT. HALL - DAY' },
          { id: 'cb2', type: 'character', content: 'MAYA' },
          { id: 'cb3', type: 'dialogue', content: 'One two three four.' },
          { id: 'cb4', type: 'character', content: 'DEV' },
          { id: 'cb5', type: 'dialogue', content: 'Five six.' },
        ],
      },
      {
        id: 'c2', number: 2, slugline: 'EXT. GARDEN - DAY',
        blocks: [
          { id: 'cb6', type: 'scene', content: 'EXT. GARDEN - DAY' },
          { id: 'cb7', type: 'character', content: 'MAYA' },
          { id: 'cb8', type: 'dialogue', content: 'Seven eight nine ten.' },
        ],
      },
    ],
  };
  const out = analyzeScreenplayDeterministic(sp, { script: { id: 'sp_char_test' } });
  assert.equal(out.metrics.speakingCharacters, 2);
  assert.equal(out.metrics.uniqueCharacters, 3);
  const maya = out.metrics.characterDialogueDistribution.find(c => c.name === 'MAYA');
  const dev = out.metrics.characterDialogueDistribution.find(c => c.name === 'DEV');
  const guard = out.metrics.characterDialogueDistribution.find(c => c.name === 'SILENT GUARD');
  assert.equal(maya.dialogueWords, 8);
  assert.equal(dev.dialogueWords, 2);
  assert.equal(maya.sharePct, 80);
  assert.equal(dev.sharePct, 20);
  assert.equal(guard.dialogueWords, 0);
  assert.equal(guard.sharePct, 0);

  const mayaProg = out.telemetry.characterPresenceProgression.find(c => c.name === 'MAYA');
  assert.equal(mayaProg.quartileScenes.reduce((a, b) => a + b, 0), 2);
});

await test('2. Segment Balance sums EXACTLY to total words & scene count for 1, 2, 5, and 12 scenes', () => {
  for (const n of [1, 2, 5, 12]) {
    const sp = { id: `sp_seg_${n}`, title: `Seg ${n}`, scenes: makeScenes(n, 16) };
    const out = analyzeScreenplayDeterministic(sp, { script: { id: `sp_seg_${n}` } });
    const q = out.telemetry.positionalQuartileWords;
    assert.equal(q.q1Words + q.q2Words + q.q3Words + q.q4Words, out.metrics.totalWords, `Words must sum for ${n} scenes`);
    assert.equal(q.q1Scenes + q.q2Scenes + q.q3Scenes + q.q4Scenes, n, `Scene counts must sum for ${n} scenes`);
  }

  // Empty screenplay
  const empty = analyzeScreenplayDeterministic({ id: 'sp_empty', scenes: [] }, { script: { id: 'sp_empty' } });
  assert.equal(empty.telemetry.positionalQuartileWords.totalWords, 0);
  assert.equal(empty.telemetry.positionalQuartileWords.q1Scenes, 0);
});

await test('3. Emotion, Theme, and Cinema enforce consent, pass Context Calibration, and return structured provenance', async () => {
  const sid = 'mod_repair_test_1';
  db.scripts.push({ id: sid, title: 'Tamil Drama', format: 'Feature', industry: 'Tamil / Kollywood', context: { format: 'Feature', industry: 'Tamil / Kollywood' } });
  db.screenplays[sid] = { id: sid, title: 'Tamil Drama', scenes: makeScenes(4, 18) };

  const prevKey = process.env.SCRIPTORA_LLM_API_KEY;
  const prevProv = process.env.SCRIPTORA_LLM_PROVIDER;
  process.env.SCRIPTORA_LLM_API_KEY = 'fake-test-key';
  process.env.SCRIPTORA_LLM_PROVIDER = 'groq';

  try {
    let calls = 0;
    const bodies = [];
    const mockFetch = async (_url, opts) => {
      calls++;
      bodies.push(String(opts?.body || ''));
      return {
        ok: true,
        status: 200,
        async json() {
          return {
            choices: [{
              message: {
                content: JSON.stringify({
                  answer: 'Grounded analysis.',
                  answer_type: 'interpretation',
                  evidence: [],
                  limitations: ['Sample limitation.'],
                }),
              },
            }],
          };
        },
      };
    };

    for (const key of ['emotion', 'theme', 'cinema']) {
      const denied = await generateModuleInsight({ scriptId: sid, userId: 'u1', moduleKey: key, consentGranted: false, fetchImpl: mockFetch });
      assert.equal(denied.available, false);
      assert.equal(denied.source, 'consent_required');
    }
    assert.equal(calls, 0, 'Zero external LLM calls permitted without consent');

    const cin = await generateModuleInsight({ scriptId: sid, userId: 'u1', moduleKey: 'cinema', consentGranted: true, fetchImpl: mockFetch });
    assert.equal(cin.available, true);
    assert.equal(cin.analysis_type, 'llm_assisted_interpretation');
    assert.equal(cin.ml_scoring_available, false);
    assert(bodies[0]?.includes('Tamil / Kollywood'), 'Cinema prompt must include Context Calibration industry');
  } finally {
    db.scripts = db.scripts.filter(s => s.id !== sid);
    delete db.screenplays[sid];
    if (prevKey === undefined) delete process.env.SCRIPTORA_LLM_API_KEY; else process.env.SCRIPTORA_LLM_API_KEY = prevKey;
    if (prevProv === undefined) delete process.env.SCRIPTORA_LLM_PROVIDER; else process.env.SCRIPTORA_LLM_PROVIDER = prevProv;
  }
});

await test('4. attachIndividualAnalysisEvents declares availableChars, auto-loads AI modules with cache & unified consent, and updates #char-q-chart', () => {
  const ia = fs.readFileSync(path.join(repoRoot, 'frontend/src/screens/individualAnalysis.js'), 'utf8');
  const fnBody = ia.slice(ia.indexOf('export function attachIndividualAnalysisEvents'));
  assert(fnBody.includes('const availableChars = getAvailableCharacters(screenplay, analysis);'), 'availableChars MUST be declared inside attachIndividualAnalysisEvents');
  assert(fnBody.includes('ensureUnifiedAiConsent('), 'Must verify unified account-level consent before sending screenplay content');
  assert(fnBody.includes('readCachedAiInsight(') && fnBody.includes('startAutoAiModuleAnalysis('), 'Must read persistent cache and delegate writes to central coordinator');
  assert(fnBody.includes('__scriptoraModuleInsightInFlight'), 'Must guard against duplicate concurrent AI requests');
  assert(!ia.includes('btn-revoke-module-consent'), 'Revoke Consent button must be removed from analysis modules');
  assert(!ia.includes('btn-run-module-insight'), 'Manual Analyze with AI button must be removed in favor of auto-load');
  assert(fnBody.includes("document.getElementById('char-q-chart')"), 'Character selector must update visual 4-quarter chart');

  const sel = fs.readFileSync(path.join(repoRoot, 'frontend/src/screens/individualAnalysisSelector.js'), 'utf8');
  assert(!sel.includes('ML Pending'), 'Selector must not show obsolete ML Pending labels');
  assert(!sel.includes('Not yet supported'), 'Selector must not show obsolete Not yet supported labels');
  assert(sel.includes('Measured') && sel.includes('Positional'), 'Selector must use honest status badges');

  const apiJs = fs.readFileSync(path.join(repoRoot, 'frontend/src/services/api.js'), 'utf8');
  assert(apiJs.includes("reason: 'local_mode'"), 'fetchModuleInsight must return distinct local_mode reason');
});

console.log(`\nALL ${passed} INTELLIGENCE MODULE REPAIR TESTS PASSED`);
