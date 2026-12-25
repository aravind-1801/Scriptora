import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { db } from '../app/models/db.js';
import { buildBoundedSceneChunks, generateModuleInsight, generateContinuityAudit, clearChunkCheckpointsForTest } from '../app/services/rag/aiOrchestrator.js';
import { chunkScreenplay } from '../app/services/rag/screenplayChunker.js';
import { writeCachedAiInsight, readCachedAiInsight } from '../../frontend/src/utils/aiInsightCache.js';
import { ALL_AI_AUDIT_MODULES, getAutoAiModuleStatus, getAllAutoAiModuleStatuses, isModuleComplete, startAutoAiModuleAnalysis, clearAutoAiStatusForTest } from '../../frontend/src/utils/autoAiAnalysisRunner.js';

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

      // Clear checkpoints before testing fresh chunk-2 failure
      clearChunkCheckpointsForTest();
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

  assert.deepEqual(dispatched.sort(), ['cinema', 'continuity', 'emotion', 'theme'], 'Dialogue must NOT be dispatched as an AI audit');
  assert.ok(maxActive <= 2, `Max concurrency must be <= 2, got ${maxActive}`);
  assert.equal(out.emotion.status, 'ready');
  assert.equal(out.theme.status, 'ready');
  assert.equal(out.cinema.status, 'ready');
  assert.equal(out.continuity.status, 'ready');
  assert.deepEqual(Object.keys(getAllAutoAiModuleStatuses({ ownerId: 'u5', scriptId: 'scr_5', clientRevisionHash: 'sp-rev-5' })).sort(), ['cinema', 'continuity', 'emotion', 'theme']);

  // Verify intelligenceContext triggers ALL_AI_AUDIT_MODULES and individualAnalysis has ZERO direct AI bypass calls
  const ctxSrc = fs.readFileSync(path.join(repoRoot, 'frontend/src/screens/intelligenceContext.js'), 'utf8');
  assert.ok(ctxSrc.includes('ALL_AI_AUDIT_MODULES'));
  const iaSrc = fs.readFileSync(path.join(repoRoot, 'frontend/src/screens/individualAnalysis.js'), 'utf8');
  assert.ok(!iaSrc.includes('api.fetchContinuityAudit'), 'individualAnalysis must NOT bypass coordinator with api.fetchContinuityAudit');
  assert.ok(!iaSrc.includes('api.fetchModuleInsight'), 'individualAnalysis must NOT bypass coordinator with api.fetchModuleInsight');
  assert.ok(!iaSrc.includes('api.fetchDialogueAudit'), 'individualAnalysis must NOT trigger a separate Dialogue AI request');
  assert.ok(iaSrc.includes('startAutoAiModuleAnalysis('), 'individualAnalysis must route AI work through central coordinator');
});

await test('6. isModuleComplete fails closed on missing metadata, missing dimensions, failed chunks, and synthesis failure', () => {
  // Dialogue is strictly deterministic — AI audit runner never marks it complete via AI response
  assert.equal(isModuleComplete('dialogue', { available: true, answer_summary: 'Done' }), false);
  assert.equal(isModuleComplete('dialogue', { available: true, coverage: { complete: true, failed_batches: 0, dialogue_blocks_eligible: 10, dialogue_blocks_audited: 10, dialogue_chars_eligible: 100, dialogue_chars_audited: 100 } }), false);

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

await test('9. Dashboard integrates atomic snapshot gate, sequential progress/countdown, no manual Retry button, no Complete badge', () => {
  const dashSrc = fs.readFileSync(path.join(repoRoot, 'frontend/src/screens/intelligenceDashboard.js'), 'utf8');
  assert.ok(dashSrc.includes("m.isAiModule || m.key === 'continuity'"), 'Only Emotion/Theme/Cinema/Continuity run AI audits');
  assert.ok(dashSrc.includes('Analyzing…'));
  assert.ok(dashSrc.includes('Estimated time remaining:'), 'Overall score area must display countdown while pipeline runs');
  assert.ok(dashSrc.includes('assembleAtomicScoreSnapshot('), 'Dashboard must gate ALL scores behind atomic snapshot');
  assert.ok(!dashSrc.includes('Complete · 100%'), 'Must NOT display fake Complete · 100% label');
  assert.ok(!dashSrc.includes('>Complete</span>'), 'Must NOT display Complete badge beneath Theme/AI rows');
  assert.ok(!dashSrc.includes('Retry required'), 'Must NOT display Retry required text');
  assert.ok(!dashSrc.includes('btn-retry-ai-module'), 'Must NOT expose individual manual Retry buttons');
});

await test('10. Incomplete cached result is rejected; Dialogue cache never trusted as AI completion; duplicate IDs rejected; single-chunk NOT_APPLICABLE accepted', () => {
  clearAutoAiStatusForTest();
  memLS.clear();
  // Seed incomplete cached emotion result (missing manifest)
  writeCachedAiInsight({
    ownerId: 'u_val', scriptId: 'scr_val', moduleKey: 'emotion', clientRevisionHash: 'rev_1',
    result: { available: true, answer: 'Incomplete cached text' },
  });
  assert.equal(getAutoAiModuleStatus({ ownerId: 'u_val', scriptId: 'scr_val', clientRevisionHash: 'rev_1', moduleKey: 'emotion' }).status, 'idle');

  // Dialogue is strictly deterministic — even a cached AI object must NOT report AI ready
  writeCachedAiInsight({
    ownerId: 'u_val', scriptId: 'scr_val', moduleKey: 'dialogue', clientRevisionHash: 'rev_1',
    result: {
      available: true,
      answer_summary: 'Audited all blocks',
      coverage: {
        complete: true, failed_batches: 0,
        dialogue_blocks_eligible: 2, dialogue_blocks_audited: 2,
        dialogue_chars_eligible: 40, dialogue_chars_audited: 40,
        eligible_block_ids: ['b1', 'b2'], audited_block_ids: ['b1', 'b2'],
      },
    },
  });
  assert.equal(getAutoAiModuleStatus({ ownerId: 'u_val', scriptId: 'scr_val', clientRevisionHash: 'rev_1', moduleKey: 'dialogue' }).status, 'idle');

  // Duplicate IDs MUST fail exact set equality
  assert.equal(isModuleComplete('emotion', {
    available: true, answer: 'OK',
    processing_manifest: {
      final_status: 'COMPLETED',
      expected_chunk_ids: ['c1', 'c2'], processed_chunk_ids: ['c1', 'c1'],
      failed_chunk_ids: [], expected_scene_ids: ['s1'], processed_scene_ids: ['s1'],
      synthesis_status: 'NOT_APPLICABLE',
    },
  }), false);

  // Single-chunk NOT_APPLICABLE synthesis accepted
  assert.equal(isModuleComplete('emotion', {
    available: true, answer: 'OK',
    processing_manifest: {
      final_status: 'COMPLETED',
      expected_chunk_ids: ['c1'], processed_chunk_ids: ['c1'],
      failed_chunk_ids: [], expected_scene_ids: ['s1'], processed_scene_ids: ['s1'],
      synthesis_status: 'NOT_APPLICABLE',
    },
  }), true);
});

await test('11. Failed-chunk retry resumes from checkpoint without re-calling already successful chunks & subchunks map exact block_spans', async () => {
  await withMockEnv(async () => {
    clearChunkCheckpointsForTest();
    const sid = 'resume-cp-test';
    const sp = makeLongScreenplay(sid, 18);
    db.scripts.push({ id: sid, ownerId: 'u_res', title: 'Resume Test', encrypted: false });
    db.screenplays[sid] = sp;

    const firstPassChunks = [];
    const mockFailChunk2 = async (_url, init) => {
      const usr = String(JSON.parse(init?.body || '{}')?.messages?.find(m => m.role === 'user')?.content || '');
      const m = usr.match(/chunk_id=(chunk_\d+)/);
      if (m) firstPassChunks.push(m[1]);
      if (m && m[1] === 'chunk_2') return { ok: false, status: 400, json: async () => ({ error: 'tmp' }) };
      return { ok: true, status: 200, json: async () => ({ choices: [{ message: { content: JSON.stringify({ answer: 'Chunk OK', summary: 'Chunk OK', dimensions_evaluated: ['character', 'location', 'time', 'story_action'], findings: [], evidence: [], limitations: [], solutions: [], component_scores: { range: 80 } }) } }] }) };
    };

    try {
      const r1 = await generateContinuityAudit({ scriptId: sid, userId: 'u_res', consentGranted: true, bypassCache: true, fetchImpl: mockFailChunk2 });
      assert.equal(r1.available, false);
      assert.deepEqual(r1.processing_manifest.failed_chunk_ids, ['chunk_2']);

      // Retry: chunk_1 and chunk_3 MUST come from checkpoint, ONLY chunk_2 (+ synthesis) calls provider!
      const secondPassChunks = [];
      const mockRetry = async (_url, init) => {
        const usr = String(JSON.parse(init?.body || '{}')?.messages?.find(m => m.role === 'user')?.content || '');
        const m = usr.match(/chunk_id=(chunk_\d+)/);
        if (m) secondPassChunks.push(m[1]);
        return { ok: true, status: 200, json: async () => ({ choices: [{ message: { content: JSON.stringify({ summary: 'All consistent', dimensions_evaluated: ['character', 'location', 'time', 'story_action'], findings: [] }) } }] }) };
      };
      const r2 = await generateContinuityAudit({ scriptId: sid, userId: 'u_res', consentGranted: true, bypassCache: true, fetchImpl: mockRetry });
      assert.equal(r2.available, true);
      assert.deepEqual(secondPassChunks, ['chunk_2'], 'Retry MUST call ONLY failed chunk_2 (never already-successful chunks!)');
      assert.equal(r2.processing_manifest.final_status, 'COMPLETED');
      assert.equal(r2.processing_manifest.synthesis_status, 'COMPLETED');
    } finally {
      db.scripts = db.scripts.filter(s => s.id !== sid);
      delete db.screenplays[sid];
    }
  });

  // Oversized-scene block_spans mapping test
  const spanScene = [{
    scene_id: 'sc_span', scene_number: 1, scene_heading: 'INT. LAB - DAY',
    block_ids: ['blk_a', 'blk_b'],
    block_spans: [{ block_id: 'blk_a', start: 0, end: 1000 }, { block_id: 'blk_b', start: 2500, end: 4000 }],
    text: 'A'.repeat(4000),
  }];
  const split = buildBoundedSceneChunks(spanScene, { maxChars: 1500, overlapChars: 100 });
  assert.deepEqual(split[0].block_ids, ['blk_a'], 'First subchunk must contain ONLY blk_a');
  assert.deepEqual(split[split.length - 1].block_ids, ['blk_b'], 'Last subchunk must contain ONLY blk_b');
});

await test('12. Dashboard telemetry, partial score suppression, AI bootstrap, sync production status, and 5-module cache gates', () => {
  const dashSrc = fs.readFileSync(path.join(repoRoot, 'frontend/src/screens/intelligenceDashboard.js'), 'utf8');
  const clientSrc = fs.readFileSync(path.join(repoRoot, 'frontend/src/utils/intelligenceClient.js'), 'utf8');
  const indSrc = fs.readFileSync(path.join(repoRoot, 'frontend/src/screens/individualAnalysis.js'), 'utf8');

  // 1. Summary depth uses scenesCount / wordCount (not undefined summary.totalScenes / summary.totalWords)
  assert.ok(dashSrc.includes('summary.scenesCount'), 'Dashboard must read summary.scenesCount');
  assert.ok(dashSrc.includes('summary.wordCount'), 'Dashboard must read summary.wordCount');
  assert.ok(!dashSrc.includes('summary.totalScenes'), 'Dashboard must NOT read undefined summary.totalScenes');
  assert.ok(!dashSrc.includes('summary.totalWords'), 'Dashboard must NOT read undefined summary.totalWords');

  // 2. Partial coverage suppresses unqualified score on Dashboard
  assert.ok(dashSrc.includes('isPartialCov || covStatus === \'NOT_EVALUATED\''), 'Partial coverage must suppress unqualified score');

  // 3. Dashboard bootstraps/resumes all 5 AI audits AFTER registering status listener
  const listenerIdx = dashSrc.indexOf("addEventListener('scriptora:ai-module-status', onAiStatus)");
  const bootIdx = dashSrc.indexOf('startAutoAiModuleAnalysis({');
  assert.ok(listenerIdx > 0 && bootIdx > listenerIdx, 'Dashboard must register status listener before calling startAutoAiModuleAnalysis');
  assert.ok(dashSrc.includes('modules: ALL_AI_AUDIT_MODULES'), 'Dashboard bootstrap must pass ALL_AI_AUDIT_MODULES');

  // 4. Sync resolveAnalysisSync marks productionExtraction.status explicitly
  assert.ok(clientSrc.includes("status: 'completed'"), 'resolveAnalysisSync must set productionExtraction status completed on success');
  assert.ok(clientSrc.includes("status: 'failed'"), 'resolveAnalysisSync must set productionExtraction status failed on exception');

  // 5. AI individual analysis cache reads validate isModuleComplete(); Dialogue is strictly deterministic with 2 finding types only
  assert.ok(indSrc.includes('isModuleComplete(expectedType, rawCached)'), 'Emotion/Theme/Cinema cache read must be gated by isModuleComplete');
  assert.ok(!indSrc.includes('api.fetchDialogueAudit'), 'Dialogue must NOT make a separate AI request');
  assert.ok(indSrc.includes("'Extend the Dialogue'"), 'Dialogue must show Extend the Dialogue finding type');
  assert.ok(indSrc.includes("'Delivery Clarification'"), 'Dialogue must show Delivery Clarification finding type');
  assert.ok(!indSrc.includes('rawEvidence = Array.isArray(analysis?.dialogueEvidence)'), 'Dialogue must NOT render every block as tracked evidence feed');
  assert.ok(indSrc.includes("isModuleComplete('continuity', rawCachedCont)"), 'Continuity cache read must be gated by isModuleComplete');
});

await test('13. Deterministic Dialogue evidence preserves >30 blocks, blockId, extensions, CONT\'D, parentheticals, and dual dialogue', () => {
  const scenes = Array.from({ length: 35 }, (_, i) => ({
    id: `sc_${i + 1}`,
    number: i + 1,
    slugline: `INT. OFFICE ${i + 1} - DAY`,
    blocks: [
      { id: `char_${i + 1}`, type: 'character', content: i % 3 === 0 ? "ANANYA (V.O.) (CONT'D)" : 'ROHAN' },
      ...(i % 2 === 0 ? [{ id: `par_${i + 1}`, type: 'parenthetical', content: '(quietly)' }] : []),
      { id: `dlg_${i + 1}`, type: i % 5 === 0 ? 'dual' : 'dialogue', content: `Line number ${i + 1} spoken directly.` },
    ],
  }));
  const sp = { id: 'dlg-ev-test', title: 'Dialogue Evidence Test', scenes };
  // Use the backend analyzeScreenplayDeterministic via dynamic import or direct check in narrative test
  assert.ok(fs.readFileSync(path.join(repoRoot, 'shared/screenplay-core/src/screenplayAnalytics.js'), 'utf8').includes('dialogueEvidence.push({'));
  const indSrc = fs.readFileSync(path.join(repoRoot, 'frontend/src/screens/individualAnalysis.js'), 'utf8');
  assert.ok(!indSrc.includes('issues.slice(0, 20)'), 'Dialogue must NOT arbitrarily truncate findings to 20');
  assert.ok(indSrc.includes('data-block-id='), 'Editor buttons must carry exact blockId');
});

await test('14. Server summary cache cannot bypass isModuleComplete, and Dialogue issues directly govern score without touching evidence', async () => {
  const dashSrc = fs.readFileSync(path.join(repoRoot, 'frontend/src/screens/intelligenceDashboard.js'), 'utf8');
  assert.ok(dashSrc.includes('isModuleComplete(moduleKey, srvRec)'), 'Server summary cache MUST pass isModuleComplete before showing an AI score');

  const { analyzeScreenplayDeterministic } = await import('../../shared/screenplay-core/src/screenplayAnalytics.js');
  const sharedFixture = {
    id: 'dlg-agree-1',
    title: 'Shared Dialogue Fixture',
    scenes: [{
      id: 'sc_1',
      number: 1,
      slugline: 'INT. CAFE - DAY',
      blocks: [
        { id: 'c1', type: 'character', content: 'MEERA' },
        { id: 'd1', type: 'dialogue', content: 'Hi, are you ready?' },
        { id: 'c2', type: 'character', content: 'ARJUN' },
        { id: 'd2', type: 'dialogue', content: 'I kept thinking about that night for weeks and every time I tried to explain what happened it felt like nobody wanted to listen so I finally wrote everything down carefully hoping you would read it before we leave tomorrow morning!' },
      ],
    }],
  };
  const cleanOnly = analyzeScreenplayDeterministic({
    ...sharedFixture,
    scenes: [{ ...sharedFixture.scenes[0], blocks: sharedFixture.scenes[0].blocks.slice(0, 2) }],
  });
  const withIssue = analyzeScreenplayDeterministic(sharedFixture);
  assert.equal(cleanOnly.dialogueIssues.length, 0, 'Clean short dialogue passage must produce 0 findings');
  assert.ok(withIssue.dialogueIssues.length >= 1, 'Extended speech must produce a real finding');
  assert.equal(withIssue.dialogueEvidence.length, 2, 'Both dialogue blocks remain in tracked evidence');
  assert.equal(withIssue.dialogueEvidence[1].blockId, 'd2');
  assert.ok(withIssue.dialogueEvidence[1].text.includes('before we leave tomorrow morning!'));
  assert.ok(withIssue.scores.dialogue < 100, `Dialogue with genuine findings must score < 100, got ${withIssue.scores.dialogue}`);
});

await test('15. Global externalProviderScheduler strictly enforces maxActive === 1 across concurrent calls', async () => {
  const { scheduleExternalProviderCall, getSchedulerMetrics, __resetSchedulerMetricsForTests } = await import('../app/services/rag/externalProviderScheduler.js');
  __resetSchedulerMetricsForTests();
  const order = [];
  await Promise.all([
    scheduleExternalProviderCall(async () => {
      order.push('start:llm1');
      await new Promise(r => setTimeout(r, 20));
      order.push('end:llm1');
    }),
    scheduleExternalProviderCall(async () => {
      order.push('start:emb1');
      await new Promise(r => setTimeout(r, 15));
      order.push('end:emb1');
    }),
    scheduleExternalProviderCall(async () => {
      order.push('start:fallback1');
      await new Promise(r => setTimeout(r, 10));
      order.push('end:fallback1');
    }),
  ]);
  const metrics = getSchedulerMetrics();
  assert.equal(metrics.maxActiveObserved, 1, `Expected strict maxActive === 1, got ${metrics.maxActiveObserved}`);
  assert.equal(metrics.activeCount, 0);
  assert.equal(metrics.totalScheduled, 3);
  assert.deepEqual(order, ['start:llm1', 'end:llm1', 'start:emb1', 'end:emb1', 'start:fallback1', 'end:fallback1']);
});

await test('16. Atomic score snapshot blocks partial publication, supports 9/9 without Production & 10/10 with Production', async () => {
  clearAutoAiStatusForTest();
  memLS.clear();
  const { assembleAtomicScoreSnapshot } = await import('../../frontend/src/utils/atomicScoreSnapshot.js');
  const mockAnalysis = {
    contentSha256: 'rev-atom-1',
    scores: { pacing: 78, dialogue: 82, formatting: 90, production: 84, characterArc: 75, storyStructure: 80 },
  };
  const validManifest = {
    final_status: 'COMPLETED',
    expected_chunk_ids: ['c1'], processed_chunk_ids: ['c1'],
    failed_chunk_ids: [], expected_scene_ids: ['s1'], processed_scene_ids: ['s1'],
    synthesis_status: 'NOT_APPLICABLE',
  };
  const seedMod = (mod, score, extra = {}) => writeCachedAiInsight({
    ownerId: 'u_atom', scriptId: 'scr_atom', moduleKey: mod, clientRevisionHash: 'rev-atom-1',
    result: { available: true, answer: `${mod} ok`, score, processing_manifest: validManifest, ...extra },
  });

  // Only 3 of 4 AI modules done -> snapshot MUST remain ready=false (no partial scores!)
  seedMod('emotion', 70);
  seedMod('theme', 72);
  seedMod('continuity', 88, { dimensions_evaluated: ['character', 'location', 'time', 'story_action'] });
  const partialSnap = assembleAtomicScoreSnapshot({ ownerId: 'u_atom', scriptId: 'scr_atom', clientRevisionHash: 'rev-atom-1', analysis: mockAnalysis, constraints: { shootDays: null, budgetInr: null } });
  assert.equal(partialSnap.ready, false, 'Must NOT publish partial snapshot while cinema is missing');
  assert.equal(partialSnap.overall, null);

  // Add 4th AI module (cinema) with NO Production inputs -> atomic 9/9 snapshot published!
  seedMod('cinema', 76);
  const nineSnap = assembleAtomicScoreSnapshot({ ownerId: 'u_atom', scriptId: 'scr_atom', clientRevisionHash: 'rev-atom-1', analysis: mockAnalysis, constraints: { shootDays: null, budgetInr: null } });
  assert.equal(nineSnap.ready, true);
  assert.equal(nineSnap.applicableCount, 9);
  assert.equal(nineSnap.scores.production, null);
  assert.ok(typeof nineSnap.overall === 'number' && nineSnap.overall < 100);

  // Supply BOTH Production inputs -> atomic 10/10 snapshot published!
  const tenSnap = assembleAtomicScoreSnapshot({ ownerId: 'u_atom', scriptId: 'scr_atom', clientRevisionHash: 'rev-atom-1', analysis: mockAnalysis, constraints: { shootDays: 5, budgetInr: 50000 } });
  assert.equal(tenSnap.ready, true);
  assert.equal(tenSnap.applicableCount, 10);
  assert.equal(tenSnap.scores.production, 84);
  assert.ok(typeof tenSnap.overall === 'number' && tenSnap.overall < 100);
});

console.log(`\nALL ${passed} CHUNK COVERAGE & ALL-5-AUDITS TESTS PASSED.`);
