import { store } from '../state/store.js';
import { LOGO_URL } from '../utils/brand.js';
import * as api from '../services/api.js';
import * as localRepo from '../services/localRepository.js';
import { isLocalMode } from '../services/dataMode.js';
import {
  applyTheme,
  getStoredAppearance,
  normalizeAppearance,
  resolveEffectiveTheme
} from '../services/theme.js';

let headerThemeEventsBound = false;

function getThemeIcon(appearance) {
  const norm = normalizeAppearance(appearance);
  if (norm === 'Dark') return 'dark_mode';
  if (norm === 'System') return 'contrast';
  return 'light_mode';
}

function updateHeaderThemeUi(appearance) {
  const norm = normalizeAppearance(appearance);
  const iconEl = document.getElementById('header-theme-icon');
  if (iconEl) {
    iconEl.textContent = getThemeIcon(norm);
    iconEl.classList.remove('anim-theme-spin');
    void iconEl.offsetWidth;
    iconEl.classList.add('anim-theme-spin');
  }
  document.querySelectorAll('#header-theme-menu [data-header-theme-opt]').forEach(opt => {
    const isActive = opt.getAttribute('data-header-theme-opt') === norm;
    opt.setAttribute('aria-checked', isActive ? 'true' : 'false');
    opt.classList.toggle('bg-blue-50', isActive);
    opt.classList.toggle('text-blue-600', isActive);
    opt.classList.toggle('font-semibold', isActive);
    const check = opt.querySelector('.theme-opt-check');
    if (check) check.classList.toggle('hidden', !isActive);
  });
}

function ensureHeaderThemeDelegatedEvents() {
  if (headerThemeEventsBound || typeof document === 'undefined') return;
  headerThemeEventsBound = true;

  document.addEventListener('click', async (e) => {
    const toggleBtn = e.target.closest('#header-theme-btn');
    const menu = document.getElementById('header-theme-menu');

    if (toggleBtn && menu) {
      e.preventDefault();
      e.stopPropagation();
      const willOpen = menu.classList.contains('hidden');
      menu.classList.toggle('hidden', !willOpen);
      toggleBtn.setAttribute('aria-expanded', willOpen ? 'true' : 'false');
      if (willOpen) {
        updateHeaderThemeUi(store.state.settings?.appearance || getStoredAppearance());
      }
      return;
    }

    const optBtn = e.target.closest('#header-theme-menu [data-header-theme-opt]');
    if (optBtn) {
      e.preventDefault();
      e.stopPropagation();
      const chosen = normalizeAppearance(optBtn.getAttribute('data-header-theme-opt'));
      const btn = document.getElementById('header-theme-btn');
      const rect = btn ? btn.getBoundingClientRect() : null;
      const origin = rect
        ? { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 }
        : { x: e.clientX, y: e.clientY };

      if (menu) menu.classList.add('hidden');
      if (btn) btn.setAttribute('aria-expanded', 'false');

      const { effectiveTheme } = applyTheme(chosen, { animate: true, origin });
      updateHeaderThemeUi(chosen);

      const currentSettings = store.state.settings || {};
      const nextSettings = {
        ...currentSettings,
        appearance: chosen,
        theme: effectiveTheme
      };
      store.state.settings = nextSettings;

      const profileDesc = document.getElementById('desc-sheet-appearance');
      if (profileDesc) {
        profileDesc.textContent = `${chosen} · Scale: ${nextSettings.fontScale || 'Normal'}`;
      }
      document.querySelectorAll('.btn-theme-choice').forEach(b => {
        const match = b.getAttribute('data-theme') === chosen;
        b.className = `btn-theme-choice p-2.5 rounded-xl border flex flex-col items-center gap-1 text-xs font-semibold transition-all ${match ? 'border-blue-600 bg-blue-50 text-blue-700' : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'}`;
      });

      try {
        if (isLocalMode()) {
          await localRepo.saveSettings({ appearance: chosen, theme: effectiveTheme });
        } else if (store.state.currentUser?.id) {
          await api.updateSettings({ appearance: chosen, theme: effectiveTheme });
        }
      } catch (_) {}

      window.dispatchEvent(new CustomEvent('scriptora-theme-changed', {
        detail: { appearance: chosen, effectiveTheme: resolveEffectiveTheme(chosen) }
      }));
      return;
    }

    if (menu && !menu.classList.contains('hidden') && !e.target.closest('#header-theme-menu')) {
      menu.classList.add('hidden');
      const btn = document.getElementById('header-theme-btn');
      if (btn) btn.setAttribute('aria-expanded', 'false');
    }
  });

  window.addEventListener('scriptora-theme-changed', (e) => {
    const app = e?.detail?.appearance || store.state.settings?.appearance || getStoredAppearance();
    updateHeaderThemeUi(app);
  });
}

export function renderHeader(sectionTitle = 'Workspace', subtitle = 'Your writing space.') {
  ensureHeaderThemeDelegatedEvents();
  const unreadCount = store.state.unreadNotifications;
  const userInitials = store.state.currentUser?.initials || (store.state.currentUser?.displayName || store.state.currentUser?.name || store.state.currentUser?.email || (store.state.dataMode === 'local' ? 'LW' : 'U')).slice(0, 2).toUpperCase();
  const activeAppearance = normalizeAppearance(store.state.settings?.appearance || getStoredAppearance());
  const themeIcon = getThemeIcon(activeAppearance);

  const themeOptions = [
    { id: 'Light', label: 'Light', icon: 'light_mode' },
    { id: 'Dark', label: 'Dark', icon: 'dark_mode' },
    { id: 'System', label: 'System', icon: 'contrast' }
  ];

  return `
    <a href="#main-content" class="sr-only focus:not-sr-only focus:fixed focus:top-2 focus:left-2 focus:z-[100] focus:px-3 focus:py-2 focus:rounded-lg focus:bg-blue-600 focus:text-white focus:text-xs focus:font-semibold focus:shadow-md">Skip to main content</a>
    <header class="fixed top-0 left-0 right-0 w-full z-40 pt-safe bg-surface/90 backdrop-blur-xl shadow-[0_1px_8px_rgba(0,0,0,0.03)] border-b border-surface-container-high/60 select-none" data-global-header="true">
      <div class="h-14 px-4 sm:px-6 lg:px-8 flex items-center justify-between max-w-[1120px] mx-auto">
        <a href="/workspace" class="flex items-center gap-2.5 min-w-0 no-underline text-inherit cursor-pointer active:opacity-80 transition-opacity">
          <img src="${LOGO_URL}" onerror="this.onerror=null; this.src='./assets/scriptora-logo.png';" alt="Scriptora" class="w-8 h-8 object-contain shrink-0" />
          <div class="flex flex-col min-w-0 leading-tight">
            <span class="font-heading font-bold text-base tracking-tight text-on-surface">Scriptora</span>
            <span class="text-[11px] text-slate-500 font-medium truncate">${sectionTitle}</span>
          </div>
        </a>

        <div class="flex items-center gap-1.5 relative">
          <!-- Compact Theme Switcher immediately before Notifications -->
          <div class="relative">
            <button type="button" id="header-theme-btn" class="anim-theme-btn w-9 h-9 rounded-full flex items-center justify-center text-slate-600 hover:text-on-surface hover:bg-slate-100 transition-colors cursor-pointer" aria-label="Theme preference" aria-haspopup="menu" aria-expanded="false" title="Theme: ${activeAppearance}">
              <span class="material-symbols-outlined text-[20px]" id="header-theme-icon">${themeIcon}</span>
            </button>
            <div id="header-theme-menu" role="menu" aria-label="Theme selection" class="hidden absolute right-0 top-11 w-36 bg-white rounded-xl border border-slate-200 shadow-lg py-1 z-50">
              ${themeOptions.map(opt => {
                const isActive = activeAppearance === opt.id;
                return `
                  <button type="button" role="menuitemradio" aria-checked="${isActive ? 'true' : 'false'}" data-header-theme-opt="${opt.id}" class="w-full px-3 py-2 text-left text-xs flex items-center justify-between gap-2 transition-colors cursor-pointer ${isActive ? 'bg-blue-50 text-blue-600 font-semibold' : 'text-slate-700 hover:bg-slate-50'}">
                    <span class="flex items-center gap-2">
                      <span class="material-symbols-outlined text-[16px]">${opt.icon}</span>
                      <span>${opt.label}</span>
                    </span>
                    <span class="material-symbols-outlined text-[15px] theme-opt-check ${isActive ? '' : 'hidden'}">check</span>
                  </button>
                `;
              }).join('')}
            </div>
          </div>

          <!-- Notification Bell connecting to /notifications -->
          <a href="/notifications" class="anim-bell-btn relative w-9 h-9 rounded-full flex items-center justify-center text-slate-600 hover:text-on-surface hover:bg-slate-100 transition-colors" aria-label="Notifications" id="header-notif-btn">
            <span class="material-symbols-outlined text-[20px] ${unreadCount > 0 ? 'anim-bell-ring' : ''}">notifications</span>
            ${unreadCount > 0 ? `<span class="absolute top-1.5 right-1.5 w-2 h-2 rounded-full bg-blue-600 ring-2 ring-white animate-pulse"></span>` : ''}
          </a>

          <!-- Profile Avatar connecting to /profile -->
          <a href="/profile" class="w-8 h-8 rounded-full bg-blue-600 text-white flex items-center justify-center font-semibold text-xs shadow-xs hover:bg-blue-700 active:scale-95 transition-all no-underline overflow-hidden shrink-0" aria-label="User account" id="header-profile-btn">
            ${store.state.currentUser?.avatarUrl ? `
              <img src="${store.state.currentUser.avatarUrl}" class="w-full h-full object-cover" alt="Profile" />
            ` : `
              <span>${userInitials}</span>
            `}
          </a>
        </div>
      </div>
    </header>
  `;
}
