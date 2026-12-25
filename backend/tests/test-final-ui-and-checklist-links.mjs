import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { db } from '../app/models/db.js';
import { generateModuleInsight } from '../app/services/rag/aiOrchestrator.js';
import { saveCachedAiRecord } from '../app/services/rag/aiCacheService.js';
import { chunkScreenplay } from '../app/services/rag/screenplayChunker.js';
import { analyzeScreenplayDeterministic } from '../../shared/screenplay-core/src/screenplayAnalytics.js';
import { attachFormattingChecklistNavigation } from '../../frontend/src/utils/formattingChecklistNav.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '../..');

let passed = 0;
async function test(name, fn) {
  await fn();
  passed += 1;
  console.log(`PASS: ${passed}. ${name}`);
}

const selectorSrc = fs.readFileSync(
  path.join(repoRoot, 'frontend/src/screens/individualAnalysisSelector.js'),
  'utf8',
);
const dashboardSrc = fs.readFileSync(
  path.join(repoRoot, 'frontend/src/screens/intelligenceDashboard.js'),
  'utf8',
);
const individualSrc = fs.readFileSync(
  path.join(repoRoot, 'frontend/src/screens/individualAnalysis.js'),
  'utf8',
);
const cacheSrc = fs.readFileSync(
  path.join(repoRoot, 'frontend/src/utils/aiInsightCache.js'),
  'utf8',
);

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

// Helper: minimal DOM mock with classList, attributes, scrollIntoView, click/keydown
function makeMockEl({ attrs = {}, classes = [] } = {}) {
  const classSet = new Set(classes);
  const attrMap = new Map(Object.entries(attrs));
  let scrolledCount = 0;
  return {
    onclick: null,
    onkeydown: null,
    get scrolledCount() { return scrolledCount; },
    getAttribute(k) { return attrMap.has(k) ? attrMap.get(k) : null; },
    scrollIntoView() { scrolledCount += 1; },
    classList: {
      add(...cs) { cs.forEach(c => classSet.add(c)); },
      remove(...cs) { cs.forEach(c => classSet.delete(c)); },
      contains(c) { return classSet.has(c); },
    },
  };
}

function makeMockDoc({ rows = [], cards = [] } = {}) {
  return {
    querySelectorAll(sel) {
      if (sel === '.fmt-check-row[data-fmt-check-id]') {
        return rows.filter(r => r.classList.contains('fmt-check-row') && r.getAttribute('data-fmt-check-id') !== null);
      }
      const m = sel.match(/^#findings-list \[data-check-id="([^"]+)"\]$/);
      if (m) {
        return cards.filter(c => c.getAttribute('data-check-id') === m[1]);
      }
      return [];
    },
  };
}

// 1. Analyse Individually header — screenplay title pill removed
await test('1. individualAnalysisSelector removes screenplay-title pill from header', () => {
  assert.ok(selectorSrc.includes('Targeted screenplay metrics'), 'Subtitle retained');
  assert.ok(
    !selectorSrc.includes('max-w-[140px]">${script.title}'),
    'Selected screenplay title pill must be removed from Analyse Individually header',
  );
  assert.ok(
    !selectorSrc.includes('bg-blue-50 border border-blue-100 text-blue-700 shrink-0'),
    'Colored title chip wrapper must be removed',
  );
});

// 2. Individual analysis header — detail.badge classification pill removed
await test('2. individualAnalysis removes detail.badge classification pill from header', () => {
  assert.ok(
    !individualSrc.includes('${detail.badge}'),
    'detail.badge classification pill must not be rendered in individual analysis header',
  );
  assert.ok(individualSrc.includes('detail.title'), 'Header title must remain');
});

// 3. Intelligence Dashboard — title-case heading, metadata removed, sparkle removed, Retry retained
await test('3. intelligenceDashboard cleans up heading, metadata, and sparkle icons while keeping Retry', () => {
  assert.ok(dashboardSrc.includes('Intelligence Overview</h2>'), 'Heading must be title-case "Intelligence Overview"');
  assert.ok(!dashboardSrc.includes('INTELLIGENCE OVERVIEW'), 'Uppercase heading must be removed');
  assert.ok(!dashboardSrc.includes('Evaluated · 3 AI-Assisted'), 'Evaluated metadata must be removed');
  assert.ok(!dashboardSrc.includes('auto_awesome'), 'auto_awesome sparkle icon must be removed');
  assert.ok(!dashboardSrc.includes('btn-retry-ai-module'), 'Manual Retry button must NOT be exposed');
  assert.ok(dashboardSrc.includes('Estimated time remaining:'), 'Dashboard must show shared countdown while pipeline runs');
});

// 4. Simplified Limitations card — single heading, numbered list, distinct blue Suggested Solutions box, clean no-limitations state
await test('4. individualAnalysis renders single Limitations heading, numbered list, combined Suggested Solutions box, and honest copy', () => {
  assert.ok(individualSrc.includes('function renderFindingCardHtml('), 'Shared renderFindingCardHtml helper must exist');
  assert.ok(individualSrc.includes('const showSolutionsBox = solutionEntries.length > 0;'), 'Suggested Solutions box renders only when validated solutions exist');
  assert.ok(individualSrc.includes('Suggested Solutions'), 'Combined Suggested Solutions heading must be rendered');
  assert.ok(!individualSrc.includes('No writing suggestion required for this item.'), 'Misleading placeholder must be removed');
  assert.ok(individualSrc.includes('No significant limitations identified.'), 'Clean zero-limitations copy must be present');
  assert.ok(individualSrc.includes('<ol class="list-decimal list-inside flex flex-col gap-1.5'), 'Limitations <ol> list');
  assert.ok(individualSrc.includes('<ol class="list-none flex flex-col gap-2'), 'Suggested Solutions numbered list');
  assert.ok(individualSrc.includes('solById.get(item.limitation_id)'), 'Matches solutions primarily by limitation_id');
  assert.ok(cacheSrc.includes('limitation_items:'), 'aiInsightCache persists limitation_items');
});

// 5. Backend generateModuleInsight — automatic fallback for missing correctable suggestions, 4+ items, technical protection
await test('5. generateModuleInsight automatically recovers missing correctable suggestions and keeps 4+ items aligned', async () => {
  await withMockEnv(async () => {
    const sid = 'test-lim-fallback-4items';
    db.scripts.push({ id: sid, ownerId: 'u_lim', title: 'Lim Fallback Test', encrypted: false });
    db.screenplays[sid] = {
      id: sid,
      title: 'Lim Fallback Test',
      scenes: [
        {
          id: 'scene_1',
          number: 1,
          heading: 'INT. STUDY - NIGHT',
          slugline: 'INT. STUDY - NIGHT',
          blocks: [
            { id: 'blk_1_1', type: 'action', content: 'A single lamp glows on the cluttered oak desk.' },
            { id: 'blk_1_2', type: 'character', content: 'KAVYA' },
            { id: 'blk_1_3', type: 'dialogue', content: 'We waited too long to open that envelope.' },
          ],
        },
        {
          id: 'scene_2',
          number: 2,
          heading: 'EXT. COURTYARD - MORNING',
          slugline: 'EXT. COURTYARD - MORNING',
          blocks: [
            { id: 'blk_2_1', type: 'action', content: 'Dry leaves scatter across the wet stone floor.' },
            { id: 'blk_2_2', type: 'character', content: 'ARJUN' },
            { id: 'blk_2_3', type: 'dialogue', content: 'Then open it now before everyone wakes up.' },
          ],
        },
      ],
    };

    const callLog = [];
    const mockFetch = async (_url, init) => {
      const body = JSON.parse(init?.body || '{}');
      const userText = body?.messages?.find(m => m.role === 'user')?.content || '';
      const isSolutionCoach = String(body?.messages?.find(m => m.role === 'system')?.content || '').includes('SCRIPTORA Script Coach');
      callLog.push({ isSolutionCoach, userText });

      if (isSolutionCoach) {
        const isScene2Beat = userText.includes('Scene 2');
        return {
          ok: true,
          status: 200,
          json: async () => ({
            choices: [{
              message: {
                content: JSON.stringify({
                  solution: isScene2Beat
                    ? 'Add a subtle pause before Arjun replies so the emotional subtext lands in Scene 2.'
                    : 'Pair the opening dialogue line with a visual reaction beat before Kavya speaks.',
                  scene_id: 'scene_1',
                  block_id: 'blk_1_3',
                }),
              },
            }],
          }),
        };
      }

      return {
        ok: true,
        status: 200,
        json: async () => ({
          choices: [{
            message: {
              content: JSON.stringify({
                answer: 'Quiet tension builds between hesitation and urgency.',
                answer_type: 'interpretation',
                evidence: [
                  {
                    scene_id: 'scene_1',
                    scene_number: 1,
                    block_ids: ['blk_1_3'],
                    quote: 'We waited too long to open that envelope.',
                    reason: 'Establishes reluctance.',
                  },
                ],
                limitations: [
                  'The transition between hesitation and action feels slightly abrupt in Scene 1.',
                  'Emotional subtext in Scene 2 could be deepened with a physical action beat.',
                  'Opening mood relies mostly on dialogue rather than visual pacing.',
                  'Filtered citation verification note for backend review.',
                ],
                solutions: [
                  {
                    limitation_id: 'lim_1',
                    limitation: 'Paraphrased wording matching via lim_1',
                    is_technical: false,
                    scene_id: 'scene_1',
                    scene_number: 1,
                    block_ids: ['blk_1_1'],
                    source_quote: 'A single lamp glows on the cluttered oak desk.',
                    suggestion: 'Add a beat where Kavya touches the sealed envelope before speaking.',
                    revised_text: 'A single lamp glows on the cluttered oak desk. Kavya hovers her hand over the sealed envelope.',
                  },
                  // lim_2 and lim_3 intentionally MISSING -> must trigger automatic generateModuleSolution() fallback!
                  {
                    limitation_id: 'lim_4',
                    limitation: 'Technical note paraphrased',
                    is_technical: true,
                    scene_id: 'scene_1',
                    scene_number: 1,
                    block_ids: ['blk_1_1'],
                    source_quote: 'A single lamp glows on the cluttered oak desk.',
                    suggestion: 'This fabricated edit must be stripped for technical limitation.',
                  },
                  {
                    limitation_id: 'lim_999',
                    limitation: 'Unmatched bogus limitation',
                    is_technical: false,
                    scene_id: 'scene_1',
                    scene_number: 1,
                    block_ids: ['blk_1_1'],
                    source_quote: 'A single lamp glows on the cluttered oak desk.',
                    suggestion: 'Should be rejected.',
                  },
                ],
                component_scores: { range: 74, progression: 76, contrast: 72, tension_release: 70, transitions: 68 },
              }),
            },
          }],
        }),
      };
    };

    try {
      const res = await generateModuleInsight({
        scriptId: sid,
        userId: 'u_lim',
        moduleKey: 'emotion',
        isE2ee: false,
        consentGranted: true,
        fetchImpl: mockFetch,
      });

      assert.equal(res.available, true);
      // 3 genuine writing limitations stay; technical note (4th) is strictly separated into technical_diagnostics!
      assert.equal(res.limitation_items.length, 3, 'Only genuine screenplay limitations must remain');
      assert.deepEqual(
        res.limitation_items.map(i => i.limitation_id),
        ['lim_1', 'lim_2', 'lim_3'],
      );
      assert.ok(res.technical_diagnostics.some(d => /filtered/i.test(d)), 'Technical note must go to technical_diagnostics');
      assert.equal(res.solutions_recovered_count, 2, 'Both missing correctable limitations (lim_2, lim_3) must be recovered via fallback');
      const coachCalls = callLog.filter(c => c.isSolutionCoach);
      assert.equal(coachCalls.length, 2, 'Fallback must invoke provider ONLY for lim_2 and lim_3 (not lim_1 or technical diagnostic)');

      // Verify both fallback requests received exact scene_1, scene number 1, and block_id=blk_1_3
      for (const cc of coachCalls) {
        assert.ok(cc.userText.includes('scene_id=scene_1'), `Fallback prompt must target scene_1, got: ${cc.userText.slice(0, 180)}`);
        assert.ok(cc.userText.includes('TARGET SCENE 1'), 'Fallback prompt must target scene number 1');
        assert.ok(cc.userText.includes('[block_id=blk_1_3'), 'Fallback prompt must include exact targeted block blk_1_3');
      }

      // Verify exact numbering order 1..3 in solutions (no technical note entry!)
      assert.deepEqual(
        res.solutions.map(s => s.limitation_id),
        ['lim_1', 'lim_2', 'lim_3'],
      );

      assert.equal(res.solutions[0].limitation, res.limitation_items[0].text, 'lim_1 adopts canonical text');
      assert.equal(res.solutions[1].recovered_via_fallback, true);
      assert.equal(res.solutions[1].scene_id, 'scene_1');
      assert.equal(res.solutions[1].scene_number, 1);
      assert.deepEqual(res.solutions[1].block_ids, ['blk_1_3']);
      assert.equal(res.solutions[1].source_quote, 'We waited too long to open that envelope.');
      assert.equal(res.solutions[2].recovered_via_fallback, true);
      assert.equal(res.solutions[2].scene_id, 'scene_1');
      assert.equal(res.solutions[2].scene_number, 1);
      assert.deepEqual(res.solutions[2].block_ids, ['blk_1_3']);
      assert.equal(res.solutions[2].source_quote, 'We waited too long to open that envelope.');
      assert.ok(!res.solutions.some(s => s.is_technical === true), 'Technical diagnostics must never appear in solutions');
      assert.ok(!res.solutions.some(s => s.limitation_id === 'lim_999'), 'Invalid lim_999 rejected');
      assert.ok(res.rejected_solutions.some(r => r.limitation_id === 'lim_999'));
    } finally {
      db.scripts = db.scripts.filter(s => s.id !== sid);
      delete db.screenplays[sid];
    }
  });
});

// 6. Cached valid solution does NOT trigger another provider call during automatic fallback
await test('6. Valid cached solution is reused without triggering another provider call', async () => {
  await withMockEnv(async () => {
    const sid = 'test-lim-cached-reuse';
    const userId = 'u_lim_cache';
    db.scripts.push({ id: sid, ownerId: userId, title: 'Cache Reuse Test', encrypted: false });
    const sp = {
      id: sid,
      title: 'Cache Reuse Test',
      scenes: [
        {
          id: 'scene_1',
          number: 1,
          heading: 'INT. LAB - DAY',
          slugline: 'INT. LAB - DAY',
          blocks: [
            { id: 'b1', type: 'action', content: 'Beakers hum softly under cold fluorescent lights.' },
            { id: 'b2', type: 'character', content: 'MIRA' },
            { id: 'b3', type: 'dialogue', content: 'The reading jumped right before the power blinked.' },
          ],
        },
      ],
    };
    db.screenplays[sid] = sp;
    const canonical = chunkScreenplay(sp, { scriptId: sid, ownerId: userId });

    // Pre-seed a valid cached solution for lim_1 on this exact revision
    await saveCachedAiRecord({
      userId,
      scriptId: sid,
      moduleKey: 'theme',
      canonicalContentSha256: canonical.content_sha256,
      isE2ee: false,
      kind: 'solution',
      limitationId: 'lim_1',
      payload: {
        available: true,
        module: 'theme',
        limitation_id: 'lim_1',
        solution: 'Cached verified solution for lim_1.',
        target_resolved: true,
        resolution_origin: 'explicit',
        scene_id: 'scene_1',
        scene_number: 1,
        block_id: 'b3',
        canonical_content_sha256: canonical.content_sha256,
        provider: 'groq',
        model: 'cached-test',
      },
    });

    let coachCalls = 0;
    const mockFetch = async (_url, init) => {
      const body = JSON.parse(init?.body || '{}');
      const isCoach = String(body?.messages?.find(m => m.role === 'system')?.content || '').includes('SCRIPTORA Script Coach');
      if (isCoach) coachCalls += 1;
      return {
        ok: true,
        status: 200,
        json: async () => ({
          choices: [{
            message: {
              content: JSON.stringify({
                answer: 'A motif of unstable light mirrors uncertainty.',
                answer_type: 'interpretation',
                evidence: [{ scene_id: 'scene_1', scene_number: 1, block_ids: ['b3'], quote: 'The reading jumped right before the power blinked.', reason: 'Motif.' }],
                limitations: ['Motif could be echoed visually later in the draft.'],
                solutions: [], // missing in initial response -> triggers fallback which MUST hit cache!
                component_scores: { consistency: 75, development: 72, motifs: 78, conflict: 70, resolution: 68 },
              }),
            },
          }],
        }),
      };
    };

    try {
      const res = await generateModuleInsight({
        scriptId: sid,
        userId,
        moduleKey: 'theme',
        isE2ee: false,
        consentGranted: true,
        bypassCache: true,
        fetchImpl: mockFetch,
      });

      assert.equal(res.available, true);
      assert.equal(coachCalls, 0, 'Cached valid solution MUST NOT trigger another provider call');
      assert.equal(res.solutions.length, 1);
      assert.equal(res.solutions[0].suggestion, 'Cached verified solution for lim_1.');
      assert.equal(res.solutions[0].cached, true);
    } finally {
      db.scripts = db.scripts.filter(s => s.id !== sid);
      delete db.screenplays[sid];
    }
  });
});

// 7. Complete Formatting check_id mapping including inconsistent_elements & page_layout
await test('7. Formatting check_id maps all 6 categories including deduplicated inconsistent_elements', () => {
  const longAction = 'A'.repeat(145);
  const longDialogue = 'B'.repeat(145);
  const screenplay = {
    id: 'test-fmt-all-6',
    title: 'Format All 6 Test',
    scenes: [
      {
        id: 'scene_1',
        number: 1,
        heading: 'INT. CAFE',
        slugline: 'INT. CAFE',
        blocks: [
          { id: 'b0', type: 'scene', content: 'INT. CAFE' },
          { id: 'b1', type: 'action', content: longAction },
          { id: 'b2', type: 'character', content: 'MAYA (ON CALL)' },
          { id: 'b3', type: 'dialogue', content: longDialogue },
        ],
      },
      {
        id: 'scene_2',
        number: 2,
        heading: 'CAFE LOBBY - NIGHT',
        slugline: 'CAFE LOBBY - NIGHT',
        blocks: [
          { id: 'b4', type: 'scene', content: 'CAFE LOBBY - NIGHT' },
          { id: 'b5', type: 'character', content: 'MAYAA' },
          { id: 'b6', type: 'dialogue', content: 'Hello there.' },
        ],
      },
    ],
  };

  const analysis = analyzeScreenplayDeterministic(screenplay, { script: { id: 'test-fmt-all-6' } });
  const findings = analysis.formatting?.findings || [];
  const checksById = Object.fromEntries((analysis.formatting?.checks || []).map(c => [c.id, c]));

  assert.equal(findings.find(f => f.rule_id === 'LINT_SH_NO_TOD')?.check_id, 'scene_headings');
  assert.equal(findings.find(f => f.rule_id === 'LINT_CHR_EXT')?.check_id, 'character_names');
  assert.equal(findings.find(f => f.rule_id === 'LINT_LONG_LINE' && f.element_type === 'Action')?.check_id, 'action_lines');
  assert.equal(findings.find(f => f.rule_id === 'LINT_LONG_LINE' && f.element_type === 'Dialogue')?.check_id, 'dialogue');

  const incFindings = findings.filter(f => f.check_id === 'inconsistent_elements');
  assert.equal(checksById.inconsistent_elements?.status, 'Needs attention');
  assert.ok(incFindings.length >= 1, 'Expected at least 1 tracked finding with check_id=inconsistent_elements');
  assert.ok(
    incFindings.some(f => f.rule_id === 'CHARACTER_NAME_VARIANT' || f.rule_id === 'UNSPECIFIED_INT_EXT'),
    'Inconsistent findings must preserve CHARACTER_NAME_VARIANT / UNSPECIFIED_INT_EXT rule_id',
  );
  // Check deduplication
  const incIds = incFindings.map(f => f.id);
  assert.equal(new Set(incIds).size, incIds.length, 'Inconsistent finding IDs must be unique (no duplicates)');

  // Verify frontend ensures linkedCheckIds guard is active for Needs attention & Notes to review rows
  assert.ok(
    individualSrc.includes("(c.status === 'Needs attention' || c.status === 'Notes to review') && linkedCheckIds.has(c.id)"),
    'Only Needs attention / Notes to review rows with matching tracked findings may advertise navigation',
  );
  assert.ok(!individualSrc.includes('>south</span>'), 'Decorative downward arrow must be removed from Formatting Checklist rows');
});

// 8. Real DOM click & keyboard navigation using attachFormattingChecklistNavigation()
await test('8. attachFormattingChecklistNavigation handles click, keyboard, multi-card highlight, page_layout, and ignores Correct/Not checked', () => {
  const rowScene = makeMockEl({ attrs: { 'data-fmt-check-id': 'scene_headings', 'data-fmt-status': 'Needs attention' }, classes: ['fmt-check-row'] });
  const rowChar = makeMockEl({ attrs: { 'data-fmt-check-id': 'character_names', 'data-fmt-status': 'Needs attention' }, classes: ['fmt-check-row'] });
  const rowAction = makeMockEl({ attrs: { 'data-fmt-check-id': 'action_lines', 'data-fmt-status': 'Needs attention' }, classes: ['fmt-check-row'] });
  const rowDlg = makeMockEl({ attrs: { 'data-fmt-check-id': 'dialogue', 'data-fmt-status': 'Needs attention' }, classes: ['fmt-check-row'] });
  const rowInc = makeMockEl({ attrs: { 'data-fmt-check-id': 'inconsistent_elements', 'data-fmt-status': 'Needs attention' }, classes: ['fmt-check-row'] });
  const rowPage = makeMockEl({ attrs: { 'data-fmt-check-id': 'page_layout', 'data-fmt-status': 'Needs attention' }, classes: ['fmt-check-row'] });
  const rowCorrect = makeMockEl({ attrs: { 'data-fmt-check-id': 'dialogue', 'data-fmt-status': 'Correct' }, classes: ['fmt-check-row'] });
  const rowUnchecked = makeMockEl({ attrs: { 'data-fmt-check-id': 'page_layout', 'data-fmt-status': 'Not checked' }, classes: ['fmt-check-row'] });
  const rowNoCards = makeMockEl({ attrs: { 'data-fmt-check-id': 'missing_cat', 'data-fmt-status': 'Needs attention' }, classes: ['fmt-check-row'] });

  const cScene = makeMockEl({ attrs: { 'data-check-id': 'scene_headings' } });
  const cChar1 = makeMockEl({ attrs: { 'data-check-id': 'character_names' } });
  const cChar2 = makeMockEl({ attrs: { 'data-check-id': 'character_names' } });
  const cAction = makeMockEl({ attrs: { 'data-check-id': 'action_lines' } });
  const cDlg = makeMockEl({ attrs: { 'data-check-id': 'dialogue' } });
  const cInc1 = makeMockEl({ attrs: { 'data-check-id': 'inconsistent_elements' } });
  const cInc2 = makeMockEl({ attrs: { 'data-check-id': 'inconsistent_elements' } });
  const cPage = makeMockEl({ attrs: { 'data-check-id': 'page_layout' } });

  const noMatches = [];
  const doc = makeMockDoc({
    rows: [rowScene, rowChar, rowAction, rowDlg, rowInc, rowPage, rowCorrect, rowUnchecked, rowNoCards],
    cards: [cScene, cChar1, cChar2, cAction, cDlg, cInc1, cInc2, cPage],
  });

  const bound = attachFormattingChecklistNavigation(doc, {
    onNoMatch: (id) => noMatches.push(id),
    highlightMs: 50,
  });
  assert.equal(bound, 7, 'Correct and Not checked rows must NOT be bound');
  assert.equal(rowCorrect.onclick, null);
  assert.equal(rowUnchecked.onclick, null);

  // Scene Headings click
  assert.equal(rowScene.onclick(), true);
  assert.equal(cScene.scrolledCount, 1);
  assert.equal(cScene.classList.contains('ring-2'), true);

  // Multiple Character Names cards ALL highlighted
  assert.equal(rowChar.onclick(), true);
  assert.equal(cChar1.scrolledCount, 1);
  assert.equal(cChar1.classList.contains('ring-2'), true);
  assert.equal(cChar2.classList.contains('ring-2'), true);

  // Action Lines keyboard Enter
  let prevented = false;
  rowAction.onkeydown({ key: 'Enter', preventDefault() { prevented = true; } });
  assert.equal(prevented, true);
  assert.equal(cAction.classList.contains('ring-2'), true);

  // Dialogue keyboard Space
  rowDlg.onkeydown({ key: ' ', preventDefault() {} });
  assert.equal(cDlg.classList.contains('ring-2'), true);

  // Inconsistent Elements multi-card highlight
  assert.equal(rowInc.onclick(), true);
  assert.equal(cInc1.scrolledCount, 1);
  assert.equal(cInc1.classList.contains('ring-2'), true);
  assert.equal(cInc2.classList.contains('ring-2'), true);

  // Page Layout click when findings exist
  assert.equal(rowPage.onclick(), true);
  assert.equal(cPage.classList.contains('ring-2'), true);

  // Row with no matching cards notifies cleanly without error
  assert.equal(rowNoCards.onclick(), false);
  assert.deepEqual(noMatches, ['missing_cat']);
});

// 9. Negative source-targeting tests for automatic fallback & initial solution validation
await test('9. Fallback rejects cross-scene block, mismatched scene number, invalid block ID, and quote absent from block', async () => {
  await withMockEnv(async () => {
    const sid = 'test-lim-negative-targeting';
    const userId = 'u_lim_neg';
    db.scripts.push({ id: sid, ownerId: userId, title: 'Negative Targeting Test', encrypted: false });
    const sp = {
      id: sid,
      title: 'Negative Targeting Test',
      scenes: [
        {
          id: 'scene_1',
          number: 1,
          heading: 'INT. STUDY - NIGHT',
          slugline: 'INT. STUDY - NIGHT',
          blocks: [
            { id: 'blk_1_1', type: 'action', content: 'A single lamp glows on the cluttered oak desk.' },
            { id: 'blk_1_3', type: 'dialogue', content: 'We waited too long to open that envelope.' },
          ],
        },
        {
          id: 'scene_2',
          number: 2,
          heading: 'EXT. COURTYARD - MORNING',
          slugline: 'EXT. COURTYARD - MORNING',
          blocks: [
            { id: 'blk_2_1', type: 'action', content: 'Dry leaves scatter across the wet stone floor.' },
          ],
        },
      ],
    };
    db.screenplays[sid] = sp;
    const canonical = chunkScreenplay(sp, { scriptId: sid, ownerId: userId });

    const cases = [
      {
        name: 'cross_scene_block',
        limId: 'lim_1',
        cachedSol: {
          available: true, module: 'cinema', limitation_id: 'lim_1',
          solution: 'Cross scene attempt', target_resolved: true,
          scene_id: 'scene_1', scene_number: 1, block_id: 'blk_2_1',
          canonical_content_sha256: canonical.content_sha256, provider: 'groq', model: 'neg-test',
        },
        expectedReason: 'fallback_invalid_block_id',
      },
      {
        name: 'mismatched_scene_number',
        limId: 'lim_1',
        cachedSol: {
          available: true, module: 'cinema', limitation_id: 'lim_1',
          solution: 'Wrong scene number attempt', target_resolved: true,
          scene_id: 'scene_1', scene_number: 2, block_id: 'blk_1_3',
          canonical_content_sha256: canonical.content_sha256, provider: 'groq', model: 'neg-test',
        },
        expectedReason: 'fallback_mismatched_scene_number',
      },
      {
        name: 'invalid_block_id',
        limId: 'lim_1',
        cachedSol: {
          available: true, module: 'cinema', limitation_id: 'lim_1',
          solution: 'Nonexistent block attempt', target_resolved: true,
          scene_id: 'scene_1', scene_number: 1, block_id: 'blk_nonexistent',
          canonical_content_sha256: canonical.content_sha256, provider: 'groq', model: 'neg-test',
        },
        expectedReason: 'fallback_invalid_block_id',
      },
      {
        name: 'quote_absent_from_selected_block',
        limId: 'lim_1',
        cachedSol: {
          available: true, module: 'cinema', limitation_id: 'lim_1',
          solution: 'Redirected to blk_1_1 where dialogue quote is absent', target_resolved: true,
          scene_id: 'scene_1', scene_number: 1, block_id: 'blk_1_1',
          canonical_content_sha256: canonical.content_sha256, provider: 'groq', model: 'neg-test',
        },
        expectedReason: 'fallback_redirected_block',
      },
    ];

    try {
      for (const tc of cases) {
        const uid = `${userId}_${tc.name}`;
        await saveCachedAiRecord({
          userId: uid,
          scriptId: sid,
          moduleKey: 'cinema',
          canonicalContentSha256: canonical.content_sha256,
          isE2ee: false,
          kind: 'solution',
          limitationId: tc.limId,
          payload: tc.cachedSol,
        });

        const mockFetch = async () => ({
          ok: true,
          status: 200,
          json: async () => ({
            choices: [{
              message: {
                content: JSON.stringify({
                  answer: 'Visual mood is concise.',
                  answer_type: 'interpretation',
                  evidence: [{
                    scene_id: 'scene_1',
                    scene_number: 1,
                    block_ids: ['blk_1_3'],
                    quote: 'We waited too long to open that envelope.',
                    reason: 'Grounds tension.',
                  }],
                  limitations: ['Add a visual detail to deepen the beat.'],
                  solutions: [],
                  component_scores: { visual_specificity: 72, physical_storytelling: 70, atmosphere: 74, imagery: 68, cinematic_opportunities: 75 },
                }),
              },
            }],
          }),
        });

        const res = await generateModuleInsight({
          scriptId: sid,
          userId: uid,
          moduleKey: 'cinema',
          isE2ee: false,
          consentGranted: true,
          bypassCache: true,
          fetchImpl: mockFetch,
        });

        assert.equal(res.solutions.length, 0, `${tc.name}: invalid fallback result MUST be rejected`);
        assert.equal(res.solutions_recovered_count, 0, `${tc.name}: solutions_recovered_count must remain 0`);
        assert.ok(
          res.rejected_solutions.some(r => r.reason === tc.expectedReason),
          `${tc.name}: expected rejection reason "${tc.expectedReason}", got ${JSON.stringify(res.rejected_solutions)}`,
        );
      }
    } finally {
      db.scripts = db.scripts.filter(s => s.id !== sid);
      delete db.screenplays[sid];
    }
  });
});

console.log(`\nALL ${passed} FINAL UI & CHECKLIST LINK TESTS PASSED.`);
