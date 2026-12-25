import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { db } from '../app/models/db.js';
import { buildBoundedSceneChunks, generateModuleInsight, generateContinuityAudit } from '../app/services/rag/aiOrchestrator.js';
import { chunkScreenplay } from '../app/services/rag/screenplayChunker.js';
import { ALL_AI_AUDIT_MODULES, startAutoAiModuleAnalysis, clearAutoAiStatusForTest } from '../../frontend/src/utils/autoAiAnalysisRunner.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '../..');

// In-memory localStorage mock for Node
const memLS = new Map();
globalThis.localStorage = {
  getItem: (k) => (memLS.has(k) ? memLS.get(k) : null),
  setItem: (k, v) => memLS.set(k, String(v)),
  removeItem: (k) => memLS.delete(k),
  clear: () => memLS.clear(),
};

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

function makeLongScreenplay(id, sceneCount = 18) {
  return {
    id,
    title: 'Long Multi-Chunk Screenplay',
    scenes: Array.from({ length: sceneCount }, (_, i) => ({
      id: `sc_${i + 1}`,
      number: i + 1,
      slugline: `INT. CHAMBER ${i + 1} - ${i % 2 === 0 ? 'DAY' : 'NIGHT'}`,
      blocks: [
        { id: `b_${i + 1}_1`, type: 'action', content: `Scene ${i + 1} action: ` + 'Lantern light flickers across the weathered stone walls while shadows shift along the wooden beam. '.repeat(8) },
        { id: `b_${i + 1}_2`, type: 'character', content: i % 2 === 0 ? 'MEERA' : 'KARAN' },
        { id: `b_${i + 1}_3`, type: 'dialogue', content: `In scene ${i + 1}, we still remember the exact promise made before the storm arrived.` },
      ],
    })),
  };
}

await test('1. buildBoundedSceneChunks splits long 18-scene screenplay into multiple stable chunks', () => {
  const sp = makeLongScreenplay('chunk-split', 18);
  const canonical = chunkScreenplay(sp, { scriptId: 'chunk-split', ownerId: 'u1' });
  const chunks = buildBoundedSceneChunks(canonical.chunks, { maxChars: 6000 });
  assert.ok(chunks.length >= 3, `Expected >= 3 chunks, got ${chunks.length}`);
  assert.equal(chunks.flatMap(c => c.scene_ids).length, 18, 'Every scene must appear across chunks');
  assert.equal(new Set(chunks.map(c => c.chunk_id)).size, chunks.length, 'Chunk IDs must be unique');
});

await test('2. Multi-chunk generateModuleInsight executes every chunk + synthesis and tracks verified chunk IDs', async () => {
  await withMockEnv(async () => {
    const sid = 'multi-chunk-insight';
    const sp = makeLongScreenplay(sid, 18);
    db.scripts.push({ id: sid, ownerId: 'u_mc', title: 'MC Insight', encrypted: false });
    db.screenplays[sid] = sp;

    let providerCalls = 0;
    const mockFetch = async (_url, init) => {
      providerCalls += 1;
      const usr = String(JSON.parse(init?.body || '{}')?.messages?.find(m => m.role === 'user')?.content || '');
      const isSynth = usr.includes('FINAL CROSS-SCENE SYNTHESIS');
      return {
        ok: true, status: 200,
        json: async () => ({
          choices: [{
            message: {
              content: JSON.stringify({
                answer: isSynth ? 'Cohesive emotional progression across all scenes.' : 'Chunk analyzed cleanly.',
                evidence: [{ scene_id: 'sc_1', scene_number: 1, block_ids: ['b_1_3'], quote: 'In scene 1, we still remember the exact promise made before the storm arrived.', reason: 'Anchor.' }],
                limitations: [],
                solutions: [],
                component_scores: { range: 78, progression: 80, contrast: 75, tension_release: 74, transitions: 79 },
              }),
            },
          }],
        }),
      };
    };

    try {
      const res = await generateModuleInsight({ scriptId: sid, userId: 'u_mc', moduleKey: 'emotion', consentGranted: true, bypassCache: true, fetchImpl: mockFetch });
      assert.equal(res.available, true);
      assert.ok(providerCalls >= 4, `Expected multiple chunk calls + synthesis, got ${providerCalls}`);
      assert.equal(res.processing_manifest.final_status, 'COMPLETED');
      assert.equal(res.processing_manifest.coverage_percentage, 100);
      assert.equal(res.processing_manifest.processed_chunk_ids.length, res.processing_manifest.expected_chunk_ids.length);
      assert.equal(res.processing_manifest.failed_chunk_ids.length, 0);
      assert.equal(res.processing_manifest.processed_scene_ids.length, 18);
    } finally {
      db.scripts = db.scripts.filter(s => s.id !== sid);
      delete db.screenplays[sid];
    }
  });
});

await test('3. Failed chunk in generateModuleInsight prevents false 100% manifest', async () => {
  await withMockEnv(async () => {
    const sid = 'multi-chunk-fail';
    const sp = makeLongScreenplay(sid, 18);
    db.scripts.push({ id: sid, ownerId: 'u_mcf', title: 'MC Fail', encrypted: false });
    db.screenplays[sid] = sp;

    let callIdx = 0;
    const mockFetch = async () => {
      callIdx += 1;
      if (callIdx === 2) {
        return { ok: false, status: 400, json: async () => ({ error: 'chunk_failed' }) };
      }
      return {
        ok: true, status: 200,
        json: async () => ({
          choices: [{
            message: {
              content: JSON.stringify({
                answer: 'Chunk OK.',
                evidence: [],
                limitations: [],
                solutions: [],
                component_scores: { range: 70 },
              }),
            },
          }],
        }),
      };
    };

    try {
      const res = await generateModuleInsight({ scriptId: sid, userId: 'u_mcf', moduleKey: 'theme', consentGranted: true, bypassCache: true, fetchImpl: mockFetch });
      assert.equal(res.available, false, 'Incomplete chunk run MUST NOT return available=true');
      assert.equal(res.processing_manifest.final_status, 'INCOMPLETE');
      assert.ok(res.processing_manifest.failed_chunk_ids.length >= 1);
      assert.ok(res.processing_manifest.coverage_percentage < 100);
    } finally {
      db.scripts = db.scripts.filter(s => s.id !== sid);
      delete db.screenplays[sid];
    }
  });
});

await test('4. Multi-chunk generateContinuityAudit reports INCOMPLETE on chunk failure and carries prior context across chunks', async () => {
  await withMockEnv(async () => {
    const sid = 'cont-mc-test';
    const sp = makeLongScreenplay(sid, 18);
    db.scripts.push({ id: sid, ownerId: 'u_cmc', title: 'Cont MC', encrypted: false });
    db.screenplays[sid] = sp;

    const prompts = [];
    const mockOk = async (_url, init) => {
      const usr = String(JSON.parse(init?.body || '{}')?.messages?.find(m => m.role === 'user')?.content || '');
      prompts.push(usr);
      return {
        ok: true, status: 200,
        json: async () => ({
          choices: [{ message: { content: JSON.stringify({ summary: 'All facts consistent so far.', findings: [] }) } }],
        }),
      };
    };

    try {
      const res = await generateContinuityAudit({ scriptId: sid, userId: 'u_cmc', consentGranted: true, bypassCache: true, fetchImpl: mockOk });
      assert.equal(res.available, true);
      assert.ok(prompts.length >= 3, 'Expected multi-chunk continuity calls');
      assert.ok(prompts[1].includes('PRIOR SCENES SUMMARY'), 'Chunk 2 must carry prior scene state context');
      assert.equal(res.processing_manifest.final_status, 'COMPLETED');
      assert.equal(res.processing_manifest.coverage_percentage, 100);

      // Fail chunk 2 -> MUST report INCOMPLETE
      let c = 0;
      const mockFail = async () => {
        c += 1;
        if (c === 2) return { ok: false, status: 400, json: async () => ({ error: 'boom' }) };
        return { ok: true, status: 200, json: async () => ({ choices: [{ message: { content: JSON.stringify({ summary: 'OK', findings: [] }) } }] }) };
      };
      const resFail = await generateContinuityAudit({ scriptId: sid, userId: 'u_cmc', consentGranted: true, bypassCache: true, fetchImpl: mockFail });
      assert.equal(resFail.available, false);
      assert.equal(resFail.processing_manifest.final_status, 'INCOMPLETE');
      assert.ok(resFail.processing_manifest.failed_chunk_ids.length >= 1);
    } finally {
      db.scripts = db.scripts.filter(s => s.id !== sid);
      delete db.screenplays[sid];
    }
  });
});

await test('5. Enter Analysis runner dispatches all 5 AI audits via dedicated endpoints with max-2 concurrency', async () => {
  clearAutoAiStatusForTest();
  memLS.clear();
  const dispatched = [];
  let active = 0;
  let maxActive = 0;
  const track = async (label, payload) => {
    active += 1;
    maxActive = Math.max(maxActive, active);
    dispatched.push(label);
    await new Promise(r => setTimeout(r, 15));
    active -= 1;
    return payload;
  };

  const mockStore = { state: { user: { id: 'u5' } } };
  const out = await startAutoAiModuleAnalysis({
    store: mockStore,
    scriptId: 'scr_5',
    script: { id: 'scr_5', title: 'Five Audits' },
    clientRevisionHash: 'sp-rev-5',
    modules: ALL_AI_AUDIT_MODULES,
    localMode: false,
    maxConcurrent: 2,
    ensureConsentFn: async () => ({ granted: true }),
    fetchModuleInsightFn: (sid, mod) => track(mod, { available: true, module: mod, answer: `${mod} insight`, score: 75 }),
    fetchDialogueAuditFn: () => track('dialogue', { available: true, module: 'dialogue_audit', answer_summary: 'All dialogue blocks audited.', findings: [] }),
    fetchContinuityAuditFn: () => track('continuity', { available: true, module: 'continuity_audit', summary: 'All continuity dimensions audited.', findings: [], score: 92 }),
  });

  assert.deepEqual(dispatched.sort(), ['cinema', 'continuity', 'dialogue', 'emotion', 'theme']);
  assert.ok(maxActive <= 2, `Max concurrency must be <= 2, got ${maxActive}`);
  assert.equal(out.emotion.status, 'ready');
  assert.equal(out.theme.status, 'ready');
  assert.equal(out.cinema.status, 'ready');

  // Verify intelligenceContext triggers ALL_AI_AUDIT_MODULES and individualAnalysis reuses continuity cache
  const ctxSrc = fs.readFileSync(path.join(repoRoot, 'frontend/src/screens/intelligenceContext.js'), 'utf8');
  assert.ok(ctxSrc.includes('ALL_AI_AUDIT_MODULES'));
  const iaSrc = fs.readFileSync(path.join(repoRoot, 'frontend/src/screens/individualAnalysis.js'), 'utf8');
  assert.ok(iaSrc.includes('fetchContinuityAudit'));
  assert.ok(iaSrc.includes("moduleKey: 'dialogue'"));
});

console.log(`\nALL ${passed} CHUNK COVERAGE & ALL-5-AUDITS TESTS PASSED.`);
