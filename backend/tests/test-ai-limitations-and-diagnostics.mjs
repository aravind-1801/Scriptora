import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { db } from '../app/models/db.js';
import { generateModuleInsight } from '../app/services/rag/aiOrchestrator.js';
import { validateRagResponse } from '../app/services/rag/ragResponseValidator.js';
import { AI_CACHE_SCHEMA_VERSION, AI_PROMPT_VERSION } from '../app/services/rag/aiCacheService.js';
import { chunkScreenplay } from '../app/services/rag/screenplayChunker.js';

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
    if (prevKey === undefined) delete process.env.SCRIPTORA_LLM_API_KEY;
    else process.env.SCRIPTORA_LLM_API_KEY = prevKey;
    if (prevProv === undefined) delete process.env.SCRIPTORA_LLM_PROVIDER;
    else process.env.SCRIPTORA_LLM_PROVIDER = prevProv;
  }
};

function makeScript(id) {
  return {
    id,
    title: 'Limitations Quality Test',
    scenes: [
      {
        id: 'sc_1',
        number: 1,
        heading: 'INT. CLASSROOM - DAY',
        slugline: 'INT. CLASSROOM - DAY',
        blocks: [
          { id: 'b1', type: 'action', content: 'Anugraha stares at the projector while rain taps the glass.' },
          { id: 'b2', type: 'character', content: 'ZAYAN' },
          { id: 'b3', type: 'dialogue', content: 'We still have time before the screening ends.' },
        ],
      },
      {
        id: 'sc_2',
        number: 2,
        heading: 'EXT. HALLWAY - DAY',
        slugline: 'EXT. HALLWAY - DAY',
        blocks: [
          { id: 'b4', type: 'action', content: 'Zayan smiles warmly and hands Anugraha his notebook.' },
          { id: 'b5', type: 'character', content: 'ANUGRAHA' },
          { id: 'b6', type: 'dialogue', content: 'Okay, I forgive you completely.' },
        ],
      },
    ],
  };
}

// 1-4: validateRagResponse separates technical diagnostics from writer limitations
await test('1-2. validateRagResponse puts citation filtering and fallback notices into technical_diagnostics only', () => {
  const sp = makeScript('val-diag');
  const canonical = chunkScreenplay(sp, { scriptId: 'val-diag', ownerId: 'u1' });
  const res = validateRagResponse({
    answer: 'Emotional shift is abrupt.',
    answer_type: 'interpretation',
    evidence: [
      { scene_id: 'sc_999', quote: 'Fake line', reason: 'Invalid' },
      { scene_id: 'sc_1', quote: 'Not verbatim text', reason: 'Invalid' },
    ],
    limitations: [
      'The reconciliation between Zayan and Anugraha happens too abruptly without an observable beat.',
      'Showing original retrieved screenplay passages as fallback references because no model-supplied citation passed verification.',
    ],
  }, canonical);

  assert.equal(res.rejected_citations.length, 2);
  assert.equal(res.limitations.length, 1);
  assert.ok(!res.limitations.some(l => /filtered|fallback references|unverified citation/i.test(l)));
  assert.ok(res.technical_diagnostics.some(d => d.includes('Filtered 2 unverified citation')));
  assert.ok(res.technical_diagnostics.some(d => d.includes('fallback references')));
});

// 3-8 & 11-12: Emotion, Theme, Cinema all enforce strict contract, reject vague/placeholder/meta/duplicate solutions
for (const mod of ['emotion', 'theme', 'cinema']) {
  await test(`3-8,11-12 [${mod}]: rejects vague/technical limitations, semantic duplicates, and meta solutions while keeping grounded pairs`, async () => {
    await withMockEnv(async () => {
      const sid = `lim-qual-${mod}`;
      const uid = `u_${mod}`;
      db.scripts.push({ id: sid, ownerId: uid, title: `Qual ${mod}`, encrypted: false });
      db.screenplays[sid] = makeScript(sid);
      const rubric = mod === 'emotion'
        ? { range: 70, progression: 68, contrast: 72, tension_release: 65, transitions: 60 }
        : mod === 'theme'
          ? { consistency: 74, development: 66, motifs: 70, conflict: 72, resolution: 64 }
          : { visual_specificity: 75, physical_storytelling: 68, atmosphere: 76, imagery: 72, cinematic_opportunities: 70 };

      const mockFetch = async () => ({
        ok: true,
        status: 200,
        json: async () => ({
          choices: [{
            message: {
              content: JSON.stringify({
                answer: `Concise ${mod} reading grounded in the written draft.`,
                answer_type: 'interpretation',
                evidence: [
                  { scene_id: 'sc_999', scene_number: 999, quote: 'Fake quote', reason: 'Should be filtered to diagnostics' },
                ],
                limitations: [
                  {
                    limitation_id: 'lim_1',
                    category: mod,
                    description: 'The reconciliation between Zayan and Anugraha moves too abruptly in Scene 2 without showing hesitation.',
                    why_it_matters: 'Weakens the emotional payoff between Scenes 1 and 2.',
                    scene_ids: ['sc_2'],
                    scene_numbers: [2],
                    block_ids: ['b4'],
                    source_quotes: ['Zayan smiles warmly and hands Anugraha his notebook.'],
                    is_technical: false,
                  },
                  {
                    limitation_id: 'lim_2',
                    category: mod,
                    description: 'Anugraha\'s internal tension during the screening in Scene 1 lacks a clear physical reaction cue.',
                    why_it_matters: 'Reduces observable storytelling on screen.',
                    scene_ids: ['sc_1'],
                    scene_numbers: [1],
                    block_ids: ['b1'],
                    source_quotes: ['Anugraha stares at the projector while rain taps the glass.'],
                    is_technical: false,
                  },
                  'concise screenplay limitation',
                  'theme development could improve',
                  'Filtered 3 unverified citation(s) that did not match the canonical screenplay.',
                ],
                solutions: [
                  {
                    solution_id: 'sol_1',
                    limitation_id: 'lim_1',
                    description: 'Add a quiet hesitation beat before Anugraha accepts the notebook so the reconciliation feels earned.',
                    scene_id: 'sc_2',
                    scene_number: 2,
                    block_ids: ['b4'],
                    source_quote: 'Zayan smiles warmly and hands Anugraha his notebook.',
                  },
                  {
                    // Semantic duplicate of sol_1 -> must be rejected!
                    solution_id: 'sol_dup',
                    limitation_id: 'lim_2',
                    description: 'Add a quiet hesitation beat before Anugraha accepts the notebook so reconciliation feels earned.',
                    scene_id: 'sc_1',
                    scene_number: 1,
                    block_ids: ['b1'],
                    source_quote: 'Anugraha stares at the projector while rain taps the glass.',
                  },
                  {
                    // Generic meta instruction -> must be rejected!
                    solution_id: 'sol_meta',
                    limitation_id: 'lim_2',
                    description: 'Review the referenced scenes directly in the Editor.',
                    scene_id: 'sc_1',
                    scene_number: 1,
                    block_ids: ['b1'],
                    source_quote: 'Anugraha stares at the projector while rain taps the glass.',
                  },
                ],
                component_scores: rubric,
              }),
            },
          }],
        }),
      });

      try {
        const res = await generateModuleInsight({
          scriptId: sid,
          userId: uid,
          moduleKey: mod,
          consentGranted: true,
          bypassCache: true,
          fetchImpl: mockFetch,
        });

        assert.equal(res.available, true);
        // Only the 2 genuine limitations remain!
        assert.equal(res.limitation_items.length, 2, `${mod}: expected 2 genuine limitations, got ${JSON.stringify(res.limitation_items)}`);
        assert.ok(res.limitation_items.every(it => it.is_technical === false));
        assert.ok(!res.limitations.some(l => /concise screenplay limitation|theme development could improve|filtered|fallback references|unverified/i.test(l)));

        // Technical diagnostics stay internal + neutral notice exposed separately
        assert.ok(res.technical_diagnostics.length >= 2);
        assert.equal(res.verification_notice, 'Some analysis references could not be verified. This result may be incomplete.');

        // Duplicate & meta solutions rejected
        assert.ok(res.rejected_solutions.some(r => r.reason === 'duplicate_solution'));
        assert.ok(res.rejected_solutions.some(r => r.reason === 'generic_meta_solution'));
        assert.equal(res.solutions[0].limitation_id, 'lim_1');
        assert.ok(!res.solutions.some(s => /review the referenced scenes/i.test(s.suggestion || '')));
      } finally {
        db.scripts = db.scripts.filter(s => s.id !== sid);
        delete db.screenplays[sid];
      }
    });
  });
}

// 9. Zero limitations state
await test('9. Zero genuine limitations produce empty limitation_items and clean no-limitations UI copy', async () => {
  await withMockEnv(async () => {
    const sid = 'lim-zero-test';
    db.scripts.push({ id: sid, ownerId: 'u_zero', title: 'Zero Lim Test', encrypted: false });
    db.screenplays[sid] = makeScript(sid);
    const mockFetch = async () => ({
      ok: true,
      status: 200,
      json: async () => ({
        choices: [{
          message: {
            content: JSON.stringify({
              answer: 'Emotional beats transition cleanly.',
              answer_type: 'interpretation',
              evidence: [{ scene_id: 'sc_1', scene_number: 1, block_ids: ['b1'], quote: 'Anugraha stares at the projector while rain taps the glass.', reason: 'Clear visual.' }],
              limitations: ['concise screenplay limitation'],
              solutions: [],
              component_scores: { range: 85, progression: 86, contrast: 84, tension_release: 82, transitions: 85 },
            }),
          },
        }],
      }),
    });
    try {
      const res = await generateModuleInsight({ scriptId: sid, userId: 'u_zero', moduleKey: 'emotion', consentGranted: true, bypassCache: true, fetchImpl: mockFetch });
      assert.equal(res.limitation_items.length, 0);
      assert.equal(res.solutions.length, 0);
      assert.equal(res.verification_notice, null);
    } finally {
      db.scripts = db.scripts.filter(s => s.id !== sid);
      delete db.screenplays[sid];
    }
  });
});

// 13. Cache schema version bumped to 6.0.0 on both backend and frontend
await test('13. Backend and frontend AI cache schema versions bumped to invalidate old diagnostic entries', () => {
  assert.equal(AI_CACHE_SCHEMA_VERSION, '6.0.0');
  assert.equal(AI_PROMPT_VERSION, '5.0.0');
  const feCache = fs.readFileSync(path.join(repoRoot, 'frontend/src/utils/aiInsightCache.js'), 'utf8');
  assert.ok(feCache.includes("CACHE_SCHEMA_VERSION = '7.0.0'"));
  assert.ok(feCache.includes('technical_diagnostics:'));
  assert.ok(feCache.includes('verification_notice:'));

  const ia = fs.readFileSync(path.join(repoRoot, 'frontend/src/screens/individualAnalysis.js'), 'utf8');
  assert.ok(ia.includes('No significant limitations identified.'));
  assert.ok(!ia.includes('data-verification-notice="true"'));
  assert.ok(!ia.includes('this is a technical coverage/verification note rather than a script defect.'));
});

// 14. Consent protection intact
await test('14. Consent denied still blocks all external LLM calls', async () => {
  let called = 0;
  const mockFetch = async () => { called += 1; throw new Error('Should not be called'); };
  const sid = 'lim-consent-test';
  db.scripts.push({ id: sid, ownerId: 'u_c', title: 'Consent Test', encrypted: true });
  db.screenplays[sid] = makeScript(sid);
  try {
    const res = await generateModuleInsight({ scriptId: sid, userId: 'u_c', moduleKey: 'theme', isE2ee: true, consentGranted: false, fetchImpl: mockFetch });
    assert.equal(res.available, false);
    assert.equal(res.source, 'consent_required');
    assert.equal(called, 0);
  } finally {
    db.scripts = db.scripts.filter(s => s.id !== sid);
    delete db.screenplays[sid];
  }
});

console.log(`\nALL ${passed} AI LIMITATIONS & DIAGNOSTICS TESTS PASSED.`);
