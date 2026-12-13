/**
 * SCRIPTORA Phase 5.3 — Workstream C Security, XML/FDX Hardening & Resource Protection Suite
 */

import http from 'http';
import { server } from '../app/server.js';
import { resetInMemoryDb } from '../app/models/db.js';
import { parseScreenplay, lintScreenplay } from '../app/services/deterministic/screenplayParser.js';

process.env.NODE_ENV = 'test';
const PORT = 8111;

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

function rawRequest(urlPath, { method = 'GET', headers = {}, body = null } = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request(`http://localhost:${PORT}${urlPath}`, { method, headers }, (res) => {
      let data = '';
      res.on('data', c => { data += c; });
      res.on('end', () => {
        try { resolve({ status: res.statusCode, body: JSON.parse(data), raw: data }); }
        catch { resolve({ status: res.statusCode, body: data, raw: data }); }
      });
    });
    req.on('error', reject);
    if (body !== null) req.write(body);
    req.end();
  });
}

async function run() {
  // === C2. Adversarial XML & FDX Security Tests ===
  const xxePayload = `<?xml version="1.0"?>
  <!DOCTYPE foo [ <!ENTITY xxe SYSTEM "file:///etc/passwd"> ]>
  <FinalDraft><Content><Paragraph Type="Action"><Text>&xxe;</Text></Paragraph></Content></FinalDraft>`;
  const rXxe = parseScreenplay(xxePayload, 'fdx');
  assert(rXxe.parse_status === 'MALFORMED_XML' && rXxe.elements.length === 0 && rXxe.errors.some(e => /DOCTYPE|DTD|ENTITY/i.test(e)), 'Rejects XXE DOCTYPE/SYSTEM external entity cleanly');

  const billionLaughs = `<?xml version="1.0"?>
  <!DOCTYPE lolz [
    <!ENTITY lol "lol">
    <!ENTITY lol2 "&lol;&lol;&lol;&lol;&lol;&lol;&lol;&lol;&lol;&lol;">
  ]>
  <FinalDraft><Content><Paragraph Type="Action"><Text>&lol2;</Text></Paragraph></Content></FinalDraft>`;
  const rLol = parseScreenplay(billionLaughs, 'fdx');
  assert(rLol.parse_status === 'MALFORMED_XML' && rLol.elements.length === 0, 'Rejects Billion Laughs DTD entity expansion attack');

  const nullByteXml = `<FinalDraft><Content><Paragraph Type="Action"><Text>Hello\x00World</Text></Paragraph></Content></FinalDraft>`;
  const rNull = parseScreenplay(nullByteXml, 'fdx');
  assert(rNull.parse_status === 'MALFORMED_XML' && rNull.errors.some(e => /null byte/i.test(e)), 'Rejects null byte in XML input');

  const deepXml = `${'<a>'.repeat(200)}text${'</a>'.repeat(200)}`;
  const rDeep = parseScreenplay(deepXml, 'fdx');
  assert(rDeep.parse_status === 'MALFORMED_XML' && rDeep.errors.some(e => /depth/i.test(e)), 'Rejects excessive XML nesting depth (>128) without stack overflow');

  const extremeNest = `${'<a>'.repeat(5000)}text${'</a>'.repeat(5000)}`;
  const rExtNest = parseScreenplay(extremeNest, 'fdx');
  assert(rExtNest.parse_status === 'MALFORMED_XML', '5000-deep XML nesting fails safely without RangeError crash');

  const hugeElemCountXml = `<FinalDraft><Content>${'<x/>'.repeat(100050)}</Content></FinalDraft>`;
  const rMany = parseScreenplay(hugeElemCountXml, 'fdx');
  assert(rMany.parse_status === 'MALFORMED_XML' && rMany.errors.some(e => /element count/i.test(e)), 'Rejects >100,000 XML elements safely');

  const oversizedFdx = `<FinalDraft><Content><Paragraph Type="Action"><Text>${'A'.repeat(5 * 1024 * 1024 + 100)}</Text></Paragraph></Content></FinalDraft>`;
  const rBigFdx = parseScreenplay(oversizedFdx, 'fdx');
  assert(rBigFdx.parse_status === 'MALFORMED_XML' && rBigFdx.errors.some(e => /limit/i.test(e)), 'Rejects >5MB FDX XML input safely');

  const badNumRef = `<FinalDraft><Content><Paragraph Type="Action"><Text>&#99999999;</Text></Paragraph></Content></FinalDraft>`;
  const rBadRef = parseScreenplay(badNumRef, 'fdx');
  assert(rBadRef.parse_status === 'MALFORMED_XML', 'Rejects out-of-range numeric XML character reference &#99999999;');

  const surrogateRef = `<FinalDraft><Content><Paragraph Type="Action"><Text>&#xD800;</Text></Paragraph></Content></FinalDraft>`;
  assert(parseScreenplay(surrogateRef, 'fdx').parse_status === 'MALFORMED_XML', 'Rejects surrogate codepoint &#xD800;');

  const strayText = `stray <FinalDraft><Content/></FinalDraft>`;
  assert(parseScreenplay(strayText, 'fdx').parse_status === 'MALFORMED_XML', 'Rejects stray text outside root');

  const multiRoot = `<FinalDraft/><FinalDraft/>`;
  assert(parseScreenplay(multiRoot, 'fdx').parse_status === 'MALFORMED_XML', 'Rejects multiple root elements');

  const unclosedComment = `<!-- unclosed <FinalDraft/>`;
  assert(parseScreenplay(unclosedComment, 'fdx').parse_status === 'MALFORMED_XML', 'Rejects unclosed XML comment');

  const unicodeFdx = `<?xml version="1.0" encoding="UTF-8"?><FinalDraft><Content><Paragraph Type="Scene Heading"><Text>INT. CAFÉ — NIGHT 🎬</Text></Paragraph><Paragraph Type="Action"><Text>Élise smiles.</Text></Paragraph></Content></FinalDraft>`;
  const rUni = parseScreenplay(unicodeFdx, 'fdx');
  assert(rUni.parse_status === 'OK' && rUni.elements.length === 2 && rUni.elements[0].text.includes('CAFÉ'), 'Preserves valid UTF-8 Unicode & emoji in FDX cleanly');

  // === ReDoS / Pathological Fountain Line Tests ===
  const tRedos0 = performance.now();
  const nastyFountain = [
    'A' + ' '.repeat(50000) + '(',
    'INT. ' + 'X'.repeat(50000) + ' - DAY',
    '('.repeat(10000) + 'test',
    '/* unclosed boneyard ' + 'a'.repeat(50000)
  ].join('\n\n');
  const rNasty = parseScreenplay(nastyFountain, 'fountain');
  const lNasty = lintScreenplay(nastyFountain, rNasty, 'fountain');
  const redosMs = performance.now() - tRedos0;
  assert(rNasty.parse_status === 'OK' && Array.isArray(lNasty) && redosMs < 500, 'Pathological regex stress inputs finish rapidly without ReDoS hang', `${redosMs.toFixed(2)}ms`);

  // === C1 & C3: HTTP API Authorization, Isolation & Input Validation ===
  resetInMemoryDb();
  await new Promise(resolve => server.listen(PORT, resolve));

  try {
    const tokenA = 'mock-user:sec-uA:a@sec.test:User A';
    const tokenB = 'mock-user:sec-uB:b@sec.test:User B';

    const createRes = await rawRequest('/api/scripts', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tokenA}` },
      body: JSON.stringify({ title: 'Secret Script A', genre: 'Drama' })
    });
    const sid = createRes.body.script?.id;
    const secretText = 'TopSecretCodewordXYZ_DoNotLeak';
    await rawRequest(`/api/screenplay/${sid}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tokenA}` },
      body: JSON.stringify({
        screenplay: {
          title: 'Secret Script A',
          scenes: [{ id: 'scene-1', number: 1, slugline: 'INT. VAULT - NIGHT', blocks: [{ type: 'action', content: secretText }] }]
        }
      })
    });

    // Populate cache for User A
    const aIntel = await rawRequest(`/api/intelligence/${sid}/analysis`, { headers: { Authorization: `Bearer ${tokenA}` } });
    assert(aIntel.status === 200 && aIntel.body.metrics?.totalWords > 0, 'User A populates analysis cache cleanly');

    // Verify EVERY Phase 5.2 route rejects unauthenticated (401)
    const unauthChecks = await Promise.all([
      rawRequest(`/api/intelligence/${sid}`),
      rawRequest(`/api/intelligence/${sid}/analysis`),
      rawRequest(`/api/intelligence/${sid}/analyze`, { method: 'POST', body: '{}' }),
      rawRequest(`/api/intelligence/${sid}/brief`, { method: 'POST', body: '{"type":"logline"}' }),
      rawRequest(`/api/intelligence/query`, { method: 'POST', body: JSON.stringify({ scriptId: sid, query: 'pacing' }) }),
      rawRequest(`/api/screenplay/${sid}/lint`, { method: 'POST', body: '{}' }),
      rawRequest(`/api/production/${sid}/auto-breakdown`, { method: 'POST', body: '{}' })
    ]);
    assert(unauthChecks.every(r => r.status === 401 && !r.raw.includes(secretText)), 'All 7 intelligence/lint/breakdown routes return 401 unauthenticated with 0 content leakage');

    // Verify EVERY Phase 5.2 route rejects User B (403) + no cached analysis leak
    const bAuthHeader = { 'Content-Type': 'application/json', Authorization: `Bearer ${tokenB}` };
    const crossUserChecks = await Promise.all([
      rawRequest(`/api/intelligence/${sid}`, { headers: bAuthHeader }),
      rawRequest(`/api/intelligence/${sid}/analysis`, { headers: bAuthHeader }),
      rawRequest(`/api/intelligence/${sid}/analyze`, { method: 'POST', headers: bAuthHeader, body: '{}' }),
      rawRequest(`/api/intelligence/${sid}/brief`, { method: 'POST', headers: bAuthHeader, body: '{"type":"logline"}' }),
      rawRequest(`/api/intelligence/query`, { method: 'POST', headers: bAuthHeader, body: JSON.stringify({ scriptId: sid, query: 'show summary' }) }),
      rawRequest(`/api/screenplay/${sid}/lint`, { method: 'POST', headers: bAuthHeader, body: '{}' }),
      rawRequest(`/api/production/${sid}/auto-breakdown`, { method: 'POST', headers: bAuthHeader, body: '{}' })
    ]);
    assert(crossUserChecks.every(r => r.status === 403 && !r.raw.includes(secretText)), 'All 7 routes deny User B with 403 and leak zero User A content or cached metrics');

    // Non-existent scriptId returns 404 (cannot bypass)
    const missingCheck = await rawRequest('/api/intelligence/nonexistent-id-999/analysis', { headers: { Authorization: `Bearer ${tokenB}` } });
    assert(missingCheck.status === 404, 'Non-existent scriptId cleanly rejected with 404');

    // Malformed JSON -> 400 (never silent {} or 500)
    const badJson = await rawRequest(`/api/screenplay/${sid}/lint`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tokenA}` },
      body: '{"bad": '
    });
    assert(badJson.status === 400 && badJson.body.code === 'INVALID_JSON', 'Malformed JSON body rejected cleanly with 400 INVALID_JSON');

    // Oversized > 5MB HTTP JSON body -> 413
    const bigHttpBody = JSON.stringify({ content: 'X'.repeat(5 * 1024 * 1024 + 500) });
    const bigRes = await rawRequest(`/api/screenplay/${sid}/lint`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tokenA}` },
      body: bigHttpBody
    });
    assert(bigRes.status === 413, 'Oversized >5MB JSON payload rejected with 413 without OOM crash');

    // Oversized > 2MB lint string -> 413
    const over2MbLint = JSON.stringify({ content: 'X'.repeat(2 * 1024 * 1024 + 100) });
    const res2Mb = await rawRequest(`/api/screenplay/${sid}/lint`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tokenA}` },
      body: over2MbLint
    });
    assert(res2Mb.status === 413, '>2MB lint text payload rejected with 413');

    // Invalid query fields -> 400
    const emptyQ = await rawRequest('/api/intelligence/query', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tokenA}` },
      body: JSON.stringify({ scriptId: sid, query: '   ' })
    });
    assert(emptyQ.status === 400, 'Empty/whitespace query rejected with 400');

    // Invalid analyze screenplay override -> 400
    const badOverride = await rawRequest(`/api/intelligence/${sid}/analyze`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tokenA}` },
      body: JSON.stringify({ screenplay: { scenes: 'not-an-array' } })
    });
    assert(badOverride.status === 400, 'Invalid screenplay.scenes override rejected with 400');

  } finally {
    await new Promise(resolve => server.close(resolve));
  }

  console.log(`\nSECURITY_SUMMARY: passed=${passed}, failed=${failed}`);
  process.exit(failed > 0 ? 1 : 0);
}

run().catch(err => {
  console.error('Security suite crashed:', err);
  process.exit(1);
});
