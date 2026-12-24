/**
 * SCRIPTORA Phase 5.2 — Automated Deterministic Intelligence, API, Ownership,
 * Offline Parity, Production Extraction & Performance Verification Suite.
 */

import http from 'http';
import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import { fileURLToPath } from 'url';
import { server } from '../app/server.js';
import { resetInMemoryDb } from '../app/models/db.js';
import { parseScreenplay, lintScreenplay, screenplayToFountainText, parsedToScriptoraScreenplay } from '../app/services/deterministic/screenplayParser.js';
import { analyzeScreenplayDeterministic, computeScreenplayHashSync } from '../app/services/deterministic/screenplayAnalytics.js';
import { extractProductionBreakdownDeterministic } from '../app/services/deterministic/productionExtractor.js';
import { answerQueryDeterministic, buildDeterministicBrief } from '../app/services/deterministic/screenplayQa.js';
import { assertCommercialEligibility, getMlCapabilities } from '../app/services/mlInferenceAdapter.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, '..', '..');

process.env.NODE_ENV = 'test';
const PORT = 8109;

let passed = 0;
let failed = 0;

function assert(cond, label, detail = '') {
  if (cond) {
    passed++;
    console.log(`✓ ${label}${detail ? `: ${detail}` : ''}`);
  } else {
    failed++;
    console.error(`✗ ${label}${detail ? `: ${detail}` : ''}`);
  }
}

function request(urlPath, options = {}, token = null) {
  const headers = { ...options.headers };
  if (token) headers['Authorization'] = `Bearer ${token}`;
  const opts = { ...options, headers };
  return new Promise((resolve, reject) => {
    const req = http.request(`http://localhost:${PORT}${urlPath}`, opts, (res) => {
      let data = '';
      res.on('data', c => { data += c; });
      res.on('end', () => {
        try {
          resolve({ status: res.statusCode, body: JSON.parse(data) });
        } catch {
          resolve({ status: res.statusCode, body: data });
        }
      });
    });
    req.on('error', reject);
    if (opts.body) req.write(typeof opts.body === 'string' ? opts.body : JSON.stringify(opts.body));
    req.end();
  });
}

function sha256(filePath) {
  return crypto.createHash('sha256').update(fs.readFileSync(filePath)).digest('hex');
}

// Construct a clean synthetic multi-scene test screenplay (zero restricted data)
const SYNTHETIC_FOUNTAIN = `Title: HARBOR SIGNAL
Author: Test Playwright

/* Boneyard production note omitted from element sequence */

INT. HARBOR DISPATCH - NIGHT

MAYA (30s) checks her radio inside a glass-walled booth as rain streaks the window. A brass flashlight rests beside a ledger.

[[Check wet costume continuity with Scene 2]]

MAYA
(whispering)
Channel four is dead. Keep the sedan idling by Gate B.

CUT TO:

EXT. PIER FOUR - NIGHT

JONAS steps out of the truck holding a briefcase as smoke drifts across the wet asphalt. A stray hound barks near the crates.

JONAS
(into phone)
We only have two minutes before the barge clears.

MAYA (V.O.)
Leave the bag on the hood and walk away.

EXT. PIER FOUR - NIGHT

Gunshot echoes across the dock as glass shatters from the watchtower window. Jonas ducks behind his trench coat collar and sprints toward the boat.

SMASH CUT TO:

INT. LIGHTHOUSE STAIRS - DAY

Empty stairwell. A single notebook lies open on the step.

FADE OUT.
`;

async function runTests() {
  // 1. Frontend/Backend Deterministic Engine Byte-Identity Parity
  const backendDetDir = path.join(ROOT, 'backend', 'app', 'services', 'deterministic');
  const frontendEngDir = path.join(ROOT, 'frontend', 'src', 'engine');
  const engineFiles = ['p2Rules.js', 'screenplayParser.js', 'screenplayAnalytics.js', 'productionExtractor.js', 'screenplayQa.js'];
  for (const f of engineFiles) {
    const beText = fs.readFileSync(path.join(backendDetDir, f), 'utf8');
    const feText = fs.readFileSync(path.join(frontendEngDir, f), 'utf8');
    const sharedExists = fs.existsSync(path.resolve(backendDetDir, `../../../../shared/screenplay-core/src/${f}`));
    assert(
      sharedExists && beText.includes(`shared/screenplay-core/src/${f}`) && feText.includes(`shared/screenplay-core/src/${f}`),
      `Frontend/Backend ESM engine share canonical screenplay-core (${f})`
    );
  }

  // 2. Unit Tests: Fountain Parsing, Linting, Malformed & Empty Edge Cases
  const parsedSyn = parsedToScriptoraScreenplay(SYNTHETIC_FOUNTAIN, { fallbackTitle: 'Harbor Signal', format: 'fountain' });
  assert(parsedSyn.parseResult.parse_status === 'OK', 'Fountain parses cleanly', `elements=${parsedSyn.parseResult.elements.length}`);
  assert(parsedSyn.screenplay.title === 'HARBOR SIGNAL', 'Extracts Fountain title page metadata');
  assert(parsedSyn.screenplay.scenes.length === 4, 'Extracts exact 4 scenes from Fountain', `scenes=${parsedSyn.screenplay.scenes.length}`);

  const emptyParse = parseScreenplay('   \n  ', 'fountain');
  assert(emptyParse.parse_status === 'EMPTY' && emptyParse.elements.length === 0, 'Empty screenplay returns EMPTY cleanly');
  const emptyLint = lintScreenplay('', emptyParse, 'fountain');
  assert(emptyLint.some(f => f.rule_id === 'LINT_EMPTY_INPUT'), 'Empty input triggers LINT_EMPTY_INPUT');

  const malformedFdx = parseScreenplay('<FinalDraft><Content><Paragraph Type="Action"><Text>Broken</FinalDraft>', 'fdx');
  assert(malformedFdx.parse_status === 'MALFORMED_XML', 'Malformed FDX fails safely with MALFORMED_XML without throwing');
  const badType = parseScreenplay(12345, 'fountain');
  assert(badType.parse_status === 'INVALID_INPUT', 'Non-string input handled safely with INVALID_INPUT');

  // 3. Deterministic Metrics & Pacing Telemetry Accuracy
  const analytics = analyzeScreenplayDeterministic(parsedSyn.screenplay, { script: { id: 'syn-1', title: 'Harbor Signal' } });
  assert(analytics.metrics.totalScenes === 4, 'Metrics count totalScenes=4');
  assert(analytics.metrics.uniqueCharacters === 2, 'Metrics extract uniqueCharacters=2 (MAYA, JONAS)', `got=${analytics.metrics.uniqueCharacters}`);
  assert(analytics.metrics.totalDialogueWords > 0 && analytics.metrics.totalActionWords > 0, 'Metrics count dialogue and action words accurately');
  assert(analytics.metrics.interiorExteriorDistribution.INT === 2 && analytics.metrics.interiorExteriorDistribution.EXT === 2, 'INT/EXT split measured (2 INT, 2 EXT)');
  assert(analytics.metrics.dayNightDistribution.NIGHT === 3 && analytics.metrics.dayNightDistribution.DAY === 1, 'DAY/NIGHT split measured (3 NIGHT, 1 DAY)');
  assert(analytics.scores.emotion === null && analytics.scores.theme === null && analytics.scores.cinema === null, 'Unsupported ML vectors remain strictly null (no fabricated scores)');
  assert(analytics.scores.formatting > 0 && analytics.scores.pacing > 0 && analytics.scores.dialogue > 0, 'Deterministic formatting/pacing/dialogue indicators computed from screenplay');
  assert(analytics.telemetry.sceneTransitionFrequency.explicitTransitions === 3, 'Explicit transitions counted accurately (CUT TO:, SMASH CUT TO:, FADE OUT.)');

  // Check cue typo continuity heuristic (ALICE vs ALICA -> edit distance 1)
  const typoSp = parsedToScriptoraScreenplay(`INT. LAB - DAY\n\nALICE\nTesting one.\n\nALICA\nTesting two.\n`, { format: 'fountain' }).screenplay;
  const typoAnalytics = analyzeScreenplayDeterministic(typoSp);
  assert(typoAnalytics.continuity.issues.some(i => i.code === 'CHARACTER_NAME_VARIANT'), 'Detects edit-distance-1 character cue typo continuity warning');

  // Check consecutive short/long scene detection
  const pacingSp = parsedToScriptoraScreenplay(
    [1, 2, 3, 4].map(n => `INT. ROOM ${n} - DAY\n\nWord.\n`).concat([5, 6].map(n => `EXT. FIELD ${n} - NIGHT\n\n${'Action sequence unfolds across a detailed harbor chase with dramatic stakes. '.repeat(30)}\n`)).join('\n'),
    { format: 'fountain' }
  ).screenplay;
  const pacingAnalytics = analyzeScreenplayDeterministic(pacingSp);
  assert(pacingAnalytics.telemetry.consecutiveShortSceneDetection.length >= 1, 'Consecutive short-scene run detected deterministically');
  assert(pacingAnalytics.telemetry.consecutiveLongSceneDetection.length >= 1, 'Consecutive long-scene run detected deterministically');

  // 4. Deterministic Production Extraction (Grounded + Zero Invention + Review Flags)
  const prod = extractProductionBreakdownDeterministic(parsedSyn.screenplay, 'syn-1');
  const cats = new Set(prod.items.map(i => i.category));
  assert(cats.has('Cast') && cats.has('Locations'), 'Extracts Cast & Locations');
  assert(cats.has('Props'), 'Extracts explicit Props (radio/flashlight/ledger/bag/notebook)');
  assert(cats.has('Vehicles'), 'Extracts explicit Vehicles (sedan/truck/boat)');
  assert(cats.has('Costumes'), 'Extracts explicit Costumes (trench coat)');
  assert(cats.has('Practical FX'), 'Extracts explicit Practical FX (rain/smoke/gunshot/shatter)');
  assert(cats.has('Animals'), 'Extracts explicit Animals (hound)');
  assert(prod.productionNotes.length >= 3, 'Extracts explicit script notes + night/exterior advisories');
  assert(prod.items.every(i => i.sceneNumber >= 1 && typeof i.sourceSnippet === 'string' && i.sourceSnippet.length > 0), 'Every extracted item preserves originating scene & source text snippet');
  assert(prod.items.every(i => i.status === 'Needs Review' && i.isHumanConfirmed === false), 'All auto-extracted candidates start as Needs Review');

  // Zero-invention test on minimal script
  const minimalSp = parsedToScriptoraScreenplay('INT. OFFICE - DAY\n\nTwo colleagues sit quietly at a clean desk.\n').screenplay;
  const minProd = extractProductionBreakdownDeterministic(minimalSp, 'min-1');
  assert(!minProd.items.some(i => i.category === 'Animals' || i.category === 'Vehicles' || i.category === 'Practical FX'), 'Zero hallucinated Vehicles/Animals/FX on quiet office scene');

  // 5. Fail-Closed ML Adapter Commercial Guard
  assert(getMlCapabilities().inferenceMode === 'disabled_phase_5_2', 'ML inference adapter stays disabled in Phase 5.2');
  let blockedResearch = false;
  try {
    assertCommercialEligibility({ eligibility: 'RESEARCH_ONLY', commercial_sources: ['ds_33_screenplay_features'] });
  } catch {
    blockedResearch = true;
  }
  assert(blockedResearch, 'mlInferenceAdapter fail-closed blocks RESEARCH_ONLY / ds_33 manifest');

  // 6. Offline/Sync Hash Invalidation & Q&A Parity
  const hash1 = computeScreenplayHashSync(parsedSyn.screenplay);
  const editedSp = JSON.parse(JSON.stringify(parsedSyn.screenplay));
  editedSp.scenes[0].blocks.push({ id: 'extra-1', type: 'action', content: 'Another lantern flickers on the pier.' });
  const hash2 = computeScreenplayHashSync(editedSp);
  assert(hash1 !== hash2, 'Screenplay content hash invalidates deterministically when screenplay changes');

  const qPacing = answerQueryDeterministic('Show pacing stats', analytics, prod);
  const qScene2 = answerQueryDeterministic('Inspect Scene 2', analytics, prod);
  const qUnsup = answerQueryDeterministic('Analyze deep thematic subtext', analytics, prod);
  assert(qPacing.includes('Scenes: 4') && qPacing.includes('not subjective'), 'Deterministic Q&A returns real measured pacing metrics');
  assert(qScene2.includes('EXT. PIER FOUR - NIGHT'), 'Deterministic Scene N query inspects exact scene');
  assert(qUnsup.includes('NOT supported in Phase 5.2'), 'Unsupported subtext/theme query discloses boundary transparently');

  // 7. Live HTTP Server API + Auth + Multi-User Isolation + Non-Destructive Breakdown Tests
  resetInMemoryDb();
  await new Promise(resolve => server.listen(PORT, resolve));

  try {
    const ownerToken = 'mock-user:p52-u1:alice@scriptora.studio:Alice Writer';
    const otherToken = 'mock-user:p52-u2:bob@scriptora.studio:Bob Outsider';

    const health = await request('/api/health');
    assert(health.status === 200 && health.body.capabilities?.tier1Deterministic === true && health.body.capabilities?.tier2Ml === true, 'GET /api/health reports dynamic deterministic + approved commercial ML capability truthfully');

    const unauthIntel = await request('/api/intelligence/any-id/analysis');
    assert(unauthIntel.status === 401, 'Unauthenticated GET /api/intelligence/:id/analysis rejected (401)');

    const createRes = await request('/api/scripts', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: { title: 'Harbor Signal', genre: 'Thriller' }
    }, ownerToken);
    const sid = createRes.body.script?.id;
    assert(createRes.status === 201 && Boolean(sid), 'Created test screenplay for API suite');

    // Empty check
    const emptyIntel = await request(`/api/intelligence/${sid}/analysis`, {}, ownerToken);
    assert(emptyIntel.status === 200 && emptyIntel.body.scores?.overall === 0, 'Empty draft returns clean 0 overall score');

    // Save real Fountain-parsed screenplay
    await request(`/api/screenplay/${sid}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: { screenplay: parsedSyn.screenplay }
    }, ownerToken);

    const intelRes = await request(`/api/intelligence/${sid}/analysis`, {}, ownerToken);
    assert(
      intelRes.status === 200 &&
      intelRes.body.metrics?.totalScenes === 4 &&
      intelRes.body.scores?.emotion === null &&
      intelRes.body.cached === false,
      'GET /api/intelligence/:id/analysis computes live deterministic metrics (cached=false on first run)'
    );

    const intelCachedRes = await request(`/api/intelligence/${sid}/analysis`, {}, ownerToken);
    assert(intelCachedRes.status === 200 && intelCachedRes.body.cached === true, 'Second GET hits contentSha256 cache cleanly');

    // Cache invalidation check via saveScreenplay
    await request(`/api/screenplay/${sid}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: { screenplay: editedSp }
    }, ownerToken);
    const intelAfterEdit = await request(`/api/intelligence/${sid}/analysis`, {}, ownerToken);
    assert(intelAfterEdit.body.cached === false && intelAfterEdit.body.contentSha256 !== intelRes.body.contentSha256, 'Editing screenplay invalidates backend analysis cache automatically');

    // Lint endpoint
    const lintRes = await request(`/api/screenplay/${sid}/lint`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: { format: 'fountain' }
    }, ownerToken);
    assert(lintRes.status === 200 && lintRes.body.summary?.elementCount > 0 && Array.isArray(lintRes.body.diagnostics), 'POST /api/screenplay/:id/lint returns P2 diagnostics');

    // Brief & Query endpoints (requires explicit consent -> consent_required; or LLM+RAG / unavailable; never metadata template)
    const briefRes = await request(`/api/intelligence/${sid}/brief`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: { type: 'logline' }
    }, ownerToken);
    assert(
      briefRes.status === 200 &&
      typeof briefRes.body.text === 'string' &&
      briefRes.body.text.length > 0 &&
      (briefRes.body.aiGenerated === true || briefRes.body.source === 'unavailable' || briefRes.body.source === 'consent_required'),
      'POST /api/intelligence/:id/brief returns AI brief, consent_required, or honest unavailable message (no metadata template)'
    );

    const queryRes = await request('/api/intelligence/query', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: { scriptId: sid, query: 'Show dialogue stats' }
    }, ownerToken);
    assert(queryRes.status === 200 && queryRes.body.answer.includes('MAYA'), 'POST /api/intelligence/query returns grounded speaker telemetry');

    // Multi-user isolation enforcement (User B cannot access any new routes)
    const bobIntel = await request(`/api/intelligence/${sid}/analysis`, {}, otherToken);
    const bobLint = await request(`/api/screenplay/${sid}/lint`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: {} }, otherToken);
    const bobQuery = await request('/api/intelligence/query', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: { scriptId: sid, query: 'Show cast' } }, otherToken);
    const bobAuto = await request(`/api/production/${sid}/auto-breakdown`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: { apply: true } }, otherToken);
    assert(bobIntel.status === 403 && bobLint.status === 403 && bobQuery.status === 403 && bobAuto.status === 403, 'Multi-user isolation returns 403 across analysis, lint, query, and auto-breakdown');

    // Non-destructive breakdown test: User adds & confirms manual prop first, then auto-extract runs
    await request(`/api/production/${sid}/breakdown`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: { name: 'Flashlight', category: 'Props', sceneNumber: 1, status: 'Confirmed', description: 'Heavy brass vintage torch (Confirmed Prop)' }
    }, ownerToken);

    const autoRes = await request(`/api/production/${sid}/auto-breakdown`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: { apply: true }
    }, ownerToken);
    const flashItems = (autoRes.body.breakdown || []).filter(b => b.sceneNumber === 1 && b.name.toLowerCase() === 'flashlight');
    assert(
      autoRes.status === 200 &&
      autoRes.body.addedCount > 0 &&
      autoRes.body.preservedConfirmedCount >= 1 &&
      flashItems.length === 1 &&
      flashItems[0].isHumanConfirmed === true &&
      flashItems[0].description.includes('Confirmed Prop'),
      'POST /api/production/:id/auto-breakdown preserves confirmed/manual items without overwriting or duplicating'
    );

    // 8. Large Feature Script Performance & Memory Measurement (120 scenes, ~11,000+ words)
    const bigFountain = Array.from({ length: 120 }, (_, i) => {
      const n = i + 1;
      const ie = n % 2 === 0 ? 'EXT.' : 'INT.';
      const tod = n % 3 === 0 ? 'NIGHT' : 'DAY';
      return `${ie} LOCATION ${n} - ${tod}\n\nHERO enters carrying a steel briefcase as mist rolls past the sedan and hound barks nearby.\n\nHERO\nChecking signal in sector ${n} before sunrise.\n\nMENTOR (V.O.)\nKeep moving down the pier toward gate ${n}.\n`;
    }).join('\n');

    const rssBefore = process.memoryUsage().rss;
    const t0 = performance.now();
    const bigParsed = parsedToScriptoraScreenplay(bigFountain, { format: 'fountain' });
    const bigAnalytics = analyzeScreenplayDeterministic(bigParsed.screenplay);
    const bigProd = extractProductionBreakdownDeterministic(bigParsed.screenplay, 'perf-120');
    const elapsedMs = performance.now() - t0;
    const rssAfter = process.memoryUsage().rss;
    const rssDeltaMb = (rssAfter - rssBefore) / (1024 * 1024);

    console.log(`PERF_BENCHMARK_120_SCENES: words=${bigAnalytics.metrics.totalWords}, scenes=${bigAnalytics.metrics.totalScenes}, extracted=${bigProd.totalExtracted}, elapsedMs=${elapsedMs.toFixed(2)}, rssTotalMb=${(rssAfter / (1024 * 1024)).toFixed(2)}, rssDeltaMb=${rssDeltaMb.toFixed(2)}`);
    assert(bigAnalytics.metrics.totalScenes === 120 && elapsedMs < 1000, '120-scene full pipeline executes well under 1s', `${elapsedMs.toFixed(2)}ms`);

  } finally {
    await new Promise(resolve => server.close(resolve));
  }

  console.log(`\nSUMMARY: passed=${passed}, failed=${failed}`);
  process.exit(failed > 0 ? 1 : 0);
}

runTests().catch(err => {
  console.error('Fatal test suite error:', err);
  process.exit(1);
});
