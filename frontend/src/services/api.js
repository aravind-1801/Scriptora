// Centralized API and Service Layer for Scriptora
// Handles backend calls to Vercel Serverless Functions with transparent offline persistence fallback

import {
  encryptScreenplayContent,
  decryptScreenplayContent,
  importRawKeyFromBase64,
  getOrCreateUserDeviceKeyPair,
  unwrapScreenplayKey
} from './crypto.js';
import { threeWayMergeScreenplays } from '../utils/screenplayDiff.js';
import {
  isCloudConfigured,
  getCloudStorageStatus,
  uploadImageToCloud,
  syncStoryboardToFirestore,
  fetchStoryboardFromFirestore
} from './cloudStorage.js';
import {
  buildStoryboardGenerationPrompt,
  resolveEffectiveSettings,
  ASPECT_RATIO_SPECS,
  VISUAL_STYLE_DEFINITIONS
} from './promptBuilder.js';
import { getDataMode, isLocalMode, isCloudMode } from './dataMode.js';
import { getInstallationIdSync } from './localDatabase.js';
import {
  makeOperationId,
  computeSyncStatus,
  mergeCloudAndLocalBeats,
  replayPlanningQueue,
  resolvePlanningConflictOp
} from '../utils/planningSync.js';
import {
  signOutFirebase,
  signInWithGoogleFirebase,
  sendFirebasePhoneOtp,
  confirmFirebasePhoneOtp,
  clearPhoneRecaptcha
} from './firebase.js';
import {
  recordDiagnostic,
  createCorrelationId
} from './diagnostics.js';
import * as localRepo from './localRepository.js';
import { analyzeScreenplayDeterministic, computeScreenplayHashSync } from '../engine/screenplayAnalytics.js';
import { parseScreenplay, lintScreenplay as lintScreenplayRules, screenplayToFountainText } from '../engine/screenplayParser.js';
import { extractProductionBreakdownDeterministic } from '../engine/productionExtractor.js';
import { answerQueryDeterministic, buildDeterministicBrief } from '../engine/screenplayQa.js';

export {
  isCloudConfigured,
  getCloudStorageStatus,
  uploadImageToCloud,
  syncStoryboardToFirestore,
  fetchStoryboardFromFirestore,
  buildStoryboardGenerationPrompt,
  resolveEffectiveSettings,
  ASPECT_RATIO_SPECS,
  VISUAL_STYLE_DEFINITIONS,
  getDataMode,
  isLocalMode,
  isCloudMode
};

export function getApiBaseUrl() {
  if (typeof window !== 'undefined' && window.SCRIPTORA_API_BASE) {
    return String(window.SCRIPTORA_API_BASE).replace(/\/+$/, '');
  }
  if (typeof import.meta !== 'undefined' && import.meta.env) {
    if (import.meta.env.VITE_API_URL) return String(import.meta.env.VITE_API_URL).replace(/\/+$/, '');
    if (import.meta.env.VITE_API_BASE_URL) return String(import.meta.env.VITE_API_BASE_URL).replace(/\/+$/, '');
  }
  if (typeof localStorage !== 'undefined') {
    const customApi = localStorage.getItem('scriptora_api_url');
    if (customApi) return String(customApi).replace(/\/+$/, '');
  }
  return '/api';
}

const rawBase = (typeof import.meta !== 'undefined' && import.meta.env && import.meta.env.BASE_URL)
  ? import.meta.env.BASE_URL
  : '/';
const BASE_ASSET_URL = rawBase.endsWith('/') ? rawBase : `${rawBase}/`;

function shouldFallbackToOfflineCache(err) {
  if (!err) return true;
  if (err.isAborted) return false;
  if (err.isTimeout || err.isNetworkError || err.isTransientSessionError) return true;
  if (typeof err.status === 'number') {
    return err.status >= 500 || err.status === 429 || err.status === 408;
  }
  return !(err.message && /^HTTP error (400|401|403|404|409|422)/.test(err.message));
}

async function fetchExternalWithTimeout(url, options = {}, timeoutMs = 15000) {
  const controller = new AbortController();
  const composed = composeAbortSignals([options.signal, controller.signal]);
  const timer = setTimeout(() => controller.abort(new Error(`Timeout after ${timeoutMs}ms`)), timeoutMs);
  try {
    return await fetch(url, { ...options, signal: composed.signal });
  } finally {
    clearTimeout(timer);
    composed.cleanup();
  }
}

function getAuthToken() {
  if (typeof localStorage === 'undefined') return null;
  return localStorage.getItem('scriptora_auth_token') || localStorage.getItem('scriptora_token') || null;
}

function generateLocalAccountId() {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `local_user_${crypto.randomUUID()}`;
  }
  return `local_user_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
}

function decodeJwtPayloadClientSide(token) {
  if (!token || typeof token !== 'string') return null;
  const parts = token.split('.');
  if (parts.length !== 3) return null;
  try {
    const base64 = parts[1].replace(/-/g, '+').replace(/_/g, '/');
    const json = atob(base64);
    return JSON.parse(json);
  } catch (_) {
    return null;
  }
}

function getRefreshToken() {
  if (typeof localStorage === 'undefined') return null;
  return localStorage.getItem('scriptora_refresh_token') || null;
}

let sessionStateHandler = null;
export function setSessionStateHandler(handler) {
  sessionStateHandler = typeof handler === 'function' ? handler : null;
}

function notifySessionState(status, detail = {}) {
  if (typeof sessionStateHandler === 'function') {
    try {
      sessionStateHandler(status, detail);
    } catch (_) {}
  }
}

export function clearAuthTokensOnly() {
  if (typeof localStorage === 'undefined') return;
  localStorage.removeItem('scriptora_auth_token');
  localStorage.removeItem('scriptora_refresh_token');
  localStorage.removeItem('scriptora_token');
}

function composeAbortSignals(signals = []) {
  const activeSignals = signals.filter(Boolean);
  if (activeSignals.length === 0) return { signal: undefined, cleanup: () => {} };
  if (typeof AbortSignal !== 'undefined' && typeof AbortSignal.any === 'function') {
    return { signal: AbortSignal.any(activeSignals), cleanup: () => {} };
  }
  const controller = new AbortController();
  const cleanups = [];
  for (const sig of activeSignals) {
    if (sig.aborted) {
      controller.abort(sig.reason);
      return { signal: controller.signal, cleanup: () => {} };
    }
    const onAbort = () => controller.abort(sig.reason);
    sig.addEventListener('abort', onAbort, { once: true });
    cleanups.push(() => sig.removeEventListener('abort', onAbort));
  }
  return {
    signal: controller.signal,
    cleanup: () => cleanups.forEach(fn => fn())
  };
}

function resolveRequestTimeoutMs(cleanEndpoint, method = 'GET', customTimeoutMs = null) {
  if (typeof customTimeoutMs === 'number' && customTimeoutMs > 0) return customTimeoutMs;
  const upperMethod = String(method || 'GET').toUpperCase();
  if (cleanEndpoint.includes('/auth/refresh')) return 12000;
  if (cleanEndpoint.includes('/storyboard/upload') || cleanEndpoint.includes('/generate-shot') || cleanEndpoint.includes('/generate-sequence')) {
    return 45000;
  }
  if (upperMethod !== 'GET' && upperMethod !== 'HEAD') {
    return 25000;
  }
  return 15000;
}

function createTypedRequestError(message, extras = {}) {
  const err = new Error(message);
  Object.assign(err, extras);
  return err;
}

function getCachedUserSafely() {
  if (typeof localStorage === 'undefined') return null;
  try {
    const saved = localStorage.getItem('scriptora_user');
    if (!saved) return null;
    const parsed = JSON.parse(saved);
    return parsed && parsed.id ? parsed : null;
  } catch (_) {
    return null;
  }
}

function saveAuthenticatedSessionBundle(res, fallbackToken = null) {
  const user = res?.user || res;
  const accessToken = res?.token || user?.token || fallbackToken || null;
  const refreshToken = res?.refreshToken || user?.refreshToken || null;
  const previousUserId = getCachedUserSafely()?.id || null;
  if (previousUserId && user?.id && previousUserId !== user.id) {
    clearLocalUserData();
  } else {
    clearAuthTokensOnly();
  }
  if (accessToken && typeof localStorage !== 'undefined') {
    localStorage.setItem('scriptora_auth_token', accessToken);
  }
  if (refreshToken && typeof localStorage !== 'undefined') {
    localStorage.setItem('scriptora_refresh_token', refreshToken);
  }
  if (user && typeof localStorage !== 'undefined') {
    const safeUser = { ...user };
    delete safeUser.token;
    delete safeUser.refreshToken;
    localStorage.setItem('scriptora_user', JSON.stringify(safeUser));
    notifySessionState('authenticated', { user: safeUser });
    return safeUser;
  }
  return null;
}

let refreshInFlight = null;

async function refreshAccessSessionDetailed() {
  if (isLocalMode()) return { ok: false, outcome: 'local_mode', user: null };
  const rt = getRefreshToken();
  if (!rt) return { ok: false, outcome: 'no_refresh_token', user: null };
  if (refreshInFlight) return refreshInFlight;

  const correlationId = createCorrelationId('refresh');
  const startTime = Date.now();
  notifySessionState('refreshing', { correlationId });

  refreshInFlight = (async () => {
    const timeoutController = new AbortController();
    const timer = setTimeout(() => timeoutController.abort(new Error('Refresh request timed out')), 12000);
    try {
      const baseUrl = getApiBaseUrl();
      const res = await fetch(`${baseUrl}/auth/refresh`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ refreshToken: rt }),
        signal: timeoutController.signal
      });
      clearTimeout(timer);

      if (res.status === 401 || res.status === 403) {
        clearAuthTokensOnly();
        notifySessionState('reauthentication_required', { status: res.status, correlationId });
        recordDiagnostic({
          correlationId,
          module: 'auth',
          operation: 'refreshAccessSession',
          endpoint: '/auth/refresh',
          method: 'POST',
          status: res.status,
          durationMs: Date.now() - startTime,
          outcome: 'revoked'
        });
        return { ok: false, outcome: 'revoked', status: res.status, user: null };
      }

      if (!res.ok) {
        // Server 5xx / 429 / transient gateway failure: keep tokens and enter temporarily_offline
        notifySessionState('temporarily_offline', { status: res.status, correlationId });
        recordDiagnostic({
          correlationId,
          module: 'auth',
          operation: 'refreshAccessSession',
          endpoint: '/auth/refresh',
          method: 'POST',
          status: res.status,
          durationMs: Date.now() - startTime,
          outcome: 'transient_http_error'
        });
        return { ok: false, outcome: 'transient_error', status: res.status, user: null };
      }

      const data = await res.json().catch(() => null);
      if (data?.user) {
        const user = saveAuthenticatedSessionBundle(data);
        recordDiagnostic({
          correlationId,
          module: 'auth',
          operation: 'refreshAccessSession',
          endpoint: '/auth/refresh',
          method: 'POST',
          status: res.status,
          durationMs: Date.now() - startTime,
          outcome: 'success'
        });
        return { ok: true, outcome: 'success', user };
      }

      notifySessionState('temporarily_offline', { correlationId, detail: 'Empty refresh payload' });
      return { ok: false, outcome: 'transient_error', status: res.status, user: null };
    } catch (err) {
      clearTimeout(timer);
      const timedOut = err?.name === 'AbortError';
      notifySessionState('temporarily_offline', { correlationId, timedOut });
      recordDiagnostic({
        correlationId,
        module: 'auth',
        operation: 'refreshAccessSession',
        endpoint: '/auth/refresh',
        method: 'POST',
        durationMs: Date.now() - startTime,
        timedOut,
        outcome: 'network_error',
        detail: err?.message || 'Refresh network failure'
      });
      return { ok: false, outcome: 'transient_error', timedOut, error: err, user: null };
    } finally {
      refreshInFlight = null;
    }
  })();

  return refreshInFlight;
}

export async function refreshAccessSession() {
  const outcome = await refreshAccessSessionDetailed();
  return outcome?.ok ? outcome.user : null;
}

const inFlightGetRequests = new Map();

async function executeIdempotentGetWithJitter(endpoint, options) {
  try {
    return await executeRequest(endpoint, options);
  } catch (err) {
    const isTransient = Boolean(err?.isNetworkError || err?.status === 502 || err?.status === 503 || err?.status === 504);
    if (!isTransient || options.skipRetry || options.signal?.aborted) {
      throw err;
    }
    const jitterMs = 250 + Math.floor(Math.random() * 150);
    await new Promise(r => setTimeout(r, jitterMs));
    return executeRequest(endpoint, options);
  }
}

export function parseRetryAfterMs(headerValue, nowMs = Date.now()) {
  if (headerValue == null) return null;
  const raw = String(headerValue).trim();
  if (!raw) return null;
  if (/^\d+(?:\.\d+)?$/.test(raw)) {
    const secs = Number(raw);
    return Number.isFinite(secs) && secs >= 0 ? Math.round(secs * 1000) : null;
  }
  const dateMs = Date.parse(raw);
  if (Number.isFinite(dateMs)) {
    return Math.max(0, dateMs - nowMs);
  }
  return null;
}

async function request(endpoint, options = {}) {
  const method = (options.method || 'GET').toUpperCase();
  const cleanEndpoint = endpoint.startsWith('/') ? endpoint : `/${endpoint}`;
  const canDedup = method === 'GET' && !options.signal && !options.skipDedup && !isLocalMode();
  if (!canDedup) {
    return executeRequest(endpoint, options);
  }
  const token = getAuthToken();
  const dedupKey = `${token ? token.slice(-12) : 'anon'}:${cleanEndpoint}`;
  if (inFlightGetRequests.has(dedupKey)) {
    return inFlightGetRequests.get(dedupKey);
  }
  const promise = executeIdempotentGetWithJitter(endpoint, options).finally(() => {
    inFlightGetRequests.delete(dedupKey);
  });
  inFlightGetRequests.set(dedupKey, promise);
  return promise;
}

async function executeRequest(endpoint, options = {}) {
  if (isLocalMode()) {
    const localErr = new Error('Cloud backend requests are disabled in Local Workspace mode.');
    localErr.isLocalDisabled = true;
    throw localErr;
  }
  const baseUrl = getApiBaseUrl();
  const cleanEndpoint = endpoint.startsWith('/') ? endpoint : `/${endpoint}`;
  const url = `${baseUrl}${cleanEndpoint}`;
  const method = (options.method || 'GET').toUpperCase();
  const moduleName = options.moduleName || cleanEndpoint.split('/').filter(Boolean)[0] || 'api';
  const correlationId = options.correlationId || createCorrelationId('req');
  const token = getAuthToken();
  const authHeader = token ? { 'Authorization': `Bearer ${token}` } : {};

  const {
    timeoutMs: customTimeoutMs,
    signal: externalSignal,
    _retriedAfterRefresh,
    moduleName: _ignoredModuleName,
    correlationId: _ignoredCorrId,
    ...fetchOptions
  } = options;

  const timeoutMs = resolveRequestTimeoutMs(cleanEndpoint, method, customTimeoutMs);
  const timeoutController = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    timeoutController.abort(new Error(`Request timeout after ${timeoutMs}ms`));
  }, timeoutMs);

  const composed = composeAbortSignals([externalSignal, timeoutController.signal]);

  const config = {
    ...fetchOptions,
    method,
    headers: {
      'Content-Type': 'application/json',
      ...authHeader,
      ...fetchOptions.headers
    },
    signal: composed.signal
  };

  const startTime = Date.now();

  try {
    const res = await fetch(url, config);
    clearTimeout(timer);
    composed.cleanup();

    if (!res.ok) {
      if (
        res.status === 401 &&
        !_retriedAfterRefresh &&
        !cleanEndpoint.startsWith('/auth/') &&
        getRefreshToken()
      ) {
        const refreshOutcome = await refreshAccessSessionDetailed();
        if (refreshOutcome.ok) {
          return await request(cleanEndpoint, { ...options, _retriedAfterRefresh: true, correlationId });
        }
        if (refreshOutcome.outcome === 'transient_error') {
          // Transient outage while refreshing: keep session alive and let module recover cleanly!
          throw createTypedRequestError('Connection interrupted while verifying session. Your account is still signed in.', {
            status: 503,
            code: 'TEMP_OFFLINE',
            isTransientSessionError: true,
            correlationId
          });
        }
      }

      const errorData = await res.json().catch(() => ({}));
      const retryAfterHeader = res.headers?.get ? res.headers.get('retry-after') : null;
      const retryAfterMs = parseRetryAfterMs(retryAfterHeader);
      const err = createTypedRequestError(errorData.error || `HTTP error ${res.status}`, {
        status: res.status,
        correlationId
      });
      if (retryAfterMs !== null) err.retryAfterMs = retryAfterMs;
      if (errorData.code) err.code = errorData.code;
      if (errorData.email) err.email = errorData.email;
      if (errorData.existingProviders) err.existingProviders = errorData.existingProviders;
      if (errorData.pendingLinkToken) err.pendingLinkToken = errorData.pendingLinkToken;

      recordDiagnostic({
        correlationId,
        module: moduleName,
        operation: 'http_error',
        endpoint: cleanEndpoint,
        method,
        status: res.status,
        durationMs: Date.now() - startTime,
        outcome: 'http_error',
        detail: err.message
      });

      // Only redirect on confirmed invalid/revoked auth session (401 on non-auth routes when refresh is absent or revoked)
      if (res.status === 401 && !cleanEndpoint.startsWith('/auth/')) {
        err.isAuthRevoked = true;
        clearAuthTokensOnly();
        notifySessionState('reauthentication_required', { status: 401, endpoint: cleanEndpoint, correlationId });
        if (typeof window !== 'undefined') {
          if (window.scriptoraRouter?.navigate) {
            window.scriptoraRouter.navigate('/auth', true);
          } else if (window.location && !window.location.pathname.endsWith('/auth')) {
            window.location.hash = '#/auth';
          }
        }
      }
      throw err;
    }

    let parsed;
    try {
      parsed = await res.json();
    } catch (parseErr) {
      recordDiagnostic({
        correlationId,
        module: moduleName,
        operation: 'json_parse',
        endpoint: cleanEndpoint,
        method,
        status: res.status,
        durationMs: Date.now() - startTime,
        outcome: 'parse_error',
        detail: parseErr?.message || 'Malformed JSON response'
      });
      throw createTypedRequestError('Unable to read response from server. Your account is still signed in.', {
        status: res.status,
        isParseError: true,
        correlationId
      });
    }

    // If any authenticated backend call succeeded while previously temporarily offline, restore authenticated state
    if (!cleanEndpoint.startsWith('/auth/') && getAuthToken()) {
      const cached = getCachedUserSafely();
      if (cached) {
        notifySessionState('authenticated', { user: cached, recoveredFromOffline: true });
      }
    }

    recordDiagnostic({
      correlationId,
      module: moduleName,
      operation: 'http_ok',
      endpoint: cleanEndpoint,
      method,
      status: res.status,
      durationMs: Date.now() - startTime,
      outcome: 'success'
    });
    return parsed;
  } catch (err) {
    clearTimeout(timer);
    composed.cleanup();

    const wasCallerAborted = Boolean(externalSignal?.aborted);
    const isAbort = err?.name === 'AbortError' || timedOut || wasCallerAborted;
    if (isAbort && !err.isTimeout && !err.isAborted) {
      if (timedOut) {
        err = createTypedRequestError('Request timed out. Your account is still signed in.', {
          isTimeout: true,
          isTransientSessionError: true,
          correlationId
        });
      } else {
        err = createTypedRequestError('Request cancelled during navigation.', {
          isAborted: true,
          correlationId
        });
      }
    } else if (!err.status && !err.isParseError && !err.isAuthRevoked) {
      err.isNetworkError = true;
      err.isTransientSessionError = true;
    }

    if (err.isNetworkError || err.isTimeout) {
      if (getCachedUserSafely() && (getAuthToken() || getRefreshToken())) {
        notifySessionState('temporarily_offline', { endpoint: cleanEndpoint, correlationId, timedOut: Boolean(err.isTimeout) });
      }
      recordDiagnostic({
        correlationId,
        module: moduleName,
        operation: err.isTimeout ? 'timeout' : 'network_failure',
        endpoint: cleanEndpoint,
        method,
        durationMs: Date.now() - startTime,
        timedOut: Boolean(err.isTimeout),
        aborted: Boolean(err.isAborted),
        outcome: err.isTimeout ? 'timeout' : 'network_error',
        detail: err?.message
      });
    } else if (err.isAborted) {
      recordDiagnostic({
        correlationId,
        module: moduleName,
        operation: 'aborted',
        endpoint: cleanEndpoint,
        method,
        durationMs: Date.now() - startTime,
        aborted: true,
        outcome: 'aborted'
      });
    }

    throw err;
  }
}

// 1. AUTH API
// Clean slate: zero default or seeded scripts
export const DEFAULT_SCRIPTS = [];

export async function getCurrentUser() {
  if (isLocalMode()) {
    const profile = await localRepo.getProfile();
    return localRepo.isLocalSignedOutSync() ? null : profile;
  }
  const token = getAuthToken();
  const rt = getRefreshToken();
  if (!token && !rt) {
    clearLocalUserData();
    notifySessionState('unauthenticated');
    return null;
  }
  if (!token && rt) {
    const refreshOutcome = await refreshAccessSessionDetailed();
    if (refreshOutcome.ok) return refreshOutcome.user;
    if (refreshOutcome.outcome === 'transient_error') {
      const cached = getCachedUserSafely();
      if (cached) {
        notifySessionState('temporarily_offline', { user: cached });
        return cached;
      }
    }
    return null;
  }
  try {
    const data = await request('/auth/me', { moduleName: 'auth' });
    if (data && 'user' in data) {
      if (data.user && data.user.id) {
        localStorage.setItem('scriptora_user', JSON.stringify(data.user));
        notifySessionState('authenticated', { user: data.user });
        return data.user;
      }
    }
    if (rt) {
      const refreshOutcome = await refreshAccessSessionDetailed();
      if (refreshOutcome.ok) return refreshOutcome.user;
      if (refreshOutcome.outcome === 'transient_error') {
        const cached = getCachedUserSafely();
        if (cached) {
          notifySessionState('temporarily_offline', { user: cached });
          return cached;
        }
      }
    }
    clearAuthTokensOnly();
    notifySessionState('reauthentication_required');
    return null;
  } catch (err) {
    if (err?.status === 401 || err?.status === 403) {
      if (rt) {
        const refreshOutcome = await refreshAccessSessionDetailed();
        if (refreshOutcome.ok) return refreshOutcome.user;
        if (refreshOutcome.outcome === 'transient_error') {
          const cached = getCachedUserSafely();
          if (cached) {
            notifySessionState('temporarily_offline', { user: cached });
            return cached;
          }
        }
      }
      clearAuthTokensOnly();
      notifySessionState('reauthentication_required');
      return null;
    }

    // Transient network disconnect, timeout, 5xx, or parse error:
    // Keep signed-in user session intact instead of logging out!
    const cached = getCachedUserSafely();
    if (cached && (rt || token)) {
      const payload = token ? decodeJwtPayloadClientSide(token) : null;
      const nowSec = Math.floor(Date.now() / 1000);
      if (rt || (payload && payload.sub === cached.id && payload.exp > nowSec)) {
        notifySessionState('temporarily_offline', { user: cached });
        return cached;
      }
    }
    return null;
  }
}

export function getUserStorageKey(key) {
  if (isLocalMode()) {
    const instId = localRepo.getInstallationId() || getInstallationIdSync();
    return `scriptora_local_${instId}_${key}`;
  }
  let uid = 'anon';
  if (typeof localStorage !== 'undefined') {
    try {
      const u = JSON.parse(localStorage.getItem('scriptora_user') || '{}');
      if (u?.id) uid = String(u.id);
    } catch (_) {}
  }
  return `scriptora_u_${uid}_${key}`;
}

export async function login(credentials) {
  if (isLocalMode()) {
    const email = String(credentials?.email || '').trim().toLowerCase();
    const existing = (await localRepo.getProfile()) || {};
    const name = existing.name || (email ? email.split('@')[0] : 'Local Writer');
    const instId = localRepo.getInstallationId() || getInstallationIdSync();
    const localUser = {
      ...existing,
      id: (existing.id && existing.id !== instId) ? existing.id : generateLocalAccountId(),
      deviceInstallationId: instId,
      name,
      displayName: existing.displayName || name,
      email: email || existing.email || '',
      role: existing.role || 'Screenwriter & Director',
      mode: 'local'
    };
    await localRepo.setLocalSignedOut(false);
    return await localRepo.saveProfile(localUser);
  }
  const data = await request('/auth/login', {
    method: 'POST',
    body: JSON.stringify(credentials)
  });
  if (data?.user) {
    return saveAuthenticatedSessionBundle(data);
  }
  throw new Error('Invalid login response from server');
}

export async function googleLogin(payload = {}) {
  if (isLocalMode()) {
    const existing = (await localRepo.getProfile()) || {};
    const name = payload.name || payload.displayName || existing.name || 'Local Writer';
    const instId = localRepo.getInstallationId() || getInstallationIdSync();
    const localUser = {
      ...existing,
      id: (existing.id && existing.id !== instId) ? existing.id : generateLocalAccountId(),
      deviceInstallationId: instId,
      name,
      displayName: name,
      email: payload.email || existing.email || '',
      avatarUrl: payload.avatarUrl || payload.picture || existing.avatarUrl || null,
      role: existing.role || 'Screenwriter & Director',
      mode: 'local'
    };
    await localRepo.setLocalSignedOut(false);
    return await localRepo.saveProfile(localUser);
  }
  const data = await request('/auth/google', {
    method: 'POST',
    body: JSON.stringify({ ...payload, provider: 'google' })
  });
  if (data?.user) {
    return saveAuthenticatedSessionBundle(data, payload.token || payload.firebaseToken);
  }
  throw new Error('Google authentication failed');
}

export async function completePendingGoogleLink({ pendingLinkToken, password }) {
  const data = await request('/auth/link/complete', {
    method: 'POST',
    body: JSON.stringify({ pendingLinkToken, password })
  });
  if (data?.user) {
    return saveAuthenticatedSessionBundle(data);
  }
  throw new Error('Failed to complete Google account linking');
}

export async function getAccountConnections() {
  if (isLocalMode()) {
    const profile = await localRepo.getProfile();
    return { connections: [], user: profile };
  }
  return await request('/auth/connections');
}

export async function linkGoogleAccount(payload = {}) {
  const data = await request('/auth/link/google', {
    method: 'POST',
    body: JSON.stringify(payload)
  });
  if (data?.user && typeof localStorage !== 'undefined') {
    localStorage.setItem('scriptora_user', JSON.stringify(data.user));
  }
  return data;
}

export async function linkPhoneAccount(payload = {}) {
  const data = await request('/auth/link/phone', {
    method: 'POST',
    body: JSON.stringify(payload)
  });
  if (data?.user && typeof localStorage !== 'undefined') {
    localStorage.setItem('scriptora_user', JSON.stringify(data.user));
  }
  return data;
}

export async function linkPasswordAccount({ email, password, firebaseToken = null }) {
  const data = await request('/auth/link/password', {
    method: 'POST',
    body: JSON.stringify({ email, password, firebaseToken })
  });
  if (data?.user && typeof localStorage !== 'undefined') {
    localStorage.setItem('scriptora_user', JSON.stringify(data.user));
  }
  return data;
}

export async function changePassword({ currentPassword, newPassword }) {
  const data = await request('/auth/password', {
    method: 'POST',
    body: JSON.stringify({ currentPassword, newPassword })
  });
  if (data?.user && typeof localStorage !== 'undefined') {
    localStorage.setItem('scriptora_user', JSON.stringify(data.user));
  }
  return data;
}

export async function verifyLinkedGoogleIdentity({ firebaseToken }) {
  return request('/auth/verify/google', {
    method: 'POST',
    body: JSON.stringify({ firebaseToken })
  });
}

export async function resetPasswordViaVerifiedIdentity({ email, firebaseToken, newPassword }) {
  const data = await request('/auth/password-reset/verified', {
    method: 'POST',
    body: JSON.stringify({ email, firebaseToken, newPassword })
  });
  if (data?.user) {
    return saveAuthenticatedSessionBundle(data);
  }
  throw new Error('Password recovery failed');
}

export async function register(data) {
  if (isLocalMode()) {
    const name = String(data?.name || data?.displayName || 'Local Writer').trim();
    const instId = localRepo.getInstallationId() || getInstallationIdSync();
    const localUser = {
      id: generateLocalAccountId(),
      deviceInstallationId: instId,
      name,
      displayName: name,
      email: String(data?.email || '').trim().toLowerCase(),
      role: 'Screenwriter & Director',
      mode: 'local'
    };
    await localRepo.setLocalSignedOut(false);
    return await localRepo.saveProfile(localUser);
  }
  const res = await request('/auth/register', {
    method: 'POST',
    body: JSON.stringify(data)
  });
  if (res?.user) {
    return saveAuthenticatedSessionBundle(res);
  }
  throw new Error('Registration failed');
}

export async function verifyOtp(phone) {
  if (isLocalMode()) {
    const existing = (await localRepo.getProfile()) || {};
    const instId = localRepo.getInstallationId() || getInstallationIdSync();
    const localUser = {
      ...existing,
      id: (existing.id && existing.id !== instId) ? existing.id : generateLocalAccountId(),
      deviceInstallationId: instId,
      name: (typeof phone === 'object' && phone?.name) || existing.name || 'Local Writer',
      displayName: (typeof phone === 'object' && phone?.name) || existing.displayName || existing.name || 'Local Writer',
      phone: typeof phone === 'object' ? phone.phone : phone,
      mode: 'local'
    };
    await localRepo.setLocalSignedOut(false);
    return await localRepo.saveProfile(localUser);
  }
  const res = await request('/auth/otp', {
    method: 'POST',
    body: JSON.stringify(typeof phone === 'object' ? phone : { phone })
  });
  if (res?.user) {
    return saveAuthenticatedSessionBundle(res);
  }
  throw new Error('OTP verification failed');
}

export function clearLocalUserData() {
  if (typeof localStorage === 'undefined') return;
  localStorage.removeItem('scriptora_auth_token');
  localStorage.removeItem('scriptora_refresh_token');
  localStorage.removeItem('scriptora_token');

  // In local-first mode, auth/session reset must NEVER delete IndexedDB workspace data.
  if (isLocalMode()) {
    try { sessionStorage.clear(); } catch {}
    return;
  }

  localStorage.removeItem('scriptora_user');
  localStorage.removeItem('scriptora_scripts');
  localStorage.removeItem('scriptora_selected_script');
  localStorage.removeItem('scriptora_settings');
  localStorage.removeItem('scriptora_storyboard_preferences');
  localStorage.removeItem('scriptora_chat_history');

  // Purge user-specific screenplay drafts, production workspaces, and storyboard states
  const keysToRemove = [];
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i);
      if (key && (
        key.startsWith('scriptora_screenplay_') ||
        key.startsWith('scriptora_prod_') ||
        key.startsWith('scriptora_storyboard_') ||
        key.startsWith('scriptora_u_') ||
        key.startsWith('scriptora_collaborators_') ||
        key.startsWith('scriptora_invitations_') ||
        key.startsWith('scriptora_e2ee_')
      )) {
        keysToRemove.push(key);
      }
    }
    for (const k of keysToRemove) {
      localStorage.removeItem(k);
    }
  } catch (e) {
    console.warn('Local storage purge notice:', e);
  }

  try {
    sessionStorage.clear();
  } catch {}
}

export async function resetLocalWorkspace() {
  clearLocalUserData();
  if (typeof localStorage !== 'undefined') {
    const keysToRemove = [];
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (k && k.startsWith('scriptora_') && k !== 'scriptora_installation_id') {
        keysToRemove.push(k);
      }
    }
    keysToRemove.forEach((k) => localStorage.removeItem(k));
  }
  return await localRepo.resetLocalWorkspace();
}

export async function signOut() {
  if (isLocalMode()) {
    await localRepo.setLocalSignedOut(true);
    clearLocalUserData();
    return { success: true, mode: 'local', workspacePreserved: true, signedOut: true };
  }
  try {
    const rt = getRefreshToken();
    if (getAuthToken() || rt) {
      await request('/auth/logout', {
        method: 'POST',
        body: JSON.stringify({ refreshToken: rt || undefined })
      });
    }
  } catch (err) {
    console.warn('Server logout notice:', err.message);
  }
  await signOutFirebase().catch(() => {});
  try {
    window.google?.accounts?.id?.disableAutoSelect?.();
  } catch (_) {}
  clearLocalUserData();
  notifySessionState('signed_out');
  return { success: true };
}

export async function deleteAccount(confirmation) {
  const cleanConfirmation = (confirmation || '').trim();
  if (cleanConfirmation.toUpperCase() !== 'DELETE MY ACCOUNT') {
    throw new Error('Confirmation mismatch. Please type "DELETE MY ACCOUNT" exactly to confirm account deletion.');
  }

  if (isLocalMode()) {
    await localRepo.saveProfile(null);
    await resetLocalWorkspace();
    await localRepo.setLocalSignedOut(true);
    return {
      success: true,
      localOnly: true,
      message: 'Local workspace profile and all browser data in this profile have been permanently cleared.'
    };
  }

  const res = await request('/auth/delete-account', {
    method: 'POST',
    body: JSON.stringify({ confirmation: cleanConfirmation })
  });
  await signOutFirebase().catch(() => {});
  try {
    window.google?.accounts?.id?.disableAutoSelect?.();
  } catch (_) {}
  clearLocalUserData();
  notifySessionState('signed_out');
  return res;
}

export async function getLocalImportCandidateCount() {
  if (isLocalMode()) return 0;
  try {
    await localRepo.initLocalRepository();
    const localScripts = await localRepo.getScripts();
    if (!Array.isArray(localScripts) || localScripts.length === 0) return 0;
    const importedMap = (() => {
      try {
        return JSON.parse(localStorage.getItem(getUserStorageKey('imported_local_ids')) || '{}');
      } catch {
        return {};
      }
    })();
    return localScripts.filter(s => s && s.id && !importedMap[s.id]).length;
  } catch {
    return 0;
  }
}

export async function importLocalDeviceScriptsToCloud() {
  if (isLocalMode()) return { imported: 0 };
  if (!getAuthToken()) {
    throw new Error('Sign in required before importing local device scripts.');
  }
  await localRepo.initLocalRepository();
  const localScripts = await localRepo.getScripts();
  if (!Array.isArray(localScripts) || localScripts.length === 0) {
    return { imported: 0 };
  }
  const importKey = getUserStorageKey('imported_local_ids');
  let importedMap = {};
  try {
    importedMap = JSON.parse(localStorage.getItem(importKey) || '{}');
  } catch {
    importedMap = {};
  }

  let importedCount = 0;
  for (const s of localScripts) {
    if (!s || !s.id || importedMap[s.id]) continue;
    const createdRes = await request('/scripts', {
      method: 'POST',
      body: JSON.stringify({
        title: s.title || 'Imported Script',
        genre: s.genre || 'Drama',
        format: s.format || 'Feature Film'
      })
    });
    const newCloudScript = createdRes?.script || createdRes;
    if (newCloudScript?.id) {
      const localScreenplay = await localRepo.getScreenplay(s.id);
      if (localScreenplay) {
        const cloned = {
          ...localScreenplay,
          id: newCloudScript.id,
          title: newCloudScript.title || s.title
        };
        await request(`/screenplay/${newCloudScript.id}`, {
          method: 'PUT',
          body: JSON.stringify({ screenplay: cloned })
        });
      }
      importedMap[s.id] = newCloudScript.id;
      importedCount++;
    }
  }
  localStorage.setItem(importKey, JSON.stringify(importedMap));
  return { imported: importedCount };
}

// 2. SCRIPTS API
export async function getScripts(query = '') {
  if (isLocalMode()) {
    const search = typeof query === 'string' ? query : (query?.search || '');
    return await localRepo.getScripts({ search });
  }
  const storageKey = getUserStorageKey('scripts');
  try {
    const endpoint = query ? `/scripts?q=${encodeURIComponent(query)}` : '/scripts';
    const data = await request(endpoint);
    if (data.scripts && Array.isArray(data.scripts)) {
      if (typeof localStorage !== 'undefined') {
        localStorage.setItem(storageKey, JSON.stringify(data.scripts));
      }
      let list = data.scripts;
      if (query) list = list.filter(s => s.title.toLowerCase().includes(query.toLowerCase()));
      return list;
    }
  } catch (err) {
    if (!shouldFallbackToOfflineCache(err)) throw err;
    // Backend offline / static deploy fallback
  }

  const saved = typeof localStorage !== 'undefined' ? localStorage.getItem(storageKey) : null;
  let list = [];
  if (saved !== null) {
    try {
      list = JSON.parse(saved);
      if (!Array.isArray(list)) list = [];
    } catch {
      list = [];
    }
  }
  if (query) list = list.filter(s => s.title.toLowerCase().includes(query.toLowerCase()));
  return list;
}

export async function getScript(id) {
  if (isLocalMode()) {
    return await localRepo.getScript(id);
  }
  try {
    const data = await request(`/scripts/${id}`);
    if (data.script) return data.script;
  } catch (err) {
    if (!shouldFallbackToOfflineCache(err)) throw err;
  }

  const scripts = await getScripts();
  return scripts.find(s => s.id === id) || null;
}

export async function createScript(scriptData) {
  if (isLocalMode()) {
    return await localRepo.createScript(scriptData);
  }
  const newScriptId = (scriptData.title || "untitled").toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/(^-|-$)/g, '') || `script-${Date.now()}`;
  const emptyScreenplay = {
    id: newScriptId,
    title: scriptData.title || "Untitled Screenplay",
    draft: "Draft 1.0",
    pageCount: 1,
    wordCount: 0,
    scenes: [
      {
        id: "scene-1",
        number: 1,
        slugline: "",
        blocks: [
          { id: `b-${Date.now()}-1`, type: "scene", content: "" }
        ]
      }
    ]
  };

  try {
    const data = await request('/scripts', {
      method: 'POST',
      body: JSON.stringify(scriptData),
      timeoutMs: 45000
    });
    if (data.script) {
      emptyScreenplay.id = data.script.id;
      emptyScreenplay.title = data.script.title;
      localStorage.setItem(getUserStorageKey(`screenplay_${data.script.id}`), JSON.stringify(emptyScreenplay));
      await saveScreenplay(data.script.id, emptyScreenplay).catch(() => {});
      const scripts = await getScripts();
      const resetScripts = scripts.map(s => ({ ...s, isCurrentDraft: false }));
      localStorage.setItem(getUserStorageKey('scripts'), JSON.stringify([data.script, ...resetScripts.filter(s => s.id !== data.script.id)]));
      localStorage.setItem(getUserStorageKey('selected_script'), data.script.id);
      return data.script;
    }
  } catch (err) {
    if (!shouldFallbackToOfflineCache(err)) throw err;
  }

  const newScript = {
    id: newScriptId,
    title: scriptData.title || "Untitled Screenplay",
    draft: "Draft 1.0",
    genre: scriptData.genre || "Drama",
    format: scriptData.format || "Feature",
    industry: scriptData.industry || "International / Hollywood",
    pages: 1,
    updated: "Just now",
    currentScene: "Scene 1",
    isCurrentDraft: true,
    joinCode: `${Math.random().toString(36).substring(2, 6).toUpperCase()}-${Math.random().toString(36).substring(2, 6).toUpperCase()}`,
    archived: false,
    context: {
      format: scriptData.format || "Feature",
      industry: scriptData.industry || "International / Hollywood",
      hours: 1,
      minutes: 30,
      seconds: 0,
      plannedDuration: "01:30:00"
    },
    analysisScores: {
      overall: 0,
      pacing: 0,
      dialogue: 0,
      emotion: 0,
      characterArc: 0,
      continuity: 0,
      storyStructure: 0,
      theme: 0,
      cinema: 0,
      formatting: 0,
      production: 0
    }
  };

  localStorage.setItem(getUserStorageKey(`screenplay_${newScript.id}`), JSON.stringify(emptyScreenplay));
  const scripts = await getScripts();
  const resetScripts = scripts.map(s => ({ ...s, isCurrentDraft: false }));
  const updated = [newScript, ...resetScripts.filter(s => s.id !== newScript.id)];
  localStorage.setItem(getUserStorageKey('scripts'), JSON.stringify(updated));
  localStorage.setItem(getUserStorageKey('selected_script'), newScript.id);
  return newScript;
}

export async function setCurrentDraft(scriptId) {
  if (isLocalMode()) {
    return await localRepo.setCurrentDraft(scriptId);
  }
  const scripts = await getScripts();
  if (!scriptId) return scripts;
  // Device- and user-scoped workspace selection: never mutate shared script metadata across devices
  try {
    localStorage.setItem(getUserStorageKey('selected_script'), scriptId);
  } catch {}
  const updated = (scripts || []).map(s => ({
    ...s,
    isCurrentDraft: s.id === scriptId
  }));
  try {
    localStorage.setItem(getUserStorageKey('scripts'), JSON.stringify(updated));
  } catch {}
  return updated;
}

export async function updateScript(id, updates) {
  if (isLocalMode()) {
    return await localRepo.updateScript(id, updates);
  }
  try {
    const data = await request(`/scripts/${id}`, {
      method: 'PUT',
      body: JSON.stringify(updates)
    });
    if (data.script) {
      const scripts = await getScripts();
      const updated = scripts.map(s => s.id === id ? data.script : s);
      localStorage.setItem(getUserStorageKey('scripts'), JSON.stringify(updated));
      return data.script;
    }
  } catch (err) {
    if (!shouldFallbackToOfflineCache(err)) throw err;
  }

  const scripts = await getScripts();
  const updated = scripts.map(s => s.id === id ? { ...s, ...updates, updated: "Just now" } : s);
  localStorage.setItem(getUserStorageKey('scripts'), JSON.stringify(updated));
  return { id, ...updates, updated: "Just now" };
}

function readLocalRecycleBinFallback() {
  if (typeof localStorage === 'undefined') return [];
  try {
    const raw = localStorage.getItem(getUserStorageKey('workspace_recycle_bin_cache'));
    const parsed = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function writeLocalRecycleBinFallback(items) {
  if (typeof localStorage === 'undefined') return;
  try {
    localStorage.setItem(getUserStorageKey('workspace_recycle_bin_cache'), JSON.stringify(items));
  } catch {}
}

export async function deleteScript(id) {
  if (isLocalMode()) {
    return await localRepo.deleteScript(id);
  }
  const scriptsBefore = await getScripts().catch(() => []);
  const deletedScript = scriptsBefore.find(s => s.id === id);
  let cachedScreenplay = null;
  try {
    const spRaw = localStorage.getItem(getUserStorageKey(`screenplay_${id}`));
    cachedScreenplay = spRaw ? JSON.parse(spRaw) : null;
  } catch {}

  let serverSoftDeleted = false;
  try {
    const res = await request(`/scripts/${id}`, { method: 'DELETE' });
    serverSoftDeleted = Boolean(res?.softDeleted);
  } catch (err) {
    if (!shouldFallbackToOfflineCache(err)) throw err;
  }

  // Keep a local fallback snapshot only when backend did not confirm server-side Recycle Bin persistence
  if (!serverSoftDeleted && deletedScript) {
    const fallbackItems = readLocalRecycleBinFallback().filter(item => item.id !== id);
    fallbackItems.unshift({
      ...deletedScript,
      deletedAt: new Date().toISOString(),
      scenesCount: Array.isArray(cachedScreenplay?.scenes) ? cachedScreenplay.scenes.length : (deletedScript.scenesCount || 1),
      wordCount: cachedScreenplay?.wordCount ?? deletedScript.wordCount ?? 0,
      importedFromPdf: cachedScreenplay?.importMetadata?.sourceFormat === 'pdf' || Boolean(deletedScript.importedFromPdf),
      _fallbackScreenplay: cachedScreenplay
    });
    writeLocalRecycleBinFallback(fallbackItems);
  }

  const wasCurrentDraft = deletedScript?.isCurrentDraft;
  let updated = scriptsBefore.filter(s => s.id !== id);
  if (wasCurrentDraft && updated.length > 0) {
    updated[0].isCurrentDraft = true;
  }
  localStorage.setItem(getUserStorageKey('scripts'), JSON.stringify(updated));
  localStorage.removeItem(getUserStorageKey(`screenplay_${id}`));

  const currentSelected = localStorage.getItem(getUserStorageKey('selected_script'));
  if (currentSelected === id) {
    if (updated.length > 0) {
      localStorage.setItem(getUserStorageKey('selected_script'), updated[0].id);
    } else {
      localStorage.removeItem(getUserStorageKey('selected_script'));
    }
  }
  return { success: true, softDeleted: true };
}

export async function getWorkspaceRecycleBin() {
  if (isLocalMode()) {
    return await localRepo.getScriptRecycleBin();
  }
  const fallback = readLocalRecycleBinFallback();
  try {
    const data = await request('/scripts/recycle-bin', { method: 'GET', moduleName: 'workspace-recycle-bin' });
    const serverItems = Array.isArray(data?.items) ? data.items : [];
    const seenIds = new Set(serverItems.map(i => i.id));
    return [...serverItems, ...fallback.filter(f => !seenIds.has(f.id))];
  } catch (err) {
    // Graceful fallback if backend is older deploy (returning 401/403/404 for '/scripts/recycle-bin') or offline
    if (err?.status === 404 || err?.status === 403 || err?.status === 401 || shouldFallbackToOfflineCache(err)) {
      if (fallback.length > 0 || err?.status === 404) return fallback;
    }
    throw err;
  }
}

export async function restoreWorkspaceScript(id) {
  if (isLocalMode()) {
    return await localRepo.restoreScriptFromRecycleBin(id, { restoreChildren: true });
  }
  const fallback = readLocalRecycleBinFallback();
  const fallbackEntry = fallback.find(i => i.id === id);

  let restoredScript = null;
  let restoredCounts = null;
  try {
    const data = await request(`/scripts/${id}/recycle-bin/restore`, {
      method: 'POST',
      moduleName: 'workspace-recycle-bin'
    });
    restoredScript = data?.script || null;
    restoredCounts = data?.restoredCounts || null;
  } catch (err) {
    const canRestoreFromFallback = Boolean(fallbackEntry) &&
      (err?.status === 404 || err?.status === 403 || shouldFallbackToOfflineCache(err));
    if (!canRestoreFromFallback) throw err;

    const { _fallbackScreenplay, deletedAt, inRecycleBin, deletedBy, ...scriptMeta } = fallbackEntry;
    const recreated = await createScript({
      title: scriptMeta.title || 'Restored Screenplay',
      format: scriptMeta.format || 'Feature',
      genre: scriptMeta.genre || 'Drama'
    });
    if (_fallbackScreenplay && recreated?.id) {
      await saveScreenplay(recreated.id, {
        ..._fallbackScreenplay,
        title: recreated.title
      }).catch(() => {});
    }
    restoredScript = recreated;
  }

  writeLocalRecycleBinFallback(fallback.filter(i => i.id !== id));

  if (restoredScript) {
    const scripts = await getScripts().catch(() => []);
    const merged = [restoredScript, ...scripts.filter(s => s.id !== restoredScript.id && s.id !== id)];
    localStorage.setItem(getUserStorageKey('scripts'), JSON.stringify(merged));
    if (restoredScript.isCurrentDraft) {
      localStorage.setItem(getUserStorageKey('selected_script'), restoredScript.id);
    }
    if (restoredCounts) restoredScript._restoredCounts = restoredCounts;
  }
  return restoredScript;
}

export async function restoreAllWorkspaceScripts() {
  if (isLocalMode()) {
    return await localRepo.restoreAllScriptsFromRecycleBin();
  }
  writeLocalRecycleBinFallback([]);
  const res = await request('/scripts/recycle-bin/restore-all', {
    method: 'POST',
    moduleName: 'workspace-recycle-bin'
  });
  await getScripts().catch(() => []);
  return res;
}

export async function bulkDeleteWorkspaceScripts(scriptIds = []) {
  if (isLocalMode()) {
    return await localRepo.bulkDeleteScriptsPermanently(scriptIds);
  }
  const idSet = new Set(scriptIds || []);
  writeLocalRecycleBinFallback(readLocalRecycleBinFallback().filter(i => !idSet.has(i.id)));
  (scriptIds || []).forEach(id => localStorage.removeItem(getUserStorageKey(`screenplay_${id}`)));
  return await request('/scripts/recycle-bin/bulk-delete', {
    method: 'POST',
    body: JSON.stringify({ scriptIds }),
    moduleName: 'workspace-recycle-bin'
  });
}

export async function permanentlyDeleteWorkspaceScript(id) {
  if (isLocalMode()) {
    return await localRepo.permanentlyDeleteScript(id);
  }
  writeLocalRecycleBinFallback(readLocalRecycleBinFallback().filter(i => i.id !== id));
  localStorage.removeItem(getUserStorageKey(`screenplay_${id}`));
  try {
    return await request(`/scripts/recycle-bin/${id}`, {
      method: 'DELETE',
      moduleName: 'workspace-recycle-bin'
    });
  } catch (err) {
    if (err?.status === 404 || err?.status === 403) return { success: true };
    throw err;
  }
}

export async function emptyWorkspaceRecycleBin() {
  if (isLocalMode()) {
    return await localRepo.emptyScriptRecycleBin();
  }
  writeLocalRecycleBinFallback([]);
  try {
    return await request('/scripts/recycle-bin/empty', {
      method: 'POST',
      moduleName: 'workspace-recycle-bin'
    });
  } catch (err) {
    if (err?.status === 404 || err?.status === 403) return { success: true };
    throw err;
  }
}

export async function duplicateScript(id) {
  if (isLocalMode()) {
    return await localRepo.duplicateScript(id);
  }
  try {
    const data = await request(`/scripts/${id}/duplicate`, { method: 'POST' });
    if (data.script) {
      const scripts = await getScripts();
      localStorage.setItem(getUserStorageKey('scripts'), JSON.stringify([data.script, ...scripts]));
      return data.script;
    }
  } catch (err) {
    if (!shouldFallbackToOfflineCache(err)) throw err;
  }

  const orig = await getScript(id);
  const copy = {
    ...orig,
    id: `${id}-copy-${Date.now().toString().slice(-4)}`,
    title: `${orig?.title || 'Script'} (Copy)`,
    updated: "Just now"
  };
  const scripts = await getScripts();
  const updated = [copy, ...scripts];
  localStorage.setItem(getUserStorageKey('scripts'), JSON.stringify(updated));
  return copy;
}

export async function archiveScript(id) {
  if (isLocalMode()) {
    return await localRepo.archiveScript(id);
  }
  try {
    await request(`/scripts/${id}/archive`, { method: 'POST' });
  } catch (err) {
    if (!shouldFallbackToOfflineCache(err)) throw err;
  }

  const scripts = await getScripts();
  const updated = scripts.map(s => s.id === id ? { ...s, archived: true, updated: "Just now" } : s);
  localStorage.setItem(getUserStorageKey('scripts'), JSON.stringify(updated));
  return { success: true };
}

export async function parsePdfForImport(file, { includeTitlePage = true, enableOcr = true, onProgress = null } = {}) {
  if (!file) throw new Error('Please choose a PDF file to import.');
  if (isLocalMode()) {
    const localImp = await import('./pdfLocalImporter.js');
    return await localImp.parseLocalPdfFile(file, { includeTitlePage, onProgress });
  }
  onProgress?.({ stage: 'uploading', page: 0, totalPages: 0 });
  const arrayBuffer = await file.arrayBuffer();
  const qs = new URLSearchParams({
    filename: file.name || 'screenplay.pdf',
    includeTitlePage: String(Boolean(includeTitlePage)),
    enableOcr: String(Boolean(enableOcr))
  });
  try {
    return await request(`/scripts/import-pdf/parse?${qs.toString()}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/pdf' },
      body: arrayBuffer,
      timeoutMs: 120000,
      moduleName: 'pdf-import'
    });
  } catch (err) {
    // Seamless browser PDF.js fallback when backend upload endpoint is unavailable or missing server runtime deps
    const isMissingPkgOrServerFailure =
      err?.code === 'ERR_MODULE_NOT_FOUND' ||
      /cannot find (package|module)/i.test(String(err?.message || ''));
    if (
      err?.status === 404 ||
      err?.status === 405 ||
      err?.status === 500 ||
      err?.status === 501 ||
      err?.status === 502 ||
      err?.status === 503 ||
      isMissingPkgOrServerFailure ||
      shouldFallbackToOfflineCache(err)
    ) {
      const localImp = await import('./pdfLocalImporter.js');
      return await localImp.parseLocalPdfFile(file, { includeTitlePage, onProgress });
    }
    throw err;
  }
}

export async function confirmPdfImport({ previewToken, title, format, genre, draft, titlePage, scenes }) {
  if (isLocalMode()) {
    const localImp = await import('./pdfLocalImporter.js');
    return await localImp.confirmLocalPdfImport({ previewToken, title, format, genre, draft, titlePage, scenes });
  }

  // If preview was parsed client-side (loc_imp_*), persist natively via standard Cloud endpoints
  if (String(previewToken || '').startsWith('loc_imp_')) {
    const finalTitle = String(title || titlePage?.title || 'Imported Screenplay').trim();
    const cleanedScenes = (scenes || []).map((sc, sIdx) => ({
      id: sc.id || `scene-${sIdx + 1}`,
      number: sc.number || sIdx + 1,
      slugline: sc.slugline ?? sc.blocks?.find(b => b.type === 'scene')?.content ?? '',
      blocks: (sc.blocks || []).map((b, bIdx) => {
        const next = { ...b, id: b.id || `imp-s${sIdx + 1}-b${bIdx + 1}` };
        delete next.uncertain;
        delete next.uncertainReason;
        return next;
      })
    }));
    const createdScript = await createScript({ title: finalTitle, format, genre });
    let wordCount = 0;
    for (const sc of cleanedScenes) {
      for (const b of sc.blocks) {
        const t = b.type === 'dual' ? `${b.char1 || ''} ${b.dia1 || ''} ${b.char2 || ''} ${b.dia2 || ''}` : (b.content || '');
        if (t.trim()) wordCount += t.trim().split(/\s+/).length;
      }
    }
    const screenplayPayload = {
      id: createdScript.id,
      title: finalTitle,
      draft: draft || 'Draft 1.0',
      pageCount: Math.max(1, Math.ceil(wordCount / 200)),
      wordCount,
      titlePage: { ...(titlePage || {}), title: finalTitle },
      scenes: cleanedScenes,
      importMetadata: { sourceFormat: 'pdf', importedAt: new Date().toISOString() }
    };
    await saveScreenplay(createdScript.id, screenplayPayload);
    await updateScript(createdScript.id, {
      title: finalTitle,
      draft: draft || 'Draft 1.0',
      pages: screenplayPayload.pageCount,
      wordCount,
      currentScene: 'Scene 1'
    }).catch(() => {});
    const localImp = await import('./pdfLocalImporter.js');
    localImp.cancelLocalPdfImport(previewToken);
    return { script: { ...createdScript, title: finalTitle, pages: screenplayPayload.pageCount }, screenplay: screenplayPayload };
  }

  const data = await request('/scripts/import-pdf/confirm', {
    method: 'POST',
    body: JSON.stringify({ previewToken, title, format, genre, draft, titlePage, scenes }),
    timeoutMs: 45000,
    moduleName: 'pdf-import'
  });
  if (data?.script) {
    if (data.screenplay) {
      if (!data.screenplay.id) data.screenplay.id = data.script.id;
      localStorage.setItem(getUserStorageKey(`screenplay_${data.script.id}`), JSON.stringify(data.screenplay));
    }
    const existing = await getScripts().catch(() => []);
    const nextScripts = [data.script, ...existing.map(s => ({ ...s, isCurrentDraft: false })).filter(s => s.id !== data.script.id)];
    localStorage.setItem(getUserStorageKey('scripts'), JSON.stringify(nextScripts));
    localStorage.setItem(getUserStorageKey('selected_script'), data.script.id);
  }
  return data;
}

export async function cancelPdfImport(previewToken) {
  if (!previewToken) return { cancelled: true };
  if (isLocalMode() || String(previewToken).startsWith('loc_imp_')) {
    const localImp = await import('./pdfLocalImporter.js');
    return localImp.cancelLocalPdfImport(previewToken);
  }
  try {
    return await request('/scripts/import-pdf/cancel', {
      method: 'POST',
      body: JSON.stringify({ previewToken }),
      timeoutMs: 8000,
      moduleName: 'pdf-import'
    });
  } catch {
    return { cancelled: true };
  }
}

// 3. SCREENPLAY API
export async function getScreenplay(scriptId) {
  if (isLocalMode()) {
    const encStored = await localRepo.getCryptoValue(`screenplay_enc_${scriptId}`, null);
    const rawKey = await localRepo.getCryptoValue(`screenplay_key_${scriptId}`, null);
    if (encStored && rawKey) {
      try {
        const masterKey = await importRawKeyFromBase64(rawKey);
        const encObj = typeof encStored === 'string' ? JSON.parse(encStored) : encStored;
        const dec = await decryptScreenplayContent(encObj, masterKey);
        if (dec && dec.scenes) return dec;
      } catch (err) {
        console.warn('Failed to decrypt E2EE screenplay payload:', err);
      }
    }
    return await localRepo.getScreenplay(scriptId);
  }
  let screenplay = null;

  // Check for genuine unsynced offline edits BEFORE letting cloud data overwrite local work
  if (typeof localStorage !== 'undefined') {
    try {
      const pendingRaw = localStorage.getItem(getUserStorageKey('pending_sync'));
      const pendingMap = pendingRaw ? JSON.parse(pendingRaw) : null;
      if (pendingMap && pendingMap[scriptId]?.screenplay?.scenes) {
        screenplay = pendingMap[scriptId].screenplay;
      }
    } catch (_) {}
  }

  // Always fetch authoritative server state first when online (never short-circuit on stale local cache)
  if (!screenplay) {
    try {
      const data = await request(`/screenplay/${scriptId}`);
      if (data.screenplay) {
        if (data.screenplay.encrypted && data.screenplay.encryptedPayload && !Array.isArray(data.screenplay.scenes)) {
          const decRec = await decryptScreenplayRecordIfE2EE(scriptId, data.screenplay);
          if (decRec?.payload?.scenes) {
            screenplay = { ...data.screenplay, ...decRec.payload, id: scriptId };
            try {
              localStorage.setItem(getUserStorageKey(`screenplay_enc_${scriptId}`), JSON.stringify(data.screenplay.encryptedPayload));
            } catch (_) {}
          }
        } else if (data.screenplay.scenes) {
          screenplay = data.screenplay;
          try {
            localStorage.setItem(getUserStorageKey(`screenplay_${scriptId}`), JSON.stringify(screenplay));
          } catch (_) {}
        }
      }
    } catch (err) {
      if (!shouldFallbackToOfflineCache(err)) throw err;
    }
  }

  // Offline fallback to cached E2EE or plaintext screenplay only if server is unreachable
  if (!screenplay) {
    const encStored = localStorage.getItem(getUserStorageKey(`screenplay_enc_${scriptId}`));
    const rawKey = localStorage.getItem(getUserStorageKey(`screenplay_key_${scriptId}`));
    if (encStored && rawKey) {
      try {
        const masterKey = await importRawKeyFromBase64(rawKey);
        const dec = await decryptScreenplayContent(JSON.parse(encStored), masterKey);
        if (dec && dec.scenes) {
          screenplay = dec;
        }
      } catch (err) {
        console.warn('Failed to decrypt cached E2EE screenplay payload:', err);
      }
    }
  }

  if (!screenplay) {
    const saved = localStorage.getItem(getUserStorageKey(`screenplay_${scriptId}`));
    if (saved) {
      try {
        const sp = JSON.parse(saved);
        if (sp && sp.scenes) {
          screenplay = sp;
        }
      } catch {}
    }
  }

  // Sanitizer: Ensure NO placeholder/random content exists
  const hasRandomPlaceholder = (sp) => {
    if (!sp || !Array.isArray(sp.scenes)) return false;
    return sp.scenes.some(sc => {
      const slug = (sc.slugline || '').toUpperCase();
      if (slug.includes("WRITER'S ROOM") || slug.includes("STUDIO - DAY") || slug.includes("NEW SCENE - DAY")) return true;
      return (sc.blocks || []).some(b => {
        const text = (b.content || '');
        return text.includes("Sunlight cuts through dust motes") ||
               text.includes("A blank script page waits") ||
               text.includes("Type your screenplay action here");
      });
    });
  };

  if (screenplay && hasRandomPlaceholder(screenplay)) {
    screenplay = null; // Force reset to clean empty
  }

  if (screenplay) {
    if (!screenplay.id) screenplay.id = scriptId;
    return screenplay;
  }

  // Pure blank new screenplay for all other scripts
  const script = await getScript(scriptId);
  const emptyTemplate = {
    id: scriptId || 'script_01',
    title: script?.title || 'Untitled Screenplay',
    draft: 'Draft 1.0',
    pageCount: 1,
    wordCount: 0,
    scenes: [
      {
        id: 'scene-1',
        number: 1,
        slugline: '',
        blocks: [
          { id: `b-${Date.now()}-1`, type: 'scene', content: '' }
        ]
      }
    ]
  };
  localStorage.setItem(getUserStorageKey(`screenplay_${scriptId}`), JSON.stringify(emptyTemplate));
  saveScreenplay(scriptId, emptyTemplate).catch(() => {});
  return emptyTemplate;
}

export async function saveScreenplay(scriptId, screenplay, options = {}) {
  const resolvedId = (scriptId && scriptId !== 'undefined' && scriptId !== 'null')
    ? scriptId
    : (screenplay?.id && screenplay.id !== 'undefined' && screenplay.id !== 'null' ? screenplay.id : null);
  if (!resolvedId) {
    throw new Error('Script not found: missing screenplay identifier.');
  }
  if (screenplay && !screenplay.id) {
    screenplay.id = resolvedId;
  }
  scriptId = resolvedId;
  if (isLocalMode()) {
    const e2eeSetting = await localRepo.getCryptoValue(`e2ee_${scriptId}`, null);
    const rawKey = await localRepo.getCryptoValue(`screenplay_key_${scriptId}`, null);
    if (e2eeSetting?.enabled && rawKey) {
      try {
        const masterKey = await importRawKeyFromBase64(rawKey);
        const encPayload = await encryptScreenplayContent(screenplay, masterKey, e2eeSetting.keyVersion || 1);
        await localRepo.setCryptoValue(`screenplay_enc_${scriptId}`, encPayload);
      } catch (e) {
        console.warn('E2EE auto-encrypt on save skipped:', e);
      }
    }
    const saved = await localRepo.saveScreenplay(scriptId, screenplay);
    return { success: true, screenplay: saved };
  }
  localStorage.setItem(getUserStorageKey(`screenplay_${scriptId}`), JSON.stringify(screenplay));

  // If caller already knows user is an Editor (not Owner), go straight to automatic pending-review save
  const knownRole = options.role || (() => {
    try {
      const cachedPerms = JSON.parse(localStorage.getItem(getUserStorageKey(`perms_${scriptId}`)) || 'null');
      return cachedPerms?.role || null;
    } catch { return null; }
  })();
  if (knownRole === 'Editor') {
    try {
      const pendingRes = await saveAutoPendingProposal(scriptId, {
        payload: screenplay,
        baseRevision: Number.isInteger(screenplay?.revision) ? screenplay.revision : 1
      });
      clearQueuedScreenplaySync(scriptId);
      return { success: true, isProposalPending: true, isProposalDraft: true, proposal: pendingRes?.proposal || pendingRes, screenplay };
    } catch (err) {
      if (!shouldFallbackToOfflineCache(err)) throw err;
      queuePendingScreenplaySync(scriptId, screenplay, { isEditorProposal: true });
      return { success: true, isProposalPending: true, offlineQueued: true };
    }
  }

  // If E2EE is enabled, encrypt content locally with the master key
  const { e2ee, rawKey } = await getE2EEConfigAndKey(scriptId);
  let e2eeEncryptedPayload = null;
  if (e2ee?.enabled) {
    if (!rawKey) {
      throw new Error('E2EE is enabled for this screenplay, but the decryption key is unavailable on this device.');
    }
    const masterKey = await importRawKeyFromBase64(rawKey);
    e2eeEncryptedPayload = await encryptScreenplayContent(screenplay, masterKey, e2ee.keyVersion || 1);
    localStorage.setItem(getUserStorageKey(`screenplay_enc_${scriptId}`), JSON.stringify(e2eeEncryptedPayload));
  }

  try {
    const payload = e2ee?.enabled
      ? { encrypted: true, encryptedPayload: e2eeEncryptedPayload }
      : { screenplay };
    if (options.forceOverwrite) {
      payload.forceOverwrite = true;
    } else if (options.expectedRevision !== undefined && options.expectedRevision !== null) {
      payload.expectedRevision = options.expectedRevision;
    } else if (Number.isInteger(screenplay?.revision) && screenplay.revision > 0) {
      payload.expectedRevision = screenplay.revision;
    }
    const res = await request(`/screenplay/${scriptId}`, {
      method: 'PUT',
      body: JSON.stringify(payload)
    });
    if (res?.screenplay?.revision && screenplay) {
      screenplay.revision = res.screenplay.revision;
      localStorage.setItem(getUserStorageKey(`screenplay_${scriptId}`), JSON.stringify(screenplay));
    }
    clearQueuedScreenplaySync(scriptId);
    return res;
  } catch (err) {
    if (err?.status === 403 && (err?.code === 'EDITOR_PROPOSAL_REQUIRED' || String(err?.message || '').includes('proposal draft'))) {
      try {
        const pendingRes = await saveAutoPendingProposal(scriptId, {
          payload: screenplay,
          baseRevision: Number.isInteger(screenplay?.revision) ? screenplay.revision : 1
        });
        clearQueuedScreenplaySync(scriptId);
        return { success: true, isProposalPending: true, isProposalDraft: true, proposal: pendingRes?.proposal || pendingRes, screenplay };
      } catch (propErr) {
        if (!shouldFallbackToOfflineCache(propErr)) throw propErr;
        queuePendingScreenplaySync(scriptId, screenplay, { isEditorProposal: true });
        return { success: true, isProposalPending: true, offlineQueued: true };
      }
    }
    if (err?.status === 409) {
      // Automatic safe 3-way conflict reconciliation for Owner saves (both E2EE and non-E2EE)
      const attempt = Number(options._reconcileAttempt) || 0;
      if (!options.forceOverwrite && options.baseScreenplay && attempt < 2) {
        try {
          let remoteSp = err?.serverScreenplay || null;
          if (!remoteSp || (!Array.isArray(remoteSp.scenes) && !remoteSp.encryptedPayload)) {
            const latestRes = await request(`/screenplay/${scriptId}`).catch(() => null);
            remoteSp = latestRes?.screenplay || remoteSp;
          }
          if (remoteSp?.encrypted && remoteSp?.encryptedPayload && !Array.isArray(remoteSp.scenes)) {
            const decRemote = await decryptScreenplayRecordIfE2EE(scriptId, remoteSp);
            if (decRemote?.payload?.scenes) {
              remoteSp = { ...remoteSp, ...decRemote.payload, id: scriptId };
            }
          }
          if (remoteSp && Array.isArray(remoteSp.scenes)) {
            // Content-equivalence check (prevents E2EE fresh-ciphertext false conflicts)
            if (computeScreenplayHashSync(remoteSp) === computeScreenplayHashSync(screenplay)) {
              screenplay.revision = remoteSp.revision;
              return { success: true, screenplay: remoteSp, reconciled: true };
            }
            const mergeRes = threeWayMergeScreenplays(options.baseScreenplay, remoteSp, screenplay);
            if (mergeRes.conflicts.length === 0) {
              const mergedToSave = {
                ...screenplay,
                ...mergeRes.mergedScreenplay,
                id: scriptId,
                revision: remoteSp.revision
              };
              return await saveScreenplay(scriptId, mergedToSave, {
                ...options,
                expectedRevision: remoteSp.revision,
                baseScreenplay: remoteSp,
                _reconcileAttempt: attempt + 1
              });
            }
            err.threeWayMerge = mergeRes;
            err.remoteScreenplay = remoteSp;
          }
        } catch (_) {}
      }
      throw err;
    }
    if (!shouldFallbackToOfflineCache(err)) {
      throw err;
    }
    queuePendingScreenplaySync(scriptId, screenplay, { isEditorProposal: knownRole === 'Editor' });
    return { success: true, offlineQueued: true };
  }
}

function queuePendingScreenplaySync(scriptId, screenplay, meta = {}) {
  if (typeof localStorage === 'undefined' || !scriptId || !screenplay) return;
  try {
    const queueKey = getUserStorageKey('pending_sync');
    const existing = JSON.parse(localStorage.getItem(queueKey) || '{}');
    const prev = existing[scriptId] || null;
    const isNewSnapshot = !prev || JSON.stringify(prev.screenplay?.scenes || []) !== JSON.stringify(screenplay?.scenes || []);
    existing[scriptId] = {
      scriptId,
      screenplay,
      isEditorProposal: Boolean(meta.isEditorProposal),
      operationId: meta.operationId || (isNewSnapshot ? makeOperationId(meta.isEditorProposal ? 'prop_auto' : 'sp_save') : prev.operationId),
      proposalId: meta.proposalId || prev?.proposalId || null,
      baseRevision: meta.baseRevision || (Number.isInteger(screenplay?.revision) ? screenplay.revision : 1),
      attempts: isNewSnapshot ? 0 : (meta.attempts ?? prev?.attempts ?? 0),
      nextRetryAt: isNewSnapshot ? 0 : (meta.nextRetryAt ?? prev?.nextRetryAt ?? 0),
      lastErrorCode: meta.lastErrorCode || null,
      updatedAt: Date.now()
    };
    localStorage.setItem(queueKey, JSON.stringify(existing));
  } catch (err) {
    console.warn('Failed queueing offline save:', err);
  }
}

function clearQueuedScreenplaySync(scriptId) {
  if (typeof localStorage === 'undefined' || !scriptId) return;
  try {
    const queueKey = getUserStorageKey('pending_sync');
    const existing = JSON.parse(localStorage.getItem(queueKey) || '{}');
    if (existing[scriptId]) {
      delete existing[scriptId];
      localStorage.setItem(queueKey, JSON.stringify(existing));
    }
  } catch {}
}

export async function flushPendingCloudSync() {
  if (isLocalMode() || typeof localStorage === 'undefined' || !getAuthToken()) {
    return { synced: 0, remaining: 0 };
  }
  const queueKey = getUserStorageKey('pending_sync');
  let queue = {};
  try {
    queue = JSON.parse(localStorage.getItem(queueKey) || '{}');
  } catch {
    queue = {};
  }
  const entries = Object.values(queue || {});
  if (entries.length === 0) return { synced: 0, remaining: 0 };

  let synced = 0;
  const now = Date.now();
  for (const item of entries) {
    if (!item?.scriptId || !item?.screenplay) continue;
    if (item.nextRetryAt && now < item.nextRetryAt) continue;
    const stableOpId = item.operationId || makeOperationId(item.isEditorProposal ? 'prop_auto' : 'sp_save');
    item.operationId = stableOpId;
    try {
      let saveRes = null;
      if (item.isEditorProposal) {
        saveRes = await saveAutoPendingProposal(item.scriptId, {
          operationId: stableOpId,
          proposalId: item.proposalId || undefined,
          payload: item.screenplay,
          baseRevision: item.baseRevision || (Number.isInteger(item.screenplay?.revision) ? item.screenplay.revision : 1)
        });
      } else {
        saveRes = await request(`/screenplay/${item.scriptId}`, {
          method: 'PUT',
          headers: { 'X-Idempotency-Key': stableOpId },
          body: JSON.stringify({ screenplay: item.screenplay })
        });
      }
      delete queue[item.scriptId];
      synced++;
      if (typeof window !== 'undefined') {
        window.dispatchEvent(new CustomEvent('scriptora:sync-resolved', {
          detail: { scriptId: item.scriptId, isProposalPending: Boolean(item.isEditorProposal), result: saveRes }
        }));
      }
    } catch (err) {
      if (err?.status === 403 && (err?.code === 'EDITOR_PROPOSAL_REQUIRED' || String(err?.message || '').includes('proposal draft'))) {
        try {
          item.isEditorProposal = true;
          const saveRes = await saveAutoPendingProposal(item.scriptId, {
            operationId: stableOpId,
            proposalId: item.proposalId || undefined,
            payload: item.screenplay,
            baseRevision: item.baseRevision || (Number.isInteger(item.screenplay?.revision) ? item.screenplay.revision : 1)
          });
          delete queue[item.scriptId];
          synced++;
          if (typeof window !== 'undefined') {
            window.dispatchEvent(new CustomEvent('scriptora:sync-resolved', {
              detail: { scriptId: item.scriptId, isProposalPending: true, result: saveRes }
            }));
          }
          continue;
        } catch (propErr) {
          err = propErr;
        }
      }
      if (!shouldFallbackToOfflineCache(err)) {
        // Drop entries only for genuine permanent unauthorized/missing errors (never EDITOR_PROPOSAL_REQUIRED)
        if (err?.status === 401 || err?.status === 403 || err?.status === 404) {
          delete queue[item.scriptId];
        }
      } else {
        const nextAttempts = (Number(item.attempts) || 0) + 1;
        const backoffMs = Math.min(60000, 2000 * Math.pow(2, Math.min(nextAttempts, 5))) + Math.floor(Math.random() * 750);
        item.attempts = nextAttempts;
        item.nextRetryAt = Date.now() + backoffMs;
        item.lastErrorCode = err?.code || (err?.status ? `HTTP_${err.status}` : 'NETWORK_ERROR');
      }
    }
  }
  localStorage.setItem(queueKey, JSON.stringify(queue));
  return { synced, remaining: Object.keys(queue).length };
}

// 4. VERSIONS API
export async function getVersions(scriptId) {
  if (isLocalMode()) {
    return await localRepo.getVersions(scriptId);
  }
  try {
    const data = await request(`/versions/${scriptId}`);
    return data.versions;
  } catch {
    return [];
  }
}

export async function createVersion(scriptId, versionData) {
  if (isLocalMode()) {
    return await localRepo.createVersion(scriptId, versionData);
  }
  try {
    const data = await request(`/versions/${scriptId}`, {
      method: 'POST',
      body: JSON.stringify(versionData)
    });
    return data.version;
  } catch {
    return {
      id: `v-${Date.now()}`,
      name: versionData.name,
      tag: "Milestone Snapshot",
      timestamp: "Just now",
      author: "JD",
      stats: "96 pages · 14,280 words",
      notes: versionData.notes || "",
      isCurrent: true
    };
  }
}

// 5. COLLABORATION API
const DEFAULT_COLLABORATORS = [];

const LOCAL_COLLAB_DISABLED_MSG = 'Live multi-user collaboration is unavailable in isolated Local Workspace mode.';

export async function getCollaborators(scriptId) {
  if (!scriptId) return [];
  if (isLocalMode()) return [];
  try {
    const data = await request(`/collaborators/${scriptId}`);
    if (data.collaborators && Array.isArray(data.collaborators)) {
      localStorage.setItem(getUserStorageKey(`collaborators_${scriptId}`), JSON.stringify(data.collaborators));
      return data.collaborators;
    }
  } catch {
    // Fallback to local storage or defaults on static hosts
  }

  const saved = localStorage.getItem(getUserStorageKey(`collaborators_${scriptId}`));
  if (saved) {
    try {
      const parsed = JSON.parse(saved);
      if (Array.isArray(parsed)) return parsed;
    } catch {}
  }

  return [];
}

export async function getUserPermissions(scriptId) {
  if (isLocalMode()) {
    return {
      role: 'Owner',
      permissions: {
        'screenplay.read': true,
        'screenplay.edit': true,
        'scene.create': true,
        'scene.delete': true,
        'character.manage': true,
        'dialogue.edit': true,
        'storyboard.view': true,
        'storyboard.edit': true,
        'analysis.run': true,
        'comments.create': true,
        'production.view': true,
        'production.manage': true,
        'collaborators.invite': false,
        'collaborators.manage': false,
        'screenplay.export': true,
        'security.manage': true
      }
    };
  }
  try {
    const data = await request(`/collaborators/${scriptId}/permissions`);
    if (data && typeof localStorage !== 'undefined') {
      try {
        localStorage.setItem(getUserStorageKey(`perms_${scriptId}`), JSON.stringify(data));
      } catch (_) {}
    }
    return data;
  } catch {
    // Fail closed: never fabricate Owner permissions when verification fails
    return {
      role: null,
      permissions: {},
      permissionLookupFailed: true
    };
  }
}

export async function inviteCollaborator(scriptId, inviteData) {
  if (isLocalMode()) {
    throw new Error(LOCAL_COLLAB_DISABLED_MSG);
  }
  const email = (inviteData.email || '').trim().toLowerCase();
  if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    throw new Error('Please provide a valid email address.');
  }

  // Pre-validate duplicates client-side to protect users on static or offline environments
  const currentMembers = await getCollaborators(scriptId);
  if (currentMembers.some(m => (m.email || '').toLowerCase() === email)) {
    throw new Error('This user is already a collaborator on this screenplay.');
  }

  const currentInvs = await getPendingInvitations(scriptId);
  if (currentInvs.some(i => (i.email || '').toLowerCase() === email && i.status === 'pending')) {
    throw new Error('An active invitation is already pending for this email address.');
  }

  try {
    const data = await request(`/collaborators/${scriptId}/invite`, {
      method: 'POST',
      body: JSON.stringify(inviteData)
    });
    if (data.collaborator) return data.collaborator;
  } catch (err) {
    // If backend returns a deliberate business logic error (e.g. 400 Bad Request), rethrow it
    if (err.message && !err.message.includes('405') && !err.message.includes('404') && !err.message.includes('Failed to fetch') && !err.message.includes('NetworkError')) {
      throw err;
    }
  }

  // Static hosting (GitHub Pages) or offline fallback
  const newInv = {
    id: `inv-${Date.now()}`,
    email,
    role: inviteData.role || 'Editor',
    message: inviteData.message || '',
    token: `inv_${Math.random().toString(36).substring(2, 10)}_${Date.now()}`,
    status: 'pending',
    createdAt: new Date().toISOString(),
    expiresAt: new Date(Date.now() + 7 * 24 * 3600 * 1000).toISOString()
  };

  const invs = JSON.parse(localStorage.getItem(getUserStorageKey(`invitations_${scriptId}`)) || '[]');
  invs.unshift(newInv);
  localStorage.setItem(getUserStorageKey(`invitations_${scriptId}`), JSON.stringify(invs));
  return newInv;
}

export async function getPendingInvitations(scriptId) {
  if (isLocalMode()) return [];
  try {
    const data = await request(`/collaborators/${scriptId}/invitations`);
    if (data.invitations && Array.isArray(data.invitations)) {
      localStorage.setItem(getUserStorageKey(`invitations_${scriptId}`), JSON.stringify(data.invitations));
      return data.invitations;
    }
  } catch {
    // Static / offline fallback
  }

  const saved = localStorage.getItem(getUserStorageKey(`invitations_${scriptId}`));
  if (saved) {
    try {
      const parsed = JSON.parse(saved);
      if (Array.isArray(parsed)) return parsed.filter(i => i.status === 'pending');
    } catch {}
  }
  return [];
}

export async function revokeInvitation(scriptId, inviteId) {
  if (isLocalMode()) throw new Error(LOCAL_COLLAB_DISABLED_MSG);
  try {
    const res = await request(`/collaborators/${scriptId}/invitations/${inviteId}`, {
      method: 'DELETE'
    });
    return res;
  } catch (err) {
    if (err.message && !err.message.includes('405') && !err.message.includes('404') && !err.message.includes('Failed to fetch')) {
      throw err;
    }
  }

  // Local fallback
  const invs = JSON.parse(localStorage.getItem(getUserStorageKey(`invitations_${scriptId}`)) || '[]');
  const updated = invs.filter(i => i.id !== inviteId);
  localStorage.setItem(getUserStorageKey(`invitations_${scriptId}`), JSON.stringify(updated));
  return { success: true };
}

export async function resendInvitation(scriptId, inviteId) {
  if (isLocalMode()) throw new Error(LOCAL_COLLAB_DISABLED_MSG);
  try {
    const res = await request(`/collaborators/${scriptId}/invitations/${inviteId}/resend`, {
      method: 'POST'
    });
    return res.invitation;
  } catch (err) {
    if (err.message && !err.message.includes('405') && !err.message.includes('404') && !err.message.includes('Failed to fetch')) {
      throw err;
    }
  }

  // Local fallback
  const invs = JSON.parse(localStorage.getItem(getUserStorageKey(`invitations_${scriptId}`)) || '[]');
  const inv = invs.find(i => i.id === inviteId);
  if (!inv) throw new Error('Invitation not found.');

  inv.status = 'pending';
  inv.token = `inv_${Math.random().toString(36).substring(2, 10)}_${Date.now()}`;
  inv.createdAt = new Date().toISOString();
  inv.expiresAt = new Date(Date.now() + 7 * 24 * 3600 * 1000).toISOString();
  localStorage.setItem(getUserStorageKey(`invitations_${scriptId}`), JSON.stringify(invs));
  return inv;
}

export async function acceptInvitation(token) {
  if (isLocalMode()) throw new Error(LOCAL_COLLAB_DISABLED_MSG);
  try {
    const res = await request(`/collaborators/invitations/${token}/accept`, {
      method: 'POST'
    });
    return res;
  } catch (err) {
    if (err.message && !err.message.includes('405') && !err.message.includes('404') && !err.message.includes('Failed to fetch')) {
      throw err;
    }
  }

  // Fallback lookup in local storage
  for (let i = 0; i < localStorage.length; i++) {
    const key = localStorage.key(i);
    if (key.startsWith('scriptora_invitations_')) {
      const scriptId = key.replace('scriptora_invitations_', '');
      const invs = JSON.parse(localStorage.getItem(key) || '[]');
      const inv = invs.find(it => it.token === token);
      if (inv) {
        inv.status = 'accepted';
        localStorage.setItem(key, JSON.stringify(invs));

        // Add to collaborators
        const collabs = JSON.parse(localStorage.getItem(getUserStorageKey(`collaborators_${scriptId}`)) || '[]');
        const newCollab = {
          id: `c-${Date.now()}`,
          name: inv.email.split('@')[0],
          email: inv.email,
          initials: inv.email.substring(0, 2).toUpperCase(),
          role: inv.role,
          avatarBg: 'bg-blue-100 text-blue-700',
          status: 'Active',
          added: 'Just now'
        };
        collabs.push(newCollab);
        localStorage.setItem(getUserStorageKey(`collaborators_${scriptId}`), JSON.stringify(collabs));
        return { success: true, scriptId, collaborator: newCollab };
      }
    }
  }
  throw new Error('Invitation not found or expired.');
}

export async function changeCollaboratorRole(scriptId, memberId, newRole) {
  if (isLocalMode()) throw new Error(LOCAL_COLLAB_DISABLED_MSG);
  try {
    const data = await request(`/collaborators/${scriptId}/${memberId}`, {
      method: 'PUT',
      body: JSON.stringify({ role: newRole })
    });
    if (data.collaborator) return data.collaborator;
  } catch (err) {
    if (err.message && !err.message.includes('405') && !err.message.includes('404') && !err.message.includes('Failed to fetch')) {
      throw err;
    }
  }

  // Local fallback
  const collabs = JSON.parse(localStorage.getItem(getUserStorageKey(`collaborators_${scriptId}`)) || '[]');
  const member = collabs.find(c => c.id === memberId);
  if (member) {
    member.role = newRole;
    localStorage.setItem(getUserStorageKey(`collaborators_${scriptId}`), JSON.stringify(collabs));
    return member;
  }
  throw new Error('Collaborator not found.');
}

export async function removeCollaborator(scriptId, memberId) {
  if (isLocalMode()) throw new Error(LOCAL_COLLAB_DISABLED_MSG);
  try {
    const res = await request(`/collaborators/${scriptId}/${memberId}`, {
      method: 'DELETE'
    });
    return res;
  } catch (err) {
    if (err.message && !err.message.includes('405') && !err.message.includes('404') && !err.message.includes('Failed to fetch')) {
      throw err;
    }
  }

  // Local fallback
  const collabs = JSON.parse(localStorage.getItem(getUserStorageKey(`collaborators_${scriptId}`)) || '[]');
  const updated = collabs.filter(c => c.id !== memberId);
  localStorage.setItem(getUserStorageKey(`collaborators_${scriptId}`), JSON.stringify(updated));
  return { success: true };
}

// 6. JOIN CODE & ACCESS REQUEST API
export async function getJoinCodeConfig(scriptId) {
  if (isLocalMode()) {
    return { code: null, status: 'disabled_local', allowedRoles: [] };
  }
  try {
    const data = await request(`/join-code/config/${scriptId}`);
    return data.config;
  } catch {
    return {
      code: 'A7K9-XP42',
      status: 'active',
      allowedRoles: ['Viewer', 'Editor', 'Script Doctor', 'Producer'],
      expiresAt: new Date(Date.now() + 14 * 24 * 3600 * 1000).toISOString()
    };
  }
}

export async function generateJoinCode(scriptId) {
  if (isLocalMode()) throw new Error(LOCAL_COLLAB_DISABLED_MSG);
  try {
    const data = await request(`/join-code/generate/${scriptId}`, {
      method: 'POST'
    });
    return data.joinCode;
  } catch {
    const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
    let p1 = '', p2 = '';
    for (let i = 0; i < 4; i++) p1 += chars[Math.floor(Math.random() * chars.length)];
    for (let i = 0; i < 4; i++) p2 += chars[Math.floor(Math.random() * chars.length)];
    return `${p1}-${p2}`;
  }
}

export async function revokeJoinCode(scriptId) {
  if (isLocalMode()) throw new Error(LOCAL_COLLAB_DISABLED_MSG);
  return await request(`/join-code/revoke/${scriptId}`, {
    method: 'POST'
  });
}

export async function validateJoinCode(code) {
  if (isLocalMode()) throw new Error(LOCAL_COLLAB_DISABLED_MSG);
  return await request('/join-code/validate', {
    method: 'POST',
    body: JSON.stringify({ code })
  });
}

export async function requestJoinAccess(code, requestData) {
  if (isLocalMode()) throw new Error(LOCAL_COLLAB_DISABLED_MSG);
  return await request('/join-code/request-access', {
    method: 'POST',
    body: JSON.stringify({ code, ...requestData })
  });
}

export async function getAccessRequests(scriptId) {
  if (isLocalMode()) return [];
  try {
    const data = await request(`/collaborators/${scriptId}/requests`);
    return data.requests || [];
  } catch {
    return [];
  }
}

export async function approveAccessRequest(scriptId, requestId, assignedRole) {
  if (isLocalMode()) throw new Error(LOCAL_COLLAB_DISABLED_MSG);
  return await request(`/collaborators/${scriptId}/requests/${requestId}/approve`, {
    method: 'POST',
    body: JSON.stringify({ role: assignedRole })
  });
}

export async function rejectAccessRequest(scriptId, requestId) {
  if (isLocalMode()) throw new Error(LOCAL_COLLAB_DISABLED_MSG);
  return await request(`/collaborators/${scriptId}/requests/${requestId}/reject`, {
    method: 'POST'
  });
}

export async function joinWithCode(code) {
  if (isLocalMode()) throw new Error(LOCAL_COLLAB_DISABLED_MSG);
  return await requestJoinAccess(code, { requestedRole: 'Viewer' });
}

// 6b. SECURITY ACTIVITY LOG API
export async function getSecurityActivity(scriptId) {
  if (isLocalMode()) return [];
  try {
    const data = await request(`/collaborators/${scriptId}/security-activity`);
    return data.activity || [];
  } catch {
    return [];
  }
}

// 6c. END-TO-END ENCRYPTION (E2EE) API
export async function getE2EESettings(scriptId) {
  if (isLocalMode()) {
    const saved = await localRepo.getCryptoValue(`e2ee_${scriptId}`, null);
    if (saved) return saved;
    return {
      enabled: false,
      algorithm: 'AES-GCM-256',
      keyVersion: 1,
      keyFingerprint: null,
      lastRotated: null,
      wrappedKeys: {}
    };
  }
  try {
    const data = await request(`/collaborators/${scriptId}/e2ee`);
    if (data?.e2ee) {
      try { localStorage.setItem(getUserStorageKey(`e2ee_${scriptId}`), JSON.stringify(data.e2ee)); } catch {}
      return data.e2ee;
    }
  } catch {}

  const stored = localStorage.getItem(getUserStorageKey(`e2ee_${scriptId}`));
  if (stored) {
    try { return { ...JSON.parse(stored), fromCache: true }; } catch {}
  }

  return {
    enabled: false,
    unknown: true,
    error: true,
    algorithm: 'AES-GCM-256',
    keyVersion: 1,
    keyFingerprint: null,
    lastRotated: null,
    wrappedKeys: {}
  };
}

export async function enableE2EE(scriptId, payload) {
  if (isLocalMode()) {
    const e2ee = {
      enabled: true,
      algorithm: 'AES-GCM-256',
      keyVersion: 1,
      keyFingerprint: payload.keyFingerprint || `sha256-${Date.now()}`,
      lastRotated: new Date().toISOString(),
      wrappedKeys: payload.wrappedKeys || {}
    };
    await localRepo.setCryptoValue(`e2ee_${scriptId}`, e2ee);
    return { success: true, e2ee };
  }
  try {
    const res = await request(`/collaborators/${scriptId}/e2ee/enable`, {
      method: 'POST',
      body: JSON.stringify(payload)
    });
    if (res?.e2ee) {
      try { localStorage.setItem(getUserStorageKey(`e2ee_${scriptId}`), JSON.stringify(res.e2ee)); } catch {}
    }
    return res;
  } catch (err) {
    const e2ee = {
      enabled: true,
      algorithm: 'AES-GCM-256',
      keyVersion: 1,
      keyFingerprint: payload.keyFingerprint || `sha256-${Date.now()}`,
      lastRotated: new Date().toISOString(),
      wrappedKeys: payload.wrappedKeys || {}
    };
    try { localStorage.setItem(getUserStorageKey(`e2ee_${scriptId}`), JSON.stringify(e2ee)); } catch {}
    return { success: true, e2ee };
  }
}

export async function rotateE2EEKey(scriptId, payload) {
  if (isLocalMode()) {
    const prev = (await localRepo.getCryptoValue(`e2ee_${scriptId}`, null)) || {};
    const e2ee = {
      ...prev,
      enabled: true,
      keyVersion: (prev.keyVersion || 1) + 1,
      keyFingerprint: payload.newKeyFingerprint || `sha256-v${(prev.keyVersion || 1) + 1}-${Date.now()}`,
      lastRotated: new Date().toISOString(),
      wrappedKeys: payload.wrappedKeys || prev.wrappedKeys || {}
    };
    await localRepo.setCryptoValue(`e2ee_${scriptId}`, e2ee);
    return { success: true, e2ee };
  }
  try {
    const res = await request(`/collaborators/${scriptId}/e2ee/rotate`, {
      method: 'POST',
      body: JSON.stringify(payload)
    });
    if (res?.e2ee) {
      try { localStorage.setItem(getUserStorageKey(`e2ee_${scriptId}`), JSON.stringify(res.e2ee)); } catch {}
    }
    return res;
  } catch (err) {
    const prev = JSON.parse(localStorage.getItem(getUserStorageKey(`e2ee_${scriptId}`)) || '{}');
    const e2ee = {
      ...prev,
      enabled: true,
      keyVersion: (prev.keyVersion || 1) + 1,
      keyFingerprint: payload.newKeyFingerprint || `sha256-v${(prev.keyVersion || 1) + 1}-${Date.now()}`,
      lastRotated: new Date().toISOString(),
      wrappedKeys: payload.wrappedKeys || prev.wrappedKeys || {}
    };
    try { localStorage.setItem(getUserStorageKey(`e2ee_${scriptId}`), JSON.stringify(e2ee)); } catch {}
    return { success: true, e2ee };
  }
}

export async function disableE2EE(scriptId) {
  if (isLocalMode()) {
    const prev = (await localRepo.getCryptoValue(`e2ee_${scriptId}`, null)) || {};
    const e2ee = {
      ...prev,
      enabled: false,
      disabledAt: new Date().toISOString()
    };
    await localRepo.setCryptoValue(`e2ee_${scriptId}`, e2ee);
    return { success: true, e2ee };
  }
  try {
    const res = await request(`/collaborators/${scriptId}/e2ee/disable`, {
      method: 'POST'
    });
    if (res?.e2ee) {
      try { localStorage.setItem(getUserStorageKey(`e2ee_${scriptId}`), JSON.stringify(res.e2ee)); } catch {}
    }
    return res;
  } catch (err) {
    const prev = JSON.parse(localStorage.getItem(getUserStorageKey(`e2ee_${scriptId}`)) || '{}');
    const e2ee = {
      ...prev,
      enabled: false,
      disabledAt: new Date().toISOString()
    };
    try { localStorage.setItem(getUserStorageKey(`e2ee_${scriptId}`), JSON.stringify(e2ee)); } catch {}
    return { success: true, e2ee };
  }
}

export async function registerUserPublicKey(publicKeyJwk) {
  if (isLocalMode()) return { success: false, localOnly: true };
  return await request('/e2ee/public-key', {
    method: 'POST',
    body: JSON.stringify({ publicKeyJwk })
  });
}

export async function getUserPublicKey(email) {
  if (isLocalMode()) return null;
  try {
    const data = await request(`/e2ee/public-key/${encodeURIComponent(email)}`);
    return data.keyRecord;
  } catch {
    return null;
  }
}

// 7. NOTIFICATIONS API
export async function getNotifications() {
  if (isLocalMode()) {
    return await localRepo.getNotifications();
  }
  try {
    const data = await request('/notifications', { skipDedup: true });
    const list = Array.isArray(data?.notifications) ? data.notifications : [];
    const unreadCount = typeof data?.unreadCount === 'number'
      ? data.unreadCount
      : list.filter(n => !n.read && n.unread !== false).length;
    return { notifications: list, unreadCount };
  } catch (err) {
    return {
      notifications: [],
      unreadCount: 0,
      error: err?.message || 'Unable to load notifications'
    };
  }
}

export async function markNotificationRead(id) {
  if (isLocalMode()) {
    return await localRepo.markNotificationRead(id);
  }
  return await request(`/notifications/${encodeURIComponent(id)}/read`, { method: 'PUT' });
}

export async function markAllNotificationsRead() {
  if (isLocalMode()) {
    return await localRepo.markAllNotificationsRead();
  }
  return await request('/notifications/read-all', { method: 'PUT' });
}

export async function getTrashedNotifications() {
  if (isLocalMode()) return { notifications: [] };
  return await request('/notifications/trash', { skipDedup: true });
}

export async function trashNotifications(ids) {
  if (isLocalMode()) return { success: true, moved: 0 };
  return await request('/notifications/trash', {
    method: 'POST',
    body: JSON.stringify({ ids: Array.isArray(ids) ? ids : [ids] })
  });
}

export async function restoreTrashedNotifications(ids) {
  if (isLocalMode()) return { success: true, restored: 0 };
  return await request('/notifications/trash/restore', {
    method: 'POST',
    body: JSON.stringify({ ids: Array.isArray(ids) ? ids : [ids] })
  });
}

export async function permanentlyDeleteTrashedNotifications(ids) {
  if (isLocalMode()) return { success: true, deleted: 0 };
  return await request('/notifications/trash/delete', {
    method: 'POST',
    body: JSON.stringify({ ids: Array.isArray(ids) ? ids : [ids] })
  });
}

export async function softDeleteNotification(id) {
  if (isLocalMode()) return { success: true };
  return await request(`/notifications/${encodeURIComponent(id)}`, { method: 'DELETE' });
}

export async function getUnreadNotificationCount() {
  const data = await getNotifications();
  return Number(data?.unreadCount) || 0;
}

// 8. PROFILE & SETTINGS API
export async function getProfile() {
  if (isLocalMode()) {
    return await localRepo.getProfile();
  }
  try {
    const data = await request('/profile');
    return data.profile;
  } catch {
    return await getCurrentUser();
  }
}

export async function updateProfile(updates) {
  if (isLocalMode()) {
    const current = (await localRepo.getProfile()) || {
      id: localRepo.getInstallationId() || getInstallationIdSync(),
      name: 'Local Writer',
      role: 'Screenwriter & Director',
      mode: 'local'
    };
    const updated = { ...current, ...updates };
    if (updates.name) {
      const parts = updates.name.trim().split(/\s+/);
      updated.initials = ((parts[0]?.[0] || 'A') + (parts[1]?.[0] || '')).toUpperCase();
      updated.displayName = updates.name;
    }
    return await localRepo.saveProfile(updated);
  }
  try {
    const data = await request('/profile', {
      method: 'PUT',
      body: JSON.stringify(updates)
    });
    localStorage.setItem('scriptora_user', JSON.stringify(data.profile));
    return data.profile;
  } catch {
    const current = await getCurrentUser() || {};
    const updated = { ...current, ...updates };
    if (updates.name) {
      const parts = updates.name.trim().split(/\s+/);
      updated.initials = ((parts[0]?.[0] || 'A') + (parts[1]?.[0] || '')).toUpperCase();
      updated.displayName = updates.name;
    }
    localStorage.setItem('scriptora_user', JSON.stringify(updated));
    return updated;
  }
}

export async function getSettings() {
  if (isLocalMode()) {
    return await localRepo.getSettings();
  }
  try {
    const data = await request('/settings');
    return data.settings;
  } catch {
    const saved = localStorage.getItem(getUserStorageKey('settings'));
    if (saved) return JSON.parse(saved);
    return {
      editor: {
        autoSceneHeading: true,
        autoCharacter: true,
        autoTransition: true,
        enterAfterAction: true,
        tabAfterAction: true,
        autoCapitalize: true,
        continueDialogue: true,
        showSceneNumbers: true,
        lockSceneNumbers: false,
        fontSize: "Courier Prime 12pt",
        lineSpacing: "1.5 line",
        focusMode: false
      },
      language: "English (US)",
      appearance: "Light",
      notifications: {
        collaborationInvites: true,
        collaborationEdits: true,
        mentions: true,
        versionMilestones: true
      },
      intelligence: {
        querySuggestions: true,
        analysisSuggestions: true
      }
    };
  }
}

export async function updateSettings(updates) {
  if (isLocalMode()) {
    return await localRepo.saveSettings(updates);
  }
  try {
    const data = await request('/settings', {
      method: 'PUT',
      body: JSON.stringify(updates)
    });
    localStorage.setItem(getUserStorageKey('settings'), JSON.stringify(data.settings));
    return data.settings;
  } catch {
    const current = await getSettings();
    const merged = { ...current, ...updates };
    localStorage.setItem(getUserStorageKey('settings'), JSON.stringify(merged));
    return merged;
  }
}

// 9. INTELLIGENCE API
export async function getIntelligenceContext(scriptId) {
  if (isLocalMode()) {
    const rec = await localRepo.getIntelligenceRecord(scriptId);
    return rec.context;
  }
  try {
    const data = await request(`/intelligence/${scriptId}/context`);
    return data.context;
  } catch {
    return {
      format: "Feature",
      industry: "International / Hollywood",
      plannedDuration: "01:36:00",
      hours: 1,
      minutes: 36,
      seconds: 0
    };
  }
}

export async function updateIntelligenceContext(scriptId, context) {
  if (isLocalMode()) {
    return await localRepo.saveIntelligenceContext(scriptId, context);
  }
  try {
    const data = await request(`/intelligence/${scriptId}/context`, {
      method: 'PUT',
      body: JSON.stringify(context)
    });
    return data.context;
  } catch {
    return context;
  }
}

async function computeClientFallbackAnalysis(scriptId) {
  let script = null;
  let screenplay = null;
  try { script = await getScript(scriptId); } catch (_) {}
  try {
    const cachedSp = localStorage.getItem(getUserStorageKey(`screenplay_${scriptId}`));
    if (cachedSp) screenplay = JSON.parse(cachedSp);
  } catch (_) {}
  if (!screenplay) {
    try { screenplay = await getScreenplay(scriptId); } catch (_) {}
  }
  const analysis = analyzeScreenplayDeterministic(screenplay, {
    script,
    context: script?.context || null
  });
  return {
    ...analysis,
    cached: false,
    offlineFallback: true,
    context: script?.context || null,
    logline: script?.logline || '',
    synopsis: script?.synopsis || ''
  };
}

export async function getIntelligenceAnalysis(scriptId) {
  if (!scriptId) return null;
  if (isLocalMode()) {
    return await localRepo.getOrComputeLocalAnalysis(scriptId);
  }
  // Check content hash cache before making redundant network calls or if offline
  let cachedSp = null;
  try {
    const raw = localStorage.getItem(getUserStorageKey(`screenplay_${scriptId}`));
    if (raw) cachedSp = JSON.parse(raw);
  } catch (_) {}
  const localHash = cachedSp ? computeScreenplayHashSync(cachedSp) : null;

  try {
    const data = await request(`/intelligence/${scriptId}/analysis`);
    if (data && data.analysisVersion) {
      if (localHash && data.contentSha256 && localHash !== data.contentSha256 && cachedSp) {
        // Newer local screenplay changes exist on device: compute on local unsynced screenplay rather than returning stale server analysis
        return await computeClientFallbackAnalysis(scriptId);
      }
      try {
        localStorage.setItem(getUserStorageKey(`intel_analysis_${scriptId}`), JSON.stringify(data));
      } catch (_) {}
      return data;
    }
  } catch (_) {}

  // Offline or transient cloud failure fallback: compute deterministically from locally cached screenplay
  const fallback = await computeClientFallbackAnalysis(scriptId);
  try {
    const cachedIntel = localStorage.getItem(getUserStorageKey(`intel_analysis_${scriptId}`));
    if (cachedIntel) {
      const parsed = JSON.parse(cachedIntel);
      if (parsed && parsed.contentSha256 === fallback.contentSha256) {
        return { ...parsed, cached: true, offlineFallback: true };
      }
    }
  } catch (_) {}
  return fallback;
}

export async function analyzeIntelligence(scriptId, { screenplay = null, force = false } = {}) {
  if (!scriptId) return null;
  if (isLocalMode()) {
    return await localRepo.getOrComputeLocalAnalysis(scriptId, { force });
  }
  try {
    const data = await request(`/intelligence/${scriptId}/analyze`, {
      method: 'POST',
      body: JSON.stringify({ screenplay, force })
    });
    if (data) {
      try {
        localStorage.setItem(getUserStorageKey(`intel_analysis_${scriptId}`), JSON.stringify(data));
      } catch (_) {}
      return data;
    }
  } catch (_) {}
  return await computeClientFallbackAnalysis(scriptId);
}

export async function lintScreenplay(scriptId, { format = 'auto', content = null } = {}) {
  if (isLocalMode()) {
    const screenplay = await localRepo.getScreenplay(scriptId);
    const text = typeof content === 'string' ? content : screenplayToFountainText(screenplay);
    const fmt = format === 'auto' ? (text.trimStart().startsWith('<') ? 'fdx' : 'fountain') : format;
    const parseResult = parseScreenplay(text, fmt);
    const diagnostics = lintScreenplayRules(text, parseResult, fmt);
    return {
      scriptId,
      format: fmt,
      engineVersion: 'p2-fountain-fdx-js-1.0.0',
      provenance: 'ds_27_screenplay_format_conventions (CC0-1.0)',
      parseStatus: parseResult.parse_status,
      elements: parseResult.elements,
      elementSequence: parseResult.element_sequence,
      diagnostics
    };
  }
  try {
    return await request(`/screenplay/${scriptId}/lint`, {
      method: 'POST',
      body: JSON.stringify({ format, content })
    });
  } catch (_) {
    const fallback = await computeClientFallbackAnalysis(scriptId);
    return fallback.formatting;
  }
}

export async function generateIntelligenceBrief(scriptId, type = 'logline', { regenerate = false } = {}) {
  if (!scriptId) {
    return { source: 'missing_script', aiGenerated: false, available: false, text: 'Select a screenplay first.' };
  }
  const unavailable = {
    source: 'unavailable',
    aiGenerated: false,
    available: false,
    text: 'AI generation is currently unavailable. Please check the AI provider configuration.'
  };
  if (isLocalMode()) {
    return unavailable;
  }
  try {
    const data = await request(`/intelligence/${scriptId}/brief`, {
      method: 'POST',
      body: JSON.stringify({ type, regenerate })
    });
    if (data && typeof data.text === 'string') return data;
  } catch (_) {}
  return unavailable;
}

export async function saveIntelligenceBrief(scriptId, type = 'logline', text = '') {
  if (!scriptId) return null;
  const field = type === 'synopsis' ? 'synopsis' : 'logline';
  try {
    if (!isLocalMode()) {
      const data = await request(`/intelligence/${scriptId}/brief`, {
        method: 'PUT',
        body: JSON.stringify({ type: field, text })
      });
      if (data?.text !== undefined) {
        const s = store.state.scripts?.find(sc => sc.id === scriptId);
        if (s) s[field] = data.text;
        return data;
      }
    }
  } catch (_) {}
  const s = store.state.scripts?.find(sc => sc.id === scriptId);
  if (s) s[field] = String(text || '').trim();
  return { type: field, text: String(text || '').trim(), localOnly: true };
}

export async function fetchModuleInsight(scriptId, moduleKey) {
  if (!scriptId || !moduleKey) {
    return {
      available: false,
      reason: 'missing_script',
      text: 'Select a screenplay first before running this analysis.'
    };
  }
  if (isLocalMode()) {
    return {
      available: false,
      reason: 'local_mode',
      analysis_type: 'llm_assisted_interpretation',
      ml_scoring_available: false,
      text: 'External AI analysis requires a cloud-connected screenplay and explicit consent. Your Local Workspace screenplay stays on this device and was not uploaded.'
    };
  }
  try {
    const data = await request(`/intelligence/${scriptId}/module-insight`, {
      method: 'POST',
      body: JSON.stringify({ module: moduleKey })
    });
    if (data && typeof data === 'object') return data;
  } catch (err) {
    const status = err?.status || null;
    if (status === 401 || status === 403) {
      return {
        available: false,
        reason: `http_auth_${status}`,
        text: 'Please sign in with access to this screenplay to run AI analysis.'
      };
    }
    if (status === 429) {
      const out = {
        available: false,
        reason: 'provider_rate_limited',
        text: 'The AI service is temporarily busy. Please wait a moment and try again.'
      };
      if (typeof err?.retryAfterMs === 'number' && Number.isFinite(err.retryAfterMs)) {
        out.retryAfterMs = err.retryAfterMs;
      }
      return out;
    }
    const netOut = {
      available: false,
      reason: 'provider_network_error',
      text: 'Could not reach the AI analysis service right now. Check your connection and try again.'
    };
    if (typeof err?.retryAfterMs === 'number' && Number.isFinite(err.retryAfterMs)) {
      netOut.retryAfterMs = err.retryAfterMs;
    }
    return netOut;
  }
  return { available: false, reason: 'unexpected_response', text: 'AI analysis is currently unavailable.' };
}

export async function fetchContinuityAudit(scriptId) {
  if (!scriptId) return { available: false, reason: 'missing_script', findings: [] };
  if (isLocalMode()) {
    return { available: false, reason: 'local_mode', findings: [], summary: 'Contextual AI continuity audit requires a cloud-connected screenplay.' };
  }
  try {
    const data = await request(`/intelligence/${scriptId}/continuity-audit`, { method: 'POST', body: JSON.stringify({}) });
    if (data && typeof data === 'object') return data;
  } catch (err) {
    return { available: false, reason: 'provider_network_error', findings: [], summary: err?.message || 'Contextual AI continuity audit is currently unavailable.' };
  }
  return { available: false, reason: 'unexpected_response', findings: [] };
}

export async function fetchDialogueAudit(scriptId) {
  if (!scriptId) return { available: false, reason: 'missing_script', findings: [] };
  if (isLocalMode()) {
    return { available: false, reason: 'local_mode', findings: [], answer_summary: 'Contextual AI dialogue audit requires a cloud-connected screenplay.' };
  }
  try {
    const data = await request(`/intelligence/${scriptId}/dialogue-audit`, { method: 'POST', body: JSON.stringify({}) });
    if (data && typeof data === 'object') return data;
  } catch (err) {
    return { available: false, reason: 'provider_network_error', findings: [], answer_summary: err?.message || 'Contextual AI dialogue audit is currently unavailable.' };
  }
  return { available: false, reason: 'unexpected_response', findings: [] };
}

export async function fetchModuleSolution(scriptId, { module, limitationId, limitationText, targetSceneId = null, targetSceneNumber = null, targetBlockId = null, evidenceQuote = null }) {
  if (!scriptId || !module) return { available: false, reason: 'missing_script', text: 'Select a screenplay first.' };
  if (isLocalMode()) {
    return { available: false, reason: 'local_mode', text: 'External AI solutions require a cloud-connected screenplay.' };
  }
  try {
    const data = await request(`/intelligence/${scriptId}/module-solution`, {
      method: 'POST',
      body: JSON.stringify({ module, limitationId, limitationText, targetSceneId, targetSceneNumber, targetBlockId, evidenceQuote })
    });
    if (data && typeof data === 'object') return data;
  } catch (err) {
    return { available: false, reason: 'provider_network_error', text: err?.message || 'Could not reach the AI solution service.' };
  }
  return { available: false, reason: 'unexpected_response', text: 'Could not generate a grounded solution right now.' };
}

export async function fetchProductionConstraints(scriptId, revisionHash = null) {
  if (!scriptId || isLocalMode()) return { configured: false, constraints: null, local_only: true };
  const qs = revisionHash ? `?revisionHash=${encodeURIComponent(revisionHash)}` : '';
  return request(`/production/${scriptId}/constraints${qs}`, { method: 'GET' });
}

export async function saveProductionConstraintsRemote(scriptId, payload) {
  if (!scriptId || isLocalMode()) return { saved: false, local_only: true };
  return request(`/production/${scriptId}/constraints`, {
    method: 'PUT',
    body: JSON.stringify(payload || {}),
  });
}

export async function fetchDeletedProductionEvidence(scriptId, revisionHash = null) {
  if (!scriptId || isLocalMode()) return { deletedIds: [], items: [], local_only: true };
  const qs = revisionHash ? `?revisionHash=${encodeURIComponent(revisionHash)}` : '';
  return request(`/production/${scriptId}/evidence-deletions${qs}`, { method: 'GET' });
}

export async function deleteProductionEvidenceRemote(scriptId, evidenceIds, { revisionHash = null, elementsById = {} } = {}) {
  if (!scriptId || isLocalMode()) return { deletedCount: 0, local_only: true };
  return request(`/production/${scriptId}/breakdown/delete-evidence`, {
    method: 'POST',
    body: JSON.stringify({ evidenceIds, revisionHash, elementsById }),
  });
}

export async function fetchAiCacheSummary(scriptId) {
  if (!scriptId || isLocalMode()) return null;
  try {
    const data = await request(`/intelligence/${scriptId}/ai-cache-summary`, { method: 'GET' });
    return data && typeof data === 'object' ? data : null;
  } catch {
    return null;
  }
}

export async function autoExtractProductionBreakdown(scriptId, { apply = true, screenplay = null } = {}) {
  if (!scriptId) return { items: [], addedCount: 0 };
  if (isLocalMode()) {
    return await localRepo.autoExtractLocalBreakdown(scriptId, { apply, screenplayOverride: screenplay });
  }
  try {
    const data = await request(`/production/${scriptId}/auto-breakdown`, {
      method: 'POST',
      body: JSON.stringify({ apply, screenplay })
    });
    if (data?.breakdown) {
      localStorage.setItem(getUserStorageKey(`prod_breakdown_${scriptId}`), JSON.stringify(data.breakdown));
    }
    return data;
  } catch (err) {
    throw err;
  }
}

export async function queryIntelligence(query, scriptId) {
  if (isLocalMode()) {
    const res = await localRepo.queryLocalIntelligence(query, scriptId);
    return res.answer;
  }
  try {
    const data = await request('/intelligence/query', {
      method: 'POST',
      body: JSON.stringify({ query, scriptId })
    });
    return data.answer;
  } catch {
    const analysis = await computeClientFallbackAnalysis(scriptId);
    let cachedSp = null;
    try {
      const raw = localStorage.getItem(getUserStorageKey(`screenplay_${scriptId}`));
      if (raw) cachedSp = JSON.parse(raw);
    } catch (_) {}
    const breakdown = cachedSp ? extractProductionBreakdownDeterministic(cachedSp, scriptId) : null;
    return answerQueryDeterministic(query, analysis, breakdown);
  }
}

// =========================================================================
// 8. PRE-PRODUCTION FOUNDATIONAL DATA ARCHITECTURE & OPERATIONS
// =========================================================================

export async function getProductionWorkspace(scriptId) {
  if (!scriptId) return null;
  if (isLocalMode()) {
    return await localRepo.getProductionWorkspace(scriptId);
  }
  try {
    const data = await request(`/production/${scriptId}`);
    if (data?.workspace) {
      localStorage.setItem(getUserStorageKey(`prod_ws_${scriptId}`), JSON.stringify(data.workspace));
      return data.workspace;
    }
  } catch (e) {
    // offline fallback
  }

  const cached = localStorage.getItem(getUserStorageKey(`prod_ws_${scriptId}`));
  if (cached) {
    try { return JSON.parse(cached); } catch (_) {}
  }

  const script = await getScript(scriptId);
  if (!script) return null;
  const defaultWs = {
    id: `prod-ws-${scriptId}`,
    projectId: script.projectId || `proj-${scriptId}`,
    projectName: script.title,
    scriptId: scriptId,
    screenplayTitle: script.title,
    pinnedSourceVersion: script.draft || "Draft 1.0",
    pinnedSourceVersionHash: `v1.0-${scriptId}`,
    pinnedTimestamp: "Just now",
    currentScriptDraft: script.draft || "Draft 1.0",
    isStale: false,
    mode: localStorage.getItem(getUserStorageKey('prod_mode')) || 'simple',
    userRole: localStorage.getItem(getUserStorageKey('prod_role')) || 'Owner',
    roles: ["Owner", "Director", "Assistant Director", "Production", "Department Member", "Viewer"],
    stats: {
      totalScenes: 0,
      breakdownElements: 0,
      callSheetsCount: 0,
      shootingDays: 0,
      pendingProposals: 0,
      completedApprovals: 0
    },
    updatedAt: new Date().toISOString()
  };
  localStorage.setItem(getUserStorageKey(`prod_ws_${scriptId}`), JSON.stringify(defaultWs));
  return defaultWs;
}

export async function updateProductionWorkspace(scriptId, updates) {
  if (isLocalMode()) {
    return await localRepo.updateProductionWorkspace(scriptId, updates);
  }
  try {
    const data = await request(`/production/${scriptId}`, {
      method: 'PUT',
      body: JSON.stringify(updates)
    });
    if (data?.workspace) {
      localStorage.setItem(getUserStorageKey(`prod_ws_${scriptId}`), JSON.stringify(data.workspace));
      return data.workspace;
    }
  } catch (e) {}

  const current = await getProductionWorkspace(scriptId);
  if (!current) return updates;
  const updated = { ...current, ...updates, updatedAt: new Date().toISOString() };
  localStorage.setItem(getUserStorageKey(`prod_ws_${scriptId}`), JSON.stringify(updated));
  return updated;
}

export async function pinProductionSourceVersion(scriptId, newVersion) {
  if (isLocalMode()) {
    return await localRepo.updateProductionWorkspace(scriptId, {
      pinnedSourceVersion: newVersion,
      pinnedTimestamp: 'Just now',
      isStale: false
    });
  }
  try {
    const data = await request(`/production/${scriptId}/pin`, {
      method: 'POST',
      body: JSON.stringify({ version: newVersion })
    });
    if (data?.workspace) {
      localStorage.setItem(getUserStorageKey(`prod_ws_${scriptId}`), JSON.stringify(data.workspace));
      return data.workspace;
    }
  } catch (e) {}

  const current = await getProductionWorkspace(scriptId);
  if (!current) return null;
  current.pinnedSourceVersion = newVersion;
  current.pinnedTimestamp = "Just now";
  current.isStale = false;
  localStorage.setItem(getUserStorageKey(`prod_ws_${scriptId}`), JSON.stringify(current));
  return current;
}

export async function getProductionResources(scriptId, category = null) {
  if (!scriptId) return [];
  if (isLocalMode()) {
    const list = await localRepo.getProductionSection(scriptId, 'resources', []);
    if (category && category !== 'all') {
      return list.filter(r => (r.category || '').toLowerCase() === category.toLowerCase());
    }
    return list;
  }
  try {
    const url = `/production/${scriptId}/resources${category ? `?category=${encodeURIComponent(category)}` : ''}`;
    const data = await request(url);
    if (data?.resources) {
      localStorage.setItem(getUserStorageKey(`prod_res_${scriptId}`), JSON.stringify(data.resources));
      return data.resources;
    }
  } catch (e) {}

  const cached = localStorage.getItem(getUserStorageKey(`prod_res_${scriptId}`));
  if (cached) {
    try {
      const list = JSON.parse(cached);
      if (category && category !== 'all') {
        return list.filter(r => r.category.toLowerCase() === category.toLowerCase());
      }
      return list;
    } catch (_) {}
  }

  return [];
}

export async function getProductionDocuments(scriptId) {
  if (!scriptId) return [];
  if (isLocalMode()) {
    return await localRepo.getProductionSection(scriptId, 'documents', []);
  }
  try {
    const data = await request(`/production/${scriptId}/documents`);
    if (data?.documents) {
      localStorage.setItem(getUserStorageKey(`prod_docs_${scriptId}`), JSON.stringify(data.documents));
      return data.documents;
    }
  } catch (e) {}

  const cached = localStorage.getItem(getUserStorageKey(`prod_docs_${scriptId}`));
  if (cached) {
    try { return JSON.parse(cached); } catch (_) {}
  }

  return [];
}

export async function getProductionProposals(scriptId) {
  if (!scriptId) return [];
  if (isLocalMode()) {
    return await localRepo.getProductionSection(scriptId, 'proposals', []);
  }
  try {
    const data = await request(`/production/${scriptId}/proposals`);
    if (data?.proposals) {
      localStorage.setItem(getUserStorageKey(`prod_props_${scriptId}`), JSON.stringify(data.proposals));
      return data.proposals;
    }
  } catch (e) {}

  const cached = localStorage.getItem(getUserStorageKey(`prod_props_${scriptId}`));
  if (cached) {
    try { return JSON.parse(cached); } catch (_) {}
  }

  return [];
}

export async function submitProductionProposal(scriptId, proposal) {
  if (isLocalMode()) {
    const list = await localRepo.getProductionSection(scriptId, 'proposals', []);
    const newProp = {
      id: `prop-${Date.now()}`,
      scriptId,
      sourceVersion: proposal.sourceVersion || 'Draft 1.0',
      title: proposal.title || 'Production Schedule Change',
      description: proposal.description || '',
      category: proposal.category || 'General',
      submittedBy: proposal.submittedBy || localRepo.getCachedProfile()?.name || 'Local Writer',
      submitterRole: proposal.submitterRole || 'Owner',
      status: 'Awaiting review',
      impact: proposal.impact || 'Requires schedule adjustment',
      createdAt: new Date().toISOString()
    };
    await localRepo.saveProductionSection(scriptId, 'proposals', [newProp, ...list]);
    return newProp;
  }
  try {
    const data = await request(`/production/${scriptId}/proposals`, {
      method: 'POST',
      body: JSON.stringify(proposal)
    });
    if (data?.proposal) {
      const list = await getProductionProposals(scriptId);
      list.unshift(data.proposal);
      localStorage.setItem(getUserStorageKey(`prod_props_${scriptId}`), JSON.stringify(list));
      return data.proposal;
    }
  } catch (e) {}

  const list = await getProductionProposals(scriptId);
  const newProp = {
    id: `prop-${Date.now()}`,
    scriptId,
    sourceVersion: proposal.sourceVersion || "Draft 1.0",
    title: proposal.title || "Production Schedule Change",
    description: proposal.description || "",
    category: proposal.category || "General",
    submittedBy: proposal.submittedBy || "Collaborator",
    submitterRole: proposal.submitterRole || "Director",
    status: "Awaiting review",
    impact: proposal.impact || "Requires schedule adjustment",
    createdAt: new Date().toISOString()
  };
  list.unshift(newProp);
  localStorage.setItem(getUserStorageKey(`prod_props_${scriptId}`), JSON.stringify(list));
  return newProp;
}

export async function reviewProductionProposal(scriptId, proposalId, action, reviewNotes = '') {
  if (isLocalMode()) {
    const list = await localRepo.getProductionSection(scriptId, 'proposals', []);
    const prop = list.find(p => p.id === proposalId);
    if (prop) {
      prop.status = action === 'accept' ? 'Accepted' : (action === 'reject' ? 'Rejected' : 'Conflict');
      prop.resolvedAt = new Date().toISOString();
      prop.resolutionNotes = reviewNotes || (action === 'accept' ? 'Accepted locally' : 'Declined locally');
      await localRepo.saveProductionSection(scriptId, 'proposals', list);
    }
    return prop;
  }
  try {
    const data = await request(`/production/${scriptId}/proposals/${proposalId}/review`, {
      method: 'POST',
      body: JSON.stringify({ action, notes: reviewNotes })
    });
    if (data?.proposal) {
      const list = await getProductionProposals(scriptId);
      const idx = list.findIndex(p => p.id === proposalId);
      if (idx !== -1) list[idx] = data.proposal;
      localStorage.setItem(getUserStorageKey(`prod_props_${scriptId}`), JSON.stringify(list));
      return data.proposal;
    }
  } catch (e) {}

  const list = await getProductionProposals(scriptId);
  const prop = list.find(p => p.id === proposalId);
  if (prop) {
    prop.status = action === 'accept' ? 'Accepted' : (action === 'reject' ? 'Rejected' : 'Conflict');
    prop.resolvedAt = new Date().toISOString();
    prop.resolutionNotes = reviewNotes || (action === 'accept' ? 'Accepted by Owner' : 'Declined during review');
    localStorage.setItem(getUserStorageKey(`prod_props_${scriptId}`), JSON.stringify(list));
  }
  return prop;
}

export async function getProductionAuditTrail(scriptId) {
  if (!scriptId) return [];
  if (isLocalMode()) {
    return await localRepo.getProductionSection(scriptId, 'audit', []);
  }
  try {
    const data = await request(`/production/${scriptId}/audit`);
    if (data?.auditTrail) {
      localStorage.setItem(getUserStorageKey(`prod_audit_${scriptId}`), JSON.stringify(data.auditTrail));
      return data.auditTrail;
    }
  } catch (e) {}

  const cached = localStorage.getItem(getUserStorageKey(`prod_audit_${scriptId}`));
  if (cached) {
    try { return JSON.parse(cached); } catch (_) {}
  }

  return [];
}

// =========================================================================
// 9. CORE PRE-PRODUCTION WORKFLOWS API CLIENT METHODS
// =========================================================================

export async function getProductionScenes(scriptId) {
  if (!scriptId) return [];
  if (isLocalMode()) {
    return await localRepo.getProductionScenes(scriptId);
  }
  try {
    const data = await request(`/production/${scriptId}/scenes`);
    if (data?.scenes) {
      localStorage.setItem(getUserStorageKey(`prod_scenes_${scriptId}`), JSON.stringify(data.scenes));
      return data.scenes;
    }
  } catch (e) {}

  const cached = localStorage.getItem(getUserStorageKey(`prod_scenes_${scriptId}`));
  if (cached) {
    try { return JSON.parse(cached); } catch (_) {}
  }

  return [];
}

export async function getProductionScene(scriptId, sceneId) {
  if (isLocalMode()) {
    const scenes = await localRepo.getProductionScenes(scriptId);
    const scene = scenes.find(s => s.id === sceneId || String(s.sceneNumber) === String(sceneId));
    if (!scene) return null;
    const breakdown = await getProductionBreakdown(scriptId);
    const elements = breakdown.filter(b => b.sceneId === scene.id || b.sceneNumber === scene.sceneNumber || (Array.isArray(b.scenes) && b.scenes.includes(scene.sceneNumber)));
    return { ...scene, elements };
  }
  try {
    const data = await request(`/production/${scriptId}/scenes/${sceneId}`);
    if (data?.scene) return data.scene;
  } catch (e) {}

  const scenes = await getProductionScenes(scriptId);
  const scene = scenes.find(s => s.id === sceneId || String(s.sceneNumber) === String(sceneId));
  if (!scene) return null;
  const breakdown = await getProductionBreakdown(scriptId);
  const elements = breakdown.filter(b => b.sceneId === scene.id || b.sceneNumber === scene.sceneNumber || (Array.isArray(b.scenes) && b.scenes.includes(scene.sceneNumber)));
  return { ...scene, elements };
}

export async function updateProductionScene(scriptId, sceneId, updates) {
  if (isLocalMode()) {
    return await localRepo.updateProductionScene(scriptId, sceneId, updates);
  }
  try {
    const data = await request(`/production/${scriptId}/scenes/${sceneId}`, {
      method: 'PUT',
      body: JSON.stringify(updates)
    });
    if (data?.scene) return data.scene;
  } catch (e) {}

  const scenes = await getProductionScenes(scriptId);
  const scene = scenes.find(s => s.id === sceneId || String(s.sceneNumber) === String(sceneId));
  if (scene) {
    Object.assign(scene, updates);
    localStorage.setItem(getUserStorageKey(`prod_scenes_${scriptId}`), JSON.stringify(scenes));
    return scene;
  }
  return updates;
}

export async function getProductionBreakdown(scriptId, category = null, scene = null) {
  if (!scriptId) return [];
  if (isLocalMode()) {
    let list = await localRepo.getProductionSection(scriptId, 'breakdown', []);
    if (category && category !== 'all') {
      list = list.filter(b => (b.category || '').toLowerCase() === category.toLowerCase());
    }
    if (scene && scene !== 'all') {
      const sceneNum = Number(String(scene).replace('scene-', ''));
      list = list.filter(b => b.sceneId === scene || String(b.sceneNumber) === String(scene) || (Array.isArray(b.scenes) && b.scenes.includes(sceneNum)) || b.sceneNumber === sceneNum);
    }
    return list;
  }
  try {
    const query = new URLSearchParams();
    if (category) query.set('category', category);
    if (scene) query.set('scene', scene);
    const qs = query.toString() ? `?${query.toString()}` : '';
    const data = await request(`/production/${scriptId}/breakdown${qs}`);
    if (data?.breakdown) {
      localStorage.setItem(getUserStorageKey(`prod_breakdown_${scriptId}`), JSON.stringify(data.breakdown));
      return data.breakdown;
    }
  } catch (e) {}

  const cached = localStorage.getItem(getUserStorageKey(`prod_breakdown_${scriptId}`));
  let list = [];
  if (cached) {
    try { list = JSON.parse(cached); } catch (_) {}
  }

  if (category && category !== 'all') {
    list = list.filter(b => b.category.toLowerCase() === category.toLowerCase());
  }
  if (scene && scene !== 'all') {
    const sceneNum = Number(String(scene).replace('scene-', ''));
    list = list.filter(b => b.sceneId === scene || String(b.sceneNumber) === String(scene) || (Array.isArray(b.scenes) && b.scenes.includes(sceneNum)) || b.sceneNumber === sceneNum);
  }
  return list;
}

export async function updateBreakdownItem(scriptId, itemId, updates) {
  if (isLocalMode()) {
    const list = await localRepo.getProductionSection(scriptId, 'breakdown', []);
    const item = list.find(b => b.id === itemId);
    if (item) {
      const ownerLabel = (localRepo.getCachedProfile()?.name || 'Local Writer') + ' (Owner)';
      if ((updates.name && updates.name !== item.name) || (updates.description && updates.description !== item.description)) {
        item.userCorrection = {
          previousName: item.name,
          previousDesc: item.description,
          correctedBy: ownerLabel,
          correctedAt: new Date().toISOString()
        };
      }
      Object.assign(item, updates);
      if (updates.status === 'Confirmed') {
        item.isHumanConfirmed = true;
        item.confirmedBy = ownerLabel;
        item.confirmedAt = new Date().toISOString();
      } else if (updates.status === 'Needs Review') {
        item.isHumanConfirmed = false;
      }
      await localRepo.saveProductionSection(scriptId, 'breakdown', list);
      return item;
    }
    return updates;
  }
  try {
    const data = await request(`/production/${scriptId}/breakdown/${itemId}`, {
      method: 'PUT',
      body: JSON.stringify(updates)
    });
    if (data?.item) {
      const list = await getProductionBreakdown(scriptId);
      const idx = list.findIndex(b => b.id === itemId);
      if (idx !== -1) {
        list[idx] = data.item;
        localStorage.setItem(getUserStorageKey(`prod_breakdown_${scriptId}`), JSON.stringify(list));
      }
      return data.item;
    }
  } catch (e) {}

  const list = await getProductionBreakdown(scriptId);
  const item = list.find(b => b.id === itemId);
  if (item) {
    const ownerLabel = (store.state.currentUser?.name || "Screenplay Owner") + " (Owner)";
    if ((updates.name && updates.name !== item.name) || (updates.description && updates.description !== item.description)) {
      item.userCorrection = {
        previousName: item.name,
        previousDesc: item.description,
        correctedBy: ownerLabel,
        correctedAt: new Date().toISOString()
      };
    }
    Object.assign(item, updates);
    if (updates.status === 'Confirmed') {
      item.isHumanConfirmed = true;
      item.confirmedBy = ownerLabel;
      item.confirmedAt = new Date().toISOString();
    } else if (updates.status === 'Needs Review') {
      item.isHumanConfirmed = false;
    }
    localStorage.setItem(getUserStorageKey(`prod_breakdown_${scriptId}`), JSON.stringify(list));
    return item;
  }
  return updates;
}

export async function deleteBreakdownItem(scriptId, itemId) {
  if (isLocalMode()) {
    return await localRepo.softDeleteProductionEntity(
      scriptId,
      'breakdown',
      (b) => b.id === itemId,
      (b) => ({
        entityId: b.id,
        title: b.name || 'Breakdown Element',
        subtitle: `${b.category || 'Element'} · Scene ${b.sceneNumber || 1}`
      })
    );
  }
  try {
    const data = await request(`/production/${scriptId}/breakdown/${itemId}`, {
      method: 'DELETE'
    });
    if (data?.success) {
      const list = await getProductionBreakdown(scriptId);
      const filtered = list.filter(b => b.id !== itemId);
      localStorage.setItem(getUserStorageKey(`prod_breakdown_${scriptId}`), JSON.stringify(filtered));
      return data;
    }
  } catch (e) {}

  const list = await getProductionBreakdown(scriptId);
  const filtered = list.filter(b => b.id !== itemId);
  localStorage.setItem(getUserStorageKey(`prod_breakdown_${scriptId}`), JSON.stringify(filtered));
  return { success: true, removedId: itemId };
}

export async function createBreakdownItem(scriptId, itemData) {
  try {
    const data = await request(`/production/${scriptId}/breakdown`, {
      method: 'POST',
      body: JSON.stringify(itemData)
    });
    if (data?.item) {
      const list = await getProductionBreakdown(scriptId);
      list.unshift(data.item);
      localStorage.setItem(getUserStorageKey(`prod_breakdown_${scriptId}`), JSON.stringify(list));
      return data.item;
    }
  } catch (e) {}

  const list = await getProductionBreakdown(scriptId);
  const ownerLabel = (localRepo.getCachedProfile()?.name || "Screenplay Owner") + " (Owner)";
  const sceneNum = Number(itemData.sceneNumber || (itemData.sceneId ? String(itemData.sceneId).replace('scene-', '') : 1));
  const newItem = {
    id: `elem-${Date.now()}`,
    scriptId,
    sceneId: itemData.sceneId || `scene-${sceneNum}`,
    sceneNumber: sceneNum,
    scenes: itemData.scenes || [sceneNum],
    category: itemData.category || "Props",
    name: itemData.name,
    description: itemData.description || "",
    sourceSnippet: itemData.sourceSnippet || "User added manual item",
    originalAiSuggestion: null,
    status: itemData.status || "Confirmed",
    isHumanConfirmed: true,
    confidence: 1.0,
    confirmedBy: ownerLabel,
    confirmedAt: new Date().toISOString(),
    notes: itemData.notes || "",
    assignedActor: itemData.assignedActor || "",
    castingStatus: itemData.castingStatus || "Uncast / Open",
    actorAvailability: itemData.actorAvailability || "",
    characterRole: itemData.characterRole || itemData.description || "",
    context: itemData.context || "INT.",
    lighting: itemData.lighting || "DAY",
    locationStatus: itemData.locationStatus || "Secured & Permitted",
    accessDetails: itemData.accessDetails || "",
    sourcingType: itemData.sourcingType || "Sourced",
    quantity: itemData.quantity || "1",
    readinessStatus: itemData.readinessStatus || "Ready in Art Dept",
    continuityNotes: itemData.continuityNotes || "",
    requiredResources: itemData.requiredResources || "",
    technicalRequirements: itemData.technicalRequirements || "",
    safetyNotes: itemData.safetyNotes || "",
    coordinationRequirements: itemData.coordinationRequirements || "",
    qualifiedPersonnel: itemData.qualifiedPersonnel || "",
    safetyPlanningStatus: itemData.safetyPlanningStatus || "Awaiting Coordinator Review",
    character: itemData.character || "",
    wardrobeRequirements: itemData.wardrobeRequirements || "",
    continuityChanges: itemData.continuityChanges || "",
    prepStatus: itemData.prepStatus || "In Prep",
    availability: itemData.availability || "",
    operationalRequirements: itemData.operationalRequirements || ""
  };
  list.unshift(newItem);
  if (isLocalMode()) {
    await localRepo.saveProductionSection(scriptId, 'breakdown', list);
  } else {
    localStorage.setItem(getUserStorageKey(`prod_breakdown_${scriptId}`), JSON.stringify(list));
  }
  return newItem;
}

export async function importBreakdownEvidence(scriptId, evidenceIds = []) {
  if (!scriptId) {
    return { addedCount: 0, alreadyAddedCount: 0, skippedSoftDeletedCount: 0, rejectedIds: [] };
  }
  if (isLocalMode()) {
    return await localRepo.importLocalBreakdownEvidence(scriptId, evidenceIds);
  }
  const data = await request(`/production/${scriptId}/breakdown/import-evidence`, {
    method: 'POST',
    body: JSON.stringify({ evidenceIds })
  });
  if (Array.isArray(data?.breakdown)) {
    try {
      localStorage.setItem(getUserStorageKey(`prod_breakdown_${scriptId}`), JSON.stringify(data.breakdown));
    } catch (_) {}
  }
  return data;
}

export async function getProductionCallSheets(scriptId) {
  if (!scriptId) return [];
  if (isLocalMode()) {
    return await localRepo.getProductionSection(scriptId, 'callSheets', []);
  }
  try {
    const data = await request(`/production/${scriptId}/call-sheets`);
    if (data?.callSheets) {
      localStorage.setItem(getUserStorageKey(`prod_callsheets_${scriptId}`), JSON.stringify(data.callSheets));
      return data.callSheets;
    }
  } catch (e) {}

  const cached = localStorage.getItem(getUserStorageKey(`prod_callsheets_${scriptId}`));
  if (cached) {
    try { return JSON.parse(cached); } catch (_) {}
  }

  return [];
}

export async function getProductionCallSheet(scriptId, callSheetId) {
  try {
    const data = await request(`/production/${scriptId}/call-sheets/${callSheetId}`);
    if (data?.callSheet) return data.callSheet;
  } catch (e) {}

  const sheets = await getProductionCallSheets(scriptId);
  return sheets.find(cs => cs.id === callSheetId) || null;
}

export async function createProductionCallSheet(scriptId, data) {
  try {
    const res = await request(`/production/${scriptId}/call-sheets`, {
      method: 'POST',
      body: JSON.stringify(data)
    });
    if (res?.callSheet) return res.callSheet;
  } catch (e) {}

  const sheets = await getProductionCallSheets(scriptId);
  const newCs = {
    id: `cs-${Date.now()}`,
    scriptId,
    callSheetNumber: String(sheets.length + 1).padStart(2, '0'),
    shootDay: data.shootDay || `Day ${sheets.length + 1}`,
    shootDate: data.shootDate || "TBD",
    generalCrewCall: data.generalCrewCall || "06:00 AM",
    shootingCall: data.shootingCall || "06:30 AM",
    breakfastTime: data.breakfastTime || "05:15 AM",
    estimatedWrap: data.estimatedWrap || "06:30 PM",
    status: "Draft",
    isPublished: false,
    version: "v0.9",
    locationName: data.locationName || "Location TBD",
    locationAddress: data.locationAddress || "TBD",
    parkingNotes: data.parkingNotes || "Crew parking guidelines.",
    nearestHospital: data.nearestHospital || "TBD",
    weatherSummary: data.weatherSummary || "Forecast pending.",
    scenes: data.scenes || [],
    castCalls: data.castCalls || [],
    specialInstructions: data.specialInstructions || "Standard safety directives.",
    approvedBy: null,
    publishedAt: null
  };
  sheets.push(newCs);
  if (isLocalMode()) {
    await localRepo.saveProductionSection(scriptId, 'callSheets', sheets);
  } else {
    localStorage.setItem(getUserStorageKey(`prod_callsheets_${scriptId}`), JSON.stringify(sheets));
  }
  return newCs;
}

export async function updateProductionCallSheet(scriptId, callSheetId, updates) {
  try {
    const res = await request(`/production/${scriptId}/call-sheets/${callSheetId}`, {
      method: 'PUT',
      body: JSON.stringify(updates)
    });
    if (res?.callSheet) return res.callSheet;
  } catch (e) {}

  const sheets = await getProductionCallSheets(scriptId);
  const cs = sheets.find(c => c.id === callSheetId);
  if (cs) {
    Object.assign(cs, updates);
    if (isLocalMode()) {
      await localRepo.saveProductionSection(scriptId, 'callSheets', sheets);
    } else {
      localStorage.setItem(getUserStorageKey(`prod_callsheets_${scriptId}`), JSON.stringify(sheets));
    }
    return cs;
  }
  return updates;
}

export async function publishProductionCallSheet(scriptId, callSheetId) {
  try {
    const res = await request(`/production/${scriptId}/call-sheets/${callSheetId}/publish`, {
      method: 'POST'
    });
    if (res?.callSheet) return res.callSheet;
  } catch (e) {}

  const sheets = await getProductionCallSheets(scriptId);
  const cs = sheets.find(c => c.id === callSheetId);
  if (cs) {
    cs.status = "Confirmed";
    cs.isPublished = true;
    cs.version = "v1.0 (Snapshot)";
    cs.approvedBy = (localRepo.getCachedProfile()?.name || "Screenplay Owner") + " (Owner)";
    cs.publishedAt = new Date().toISOString();
    if (isLocalMode()) {
      await localRepo.saveProductionSection(scriptId, 'callSheets', sheets);
    } else {
      localStorage.setItem(getUserStorageKey(`prod_callsheets_${scriptId}`), JSON.stringify(sheets));
    }
    return cs;
  }
  return null;
}

export async function getProductionSchedule(scriptId) {
  if (!scriptId) return [];
  if (isLocalMode()) {
    return await localRepo.getProductionSection(scriptId, 'schedule', []);
  }
  try {
    const data = await request(`/production/${scriptId}/schedule`);
    if (data?.schedule) {
      localStorage.setItem(getUserStorageKey(`prod_schedule_${scriptId}`), JSON.stringify(data.schedule));
      return data.schedule;
    }
  } catch (e) {}

  const cached = localStorage.getItem(getUserStorageKey(`prod_schedule_${scriptId}`));
  if (cached) {
    try { return JSON.parse(cached); } catch (_) {}
  }

  return [];
}

export async function updateProductionScheduleDay(scriptId, dayNumber, updates) {
  try {
    const res = await request(`/production/${scriptId}/schedule/day/${dayNumber}`, {
      method: 'PUT',
      body: JSON.stringify(updates)
    });
    if (res?.day) return res.day;
  } catch (e) {}

  const schedule = await getProductionSchedule(scriptId);
  const day = schedule.find(d => d.dayNumber === Number(dayNumber));
  if (day) {
    Object.assign(day, updates);
    if (isLocalMode()) {
      await localRepo.saveProductionSection(scriptId, 'schedule', schedule);
    } else {
      localStorage.setItem(getUserStorageKey(`prod_schedule_${scriptId}`), JSON.stringify(schedule));
    }
    return day;
  }
  return updates;
}

export async function confirmProductionSchedule(scriptId) {
  try {
    const res = await request(`/production/${scriptId}/schedule/confirm`, {
      method: 'POST'
    });
    if (res?.schedule) return res.schedule;
  } catch (e) {}

  const schedule = await getProductionSchedule(scriptId);
  schedule.forEach(day => {
    day.status = "Confirmed";
    day.isLocked = true;
  });
  if (isLocalMode()) {
    await localRepo.saveProductionSection(scriptId, 'schedule', schedule);
  } else {
    localStorage.setItem(getUserStorageKey(`prod_schedule_${scriptId}`), JSON.stringify(schedule));
  }
  return schedule;
}

export async function moveSceneBetweenDays(scriptId, sceneNum, fromDayNum, toDayNum) {
  const schedule = await getProductionSchedule(scriptId);
  const fromDay = schedule.find(d => d.dayNumber === Number(fromDayNum));
  const toDay = schedule.find(d => d.dayNumber === Number(toDayNum));
  if (!fromDay || !toDay) return schedule;

  fromDay.sceneNumbers = (fromDay.sceneNumbers || []).filter(n => n !== Number(sceneNum));
  if (!(toDay.sceneNumbers || []).includes(Number(sceneNum))) {
    toDay.sceneNumbers = [...(toDay.sceneNumbers || []), Number(sceneNum)];
  }

  await updateProductionScheduleDay(scriptId, fromDayNum, { sceneNumbers: fromDay.sceneNumbers });
  await updateProductionScheduleDay(scriptId, toDayNum, { sceneNumbers: toDay.sceneNumbers });
  return schedule;
}

export async function reorderSceneWithinDay(scriptId, dayNumber, newSceneNumbers) {
  return await updateProductionScheduleDay(scriptId, dayNumber, { sceneNumbers: newSceneNumbers });
}

export async function getProductionReadiness(scriptId) {
  if (!scriptId) return [];
  if (isLocalMode()) {
    return await localRepo.getProductionSection(scriptId, 'readiness', []) || [];
  }
  try {
    const data = await request(`/production/${scriptId}/readiness`);
    if (data?.readiness) {
      localStorage.setItem(getUserStorageKey(`prod_readiness_${scriptId}`), JSON.stringify(data.readiness));
      return data.readiness;
    }
  } catch (e) {}

  const cached = localStorage.getItem(getUserStorageKey(`prod_readiness_${scriptId}`));
  if (cached) {
    try { return JSON.parse(cached); } catch (_) {}
  }

  return [];
}

export async function resolveProductionReadiness(scriptId, readinessId) {
  try {
    const res = await request(`/production/${scriptId}/readiness/${readinessId}/resolve`, {
      method: 'POST'
    });
    if (res?.readinessItem) return res.readinessItem;
  } catch (e) {}

  const list = await getProductionReadiness(scriptId);
  const item = list.find(r => r.id === readinessId);
  if (item) {
    item.status = "resolved";
    item.severity = "ready";
    if (isLocalMode()) {
      await localRepo.saveProductionSection(scriptId, 'readiness', list);
    } else {
      localStorage.setItem(getUserStorageKey(`prod_readiness_${scriptId}`), JSON.stringify(list));
    }
    return item;
  }
  return null;
}

export async function restoreProductionSnapshot(scriptId, versionTag) {
  try {
    const res = await request(`/production/${scriptId}/restore`, {
      method: 'POST',
      body: JSON.stringify({ version: versionTag })
    });
    if (res?.workspace) return res.workspace;
  } catch (e) {}

  if (isLocalMode()) {
    return await localRepo.updateProductionWorkspace(scriptId, {
      pinnedSourceVersion: versionTag,
      pinnedTimestamp: 'Just now (Restored)',
      isStale: false
    });
  }

  const ws = await getProductionWorkspace(scriptId);
  ws.pinnedSourceVersion = versionTag;
  ws.pinnedTimestamp = "Just now (Restored)";
  ws.isStale = false;
  localStorage.setItem(getUserStorageKey(`prod_ws_${scriptId}`), JSON.stringify(ws));
  return ws;
}

export async function deleteProductionCallSheet(scriptId, csId) {
  if (isLocalMode()) {
    return await localRepo.softDeleteProductionEntity(
      scriptId,
      'call-sheets',
      (c) => c.id === csId,
      (cs) => ({
        entityId: cs.id,
        title: `Call Sheet #${cs.callSheetNumber || '?'} — ${cs.shootDay || 'Shoot Day'}`,
        subtitle: `${cs.shootDate || ''} · ${cs.locationName || 'Location TBD'}`.replace(/^\s*·\s*/, '')
      })
    );
  }
  try {
    const res = await request(`/production/${scriptId}/call-sheets/${csId}`, { method: 'DELETE' });
    if (res?.success) {
      const sheets = await getProductionCallSheets(scriptId);
      const filtered = sheets.filter(c => c.id !== csId);
      localStorage.setItem(getUserStorageKey(`prod_callsheets_${scriptId}`), JSON.stringify(filtered));
      return res;
    }
  } catch (e) {}

  const sheets = await getProductionCallSheets(scriptId);
  const filtered = sheets.filter(c => c.id !== csId);
  localStorage.setItem(getUserStorageKey(`prod_callsheets_${scriptId}`), JSON.stringify(filtered));
  return { success: true, removedId: csId };
}

export async function addProductionScheduleDay(scriptId, dayData) {
  try {
    const res = await request(`/production/${scriptId}/schedule/day`, {
      method: 'POST',
      body: JSON.stringify(dayData)
    });
    if (res?.day) {
      const days = await getProductionSchedule(scriptId);
      days.push(res.day);
      localStorage.setItem(getUserStorageKey(`prod_schedule_${scriptId}`), JSON.stringify(days));
      return res.day;
    }
  } catch (e) {}

  const days = await getProductionSchedule(scriptId);
  const nextNum = days.length > 0 ? Math.max(...days.map(d => d.dayNumber)) + 1 : 1;
  const newDay = {
    dayNumber: dayData.dayNumber || nextNum,
    date: dayData.date || `Nov ${String(nextNum).padStart(2, '0')}, 2026`,
    title: dayData.title || `Shoot Day ${nextNum}`,
    location: dayData.location || "Location TBD",
    sceneNumbers: dayData.sceneNumbers || [],
    totalPages: dayData.totalPages || "0 0/8",
    estHours: dayData.estHours || 8.0,
    companyMoves: dayData.companyMoves || 0,
    isLocked: false,
    status: "Draft"
  };
  days.push(newDay);
  if (isLocalMode()) {
    await localRepo.saveProductionSection(scriptId, 'schedule', days);
  } else {
    localStorage.setItem(getUserStorageKey(`prod_schedule_${scriptId}`), JSON.stringify(days));
  }
  return newDay;
}

export async function deleteProductionScheduleDay(scriptId, dayNumber) {
  const num = Number(dayNumber);
  if (isLocalMode()) {
    const res = await localRepo.softDeleteProductionEntity(
      scriptId,
      'schedule',
      (d) => Number(d.dayNumber) === num,
      (d) => ({
        entityId: `day-${d.dayNumber}`,
        title: `Day ${d.dayNumber}: ${d.title || d.date || 'Shoot Day'}`,
        subtitle: `${(d.sceneNumbers || []).length} scenes · ${d.location || 'Location TBD'}`
      })
    );
    return { ...res, removedDayNumber: num };
  }
  try {
    const res = await request(`/production/${scriptId}/schedule/day/${num}`, { method: 'DELETE' });
    if (res?.success) {
      const days = await getProductionSchedule(scriptId);
      const filtered = days.filter(d => d.dayNumber !== num);
      localStorage.setItem(getUserStorageKey(`prod_schedule_${scriptId}`), JSON.stringify(filtered));
      return res;
    }
  } catch (e) {}

  const days = await getProductionSchedule(scriptId);
  const filtered = days.filter(d => d.dayNumber !== num);
  localStorage.setItem(getUserStorageKey(`prod_schedule_${scriptId}`), JSON.stringify(filtered));
  return { success: true, removedDayNumber: num };
}

export async function createProductionResource(scriptId, resData) {
  try {
    const res = await request(`/production/${scriptId}/resources`, {
      method: 'POST',
      body: JSON.stringify(resData)
    });
    if (res?.resource) {
      const list = await getProductionResources(scriptId);
      const deduped = list.filter(r => r.id !== res.resource.id);
      deduped.push(res.resource);
      localStorage.setItem(getUserStorageKey(`prod_res_${scriptId}`), JSON.stringify(deduped));
      localStorage.setItem(getUserStorageKey(`prod_resources_${scriptId}`), JSON.stringify(deduped));
      return res.resource;
    }
  } catch (e) {
    if (e?.status && e.status < 500) throw e;
  }

  const list = await getProductionResources(scriptId);
  const newRes = {
    id: `res-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    scriptId,
    category: resData.category || "Crew",
    name: resData.name,
    role: resData.role || "",
    department: resData.department || resData.category || "Production",
    scenes: resData.scenes || [],
    status: resData.status || "Confirmed",
    contactRestricted: resData.contactRestricted || false,
    contact: resData.contact || "",
    notes: resData.notes || "",
    costing: resData.costing ?? null,
  };
  list.push(newRes);
  if (isLocalMode()) {
    await localRepo.saveProductionSection(scriptId, 'resources', list);
  } else {
    localStorage.setItem(getUserStorageKey(`prod_res_${scriptId}`), JSON.stringify(list));
    localStorage.setItem(getUserStorageKey(`prod_resources_${scriptId}`), JSON.stringify(list));
  }
  return newRes;
}

export async function updateProductionResource(scriptId, resId, updates) {
  try {
    const res = await request(`/production/${scriptId}/resources/${resId}`, {
      method: 'PUT',
      body: JSON.stringify(updates)
    });
    if (res?.resource) {
      const list = await getProductionResources(scriptId);
      const idx = list.findIndex(r => r.id === resId);
      if (idx !== -1) list[idx] = res.resource;
      else list.push(res.resource);
      localStorage.setItem(getUserStorageKey(`prod_res_${scriptId}`), JSON.stringify(list));
      localStorage.setItem(getUserStorageKey(`prod_resources_${scriptId}`), JSON.stringify(list));
      return res.resource;
    }
  } catch (e) {
    if (e?.status && e.status < 500) throw e;
  }

  const list = await getProductionResources(scriptId);
  const item = list.find(r => r.id === resId);
  if (item) {
    Object.assign(item, updates);
    if (isLocalMode()) {
      await localRepo.saveProductionSection(scriptId, 'resources', list);
    } else {
      localStorage.setItem(getUserStorageKey(`prod_res_${scriptId}`), JSON.stringify(list));
      localStorage.setItem(getUserStorageKey(`prod_resources_${scriptId}`), JSON.stringify(list));
    }
    return item;
  }
  return updates;
}

export async function deleteProductionResource(scriptId, resId) {
  if (isLocalMode()) {
    return await localRepo.softDeleteProductionEntity(
      scriptId,
      'resources',
      (r) => r.id === resId,
      (r) => ({
        entityId: r.id,
        title: r.name || 'Resource',
        subtitle: `${r.category || 'Resource'} · ${r.role || ''}`.replace(/\s*·\s*$/, '')
      })
    );
  }
  try {
    const res = await request(`/production/${scriptId}/resources/${resId}`, { method: 'DELETE' });
    if (res?.success) {
      const list = await getProductionResources(scriptId);
      const filtered = list.filter(r => r.id !== resId);
      localStorage.setItem(getUserStorageKey(`prod_res_${scriptId}`), JSON.stringify(filtered));
      localStorage.setItem(getUserStorageKey(`prod_resources_${scriptId}`), JSON.stringify(filtered));
      return res;
    }
  } catch (e) {}

  const list = await getProductionResources(scriptId);
  const filtered = list.filter(r => r.id !== resId);
  localStorage.setItem(getUserStorageKey(`prod_res_${scriptId}`), JSON.stringify(filtered));
  localStorage.setItem(getUserStorageKey(`prod_resources_${scriptId}`), JSON.stringify(filtered));
  return { success: true, removedId: resId };
}

export async function createProductionDocument(scriptId, docData) {
  if (!isLocalMode()) {
    try {
      const res = await request(`/production/${scriptId}/documents`, {
        method: 'POST',
        body: JSON.stringify(docData)
      });
      if (res?.document) {
        const docs = await getProductionDocuments(scriptId);
        const deduped = [res.document, ...docs.filter(d => d.id !== res.document.id)];
        localStorage.setItem(getUserStorageKey(`prod_docs_${scriptId}`), JSON.stringify(deduped));
        return res.document;
      }
    } catch (e) {}
  }

  const docs = await getProductionDocuments(scriptId);
  const newDoc = {
    id: `doc-${Date.now()}`,
    scriptId,
    type: docData.type || "Production Report",
    title: docData.title || "New Production Document",
    sourceVersion: docData.sourceVersion || "Draft 1.0",
    shootDay: docData.shootDay || "General",
    date: docData.date || new Date().toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' }),
    location: docData.location || "Production Basecamp",
    scenes: docData.scenes || [],
    status: docData.status || "Draft",
    published: docData.published || false,
    version: docData.version || "v0.9"
  };
  docs.unshift(newDoc);
  if (isLocalMode()) {
    await localRepo.saveProductionSection(scriptId, 'documents', docs);
  } else {
    localStorage.setItem(getUserStorageKey(`prod_docs_${scriptId}`), JSON.stringify(docs));
  }
  return newDoc;
}

export async function deleteProductionDocument(scriptId, docId) {
  if (isLocalMode()) {
    return await localRepo.softDeleteProductionEntity(
      scriptId,
      'documents',
      (d) => d.id === docId,
      (d) => ({
        entityId: d.id,
        title: d.title || 'Production Document',
        subtitle: `${d.type || 'Document'} · ${d.version || ''}`.replace(/\s*·\s*$/, '')
      })
    );
  }
  try {
    const res = await request(`/production/${scriptId}/documents/${docId}`, { method: 'DELETE' });
    if (res?.success) {
      const docs = await getProductionDocuments(scriptId);
      const filtered = docs.filter(d => d.id !== docId);
      localStorage.setItem(getUserStorageKey(`prod_docs_${scriptId}`), JSON.stringify(filtered));
      return res;
    }
  } catch (e) {}

  const docs = await getProductionDocuments(scriptId);
  const filtered = docs.filter(d => d.id !== docId);
  localStorage.setItem(getUserStorageKey(`prod_docs_${scriptId}`), JSON.stringify(filtered));
  return { success: true, removedId: docId };
}

export async function getProductionRecycleBin(scriptId, moduleType, { scope = 'script' } = {}) {
  if (isLocalMode()) {
    return (scope === 'user' || !scriptId)
      ? await localRepo.getAllUserProductionRecycleBin(moduleType)
      : await localRepo.getProductionRecycleBin(scriptId, moduleType);
  }
  const qs = moduleType ? `?moduleType=${encodeURIComponent(moduleType)}` : '';
  const pathUrl = (scope === 'user' || !scriptId)
    ? `/production/recycle-bin${qs}`
    : `/production/${scriptId}/recycle-bin${qs}`;
  try {
    const data = await request(pathUrl, {
      method: 'GET',
      moduleName: 'production-recycle-bin'
    });
    const items = Array.isArray(data?.items) ? data.items : [];
    if (moduleType) {
      const ownerId = getPlanningOwnerId();
      const allQueue = ownerId ? await localRepo.getPlanningSyncQueue(ownerId) : [];
      const targetScripts = new Set(items.map(it => it.scriptId).filter(Boolean));
      if (scriptId) targetScripts.add(scriptId);

      const mergedAll = [];
      for (const sid of targetScripts) {
        const q = allQueue.filter(op => op.scriptId === sid);
        const pendingBinDeletes = new Set(q.filter(op => op.type === 'BIN_DELETE').map(op => op.beatId));
        const pendingBinRestores = new Set(q.filter(op => op.type === 'BIN_RESTORE').map(op => op.beatId));
        const pendingLocalDeletes = new Set(q.filter(op => op.type === 'DELETE').map(op => op.beatId));
        const localItems = await localRepo.getProductionRecycleBin(sid, moduleType).catch(() => []);
        const sidItems = items
          .filter(it => it.scriptId === sid)
          .filter(it => !pendingBinDeletes.has(it.entityId) && !pendingBinRestores.has(it.entityId));
        for (const li of localItems) {
          if (pendingLocalDeletes.has(li.entityId) && !sidItems.some(m => m.entityId === li.entityId)) {
            sidItems.unshift(li);
          }
        }
        await localRepo.syncProductionRecycleBinCache(sid, moduleType, sidItems).catch(() => {});
        mergedAll.push(...sidItems);
      }
      return mergedAll.sort((a, b) => new Date(b.deletedAt || 0) - new Date(a.deletedAt || 0));
    }
    return items;
  } catch (err) {
    if (err?.status && err.status < 500) throw err;
    return (scope === 'user' || !scriptId)
      ? await localRepo.getAllUserProductionRecycleBin(moduleType)
      : await localRepo.getProductionRecycleBin(scriptId, moduleType);
  }
}

export async function restoreProductionRecycleBinItem(scriptId, binId, { restoreParent = false } = {}) {
  if (isLocalMode()) {
    return await localRepo.restoreProductionRecycleBinItem(scriptId, binId, { restoreParent });
  }
  const localItems = await localRepo.getProductionRecycleBin(scriptId, null).catch(() => []);
  const localMatch = localItems.find(it => it.id === binId) || null;
  try {
    const res = await request(`/production/${scriptId}/recycle-bin/restore`, {
      method: 'POST',
      body: JSON.stringify({ binId, restoreParent, entityId: localMatch?.entityId || null, moduleType: localMatch?.moduleType || null }),
      moduleName: 'production-recycle-bin'
    });
    const entityId = res?.restored?.id || localMatch?.entityId || null;
    if (entityId) {
      await localRepo.removeProductionRecycleBinByEntity(scriptId, localMatch?.moduleType || null, entityId).catch(() => {});
      const ownerId = getPlanningOwnerId();
      if (ownerId) await localRepo.removePlanningTombstone(ownerId, scriptId, entityId).catch(() => {});
    }
    return res;
  } catch (err) {
    if (err?.status && err.status < 500) throw err;
    const restored = await localRepo.restoreProductionRecycleBinItem(scriptId, binId, { restoreParent, pendingSync: true });
    const entityId = restored?.restored?.id || localMatch?.entityId;
    if (restored?.moduleType === 'planning' && entityId) {
      const ownerId = getPlanningOwnerId();
      if (ownerId) {
        await localRepo.removePlanningTombstone(ownerId, scriptId, entityId).catch(() => {});
        await localRepo.enqueuePlanningSyncOp(ownerId, {
          operationId: makeOperationId('bin_restore'),
          scriptId,
          type: 'BIN_RESTORE',
          beatId: entityId,
          payload: { binId, entityId, moduleType: 'planning', restoreParent },
          createdAt: new Date().toISOString()
        });
        emitPlanningSyncChanged(scriptId, await getPlanningSyncStatus(scriptId));
      }
    }
    return restored;
  }
}

export async function restoreAllProductionRecycleBin({ scriptId = null, moduleType = null, restoreParent = false } = {}) {
  if (isLocalMode()) {
    return await localRepo.restoreAllProductionRecycleBin({ scriptId, moduleType, restoreParent });
  }
  try {
    const res = await request('/production/recycle-bin/restore-all', {
      method: 'POST',
      body: JSON.stringify({ scriptId, moduleType, restoreParent }),
      moduleName: 'production-recycle-bin'
    });
    if (moduleType) {
      if (scriptId) {
        await localRepo.emptyProductionRecycleBin(scriptId, moduleType).catch(() => {});
      } else {
        const localItems = await localRepo.getAllUserProductionRecycleBin(moduleType).catch(() => []);
        const sids = new Set(localItems.map(it => it.scriptId).filter(Boolean));
        for (const sid of sids) {
          await localRepo.emptyProductionRecycleBin(sid, moduleType).catch(() => {});
        }
      }
    }
    return res;
  } catch (err) {
    if (err?.status && err.status < 500) throw err;
    const items = scriptId
      ? await localRepo.getProductionRecycleBin(scriptId, moduleType)
      : await localRepo.getAllUserProductionRecycleBin(moduleType);
    const ownerId = getPlanningOwnerId();
    for (const it of items) {
      await localRepo.restoreProductionRecycleBinItem(it.scriptId, it.id, { restoreParent, pendingSync: it.moduleType === 'planning' });
      if (it.moduleType === 'planning' && it.entityId && ownerId) {
        await localRepo.removePlanningTombstone(ownerId, it.scriptId, it.entityId).catch(() => {});
        await localRepo.enqueuePlanningSyncOp(ownerId, {
          operationId: makeOperationId('bin_restore'),
          scriptId: it.scriptId,
          type: 'BIN_RESTORE',
          beatId: it.entityId,
          payload: { binId: it.id, entityId: it.entityId, moduleType: 'planning', restoreParent },
          createdAt: new Date().toISOString()
        });
      }
    }
    if (scriptId && ownerId) {
      emitPlanningSyncChanged(scriptId, await getPlanningSyncStatus(scriptId));
    }
    return { success: true, moduleType, restoredCount: items.length, failures: [] };
  }
}

export async function bulkDeleteProductionRecycleBinItems(items = []) {
  if (isLocalMode()) {
    return await localRepo.bulkDeleteProductionRecycleBinItems(items);
  }
  try {
    const res = await request('/production/recycle-bin/bulk-delete', {
      method: 'POST',
      body: JSON.stringify({ items }),
      moduleName: 'production-recycle-bin'
    });
    await localRepo.bulkDeleteProductionRecycleBinItems(items).catch(() => {});
    return res;
  } catch (err) {
    if (err?.status && err.status < 500) throw err;
    const ownerId = getPlanningOwnerId();
    const touchedScripts = new Set();
    for (const p of items || []) {
      if (!p?.scriptId || !p?.binId) continue;
      const list = await localRepo.getProductionRecycleBin(p.scriptId, null).catch(() => []);
      const match = list.find(it => it.id === p.binId);
      await localRepo.permanentlyDeleteProductionRecycleBinItem(p.scriptId, p.binId).catch(() => {});
      if (match?.moduleType === 'planning' && match?.entityId && ownerId) {
        touchedScripts.add(p.scriptId);
        await localRepo.enqueuePlanningSyncOp(ownerId, {
          operationId: makeOperationId('bin_del'),
          scriptId: p.scriptId,
          type: 'BIN_DELETE',
          beatId: match.entityId,
          payload: { binId: p.binId, entityId: match.entityId, moduleType: 'planning' },
          createdAt: new Date().toISOString()
        });
      }
    }
    for (const sid of touchedScripts) {
      emitPlanningSyncChanged(sid, await getPlanningSyncStatus(sid));
    }
    return { success: true, deletedCount: (items || []).length };
  }
}

export async function permanentlyDeleteProductionRecycleBinItem(scriptId, binId) {
  if (isLocalMode()) {
    return await localRepo.permanentlyDeleteProductionRecycleBinItem(scriptId, binId);
  }
  const list = await localRepo.getProductionRecycleBin(scriptId, null).catch(() => []);
  const match = list.find(it => it.id === binId) || null;
  try {
    const qs = match?.entityId ? `?entityId=${encodeURIComponent(match.entityId)}&moduleType=${encodeURIComponent(match.moduleType || '')}` : '';
    const res = await request(`/production/${scriptId}/recycle-bin/${binId}${qs}`, {
      method: 'DELETE',
      moduleName: 'production-recycle-bin'
    });
    await localRepo.permanentlyDeleteProductionRecycleBinItem(scriptId, binId).catch(() => {});
    return res;
  } catch (err) {
    if (err?.status && err.status < 500) throw err;
    const removed = await localRepo.permanentlyDeleteProductionRecycleBinItem(scriptId, binId);
    const ownerId = getPlanningOwnerId();
    if (match?.moduleType === 'planning' && match?.entityId && ownerId) {
      await localRepo.enqueuePlanningSyncOp(ownerId, {
        operationId: makeOperationId('bin_del'),
        scriptId,
        type: 'BIN_DELETE',
        beatId: match.entityId,
        payload: { binId, entityId: match.entityId, moduleType: 'planning' },
        createdAt: new Date().toISOString()
      });
      emitPlanningSyncChanged(scriptId, await getPlanningSyncStatus(scriptId));
    }
    return removed;
  }
}

export async function emptyProductionRecycleBin(scriptId, moduleType, { scope = 'script' } = {}) {
  if (isLocalMode()) {
    if (scope === 'user' || !scriptId) {
      const items = await localRepo.getAllUserProductionRecycleBin(moduleType);
      for (const it of items) {
        await localRepo.permanentlyDeleteProductionRecycleBinItem(it.scriptId, it.id);
      }
      return { success: true, moduleType, removedCount: items.length };
    }
    return await localRepo.emptyProductionRecycleBin(scriptId, moduleType);
  }
  try {
    const res = (scope === 'user' || !scriptId)
      ? await request('/production/recycle-bin/empty', {
          method: 'POST',
          body: JSON.stringify({ moduleType }),
          moduleName: 'production-recycle-bin'
        })
      : await request(`/production/${scriptId}/recycle-bin/empty`, {
          method: 'POST',
          body: JSON.stringify({ moduleType }),
          moduleName: 'production-recycle-bin'
        });
    if (moduleType) {
      if (scriptId) {
        await localRepo.emptyProductionRecycleBin(scriptId, moduleType).catch(() => {});
      } else {
        const localItems = await localRepo.getAllUserProductionRecycleBin(moduleType).catch(() => []);
        const sids = new Set(localItems.map(it => it.scriptId).filter(Boolean));
        for (const sid of sids) {
          await localRepo.emptyProductionRecycleBin(sid, moduleType).catch(() => {});
        }
      }
    }
    return res;
  } catch (err) {
    if (err?.status && err.status < 500) throw err;
    const items = (scope === 'user' || !scriptId)
      ? await localRepo.getAllUserProductionRecycleBin(moduleType)
      : await localRepo.getProductionRecycleBin(scriptId, moduleType);
    const ownerId = getPlanningOwnerId();
    const touchedScripts = new Set();
    for (const it of items) {
      await localRepo.permanentlyDeleteProductionRecycleBinItem(it.scriptId, it.id).catch(() => {});
      if (it.moduleType === 'planning' && it.entityId && ownerId) {
        touchedScripts.add(it.scriptId);
        await localRepo.enqueuePlanningSyncOp(ownerId, {
          operationId: makeOperationId('bin_del'),
          scriptId: it.scriptId,
          type: 'BIN_DELETE',
          beatId: it.entityId,
          payload: { binId: it.id, entityId: it.entityId, moduleType: 'planning' },
          createdAt: new Date().toISOString()
        });
      }
    }
    for (const sid of touchedScripts) {
      emitPlanningSyncChanged(sid, await getPlanningSyncStatus(sid));
    }
    return { success: true, moduleType, removedCount: items.length };
  }
}

// =========================================================================
// 10. STORYBOARD STUDIO API CLIENT METHODS
// =========================================================================

export async function getAiImageProviders() {
  try {
    const data = await request('/production/ai/providers');
    if (data?.providers) return data.providers;
  } catch (e) {}

  return [
    {
      id: "pollinations-flux",
      name: "Pollinations AI (FLUX.1)",
      model: "flux",
      isConfigured: true,
      pricingType: "free",
      costPerImage: 0.0,
      costLabel: "Free (No Key Required)",
      requiresApiKey: false,
      aspectRatios: ["16:9", "2.39:1", "1:1", "4:3", "9:16"],
      styles: [
        "Cinematic Concept Art",
        "Photorealistic / Live Action",
        "Storyboard Ink",
        "Pencil Sketch",
        "3D Animation",
        "Anime / Illustration",
        "Storyboard Sketch",
        "Graphic Novel",
        "Noir / High Contrast B&W",
        "Watercolor",
        "Vintage Film",
        "Cyberpunk / Neon"
      ],
      description: "High-fidelity photorealistic and cinematic storyboard frame generation via Black Forest Labs FLUX.1 engine."
    },
    {
      id: "scriptora-concept",
      name: "SCRIPTORA Concept Engine",
      model: "v2.4 High-Res Vector & Composition",
      isConfigured: true,
      pricingType: "free",
      costPerImage: 0.0,
      costLabel: "Free (Built-in)",
      requiresApiKey: false,
      aspectRatios: ["2.39:1", "16:9", "4:3", "9:16"],
      styles: [
        "Cinematic Concept Art",
        "Storyboard Ink",
        "Pencil Sketch",
        "Photorealistic / Live Action",
        "3D Animation",
        "Anime / Illustration"
      ],
      description: "Fast, cinematic vector canvas with camera crosshairs, aspect ratio letterboxing, stylized character silhouettes, and directional lighting."
    },
    {
      id: "nvidia-nim",
      name: "NVIDIA NIM (FLUX.1-dev)",
      model: "black-forest-labs/flux.1-dev",
      isConfigured: true,
      pricingType: "free",
      costPerImage: 0.0,
      costLabel: "Free Tier (NVIDIA Developer)",
      requiresApiKey: true,
      envVarName: "NVIDIA_API_KEY",
      aspectRatios: ["16:9", "2.39:1", "1:1", "4:3", "9:16"],
      styles: [
        "Cinematic Concept Art",
        "Photorealistic / Live Action",
        "Storyboard Ink",
        "Pencil Sketch",
        "3D Animation",
        "Anime / Illustration",
        "Storyboard Sketch",
        "Graphic Novel",
        "Noir / High Contrast B&W",
        "Watercolor",
        "Vintage Film",
        "Cyberpunk / Neon"
      ],
      description: "High-fidelity visual storyboard frame synthesis via official NVIDIA NIM Cloud Functions (FLUX.1-dev)."
    },
    {
      id: "openai-dalle3",
      name: "OpenAI DALL-E 3",
      model: "dall-e-3",
      isConfigured: false,
      pricingType: "paid",
      costPerImage: 0.040,
      costLabel: "$0.040 (Standard) / $0.080 (HD)",
      requiresApiKey: true,
      envVarName: "OPENAI_API_KEY",
      aspectRatios: ["16:9", "2.39:1", "1:1", "9:16"],
      styles: ["Photorealistic / Live Action", "Cinematic Concept Art", "Pencil Sketch", "3D Animation"],
      description: "High-fidelity photorealistic rendering and complex composition synthesis via OpenAI API."
    },
    {
      id: "gemini-imagen3",
      name: "Google Imagen 3",
      model: "imagen-3.0-generate-002",
      isConfigured: false,
      pricingType: "paid",
      costPerImage: 0.030,
      costLabel: "$0.030 per image",
      requiresApiKey: true,
      envVarName: "GEMINI_API_KEY",
      aspectRatios: ["16:9", "4:3", "1:1", "9:16"],
      styles: ["Cinematic Concept Art", "Photorealistic / Live Action", "Storyboard Ink"],
      description: "Photorealistic film still generation using Google Vertex/Gemini Imagen 3."
    },
    {
      id: "stability-sdxl",
      name: "Stability AI SDXL",
      model: "stable-diffusion-xl-1024-v1-0",
      isConfigured: false,
      pricingType: "paid",
      costPerImage: 0.018,
      costLabel: "$0.018 per image",
      requiresApiKey: true,
      envVarName: "STABILITY_API_KEY",
      aspectRatios: ["16:9", "2.39:1", "4:3", "9:16"],
      styles: ["Storyboard Ink", "Pencil Sketch", "Cinematic Concept Art", "Anime / Illustration"],
      description: "Versatile storyboard and concept illustration synthesis via Stability AI."
    }
  ];
}

export async function getStoryboards(scriptId) {
  if (!scriptId) return [];
  if (isLocalMode()) {
    return await localRepo.getStoryboards(scriptId);
  }
  const storageKey = getUserStorageKey(`storyboards_${scriptId}`);
  try {
    const data = await request(`/production/${scriptId}/storyboards`);
    if (data?.storyboards) {
      if (typeof localStorage !== 'undefined') {
        localStorage.setItem(storageKey, JSON.stringify(data.storyboards));
      }
      return data.storyboards;
    }
  } catch (e) {
    if (!shouldFallbackToOfflineCache(e)) throw e;
  }

  const cached = typeof localStorage !== 'undefined' ? localStorage.getItem(storageKey) : null;
  if (cached) {
    try { return JSON.parse(cached); } catch (_) {}
  }
  return [];
}


// =========================================================================
// Storyboard Storage & Sanitization Infrastructure
// Prevents QuotaExceededError by eliminating giant base64 payloads from localStorage
// =========================================================================

const NEUTRAL_STORYBOARD_FALLBACK = `data:image/svg+xml;utf8,${encodeURIComponent(
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 800 450" width="800" height="450">
    <rect width="800" height="450" fill="#0f172a"/>
    <rect x="24" y="24" width="752" height="402" rx="12" fill="none" stroke="#334155" stroke-width="2" stroke-dasharray="8 6"/>
    <text x="400" y="218" text-anchor="middle" fill="#94a3b8" font-family="system-ui, sans-serif" font-size="18" font-weight="600">Storyboard Frame</text>
    <text x="400" y="246" text-anchor="middle" fill="#64748b" font-family="system-ui, sans-serif" font-size="13">Preview unavailable</text>
  </svg>`
)}`;

export function resolveStoryboardAssetUrl(url, shotNumber = '') {
  if (!url || typeof url !== 'string') {
    return NEUTRAL_STORYBOARD_FALLBACK;
  }

  // 0. Resolve local IndexedDB binary blob reference (idb-blob://<id>)
  if (url.startsWith('idb-blob://')) {
    const resolvedBlobUrl = localRepo.resolveBlobUriSync(url);
    if (resolvedBlobUrl && resolvedBlobUrl.startsWith('blob:')) {
      return resolvedBlobUrl;
    }
    return NEUTRAL_STORYBOARD_FALLBACK;
  }

  if (url.startsWith('blob:')) {
    return url;
  }

  // 1. If it's an SVG data URI wrapping a storyboard asset
  if (url.startsWith('data:image/svg+xml') && (url.includes('assets/storyboard') || url.includes('assets%2Fstoryboard'))) {
    try {
      const decoded = decodeURIComponent(url);
      const m = decoded.match(/assets\/storyboard\/([a-zA-Z0-9_.-]+)/);
      if (m && m[1]) {
        return `${BASE_ASSET_URL}assets/storyboard/${m[1]}`;
      }
    } catch (_) {}
  }

  // 2. If it's a real raster image data URI (JPEG, PNG, WebP) or inline SVG from AI generation or user upload
  if (url.startsWith('data:image/jpeg') || url.startsWith('data:image/png') || url.startsWith('data:image/webp') || url.startsWith('data:image/svg')) {
    return url;
  }

  // 4. If it starts with http / https or any other data URI
  if (url.startsWith('http://') || url.startsWith('https://') || url.startsWith('data:image/')) {
    return url;
  }

  // 5. If it's a server image endpoint path (/production/storyboard/images/... or /api/v1/storage/...)
  if (url.includes('/storyboard/images/') || url.includes('/storage/storyboard/')) {
    if (isLocalMode()) {
      return NEUTRAL_STORYBOARD_FALLBACK;
    }
    const baseClean = getApiBaseUrl().replace(/\/api\/?$/, '');
    let fullUrl = (url.startsWith('http://') || url.startsWith('https://'))
      ? url
      : `${baseClean}${url.startsWith('/') ? '' : '/'}${url}`;
    const token = getAuthToken();
    if (token && !fullUrl.includes('token=')) {
      const sep = fullUrl.includes('?') ? '&' : '?';
      fullUrl = `${fullUrl}${sep}token=${encodeURIComponent(token)}`;
    }
    return fullUrl;
  }

  // 4. If it's a path like /assets/... or assets/...
  if (url.includes('assets/storyboard/') || url.includes('assets/styles/')) {
    const clean = url.replace(/^\/?(Scriptora\/)?/, '');
    return `${BASE_ASSET_URL}${clean}`;
  }

  return url;
}

export function sanitizeStoryboard(sb) {
  if (!sb || typeof sb !== 'object') return sb;
  const copy = { ...sb };

  if (Array.isArray(copy.shots)) {
    copy.shots = copy.shots.map(shot => {
      const s = { ...shot };
      s.imageUrl = resolveStoryboardAssetUrl(s.imageUrl, s.shotNumber);

      // Sanitize version history to preserve metadata without giant base64 binaries
      if (Array.isArray(s.history)) {
        s.history = s.history.slice(0, 20).map((h) => {
          const item = { ...h };
          const img = item.previousImageUrl || item.imageUrl;
          item.previousImageUrl = resolveStoryboardAssetUrl(img, s.shotNumber);
          delete item.imageUrl;
          return item;
        });
      }
      return s;
    });
  }
  return copy;
}

export function cleanupLegacyStoryboardStorage() {
  if (typeof localStorage === 'undefined') return;
  try {
    const keysToClean = [];
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (k && k.startsWith('scriptora_storyboard_') && !k.includes('_preferences') && !k.includes('_rb_')) {
        keysToClean.push(k);
      }
    }
    keysToClean.forEach(k => {
      try {
        const raw = localStorage.getItem(k);
        if (raw && (raw.includes('data:image/svg') || raw.includes('data:image/jpeg') || raw.length > 50000)) {
          const parsed = JSON.parse(raw);
          const cleaned = sanitizeStoryboard(parsed);
          localStorage.setItem(k, JSON.stringify(cleaned));
          console.info(`[SCRIPTORA Storage] Successfully migrated legacy oversized cache: ${k} (${raw.length}b -> ${JSON.stringify(cleaned).length}b)`);
        }
      } catch (_) {}
    });
  } catch (err) {
    console.warn('[SCRIPTORA Storage] Legacy cleanup check skipped:', err);
  }
}

export function safeStorageSetItem(key, value) {
  if (typeof localStorage === 'undefined') return;
  try {
    localStorage.setItem(key, value);
  } catch (err) {
    console.warn(`[SCRIPTORA Storage] localStorage.setItem failed for ${key}, running emergency purge:`, err.message);
    try {
      cleanupLegacyStoryboardStorage();
      localStorage.setItem(key, value);
    } catch (e2) {
      console.error(`[SCRIPTORA Storage] Quota still exceeded for ${key} after purge. Suppressed.`, e2.message);
    }
  }
}

export function safeSetStoredStoryboard(scriptId, sceneId, storyboard) {
  if (!storyboard) return;
  if (isLocalMode()) {
    return localRepo.saveStoryboard(scriptId, sceneId, storyboard).catch((err) => {
      console.error('[SCRIPTORA LocalDB] Failed to save storyboard:', err);
    });
  }
  const sanitized = sanitizeStoryboard(storyboard);
  const storageKey = getUserStorageKey(`storyboard_${scriptId}_${sceneId}`);
  safeStorageSetItem(storageKey, JSON.stringify(sanitized));
}

// Auto-run legacy storage migration on startup (cloud fallback mode only)
if (typeof window !== 'undefined' && !isLocalMode()) {
  setTimeout(cleanupLegacyStoryboardStorage, 100);
}

export async function getStoryboardSignedUrl(scriptId, storagePath) {
  if (isLocalMode()) return null;
  try {
    const data = await request(`/production/${scriptId}/storyboard/signed-url`, {
      method: 'POST',
      body: JSON.stringify({ storagePath })
    });
    return data.signedUrl || null;
  } catch (err) {
    console.warn('[Storyboard] Failed to fetch signed URL:', err.message);
    return null;
  }
}

export function generateStoryboardImageFilename({
  scriptTitle = 'Scriptora',
  sceneNumber = 1,
  shotNumber = '1A',
  shotTitle = '',
  extension = 'jpg'
} = {}) {
  const sanitize = (str) => String(str || '')
    .trim()
    .replace(/[<>:"/\\|?*\x00-\x1F]/g, '')
    .replace(/\s+/g, '_')
    .replace(/_+/g, '_')
    .replace(/^_+|_+$/g, '');

  const cleanScript = sanitize(scriptTitle) || 'Scriptora';
  const cleanScene = `Scene_${String(sceneNumber).replace(/^scene-/i, '')}`;
  const cleanShot = `Shot_${sanitize(shotNumber) || '1A'}`;
  const cleanTitle = sanitize(shotTitle);

  const parts = [cleanScript, cleanScene, cleanShot];
  if (cleanTitle) parts.push(cleanTitle);

  const cleanExt = (extension || 'jpg').replace(/^\./, '').toLowerCase();
  return `${parts.join('_')}.${cleanExt}`;
}

export async function downloadStoryboardImage(imageUrl, options = {}) {
  if (!imageUrl) {
    throw new Error('No image available to download');
  }

  const {
    scriptTitle = 'Scriptora',
    sceneNumber = 1,
    shotNumber = '1A',
    shotTitle = '',
    scriptId = null,
    storagePath = null
  } = options;

  let blob = null;
  const targetBlobId = options.blobId || localRepo.extractBlobId(imageUrl);
  if (targetBlobId) {
    try {
      const rec = await localRepo.getStoryboardBlobRecord(targetBlobId);
      if (rec?.blob) blob = rec.blob;
    } catch (_) {}
  }

  const resolved = resolveStoryboardAssetUrl(imageUrl, shotNumber);

  // 1. Direct object URL (blob:) or Data URI
  if (!blob && resolved.startsWith('blob:')) {
    try {
      const res = await fetch(resolved);
      if (res.ok) blob = await res.blob();
    } catch (_) {}
  } else if (!blob && resolved.startsWith('data:')) {
    if (resolved.startsWith('data:image/svg+xml')) {
      const commaIdx = resolved.indexOf(',');
      const header = resolved.substring(0, commaIdx);
      const content = resolved.substring(commaIdx + 1);
      const isBase64 = header.includes(';base64');
      const svgText = isBase64 ? atob(content) : decodeURIComponent(content);
      blob = new Blob([svgText], { type: 'image/svg+xml' });
    } else {
      const commaIdx = resolved.indexOf(',');
      const header = resolved.substring(0, commaIdx);
      const content = resolved.substring(commaIdx + 1);
      const mime = header.match(/:(.*?);/)?.[1] || 'image/jpeg';
      const byteString = atob(content);
      const ab = new ArrayBuffer(byteString.length);
      const ia = new Uint8Array(ab);
      for (let i = 0; i < byteString.length; i++) {
        ia[i] = byteString.charCodeAt(i);
      }
      blob = new Blob([ab], { type: mime });
    }
  } else if (!blob) {
    // 2. Direct HTTP or asset path fetch
    try {
      const res = await fetchExternalWithTimeout(resolved, { mode: 'cors' }, 15000);
      if (res.ok) {
        blob = await res.blob();
      }
    } catch (e) {
      console.warn('[downloadStoryboardImage] Direct fetch failed:', e.message);
    }

    // 3. Expired signed URL refresh (cloud mode only)
    if (!blob && !isLocalMode() && storagePath && scriptId) {
      try {
        const freshUrl = await getStoryboardSignedUrl(scriptId, storagePath);
        if (freshUrl) {
          const res = await fetchExternalWithTimeout(freshUrl, { mode: 'cors' }, 15000);
          if (res.ok) {
            blob = await res.blob();
          }
        }
      } catch (e) {
        console.warn('[downloadStoryboardImage] Fresh signed URL fetch failed:', e.message);
      }
    }

    // 4. Authenticated backend download proxy fallback (cloud mode only)
    if (!blob && !isLocalMode() && scriptId && (storagePath || resolved.includes('/production/storyboard/images/'))) {
      try {
        const token = (typeof localStorage !== 'undefined' && (localStorage.getItem('scriptora_auth_token') || localStorage.getItem('scriptora_token'))) || null;
        const authHeader = token ? { 'Authorization': `Bearer ${token}` } : {};
        const filenameParam = resolved.split('/').pop();
        const proxyUrl = `${getApiBaseUrl()}/production/${scriptId}/storyboard/download?${storagePath ? `storagePath=${encodeURIComponent(storagePath)}` : `filename=${encodeURIComponent(filenameParam)}`}`;
        const res = await fetchExternalWithTimeout(proxyUrl, { headers: authHeader }, 15000);
        if (res.ok) {
          blob = await res.blob();
        }
      } catch (e) {
        console.warn('[downloadStoryboardImage] Backend proxy fetch failed:', e.message);
      }
    }
  }

  if (!blob) {
    throw new Error('Unable to retrieve image file for download');
  }

  // Detect extension
  let ext = 'jpg';
  const type = blob.type.toLowerCase();
  if (type.includes('png')) ext = 'png';
  else if (type.includes('webp')) ext = 'webp';
  else if (type.includes('svg')) ext = 'svg';
  else if (type.includes('jpeg') || type.includes('jpg')) ext = 'jpg';
  else if (type.includes('gif')) ext = 'gif';
  else {
    try {
      const slice = await blob.slice(0, 8).arrayBuffer();
      const u8 = new Uint8Array(slice);
      if (u8[0] === 0x89 && u8[1] === 0x50 && u8[2] === 0x4E && u8[3] === 0x47) ext = 'png';
      else if (u8[0] === 0x52 && u8[1] === 0x49 && u8[2] === 0x46 && u8[3] === 0x46) ext = 'webp';
      else ext = 'jpg';
    } catch (_) {
      ext = 'jpg';
    }
  }

  const filename = generateStoryboardImageFilename({
    scriptTitle,
    sceneNumber,
    shotNumber,
    shotTitle,
    extension: ext
  });

  if (typeof window !== 'undefined' && typeof document !== 'undefined') {
    const objectUrl = window.URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.style.display = 'none';
    link.href = objectUrl;
    link.download = filename;
    document.body.appendChild(link);
    link.click();
    setTimeout(() => {
      document.body.removeChild(link);
      window.URL.revokeObjectURL(objectUrl);
    }, 2500);
  }

  return { success: true, filename, size: blob.size, mime: blob.type };
}

export async function getStoryboard(scriptId, sceneId = 'scene-1') {
  if (!scriptId) return null;
  if (isLocalMode()) {
    const sb = await localRepo.getStoryboard(scriptId, sceneId);
    if (!sb.sceneHeading) {
      const scenes = await getProductionScenes(scriptId);
      const sceneNum = Number(String(sceneId).replace('scene-', '')) || 1;
      const scene = (scenes && scenes.find(s => s.id === sceneId || s.sceneNumber === sceneNum)) || null;
      if (scene) {
        sb.sceneNumber = scene.sceneNumber;
        sb.sceneHeading = scene.heading;
        sb.intExt = scene.intExt || 'INT';
        sb.dayNight = scene.dayNight || 'DAY';
      }
    }
    return sb;
  }
  // Read user-scoped local cache first to compare timestamps / shot counts
  const storageKey = getUserStorageKey(`storyboard_${scriptId}_${sceneId}`);
  const cachedRaw = typeof localStorage !== 'undefined' ? localStorage.getItem(storageKey) : null;
  let cachedSb = null;
  if (cachedRaw) {
    try { cachedSb = sanitizeStoryboard(JSON.parse(cachedRaw)); } catch (_) {}
  }

  // 1. Query authoritative SCRIPTORA backend server first
  try {
    const data = await request(`/production/${scriptId}/storyboard?sceneId=${sceneId}`, {
      moduleName: 'storyboard'
    });
    if (data?.storyboard) {
      safeSetStoredStoryboard(scriptId, sceneId, data.storyboard);
      if (data.storyboard.sceneId && data.storyboard.sceneId !== sceneId) {
        safeSetStoredStoryboard(scriptId, data.storyboard.sceneId, data.storyboard);
      }
      return sanitizeStoryboard(data.storyboard);
    }
  } catch (e) {
    if (!shouldFallbackToOfflineCache(e) && e?.status !== 404) {
      throw e;
    }
  }

  // 2. Fallback to Cloud Database (Firestore / RTDB) only when backend server is unreachable
  try {
    const cloudSb = await fetchStoryboardFromFirestore(scriptId, sceneId);
    if (cloudSb) {
      const cloudTime = Date.parse(cloudSb.updatedAt || cloudSb.syncedAt || 0) || 0;
      const localTime = Date.parse(cachedSb?.updatedAt || 0) || 0;
      if (!cachedSb || cloudTime >= localTime) {
        safeSetStoredStoryboard(scriptId, sceneId, cloudSb);
        return sanitizeStoryboard(cloudSb);
      }
    }
  } catch (_) {}

  // 3. Fall back to local browser storage
  if (cachedSb) {
    return cachedSb;
  }

  const scenes = await getProductionScenes(scriptId);
  const sceneNum = Number(String(sceneId).replace('scene-', '')) || 1;
  const scene = (scenes && scenes.find(s => s.id === sceneId || s.sceneNumber === sceneNum)) || {
    id: `scene-${sceneNum}`,
    sceneNumber: sceneNum,
    heading: `SCENE ${sceneNum} - UNTITLED`,
    intExt: 'INT',
    dayNight: 'DAY'
  };

  const sb = {
    id: `sb-${scriptId}-${scene.id}`,
    scriptId,
    sceneId: scene.id,
    sceneNumber: scene.sceneNumber,
    sceneHeading: scene.heading,
    intExt: scene.intExt || 'INT',
    dayNight: scene.dayNight || 'DAY',
    sourceVersion: "Draft 1.0",
    isVersionStale: false,
    aspectRatio: "2.39:1",
    visualStyle: "Cinematic Concept Art",
    shots: [],
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString()
  };

  safeSetStoredStoryboard(scriptId, sceneId, sb);
  return sb;
}

export async function saveStoryboard(scriptId, storyboardData) {
  const sceneId = storyboardData.sceneId || `scene-${storyboardData.sceneNumber || 1}`;
  if (isLocalMode()) {
    return await localRepo.saveStoryboard(scriptId, sceneId, storyboardData);
  }

  // Sync to Cloud Database (Firestore) in background if configured
  syncStoryboardToFirestore(scriptId, sceneId, storyboardData).catch(() => {});

  try {
    const res = await request(`/production/${scriptId}/storyboard`, {
      method: 'POST',
      body: JSON.stringify(storyboardData)
    });
    if (res?.storyboard) {
      safeSetStoredStoryboard(scriptId, res.storyboard.sceneId, res.storyboard);
      return res.storyboard;
    }
  } catch (e) {}

  safeSetStoredStoryboard(scriptId, sceneId, storyboardData);
  return storyboardData;
}

export async function addStoryboardShot(scriptId, sceneId, shotData) {
  try {
    const res = await request(`/production/${scriptId}/storyboard/${sceneId}/shots`, {
      method: 'POST',
      body: JSON.stringify(shotData)
    });
    if (res?.shot) {
      if (res.storyboard) {
        safeSetStoredStoryboard(scriptId, sceneId, res.storyboard);
        syncStoryboardToFirestore(scriptId, sceneId, res.storyboard).catch(() => {});
      }
      return res;
    }
  } catch (e) {}

  const sb = await getStoryboard(scriptId, sceneId);
  if (!Array.isArray(sb.shots)) sb.shots = [];
  const nextOrder = sb.shots.length + 1;
  const shotLetter = String.fromCharCode(65 + ((nextOrder - 1) % 26));
  const shotNumber = shotData.shotNumber || `${sb.sceneNumber || 1}${shotLetter}`;

  const newShot = {
    id: `shot-${Date.now()}`,
    shotNumber,
    order: nextOrder,
    title: shotData.title || `Shot ${shotNumber}`,
    description: shotData.description || "",
    shotSize: shotData.shotSize || "Medium Shot",
    cameraAngle: shotData.cameraAngle || "Eye Level",
    cameraMovement: shotData.cameraMovement || "Static",
    focalLength: shotData.focalLength || "50mm Prime",
    lightingMood: shotData.lightingMood || "Natural Daylight",
    aspectRatio: shotData.aspectRatio || sb.aspectRatio || "2.39:1",
    visualStyle: shotData.visualStyle || sb.visualStyle || "Cinematic Concept Art",
    prompt: shotData.prompt || "",
    negativePrompt: shotData.negativePrompt || "",
    imageUrl: shotData.imageUrl || null,
    imageSource: shotData.imageSource || (shotData.imageUrl ? "imported" : null),
    provider: shotData.provider || null,
    quality: shotData.quality || "standard",
    costEstimate: shotData.costEstimate || null,
    approvalStatus: shotData.approvalStatus || "draft",
    approvalNotes: shotData.approvalNotes || "",
    approvedBy: shotData.approvedBy || null,
    approvedAt: shotData.approvedAt || null,
    directorNotes: shotData.directorNotes || "",
    characters: shotData.characters || [],
    location: shotData.location || "",
    continuity: {
      characterPosition: shotData.continuity?.characterPosition || "",
      screenDirection: shotData.continuity?.screenDirection || "Left to Right",
      eyeline: shotData.continuity?.eyeline || "Eye Level",
      lightingContinuity: shotData.continuity?.lightingContinuity || "",
      costumeState: shotData.continuity?.costumeState || "",
      propPlacement: shotData.continuity?.propPlacement || ""
    },
    history: [],
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString()
  };

  sb.shots.push(newShot);
  sb.updatedAt = new Date().toISOString();
  if (isLocalMode()) {
    const savedSb = await localRepo.saveStoryboard(scriptId, sceneId, sb);
    const savedShot = savedSb.shots.find(s => s.id === newShot.id) || newShot;
    return { storyboard: savedSb, shot: savedShot };
  }
  safeSetStoredStoryboard(scriptId, sceneId, sb);
  syncStoryboardToFirestore(scriptId, sceneId, sb).catch(() => {});
  return { storyboard: sb, shot: newShot };
}

export async function updateStoryboardShot(scriptId, sceneId, shotId, updates) {
  try {
    const res = await request(`/production/${scriptId}/storyboard/${sceneId}/shots/${shotId}`, {
      method: 'PUT',
      body: JSON.stringify(updates)
    });
    if (res?.shot) {
      if (res.storyboard) {
        safeSetStoredStoryboard(scriptId, sceneId, res.storyboard);
        syncStoryboardToFirestore(scriptId, sceneId, res.storyboard).catch(() => {});
      }
      return res;
    }
  } catch (e) {}

  const sb = await getStoryboard(scriptId, sceneId);
  const shot = sb.shots.find(s => s.id === shotId);
  if (!shot) throw new Error("Shot not found");

  if (updates.continuity) {
    updates.continuity = { ...shot.continuity, ...updates.continuity };
  }
  Object.assign(shot, updates, { updatedAt: new Date().toISOString() });
  sb.updatedAt = new Date().toISOString();
  if (isLocalMode()) {
    const savedSb = await localRepo.saveStoryboard(scriptId, sceneId, sb);
    const savedShot = savedSb.shots.find(s => s.id === shotId) || shot;
    return { storyboard: savedSb, shot: savedShot };
  }
  safeSetStoredStoryboard(scriptId, sceneId, sb);
  syncStoryboardToFirestore(scriptId, sceneId, sb).catch(() => {});
  return { storyboard: sb, shot };
}

export async function deleteStoryboardShot(scriptId, sceneId, shotId) {
  if (!isLocalMode()) {
    try {
      const res = await request(`/production/${scriptId}/storyboard/${sceneId}/shots/${shotId}`, {
        method: 'DELETE',
        moduleName: 'storyboard'
      });
      if (res?.success) {
        if (res.storyboard) {
          safeSetStoredStoryboard(scriptId, sceneId, res.storyboard);
          if (res.storyboard.sceneId && res.storyboard.sceneId !== sceneId) {
            safeSetStoredStoryboard(scriptId, res.storyboard.sceneId, res.storyboard);
          }
          await syncStoryboardToFirestore(scriptId, res.storyboard.sceneId || sceneId, res.storyboard).catch(() => {});
        }
        recordDiagnostic({
          module: 'storyboard',
          operation: 'deleteStoryboardShot',
          endpoint: `/production/${scriptId}/storyboard/${sceneId}/shots/${shotId}`,
          method: 'DELETE',
          status: 200,
          outcome: 'success'
        });
        return res;
      }
    } catch (e) {
      if (!shouldFallbackToOfflineCache(e) && e?.status !== 404) {
        throw e;
      }
    }
  }

  let sb = await getStoryboard(scriptId, sceneId);
  let targetSceneId = sb.sceneId || sceneId;
  let idx = (sb.shots || []).findIndex(s => s.id === shotId);
  if (idx === -1 && isLocalMode()) {
    const allLocalSbs = await localRepo.getStoryboards(scriptId);
    const matchingSb = allLocalSbs.find(s => Array.isArray(s.shots) && s.shots.some(sh => sh.id === shotId));
    if (matchingSb) {
      sb = matchingSb;
      targetSceneId = matchingSb.sceneId || sceneId;
      idx = sb.shots.findIndex(s => s.id === shotId);
    }
  }
  if (idx !== -1) {
    const [removed] = sb.shots.splice(idx, 1);
    const cleanRemoved = { ...removed };
    delete cleanRemoved.isDeleted;
    delete cleanRemoved.deletedAt;
    if (cleanRemoved.blobId && (!cleanRemoved.imageUrl || String(cleanRemoved.imageUrl).startsWith('blob:'))) {
      cleanRemoved.imageUrl = `idb-blob://${cleanRemoved.blobId}`;
    } else if (typeof cleanRemoved.imageUrl === 'string' && cleanRemoved.imageUrl.startsWith('blob:')) {
      cleanRemoved.imageUrl = localRepo.canonicalizeBlobUri(cleanRemoved.imageUrl);
    }
    sb.shots.forEach((s, i) => { s.order = i + 1; });
    sb.updatedAt = new Date().toISOString();
    if (isLocalMode()) {
      const bin = await localRepo.getStoryboardRecycleBin(scriptId);
      const binEntry = {
        id: `bin-shot-${cleanRemoved.id || Date.now()}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 5)}`,
        type: 'shot',
        itemType: 'shot',
        scriptId,
        sceneId: targetSceneId,
        originalSceneId: targetSceneId,
        sceneHeading: sb.sceneHeading || `Scene ${sb.sceneNumber || 1}`,
        shotNumber: cleanRemoved.shotNumber || '',
        title: cleanRemoved.title || `Shot ${cleanRemoved.shotNumber || ''}`,
        shot: cleanRemoved,
        data: cleanRemoved,
        deletedAt: new Date().toISOString()
      };
      await localRepo.saveStoryboardRecycleBin(scriptId, [binEntry, ...bin]);
      const savedSb = await localRepo.saveStoryboard(scriptId, targetSceneId, sb);
      recordDiagnostic({ module: 'storyboard', operation: 'deleteStoryboardShot_local', outcome: 'success' });
      return { success: true, removedId: shotId, storyboard: savedSb, recycleItem: binEntry };
    }
    safeSetStoredStoryboard(scriptId, targetSceneId, sb);
    await syncStoryboardToFirestore(scriptId, targetSceneId, sb).catch(() => {});
  }
  return { success: true, removedId: shotId, storyboard: sb };
}

export async function reorderStoryboardShots(scriptId, sceneId, shotIds = []) {
  try {
    const res = await request(`/production/${scriptId}/storyboard/${sceneId}/reorder`, {
      method: 'POST',
      body: JSON.stringify({ shotIds })
    });
    if (res?.storyboard) {
      safeSetStoredStoryboard(scriptId, sceneId, res.storyboard);
      return res;
    }
  } catch (e) {}

  const sb = await getStoryboard(scriptId, sceneId);
  const map = new Map(sb.shots.map(s => [s.id, s]));
  const reordered = [];
  for (const id of shotIds) {
    if (map.has(id)) {
      reordered.push(map.get(id));
      map.delete(id);
    }
  }
  for (const remaining of map.values()) {
    reordered.push(remaining);
  }
  reordered.forEach((s, idx) => { s.order = idx + 1; });
  sb.shots = reordered;
  sb.updatedAt = new Date().toISOString();
  if (isLocalMode()) {
    const savedSb = await localRepo.saveStoryboard(scriptId, sceneId, sb);
    return { storyboard: savedSb };
  }
  safeSetStoredStoryboard(scriptId, sceneId, sb);
  syncStoryboardToFirestore(scriptId, sceneId, sb).catch(() => {});
  return { storyboard: sb };
}

export async function approveStoryboardShot(scriptId, sceneId, shotId, status = 'approved', notes = '') {
  try {
    const res = await request(`/production/${scriptId}/storyboard/${sceneId}/shots/${shotId}/approve`, {
      method: 'POST',
      body: JSON.stringify({ status, notes })
    });
    if (res?.shot) {
      if (res.storyboard) {
        safeSetStoredStoryboard(scriptId, sceneId, res.storyboard);
        syncStoryboardToFirestore(scriptId, sceneId, res.storyboard).catch(() => {});
      }
      return res;
    }
  } catch (e) {}

  const sb = await getStoryboard(scriptId, sceneId);
  const shot = sb.shots.find(s => s.id === shotId);
  if (shot) {
    shot.approvalStatus = status;
    shot.approvalNotes = notes || shot.approvalNotes || "";
    shot.approvedBy = (localRepo.getCachedProfile()?.name || "Local Writer") + " (Owner)";
    shot.approvedAt = new Date().toISOString();
    shot.updatedAt = new Date().toISOString();
    sb.updatedAt = new Date().toISOString();
    if (isLocalMode()) {
      const savedSb = await localRepo.saveStoryboard(scriptId, sceneId, sb);
      return { storyboard: savedSb, shot: savedSb.shots.find(s => s.id === shotId) || shot };
    }
    safeSetStoredStoryboard(scriptId, sceneId, sb);
    syncStoryboardToFirestore(scriptId, sceneId, sb).catch(() => {});
  }
  return { storyboard: sb, shot };
}

export async function batchApproveStoryboardShots(scriptId, sceneId, shotIds = [], status = 'approved', notes = '') {
  try {
    const res = await request(`/production/${scriptId}/storyboard/${sceneId}/batch-approve`, {
      method: 'POST',
      body: JSON.stringify({ shotIds, status, notes })
    });
    if (res?.storyboard) {
      safeSetStoredStoryboard(scriptId, sceneId, res.storyboard);
      syncStoryboardToFirestore(scriptId, sceneId, res.storyboard).catch(() => {});
      return res;
    }
  } catch (e) {}

  const sb = await getStoryboard(scriptId, sceneId);
  let count = 0;
  const ownerName = (localRepo.getCachedProfile()?.name || "Local Writer") + " (Owner)";
  for (const s of sb.shots) {
    if (shotIds.includes(s.id)) {
      s.approvalStatus = status;
      if (notes) s.approvalNotes = notes;
      s.approvedBy = ownerName;
      s.approvedAt = new Date().toISOString();
      s.updatedAt = new Date().toISOString();
      count++;
    }
  }
  sb.updatedAt = new Date().toISOString();
  if (isLocalMode()) {
    const savedSb = await localRepo.saveStoryboard(scriptId, sceneId, sb);
    return { storyboard: savedSb, affectedCount: count };
  }
  safeSetStoredStoryboard(scriptId, sceneId, sb);
  syncStoryboardToFirestore(scriptId, sceneId, sb).catch(() => {});
  return { storyboard: sb, affectedCount: count };
}

export async function createStoryboardJob(scriptId, params = {}) {
  return await request(`/production/${scriptId}/storyboard/jobs/generate`, {
    method: 'POST',
    body: JSON.stringify(params)
  });
}

export async function getStoryboardJob(scriptId, jobId) {
  return await request(`/production/${scriptId}/storyboard/jobs/${jobId}`);
}

export async function generateStoryboardShot(scriptId, params = {}, onProgress = null) {
  const provider = params.provider || "pollinations-flux";

  // If user explicitly chose built-in vector concept engine
  if (provider === "scriptora-concept") {
    if (!isLocalMode()) {
      try {
        const res = await request(`/production/${scriptId}/storyboard/generate-shot`, {
          method: 'POST',
          body: JSON.stringify(params)
        });
        if (res?.imageUrl) {
          res.imageUrl = resolveStoryboardAssetUrl(res.imageUrl, params.shotNumber);
          return res;
        }
      } catch (_) {}
    }

    // Built-in procedural concept sketch for local / offline vector mode
    const esc = (s = '') => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
    const shotLabel = esc(`${params.shotNumber || '1A'} · ${params.shotSize || 'Medium Shot'}`);
    const headingLabel = esc((params.sceneHeading || 'STORYBOARD CONCEPT').slice(0, 48));
    const promptSnippet = esc((params.prompt || params.description || 'Procedural storyboard frame').slice(0, 72));
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1200 675" width="1200" height="675"><rect width="1200" height="675" fill="#111827"/><rect x="40" y="40" width="1120" height="595" fill="none" stroke="#374151" stroke-width="2" stroke-dasharray="10 8"/><line x1="400" y1="40" x2="400" y2="635" stroke="#1f2937" stroke-width="1.5"/><line x1="800" y1="40" x2="800" y2="635" stroke="#1f2937" stroke-width="1.5"/><line x1="40" y1="238" x2="1160" y2="238" stroke="#1f2937" stroke-width="1.5"/><line x1="40" y1="437" x2="1160" y2="437" stroke="#1f2937" stroke-width="1.5"/><circle cx="600" cy="310" r="88" fill="none" stroke="#4b5563" stroke-width="2.5"/><text x="600" y="190" text-anchor="middle" fill="#60a5fa" font-family="monospace" font-size="22" font-weight="700">${shotLabel}</text><text x="600" y="318" text-anchor="middle" fill="#e5e7eb" font-family="system-ui, sans-serif" font-size="24" font-weight="600">${headingLabel}</text><text x="600" y="490" text-anchor="middle" fill="#9ca3af" font-family="system-ui, sans-serif" font-size="18">${promptSnippet}</text></svg>`;
    if (isLocalMode() && typeof Blob !== 'undefined') {
      const svgBlob = new Blob([svg], { type: 'image/svg+xml' });
      const stored = await localRepo.saveStoryboardBlob(svgBlob, {
        scriptId,
        sceneId: params.sceneId || null,
        shotId: params.shotId || null,
        mimeType: 'image/svg+xml'
      });
      return {
        imageUrl: stored.blobUri,
        previewUrl: stored.objectUrl,
        blobId: stored.blobId,
        provider: "scriptora-concept",
        quality: params.quality || "hd",
        costEstimate: "Free (Built-in Local)",
        prompt: params.prompt || ""
      };
    }
    return {
      imageUrl: `data:image/svg+xml;utf8,${encodeURIComponent(svg)}`,
      provider: "scriptora-concept",
      quality: params.quality || "hd",
      costEstimate: "Free (Built-in)",
      prompt: params.prompt || ""
    };
  }

  // In local-first mode, generate directly via client-side Pollinations FLUX.1 & store binary Blob in IndexedDB
  if (isLocalMode()) {
    return await generateClientPollinationsShot({ ...params, scriptId }, onProgress);
  }

  // Real AI Generation (Pollinations FLUX.1 / Cloud Providers) via Asynchronous Job Pipeline
  try {
    const jobInit = await createStoryboardJob(scriptId, { ...params, provider });
    if (jobInit && jobInit.jobId) {
      const { jobId } = jobInit;
      const startTime = Date.now();
      const maxWaitMs = 50000; // 50s max polling

      while (Date.now() - startTime < maxWaitMs) {
        await new Promise(r => setTimeout(r, 2000));
        const job = await getStoryboardJob(scriptId, jobId);
        if (!job) break;

        if (typeof onProgress === 'function') {
          onProgress(job);
        }

        if (job.status === 'completed' && job.result?.imageUrl) {
          job.result.imageUrl = resolveStoryboardAssetUrl(job.result.imageUrl, params.shotNumber);
          return job.result;
        }

        if (job.status === 'failed') {
          throw new Error(job.error || 'AI generation failed');
        }
      }
    }
  } catch (jobErr) {
    if (jobErr.message && !jobErr.message.includes('404') && !jobErr.message.includes('not found')) {
      // Re-throw honest errors from the provider (e.g. rate-limit, auth, timeout)
      throw jobErr;
    }
  }

  // Direct synchronous fallback if job endpoint unavailable
  try {
    const res = await request(`/production/${scriptId}/storyboard/generate-shot`, {
      method: 'POST',
      body: JSON.stringify({ ...params, provider })
    });
    if (res?.imageUrl) {
      res.imageUrl = resolveStoryboardAssetUrl(res.imageUrl, params.shotNumber);
      return res;
    }
  } catch (backendErr) {
    if (backendErr.message && !backendErr.message.includes('404') && !backendErr.message.includes('not found') && !backendErr.message.includes('Failed to fetch')) {
      throw backendErr;
    }
    // Backend offline / static deploy fallback (e.g. GitHub Pages without running local backend)
    console.info('[Storyboard AI] Backend unavailable, executing direct client-side Pollinations FLUX generation...');
    const clientRes = await generateClientPollinationsShot(params, onProgress);
    if (clientRes?.imageUrl && isCloudConfigured().isConfigured) {
      try {
        const uploadRes = await uploadImageToCloud(clientRes.imageUrl, scriptId);
        if (uploadRes?.success && uploadRes.cloudStorageUrl) {
          clientRes.cloudStorageUrl = uploadRes.cloudStorageUrl;
          clientRes.imageUrl = uploadRes.cloudStorageUrl;
        }
      } catch (_) {}
    }
    return clientRes;
  }

  throw new Error('Image generation returned empty from provider');
}

export async function generateClientPollinationsShot(params = {}, onProgress = null) {
  // Use centralized prompt builder to respect every visual setting
  const built = buildStoryboardGenerationPrompt(params);
  const {
    pollinationsUrl: cdnUrl,
    width,
    height,
    seed,
    model,
    fullPrompt,
    cleanUserPrompt,
    effectiveSettings
  } = built;

  if (typeof onProgress === 'function') {
    onProgress({ status: 'processing', progress: 50, statusMessage: `Synthesizing ${effectiveSettings.visualStyle} frame with FLUX.1...` });
  }

  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), 40000);

  try {
    const resp = await fetch(cdnUrl, {
      method: 'GET',
      signal: controller.signal
    });
    clearTimeout(timeoutId);

    if (!resp.ok) {
      const text = await resp.text().catch(() => "");
      let errJson = null;
      try { errJson = JSON.parse(text); } catch (_) {}
      const errorMsg = errJson?.error?.message || errJson?.message || text || `HTTP ${resp.status}`;
      if (resp.status === 402 || resp.status === 429 || errorMsg.includes("limit") || errorMsg.includes("45 seconds")) {
        throw new Error("Pollinations free tier rate limit reached (1 image per 45s). Please wait a moment and click Retry.");
      }
      throw new Error(`Pollinations AI error (${resp.status}): ${errorMsg}`);
    }

    const contentType = resp.headers.get("content-type") || "";
    if (contentType.includes("application/json")) {
      const json = await resp.json().catch(() => ({}));
      throw new Error(json.error?.message || json.message || "Pollinations returned non-image response");
    }

    let finalImageUrl = cdnUrl;
    let previewUrl = cdnUrl;
    let blobId = null;

    if (isLocalMode()) {
      const blob = await resp.blob();
      if (!blob || blob.size === 0) {
        throw new Error("Generated image binary was empty.");
      }
      const stored = await localRepo.saveStoryboardBlob(blob, {
        scriptId: params.scriptId || null,
        sceneId: params.sceneId || null,
        shotId: params.shotId || null,
        mimeType: blob.type || contentType || 'image/jpeg'
      });
      finalImageUrl = stored.blobUri;
      previewUrl = stored.objectUrl;
      blobId = stored.blobId;
    }

    return {
      imageUrl: finalImageUrl,
      previewUrl,
      blobId,
      sourceUrl: cdnUrl,
      cdnUrl: cdnUrl,
      provider: "pollinations-flux",
      model: model || "flux",
      quality: effectiveSettings.quality || params.quality || "Standard Draft",
      costEstimate: "Free (Pollinations AI)",
      prompt: cleanUserPrompt,
      fullPrompt,
      visualStyle: effectiveSettings.visualStyle,
      aspectRatio: effectiveSettings.aspectRatio,
      shotSize: effectiveSettings.shotSize,
      cameraAngle: effectiveSettings.cameraAngle,
      lens: effectiveSettings.lens,
      focalLength: effectiveSettings.lens,
      lighting: effectiveSettings.lighting,
      lightingMood: effectiveSettings.lighting,
      shotType: effectiveSettings.shotType,
      cameraMovement: effectiveSettings.cameraMovement,
      screenDirection: effectiveSettings.screenDirection,
      shotTitle: effectiveSettings.shotTitle,
      directorNotes: effectiveSettings.directorNotes,
      effectiveSettings,
      seed,
      width,
      height,
      timestamp: new Date().toISOString()
    };
  } catch (err) {
    clearTimeout(timeoutId);
    if (err.name === 'AbortError') {
      throw new Error("Pollinations AI generation timed out (40s). Please click Retry.");
    }
    throw err;
  }
}

export async function generateStoryboardSequence(scriptId, sceneId, params = {}) {
  if (!isLocalMode()) {
    try {
      const res = await request(`/production/${scriptId}/storyboard/generate-sequence`, {
        method: 'POST',
        body: JSON.stringify({ sceneId, ...params })
      });
      if (res?.proposedShots) return res;
    } catch (e) {
      if (params.provider && params.provider !== 'scriptora-concept') {
        throw e;
      }
    }
  }

  // Offline sequence generation fallback
  const scenes = await getProductionScenes(scriptId);
  const sceneNum = Number(String(sceneId).replace('scene-', '')) || 1;
  const scene = scenes.find(s => s.id === sceneId || s.sceneNumber === sceneNum) || {
    heading: `SCENE ${sceneNum} - UNTITLED`,
    dayNight: "DAY",
    snippet: ""
  };

  const beats = [
    { num: `${sceneNum}A`, title: "Establishing Spatial Depth", size: "Wide Shot", angle: "High Angle", lens: "24mm Wide", desc: `Wide environmental view establishing spatial layout of ${scene.heading}.` },
    { num: `${sceneNum}B`, title: "Character Blocking & Entry", size: "Medium Two-Shot", angle: "Eye Level", lens: "50mm Prime", desc: `Two-shot tracking entry as characters coordinate actions.` },
    { num: `${sceneNum}C`, title: "Dramatic Focal Climax Beat", size: "Close-Up", angle: "Dutch Angle", lens: "85mm Portrait", desc: `Close-up reaction highlighting emotional stakes and sudden anomaly.` },
    { num: `${sceneNum}D`, title: "Critical Action Insert", size: "Extreme Close-Up", angle: "Low Angle", lens: "35mm Macro", desc: `Macro insert of tactile equipment interaction and valve override.` }
  ];

  const requestedCount = Math.max(1, Math.min(4, Number(params.shotCount || params.count || 4)));
  const beatsToGenerate = beats.slice(0, requestedCount);

  const proposedShots = beatsToGenerate.map((b, i) => ({
    id: `prop-shot-${Date.now()}-${i}`,
    shotNumber: b.num,
    order: i + 1,
    title: b.title,
    description: b.desc,
    shotSize: b.size,
    cameraAngle: b.angle,
    cameraMovement: i === 1 ? "Tracking Dolly" : "Static",
    focalLength: b.lens,
    lightingMood: scene.dayNight === 'NIGHT' ? "Low-Key Shadow" : "Daylight Dust",
    aspectRatio: params.aspectRatio || "2.39:1",
    visualStyle: params.visualStyle || "Cinematic Concept Art",
    prompt: `${b.size} of ${scene.heading}: ${scene.snippet}`,
    imageUrl: createSvgFrame(b.num, `${params.aspectRatio || '2.39:1'} · ${b.lens}`, scene.heading, b.size),
    imageSource: "ai",
    provider: "scriptora-concept",
    quality: "hd",
    costEstimate: "Free (Built-in)",
    approvalStatus: "proposed",
    approvalNotes: "AI proposed sequence beat. Review and approve to confirm.",
    approvedBy: null,
    approvedAt: null,
    directorNotes: "",
    characters: scene.cast || [],
    location: scene.heading,
    continuity: {
      characterPosition: i % 2 === 0 ? "Screen Left" : "Screen Right",
      screenDirection: "Left to Right",
      eyeline: i % 2 === 0 ? "Looking Screen Right" : "Looking Screen Left",
      lightingContinuity: scene.dayNight === 'NIGHT' ? "Low key, cyan rim" : "Direct desert sun",
      costumeState: "Production baseline",
      propPlacement: "Standard tactical staging"
    },
    history: []
  }));

  return {
    sceneHeading: scene.heading,
    sceneNumber: sceneNum,
    proposedShots
  };
}

function createSvgFrame(shotNum, lensInfo, heading, sizeLabel, style = "Cinematic Concept Art", ratio = "2.39:1") {
  let width = 1200;
  let height = 502;
  if (ratio === "16:9") height = 675;
  if (ratio === "4:3") height = 900;
  if (ratio === "9:16") { width = 675; height = 1200; }

  const isNight = heading.toUpperCase().includes('NIGHT');
  const isPencil = (style || "").toLowerCase().includes('pencil');
  const isInk = (style || "").toLowerCase().includes('ink');
  const isAnime = (style || "").toLowerCase().includes('anime') || (style || "").toLowerCase().includes('illustration');

  let bgStart = isNight ? "%23090d16" : "%23292524";
  let bgEnd = isNight ? "%23020617" : "%231c1917";
  let accent = isNight ? "%2338bdf8" : "%23f59e0b";
  let rim = isNight ? "%2306b6d4" : "%23fbbf24";
  let sil = "%23020617";
  let stroke = "%23ffffff";
  let gridOp = "0.08";

  if (isPencil) {
    bgStart = "%23f5f5f4";
    bgEnd = "%23e7e5e4";
    accent = "%2357534e";
    rim = "%2378716c";
    sil = "%2344403c";
    stroke = "%23292524";
    gridOp = "0.15";
  } else if (isInk) {
    bgStart = "%230a0a0a";
    bgEnd = "%23000000";
    accent = "%23ffffff";
    rim = "%23e2e8f0";
    sil = "%230f172a";
  } else if (isAnime) {
    bgStart = "%231e1035";
    bgEnd = "%230f0728";
    accent = "%23ec4899";
    rim = "%2338bdf8";
  }

  let silH = 240;
  let silY = height - 260;
  if (sizeLabel && sizeLabel.includes("Wide")) { silH = 100; silY = height - 140; }
  else if (sizeLabel && sizeLabel.includes("Close") && !sizeLabel.includes("Extreme")) { silH = 400; silY = height - 420; }
  else if (sizeLabel && sizeLabel.includes("Extreme")) { silH = 540; silY = height - 550; }

  const isTwoShot = sizeLabel && sizeLabel.includes("Two-Shot");

  const svg = `<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 ${width} ${height}' width='${width}' height='${height}'>
    <defs>
      <linearGradient id='bg2' x1='0' y1='0' x2='0' y2='1'>
        <stop offset='0%' stop-color='${bgStart}'/>
        <stop offset='100%' stop-color='${bgEnd}'/>
      </linearGradient>
      <radialGradient id='rimLight2' cx='70%' cy='30%' r='65%'>
        <stop offset='0%' stop-color='${rim}' stop-opacity='0.4'/>
        <stop offset='100%' stop-color='${bgEnd}' stop-opacity='0'/>
      </radialGradient>
      <pattern id='grid2' width='40' height='40' patternUnits='userSpaceOnUse'>
        <path d='M 40 0 L 0 0 0 40' fill='none' stroke='${stroke}' stroke-width='0.5' opacity='${gridOp}'/>
      </pattern>
    </defs>
    <rect width='${width}' height='${height}' fill='url(%23bg2)'/>
    <rect width='${width}' height='${height}' fill='url(%23rimLight2)'/>
    <rect width='${width}' height='${height}' fill='url(%23grid2)'/>
    
    <line x1='0' y1='${Math.round(height * 0.63)}' x2='${width}' y2='${Math.round(height * 0.63)}' stroke='${accent}' stroke-width='1.2' opacity='0.35' stroke-dasharray='5,5'/>
    
    ${isTwoShot ? `
      <g transform='translate(${Math.round(width * 0.35)}, ${Math.round(silY)})'>
        <circle cx='0' cy='${Math.round(-silH * 0.35)}' r='${Math.round(silH * 0.12)}' fill='%230f172a' stroke='${rim}' stroke-width='1.5'/>
        <path d='M ${Math.round(-silH * 0.2)} ${Math.round(-silH * 0.2)} Q 0 ${Math.round(-silH * 0.26)} ${Math.round(silH * 0.2)} ${Math.round(-silH * 0.2)} L ${Math.round(silH * 0.25)} ${silH} L ${Math.round(-silH * 0.25)} ${silH} Z' fill='${sil}' stroke='${accent}' stroke-width='1.2'/>
      </g>
      <g transform='translate(${Math.round(width * 0.65)}, ${Math.round(silY)})'>
        <circle cx='0' cy='${Math.round(-silH * 0.35)}' r='${Math.round(silH * 0.12)}' fill='%230f172a' stroke='${accent}' stroke-width='1.5'/>
        <path d='M ${Math.round(-silH * 0.2)} ${Math.round(-silH * 0.2)} Q 0 ${Math.round(-silH * 0.26)} ${Math.round(silH * 0.2)} ${Math.round(-silH * 0.2)} L ${Math.round(silH * 0.25)} ${silH} L ${Math.round(-silH * 0.25)} ${silH} Z' fill='${sil}' stroke='${rim}' stroke-width='1.2'/>
      </g>
    ` : `
      <g transform='translate(${Math.round(width / 2)}, ${Math.round(silY)})'>
        <circle cx='0' cy='${Math.round(-silH * 0.35)}' r='${Math.round(silH * 0.12)}' fill='%230f172a' stroke='${rim}' stroke-width='1.5'/>
        <path d='M ${Math.round(-silH * 0.22)} ${Math.round(-silH * 0.2)} Q 0 ${Math.round(-silH * 0.28)} ${Math.round(silH * 0.22)} ${Math.round(-silH * 0.2)} L ${Math.round(silH * 0.28)} ${silH} L ${Math.round(-silH * 0.28)} ${silH} Z' fill='${sil}' stroke='${accent}' stroke-width='1.2'/>
      </g>
    `}

    <!-- Telemetry -->
    <rect x='24' y='24' width='140' height='26' rx='6' fill='black' opacity='0.7'/>
    <circle cx='36' cy='37' r='4' fill='%23ef4444'/>
    <text x='48' y='42' fill='white' font-family='monospace' font-size='11' font-weight='bold'>REC · ${shotNum}</text>
    
    <rect x='${width - 240}' y='24' width='216' height='46' rx='6' fill='black' opacity='0.7'/>
    <text x='${width - 34}' y='41' text-anchor='end' fill='${accent}' font-family='monospace' font-size='12' font-weight='bold'>${lensInfo}</text>
    <text x='${width - 34}' y='60' text-anchor='end' fill='white' opacity='0.85' font-family='sans-serif' font-size='10'>${sizeLabel}</text>

    <rect x='0' y='${height - 36}' width='${width}' height='36' fill='black' opacity='0.85'/>
    <text x='24' y='${height - 13}' fill='white' font-family='sans-serif' font-size='12' font-weight='bold'>${heading}</text>
    <text x='${width - 24}' y='${height - 13}' text-anchor='end' fill='${rim}' font-family='sans-serif' font-size='11'>SCRIPTORA CONCEPT ENGINE · ${(style || "CINEMATIC").toUpperCase()}</text>
  </svg>`;

  return `data:image/svg+xml;utf8,${encodeURIComponent(svg)}`;
}


export async function restoreStoryboardShotVersion(scriptId, sceneId, shotId, historyIndex) {
  try {
    const res = await request(`/production/${scriptId}/storyboard/${sceneId}/shots/${shotId}/restore`, {
      method: 'POST',
      body: JSON.stringify({ historyIndex })
    });
    if (res?.shot) {
      if (res.storyboard) {
        safeSetStoredStoryboard(scriptId, sceneId, res.storyboard);
      }
      return res;
    }
  } catch (e) {}

  const sb = await getStoryboard(scriptId, sceneId);
  const shot = sb.shots.find(s => s.id === shotId);
  if (shot && Array.isArray(shot.history) && shot.history[historyIndex]) {
    const target = shot.history[historyIndex];
    shot.history.push({
      previousImageUrl: shot.imageUrl,
      previousPrompt: shot.prompt,
      provider: shot.provider || "scriptora-concept",
      quality: shot.quality || "hd",
      approvalStatus: shot.approvalStatus || "draft",
      sourceVersion: sb.sourceVersion || "Draft 1.0",
      timestamp: new Date().toISOString(),
      updatedBy: (localRepo.getCachedProfile()?.name || "Local Writer") + " (Owner)"
    });
    shot.imageUrl = target.previousImageUrl;
    if (target.previousPrompt) shot.prompt = target.previousPrompt;
    if (target.provider) shot.provider = target.provider;
    if (target.approvalStatus) shot.approvalStatus = target.approvalStatus;
    shot.updatedAt = new Date().toISOString();
    sb.updatedAt = new Date().toISOString();
    if (isLocalMode()) {
      const savedSb = await localRepo.saveStoryboard(scriptId, sceneId, sb);
      return { storyboard: savedSb, shot: savedSb.shots.find(s => s.id === shotId) || shot };
    }
    safeSetStoredStoryboard(scriptId, sceneId, sb);
  }
  return { storyboard: sb, shot };
}


export async function getStoryboardPreferences() {
  if (isLocalMode()) {
    return await localRepo.getStoryboardPreferences();
  }
  const prefKey = getUserStorageKey('storyboard_preferences');
  try {
    const res = await request('/production/storyboard/preferences');
    if (res?.preferences) {
      localStorage.setItem(prefKey, JSON.stringify(res.preferences));
      return res.preferences;
    }
  } catch (err) {
    if (!shouldFallbackToOfflineCache(err)) throw err;
  }
  const cached = localStorage.getItem(prefKey);
  if (cached) {
    try { return JSON.parse(cached); } catch (_) {}
  }
  return {
    defaultStyle: "Concept Art",
    defaultAspectRatio: "2.39:1",
    defaultShotSize: "Medium Shot",
    defaultCameraAngle: "Eye Level",
    defaultLens: "50mm Prime",
    defaultLighting: "Auto / Scene-based",
    experienceLevel: "Intermediate"
  };
}

export async function saveStoryboardPreferences(prefs = {}) {
  if (isLocalMode()) {
    return await localRepo.saveStoryboardPreferences(prefs);
  }
  const prefKey = getUserStorageKey('storyboard_preferences');
  try {
    const res = await request('/production/storyboard/preferences', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(prefs)
    });
    if (res?.preferences) {
      localStorage.setItem(prefKey, JSON.stringify(res.preferences));
      return res.preferences;
    }
  } catch (err) {
    if (!shouldFallbackToOfflineCache(err)) throw err;
  }
  const current = await getStoryboardPreferences();
  const updated = { ...current, ...prefs };
  localStorage.setItem(prefKey, JSON.stringify(updated));
  return updated;
}

export async function getStoryboardRecycleBin(scriptId, { scope = 'script' } = {}) {
  if (isLocalMode()) {
    return (scope === 'user' || !scriptId)
      ? await localRepo.getAllUserStoryboardRecycleBin()
      : await localRepo.getStoryboardRecycleBin(scriptId);
  }
  if (scope === 'user' || !scriptId) {
    const res = await request('/storyboard/recycle-bin');
    return Array.isArray(res?.items) ? res.items : [];
  }
  const rbKey = getUserStorageKey(`storyboard_rb_${scriptId}`);
  try {
    const res = await request(`/production/${scriptId}/storyboard/recycle-bin`);
    if (res?.items) {
      localStorage.setItem(rbKey, JSON.stringify(res.items));
      return res.items;
    }
  } catch (err) {
    if (!shouldFallbackToOfflineCache(err)) throw err;
  }
  const cached = localStorage.getItem(rbKey);
  if (cached) {
    try { return JSON.parse(cached); } catch (_) {}
  }
  return [];
}

function localBlobIdReferencedAnywhere(blobId, allStoryboards = [], remainingBin = []) {
  if (!blobId) return false;
  const checkShotRefs = (shot) => {
    if (!shot) return false;
    if (shot.blobId === blobId) return true;
    if (localRepo.extractBlobId(shot.imageUrl) === blobId) return true;
    if (Array.isArray(shot.history)) {
      return shot.history.some(h => h?.blobId === blobId || localRepo.extractBlobId(h?.previousImageUrl || h?.imageUrl) === blobId);
    }
    return false;
  };
  for (const sb of (allStoryboards || [])) {
    if (Array.isArray(sb?.shots) && sb.shots.some(checkShotRefs)) return true;
  }
  for (const entry of (remainingBin || [])) {
    if (entry?.shot && checkShotRefs(entry.shot)) return true;
    if (entry?.data && checkShotRefs(entry.data)) return true;
    if (Array.isArray(entry?.shots) && entry.shots.some(checkShotRefs)) return true;
    if (Array.isArray(entry?.storyboard?.shots) && entry.storyboard.shots.some(checkShotRefs)) return true;
  }
  return false;
}

export async function restoreStoryboardRecycleBinItem(scriptId, itemId, { restoreParent = false } = {}) {
  if (isLocalMode()) {
    const parent = await localRepo.getScript(scriptId);
    if (parent && (parent.inRecycleBin || parent.deletedAt)) {
      if (!restoreParent) {
        const err = new Error(
          `Parent screenplay "${parent.title}" is currently in the Recycle Bin. Restore "${parent.title}" together with this storyboard item?`
        );
        err.status = 409;
        err.code = 'PARENT_SCRIPT_IN_RECYCLE_BIN';
        err.parentScriptId = parent.id;
        err.parentScriptTitle = parent.title;
        throw err;
      }
      await localRepo.restoreScriptFromRecycleBin(scriptId, { restoreChildren: false });
    }
    const bin = await localRepo.getStoryboardRecycleBin(scriptId);
    const target = bin.find(i => i.id === itemId);
    if (!target) return { success: false, error: 'Recycle bin item not found' };

    const targetSceneId = target.sceneId || target.originalSceneId || target.storyboard?.sceneId || 'scene-1';
    const itemType = target.itemType || target.type || (Array.isArray(target.shots) || target.storyboard ? 'scene' : 'shot');
    let savedStoryboard = null;

    if (itemType === 'scene') {
      const sb = await getStoryboard(scriptId, targetSceneId);
      const rawShots = Array.isArray(target.shots)
        ? target.shots
        : (Array.isArray(target.storyboard?.shots) ? target.storyboard.shots : (Array.isArray(target.data?.shots) ? target.data.shots : []));
      const mergedMap = new Map((sb.shots || []).map(s => [s.id, s]));
      for (const s of rawShots) {
        const clean = { ...s };
        delete clean.isDeleted;
        delete clean.deletedAt;
        clean.restoredAt = new Date().toISOString();
        if (!clean.id) clean.id = `shot-${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
        mergedMap.set(clean.id, clean);
      }
      sb.shots = Array.from(mergedMap.values()).map((s, idx) => ({ ...s, order: idx + 1 }));
      savedStoryboard = await saveStoryboard(scriptId, sb);
    } else if (target.shot || target.data) {
      const sb = await getStoryboard(scriptId, targetSceneId);
      const cleanShot = { ...(target.shot || target.data) };
      delete cleanShot.isDeleted;
      delete cleanShot.deletedAt;
      cleanShot.restoredAt = new Date().toISOString();
      cleanShot.updatedAt = cleanShot.restoredAt;
      if (!cleanShot.id) {
        cleanShot.id = `shot-${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
      }
      if (cleanShot.blobId && (!cleanShot.imageUrl || String(cleanShot.imageUrl).startsWith('blob:'))) {
        cleanShot.imageUrl = `idb-blob://${cleanShot.blobId}`;
      }
      const existingIdx = (sb.shots || []).findIndex(s => s.id === cleanShot.id);
      if (existingIdx !== -1) {
        sb.shots[existingIdx] = cleanShot;
      } else {
        sb.shots = [...(sb.shots || []), cleanShot];
      }
      sb.shots.forEach((s, idx) => { s.order = idx + 1; });
      savedStoryboard = await saveStoryboard(scriptId, sb);
    }

    const remaining = bin.filter(i => i.id !== itemId);
    await localRepo.saveStoryboardRecycleBin(scriptId, remaining);
    recordDiagnostic({ module: 'storyboard', operation: 'restoreRecycleBinItem_local', outcome: 'success' });
    return { success: true, storyboard: savedStoryboard, restoredSceneId: targetSceneId, parentRestored: Boolean(parent && restoreParent) };
  }
  const rbKey = getUserStorageKey(`storyboard_rb_${scriptId}`);
  const res = await request(`/production/${scriptId}/storyboard/recycle-bin/restore`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ itemId, restoreParent }),
    moduleName: 'storyboard'
  });
  if (res?.success) {
    if (res.storyboard) {
      const sceneKeyId = res.storyboard.sceneId || 'scene-1';
      safeSetStoredStoryboard(scriptId, sceneKeyId, res.storyboard);
      await syncStoryboardToFirestore(scriptId, sceneKeyId, res.storyboard).catch(() => {});
    }
    const cachedRaw = localStorage.getItem(rbKey);
    if (cachedRaw) {
      try {
        const parsed = JSON.parse(cachedRaw);
        if (Array.isArray(parsed)) {
          localStorage.setItem(rbKey, JSON.stringify(parsed.filter(i => i.id !== itemId)));
        }
      } catch (_) {}
    }
    recordDiagnostic({ module: 'storyboard', operation: 'restoreRecycleBinItem', outcome: 'success' });
    return res;
  }
  return res || { success: false, error: 'Failed to restore item' };
}

export async function restoreAllStoryboardRecycleBin({ scriptId = null, restoreParent = false } = {}) {
  if (isLocalMode()) {
    const items = scriptId ? await localRepo.getStoryboardRecycleBin(scriptId) : await localRepo.getAllUserStoryboardRecycleBin();
    if (items.length === 0) return { success: true, restoredCount: 0, failures: [] };
    const missingParents = items.filter(i => i.parentInRecycleBin);
    if (missingParents.length > 0 && !restoreParent) {
      const first = missingParents[0];
      const err = new Error(`Parent screenplay "${first.parentScriptTitle}" is in the Recycle Bin. Restore required parent screenplay(s) together with these storyboard items?`);
      err.status = 409;
      err.code = 'PARENT_SCRIPT_IN_RECYCLE_BIN';
      err.parentScriptId = first.parentScriptId;
      err.parentScriptTitle = first.parentScriptTitle;
      throw err;
    }
    let restoredCount = 0;
    for (const item of items) {
      await restoreStoryboardRecycleBinItem(item.scriptId, item.id, { restoreParent });
      restoredCount += 1;
    }
    return { success: true, restoredCount, failures: [] };
  }
  return await request('/storyboard/recycle-bin/restore-all', {
    method: 'POST',
    body: JSON.stringify({ scriptId, restoreParent }),
    moduleName: 'storyboard'
  });
}

export async function bulkDeleteStoryboardRecycleBinItems(items = []) {
  if (isLocalMode()) {
    let deletedCount = 0;
    for (const p of items || []) {
      if (p?.scriptId && p?.itemId) {
        await permanentlyDeleteStoryboardRecycleBinItem(p.scriptId, p.itemId);
        deletedCount += 1;
      }
    }
    return { success: true, deletedCount };
  }
  return await request('/storyboard/recycle-bin/bulk-delete', {
    method: 'POST',
    body: JSON.stringify({ items }),
    moduleName: 'storyboard'
  });
}

export async function permanentlyDeleteStoryboardRecycleBinItem(scriptId, itemId) {
  if (isLocalMode()) {
    const bin = await localRepo.getStoryboardRecycleBin(scriptId);
    const target = bin.find(i => i.id === itemId);
    const remaining = bin.filter(i => i.id !== itemId);
    await localRepo.saveStoryboardRecycleBin(scriptId, remaining);
    const allStoryboards = await localRepo.getStoryboards(scriptId);

    const candidateShots = [
      target?.shot,
      target?.data,
      ...(Array.isArray(target?.shots) ? target.shots : []),
      ...(Array.isArray(target?.storyboard?.shots) ? target.storyboard.shots : [])
    ].filter(Boolean);
    for (const s of candidateShots) {
      const bId = s?.blobId || localRepo.extractBlobId(s?.imageUrl);
      if (bId && !localBlobIdReferencedAnywhere(bId, allStoryboards, remaining)) {
        await localRepo.deleteStoryboardBlob(bId);
      }
    }
    return { success: true, removedId: itemId };
  }
  const rbKey = getUserStorageKey(`storyboard_rb_${scriptId}`);
  const res = await request(`/production/${scriptId}/storyboard/recycle-bin/${itemId}`, {
    method: 'DELETE',
    moduleName: 'storyboard'
  });
  if (res?.success) {
    const cachedRaw = localStorage.getItem(rbKey);
    if (cachedRaw) {
      try {
        const parsed = JSON.parse(cachedRaw);
        if (Array.isArray(parsed)) {
          localStorage.setItem(rbKey, JSON.stringify(parsed.filter(i => i.id !== itemId)));
        }
      } catch (_) {}
    }
    return res;
  }
  return res || { success: false, error: 'Failed to permanently delete item' };
}

export async function emptyStoryboardRecycleBin(scriptId, { scope = 'script' } = {}) {
  if (isLocalMode()) {
    if (scope === 'user' || !scriptId) {
      const allItems = await localRepo.getAllUserStoryboardRecycleBin();
      const scriptIds = [...new Set(allItems.map(i => i.scriptId).filter(Boolean))];
      for (const sid of scriptIds) {
        await emptyStoryboardRecycleBin(sid, { scope: 'script' });
      }
      return { success: true, purgedCount: allItems.length };
    }
    const bin = await localRepo.getStoryboardRecycleBin(scriptId);
    await localRepo.saveStoryboardRecycleBin(scriptId, []);
    const allStoryboards = await localRepo.getStoryboards(scriptId);
    for (const item of bin) {
      const candidateShots = [
        item?.shot,
        item?.data,
        ...(Array.isArray(item?.shots) ? item.shots : []),
        ...(Array.isArray(item?.storyboard?.shots) ? item.storyboard.shots : [])
      ].filter(Boolean);
      for (const s of candidateShots) {
        const bId = s?.blobId || localRepo.extractBlobId(s?.imageUrl);
        if (bId && !localBlobIdReferencedAnywhere(bId, allStoryboards, [])) {
          await localRepo.deleteStoryboardBlob(bId);
        }
      }
    }
    return { success: true };
  }
  if (scope === 'user' || !scriptId) {
    return await request('/storyboard/recycle-bin/empty', {
      method: 'POST',
      body: JSON.stringify({}),
      moduleName: 'storyboard'
    });
  }
  const rbKey = getUserStorageKey(`storyboard_rb_${scriptId}`);
  const res = await request(`/production/${scriptId}/storyboard/recycle-bin/empty`, {
    method: 'POST',
    moduleName: 'storyboard'
  });
  localStorage.setItem(rbKey, JSON.stringify([]));
  return res || { success: true };
}

export async function deleteStoryboardScene(scriptId, sceneId) {
  if (isLocalMode()) {
    return await localRepo.deleteStoryboardScene(scriptId, sceneId);
  }
  const res = await request(`/production/${scriptId}/storyboard/scenes/${sceneId}/soft-delete`, {
    method: 'POST',
    moduleName: 'storyboard'
  });
  if (typeof localStorage !== 'undefined') {
    try { localStorage.removeItem(getUserStorageKey(`storyboard_${scriptId}_${sceneId}`)); } catch (_) {}
  }
  await syncStoryboardToFirestore(scriptId, sceneId, {
    id: `sb-${scriptId}-${sceneId}`,
    scriptId,
    sceneId,
    shots: [],
    updatedAt: new Date().toISOString()
  }).catch(() => {});
  return res;
}


// =============================================================================
// BEAT SHEETS & INDEX-CARD PLANNING (Persistent Queue, Tombstones & Conflicts)
// =============================================================================
function getPlanningOwnerId() {
  if (isLocalMode()) {
    return `local_${localRepo.getInstallationId() || getInstallationIdSync() || 'default'}`;
  }
  if (typeof localStorage !== 'undefined') {
    try {
      const u = JSON.parse(localStorage.getItem('scriptora_user') || '{}');
      if (u?.id || u?.uid) return String(u.id || u.uid);
    } catch (_) {}
  }
  return null;
}

function buildPlanningSyncStorage() {
  return {
    getQueue: (ownerId) => localRepo.getPlanningSyncQueue(ownerId),
    updateOp: (ownerId, opId, updates) => localRepo.updatePlanningSyncOp(ownerId, opId, updates),
    removeOp: (ownerId, opId) => localRepo.removePlanningSyncOp(ownerId, opId),
    removeTombstone: (ownerId, scriptId, beatId) => localRepo.removePlanningTombstone(ownerId, scriptId, beatId)
  };
}

function buildPlanningSyncTransport() {
  return {
    checkReachable: async () => {
      try {
        const res = await request('/health', { moduleName: 'health', timeoutMs: 4000 });
        return Boolean(res);
      } catch {
        return false;
      }
    },
    executeOp: async (op) => {
      const headers = { 'X-Idempotency-Key': op.operationId };
      if (op.type === 'CREATE') {
        return await request(`/scripts/${op.scriptId}/planning`, {
          method: 'POST',
          headers,
          body: JSON.stringify({ ...op.payload, id: op.beatId, operationId: op.operationId }),
          moduleName: 'planning'
        });
      }
      if (op.type === 'UPDATE') {
        return await request(`/scripts/${op.scriptId}/planning/${op.beatId}`, {
          method: 'PUT',
          headers,
          body: JSON.stringify({ ...op.payload, operationId: op.operationId }),
          moduleName: 'planning'
        });
      }
      if (op.type === 'DUPLICATE') {
        return await request(`/scripts/${op.scriptId}/planning/${op.beatId}/duplicate`, {
          method: 'POST',
          headers,
          body: JSON.stringify({ ...op.payload, operationId: op.operationId }),
          moduleName: 'planning'
        });
      }
      if (op.type === 'REORDER') {
        return await request(`/scripts/${op.scriptId}/planning/reorder`, {
          method: 'POST',
          headers,
          body: JSON.stringify({ orderedIds: op.payload?.orderedIds || [], operationId: op.operationId }),
          moduleName: 'planning'
        });
      }
      if (op.type === 'DELETE') {
        const q = new URLSearchParams({ operationId: op.operationId });
        if (op.payload?.expectedUpdatedAt) q.set('expectedUpdatedAt', op.payload.expectedUpdatedAt);
        if (op.payload?.forceDelete) q.set('forceDelete', 'true');
        return await request(`/scripts/${op.scriptId}/planning/${op.beatId}?${q.toString()}`, {
          method: 'DELETE',
          headers,
          moduleName: 'planning'
        });
      }
      if (op.type === 'BIN_RESTORE') {
        return await request(`/production/${op.scriptId}/recycle-bin/restore`, {
          method: 'POST',
          headers,
          body: JSON.stringify({
            binId: op.payload?.binId || '',
            entityId: op.payload?.entityId || op.beatId,
            moduleType: 'planning',
            restoreParent: Boolean(op.payload?.restoreParent)
          }),
          moduleName: 'production-recycle-bin'
        });
      }
      if (op.type === 'BIN_DELETE') {
        const eid = op.payload?.entityId || op.beatId;
        const binId = op.payload?.binId || eid;
        return await request(`/production/${op.scriptId}/recycle-bin/${binId}?entityId=${encodeURIComponent(eid)}&moduleType=planning`, {
          method: 'DELETE',
          headers,
          moduleName: 'production-recycle-bin'
        });
      }
      throw new Error(`Unknown planning op type: ${op.type}`);
    },
    refreshAuth: async () => {
      try {
        return await refreshAccessSession();
      } catch {
        return false;
      }
    }
  };
}

function emitPlanningSyncChanged(scriptId, statusObj) {
  if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function') {
    window.dispatchEvent(new CustomEvent('scriptora:planning-sync-changed', { detail: { scriptId, status: statusObj } }));
  }
}

const planningCloudReachableByScript = new Map();

export async function getPlanningSyncStatus(scriptId = null) {
  const ownerId = getPlanningOwnerId();
  if (!ownerId || isLocalMode()) return { code: 'local', label: 'Saved Locally', queue: [] };
  const all = await localRepo.getPlanningSyncQueue(ownerId);
  const filtered = scriptId ? all.filter(q => q.scriptId === scriptId) : all;
  const base = computeSyncStatus(filtered, false);
  if (base.code === 'conflict' || base.code === 'attention') {
    return { ...base, label: 'Sync needs attention', queue: filtered };
  }
  const isOffline = (typeof navigator !== 'undefined' && navigator.onLine === false)
    || (scriptId && planningCloudReachableByScript.get(scriptId) === false);
  if (isOffline) {
    return {
      code: 'offline',
      label: 'Offline — saved locally',
      queue: filtered
    };
  }
  if (base.code === 'pending') {
    return {
      code: 'pending',
      label: 'Saving locally',
      queue: filtered
    };
  }
  return { ...base, queue: filtered };
}

let activePlanningSyncPromise = null;
let planningSyncRetryTimer = null;

function schedulePlanningRetryIfNeeded(remainingQueue = []) {
  if (planningSyncRetryTimer) {
    clearTimeout(planningSyncRetryTimer);
    planningSyncRetryTimer = null;
  }
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return;
  const now = Date.now();
  const pendingNext = remainingQueue
    .filter(q => q.status === 'pending')
    .map(q => Number(q.nextRetryAt || now));
  if (pendingNext.length === 0) return;
  const earliest = Math.min(...pendingNext);
  const delay = Math.max(500, Math.min(60000, earliest - now + 100));
  planningSyncRetryTimer = setTimeout(() => {
    planningSyncRetryTimer = null;
    syncPlanningQueueNow(null, { ignoreBackoff: true }).catch(() => {});
  }, delay);
}

export async function syncPlanningQueueNow(scriptId = null, { ignoreBackoff = false } = {}) {
  const ownerId = getPlanningOwnerId();
  if (!ownerId || isLocalMode()) return { status: 'local_mode', processed: 0, conflicts: 0, failed: 0 };
  if (activePlanningSyncPromise) return activePlanningSyncPromise;

  activePlanningSyncPromise = (async () => {
    const runWorker = async () => {
      const preQueue = await localRepo.getPlanningSyncQueue(ownerId);
      const affectedScripts = new Set(
        preQueue
          .filter(q => !scriptId || q.scriptId === scriptId)
          .map(q => q.scriptId)
          .filter(Boolean)
      );
      if (scriptId) affectedScripts.add(scriptId);

      emitPlanningSyncChanged(scriptId, { code: 'syncing', label: 'Synchronising...' });
      for (const sid of affectedScripts) {
        if (sid !== scriptId) {
          emitPlanningSyncChanged(sid, { code: 'syncing', label: 'Synchronising...' });
        }
      }

      const res = await replayPlanningQueue({
        ownerId,
        scriptId,
        storage: buildPlanningSyncStorage(),
        transport: buildPlanningSyncTransport(),
        ignoreBackoff
      });

      if (res.status === 'unreachable') {
        for (const sid of affectedScripts) {
          planningCloudReachableByScript.set(sid, false);
          emitPlanningSyncChanged(sid, await getPlanningSyncStatus(sid));
        }
      } else {
        for (const sid of affectedScripts) {
          await getPlanningBeats(sid, { skipAutoSync: true }).catch(() => {});
          emitPlanningSyncChanged(sid, await getPlanningSyncStatus(sid));
        }
      }

      const postQueue = await localRepo.getPlanningSyncQueue(ownerId);
      schedulePlanningRetryIfNeeded(postQueue);
      if (scriptId) {
        emitPlanningSyncChanged(scriptId, await getPlanningSyncStatus(scriptId));
      }
      return res;
    };

    try {
      if (typeof navigator !== 'undefined' && navigator.locks && typeof navigator.locks.request === 'function') {
        return await navigator.locks.request(
          `scriptora:sync_worker:${ownerId}`,
          { ifAvailable: true },
          async (lock) => {
            if (!lock) return { status: 'locked_other_tab', processed: 0, conflicts: 0, attention: 0, pending: 0 };
            return await runWorker();
          }
        );
      }
      return await runWorker();
    } finally {
      activePlanningSyncPromise = null;
    }
  })();

  return activePlanningSyncPromise;
}

export async function resolvePlanningConflict(scriptId, operationId, resolution) {
  const ownerId = getPlanningOwnerId();
  if (!ownerId) throw new Error('Authentication required.');
  const queue = await localRepo.getPlanningSyncQueue(ownerId);
  const op = queue.find(q => q.operationId === operationId && q.scriptId === scriptId);
  if (!op) throw new Error('Conflict operation not found.');
  const res = await resolvePlanningConflictOp({
    ownerId,
    op,
    resolution,
    storage: buildPlanningSyncStorage(),
    transport: buildPlanningSyncTransport()
  });
  await getPlanningBeats(scriptId, { skipAutoSync: true }).catch(() => {});
  const nextStatus = await getPlanningSyncStatus(scriptId);
  emitPlanningSyncChanged(scriptId, nextStatus);
  return res;
}

if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
  window.addEventListener('online', () => {
    syncPlanningQueueNow(null, { ignoreBackoff: true }).catch(() => {});
  });
  if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible' && (typeof navigator === 'undefined' || navigator.onLine !== false)) {
        syncPlanningQueueNow(null, { ignoreBackoff: true }).catch(() => {});
      }
    });
  }
  setTimeout(() => {
    if (typeof navigator === 'undefined' || navigator.onLine !== false) {
      const ownerId = getPlanningOwnerId();
      if (ownerId && !isLocalMode()) {
        localRepo.getPlanningSyncQueue(ownerId).then(q => {
          if (q.some(op => op.status === 'pending')) {
            syncPlanningQueueNow(null, { ignoreBackoff: true }).catch(() => {});
          }
        }).catch(() => {});
      }
    }
  }, 150);
  setInterval(() => {
    if (typeof navigator === 'undefined' || navigator.onLine !== false) {
      const ownerId = getPlanningOwnerId();
      if (ownerId && !isLocalMode()) {
        localRepo.getPlanningSyncQueue(ownerId).then(q => {
          if (q.some(op => op.status === 'pending' && (!op.nextRetryAt || Number(op.nextRetryAt) <= Date.now()))) {
            syncPlanningQueueNow(null, { ignoreBackoff: false }).catch(() => {});
          }
        }).catch(() => {});
      }
    }
  }, 60000);
}

export async function getPlanningBeats(scriptId, { skipAutoSync = false } = {}) {
  if (isLocalMode()) {
    return await localRepo.getPlanningBeats(scriptId);
  }
  const ownerId = getPlanningOwnerId();
  if (!skipAutoSync && ownerId && (typeof navigator === 'undefined' || navigator.onLine !== false)) {
    const preOps = (await localRepo.getPlanningSyncQueue(ownerId)).filter(q => q.scriptId === scriptId && q.status === 'pending');
    if (preOps.length > 0) {
      await syncPlanningQueueNow(scriptId, { ignoreBackoff: true }).catch(() => {});
    }
  }
  const localBeats = await localRepo.getPlanningBeats(scriptId);
  const queueOps = ownerId ? (await localRepo.getPlanningSyncQueue(ownerId)).filter(q => q.scriptId === scriptId) : [];
  const tombstones = ownerId ? await localRepo.getPlanningTombstones(ownerId, scriptId) : [];

  try {
    const res = await request(`/scripts/${scriptId}/planning`, { moduleName: 'planning', skipDedup: true });
    const cloudBeats = Array.isArray(res?.beats) ? res.beats : [];
    const merged = mergeCloudAndLocalBeats(cloudBeats, localBeats, queueOps, tombstones, { authoritativeCloud: true });
    planningCloudReachableByScript.set(scriptId, true);
    await localRepo.replacePlanningBeats(scriptId, merged).catch(() => {});
    return merged;
  } catch (err) {
    planningCloudReachableByScript.set(scriptId, false);
    return mergeCloudAndLocalBeats(localBeats, localBeats, queueOps, tombstones, { authoritativeCloud: false });
  }
}

export async function createPlanningBeat(scriptId, data = {}) {
  if (isLocalMode()) {
    return await localRepo.createPlanningBeat(scriptId, data);
  }
  const ownerId = getPlanningOwnerId();
  const opId = makeOperationId('create');
  const beatId = data.id || `beat_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
  try {
    const res = await request(`/scripts/${scriptId}/planning`, {
      method: 'POST',
      headers: { 'X-Idempotency-Key': opId },
      body: JSON.stringify({ ...data, id: beatId, operationId: opId }),
      moduleName: 'planning'
    });
    const beat = res?.beat;
    if (beat) await localRepo.createPlanningBeat(scriptId, { ...beat, pending_sync: false });
    return beat;
  } catch (err) {
    const offlineBeat = await localRepo.createPlanningBeat(scriptId, { ...data, id: beatId, pending_sync: true });
    if (ownerId) {
      await localRepo.enqueuePlanningSyncOp(ownerId, {
        operationId: opId,
        scriptId,
        type: 'CREATE',
        beatId: offlineBeat.id,
        payload: offlineBeat,
        createdAt: new Date().toISOString()
      });
      emitPlanningSyncChanged(scriptId, await getPlanningSyncStatus(scriptId));
    }
    return offlineBeat;
  }
}

export async function updatePlanningBeat(scriptId, beatId, updates = {}) {
  if (isLocalMode()) {
    return await localRepo.updatePlanningBeat(scriptId, beatId, updates);
  }
  const ownerId = getPlanningOwnerId();
  const opId = makeOperationId('update');
  try {
    const res = await request(`/scripts/${scriptId}/planning/${beatId}`, {
      method: 'PUT',
      headers: { 'X-Idempotency-Key': opId },
      body: JSON.stringify({ ...updates, operationId: opId }),
      moduleName: 'planning'
    });
    if (res?.beat) await localRepo.updatePlanningBeat(scriptId, beatId, { ...res.beat, pending_sync: false });
    return res?.beat || null;
  } catch (err) {
    const updated = await localRepo.updatePlanningBeat(scriptId, beatId, { ...updates, pending_sync: true });
    if (ownerId) {
      await localRepo.enqueuePlanningSyncOp(ownerId, {
        operationId: opId,
        scriptId,
        type: 'UPDATE',
        beatId,
        payload: updates,
        status: err?.status === 409 ? 'conflict' : 'pending',
        conflictData: err?.status === 409 ? { conflictReason: err.conflictReason, serverBeat: err.serverBeat, localPayload: updates } : null,
        createdAt: new Date().toISOString()
      });
      emitPlanningSyncChanged(scriptId, await getPlanningSyncStatus(scriptId));
    }
    return updated;
  }
}

export async function duplicatePlanningBeat(scriptId, beatId) {
  if (isLocalMode()) {
    return await localRepo.duplicatePlanningBeat(scriptId, beatId);
  }
  const ownerId = getPlanningOwnerId();
  const opId = makeOperationId('dup');
  const newBeatId = `beat_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
  try {
    const res = await request(`/scripts/${scriptId}/planning/${beatId}/duplicate`, {
      method: 'POST',
      headers: { 'X-Idempotency-Key': opId },
      body: JSON.stringify({ operationId: opId, newBeatId }),
      moduleName: 'planning'
    });
    if (res?.beat) await localRepo.createPlanningBeat(scriptId, { ...res.beat, pending_sync: false });
    return res?.beat || null;
  } catch (err) {
    const copy = await localRepo.duplicatePlanningBeat(scriptId, beatId);
    if (ownerId && copy) {
      await localRepo.enqueuePlanningSyncOp(ownerId, {
        operationId: opId,
        scriptId,
        type: 'DUPLICATE',
        beatId,
        payload: { newBeatId: copy.id },
        createdAt: new Date().toISOString()
      });
      emitPlanningSyncChanged(scriptId, await getPlanningSyncStatus(scriptId));
    }
    return copy;
  }
}

export async function reorderPlanningBeats(scriptId, orderedIds = []) {
  if (isLocalMode()) {
    return await localRepo.reorderPlanningBeats(scriptId, orderedIds);
  }
  const ownerId = getPlanningOwnerId();
  const opId = makeOperationId('reorder');
  try {
    const res = await request(`/scripts/${scriptId}/planning/reorder`, {
      method: 'POST',
      headers: { 'X-Idempotency-Key': opId },
      body: JSON.stringify({ orderedIds, operationId: opId }),
      moduleName: 'planning'
    });
    await localRepo.reorderPlanningBeats(scriptId, orderedIds);
    return Array.isArray(res?.beats) ? res.beats : [];
  } catch (err) {
    const localReordered = await localRepo.reorderPlanningBeats(scriptId, orderedIds);
    if (ownerId) {
      await localRepo.enqueuePlanningSyncOp(ownerId, {
        operationId: opId,
        scriptId,
        type: 'REORDER',
        beatId: null,
        payload: { orderedIds },
        createdAt: new Date().toISOString()
      });
      emitPlanningSyncChanged(scriptId, await getPlanningSyncStatus(scriptId));
    }
    return localReordered;
  }
}

export async function deletePlanningBeat(scriptId, beatId, expectedUpdatedAt = null) {
  if (isLocalMode()) {
    return await localRepo.deletePlanningBeat(scriptId, beatId);
  }
  const ownerId = getPlanningOwnerId();
  const opId = makeOperationId('del');
  if (ownerId) {
    await localRepo.addPlanningTombstone(ownerId, scriptId, beatId);
  }
  await localRepo.deletePlanningBeat(scriptId, beatId);
  try {
    const q = new URLSearchParams({ operationId: opId });
    if (expectedUpdatedAt) q.set('expectedUpdatedAt', expectedUpdatedAt);
    const res = await request(`/scripts/${scriptId}/planning/${beatId}?${q.toString()}`, {
      method: 'DELETE',
      headers: { 'X-Idempotency-Key': opId },
      moduleName: 'planning'
    });
    if (ownerId) await localRepo.removePlanningTombstone(ownerId, scriptId, beatId);
    return res;
  } catch (err) {
    if (ownerId) {
      const existingQ = await localRepo.getPlanningSyncQueue(ownerId);
      const hasLocalOrigin = existingQ.some(q => q.scriptId === scriptId && q.beatId === beatId && (q.type === 'CREATE' || q.type === 'BIN_RESTORE'));
      await localRepo.enqueuePlanningSyncOp(ownerId, {
        operationId: opId,
        scriptId,
        type: 'DELETE',
        beatId,
        payload: hasLocalOrigin ? { expectedUpdatedAt: null, forceDelete: true } : { expectedUpdatedAt },
        status: err?.status === 409 ? 'conflict' : 'pending',
        conflictData: err?.status === 409 ? { conflictReason: err.conflictReason, serverBeat: err.serverBeat } : null,
        createdAt: new Date().toISOString()
      });
      emitPlanningSyncChanged(scriptId, await getPlanningSyncStatus(scriptId));
    }
    return { deleted: true, beatId, pending_sync: true };
  }
}

// =============================================================================
// COLLABORATOR PROPOSALS & OFFICIAL SCREENPLAY REVISION HISTORY
// =============================================================================
async function getE2EEConfigAndKey(scriptId) {
  let e2ee = null;
  let rawKey = null;
  if (typeof localStorage !== 'undefined') {
    try {
      const raw = localStorage.getItem(getUserStorageKey(`e2ee_${scriptId}`));
      if (raw) e2ee = JSON.parse(raw);
    } catch (_) {}
    rawKey = localStorage.getItem(getUserStorageKey(`screenplay_key_${scriptId}`)) || null;
  }
  if (!e2ee) {
    try {
      e2ee = await localRepo.getCryptoValue(`e2ee_${scriptId}`, null);
    } catch (_) {}
  }
  if (!rawKey) {
    try {
      rawKey = await localRepo.getCryptoValue(`screenplay_key_${scriptId}`, null);
    } catch (_) {}
  }
  return { e2ee, rawKey };
}

async function encryptScreenplayPayloadIfE2EE(scriptId, payloadObj) {
  if (!payloadObj) return { encrypted: false, payload: payloadObj, encryptedPayload: null };
  const { e2ee, rawKey } = await getE2EEConfigAndKey(scriptId);
  if (!e2ee?.enabled) return { encrypted: false, payload: payloadObj, encryptedPayload: null };
  if (!rawKey) {
    throw new Error('E2EE is enabled for this screenplay, but the encryption key is missing on this device.');
  }
  const masterKey = await importRawKeyFromBase64(rawKey);
  const encryptedPayload = await encryptScreenplayContent(payloadObj, masterKey, e2ee.keyVersion || 1);
  return { encrypted: true, payload: null, encryptedPayload };
}

async function decryptScreenplayRecordIfE2EE(scriptId, record) {
  if (!record || !record.encrypted || !record.encryptedPayload) return record;
  const { rawKey } = await getE2EEConfigAndKey(scriptId);
  if (!rawKey) return { ...record, decryptionError: 'Missing E2EE screenplay key on this device.' };
  try {
    const masterKey = await importRawKeyFromBase64(rawKey);
    const decrypted = await decryptScreenplayContent(record.encryptedPayload, masterKey);
    return { ...record, payload: decrypted };
  } catch (err) {
    console.warn('E2EE proposal/revision decryption failed:', err);
    return { ...record, decryptionError: 'Unable to decrypt payload with the current screenplay key.' };
  }
}

export async function getProposals(scriptId) {
  if (isLocalMode()) {
    return { role: 'Owner', currentOfficialRevision: 1, proposals: [] };
  }
  return await request(`/scripts/${scriptId}/proposals`, { moduleName: 'proposals', skipDedup: true });
}

export async function getProposalDetail(scriptId, proposalId) {
  const res = await request(`/scripts/${scriptId}/proposals/${proposalId}`, { moduleName: 'proposals', skipDedup: true });
  if (res?.proposal) {
    res.proposal = await decryptScreenplayRecordIfE2EE(scriptId, res.proposal);
  }
  return res;
}

export async function saveProposalDraft(scriptId, data = {}) {
  const draftKey = getUserStorageKey(`proposal_draft_${scriptId}`);
  const plainPayload = data.payload || null;
  const encInfo = await encryptScreenplayPayloadIfE2EE(scriptId, plainPayload);
  const bodyObj = {
    proposalId: data.proposalId || undefined,
    parentProposalId: data.parentProposalId || undefined,
    createNew: Boolean(data.createNew),
    baseRevision: data.baseRevision,
    summary: data.summary,
    changeSummary: data.changeSummary,
    encryptedPayload: encInfo.encryptedPayload,
    payload: encInfo.encrypted ? null : encInfo.payload
  };

  if (typeof localStorage !== 'undefined') {
    try {
      localStorage.setItem(draftKey, JSON.stringify({ ...bodyObj, payload: encInfo.encrypted ? null : plainPayload, updatedAt: new Date().toISOString() }));
    } catch (_) {}
  }

  try {
    const res = await request(`/scripts/${scriptId}/proposals/draft`, {
      method: 'POST',
      body: JSON.stringify(bodyObj),
      moduleName: 'proposals'
    });
    if (res?.proposal && typeof localStorage !== 'undefined') {
      try {
        localStorage.setItem(draftKey, JSON.stringify({ ...res.proposal, payload: encInfo.encrypted ? null : plainPayload }));
      } catch (_) {}
    }
    return res;
  } catch (err) {
    if (!shouldFallbackToOfflineCache(err)) throw err;
    return { proposal: { id: data.proposalId || `local_draft_${scriptId}`, scriptId, status: 'draft', ...bodyObj, offlineQueued: true }, offlineQueued: true };
  }
}

export async function submitProposal(scriptId, proposalId, data = {}) {
  const opId = data.operationId || makeOperationId('prop_sub');
  const encInfo = data.payload ? await encryptScreenplayPayloadIfE2EE(scriptId, data.payload) : { encrypted: false, payload: null, encryptedPayload: null };
  const res = await request(`/scripts/${scriptId}/proposals/${proposalId}/submit`, {
    method: 'POST',
    headers: { 'X-Idempotency-Key': opId },
    body: JSON.stringify({
      operationId: opId,
      summary: data.summary,
      changeSummary: data.changeSummary,
      ...(data.payload ? { encryptedPayload: encInfo.encryptedPayload, payload: encInfo.encrypted ? null : encInfo.payload } : {})
    }),
    moduleName: 'proposals'
  });
  if (typeof localStorage !== 'undefined') {
    try {
      const draftKey = getUserStorageKey(`proposal_draft_${scriptId}`);
      const cached = JSON.parse(localStorage.getItem(draftKey) || 'null');
      if (cached && cached.id === proposalId) {
        localStorage.removeItem(draftKey);
      }
    } catch (_) {}
  }
  return res;
}

export async function withdrawProposal(scriptId, proposalId) {
  return await request(`/scripts/${scriptId}/proposals/${proposalId}/withdraw`, {
    method: 'POST',
    body: JSON.stringify({}),
    moduleName: 'proposals'
  });
}

export async function saveAutoPendingProposal(scriptId, data = {}) {
  const opId = data.operationId || makeOperationId('prop_auto');
  const plainPayload = data.payload || null;
  const encInfo = await encryptScreenplayPayloadIfE2EE(scriptId, plainPayload);
  const bodyObj = {
    operationId: opId,
    proposalId: data.proposalId || undefined,
    parentProposalId: data.parentProposalId || undefined,
    baseRevision: data.baseRevision,
    summary: data.summary,
    changeSummary: data.changeSummary,
    encryptedPayload: encInfo.encryptedPayload,
    payload: encInfo.encrypted ? null : encInfo.payload
  };

  if (typeof localStorage !== 'undefined') {
    try {
      const draftKey = getUserStorageKey(`proposal_draft_${scriptId}`);
      localStorage.setItem(draftKey, JSON.stringify({
        ...bodyObj,
        status: 'pending',
        payload: encInfo.encrypted ? null : plainPayload,
        updatedAt: new Date().toISOString()
      }));
    } catch (_) {}
  }

  return await request(`/scripts/${scriptId}/proposals/auto-save`, {
    method: 'POST',
    headers: { 'X-Idempotency-Key': opId },
    body: JSON.stringify(bodyObj),
    moduleName: 'proposals'
  });
}

export async function updateE2EEWrappedKeys(scriptId, data = {}) {
  return await request(`/collaborators/${scriptId}/e2ee/keys`, {
    method: 'POST',
    body: JSON.stringify(data),
    moduleName: 'e2ee'
  });
}

export async function ensureE2EEScreenplayKey(scriptId, user = null) {
  if (!scriptId || isLocalMode()) return { enabled: false, hasKey: false };
  try {
    const e2ee = await getE2EESettings(scriptId);
    if (!e2ee?.enabled) return { enabled: false, hasKey: false };
    if (typeof localStorage !== 'undefined') {
      try { localStorage.setItem(getUserStorageKey(`e2ee_${scriptId}`), JSON.stringify(e2ee)); } catch {}
    }
    const existingRawKey = (typeof localStorage !== 'undefined' ? localStorage.getItem(getUserStorageKey(`screenplay_key_${scriptId}`)) : null) ||
      await localRepo.getCryptoValue(`screenplay_key_${scriptId}`, null).catch(() => null);
    if (existingRawKey) return { enabled: true, hasKey: true, e2ee };

    const pkg = e2ee?.userWrappedKey?.data;
    if (!pkg) return { enabled: true, hasKey: false, pendingKey: true, e2ee };

    if (typeof pkg === 'string') {
      if (typeof localStorage !== 'undefined') {
        try { localStorage.setItem(getUserStorageKey(`screenplay_key_${scriptId}`), pkg); } catch {}
      }
      await localRepo.setCryptoValue(`screenplay_key_${scriptId}`, pkg).catch(() => {});
      return { enabled: true, hasKey: true, e2ee };
    }

    if (pkg && typeof pkg === 'object' && pkg.wrappedKey && pkg.iv && pkg.senderPublicKeyJwk) {
      const email = user?.email || getCurrentUserEmailSafe();
      if (email) {
        const kp = await getOrCreateUserDeviceKeyPair(email);
        const rawBase64 = await unwrapScreenplayKey(pkg, pkg.senderPublicKeyJwk, kp.privateKeyJwk);
        if (rawBase64) {
          if (typeof localStorage !== 'undefined') {
            try { localStorage.setItem(getUserStorageKey(`screenplay_key_${scriptId}`), rawBase64); } catch {}
          }
          await localRepo.setCryptoValue(`screenplay_key_${scriptId}`, rawBase64).catch(() => {});
          return { enabled: true, hasKey: true, e2ee };
        }
      }
    }
    return { enabled: true, hasKey: false, pendingKey: true, e2ee };
  } catch (err) {
    console.warn('ensureE2EEScreenplayKey failed:', err);
    return { enabled: false, hasKey: false };
  }
}

function getCurrentUserEmailSafe() {
  if (typeof localStorage === 'undefined') return null;
  try {
    const u = JSON.parse(localStorage.getItem('scriptora_user') || 'null');
    return u?.email || null;
  } catch {
    return null;
  }
}

export async function acceptProposal(scriptId, proposalId, data = {}) {
  const opId = data.operationId || makeOperationId('prop_acc');
  const encInfo = data.payload ? await encryptScreenplayPayloadIfE2EE(scriptId, data.payload) : { encrypted: false, payload: null, encryptedPayload: null };
  return await request(`/scripts/${scriptId}/proposals/${proposalId}/accept`, {
    method: 'POST',
    headers: { 'X-Idempotency-Key': opId },
    body: JSON.stringify({
      operationId: opId,
      expectedOfficialRevision: data.expectedOfficialRevision,
      expectedSnapshotVersion: data.expectedSnapshotVersion,
      changeSummary: data.changeSummary,
      ...(data.payload ? { encryptedPayload: encInfo.encryptedPayload, payload: encInfo.encrypted ? null : encInfo.payload } : {})
    }),
    moduleName: 'proposals'
  });
}

export async function rejectProposal(scriptId, proposalId, feedback = '') {
  return await request(`/scripts/${scriptId}/proposals/${proposalId}/reject`, {
    method: 'POST',
    body: JSON.stringify({ feedback }),
    moduleName: 'proposals'
  });
}

export async function createRevisedDraft(scriptId, rejectedProposalId) {
  const res = await request(`/scripts/${scriptId}/proposals/${rejectedProposalId}/revise`, {
    method: 'POST',
    body: JSON.stringify({}),
    moduleName: 'proposals'
  });
  if (res?.proposal) {
    res.proposal = await decryptScreenplayRecordIfE2EE(scriptId, res.proposal);
  }
  return res;
}

export async function getOfficialRevisions(scriptId) {
  if (isLocalMode()) {
    return { role: 'Owner', currentOfficialRevision: 1, revisions: [] };
  }
  return await request(`/scripts/${scriptId}/revisions`, { moduleName: 'proposals', skipDedup: true });
}

export async function getOfficialRevisionSnapshot(scriptId, revNum) {
  const res = await request(`/scripts/${scriptId}/revisions/${revNum}`, { moduleName: 'proposals', skipDedup: true });
  if (res?.revision) {
    res.revision = await decryptScreenplayRecordIfE2EE(scriptId, res.revision);
  }
  return res;
}

export async function restoreOfficialRevision(scriptId, revNum) {
  return await request(`/scripts/${scriptId}/revisions/${revNum}/restore`, {
    method: 'POST',
    body: JSON.stringify({}),
    moduleName: 'proposals'
  });
}

export async function getTrashedRevisions(scriptId) {
  if (isLocalMode()) return { role: 'Owner', items: [] };
  return await request(`/scripts/${scriptId}/revisions/trash`, { moduleName: 'proposals', skipDedup: true });
}

export async function trashRevisions(scriptId, revisions) {
  return await request(`/scripts/${scriptId}/revisions/trash`, {
    method: 'POST',
    body: JSON.stringify({ revisions: Array.isArray(revisions) ? revisions : [revisions] }),
    moduleName: 'proposals'
  });
}

export async function restoreTrashedRevisions(scriptId, revisions) {
  return await request(`/scripts/${scriptId}/revisions/trash/restore`, {
    method: 'POST',
    body: JSON.stringify({ revisions: Array.isArray(revisions) ? revisions : [revisions] }),
    moduleName: 'proposals'
  });
}

export async function permanentlyDeleteTrashedRevisions(scriptId, revisions) {
  return await request(`/scripts/${scriptId}/revisions/trash/delete`, {
    method: 'POST',
    body: JSON.stringify({ revisions: Array.isArray(revisions) ? revisions : [revisions] }),
    moduleName: 'proposals'
  });
}
