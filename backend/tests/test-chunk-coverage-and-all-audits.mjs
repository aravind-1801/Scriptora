import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { db } from '../app/models/db.js';
import { buildBoundedSceneChunks, generateModuleInsight, generateContinuityAudit } from '../app/services/rag/aiOrchestrator.js';
import { chunkScreenplay } from '../app/services/rag/screenplayChunker.js';
import { ALL_AI_AUDIT_MODULES, getAllAutoAiModuleStatuses, isModuleComplete, startAutoAiModuleAnalysis, clearAutoAiStatusForTest } from '../../frontend/src/utils/autoAiAnalysisRunner.js';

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
          choices: [{
            message: {
              content: JSON.stringify({
                summary: 'All facts consistent so far.',
                dimensions_evaluated: ['character', 'location', 'time', 'story_action'],
                findings: [],
              }),
            },
          }],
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
    fetchModuleInsightFn: (sid, mod) => track(mod, {
      available: true,
      module: mod,
      answer: `${mod} insight`,
      score: 75,
      processing_manifest: {
        final_status: 'COMPLETED',
        expected_chunk_ids: ['chunk_1'],
        processed_chunk_ids: ['chunk_1'],
        failed_chunk_ids: [],
        total_expected_scenes: 1,
        processed_scene_ids: ['sc_1'],
        synthesis_completed: true,
      },
    }),
    fetchDialogueAuditFn: () => track('dialogue', {
      available: true,
      module: 'dialogue_audit',
      answer_summary: 'All dialogue blocks audited.',
      findings: [],
      coverage: {
        complete: true,
        failed_batches: 0,
        dialogue_blocks_eligible: 2,
        dialogue_blocks_audited: 2,
        dialogue_chars_eligible: 48,
        dialogue_chars_audited: 48,
      },
    }),
    fetchContinuityAuditFn: () => track('continuity', {
      available: true,
      module: 'continuity_audit',
      summary: 'All continuity dimensions audited.',
      dimensions_evaluated: ['character', 'location', 'time', 'story_action'],
      findings: [],
      score: 92,
      processing_manifest: {
        final_status: 'COMPLETED',
        expected_chunk_ids: ['chunk_1'],
        processed_chunk_ids: ['chunk_1'],
        failed_chunk_ids: [],
        total_expected_scenes: 1,
        processed_scene_ids: ['sc_1'],
        synthesis_completed: true,
      },
    }),
  });

  assert.deepEqual(dispatched.sort(), ['cinema', 'continuity', 'dialogue', 'emotion', 'theme']);
  assert.ok(maxActive <= 2, `Max concurrency must be <= 2, got ${maxActive}`);
  assert.equal(out.emotion.status, 'ready');
  assert.equal(out.theme.status, 'ready');
  assert.equal(out.cinema.status, 'ready');
  assert.equal(out.dialogue.status, 'ready');
  assert.equal(out.continuity.status, 'ready');
  assert.deepEqual(Object.keys(getAllAutoAiModuleStatuses({ ownerId: 'u5', scriptId: 'scr_5', clientRevisionHash: 'sp-rev-5' })).sort(), ['cinema', 'continuity', 'dialogue', 'emotion', 'theme']);

  // Verify intelligenceContext triggers ALL_AI_AUDIT_MODULES and individualAnalysis reuses continuity cache
  const ctxSrc = fs.readFileSync(path.join(repoRoot, 'frontend/src/screens/intelligenceContext.js'), 'utf8');
  assert.ok(ctxSrc.includes('ALL_AI_AUDIT_MODULES'));
  const iaSrc = fs.readFileSync(path.join(repoRoot, 'frontend/src/screens/individualAnalysis.js'), 'utf8');
  assert.ok(iaSrc.includes('fetchContinuityAudit'));
  assert.ok(iaSrc.includes("moduleKey: 'dialogue'"));
});

await test('6. isModuleComplete fails closed on missing metadata, missing dimensions, failed chunks, and synthesis failure', () => {
  // Dialogue MUST have real coverage object
  assert.equal(isModuleComplete('dialogue', { available: true, answer_summary: 'Done' }), false);
  assert.equal(isModuleComplete('dialogue', { available: true, coverage: { complete: false, failed_batches: 1, dialogue_blocks_eligible: 10, dialogue_blocks_audited: 8, dialogue_chars_eligible: 100, dialogue_chars_audited: 80 } }), false);
  assert.equal(isModuleComplete('dialogue', { available: true, coverage: { complete: true, failed_batches: 0, dialogue_blocks_eligible: 10, dialogue_blocks_audited: 10, dialogue_chars_eligible: 100, dialogue_chars_audited: 100 } }), true);

  // Continuity MUST have all 4 verified dimensions + complete manifest + synthesis_completed === true
  assert.equal(isModuleComplete('continuity', { available: true, summary: 'Done' }), false);
  assert.equal(isModuleComplete('continuity', { available: true, dimensions_evaluated: ['character', 'location'] }), false);
  assert.equal(isModuleComplete('continuity', { available: true, dimensions_evaluated: ['character', 'location', 'time', 'story_action'], processing_manifest: { final_status: 'INCOMPLETE', expected_chunk_ids: ['chunk_1'], processed_chunk_ids: [], failed_chunk_ids: ['chunk_1'], synthesis_completed: false } }), false);
  assert.equal(isModuleComplete('continuity', { available: true, dimensions_evaluated: ['character', 'location', 'time', 'story_action'], processing_manifest: { final_status: 'COMPLETED', expected_chunk_ids: ['chunk_1'], processed_chunk_ids: ['chunk_1'], failed_chunk_ids: [], synthesis_completed: true } }), true);

  // Emotion/Theme/Cinema MUST have manifest + synthesis_completed === true
  assert.equal(isModuleComplete('emotion', { available: true, answer: 'OK' }), false);
  assert.equal(isModuleComplete('emotion', { available: true, answer: 'OK', processing_manifest: { final_status: 'COMPLETED', expected_chunk_ids: ['c1', 'c2'], processed_chunk_ids: ['c1'], failed_chunk_ids: ['c2'], synthesis_completed: true } }), false);
  assert.equal(isModuleComplete('emotion', { available: true, answer: 'OK', processing_manifest: { final_status: 'COMPLETED', expected_chunk_ids: ['c1'], processed_chunk_ids: ['c1'], failed_chunk_ids: [], total_expected_scenes: 1, processed_scene_ids: ['s1'], synthesis_completed: false } }), false);
  assert.equal(isModuleComplete('emotion', { available: true, answer: 'OK', processing_manifest: { final_status: 'COMPLETED', expected_chunk_ids: ['c1'], processed_chunk_ids: ['c1'], failed_chunk_ids: [], total_expected_scenes: 1, processed_scene_ids: ['s1'], synthesis_completed: true } }), true);
});

await test('7. buildBoundedSceneChunks splits a single oversized scene into overlapping sub-chunks', () => {
  const bigScene = [{
    scene_id: 'sc_big',
    scene_number: 1,
    scene_heading: 'INT. HALL - NIGHT',
    block_ids: ['b1', 'b2'],
    text: 'Long atmospheric action description with distinct props and cues. '.repeat(200),
  }];
  const subChunks = buildBoundedSceneChunks(bigScene, { maxChars: 2000, overlapChars: 200 });
  assert.ok(subChunks.length >= 4, `Expected oversized scene to split into >= 4 sub-chunks, got ${subChunks.length}`);
  assert.ok(subChunks.every(c => c.sub_chunk_of === 'sc_big'));
  assert.ok(subChunks.every(c => c.chunk_id.includes('_part')));
  assert.equal(subChunks[0].start_offset, 0);
  assert.equal(subChunks[subChunks.length - 1].end_offset, bigScene[0].text.length);
});

await test('8. Synthesis failure prevents COMPLETED status in generateModuleInsight and generateContinuityAudit', async () => {
  await withMockEnv(async () => {
    const sid = 'synth-fail-test';
    const sp = makeLongScreenplay(sid, 18);
    db.scripts.push({ id: sid, ownerId: 'u_sf', title: 'Synth Fail', encrypted: false });
    db.screenplays[sid] = sp;

    const mockSynthFail = async (_url, init) => {
      const usr = String(JSON.parse(init?.body || '{}')?.messages?.find(m => m.role === 'user')?.content || '');
      if (usr.includes('FINAL CROSS-SCENE SYNTHESIS')) {
        return { ok: false, status: 400, json: async () => ({ error: 'synthesis_down' }) };
      }
      return { ok: true, status: 200, json: async () => ({ choices: [{ message: { content: JSON.stringify({ answer: 'Chunk OK', summary: 'Chunk OK', findings: [], evidence: [], limitations: [], solutions: [] }) } }] }) };
    };

    try {
      const resMod = await generateModuleInsight({ scriptId: sid, userId: 'u_sf', moduleKey: 'cinema', consentGranted: true, bypassCache: true, fetchImpl: mockSynthFail });
      assert.equal(resMod.available, false);
      assert.equal(resMod.reason, 'synthesis_failed');
      assert.equal(resMod.processing_manifest.synthesis_completed, false);
      assert.equal(resMod.processing_manifest.final_status, 'INCOMPLETE');

      const resCont = await generateContinuityAudit({ scriptId: sid, userId: 'u_sf', consentGranted: true, bypassCache: true, fetchImpl: mockSynthFail });
      assert.equal(resCont.available, false);
      assert.equal(resCont.reason, 'synthesis_failed');
      assert.equal(resCont.processing_manifest.synthesis_completed, false);
      assert.equal(resCont.processing_manifest.final_status, 'INCOMPLETE');
    } finally {
      db.scripts = db.scripts.filter(s => s.id !== sid);
      delete db.screenplays[sid];
    }
  });
});

await test('9. Dashboard integrates AI audit loading and completion states for Dialogue and Continuity', () => {
  const dashSrc = fs.readFileSync(path.join(repoRoot, 'frontend/src/screens/intelligenceDashboard.js'), 'utf8');
  assert.ok(dashSrc.includes("m.key === 'dialogue' || m.key === 'continuity'"));
  assert.ok(dashSrc.includes('AI audit running…'));
  assert.ok(dashSrc.includes('AI audit complete'));
});

console.log(`\nALL ${passed} CHUNK COVERAGE & ALL-5-AUDITS TESTS PASSED.`);
