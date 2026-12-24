/**
 * SCRIPTORA — Frontend RAG & Capability API Client.
 * Self-contained ES module connecting cleanly to the backend RAG endpoints
 * without altering existing deterministic Intelligence dashboard workflows.
 */
const API_BASE_URL = (
  import.meta.env?.VITE_API_URL ||
  import.meta.env?.VITE_API_BASE_URL ||
  (typeof window !== 'undefined' && window.location?.hostname?.endsWith('github.io')
    ? 'https://scriptora-vbxx.onrender.com/api'
    : 'http://localhost:8000/api')
).replace(/\/+$/, '');

function resolveStoredAuthToken() {
  try {
    return (
      localStorage.getItem('scriptora_auth_token') ||
      localStorage.getItem('scriptora_token') ||
      localStorage.getItem('token') ||
      null
    );
  } catch {
    return null;
  }
}

async function ragFetch(path, { method = 'GET', body = null, token = null } = {}) {
  const authToken = token || resolveStoredAuthToken();
  const headers = { 'Content-Type': 'application/json' };
  if (authToken) headers.Authorization = `Bearer ${authToken}`;
  const resp = await fetch(`${API_BASE_URL}${path}`, {
    method,
    headers,
    ...(body !== null ? { body: JSON.stringify(body) } : {}),
  });
  const data = await resp.json().catch(() => ({}));
  if (!resp.ok) {
    const err = new Error(data?.error || `HTTP ${resp.status}`);
    err.status = resp.status;
    err.data = data;
    throw err;
  }
  return data;
}

export function getIntelligenceCapabilities(scriptId, token) {
  return ragFetch(`/intelligence/${encodeURIComponent(scriptId)}/capabilities`, { token });
}

export function getRagConsent(scriptId, token) {
  return ragFetch(`/intelligence/${encodeURIComponent(scriptId)}/rag/consent`, { token });
}

export function setRagConsent(scriptId, granted, token) {
  return ragFetch(`/intelligence/${encodeURIComponent(scriptId)}/rag/consent`, {
    method: 'POST',
    body: { granted: Boolean(granted) },
    token,
  });
}

export function revokeRagConsent(scriptId, token) {
  return ragFetch(`/intelligence/${encodeURIComponent(scriptId)}/rag/consent`, {
    method: 'DELETE',
    token,
  });
}

export function indexScreenplayRag(scriptId, token) {
  return ragFetch(`/intelligence/${encodeURIComponent(scriptId)}/rag/index`, {
    method: 'POST',
    body: {},
    token,
  });
}

export function deleteScreenplayRagIndex(scriptId, token) {
  return ragFetch(`/intelligence/${encodeURIComponent(scriptId)}/rag/index`, {
    method: 'DELETE',
    token,
  });
}

export function getAccountAiConsent(token = null) {
  return ragFetch('/ai/consent', { token });
}

export function setAccountAiConsent(granted, token = null) {
  return ragFetch('/ai/consent', {
    method: 'POST',
    body: { granted: Boolean(granted) },
    token,
  });
}

export function revokeAccountAiConsent(token = null) {
  return ragFetch('/ai/consent', {
    method: 'DELETE',
    token,
  });
}

function showUnifiedAiConsentModal({ scriptTitle = 'your cloud screenplays', isE2ee = false } = {}) {
  return new Promise((resolve) => {
    const existing = document.getElementById('unified-ai-consent-modal');
    if (existing) existing.remove();
    const wrap = document.createElement('div');
    wrap.id = 'unified-ai-consent-modal';
    wrap.className = 'scriptora-modal-overlay fixed inset-0 z-[120] bg-slate-900/50 backdrop-blur-xs flex';
    const desc = isE2ee
      ? `This screenplay (<strong>${scriptTitle}</strong>) uses end-to-end encryption. Allowing external AI processing sends relevant decrypted passages to <strong>Groq</strong> (LLM reasoning) and <strong>Google Gemini</strong> (semantic embeddings) for this screenplay only.`
      : `To power AI Chat, RAG retrieval, screenplay insights, Logline, and Synopsis across your non-E2EE cloud screenplays, SCRIPTORA sends relevant screenplay text and prompts to <strong>Groq</strong> (LLM reasoning) and <strong>Google Gemini</strong> (semantic embeddings).`;
    wrap.innerHTML = `
      <div class="scriptora-modal-card w-full max-w-sm bg-white rounded-2xl p-5 flex flex-col gap-3 shadow-xl border border-slate-200">
        <div class="flex items-center gap-2 text-slate-900">
          <span class="material-symbols-outlined text-blue-600 text-[20px]">verified_user</span>
          <h3 class="font-heading font-bold text-sm">${isE2ee ? 'E2EE Screenplay AI Authorization' : 'AI Data Processing Authorization'}</h3>
        </div>
        <p class="text-xs text-slate-600 leading-relaxed">${desc}</p>
        <p class="text-[11px] text-slate-500 leading-relaxed">
          ${isE2ee ? 'Plaintext E2EE chunks are never persisted to cloud storage.' : 'You only need to accept once per account. '}You can review or revoke authorization anytime in <strong>Profile → Privacy &amp; Data</strong>.
        </p>
        <div class="flex items-center justify-end gap-2 pt-1">
          <button id="btn-unified-consent-cancel" type="button" class="px-3 py-1.5 rounded-lg border border-slate-200 text-xs font-medium text-slate-700 hover:bg-slate-50 cursor-pointer">Cancel</button>
          <button id="btn-unified-consent-accept" type="button" class="px-3.5 py-1.5 rounded-lg bg-blue-600 text-xs font-semibold text-white hover:bg-blue-700 cursor-pointer">Accept</button>
        </div>
      </div>`;
    document.body.appendChild(wrap);
    const done = (v) => { wrap.remove(); resolve(v); };
    wrap.querySelector('#btn-unified-consent-cancel').onclick = () => done(false);
    wrap.querySelector('#btn-unified-consent-accept').onclick = () => done(true);
    wrap.addEventListener('click', (e) => { if (e.target === wrap) done(false); });
  });
}

/**
 * Single unified authorization helper shared by Main AI Chat, Dashboard Q&A,
 * Individual Analysis Q&A, Emotion, Theme, Cinema, Logline, and Synopsis.
 * - Non-E2EE: checks persistent account-level consent once; persists Accept durably.
 * - E2EE: strictly uses per-screenplay consent (never account-level).
 */
export async function ensureUnifiedAiConsent({ scriptId = null, scriptTitle = null, isE2ee = false, token = null } = {}) {
  try {
    if (isE2ee && scriptId) {
      const cur = await getRagConsent(scriptId, token);
      if (cur?.granted) return { granted: true, source: cur.source || 'per_screenplay_e2ee' };
      const ok = await showUnifiedAiConsentModal({ scriptTitle: scriptTitle || 'this screenplay', isE2ee: true });
      if (!ok) return { granted: false, cancelled: true };
      const saved = await setRagConsent(scriptId, true, token);
      return { granted: Boolean(saved?.granted), source: 'per_screenplay_e2ee' };
    }

    const acct = await getAccountAiConsent(token);
    if (acct?.granted) return { granted: true, source: 'account' };

    const ok = await showUnifiedAiConsentModal({ scriptTitle: scriptTitle || 'your cloud screenplays', isE2ee: false });
    if (!ok) return { granted: false, cancelled: true };
    const saved = await setAccountAiConsent(true, token);
    return { granted: Boolean(saved?.granted), source: 'account', persisted: Boolean(saved?.persisted) };
  } catch (err) {
    return { granted: false, error: err?.message || 'consent_check_failed' };
  }
}

export function queryScreenplayRagApi(scriptId, { query, mode = 'hybrid', category = 'general', topK = 5 } = {}, token) {
  return ragFetch(`/intelligence/${encodeURIComponent(scriptId)}/rag/query`, {
    method: 'POST',
    body: { query, mode, category, topK },
    token,
  });
}
