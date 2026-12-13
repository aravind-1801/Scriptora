import * as api from '../services/api.js';
import {
  signInWithGoogleFirebase,
  consumeFirebaseGoogleRedirectResult,
  sendFirebasePhoneOtp,
  confirmFirebasePhoneOtp,
  clearPhoneRecaptcha,
  normalizePhoneToE164
} from '../services/firebase.js';
import { isLocalMode } from '../services/dataMode.js';
import { store } from '../state/store.js';
import { showToast } from '../components/toast.js';
import { LOGO_URL } from '../utils/brand.js';

export function renderAuthScreen() {
  return `
    <main class="flex flex-col relative w-full pt-safe pb-safe bg-surface min-h-screen justify-center items-center px-4">
      <div class="flex flex-col w-full max-w-sm py-8 fade-in">
        <!-- Brand & Logo Header -->
        <header class="flex flex-col items-center justify-center pb-4 text-center">
          <img src="${LOGO_URL}" onerror="this.onerror=null; this.src='./assets/scriptora-logo.png';" alt="Scriptora Logo" class="w-16 h-16 object-contain mb-3 drop-shadow-sm" />
          <h1 class="text-on-surface tracking-tight font-heading text-2xl font-bold">
            Where stories take shape.
          </h1>
          <p class="font-body text-xs text-on-surface-variant mt-1 max-w-xs">
            Enter your credentials to continue to your screenplay workspace.
          </p>
        </header>

        <!-- Segmented Flow Switcher -->
        <div class="w-full bg-surface-container rounded-xl p-1 flex items-center mb-4 text-xs font-semibold">
          <button class="flex-1 py-2 text-center rounded-lg transition-all duration-150 bg-white text-on-surface shadow-xs cursor-pointer" id="tab-signin" type="button">
            Sign In
          </button>
          <button class="flex-1 py-2 text-center rounded-lg transition-all duration-150 text-on-surface-variant hover:text-on-surface cursor-pointer" id="tab-register" type="button">
            Create ID
          </button>
          <button class="flex-1 py-2 text-center rounded-lg transition-all duration-150 text-on-surface-variant hover:text-on-surface flex items-center justify-center gap-1 cursor-pointer" id="tab-otp" type="button">
            <span class="material-symbols-outlined text-[15px]">sms</span>
            <span>OTP</span>
          </button>
        </div>

        <!-- Primary Form Card -->
        <div class="w-full bg-white rounded-2xl border border-slate-100 shadow-sm p-5 relative overflow-hidden">

          <!-- Flow 1: Sign In -->
          <div id="flow-signin" class="flex flex-col gap-3.5">
            <button id="btn-google-login" class="w-full h-11 bg-surface-container-low hover:bg-surface-container text-on-surface rounded-xl flex items-center justify-center gap-2.5 font-button text-xs font-semibold transition-all border border-slate-200/80 active:scale-[0.99] cursor-pointer" type="button">
              <svg class="w-4 h-4 shrink-0" viewBox="0 0 24 24">
                <path d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92c-.26 1.37-1.04 2.53-2.21 3.31v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.09z" fill="#4285F4"></path>
                <path d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z" fill="#34A853"></path>
                <path d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.06H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.94l2.85-2.22.81-.63z" fill="#FBBC05"></path>
                <path d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.06l3.66 2.84c.87-2.6 3.3-4.52 6.16-4.52z" fill="#EA4335"></path>
              </svg>
              <span>Continue with Google</span>
            </button>

            <div class="flex items-center gap-2.5 my-0.5">
              <div class="h-px bg-slate-200 flex-1"></div>
              <span class="text-[10px] uppercase font-bold text-slate-400 tracking-wider">or with credentials</span>
              <div class="h-px bg-slate-200 flex-1"></div>
            </div>

            <form id="form-signin" class="flex flex-col gap-3">
              <div class="flex flex-col gap-1">
                <label class="text-[11px] font-semibold text-slate-600" for="signin-email">Studio Email</label>
                <div class="relative flex items-center">
                  <span class="material-symbols-outlined absolute left-3 text-slate-400 text-[18px]">alternate_email</span>
                  <input id="signin-email" class="w-full h-10 pl-9 pr-9 text-xs bg-slate-50 border border-slate-200 rounded-xl focus:outline-none focus:border-blue-600 text-slate-900 transition-colors" placeholder="name@studio.com" value="" required type="email" autocomplete="email">
                  <span id="signin-email-check" class="material-symbols-outlined absolute right-3 text-[16px] text-emerald-500 opacity-0 scale-75 transition-all duration-150 pointer-events-none">check_circle</span>
                </div>
                <div id="signin-email-msg" class="scriptora-validation-slot text-slate-400" aria-live="polite"></div>
              </div>

              <div class="flex flex-col gap-1">
                <div class="flex items-center justify-between">
                  <label class="text-[11px] font-semibold text-slate-600">Password</label>
                  <button type="button" id="btn-forgot-pw" class="text-[11px] text-blue-600 hover:underline cursor-pointer">Forgot?</button>
                </div>
                <div class="relative flex items-center">
                  <span class="material-symbols-outlined absolute left-3 text-slate-400 text-[18px]">lock</span>
                  <input id="signin-password" class="w-full h-10 pl-9 pr-10 text-xs bg-slate-50 border border-slate-200 rounded-xl focus:outline-none focus:border-blue-600 text-slate-900" placeholder="••••••••••••" value="" required type="password" autocomplete="current-password">
                  <button type="button" id="toggle-pw-signin" class="absolute right-3 text-slate-400 hover:text-slate-600 cursor-pointer">
                    <span class="material-symbols-outlined text-[18px]">visibility</span>
                  </button>
                </div>
              </div>

              <button id="btn-submit-signin" class="mt-2 w-full h-11 bg-blue-600 hover:bg-blue-700 active:scale-[0.99] text-white font-medium text-xs rounded-xl flex items-center justify-center gap-1.5 shadow-xs transition-all cursor-pointer" type="submit">
                <span>Continue to Workspace</span>
                <span class="material-symbols-outlined text-[16px]">arrow_forward</span>
              </button>

              <p class="text-center text-xs text-slate-500 pt-1">
                New to Scriptora? Create a new account
                <button type="button" id="link-goto-create-account" class="text-blue-600 hover:underline font-semibold cursor-pointer ml-0.5">here</button>.
              </p>
            </form>
          </div>

          <!-- Flow 2: Create ID (Email/Password + Sign up with Google) -->
          <div id="flow-register" class="hidden flex flex-col gap-3.5">
            <div class="flex flex-col">
              <span class="font-bold text-sm text-slate-900">Join the Production Guild</span>
              <span class="text-xs text-slate-500">One permanent SCRIPTORA account across all your devices.</span>
            </div>

            <button id="btn-google-register" class="w-full h-11 bg-surface-container-low hover:bg-surface-container text-on-surface rounded-xl flex items-center justify-center gap-2.5 font-button text-xs font-semibold transition-all border border-slate-200/80 active:scale-[0.99] cursor-pointer" type="button">
              <svg class="w-4 h-4 shrink-0" viewBox="0 0 24 24">
                <path d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92c-.26 1.37-1.04 2.53-2.21 3.31v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.09z" fill="#4285F4"></path>
                <path d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z" fill="#34A853"></path>
                <path d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.06H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.94l2.85-2.22.81-.63z" fill="#FBBC05"></path>
                <path d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.06l3.66 2.84c.87-2.6 3.3-4.52 6.16-4.52z" fill="#EA4335"></path>
              </svg>
              <span>Sign up with Google</span>
            </button>

            <div class="flex items-center gap-2.5 my-0.5">
              <div class="h-px bg-slate-200 flex-1"></div>
              <span class="text-[10px] uppercase font-bold text-slate-400 tracking-wider">or create with email</span>
              <div class="h-px bg-slate-200 flex-1"></div>
            </div>

            <form id="form-register" class="flex flex-col gap-2.5">
              <div class="scriptora-float-field">
                <input id="reg-name" class="scriptora-float-input" placeholder=" " required type="text" autocomplete="name">
                <label for="reg-name" class="scriptora-float-label">Full Name</label>
              </div>

              <div class="flex flex-col gap-1">
                <label class="text-[11px] font-semibold text-slate-600" for="reg-email">Studio Email</label>
                <div class="relative flex items-center">
                  <span class="material-symbols-outlined absolute left-3 text-slate-400 text-[18px]">mail</span>
                  <input id="reg-email" class="w-full h-10 pl-9 pr-9 text-xs bg-slate-50 border border-slate-200 rounded-xl focus:outline-none focus:border-blue-600 text-slate-900 transition-colors" placeholder="writer@studio.com" required type="email" autocomplete="email">
                  <span id="reg-email-check" class="material-symbols-outlined absolute right-3 text-[16px] text-emerald-500 opacity-0 scale-75 transition-all duration-150 pointer-events-none">check_circle</span>
                </div>
                <div id="reg-email-msg" class="scriptora-validation-slot text-slate-400" aria-live="polite"></div>
              </div>

              <div class="flex flex-col gap-1">
                <label class="text-[11px] font-semibold text-slate-600" for="reg-password">Create Password</label>
                <div class="relative flex items-center">
                  <span class="material-symbols-outlined absolute left-3 text-slate-400 text-[18px]">lock</span>
                  <input id="reg-password" class="w-full h-10 pl-9 pr-10 text-xs bg-slate-50 border border-slate-200 rounded-xl focus:outline-none focus:border-blue-600 text-slate-900 transition-colors" placeholder="Min. 6 characters" required type="password" autocomplete="new-password">
                  <button type="button" id="toggle-pw-register" class="anim-icon-pop absolute right-3 text-slate-400 hover:text-slate-600 cursor-pointer" aria-label="Toggle password visibility">
                    <span class="material-symbols-outlined text-[18px]">visibility</span>
                  </button>
                </div>
                <div class="h-1 w-full rounded-full bg-slate-200/70 overflow-hidden mt-0.5">
                  <div id="reg-pw-strength-bar" class="h-full w-0 bg-slate-400 transition-all duration-200 rounded-full"></div>
                </div>
                <div id="reg-password-feedback" class="flex flex-wrap items-center gap-x-3 gap-y-1 mt-1 text-[11px] text-slate-500 transition-opacity duration-200" aria-live="polite">
                  <span id="pw-rule-len" class="inline-flex items-center gap-1 transition-colors duration-200">
                    <span class="material-symbols-outlined text-[13px]">radio_button_unchecked</span>
                    <span>At least 6 characters</span>
                  </span>
                  <span id="pw-rule-mix" class="inline-flex items-center gap-1 transition-colors duration-200 opacity-80">
                    <span class="material-symbols-outlined text-[13px]">radio_button_unchecked</span>
                    <span>Letters &amp; numbers (optional)</span>
                  </span>
                </div>
              </div>

              <button id="btn-submit-register" class="mt-2 w-full h-11 bg-blue-600 hover:bg-blue-700 active:scale-[0.99] text-white font-medium text-xs rounded-xl flex items-center justify-center gap-1.5 shadow-xs transition-all cursor-pointer" type="submit">
                <span>Create Filmmaker ID</span>
                <span class="material-symbols-outlined text-[16px]">arrow_forward</span>
              </button>
            </form>
          </div>

          <!-- Flow 3: Real Firebase Mobile OTP Verification -->
          <div id="flow-otp" class="hidden flex flex-col gap-3.5">
            <div class="flex flex-col">
              <span class="font-bold text-sm text-slate-900">Mobile Number Sign-In</span>
              <span class="text-xs text-slate-500">Sign up or recover your account with SMS verification.</span>
            </div>

            <!-- Stage 1: Request SMS OTP -->
            <form id="form-otp-request" class="flex flex-col gap-3">
              <div class="flex flex-col gap-1">
                <label class="text-[11px] font-semibold text-slate-600">Mobile Number</label>
                <div class="flex items-center gap-2">
                  <select id="otp-country-code" class="h-10 px-2 text-xs bg-slate-50 border border-slate-200 rounded-xl focus:outline-none focus:border-blue-600 text-slate-900 shrink-0 font-mono">
                    <option value="+91" selected>IN +91</option>
                    <option value="+1">US +1</option>
                    <option value="+44">UK +44</option>
                    <option value="+61">AU +61</option>
                    <option value="+65">SG +65</option>
                    <option value="+971">AE +971</option>
                    <option value="+81">JP +81</option>
                    <option value="other">Other +</option>
                  </select>
                  <div class="relative flex items-center flex-1">
                    <span class="material-symbols-outlined absolute left-3 text-slate-400 text-[18px]">phone_iphone</span>
                    <input id="otp-phone" class="w-full h-10 pl-9 pr-3 text-xs bg-slate-50 border border-slate-200 rounded-xl focus:outline-none focus:border-blue-600 text-slate-900" placeholder="98765 43210" required type="tel" autocomplete="tel-national">
                  </div>
                </div>
              </div>

              <div class="flex flex-col gap-1">
                <label class="text-[11px] font-semibold text-slate-600">Display Name <span class="text-slate-400 font-normal">(optional for new accounts)</span></label>
                <input id="otp-display-name" class="w-full h-10 px-3 text-xs bg-slate-50 border border-slate-200 rounded-xl focus:outline-none focus:border-blue-600 text-slate-900" placeholder="Your name or credit" type="text" autocomplete="name">
              </div>

              <div id="recaptcha-container" class="flex justify-center min-h-[20px]"></div>

              <p id="otp-request-error" class="hidden text-[11px] text-rose-600 font-medium bg-rose-50 border border-rose-200 rounded-lg px-2.5 py-2"></p>

              <button id="btn-send-otp" class="mt-1 w-full h-11 bg-blue-600 hover:bg-blue-700 active:scale-[0.99] text-white font-medium text-xs rounded-xl flex items-center justify-center gap-1.5 shadow-xs transition-all cursor-pointer" type="submit">
                <span>Send OTP</span>
                <span class="material-symbols-outlined text-[16px]">sms</span>
              </button>
            </form>

            <!-- Stage 2: Verify 6-Digit SMS Code -->
            <form id="form-otp-verify" class="hidden flex flex-col gap-3">
              <div class="flex items-center justify-between bg-blue-50/70 border border-blue-100 rounded-xl px-3 py-2 text-xs">
                <div class="flex flex-col min-w-0">
                  <span class="text-[10px] uppercase font-bold text-blue-600 tracking-wider">Verification Code Sent</span>
                  <span id="otp-sent-phone-label" class="font-mono font-semibold text-slate-800 truncate"></span>
                </div>
                <button type="button" id="btn-otp-change-number" class="text-[11px] font-semibold text-blue-600 hover:underline shrink-0 cursor-pointer">Change</button>
              </div>

              <div class="flex flex-col gap-1.5" id="otp-code-container">
                <label class="text-[11px] font-semibold text-slate-600" for="otp-box-0">6-Digit SMS Code</label>
                <div id="otp-boxes" class="scriptora-otp-grid" role="group" aria-label="6-digit verification code">
                  ${[0, 1, 2, 3, 4, 5].map(idx => `
                    <input id="otp-box-${idx}" data-otp-idx="${idx}" class="scriptora-otp-box" type="text" inputmode="numeric" pattern="[0-9]" maxlength="1" autocomplete="${idx === 0 ? 'one-time-code' : 'off'}" aria-label="Digit ${idx + 1}">
                  `).join('')}
                </div>
                <input id="otp-code" class="sr-only" maxlength="6" inputmode="numeric" pattern="[0-9]{6}" required type="text" autocomplete="one-time-code" tabindex="-1">
              </div>

              <p id="otp-verify-error" class="hidden text-[11px] text-rose-600 font-medium bg-rose-50 border border-rose-200 rounded-lg px-2.5 py-2"></p>

              <button id="btn-verify-otp" class="w-full h-11 bg-blue-600 hover:bg-blue-700 active:scale-[0.99] text-white font-medium text-xs rounded-xl flex items-center justify-center gap-1.5 shadow-xs transition-all cursor-pointer" type="submit">
                <span>Verify & Continue</span>
                <span class="material-symbols-outlined text-[16px]">verified_user</span>
              </button>

              <div class="flex items-center justify-center pt-1">
                <button type="button" id="btn-resend-otp" class="text-xs font-semibold text-blue-600 disabled:text-slate-400 disabled:cursor-not-allowed hover:underline cursor-pointer" disabled>
                  Resend OTP in 30s
                </button>
              </div>
            </form>
          </div>

          <!-- Flow 4: Secure Account Linking Confirmation (Google matched an unlinked email/password account) -->
          <div id="flow-link-confirm" class="hidden flex flex-col gap-3.5">
            <div class="flex items-start gap-2.5 bg-amber-50 border border-amber-200 rounded-xl p-3">
              <span class="material-symbols-outlined text-amber-600 text-[20px] shrink-0 mt-0.5">link</span>
              <div class="flex flex-col gap-0.5 text-xs">
                <span class="font-bold text-slate-900">Link Google to Existing Account</span>
                <span class="text-slate-600 leading-relaxed" id="link-confirm-subtitle"></span>
              </div>
            </div>

            <form id="form-link-confirm" class="flex flex-col gap-3">
              <div class="flex flex-col gap-1">
                <label class="text-[11px] font-semibold text-slate-600">Current SCRIPTORA Password</label>
                <input id="link-confirm-password" class="w-full h-10 px-3 text-xs bg-slate-50 border border-slate-200 rounded-xl focus:outline-none focus:border-blue-600 text-slate-900" placeholder="Enter your password to verify ownership" required type="password" autocomplete="current-password">
              </div>

              <button id="btn-link-confirm-submit" class="w-full h-11 bg-blue-600 hover:bg-blue-700 text-white font-medium text-xs rounded-xl flex items-center justify-center gap-1.5 shadow-xs transition-all cursor-pointer" type="submit">
                <span>Verify & Link Google Account</span>
              </button>
              <button type="button" id="btn-link-confirm-cancel" class="w-full h-9 bg-slate-100 hover:bg-slate-200 text-slate-700 font-medium text-xs rounded-xl cursor-pointer">
                Cancel
              </button>
            </form>
          </div>

          <!-- Flow 5: Password Recovery (via verified linked Google or Phone OTP identity) -->
          <div id="flow-recovery" class="hidden flex flex-col gap-3.5">
            <div class="flex flex-col">
              <span class="font-bold text-sm text-slate-900">Recover Account Password</span>
              <span class="text-xs text-slate-500 mt-0.5">Verify ownership via your linked Google or Phone OTP identity to set a new password.</span>
            </div>

            <form id="form-recovery" class="flex flex-col gap-3">
              <div class="flex flex-col gap-1">
                <label class="text-[11px] font-semibold text-slate-600">Registered Account Email</label>
                <input id="recovery-email" class="w-full h-10 px-3 text-xs bg-slate-50 border border-slate-200 rounded-xl focus:outline-none focus:border-blue-600 text-slate-900" placeholder="name@studio.com" required type="email">
              </div>

              <div class="flex flex-col gap-1">
                <label class="text-[11px] font-semibold text-slate-600">New Password</label>
                <input id="recovery-new-password" class="w-full h-10 px-3 text-xs bg-slate-50 border border-slate-200 rounded-xl focus:outline-none focus:border-blue-600 text-slate-900" placeholder="Min. 6 characters" required type="password">
              </div>

              <p id="recovery-status-msg" class="hidden text-[11px] text-rose-600 bg-rose-50 border border-rose-200 rounded-lg px-2.5 py-2"></p>

              <button id="btn-recovery-google" class="w-full h-10 bg-blue-600 hover:bg-blue-700 text-white font-medium text-xs rounded-xl flex items-center justify-center gap-2 shadow-xs cursor-pointer" type="submit">
                <span>Verify with Linked Google & Reset</span>
              </button>
              <button type="button" id="btn-recovery-back" class="w-full h-9 bg-slate-100 hover:bg-slate-200 text-slate-700 font-medium text-xs rounded-xl cursor-pointer">
                Back to Sign In
              </button>
            </form>
          </div>

        </div>

        <!-- Footer -->
        <p class="text-center text-xs text-slate-400 mt-4">
          Scriptora Studio Engine v1.0.4 · Permanent Canonical Accounts
        </p>
      </div>
    </main>
  `;
}

export function attachAuthEvents(navigate) {
  const tabSignin = document.getElementById('tab-signin');
  const tabRegister = document.getElementById('tab-register');
  const tabOtp = document.getElementById('tab-otp');
  const flowSignin = document.getElementById('flow-signin');
  const flowRegister = document.getElementById('flow-register');
  const flowOtp = document.getElementById('flow-otp');
  const flowLinkConfirm = document.getElementById('flow-link-confirm');
  const flowRecovery = document.getElementById('flow-recovery');

  let authBusy = false;
  let pendingLinkToken = null;
  let otpConfirmationResult = null;
  let otpTargetPhone = '';
  let otpResendTimer = null;

  function stopResendCountdown() {
    if (otpResendTimer) {
      clearInterval(otpResendTimer);
      otpResendTimer = null;
    }
  }

  function startResendCountdown(seconds = 30) {
    stopResendCountdown();
    const resendBtn = document.getElementById('btn-resend-otp');
    if (!resendBtn) return;
    let remaining = seconds;
    resendBtn.disabled = true;
    resendBtn.textContent = `Resend OTP in ${remaining}s`;
    otpResendTimer = setInterval(() => {
      remaining -= 1;
      if (remaining <= 0) {
        stopResendCountdown();
        resendBtn.disabled = false;
        resendBtn.textContent = 'Resend OTP';
      } else {
        resendBtn.textContent = `Resend OTP in ${remaining}s`;
      }
    }, 1000);
  }

  function switchTab(tab) {
    clearPhoneRecaptcha('recaptcha-container');
    stopResendCountdown();
    [tabSignin, tabRegister, tabOtp].forEach(t => {
      if (t) t.className = "flex-1 py-2 text-center rounded-lg transition-all duration-150 text-on-surface-variant hover:text-on-surface cursor-pointer";
    });
    [flowSignin, flowRegister, flowOtp, flowLinkConfirm, flowRecovery].forEach(f => f?.classList.add('hidden'));

    if (tab === 'signin') {
      tabSignin.className = "flex-1 py-2 text-center rounded-lg transition-all duration-150 bg-white text-on-surface shadow-xs font-semibold cursor-pointer";
      flowSignin.classList.remove('hidden');
    } else if (tab === 'register') {
      tabRegister.className = "flex-1 py-2 text-center rounded-lg transition-all duration-150 bg-white text-on-surface shadow-xs font-semibold cursor-pointer";
      flowRegister.classList.remove('hidden');
    } else if (tab === 'otp') {
      tabOtp.className = "flex-1 py-2 text-center rounded-lg transition-all duration-150 bg-white text-on-surface shadow-xs font-semibold flex items-center justify-center gap-1 cursor-pointer";
      flowOtp.classList.remove('hidden');
      showOtpStage('request');
    } else if (tab === 'link') {
      flowLinkConfirm?.classList.remove('hidden');
    } else if (tab === 'recovery') {
      flowRecovery?.classList.remove('hidden');
    }
  }

  function showOtpStage(stage) {
    const reqForm = document.getElementById('form-otp-request');
    const verForm = document.getElementById('form-otp-verify');
    const reqErr = document.getElementById('otp-request-error');
    const verErr = document.getElementById('otp-verify-error');
    if (reqErr) { reqErr.textContent = ''; reqErr.classList.add('hidden'); }
    if (verErr) { verErr.textContent = ''; verErr.classList.add('hidden'); }
    if (stage === 'verify') {
      reqForm?.classList.add('hidden');
      verForm?.classList.remove('hidden');
      const codeInput = document.getElementById('otp-code');
      if (codeInput) {
        codeInput.value = '';
        setTimeout(() => codeInput.focus(), 50);
      }
      startResendCountdown(30);
    } else {
      verForm?.classList.add('hidden');
      reqForm?.classList.remove('hidden');
      otpConfirmationResult = null;
      stopResendCountdown();
    }
  }

  if (tabSignin) tabSignin.onclick = () => switchTab('signin');
  if (tabRegister) tabRegister.onclick = () => switchTab('register');
  if (tabOtp) tabOtp.onclick = () => switchTab('otp');
  const linkGotoCreate = document.getElementById('link-goto-create-account');
  if (linkGotoCreate) {
    linkGotoCreate.onclick = () => {
      switchTab('register');
      setTimeout(() => document.getElementById('reg-name')?.focus(), 40);
    };
  }

  // Toggle password visibility (Sign In & Create Account)
  const bindPasswordVisibility = (btnId, inputId) => {
    const btn = document.getElementById(btnId);
    const inp = document.getElementById(inputId);
    if (!btn || !inp) return;
    btn.onclick = () => {
      const isPw = inp.type === 'password';
      inp.type = isPw ? 'text' : 'password';
      btn.innerHTML = `<span class="material-symbols-outlined text-[18px] anim-icon-pop">${isPw ? 'visibility_off' : 'visibility'}</span>`;
    };
  };
  bindPasswordVisibility('toggle-pw-signin', 'signin-password');
  bindPasswordVisibility('toggle-pw-register', 'reg-password');

  // Inline Email Validation (04 Validation - fixed-height slot, zero layout jump)
  const bindEmailValidation = (inputId, checkId, msgId) => {
    const inp = document.getElementById(inputId);
    const check = document.getElementById(checkId);
    const msg = document.getElementById(msgId);
    if (!inp || !check || !msg) return;
    const emailRe = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
    const validate = () => {
      const val = inp.value.trim();
      if (!val) {
        check.classList.add('opacity-0', 'scale-75');
        msg.textContent = '';
        msg.className = 'scriptora-validation-slot text-slate-400';
        inp.classList.remove('border-emerald-500', 'border-rose-400');
        return;
      }
      if (emailRe.test(val)) {
        check.classList.remove('opacity-0', 'scale-75');
        msg.textContent = 'Looks good';
        msg.className = 'scriptora-validation-slot text-emerald-600 font-medium';
        inp.classList.remove('border-rose-400');
        inp.classList.add('border-emerald-500');
      } else {
        check.classList.add('opacity-0', 'scale-75');
        msg.textContent = 'Enter a valid email address';
        msg.className = 'scriptora-validation-slot text-rose-600 font-medium';
        inp.classList.remove('border-emerald-500');
        inp.classList.add('border-rose-400');
      }
    };
    inp.addEventListener('input', validate);
    inp.addEventListener('blur', validate);
  };
  bindEmailValidation('signin-email', 'signin-email-check', 'signin-email-msg');
  bindEmailValidation('reg-email', 'reg-email-check', 'reg-email-msg');

  // Segmented 6-Digit OTP Boxes synced to #otp-code (05 Code)
  const otpBoxes = Array.from(document.querySelectorAll('.scriptora-otp-box'));
  const otpHiddenInput = document.getElementById('otp-code');
  if (otpBoxes.length === 6 && otpHiddenInput) {
    const syncOtpValue = () => {
      otpHiddenInput.value = otpBoxes.map(b => b.value.replace(/\D/g, '')).join('');
      otpBoxes.forEach(b => b.classList.toggle('is-filled', Boolean(b.value)));
    };
    otpBoxes.forEach((box, idx) => {
      box.addEventListener('input', (e) => {
        const clean = String(e.target.value || '').replace(/\D/g, '');
        if (clean.length > 1) {
          clean.slice(0, 6).split('').forEach((ch, offset) => {
            if (otpBoxes[idx + offset]) otpBoxes[idx + offset].value = ch;
          });
          syncOtpValue();
          const nextIdx = Math.min(5, idx + clean.length);
          otpBoxes[nextIdx]?.focus();
          return;
        }
        box.value = clean;
        syncOtpValue();
        if (clean && idx < 5) otpBoxes[idx + 1]?.focus();
      });
      box.addEventListener('keydown', (e) => {
        if (e.key === 'Backspace' && !box.value && idx > 0) {
          otpBoxes[idx - 1].value = '';
          syncOtpValue();
          otpBoxes[idx - 1]?.focus();
        }
      });
      box.addEventListener('paste', (e) => {
        const pasted = (e.clipboardData?.getData('text') || '').replace(/\D/g, '').slice(0, 6);
        if (!pasted) return;
        e.preventDefault();
        pasted.split('').forEach((ch, i) => {
          if (otpBoxes[i]) otpBoxes[i].value = ch;
        });
        syncOtpValue();
        otpBoxes[Math.min(5, pasted.length - 1)]?.focus();
      });
    });
  }

  async function completeAuthenticatedSession(user, message) {
    clearPhoneRecaptcha('recaptcha-container');
    stopResendCountdown();
    store.setState({
      currentUser: user,
      scripts: [],
      selectedScriptId: null,
      activeScript: null,
      screenplay: null,
      notifications: [],
      unreadNotifications: 0,
      initialized: false
    });
    await store.init().catch(() => {});
    const activeUser = store.state.currentUser || user;
    if (message) showToast(message);
    if (isLocalMode()) {
      navigate('/workspace', true);
    } else if (activeUser && activeUser.onboardingCompleted === false) {
      navigate('/welcome', true);
    } else {
      navigate('/workspace', true);
    }
  }

  async function submitGoogleTokenToBackend(idToken, fbUser = null) {
    try {
      const user = await api.googleLogin({
        idToken,
        firebaseToken: idToken,
        email: fbUser?.email || undefined,
        name: fbUser?.displayName || undefined,
        displayName: fbUser?.displayName || undefined,
        picture: fbUser?.photoURL || undefined,
        provider: 'google'
      });
      await completeAuthenticatedSession(user, `Welcome back, ${user.displayName || user.name}`);
    } catch (err) {
      if (err?.code === 'ACCOUNT_LINK_REQUIRED' && err?.pendingLinkToken) {
        pendingLinkToken = err.pendingLinkToken;
        const subtitle = document.getElementById('link-confirm-subtitle');
        if (subtitle) {
          subtitle.textContent = err.message || `An account for ${err.email || 'this email'} already exists. Enter your password once to link Google Sign-In.`;
        }
        switchTab('link');
        return;
      }
      showToast(err.message || 'Google sign-in failed', 'error');
    }
  }

  // Handle Google OAuth mobile redirect return automatically
  consumeFirebaseGoogleRedirectResult()
    .then(async (res) => {
      if (res && res.idToken) {
        showToast('Completing Google authentication...');
        await submitGoogleTokenToBackend(res.idToken, res.user);
      }
    })
    .catch((err) => {
      if (err?.message) showToast(err.message, 'error');
    });

  // Single unified Google authentication handler for both "Continue with Google" & "Sign up with Google"
  async function handleUnifiedGoogleClick() {
    if (authBusy) return;
    authBusy = true;
    try {
      showToast('Connecting with Google...');
      const res = await signInWithGoogleFirebase();
      if (res?.redirected) return;
      if (res?.idToken) {
        await submitGoogleTokenToBackend(res.idToken, res.user);
      }
    } catch (err) {
      showToast(err?.message || 'Google sign-in was cancelled or failed.', 'error');
    } finally {
      authBusy = false;
    }
  }

  const googleBtn = document.getElementById('btn-google-login');
  const googleRegisterBtn = document.getElementById('btn-google-register');
  if (googleBtn) googleBtn.onclick = handleUnifiedGoogleClick;
  if (googleRegisterBtn) googleRegisterBtn.onclick = handleUnifiedGoogleClick;

  // Pending Google -> Email/Password secure linking confirmation
  const formLinkConfirm = document.getElementById('form-link-confirm');
  const btnLinkCancel = document.getElementById('btn-link-confirm-cancel');
  if (btnLinkCancel) {
    btnLinkCancel.onclick = () => {
      pendingLinkToken = null;
      switchTab('signin');
    };
  }
  if (formLinkConfirm) {
    formLinkConfirm.onsubmit = async (e) => {
      e.preventDefault();
      if (authBusy || !pendingLinkToken) return;
      const password = document.getElementById('link-confirm-password')?.value || '';
      authBusy = true;
      try {
        const user = await api.completePendingGoogleLink({ pendingLinkToken, password });
        pendingLinkToken = null;
        await completeAuthenticatedSession(user, 'Google Sign-In linked to your SCRIPTORA account');
      } catch (err) {
        showToast(err.message || 'Password verification failed', 'error');
      } finally {
        authBusy = false;
      }
    };
  }

  // Signin Form
  const formSignin = document.getElementById('form-signin');
  if (formSignin) {
    formSignin.onsubmit = async (e) => {
      e.preventDefault();
      if (authBusy) return;
      const email = document.getElementById('signin-email').value;
      const password = signinPwInput.value;
      authBusy = true;
      try {
        const user = await api.login({ email, password });
        await completeAuthenticatedSession(user, `Welcome back, ${user.displayName || user.name}`);
      } catch (err) {
        showToast(err.message, 'error');
      } finally {
        authBusy = false;
      }
    };
  }

  // Register Form + Inline Password Feedback
  const regPasswordInput = document.getElementById('reg-password');
  const pwRuleLen = document.getElementById('pw-rule-len');
  const pwRuleMix = document.getElementById('pw-rule-mix');
  const pwStrengthBar = document.getElementById('reg-pw-strength-bar');
  if (regPasswordInput && pwRuleLen && pwRuleMix) {
    const updatePwFeedback = () => {
      const val = regPasswordInput.value || '';
      const hasLen = val.length >= 6;
      const hasMix = /[A-Za-z]/.test(val) && /\d/.test(val);
      pwRuleLen.className = `inline-flex items-center gap-1 transition-colors duration-200 ${hasLen ? 'text-emerald-600 font-medium' : 'text-slate-500'}`;
      pwRuleLen.querySelector('.material-symbols-outlined').textContent = hasLen ? 'check_circle' : 'radio_button_unchecked';
      pwRuleMix.className = `inline-flex items-center gap-1 transition-colors duration-200 ${hasMix ? 'text-blue-600 font-medium' : 'text-slate-500 opacity-80'}`;
      pwRuleMix.querySelector('.material-symbols-outlined').textContent = hasMix ? 'check_circle' : 'radio_button_unchecked';
      if (pwStrengthBar) {
        if (!val) {
          pwStrengthBar.style.width = '0%';
          pwStrengthBar.className = 'h-full w-0 bg-slate-400 transition-all duration-200 rounded-full';
        } else if (!hasLen) {
          pwStrengthBar.style.width = '30%';
          pwStrengthBar.className = 'h-full bg-rose-500 transition-all duration-200 rounded-full';
        } else if (hasMix && val.length >= 10) {
          pwStrengthBar.style.width = '100%';
          pwStrengthBar.className = 'h-full bg-emerald-500 transition-all duration-200 rounded-full';
        } else if (hasMix) {
          pwStrengthBar.style.width = '72%';
          pwStrengthBar.className = 'h-full bg-blue-600 transition-all duration-200 rounded-full';
        } else {
          pwStrengthBar.style.width = '50%';
          pwStrengthBar.className = 'h-full bg-amber-500 transition-all duration-200 rounded-full';
        }
      }
    };
    regPasswordInput.addEventListener('input', updatePwFeedback);
    updatePwFeedback();
  }

  const formRegister = document.getElementById('form-register');
  if (formRegister) {
    formRegister.onsubmit = async (e) => {
      e.preventDefault();
      if (authBusy) return;
      const name = document.getElementById('reg-name').value;
      const email = document.getElementById('reg-email').value;
      const password = document.getElementById('reg-password').value;
      const submitBtn = document.getElementById('btn-submit-register');
      authBusy = true;
      submitBtn?.classList.add('is-loading');
      if (submitBtn) submitBtn.disabled = true;
      try {
        const user = await api.register({ name, email, password });
        await completeAuthenticatedSession(user, 'Account created successfully');
      } catch (err) {
        showToast(err.message, 'error');
      } finally {
        authBusy = false;
        submitBtn?.classList.remove('is-loading');
        if (submitBtn) submitBtn.disabled = false;
      }
    };
  }

  // Real Firebase Mobile OTP Stage 1: Request SMS Code
  const formOtpRequest = document.getElementById('form-otp-request');
  if (formOtpRequest) {
    formOtpRequest.onsubmit = async (e) => {
      e.preventDefault();
      if (authBusy) return;
      const countryCode = document.getElementById('otp-country-code')?.value || '+91';
      const rawPhone = document.getElementById('otp-phone')?.value || '';
      const errBox = document.getElementById('otp-request-error');
      const sendBtn = document.getElementById('btn-send-otp');
      if (errBox) { errBox.textContent = ''; errBox.classList.add('hidden'); }

      const e164Phone = normalizePhoneToE164(countryCode, rawPhone);
      if (!e164Phone) {
        if (errBox) {
          errBox.textContent = 'Enter a valid 10-digit mobile number or international format (e.g. +91 9876543210).';
          errBox.classList.remove('hidden');
        }
        return;
      }

      if (isLocalMode()) {
        authBusy = true;
        try {
          const displayName = document.getElementById('otp-display-name')?.value?.trim() || '';
          const user = await api.verifyOtp({ phone: e164Phone, name: displayName });
          await completeAuthenticatedSession(user, 'Local mobile profile signed in');
        } catch (err) {
          showToast(err.message, 'error');
        } finally {
          authBusy = false;
        }
        return;
      }

      authBusy = true;
      if (sendBtn) sendBtn.disabled = true;
      try {
        const { confirmationResult, phoneNumber } = await sendFirebasePhoneOtp(e164Phone, 'recaptcha-container');
        otpConfirmationResult = confirmationResult;
        otpTargetPhone = phoneNumber;
        const phoneLbl = document.getElementById('otp-sent-phone-label');
        if (phoneLbl) phoneLbl.textContent = phoneNumber;
        showToast(`OTP SMS sent to ${phoneNumber}`);
        showOtpStage('verify');
      } catch (err) {
        if (errBox) {
          errBox.textContent = err.message || 'Unable to send verification SMS.';
          errBox.classList.remove('hidden');
        }
        showToast(err.message || 'Failed to send OTP', 'error');
      } finally {
        authBusy = false;
        if (sendBtn) sendBtn.disabled = false;
      }
    };
  }

  // Real Firebase Mobile OTP Stage 2: Confirm SMS Code & Verify on Backend
  const formOtpVerify = document.getElementById('form-otp-verify');
  if (formOtpVerify) {
    formOtpVerify.onsubmit = async (e) => {
      e.preventDefault();
      if (authBusy) return;
      const code = document.getElementById('otp-code')?.value || '';
      const displayName = document.getElementById('otp-display-name')?.value?.trim() || '';
      const errBox = document.getElementById('otp-verify-error');
      const verifyBtn = document.getElementById('btn-verify-otp');
      if (errBox) { errBox.textContent = ''; errBox.classList.add('hidden'); }

      authBusy = true;
      if (verifyBtn) verifyBtn.disabled = true;
      try {
        const confirmed = await confirmFirebasePhoneOtp(code, otpConfirmationResult);
        const user = await api.verifyOtp({
          firebaseToken: confirmed.idToken,
          phone: confirmed.phoneNumber || otpTargetPhone,
          name: displayName
        });
        await completeAuthenticatedSession(user, 'Mobile number verified');
      } catch (err) {
        if (errBox) {
          errBox.textContent = err.message || 'Invalid OTP code';
          errBox.classList.remove('hidden');
        }
        showToast(err.message || 'OTP verification failed', 'error');
      } finally {
        authBusy = false;
        if (verifyBtn) verifyBtn.disabled = false;
      }
    };
  }

  const btnChangePhone = document.getElementById('btn-otp-change-number');
  if (btnChangePhone) {
    btnChangePhone.onclick = () => {
      clearPhoneRecaptcha('recaptcha-container');
      showOtpStage('request');
    };
  }

  const btnResendOtp = document.getElementById('btn-resend-otp');
  if (btnResendOtp) {
    btnResendOtp.onclick = () => {
      clearPhoneRecaptcha('recaptcha-container');
      showOtpStage('request');
      showToast('Complete reCAPTCHA and click Send OTP to request a new code.', 'info');
    };
  }

  // Honest Password Recovery via Linked Identity
  const forgotBtn = document.getElementById('btn-forgot-pw');
  if (forgotBtn) {
    forgotBtn.onclick = () => {
      const signinEmail = document.getElementById('signin-email')?.value || '';
      const recEmail = document.getElementById('recovery-email');
      if (recEmail && signinEmail) recEmail.value = signinEmail;
      switchTab('recovery');
    };
  }

  const btnRecoveryBack = document.getElementById('btn-recovery-back');
  if (btnRecoveryBack) btnRecoveryBack.onclick = () => switchTab('signin');

  const formRecovery = document.getElementById('form-recovery');
  if (formRecovery) {
    formRecovery.onsubmit = async (e) => {
      e.preventDefault();
      if (authBusy) return;
      const email = document.getElementById('recovery-email')?.value?.trim() || '';
      const newPassword = document.getElementById('recovery-new-password')?.value || '';
      const msgEl = document.getElementById('recovery-status-msg');
      if (msgEl) { msgEl.textContent = ''; msgEl.classList.add('hidden'); }

      authBusy = true;
      try {
        const res = await signInWithGoogleFirebase();
        if (res?.redirected || !res?.idToken) return;
        const user = await api.resetPasswordViaVerifiedIdentity({
          email,
          firebaseToken: res.idToken,
          newPassword
        });
        await completeAuthenticatedSession(user, 'Password reset successfully. Signed in.');
      } catch (err) {
        if (msgEl) {
          msgEl.textContent = err.message || 'Recovery failed. No linked Google identity matched that account.';
          msgEl.classList.remove('hidden');
        }
        showToast(err.message || 'Password recovery failed', 'error');
      } finally {
        authBusy = false;
      }
    };
  }
}
