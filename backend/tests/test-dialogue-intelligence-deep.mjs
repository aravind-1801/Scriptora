import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { analyzeScreenplayDeterministic, isValidCharacterCue } from '../../shared/screenplay-core/src/screenplayAnalytics.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '../..');

let passed = 0;
function test(name, fn) {
  fn();
  passed += 1;
  console.log(`PASS: ${passed}. ${name}`);
}

test('1. Non-character overlays, timestamps, headings, and transitions are rejected', () => {
  const invalid = [
    'ON PHONE 3 30 PM',
    'SUPER 30 MINUTES LATER',
    'SUPER: TWO YEARS LATER',
    'INSERT - LETTER',
    'TITLE CARD',
    'TEXT ON SCREEN',
    'ON SCREEN',
    'CUT TO:',
    'SMASH CUT TO:',
    'FADE OUT.',
    'INT. CAFE - DAY',
    'EXT. STREET - NIGHT',
    '30 MINUTES LATER',
    'MOMENTS LATER',
    'NEXT DAY',
    'CONTINUED',
    'MORE',
    'THE END',
    '10:30 AM',
    'POV',
  ];
  for (const cue of invalid) {
    assert.equal(isValidCharacterCue(cue), false, `Expected "${cue}" to be rejected as non-character`);
  }
});

test('2. Valid screenplay character cues (extensions, dual, multilingual) are accepted', () => {
  const valid = [
    'ANUGRAHA',
    'RAVIPRIYAN SIR',
    'ZAYAN (V.O.)',
    'KURAL (O.S.)',
    'MAYA (O.C.)',
    "ARJUN (CONT'D)",
    'PRIYA (ON PHONE)',
    'KAVYA^',
    'அனுக்ரஹா',
    'आरव',
    'JOSÉ',
  ];
  for (const cue of valid) {
    assert.equal(isValidCharacterCue(cue), true, `Expected "${cue}" to be accepted as valid character`);
  }
});

test('3. False speakers excluded from Dialogue Word Share and percentages sum to ~100%', () => {
  const sp = {
    id: 'dlg-overlay-filter',
    title: 'Overlay Filter Test',
    scenes: [
      {
        id: 's1',
        number: 1,
        slugline: 'INT. CLASSROOM - DAY',
        blocks: [
          { id: 'b1', type: 'scene', content: 'INT. CLASSROOM - DAY' },
          { id: 'b2', type: 'character', content: 'ANUGRAHA' },
          { id: 'b3', type: 'parenthetical', content: '(softly)' },
          { id: 'b4', type: 'dialogue', content: 'One two three four five six.' }, // 6w
          { id: 'b5', type: 'character', content: 'ON PHONE 3 30 PM' },
          { id: 'b6', type: 'dialogue', content: 'Fake phone timestamp text should not count as speaker.' },
          { id: 'b7', type: 'character', content: 'SUPER 30 MINUTES LATER' },
          { id: 'b8', type: 'dialogue', content: 'Fake overlay text should never become a character.' },
          { id: 'b9', type: 'character', content: 'ANUGRAHA (V.O.)' },
          { id: 'b10', type: 'dialogue', content: 'Seven eight nine ten.' }, // 4w -> total 10w
          { id: 'b11', type: 'character', content: "ZAYAN (CONT'D)" },
          { id: 'b12', type: 'dialogue', content: 'Alpha beta gamma delta epsilon.' }, // 5w
          { id: 'b13', type: 'character', content: 'ZAYAN^' },
          { id: 'b14', type: 'dialogue', content: 'Zeta eta theta iota kappa.' }, // 5w -> total 10w
        ],
      },
    ],
  };

  const out = analyzeScreenplayDeterministic(sp);
  const dist = out.metrics.characterDialogueDistribution;
  assert.equal(dist.length, 2, `Expected exactly 2 valid speakers, got ${dist.map(d => d.name).join(', ')}`);
  assert.ok(!dist.some(d => /ON PHONE|SUPER/i.test(d.name)));
  assert.equal(dist[0].dialogueWords, 10);
  assert.equal(dist[1].dialogueWords, 10);
  assert.equal(dist[0].sharePct, 50);
  assert.equal(dist[1].sharePct, 50);
  assert.equal(dist[0].rank, 1);
  assert.equal(dist[1].rank, 2);

  const pctSum = dist.reduce((a, d) => a + d.sharePct, 0);
  assert.ok(pctSum >= 99.5 && pctSum <= 100.5, `Expected percentages to sum to ~100%, got ${pctSum}`);

  // Parenthetical excluded from dialogue words
  assert.equal(out.metrics.totalDialogueWords, 20);

  // advancedIntelligence.dialogueIntelligence also excludes false speakers
  const patNames = out.advanced.dialogueIntelligence.characterPatterns.map(p => p.name);
  assert.ok(!patNames.some(n => /ON PHONE|SUPER/i.test(n)));
});

test('4. All 10 speaking characters appear in descending order (never truncated to 6)', () => {
  const blocks = [{ id: 'sc', type: 'scene', content: 'INT. HALL - DAY' }];
  for (let i = 1; i <= 10; i++) {
    blocks.push({ id: `c${i}`, type: 'character', content: `SPEAKER_${String.fromCharCode(64 + i)}` });
    blocks.push({ id: `d${i}`, type: 'dialogue', content: Array.from({ length: i * 2 }, (_, w) => `w${w}`).join(' ') });
  }
  const sp = { id: 'many-speakers', title: 'Many Speakers', scenes: [{ id: 's1', number: 1, slugline: 'INT. HALL - DAY', blocks }] };
  const out = analyzeScreenplayDeterministic(sp);
  const dist = out.metrics.characterDialogueDistribution;
  assert.equal(dist.length, 10, 'All 10 speaking characters must be returned');
  for (let i = 1; i < dist.length; i++) {
    assert.ok(dist[i - 1].dialogueWords >= dist[i].dialogueWords, 'Must be sorted descending by dialogueWords');
  }
  assert.equal(dist[0].name, 'SPEAKER J');
  assert.equal(dist[0].dialogueWords, 20);
  assert.equal(dist[0].rank, 1);
  assert.equal(dist[9].name, 'SPEAKER A');
  assert.equal(dist[9].dialogueWords, 2);
  assert.equal(dist[9].rank, 10);
  assert.equal(dist[0].avgWordsPerBlock, 20);
  assert.equal(dist[0].longestBlock.words, 20);
  assert.equal(dist[0].shortestBlock.words, 20);

  const pctSum = dist.reduce((a, d) => a + d.sharePct, 0);
  assert.ok(pctSum >= 99.5 && pctSum <= 100.5, `Expected ~100% sum, got ${pctSum}`);
});

test('5. Single speaking character and quiet scenes work cleanly without NaN', () => {
  const sp = {
    id: 'solo-speaker',
    title: 'Solo',
    scenes: [
      { id: 's1', number: 1, slugline: 'EXT. FIELD - DAWN', blocks: [{ id: 'a1', type: 'action', content: 'Wind sweeps across silent grass.' }] },
      { id: 's2', number: 2, slugline: 'INT. HUT - DAY', blocks: [{ id: 'c1', type: 'character', content: 'SOLO' }, { id: 'd1', type: 'dialogue', content: 'Nobody else is left here.' }] },
    ],
  };
  const out = analyzeScreenplayDeterministic(sp);
  assert.equal(out.metrics.characterDialogueDistribution.length, 1);
  assert.equal(out.metrics.characterDialogueDistribution[0].sharePct, 100);
  assert.equal(out.metrics.characterDialogueDistribution[0].dialogueWords, 5);
});

test('6. Distinct characters with similar names are never merged accidentally', () => {
  const sp = {
    id: 'distinct-names',
    title: 'Distinct',
    scenes: [{
      id: 's1',
      number: 1,
      slugline: 'INT. ROOM - DAY',
      blocks: [
        { id: 'c1', type: 'character', content: 'MAYA' },
        { id: 'd1', type: 'dialogue', content: 'First line.' },
        { id: 'c2', type: 'character', content: 'KAYA' },
        { id: 'd2', type: 'dialogue', content: 'Second line.' },
      ],
    }],
  };
  const out = analyzeScreenplayDeterministic(sp);
  const names = out.metrics.characterDialogueDistribution.map(d => d.name).sort();
  assert.deepEqual(names, ['KAYA', 'MAYA']);
});

test('7. Multilingual dialogue and cues are preserved accurately', () => {
  const sp = {
    id: 'multi-lang',
    title: 'Multilingual',
    scenes: [{
      id: 's1',
      number: 1,
      slugline: 'INT. HOME - NIGHT',
      blocks: [
        { id: 'c1', type: 'character', content: 'அனுக்ரஹா' },
        { id: 'd1', type: 'dialogue', content: 'இன்று மழை பெய்யும் போலிருக்கிறது.' },
        { id: 'c2', type: 'character', content: 'ZAYAN' },
        { id: 'd2', type: 'dialogue', content: 'Let us wait inside until it stops.' },
      ],
    }],
  };
  const out = analyzeScreenplayDeterministic(sp);
  assert.equal(out.metrics.characterDialogueDistribution.length, 2);
  assert.ok(out.metrics.characterDialogueDistribution.some(d => d.name === 'அனுக்ரஹா'));
});

test('8. Frontend Dialogue Word Share heading, subtitle, and full speaker list wired cleanly', () => {
  const ia = fs.readFileSync(path.join(repoRoot, 'frontend/src/screens/individualAnalysis.js'), 'utf8');
  assert.ok(ia.includes('Dialogue Word Share'), 'Must render Dialogue Word Share heading');
  assert.ok(ia.includes('Who speaks the most in this screenplay'), 'Must render subtitle');
  assert.ok(ia.includes('allSpeakers.map('), 'Must render ALL speaking characters, not top 6 slice');
  assert.ok(!ia.includes('const topChars = (m.characterDialogueDistribution || []).slice(0, 6);'), 'Old top-6 truncation must be removed');
});

console.log(`\nALL ${passed} DEEP DIALOGUE INTELLIGENCE TESTS PASSED.`);
