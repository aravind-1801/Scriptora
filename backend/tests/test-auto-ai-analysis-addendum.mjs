import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { db } from '../app/models/db.js';
import { generateModuleInsight } from '../app/services/rag/aiOrchestrator.js';
import { clearMemoryAiCacheForTest } from '../app/services/rag/aiCacheService.js';
import {
  startAutoAiModuleAnalysis,
  getAutoAiModuleStatus,
  clearAutoAiStatusForTest,
} from '../../frontend/src/utils/autoAiAnalysisRunner.js';
import { readCachedAiInsight } from '../../frontend/src/utils/aiInsightCache.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '../..');

const memStore = new Map();
globalThis.localStorage = {
  getItem: (k) => (memStore.has(k) ? memStore.get(k) : null),
  setItem: (k, v) => memStore.set(k, String(v)),
  removeItem: (k) => memStore.delete(k),
  clear: () => memStore.clear(),
};

let passed = 0;
async function test(name, fn) {
  await fn();
  passed += 1;
  console.log(`PASS: ${passed}. ${name}`);
}

const mockStore = { state: { user: { id: 'user_auto_1' }, selectedScriptId: 'scr_auto_1' } };

await test('1. One Enter Analysis call starts Emotion, Theme, Cinema independently; 1 failure does not erase other 2; repeat call skips succeeded modules', async () => {
  globalThis.localStorage.clear();
  clearAutoAiStatusForTest();
  const called = [];
  let failTheme = true;

  const mockFetch = async (_sid, mod) => {
    called.push(mod);
    if (mod === 'theme' && failTheme) {
      throw new Error('temporary_503');
    }
    return {
      available: true,
      module: mod,
      answer: `${mod} insight text.`,
      score: mod === 'emotion' ? 72 : (mod === 'theme' ? 68 : 80),
      score_breakdown: {},
      limitations: [`${mod} limitation`],
      solutions: [{ limitation: `${mod} limitation`, is_technical: false, scene_number: 1, suggestion: `Improve ${mod} beat.` }],
      provider: 'groq',
    };
  };

  const statuses = await startAutoAiModuleAnalysis({
    store: mockStore,
    scriptId: 'scr_auto_1',
    script: { id: 'scr_auto_1', title: 'Auto Test', encrypted: false },
    clientRevisionHash: 'sp-rev-A',
    fetchModuleInsightFn: mockFetch,
    ensureConsentFn: async () => ({ granted: true }),
    localMode: false,
  });

  assert.deepEqual([...called].sort(), ['cinema', 'emotion', 'theme']);
  assert.equal(statuses.emotion.status, 'ready');
  assert.equal(statuses.cinema.status, 'ready');
  assert.equal(statuses.theme.status, 'error');
  assert.equal(readCachedAiInsight({ ownerId: 'user_auto_1', scriptId: 'scr_auto_1', moduleKey: 'emotion', clientRevisionHash: 'sp-rev-A' }).solutions.length, 1);

  // Repeat call on same revision: retries ONLY failed theme, NEVER repeats emotion/cinema
  called.length = 0;
  failTheme = false;
  const statuses2 = await startAutoAiModuleAnalysis({
    store: mockStore,
    scriptId: 'scr_auto_1',
    script: { id: 'scr_auto_1', title: 'Auto Test', encrypted: false },
    clientRevisionHash: 'sp-rev-A',
    fetchModuleInsightFn: mockFetch,
    ensureConsentFn: async () => ({ granted: true }),
    localMode: false,
  });
  assert.deepEqual(called, ['theme']);
  assert.equal(statuses2.theme.status, 'ready');

  // Unchanged revision third call -> ZERO calls!
  called.length = 0;
  await startAutoAiModuleAnalysis({
    store: mockStore,
    scriptId: 'scr_auto_1',
    script: { id: 'scr_auto_1', title: 'Auto Test', encrypted: false },
    clientRevisionHash: 'sp-rev-A',
    fetchModuleInsightFn: mockFetch,
    ensureConsentFn: async () => ({ granted: true }),
    localMode: false,
  });
  assert.equal(called.length, 0);

  // New revision -> all 3 regenerate fresh (no stale scores!)
  called.length = 0;
  assert.equal(getAutoAiModuleStatus({ ownerId: 'user_auto_1', scriptId: 'scr_auto_1', clientRevisionHash: 'sp-rev-B', moduleKey: 'emotion' }).status, 'idle');
  await startAutoAiModuleAnalysis({
    store: mockStore,
    scriptId: 'scr_auto_1',
    script: { id: 'scr_auto_1', title: 'Auto Test', encrypted: false },
    clientRevisionHash: 'sp-rev-B',
    fetchModuleInsightFn: mockFetch,
    ensureConsentFn: async () => ({ granted: true }),
    localMode: false,
  });
  assert.deepEqual([...called].sort(), ['cinema', 'emotion', 'theme']);
});

await test('2. Local Workspace and consent-denied modes never trigger external provider calls', async () => {
  globalThis.localStorage.clear();
  clearAutoAiStatusForTest();
  let calls = 0;
  const mockFetch = async () => { calls += 1; return { available: true, answer: 'x' }; };

  const localRes = await startAutoAiModuleAnalysis({
    store: mockStore,
    scriptId: 'scr_local',
    script: { id: 'scr_local', title: 'Local' },
    clientRevisionHash: 'sp-loc-1',
    fetchModuleInsightFn: mockFetch,
    ensureConsentFn: async () => ({ granted: true }),
    localMode: true,
  });
  assert.equal(calls, 0);
  assert.equal(localRes.emotion.status, 'local_mode');

  const denyRes = await startAutoAiModuleAnalysis({
    store: mockStore,
    scriptId: 'scr_deny',
    script: { id: 'scr_deny', title: 'Deny' },
    clientRevisionHash: 'sp-deny-1',
    fetchModuleInsightFn: mockFetch,
    ensureConsentFn: async () => ({ granted: false }),
    localMode: false,
  });
  assert.equal(calls, 0);
  assert.equal(denyRes.emotion.status, 'consent_required');
});

await test('3. generateModuleInsight returns validated solutions[] and strips fabricated edits from technical limitations', async () => {
  const prevKey = process.env.SCRIPTORA_LLM_API_KEY;
  const prevProv = process.env.SCRIPTORA_LLM_PROVIDER;
  process.env.SCRIPTORA_LLM_API_KEY = 'test-fake-key-for-mock-fetch';
  process.env.SCRIPTORA_LLM_PROVIDER = 'groq';
  clearMemoryAiCacheForTest();

  const sid = 'auto-sol-backend';
  db.scripts.push({ id: sid, ownerId: 'u_sol', title: 'Sol Test', encrypted: false });
  db.screenplays[sid] = {
    id: sid,
    title: 'Sol Test',
    scenes: [{ id: 's1', number: 1, slugline: 'INT. ROOM - NIGHT', blocks: [{ id: 'b1', type: 'action', content: 'A candle flickers softly on the desk.' }] }],
  };

  try {
    const res = await generateModuleInsight({
      scriptId: sid,
      userId: 'u_sol',
      moduleKey: 'cinema',
      consentGranted: true,
      fetchImpl: async () => ({
        ok: true,
        status: 200,
        json: async () => ({
          choices: [{
            message: {
              content: JSON.stringify({
                answer: 'Atmospheric visual focus in Scene 1.',
                evidence: [{ scene_id: 's1', scene_number: 1, quote: 'A candle flickers softly on the desk.', reason: 'Light cue.' }],
                limitations: ['Limited exterior visual contrast.', 'Filtered 1 unverified citation(s).'],
                solutions: [
                  { limitation: 'Limited exterior visual contrast.', is_technical: false, scene_number: 1, suggestion: 'Add a brief window reflection or rain sound.', revised_text: 'Rain streaks the dark pane behind the candle.' },
                  { limitation: 'Filtered 1 unverified citation(s).', is_technical: true, scene_number: 99, suggestion: 'Should be stripped!' },
                ],
                component_scores: { visual_specificity: 78, physical_storytelling: 74, atmosphere: 82, imagery: 80, cinematic_opportunities: 76 },
              }),
            },
          }],
        }),
      }),
      saveShardFn: async () => true,
    });
    assert.equal(res.available, true);
    assert.equal(res.solutions.length, 2);
    assert.equal(res.solutions[0].is_technical, false);
    assert.equal(res.solutions[0].scene_number, 1);
    assert(res.solutions[0].suggestion.length > 0);
    assert.equal(res.solutions[1].is_technical, true);
    assert.equal(res.solutions[1].suggestion, '', 'Technical limitation MUST NOT get a fabricated script edit');
    assert.equal(res.solutions[1].scene_number, null);
  } finally {
    db.scripts = db.scripts.filter(s => s.id !== sid);
    delete db.screenplays[sid];
    if (prevKey === undefined) delete process.env.SCRIPTORA_LLM_API_KEY; else process.env.SCRIPTORA_LLM_API_KEY = prevKey;
    if (prevProv === undefined) delete process.env.SCRIPTORA_LLM_PROVIDER; else process.env.SCRIPTORA_LLM_PROVIDER = prevProv;
  }
});

await test('4. Simplified findings UI shows combined Limitations + Suggested Solution + single Source footer without Verified Evidence cards', () => {
  const ia = fs.readFileSync(path.join(repoRoot, 'frontend/src/screens/individualAnalysis.js'), 'utf8');
  const fnStart = ia.indexOf('function buildAiModuleFindings(');
  const fnEnd = ia.indexOf('function buildVectorFindings(');
  const fnBody = ia.slice(fnStart, fnEnd);
  assert(!fnBody.includes("'Verified Evidence'"), 'Must NOT display Verified Evidence cards');
  assert(!fnBody.includes("'Retrieved Passage'"), 'Must NOT display retrieval implementation messages');
  assert(!fnBody.includes('btn-get-limitation-solution'), 'Must NOT require manual Get Solution button');
  assert(ia.includes('Suggested Solution'), 'Must automatically display light-blue Suggested Solution subsection');
  assert(ia.includes('isSimplifiedLimitationsCard'), 'Must render single combined Limitations card');

  const dash = fs.readFileSync(path.join(repoRoot, 'frontend/src/screens/intelligenceDashboard.js'), 'utf8');
  assert(dash.includes('scriptora:ai-module-status'), 'Dashboard must listen for live AI module updates');
  assert(dash.includes('animate-spin'), 'Dashboard must display per-module loading spinner');

  const ctx = fs.readFileSync(path.join(repoRoot, 'frontend/src/screens/intelligenceContext.js'), 'utf8');
  assert(ctx.includes('startAutoAiModuleAnalysis('), 'Enter Analysis must automatically kick off all 3 AI modules');
});

console.log(`\nALL ${passed} AUTO AI ANALYSIS ADDENDUM TESTS PASSED`);
