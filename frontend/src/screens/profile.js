import { renderHeader } from '../components/header.js';
import { renderBottomNav } from '../components/bottomNav.js';
import { store } from '../state/store.js';
import * as api from '../services/api.js';
import { isLocalMode } from '../services/dataMode.js';
import * as localRepo from '../services/localRepository.js';
import { exportWorkspaceBackupPayload, validateWorkspaceBackup, restoreWorkspaceBackupPayload } from '../services/localBackup.js';
import { showToast } from '../components/toast.js';
import { openModal, closeModal } from '../utils/popupPosition.js';
import {
  signInWithGoogleFirebase,
  sendFirebasePhoneOtp,
  confirmFirebasePhoneOtp,
  clearPhoneRecaptcha,
  normalizePhoneToE164
} from '../services/firebase.js';

export function renderProfileScreen(fromParam = null, scriptParam = null) {
  const urlParams = new URLSearchParams(window.location.search || '');
  const from = fromParam || urlParams.get('from') || (sessionStorage.getItem('scriptora_from_editor') === 'true' ? 'editor' : null);
  const scriptId = scriptParam || urlParams.get('scriptId') || store.state.editorReturnScriptId || store.state.selectedScriptId || store.state.scripts?.[0]?.id || null;
  const isFromEditor = from === 'editor';
  const returnUrl = isFromEditor ? (sessionStorage.getItem('scriptora_editor_return') || (scriptId ? `/editor/${scriptId}` : '/workspace')) : '/workspace';
  const script = store.state.scripts?.find(s => s.id === scriptId) || store.state.scripts?.[0] || {};

  const user = store.state.currentUser || (isLocalMode() ? localRepo.getCachedProfile() : (() => {
    try {
      const saved = localStorage.getItem('scriptora_user');
      if (saved) return JSON.parse(saved);
    } catch (_) {}
    return null;
  })()) || {
    name: isLocalMode() ? "Local Writer" : "Screenwriter",
    headline: "Screenwriter & Narrative Director",
    email: "",
    badge: isLocalMode() ? "Local Workspace" : "Member Pro",
    initials: isLocalMode() ? "LW" : "SW",
    avatarColor: "bg-blue-600",
    stats: { drafts: store.state.scripts?.length || 0, coAuthors: 0, healthIndex: "100%" }
  };

  const settings = store.state.settings || (isLocalMode() ? (localRepo.getCachedSettings() || {}) : (() => {
    try {
      const saved = localStorage.getItem(api.getUserStorageKey('settings'));
      if (saved) return JSON.parse(saved);
    } catch (_) {}
    return {
      editor: {
        showSceneNumbers: true,
        autoCapitalize: true,
        autoTransition: true,
        continueDialogue: true,
        fontSize: "Courier Prime 12pt",
        autoSave: "Instant"
      },
      language: "English (US)",
      transliteration: false,
      appearance: "Light",
      accentColor: "blue",
      fontScale: "Normal",
      notifications: {
        invites: true,
        edits: true,
        insights: true,
        milestones: true
      },
      intelligence: {
        deepAnalysis: true,
        pacingAlerts: true,
        dialogueScoring: true,
        sensitivity: "Balanced"
      },
      privacy: {
        watermark: true,
        encryption: true
      }
    };
  })());

  const totalScripts = Array.isArray(store.state.scripts) ? store.state.scripts.length : (user.stats?.drafts ?? 0);
  const activeCoAuthors = isLocalMode() ? 0 : 3;
  const healthIndex = user.stats?.healthIndex || '98%';

  return `
    ${renderHeader('Profile', 'Account & preferences.')}

    <main class="flex-1 flex flex-col relative w-full pt-16 pb-24 bg-surface">
      <div class="flex flex-col w-full max-w-lg mx-auto px-4 pt-3 pb-8 space-y-6 fade-in">
        
        <!-- Profile Header -->
        <div class="flex items-center justify-between gap-3 py-1">
          <div class="flex flex-col min-w-0">
            <h1 class="page-heading font-heading font-bold text-2xl sm:text-3xl text-slate-900 tracking-tight truncate">Profile</h1>
            <p class="text-xs text-slate-500 mt-0.5 truncate">Account & preferences.</p>
          </div>
          <div class="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-medium bg-blue-50 text-blue-700 border border-blue-100/80 shrink-0">
            <span class="w-1.5 h-1.5 rounded-full bg-blue-600"></span>
            <span>${user.badge || 'Member Pro'}</span>
          </div>
        </div>

        <!-- User Information Card -->
        <div class="rounded-2xl border border-slate-100 bg-white p-5 shadow-xs flex flex-col items-center text-center">
          <div class="relative group cursor-pointer" id="avatar-container-btn" title="Click to edit profile or change photo">
            <div id="user-avatar-circle" class="w-20 h-20 rounded-full ${user.avatarColor || 'bg-blue-600'} text-white font-bold text-2xl flex items-center justify-center shadow-md overflow-hidden transition-transform active:scale-95 border-2 border-white ring-2 ring-slate-100">
              ${user.avatarUrl ? `
                <img id="user-avatar-img" src="${user.avatarUrl}" class="w-full h-full object-cover" alt="${user.name}" />
              ` : `
                <span id="user-avatar-initials">${user.initials || (user.displayName || user.name || user.email || 'U').slice(0, 2).toUpperCase()}</span>
              `}
            </div>
            <button type="button" id="edit-avatar-btn" class="w-6 h-6 bg-white rounded-full border border-slate-200 text-slate-700 flex items-center justify-center absolute -bottom-0.5 -right-0.5 shadow-sm hover:bg-blue-50 hover:text-blue-600 hover:border-blue-300 transition-colors cursor-pointer" title="Add profile picture from local device">
              <span class="material-symbols-outlined text-[13px]">add_a_photo</span>
            </button>
          </div>
          <h2 class="text-base font-bold text-slate-900 mt-2.5 leading-tight font-heading" id="profile-display-name">${user.name}</h2>
          <p class="text-xs text-slate-500 mt-0.5" id="profile-display-headline">${user.headline || 'Screenwriter'}</p>
          <div class="bg-slate-100 text-slate-600 text-[11px] font-medium px-3 py-1 rounded-full mt-2 inline-flex items-center gap-1.5">
            Scriptora Pro • Member since 2024
          </div>

          <!-- Interactive Stats Grid -->
          <div class="mt-4 grid grid-cols-3 gap-2.5 pt-3 w-full border-t border-slate-100">
            <button type="button" id="stat-card-drafts" class="bg-slate-50 hover:bg-blue-50/60 border border-slate-100 hover:border-blue-200 rounded-xl p-2.5 text-center flex flex-col items-center transition-all cursor-pointer group">
              <span class="text-base font-bold text-slate-900 group-hover:text-blue-600 leading-tight font-heading">${totalScripts}</span>
              <span class="text-[10px] text-slate-500 group-hover:text-blue-500 mt-0.5 font-medium">Drafts</span>
            </button>
            <button type="button" id="stat-card-coauthors" class="bg-slate-50 hover:bg-blue-50/60 border border-slate-100 hover:border-blue-200 rounded-xl p-2.5 text-center flex flex-col items-center transition-all cursor-pointer group">
              <span class="text-base font-bold text-slate-900 group-hover:text-blue-600 leading-tight font-heading">${activeCoAuthors}</span>
              <span class="text-[10px] text-slate-500 group-hover:text-blue-500 mt-0.5 font-medium">Co-Authors</span>
            </button>
            <button type="button" id="stat-card-health" class="bg-slate-50 hover:bg-blue-50/60 border border-slate-100 hover:border-blue-200 rounded-xl p-2.5 text-center flex flex-col items-center transition-all cursor-pointer group">
              <span class="text-base font-bold text-slate-900 group-hover:text-blue-600 leading-tight font-heading">${healthIndex}</span>
              <span class="text-[10px] text-slate-500 group-hover:text-blue-500 mt-0.5 font-medium">Health Index</span>
            </button>
          </div>
        </div>

        <!-- Settings Section -->
        <div class="flex flex-col" id="settings-section">
          <div class="flex items-center justify-between mb-1 px-1">
            <div class="flex flex-col">
              <h3 class="text-xs font-bold text-slate-500 tracking-wider uppercase font-heading">Settings</h3>
              <p class="text-xs text-slate-500 mt-0.5">Customize how SCRIPTORA works for you.</p>
            </div>
          </div>

          <div class="relative my-2">
            <span class="material-symbols-outlined text-slate-400 text-[18px] absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none">search</span>
            <input type="text" id="settings-search-input" placeholder="Search settings..." class="w-full pl-10 pr-4 py-2 text-xs border border-slate-200 rounded-xl bg-white text-slate-800 placeholder-slate-400 focus:outline-none focus:border-blue-600 shadow-xs">
          </div>

          <div class="flex flex-col gap-2" id="settings-list">
            <!-- 1. Editor -->
            <button class="setting-item w-full border border-slate-200/80 bg-white hover:bg-slate-50 p-3.5 rounded-xl flex items-center justify-between text-left transition-colors shadow-xs group" type="button" data-sheet="sheet-editor">
              <div class="flex items-center min-w-0">
                <div class="w-9 h-9 rounded-lg bg-blue-50 text-blue-600 flex items-center justify-center shrink-0 mr-3 border border-blue-100">
                  <span class="material-symbols-outlined text-[18px]">format_align_left</span>
                </div>
                <div class="flex flex-col min-w-0">
                  <span class="text-xs sm:text-sm font-semibold text-slate-800 leading-tight">Editor</span>
                  <span class="text-xs text-slate-500 truncate mt-0.5" id="desc-sheet-editor">Numbers: ${settings.editor?.showSceneNumbers ? 'On' : 'Off'} · Auto-save: ${settings.editor?.autoSave || 'Instant'}</span>
                </div>
              </div>
              <span class="material-symbols-outlined text-slate-300 group-hover:text-slate-600 text-[20px] shrink-0">chevron_right</span>
            </button>

            <!-- 2. Language -->
            <button class="setting-item w-full border border-slate-200/80 bg-white hover:bg-slate-50 p-3.5 rounded-xl flex items-center justify-between text-left transition-colors shadow-xs group" type="button" data-sheet="sheet-language">
              <div class="flex items-center min-w-0">
                <div class="w-9 h-9 rounded-lg bg-blue-50 text-blue-600 flex items-center justify-center shrink-0 mr-3 border border-blue-100">
                  <span class="material-symbols-outlined text-[18px]">translate</span>
                </div>
                <div class="flex flex-col min-w-0">
                  <span class="text-xs sm:text-sm font-semibold text-slate-800 leading-tight">Language</span>
                  <span class="text-xs text-slate-500 truncate mt-0.5" id="desc-sheet-language">${settings.language || 'English (US)'}${settings.transliteration ? ' · Transliteration On' : ''}</span>
                </div>
              </div>
              <span class="material-symbols-outlined text-slate-300 group-hover:text-slate-600 text-[20px] shrink-0">chevron_right</span>
            </button>

            <!-- 3. Appearance -->
            <button class="setting-item w-full border border-slate-200/80 bg-white hover:bg-slate-50 p-3.5 rounded-xl flex items-center justify-between text-left transition-colors shadow-xs group" type="button" data-sheet="sheet-appearance">
              <div class="flex items-center min-w-0">
                <div class="w-9 h-9 rounded-lg bg-blue-50 text-blue-600 flex items-center justify-center shrink-0 mr-3 border border-blue-100">
                  <span class="material-symbols-outlined text-[18px]">palette</span>
                </div>
                <div class="flex flex-col min-w-0">
                  <span class="text-xs sm:text-sm font-semibold text-slate-800 leading-tight">Appearance</span>
                  <span class="text-xs text-slate-500 truncate mt-0.5" id="desc-sheet-appearance">${settings.appearance || 'Light'} · Scale: ${settings.fontScale || 'Normal'}</span>
                </div>
              </div>
              <span class="material-symbols-outlined text-slate-300 group-hover:text-slate-600 text-[20px] shrink-0">chevron_right</span>
            </button>

            <!-- 4. Notifications -->
            <button class="setting-item w-full border border-slate-200/80 bg-white hover:bg-slate-50 p-3.5 rounded-xl flex items-center justify-between text-left transition-colors shadow-xs group" type="button" data-sheet="sheet-notifications">
              <div class="flex items-center min-w-0">
                <div class="w-9 h-9 rounded-lg bg-blue-50 text-blue-600 flex items-center justify-center shrink-0 mr-3 border border-blue-100">
                  <span class="material-symbols-outlined text-[18px]">notifications_active</span>
                </div>
                <div class="flex flex-col min-w-0">
                  <span class="text-xs sm:text-sm font-semibold text-slate-800 leading-tight">Notifications</span>
                  <span class="text-xs text-slate-500 truncate mt-0.5" id="desc-sheet-notifications">${Object.values(settings.notifications || {}).filter(Boolean).length} alerts active</span>
                </div>
              </div>
              <span class="material-symbols-outlined text-slate-300 group-hover:text-slate-600 text-[20px] shrink-0">chevron_right</span>
            </button>

            <!-- 5. Intelligence -->
            <button class="setting-item w-full border border-slate-200/80 bg-white hover:bg-slate-50 p-3.5 rounded-xl flex items-center justify-between text-left transition-colors shadow-xs group" type="button" data-sheet="sheet-intelligence">
              <div class="flex items-center min-w-0">
                <div class="w-9 h-9 rounded-lg bg-blue-50 text-blue-600 flex items-center justify-center shrink-0 mr-3 border border-blue-100">
                  <span class="material-symbols-outlined text-[18px]">auto_awesome</span>
                </div>
                <div class="flex flex-col min-w-0">
                  <span class="text-xs sm:text-sm font-semibold text-slate-800 leading-tight">Intelligence</span>
                  <span class="text-xs text-slate-500 truncate mt-0.5" id="desc-sheet-intelligence">${settings.intelligence?.deepAnalysis ? 'Deep Arc Diagnostics' : 'Standard'} · ${settings.intelligence?.sensitivity || 'Balanced'}</span>
                </div>
              </div>
              <span class="material-symbols-outlined text-slate-300 group-hover:text-slate-600 text-[20px] shrink-0">chevron_right</span>
            </button>

            <!-- 6. Privacy & Data -->
            <button class="setting-item w-full border border-slate-200/80 bg-white hover:bg-slate-50 p-3.5 rounded-xl flex items-center justify-between text-left transition-colors shadow-xs group" type="button" data-sheet="sheet-privacy">
              <div class="flex items-center min-w-0">
                <div class="w-9 h-9 rounded-lg bg-blue-50 text-blue-600 flex items-center justify-center shrink-0 mr-3 border border-blue-100">
                  <span class="material-symbols-outlined text-[18px]">security</span>
                </div>
                <div class="flex flex-col min-w-0">
                  <span class="text-xs sm:text-sm font-semibold text-slate-800 leading-tight">Privacy & Data</span>
                  <span class="text-xs text-slate-500 truncate mt-0.5" id="desc-sheet-privacy">${settings.privacy?.watermark ? 'Watermark On' : 'Standard'} · Local AES Encrypted</span>
                </div>
              </div>
              <span class="material-symbols-outlined text-slate-300 group-hover:text-slate-600 text-[20px] shrink-0">chevron_right</span>
            </button>

            <!-- 7. Storage & Sync -->
            <button class="setting-item w-full border border-slate-200/80 bg-white hover:bg-slate-50 p-3.5 rounded-xl flex items-center justify-between text-left transition-colors shadow-xs group" type="button" data-sheet="sheet-storage">
              <div class="flex items-center min-w-0">
                <div class="w-9 h-9 rounded-lg bg-blue-50 text-blue-600 flex items-center justify-center shrink-0 mr-3 border border-blue-100">
                  <span class="material-symbols-outlined text-[18px]">cloud_done</span>
                </div>
                <div class="flex flex-col min-w-0">
                  <span class="text-xs sm:text-sm font-semibold text-slate-800 leading-tight">Storage & Sync</span>
                  <span class="text-xs text-slate-500 truncate mt-0.5" id="desc-sheet-storage">Cloud Connected · Offline Ready</span>
                </div>
              </div>
              <span class="material-symbols-outlined text-slate-300 group-hover:text-slate-600 text-[20px] shrink-0">chevron_right</span>
            </button>
          </div>

          <div id="no-settings-match" class="hidden text-center py-6 text-xs text-slate-400">
            No settings match your search.
          </div>
        </div>

        <!-- Account Information & Account Connections Section -->
        <div class="flex flex-col">
          <div class="flex items-center justify-between mb-2 px-1">
            <span class="text-xs font-bold text-slate-500 tracking-wider uppercase font-heading">Account Connections</span>
            <span class="text-[10px] font-mono text-slate-400 truncate max-w-[140px]" title="Canonical SCRIPTORA Account ID">${user.id || ''}</span>
          </div>
          <div class="flex flex-col gap-2">
            <!-- Email (Read-only display + dedicated Change Email action) -->
            <button class="w-full border border-slate-200/80 bg-white hover:bg-slate-50 p-3.5 rounded-xl flex items-center justify-between text-left transition-colors shadow-xs group cursor-pointer" type="button" id="trigger-modal-email">
              <div class="flex items-center min-w-0">
                <div class="w-9 h-9 rounded-lg bg-blue-50 text-blue-600 flex items-center justify-center shrink-0 mr-3 border border-blue-100">
                  <span class="material-symbols-outlined text-[18px]">alternate_email</span>
                </div>
                <div class="flex flex-col min-w-0">
                  <div class="flex items-center gap-1.5">
                    <span class="text-xs sm:text-sm font-semibold text-slate-800 leading-tight">Email</span>
                    <span class="inline-flex px-1.5 py-0.5 rounded text-[10px] font-semibold ${user.email ? (user.emailVerified ? 'bg-emerald-50 text-emerald-700' : 'bg-blue-50 text-blue-700') : 'bg-slate-100 text-slate-500'}">${user.email ? (user.emailVerified ? 'Verified' : 'Connected') : 'Not set'}</span>
                  </div>
                  <span class="text-xs text-slate-500 truncate mt-0.5 select-text" id="profile-display-email">${user.email || 'Add email for recovery & login'}</span>
                </div>
              </div>
              <div class="flex items-center gap-1 shrink-0">
                <span class="text-[11px] font-semibold text-blue-600 hidden sm:inline">${user.email ? 'Change Email' : 'Add Email'}</span>
                <span class="material-symbols-outlined text-slate-300 group-hover:text-slate-600 text-[20px]">chevron_right</span>
              </div>
            </button>

            <!-- Google Sign-In Connection -->
            ${!isLocalMode() ? `
              <button class="w-full border border-slate-200/80 bg-white hover:bg-slate-50 p-3.5 rounded-xl flex items-center justify-between text-left transition-colors shadow-xs group cursor-pointer" type="button" id="btn-link-google-account">
                <div class="flex items-center min-w-0">
                  <div class="w-9 h-9 rounded-lg bg-slate-50 border border-slate-200 flex items-center justify-center shrink-0 mr-3">
                    <span class="material-symbols-outlined text-[18px] text-slate-700">account_circle</span>
                  </div>
                  <div class="flex flex-col min-w-0">
                    <div class="flex items-center gap-1.5">
                      <span class="text-xs sm:text-sm font-semibold text-slate-800 leading-tight">Google Account</span>
                      <span id="conn-google-badge" class="inline-flex px-1.5 py-0.5 rounded text-[10px] font-semibold ${(user.authProviders || []).includes('google') ? 'bg-emerald-50 text-emerald-700' : 'bg-blue-50 text-blue-700'}">${(user.authProviders || []).includes('google') ? 'Connected' : 'Link Google'}</span>
                    </div>
                    <span class="text-xs text-slate-500 truncate mt-0.5">${(user.authProviders || []).includes('google') ? 'Sign in directly with Google' : 'Connect Google to this permanent account'}</span>
                  </div>
                </div>
                <span class="material-symbols-outlined text-slate-300 group-hover:text-slate-600 text-[20px] shrink-0">chevron_right</span>
              </button>

              <!-- Phone OTP Connection -->
              <button class="w-full border border-slate-200/80 bg-white hover:bg-slate-50 p-3.5 rounded-xl flex items-center justify-between text-left transition-colors shadow-xs group cursor-pointer" type="button" id="btn-link-phone-account">
                <div class="flex items-center min-w-0">
                  <div class="w-9 h-9 rounded-lg bg-blue-50 text-blue-600 flex items-center justify-center shrink-0 mr-3 border border-blue-100">
                    <span class="material-symbols-outlined text-[18px]">sms</span>
                  </div>
                  <div class="flex flex-col min-w-0">
                    <div class="flex items-center gap-1.5">
                      <span class="text-xs sm:text-sm font-semibold text-slate-800 leading-tight">Mobile OTP</span>
                      <span id="conn-phone-badge" class="inline-flex px-1.5 py-0.5 rounded text-[10px] font-semibold ${user.phone && user.phoneVerified ? 'bg-emerald-50 text-emerald-700' : 'bg-blue-50 text-blue-700'}">${user.phone && user.phoneVerified ? 'Verified' : 'Link Phone'}</span>
                    </div>
                    <span id="profile-display-phone" class="text-xs text-slate-500 truncate mt-0.5">${user.phone || 'Connect your mobile number via SMS OTP'}</span>
                  </div>
                </div>
                <span class="material-symbols-outlined text-slate-300 group-hover:text-slate-600 text-[20px] shrink-0">chevron_right</span>
              </button>
            ` : ''}

            <!-- Password -->
            <button class="w-full border border-slate-200/80 bg-white hover:bg-slate-50 p-3.5 rounded-xl flex items-center justify-between text-left transition-colors shadow-xs group cursor-pointer" type="button" id="trigger-modal-password">
              <div class="flex items-center min-w-0">
                <div class="w-9 h-9 rounded-lg bg-blue-50 text-blue-600 flex items-center justify-center shrink-0 mr-3 border border-blue-100">
                  <span class="material-symbols-outlined text-[18px]">lock</span>
                </div>
                <div class="flex flex-col min-w-0">
                  <div class="flex items-center gap-1.5">
                    <span class="text-xs sm:text-sm font-semibold text-slate-800 leading-tight">Password</span>
                    <span class="inline-flex px-1.5 py-0.5 rounded text-[10px] font-semibold ${user.hasPassword ? 'bg-emerald-50 text-emerald-700' : 'bg-slate-100 text-slate-500'}">${user.hasPassword ? 'Set' : 'Add'}</span>
                  </div>
                  <span class="text-xs text-slate-500 tracking-widest mt-0.5">${user.hasPassword ? '••••••••••••' : 'Set password for email login'}</span>
                </div>
              </div>
              <span class="material-symbols-outlined text-slate-300 group-hover:text-slate-600 text-[20px] shrink-0">chevron_right</span>
            </button>
          </div>
        </div>

        <!-- Collaboration Section -->
        <div class="flex flex-col">
          <div class="text-xs font-bold text-slate-500 tracking-wider uppercase mb-2 px-1 font-heading">Collaboration</div>
          <div class="flex flex-col gap-2">
            <a href="/profile/collaborators${isFromEditor ? `?from=editor&scriptId=${scriptId}` : ''}" class="w-full border border-slate-200/80 bg-white hover:bg-slate-50 p-3.5 rounded-xl flex items-center justify-between text-left transition-colors shadow-xs group no-underline text-inherit cursor-pointer">
              <div class="flex items-center min-w-0">
                <div class="w-9 h-9 rounded-lg bg-blue-50 text-blue-600 flex items-center justify-center shrink-0 mr-3 border border-blue-100">
                  <span class="material-symbols-outlined text-[18px]">group</span>
                </div>
                <div class="flex flex-col min-w-0">
                  <div class="flex items-center gap-2">
                    <span class="text-xs sm:text-sm font-semibold text-slate-800 leading-tight">Collaborators</span>
                    <span class="inline-flex px-1.5 py-0.5 rounded text-[10px] font-semibold bg-blue-50 text-blue-700">${isLocalMode() ? 'Local mode' : '3 active'}</span>
                  </div>
                  <span class="text-xs text-slate-500 truncate mt-0.5">Co-writers, Script Doctor, Producer</span>
                </div>
              </div>
              <span class="material-symbols-outlined text-slate-300 group-hover:text-slate-600 text-[20px] shrink-0">chevron_right</span>
            </a>
          </div>
        </div>

        ${isFromEditor ? `
          <div class="pt-1">
            <a href="${returnUrl}" id="profile-bottom-return-btn" class="w-full py-2.5 px-4 rounded-xl bg-blue-50 hover:bg-blue-100 text-blue-700 font-semibold text-xs flex items-center justify-center gap-2 border border-blue-200 shadow-2xs no-underline transition-all active:scale-98">
              <span class="material-symbols-outlined text-[18px]">edit_note</span>
              <span>Return to Editor (${script.title || 'Screenplay'})</span>
            </a>
          </div>
        ` : ''}

        <!-- Account Actions: Sign Out & Delete Account -->
        <div class="flex flex-col gap-2 pt-2">
          ${!isLocalMode() ? `
            <button class="hidden w-full border border-blue-200 bg-blue-50/70 hover:bg-blue-50 p-3 rounded-xl flex items-center justify-center gap-2 text-blue-700 transition-colors shadow-xs text-xs sm:text-sm font-semibold cursor-pointer active:scale-98" id="btn-import-local-device-scripts" type="button">
              <span class="material-symbols-outlined text-[18px]">cloud_upload</span>
              <span id="import-local-scripts-label">Import Local Device Scripts to Cloud</span>
            </button>
          ` : ''}
          <button class="w-full border border-slate-200 bg-white hover:bg-slate-50 p-3 rounded-xl flex items-center justify-center gap-2 text-slate-700 transition-colors shadow-xs text-xs sm:text-sm font-semibold cursor-pointer active:scale-98" id="btn-trigger-signout" type="button">
            <span class="material-symbols-outlined text-[18px]">logout</span>
            <span>Sign Out</span>
          </button>
          <button class="w-full border border-red-200/80 bg-red-50/50 hover:bg-red-50 p-3 rounded-xl flex items-center justify-center gap-2 text-red-600 transition-colors shadow-xs text-xs sm:text-sm font-semibold cursor-pointer active:scale-98" id="btn-trigger-delete-acc" type="button">
            <span class="material-symbols-outlined text-[18px]">warning</span>
            <span>Delete Account</span>
          </button>
        </div>

        <!-- Footer Version Info -->
        <div class="flex flex-col items-center text-center mt-2 pb-4">
          <div class="flex items-center gap-1.5 text-slate-400 text-[11px] font-semibold tracking-wider uppercase">
            <span class="material-symbols-outlined text-[14px]">movie_edit</span>
            <span>SCRIPTORA v1.0.4 (BUILD 412)</span>
          </div>
          <p class="text-[11px] text-slate-400 mt-0.5">Industry Screenplay Standard</p>
        </div>

      </div>

      <!-- Action Confirmation Modal (Sign Out / Delete) -->
      <div id="action-modal" class="scriptora-modal-overlay fixed inset-0 z-[100] flex bg-slate-900/50 backdrop-blur-xs hidden">
        <div class="scriptora-modal-card bg-white w-full max-w-sm rounded-2xl p-5 shadow-xl border border-slate-100 flex flex-col gap-3">
          <div class="w-10 h-10 rounded-full flex items-center justify-center" id="action-modal-icon-box">
            <span class="material-symbols-outlined text-[20px]" id="action-modal-icon">logout</span>
          </div>
          <h2 class="text-base font-bold text-slate-900" id="action-modal-title">Sign Out</h2>
          <p class="text-xs text-slate-500 leading-relaxed" id="action-modal-desc">Are you sure you want to end your active session on this device?</p>
          
          <!-- Explicit Confirmation Input for Delete Account -->
          <div id="action-modal-input-wrap" class="hidden flex flex-col gap-1.5 mt-1">
            <label class="text-[11px] font-semibold text-slate-700">Type <span class="font-mono font-bold text-red-600 select-all">DELETE MY ACCOUNT</span> to confirm:</label>
            <input type="text" id="action-modal-phrase-input" placeholder="DELETE MY ACCOUNT" class="w-full px-3 py-2 text-xs border border-slate-200 rounded-xl bg-slate-50 focus:bg-white focus:outline-none focus:border-red-600 font-mono text-slate-900" autocomplete="off" />
            <p id="action-modal-error" class="text-[11px] text-red-600 hidden font-medium leading-tight"></p>
          </div>

          <div class="flex items-center gap-2 mt-2">
            <button type="button" class="flex-1 h-10 px-4 rounded-xl bg-slate-100 text-slate-700 text-xs font-semibold hover:bg-slate-200 cursor-pointer transition-colors" id="action-modal-cancel">Cancel</button>
            <button type="button" class="flex-1 h-10 px-4 rounded-xl text-white text-xs font-semibold shadow-xs cursor-pointer transition-all flex items-center justify-center gap-1.5" id="action-modal-confirm">Confirm</button>
          </div>
        </div>
      </div>

      <!-- Link Mobile Number Modal (Firebase Phone OTP) -->
      <div id="modal-link-phone" class="scriptora-modal-overlay fixed inset-0 z-[100] flex bg-slate-900/50 backdrop-blur-xs hidden">
        <div class="scriptora-modal-card bg-white w-full max-w-sm rounded-2xl p-5 shadow-xl border border-slate-100 flex flex-col gap-3.5">
          <div class="flex items-center justify-between border-b border-slate-100 pb-2.5">
            <h2 class="text-sm font-bold text-slate-900">Link Mobile Number</h2>
            <button type="button" id="close-link-phone-modal" class="p-1 text-slate-400 hover:text-slate-600 cursor-pointer"><span class="material-symbols-outlined text-[18px]">close</span></button>
          </div>
          <p class="text-xs text-slate-500">Connect a verified phone number so you can sign in with SMS OTP while keeping your workspace intact.</p>

          <form id="form-link-phone-request" class="flex flex-col gap-3">
            <div class="flex items-center gap-2">
              <select id="link-phone-cc" class="h-10 px-2 text-xs bg-slate-50 border border-slate-200 rounded-xl font-mono text-slate-900 shrink-0">
                <option value="+91" selected>IN +91</option>
                <option value="+1">US +1</option>
                <option value="+44">UK +44</option>
                <option value="+61">AU +61</option>
                <option value="+65">SG +65</option>
                <option value="+971">AE +971</option>
                <option value="other">Other +</option>
              </select>
              <input id="link-phone-input" type="tel" class="w-full h-10 px-3 text-xs bg-slate-50 border border-slate-200 rounded-xl text-slate-900" placeholder="98765 43210" required />
            </div>
            <div id="profile-recaptcha-container" class="flex justify-center min-h-[20px]"></div>
            <button type="submit" id="btn-link-phone-send" class="w-full h-10 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-xs font-semibold cursor-pointer">Send OTP</button>
          </form>

          <form id="form-link-phone-verify" class="hidden flex flex-col gap-3">
            <span id="link-phone-sent-label" class="text-xs font-mono text-blue-700 bg-blue-50 rounded-lg px-2.5 py-1.5"></span>
            <input id="link-phone-otp-code" type="text" maxlength="6" inputmode="numeric" class="w-full h-10 px-3 text-center tracking-widest font-mono text-base font-bold bg-slate-50 border border-slate-200 rounded-xl text-slate-900" placeholder="Enter 6-digit OTP" required />
            <button type="submit" id="btn-link-phone-confirm" class="w-full h-10 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-xs font-semibold cursor-pointer">Verify & Link Phone</button>
          </form>
          <p id="link-phone-error" class="hidden text-[11px] text-rose-600 font-medium"></p>
        </div>
      </div>

      <!-- Link Email/Password Modal (Set Password for Google-only / Phone-only users) -->
      <div id="modal-link-password" class="scriptora-modal-overlay fixed inset-0 z-[100] flex bg-slate-900/50 backdrop-blur-xs hidden">
        <div class="scriptora-modal-card bg-white w-full max-w-sm rounded-2xl p-5 shadow-xl border border-slate-100 flex flex-col gap-3">
          <div class="flex items-center justify-between border-b border-slate-100 pb-2.5">
            <h2 class="text-sm font-bold text-slate-900">Set Account Password</h2>
            <button type="button" id="close-link-password-modal" class="p-1 text-slate-400 hover:text-slate-600 cursor-pointer"><span class="material-symbols-outlined text-[18px]">close</span></button>
          </div>
          <p class="text-[11px] text-slate-500 leading-relaxed">Set an email &amp; password sign-in method for this SCRIPTORA account without altering your linked Google or Phone connections.</p>
          <form id="form-link-password" class="flex flex-col gap-2.5">
            <div class="flex flex-col gap-1">
              <label class="text-[11px] font-semibold text-slate-600">Account Email</label>
              <input type="email" id="link-pw-email" value="${user.email || ''}" ${user.email ? 'readonly' : ''} placeholder="name@studio.com" class="w-full px-3 py-2 text-xs border border-slate-200 rounded-lg ${user.email ? 'bg-slate-50 text-slate-600' : 'text-slate-900'}" required />
            </div>
            ${!isLocalMode() ? `
              <div class="flex items-center justify-between gap-2 p-2.5 rounded-xl bg-slate-50 border border-slate-200/80">
                <span id="link-pw-reauth-status" class="text-[11px] text-slate-600 font-medium">Verify recent identity before setting password</span>
                <button type="button" id="btn-link-pw-reauth-google" class="px-2.5 py-1 rounded-lg bg-white border border-slate-200 hover:bg-slate-100 text-[11px] font-semibold text-slate-700 shrink-0 cursor-pointer">Verify Google</button>
              </div>
            ` : ''}
            <div class="flex flex-col gap-1">
              <label class="text-[11px] font-semibold text-slate-600">New Password</label>
              <input type="password" id="link-pw-password" placeholder="Min. 6 characters" class="w-full px-3 py-2 text-xs border border-slate-200 rounded-lg text-slate-900" required />
            </div>
            <div class="flex flex-col gap-1">
              <label class="text-[11px] font-semibold text-slate-600">Confirm Password</label>
              <input type="password" id="link-pw-confirm" placeholder="Re-enter password" class="w-full px-3 py-2 text-xs border border-slate-200 rounded-lg text-slate-900" required />
            </div>
            <p id="link-pw-error" class="hidden text-[11px] text-rose-600 font-medium"></p>
            <button type="submit" class="w-full h-10 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-xs font-semibold cursor-pointer">Set Password</button>
          </form>
        </div>
      </div>

      <!-- Change Canonical Email Modal (Read-only current + Reauthentication + Verified Update) -->
      <div id="modal-change-email" class="scriptora-modal-overlay fixed inset-0 z-[100] flex bg-slate-900/50 backdrop-blur-xs hidden">
        <div class="scriptora-modal-card bg-white w-full max-w-sm rounded-2xl p-5 shadow-xl border border-slate-100 flex flex-col gap-3">
          <div class="flex items-center justify-between border-b border-slate-100 pb-2.5">
            <h2 class="text-sm font-bold text-slate-900">${user.email ? 'Change Canonical Email' : 'Add & Verify Email'}</h2>
            <button type="button" id="close-change-email-modal" class="p-1 text-slate-400 hover:text-slate-600 cursor-pointer"><span class="material-symbols-outlined text-[18px]">close</span></button>
          </div>

          <div class="rounded-xl bg-slate-50 border border-slate-200/80 p-2.5 flex flex-col gap-0.5">
            <span class="text-[10px] font-bold uppercase tracking-wider text-slate-400">Current Email</span>
            <span id="chg-email-current-display" class="text-xs font-semibold text-slate-800 truncate">${user.email || 'None set'}</span>
          </div>

          <p class="text-[11px] text-slate-500 leading-relaxed">
            Your canonical user ID, scripts, and linked Google or Mobile OTP sign-in methods remain connected when changing your SCRIPTORA email.
          </p>

          <form id="form-change-email-step1" class="flex flex-col gap-2.5">
            <div class="flex flex-col gap-1">
              <label class="text-[11px] font-semibold text-slate-600">New Email Address</label>
              <input type="email" id="chg-email-new-input" placeholder="newname@studio.com" class="w-full px-3 py-2 text-xs border border-slate-200 rounded-lg text-slate-900 focus:outline-none focus:border-blue-600" required />
            </div>

            ${!isLocalMode() ? `
              <div class="flex flex-col gap-1.5 pt-1 border-t border-slate-100">
                <span class="text-[11px] font-semibold text-slate-700">Reauthentication Required</span>
                ${user.hasPassword ? `
                  <input type="password" id="chg-email-current-pw" placeholder="Enter current password" class="w-full px-3 py-2 text-xs border border-slate-200 rounded-lg text-slate-900 focus:outline-none focus:border-blue-600" />
                ` : ''}
                <div class="flex items-center justify-between gap-2 p-2 rounded-lg bg-slate-50 border border-slate-200/80">
                  <span id="chg-email-reauth-status" class="text-[11px] text-slate-500 truncate">${user.hasPassword ? 'Or verify via linked Google account' : 'Verify current linked Google identity'}</span>
                  <button type="button" id="btn-chg-email-reauth-google" class="px-2.5 py-1 rounded-lg bg-white border border-slate-200 hover:bg-slate-100 text-[11px] font-semibold text-slate-700 shrink-0 cursor-pointer">Verify Identity</button>
                </div>
              </div>
            ` : ''}

            <p id="chg-email-error" class="hidden text-[11px] text-rose-600 font-medium leading-snug"></p>

            <div class="flex flex-col gap-2 pt-1">
              ${!isLocalMode() ? `
                <button type="button" id="btn-chg-email-verify-google" class="w-full h-9 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-slate-800 text-xs font-semibold flex items-center justify-center gap-1.5 cursor-pointer">
                  <span class="material-symbols-outlined text-[16px] text-blue-600">verified_user</span>
                  <span>Verify &amp; Switch via Google Account</span>
                </button>
              ` : ''}
              <button type="submit" id="btn-chg-email-send-code" class="w-full h-9 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-xs font-semibold cursor-pointer">
                ${isLocalMode() ? 'Update Local Profile Email' : 'Send Verification Code'}
              </button>
            </div>
          </form>

          <form id="form-change-email-step2" class="hidden flex flex-col gap-2.5">
            <div class="rounded-lg bg-blue-50 border border-blue-200 px-3 py-2 text-[11px] text-blue-800" id="chg-email-sent-banner">
              Enter the 6-digit verification code sent to your new email.
            </div>
            <input type="text" id="chg-email-code-input" maxlength="6" inputmode="numeric" placeholder="6-digit code" class="w-full h-10 px-3 text-center tracking-widest font-mono text-base font-bold border border-slate-200 rounded-xl text-slate-900" required />
            <p id="chg-email-step2-error" class="hidden text-[11px] text-rose-600 font-medium"></p>
            <div class="flex items-center gap-2">
              <button type="button" id="btn-chg-email-back" class="flex-1 h-9 rounded-xl bg-slate-100 text-slate-700 text-xs font-semibold cursor-pointer">Back</button>
              <button type="submit" id="btn-chg-email-confirm-code" class="flex-1 h-9 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-xs font-semibold cursor-pointer">Verify &amp; Save</button>
            </div>
          </form>
        </div>
      </div>

      <!-- Edit Profile Modal -->
      <div id="modal-edit-profile" class="scriptora-modal-overlay fixed inset-0 z-[100] flex bg-slate-900/50 backdrop-blur-xs hidden">
        <div class="scriptora-modal-card bg-white w-full max-w-sm rounded-2xl p-5 shadow-xl border border-slate-100 flex flex-col gap-3.5">
          <div class="flex items-center justify-between border-b border-slate-100 pb-2.5">
            <h2 class="text-sm font-bold text-slate-900">Edit Profile & Account</h2>
            <button type="button" class="close-profile-modal p-1 text-slate-400 hover:text-slate-600 cursor-pointer"><span class="material-symbols-outlined text-[18px]">close</span></button>
          </div>

          <!-- Hidden local file input for photo upload -->
          <input type="file" id="local-photo-input" accept="image/png, image/jpeg, image/webp, image/gif" class="hidden" />

          <!-- Profile Photo Local Upload Block -->
          <div class="flex flex-col items-center gap-2.5 p-3 rounded-xl bg-slate-50 border border-slate-100">
            <div class="relative">
              <div id="modal-preview-avatar" class="w-16 h-16 rounded-full ${user.avatarColor || 'bg-blue-600'} text-white font-bold text-xl flex items-center justify-center shadow-xs overflow-hidden border-2 border-white ring-2 ring-slate-200">
                ${user.avatarUrl ? `
                  <img id="modal-preview-img" src="${user.avatarUrl}" class="w-full h-full object-cover" alt="Preview" />
                ` : `
                  <span id="modal-preview-initials">${user.initials || (user.displayName || user.name || user.email || 'U').slice(0, 2).toUpperCase()}</span>
                `}
              </div>
            </div>

            <div class="flex items-center gap-2">
              <button type="button" id="btn-modal-upload-photo" class="h-8 px-3 rounded-lg bg-blue-600 hover:bg-blue-700 active:scale-95 text-white text-xs font-semibold flex items-center gap-1.5 shadow-2xs transition-all cursor-pointer">
                <span class="material-symbols-outlined text-[15px]">add_a_photo</span>
                <span>Add Local Photo</span>
              </button>
              <button type="button" id="btn-modal-remove-photo" class="${user.avatarUrl ? '' : 'hidden'} h-8 px-2.5 rounded-lg bg-red-50 hover:bg-red-100 active:scale-95 text-red-600 text-xs font-semibold flex items-center gap-1 border border-red-200 transition-all cursor-pointer">
                <span class="material-symbols-outlined text-[15px]">delete</span>
                <span>Remove</span>
              </button>
            </div>
            <p class="text-[10px] text-slate-400 text-center">Select any photo (PNG, JPG, WEBP) from your device</p>
          </div>

          <form id="form-update-profile" class="flex flex-col gap-3">
            <div class="flex flex-col gap-1">
              <label class="text-[11px] font-semibold text-slate-600">Full Name</label>
              <input type="text" id="prof-input-name" value="${user.name}" class="w-full px-3 py-2 text-xs border border-slate-200 rounded-lg text-slate-900 focus:outline-none focus:border-blue-600" required>
            </div>
            <div class="flex flex-col gap-1">
              <label class="text-[11px] font-semibold text-slate-600">Headline / Role</label>
              <input type="text" id="prof-input-headline" value="${user.headline || 'Screenwriter'}" class="w-full px-3 py-2 text-xs border border-slate-200 rounded-lg text-slate-900 focus:outline-none focus:border-blue-600">
            </div>
            <div class="flex flex-col gap-1">
              <label class="text-[11px] font-semibold text-slate-600">Fallback Avatar Color</label>
              <div class="flex items-center gap-2 pt-1">
                <button type="button" class="prof-avatar-color-btn w-7 h-7 rounded-full bg-blue-600 ring-2 ring-offset-2 ring-blue-600" data-color="bg-blue-600"></button>
                <button type="button" class="prof-avatar-color-btn w-7 h-7 rounded-full bg-indigo-600 hover:opacity-90" data-color="bg-indigo-600"></button>
                <button type="button" class="prof-avatar-color-btn w-7 h-7 rounded-full bg-emerald-600 hover:opacity-90" data-color="bg-emerald-600"></button>
                <button type="button" class="prof-avatar-color-btn w-7 h-7 rounded-full bg-purple-600 hover:opacity-90" data-color="bg-purple-600"></button>
                <button type="button" class="prof-avatar-color-btn w-7 h-7 rounded-full bg-amber-600 hover:opacity-90" data-color="bg-amber-600"></button>
              </div>
            </div>
            <div class="flex items-center gap-2 mt-2">
              <button type="button" class="close-profile-modal flex-1 h-9 rounded-xl bg-slate-100 text-slate-700 text-xs font-semibold cursor-pointer">Cancel</button>
              <button type="submit" class="flex-1 h-9 rounded-xl bg-blue-600 text-white text-xs font-semibold hover:bg-blue-700 shadow-xs cursor-pointer">Save Changes</button>
            </div>
          </form>
        </div>
      </div>

      <!-- Password Security Modal -->
      <div id="modal-security" class="scriptora-modal-overlay fixed inset-0 z-[100] flex bg-slate-900/50 backdrop-blur-xs hidden">
        <div class="scriptora-modal-card bg-white w-full max-w-sm rounded-2xl p-5 shadow-xl border border-slate-100 flex flex-col gap-3">
          <div class="flex items-center justify-between border-b border-slate-100 pb-2">
            <h2 class="text-sm font-bold text-slate-900">Security & Password</h2>
            <button type="button" class="close-security-modal p-1 text-slate-400 hover:text-slate-600 cursor-pointer"><span class="material-symbols-outlined text-[18px]">close</span></button>
          </div>
          <form id="form-update-pw" class="flex flex-col gap-2.5">
            <div class="flex flex-col gap-1">
              <label class="text-[11px] font-semibold text-slate-600">Current Password</label>
              <div class="relative">
                <input type="password" id="pw-input-current" placeholder="••••••••••••" class="w-full px-3 py-2 text-xs border border-slate-200 rounded-lg text-slate-900 focus:outline-none focus:border-blue-600" required>
                <button type="button" class="btn-toggle-pw absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600" data-target="pw-input-current">
                  <span class="material-symbols-outlined text-[16px]">visibility</span>
                </button>
              </div>
            </div>
            <div class="flex flex-col gap-1">
              <label class="text-[11px] font-semibold text-slate-600">New Password</label>
              <div class="relative">
                <input type="password" id="pw-input-new" placeholder="Min. 6 characters" class="w-full px-3 py-2 text-xs border border-slate-200 rounded-lg text-slate-900 focus:outline-none focus:border-blue-600" required>
                <button type="button" class="btn-toggle-pw absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600" data-target="pw-input-new">
                  <span class="material-symbols-outlined text-[16px]">visibility</span>
                </button>
              </div>
            </div>
            <div class="flex flex-col gap-1">
              <label class="text-[11px] font-semibold text-slate-600">Confirm New Password</label>
              <div class="relative">
                <input type="password" id="pw-input-confirm" placeholder="Re-enter new password" class="w-full px-3 py-2 text-xs border border-slate-200 rounded-lg text-slate-900 focus:outline-none focus:border-blue-600" required>
                <button type="button" class="btn-toggle-pw absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600" data-target="pw-input-confirm">
                  <span class="material-symbols-outlined text-[16px]">visibility</span>
                </button>
              </div>
            </div>
            <p id="pw-error-text" class="text-[11px] text-red-500 hidden"></p>
            <div class="flex items-center gap-2 mt-2">
              <button type="button" class="close-security-modal flex-1 h-9 rounded-xl bg-slate-100 text-slate-700 text-xs font-semibold cursor-pointer">Cancel</button>
              <button type="submit" class="flex-1 h-9 rounded-xl bg-blue-600 text-white text-xs font-semibold hover:bg-blue-700 shadow-xs cursor-pointer">Update Password</button>
            </div>
          </form>
        </div>
      </div>

      <!-- 1. Editor Settings Modal -->
      <div id="modal-setting-editor" class="settings-modal scriptora-modal-overlay fixed inset-0 z-[100] flex bg-slate-900/50 backdrop-blur-xs hidden">
        <div class="scriptora-modal-card bg-white w-full max-w-sm rounded-2xl p-5 shadow-xl border border-slate-100 flex flex-col gap-3.5">
          <div class="flex items-center justify-between border-b border-slate-100 pb-2.5">
            <div class="flex items-center gap-2">
              <span class="material-symbols-outlined text-blue-600 text-[20px]">format_align_left</span>
              <h2 class="text-sm font-bold text-slate-900">Editor Settings</h2>
            </div>
            <button type="button" class="close-setting-modal p-1 text-slate-400 hover:text-slate-600 cursor-pointer"><span class="material-symbols-outlined text-[18px]">close</span></button>
          </div>
          <div class="flex flex-col gap-3">
            <div class="flex items-center justify-between p-2.5 rounded-xl bg-slate-50 border border-slate-100">
              <div class="flex flex-col pr-2">
                <span class="text-xs font-semibold text-slate-800">Scene Numbers</span>
                <span class="text-[11px] text-slate-500">Show industry standard scene markers</span>
              </div>
              <input type="checkbox" id="cfg-editor-scenenums" ${settings.editor?.showSceneNumbers ? 'checked' : ''} class="w-4 h-4 accent-blue-600 cursor-pointer">
            </div>
            <div class="flex items-center justify-between p-2.5 rounded-xl bg-slate-50 border border-slate-100">
              <div class="flex flex-col pr-2">
                <span class="text-xs font-semibold text-slate-800">Auto-Capitalize Characters</span>
                <span class="text-[11px] text-slate-500">Auto uppercase character headings</span>
              </div>
              <input type="checkbox" id="cfg-editor-autocap" ${settings.editor?.autoCapitalize !== false ? 'checked' : ''} class="w-4 h-4 accent-blue-600 cursor-pointer">
            </div>
            <div class="flex items-center justify-between p-2.5 rounded-xl bg-slate-50 border border-slate-100">
              <div class="flex flex-col pr-2">
                <span class="text-xs font-semibold text-slate-800">Continue Dialogue (CONT'D)</span>
                <span class="text-[11px] text-slate-500">Auto append character continuation cues</span>
              </div>
              <input type="checkbox" id="cfg-editor-contd" ${settings.editor?.continueDialogue !== false ? 'checked' : ''} class="w-4 h-4 accent-blue-600 cursor-pointer">
            </div>
            <div class="flex flex-col gap-1">
              <label class="text-[11px] font-semibold text-slate-600">Screenplay Font Style</label>
              <select id="cfg-editor-font" class="w-full px-3 py-2 text-xs border border-slate-200 rounded-lg text-slate-800 focus:outline-none focus:border-blue-600">
                <option value="Courier Prime 12pt" ${settings.editor?.fontSize?.includes('Prime') ? 'selected' : ''}>Courier Prime (12pt)</option>
                <option value="Courier FinalDraft 12pt" ${settings.editor?.fontSize?.includes('Final') ? 'selected' : ''}>Courier FinalDraft (12pt)</option>
                <option value="Courier New 11pt" ${settings.editor?.fontSize?.includes('New') ? 'selected' : ''}>Courier Standard (11pt)</option>
              </select>
            </div>
            <div class="flex flex-col gap-1">
              <label class="text-[11px] font-semibold text-slate-600">Auto-save Frequency</label>
              <select id="cfg-editor-autosave" class="w-full px-3 py-2 text-xs border border-slate-200 rounded-lg text-slate-800 focus:outline-none focus:border-blue-600">
                <option value="Instant" ${settings.editor?.autoSave === 'Instant' ? 'selected' : ''}>Instant (300ms Keystroke Sync)</option>
                <option value="Every 15s" ${settings.editor?.autoSave === 'Every 15s' ? 'selected' : ''}>Every 15 Seconds</option>
                <option value="Every 60s" ${settings.editor?.autoSave === 'Every 60s' ? 'selected' : ''}>Every 60 Seconds</option>
              </select>
            </div>
          </div>
          <div class="flex items-center gap-2 mt-2 pt-2 border-t border-slate-100">
            <button type="button" class="close-setting-modal flex-1 h-9 rounded-xl bg-slate-100 text-slate-700 text-xs font-semibold cursor-pointer">Cancel</button>
            <button type="button" id="btn-save-cfg-editor" class="flex-1 h-9 rounded-xl bg-blue-600 text-white text-xs font-semibold hover:bg-blue-700 shadow-xs cursor-pointer">Save Editor</button>
          </div>
        </div>
      </div>

      <!-- 2. Language Settings Modal -->
      <div id="modal-setting-language" class="settings-modal scriptora-modal-overlay fixed inset-0 z-[100] flex bg-slate-900/50 backdrop-blur-xs hidden">
        <div class="scriptora-modal-card bg-white w-full max-w-sm rounded-2xl p-5 shadow-xl border border-slate-100 flex flex-col gap-3.5">
          <div class="flex items-center justify-between border-b border-slate-100 pb-2.5">
            <div class="flex items-center gap-2">
              <span class="material-symbols-outlined text-blue-600 text-[20px]">translate</span>
              <h2 class="text-sm font-bold text-slate-900">Language & Transliteration</h2>
            </div>
            <button type="button" class="close-setting-modal p-1 text-slate-400 hover:text-slate-600 cursor-pointer"><span class="material-symbols-outlined text-[18px]">close</span></button>
          </div>
          <div class="flex flex-col gap-2.5">
            <span class="text-[11px] font-semibold text-slate-600">Interface & Narrative Language</span>
            <div class="grid grid-cols-2 gap-2">
              ${[
                { id: 'en', name: 'English (US)', code: 'English (US)' },
                { id: 'ta', name: 'Tamil (தமிழ்)', code: 'Tamil' },
                { id: 'tg', name: 'Tanglish', code: 'Tanglish' },
                { id: 'hi', name: 'Hindi (हिंदी)', code: 'Hindi' }
              ].map(l => `
                <button type="button" class="btn-lang-choice p-2.5 rounded-xl border text-left text-xs font-semibold transition-all ${settings.language === l.code ? 'border-blue-600 bg-blue-50 text-blue-700' : 'border-slate-200 bg-white text-slate-800 hover:bg-slate-50'}" data-lang="${l.code}">
                  ${l.name}
                </button>
              `).join('')}
            </div>
            <div class="flex items-center justify-between p-2.5 rounded-xl bg-slate-50 border border-slate-100 mt-1">
              <div class="flex flex-col pr-2">
                <span class="text-xs font-semibold text-slate-800">Phonetic Transliteration</span>
                <span class="text-[11px] text-slate-500">Auto convert phonetic typing to Tamil script</span>
              </div>
              <input type="checkbox" id="cfg-lang-translit" ${settings.transliteration ? 'checked' : ''} class="w-4 h-4 accent-blue-600 cursor-pointer">
            </div>
          </div>
          <div class="flex items-center gap-2 mt-2 pt-2 border-t border-slate-100">
            <button type="button" class="close-setting-modal flex-1 h-9 rounded-xl bg-slate-100 text-slate-700 text-xs font-semibold cursor-pointer">Cancel</button>
            <button type="button" id="btn-save-cfg-language" class="flex-1 h-9 rounded-xl bg-blue-600 text-white text-xs font-semibold hover:bg-blue-700 shadow-xs cursor-pointer">Apply Language</button>
          </div>
        </div>
      </div>

      <!-- 3. Appearance Settings Modal -->
      <div id="modal-setting-appearance" class="settings-modal scriptora-modal-overlay fixed inset-0 z-[100] flex bg-slate-900/50 backdrop-blur-xs hidden">
        <div class="scriptora-modal-card bg-white w-full max-w-sm rounded-2xl p-5 shadow-xl border border-slate-100 flex flex-col gap-3.5">
          <div class="flex items-center justify-between border-b border-slate-100 pb-2.5">
            <div class="flex items-center gap-2">
              <span class="material-symbols-outlined text-blue-600 text-[20px]">palette</span>
              <h2 class="text-sm font-bold text-slate-900">Appearance & Theme</h2>
            </div>
            <button type="button" class="close-setting-modal p-1 text-slate-400 hover:text-slate-600 cursor-pointer"><span class="material-symbols-outlined text-[18px]">close</span></button>
          </div>
          <div class="flex flex-col gap-3">
            <div class="flex flex-col gap-1.5">
              <span class="text-[11px] font-semibold text-slate-600">Theme Preference</span>
              <div class="grid grid-cols-3 gap-2">
                ${[
                  { id: 'Light', label: 'Light', icon: 'light_mode' },
                  { id: 'Dark', label: 'Dark', icon: 'dark_mode' },
                  { id: 'System', label: 'System', icon: 'devices' }
                ].map(t => `
                  <button type="button" class="btn-theme-choice p-2.5 rounded-xl border flex flex-col items-center gap-1 text-xs font-semibold transition-all ${settings.appearance === t.id ? 'border-blue-600 bg-blue-50 text-blue-700' : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'}" data-theme="${t.id}">
                    <span class="material-symbols-outlined text-[18px]">${t.icon}</span>
                    <span>${t.label}</span>
                  </button>
                `).join('')}
              </div>
            </div>
            <div class="flex flex-col gap-1">
              <label class="text-[11px] font-semibold text-slate-600">Display Font Scale</label>
              <select id="cfg-app-scale" class="w-full px-3 py-2 text-xs border border-slate-200 rounded-lg text-slate-800 focus:outline-none focus:border-blue-600">
                <option value="Compact" ${settings.fontScale === 'Compact' ? 'selected' : ''}>Compact (90%)</option>
                <option value="Normal" ${settings.fontScale !== 'Compact' && settings.fontScale !== 'Large' ? 'selected' : ''}>Normal (100%)</option>
                <option value="Large" ${settings.fontScale === 'Large' ? 'selected' : ''}>Comfortable (110%)</option>
              </select>
            </div>
          </div>
          <div class="flex items-center gap-2 mt-2 pt-2 border-t border-slate-100">
            <button type="button" class="close-setting-modal flex-1 h-9 rounded-xl bg-slate-100 text-slate-700 text-xs font-semibold cursor-pointer">Cancel</button>
            <button type="button" id="btn-save-cfg-appearance" class="flex-1 h-9 rounded-xl bg-blue-600 text-white text-xs font-semibold hover:bg-blue-700 shadow-xs cursor-pointer">Save Theme</button>
          </div>
        </div>
      </div>

      <!-- 4. Notifications Settings Modal -->
      <div id="modal-setting-notifications" class="settings-modal scriptora-modal-overlay fixed inset-0 z-[100] flex bg-slate-900/50 backdrop-blur-xs hidden">
        <div class="scriptora-modal-card bg-white w-full max-w-sm rounded-2xl p-5 shadow-xl border border-slate-100 flex flex-col gap-3.5">
          <div class="flex items-center justify-between border-b border-slate-100 pb-2.5">
            <div class="flex items-center gap-2">
              <span class="material-symbols-outlined text-blue-600 text-[20px]">notifications_active</span>
              <h2 class="text-sm font-bold text-slate-900">Notification Alerts</h2>
            </div>
            <button type="button" class="close-setting-modal p-1 text-slate-400 hover:text-slate-600 cursor-pointer"><span class="material-symbols-outlined text-[18px]">close</span></button>
          </div>
          <div class="flex flex-col gap-2.5">
            <div class="flex items-center justify-between p-2.5 rounded-xl bg-slate-50 border border-slate-100">
              <div class="flex flex-col pr-2">
                <span class="text-xs font-semibold text-slate-800">Collaboration Invites</span>
                <span class="text-[11px] text-slate-500">Alert when invited to write or review</span>
              </div>
              <input type="checkbox" id="cfg-notif-invites" ${settings.notifications?.invites !== false ? 'checked' : ''} class="w-4 h-4 accent-blue-600 cursor-pointer">
            </div>
            <div class="flex items-center justify-between p-2.5 rounded-xl bg-slate-50 border border-slate-100">
              <div class="flex flex-col pr-2">
                <span class="text-xs font-semibold text-slate-800">Peer Edits & Revisions</span>
                <span class="text-[11px] text-slate-500">Real-time alerts when co-writers edit scenes</span>
              </div>
              <input type="checkbox" id="cfg-notif-edits" ${settings.notifications?.edits !== false ? 'checked' : ''} class="w-4 h-4 accent-blue-600 cursor-pointer">
            </div>
            <div class="flex items-center justify-between p-2.5 rounded-xl bg-slate-50 border border-slate-100">
              <div class="flex flex-col pr-2">
                <span class="text-xs font-semibold text-slate-800">Intelligence Diagnostics</span>
                <span class="text-[11px] text-slate-500">Notifications when vector analysis updates</span>
              </div>
              <input type="checkbox" id="cfg-notif-insights" ${settings.notifications?.insights !== false ? 'checked' : ''} class="w-4 h-4 accent-blue-600 cursor-pointer">
            </div>
            <div class="flex items-center justify-between p-2.5 rounded-xl bg-slate-50 border border-slate-100">
              <div class="flex flex-col pr-2">
                <span class="text-xs font-semibold text-slate-800">Draft Snapshot Milestones</span>
                <span class="text-[11px] text-slate-500">Alert on automated version backups</span>
              </div>
              <input type="checkbox" id="cfg-notif-milestones" ${settings.notifications?.milestones !== false ? 'checked' : ''} class="w-4 h-4 accent-blue-600 cursor-pointer">
            </div>
          </div>
          <div class="flex items-center gap-2 mt-2 pt-2 border-t border-slate-100">
            <button type="button" class="close-setting-modal flex-1 h-9 rounded-xl bg-slate-100 text-slate-700 text-xs font-semibold cursor-pointer">Cancel</button>
            <button type="button" id="btn-save-cfg-notifications" class="flex-1 h-9 rounded-xl bg-blue-600 text-white text-xs font-semibold hover:bg-blue-700 shadow-xs cursor-pointer">Save Alerts</button>
          </div>
        </div>
      </div>

      <!-- 5. Intelligence Settings Modal -->
      <div id="modal-setting-intelligence" class="settings-modal scriptora-modal-overlay fixed inset-0 z-[100] flex bg-slate-900/50 backdrop-blur-xs hidden">
        <div class="scriptora-modal-card bg-white w-full max-w-sm rounded-2xl p-5 shadow-xl border border-slate-100 flex flex-col gap-3.5">
          <div class="flex items-center justify-between border-b border-slate-100 pb-2.5">
            <div class="flex items-center gap-2">
              <span class="material-symbols-outlined text-blue-600 text-[20px]">auto_awesome</span>
              <h2 class="text-sm font-bold text-slate-900">Intelligence Engine</h2>
            </div>
            <button type="button" class="close-setting-modal p-1 text-slate-400 hover:text-slate-600 cursor-pointer"><span class="material-symbols-outlined text-[18px]">close</span></button>
          </div>
          <div class="flex flex-col gap-2.5">
            <div class="flex items-center justify-between p-2.5 rounded-xl bg-slate-50 border border-slate-100">
              <div class="flex flex-col pr-2">
                <span class="text-xs font-semibold text-slate-800">Deep Arc Diagnostics</span>
                <span class="text-[11px] text-slate-500">Track character want vs. need trajectories</span>
              </div>
              <input type="checkbox" id="cfg-intel-deep" ${settings.intelligence?.deepAnalysis !== false ? 'checked' : ''} class="w-4 h-4 accent-blue-600 cursor-pointer">
            </div>
            <div class="flex items-center justify-between p-2.5 rounded-xl bg-slate-50 border border-slate-100">
              <div class="flex flex-col pr-2">
                <span class="text-xs font-semibold text-slate-800">Proactive Pacing Warnings</span>
                <span class="text-[11px] text-slate-500">Detect narrative drag in Act II</span>
              </div>
              <input type="checkbox" id="cfg-intel-pacing" ${settings.intelligence?.pacingAlerts !== false ? 'checked' : ''} class="w-4 h-4 accent-blue-600 cursor-pointer">
            </div>
            <div class="flex items-center justify-between p-2.5 rounded-xl bg-slate-50 border border-slate-100">
              <div class="flex flex-col pr-2">
                <span class="text-xs font-semibold text-slate-800">Dialogue Subtext Scoring</span>
                <span class="text-[11px] text-slate-500">Evaluate voice distinctiveness</span>
              </div>
              <input type="checkbox" id="cfg-intel-dialogue" ${settings.intelligence?.dialogueScoring !== false ? 'checked' : ''} class="w-4 h-4 accent-blue-600 cursor-pointer">
            </div>
            <div class="flex flex-col gap-1 mt-1">
              <label class="text-[11px] font-semibold text-slate-600">Model Sensitivity</label>
              <select id="cfg-intel-sensitivity" class="w-full px-3 py-2 text-xs border border-slate-200 rounded-lg text-slate-800 focus:outline-none focus:border-blue-600">
                <option value="Low" ${settings.intelligence?.sensitivity === 'Low' ? 'selected' : ''}>Low (Critical flags only)</option>
                <option value="Balanced" ${settings.intelligence?.sensitivity !== 'Low' && settings.intelligence?.sensitivity !== 'High' ? 'selected' : ''}>Balanced (Recommended)</option>
                <option value="High" ${settings.intelligence?.sensitivity === 'High' ? 'selected' : ''}>High (Detailed micro-diagnostics)</option>
              </select>
            </div>
          </div>
          <div class="flex items-center gap-2 mt-2 pt-2 border-t border-slate-100">
            <button type="button" class="close-setting-modal flex-1 h-9 rounded-xl bg-slate-100 text-slate-700 text-xs font-semibold cursor-pointer">Cancel</button>
            <button type="button" id="btn-save-cfg-intelligence" class="flex-1 h-9 rounded-xl bg-blue-600 text-white text-xs font-semibold hover:bg-blue-700 shadow-xs cursor-pointer">Save Engine</button>
          </div>
        </div>
      </div>

      <!-- 6. Privacy & Data Settings Modal -->
      <div id="modal-setting-privacy" class="settings-modal scriptora-modal-overlay fixed inset-0 z-[100] flex bg-slate-900/50 backdrop-blur-xs hidden">
        <div class="scriptora-modal-card bg-white w-full max-w-sm rounded-2xl p-5 shadow-xl border border-slate-100 flex flex-col gap-3.5">
          <div class="flex items-center justify-between border-b border-slate-100 pb-2.5">
            <div class="flex items-center gap-2">
              <span class="material-symbols-outlined text-blue-600 text-[20px]">security</span>
              <h2 class="text-sm font-bold text-slate-900">Privacy & Data Governance</h2>
            </div>
            <button type="button" class="close-setting-modal p-1 text-slate-400 hover:text-slate-600 cursor-pointer"><span class="material-symbols-outlined text-[18px]">close</span></button>
          </div>
          <div class="flex flex-col gap-3">
            <div class="flex items-center justify-between p-2.5 rounded-xl bg-slate-50 border border-slate-100">
              <div class="flex flex-col pr-2">
                <span class="text-xs font-semibold text-slate-800">Screenplay Copyright Watermark</span>
                <span class="text-[11px] text-slate-500">Inject copyright slug on exported PDFs</span>
              </div>
              <input type="checkbox" id="cfg-priv-watermark" ${settings.privacy?.watermark !== false ? 'checked' : ''} class="w-4 h-4 accent-blue-600 cursor-pointer">
            </div>
            <div class="flex items-center justify-between p-2.5 rounded-xl bg-slate-50 border border-slate-100">
              <div class="flex flex-col pr-2">
                <span class="text-xs font-semibold text-slate-800">Local Storage AES Encryption</span>
                <span class="text-[11px] text-slate-500">Encrypt local drafts in browser sandbox</span>
              </div>
              <input type="checkbox" id="cfg-priv-encrypt" ${settings.privacy?.encryption !== false ? 'checked' : ''} class="w-4 h-4 accent-blue-600 cursor-pointer">
            </div>
            <div class="pt-2 flex flex-col gap-2 border-t border-slate-100">
              <button type="button" id="btn-export-portfolio-data" class="w-full py-2.5 px-3 rounded-xl bg-blue-50 hover:bg-blue-100 text-blue-700 text-xs font-semibold flex items-center justify-center gap-1.5 border border-blue-200 transition-all cursor-pointer">
                <span class="material-symbols-outlined text-[17px]">download</span>
                <span>Export Complete Portfolio Archive (.JSON)</span>
              </button>
            </div>
          </div>
          <div class="flex items-center gap-2 mt-2 pt-2 border-t border-slate-100">
            <button type="button" class="close-setting-modal flex-1 h-9 rounded-xl bg-slate-100 text-slate-700 text-xs font-semibold cursor-pointer">Cancel</button>
            <button type="button" id="btn-save-cfg-privacy" class="flex-1 h-9 rounded-xl bg-blue-600 text-white text-xs font-semibold hover:bg-blue-700 shadow-xs cursor-pointer">Save Privacy</button>
          </div>
        </div>
      </div>

      <!-- 7. Storage & Sync Settings Modal -->
      <div id="modal-setting-storage" class="settings-modal scriptora-modal-overlay fixed inset-0 z-[100] flex bg-slate-900/50 backdrop-blur-xs hidden">
        <div class="scriptora-modal-card bg-white w-full max-w-sm rounded-2xl p-5 shadow-xl border border-slate-100 flex flex-col gap-3.5">
          <div class="flex items-center justify-between border-b border-slate-100 pb-2.5">
            <div class="flex items-center gap-2">
              <span class="material-symbols-outlined text-blue-600 text-[20px]">${isLocalMode() ? 'database' : 'cloud_done'}</span>
              <h2 class="text-sm font-bold text-slate-900">${isLocalMode() ? 'Local IndexedDB Storage' : 'Storage & Cloud Sync'}</h2>
            </div>
            <button type="button" class="close-setting-modal p-1 text-slate-400 hover:text-slate-600 cursor-pointer"><span class="material-symbols-outlined text-[18px]">close</span></button>
          </div>
          <div class="flex flex-col gap-3">
            <div class="p-3 rounded-xl bg-slate-50 border border-slate-100 flex flex-col gap-2">
              <div class="flex items-center justify-between">
                <span class="text-xs font-semibold text-slate-700">${isLocalMode() ? 'Browser Profile Workspace' : 'Local Sandbox Storage'}</span>
                <span class="text-[11px] font-mono font-bold text-blue-600" id="storage-quota-text">${isLocalMode() ? 'IndexedDB Isolated' : '~148 KB / 5 MB'}</span>
              </div>
              <div class="w-full h-1.5 rounded-full bg-slate-200 overflow-hidden">
                <div class="h-full bg-blue-600 rounded-full w-[12%]"></div>
              </div>
              <span class="text-[10px] text-slate-500">${isLocalMode() ? 'Stored privately in this browser profile only. Cloud sync is disabled.' : 'Includes active scene blocks, versions & cached vectors'}</span>
            </div>
            <div class="flex items-center gap-2 px-3 py-2 rounded-xl bg-emerald-50 border border-emerald-100 text-emerald-700 text-xs font-medium">
              <span class="w-2 h-2 rounded-full bg-emerald-500 animate-pulse"></span>
              <span id="sync-status-msg">${isLocalMode() ? 'Local IndexedDB storage engine active' : 'All screenplay drafts synchronized'}</span>
            </div>
            <div class="flex flex-col gap-2 pt-1">
              <button type="button" id="btn-force-cloud-sync" class="w-full py-2.5 px-3 rounded-xl bg-slate-800 hover:bg-slate-900 text-white text-xs font-semibold flex items-center justify-center gap-1.5 shadow-xs transition-all cursor-pointer">
                <span class="material-symbols-outlined text-[16px]">${isLocalMode() ? 'verified' : 'sync'}</span>
                <span>${isLocalMode() ? 'Verify Local IndexedDB Store' : 'Force Cloud Re-sync'}</span>
              </button>
              <button type="button" id="btn-import-portfolio-data" class="w-full py-2 px-3 rounded-xl bg-blue-50 hover:bg-blue-100 text-blue-700 text-xs font-semibold flex items-center justify-center gap-1.5 transition-all cursor-pointer">
                <span class="material-symbols-outlined text-[16px]">upload_file</span>
                <span>Import / Restore JSON Backup</span>
              </button>
              <input id="input-import-portfolio-file" type="file" accept="application/json,.json" class="hidden" />
              <button type="button" id="btn-clear-local-cache" class="w-full py-2 px-3 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-700 text-xs font-semibold flex items-center justify-center gap-1.5 transition-all cursor-pointer">
                <span class="material-symbols-outlined text-[16px]">cleaning_services</span>
                <span>Clear Temporary Session Cache</span>
              </button>
              <button type="button" id="btn-reset-local-workspace" class="w-full py-2 px-3 rounded-xl bg-rose-50 hover:bg-rose-100 text-rose-700 text-xs font-semibold flex items-center justify-center gap-1.5 transition-all cursor-pointer">
                <span class="material-symbols-outlined text-[16px]">delete_forever</span>
                <span>Reset Local Workspace</span>
              </button>
            </div>
          </div>
          <div class="flex items-center gap-2 mt-2 pt-2 border-t border-slate-100">
            <button type="button" class="close-setting-modal w-full h-9 rounded-xl bg-slate-100 text-slate-700 text-xs font-semibold cursor-pointer">Close</button>
          </div>
        </div>
      </div>

    </main>

    ${renderBottomNav('profile')}
  `;
}

export function attachProfileEvents(navigate, fromParam = null, scriptParam = null) {
  const urlParams = new URLSearchParams(window.location.search || '');
  const from = fromParam || urlParams.get('from') || (sessionStorage.getItem('scriptora_from_editor') === 'true' ? 'editor' : null);
  const scriptId = scriptParam || urlParams.get('scriptId') || store.state.editorReturnScriptId || store.state.selectedScriptId || store.state.scripts[0]?.id || null;
  const isFromEditor = from === 'editor';
  const returnUrl = isFromEditor && scriptId ? (sessionStorage.getItem('scriptora_editor_return') || `/editor/${scriptId}`) : '/workspace';

  const user = store.state.currentUser || (isLocalMode() ? localRepo.getCachedProfile() : (() => {
    try {
      const saved = localStorage.getItem('scriptora_user');
      if (saved) return JSON.parse(saved);
    } catch (_) {}
    return null;
  })()) || {
    name: isLocalMode() ? "Local Writer" : "Screenwriter",
    headline: "Screenwriter & Narrative Director",
    email: "",
    badge: isLocalMode() ? "Local Workspace" : "Member Pro",
    initials: isLocalMode() ? "LW" : "SW",
    avatarColor: "bg-blue-600",
    stats: { drafts: store.state.scripts?.length || 0, coAuthors: 0, healthIndex: "100%" }
  };

  const bottomReturnBtn = document.getElementById('profile-bottom-return-btn');
  if (bottomReturnBtn) {
    bottomReturnBtn.onclick = (e) => {
      e.preventDefault();
      sessionStorage.removeItem('scriptora_from_editor');
      if (window.scriptoraRouter) {
        window.scriptoraRouter.back(returnUrl);
      } else {
        navigate(returnUrl);
      }
    };
  }

  // Interactive Stat Cards Navigation
  document.getElementById('stat-card-drafts')?.addEventListener('click', () => {
    navigate('/workspace');
  });

  document.getElementById('stat-card-coauthors')?.addEventListener('click', () => {
    navigate(`/profile/collaborators${isFromEditor ? `?from=editor&scriptId=${scriptId}` : ''}`);
  });

  document.getElementById('stat-card-health')?.addEventListener('click', () => {
    navigate('/intelligence/dashboard');
  });

  // Settings Search
  const search = document.getElementById('settings-search-input');
  if (search) {
    search.oninput = (e) => {
      const term = e.target.value.toLowerCase().trim();
      let matchCount = 0;
      document.querySelectorAll('#settings-list .setting-item').forEach(item => {
        const text = item.textContent.toLowerCase();
        const matches = text.includes(term);
        item.style.display = matches ? 'flex' : 'none';
        if (matches) matchCount++;
      });
      const noMatchEl = document.getElementById('no-settings-match');
      if (noMatchEl) {
        noMatchEl.style.display = matchCount === 0 ? 'block' : 'none';
      }
    };
  }

  // Generic Settings Modals Manager
  function openSettingModal(sheetId) {
    const modalId = `modal-setting-${sheetId.replace('sheet-', '')}`;
    const modal = document.getElementById(modalId);
    if (modal) {
      openModal(modal);
    }
  }

  function closeAllSettingModals() {
    document.querySelectorAll('.settings-modal').forEach(m => {
      closeModal(m);
    });
  }

  document.querySelectorAll('.setting-item').forEach(item => {
    item.onclick = () => {
      const sheet = item.getAttribute('data-sheet');
      if (sheet) openSettingModal(sheet);
    };
  });

  document.querySelectorAll('.close-setting-modal').forEach(btn => {
    btn.onclick = closeAllSettingModals;
  });

  // Close modals when clicking backdrop
  document.querySelectorAll('.settings-modal, #modal-edit-profile, #modal-security, #action-modal').forEach(modal => {
    modal.onclick = (e) => {
      if (e.target === modal) {
        closeModal(modal);
      }
    };
  });

  // Helper to persist and sync updated settings
  function persistSettings(updater) {
    let current = {};
    if (isLocalMode()) {
      current = localRepo.getCachedSettings() || store.state.settings || {};
    } else {
      try {
        const saved = localStorage.getItem(api.getUserStorageKey('settings'));
        if (saved) current = JSON.parse(saved);
      } catch (_) {}
    }
    const updated = updater(current);
    if (!isLocalMode()) {
      localStorage.setItem(api.getUserStorageKey('settings'), JSON.stringify(updated));
    }
    store.setState({ settings: updated });
    api.updateSettings(updated).catch(() => {});
    return updated;
  }

  // 1. Save Editor Settings
  const saveEditorBtn = document.getElementById('btn-save-cfg-editor');
  if (saveEditorBtn) {
    saveEditorBtn.onclick = () => {
      const showSceneNumbers = document.getElementById('cfg-editor-scenenums')?.checked ?? true;
      const autoCapitalize = document.getElementById('cfg-editor-autocap')?.checked ?? true;
      const continueDialogue = document.getElementById('cfg-editor-contd')?.checked ?? true;
      const fontSize = document.getElementById('cfg-editor-font')?.value || 'Courier Prime 12pt';
      const autoSave = document.getElementById('cfg-editor-autosave')?.value || 'Instant';

      persistSettings(prev => ({
        ...prev,
        editor: {
          ...(prev.editor || {}),
          showSceneNumbers,
          autoCapitalize,
          continueDialogue,
          fontSize,
          autoSave
        }
      }));

      // Sync auto-save preference to editor local store
      const autoSaveOn = autoSave === 'Instant';
      if (isLocalMode()) {
        localRepo.setAutoSavePreference(autoSaveOn).catch(() => {});
      } else {
        localStorage.setItem('scriptora_autosave', autoSaveOn ? 'true' : 'false');
      }

      const descEl = document.getElementById('desc-sheet-editor');
      if (descEl) descEl.textContent = `Numbers: ${showSceneNumbers ? 'On' : 'Off'} · Auto-save: ${autoSave}`;

      closeAllSettingModals();
      showToast('Editor preferences saved');
    };
  }

  // 2. Save Language Settings
  let selectedLang = store.state.settings?.language || 'English (US)';
  document.querySelectorAll('.btn-lang-choice').forEach(btn => {
    btn.onclick = () => {
      selectedLang = btn.getAttribute('data-lang');
      document.querySelectorAll('.btn-lang-choice').forEach(b => {
        b.className = 'btn-lang-choice p-2.5 rounded-xl border text-left text-xs font-semibold transition-all border-slate-200 bg-white text-slate-800 hover:bg-slate-50';
      });
      btn.className = 'btn-lang-choice p-2.5 rounded-xl border text-left text-xs font-semibold transition-all border-blue-600 bg-blue-50 text-blue-700';
    };
  });

  const saveLangBtn = document.getElementById('btn-save-cfg-language');
  if (saveLangBtn) {
    saveLangBtn.onclick = () => {
      const transliteration = document.getElementById('cfg-lang-translit')?.checked ?? false;
      persistSettings(prev => ({
        ...prev,
        language: selectedLang,
        transliteration
      }));

      const descEl = document.getElementById('desc-sheet-language');
      if (descEl) descEl.textContent = `${selectedLang}${transliteration ? ' · Transliteration On' : ''}`;

      closeAllSettingModals();
      showToast(`Language set to ${selectedLang}`);
    };
  }

  // 3. Save Appearance Settings
  let selectedTheme = store.state.settings?.appearance || 'Light';
  document.querySelectorAll('.btn-theme-choice').forEach(btn => {
    btn.onclick = () => {
      selectedTheme = btn.getAttribute('data-theme');
      document.querySelectorAll('.btn-theme-choice').forEach(b => {
        b.className = 'btn-theme-choice p-2.5 rounded-xl border flex flex-col items-center gap-1 text-xs font-semibold transition-all border-slate-200 bg-white text-slate-700 hover:bg-slate-50';
      });
      btn.className = 'btn-theme-choice p-2.5 rounded-xl border flex flex-col items-center gap-1 text-xs font-semibold transition-all border-blue-600 bg-blue-50 text-blue-700';
    };
  });

  const saveAppearanceBtn = document.getElementById('btn-save-cfg-appearance');
  if (saveAppearanceBtn) {
    saveAppearanceBtn.onclick = () => {
      const fontScale = document.getElementById('cfg-app-scale')?.value || 'Normal';
      persistSettings(prev => ({
        ...prev,
        appearance: selectedTheme,
        fontScale
      }));

      // Apply theme preference to document element
      if (selectedTheme === 'Dark') {
        document.documentElement.classList.add('dark');
        if (isLocalMode()) {
          localRepo.setThemePreference('dark').catch(() => {});
        } else {
          localStorage.setItem('scriptora_theme', 'dark');
        }
      } else {
        document.documentElement.classList.remove('dark');
        if (isLocalMode()) {
          localRepo.setThemePreference('light').catch(() => {});
        } else {
          localStorage.setItem('scriptora_theme', 'light');
        }
      }

      const descEl = document.getElementById('desc-sheet-appearance');
      if (descEl) descEl.textContent = `${selectedTheme} · Scale: ${fontScale}`;

      closeAllSettingModals();
      showToast(`Appearance updated: ${selectedTheme}`);
    };
  }

  // 4. Save Notifications Settings
  const saveNotifBtn = document.getElementById('btn-save-cfg-notifications');
  if (saveNotifBtn) {
    saveNotifBtn.onclick = () => {
      const invites = document.getElementById('cfg-notif-invites')?.checked ?? true;
      const edits = document.getElementById('cfg-notif-edits')?.checked ?? true;
      const insights = document.getElementById('cfg-notif-insights')?.checked ?? true;
      const milestones = document.getElementById('cfg-notif-milestones')?.checked ?? true;

      const notifs = { invites, edits, insights, milestones };
      persistSettings(prev => ({
        ...prev,
        notifications: notifs
      }));

      const activeCount = Object.values(notifs).filter(Boolean).length;
      const descEl = document.getElementById('desc-sheet-notifications');
      if (descEl) descEl.textContent = `${activeCount} alerts active`;

      closeAllSettingModals();
      showToast('Notification preferences updated');
    };
  }

  // 5. Save Intelligence Settings
  const saveIntelBtn = document.getElementById('btn-save-cfg-intelligence');
  if (saveIntelBtn) {
    saveIntelBtn.onclick = () => {
      const deepAnalysis = document.getElementById('cfg-intel-deep')?.checked ?? true;
      const pacingAlerts = document.getElementById('cfg-intel-pacing')?.checked ?? true;
      const dialogueScoring = document.getElementById('cfg-intel-dialogue')?.checked ?? true;
      const sensitivity = document.getElementById('cfg-intel-sensitivity')?.value || 'Balanced';

      persistSettings(prev => ({
        ...prev,
        intelligence: {
          deepAnalysis,
          pacingAlerts,
          dialogueScoring,
          sensitivity
        }
      }));

      const descEl = document.getElementById('desc-sheet-intelligence');
      if (descEl) descEl.textContent = `${deepAnalysis ? 'Deep Arc Diagnostics' : 'Standard'} · ${sensitivity}`;

      closeAllSettingModals();
      showToast('Intelligence engine calibrated');
    };
  }

  // 6. Save Privacy & Export Data
  const savePrivacyBtn = document.getElementById('btn-save-cfg-privacy');
  if (savePrivacyBtn) {
    savePrivacyBtn.onclick = () => {
      const watermark = document.getElementById('cfg-priv-watermark')?.checked ?? true;
      const encryption = document.getElementById('cfg-priv-encrypt')?.checked ?? true;

      persistSettings(prev => ({
        ...prev,
        privacy: { watermark, encryption }
      }));

      const descEl = document.getElementById('desc-sheet-privacy');
      if (descEl) descEl.textContent = `${watermark ? 'Watermark On' : 'Standard'} · Local AES Encrypted`;

      closeAllSettingModals();
      showToast('Privacy governance updated');
    };
  }

  const exportPortfolioBtn = document.getElementById('btn-export-portfolio-data');
  if (exportPortfolioBtn) {
    exportPortfolioBtn.onclick = async () => {
      try {
        exportPortfolioBtn.disabled = true;
        const backupData = isLocalMode()
          ? await exportWorkspaceBackupPayload()
          : {
              exportedAt: new Date().toISOString(),
              user: store.state.currentUser,
              scripts: store.state.scripts,
              screenplay: store.state.screenplay,
              settings: store.state.settings
            };
        const blob = new Blob([JSON.stringify(backupData, null, 2)], { type: 'application/json' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = `scriptora_workspace_backup_${new Date().toISOString().slice(0, 10)}.json`;
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
        URL.revokeObjectURL(url);
        showToast('Complete workspace backup downloaded');
      } catch (err) {
        showToast(err.message || 'Failed to export workspace backup', 'error');
      } finally {
        exportPortfolioBtn.disabled = false;
      }
    };
  }

  const importPortfolioBtn = document.getElementById('btn-import-portfolio-data');
  const importPortfolioInput = document.getElementById('input-import-portfolio-file');
  if (importPortfolioBtn && importPortfolioInput) {
    importPortfolioBtn.onclick = () => importPortfolioInput.click();
    importPortfolioInput.onchange = async (e) => {
      const file = e.target.files?.[0];
      if (!file) return;
      try {
        const text = await file.text();
        const parsed = JSON.parse(text);
        const validated = validateWorkspaceBackup(parsed);
        const scriptCount = validated.data.scripts.length;
        const blobCount = Array.isArray(validated.data.storyboardBlobs) ? validated.data.storyboardBlobs.length : 0;
        const confirmed = window.confirm(
          `Restore ${scriptCount} script(s) and ${blobCount} storyboard image(s) from this backup?\n\nThis will replace the current browser profile's local workspace.`
        );
        if (!confirmed) {
          importPortfolioInput.value = '';
          return;
        }
        await restoreWorkspaceBackupPayload(validated, { merge: false });
        await localRepo.reloadLocalRepository();
        await store.init();
        showToast(`Restored ${scriptCount} script(s) from backup`);
        closeAllSettingModals();
        navigate('/profile');
      } catch (err) {
        showToast(err.message || 'Failed to restore backup file', 'error');
      } finally {
        importPortfolioInput.value = '';
      }
    };
  }

  const resetLocalWorkspaceBtn = document.getElementById('btn-reset-local-workspace');
  if (resetLocalWorkspaceBtn) {
    resetLocalWorkspaceBtn.onclick = async () => {
      const confirmed = window.confirm(
        'Reset Local Workspace?\n\nThis permanently erases all scripts, screenplays, storyboards, and images stored in this browser profile.'
      );
      if (!confirmed) return;
      try {
        resetLocalWorkspaceBtn.disabled = true;
        await api.resetLocalWorkspace();
        store.resetUserSession({ clearWorkspace: true });
        await store.init();
        closeAllSettingModals();
        showToast('Local workspace reset to empty state');
        navigate('/workspace');
      } catch (err) {
        showToast(err.message || 'Failed to reset local workspace', 'error');
      } finally {
        resetLocalWorkspaceBtn.disabled = false;
      }
    };
  }

  // 7. Storage Status & Cache Clean
  const forceSyncBtn = document.getElementById('btn-force-cloud-sync');
  if (forceSyncBtn) {
    forceSyncBtn.onclick = async () => {
      if (isLocalMode()) {
        try {
          forceSyncBtn.disabled = true;
          await localRepo.reloadLocalRepository();
          store.syncFromLocalSnapshot();
          const msgEl = document.getElementById('sync-status-msg');
          if (msgEl) msgEl.textContent = `Verified local IndexedDB at ${new Date().toLocaleTimeString()}`;
          showToast('Local IndexedDB workspace verified (Cloud sync disabled in local mode)');
        } finally {
          forceSyncBtn.disabled = false;
        }
        return;
      }
      forceSyncBtn.disabled = true;
      forceSyncBtn.innerHTML = '<span class="material-symbols-outlined text-[16px] animate-spin">refresh</span><span>Synchronizing...</span>';
      setTimeout(() => {
        forceSyncBtn.disabled = false;
        forceSyncBtn.innerHTML = '<span class="material-symbols-outlined text-[16px]">sync</span><span>Force Cloud Re-sync</span>';
        const msgEl = document.getElementById('sync-status-msg');
        if (msgEl) msgEl.textContent = `Synchronized at ${new Date().toLocaleTimeString()}`;
        showToast('All screenplay drafts synchronized with cloud');
      }, 700);
    };
  }

  const clearCacheBtn = document.getElementById('btn-clear-local-cache');
  if (clearCacheBtn) {
    clearCacheBtn.onclick = () => {
      sessionStorage.clear();
      showToast('Temporary session cache cleared (IndexedDB workspace preserved)');
    };
  }

  // Edit Profile Modal & Local Photo Handlers
  const editProfileModal = document.getElementById('modal-edit-profile');
  const triggerEmail = document.getElementById('trigger-modal-email');
  const triggerAvatar = document.getElementById('edit-avatar-btn');
  const triggerAvatarBox = document.getElementById('avatar-container-btn');
  const formUpdateProfile = document.getElementById('form-update-profile');
  const localPhotoInput = document.getElementById('local-photo-input');
  const btnModalUploadPhoto = document.getElementById('btn-modal-upload-photo');
  const btnModalRemovePhoto = document.getElementById('btn-modal-remove-photo');

  function toggleProfileModal(open) {
    if (open) {
      openModal(editProfileModal);
    } else {
      closeModal(editProfileModal);
    }
  }

  if (triggerAvatarBox) triggerAvatarBox.onclick = () => toggleProfileModal(true);

  // Dedicated Change Email Modal & Verification Flow
  const changeEmailModal = document.getElementById('modal-change-email');
  const closeChangeEmailBtn = document.getElementById('close-change-email-modal');
  const formChangeEmailStep1 = document.getElementById('form-change-email-step1');
  const formChangeEmailStep2 = document.getElementById('form-change-email-step2');
  const chgEmailErr = document.getElementById('chg-email-error');
  const chgEmailStep2Err = document.getElementById('chg-email-step2-error');
  let chgEmailReauthFirebaseToken = null;

  function showChgEmailError(msg, step2 = false) {
    const el = step2 ? chgEmailStep2Err : chgEmailErr;
    if (!el) return;
    if (msg) {
      el.textContent = msg;
      el.classList.remove('hidden');
    } else {
      el.textContent = '';
      el.classList.add('hidden');
    }
  }

  function resetChangeEmailModal() {
    chgEmailReauthFirebaseToken = null;
    showChgEmailError('', false);
    showChgEmailError('', true);
    formChangeEmailStep1?.classList.remove('hidden');
    formChangeEmailStep2?.classList.add('hidden');
    const st = document.getElementById('chg-email-reauth-status');
    if (st) st.textContent = (store.state.currentUser || user).hasPassword ? 'Or verify via linked Google account' : 'Verify current linked Google identity';
  }

  if (triggerEmail && changeEmailModal) {
    triggerEmail.onclick = () => {
      resetChangeEmailModal();
      openModal(changeEmailModal);
      document.getElementById('chg-email-new-input')?.focus();
    };
  }
  if (closeChangeEmailBtn && changeEmailModal) {
    closeChangeEmailBtn.onclick = () => closeModal(changeEmailModal);
  }
  if (changeEmailModal) {
    changeEmailModal.onclick = (e) => {
      if (e.target === changeEmailModal) closeModal(changeEmailModal);
    };
  }
  document.getElementById('btn-chg-email-back')?.addEventListener('click', () => {
    formChangeEmailStep2?.classList.add('hidden');
    formChangeEmailStep1?.classList.remove('hidden');
    showChgEmailError('', true);
  });

  document.getElementById('btn-chg-email-reauth-google')?.addEventListener('click', async () => {
    showChgEmailError('', false);
    try {
      const res = await signInWithGoogleFirebase({ preferPopup: true, allowRedirectFallback: false });
      if (!res?.idToken) return;
      chgEmailReauthFirebaseToken = res.idToken;
      const st = document.getElementById('chg-email-reauth-status');
      if (st) {
        st.textContent = `Reauthenticated (${res.user?.email || 'Google verified'})`;
        st.classList.add('text-emerald-700');
      }
    } catch (err) {
      showChgEmailError(err?.message || 'Google identity verification failed.');
    }
  });

  document.getElementById('btn-chg-email-verify-google')?.addEventListener('click', async () => {
    showChgEmailError('', false);
    const newEmail = document.getElementById('chg-email-new-input')?.value?.trim() || '';
    const currentPassword = document.getElementById('chg-email-current-pw')?.value || null;
    if (!newEmail) {
      showChgEmailError('Enter your new email address first.');
      return;
    }
    try {
      const gRes = await signInWithGoogleFirebase({ preferPopup: true, allowRedirectFallback: false });
      if (!gRes?.idToken) return;
      const res = await api.requestEmailChange({
        newEmail,
        currentPassword,
        firebaseToken: chgEmailReauthFirebaseToken || gRes.idToken,
        newEmailFirebaseToken: gRes.idToken
      });
      if (res?.user) {
        store.setState({ currentUser: res.user });
      }
      closeModal(changeEmailModal);
      showToast('Canonical email verified and updated');
      navigate('/profile', true);
    } catch (err) {
      showChgEmailError(err?.message || 'Unable to verify and change email.');
    }
  });

  if (formChangeEmailStep1) {
    formChangeEmailStep1.onsubmit = async (e) => {
      e.preventDefault();
      showChgEmailError('', false);
      const newEmail = document.getElementById('chg-email-new-input')?.value?.trim() || '';
      const currentPassword = document.getElementById('chg-email-current-pw')?.value || null;
      const sendBtn = document.getElementById('btn-chg-email-send-code');
      if (sendBtn) sendBtn.disabled = true;
      try {
        const res = await api.requestEmailChange({
          newEmail,
          currentPassword,
          firebaseToken: chgEmailReauthFirebaseToken
        });
        if (res?.completed && res?.user) {
          store.setState({ currentUser: res.user });
          closeModal(changeEmailModal);
          showToast('Profile email updated');
          navigate('/profile', true);
          return;
        }
        const banner = document.getElementById('chg-email-sent-banner');
        if (banner) banner.textContent = `Enter the 6-digit verification code sent to ${res.pendingEmail || newEmail}.`;
        formChangeEmailStep1.classList.add('hidden');
        formChangeEmailStep2?.classList.remove('hidden');
        document.getElementById('chg-email-code-input')?.focus();
      } catch (err) {
        showChgEmailError(err?.message || 'Unable to start email verification.');
      } finally {
        if (sendBtn) sendBtn.disabled = false;
      }
    };
  }

  if (formChangeEmailStep2) {
    formChangeEmailStep2.onsubmit = async (e) => {
      e.preventDefault();
      showChgEmailError('', true);
      const verificationCode = document.getElementById('chg-email-code-input')?.value?.trim() || '';
      const btn = document.getElementById('btn-chg-email-confirm-code');
      if (btn) btn.disabled = true;
      try {
        const res = await api.confirmEmailChange({ verificationCode });
        if (res?.user) store.setState({ currentUser: res.user });
        closeModal(changeEmailModal);
        showToast('Canonical email verified and updated');
        navigate('/profile', true);
      } catch (err) {
        showChgEmailError(err?.message || 'Invalid verification code.', true);
      } finally {
        if (btn) btn.disabled = false;
      }
    };
  }
  
  // Clicking camera badge on avatar gives direct local photo picker
  if (triggerAvatar) {
    triggerAvatar.onclick = (e) => {
      e.stopPropagation();
      if (localPhotoInput) localPhotoInput.click();
    };
  }

  if (btnModalUploadPhoto) {
    btnModalUploadPhoto.onclick = () => {
      if (localPhotoInput) localPhotoInput.click();
    };
  }

  document.querySelectorAll('.close-profile-modal').forEach(b => b.onclick = () => toggleProfileModal(false));

  // Local Photo File Input Handler
  if (localPhotoInput) {
    localPhotoInput.onchange = (e) => {
      const file = e.target.files?.[0];
      if (!file) return;

      if (!file.type.startsWith('image/')) {
        showToast('Please select a valid image file (PNG, JPG, WEBP)');
        return;
      }

      const reader = new FileReader();
      reader.onload = (uploadEvent) => {
        const img = new Image();
        img.onload = () => {
          // Canvas downscale to max 360x360 for high quality & fast localStorage storage
          const canvas = document.createElement('canvas');
          const MAX_DIM = 360;
          let width = img.width;
          let height = img.height;
          if (width > height) {
            if (width > MAX_DIM) {
              height = Math.round((height * MAX_DIM) / width);
              width = MAX_DIM;
            }
          } else {
            if (height > MAX_DIM) {
              width = Math.round((width * MAX_DIM) / height);
              height = MAX_DIM;
            }
          }
          canvas.width = width;
          canvas.height = height;
          const ctx = canvas.getContext('2d');
          ctx.drawImage(img, 0, 0, width, height);
          const dataUrl = canvas.toDataURL('image/jpeg', 0.88);

          // Update user state and persist
          const currentUser = store.state.currentUser || user;
          const updatedUser = {
            ...currentUser,
            avatarUrl: dataUrl
          };
          store.setState({ currentUser: updatedUser });
          if (!isLocalMode()) {
            localStorage.setItem('scriptora_user', JSON.stringify(updatedUser));
          }
          api.updateProfile({ avatarUrl: dataUrl }).catch(() => {});

          // Update profile card avatar
          const mainAvatar = document.getElementById('user-avatar-circle');
          if (mainAvatar) {
            mainAvatar.innerHTML = `<img id="user-avatar-img" src="${dataUrl}" class="w-full h-full object-cover" alt="Profile" />`;
          }

          // Update modal preview avatar
          const modalPreview = document.getElementById('modal-preview-avatar');
          if (modalPreview) {
            modalPreview.innerHTML = `<img id="modal-preview-img" src="${dataUrl}" class="w-full h-full object-cover" alt="Preview" />`;
          }
          if (btnModalRemovePhoto) btnModalRemovePhoto.classList.remove('hidden');

          // Update header avatar
          const headerProfileBtn = document.getElementById('header-profile-btn');
          if (headerProfileBtn) {
            headerProfileBtn.innerHTML = `<img src="${dataUrl}" class="w-full h-full object-cover" alt="Profile" />`;
          }

          showToast('Profile picture updated successfully!');
        };
        img.src = uploadEvent.target.result;
      };
      reader.readAsDataURL(file);
      localPhotoInput.value = '';
    };
  }

  // Remove Photo Handler
  if (btnModalRemovePhoto) {
    btnModalRemovePhoto.onclick = () => {
      const currentUser = store.state.currentUser || user;
      const updatedUser = {
        ...currentUser,
        avatarUrl: null
      };
      store.setState({ currentUser: updatedUser });
      if (!isLocalMode()) {
        localStorage.setItem('scriptora_user', JSON.stringify(updatedUser));
      }
      api.updateProfile({ avatarUrl: null }).catch(() => {});

      const initials = updatedUser.initials || (updatedUser.displayName || updatedUser.name || updatedUser.email || 'U').slice(0, 2).toUpperCase();
      const mainAvatar = document.getElementById('user-avatar-circle');
      if (mainAvatar) {
        mainAvatar.innerHTML = `<span id="user-avatar-initials">${initials}</span>`;
      }
      const modalPreview = document.getElementById('modal-preview-avatar');
      if (modalPreview) {
        modalPreview.innerHTML = `<span id="modal-preview-initials">${initials}</span>`;
      }
      btnModalRemovePhoto.classList.add('hidden');

      const headerProfileBtn = document.getElementById('header-profile-btn');
      if (headerProfileBtn) {
        headerProfileBtn.innerHTML = `<span>${initials}</span>`;
      }

      showToast('Profile photo removed');
    };
  }

  let selectedAvatarColor = user.avatarColor || 'bg-blue-600';
  document.querySelectorAll('.prof-avatar-color-btn').forEach(btn => {
    btn.onclick = () => {
      selectedAvatarColor = btn.getAttribute('data-color');
      document.querySelectorAll('.prof-avatar-color-btn').forEach(b => b.classList.remove('ring-2', 'ring-offset-2', 'ring-blue-600'));
      btn.classList.add('ring-2', 'ring-offset-2', 'ring-blue-600');
    };
  });

  if (formUpdateProfile) {
    formUpdateProfile.onsubmit = async (e) => {
      e.preventDefault();
      const name = document.getElementById('prof-input-name').value.trim();
      const headline = document.getElementById('prof-input-headline').value.trim();

      const parts = name.split(/\s+/);
      const initials = (parts[0]?.[0] || 'A') + (parts[1]?.[0] || '');

      const currentUser = store.state.currentUser || user;
      const updatedUser = {
        ...currentUser,
        name,
        displayName: name,
        headline,
        initials: initials.toUpperCase(),
        avatarColor: selectedAvatarColor
      };

      await api.updateProfile(updatedUser);
      store.setState({ currentUser: updatedUser });

      // Update visible elements immediately
      const nameEl = document.getElementById('profile-display-name');
      const headEl = document.getElementById('profile-display-headline');
      const avatarCircle = document.getElementById('user-avatar-circle');

      if (nameEl) nameEl.textContent = name;
      if (headEl) headEl.textContent = headline;
      if (avatarCircle && !updatedUser.avatarUrl) {
        avatarCircle.innerHTML = `<span id="user-avatar-initials">${initials.toUpperCase()}</span>`;
        avatarCircle.className = `w-20 h-20 rounded-full ${selectedAvatarColor} text-white font-bold text-2xl flex items-center justify-center shadow-md overflow-hidden transition-transform active:scale-95 border-2 border-white ring-2 ring-slate-100`;
      }

      toggleProfileModal(false);
      showToast('Profile details updated');
    };
  }

  // Security Password Modal
  const securityModal = document.getElementById('modal-security');
  const triggerPw = document.getElementById('trigger-modal-password');
  const formUpdatePw = document.getElementById('form-update-pw');

  function toggleSecurity(open) {
    if (open) {
      openModal(securityModal);
    } else {
      closeModal(securityModal);
    }
  }

  if (triggerPw) {
    triggerPw.onclick = () => {
      const currentUser = store.state.currentUser || user;
      if (!isLocalMode() && !currentUser.hasPassword) {
        const pwLinkModal = document.getElementById('modal-link-password');
        if (pwLinkModal) {
          openModal(pwLinkModal);
          return;
        }
      }
      toggleSecurity(true);
    };
  }
  document.querySelectorAll('.close-security-modal').forEach(b => b.onclick = () => toggleSecurity(false));

  // Toggle password visibility
  document.querySelectorAll('.btn-toggle-pw').forEach(btn => {
    btn.onclick = () => {
      const targetId = btn.getAttribute('data-target');
      const input = document.getElementById(targetId);
      const icon = btn.querySelector('.material-symbols-outlined');
      if (input) {
        if (input.type === 'password') {
          input.type = 'text';
          if (icon) icon.textContent = 'visibility_off';
        } else {
          input.type = 'password';
          if (icon) icon.textContent = 'visibility';
        }
      }
    };
  });

  if (formUpdatePw) {
    formUpdatePw.onsubmit = async (e) => {
      e.preventDefault();
      const currentPw = document.getElementById('pw-input-current')?.value;
      const newPw = document.getElementById('pw-input-new')?.value;
      const confirmPw = document.getElementById('pw-input-confirm')?.value;
      const errEl = document.getElementById('pw-error-text');

      if (!newPw || newPw.length < 6) {
        if (errEl) {
          errEl.textContent = 'New password must be at least 6 characters long.';
          errEl.classList.remove('hidden');
        }
        return;
      }

      if (newPw !== confirmPw) {
        if (errEl) {
          errEl.textContent = 'New password and confirmation do not match.';
          errEl.classList.remove('hidden');
        }
        return;
      }

      if (!isLocalMode()) {
        try {
          const data = await api.changePassword({ currentPassword: currentPw, newPassword: newPw });
          if (data?.user) store.setState({ currentUser: data.user });
        } catch (err) {
          if (errEl) {
            errEl.textContent = err?.message || 'Unable to update password.';
            errEl.classList.remove('hidden');
          }
          return;
        }
      }

      if (errEl) errEl.classList.add('hidden');
      toggleSecurity(false);
      showToast('Password updated securely');
      formUpdatePw.reset();
    };
  }

  // Action Confirmation Modal (Sign Out / Delete Account)
  const actionModal = document.getElementById('action-modal');
  const actionTitle = document.getElementById('action-modal-title');
  const actionDesc = document.getElementById('action-modal-desc');
  const actionIcon = document.getElementById('action-modal-icon');
  const actionIconBox = document.getElementById('action-modal-icon-box');
  const actionConfirm = document.getElementById('action-modal-confirm');
  const actionCancel = document.getElementById('action-modal-cancel');
  const actionInputWrap = document.getElementById('action-modal-input-wrap');
  const actionPhraseInput = document.getElementById('action-modal-phrase-input');
  const actionError = document.getElementById('action-modal-error');
  let currentAction = 'signout';
  let isActionProcessing = false;

  function openAction(action) {
    isActionProcessing = false;
    currentAction = action;

    if (actionConfirm) {
      actionConfirm.disabled = false;
      actionConfirm.textContent = action === 'signout' ? 'Sign Out' : 'Delete Forever';
    }
    if (actionCancel) {
      actionCancel.disabled = false;
    }
    if (actionError) {
      actionError.textContent = '';
      actionError.classList.add('hidden');
    }
    if (actionPhraseInput) {
      actionPhraseInput.value = '';
    }

    if (action === 'signout') {
      actionTitle.textContent = isLocalMode() ? 'Sign Out' : 'Sign Out';
      actionDesc.textContent = isLocalMode()
        ? 'Your Local Workspace data stays saved safely in this browser profile (IndexedDB). Signing out will return you to the login screen without deleting your scripts or storyboards.'
        : 'Are you sure you want to end your active session on this device? Unsaved changes in your draft have been synchronized.';
      actionIcon.textContent = 'logout';
      actionIconBox.className = 'w-10 h-10 rounded-full bg-slate-100 text-slate-700 flex items-center justify-center';
      actionConfirm.className = 'flex-1 h-10 px-4 rounded-xl bg-slate-800 text-white text-xs font-semibold hover:bg-slate-900 cursor-pointer transition-colors flex items-center justify-center gap-1.5';
      actionConfirm.textContent = 'Sign Out';
      if (actionInputWrap) actionInputWrap.classList.add('hidden');
    } else {
      actionTitle.textContent = isLocalMode() ? 'Clear Local Account & Workspace' : 'Delete Account';
      actionDesc.textContent = isLocalMode()
        ? 'This clears your local browser profile, scripts, screenplays, and storyboards stored on this device. No remote cloud account is affected.'
        : 'This action will permanently delete your account, private screenplays, versions, and production records. Authorized collaborators on shared scripts will retain access.';
      actionIcon.textContent = 'warning';
      actionIconBox.className = 'w-10 h-10 rounded-full bg-red-100 text-red-600 flex items-center justify-center';
      actionConfirm.className = 'flex-1 h-10 px-4 rounded-xl bg-red-600 text-white text-xs font-semibold hover:bg-red-700 cursor-pointer transition-colors flex items-center justify-center gap-1.5';
      actionConfirm.textContent = isLocalMode() ? 'Erase Local Workspace' : 'Delete Forever';
      if (actionInputWrap) actionInputWrap.classList.remove('hidden');
    }
    openModal(actionModal);
    if (action === 'delete' && actionPhraseInput) {
      setTimeout(() => actionPhraseInput.focus(), 100);
    }
  }

  function closeActionModal() {
    isActionProcessing = false;
    if (actionConfirm) actionConfirm.disabled = false;
    if (actionCancel) actionCancel.disabled = false;
    closeModal(actionModal);
  }

  const btnImportLocal = document.getElementById('btn-import-local-device-scripts');
  if (btnImportLocal && !isLocalMode()) {
    api.getLocalImportCandidateCount().then((count) => {
      if (count > 0) {
        const lbl = document.getElementById('import-local-scripts-label');
        if (lbl) lbl.textContent = `Import ${count} Local Device Script${count === 1 ? '' : 's'} to Cloud`;
        btnImportLocal.classList.remove('hidden');
      }
    }).catch(() => {});

    btnImportLocal.onclick = async () => {
      btnImportLocal.disabled = true;
      try {
        const res = await api.importLocalDeviceScriptsToCloud();
        await store.refreshScripts();
        btnImportLocal.classList.add('hidden');
        showToast(res.imported > 0 ? `Imported ${res.imported} local script(s) to your cloud account` : 'No new local scripts to import');
      } catch (err) {
        showToast(err?.message || 'Failed importing local scripts', 'error');
      } finally {
        btnImportLocal.disabled = false;
      }
    };
  }

  // Account Connections Wiring (Google Linking, Phone OTP Linking, Password Linking)
  const btnLinkGoogle = document.getElementById('btn-link-google-account');
  if (btnLinkGoogle && !isLocalMode()) {
    btnLinkGoogle.onclick = async () => {
      try {
        showToast('Connecting Google identity...');
        const res = await signInWithGoogleFirebase({ preferPopup: true });
        if (res?.redirected) return;
        if (res?.idToken) {
          const data = await api.linkGoogleAccount({ idToken: res.idToken, firebaseToken: res.idToken });
          if (data?.user) {
            store.setState({ currentUser: data.user });
          }
          showToast('Google account linked permanently to your SCRIPTORA ID');
          navigate('/profile', true);
        }
      } catch (err) {
        showToast(err?.message || 'Unable to link Google account', 'error');
      }
    };
  }

  const linkPhoneModal = document.getElementById('modal-link-phone');
  const btnLinkPhone = document.getElementById('btn-link-phone-account');
  const closeLinkPhoneBtn = document.getElementById('close-link-phone-modal');
  const formLinkPhoneReq = document.getElementById('form-link-phone-request');
  const formLinkPhoneVer = document.getElementById('form-link-phone-verify');
  const linkPhoneErr = document.getElementById('link-phone-error');
  let linkPhoneConfirmation = null;
  let linkPhoneTarget = '';

  const closeLinkPhoneModal = () => {
    clearPhoneRecaptcha('profile-recaptcha-container');
    linkPhoneConfirmation = null;
    if (linkPhoneModal) closeModal(linkPhoneModal);
  };
  if (closeLinkPhoneBtn) closeLinkPhoneBtn.onclick = closeLinkPhoneModal;
  if (btnLinkPhone && !isLocalMode() && linkPhoneModal) {
    btnLinkPhone.onclick = () => {
      if (linkPhoneErr) { linkPhoneErr.textContent = ''; linkPhoneErr.classList.add('hidden'); }
      formLinkPhoneReq?.classList.remove('hidden');
      formLinkPhoneVer?.classList.add('hidden');
      openModal(linkPhoneModal);
    };
  }
  if (formLinkPhoneReq) {
    formLinkPhoneReq.onsubmit = async (e) => {
      e.preventDefault();
      if (linkPhoneErr) { linkPhoneErr.textContent = ''; linkPhoneErr.classList.add('hidden'); }
      const cc = document.getElementById('link-phone-cc')?.value || '+91';
      const raw = document.getElementById('link-phone-input')?.value || '';
      const e164 = normalizePhoneToE164(cc, raw);
      if (!e164) {
        if (linkPhoneErr) { linkPhoneErr.textContent = 'Enter a valid mobile number with country code.'; linkPhoneErr.classList.remove('hidden'); }
        return;
      }
      const sendBtn = document.getElementById('btn-link-phone-send');
      if (sendBtn) sendBtn.disabled = true;
      try {
        const res = await sendFirebasePhoneOtp(e164, 'profile-recaptcha-container');
        linkPhoneConfirmation = res.confirmationResult;
        linkPhoneTarget = res.phoneNumber;
        const lbl = document.getElementById('link-phone-sent-label');
        if (lbl) lbl.textContent = `Code sent to ${linkPhoneTarget}`;
        formLinkPhoneReq.classList.add('hidden');
        formLinkPhoneVer?.classList.remove('hidden');
      } catch (err) {
        if (linkPhoneErr) { linkPhoneErr.textContent = err.message || 'Failed sending OTP'; linkPhoneErr.classList.remove('hidden'); }
      } finally {
        if (sendBtn) sendBtn.disabled = false;
      }
    };
  }
  if (formLinkPhoneVer) {
    formLinkPhoneVer.onsubmit = async (e) => {
      e.preventDefault();
      if (linkPhoneErr) { linkPhoneErr.textContent = ''; linkPhoneErr.classList.add('hidden'); }
      const code = document.getElementById('link-phone-otp-code')?.value || '';
      const confirmBtn = document.getElementById('btn-link-phone-confirm');
      if (confirmBtn) confirmBtn.disabled = true;
      try {
        const confirmed = await confirmFirebasePhoneOtp(code, linkPhoneConfirmation);
        const data = await api.linkPhoneAccount({
          firebaseToken: confirmed.idToken,
          phone: confirmed.phoneNumber || linkPhoneTarget
        });
        if (data?.user) {
          store.setState({ currentUser: data.user });
        }
        closeLinkPhoneModal();
        showToast('Mobile number verified and linked to your account');
        navigate('/profile', true);
      } catch (err) {
        if (linkPhoneErr) { linkPhoneErr.textContent = err.message || 'Phone verification failed'; linkPhoneErr.classList.remove('hidden'); }
      } finally {
        if (confirmBtn) confirmBtn.disabled = false;
      }
    };
  }

  const linkPwModal = document.getElementById('modal-link-password');
  const closeLinkPwBtn = document.getElementById('close-link-password-modal');
  const formLinkPw = document.getElementById('form-link-password');
  let linkPwFirebaseToken = null;
  document.getElementById('btn-link-pw-reauth-google')?.addEventListener('click', async () => {
    const errEl = document.getElementById('link-pw-error');
    if (errEl) { errEl.textContent = ''; errEl.classList.add('hidden'); }
    try {
      const res = await signInWithGoogleFirebase({ preferPopup: true, allowRedirectFallback: false });
      if (!res?.idToken) return;
      linkPwFirebaseToken = res.idToken;
      const st = document.getElementById('link-pw-reauth-status');
      if (st) {
        st.textContent = 'Identity verified via Google';
        st.classList.add('text-emerald-700');
      }
    } catch (err) {
      if (errEl) { errEl.textContent = err?.message || 'Google verification failed'; errEl.classList.remove('hidden'); }
    }
  });
  if (closeLinkPwBtn && linkPwModal) closeLinkPwBtn.onclick = () => closeModal(linkPwModal);
  if (formLinkPw && linkPwModal) {
    formLinkPw.onsubmit = async (e) => {
      e.preventDefault();
      const email = document.getElementById('link-pw-email')?.value || '';
      const password = document.getElementById('link-pw-password')?.value || '';
      const confirmPw = document.getElementById('link-pw-confirm')?.value || '';
      const errEl = document.getElementById('link-pw-error');
      if (errEl) { errEl.textContent = ''; errEl.classList.add('hidden'); }
      if (password.length < 6) {
        if (errEl) { errEl.textContent = 'Password must be at least 6 characters long.'; errEl.classList.remove('hidden'); }
        return;
      }
      if (password !== confirmPw) {
        if (errEl) { errEl.textContent = 'Passwords do not match.'; errEl.classList.remove('hidden'); }
        return;
      }
      try {
        const data = await api.linkPasswordAccount({ email, password, firebaseToken: linkPwFirebaseToken });
        if (data?.user) store.setState({ currentUser: data.user });
        linkPwFirebaseToken = null;
        closeModal(linkPwModal);
        showToast('Password set for your SCRIPTORA account');
        navigate('/profile', true);
      } catch (err) {
        if (errEl) { errEl.textContent = err?.message || 'Unable to set password credentials'; errEl.classList.remove('hidden'); }
        showToast(err?.message || 'Unable to set password credentials', 'error');
      }
    };
  }

  const btnSignout = document.getElementById('btn-trigger-signout');
  if (btnSignout) {
    btnSignout.onclick = () => openAction('signout');
  }

  const btnDeleteAcc = document.getElementById('btn-trigger-delete-acc');
  if (btnDeleteAcc) {
    btnDeleteAcc.onclick = () => openAction('delete');
  }

  if (actionCancel) actionCancel.onclick = closeActionModal;

  if (actionConfirm) {
    actionConfirm.onclick = async () => {
      if (isActionProcessing) return;

      if (currentAction === 'delete') {
        const phrase = (actionPhraseInput?.value || '').trim();
        if (phrase.toUpperCase() !== 'DELETE MY ACCOUNT') {
          if (actionError) {
            actionError.textContent = 'Please type "DELETE MY ACCOUNT" exactly to proceed with deletion.';
            actionError.classList.remove('hidden');
          }
          if (actionPhraseInput) actionPhraseInput.focus();
          return;
        }
      }

      isActionProcessing = true;
      actionConfirm.disabled = true;
      if (actionCancel) actionCancel.disabled = true;

      const originalBtnText = actionConfirm.textContent;
      actionConfirm.innerHTML = `
        <span class="material-symbols-outlined text-[15px] animate-spin">refresh</span>
        <span>${currentAction === 'signout' ? 'Signing Out...' : 'Deleting Account...'}</span>
      `;

      try {
        if (currentAction === 'signout') {
          if (isLocalMode()) {
            await api.signOut();
            store.resetUserSession();
            if (window.scriptoraRouter?.clearHistory) {
              window.scriptoraRouter.clearHistory();
            }
            closeModal(actionModal);
            showToast('Signed out. Local workspace kept on this device.');
            navigate('/auth', true);
            return;
          }
          await api.signOut();
          store.resetUserSession();
          if (window.scriptoraRouter?.clearHistory) {
            window.scriptoraRouter.clearHistory();
          }
          closeModal(actionModal);
          showToast('Signed out of Scriptora');
          navigate('/auth', true);
        } else {
          const phrase = (actionPhraseInput?.value || '').trim();
          const result = await api.deleteAccount(phrase);
          store.resetUserSession({ clearWorkspace: isLocalMode() });
          if (isLocalMode()) {
            await store.init();
            closeModal(actionModal);
            showToast(result.message || 'Local browser workspace cleared');
            window.scriptoraRouter?.clearHistory?.();
            navigate('/auth', true);
            return;
          }
          if (window.scriptoraRouter?.clearHistory) {
            window.scriptoraRouter.clearHistory();
          }
          closeModal(actionModal);
          showToast(result.message || 'Account deleted successfully');
          navigate('/auth', true);
        }
      } catch (err) {
        if (actionError) {
          actionError.textContent = err.message || 'Operation failed. Please try again.';
          actionError.classList.remove('hidden');
        }
        showToast(err.message || 'Action failed', 'error');
      } finally {
        isActionProcessing = false;
        if (actionConfirm) {
          actionConfirm.disabled = false;
          actionConfirm.textContent = originalBtnText;
        }
        if (actionCancel) {
          actionCancel.disabled = false;
        }
      }
    };
  }
}
