/**
 * SCRIPTORA — Frontend RAG & Capability API Client.
 * Self-contained ES module connecting cleanly to the backend RAG endpoints
 * without altering existing deterministic Intelligence dashboard workflows.
 */
const API_BASE_URL = (import.meta.env?.VITE_API_URL || 'http://localhost:8000/api').replace(/\/+$/, '');

async function ragFetch(path, { method = 'GET', body = null, token = null } = {}) {
  const headers = { 'Content-Type': 'application/json' };
  if (token) headers.Authorization = `Bearer ${token}`;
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

export function queryScreenplayRagApi(scriptId, { query, mode = 'hybrid', category = 'general', topK = 5 } = {}, token) {
  return ragFetch(`/intelligence/${encodeURIComponent(scriptId)}/rag/query`, {
    method: 'POST',
    body: { query, mode, category, topK },
    token,
  });
}
