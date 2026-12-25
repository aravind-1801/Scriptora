import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { analyzeScreenplayDeterministic } from '../../shared/screenplay-core/src/screenplayAnalytics.js';
import {
  writeCachedAiInsight,
  readCachedAiInsight,
  readCachedAiScore,
  writeCachedSolution,
  readCachedSolution,
} from '../../frontend/src/utils/aiInsightCache.js';
import { renderRadarChartSvg } from '../../frontend/src/utils/radarChart.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '../..');

// Provide lightweight in-memory localStorage mock for Node test environment
const memStore = new Map();
globalThis.localStorage = {
  getItem: (k) => (memStore.has(k) ? memStore.get(k) : null),
  setItem: (k, v) => memStore.set(k, String(v)),
  removeItem: (k) => memStore.delete(k),
  clear: () => memStore.clear(),
};

let passed = 0;
async function test(name, fn) {
  await fn();
  passed += 1;
  console.log(`PASS: ${passed}. ${name}`);
}

// K1 — Formatting Accuracy
await test('K1: INFO findings prevent false Correct status, map long Action vs Dialogue lines accurately, and resolve real scenes', () => {
  const longAction = 'A'.repeat(130);
  const longDialogue = 'D'.repeat(135);
  const sp = {
    id: 'fmt-test',
    title: 'Format Test',
    scenes: [
      {
        id: 'sc-1',
        number: 1,
        slugline: 'INT. HALLWAY',
        blocks: [
          { id: 'b1', type: 'scene', content: 'INT. HALLWAY' },
          { id: 'b2', type: 'action', content: longAction },
        ],
      },
      {
        id: 'sc-2',
        number: 2,
        slugline: 'EXT. STREET - NIGHT',
        blocks: [
          { id: 'b3', type: 'scene', content: 'EXT. STREET - NIGHT' },
          { id: 'b4', type: 'character', content: 'ARJUN (ON CALL)' },
          { id: 'b5', type: 'dialogue', content: longDialogue },
        ],
      },
    ],
  };

  const out = analyzeScreenplayDeterministic(sp, { script: { id: 'fmt-test' } });
  const checksById = Object.fromEntries(out.formatting.checks.map(c => [c.id, c]));

  assert.equal(checksById.scene_headings.status, 'Notes to review', 'LINT_SH_NO_TOD (INFO) must report Notes to review (not Needs attention or Correct)');
  assert.equal(checksById.character_names.status, 'Notes to review', 'LINT_CHR_EXT (INFO) must report Notes to review (not Needs attention or Correct)');
  assert.equal(checksById.action_lines.status, 'Notes to review', 'Long Action line INFO must report Notes to review');
  assert.equal(checksById.dialogue.status, 'Notes to review', 'Long Dialogue line INFO must report Notes to review');
  assert.equal(checksById.page_layout.status, 'Not checked', 'Page Layout remains Not checked');
  assert(out.formatting.infoCount >= 4, 'infoCount must reflect INFO findings');

  const chrFinding = out.formatting.findings.find(f => f.rule_id === 'LINT_CHR_EXT');
  assert.equal(chrFinding.scene_number, 2, 'LINT_CHR_EXT must resolve to Scene 2, not Scene 1');
  assert.equal(chrFinding.severity, 'INFO', 'Actual INFO severity must be preserved');

  // Fix ONLY Scene 1 missing time-of-day -> only that finding disappears, others remain
  const spFixed = structuredClone(sp);
  spFixed.scenes[0].slugline = 'INT. HALLWAY - DAY';
  spFixed.scenes[0].blocks[0].content = 'INT. HALLWAY - DAY';
  const outFixed = analyzeScreenplayDeterministic(spFixed, { script: { id: 'fmt-test' } });
  const checksFixed = Object.fromEntries(outFixed.formatting.checks.map(c => [c.id, c]));
  assert.equal(checksFixed.scene_headings.status, 'Correct', 'Fixing Scene 1 heading turns Scene Headings Correct');
  assert.equal(checksFixed.character_names.status, 'Notes to review', 'Unfixed LINT_CHR_EXT (INFO) must remain Notes to review');
  assert.equal(checksFixed.action_lines.status, 'Notes to review', 'Unfixed long action line (INFO) must remain Notes to review');
  assert.equal(checksFixed.dialogue.status, 'Notes to review', 'Unfixed long dialogue line (INFO) must remain Notes to review');
});

// K2 — Pacing Findings
await test('K2: individualAnalysis removes Measured Peak Length cards from Pacing findings', () => {
  const ia = fs.readFileSync(path.join(repoRoot, 'frontend/src/screens/individualAnalysis.js'), 'utf8');
  assert(!ia.includes('Measured Peak Length'), 'Measured Peak Length cards must be completely removed');
  assert(ia.includes('consecutiveLongSceneDetection') && ia.includes('consecutiveShortSceneDetection'), 'Consecutive runs must be retained');
});

// K3 — Dialogue Actionable Issues
await test('K3: Dialogue detects extended speech (>35w), contextual delivery clarification, and repeated phrase without speaker-share cards', () => {
  const longSpeech = 'Wait! We have been waiting all night in this dark room for a single call and nobody answered because we have been waiting all night in this dark room and we have been waiting all night in this dark room.';
  const sp = {
    id: 'dlg-test',
    title: 'Dialogue Test',
    scenes: [{
      id: 'sc-1',
      number: 1,
      slugline: 'INT. ROOM - NIGHT',
      blocks: [
        { id: 'b1', type: 'scene', content: 'INT. ROOM - NIGHT' },
        { id: 'b2', type: 'character', content: 'GANTHA' },
        { id: 'b3', type: 'dialogue', content: longSpeech },
        { id: 'b4', type: 'character', content: 'AKASH' },
        { id: 'b5', type: 'dialogue', content: 'Okay.' },
      ],
    }],
  };
  const out = analyzeScreenplayDeterministic(sp, { script: { id: 'dlg-test' } });
  assert(out.dialogueIssues.some(i => i.type === 'extended_dialogue' && i.character === 'GANTHA' && i.wordCount > 35));
  assert(out.dialogueIssues.some(i => i.type === 'delivery_clarification' && i.character === 'GANTHA'));
  assert(out.dialogueIssues.some(i => i.type === 'repeated_phrase' && i.character === 'GANTHA'));
  assert(!out.dialogueIssues.some(i => i.character === 'AKASH'), 'Short normal dialogue must not be flagged');

  const ia = fs.readFileSync(path.join(repoRoot, 'frontend/src/screens/individualAnalysis.js'), 'utf8');
  const dlgSlice = ia.slice(ia.indexOf("if (type === 'dialogue')"), ia.indexOf("if (type === 'production')"));
  assert(!dlgSlice.includes('Dialogue Share'), 'Speaker-share cards must be removed from Dialogue Tracked Evidence');
});

// K4 — Persistent Revision-Keyed Cache & Hash Separation
await test('K4: aiInsightCache separates client_revision_hash (FNV) from canonical_content_sha256, isolates users, and persists solutions', () => {
  globalThis.localStorage.clear();
  const res = {
    available: true,
    answer: 'Strong emotional contrast across scenes.',
    score: 74,
    score_breakdown: { range: 70, progression: 80, contrast: 72, tension_release: 74, transitions: 74 },
    evidence: [{ scene_number: 1, quote: 'Test quote' }],
    limitations: ['Textual cues only.'],
    rejected_citations: [],
    provider: 'groq',
    model: 'openai/gpt-oss-120b',
    content_sha256: 'a'.repeat(64), // backend SHA-256 — completely different format from client FNV `sp-...`
  };
  writeCachedAiInsight({
    ownerId: 'user-A',
    scriptId: 'script-1',
    moduleKey: 'emotion',
    clientRevisionHash: 'sp-fnv-rev-A',
    result: res,
  });

  // Same user + same client revision -> HIT (even though canonical_content_sha256 != client_revision_hash!)
  const hit = readCachedAiInsight({ ownerId: 'user-A', scriptId: 'script-1', moduleKey: 'emotion', clientRevisionHash: 'sp-fnv-rev-A' });
  assert(hit && hit.answer === 'Strong emotional contrast across scenes.');
  assert.equal(hit.canonical_content_sha256, 'a'.repeat(64));
  assert.equal(readCachedAiScore({ ownerId: 'user-A', scriptId: 'script-1', moduleKey: 'emotion', clientRevisionHash: 'sp-fnv-rev-A' }), 74);

  // Different user -> MISS
  assert.equal(readCachedAiInsight({ ownerId: 'user-B', scriptId: 'script-1', moduleKey: 'emotion', clientRevisionHash: 'sp-fnv-rev-A' }), null);

  // Different script revision -> MISS (stale result never shown as current)
  assert.equal(readCachedAiInsight({ ownerId: 'user-A', scriptId: 'script-1', moduleKey: 'emotion', clientRevisionHash: 'sp-fnv-rev-B' }), null);

  // Solution caching
  writeCachedSolution({ ownerId: 'user-A', scriptId: 'script-1', moduleKey: 'emotion', clientRevisionHash: 'sp-fnv-rev-A', limitationId: 'lim-1', solution: 'Add visual reaction beat.' });
  assert.equal(readCachedSolution({ ownerId: 'user-A', scriptId: 'script-1', moduleKey: 'emotion', clientRevisionHash: 'sp-fnv-rev-A', limitationId: 'lim-1' }), 'Add visual reaction beat.');
  assert.equal(readCachedSolution({ ownerId: 'user-B', scriptId: 'script-1', moduleKey: 'emotion', clientRevisionHash: 'sp-fnv-rev-A', limitationId: 'lim-1' }), null);
});

// K5 & K6 — Compact Limitations, Get Solution & UI Cleanups
await test('K5/K6: compact Limitations card, single source footer, Get Solution, and requested UI cleanups verified', () => {
  const ia = fs.readFileSync(path.join(repoRoot, 'frontend/src/screens/individualAnalysis.js'), 'utf8');
  assert(ia.includes('Suggested Solution'), 'Automatic Suggested Solution subsection must be rendered');
  assert(ia.includes('Source: AI') && ia.includes('isSimplifiedLimitationsCard'), 'Single compact source footer must render in simplified Limitations card');
  assert(!ia.includes('char-role-badge'), 'char-role-badge / Speaking Role badge must be removed');
  assert(!ia.includes('>Positional Quarters<'), 'Positional Quarters badge must be removed');
  assert(ia.includes("type === 'scene' ? '' :"), 'Score strip must be omitted for Scene Breakdown');

  const dash = fs.readFileSync(path.join(repoRoot, 'frontend/src/screens/intelligenceDashboard.js'), 'utf8');
  assert(!dash.includes('Inspect all '), 'Inspect all lint & telemetry breakdowns link must be removed');
  assert(dash.includes('btn-explore-web-graphs') && dash.includes('Explore Web Graphs'), 'Explore Web Graphs CTA must exist');
  assert(dash.indexOf('btn-analyse-individual') < dash.indexOf('btn-explore-web-graphs'), 'Explore Web Graphs must appear below Explore Individual Vectors');
});

// K7 — Web Graph Analysis & Radar SVG
await test('K7: radarProfiles compute valid 0-100/null values and SVG never plots missing axes as 0 or bridges gaps', () => {
  const sp = {
    id: 'radar-test',
    title: 'Radar Test',
    scenes: [
      { id: 's1', number: 1, slugline: 'INT. ROOM - DAY', blocks: [{ id: 'b1', type: 'scene', content: 'INT. ROOM - DAY' }, { id: 'b2', type: 'action', content: 'Rain falls.' }, { id: 'b3', type: 'character', content: 'A' }, { id: 'b4', type: 'dialogue', content: 'Let us go now.' }] },
      { id: 's2', number: 2, slugline: 'EXT. PARK - NIGHT', blocks: [{ id: 'b5', type: 'scene', content: 'EXT. PARK - NIGHT' }, { id: 'b6', type: 'action', content: 'Wind blows through the trees.' }, { id: 'b7', type: 'character', content: 'B' }, { id: 'b8', type: 'dialogue', content: 'Wait for the bus.' }] },
    ],
  };
  const out = analyzeScreenplayDeterministic(sp, { script: { id: 'radar-test' } });
  for (const [group, items] of Object.entries(out.radarProfiles)) {
    assert(Array.isArray(items), `${group} radar profile must be array`);
    for (const c of items) {
      if (c.value !== null) {
        assert(Number.isFinite(c.value) && c.value >= 0 && c.value <= 100, `Invalid radar value in ${group}.${c.key}: ${c.value}`);
      }
    }
  }

  // Partial radar SVG must NOT render a closed <polygon> data fill across null axes
  const partialSvg = renderRadarChartSvg([
    { label: 'Pacing', value: 80 },
    { label: 'Dialogue', value: 70 },
    { label: 'Emotion', value: null },
    { label: 'Theme', value: 65 },
  ]);
  assert(partialSvg.includes('—'), 'Missing axis must display —');
  assert(!partialSvg.includes('rgba(37, 99, 235, 0.20)'), 'Partial radar must NOT misleadingly fill across missing axes');

  const fullSvg = renderRadarChartSvg([
    { label: 'A', value: 80 },
    { label: 'B', value: 60 },
    { label: 'C', value: 90 },
  ]);
  assert(fullSvg.includes('rgba(37, 99, 235, 0.20)'), 'Complete radar must render translucent blue polygon');

  const router = fs.readFileSync(path.join(repoRoot, 'frontend/src/router.js'), 'utf8');
  assert(router.includes("'/intelligence/graphs'") && router.includes("intelGraphs"), 'Router must register /intelligence/graphs');
});

console.log(`\nALL ${passed} INTELLIGENCE ENGINE REFINEMENT TESTS PASSED`);
