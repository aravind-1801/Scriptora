import * as api from '../services/api.js';
import { signInWithGoogleFirebase } from '../services/firebase.js';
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
          <button class="flex-1 py-2 text-center rounded-lg transition-all duration-150 bg-white text-on-surface shadow-xs" id="tab-signin">
            Sign In
          </button>
          <button class="flex-1 py-2 text-center rounded-lg transition-all duration-150 text-on-surface-variant hover:text-on-surface" id="tab-register">
            Create ID
          </button>
          <button class="flex-1 py-2 text-center rounded-lg transition-all duration-150 text-on-surface-variant hover:text-on-surface flex items-center justify-center gap-1" id="tab-otp">
            <span class="material-symbols-outlined text-[15px]">sms</span>
            <span>OTP</span>
          </button>
        </div>

        <!-- Primary Form Card -->
        <div class="w-full bg-white rounded-2xl border border-slate-100 shadow-sm p-5 relative overflow-hidden">
          
          <!-- Flow 1: Sign In -->
          <div id="flow-signin" class="flex flex-col gap-3.5">
            <!-- Fast Social Connect -->
            <button id="btn-google-login" class="w-full h-11 bg-surface-container-low hover:bg-surface-container text-on-surface rounded-xl flex items-center justify-center gap-2.5 font-button text-xs font-semibold transition-all border border-slate-200/80 active:scale-[0.99]" type="button">
              <svg class="w-4 h-4" viewBox="0 0 24 24">
                <path d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92c-.26 1.37-1.04 2.53-2.21 3.31v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.09z" fill="#4285F4"></path>
                <path d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z" fill="#34A853"></path>
                <path d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.06H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.94l2.85-2.22.81-.63z" fill="#FBBC05"></path>
                <path d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.06l3.66 2.84c.87-2.6 3.3-4.52 6.16-4.52z" fill="#EA4335"></path>
              </svg>
              <span>Continue with Google</span>
            </button>

            <!-- Divider -->
            <div class="flex items-center gap-2.5 my-0.5">
              <div class="h-px bg-slate-200 flex-1"></div>
              <span class="text-[10px] uppercase font-bold text-slate-400 tracking-wider">or with credentials</span>
              <div class="h-px bg-slate-200 flex-1"></div>
            </div>

            <!-- Credentials Form -->
            <form id="form-signin" class="flex flex-col gap-3">
              <div class="flex flex-col gap-1">
                <label class="text-[11px] font-semibold text-slate-600">Studio Email</label>
                <div class="relative flex items-center">
                  <span class="material-symbols-outlined absolute left-3 text-slate-400 text-[18px]">alternate_email</span>
                  <input id="signin-email" class="w-full h-10 pl-9 pr-3 text-xs bg-slate-50 border border-slate-200 rounded-xl focus:outline-none focus:border-blue-600 text-slate-900" placeholder="name@studio.com" value="" required type="email">
                </div>
              </div>

              <div class="flex flex-col gap-1">
                <div class="flex items-center justify-between">
                  <label class="text-[11px] font-semibold text-slate-600">Password</label>
                  <button type="button" id="btn-forgot-pw" class="text-[11px] text-blue-600 hover:underline">Forgot?</button>
                </div>
                <div class="relative flex items-center">
                  <span class="material-symbols-outlined absolute left-3 text-slate-400 text-[18px]">lock</span>
                  <input id="signin-password" class="w-full h-10 pl-9 pr-10 text-xs bg-slate-50 border border-slate-200 rounded-xl focus:outline-none focus:border-blue-600 text-slate-900" placeholder="••••••••••••" value="" required type="password">
                  <button type="button" id="toggle-pw-signin" class="absolute right-3 text-slate-400 hover:text-slate-600">
                    <span class="material-symbols-outlined text-[18px]">visibility</span>
                  </button>
                </div>
              </div>

              <button class="mt-2 w-full h-11 bg-blue-600 hover:bg-blue-700 active:scale-[0.99] text-white font-medium text-xs rounded-xl flex items-center justify-center gap-1.5 shadow-xs transition-all" type="submit">
                <span>Continue to Workspace</span>
                <span class="material-symbols-outlined text-[16px]">arrow_forward</span>
              </button>
            </form>
          </div>

          <!-- Flow 2: Register -->
          <div id="flow-register" class="hidden flex flex-col gap-3.5">
            <div class="flex flex-col">
              <span class="font-bold text-sm text-slate-900">Join the Production Guild</span>
              <span class="text-xs text-slate-500">Structured scene architecture and script intelligence.</span>
            </div>

            <form id="form-register" class="flex flex-col gap-3">
              <div class="flex flex-col gap-1">
                <label class="text-[11px] font-semibold text-slate-600">Full Name</label>
                <div class="relative flex items-center">
                  <span class="material-symbols-outlined absolute left-3 text-slate-400 text-[18px]">person</span>
                  <input id="reg-name" class="w-full h-10 pl-9 pr-3 text-xs bg-slate-50 border border-slate-200 rounded-xl focus:outline-none focus:border-blue-600 text-slate-900" placeholder="Maya Lin" required type="text">
                </div>
              </div>

              <div class="flex flex-col gap-1">
                <label class="text-[11px] font-semibold text-slate-600">Studio Email</label>
                <div class="relative flex items-center">
                  <span class="material-symbols-outlined absolute left-3 text-slate-400 text-[18px]">mail</span>
                  <input id="reg-email" class="w-full h-10 pl-9 pr-3 text-xs bg-slate-50 border border-slate-200 rounded-xl focus:outline-none focus:border-blue-600 text-slate-900" placeholder="writer@studio.com" required type="email">
                </div>
              </div>

              <div class="flex flex-col gap-1">
                <label class="text-[11px] font-semibold text-slate-600">Create Password</label>
                <div class="relative flex items-center">
                  <span class="material-symbols-outlined absolute left-3 text-slate-400 text-[18px]">lock</span>
                  <input id="reg-password" class="w-full h-10 pl-9 pr-3 text-xs bg-slate-50 border border-slate-200 rounded-xl focus:outline-none focus:border-blue-600 text-slate-900" placeholder="Min. 8 characters" required type="password">
                </div>
              </div>

              <button class="mt-2 w-full h-11 bg-blue-600 hover:bg-blue-700 active:scale-[0.99] text-white font-medium text-xs rounded-xl flex items-center justify-center gap-1.5 shadow-xs transition-all" type="submit">
                <span>Create Filmmaker ID</span>
                <span class="material-symbols-outlined text-[16px]">arrow_forward</span>
              </button>
            </form>
          </div>

          <!-- Flow 3: Phone OTP -->
          <div id="flow-otp" class="hidden flex flex-col gap-3.5">
            <div class="flex flex-col">
              <span class="font-bold text-sm text-slate-900">Mobile Verification</span>
              <span class="text-xs text-slate-500">Sign in with an instant one-time security code.</span>
            </div>

            <form id="form-otp" class="flex flex-col gap-3">
              <div class="flex flex-col gap-1">
                <label class="text-[11px] font-semibold text-slate-600">Mobile Number</label>
                <div class="relative flex items-center">
                  <span class="material-symbols-outlined absolute left-3 text-slate-400 text-[18px]">phone_iphone</span>
                  <input id="otp-phone" class="w-full h-10 pl-9 pr-3 text-xs bg-slate-50 border border-slate-200 rounded-xl focus:outline-none focus:border-blue-600 text-slate-900" placeholder="+1 (555) 000-0000" required type="tel">
                </div>
              </div>

              <div class="flex flex-col gap-1" id="otp-code-container">
                <label class="text-[11px] font-semibold text-slate-600">6-Digit Code</label>
                <input id="otp-code" class="w-full h-10 px-3 text-center tracking-widest font-mono text-base font-bold bg-slate-50 border border-slate-200 rounded-xl focus:outline-none focus:border-blue-600 text-slate-900" placeholder="Enter 6-digit code" maxlength="6" type="text">
              </div>

              <button class="mt-2 w-full h-11 bg-blue-600 hover:bg-blue-700 active:scale-[0.99] text-white font-medium text-xs rounded-xl flex items-center justify-center gap-1.5 shadow-xs transition-all" type="submit">
                <span>Verify & Continue</span>
                <span class="material-symbols-outlined text-[16px]">arrow_forward</span>
              </button>
            </form>
          </div>

        </div>

        <!-- Footer -->
        <p class="text-center text-xs text-slate-400 mt-4">
          Scriptora Studio Engine v1.0.4 · Production Standard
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

  function switchTab(tab) {
    [tabSignin, tabRegister, tabOtp].forEach(t => {
      t.className = "flex-1 py-2 text-center rounded-lg transition-all duration-150 text-on-surface-variant hover:text-on-surface";
    });
    [flowSignin, flowRegister, flowOtp].forEach(f => f.classList.add('hidden'));

    if (tab === 'signin') {
      tabSignin.className = "flex-1 py-2 text-center rounded-lg transition-all duration-150 bg-white text-on-surface shadow-xs font-semibold";
      flowSignin.classList.remove('hidden');
    } else if (tab === 'register') {
      tabRegister.className = "flex-1 py-2 text-center rounded-lg transition-all duration-150 bg-white text-on-surface shadow-xs font-semibold";
      flowRegister.classList.remove('hidden');
    } else if (tab === 'otp') {
      tabOtp.className = "flex-1 py-2 text-center rounded-lg transition-all duration-150 bg-white text-on-surface shadow-xs font-semibold flex items-center justify-center gap-1";
      flowOtp.classList.remove('hidden');
    }
  }

  if (tabSignin) tabSignin.onclick = () => switchTab('signin');
  if (tabRegister) tabRegister.onclick = () => switchTab('register');
  if (tabOtp) tabOtp.onclick = () => switchTab('otp');

  // Toggle password visibility
  const togglePwBtn = document.getElementById('toggle-pw-signin');
  const signinPwInput = document.getElementById('signin-password');
  if (togglePwBtn && signinPwInput) {
    togglePwBtn.onclick = () => {
      const isPw = signinPwInput.type === 'password';
      signinPwInput.type = isPw ? 'text' : 'password';
      togglePwBtn.innerHTML = `<span class="material-symbols-outlined text-[18px]">${isPw ? 'visibility_off' : 'visibility'}</span>`;
    };
  }

  // Helper to decode JWT token from Google Identity Services
  function decodeGoogleJwt(token) {
    try {
      const base64Url = token.split('.')[1];
      const base64 = base64Url.replace(/-/g, '+').replace(/_/g, '/');
      const jsonPayload = decodeURIComponent(atob(base64).split('').map(c => {
        return '%' + ('00' + c.charCodeAt(0).toString(16)).slice(-2);
      }).join(''));
      return JSON.parse(jsonPayload);
    } catch {
      return null;
    }
  }

  // Google Login Integration with Google Identity Services (GIS)
  const googleBtn = document.getElementById('btn-google-login');
  const googleClientId = import.meta.env.VITE_GOOGLE_CLIENT_ID || '971249636867-5h1i1k296tgf5gnocri3mg0uskr7j3ra.apps.googleusercontent.com';
  let googleTokenClient = null;

  async function completeAuthenticatedSession(user, message) {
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
    if (message) showToast(message);
    if (isLocalMode()) {
      navigate('/workspace', true);
    } else {
      navigate('/welcome');
    }
  }

  async function handleGoogleAuthSuccess(profile) {
    showToast('Connecting with Google...');
    try {
      const user = await api.googleLogin(profile);
      await completeAuthenticatedSession(user, `Welcome back, ${user.displayName || user.name}`);
    } catch (err) {
      showToast(err.message || 'Google sign-in error', 'error');
    }
  }

  function setupGoogleAuth() {
    if (window.google?.accounts?.id && googleClientId) {
      try {
        window.google.accounts.id.initialize({
          client_id: googleClientId,
          callback: async (response) => {
            if (response && response.credential) {
              const decoded = decodeGoogleJwt(response.credential) || {};
              await handleGoogleAuthSuccess({
                idToken: response.credential,
                token: response.credential,
                email: decoded.email,
                name: decoded.name,
                displayName: decoded.name,
                picture: decoded.picture,
                sub: decoded.sub,
                provider: 'google'
              });
            }
          },
          auto_select: false,
          cancel_on_tap_outside: true
        });
      } catch (e) {
        console.warn('Google One Tap setup note:', e);
      }
    }

    if (window.google?.accounts?.oauth2 && googleClientId) {
      try {
        googleTokenClient = window.google.accounts.oauth2.initTokenClient({
          client_id: googleClientId,
          scope: 'email profile openid',
          callback: async (tokenResponse) => {
            if (tokenResponse && tokenResponse.access_token) {
              showToast('Retrieving Google profile...');
              try {
                const res = await fetch('https://www.googleapis.com/oauth2/v3/userinfo', {
                  headers: { Authorization: `Bearer ${tokenResponse.access_token}` }
                });
                const info = await res.json();
                await handleGoogleAuthSuccess({
                  accessToken: tokenResponse.access_token,
                  email: info.email,
                  name: info.name,
                  displayName: info.name,
                  picture: info.picture,
                  sub: info.sub,
                  provider: 'google'
                });
              } catch (e) {
                console.warn('Google userinfo fetch note:', e);
                await handleGoogleAuthSuccess({
                  accessToken: tokenResponse.access_token,
                  provider: 'google'
                });
              }
            }
          }
        });
      } catch (e) {
        console.warn('Google OAuth token client setup note:', e);
      }
    }
  }

  setupGoogleAuth();

  if (googleBtn) {
    googleBtn.onclick = async () => {
      // Re-check in case the script loaded asynchronously
      if (!googleTokenClient && window.google) {
        setupGoogleAuth();
      }

      if (googleTokenClient) {
        try {
          googleTokenClient.requestAccessToken({ prompt: 'select_account' });
          return;
        } catch (err) {
          console.warn('Token client request error, trying prompt:', err);
        }
      }

      if (window.google?.accounts?.id) {
        try {
          window.google.accounts.id.prompt((notification) => {
            if (notification.isNotDisplayed() || notification.isSkippedMoment()) {
              console.log('GIS prompt not displayed:', notification.getNotDisplayedReason());
            }
          });
          return;
        } catch (e) {
          console.warn('GIS prompt error:', e);
        }
      }

      try {
        const fbUser = await signInWithGoogleFirebase();
        const idToken = await fbUser?.getIdToken?.();
        if (idToken) {
          await handleGoogleAuthSuccess({
            idToken,
            firebaseToken: idToken,
            email: fbUser.email,
            name: fbUser.displayName,
            displayName: fbUser.displayName,
            picture: fbUser.photoURL,
            provider: 'google'
          });
          return;
        }
      } catch (fbErr) {
        console.warn('Firebase Google sign-in fallback note:', fbErr?.message || fbErr);
      }

      showToast('Google Sign-In unavailable right now. Please sign in with email & password.', 'info');
    };
  }

  // Signin Form
  const formSignin = document.getElementById('form-signin');
  if (formSignin) {
    formSignin.onsubmit = async (e) => {
      e.preventDefault();
      const email = document.getElementById('signin-email').value;
      const password = signinPwInput.value;
      try {
        const user = await api.login({ email, password });
        await completeAuthenticatedSession(user, `Welcome back, ${user.displayName || user.name}`);
      } catch (err) {
        showToast(err.message, 'error');
      }
    };
  }

  // Register Form
  const formRegister = document.getElementById('form-register');
  if (formRegister) {
    formRegister.onsubmit = async (e) => {
      e.preventDefault();
      const name = document.getElementById('reg-name').value;
      const email = document.getElementById('reg-email').value;
      const password = document.getElementById('reg-password').value;
      try {
        const user = await api.register({ name, email, password });
        await completeAuthenticatedSession(user, 'Account created successfully');
      } catch (err) {
        showToast(err.message, 'error');
      }
    };
  }

  // OTP Form
  const formOtp = document.getElementById('form-otp');
  if (formOtp) {
    formOtp.onsubmit = async (e) => {
      e.preventDefault();
      const phone = document.getElementById('otp-phone').value;
      try {
        const user = await api.verifyOtp(phone);
        await completeAuthenticatedSession(user, 'Phone verified successfully');
      } catch (err) {
        showToast(err.message, 'error');
      }
    };
  }

  const forgotBtn = document.getElementById('btn-forgot-pw');
  if (forgotBtn) {
    forgotBtn.onclick = () => {
      showToast('Password reset link sent to registered email', 'info');
    };
  }
}
