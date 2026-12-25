import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { db } from '../app/models/db.js';
import { generateModuleInsight } from '../app/services/rag/aiOrchestrator.js';
import { clearMemoryAiCacheForTest } from '../app/services/rag/aiCacheService.js';
import {
  startAutoAiModuleAnalysis,
  retrySingleAutoAiModule,
  getAutoAiModuleStatus,
  clearAutoAiStatusForTest,
  isValidRevisionHash,
} from '../../frontend/src/utils/autoAiAnalysisRunner.js';
import { readCachedAiInsight } from '../../frontend/src/utils/aiInsightCache.js';
import { computeScreenplayHashSync } from '../../shared/screenplay-core/src/screenplayAnalytics.js';
import { parseRetryAfterMs } from '../../frontend/src/services/api.js';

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

await test('1. Enforces max-2 concurrency, rejects "default" revision, recovers from 429 retry, and isolates failed module with single-module Retry', async () => {
  globalThis.localStorage.clear();
  clearAutoAiStatusForTest();

  // Reject missing / "default" revision without calling provider
  assert.equal(isValidRevisionHash('default'), false);
  assert.equal(isValidRevisionHash(''), false);
  assert.equal(isValidRevisionHash('sp-abc123'), true);
  let badRevCalls = 0;
  const badRes = await startAutoAiModuleAnalysis({
    store: mockStore,
    scriptId: 'scr_auto_1',
    script: { id: 'scr_auto_1', title: 'Bad Rev' },
    clientRevisionHash: 'default',
    fetchModuleInsightFn: async () => { badRevCalls += 1; return { available: true, answer: 'x' }; },
    ensureConsentFn: async () => ({ granted: true }),
    localMode: false,
  });
  assert.equal(badRevCalls, 0);
  assert.equal(badRes.emotion.status, 'error');

  // Track concurrency & retries
  let inFlight = 0;
  let peakInFlight = 0;
  const attempts = { emotion: 0, theme: 0, cinema: 0 };
  let failThemePermanently = true;
  const delays = [];

  const mockFetch = async (_sid, mod) => {
    inFlight += 1;
    peakInFlight = Math.max(peakInFlight, inFlight);
    attempts[mod] += 1;
    await new Promise(r => setTimeout(r, 15));
    try {
      // Emotion hits 429 on attempt 1 with Retry-After, then succeeds on attempt 2
      if (mod === 'emotion' && attempts.emotion === 1) {
        return { available: false, reason: 'provider_rate_limited', retryAfterMs: 50, text: 'Rate limited' };
      }
      // Theme fails permanently with non-retryable 401 auth error (must NOT retry!)
      if (mod === 'theme' && failThemePermanently) {
        return { available: false, reason: 'http_auth_401', text: 'Auth required' };
      }
      return {
        available: true,
        module: mod,
        answer: `${mod} insight text.`,
        score: mod === 'emotion' ? 72 : (mod === 'theme' ? 68 : 80),
        score_breakdown: {},
        limitations: [`${mod} limitation`],
        solutions: [{ limitation_id: 'lim_1', limitation: `${mod} limitation`, is_technical: false, scene_number: 1, suggestion: `Improve ${mod} beat.` }],
        provider: 'groq',
        processing_manifest: {
          final_status: 'COMPLETED',
          expected_chunk_ids: ['chunk_1'],
          processed_chunk_ids: ['chunk_1'],
          failed_chunk_ids: [],
          total_expected_scenes: 1,
          processed_scene_ids: ['s1'],
          synthesis_completed: true,
        },
      };
    } finally {
      inFlight -= 1;
    }
  };

  const statuses = await startAutoAiModuleAnalysis({
    store: mockStore,
    scriptId: 'scr_auto_1',
    script: { id: 'scr_auto_1', title: 'Auto Test', encrypted: false },
    clientRevisionHash: 'sp-rev-A',
    fetchModuleInsightFn: mockFetch,
    ensureConsentFn: async () => ({ granted: true }),
    localMode: false,
    maxConcurrent: 2,
    sleepFn: async (ms) => { delays.push(ms); },
  });

  assert(peakInFlight <= 2, `Expected peak concurrency <= 2, got ${peakInFlight}`);
  assert.equal(attempts.emotion, 2, '429 rate limit must trigger bounded retry and recover');
  assert(delays.includes(50), 'Must respect Retry-After delay');
  assert.equal(attempts.theme, 1, 'Non-retryable http_auth_401 must NOT retry');
  assert.equal(statuses.emotion.status, 'ready');
  assert.equal(statuses.cinema.status, 'ready');
  assert.equal(statuses.theme.status, 'error');
  assert.equal(readCachedAiInsight({ ownerId: 'user_auto_1', scriptId: 'scr_auto_1', moduleKey: 'emotion', clientRevisionHash: 'sp-rev-A' }).solutions.length, 1);

  // Single-module Retry runs ONLY failed theme (emotion & cinema untouched!)
  failThemePermanently = false;
  attempts.emotion = 0; attempts.theme = 0; attempts.cinema = 0;
  const retryRes = await retrySingleAutoAiModule({
    store: mockStore,
    scriptId: 'scr_auto_1',
    script: { id: 'scr_auto_1', title: 'Auto Test', encrypted: false },
    clientRevisionHash: 'sp-rev-A',
    moduleKey: 'theme',
    fetchModuleInsightFn: mockFetch,
    ensureConsentFn: async () => ({ granted: true }),
    localMode: false,
    sleepFn: async () => {},
  });
  assert.equal(attempts.theme, 1);
  assert.equal(attempts.emotion, 0);
  assert.equal(attempts.cinema, 0);
  assert.equal(retryRes.theme.status, 'ready');

  // Unchanged revision repeat call -> ZERO calls
  attempts.emotion = 0; attempts.theme = 0; attempts.cinema = 0;
  await startAutoAiModuleAnalysis({
    store: mockStore,
    scriptId: 'scr_auto_1',
    script: { id: 'scr_auto_1', title: 'Auto Test', encrypted: false },
    clientRevisionHash: 'sp-rev-A',
    fetchModuleInsightFn: mockFetch,
    ensureConsentFn: async () => ({ granted: true }),
    localMode: false,
  });
  assert.equal(attempts.emotion + attempts.theme + attempts.cinema, 0);

  // Complete all 3 modules on revision A computed with REAL computeScreenplayHashSync
  const scriptRevA = {
    id: 'scr_auto_rev',
    title: 'Rev Test',
    scenes: [{ id: 's1', number: 1, slugline: 'INT. ROOM - DAY', blocks: [{ id: 'b1', type: 'action', content: 'Quiet morning light fills the room.' }] }],
  };
  const revA = computeScreenplayHashSync(scriptRevA);
  const revCalls = [];
  let revSeq = 0;
  const revFetch = async (_sid, mod) => {
    revCalls.push(mod);
    revSeq += 1;
    return {
      available: true,
      module: mod,
      answer: `${mod} result for seq ${revSeq}`,
      score: 70,
      score_breakdown: {},
      limitations: [],
      solutions: [],
      provider: 'groq',
      processing_manifest: {
        final_status: 'COMPLETED',
        expected_chunk_ids: ['chunk_1'],
        processed_chunk_ids: ['chunk_1'],
        failed_chunk_ids: [],
        total_expected_scenes: 1,
        processed_scene_ids: ['s1'],
        synthesis_completed: true,
      },
    };
  };
  await startAutoAiModuleAnalysis({
    store: mockStore,
    scriptId: 'scr_auto_rev',
    script: scriptRevA,
    clientRevisionHash: revA,
    fetchModuleInsightFn: revFetch,
    ensureConsentFn: async () => ({ granted: true }),
    localMode: false,
  });
  assert.equal(revCalls.length, 3, 'Revision A should call all 3 modules');
  const revAAnswer = readCachedAiInsight({ ownerId: 'user_auto_1', scriptId: 'scr_auto_rev', moduleKey: 'emotion', clientRevisionHash: revA }).answer;

  // One-word screenplay edit -> compute revision B using real fingerprint function
  const scriptRevB = structuredClone(scriptRevA);
  scriptRevB.scenes[0].blocks[0].content = 'Heavy morning light fills the room.';
  const revB = computeScreenplayHashSync(scriptRevB);
  assert.notEqual(revA, revB, 'One-word change MUST produce a new revision fingerprint');
  assert.equal(getAutoAiModuleStatus({ ownerId: 'user_auto_1', scriptId: 'scr_auto_rev', clientRevisionHash: revB, moduleKey: 'emotion' }).status, 'idle');

  // Calling for revision B MUST make exactly 3 fresh requests and NOT reuse revision A results
  revCalls.length = 0;
  await startAutoAiModuleAnalysis({
    store: mockStore,
    scriptId: 'scr_auto_rev',
    script: scriptRevB,
    clientRevisionHash: revB,
    fetchModuleInsightFn: revFetch,
    ensureConsentFn: async () => ({ granted: true }),
    localMode: false,
  });
  assert.deepEqual([...revCalls].sort(), ['cinema', 'emotion', 'theme'], 'Revision B must trigger exactly 3 fresh module requests');
  const revBAnswer = readCachedAiInsight({ ownerId: 'user_auto_1', scriptId: 'scr_auto_rev', moduleKey: 'emotion', clientRevisionHash: revB }).answer;
  assert.notEqual(revBAnswer, revAAnswer, 'Revision B must NOT reuse revision A result');

  // Calling again without changing content -> ZERO additional requests
  revCalls.length = 0;
  await startAutoAiModuleAnalysis({
    store: mockStore,
    scriptId: 'scr_auto_rev',
    script: scriptRevB,
    clientRevisionHash: revB,
    fetchModuleInsightFn: revFetch,
    ensureConsentFn: async () => ({ granted: true }),
    localMode: false,
  });
  assert.equal(revCalls.length, 0, 'Unchanged revision B must cause zero additional requests');

  // Verify real Retry-After header parsing (numeric seconds, HTTP-date, absent/invalid)
  assert.equal(parseRetryAfterMs('3'), 3000);
  assert.equal(parseRetryAfterMs('1.5'), 1500);
  const fixedNow = Date.parse('2026-12-25T12:00:00.000Z');
  assert.equal(parseRetryAfterMs('Fri, 25 Dec 2026 12:00:05 GMT', fixedNow), 5000);
  assert.equal(parseRetryAfterMs('Fri, 25 Dec 2026 11:59:50 GMT', fixedNow), 0);
  assert.equal(parseRetryAfterMs(null, fixedNow), null, 'Absent Retry-After must NOT fabricate a delay');
  assert.equal(parseRetryAfterMs('', fixedNow), null);
  assert.equal(parseRetryAfterMs('not-a-date', fixedNow), null);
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

await test('3. Backend strictly validates solution scene_id, block_ids, exact source_quote, strips technical edits, and never persists E2EE to cloud shards', async () => {
  const prevKey = process.env.SCRIPTORA_LLM_API_KEY;
  const prevProv = process.env.SCRIPTORA_LLM_PROVIDER;
  process.env.SCRIPTORA_LLM_API_KEY = 'test-fake-key-for-mock-fetch';
  process.env.SCRIPTORA_LLM_PROVIDER = 'groq';
  clearMemoryAiCacheForTest();

  const sid = 'auto-sol-hardened';
  let shardWrites = 0;
  const mockSaveShard = async () => { shardWrites += 1; return true; };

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
                  // Valid grounded solution
                  { limitation_id: 'lim_1', limitation: 'Limited exterior visual contrast.', is_technical: false, scene_id: 's1', scene_number: 1, block_ids: ['b1'], source_quote: 'A candle flickers softly on the desk.', suggestion: 'Add a brief window reflection or rain sound.', revised_text: 'Rain streaks the dark pane behind the candle.' },
                  // Bad quote -> MUST be rejected
                  { limitation_id: 'lim_bad_q', limitation: 'Limited exterior visual contrast.', is_technical: false, scene_id: 's1', scene_number: 1, block_ids: ['b1'], source_quote: 'Invented quote!', suggestion: 'Bad.' },
                  // Bad block ID -> MUST be rejected
                  { limitation_id: 'lim_bad_b', limitation: 'Limited exterior visual contrast.', is_technical: false, scene_id: 's1', scene_number: 1, block_ids: ['b_999'], source_quote: 'A candle flickers softly on the desk.', suggestion: 'Bad.' },
                  // Technical limitation -> fabricated edit MUST be stripped
                  { limitation_id: 'lim_tech', limitation: 'Filtered 1 unverified citation(s).', is_technical: true, scene_id: 's1', scene_number: 99, suggestion: 'Should be stripped!' },
                ],
                component_scores: { visual_specificity: 78, physical_storytelling: 74, atmosphere: 82, imagery: 80, cinematic_opportunities: 76 },
              }),
            },
          }],
        }),
      }),
      saveShardFn: mockSaveShard,
    });
    assert.equal(res.available, true);
    assert.equal(res.solutions.length, 1, 'Only valid grounded screenplay solution should survive (technical diagnostics never enter solutions)');
    assert.equal(res.solutions[0].scene_id, 's1');
    assert.deepEqual(res.solutions[0].block_ids, ['b1']);
    assert.equal(res.solutions[0].source_quote, 'A candle flickers softly on the desk.');
    assert.ok(res.technical_diagnostics.some(d => d.includes('Filtered 1 unverified citation')));
    assert.equal(res.rejected_solutions.length, 3, 'Bad quote, bad block ID, and technical diagnostic solution must all be rejected');
    assert.equal(shardWrites, 1);

    // E2EE MUST NOT write plaintext to cloud shard
    clearMemoryAiCacheForTest();
    const writesBeforeE2ee = shardWrites;
    const e2eeRes = await generateModuleInsight({
      scriptId: sid,
      userId: 'u_sol',
      moduleKey: 'emotion',
      isE2ee: true,
      consentGranted: true,
      fetchImpl: async () => ({
        ok: true,
        status: 200,
        json: async () => ({ choices: [{ message: { content: JSON.stringify({ answer: 'E2EE tone.', evidence: [], limitations: [], component_scores: { range: 50, progression: 50, contrast: 50, tension_release: 50, transitions: 50 } }) } }] }),
      }),
      saveShardFn: mockSaveShard,
    });
    assert.equal(e2eeRes.storage_scope, 'memory_e2ee_only');
    assert.equal(shardWrites, writesBeforeE2ee, 'E2EE result MUST NOT invoke cloud shard write');
  } finally {
    db.scripts = db.scripts.filter(s => s.id !== sid);
    delete db.screenplays[sid];
    if (prevKey === undefined) delete process.env.SCRIPTORA_LLM_API_KEY; else process.env.SCRIPTORA_LLM_API_KEY = prevKey;
    if (prevProv === undefined) delete process.env.SCRIPTORA_LLM_PROVIDER; else process.env.SCRIPTORA_LLM_PROVIDER = prevProv;
  }
});

await test('4. Simplified findings UI, Dashboard Retry button, Enter Analysis hash guard, and CI wiring verified', () => {
  const ia = fs.readFileSync(path.join(repoRoot, 'frontend/src/screens/individualAnalysis.js'), 'utf8');
  const fnStart = ia.indexOf('function buildAiModuleFindings(');
  const fnEnd = ia.indexOf('function buildVectorFindings(');
  const fnBody = ia.slice(fnStart, fnEnd);
  assert(!fnBody.includes("'Verified Evidence'"), 'Must NOT display Verified Evidence cards');
  assert(!fnBody.includes("'Retrieved Passage'"), 'Must NOT display retrieval implementation messages');
  assert(!fnBody.includes('btn-get-limitation-solution'), 'Must NOT require manual Get Solution button');
  assert(!fnBody.includes('.slice(0, 28)'), 'Must NOT use loose 28-char substring matching');
  assert(ia.includes('Suggested Solution'), 'Must automatically display light-blue Suggested Solution subsection');
  assert(ia.includes('isSimplifiedLimitationsCard'), 'Must render single combined Limitations card');

  const dash = fs.readFileSync(path.join(repoRoot, 'frontend/src/screens/intelligenceDashboard.js'), 'utf8');
  assert(dash.includes('scriptora:ai-module-status'), 'Dashboard must listen for live AI module updates');
  assert(dash.includes('animate-spin'), 'Dashboard must display per-module loading spinner');
  assert(!dash.includes('btn-retry-ai-module'), 'Dashboard must NOT expose manual Retry buttons');
  assert(dash.includes('scriptora:pipeline-progress'), 'Dashboard must listen to shared sequential pipeline progress');

  const ctx = fs.readFileSync(path.join(repoRoot, 'frontend/src/screens/intelligenceContext.js'), 'utf8');
  assert(ctx.includes('computeScreenplayHashSync(') && !ctx.includes("|| 'default'"), 'Enter Analysis must use real fingerprint without default fallback');

  const pkg = JSON.parse(fs.readFileSync(path.join(repoRoot, 'backend/package.json'), 'utf8'));
  assert(pkg.scripts.test.includes('test-auto-ai-analysis-addendum.mjs'), 'backend npm test must run test-auto-ai-analysis-addendum.mjs');

  const wf = fs.readFileSync(path.join(repoRoot, '.github/workflows/deploy.yml'), 'utf8');
  assert(wf.includes('test-auto-ai-analysis-addendum.mjs'), 'GitHub Actions workflow must run regression test before deploy');
});

console.log(`\nALL ${passed} AUTO AI ANALYSIS ADDENDUM TESTS PASSED`);
