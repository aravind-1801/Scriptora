import * as api from '../services/api.js';
import { isLocalMode } from '../services/dataMode.js';
import { store } from '../state/store.js';
import { showToast } from '../components/toast.js';
import { LOGO_URL } from '../utils/brand.js';
import { triggerCompletionParticles } from '../utils/microinteractions.js';

const ONBOARDING_ROLES = [
  { id: 'Writer', label: 'Writer', icon: 'edit_note', desc: 'Drafting & structure' },
  { id: 'Director', label: 'Director', icon: 'movie', desc: 'Visuals & shotlists' },
  { id: 'Producer', label: 'Producer', icon: 'event_note', desc: 'Breakdowns & scheduling' }
];

function getFlowType(user) {
  if (!user) return 'register';
  if (user.onboardingFlow) return user.onboardingFlow;
  if (user.provider === 'email') return 'register';
  if (user.provider === 'phone') return 'otp';
  return 'google';
}

export function renderWelcomeScreen() {
  const user = store.state.currentUser;
  const localOnly = isLocalMode();

  if (localOnly) {
    return `
      <main class="flex-1 flex flex-col relative w-full pt-safe pb-safe bg-surface min-h-screen">
        <div class="flex flex-col w-full min-h-screen px-4 justify-between items-center text-center select-none py-6 max-w-sm mx-auto flex-1 fade-in">
          <div class="w-full flex items-center justify-between text-secondary px-1">
            <a href="/workspace" class="flex items-center gap-1 text-xs text-slate-600 hover:text-slate-900 transition-colors no-underline">
              <span class="material-symbols-outlined text-[16px]">arrow_forward</span>
              <span>Open Workspace</span>
            </a>
            <div class="flex items-center gap-1.5 bg-blue-50 border border-blue-100 px-2.5 py-1 rounded-full text-blue-700 text-xs font-medium">
              <span class="material-symbols-outlined text-blue-600 text-[14px]">devices</span>
              <span>Local Workspace</span>
            </div>
          </div>
          <div class="flex flex-col items-center justify-center my-auto w-full py-4">
            <img src="${LOGO_URL}" onerror="this.onerror=null; this.src='./assets/scriptora-logo.png';" alt="Scriptora Logo" class="w-20 h-20 object-contain mb-5 drop-shadow-sm" />
            <h1 class="font-display-mobile text-2xl sm:text-3xl text-slate-900 font-bold tracking-tight leading-tight">
              Write what you see.<br>
              <span class="text-slate-500">Understand what you wrote.</span>
            </h1>
            <div class="flex flex-col w-full mt-6 gap-2.5">
              <a href="/workspace" class="w-full bg-blue-600 hover:bg-blue-700 text-white py-3.5 px-4 rounded-xl font-medium text-xs sm:text-sm shadow-xs transition-all flex items-center justify-center gap-2 no-underline cursor-pointer" id="btn-start">
                <span>Start Writing</span>
                <span class="material-symbols-outlined text-[18px] anim-icon-pop">arrow_forward</span>
              </a>
            </div>
          </div>
          <div class="pb-2"></div>
        </div>
      </main>
    `;
  }

  const flowType = getFlowType(user);
  const initialStep = user?.onboardingStep === 'action' ? 'action' : 'profile';
  const showNameField = flowType !== 'register';
  const prefilledName = (user?.displayName || user?.name || '').trim();
  const prefilledRole = ['Writer', 'Director', 'Producer'].includes(user?.role) ? user.role : 'Writer';

  return `
    <main class="flex-1 flex flex-col relative w-full pt-safe pb-safe bg-surface min-h-screen">
      <div class="flex flex-col w-full min-h-screen px-4 justify-between items-center py-5 max-w-md mx-auto flex-1 fade-in">

        <!-- Top Utility Bar -->
        <div class="w-full flex items-center justify-between text-secondary px-1">
          <button type="button" id="welcome-sign-out" class="flex items-center gap-1 text-xs text-slate-500 hover:text-slate-900 transition-colors cursor-pointer">
            <span class="material-symbols-outlined text-[16px]">arrow_back</span>
            <span>Sign out</span>
          </button>
          <div class="flex items-center gap-1.5 bg-slate-100 px-2.5 py-1 rounded-full text-slate-600 text-[11px] font-medium" id="onboard-step-pill">
            <span class="material-symbols-outlined text-blue-600 text-[14px]">check_circle</span>
            <span id="onboard-step-label">${initialStep === 'action' ? 'Step 2 of 2' : 'Step 1 of 2'}</span>
          </div>
        </div>

        <!-- Vertically Centered Onboarding Content -->
        <div class="w-full my-auto py-4 flex flex-col items-center">
          <img src="${LOGO_URL}" onerror="this.onerror=null; this.src='./assets/scriptora-logo.png';" alt="Scriptora Logo" class="w-14 h-14 object-contain mb-4 drop-shadow-sm" />

          <!-- PAGE 1: Profile / Role Setup -->
          <section id="onboard-page-profile" class="w-full bg-white border border-slate-200/80 rounded-2xl p-5 sm:p-6 shadow-sm flex flex-col gap-4 ${initialStep === 'action' ? 'hidden' : ''}" aria-label="Profile setup">
            <div class="flex flex-col text-center">
              <h1 class="font-heading font-bold text-xl text-slate-900 tracking-tight">
                ${showNameField ? 'Set up your filmmaker profile' : `Welcome, ${prefilledName || 'Writer'}`}
              </h1>
              <p class="text-xs text-slate-500 mt-1">
                ${showNameField
                  ? 'Tell us your name and primary craft so SCRIPTORA tailors your workspace.'
                  : 'Choose your primary role to personalize your workspace.'}
              </p>
            </div>

            <form id="form-onboarding-profile" class="flex flex-col gap-3.5" novalidate>
              ${showNameField ? `
                <div class="flex flex-col gap-1">
                  <div class="scriptora-float-field">
                    <input id="onboard-full-name" class="scriptora-float-input" placeholder=" " type="text" autocomplete="name" value="${prefilledName.replace(/"/g, '&quot;')}" required>
                    <label for="onboard-full-name" class="scriptora-float-label">Full Name</label>
                  </div>
                  <div id="onboard-name-msg" class="scriptora-validation-slot text-slate-400" aria-live="polite"></div>
                </div>
              ` : ''}

              <div class="flex flex-col gap-1.5">
                <span class="text-[11px] font-semibold text-slate-600">Select Your Role</span>
                <div class="grid grid-cols-3 gap-2" role="radiogroup" aria-label="Select your role">
                  ${ONBOARDING_ROLES.map(r => {
                    const active = prefilledRole === r.id;
                    return `
                      <button type="button" role="radio" aria-checked="${active ? 'true' : 'false'}" data-onboard-role="${r.id}" class="onboard-role-card p-3 rounded-xl border text-center flex flex-col items-center gap-1 transition-all cursor-pointer ${active ? 'border-blue-600 bg-blue-50 text-blue-700 shadow-2xs' : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'}">
                        <span class="material-symbols-outlined text-[20px] anim-icon-pop">${r.icon}</span>
                        <span class="text-xs font-bold">${r.label}</span>
                        <span class="text-[10px] text-slate-500 leading-tight">${r.desc}</span>
                      </button>
                    `;
                  }).join('')}
                </div>
              </div>

              <button type="submit" id="btn-onboard-next" class="mt-1 w-full h-11 bg-blue-600 hover:bg-blue-700 text-white font-semibold text-xs sm:text-sm rounded-xl flex items-center justify-center gap-1.5 shadow-xs transition-all cursor-pointer">
                <span>Continue</span>
                <span class="material-symbols-outlined text-[17px] anim-icon-pop">arrow_forward</span>
              </button>
            </form>
          </section>

          <!-- PAGE 2: First Action (Vertically Centered) -->
          <section id="onboard-page-action" class="w-full bg-white border border-slate-200/80 rounded-2xl p-5 sm:p-6 shadow-sm flex flex-col gap-4 text-center ${initialStep === 'action' ? '' : 'hidden'}" aria-label="First action">
            <div class="flex items-center justify-between">
              <button type="button" id="btn-onboard-back" class="inline-flex items-center gap-1 text-xs font-medium text-slate-500 hover:text-slate-900 cursor-pointer">
                <span class="material-symbols-outlined text-[15px]">arrow_back</span>
                <span>Back</span>
              </button>
              <span class="text-[11px] font-semibold text-blue-600" id="onboard-summary-badge">${prefilledRole}</span>
            </div>

            <div class="flex flex-col">
              <h1 class="font-display-mobile text-2xl text-slate-900 font-bold tracking-tight leading-tight">
                Write what you see.<br>
                <span class="text-slate-500">Understand what you wrote.</span>
              </h1>
              <p class="text-xs text-slate-500 mt-2 leading-relaxed">
                Start a fresh screenplay in A4 Fountain format or import an existing PDF or FDX draft.
              </p>
            </div>

            <div class="flex flex-col w-full gap-2.5 mt-1">
              <button type="button" id="btn-onboard-new-script" class="w-full bg-blue-600 hover:bg-blue-700 text-white py-3.5 px-4 rounded-xl font-semibold text-xs sm:text-sm shadow-xs transition-all flex items-center justify-center gap-2 cursor-pointer">
                <span class="material-symbols-outlined text-[18px] anim-icon-pop">add</span>
                <span>Start writing a new script</span>
              </button>
              <button type="button" id="btn-onboard-import-script" class="w-full bg-slate-100 hover:bg-slate-200 text-slate-800 py-3.5 px-4 rounded-xl font-semibold text-xs sm:text-sm transition-all flex items-center justify-center gap-2 cursor-pointer">
                <span class="material-symbols-outlined text-slate-500 text-[18px] anim-icon-pop">upload_file</span>
                <span>Import an existing script</span>
              </button>
            </div>
          </section>
        </div>

        <!-- Bottom Engine Footer -->
        <div class="flex items-center justify-center gap-1.5 opacity-60 pb-2">
          <span class="material-symbols-outlined text-slate-500 text-[13px]">auto_awesome</span>
          <p class="text-[11px] uppercase tracking-wider text-slate-500 font-medium">
            Screenplay Intelligence Engine · v1.0
          </p>
        </div>

      </div>
    </main>
  `;
}

export function attachWelcomeEvents(navigate) {
  const signOutBtn = document.getElementById('welcome-sign-out');
  if (signOutBtn) {
    signOutBtn.onclick = async () => {
      await api.signOut();
      store.resetUserSession();
      window.scriptoraRouter?.clearHistory?.();
      showToast('Signed out successfully');
      navigate('/auth', true);
    };
  }

  if (isLocalMode()) return;

  const user = store.state.currentUser;
  const flowType = getFlowType(user);
  const showNameField = flowType !== 'register';
  let selectedRole = ['Writer', 'Director', 'Producer'].includes(user?.role) ? user.role : 'Writer';
  let busy = false;

  const pageProfile = document.getElementById('onboard-page-profile');
  const pageAction = document.getElementById('onboard-page-action');
  const stepLabel = document.getElementById('onboard-step-label');
  const summaryBadge = document.getElementById('onboard-summary-badge');
  const nameInput = document.getElementById('onboard-full-name');
  const nameMsg = document.getElementById('onboard-name-msg');

  const showStep = (step) => {
    if (step === 'action') {
      pageProfile?.classList.add('hidden');
      pageAction?.classList.remove('hidden');
      if (stepLabel) stepLabel.textContent = 'Step 2 of 2';
      if (summaryBadge) summaryBadge.textContent = selectedRole;
    } else {
      pageAction?.classList.add('hidden');
      pageProfile?.classList.remove('hidden');
      if (stepLabel) stepLabel.textContent = 'Step 1 of 2';
    }
  };

  // Role radio selection
  document.querySelectorAll('.onboard-role-card').forEach(btn => {
    btn.onclick = () => {
      selectedRole = btn.getAttribute('data-onboard-role') || 'Writer';
      document.querySelectorAll('.onboard-role-card').forEach(b => {
        const active = b.getAttribute('data-onboard-role') === selectedRole;
        b.setAttribute('aria-checked', active ? 'true' : 'false');
        b.className = `onboard-role-card p-3 rounded-xl border text-center flex flex-col items-center gap-1 transition-all cursor-pointer ${active ? 'border-blue-600 bg-blue-50 text-blue-700 shadow-2xs' : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'}`;
      });
    };
  });

  // Live name validation
  if (nameInput && nameMsg) {
    nameInput.addEventListener('input', () => {
      const val = nameInput.value.trim();
      if (val.length >= 2) {
        nameMsg.textContent = 'Looks good';
        nameMsg.className = 'scriptora-validation-slot text-emerald-600 font-medium';
        nameInput.classList.remove('border-rose-400');
      } else {
        nameMsg.textContent = '';
        nameMsg.className = 'scriptora-validation-slot text-slate-400';
      }
    });
  }

  // Page 1 Submit -> Save profile & advance to Page 2
  const formProfile = document.getElementById('form-onboarding-profile');
  const nextBtn = document.getElementById('btn-onboard-next');
  if (formProfile) {
    formProfile.onsubmit = async (e) => {
      e.preventDefault();
      if (busy) return;
      const enteredName = showNameField
        ? (nameInput?.value || '').trim()
        : (store.state.currentUser?.displayName || store.state.currentUser?.name || '').trim();

      if (showNameField && enteredName.length < 2) {
        if (nameMsg) {
          nameMsg.textContent = 'Please enter your full name (at least 2 characters).';
          nameMsg.className = 'scriptora-validation-slot text-rose-600 font-medium';
        }
        nameInput?.classList.add('border-rose-400');
        nameInput?.focus();
        return;
      }

      busy = true;
      nextBtn?.classList.add('is-loading');
      if (nextBtn) nextBtn.disabled = true;
      try {
        const updatedUser = await api.updateProfile({
          name: enteredName,
          displayName: enteredName,
          role: selectedRole,
          onboardingStep: 'action',
          onboardingCompleted: false
        });
        store.setState({ currentUser: updatedUser || { ...store.state.currentUser, name: enteredName, displayName: enteredName, role: selectedRole, onboardingStep: 'action', onboardingCompleted: false } });
        showStep('action');
      } catch (err) {
        showToast(err?.message || 'Unable to save profile details', 'error');
      } finally {
        busy = false;
        nextBtn?.classList.remove('is-loading');
        if (nextBtn) nextBtn.disabled = false;
      }
    };
  }

  // Back button on Page 2 -> Page 1 preserving entered values
  const backBtn = document.getElementById('btn-onboard-back');
  if (backBtn) {
    backBtn.onclick = () => {
      if (busy) return;
      showStep('profile');
    };
  }

  // Page 2 Actions -> Complete onboarding & launch real Workspace creation / import modal
  const completeOnboardingAndGo = async (targetQuery, anchorBtn) => {
    if (busy) return;
    busy = true;
    anchorBtn?.classList.add('is-loading');
    if (anchorBtn) anchorBtn.disabled = true;
    try {
      const updatedUser = await api.updateProfile({
        onboardingCompleted: true,
        onboardingStep: 'done'
      });
      store.setState({ currentUser: updatedUser || { ...store.state.currentUser, onboardingCompleted: true, onboardingStep: 'done' } });
      if (anchorBtn) triggerCompletionParticles(anchorBtn);
      navigate(`/workspace?onboard=${targetQuery}`, true);
    } catch (err) {
      showToast(err?.message || 'Unable to complete onboarding', 'error');
      busy = false;
      anchorBtn?.classList.remove('is-loading');
      if (anchorBtn) anchorBtn.disabled = false;
    }
  };

  const newScriptBtn = document.getElementById('btn-onboard-new-script');
  const importScriptBtn = document.getElementById('btn-onboard-import-script');
  if (newScriptBtn) newScriptBtn.onclick = () => completeOnboardingAndGo('new', newScriptBtn);
  if (importScriptBtn) importScriptBtn.onclick = () => completeOnboardingAndGo('import', importScriptBtn);
}
