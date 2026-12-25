// Reactive application state management for Scriptora
import * as api from '../services/api.js';
import { isLocalMode, getDataMode } from '../services/dataMode.js';
import * as localRepo from '../services/localRepository.js';
import { migrateLegacyProductionDataForUser } from '../utils/productionLegacyMigration.js';
import { applyTheme, initSystemThemeListener, getStoredAppearance } from '../services/theme.js';

export function isSessionUsableStatus(status) {
  return status === 'authenticated' || status === 'refreshing' || status === 'temporarily_offline';
}

class Store {
  constructor() {
    try {
      sessionStorage.removeItem('scriptora_history_stack');
    } catch (e) {}

    this.state = {
      dataMode: getDataMode(),
      authStatus: 'initializing',
      authError: null,
      installationId: null,
      storageError: null,
      currentUser: null,
      selectedScriptId: isLocalMode() ? null : (localStorage.getItem(api.getUserStorageKey('selected_script')) || null),
      selectedVersionId: null,
      currentSceneId: null,
      unreadNotifications: 0,
      scripts: [],
      activeScript: null,
      screenplay: null,
      settings: null,
      historyStack: []
    };
    this.listeners = new Set();
    this._localChangeUnsub = null;

    if (typeof api.setSessionStateHandler === 'function') {
      api.setSessionStateHandler((status, detail = {}) => {
        if (status === 'signed_out') {
          this.setState({ authStatus: 'signed_out', currentUser: null });
          return;
        }
        if (status === 'reauthentication_required') {
          this.setState({ authStatus: 'reauthentication_required', currentUser: null });
          return;
        }
        if (status === 'authenticated') {
          const nextUser = detail.user || this.state.currentUser;
          if (nextUser) {
            this.setState({
              authStatus: 'authenticated',
              authError: null,
              currentUser: nextUser
            });
          }
          return;
        }
        if (status === 'refreshing' || status === 'temporarily_offline') {
          const preservedUser = detail.user || this.state.currentUser;
          if (preservedUser) {
            this.setState({
              authStatus: status,
              currentUser: preservedUser,
              authError: status === 'temporarily_offline' ? 'Connection interrupted. Working with cached workspace.' : null
            });
          }
        }
      });
    }
  }

  subscribe(listener) {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  notify() {
    for (const listener of this.listeners) {
      try {
        listener(this.state);
      } catch (e) {
        console.error("Store listener error:", e);
      }
    }
  }

  setState(partial) {
    this.state = { ...this.state, ...partial };
    if (partial.selectedScriptId) {
      if (isLocalMode()) {
        localRepo.setSelectedScriptId(partial.selectedScriptId).catch(() => {});
      } else {
        localStorage.setItem(api.getUserStorageKey('selected_script'), partial.selectedScriptId);
      }
    }
    this.notify();
  }

  pushHistory(route) {
    if (!route) return;
    const clean = route.trim();
    const stack = this.state.historyStack;
    // Don't push if it's identical to top of stack
    if (stack.length === 0 || stack[stack.length - 1] !== clean) {
      stack.push(clean);
      if (stack.length > 50) stack.shift();
    }
  }

  popHistory() {
    return this.state.historyStack.pop();
  }

  getPreviousRoute(fallback = '/workspace') {
    return this.popHistory() || fallback;
  }

  peekPreviousRoute(fallback = '/workspace') {
    const stack = this.state.historyStack;
    if (stack.length > 0) {
      return stack[stack.length - 1];
    }
    return fallback;
  }

  clearHistory() {
    this.state.historyStack = [];
    try {
      sessionStorage.removeItem('scriptora_history_stack');
    } catch (e) {}
  }

  resetUserSession(options = {}) {
    if (isLocalMode() && !options.clearWorkspace) {
      this.setState({
        authStatus: 'unauthenticated',
        currentUser: null,
        historyStack: []
      });
      this.clearHistory();
      return;
    }

    try {
      localStorage.removeItem(api.getUserStorageKey('selected_script'));
    } catch (_) {}
    this.setState({
      authStatus: 'unauthenticated',
      currentUser: null,
      scripts: [],
      activeScript: null,
      screenplay: null,
      historyStack: [],
      selectedScriptId: null,
      selectedVersionId: null,
      currentSceneId: null,
      unreadNotifications: 0
    });
    this.clearHistory();
  }

  async init() {
    if (isLocalMode()) {
      await localRepo.initLocalRepository();
      if (!this._localChangeUnsub) {
        this._localChangeUnsub = localRepo.onLocalWorkspaceChange(async ({ area }) => {
          if (['auth', 'scripts', 'reset', 'backup-restored', 'reload', 'profile', 'settings', 'notifications', 'selectedScriptId'].includes(area)) {
            await this.syncFromLocalSnapshot();
          }
        });
      }
      await this.syncFromLocalSnapshot();
      return;
    }

    try {
      const user = await api.getCurrentUser();
      if (!user || !user.id) {
        const nextStatus = (this.state.authStatus === 'reauthentication_required') ? 'reauthentication_required' : 'unauthenticated';
        this.setState({
          authStatus: nextStatus,
          authError: null,
          currentUser: null,
          scripts: [],
          selectedScriptId: null,
          activeScript: null,
          screenplay: null,
          unreadNotifications: 0,
          settings: null
        });
        return;
      }

      await api.flushPendingCloudSync().catch(() => {});
      const [scriptsRes, unreadRes, settingsRes] = await Promise.allSettled([
        api.getScripts(),
        api.getUnreadNotificationCount(),
        api.getSettings()
      ]);
      const scripts = scriptsRes.status === 'fulfilled' ? (scriptsRes.value || []) : (this.state.scripts || []);
      const unreadCount = unreadRes.status === 'fulfilled' ? unreadRes.value : (this.state.unreadNotifications || 0);
      const settings = settingsRes.status === 'fulfilled' ? settingsRes.value : this.state.settings;
      const resolvedAppearance = settings?.appearance || getStoredAppearance();
      applyTheme(resolvedAppearance, { animate: false });
      initSystemThemeListener(() => this.state.settings?.appearance || getStoredAppearance());

      let selectedId = localStorage.getItem(api.getUserStorageKey('selected_script'));
      if (scripts && scripts.length > 0) {
        if (!selectedId || !scripts.some(s => s.id === selectedId)) {
          selectedId = scripts[0].id;
        }
      } else {
        selectedId = null;
      }

      if (selectedId) {
        localStorage.setItem(api.getUserStorageKey('selected_script'), selectedId);
      } else {
        localStorage.removeItem(api.getUserStorageKey('selected_script'));
      }

      const activeScript = (scripts && scripts.length > 0)
        ? (scripts.find(s => s.id === selectedId) || scripts[0])
        : null;

      const resolvedStatus = this.state.authStatus === 'temporarily_offline' ? 'temporarily_offline' : 'authenticated';
      this.setState({
        authStatus: resolvedStatus,
        authError: resolvedStatus === 'temporarily_offline' ? 'Connection interrupted. Working with cached workspace.' : null,
        currentUser: user,
        scripts: scripts || [],
        selectedScriptId: selectedId,
        activeScript,
        unreadNotifications: unreadCount,
        settings
      });
      // Non-blocking automatic legacy Production data migration on session restore / login
      if (resolvedStatus === 'authenticated' && user?.id) {
        migrateLegacyProductionDataForUser({
          ownerId: user.id,
          scripts: scripts || [],
        }).catch(() => {});
      }
    } catch (err) {
      console.error("Init store error:", err);
      const cachedUser = (() => {
        try { return JSON.parse(localStorage.getItem('scriptora_user') || 'null'); } catch { return null; }
      })();
      if (cachedUser && cachedUser.id && (localStorage.getItem('scriptora_auth_token') || localStorage.getItem('scriptora_refresh_token'))) {
        this.setState({
          authStatus: 'temporarily_offline',
          authError: err?.message || 'Connection interrupted',
          currentUser: cachedUser
        });
      } else {
        this.setState({
          authStatus: 'unauthenticated',
          authError: err?.message || 'Authentication check failed',
          currentUser: null
        });
      }
    }
  }

  async syncFromLocalSnapshot() {
    const user = await localRepo.getProfile();
    const isAuthenticated = localRepo.hasLocalAuthenticatedSessionSync();
    const scripts = await localRepo.getScripts();
    const { unreadCount } = await localRepo.getNotifications();
    const settings = await localRepo.getSettings();

    let selectedId = localRepo.getCachedSelectedScriptId();
    if (scripts && scripts.length > 0) {
      if (!selectedId || !scripts.some(s => s.id === selectedId)) {
        selectedId = scripts[0].id;
      }
    } else {
      selectedId = null;
    }

    if (selectedId !== localRepo.getCachedSelectedScriptId()) {
      await localRepo.setSelectedScriptId(selectedId);
    }

    const activeScript = (scripts && scripts.length > 0)
      ? (scripts.find(s => s.id === selectedId) || scripts[0])
      : null;

    this.state = {
      ...this.state,
      dataMode: 'local',
      authStatus: isAuthenticated ? 'authenticated' : 'unauthenticated',
      authError: null,
      installationId: localRepo.getInstallationId(),
      storageError: null,
      currentUser: isAuthenticated ? user : null,
      scripts: scripts || [],
      selectedScriptId: selectedId,
      activeScript,
      unreadNotifications: unreadCount || 0,
      settings
    };
    const resolvedAppearance = settings?.appearance || getStoredAppearance();
    applyTheme(resolvedAppearance, { animate: false });
    initSystemThemeListener(() => this.state.settings?.appearance || getStoredAppearance());
    this.notify();
  }

  async selectScript(scriptId) {
    if (!scriptId) return;
    const updatedScripts = await api.setCurrentDraft(scriptId);
    const script = (updatedScripts || this.state.scripts).find(s => s.id === scriptId) || (await api.getScript(scriptId));
    this.setState({
      selectedScriptId: scriptId,
      activeScript: script,
      scripts: updatedScripts || this.state.scripts
    });
  }

  async refreshNotifications() {
    const unread = await api.getUnreadNotificationCount();
    this.setState({ unreadNotifications: unread });
  }

  async refreshScripts() {
    const scripts = await api.getScripts();
    const storedSelected = isLocalMode()
      ? localRepo.getCachedSelectedScriptId()
      : localStorage.getItem(api.getUserStorageKey('selected_script'));
    let selectedId = this.state.selectedScriptId || storedSelected;
    if (scripts && scripts.length > 0) {
      if (!selectedId || !scripts.some(s => s.id === selectedId)) {
        selectedId = scripts[0].id;
      }
    } else {
      selectedId = null;
    }
    const active = (scripts && scripts.length > 0) ? (scripts.find(s => s.id === selectedId) || scripts[0]) : null;
    if (isLocalMode()) {
      await localRepo.setSelectedScriptId(selectedId);
    } else if (selectedId) {
      localStorage.setItem(api.getUserStorageKey('selected_script'), selectedId);
    } else {
      localStorage.removeItem(api.getUserStorageKey('selected_script'));
    }
    this.setState({ scripts: scripts || [], selectedScriptId: selectedId, activeScript: active });
    return scripts;
  }
}

export const store = new Store();
