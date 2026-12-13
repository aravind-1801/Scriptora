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
  const effective = resolveEffectiveTheme(appearance);
  return effective === 'dark' ? 'light_mode' : 'dark_mode';
}

function getThemeActionLabel(appearance) {
  const effective = resolveEffectiveTheme(appearance);
  return effective === 'dark' ? 'Switch to Light mode' : 'Switch to Dark mode';
}

function updateHeaderThemeUi(appearance) {
  const norm = normalizeAppearance(appearance);
  const iconEl = document.getElementById('header-theme-icon');
  if (iconEl) {
    const nextIcon = getThemeIcon(norm);
    if (iconEl.textContent !== nextIcon) {
      iconEl.textContent = nextIcon;
    }
    iconEl.classList.remove('anim-theme-spin');
    void iconEl.offsetWidth;
    iconEl.classList.add('anim-theme-spin');
  }
  const btn = document.getElementById('header-theme-btn');
  if (btn) {
    const label = getThemeActionLabel(norm);
    btn.setAttribute('aria-label', label);
    btn.setAttribute('title', label);
    btn.setAttribute('aria-pressed', resolveEffectiveTheme(norm) === 'dark' ? 'true' : 'false');
  }
}

function ensureHeaderThemeDelegatedEvents() {
  if (headerThemeEventsBound || typeof document === 'undefined') return;
  headerThemeEventsBound = true;

  document.addEventListener('click', async (e) => {
    const toggleBtn = e.target.closest('#header-theme-btn');
    if (!toggleBtn) return;

    e.preventDefault();
    e.stopPropagation();

    const currentAppearance = normalizeAppearance(store.state.settings?.appearance || getStoredAppearance());
    const currentEffective = resolveEffectiveTheme(currentAppearance);
    const chosen = currentEffective === 'dark' ? 'Light' : 'Dark';

    const rect = toggleBtn.getBoundingClientRect();
    const origin = {
      x: rect.left + rect.width / 2,
      y: rect.top + rect.height / 2
    };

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
      detail: { appearance: chosen, effectiveTheme }
    }));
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
  const themeLabel = getThemeActionLabel(activeAppearance);
  const isDarkEffective = resolveEffectiveTheme(activeAppearance) === 'dark';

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
          <!-- Direct One-Click Light/Dark Theme Toggle -->
          <button type="button" id="header-theme-btn" class="anim-theme-btn w-9 h-9 rounded-full flex items-center justify-center text-slate-600 hover:text-on-surface hover:bg-slate-100 transition-colors cursor-pointer" aria-label="${themeLabel}" aria-pressed="${isDarkEffective ? 'true' : 'false'}" title="${themeLabel}">
            <span class="material-symbols-outlined text-[20px]" id="header-theme-icon">${themeIcon}</span>
          </button>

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
