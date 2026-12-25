import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { db } from '../app/models/db.js';
import { generateModuleInsight } from '../app/services/rag/aiOrchestrator.js';
import { analyzeScreenplayDeterministic } from '../../shared/screenplay-core/src/screenplayAnalytics.js';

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
  assert.ok(
    individualSrc.includes('detail.title'),
    'Header title must remain',
  );
});

// 3. Intelligence Dashboard — title-case heading, metadata removed, sparkle removed, Retry retained
await test('3. intelligenceDashboard cleans up heading, metadata, and sparkle icons while keeping Retry', () => {
  assert.ok(
    dashboardSrc.includes('Intelligence Overview</h2>'),
    'Heading must be title-case "Intelligence Overview"',
  );
  assert.ok(
    !dashboardSrc.includes('INTELLIGENCE OVERVIEW'),
    'Uppercase "INTELLIGENCE OVERVIEW" must be removed',
  );
  assert.ok(
    !dashboardSrc.includes('Evaluated · 3 AI-Assisted'),
    'Header metadata "${evalCount} Evaluated · 3 AI-Assisted" must be removed',
  );
  assert.ok(
    !dashboardSrc.includes('auto_awesome'),
    'auto_awesome sparkle icon must be removed from Emotion/Theme/Cinema rows',
  );
  assert.ok(
    dashboardSrc.includes('btn-retry-ai-module') || dashboardSrc.includes('Retry'),
    'Single-module Retry button must remain',
  );
});

// 4. Simplified Limitations card — single heading, numbered list, one combined Suggested Solutions box, no duplicate text
await test('4. individualAnalysis renders single Limitations heading, numbered list, and one Suggested Solutions box', () => {
  assert.ok(
    individualSrc.includes('function renderFindingCardHtml('),
    'Shared renderFindingCardHtml helper must exist for SSR and dynamic rendering',
  );
  assert.ok(
    individualSrc.includes('isSimplifiedLimitationsCard'),
    'Simplified limitations card flag must exist',
  );
  assert.ok(
    individualSrc.includes('Suggested Solutions'),
    'Combined Suggested Solutions box heading must be rendered',
  );
  assert.ok(
    !individualSrc.includes('No validated writing suggestion is available for this limitation.'),
    'Repeated "No validated writing suggestion..." placeholder must be removed',
  );
  assert.ok(
    individualSrc.includes('<ol class="list-decimal list-inside flex flex-col gap-1.5'),
    'Limitations should render as a numbered <ol> list',
  );
  assert.ok(
    individualSrc.includes('<ol class="list-decimal list-inside flex flex-col gap-2'),
    'Suggested Solutions should render as a matching numbered <ol> list',
  );
  assert.ok(
    individualSrc.includes('solById.get(item.limitation_id)'),
    'Frontend must match solutions primarily by stable limitation_id',
  );
  assert.ok(
    cacheSrc.includes('limitation_items:'),
    'aiInsightCache must persist limitation_items',
  );
});

// 5. Backend generateModuleInsight — stable limitation_items and limitation_id-first matching
await test('5. generateModuleInsight emits limitation_items and matches solutions by limitation_id even when wording differs', async () => {
  await withMockEnv(async () => {
    const sid = 'test-lim-id-matching';
    db.scripts.push({ id: sid, ownerId: 'u_lim', title: 'Lim ID Test', encrypted: false });
    db.screenplays[sid] = {
      id: sid,
      title: 'Lim ID Test',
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

    const mockFetch = async () => ({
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
                  quote: 'We waited too long to open that envelope.',
                  reason: 'Establishes reluctance.',
                },
              ],
              limitations: [
                'The transition between hesitation and action feels slightly abrupt in Scene 1.',
                'Filtered citation verification note for backend review.',
              ],
              solutions: [
                {
                  limitation_id: 'lim_1',
                  limitation: 'Slightly paraphrased wording that should still match via lim_1',
                  is_technical: false,
                  scene_id: 'scene_1',
                  scene_number: 1,
                  block_ids: ['blk_1_1'],
                  source_quote: 'A single lamp glows on the cluttered oak desk.',
                  suggestion: 'Add a beat where Kavya touches the sealed envelope before speaking.',
                  revised_text: 'A single lamp glows on the cluttered oak desk. Kavya hovers her hand over the sealed envelope.',
                },
                {
                  limitation_id: 'lim_2',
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
    });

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
      assert.ok(Array.isArray(res.limitation_items) && res.limitation_items.length >= 2, 'limitation_items must be returned');
      assert.equal(res.limitation_items[0].limitation_id, 'lim_1');
      assert.equal(res.limitation_items[1].limitation_id, 'lim_2');

      const sol1 = res.solutions.find(s => s.limitation_id === 'lim_1');
      assert.ok(sol1, 'Solution with matching limitation_id must be kept despite paraphrased text');
      assert.equal(sol1.limitation, res.limitation_items[0].text, 'Matched solution must adopt canonical limitation text');
      assert.equal(sol1.scene_number, 1);

      const sol2 = res.solutions.find(s => s.limitation_id === 'lim_2');
      assert.ok(sol2, 'Technical limitation solution should be normalized');
      assert.equal(sol2.is_technical, true);
      assert.ok(!sol2.suggestion || !sol2.suggestion.includes('fabricated edit'), 'Technical limitation must not carry fabricated script edit');

      assert.ok(
        !res.solutions.some(s => s.limitation_id === 'lim_999'),
        'Solution with invalid limitation_id must be rejected',
      );
      assert.ok(
        res.rejected_solutions.some(r => r.limitation_id === 'lim_999'),
        'Rejected solution must be logged with reason and limitation_id',
      );
    } finally {
      db.scripts = db.scripts.filter(s => s.id !== sid);
      delete db.screenplays[sid];
    }
  });
});

// 6. Formatting Checklist check_id mapping & clickable Needs attention rows
await test('6. Formatting check_id mapping links lint findings to exact checklist rows and keeps non-flagged rows non-clickable', () => {
  const longAction = 'A'.repeat(145);
  const longDialogue = 'B'.repeat(145);
  const screenplay = {
    id: 'test-fmt-check-id',
    title: 'Format Link Test',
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
    ],
  };

  const analysis = analyzeScreenplayDeterministic(screenplay, { script: { id: 'test-fmt-check-id' } });
  const lint = analysis.formatting?.findings || [];
  assert.ok(lint.length >= 3, `Expected at least 3 lint findings, got ${lint.length}`);

  const noTod = lint.find(f => f.rule_id === 'LINT_SH_NO_TOD');
  assert.ok(noTod, 'Expected LINT_SH_NO_TOD finding for heading missing time-of-day');
  assert.equal(noTod.check_id, 'scene_headings');

  const badExt = lint.find(f => f.rule_id === 'LINT_CHR_EXT');
  assert.ok(badExt, 'Expected LINT_CHR_EXT finding for (ON CALL)');
  assert.equal(badExt.check_id, 'character_names');

  const longActFinding = lint.find(f => f.rule_id === 'LINT_LONG_LINE' && f.element_type === 'Action');
  assert.ok(longActFinding, 'Expected LINT_LONG_LINE Action finding');
  assert.equal(longActFinding.check_id, 'action_lines');

  const longDlgFinding = lint.find(f => f.rule_id === 'LINT_LONG_LINE' && f.element_type === 'Dialogue');
  assert.ok(longDlgFinding, 'Expected LINT_LONG_LINE Dialogue finding');
  assert.equal(longDlgFinding.check_id, 'dialogue');

  // Verify frontend click/keyboard binding contract
  assert.ok(individualSrc.includes('data-fmt-check-id'), 'Clickable Needs attention rows must carry data-fmt-check-id');
  assert.ok(individualSrc.includes('role="button"'), 'Clickable Needs attention rows must be keyboard-accessible buttons');
  assert.ok(individualSrc.includes('tabindex="0"'), 'Clickable Needs attention rows must be focusable via tabindex');
  assert.ok(individualSrc.includes('data-check-id='), 'Tracked finding cards must expose data-check-id');
  assert.ok(
    individualSrc.includes("c.status === 'Needs attention'"),
    'Only Needs attention rows should be wired as clickable jump links',
  );
  assert.ok(
    individualSrc.includes('ring-2', 'blue-500') && individualSrc.includes('2200'),
    'Matching cards should receive temporary highlight ring cleared after 2200ms',
  );
});

console.log(`\nALL ${passed} FINAL UI & CHECKLIST LINK TESTS PASSED.`);
