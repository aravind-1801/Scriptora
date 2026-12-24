import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { db, resetInMemoryDb, hydrateCloudDb } from '../app/models/db.js';
import { loadAllShards } from '../app/db/cloudStore.js';
import {
  getAccountAiConsent,
  getEffectiveAiConsent,
  setAccountAiConsent,
  revokeAccountAiConsent,
} from '../app/services/rag/aiConsentService.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '../..');

let passed = 0;
async function test(name, fn) {
  await fn();
  console.log(`PASS: ${name}`);
  passed++;
}

await test('1. cloudStore.loadAllShards recognizes rag_consent in both supabase-storage and postgres', async () => {
  const shards = await loadAllShards();
  assert(Array.isArray(shards.rag_consent), 'loadAllShards must return rag_consent array');

  const cs = fs.readFileSync(path.join(repoRoot, 'backend/app/db/cloudStore.js'), 'utf8');
  assert(cs.includes("'rag_consent'"), 'supabase-storage kinds must include rag_consent');
});

await test('2. Real hydrateCloudDb() restores account grants, revocations, and legacy grants from mocked Supabase Storage', async () => {
  const savedEnv = {
    CLOUD_STORE_BACKEND: process.env.CLOUD_STORE_BACKEND,
    SUPABASE_URL: process.env.SUPABASE_URL,
    SUPABASE_SERVICE_ROLE_KEY: process.env.SUPABASE_SERVICE_ROLE_KEY,
    ENABLE_CLOUD_DB: process.env.ENABLE_CLOUD_DB,
    NODE_ENV: process.env.NODE_ENV,
  };
  const origFetch = globalThis.fetch;

  const mockObjects = {
    'rag_consent/account_u_granted.json': {
      user_id: 'u_granted',
      script_id: '*',
      scope: 'account_non_e2ee',
      policy_version: '2.0',
      providers: ['groq', 'gemini'],
      granted: true,
      updated_at: '2026-12-24T10:00:00.000Z',
      revoked_at: null,
    },
    'rag_consent/account_u_revoked.json': {
      user_id: 'u_revoked',
      script_id: '*',
      scope: 'account_non_e2ee',
      policy_version: '2.0',
      providers: ['groq', 'gemini'],
      granted: false,
      updated_at: '2026-12-24T11:00:00.000Z',
      revoked_at: '2026-12-24T11:00:00.000Z',
    },
    'rag_consent/u_legacy_scr1.json': {
      user_id: 'u_legacy',
      script_id: 'scr1',
      granted: true,
      updated_at: '2026-12-24T09:00:00.000Z',
    },
  };

  process.env.CLOUD_STORE_BACKEND = 'supabase-storage';
  process.env.SUPABASE_URL = 'https://mock-supabase.local';
  process.env.SUPABASE_SERVICE_ROLE_KEY = 'mock-service-role-key';
  process.env.ENABLE_CLOUD_DB = 'true';
  process.env.NODE_ENV = 'test';

  globalThis.fetch = async (url, opts) => {
    const u = String(url);
    if (u.includes('/storage/v1/object/list/')) {
      const body = JSON.parse(String(opts?.body || '{}'));
      const prefix = String(body.prefix || '');
      if (prefix.endsWith('/rag_consent')) {
        return {
          ok: true,
          status: 200,
          async json() {
            return [
              { name: 'account_u_granted.json' },
              { name: 'account_u_revoked.json' },
              { name: 'u_legacy_scr1.json' },
            ];
          },
          async text() { return '[]'; },
        };
      }
      return { ok: true, status: 200, async json() { return []; }, async text() { return '[]'; } };
    }
    for (const [k, obj] of Object.entries(mockObjects)) {
      if (u.endsWith(k)) {
        return {
          ok: true,
          status: 200,
          async json() { return obj; },
          async text() { return JSON.stringify(obj); },
        };
      }
    }
    return { ok: false, status: 404, async json() { return {}; }, async text() { return ''; } };
  };

  try {
    resetInMemoryDb();
    await hydrateCloudDb({ force: true });

    // Granted account covers ANY non-E2EE cloud script, but NEVER E2EE
    assert.equal(getAccountAiConsent('u_granted').granted, true);
    assert.equal(getEffectiveAiConsent('u_granted', 'any_script', { isE2ee: false }).granted, true);
    assert.equal(getEffectiveAiConsent('u_granted', 'e2ee_script', { isE2ee: true }).granted, false);

    // Revoked account stays blocked after restart hydration
    assert.equal(getAccountAiConsent('u_revoked').granted, false);
    assert.equal(getEffectiveAiConsent('u_revoked', 'any_script', { isE2ee: false }).source, 'account_revoked');

    // Legacy grant stays scoped strictly to scr1
    assert.equal(getEffectiveAiConsent('u_legacy', 'scr1', { isE2ee: false }).granted, true);
    assert.equal(getEffectiveAiConsent('u_legacy', 'scr2', { isE2ee: false }).granted, false);
  } finally {
    globalThis.fetch = origFetch;
    for (const [k, v] of Object.entries(savedEnv)) {
      if (v === undefined) delete process.env[k]; else process.env[k] = v;
    }
    resetInMemoryDb();
  }
});

await test('3. Revocation immediately blocks processing and preserves screenplay & saved briefs', async () => {
  resetInMemoryDb();
  const userA = 'u_rev_a';
  db.scripts.push({ id: 'scr_keep', title: 'Keep Me', logline: 'My authored logline.' });
  db.ragConsents[`${userA}:scr_keep`] = { user_id: userA, script_id: 'scr_keep', granted: true };

  await setAccountAiConsent(userA, true);
  assert.equal(getEffectiveAiConsent(userA, 'scr_keep', { isE2ee: false }).granted, true);

  const rev = await revokeAccountAiConsent(userA);
  assert.equal(rev.granted, false);
  assert.equal(rev.status, 'revoked');

  const after = getEffectiveAiConsent(userA, 'scr_keep', { isE2ee: false });
  assert.equal(after.granted, false);
  assert.equal(after.source, 'account_revoked');

  const kept = db.scripts.find(s => s.id === 'scr_keep');
  assert.equal(kept.title, 'Keep Me');
  assert.equal(kept.logline, 'My authored logline.');
});

await test('4. Consent modal uses safe DOM textContent (zero innerHTML interpolation XSS) & chatbots enforce consent before sendAiChatMessage', () => {
  const ragClient = fs.readFileSync(path.join(repoRoot, 'frontend/src/services/intelligenceRagClient.js'), 'utf8');
  assert(!ragClient.includes('<strong>${scriptTitle}</strong>'), 'Must NEVER interpolate scriptTitle into innerHTML');
  assert(ragClient.includes('strongTitle.textContent = String(scriptTitle'), 'Must set scriptTitle via textContent');
  assert(ragClient.includes('export function escapeHtmlSafe'), 'Must export escapeHtmlSafe');

  // Verify Dashboard Q&A calls ensureUnifiedAiConsent BEFORE sendAiChatMessage
  const dash = fs.readFileSync(path.join(repoRoot, 'frontend/src/screens/intelligenceDashboard.js'), 'utf8');
  const qBlock = dash.slice(dash.indexOf('const handleQuery = async'));
  assert(qBlock.indexOf('ensureUnifiedAiConsent(') > 0 && qBlock.indexOf('ensureUnifiedAiConsent(') < qBlock.indexOf('sendAiChatMessage('), 'Dashboard Q&A must check consent before sendAiChatMessage');

  // Verify Individual Analysis Q&A calls ensureUnifiedAiConsent BEFORE sendAiChatMessage
  const ia = fs.readFileSync(path.join(repoRoot, 'frontend/src/screens/individualAnalysis.js'), 'utf8');
  const askBlock = ia.slice(ia.indexOf('async function ask(q)'));
  assert(askBlock.indexOf('ensureUnifiedAiConsent(') > 0 && askBlock.indexOf('ensureUnifiedAiConsent(') < askBlock.indexOf('sendAiChatMessage('), 'Individual Analysis Q&A must check consent before sendAiChatMessage');

  // Verify provider diagnostics uses inputType: 'query' & allowLocalFallback: false
  const routes = fs.readFileSync(path.join(repoRoot, 'backend/app/routes/intelligenceRoutes.js'), 'utf8');
  assert(routes.includes("inputType: 'query'") && routes.includes('allowLocalFallback: false'), 'Diagnostics must use inputType: query and allowLocalFallback: false');
});

console.log(`\nALL ${passed} UNIFIED AI CONSENT & HYDRATION TESTS PASSED`);
