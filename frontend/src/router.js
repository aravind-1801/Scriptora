import { store, isSessionUsableStatus } from './state/store.js';
import { isLocalMode } from './services/dataMode.js';
import { hasLocalAuthenticatedSessionSync } from './services/localRepository.js';
import { recordDiagnostic } from './services/diagnostics.js';
import { renderHeader } from './components/header.js';
import { renderBottomNav, updateBottomNav } from './components/bottomNav.js';
import { renderAuthScreen, attachAuthEvents } from './screens/auth.js';
import { renderWelcomeScreen, attachWelcomeEvents } from './screens/welcome.js';
import { renderWorkspaceScreen, attachWorkspaceEvents } from './screens/workspace.js';
import { unlockBodyScroll, closeModal, pruneDetachedModals } from './utils/popupPosition.js';

const routeModuleCache = new Map();
const ROUTE_LOADERS = {
  editor: () => import('./screens/editor.js'),
  intelSelect: () => import('./screens/intelligenceSelector.js'),
  intelContext: () => import('./screens/intelligenceContext.js'),
  intelDash: () => import('./screens/intelligenceDashboard.js'),
  intelGraphs: () => import('./screens/intelligenceGraphs.js'),
  indSelect: () => import('./screens/individualAnalysisSelector.js'),
  indAnalysis: () => import('./screens/individualAnalysis.js'),
  profile: () => import('./screens/profile.js'),
  collaborators: () => import('./screens/collaborators.js'),
  notifications: () => import('./screens/notifications.js'),
  production: () => import('./screens/production.js'),
  aiChat: () => import('./screens/aiChat.js'),
  breakdown: () => import('./screens/production/breakdown.js'),
  planning: () => import('./screens/production/planning.js'),
  legal: () => import('./screens/legal.js'),
  callSheets: () => import('./screens/production/callSheets.js'),
  dialogueSides: () => import('./screens/production/dialogueSides.js'),
  schedule: () => import('./screens/production/schedule.js'),
  storyboard: () => import('./screens/production/storyboard.js')
};

async function loadRouteModule(key) {
  if (routeModuleCache.has(key)) return routeModuleCache.get(key);
  const mod = await ROUTE_LOADERS[key]();
  routeModuleCache.set(key, mod);
  return mod;
}


class Router {
  constructor() {
    this.appEl = null;
    this.currentPath = null;
    this.isFullScreen = false;
    this.isNavigatingBack = false;
    this._backInProgress = false;
    this.backHandlers = [];
    this.scrollPositions = {};
    this.historyIndex = 0;
    this.activeModuleController = null;
    this.moduleCleanups = [];
    this._resolveGeneration = 0;
  }

  renderChunkSkeleton(activeTab = 'workspace', sectionTitle = 'Loading') {
    const html = `
      ${renderHeader(sectionTitle, '')}
      <main class="flex-1 flex flex-col relative w-full pt-16 pb-20 bg-surface">
        <div class="w-full max-w-2xl mx-auto px-4 pt-4 space-y-4 animate-pulse">
          <div class="h-7 w-40 rounded-lg bg-slate-200/70"></div>
          <div class="h-28 w-full rounded-2xl bg-slate-200/60"></div>
          <div class="h-20 w-full rounded-xl bg-slate-200/50"></div>
        </div>
      </main>
      ${renderBottomNav(activeTab)}
    `;
    if (this.appEl) this.appEl.innerHTML = html;
  }

  registerCleanup(fn) {
    if (typeof fn !== 'function') return () => {};
    this.moduleCleanups.push(fn);
    return () => {
      const idx = this.moduleCleanups.indexOf(fn);
      if (idx !== -1) this.moduleCleanups.splice(idx, 1);
    };
  }

  getActiveSignal() {
    return this.activeModuleController ? this.activeModuleController.signal : undefined;
  }

  cleanupActiveModule() {
    if (typeof window !== 'undefined') {
      window.__scriptoraEditorPopstate = null;
    }
    if (this.activeModuleController) {
      try {
        this.activeModuleController.abort(new Error('Navigated away from module'));
      } catch (_) {}
      this.activeModuleController = null;
    }
    if (Array.isArray(this.moduleCleanups) && this.moduleCleanups.length > 0) {
      for (const fn of this.moduleCleanups) {
        try { fn(); } catch (_) {}
      }
      this.moduleCleanups = [];
    }
  }

  clearHistory() {
    this.scrollPositions = {};
    this.historyIndex = 0;
    this.backHandlers = [];
    store.clearHistory();
  }

  getBasePath() {
    const p = window.location.pathname;
    if (p.toLowerCase().startsWith('/scriptora')) {
      return '/Scriptora';
    }
    return '';
  }

  getCurrentLocation() {
    if (window.location.hash && window.location.hash.startsWith('#/')) {
      return window.location.hash.slice(1);
    }
    return window.location.pathname + window.location.search;
  }

  normalizePath(path) {
    if (!path) return '/';
    const base = this.getBasePath();
    let p = path;
    if (base && p.toLowerCase().startsWith(base.toLowerCase())) {
      p = p.slice(base.length) || '/';
    }
    // Remove query and hash for path-level comparison
    const qIndex = p.indexOf('?');
    const hIndex = p.indexOf('#');
    let cutIndex = p.length;
    if (qIndex !== -1) cutIndex = Math.min(cutIndex, qIndex);
    if (hIndex !== -1) cutIndex = Math.min(cutIndex, hIndex);
    const pathOnly = p.slice(0, cutIndex).replace(/\/+$/, '') || '/';
    return pathOnly.startsWith('/') ? pathOnly : '/' + pathOnly;
  }

  getRouteFallback(path) {
    const norm = this.normalizePath(path);
    if (norm.startsWith('/production/') && norm !== '/production') {
      return '/production';
    }
    if (norm === '/production') {
      return '/workspace';
    }
    if (norm.startsWith('/intelligence/analysis/')) {
      return '/intelligence/analysis';
    }
    if (norm === '/intelligence/graphs') {
      return '/intelligence/dashboard';
    }
    if (norm === '/intelligence/analysis' || norm === '/intelligence/analysis/select') {
      return '/intelligence/dashboard';
    }
    if (norm === '/intelligence/dashboard' || norm === '/intelligence/overview') {
      return '/intelligence/context';
    }
    if (norm === '/intelligence/context') {
      return '/intelligence';
    }
    if (norm === '/intelligence' || norm === '/intelligence/select') {
      return '/workspace';
    }
    if (norm === '/profile/collaborators') {
      return '/profile';
    }
    if (norm === '/profile' || norm === '/notifications' || norm === '/chat' || norm.startsWith('/editor')) {
      return '/workspace';
    }
    return '/workspace';
  }

  getRouteLabel(path) {
    const norm = this.normalizePath(path);
    if (norm === '/workspace') return 'Workspace';
    if (norm === '/production') return 'Production';
    if (norm.startsWith('/production/schedule')) return 'Schedule';
    if (norm.startsWith('/production/breakdown')) return 'Breakdown';
    if (norm.startsWith('/production/planning')) return 'Beat Planning';
    if (norm.startsWith('/production/call-sheets')) return 'Call Sheets';
    if (norm.startsWith('/production/dialogue-sides')) return 'Dialogue Sides';
    if (norm.startsWith('/production/storyboard')) return 'Storyboard';
    if (norm.startsWith('/editor')) return 'Editor';
    if (norm === '/intelligence') return 'Intelligence';
    if (norm === '/intelligence/context') return 'Context';
    if (norm === '/intelligence/dashboard') return 'Analysis';
    if (norm === '/intelligence/graphs') return 'Web Graphs';
    if (norm.startsWith('/intelligence/analysis')) return 'Vectors';
    if (norm === '/profile') return 'Profile';
    if (norm === '/privacy') return 'Privacy Policy';
    if (norm === '/terms') return 'Terms of Service';
    if (norm === '/profile/collaborators') return 'Collaborators';
    if (norm === '/notifications') return 'Notifications';
    if (norm === '/chat') return 'AI Chat';
    return 'Back';
  }

  registerBackHandler(handler) {
    if (typeof handler !== 'function') return () => {};
    this.backHandlers.push(handler);
    return () => {
      const idx = this.backHandlers.indexOf(handler);
      if (idx !== -1) this.backHandlers.splice(idx, 1);
    };
  }

  triggerBackHandlers() {
    // 1. Explicitly registered back handlers (e.g. Day Modal in Schedule, Scene Edit modes, Editor sub-views)
    for (let i = this.backHandlers.length - 1; i >= 0; i--) {
      const handler = this.backHandlers[i];
      try {
        const handled = handler();
        if (handled) return true;
      } catch (err) {
        console.error("Back handler error:", err);
      }
    }

    // 2. Open modals in portal or page
    const openModals = Array.from(document.querySelectorAll(
      '#scriptora-modal-portal .scriptora-modal-overlay:not(.hidden), .scriptora-modal-overlay:not(.hidden)'
    ));
    if (openModals.length > 0) {
      const topmostModal = openModals[openModals.length - 1];
      const closeBtn = topmostModal.querySelector(
        '[data-modal-close], #modal-day-close, #modal-day-done, .close-setting-modal, .close-profile-modal, #action-modal-cancel, #new-script-cancel, [id$="-cancel"], [id$="-close"]'
      );
      if (closeBtn) {
        closeBtn.click();
      } else {
        closeModal(topmostModal);
      }
      return true;
    }

    // 3. Visible popups, contextual dropdowns, and overlays
    const visiblePopups = Array.from(document.querySelectorAll(
      '#editor-autocomplete-dropdown:not(.hidden), .scriptora-popup:not(.hidden), [data-scriptora-popup]:not(.hidden), [role="menu"]:not(.hidden), #quick-add-menu:not(.hidden)'
    ));
    if (visiblePopups.length > 0) {
      const topmost = visiblePopups[visiblePopups.length - 1];
      topmost.classList.add('hidden');
      if (topmost.id === 'editor-autocomplete-dropdown') {
        topmost.style.display = 'none';
        topmost.innerHTML = '';
      }
      return true;
    }

    return false;
  }

  peekPreviousRoute() {
    if (window.history.state?.prevPath) {
      return window.history.state.prevPath;
    }
    return store.peekPreviousRoute(null);
  }

  back(fallback = null) {
    // Guard against simultaneous duplicate invocations
    if (this._backInProgress) return;
    this._backInProgress = true;
    setTimeout(() => {
      this._backInProgress = false;
    }, 200);

    document.querySelectorAll('#editor-autocomplete-dropdown, .scriptora-popup').forEach(el => {
      try { el.remove(); } catch (_) {}
    });

    // 1. Check overlays / sub-views first (modal, drawer, titlepage tab)
    if (this.triggerBackHandlers()) {
      return;
    }

    // 2. Unwind browser history if previous in-app entry exists (and isn't /auth or /onboarding)
    const state = window.history.state || {};
    const appStep = typeof state.appStep === 'number' ? state.appStep : this.historyIndex;
    const prevPathNorm = state.prevPath ? this.normalizePath(state.prevPath) : null;
    const isPrevAuth = prevPathNorm === '/auth' || prevPathNorm === '/onboarding';
    if (appStep > 0 && !isPrevAuth) {
      this._skipNextPopstateOverlayCheck = true;
      setTimeout(() => { this._skipNextPopstateOverlayCheck = false; }, 300);
      window.history.back();
      return;
    }

    // 3. Pop the immediate preceding route from store navigation stack if available
    let prev = store.popHistory();
    while (
      prev &&
      (this.normalizePath(prev) === this.normalizePath(this.currentPath) ||
        this.normalizePath(prev) === '/auth' ||
        this.normalizePath(prev) === '/onboarding')
    ) {
      prev = store.popHistory();
    }

    const target = prev || fallback || this.getRouteFallback(this.currentPath);
    if (target && this.normalizePath(target) !== this.normalizePath(this.currentPath)) {
      this.isNavigatingBack = true;
      this.navigate(target, true);
      this.isNavigatingBack = false;
    }
  }

  ensureShell() {
    if (!this.appEl) return;
    let shell = document.getElementById('scriptora-app-shell');
    if (!shell) {
      this.appEl.innerHTML = `
        <div id="scriptora-app-shell" class="flex flex-col min-h-screen w-full relative bg-surface select-text">
          <!-- Persistent Global Header Container -->
          <div id="scriptora-global-header" class="fixed top-0 left-0 right-0 z-40 transition-all duration-200"></div>

          <!-- Dynamic Screen Content Area -->
          <main id="scriptora-global-content" class="flex-1 w-full min-h-screen flex flex-col relative transition-opacity duration-200"></main>

          <!-- Persistent Global Bottom Navigation Container -->
          <div id="scriptora-global-nav" class="fixed bottom-0 left-0 right-0 z-40 transition-all duration-200 overflow-visible"></div>
        </div>
      `;
    }
  }

  init(mountSelector = '#app') {
    this.appEl = document.querySelector(mountSelector);
    if (!this.appEl) {
      console.error(`Mount element ${mountSelector} not found.`);
      return;
    }

    // Ensure application shell is ready
    this.ensureShell();
    window.scriptoraRouter = this;

    // Track browser history step to distinguish in-app navigation from initial entry
    const state = window.history.state || {};
    if (typeof state.appStep !== 'number') {
      window.history.replaceState({ ...state, appStep: 0, scriptoraPath: this.getCurrentLocation() }, '', window.location.href);
      this.historyIndex = 0;
    } else {
      this.historyIndex = state.appStep;
    }

    // Global fullscreen handler for focused writing modes (e.g. Focus Mode)
    window.setScriptoraFullScreen = (isFull) => {
      this.isFullScreen = !!isFull;
      const headerSlot = document.getElementById('scriptora-global-header');
      const navSlot = document.getElementById('scriptora-global-nav');
      if (headerSlot) headerSlot.classList.toggle('hidden', !!isFull);
      if (navSlot) navSlot.classList.toggle('hidden', !!isFull);
    };

    // Intercept clicks on local links and back buttons in CAPTURE phase to prevent double execution
    document.addEventListener('click', (e) => {
      // 1. Back button click interception
      const backTrigger = e.target.closest(
        '[data-scriptora-back], #prod-subnav-back, #editor-back-btn, #btn-back-notif, #analysis-back-btn, #collab-back-btn, #production-back-btn, #chat-back-btn, #intelligence-dashboard-back-btn, #intelligence-context-back-btn, #individual-analysis-selector-back-btn'
      );
      if (backTrigger) {
        e.preventDefault();
        e.stopPropagation();
        const fallback = backTrigger.getAttribute('data-back-fallback') || backTrigger.getAttribute('href') || null;
        this.back(fallback);
        return;
      }

      // 2. Local link navigation interception
      const anchor = e.target.closest('a');
      if (
        anchor &&
        anchor.href &&
        anchor.origin === window.location.origin &&
        !anchor.hasAttribute('download') &&
        anchor.getAttribute('target') !== '_blank' &&
        !anchor.getAttribute('rel')?.includes('external')
      ) {
        const url = new URL(anchor.href);
        const path = url.pathname + url.search + url.hash;
        if (!path.startsWith('/api')) {
          e.preventDefault();
          this.navigate(path);
        }
      }
    }, true);

    // Listen to browser Back/Forward & hash changes
    window.addEventListener('popstate', (e) => {
      const skipOverlays = this._skipNextPopstateOverlayCheck;
      this._skipNextPopstateOverlayCheck = false;

      if (!skipOverlays) {
        if (typeof window.__scriptoraEditorPopstate === 'function') {
          const handled = window.__scriptoraEditorPopstate(e, this.getCurrentLocation());
          if (handled) return;
        }

        // If an overlay or modal or dropdown was open, close it instead of leaving!
        if (this.triggerBackHandlers()) {
          const cur = this.getCurrentLocation();
          window.history.pushState({ ...(window.history.state || {}), scriptoraPath: cur }, '', cur);
          return;
        }
      }

      // Normal browser popstate
      if (typeof e.state?.appStep === 'number') {
        this.historyIndex = e.state.appStep;
      } else if (this.historyIndex > 0) {
        this.historyIndex -= 1;
      }

      store.popHistory();
      this.isNavigatingBack = true;
      this.resolve(this.getCurrentLocation());
      this.isNavigatingBack = false;
    });

    window.addEventListener('hashchange', () => {
      this.resolve(this.getCurrentLocation());
    });

    // Initial resolution
    this.resolve(this.getCurrentLocation());
  }

  navigate(path, replace = false) {
    if (
      !this._bypassLeaveGuard &&
      typeof window !== 'undefined' &&
      typeof window.__scriptoraEditorBeforeLeave === 'function' &&
      this.currentPath &&
      this.normalizePath(this.currentPath) !== this.normalizePath(path)
    ) {
      window.__scriptoraEditorBeforeLeave(() => {
        this._bypassLeaveGuard = true;
        try {
          this.navigate(path, replace);
        } finally {
          this._bypassLeaveGuard = false;
        }
      });
      return;
    }
    unlockBodyScroll();
    document.querySelectorAll('#editor-autocomplete-dropdown, .scriptora-popup').forEach(el => {
      try { el.remove(); } catch (_) {}
    });
    // Record current scroll position
    if (this.currentPath) {
      this.scrollPositions[this.normalizePath(this.currentPath)] = window.scrollY;
    }

    // Only record into history stack for normal forward navigation
    if (!this.isNavigatingBack && !replace && this.currentPath) {
      const normCurrent = this.normalizePath(this.currentPath);
      const normTarget = this.normalizePath(path);
      if (normCurrent !== normTarget) {
        store.pushHistory(this.currentPath);
      }
    }

    const base = this.getBasePath();
    const cleanPath = (base && path.toLowerCase().startsWith(base.toLowerCase()))
      ? path.slice(base.length) || '/'
      : path;
    const fullTarget = (base && !path.startsWith(base))
      ? `${base}${cleanPath.startsWith('/') ? '' : '/'}${cleanPath}`
      : path;

    const prevPath = this.currentPath ? this.normalizePath(this.currentPath) : null;

    if (replace) {
      window.history.replaceState({ ...(window.history.state || {}), scriptoraPath: cleanPath, appStep: this.historyIndex, prevPath }, '', fullTarget);
    } else {
      if (!this.isNavigatingBack) {
        this.historyIndex += 1;
      }
      window.history.pushState({ scriptoraPath: cleanPath, appStep: this.historyIndex, prevPath }, '', fullTarget);
    }

    this.resolve(cleanPath);
  }

  async resolve(fullPath) {
    const resolveGen = ++this._resolveGeneration;
    const isStaleResolve = () => resolveGen !== this._resolveGeneration;
    const loadLazy = async (key, skeletonTab, skeletonTitle) => {
      if (!routeModuleCache.has(key) && this.appEl) {
        this.renderChunkSkeleton(skeletonTab, skeletonTitle);
      }
      const mod = await loadRouteModule(key);
      return isStaleResolve() ? null : mod;
    };
    const firstQ = fullPath.indexOf('?');
    const pathPart = firstQ === -1 ? fullPath : fullPath.slice(0, firstQ);
    const queryPart = firstQ === -1 ? '' : fullPath.slice(firstQ + 1);
    let path = pathPart.replace(/\/+$/, '') || '/';
    
    // Strip repository subpath if present (e.g. /Scriptora)
    const base = this.getBasePath();
    if (base && path.toLowerCase().startsWith(base.toLowerCase())) {
      path = path.slice(base.length) || '/';
    }
    if (!path.startsWith('/')) {
      path = '/' + path;
    }
    const query = new URLSearchParams(queryPart || '');
    this.currentPath = fullPath;

    // Manage viewport and stationary header mode for editor
    if (path.startsWith('/editor')) {
      document.body.classList.add('editor-mode');
      document.documentElement.classList.add('editor-mode');
    } else {
      document.body.classList.remove('editor-mode');
      document.documentElement.classList.remove('editor-mode');
      if (typeof window.__scriptoraEditorCleanup === 'function') {
        try { window.__scriptoraEditorCleanup(); } catch (_) {}
      }
      document.querySelectorAll('#editor-autocomplete-dropdown, .scriptora-popup, [data-scriptora-popup]').forEach(el => {
        try { el.remove(); } catch (_) {}
      });
    }

    // Check authentication for protected routes:
    // Preserve existing authenticated/refreshing/temporarily_offline sessions,
    // while sending genuinely unauthenticated/signed_out/reauthentication_required visitors to /auth.
    const localMode = isLocalMode();
    const isResolved = store.state.authStatus !== 'initializing';
    const isAuth = isResolved && (localMode
      ? hasLocalAuthenticatedSessionSync()
      : (isSessionUsableStatus(store.state.authStatus) && Boolean(store.state.currentUser?.id)));
    const publicPaths = ['/welcome', '/auth', '/privacy', '/terms'];

    if (!isAuth && !publicPaths.includes(path)) {
      this.navigate('/auth', true);
      return;
    }

    const isOnboardingPending = !localMode && isAuth && store.state.currentUser?.onboardingCompleted === false;

    if (isAuth && path === '/auth') {
      this.navigate('/workspace', true);
      return;
    }

    // Match routes
    if (path === '/') {
      if (isAuth) {
        this.navigate(isOnboardingPending ? '/welcome' : '/workspace', true);
      } else {
        this.navigate('/auth', true);
      }
      return;
    }

    if (path === '/welcome') {
      if (!localMode && !isAuth) {
        this.navigate('/auth', true);
        return;
      }
      if (!localMode && isAuth && !isOnboardingPending) {
        this.navigate('/workspace', true);
        return;
      }
      this.render(renderWelcomeScreen(), () => attachWelcomeEvents(this.navigate.bind(this)), { isPublic: true });
      return;
    }

    if (path === '/auth') {
      this.render(renderAuthScreen(), () => attachAuthEvents(this.navigate.bind(this)), { isPublic: true });
      return;
    }

    if (path === '/workspace') {
      this.render(
        renderWorkspaceScreen(),
        () => attachWorkspaceEvents(this.navigate.bind(this)),
        { activeTab: 'workspace', sectionTitle: 'Workspace', subtitle: 'Your writing space.' }
      );
      return;
    }

    if (path === '/editor') {
      const activeId = store.state.selectedScriptId || store.state.scripts?.[0]?.id;
      if (!activeId) {
        this.navigate('/workspace', true);
        return;
      }
      const sceneParam = query.get('scene');
      this.navigate(`/editor/${activeId}${sceneParam ? `?scene=${sceneParam}` : ''}`, true);
      return;
    }

    if (path.startsWith('/editor/')) {
      const scriptId = path.split('/')[2];
      const targetScene = query.get('scene');
      store.selectScript(scriptId);
      const currentScript = store.state.scripts?.find(s => s.id === scriptId) || { title: 'Untitled Screenplay' };
      const mod = await loadLazy('editor', 'workspace', 'Editor');
      if (!mod) return;
      this.render(
        mod.renderEditorScreen(scriptId, targetScene),
        () => mod.attachEditorEvents(scriptId, this.navigate.bind(this)),
        { activeTab: 'workspace', sectionTitle: 'Editor', subtitle: currentScript.title || 'Screenplay Studio', hideHeader: true, hideNav: true }
      );
      return;
    }

    // Strict Intelligence flow: /intelligence ALWAYS enters at Script Selector
    if (path === '/intelligence' || path === '/intelligence/select') {
      const mod = await loadLazy('intelSelect', 'intelligence', 'Intelligence');
      if (!mod) return;
      this.render(
        mod.renderIntelligenceSelectorScreen(),
        () => mod.attachIntelligenceSelectorEvents(this.navigate.bind(this)),
        { activeTab: 'intelligence', sectionTitle: 'Intelligence', subtitle: 'Script Selector' }
      );
      return;
    }

    if (path === '/intelligence/context') {
      const mod = await loadLazy('intelContext', 'intelligence', 'Intelligence');
      if (!mod) return;
      this.render(
        mod.renderIntelligenceContextScreen(),
        () => mod.attachIntelligenceContextEvents(this.navigate.bind(this)),
        { activeTab: 'intelligence', sectionTitle: 'Intelligence', subtitle: 'Context Calibration' }
      );
      return;
    }

    if (path === '/intelligence/dashboard' || path === '/intelligence/overview') {
      const mod = await loadLazy('intelDash', 'intelligence', 'Intelligence');
      if (!mod) return;
      this.render(
        mod.renderIntelligenceDashboardScreen(),
        () => mod.attachIntelligenceDashboardEvents(this.navigate.bind(this)),
        { activeTab: 'intelligence', sectionTitle: 'Intelligence', subtitle: 'Script Analysis' }
      );
      return;
    }

    if (path === '/intelligence/graphs') {
      const scriptParam = query.get('scriptId');
      const mod = await loadLazy('intelGraphs', 'intelligence', 'Intelligence');
      if (!mod) return;
      this.render(
        mod.renderIntelligenceGraphsScreen(scriptParam),
        () => mod.attachIntelligenceGraphsEvents(this.navigate.bind(this)),
        { activeTab: 'intelligence', sectionTitle: 'Intelligence', subtitle: 'Web Graphs' }
      );
      return;
    }

    if (path === '/intelligence/analysis' || path === '/intelligence/analysis/select') {
      const mod = await loadLazy('indSelect', 'intelligence', 'Intelligence');
      if (!mod) return;
      this.render(
        mod.renderIndividualAnalysisSelectorScreen(),
        () => mod.attachIndividualAnalysisSelectorEvents(this.navigate.bind(this)),
        { activeTab: 'intelligence', sectionTitle: 'Intelligence', subtitle: 'Analyse Individually' }
      );
      return;
    }

    if (path.startsWith('/intelligence/analysis/')) {
      const type = path.split('/')[3] || 'pacing';
      const fromParam = query.get('from');
      const scriptParam = query.get('scriptId');
      const mod = await loadLazy('indAnalysis', 'intelligence', 'Intelligence');
      if (!mod) return;
      this.render(
        mod.renderIndividualAnalysisScreen(type, fromParam, scriptParam),
        () => mod.attachIndividualAnalysisEvents(type, this.navigate.bind(this), fromParam, scriptParam),
        { activeTab: 'intelligence', sectionTitle: 'Intelligence', subtitle: 'Vector Analysis' }
      );
      return;
    }

    if (path === '/privacy' || path === '/terms') {
      const mode = path === '/terms' ? 'terms' : 'privacy';
      const mod = await loadLazy('legal', 'profile', 'Legal');
      if (!mod) return;
      this.render(
        mod.renderLegalScreen(mode),
        () => mod.attachLegalEvents(this.navigate.bind(this)),
        { activeTab: 'profile', sectionTitle: 'Legal', subtitle: mode === 'terms' ? 'Terms of Service' : 'Privacy Policy' }
      );
      return;
    }

    if (path === '/profile') {
      const fromParam = query.get('from');
      const scriptParam = query.get('scriptId');
      const mod = await loadLazy('profile', 'profile', 'Profile');
      if (!mod) return;
      this.render(
        mod.renderProfileScreen(fromParam, scriptParam),
        () => mod.attachProfileEvents(this.navigate.bind(this), fromParam, scriptParam),
        { activeTab: 'profile', sectionTitle: 'Profile', subtitle: 'Account & preferences.' }
      );
      return;
    }

    if (path === '/profile/collaborators') {
      const fromParam = query.get('from');
      const scriptParam = query.get('scriptId');
      const mod = await loadLazy('collaborators', 'profile', 'Collaborators');
      if (!mod) return;
      this.render(
        mod.renderCollaboratorsScreen(fromParam, scriptParam),
        () => mod.attachCollaboratorsEvents(this.navigate.bind(this), fromParam, scriptParam),
        { activeTab: 'profile', sectionTitle: 'Profile', subtitle: 'Collaborators' }
      );
      return;
    }

    if (path === '/notifications') {
      const mod = await loadLazy('notifications', 'workspace', 'Notifications');
      if (!mod) return;
      this.render(
        mod.renderNotificationsScreen(),
        () => mod.attachNotificationsEvents(this.navigate.bind(this)),
        { activeTab: 'workspace', sectionTitle: 'Notifications', subtitle: 'Activity Stream' }
      );
      return;
    }

    // 4. PRE-PRODUCTION (Native Production Tools entry & Dedicated Screens)
    if (path === '/production' || path === '/pre-production') {
      const fromParam = query.get('from');
      const scriptParam = query.get('scriptId');
      const mod = await loadLazy('production', 'production', 'Pre-Production');
      if (!mod) return;
      this.render(
        mod.renderProductionScreen(fromParam, scriptParam),
        () => mod.attachProductionEvents(this.navigate.bind(this), fromParam, scriptParam),
        { activeTab: 'production', sectionTitle: 'Pre-Production', subtitle: 'Production Workspace & Tools' }
      );
      return;
    }

    // 4.0 Beat Sheets & Index-Card Planning Screen
    if (path === '/production/planning') {
      const fromParam = query.get('from');
      const scriptParam = query.get('scriptId');
      const mod = await loadLazy('planning', 'production', 'Planning');
      if (!mod) return;
      this.render(
        mod.renderPlanningScreen(fromParam, scriptParam),
        () => mod.attachPlanningEvents(this.navigate.bind(this), fromParam, scriptParam),
        { activeTab: 'production', sectionTitle: 'Planning', subtitle: 'Beat Sheets & Index Cards' }
      );
      return;
    }

    // 4.1 Script Breakdown Dedicated Screen
    if (path === '/production/breakdown') {
      const fromParam = query.get('from');
      const scriptParam = query.get('scriptId');
      const mod = await loadLazy('breakdown', 'production', 'Pre-Production');
      if (!mod) return;
      this.render(
        mod.renderBreakdownScreen(fromParam, scriptParam),
        () => mod.attachBreakdownEvents(this.navigate.bind(this), fromParam, scriptParam),
        { activeTab: 'production', sectionTitle: 'Pre-Production', subtitle: 'Script Breakdown Workspace' }
      );
      return;
    }

    // 4.2 Scene Hub Redirect -> Shooting Schedule with integrated scene details
    const sceneMatch = path.match(/^\/production\/scenes(?:\/([a-zA-Z0-9_-]+))?$/);
    if (sceneMatch) {
      const fromParam = query.get('from');
      const scriptParam = query.get('scriptId') || store.state.selectedScriptId || store.state.scripts?.[0]?.id || '';
      const sceneId = sceneMatch[1] || query.get('sceneId');
      const dest = scriptParam
        ? `/production/schedule?scriptId=${scriptParam}${sceneId ? `&sceneId=${sceneId}` : ''}${fromParam ? `&from=${encodeURIComponent(fromParam)}` : ''}`
        : `/production/schedule${fromParam ? `?from=${encodeURIComponent(fromParam)}` : ''}`;
      this.navigate(dest, true);
      return;
    }

    // 4.3 Call Sheets Dedicated Screen
    const callSheetMatch = path.match(/^\/production\/call-sheets(?:\/([a-zA-Z0-9_-]+))?$/);
    if (callSheetMatch) {
      const fromParam = query.get('from');
      const scriptParam = query.get('scriptId');
      const csId = callSheetMatch[1] || query.get('csId');
      const mod = await loadLazy('callSheets', 'production', 'Pre-Production');
      if (!mod) return;
      this.render(
        mod.renderCallSheetsScreen(fromParam, scriptParam, csId),
        (lifecycle) => mod.attachCallSheetsEvents(this.navigate.bind(this), fromParam, scriptParam, csId, lifecycle),
        { activeTab: 'production', sectionTitle: 'Pre-Production', subtitle: csId ? 'Call Sheet Inspector' : 'Call Sheets Workspace' }
      );
      return;
    }

    // 4.4 Dialogue Sheets & Actor Sides Dedicated Screen
    if (path === '/production/dialogue-sides' || path === '/production/dialogue-sheets' || path === '/production/sides') {
      const fromParam = query.get('from');
      const scriptParam = query.get('scriptId');
      const mod = await loadLazy('dialogueSides', 'production', 'Pre-Production');
      if (!mod) return;
      this.render(
        mod.renderDialogueSidesScreen(fromParam, scriptParam),
        (lifecycle) => mod.attachDialogueSidesEvents(this.navigate.bind(this), fromParam, scriptParam, lifecycle),
        { activeTab: 'production', sectionTitle: 'Pre-Production', subtitle: 'Dialogue Sheets & Actor Sides' }
      );
      return;
    }

    // 4.5 Shooting Schedule & Stripboard Dedicated Screen
    if (path === '/production/schedule' || path === '/production/stripboard') {
      const fromParam = query.get('from');
      const scriptParam = query.get('scriptId');
      const mod = await loadLazy('schedule', 'production', 'Pre-Production');
      if (!mod) return;
      this.render(
        mod.renderScheduleScreen(fromParam, scriptParam),
        (lifecycle) => mod.attachScheduleEvents(this.navigate.bind(this), fromParam, scriptParam, lifecycle),
        { activeTab: 'production', sectionTitle: 'Pre-Production', subtitle: 'Master Shooting Schedule & Stripboard' }
      );
      return;
    }

    // 4.6 Storyboard Studio (Visual Planning)
    if (path === '/production/storyboard' || path === '/production/storyboards') {
      const fromParam = query.get('from');
      const scriptParam = query.get('scriptId');
      const mod = await loadLazy('storyboard', 'production', 'Pre-Production');
      if (!mod) return;
      this.render(
        mod.renderStoryboardScreen(fromParam, scriptParam),
        () => mod.attachStoryboardEvents(this.navigate.bind(this), fromParam, scriptParam),
        { activeTab: 'production', sectionTitle: 'Pre-Production', subtitle: 'Storyboard Studio' }
      );
      return;
    }

    // 3. AI CHAT (Universal Assistant)
    if (path === '/chat' || path === '/ai-chat' || path === '/writer-room' || path === '/ai-writer-room') {
      const mod = await loadLazy('aiChat', 'chat', 'AI Chat');
      if (!mod) return;
      this.render(
        mod.renderAiChatScreen(),
        () => mod.attachAiChatEvents(this.navigate.bind(this)),
        { activeTab: 'chat', sectionTitle: 'AI Chat', subtitle: 'Universal Assistant' }
      );
      return;
    }

    // 404 fallback
    this.renderNotFound(path);
  }

  render(html, attachEventsFn, options = {}) {
    this.ensureShell();
    const headerSlot = document.getElementById('scriptora-global-header');
    const contentSlot = document.getElementById('scriptora-global-content');
    const navSlot = document.getElementById('scriptora-global-nav');

    const isPublic = !!options.isPublic;
    const hideHeader = !!options.hideHeader;
    const hideNav = !!options.hideNav;
    const activeTab = options.activeTab || 'workspace';
    const sectionTitle = options.sectionTitle || 'Scriptora';
    const subtitle = options.subtitle || '';

    if (isPublic) {
      if (headerSlot) headerSlot.classList.add('hidden');
      if (navSlot) navSlot.classList.add('hidden');
    } else {
      if (headerSlot && !this.isFullScreen) {
        if (hideHeader) {
          headerSlot.classList.add('hidden');
          headerSlot.innerHTML = '';
        } else {
          headerSlot.classList.remove('hidden');
          headerSlot.innerHTML = renderHeader(sectionTitle, subtitle);
        }
      }
      if (navSlot && !this.isFullScreen) {
        if (hideNav) {
          navSlot.classList.add('hidden');
          navSlot.innerHTML = '';
        } else {
          navSlot.classList.remove('hidden');
          if (!updateBottomNav(activeTab)) {
            navSlot.innerHTML = renderBottomNav(activeTab);
          }
        }
      }
    }

    if (contentSlot) {
      // Cancel in-flight reads from the previous module and run screen-scoped cleanups
      this.cleanupActiveModule();
      this.activeModuleController = new AbortController();

      // Clear screen-scoped back handlers so previous screens cannot block navigation
      this.backHandlers = [];

      // Clear any portaled modals from previous screen and reset scroll lock
      const modalPortal = document.getElementById('scriptora-modal-portal');
      if (modalPortal) {
        modalPortal.innerHTML = '';
      }
      pruneDetachedModals();
      unlockBodyScroll();

      // Clean up any rogue floating editor overlays attached anywhere in DOM
      document.querySelectorAll('#editor-autocomplete-dropdown, .scriptora-popup, [data-scriptora-popup]').forEach(el => {
        try { el.remove(); } catch (_) {}
      });

      // Remove any duplicate header or bottom navigation tags from screen template
      let cleanHtml = html || '';
      cleanHtml = cleanHtml.replace(/<header[^>]*data-global-header="true"[^>]*>[\s\S]*?<\/header>/gi, '');
      cleanHtml = cleanHtml.replace(/<header\s+class="fixed\s+top-0\s+w-full\s+z-40\s+pt-safe\s+bg-surface[^>]*>[\s\S]*?<\/header>/gi, '');
      cleanHtml = cleanHtml.replace(/<nav[^>]*data-global-bottom-nav="true"[^>]*>[\s\S]*?<\/nav>/gi, '');
      cleanHtml = cleanHtml.replace(/<nav\s+class="fixed\s+bottom-0[^>]*>[\s\S]*?<\/nav>/gi, '');

      contentSlot.innerHTML = cleanHtml;
      const targetNorm = this.normalizePath(this.currentPath);
      const savedScroll = this.scrollPositions[targetNorm];
      if (this.isNavigatingBack && savedScroll !== undefined) {
        setTimeout(() => {
          window.scrollTo({ top: savedScroll, behavior: 'instant' });
        }, 10);
      } else {
        window.scrollTo({ top: 0, behavior: 'instant' });
      }

      // Trigger smooth inward transition
      contentSlot.classList.remove('fade-in');
      void contentSlot.offsetWidth; // Force reflow
      contentSlot.classList.add('fade-in');

      if (typeof attachEventsFn === 'function') {
        const routeAtRender = this.normalizePath(this.currentPath);
        const modSignal = this.activeModuleController?.signal;
        try {
          const maybePromise = attachEventsFn({ signal: modSignal });
          if (maybePromise && typeof maybePromise.then === 'function') {
            maybePromise.catch((err) => {
              if (err?.isAborted || modSignal?.aborted) return;
              console.error(`Async module error on ${routeAtRender}:`, err);
              recordDiagnostic({
                module: routeAtRender || 'router',
                operation: 'attachEventsAsync',
                outcome: 'module_error',
                detail: err?.message || 'Module initialization failed'
              });
            });
          }
        } catch (err) {
          console.error("Error attaching screen events:", err);
          recordDiagnostic({
            module: routeAtRender || 'router',
            operation: 'attachEventsSync',
            outcome: 'module_error',
            detail: err?.message || 'Screen attachEvents error'
          });
        }
      }
    }
  }

  renderNotFound(path) {
    this.render(
      `
      <div class="flex flex-col items-center justify-center min-h-[70vh] px-4 text-center bg-surface pt-16 pb-24">
        <div class="w-16 h-16 rounded-2xl bg-blue-50 text-blue-600 flex items-center justify-center mb-4 border border-blue-100">
          <span class="material-symbols-outlined text-[32px]">sentiment_dissatisfied</span>
        </div>
        <h1 class="font-heading font-bold text-xl text-slate-900 mb-1">Page Not Found</h1>
        <p class="text-xs text-slate-500 mb-6 max-w-xs">The route <code class="font-mono bg-slate-100 px-1 py-0.5 rounded text-blue-600">${path}</code> does not exist.</p>
        <button id="notfound-home" class="px-5 py-2.5 rounded-xl bg-blue-600 text-white font-medium text-xs shadow-xs hover:bg-blue-700 transition-colors">
          Return to Workspace
        </button>
      </div>
      `,
      () => {
        const btn = document.getElementById('notfound-home');
        if (btn) btn.onclick = () => this.navigate('/workspace');
      },
      { activeTab: 'workspace', sectionTitle: 'Page Not Found', subtitle: '404' }
    );
  }
}

export const router = new Router();
