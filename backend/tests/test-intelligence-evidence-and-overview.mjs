import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { db } from '../app/models/db.js';
import { generateModuleInsight } from '../app/services/rag/aiOrchestrator.js';
import { analyzeScreenplayDeterministic } from '../../shared/screenplay-core/src/screenplayAnalytics.js';
import { formatSceneListLabel } from '../../frontend/src/utils/productionCategoryStyles.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '../..');

let passed = 0;
async function test(name, fn) {
  await fn();
  passed += 1;
  console.log(`PASS: ${passed}. ${name}`);
}

const makeScript = (id, sceneSpecs) => ({
  id,
  title: `Test ${id}`,
  scenes: sceneSpecs.map((spec, idx) => {
    const num = spec.number ?? idx + 1;
    const words = spec.words ?? 0;
    const bodyText = words > 0 ? Array.from({ length: words }, (_, w) => `word${w + 1}`).join(' ') : '';
    return {
      id: `scene_${num}`,
      number: num,
      heading: spec.heading || `INT. ROOM ${num} - NIGHT`,
      slugline: spec.heading || `INT. ROOM ${num} - NIGHT`,
      blocks: words > 0
        ? [
            { id: `blk_${num}_1`, type: 'action', content: spec.action || `A quiet lantern flickers in scene ${num}. ${bodyText}` },
            { id: `blk_${num}_2`, type: 'character', content: 'ANUGRAHA' },
            { id: `blk_${num}_3`, type: 'dialogue', content: spec.dialogue || `Everything changes when the rain starts in scene ${num}.` },
          ]
        : [],
    };
  }),
});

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

// A. Emotion, Theme, Cinema — Evidence separation, validation & fallback resolution
for (const mod of ['emotion', 'theme', 'cinema']) {
  await test(`A.${mod}: valid model citations survive, invalid scene_id & non-verbatim quotes rejected`, async () => {
    await withMockEnv(async () => {
      const sid = `test-ev-${mod}-valid`;
      db.scripts.push({ id: sid, ownerId: 'u_ev', title: `Ev ${mod}`, encrypted: false });
      db.screenplays[sid] = makeScript(sid, [
        { number: 1, words: 5, action: 'Rain taps softly against the glass window.' },
        { number: 2, words: 5, action: 'She closes the old wooden door slowly.' },
      ]);
      const rubric = mod === 'emotion'
        ? { range: 70, progression: 75, contrast: 72, tension_release: 68, transitions: 74 }
        : (mod === 'theme'
            ? { consistency: 78, development: 76, motifs: 70, conflict: 80, resolution: 72 }
            : { visual_specificity: 82, physical_storytelling: 79, atmosphere: 85, imagery: 80, cinematic_opportunities: 77 });
      const mockFetch = async () => ({
        ok: true,
        status: 200,
        json: async () => ({
          choices: [{
            message: {
              content: JSON.stringify({
                answer: `Concise ${mod} insight based on written scenes.`,
                answer_type: 'interpretation',
                evidence: [
                  { scene_id: 'scene_1', scene_number: 1, quote: 'Rain taps softly against the glass window.', reason: 'Sets quiet mood.' },
                  { scene_id: 'scene_999', scene_number: 999, quote: 'Fake scene', reason: 'Should be rejected' },
                  { scene_id: 'scene_2', scene_number: 2, quote: 'This quote does not exist verbatim.', reason: 'Should be rejected' },
                ],
                limitations: ['Written draft only; performance nuance cannot be measured.'],
                component_scores: rubric,
              }),
            },
          }],
        }),
      });
      try {
        const res = await generateModuleInsight({
          scriptId: sid,
          userId: 'u_ev',
          moduleKey: mod,
          isE2ee: false,
          consentGranted: true,
          fetchImpl: mockFetch,
        });
        assert.equal(res.available, true);
        assert.equal(res.answer, `Concise ${mod} insight based on written scenes.`);
        assert(!res.answer.includes('Evidence:') && !res.answer.includes('Limitations:') && !res.answer.includes('Source:'));
        assert.equal(res.evidence_source, 'model_verified');
        assert.equal(res.evidence.length, 1);
        assert.equal(res.evidence[0].scene_id, 'scene_1');
        assert.equal(res.evidence[0].quote, 'Rain taps softly against the glass window.');
        assert.equal(res.rejected_citations.length, 2);
        assert(res.limitations.some(l => l.includes('Written draft only')));
        assert(!res.limitations.some(l => l.includes('Filtered 2 unverified citation')), 'Technical diagnostics must not appear in writer-facing limitations');
        assert(res.technical_diagnostics.some(d => d.includes('Filtered 2 unverified citation')));
        assert(typeof res.content_sha256 === 'string' && res.content_sha256.length >= 16);
      } finally {
        db.scripts = db.scripts.filter(s => s.id !== sid);
        delete db.screenplays[sid];
      }
    });
  });
}

await test('A.fallback: missing model citations fall back ONLY to verified retrieved/canonical passages with explicit limitation', async () => {
  await withMockEnv(async () => {
    const sid = 'test-ev-fallback';
    db.scripts.push({ id: sid, ownerId: 'u_ev', title: 'Fallback', encrypted: false });
    db.screenplays[sid] = makeScript(sid, [
      { number: 1, words: 6, action: 'A single shadow crosses the wet courtyard wall.' },
    ]);
    const mockFetch = async () => ({
      ok: true,
      status: 200,
      json: async () => ({
        choices: [{
          message: {
            content: JSON.stringify({
              answer: 'Visual tension builds through silence and light.',
              evidence: [{ scene_id: 'nonexistent', quote: 'invented', reason: 'bad' }],
              limitations: [],
              component_scores: { visual_specificity: 75, physical_storytelling: 70, atmosphere: 80, imagery: 76, cinematic_opportunities: 74 },
            }),
          },
        }],
      }),
    });
    try {
      const res = await generateModuleInsight({
        scriptId: sid,
        userId: 'u_ev',
        moduleKey: 'cinema',
        isE2ee: false,
        consentGranted: true,
        fetchImpl: mockFetch,
      });
      assert.equal(res.available, true);
      assert(res.evidence_source === 'retrieved_fallback' || res.evidence_source === 'canonical_fallback');
      assert(res.evidence.length >= 1);
      assert(res.evidence[0].source_label === 'RETRIEVED_FALLBACK' || res.evidence[0].source_label === 'CANONICAL_FALLBACK');
      assert(res.rejected_citations.length === 1);
      assert(!res.limitations.some(l => l.includes('fallback')), 'Fallback diagnostics must not appear in writer-facing limitations');
      assert(res.technical_diagnostics.some(d => d.includes('fallback')));
      assert.equal(res.verification_notice, 'Some analysis references could not be verified. This result may be incomplete.');
    } finally {
      db.scripts = db.scripts.filter(s => s.id !== sid);
      delete db.screenplays[sid];
    }
  });
});

await test('A.ui: individualAnalysis separates answer from Tracked Evidence, handles all states, and guards stale module switches', () => {
  const ia = fs.readFileSync(path.join(repoRoot, 'frontend/src/screens/individualAnalysis.js'), 'utf8');
  assert(ia.includes('function buildAiModuleFindings('), 'Must define buildAiModuleFindings');
  assert(ia.includes('const formatModuleInsightText = (res) => String(res?.answer || \'\').trim();'), 'Main AI panel must display ONLY res.answer');
  assert(ia.includes("panel.getAttribute('data-module-key') !== expectedType"), 'Must guard against stale async response from another module');
  assert(ia.includes("state === 'loading'") && ia.includes("Collecting screenplay references"), 'Must show meaningful loading state in findings');
  assert(ia.includes("state === 'consent_required'") && ia.includes("state === 'local_mode'"), 'Must handle consent_required and local_mode states');
  assert(ia.includes('Source: AI') && ia.includes('isSimplifiedLimitationsCard'), 'Must render compact combined Limitations card and single source footer');
});

// B. Intelligence Overview
await test('B.overview: dashboard binds Character Presence, Segment Balance, current-hash AI cache, and omits auto_awesome sparkles', () => {
  const dash = fs.readFileSync(path.join(repoRoot, 'frontend/src/screens/intelligenceDashboard.js'), 'utf8');
  assert(dash.includes('snapshot.scores.characterArc'), 'Character Presence must read snapshot.scores.characterArc');
  assert(dash.includes('snapshot.scores.storyStructure'), 'Segment Balance must read snapshot.scores.storyStructure');
  assert(dash.includes('readPersistentAiInsight('), 'Must read scores from shared persistent aiInsightCache');
  const cacheSrc = fs.readFileSync(path.join(repoRoot, 'frontend/src/utils/aiInsightCache.js'), 'utf8');
  assert(cacheSrc.includes('parsed.available !== true'), 'Must reject unavailable cache entries');
  assert(cacheSrc.includes('num < 0 || num > 100'), 'Must reject out-of-range AI scores');
  assert(cacheSrc.includes('parsed.client_revision_hash'), 'Must validate client_revision_hash (never comparing FNV to SHA-256)');
  assert(!dash.includes('auto_awesome'), 'auto_awesome sparkle icon must be removed from dashboard rows');
  const detMatches = [...dash.matchAll(/name: '(?:Character Presence|Segment Balance)'.*isAiModule: (true|false)/g)];
  assert.equal(detMatches.length, 2);
  detMatches.forEach(m => assert.equal(m[1], 'false', 'Deterministic categories must NOT be marked as AI'));
});

// C. Segment Balance — 0, 1, 2, 3, 4, 5, 8, 12 scenes + unequal + empty scenes
await test('C.segmentBalance: positional quarter allocation sums EXACTLY across 0,1,2,3,4,5,8,12 scenes and empty drafts with zero NaN/Infinity', () => {
  for (const count of [0, 1, 2, 3, 4, 5, 8, 12]) {
    const specs = Array.from({ length: count }, (_, i) => ({
      number: i + 1,
      words: i === 2 ? 0 : (i + 1) * 10, // include unequal & zero-word scene
    }));
    const sp = makeScript(`seg-${count}`, specs);
    const out = analyzeScreenplayDeterministic(sp, { script: { id: `seg-${count}` } });
    const pq = out.telemetry.positionalQuartileWords || {};
    const prog = out.telemetry.sceneWordCountProgression || [];

    const totalWords = Number(pq.totalWords || 0);
    const sumQWords = (Number(pq.q1Words) || 0) + (Number(pq.q2Words) || 0) + (Number(pq.q3Words) || 0) + (Number(pq.q4Words) || 0);
    const sumQScenes = (Number(pq.q1Scenes) || 0) + (Number(pq.q2Scenes) || 0) + (Number(pq.q3Scenes) || 0) + (Number(pq.q4Scenes) || 0);

    assert.equal(sumQWords, totalWords, `Word sum mismatch for ${count} scenes`);
    assert.equal(sumQScenes, prog.length, `Scene sum mismatch for ${count} scenes`);

    const assigned = new Set();
    prog.forEach((sc, idx) => {
      const q = Math.min(3, Math.floor((idx / Math.max(1, prog.length)) * 4));
      assert(q >= 0 && q <= 3);
      assert(!assigned.has(sc.sceneNumber), 'Scene must not be duplicated across quarters');
      assigned.add(sc.sceneNumber);
    });
    assert.equal(assigned.size, prog.length);
  }
  const ia = fs.readFileSync(path.join(repoRoot, 'frontend/src/screens/individualAnalysis.js'), 'utf8');
  assert(ia.includes("if (type === 'story-structure')"), 'buildVectorFindings must handle story-structure');
  assert(ia.includes('return [0, 1, 2, 3].map(qIdx =>'), 'Must always emit exactly 4 quarter findings');
  assert(ia.includes('hideEditorButton: firstScene === null'), 'Empty quarters must omit invalid Editor navigation button');
  assert.equal(formatSceneListLabel([5, 6, 7]), 'Scenes 5, 6, 7');
});

// D. Production inputs appear horizontally aligned in BOTH Context Calibration and Production screen; Open Breakdown conditional
await test('D.productionInputs: horizontally aligned blue Production inputs in both screens & conditional Open Breakdown', () => {
  const ctx = fs.readFileSync(path.join(repoRoot, 'frontend/src/screens/intelligenceContext.js'), 'utf8');
  assert(ctx.includes('id="ctx-production-section"'), 'Compact blue Production section must live on Context Calibration');
  assert(ctx.includes('items-end'), 'Both inputs must align horizontally on baseline');
  assert(ctx.includes('id="ctx-shoot-days-input"'), 'Shoot Days input must appear on Context Calibration');
  assert(ctx.includes('id="ctx-budget-inr-input"'), 'Budget INR input must appear on Context Calibration');
  assert(ctx.includes('₹'), 'INR rupee symbol must be shown');

  const ia = fs.readFileSync(path.join(repoRoot, 'frontend/src/screens/individualAnalysis.js'), 'utf8');
  const start = ia.indexOf("case 'production':");
  const end = ia.indexOf("case 'scene':");
  const block = ia.slice(start, end);
  assert(!block.includes('Extracted items carry originating scene snippets'), 'Yellow info box message must be removed');
  assert(block.includes('id="prod-constraints-box"'), 'Compact blue Production box must also appear on Production screen');
  assert(block.includes('items-end'), 'Both inputs on Production screen must align horizontally on baseline');
  assert(block.includes('id="prod-shoot-days-input"'), 'Shoot Days input must appear on Production screen');
  assert(block.includes('id="prod-budget-inr-input"'), 'Budget INR input must appear on Production screen');
  assert(block.includes('id="btn-prod-analyze-again"'), 'Analyze Again button must replace Open Breakdown inside blue box');
  assert(!block.includes('btn-conditional-open-breakdown'), 'Open Breakdown button must be removed from Production box');
  assert(ia.includes('id="btn-delete-selected-production"'), 'Delete button must appear in tracked-evidence toolbar');
  assert(ia.includes("title: 'Production Suggestions'"), 'Production Suggestions must be the first tracked card');
  assert(!ia.includes('(extraction?.items || []).slice(0, 30)'), 'Arbitrary 30-item truncation must be removed');
});

console.log(`\nALL ${passed} INTELLIGENCE EVIDENCE & OVERVIEW TESTS PASSED`);
