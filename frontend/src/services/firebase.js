// Firebase Configuration and Authentication Helper for SCRIPTORA
// Unified Google Authentication (Popup + Mobile Redirect Fallback) and Real Mobile OTP (RecaptchaVerifier + SMS)

let auth = null;
let googleProvider = null;
let isFirebaseConfigured = false;
let activeRecaptchaVerifier = null;
let activePhoneConfirmation = null;

const env = (typeof import.meta !== 'undefined' && import.meta.env)
  ? import.meta.env
  : (typeof process !== 'undefined' && process.env ? process.env : {});

const firebaseConfig = {
  apiKey: env.VITE_FIREBASE_API_KEY || env.FIREBASE_API_KEY || "AIzaSyBP-A_C-stn7hDu8GEvrJ-CsarTAKOBkrc",
  authDomain: env.VITE_FIREBASE_AUTH_DOMAIN || "scriptora-1801.firebaseapp.com",
  projectId: env.VITE_FIREBASE_PROJECT_ID || env.VITE_GOOGLE_PROJECT_ID || "scriptora-1801",
  databaseURL: env.VITE_FIREBASE_DATABASE_URL || "https://scriptora-1801-default-rtdb.firebaseio.com",
  storageBucket: env.VITE_FIREBASE_STORAGE_BUCKET || "scriptora-1801.firebasestorage.app",
  messagingSenderId: env.VITE_FIREBASE_MESSAGING_SENDER_ID || "971249636867",
  appId: env.VITE_FIREBASE_APP_ID || "1:971249636867:web:2a11f1738592a3020b6036",
  measurementId: env.VITE_FIREBASE_MEASUREMENT_ID || "G-8PM7S7F91C"
};

export function normalizePhoneToE164(countryCode = '+91', rawInput = '') {
  const raw = String(rawInput || '').trim().replace(/[\s().-]/g, '');
  if (!raw) return null;

  let candidate = '';
  if (raw.startsWith('+')) {
    candidate = `+${raw.slice(1).replace(/\D/g, '')}`;
  } else {
    const digits = raw.replace(/\D/g, '');
    if (!digits) return null;
    const prefix = String(countryCode || '+91').trim();
    if (prefix === 'other') {
      candidate = `+${digits}`;
    } else {
      const cleanPrefix = prefix.startsWith('+') ? prefix : `+${prefix.replace(/\D/g, '')}`;
      // Strip leading 0 for local mobile format (e.g. 09876543210 in India)
      const nationalDigits = digits.startsWith('0') && digits.length >= 10 ? digits.slice(1) : digits;
      candidate = `${cleanPrefix}${nationalDigits}`;
    }
  }

  if (!/^\+[1-9]\d{6,14}$/.test(candidate)) {
    return null;
  }
  return candidate;
}

export function mapFirebaseAuthError(err) {
  const code = err?.code || '';
  switch (code) {
    case 'auth/popup-closed-by-user':
    case 'auth/cancelled-popup-request':
      return 'Sign-in popup was closed before finishing. Please try again.';
    case 'auth/popup-blocked':
      return 'Sign-in popup was blocked by your browser. Redirecting to Google Sign-In...';
    case 'auth/network-request-failed':
      return 'Network connection interrupted. Please check your internet connection and retry.';
    case 'auth/invalid-phone-number':
    case 'auth/missing-phone-number':
      return 'Please enter a valid mobile number with country code (e.g. +91 98765 43210).';
    case 'auth/too-many-requests':
      return 'Too many verification attempts. Please wait a few minutes before requesting another OTP.';
    case 'auth/quota-exceeded':
      return 'SMS verification quota exceeded temporarily. Please try again later or use Google/Email Sign-In.';
    case 'auth/invalid-verification-code':
      return 'Incorrect 6-digit verification code. Please check your SMS and try again.';
    case 'auth/code-expired':
    case 'auth/session-expired':
      return 'Verification code expired. Request a new OTP code to continue.';
    case 'auth/captcha-check-failed':
      return 'reCAPTCHA check failed. Please complete the security challenge again.';
    case 'auth/unauthorized-domain':
      return 'This domain is not authorized in Firebase Authentication Console yet.';
    case 'auth/operation-not-allowed':
      return 'This sign-in provider is not enabled in Firebase Authentication Console yet.';
    default:
      return err?.message || 'Authentication request failed. Please try again.';
  }
}

export async function getFirebaseAuth() {
  if (auth) return { auth, googleProvider };

  try {
    const { initializeApp, getApps } = await import('firebase/app');
    const { getAuth, GoogleAuthProvider } = await import('firebase/auth');

    const app = getApps().length === 0 ? initializeApp(firebaseConfig) : getApps()[0];
    auth = getAuth(app);
    googleProvider = new GoogleAuthProvider();
    googleProvider.addScope('email');
    googleProvider.addScope('profile');
    googleProvider.setCustomParameters({ prompt: 'select_account' });
    isFirebaseConfigured = true;
    return { auth, googleProvider };
  } catch (err) {
    console.warn('Firebase initialization warning:', err?.message || err);
    return null;
  }
}

function shouldPreferRedirectAuth() {
  if (typeof navigator === 'undefined') return false;
  return /Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent || '');
}

/**
 * Unified Firebase Google Sign-In: popup on desktop with automatic mobile/popup-blocked redirect fallback.
 */
export async function signInWithGoogleFirebase(options = {}) {
  const fb = await getFirebaseAuth();
  if (!fb) throw new Error('Firebase Auth is unavailable.');

  if (options.loginHint) {
    fb.googleProvider.setCustomParameters({ prompt: 'select_account', login_hint: options.loginHint });
  } else {
    fb.googleProvider.setCustomParameters({ prompt: 'select_account' });
  }

  const { signInWithPopup, signInWithRedirect } = await import('firebase/auth');

  if (options.forceRedirect || (options.allowRedirectFallback !== false && shouldPreferRedirectAuth() && !options.preferPopup)) {
    try {
      const result = await signInWithPopup(fb.auth, fb.googleProvider);
      const idToken = await result.user.getIdToken(true);
      return { user: result.user, idToken };
    } catch (err) {
      if (err?.code === 'auth/popup-blocked' || err?.code === 'auth/operation-not-supported-in-this-browser') {
        await signInWithRedirect(fb.auth, fb.googleProvider);
        return { redirected: true };
      }
      throw Object.assign(new Error(mapFirebaseAuthError(err)), { code: err?.code, raw: err });
    }
  }

  try {
    const result = await signInWithPopup(fb.auth, fb.googleProvider);
    const idToken = await result.user.getIdToken(true);
    return { user: result.user, idToken };
  } catch (err) {
    if ((err?.code === 'auth/popup-blocked' || err?.code === 'auth/operation-not-supported-in-this-browser') && options.allowRedirectFallback !== false) {
      await signInWithRedirect(fb.auth, fb.googleProvider);
      return { redirected: true };
    }
    throw Object.assign(new Error(mapFirebaseAuthError(err)), { code: err?.code, raw: err });
  }
}

/**
 * Completes Firebase Google signInWithRedirect if returning from a redirect flow.
 */
export async function consumeFirebaseGoogleRedirectResult() {
  const fb = await getFirebaseAuth();
  if (!fb) return null;
  try {
    const { getRedirectResult } = await import('firebase/auth');
    const res = await getRedirectResult(fb.auth);
    if (res && res.user) {
      const idToken = await res.user.getIdToken(true);
      return { user: res.user, idToken };
    }
    return null;
  } catch (err) {
    throw Object.assign(new Error(mapFirebaseAuthError(err)), { code: err?.code, raw: err });
  }
}

/**
 * Cleanly disposes any active reCAPTCHA instance & clears its container DOM.
 */
export function clearPhoneRecaptcha(containerId = 'recaptcha-container') {
  if (activeRecaptchaVerifier) {
    try {
      activeRecaptchaVerifier.clear();
    } catch (_) {}
    activeRecaptchaVerifier = null;
  }
  activePhoneConfirmation = null;
  if (typeof document !== 'undefined' && containerId) {
    const el = document.getElementById(containerId);
    if (el) el.innerHTML = '';
  }
}

/**
 * Stage 1: Render Firebase RecaptchaVerifier & trigger real SMS verification via signInWithPhoneNumber.
 */
export async function sendFirebasePhoneOtp(e164Phone, containerId = 'recaptcha-container') {
  const cleanPhone = normalizePhoneToE164('other', e164Phone);
  if (!cleanPhone) {
    throw new Error('Please enter a valid mobile number in international format (e.g. +91 9876543210).');
  }

  const fb = await getFirebaseAuth();
  if (!fb) {
    throw new Error('Firebase Phone Authentication failed to initialize.');
  }

  const containerEl = typeof document !== 'undefined' ? document.getElementById(containerId) : null;
  if (!containerEl) {
    throw new Error('Security reCAPTCHA container not found on page.');
  }

  // Always start with a clean reCAPTCHA instance to avoid stale widget IDs
  clearPhoneRecaptcha(containerId);

  const { RecaptchaVerifier, signInWithPhoneNumber } = await import('firebase/auth');
  try {
    activeRecaptchaVerifier = new RecaptchaVerifier(fb.auth, containerId, {
      size: 'normal',
      'expired-callback': () => {
        clearPhoneRecaptcha(containerId);
      }
    });

    await activeRecaptchaVerifier.render();
    const confirmationResult = await signInWithPhoneNumber(fb.auth, cleanPhone, activeRecaptchaVerifier);
    activePhoneConfirmation = confirmationResult;
    return { confirmationResult, phoneNumber: cleanPhone };
  } catch (err) {
    clearPhoneRecaptcha(containerId);
    throw Object.assign(new Error(mapFirebaseAuthError(err)), { code: err?.code, raw: err });
  }
}

/**
 * Stage 2: Verify the user-entered 6-digit SMS code via ConfirmationResult.confirm() & return Firebase ID Token.
 */
export async function confirmFirebasePhoneOtp(code, confirmationResultOverride = null) {
  const targetConfirmation = confirmationResultOverride || activePhoneConfirmation;
  if (!targetConfirmation) {
    throw new Error('OTP session expired or not initialized. Please request a new code.');
  }
  const cleanCode = String(code || '').trim().replace(/\D/g, '');
  if (!/^\d{6}$/.test(cleanCode)) {
    throw new Error('Please enter the valid 6-digit OTP code sent to your mobile number.');
  }

  try {
    const credential = await targetConfirmation.confirm(cleanCode);
    const firebaseUser = credential.user;
    const idToken = await firebaseUser.getIdToken(true);
    return {
      firebaseUser,
      idToken,
      phoneNumber: firebaseUser.phoneNumber || null
    };
  } catch (err) {
    throw Object.assign(new Error(mapFirebaseAuthError(err)), { code: err?.code, raw: err });
  }
}

export async function signOutFirebase() {
  clearPhoneRecaptcha();
  if (!auth) {
    try {
      const fb = await getFirebaseAuth();
      auth = fb?.auth || null;
    } catch (_) {}
  }
  if (!auth) return;
  try {
    const { signOut } = await import('firebase/auth');
    await signOut(auth);
  } catch (err) {
    console.info('Firebase signOut skipped:', err?.message || err);
  }
}

export { firebaseConfig, isFirebaseConfigured };
