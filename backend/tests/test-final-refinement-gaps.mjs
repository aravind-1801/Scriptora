import assert from 'node:assert/strict';
import { db } from '../app/models/db.js';
import {
  generateModuleInsight,
  generateDialogueAudit,
  generateModuleSolution,
} from '../app/services/rag/aiOrchestrator.js';
import {
  clearMemoryAiCacheForTest,
  getAiCacheSummary,
  hydrateAiCacheRecords,
} from '../app/services/rag/aiCacheService.js';
import { chunkScreenplay } from '../app/services/rag/screenplayChunker.js';
import {
  analyzeScreenplayDeterministic,
  SUPPORTED_PRODUCTION_CATEGORIES as ANALYTICS_CATS,
} from '../../shared/screenplay-core/src/screenplayAnalytics.js';
import {
  SUPPORTED_PRODUCTION_CATEGORIES as EXTRACTOR_CATS,
} from '../../shared/screenplay-core/src/productionExtractor.js';
import {
  hydrateServerAiCacheSummary,
  readServerAiSummary,
} from '../../frontend/src/utils/aiInsightCache.js';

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

// Gap 1: Cache persistence-status accuracy
await test('Gap 1: Failed cloud write stays persisted:false / memory_fallback on subsequent cache hits and in getAiCacheSummary()', async () => {
  await withMockEnv(async () => {
    clearMemoryAiCacheForTest();
    const sid = 'gap1-script';
    db.scripts.push({ id: sid, ownerId: 'u_gap1', title: 'Gap 1', encrypted: false });
    db.screenplays[sid] = {
      id: sid,
      title: 'Gap 1',
      scenes: [{ id: 's1', number: 1, slugline: 'INT. LAB - DAY', blocks: [{ id: 'b1', type: 'action', content: 'A glass vial rattles on the steel desk.' }] }],
    };
    const mockFetch = async () => ({
      ok: true,
      status: 200,
      json: async () => ({
        choices: [{
          message: {
            content: JSON.stringify({
              answer: 'Tense atmosphere.',
              evidence: [{ scene_id: 's1', scene_number: 1, quote: 'A glass vial rattles on the steel desk.', reason: 'Tension cue.' }],
              limitations: ['Short draft.'],
              component_scores: { range: 60, progression: 62, contrast: 58, tension_release: 64, transitions: 60 },
            }),
          },
        }],
      }),
    });
    const failSave = async () => { throw new Error('supabase_503'); };

    try {
      const r1 = await generateModuleInsight({ scriptId: sid, userId: 'u_gap1', moduleKey: 'emotion', consentGranted: true, fetchImpl: mockFetch, saveShardFn: failSave });
      assert.equal(r1.persisted, false);
      assert.equal(r1.storage_scope, 'memory_fallback');
      assert.equal(r1.persistence_error, 'supabase_503');

      // Second call (cache hit) MUST NOT upgrade failed write to persisted:true or durable_cloud
      const r2 = await generateModuleInsight({ scriptId: sid, userId: 'u_gap1', moduleKey: 'emotion', consentGranted: true, fetchImpl: mockFetch, saveShardFn: failSave });
      assert.equal(r2.cached, true);
      assert.equal(r2.persisted, false);
      assert.equal(r2.storage_scope, 'memory_fallback');
      assert.equal(r2.persistence_error, 'supabase_503');

      const sha = chunkScreenplay(db.screenplays[sid], { scriptId: sid, ownerId: 'u_gap1' }).content_sha256;
      const sum = getAiCacheSummary({ userId: 'u_gap1', scriptId: sid, canonicalContentSha256: sha });
      assert.equal(sum.emotion.persisted, false);
      assert.equal(sum.emotion.storage_scope, 'memory_fallback');
    } finally {
      db.scripts = db.scripts.filter(s => s.id !== sid);
      delete db.screenplays[sid];
    }
  });
});

// Gap 2: Dashboard & Graph server cache summary hydration
await test('Gap 2: hydrateServerAiCacheSummary validates revision hash, rejects mismatched entries, and never triggers AI generation', async () => {
  const { updated, modules } = await hydrateServerAiCacheSummary({
    ownerId: 'u_gap2',
    scriptId: 'scr_gap2',
    clientRevisionHash: 'sp-rev-1',
    fetchSummaryFn: async () => ({
      scriptId: 'scr_gap2',
      canonical_content_sha256: 'sha_current',
      modules: {
        emotion: { available: true, canonical_content_sha256: 'sha_current', score: 77, score_breakdown: { range: 77 }, persisted: true, storage_scope: 'durable_cloud' },
        theme: { available: true, canonical_content_sha256: 'sha_STALE', score: 50, score_breakdown: {} },
      },
    }),
  });
  assert.equal(updated, true);
  assert.equal(modules.emotion.score, 77);
  assert.equal(modules.theme, undefined, 'Stale hash entry MUST be rejected');
  const readBack = readServerAiSummary({ ownerId: 'u_gap2', scriptId: 'scr_gap2', clientRevisionHash: 'sp-rev-1' });
  assert.equal(readBack.emotion.score, 77);
  assert.equal(readBack.emotion.summary_only, true);
});

// Gap 3: Dialogue Audit full coverage (>18 scenes) & stricter validation
await test('Gap 3: Dialogue Audit covers all 22 dialogue scenes via batching and rejects low-confidence / incompatible-block / missing-suggestion findings', async () => {
  await withMockEnv(async () => {
    clearMemoryAiCacheForTest();
    const sid = 'gap3-long-script';
    db.scripts.push({ id: sid, ownerId: 'u_gap3', title: 'Long Script', encrypted: false });
    db.screenplays[sid] = {
      id: sid,
      title: 'Long Script',
      scenes: Array.from({ length: 22 }, (_, i) => {
        const n = i + 1;
        return {
          id: `sc_${n}`,
          number: n,
          slugline: `INT. ROOM ${n} - DAY`,
          blocks: [
            { id: `act_${n}`, type: 'action', content: `Action in scene ${n}.` },
            { id: `chr_${n}`, type: 'character', content: 'ANANYA' },
            { id: `dlg_${n}`, type: 'dialogue', content: `Line spoken clearly inside scene ${n}.` },
          ],
        };
      }),
    };

    const mockFetch = async () => ({
      ok: true,
      status: 200,
      json: async () => ({
        choices: [{
          message: {
            content: JSON.stringify({
              available: true,
              answer_summary: 'Audited batch.',
              findings: [
                {
                  id: 'bad_action_type',
                  type: 'extended_dialogue',
                  severity: 'INFO',
                  confidence: 0.9,
                  scene_id: 'sc_20',
                  block_id: 'act_20', // action block incompatible with extended_dialogue
                  quote: 'Action in scene 20.',
                  reason: 'Long action.',
                  suggestion: 'Trim it.',
                },
                {
                  id: 'bad_low_conf',
                  type: 'delivery_clarification',
                  severity: 'INFO',
                  confidence: 0.30, // below 0.55 threshold
                  scene_id: 'sc_20',
                  block_id: 'dlg_20',
                  quote: 'Line spoken clearly inside scene 20.',
                  reason: 'Weak guess.',
                  suggestion: 'Add cue.',
                },
                {
                  id: 'bad_no_sugg',
                  type: 'delivery_clarification',
                  severity: 'INFO',
                  confidence: 0.85,
                  scene_id: 'sc_20',
                  block_id: 'dlg_20',
                  quote: 'Line spoken clearly inside scene 20.',
                  reason: 'Missing suggestion.',
                  suggestion: '',
                },
                {
                  id: 'good_late',
                  type: 'delivery_clarification',
                  severity: 'INFO',
                  confidence: 0.82,
                  scene_id: 'sc_22',
                  block_id: 'dlg_22',
                  quote: 'Line spoken clearly inside scene 22.',
                  reason: 'Subtext could benefit from a subtle cue.',
                  suggestion: 'Consider adding a brief physical beat before speaking.',
                },
              ],
            }),
          },
        }],
      }),
    });

    try {
      const res = await generateDialogueAudit({ scriptId: sid, userId: 'u_gap3', consentGranted: true, fetchImpl: mockFetch, saveShardFn: async () => true });
      assert.equal(res.available, true);
      assert.equal(res.coverage.dialogue_scenes_total, 22);
      assert.equal(res.coverage.dialogue_scenes_audited, 22);
      assert.equal(res.coverage.complete, true);
      assert.equal(res.findings.length, 1, 'Only the valid high-confidence dialogue finding in scene 22 should survive');
      assert.equal(res.findings[0].scene_id, 'sc_22');
      assert(res.rejected_findings.length >= 3);
    } finally {
      db.scripts = db.scripts.filter(s => s.id !== sid);
      delete db.screenplays[sid];
    }
  });
});

// Gap 4: Canonical SUPPORTED_PRODUCTION_CATEGORIES & zero-scene Production radar
await test('Gap 4: Single canonical SUPPORTED_PRODUCTION_CATEGORIES reference and zero-scene screenplay keeps valid Production radar profile', () => {
  assert.strictEqual(ANALYTICS_CATS, EXTRACTOR_CATS, 'Must share exact canonical SUPPORTED_PRODUCTION_CATEGORIES object');
  assert.equal(ANALYTICS_CATS.length, 7);

  const emptyOut = analyzeScreenplayDeterministic({ id: 'empty-1', scenes: [] }, { script: { id: 'empty-1' }, productionExtraction: null });
  assert.equal(emptyOut.radarProfiles.production.length, 3);
  const catNull = emptyOut.radarProfiles.production.find(c => c.key === 'category_coverage');
  assert.equal(catNull.value, null);
  assert.equal(catNull.available, false);

  const emptyWithEx = analyzeScreenplayDeterministic({ id: 'empty-2', scenes: [] }, { script: { id: 'empty-2' }, productionExtraction: { byCategory: {} } });
  const catZero = emptyWithEx.radarProfiles.production.find(c => c.key === 'category_coverage');
  assert.equal(catZero.value, 0);
  assert.equal(catZero.available, true);
});

// Gap 5: Get Solution targets actual late-screenplay scene/block context
await test('Gap 5: generateModuleSolution resolves Scene 16 (not first 10 scenes) and reports target_resolved:false when target is missing', async () => {
  await withMockEnv(async () => {
    clearMemoryAiCacheForTest();
    const sid = 'gap5-late-sol';
    db.scripts.push({ id: sid, ownerId: 'u_gap5', title: 'Late Solution', encrypted: false });
    db.screenplays[sid] = {
      id: sid,
      title: 'Late Solution',
      scenes: Array.from({ length: 18 }, (_, i) => {
        const n = i + 1;
        return {
          id: `sc_${n}`,
          number: n,
          slugline: `INT. LOC ${n} - NIGHT`,
          blocks: [{ id: `blk_${n}`, type: 'action', content: n === 16 ? 'UNIQUE_LATE_LANTERN_SHATTERS_ON_STAIRS.' : `Generic filler beat ${n}.` }],
        };
      }),
    };

    let sawLateBlock = false;
    const mockFetch = async (_url, opts) => {
      sawLateBlock = String(opts?.body || '').includes('UNIQUE_LATE_LANTERN_SHATTERS_ON_STAIRS');
      return {
        ok: true,
        status: 200,
        json: async () => ({
          choices: [{
            message: {
              content: JSON.stringify({
                solution: 'Expand the sensory beat as the lantern shatters in Scene 16.',
                scene_id: 'sc_16',
                block_id: 'blk_16',
              }),
            },
          }],
        }),
      };
    };

    try {
      const sol = await generateModuleSolution({
        scriptId: sid,
        userId: 'u_gap5',
        moduleKey: 'cinema',
        limitationId: 'lim_late_16',
        limitationText: 'Visual detail is sparse.',
        targetSceneId: 'sc_16',
        targetSceneNumber: 16,
        targetBlockId: 'blk_16',
        consentGranted: true,
        fetchImpl: mockFetch,
        saveShardFn: async () => true,
      });
      assert(sawLateBlock, 'Solution LLM prompt MUST include actual late Scene 16 context');
      assert.equal(sol.target_resolved, true);
      assert.equal(sol.scene_id, 'sc_16');
      assert.equal(sol.block_id, 'blk_16');

      const unresolved = await generateModuleSolution({
        scriptId: sid,
        userId: 'u_gap5',
        moduleKey: 'cinema',
        limitationId: 'lim_missing',
        limitationText: 'zzzznonexistentxyz',
        consentGranted: true,
        fetchImpl: async () => ({
          ok: true,
          status: 200,
          json: async () => ({ choices: [{ message: { content: JSON.stringify({ solution: 'No specific scene found.', scene_id: 'sc_999', block_id: 'blk_999' }) } }] }),
        }),
        saveShardFn: async () => true,
      });
      assert.equal(unresolved.target_resolved, false);
      assert.equal(unresolved.scene_id, null, 'Unverified hallucinated scene_id MUST be stripped');
      assert.equal(unresolved.block_id, null, 'Unverified hallucinated block_id MUST be stripped');
    } finally {
      db.scripts = db.scripts.filter(s => s.id !== sid);
      delete db.screenplays[sid];
    }
  });
});

console.log(`\nALL ${passed} FINAL REFINEMENT GAP TESTS PASSED`);
