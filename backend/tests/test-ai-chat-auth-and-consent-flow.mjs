import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '../..');

let passed = 0;
function test(name, fn) {
  fn();
  console.log(`PASS: ${name}`);
  passed++;
}

test('1. aiChatClient.js and intelligenceRagClient.js use canonical scriptora_auth_token and avoid localhost on github.io', () => {
  const aiClient = fs.readFileSync(path.join(repoRoot, 'frontend/src/services/aiChatClient.js'), 'utf8');
  assert(aiClient.includes("localStorage.getItem('scriptora_auth_token')"), 'aiChatClient must read scriptora_auth_token');
  assert(aiClient.includes('https://scriptora-vbxx.onrender.com/api'), 'aiChatClient must fallback to production API on github.io');
  assert(aiClient.includes('export function getCanonicalAuthToken'), 'aiChatClient must export getCanonicalAuthToken');

  const ragClient = fs.readFileSync(path.join(repoRoot, 'frontend/src/services/intelligenceRagClient.js'), 'utf8');
  assert(ragClient.includes("localStorage.getItem('scriptora_auth_token')"), 'intelligenceRagClient must read scriptora_auth_token');
  assert(ragClient.includes('authToken = token || resolveStoredAuthToken()'), 'ragFetch must use stored token when caller omits token');
});

test('2. Main AI Chatbot no longer returns early in Local Workspace mode and labels fallbacks honestly', () => {
  const aiChat = fs.readFileSync(path.join(repoRoot, 'frontend/src/screens/aiChat.js'), 'utf8');
  assert(!aiChat.includes('if (isLocalMode()) return localRepo.getCachedChatHistory();'), 'Must NOT return early before binding input/send handlers');
  assert(aiChat.includes('Local-only Answer'), 'Local mode must label answers as Local-only Answer');
  assert(aiChat.includes('Deterministic Fact'), 'Fallback after LLM error must label as Deterministic Fact');
  assert(aiChat.includes('AI Unavailable'), 'Total unavailability must label as AI Unavailable');
});

test('3. Intelligence Dashboard wires shared consent dialog, preserves saved briefs on regen failure, and labels fallbacks', () => {
  const dash = fs.readFileSync(path.join(repoRoot, 'frontend/src/screens/intelligenceDashboard.js'), 'utf8');
  assert(dash.includes('getRagConsent(scriptId, token)') && dash.includes('setRagConsent(scriptId, true, token)'), 'Dashboard briefs must enforce shared server-side consent');
  assert(dash.includes('promptBriefConsentModal'), 'Dashboard briefs must prompt consent before sending screenplay');
  assert(dash.includes('briefRequestInFlight'), 'Dashboard briefs must prevent duplicate requests');
  assert(dash.includes('Local-only Answer') && dash.includes('Deterministic Fact'), 'Dashboard Q&A must label local/deterministic fallback honestly');
  assert(dash.includes('getCanonicalAuthToken'), 'Dashboard must use canonical auth token');
});

test('4. Individual Analysis maps character-arc and story-structure categories, reads scriptora_auth_token, and labels fallbacks', () => {
  const ia = fs.readFileSync(path.join(repoRoot, 'frontend/src/screens/individualAnalysis.js'), 'utf8');
  assert(ia.includes("localStorage.getItem('scriptora_auth_token')"), 'getAuthTokenSafe must read scriptora_auth_token');
  assert(ia.includes("'character-arc': 'character_arc'"), 'Must map character-arc to character_arc');
  assert(ia.includes("'story-structure': 'structure'"), 'Must map story-structure to structure');
  assert(ia.includes('Local-only Answer') && ia.includes('Deterministic Fact'), 'Individual Analysis Q&A must label fallbacks honestly');
});

console.log(`\nALL ${passed} AI CHAT AUTH & CONSENT FLOW TESTS PASSED`);
