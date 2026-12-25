/**
 * SCRIPTORA — Provider-Independent LLM Adapter (Fail-Closed).
 *
 * Supports OpenAI-compatible Chat Completions endpoints (NVIDIA NIM, OpenAI,
 * or custom `SCRIPTORA_LLM_BASE_URL`) using native Node >=20 `fetch()`.
 * Never exposes API credentials to the frontend. Never sends screenplay text
 * without explicit user AI consent.
 */
import { scheduleExternalProviderCall } from './externalProviderScheduler.js';

const PROVIDER_DEFAULTS = Object.freeze({
  groq: {
    baseUrl: 'https://api.groq.com/openai/v1',
    model: 'openai/gpt-oss-120b',
  },
  nvidia: {
    baseUrl: 'https://integrate.api.nvidia.com/v1',
    model: 'google/gemma-3-12b-it',
  },
  openai: {
    baseUrl: 'https://api.openai.com/v1',
    model: 'gpt-4o-mini',
  },
});

let lastLiveVerifiedAt = null;
let lastLiveError = null;

export function __resetLlmStatusForTests() {
  lastLiveVerifiedAt = null;
  lastLiveError = null;
}

function resolveLlmConfig() {
  const explicitProvider = (process.env.SCRIPTORA_LLM_PROVIDER || '').trim().toLowerCase();
  const explicitKey = (process.env.SCRIPTORA_LLM_API_KEY || '').trim();
  const groqKey = (process.env.GROQ_API_KEY || '').trim();
  const nvidiaKey = (process.env.NVIDIA_API_KEY || '').trim();

  if (explicitProvider === 'none') {
    return { configured: false, provider: 'none', model: null, baseUrl: null, apiKey: null };
  }

  let provider = explicitProvider;
  let apiKey = explicitKey;

  if (!provider) {
    if (groqKey) provider = 'groq';
    else if (explicitKey) provider = 'openai';
    else if (nvidiaKey) provider = 'nvidia';
    else provider = 'none';
  }
  if (!apiKey && provider === 'groq' && groqKey) {
    apiKey = groqKey;
  }
  if (!apiKey && provider === 'nvidia' && nvidiaKey) {
    apiKey = nvidiaKey;
  }

  if (provider === 'none' || !apiKey) {
    return { configured: false, provider: 'none', model: null, baseUrl: null, apiKey: null };
  }

  const defaults = PROVIDER_DEFAULTS[provider] || {};
  const baseUrl = (process.env.SCRIPTORA_LLM_BASE_URL || defaults.baseUrl || '').replace(/\/+$/, '');
  const model = (process.env.SCRIPTORA_LLM_MODEL || defaults.model || '').trim() || null;

  if (!baseUrl || !model) {
    return { configured: false, provider, model, baseUrl: baseUrl || null, apiKey: null };
  }

  return { configured: true, provider, model, baseUrl, apiKey };
}

export function getLlmStatus() {
  const cfg = resolveLlmConfig();
  return {
    provider: cfg.configured ? cfg.provider : 'none',
    model: cfg.configured ? cfg.model : null,
    available: cfg.configured,
    configured: cfg.configured,
    live_verified: Boolean(cfg.configured && lastLiveVerifiedAt),
    last_live_verified_at: lastLiveVerifiedAt,
    last_live_error: lastLiveError,
    mode: cfg.configured ? 'external_grounded_llm' : 'deterministic_fallback',
    base_url_configured: Boolean(cfg.baseUrl),
  };
}

function parseJsonPayload(rawText) {
  if (typeof rawText !== 'string' || !rawText.trim()) return null;
  const trimmed = rawText.trim();
  // Strip optional ```json ... ``` markdown fence
  const unfenced = trimmed.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '').trim();
  try {
    return JSON.parse(unfenced);
  } catch {
    const start = unfenced.indexOf('{');
    const end = unfenced.lastIndexOf('}');
    if (start !== -1 && end > start) {
      try {
        return JSON.parse(unfenced.slice(start, end + 1));
      } catch {
        return null;
      }
    }
    return null;
  }
}

export function formatSafeLlmErrorMessage(reason = '') {
  switch (String(reason || '')) {
    case 'no_llm_provider_configured':
      return 'AI provider is not configured on the server yet.';
    case 'provider_auth_error_401':
      return 'AI provider authentication failed (401). Please verify the configured provider and API key.';
    case 'provider_auth_error_403':
      return 'AI provider access was denied (403). Please verify provider permissions.';
    case 'provider_rate_limited':
      return 'AI provider is temporarily rate-limited (429). Please retry in a moment.';
    case 'provider_timeout':
      return 'AI provider request timed out. Please retry.';
    case 'provider_network_error':
      return 'Could not reach the AI provider due to a network error. Please retry.';
    case 'malformed_provider_response':
      return 'AI provider returned an unexpected response format. Please retry.';
    case 'explicit_ai_consent_required':
      return 'Explicit AI consent is required before sending screenplay content to an external AI provider.';
    default:
      if (/^provider_http_\d+/.test(String(reason || ''))) {
        return `AI provider returned an error (${reason.replace('provider_http_', 'HTTP ')}). Please retry.`;
      }
      return 'AI generation is currently unavailable. Please check the AI provider configuration.';
  }
}

export async function generateGroundedCompletion({
  systemPrompt = '',
  userPrompt = '',
  consentGranted = false,
  timeoutMs = Number(process.env.SCRIPTORA_LLM_TIMEOUT_MS || 20000),
  maxRetries = 2,
  fetchImpl = globalThis.fetch,
} = {}) {
  const cfg = resolveLlmConfig();
  if (!cfg.configured) {
    return {
      available: false,
      source_label: 'UNAVAILABLE',
      reason: 'no_llm_provider_configured',
      provider: 'none',
      model: null,
    };
  }
  if (!consentGranted) {
    return {
      available: false,
      source_label: 'UNAVAILABLE',
      reason: 'explicit_ai_consent_required',
      provider: cfg.provider,
      model: cfg.model,
    };
  }
  if (!userPrompt || typeof userPrompt !== 'string') {
    return {
      available: false,
      source_label: 'UNAVAILABLE',
      reason: 'empty_prompt',
      provider: cfg.provider,
      model: cfg.model,
    };
  }
  if (typeof fetchImpl !== 'function') {
    return {
      available: false,
      source_label: 'UNAVAILABLE',
      reason: 'fetch_unavailable',
      provider: cfg.provider,
      model: cfg.model,
    };
  }

  const endpoint = `${cfg.baseUrl}/chat/completions`;
  const payload = {
    model: cfg.model,
    temperature: 0.1,
    max_tokens: 2000,
    messages: [
      ...(systemPrompt ? [{ role: 'system', content: systemPrompt }] : []),
      { role: 'user', content: userPrompt },
    ],
  };
  if (cfg.provider === 'groq' && /gpt-oss/i.test(cfg.model)) {
    payload.reasoning_effort = 'low';
  }
  const body = JSON.stringify(payload);

  let lastReason = 'provider_request_failed';
  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    try {
      const resp = await scheduleExternalProviderCall(() => fetchImpl(endpoint, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${cfg.apiKey}`,
        },
        body,
        signal: AbortSignal.timeout(Math.max(1000, timeoutMs)),
      }));

      if (resp.status === 401 || resp.status === 403) {
        const errCode = `provider_auth_error_${resp.status}`;
        lastLiveError = errCode;
        return {
          available: false,
          source_label: 'UNAVAILABLE',
          reason: errCode,
          provider: cfg.provider,
          model: cfg.model,
        };
      }
      if (resp.status === 429 || resp.status >= 500) {
        lastReason = resp.status === 429 ? 'provider_rate_limited' : `provider_http_${resp.status}`;
        lastLiveError = lastReason;
        if (attempt < maxRetries) {
          await new Promise(r => setTimeout(r, 250 * (2 ** attempt)));
          continue;
        }
        return {
          available: false,
          source_label: 'UNAVAILABLE',
          reason: lastReason,
          provider: cfg.provider,
          model: cfg.model,
        };
      }
      if (!resp.ok) {
        const errCode = `provider_http_${resp.status}`;
        lastLiveError = errCode;
        return {
          available: false,
          source_label: 'UNAVAILABLE',
          reason: errCode,
          provider: cfg.provider,
          model: cfg.model,
        };
      }

      const data = await resp.json();
      const content = data?.choices?.[0]?.message?.content;
      const parsed = parseJsonPayload(content);
      if (!parsed || typeof parsed !== 'object') {
        lastLiveError = 'malformed_provider_response';
        return {
          available: false,
          source_label: 'UNAVAILABLE',
          reason: 'malformed_provider_response',
          provider: cfg.provider,
          model: cfg.model,
        };
      }

      lastLiveVerifiedAt = new Date().toISOString();
      lastLiveError = null;
      return {
        available: true,
        source_label: 'LLM_INTERPRETATION',
        provider: cfg.provider,
        model: cfg.model,
        parsed,
        usage: data?.usage || null,
      };
    } catch (err) {
      const isTimeout = err?.name === 'TimeoutError' || err?.name === 'AbortError';
      lastReason = isTimeout ? 'provider_timeout' : 'provider_network_error';
      lastLiveError = lastReason;
      if (attempt < maxRetries && !isTimeout) {
        await new Promise(r => setTimeout(r, 250 * (2 ** attempt)));
        continue;
      }
      return {
        available: false,
        source_label: 'UNAVAILABLE',
        reason: lastReason,
        provider: cfg.provider,
        model: cfg.model,
      };
    }
  }

  return {
    available: false,
    source_label: 'UNAVAILABLE',
    reason: lastReason,
    provider: cfg.provider,
    model: cfg.model,
  };
}
