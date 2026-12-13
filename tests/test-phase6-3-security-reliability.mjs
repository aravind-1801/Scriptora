import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
process.env.NODE_ENV = 'test';
process.env.ENABLE_RATE_LIMIT_IN_TEST = 'true';
import { server } from '../backend/app/server.js';
import { db, resetInMemoryDb, hydrateScriptPayload } from '../backend/app/models/db.js';
import { checkRateLimit, resetRateLimiter, RATE_LIMIT_POLICIES } from '../backend/app/middleware/rateLimiter.js';
import { sanitizeForLog } from '../backend/app/utils/logger.js';
import * as planningService from '../backend/app/services/planningService.js';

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
async function checkAsync(name, fn) {
  try {
    await fn();
    console.log(`✓ ${name}`);
    passed++;
  } catch (err) {
    console.error(`✗ ${name}: ${err.message}`);
    failed++;
  }
}

function httpReq(port, urlPath, { method = 'GET', token = null, body = null, headers = {} } = {}) {
  return new Promise((resolve, reject) => {
    const h = { ...headers };
    if (token) h['Authorization'] = `Bearer ${token}`;
    let payload = null;
    if (body !== null) {
      payload = typeof body === 'string' ? body : JSON.stringify(body);
      h['Content-Type'] = 'application/json';
      h['Content-Length'] = Buffer.byteLength(payload);
    }
    const req = http.request({ hostname: '127.0.0.1', port, path: urlPath, method, headers: h }, (res) => {
      const chunks = [];
      res.on('data', c => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks).toString('utf8') }));
    });
    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
}

// 1. Logger privacy sanitization
check('Structured logger redacts passwords, JWTs, E2EE keys, and screenplay/dialogue content', () => {
  const sanitized = sanitizeForLog({
    requestId: 'req-123',
    password: 'SecretPassword!',
    token: 'eyJhbGciOiJIUzI1NiJ9.xxx',
    e2ee: { privateKey: 'abc' },
    screenplay: { scenes: [{ blocks: [{ content: 'Secret dialogue line' }] }] },
    dialogue: 'Top secret line'
  });
  assert.equal(sanitized.requestId, 'req-123');
  assert.equal(sanitized.password, '[REDACTED]');
  assert.equal(sanitized.token, '[REDACTED]');
  assert.equal(sanitized.e2ee, '[REDACTED]');
  assert.equal(sanitized.screenplay, '[REDACTED]');
  assert.equal(sanitized.dialogue, '[REDACTED]');
});

// 2. Rate limiter window reset & X-Forwarded-For anti-spoofing
check('Rate limiter enforces auth_strict, resists X-Forwarded-For spoofing, and resets after window', () => {
  resetRateLimiter();
  const baseMs = 1000000;
  for (let i = 0; i < RATE_LIMIT_POLICIES.auth_strict.max; i++) {
    const r = checkRateLimit({ method: 'POST', headers: { 'x-forwarded-for': `1.2.3.${i}` }, socket: { remoteAddress: '127.0.0.1' } }, '/auth/login', baseMs);
    assert.equal(r.allowed, true);
  }
  const blocked = checkRateLimit({ method: 'POST', headers: { 'x-forwarded-for': '9.9.9.9' }, socket: { remoteAddress: '127.0.0.1' } }, '/auth/login', baseMs);
  assert.equal(blocked.allowed, false);

  const afterReset = checkRateLimit({ method: 'POST', headers: {}, socket: { remoteAddress: '127.0.0.1' } }, '/auth/login', baseMs + RATE_LIMIT_POLICIES.auth_strict.windowMs + 10);
  assert.equal(afterReset.allowed, true);
});

// 3. Live HTTP Security Headers, Rate Limiting 429, Malformed JSON 400, 409 Screenplay Concurrency, Backup/Restore Drill
await checkAsync('Live HTTP security headers, 429 rate limit, cross-user 403, 409 screenplay concurrency, and isolated backup/restore drill', async () => {
  resetInMemoryDb();
  resetRateLimiter();
  await new Promise(r => server.listen(8122, '127.0.0.1', r));
  try {
    const regA = await httpReq(8122, '/api/auth/register', { method: 'POST', body: { email: `p63a_${Date.now()}@test.local`, password: 'Password123!', name: 'User A' } });
    assert.equal(regA.status, 201);
    const tokA = JSON.parse(regA.body).user.token;

    // Security headers on auth response
    assert.equal(regA.headers['x-content-type-options'], 'nosniff');
    assert.equal(regA.headers['x-frame-options'], 'DENY');
    assert.equal(regA.headers['referrer-policy'], 'strict-origin-when-cross-origin');
    assert.ok(String(regA.headers['content-security-policy']).includes("frame-ancestors 'none'"));
    assert.ok(String(regA.headers['cache-control']).includes('no-store'));
    assert.ok(regA.headers['x-request-id']);

    const regB = await httpReq(8122, '/api/auth/register', { method: 'POST', body: { email: `p63b_${Date.now()}@test.local`, password: 'Password123!', name: 'User B' } });
    const tokB = JSON.parse(regB.body).user.token;

    // Malformed JSON -> 400
    const badJson = await httpReq(8122, '/api/scripts', { method: 'POST', token: tokA, body: '{broken' });
    assert.equal(badJson.status, 400);

    // Create script & save Revision 1 -> 2 -> stale Revision 1 returns 409
    const scRes = await httpReq(8122, '/api/scripts', { method: 'POST', token: tokA, body: { title: 'Concurrency Script' } });
    const scriptId = JSON.parse(scRes.body).script.id;

    const save1 = await httpReq(8122, `/api/screenplay/${scriptId}`, {
      method: 'PUT', token: tokA,
      body: { screenplay: { title: 'Concurrency Script', scenes: [{ id: 's1', number: 1, blocks: [{ type: 'action', content: 'Draft rev 1.' }] }] } }
    });
    assert.equal(save1.status, 200);
    const rev1 = JSON.parse(save1.body).screenplay.revision;
    assert.ok(rev1 >= 1, `Expected rev1 >= 1, got ${rev1}`);

    const save2 = await httpReq(8122, `/api/screenplay/${scriptId}`, {
      method: 'PUT', token: tokA,
      body: { expectedRevision: rev1, screenplay: { title: 'Concurrency Script', scenes: [{ id: 's1', number: 1, blocks: [{ type: 'action', content: 'Client A edit rev 2.' }] }] } }
    });
    assert.equal(save2.status, 200);
    assert.equal(JSON.parse(save2.body).screenplay.revision, rev1 + 1);

    const staleSave = await httpReq(8122, `/api/screenplay/${scriptId}`, {
      method: 'PUT', token: tokA,
      body: { expectedRevision: rev1, screenplay: { title: 'Concurrency Script', scenes: [{ id: 's1', number: 1, blocks: [{ type: 'action', content: 'Stale Client B edit.' }] }] } }
    });
    assert.equal(staleSave.status, 409);
    const conflictJson = JSON.parse(staleSave.body);
    assert.equal(conflictJson.conflictReason, 'STALE_REVISION');
    assert.equal(conflictJson.serverRevision, rev1 + 1);

    // Verify server still holds Client A rev 2
    const getSp = await httpReq(8122, `/api/screenplay/${scriptId}`, { token: tokA });
    assert.equal(JSON.parse(getSp.body).screenplay.scenes[0].blocks[0].content, 'Client A edit rev 2.');

    // Cross-user isolation: User B cannot read or probe User A's screenplay (403)
    const crossRead = await httpReq(8122, `/api/screenplay/${scriptId}`, { token: tokB });
    assert.equal(crossRead.status, 403);
    const crossWrite = await httpReq(8122, `/api/screenplay/${scriptId}`, { method: 'PUT', token: tokB, body: { expectedRevision: 1, screenplay: {} } });
    assert.equal(crossWrite.status, 403);

    // Safe Isolated Backup & Restore Drill (JSONB script shard snapshot)
    planningService.createPlanningBeat(scriptId, 'user_a', { title: 'Backup Beat' });
    const backupPayload = JSON.parse(JSON.stringify({
      script: db.scripts.find(s => s.id === scriptId),
      screenplay: db.screenplays[scriptId],
      planningBeats: db.planningBeats[scriptId]
    }));
    resetInMemoryDb();
    assert.equal(db.scripts.length, 0);
    hydrateScriptPayload(backupPayload);
    assert.equal(db.scripts.length, 1);
    assert.equal(db.screenplays[scriptId].revision, rev1 + 1);
    assert.equal(db.planningBeats[scriptId][0].title, 'Backup Beat');

    // Trigger live HTTP 429 on /api/auth/login
    resetRateLimiter();
    let got429 = false;
    for (let i = 0; i < RATE_LIMIT_POLICIES.auth_strict.max + 2; i++) {
      const r = await httpReq(8122, '/api/auth/login', { method: 'POST', body: { email: 'nobody@test.local', password: 'wrong' } });
      if (r.status === 429) {
        got429 = true;
        assert.ok(r.headers['retry-after']);
        assert.equal(JSON.parse(r.body).code, 'RATE_LIMIT_EXCEEDED');
        break;
      }
    }
    assert.equal(got429, true, 'Expected HTTP 429 on excessive /api/auth/login attempts');
  } finally {
    resetRateLimiter();
    server.close();
  }
});

// 4. Legal pages exist in router & legal.js
check('Privacy Policy and Terms of Service routes and honest placeholders exist', () => {
  const legalSrc = fs.readFileSync(path.resolve('frontend/src/screens/legal.js'), 'utf8');
  const routerSrc = fs.readFileSync(path.resolve('frontend/src/router.js'), 'utf8');
  assert.ok(legalSrc.includes('[OWNER TO PROVIDE: Legal Entity / Operator Name]'));
  assert.ok(legalSrc.includes('Privacy Policy (Draft)') && legalSrc.includes('Terms of Service (Draft)'));
  assert.ok(routerSrc.includes("'/privacy'") && routerSrc.includes("'/terms'"));
});

console.log(`\nPHASE6_3_SECURITY_RELIABILITY_SUMMARY: passed=${passed}, failed=${failed}`);
process.exit(failed > 0 ? 1 : 0);
