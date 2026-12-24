import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { analyzeScreenplayDeterministic } from '../../shared/screenplay-core/src/screenplayAnalytics.js';
import { isLightweightGreeting, runAiOrchestrator, generateAiBrief, AI_UNAVAILABLE_MESSAGE } from '../app/services/rag/aiOrchestrator.js';
import { db } from '../app/models/db.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '../..');

let passed = 0;
async function test(name, fn) {
  await fn();
  console.log(`PASS: ${name}`);
  passed++;
}

await test('1. Typography removes Courier Prime from global mono and OTP box while preserving .font-courier', () => {
  const indexHtml = fs.readFileSync(path.join(repoRoot, 'frontend/index.html'), 'utf8');
  assert(!/"mono":\s*\["Courier Prime"/.test(indexHtml), 'index.html fontFamily.mono must not use Courier Prime');
  assert(/"mono":\s*\["Inter"/.test(indexHtml), 'index.html fontFamily.mono should use Inter');

  const styleCss = fs.readFileSync(path.join(repoRoot, 'frontend/src/style.css'), 'utf8');
  const otpBlock = styleCss.match(/\.scriptora-otp-box\s*\{[^}]*\}/)?.[0] || '';
  assert(otpBlock && !/Courier Prime/i.test(otpBlock), '.scriptora-otp-box must not use Courier Prime');
  assert(/\.font-courier\s*\{[^}]*Courier Prime/.test(styleCss), '.font-courier must remain preserved for Editor/PDF');
});

await test('2. Lightweight greeting fast path short-circuits without RAG or analysis dump', async () => {
  assert.equal(isLightweightGreeting('Hi'), true);
  assert.equal(isLightweightGreeting('Hello!'), true);
  assert.equal(isLightweightGreeting('Good morning'), true);
  assert.equal(isLightweightGreeting('Analyze the pacing of Act 2'), false);

  const res = await runAiOrchestrator({ userId: 'test_u1', message: 'Hi there!', scriptId: null });
  assert.deepEqual(res.capabilities_invoked, ['greeting_fast_path']);
  assert(res.answer.length > 0 && res.answer.length < 120, 'Greeting should be short and natural');
  assert.equal(res.deterministic_analysis, null);
});

await test('3. Writer-facing chat UI files omit internal capability diagnostic tags', () => {
  for (const rel of [
    'frontend/src/screens/aiChat.js',
    'frontend/src/screens/intelligenceDashboard.js',
    'frontend/src/screens/individualAnalysis.js',
  ]) {
    const src = fs.readFileSync(path.join(repoRoot, rel), 'utf8');
    assert(!src.includes('capabilities_invoked.join'), `${rel} must not display internal capabilities_invoked tags`);
  }
});

await test('4. Missing DAY/NIGHT suffix is not penalized, 6 formatting checks present, and calibrated scoring avoids auto-100', () => {
  const sp = {
    id: 'sp_test_master',
    title: 'Test Film',
    scenes: [
      {
        id: 's1',
        number: 1,
        slugline: 'INT. BAKERY',
        blocks: [
          { id: 'b1', type: 'scene', content: 'INT. BAKERY' },
          { id: 'b2', type: 'action', content: 'Sunlight hits the flour on the wooden counter.' },
          { id: 'b3', type: 'character', content: 'MAYA' },
          { id: 'b4', type: 'dialogue', content: 'We open in ten minutes.' },
        ],
      },
      {
        id: 's2',
        number: 2,
        slugline: 'EXT. STREET',
        blocks: [
          { id: 'b5', type: 'scene', content: 'EXT. STREET' },
          { id: 'b6', type: 'action', content: 'A bicycle bell rings down the lane.' },
          { id: 'b7', type: 'character', content: 'MAYE' },
          { id: 'b8', type: 'dialogue', content: 'Ready for the rush?' },
        ],
      },
    ],
  };

  const out = analyzeScreenplayDeterministic(sp, { script: { id: 'sp_test_master', title: 'Test Film' } });
  assert(!out.continuity.issues.some(i => i.code === 'MISSING_TIME_OF_DAY'), 'Should not penalize missing DAY/NIGHT');
  const charIssue = out.continuity.issues.find(i => i.code === 'CHARACTER_NAME_VARIANT');
  assert(charIssue, 'Should detect MAYA vs MAYE');
  assert.equal(charIssue.category, 'character');
  assert(charIssue.whyItMatters && charIssue.suggestedFix, 'Continuity issue must include whyItMatters and suggestedFix');

  assert.equal(out.formatting.checks.length, 6, 'Must return exactly 6 formatting checks');
  for (const c of out.formatting.checks) {
    assert(['Correct', 'Needs attention', 'Not checked'].includes(c.status), `Invalid status: ${c.status}`);
  }

  for (const k of ['overall', 'pacing', 'dialogue', 'formatting', 'continuity', 'production', 'characterArc', 'storyStructure']) {
    assert(out.scores[k] < 100, `Score ${k} must not automatically default to 100 (got ${out.scores[k]})`);
  }
  assert.equal(out.scores.emotion, null);
  assert.equal(out.scores.theme, null);
  assert.equal(out.scores.cinema, null);
});

await test('5. Brief generation respects saved text and never falls back to metadata template', async () => {
  const savedKey = 'test_script_brief_1';
  db.scripts.push({ id: savedKey, title: 'My Script', logline: 'A baker fights to save her shop.' });
  db.screenplays[savedKey] = { id: savedKey, title: 'My Script', scenes: [{ id: 's1', number: 1, slugline: 'INT. SHOP', blocks: [{ id: 'b1', type: 'action', content: 'Dawn.' }] }] };

  const savedRes = await generateAiBrief({ scriptId: savedKey, userId: 'u1', type: 'logline', regenerate: false });
  assert.equal(savedRes.source, 'user_saved');
  assert.equal(savedRes.text, 'A baker fights to save her shop.');

  const prevKey = process.env.SCRIPTORA_LLM_API_KEY;
  delete process.env.SCRIPTORA_LLM_API_KEY;
  const unavailRes = await generateAiBrief({ scriptId: savedKey, userId: 'u1', type: 'synopsis', consentGranted: true, regenerate: true });
  if (prevKey !== undefined) process.env.SCRIPTORA_LLM_API_KEY = prevKey;
  assert.equal(unavailRes.available, false);
  assert.equal(unavailRes.text, AI_UNAVAILABLE_MESSAGE);

  db.scripts = db.scripts.filter(s => s.id !== savedKey);
  delete db.screenplays[savedKey];
});

await test('6. UI includes Pacing High/Low, S1 labels, 4-box Scene Breakdown, Import checkboxes, and AI modules', () => {
  const ia = fs.readFileSync(path.join(repoRoot, 'frontend/src/screens/individualAnalysis.js'), 'utf8');
  assert(ia.includes('>High<') && ia.includes('>Low<'), 'Pacing chart must have High/Low Y-axis labels');
  assert(ia.includes('S${sc.sceneNumber}') && ia.includes('S${c.sceneNumber}'), 'Charts must use compact S1/S2 labels');
  assert(ia.includes('1. Location &amp; Setting') && ia.includes('2. Speaking Characters') && ia.includes('3. Props') && ia.includes('4. Other Production Elements'), 'Scene Breakdown must show 4 compact boxes');
  assert(ia.includes('findings-select-all') && ia.includes('btn-import-selected-breakdown'), 'Tracked Evidence must support bulk import to Script Breakdown');
  assert(ia.includes('module-insight-output') && ia.includes('api.fetchModuleInsight('), 'Emotion/Theme/Cinema modules must auto-load grounded AI insights');

  const dash = fs.readFileSync(path.join(repoRoot, 'frontend/src/screens/intelligenceDashboard.js'), 'utf8');
  assert(dash.includes('btn-scoring-help') && dash.includes('score-eye-btn'), 'Dashboard must include scoring help and eye icons');
  assert(dash.includes('ai-regen-btn') && dash.includes('ai-edit-btn') && dash.includes('ai-save-btn'), 'Brief card must include Regenerate, Edit, Save controls');
});

console.log(`\nALL ${passed} MASTER UPGRADE TESTS PASSED`);
