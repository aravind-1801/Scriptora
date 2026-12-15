import { store } from './state/store.js';
import { router } from './router.js';
import { showToast } from './components/toast.js';
import { isLocalMode } from './services/dataMode.js';
import { recordDiagnostic } from './services/diagnostics.js';
import * as api from './services/api.js';

function renderFatalStorageError(err) {
  const root = document.getElementById('app') || document.body;
  if (!root) return;
  const msg = String(err?.message || 'Unable to access persistent local IndexedDB storage.');
  root.innerHTML = `
    <div style="min-height:100vh;display:flex;align-items:center;justify-content:center;padding:24px;background:#f8fafc;font-family:system-ui,-apple-system,sans-serif;">
      <div style="max-width:440px;width:100%;background:#ffffff;border:1px solid #fecdd3;border-radius:16px;padding:24px;box-shadow:0 10px 25px rgba(15,23,42,0.06);">
        <h1 style="margin:0 0 8px 0;font-size:18px;font-weight:700;color:#be123c;">Local Storage Unavailable</h1>
        <p style="margin:0 0 14px 0;font-size:13px;line-height:1.5;color:#475569;">${msg}</p>
        <p style="margin:0 0 16px 0;font-size:12px;color:#64748b;">SCRIPTORA refuses to fall back to temporary memory-only storage so your work is never silently lost. Ensure cookies/site storage and IndexedDB are enabled in this browser profile, then retry.</p>
        <button type="button" onclick="window.location.reload()" style="padding:10px 16px;border-radius:10px;border:none;background:#2563eb;color:#ffffff;font-size:12px;font-weight:600;cursor:pointer;">Retry Initialization</button>
      </div>
    </div>
  `;
}

async function bootstrap() {
  const root = document.getElementById('app');
  if (root && !root.innerHTML.trim()) {
    root.innerHTML = `
      <div id="auth-init-loading" style="min-height:100vh;display:flex;align-items:center;justify-content:center;background:#f9f9f8;font-family:system-ui,-apple-system,sans-serif;">
        <div style="display:flex;flex-direction:column;align-items:center;gap:10px;color:#475569;">
          <div style="width:28px;height:28px;border:3px solid #e2e8f0;border-top-color:#2563eb;border-radius:9999px;animation:spin 0.8s linear infinite;"></div>
          <span style="font-size:12px;font-weight:500;">Restoring session...</span>
        </div>
      </div>
      <style>@keyframes spin{to{transform:rotate(360deg)}}</style>
    `;
  }
  try {
    // 1. Initialize store strictly from authoritative IndexedDB (local mode) or API (cloud mode)
    await store.init();

    // 2. Initialize router and mount application
    router.init('#app');

    // 3. Listen for online/offline events without triggering cloud sync in local mode
    window.addEventListener('online', async () => {
      if (isLocalMode()) {
        showToast('Online. Local workspace stays stored on this device; AI frame generation is ready.');
      } else {
        showToast('Back online. Synchronizing changes...');
        try {
          await api.flushPendingCloudSync().catch(() => {});
          if (store.state.currentUser?.id) {
            await store.refreshScripts().catch(() => {});
            await store.refreshNotifications().catch(() => {});
            if (store.state.authStatus === 'temporarily_offline') {
              store.setState({ authStatus: 'authenticated', authError: null });
            }
          }
        } catch (err) {
          recordDiagnostic({ module: 'app', operation: 'online_resync', outcome: 'error', detail: err?.message });
        }
      }
    });

    window.addEventListener('offline', () => {
      if (!isLocalMode() && store.state.currentUser?.id) {
        store.setState({ authStatus: 'temporarily_offline', authError: 'Connection offline. Working with cached workspace.' });
      }
      showToast('Connection interrupted. Your account stays signed in locally.', 'info');
    });

    // 3b. Cross-device incremental notification polling (3s when visible, paused when hidden)
    let notifPollBusy = false;
    const pollNotificationsIfVisible = async () => {
      if (notifPollBusy || isLocalMode() || !store.state.currentUser?.id) return;
      if (typeof document !== 'undefined' && document.hidden) return;
      if (typeof navigator !== 'undefined' && navigator.onLine === false) return;
      notifPollBusy = true;
      try {
        await api.flushPendingCloudSync().catch(() => {});
        const prevUnread = store.state.unreadNotifications;
        await store.refreshNotifications().catch(() => {});
        if (store.state.unreadNotifications !== prevUnread) {
          const bellBtn = document.getElementById('header-notif-btn');
          if (bellBtn) {
            const dot = bellBtn.querySelector('span.bg-blue-600');
            if (store.state.unreadNotifications > 0 && !dot) {
              const badge = document.createElement('span');
              badge.className = 'absolute top-1.5 right-1.5 w-2 h-2 rounded-full bg-blue-600 ring-2 ring-white animate-pulse';
              bellBtn.appendChild(badge);
            } else if (store.state.unreadNotifications === 0 && dot) {
              dot.remove();
            }
          }
        }
      } finally {
        notifPollBusy = false;
      }
    };
    setInterval(pollNotificationsIfVisible, 3000);
    document.addEventListener('visibilitychange', () => { if (!document.hidden) pollNotificationsIfVisible(); });
    window.addEventListener('focus', pollNotificationsIfVisible);

    window.addEventListener('unhandledrejection', (event) => {
      const reason = event?.reason;
      if (reason?.isAborted) {
        event.preventDefault();
        return;
      }
      recordDiagnostic({
        module: 'global',
        operation: 'unhandledrejection',
        outcome: 'captured',
        detail: reason?.message || String(reason || 'Unhandled rejection')
      });
    });

    // Lightweight privacy-safe Core Web Vitals observer (zero PII / screenplay data)
    if (typeof PerformanceObserver === 'function') {
      try {
        const lcpObs = new PerformanceObserver((list) => {
          const entries = list.getEntries();
          const last = entries[entries.length - 1];
          if (last) {
            recordDiagnostic({ module: 'perf', operation: 'web_vital_lcp', outcome: 'measured', durationMs: Math.round(last.startTime) });
          }
        });
        lcpObs.observe({ type: 'largest-contentful-paint', buffered: true });
      } catch (_) {}
      try {
        let clsScore = 0;
        const clsObs = new PerformanceObserver((list) => {
          for (const entry of list.getEntries()) {
            if (!entry.hadRecentInput) clsScore += entry.value;
          }
          recordDiagnostic({ module: 'perf', operation: 'web_vital_cls', outcome: 'measured', detail: String(Number(clsScore.toFixed(4))) });
        });
        clsObs.observe({ type: 'layout-shift', buffered: true });
      } catch (_) {}
    }

    console.log(`Scriptora initialized in ${isLocalMode() ? 'local-first (IndexedDB)' : 'cloud'} mode.`);
  } catch (err) {
    console.error("Scriptora bootstrap failed:", err);
    renderFatalStorageError(err);
  }
}

// Start application
if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', bootstrap);
} else {
  bootstrap();
}
