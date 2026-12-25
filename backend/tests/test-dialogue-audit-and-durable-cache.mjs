import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { db } from '../app/models/db.js';
import {
  generateDialogueAudit,
  generateModuleInsight,
  generateModuleSolution,
} from '../app/services/rag/aiOrchestrator.js';
import {
  clearMemoryAiCacheForTest,
  hydrateAiCacheRecords,
  getAiCacheSummary,
  getCachedAiRecord,
  deleteScriptAiCache,
} from '../app/services/rag/aiCacheService.js';
import { chunkScreenplay } from '../app/services/rag/screenplayChunker.js';
import { analyzeScreenplayDeterministic } from '../../shared/screenplay-core/src/screenplayAnalytics.js';
import {
  extractProductionBreakdownDeterministic,
  SUPPORTED_PRODUCTION_CATEGORIES,
} from '../../shared/screenplay-core/src/productionExtractor.js';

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
    if (prevKey === undefined) delete process.env.SCRIPTORA_LLM_API_KEY; else process.env.SCRIPTORA_LLM_API_KEY = prevKey;
    if (prevProv === undefined) delete process.env.SCRIPTORA_LLM_PROVIDER; else process.env.SCRIPTORA_LLM_PROVIDER = prevProv;
  }
};

// A. Contextual Dialogue AI Audit
await test('A1: Dialogue AI audit validates scene_id, block_id, verbatim quote, sends scene context, deduplicates concurrent calls, and caches durably', async () => {
  await withMockEnv(async () => {
    clearMemoryAiCacheForTest();
    const sid = 'dlg-audit-test-1';
    const shards = new Map();
    const mockSaveShard = async (kind, id, payload) => { shards.set(`${kind}:${id}`, payload); return true; };

    db.scripts.push({ id: sid, ownerId: 'u_a', title: 'Audit', encrypted: false });
    db.screenplays[sid] = {
      id: sid,
      title: 'Audit',
      scenes: [{
        id: 'sc_1',
        number: 1,
        slugline: 'INT. OFFICE - DAY',
        blocks: [
          { id: 'b_1', type: 'action', content: 'Arjun stares at the locked ledger.' },
          { id: 'b_2', type: 'character', content: 'ARJUN' },
          { id: 'b_3', type: 'dialogue', content: 'I told you yesterday I never signed those papers.' },
          { id: 'b_4', type: 'character', content: 'MEERA (O.S.)' },
          { id: 'b_5', type: 'dialogue', content: 'Then explain the ink on page four.' },
        ],
      }],
    };

    let llmCalls = 0;
    let sawContext = false;
    const mockFetch = async (_url, opts) => {
      llmCalls += 1;
      const bodyStr = String(opts?.body || '');
      sawContext = bodyStr.includes('block_id=b_3') && bodyStr.includes('Arjun stares at the locked ledger.');
      await new Promise(r => setTimeout(r, 25));
      return {
        ok: true,
        status: 200,
        json: async () => ({
          choices: [{
            message: {
              content: JSON.stringify({
                available: true,
                answer_summary: 'One delivery nuance worth checking.',
                findings: [
                  {
                    id: 'f_ok',
                    type: 'delivery_clarification',
                    severity: 'INFO',
                    confidence: 0.78,
                    scene_id: 'sc_1',
                    scene_number: 1,
                    block_id: 'b_3',
                    character: 'ARJUN',
                    quote: 'I told you yesterday I never signed those papers.',
                    reason: 'Subtext could be defensive or calm depending on performance.',
                    suggestion: 'Consider a subtle action beat or optional parenthetical only if concealed tension is intended.',
                    source: 'ai',
                    status: 'needs_review',
                  },
                  { id: 'f_bad_scene', type: 'extended_dialogue', scene_id: 'sc_999', block_id: 'b_3', quote: 'fake' },
                  { id: 'f_bad_blk', type: 'extended_dialogue', scene_id: 'sc_1', block_id: 'b_999', quote: 'fake' },
                  { id: 'f_bad_quote', type: 'speaker_attribution', scene_id: 'sc_1', block_id: 'b_3', quote: 'Not verbatim in block!' },
                ],
              }),
            },
          }],
        }),
      };
    };

    try {
      // Concurrent identical calls -> exactly 1 LLM call
      const [r1, r2] = await Promise.all([
        generateDialogueAudit({ scriptId: sid, userId: 'u_a', consentGranted: true, fetchImpl: mockFetch, saveShardFn: mockSaveShard }),
        generateDialogueAudit({ scriptId: sid, userId: 'u_a', consentGranted: true, fetchImpl: mockFetch, saveShardFn: mockSaveShard }),
      ]);
      assert.equal(llmCalls, 1, 'Concurrent identical requests must deduplicate to 1 LLM call');
      assert(sawContext, 'LLM prompt must include real scene/action/block context');
      assert.equal(r1.available, true);
      assert.equal(r1.findings.length, 1);
      assert.equal(r1.findings[0].block_id, 'b_3');
      assert.equal(r1.rejected_findings.length, 3);
      assert.equal(r2.findings.length, 1);
      assert.equal(shards.size, 1, 'Successful audit must persist to durable shard');

      // Subsequent call -> 0 new LLM calls (cache hit)
      const r3 = await generateDialogueAudit({ scriptId: sid, userId: 'u_a', consentGranted: true, fetchImpl: mockFetch, saveShardFn: mockSaveShard });
      assert.equal(llmCalls, 1, 'Repeated request for same revision must NOT call LLM again');
      assert.equal(r3.cached, true);
      assert.equal(r3.persisted, true);
    } finally {
      db.scripts = db.scripts.filter(s => s.id !== sid);
      delete db.screenplays[sid];
    }
  });
});

// B. Production Category Coverage Radar
await test('B1: Production radar uses exact 7 supported extractor categories, handles null vs 0, and removes Cast Presence', () => {
  assert.equal(SUPPORTED_PRODUCTION_CATEGORIES.length, 7);

  // Multi-category screenplay
  const spMulti = {
    id: 'prod-radar-1',
    scenes: [{
      id: 's1',
      number: 1,
      slugline: 'INT. GARAGE - NIGHT',
      blocks: [
        { id: 'b1', type: 'action', content: 'A black sedan parks beside a dusty flashlight and a dog.' },
        { id: 'b2', type: 'character', content: 'RAVI' },
        { id: 'b3', type: 'dialogue', content: 'Check the hood.' },
      ],
    }],
  };
  const exMulti = extractProductionBreakdownDeterministic(spMulti, 'prod-radar-1');
  const populated = SUPPORTED_PRODUCTION_CATEGORIES.filter(c => (exMulti.byCategory[c] || 0) > 0).length;
  assert(populated >= 4, `Expected >=4 populated categories, got ${populated}`);

  const outMulti = analyzeScreenplayDeterministic(spMulti, { script: { id: 'prod-radar-1' }, productionExtraction: exMulti });
  const catComp = outMulti.radarProfiles.production.find(c => c.key === 'category_coverage');
  assert(catComp, 'Production radar must include category_coverage');
  assert.equal(catComp.label, 'Production Category Coverage');
  assert.equal(catComp.value, Math.round((populated / 7) * 100));
  assert.equal(catComp.raw_value, `${populated}/7`);
  assert(!outMulti.radarProfiles.production.some(c => c.key === 'cast_density'), 'Cast Presence must be removed');

  // Extraction unavailable -> null (NOT 0)
  const outNoEx = analyzeScreenplayDeterministic(spMulti, { script: { id: 'prod-radar-1' }, productionExtraction: null });
  const noExComp = outNoEx.radarProfiles.production.find(c => c.key === 'category_coverage');
  assert.equal(noExComp.value, null);
  assert.equal(noExComp.available, false);

  // Successful empty extraction -> 0
  const outEmptyEx = analyzeScreenplayDeterministic(spMulti, { script: { id: 'prod-radar-1' }, productionExtraction: { byCategory: {} } });
  const emptyExComp = outEmptyEx.radarProfiles.production.find(c => c.key === 'category_coverage');
  assert.equal(emptyExComp.value, 0);
  assert.equal(emptyExComp.available, true);

  const graphsSrc = fs.readFileSync(path.join(repoRoot, 'frontend/src/screens/intelligenceGraphs.js'), 'utf8');
  assert(!graphsSrc.includes('speaking cast presence'), 'intelligenceGraphs.js must not mention Cast Presence');
  assert(graphsSrc.includes('Production Category Coverage'), 'intelligenceGraphs.js must describe Production Category Coverage');
});

// C & D. Durable AI Cache, Restart Hydration, Revision Invalidation, E2EE & User Isolation
await test('C1/D1: Durable cache persists across restart, isolates users, skips E2EE cloud writes, reports write failures honestly, and invalidates on 1-word edit', async () => {
  await withMockEnv(async () => {
    clearMemoryAiCacheForTest();
    const sid = 'cache-test-1';
    const shards = new Map();
    const mockSaveShard = async (kind, id, payload) => { shards.set(`${kind}:${id}`, payload); return true; };
    const mockDeleteShard = async (kind, id) => { shards.delete(`${kind}:${id}`); return true; };

    db.scripts.push({ id: sid, ownerId: 'user_A', title: 'Cache Test', encrypted: false });
    db.screenplays[sid] = {
      id: sid,
      title: 'Cache Test',
      scenes: [{ id: 's1', number: 1, slugline: 'INT. ROOM - DAY', blocks: [{ id: 'b1', type: 'action', content: 'Quiet morning light fills the room.' }] }],
    };

    let calls = 0;
    const mockFetch = async () => {
      calls += 1;
      return {
        ok: true,
        status: 200,
        json: async () => ({
          choices: [{
            message: {
              content: JSON.stringify({
                answer: 'Calm reflective tone.',
                evidence: [{ scene_id: 's1', scene_number: 1, quote: 'Quiet morning light fills the room.', reason: 'Sets mood.' }],
                limitations: ['Written text only.'],
                solutions: [{
                  limitation_id: 'lim_1',
                  limitation: 'Written text only.',
                  is_technical: false,
                  scene_id: 's1',
                  scene_number: 1,
                  block_ids: ['b1'],
                  source_quote: 'Quiet morning light fills the room.',
                  suggestion: 'Add a brief visual reaction beat.',
                }],
                component_scores: { range: 60, progression: 65, contrast: 55, tension_release: 60, transitions: 62 },
              }),
            },
          }],
        }),
      };
    };

    try {
      const r1 = await generateModuleInsight({ scriptId: sid, userId: 'user_A', moduleKey: 'emotion', isE2ee: false, consentGranted: true, fetchImpl: mockFetch, saveShardFn: mockSaveShard });
      assert.equal(calls, 1);
      assert.equal(r1.persisted, true);
      assert.equal(r1.storage_scope, 'durable_cloud');

      // Simulated server restart -> clear memory, rehydrate from shards
      clearMemoryAiCacheForTest();
      const hydratedCount = hydrateAiCacheRecords([...shards.values()].map(d => ({ data: d })));
      assert.equal(hydratedCount, 1);

      const r2 = await generateModuleInsight({ scriptId: sid, userId: 'user_A', moduleKey: 'emotion', isE2ee: false, consentGranted: true, fetchImpl: mockFetch, saveShardFn: mockSaveShard });
      assert.equal(calls, 1, 'After restart hydration, same revision must return cached result with 0 LLM calls');
      assert.equal(r2.cached, true);
      assert.equal(r2.answer, 'Calm reflective tone.');

      // Cache summary works without calling LLM
      const sha1 = chunkScreenplay(db.screenplays[sid], { scriptId: sid, ownerId: 'user_A' }).content_sha256;
      const sumA = getAiCacheSummary({ userId: 'user_A', scriptId: sid, canonicalContentSha256: sha1 });
      const sumB = getAiCacheSummary({ userId: 'user_B', scriptId: sid, canonicalContentSha256: sha1 });
      assert(sumA.emotion && sumA.emotion.score === r1.score);
      assert.equal(sumB.emotion, undefined, 'User B MUST NOT read User A cache summary');
      assert.equal(calls, 1);

      // Solution durable cache
      let solCalls = 0;
      const solFetch = async () => {
        solCalls += 1;
        return { ok: true, status: 200, json: async () => ({ choices: [{ message: { content: JSON.stringify({ solution: 'Add a quiet character gesture in Scene 1.' }) } }] }) };
      };
      const s1 = await generateModuleSolution({ scriptId: sid, userId: 'user_A', moduleKey: 'emotion', limitationId: 'lim_1', limitationText: 'Text only', consentGranted: true, fetchImpl: solFetch, saveShardFn: mockSaveShard });
      const s2 = await generateModuleSolution({ scriptId: sid, userId: 'user_A', moduleKey: 'emotion', limitationId: 'lim_1', limitationText: 'Text only', consentGranted: true, fetchImpl: solFetch, saveShardFn: mockSaveShard });
      assert.equal(solCalls, 1, 'Solution cache must prevent repeat LLM calls');
      assert.equal(s1.persisted, true);
      assert.equal(s2.cached, true);
      assert.equal(getCachedAiRecord({ userId: 'user_B', scriptId: sid, moduleKey: 'emotion', canonicalContentSha256: sha1, kind: 'solution', limitationId: 'lim_1' }), null);

      // One-word edit invalidates current revision
      db.screenplays[sid].scenes[0].blocks[0].content = 'Heavy stormy light fills the room.';
      const sha2 = chunkScreenplay(db.screenplays[sid], { scriptId: sid, ownerId: 'user_A' }).content_sha256;
      assert.notEqual(sha1, sha2);
      const sumAfterEdit = getAiCacheSummary({ userId: 'user_A', scriptId: sid, canonicalContentSha256: sha2 });
      assert.equal(sumAfterEdit.emotion, undefined, 'Old revision cache must NOT appear current after edit');

      // Failed durable write is reported honestly
      const failSave = async () => { throw new Error('disk_full'); };
      const rFail = await generateModuleInsight({ scriptId: sid, userId: 'user_A', moduleKey: 'theme', isE2ee: false, consentGranted: true, fetchImpl: mockFetch, saveShardFn: failSave });
      assert.equal(rFail.persisted, false);
      assert.equal(rFail.persistence_error, 'disk_full');

      // E2EE MUST NEVER write plaintext to cloud shard
      const shardsBeforeE2ee = shards.size;
      const rE2ee = await generateModuleInsight({ scriptId: sid, userId: 'user_A', moduleKey: 'cinema', isE2ee: true, consentGranted: true, fetchImpl: mockFetch, saveShardFn: mockSaveShard });
      assert.equal(rE2ee.storage_scope, 'memory_e2ee_only');
      assert.equal(rE2ee.persisted, false);
      assert.equal(shards.size, shardsBeforeE2ee, 'E2EE result MUST NOT be persisted to cloud shard');

      // Deletion removes script cache records
      const removed = await deleteScriptAiCache(sid, mockDeleteShard);
      assert(removed >= 1);
      assert.equal(getAiCacheSummary({ userId: 'user_A', scriptId: sid, canonicalContentSha256: sha1 }).emotion, undefined);
    } finally {
      db.scripts = db.scripts.filter(s => s.id !== sid);
      delete db.screenplays[sid];
    }
  });
});

console.log(`\nALL ${passed} DIALOGUE AUDIT, PRODUCTION RADAR & DURABLE CACHE TESTS PASSED`);
