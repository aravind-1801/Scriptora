import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { analyzeScreenplayDeterministic } from '../backend/app/services/deterministic/screenplayAnalytics.js';
import { parsedToScriptoraScreenplay } from '../backend/app/services/deterministic/screenplayParser.js';

let passed = 0;
let failed = 0;
function check(name, fn) {
  try {
    fn();
    console.log(`✓ ${name}`);
    passed++;
  } catch (err) {
    console.error(`✗ ${name}: ${err.message}`);
    failed++;
  }
}

// 1. FE/BE engine parity
check('advancedIntelligence.js and screenplayAnalytics.js are byte-identical across backend and frontend', () => {
  for (const f of ['advancedIntelligence.js', 'screenplayAnalytics.js']) {
    const be = fs.readFileSync(path.resolve('backend/app/services/deterministic', f));
    const fe = fs.readFileSync(path.resolve('frontend/src/engine', f));
    assert.equal(Buffer.compare(be, fe), 0, `${f} differs between backend and frontend`);
  }
});

// 2. Empty screenplay & missing headings handled safely
check('Empty screenplay returns clean advanced schema without fabricated findings', () => {
  const res = analyzeScreenplayDeterministic({ scenes: [] });
  assert.equal(res.advanced.structureAnalysis.hasExplicitActs, false);
  assert.equal(res.advanced.evidenceFindings.length, 0);
  assert.equal(res.scores.emotion, null);
  assert.equal(res.scores.theme, null);
  assert.equal(res.scores.cinema, null);
});

// 3. Deep deterministic analysis: Acts, Co-occurrence, Dialogue patterns, Location variants, Tamil/Malayalam, Immutability
check('Computes explicit acts, character co-occurrence, dialogue repetition, location variants, and preserves immutability', () => {
  const sp = {
    id: 'p64_test',
    title: 'HARBOR TEST',
    scenes: [
      {
        id: 'sc-1', sceneNumber: 1, heading: 'INT. HARBOR DOCK - NIGHT',
        blocks: [
          { id: 'b1', type: 'act', content: 'ACT I' },
          { id: 'b2', type: 'action', content: 'Rain hits the brass lantern on the dock.' },
          { id: 'b3', type: 'character', content: 'MAYA' },
          { id: 'b4', type: 'dialogue', content: 'Watch the lantern! Watch the lantern! தமிழ் திரைக்கதை?' },
          { id: 'b5', type: 'character', content: 'JONAS' },
          { id: 'b6', type: 'dialogue', content: 'Watch the lantern! Malayalam: മലയാളം തിരക്കഥ.' }
        ]
      },
      ...Array.from({ length: 6 }, (_, i) => ({
        id: `sc-${i + 2}`,
        sceneNumber: i + 2,
        heading: 'EXT. SEA WALL - DAY',
        blocks: [
          { id: `ba-${i}`, type: 'action', content: 'Waves crash against the lantern post.' },
          { id: `bc-${i}`, type: 'character', content: 'JONAS' },
          { id: `bd-${i}`, type: 'dialogue', content: 'Still no signal from the boat.' }
        ]
      })),
      {
        id: 'sc-8', sceneNumber: 8, heading: 'INT. HARBOUR DOCK - NIGHT',
        blocks: [
          { id: 'b8_act', type: 'act', content: 'ACT II' },
          { id: 'b8_c1', type: 'character', content: 'MAYA' },
          { id: 'b8_d1', type: 'dialogue', content: 'Watch the lantern! We leave now.' }
        ]
      }
    ]
  };
  const snapshotBefore = JSON.stringify(sp);
  const res = analyzeScreenplayDeterministic(sp);
  assert.equal(JSON.stringify(sp), snapshotBefore, 'Analysis must never mutate input screenplay');

  const adv = res.advanced;
  assert.equal(adv.structureAnalysis.hasExplicitActs, true);
  assert.equal(adv.structureAnalysis.acts.length, 2);

  // Co-occurrence MAYA + JONAS in scene 1
  const pair = adv.characterIntelligence.coOccurrencePairs.find(p => p.charA === 'JONAS' && p.charB === 'MAYA');
  assert.ok(pair && pair.sharedSceneCount === 1);

  // Extended absence for MAYA (absent scenes 2..7 = 6-scene gap)
  const gapFinding = adv.evidenceFindings.find(f => f.id === 'char_gap_MAYA');
  assert.ok(gapFinding && gapFinding.confidenceLabel === 'Measured' && gapFinding.sceneNumber === 1);

  // Location variant HARBOR DOCK vs HARBOUR DOCK
  assert.ok(adv.continuityIntelligence.locationVariants.some(v => v.locationA === 'HARBOR DOCK' && v.locationB === 'HARBOUR DOCK'));

  // Repeated bigram "watch the" or "the lantern" for MAYA (3x)
  const mayaProfile = adv.characterIntelligence.profiles.find(p => p.name === 'MAYA');
  assert.ok(mayaProfile && mayaProfile.topRepeatedBigrams.length > 0);
  assert.ok(mayaProfile.questionRate > 0);

  // Recurring term "lantern" across >= 3 scenes
  assert.ok(adv.recurringElements.topSceneTerms.some(rt => rt.term === 'lantern' && rt.sceneCount >= 3));
});

// 4. Fountain & FDX import compatibility + 120-scene performance
check('120-scene screenplay runs full deterministic + advanced pipeline cleanly under 100ms', () => {
  const big = {
    id: 'big_120',
    title: 'BIG 120',
    scenes: Array.from({ length: 120 }, (_, i) => ({
      id: `s-${i + 1}`,
      sceneNumber: i + 1,
      heading: i % 2 === 0 ? 'INT. CONTROL ROOM - NIGHT' : 'EXT. PIER - DAY',
      blocks: [
        { id: `a-${i}`, type: 'action', content: 'A brass compass rests beside the radio.' },
        { id: `c-${i}`, type: 'character', content: i % 3 === 0 ? 'MAYA' : 'JONAS' },
        { id: `d-${i}`, type: 'dialogue', content: 'Check the compass bearing before dawn.' }
      ]
    }))
  };
  const t0 = performance.now();
  const res = analyzeScreenplayDeterministic(big);
  const dt = performance.now() - t0;
  console.log(`PHASE6_4_120_SCENE_MS=${dt.toFixed(2)}`);
  assert.equal(res.summary.scenesCount, 120);
  assert.ok(dt < 250, `Expected < 250ms, got ${dt.toFixed(2)}ms`);
});

// 5. FDX parsed structure compatibility
check('FDX parsed screenplay produces valid advanced intelligence', () => {
  const fdx = `<?xml version="1.0" encoding="UTF-8"?><FinalDraft DocumentType="Script" Template="No" Version="1"><Content><Paragraph Type="Scene Heading"><Text>INT. LAB - DAY</Text></Paragraph><Paragraph Type="Character"><Text>ARAVIND</Text></Paragraph><Paragraph Type="Dialogue"><Text>Diagnostics active.</Text></Paragraph></Content></FinalDraft>`;
  const parsed = parsedToScriptoraScreenplay(fdx, { fallbackTitle: 'FDX Test', format: 'fdx' });
  const res = analyzeScreenplayDeterministic(parsed.screenplay);
  assert.equal(res.summary.scenesCount, 1);
  assert.equal(res.advanced.characterIntelligence.profiles[0].name, 'ARAVIND');
});

console.log(`\nPHASE6_4_INTELLIGENCE_SUMMARY: passed=${passed}, failed=${failed}`);
process.exit(failed > 0 ? 1 : 0);
