import assert from 'node:assert/strict';
import { db } from '../app/models/db.js';
import {
  generateDialogueAudit,
  generateModuleSolution,
} from '../app/services/rag/aiOrchestrator.js';
import { clearMemoryAiCacheForTest } from '../app/services/rag/aiCacheService.js';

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
    if (prevKey === undefined) delete process.env.SCRIPTORA_LLM_API_KEY; else process.env.SCRIPTORA_LLM_API_KEY = prevKey;
    if (prevProv === undefined) delete process.env.SCRIPTORA_LLM_PROVIDER; else process.env.SCRIPTORA_LLM_PROVIDER = prevProv;
  }
};

// 1. Dialogue block > 320 chars with valid finding near its end
await test('1. Dialogue block >320 chars preserves full text and accepts valid finding near its end', async () => {
  await withMockEnv(async () => {
    clearMemoryAiCacheForTest();
    const sid = 'patch-long-320';
    const tailPhrase = 'TAIL_PHRASE_NEVER_TRUNCATE_ME.';
    const longDlg = `${'We keep walking through the silent rain. '.repeat(12)}${tailPhrase}`;
    assert(longDlg.length > 450);

    db.scripts.push({ id: sid, ownerId: 'u_p1', title: 'Long 320', encrypted: false });
    db.screenplays[sid] = {
      id: sid,
      title: 'Long 320',
      scenes: [{
        id: 'sc_1',
        number: 1,
        slugline: 'EXT. ROAD - NIGHT',
        blocks: [
          { id: 'c1', type: 'character', content: 'KAVYA' },
          { id: 'd1', type: 'dialogue', content: longDlg },
        ],
      }],
    };

    let sawTail = false;
    const mockFetch = async (_url, opts) => {
      if (String(opts?.body || '').includes(tailPhrase)) sawTail = true;
      return {
        ok: true,
        status: 200,
        json: async () => ({
          choices: [{
            message: {
              content: JSON.stringify({
                available: true,
                answer_summary: 'Checked full block.',
                findings: [{
                  id: 'f_tail',
                  type: 'extended_dialogue',
                  severity: 'INFO',
                  confidence: 0.85,
                  scene_id: 'sc_1',
                  block_id: 'd1',
                  character: 'KAVYA',
                  quote: tailPhrase,
                  reason: 'Closing sentence arrives after heavy repetition.',
                  suggestion: 'Trim repeated setup lines so the closing beat lands harder.',
                }],
              }),
            },
          }],
        }),
      };
    };

    try {
      const res = await generateDialogueAudit({ scriptId: sid, userId: 'u_p1', consentGranted: true, fetchImpl: mockFetch, saveShardFn: async () => true });
      assert(sawTail, 'LLM prompt MUST contain text past char 320');
      assert.equal(res.coverage.complete, true);
      assert.equal(res.coverage.dialogue_chars_audited, longDlg.length);
      assert.equal(res.findings.length, 1);
      assert.equal(res.findings[0].quote, tailPhrase);
    } finally {
      db.scripts = db.scripts.filter(s => s.id !== sid);
      delete db.screenplays[sid];
    }
  });
});

// 2. Oversized dialogue block (>3500 chars) spanning multiple chunks without omitted text or duplicate findings
await test('2. Oversized dialogue block spans multiple chunks with full char coverage and deduplicated findings', async () => {
  await withMockEnv(async () => {
    clearMemoryAiCacheForTest();
    const sid = 'patch-oversized';
    const hugeDlg = `${'Sentence one flows into the next without stopping. '.repeat(190)}FINAL_OVERFLOW_SENTENCE.`;
    assert(hugeDlg.length > 9000);

    db.scripts.push({ id: sid, ownerId: 'u_p2', title: 'Huge', encrypted: false });
    db.screenplays[sid] = {
      id: sid,
      title: 'Huge',
      scenes: [{
        id: 'sc_1',
        number: 1,
        slugline: 'INT. HALL - DAY',
        blocks: [
          { id: 'c1', type: 'character', content: 'DEV' },
          { id: 'd1', type: 'dialogue', content: hugeDlg },
        ],
      }],
    };

    let chunkCalls = 0;
    let sawEnd = false;
    const mockFetch = async (_url, opts) => {
      chunkCalls += 1;
      if (String(opts?.body || '').includes('FINAL_OVERFLOW_SENTENCE.')) sawEnd = true;
      return {
        ok: true,
        status: 200,
        json: async () => ({
          choices: [{
            message: {
              content: JSON.stringify({
                available: true,
                answer_summary: 'Checked chunk.',
                findings: [{
                  id: `dup_${chunkCalls}`,
                  type: 'extended_dialogue',
                  severity: 'WARNING',
                  confidence: 0.9,
                  scene_id: 'sc_1',
                  block_id: 'd1',
                  character: 'DEV',
                  quote: 'Sentence one flows into the next without stopping.',
                  reason: 'Very long continuous monologue.',
                  suggestion: 'Break up with action beats.',
                }],
              }),
            },
          }],
        }),
      };
    };

    try {
      const res = await generateDialogueAudit({ scriptId: sid, userId: 'u_p2', consentGranted: true, fetchImpl: mockFetch, saveShardFn: async () => true });
      assert(chunkCalls >= 2, `Expected oversized block to span >=2 chunks/batches, got ${chunkCalls}`);
      assert(sawEnd, 'Final chunk must reach the LLM');
      assert.equal(res.coverage.complete, true);
      assert.equal(res.coverage.dialogue_chars_audited, hugeDlg.length);
      assert.equal(res.findings.length, 1, 'Overlapping chunk findings must deduplicate to 1');
    } finally {
      db.scripts = db.scripts.filter(s => s.id !== sid);
      delete db.screenplays[sid];
    }
  });
});

// 3 & 4. Incorrect speaker attribution rejected; valid V.O. / O.S. / dual dialogue preserved
await test('3/4. Mismatched speaker attribution is rejected while valid V.O., O.S., and dual dialogue succeed', async () => {
  await withMockEnv(async () => {
    clearMemoryAiCacheForTest();
    const sid = 'patch-speaker';
    db.scripts.push({ id: sid, ownerId: 'u_p3', title: 'Speakers', encrypted: false });
    db.screenplays[sid] = {
      id: sid,
      title: 'Speakers',
      scenes: [{
        id: 'sc_1',
        number: 1,
        slugline: 'INT. ROOM - NIGHT',
        blocks: [
          { id: 'c1', type: 'character', content: 'ANJALI (V.O.)' },
          { id: 'd1', type: 'dialogue', content: 'I remembered every promise.' },
          { id: 'c2', type: 'character', content: 'ROHAN (O.S.)' },
          { id: 'd2', type: 'dual', content: 'Open the gate right now!' },
        ],
      }],
    };

    const mockFetch = async () => ({
      ok: true,
      status: 200,
      json: async () => ({
        choices: [{
          message: {
            content: JSON.stringify({
              available: true,
              answer_summary: 'Checked speakers.',
              findings: [
                {
                  id: 'f_mismatch',
                  type: 'speaker_attribution',
                  severity: 'WARNING',
                  confidence: 0.9,
                  scene_id: 'sc_1',
                  block_id: 'd1',
                  character: 'ROHAN', // wrong! actual preceding cue is ANJALI (V.O.)
                  quote: 'I remembered every promise.',
                  reason: 'Mismatched claim.',
                  suggestion: 'Check cue.',
                },
                {
                  id: 'f_valid_dual',
                  type: 'delivery_clarification',
                  severity: 'INFO',
                  confidence: 0.8,
                  scene_id: 'sc_1',
                  block_id: 'd2',
                  character: 'ROHAN (O.S.)',
                  quote: 'Open the gate right now!',
                  reason: 'Urgency could be playful or panicked.',
                  suggestion: 'Clarify tone if needed.',
                },
              ],
            }),
          },
        }],
      }),
    });

    try {
      const res = await generateDialogueAudit({ scriptId: sid, userId: 'u_p3', consentGranted: true, fetchImpl: mockFetch, saveShardFn: async () => true });
      assert.equal(res.findings.length, 1);
      assert.equal(res.findings[0].block_id, 'd2');
      assert.equal(res.findings[0].character, 'ROHAN (O.S.)');
      assert(res.rejected_findings.some(r => r.reason === 'mismatched_speaker_attribution'));
    } finally {
      db.scripts = db.scripts.filter(s => s.id !== sid);
      delete db.screenplays[sid];
    }
  });
});

// 5, 6, 7, 8. Get Solution scene/block relationship integrity
await test('5/6/7/8. Get Solution accepts valid pair, rejects cross-scene block, rejects conflicting scene_id/number, and returns null refs when unresolved', async () => {
  await withMockEnv(async () => {
    clearMemoryAiCacheForTest();
    const sid = 'patch-sol-rel';
    db.scripts.push({ id: sid, ownerId: 'u_p5', title: 'Sol Rel', encrypted: false });
    db.screenplays[sid] = {
      id: sid,
      title: 'Sol Rel',
      scenes: [
        { id: 'sc_1', number: 1, slugline: 'INT. A - DAY', blocks: [{ id: 'blk_1', type: 'action', content: 'Alpha beat.' }] },
        { id: 'sc_2', number: 2, slugline: 'INT. B - NIGHT', blocks: [{ id: 'blk_2', type: 'action', content: 'Beta beat.' }] },
      ],
    };

    const makeMock = (sceneId, blockId) => async () => ({
      ok: true,
      status: 200,
      json: async () => ({
        choices: [{ message: { content: JSON.stringify({ solution: 'Tighten beat.', scene_id: sceneId, block_id: blockId }) } }],
      }),
    });

    try {
      // 5. Valid pair
      const valid = await generateModuleSolution({
        scriptId: sid, userId: 'u_p5', moduleKey: 'cinema', limitationId: 'ok_pair',
        limitationText: 'Visual beat.', targetSceneId: 'sc_2', targetSceneNumber: 2, targetBlockId: 'blk_2',
        consentGranted: true, fetchImpl: makeMock('sc_2', 'blk_2'), saveShardFn: async () => true,
      });
      assert.equal(valid.target_resolved, true);
      assert.equal(valid.scene_id, 'sc_2');
      assert.equal(valid.block_id, 'blk_2');

      // 6. Block ID from Scene 1 paired with Scene 2 -> rejected!
      const cross = await generateModuleSolution({
        scriptId: sid, userId: 'u_p5', moduleKey: 'cinema', limitationId: 'cross_blk',
        limitationText: 'Cross beat.', targetSceneId: 'sc_2', targetBlockId: 'blk_1',
        consentGranted: true, fetchImpl: makeMock('sc_2', 'blk_1'), saveShardFn: async () => true,
      });
      assert.equal(cross.target_resolved, false);
      assert.equal(cross.scene_id, null);
      assert.equal(cross.block_id, null);

      // 7. Conflicting scene_id and scene_number -> rejected!
      const conflict = await generateModuleSolution({
        scriptId: sid, userId: 'u_p5', moduleKey: 'cinema', limitationId: 'conflict_sc',
        limitationText: 'Conflict beat.', targetSceneId: 'sc_1', targetSceneNumber: 2,
        consentGranted: true, fetchImpl: makeMock('sc_1', 'blk_1'), saveShardFn: async () => true,
      });
      assert.equal(conflict.target_resolved, false);
      assert.equal(conflict.scene_id, null);
      assert.equal(conflict.block_id, null);

      // 8. Unresolved target -> null refs
      const unresolved = await generateModuleSolution({
        scriptId: sid, userId: 'u_p5', moduleKey: 'cinema', limitationId: 'missing_tgt',
        limitationText: 'zzzznonexistenttokenxyz',
        consentGranted: true, fetchImpl: makeMock('sc_999', 'blk_999'), saveShardFn: async () => true,
      });
      assert.equal(unresolved.target_resolved, false);
      assert.equal(unresolved.scene_id, null);
      assert.equal(unresolved.block_id, null);
    } finally {
      db.scripts = db.scripts.filter(s => s.id !== sid);
      delete db.screenplays[sid];
    }
  });
});

console.log(`\nALL ${passed} FINAL CORRECTNESS PATCH TESTS PASSED`);
