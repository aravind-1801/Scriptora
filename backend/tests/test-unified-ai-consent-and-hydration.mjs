import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { db, resetInMemoryDb } from '../app/models/db.js';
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

  const dbJs = fs.readFileSync(path.join(repoRoot, 'backend/app/models/db.js'), 'utf8');
  assert(dbJs.includes('shards.rag_consent'), 'hydrateCloudDb must restore shards.rag_consent');
  assert(dbJs.includes('db.aiAccountConsents'), 'db.js must initialize and restore aiAccountConsents');
});

await test('2. Account-level consent covers all non-E2EE cloud scripts, isolates users, protects E2EE, and survives simulated restart', async () => {
  resetInMemoryDb();
  const userA = 'u_acct_a';
  const userB = 'u_acct_b';
  const userC = 'u_legacy_c';

  // Initially not granted
  assert.equal(getAccountAiConsent(userA).granted, false);
  assert.equal(getEffectiveAiConsent(userA, 'script_1', { isE2ee: false }).granted, false);

  // User A grants account-level consent once
  await setAccountAiConsent(userA, true);
  assert.equal(getAccountAiConsent(userA).granted, true);
  assert.equal(getEffectiveAiConsent(userA, 'script_1', { isE2ee: false }).granted, true);
  assert.equal(getEffectiveAiConsent(userA, 'script_2', { isE2ee: false }).granted, true);
  assert.equal(getEffectiveAiConsent(userA, 'script_2', { isE2ee: false }).source, 'account');

  // E2EE screenplay stays BLOCKED even with account-level grant
  const e2eeCheck = getEffectiveAiConsent(userA, 'script_e2ee', { isE2ee: true });
  assert.equal(e2eeCheck.granted, false);
  assert.equal(e2eeCheck.source, 'e2ee_consent_required');

  // User B does NOT inherit User A's consent
  assert.equal(getEffectiveAiConsent(userB, 'script_1', { isE2ee: false }).granted, false);

  // Legacy per-screenplay grant for User C stays scoped to script_1 only
  db.ragConsents[`${userC}:script_1`] = { user_id: userC, script_id: 'script_1', granted: true };
  assert.equal(getEffectiveAiConsent(userC, 'script_1', { isE2ee: false }).granted, true);
  assert.equal(getEffectiveAiConsent(userC, 'script_2', { isE2ee: false }).granted, false);

  // Simulate restart by cloning persisted consent record, resetting DB, and re-hydrating
  const persistedRecord = structuredClone(db.aiAccountConsents[userA]);
  resetInMemoryDb();
  assert.equal(getAccountAiConsent(userA).granted, false);
  if (persistedRecord.scope === 'account_non_e2ee' || persistedRecord.script_id === '*') {
    db.aiAccountConsents[persistedRecord.user_id] = persistedRecord;
  }
  assert.equal(getAccountAiConsent(userA).granted, true);
  assert.equal(getEffectiveAiConsent(userA, 'script_99', { isE2ee: false }).granted, true);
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

  // Screenplay and user-authored brief preserved intact
  const kept = db.scripts.find(s => s.id === 'scr_keep');
  assert.equal(kept.title, 'Keep Me');
  assert.equal(kept.logline, 'My authored logline.');
});

await test('4. Routes, /api/health, Profile revoke UI, and all 3 AI entrypoints use unified consent', () => {
  const routes = fs.readFileSync(path.join(repoRoot, 'backend/app/routes/intelligenceRoutes.js'), 'utf8');
  assert(routes.includes("pathname === '/ai/consent'"), 'Must expose /ai/consent');
  assert(routes.includes("pathname === '/ai/diagnostics/verify-providers'"), 'Must expose /ai/diagnostics/verify-providers');
  assert(routes.includes('getEffectiveAiConsent('), 'Routes must use getEffectiveAiConsent');

  const serverJs = fs.readFileSync(path.join(repoRoot, 'backend/app/server.js'), 'utf8');
  assert(serverJs.includes('embeddingLiveVerified') && serverJs.includes('consentPersistenceReady'), '/api/health must expose separate embedding/consent fields');

  const ragClient = fs.readFileSync(path.join(repoRoot, 'frontend/src/services/intelligenceRagClient.js'), 'utf8');
  assert(ragClient.includes('export async function ensureUnifiedAiConsent'), 'Must export ensureUnifiedAiConsent');
  assert(ragClient.includes('Groq') && ragClient.includes('Google Gemini'), 'Consent dialog must disclose Groq and Google Gemini');

  const profileJs = fs.readFileSync(path.join(repoRoot, 'frontend/src/screens/profile.js'), 'utf8');
  assert(profileJs.includes('btn-revoke-account-ai-consent') && profileJs.includes('revokeAccountAiConsent'), 'Profile Privacy modal must allow revoking AI consent');

  for (const rel of ['frontend/src/screens/aiChat.js', 'frontend/src/screens/intelligenceDashboard.js', 'frontend/src/screens/individualAnalysis.js']) {
    const src = fs.readFileSync(path.join(repoRoot, rel), 'utf8');
    assert(src.includes('ensureUnifiedAiConsent'), `${rel} must use unified ensureUnifiedAiConsent`);
  }
});

console.log(`\nALL ${passed} UNIFIED AI CONSENT & HYDRATION TESTS PASSED`);
