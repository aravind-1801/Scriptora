/**
 * SCRIPTORA — Main AI Chatbot Orchestrator API Client.
 */
const API_BASE_URL = (
  import.meta.env?.VITE_API_URL ||
  import.meta.env?.VITE_API_BASE_URL ||
  (typeof window !== 'undefined' && window.location?.hostname?.endsWith('github.io')
    ? 'https://scriptora-vbxx.onrender.com/api'
    : 'http://localhost:8000/api')
).replace(/\/+$/, '');

export function getCanonicalAuthToken() {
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

async function aiFetch(path, { method = 'GET', body = null, token = null, timeoutMs = 30000 } = {}) {
  const authToken = token || getCanonicalAuthToken();
  const headers = { 'Content-Type': 'application/json' };
  if (authToken) headers.Authorization = `Bearer ${authToken}`;
  const resp = await fetch(`${API_BASE_URL}${path}`, {
    method,
    headers,
    ...(body !== null ? { body: JSON.stringify(body) } : {}),
    ...(typeof AbortSignal !== 'undefined' && AbortSignal.timeout ? { signal: AbortSignal.timeout(timeoutMs) } : {}),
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

export function getAiCapabilities(token = null) {
  return aiFetch('/ai/capabilities', { token });
}

export function listAiConversations(token = null) {
  return aiFetch('/ai/conversations', { token });
}

export function deleteAiConversation(conversationId, token = null) {
  return aiFetch(`/ai/conversations/${encodeURIComponent(conversationId)}`, { method: 'DELETE', token });
}

export function sendAiChatMessage({ message, scriptId = null, conversationId = null, category = null } = {}, token = null) {
  return aiFetch('/ai/chat', {
    method: 'POST',
    body: { message, scriptId, conversationId, ...(category ? { category } : {}) },
    token,
  });
}
