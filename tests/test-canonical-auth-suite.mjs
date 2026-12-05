import crypto from 'crypto';
import fs from 'fs';
import http from 'http';
import os from 'os';
import path from 'path';
import { execFileSync, spawnSync } from 'child_process';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');

function findOpenSsl() {
  const candidates = [
    'openssl',
    'C:\\Program Files\\Git\\usr\\bin\\openssl.exe',
    'C:\\Program Files\\Git\\mingw64\\bin\\openssl.exe'
  ];
  for (const cmd of candidates) {
    try {
      execFileSync(cmd, ['version'], { stdio: 'ignore' });
      return cmd;
    } catch (_) {}
  }
  throw new Error('OpenSSL binary not found for X.509 test certificate generation');
}

function generateTestFirebaseCertMaterial() {
  const opensslBin = findOpenSsl();
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'scriptora-fb-cert-'));
  const keyPath = path.join(tmpDir, 'test-key.pem');
  const certPath = path.join(tmpDir, 'test-cert.pem');

  execFileSync(opensslBin, [
    'req', '-x509', '-newkey', 'rsa:2048', '-nodes',
    '-keyout', keyPath,
    '-out', certPath,
    '-days', '2',
    '-subj', '/CN=scriptora-test-firebase-signer'
  ], { stdio: 'ignore' });

  const privateKeyPem = fs.readFileSync(keyPath, 'utf8');
  const certPem = fs.readFileSync(certPath, 'utf8');
  return { tmpDir, privateKeyPem, certPem };
}

const { tmpDir, privateKeyPem, certPem } = generateTestFirebaseCertMaterial();
const KID = 'scriptora-test-kid-1';

// Configure strict cryptographic test mode BEFORE importing backend server/authService
process.env.NODE_ENV = 'test';
process.env.STRICT_AUTH = 'true';
process.env.FIREBASE_PROJECT_ID = 'scriptora-1801';
process.env.JWT_SECRET = 'scriptora-canonical-test-secret-key-2026';
process.env.SCRIPTORA_TEST_FIREBASE_CERT_JSON = JSON.stringify({ [KID]: certPem });

const { server } = await import('../backend/app/server.js');
const { db } = await import('../backend/app/models/db.js');

const PORT = 8197;

function mintFirebaseIdToken({
  uid,
  email = null,
  emailVerified = false,
  phoneNumber = null,
  name = '',
  picture = '',
  signInProvider = 'google.com',
  providerSubject = null,
  audience = 'scriptora-1801',
  issuer = 'https://securetoken.google.com/scriptora-1801',
  expiresInSec = 3600,
  corruptSig = false
}) {
  const nowSec = Math.floor(Date.now() / 1000);
  const header = Buffer.from(JSON.stringify({ alg: 'RS256', kid: KID, typ: 'JWT' })).toString('base64url');

  const identities = {};
  if (signInProvider === 'google.com') {
    identities['google.com'] = [providerSubject || `google-sub-${uid}`];
    if (email) identities.email = [email];
  } else if (signInProvider === 'phone' && phoneNumber) {
    identities.phone = [phoneNumber];
  }

  const payloadObj = {
    iss: issuer,
    aud: audience,
    auth_time: nowSec - 5,
    user_id: uid,
    sub: uid,
    iat: nowSec,
    exp: nowSec + expiresInSec,
    firebase: {
      identities,
      sign_in_provider: signInProvider
    }
  };
  if (email) {
    payloadObj.email = email;
    payloadObj.email_verified = Boolean(emailVerified);
  }
  if (phoneNumber) {
    payloadObj.phone_number = phoneNumber;
  }
  if (name) payloadObj.name = name;
  if (picture) payloadObj.picture = picture;

  const payload = Buffer.from(JSON.stringify(payloadObj)).toString('base64url');
  const signingInput = `${header}.${payload}`;
  let signature = crypto.sign('sha256', Buffer.from(signingInput), privateKeyPem).toString('base64url');
  if (corruptSig) {
    signature = `${signature.slice(0, -4)}AAAA`;
  }
  return `${signingInput}.${signature}`;
}

async function requestApi(urlPath, { method = 'GET', token = null, body = null, headers = {} } = {}) {
  const reqHeaders = { ...headers };
  if (token) reqHeaders.Authorization = `Bearer ${token}`;
  if (body !== null && !reqHeaders['Content-Type']) {
    reqHeaders['Content-Type'] = 'application/json';
  }
  const res = await fetch(`http://127.0.0.1:${PORT}${urlPath}`, {
    method,
    headers: reqHeaders,
    body: body !== null ? (typeof body === 'string' ? body : JSON.stringify(body)) : undefined
  });
  const raw = await res.text();
  try {
    return { status: res.status, body: JSON.parse(raw) };
  } catch {
    return { status: res.status, body: raw };
  }
}

let passed = 0;
let failed = 0;

function assert(cond, label, detail = '') {
  if (cond) {
    passed++;
    console.log(`PASS: ${label}`);
  } else {
    failed++;
    console.error(`FAIL: ${label}${detail ? ` -> ${detail}` : ''}`);
  }
}

await new Promise(resolve => server.listen(PORT, '127.0.0.1', resolve));

try {
  // Ensure clean initial test store
  db.users = [];
  db.scripts = [];
  db.storyboards = [];
  db.storyboardShots = [];
  db.authIdentities = [];
  db.authSessions = [];
  db.identityConflicts = [];
  db.revokedTokens = {};

  // ---------------------------------------------------------------------------
  // Req 36: Email/Password permanence (10 sign-out/sign-in cycles + refresh rotation)
  // ---------------------------------------------------------------------------
  const emailReg = await requestApi('/api/auth/register', {
    method: 'POST',
    body: { name: 'Elena Vance', email: 'elena@scriptora.test', password: 'Password123!' }
  });
  assert(emailReg.status === 201 && emailReg.body?.user?.id, 'Req 36: Email register succeeds with canonical ID');
  const elenaId = emailReg.body.user.id;
  let elenaToken = emailReg.body.user.token;
  let elenaRefresh = emailReg.body.user.refreshToken;
  assert(elenaId.startsWith('user_') && Boolean(elenaToken) && Boolean(elenaRefresh), 'Req 36: Canonical user_ ID, JWT, and refreshToken issued');

  const elenaScript = await requestApi('/api/scripts', {
    method: 'POST',
    token: elenaToken,
    body: { title: 'Elena Permanent Opus', genre: 'Sci-Fi' }
  });
  assert(elenaScript.status === 201 && elenaScript.body?.script?.ownerId === elenaId, 'Req 36: Script created under canonical Elena ID');
  const elenaScriptId = elenaScript.body.script.id;

  const chgPw = await requestApi('/api/auth/password', {
    method: 'POST',
    token: elenaToken,
    body: { currentPassword: 'Password123!', newPassword: 'Password456!' }
  });
  assert(chgPw.status === 200, 'Req 36: Authenticated password change succeeds');

  let emailCyclesOk = true;
  for (let i = 0; i < 10; i++) {
    await requestApi('/api/auth/logout', { method: 'POST', token: elenaToken, body: { refreshToken: elenaRefresh } });
    const loginRes = await requestApi('/api/auth/login', {
      method: 'POST',
      body: { email: 'elena@scriptora.test', password: 'Password456!' }
    });
    if (loginRes.status !== 200 || loginRes.body?.user?.id !== elenaId) {
      emailCyclesOk = false;
      break;
    }
    const prevRefresh = loginRes.body.user.refreshToken;
    const refreshRes = await requestApi('/api/auth/refresh', {
      method: 'POST',
      body: { refreshToken: prevRefresh }
    });
    if (refreshRes.status !== 200 || refreshRes.body?.user?.id !== elenaId) {
      emailCyclesOk = false;
      break;
    }
    // Reusing rotated refresh token must fail closed
    const reuseRes = await requestApi('/api/auth/refresh', {
      method: 'POST',
      body: { refreshToken: prevRefresh }
    });
    if (reuseRes.status !== 401) {
      emailCyclesOk = false;
      break;
    }
    elenaToken = refreshRes.body.user.token;
    elenaRefresh = refreshRes.body.user.refreshToken;

    const listRes = await requestApi('/api/scripts', { token: elenaToken });
    if (listRes.status !== 200 || !listRes.body.scripts.some(s => s.id === elenaScriptId)) {
      emailCyclesOk = false;
      break;
    }
  }
  assert(emailCyclesOk, 'Req 36: 10 Email/Password sign-out/sign-in + refresh-rotation cycles preserve canonical ID & script');
  assert(db.users.filter(u => u.email === 'elena@scriptora.test').length === 1, 'Req 36: Zero duplicate accounts created across 10 cycles');

  // ---------------------------------------------------------------------------
  // Req 37: Google Sign-In permanence across 10 cycles & 2 devices + strict sig check
  // ---------------------------------------------------------------------------
  const unsignedGoogleRes = await requestApi('/api/auth/google', {
    method: 'POST',
    body: { email: 'spoof@gmail.com', name: 'Spoofer', googleId: 'fake-123' }
  });
  assert(unsignedGoogleRes.status === 401, 'Req 37: Unsigned client Google payload rejected in STRICT_AUTH mode (401)');

  const tamperedGoogleTok = mintFirebaseIdToken({
    uid: 'fb-marcus-uid',
    email: 'marcus.google@gmail.com',
    emailVerified: true,
    signInProvider: 'google.com',
    providerSubject: 'google-sub-marcus-999',
    corruptSig: true
  });
  const tamperedRes = await requestApi('/api/auth/google', {
    method: 'POST',
    body: { firebaseToken: tamperedGoogleTok }
  });
  assert(tamperedRes.status === 401, 'Req 37: Tampered RS256 Firebase Google signature rejected (401)');

  const marcusGoogleToken1 = mintFirebaseIdToken({
    uid: 'fb-marcus-uid',
    email: 'marcus.google@gmail.com',
    emailVerified: true,
    name: 'Marcus Google',
    signInProvider: 'google.com',
    providerSubject: 'google-sub-marcus-999'
  });
  const marcusReg = await requestApi('/api/auth/google', {
    method: 'POST',
    headers: { 'User-Agent': 'Device-A-Desktop' },
    body: { firebaseToken: marcusGoogleToken1 }
  });
  assert(marcusReg.status === 200 && marcusReg.body?.user?.id, 'Req 37: Verified RS256 Google Sign-Up creates canonical user');
  const marcusId = marcusReg.body.user.id;
  let marcusSessionJwt = marcusReg.body.user.token;
  let marcusRefresh = marcusReg.body.user.refreshToken;

  const marcusScript = await requestApi('/api/scripts', {
    method: 'POST',
    token: marcusSessionJwt,
    body: { title: 'Marcus Google Noir', genre: 'Noir' }
  });
  assert(marcusScript.status === 201, 'Req 37: Script created for Google user');
  const marcusScriptId = marcusScript.body.script.id;

  let googleCyclesOk = true;
  for (let i = 0; i < 10; i++) {
    await requestApi('/api/auth/logout', { method: 'POST', token: marcusSessionJwt, body: { refreshToken: marcusRefresh } });
    const freshGoogleIdToken = mintFirebaseIdToken({
      uid: 'fb-marcus-uid',
      email: 'marcus.google@gmail.com',
      emailVerified: true,
      name: 'Marcus Google',
      signInProvider: 'google.com',
      providerSubject: 'google-sub-marcus-999'
    });
    const deviceHeader = i % 2 === 0 ? 'Device-A-Desktop' : 'Device-B-Mobile';
    const gLogin = await requestApi('/api/auth/google', {
      method: 'POST',
      headers: { 'User-Agent': deviceHeader },
      body: { firebaseToken: freshGoogleIdToken }
    });
    if (gLogin.status !== 200 || gLogin.body?.user?.id !== marcusId) {
      googleCyclesOk = false;
      break;
    }
    marcusSessionJwt = gLogin.body.user.token;
    marcusRefresh = gLogin.body.user.refreshToken;
    const gScripts = await requestApi('/api/scripts', { token: marcusSessionJwt });
    if (gScripts.status !== 200 || !gScripts.body.scripts.some(s => s.id === marcusScriptId)) {
      googleCyclesOk = false;
      break;
    }
  }
  assert(googleCyclesOk, 'Req 37: 10 Google sign-out/sign-in cycles across 2 devices retrieve exact same canonical ID & script');
  assert(db.users.filter(u => u.email === 'marcus.google@gmail.com').length === 1, 'Req 37: Zero duplicate Google accounts');

  // ---------------------------------------------------------------------------
  // Req 38: Existing Email/Password + Google -> NO silent merge, explicit link
  // ---------------------------------------------------------------------------
  const mayaReg = await requestApi('/api/auth/register', {
    method: 'POST',
    body: { name: 'Maya Password', email: 'maya@example.com', password: 'MayaSecret77!' }
  });
  const mayaId = mayaReg.body.user.id;
  const mayaJwt = mayaReg.body.user.token;
  await requestApi('/api/scripts', {
    method: 'POST',
    token: mayaJwt,
    body: { title: 'Maya Original Draft', genre: 'Drama' }
  });

  const mayaGoogleFbToken = mintFirebaseIdToken({
    uid: 'fb-maya-google-uid',
    email: 'maya@example.com',
    emailVerified: true,
    name: 'Maya Google',
    signInProvider: 'google.com',
    providerSubject: 'google-sub-maya-555'
  });

  const collideRes = await requestApi('/api/auth/google', {
    method: 'POST',
    body: { firebaseToken: mayaGoogleFbToken }
  });
  assert(
    collideRes.status === 409 && collideRes.body?.code === 'ACCOUNT_LINK_REQUIRED' && Boolean(collideRes.body?.pendingLinkToken),
    'Req 38: Google login matching unlinked Email/Password account returns 409 ACCOUNT_LINK_REQUIRED (no silent merge)'
  );

  const wrongLinkRes = await requestApi('/api/auth/link/complete', {
    method: 'POST',
    body: { pendingLinkToken: collideRes.body.pendingLinkToken, password: 'WrongPassword!' }
  });
  assert(wrongLinkRes.status === 401, 'Req 38: Pending Google link rejects incorrect password (401)');

  const linkDoneRes = await requestApi('/api/auth/link/complete', {
    method: 'POST',
    body: { pendingLinkToken: collideRes.body.pendingLinkToken, password: 'MayaSecret77!' }
  });
  assert(linkDoneRes.status === 200 && linkDoneRes.body?.user?.id === mayaId, 'Req 38: Explicit link preserves original canonical ID');

  const mayaViaGoogleAfterLink = await requestApi('/api/auth/google', {
    method: 'POST',
    body: { firebaseToken: mayaGoogleFbToken }
  });
  assert(mayaViaGoogleAfterLink.status === 200 && mayaViaGoogleAfterLink.body?.user?.id === mayaId, 'Req 38: Linked Google login retrieves exact same canonical account & workspace');
  const mayaScriptsRes = await requestApi('/api/scripts', { token: mayaViaGoogleAfterLink.body.user.token });
  assert(mayaScriptsRes.body.scripts.some(s => s.title === 'Maya Original Draft'), 'Req 38: Linked Google session accesses original password account script');

  // ---------------------------------------------------------------------------
  // Req 39: Firebase Phone OTP (+91 E.164, phone-only null email, returning retrieval)
  // ---------------------------------------------------------------------------
  const unverifiedOtp = await requestApi('/api/auth/otp', {
    method: 'POST',
    body: { phone: '9876543210' }
  });
  assert(unverifiedOtp.status === 401, 'Req 39: Unverified Phone OTP without Firebase ID token fails closed (401)');

  const kabirPhoneFbToken = mintFirebaseIdToken({
    uid: 'fb-kabir-phone-uid',
    phoneNumber: '+919876543210',
    signInProvider: 'phone',
    name: 'Kabir Phone'
  });
  const kabirReg = await requestApi('/api/auth/otp', {
    method: 'POST',
    body: { firebaseToken: kabirPhoneFbToken, phone: '9876543210', name: 'Kabir Phone' }
  });
  assert(
    kabirReg.status === 200 &&
    kabirReg.body?.user?.id?.startsWith('user_') &&
    kabirReg.body?.user?.phone === '+919876543210' &&
    kabirReg.body?.user?.email === null,
    'Req 39: Verified Phone OTP creates phone-only account (+91 E.164 normalized, email=null)'
  );
  const kabirId = kabirReg.body.user.id;
  let kabirJwt = kabirReg.body.user.token;

  const kabirScript = await requestApi('/api/scripts', {
    method: 'POST',
    token: kabirJwt,
    body: { title: 'Mumbai Monsoon', genre: 'Thriller' }
  });
  assert(kabirScript.status === 201, 'Req 39: Script created under phone-only canonical ID');

  // Return via formatted phone + fresh token
  const kabirPhoneFbToken2 = mintFirebaseIdToken({
    uid: 'fb-kabir-phone-uid',
    phoneNumber: '+919876543210',
    signInProvider: 'phone'
  });
  const kabirReturn = await requestApi('/api/auth/otp', {
    method: 'POST',
    body: { firebaseToken: kabirPhoneFbToken2, phone: '+91 98765 43210' }
  });
  assert(kabirReturn.status === 200 && kabirReturn.body?.user?.id === kabirId, 'Req 39: Returning Phone OTP login resolves same canonical ID');
  const kabirScripts = await requestApi('/api/scripts', { token: kabirReturn.body.user.token });
  assert(kabirScripts.body.scripts.some(s => s.title === 'Mumbai Monsoon'), 'Req 39: Returning Phone OTP session restores original script');

  // ---------------------------------------------------------------------------
  // Req 40: Multi-provider connections, cross-account 409 blocking, verified reset
  // ---------------------------------------------------------------------------
  // Link Kabir's Google & Password to Kabir's canonical account, OR Elena links Phone
  const elenaPhoneFbToken = mintFirebaseIdToken({
    uid: 'fb-elena-phone-uid',
    phoneNumber: '+919111222333',
    signInProvider: 'phone'
  });
  const elenaLinkPhone = await requestApi('/api/auth/link/phone', {
    method: 'POST',
    token: elenaToken,
    body: { firebaseToken: elenaPhoneFbToken }
  });
  assert(elenaLinkPhone.status === 200 && elenaLinkPhone.body?.connections?.some(c => c.provider === 'phone'), 'Req 40: Email user links Phone OTP provider');

  // Cross-account link collision must fail 409 (Marcus tries linking Kabir's phone)
  const crossPhoneCollision = await requestApi('/api/auth/link/phone', {
    method: 'POST',
    token: marcusSessionJwt,
    body: { firebaseToken: kabirPhoneFbToken2 }
  });
  assert(crossPhoneCollision.status === 409, 'Req 40: Linking Phone already owned by User C onto User B rejected with 409');

  // Phone-only Kabir adds Email+Password credentials
  const kabirLinkPw = await requestApi('/api/auth/link/password', {
    method: 'POST',
    token: kabirReturn.body.user.token,
    body: { email: 'kabir@scriptora.test', password: 'KabirPassword99!' }
  });
  assert(kabirLinkPw.status === 200 && kabirLinkPw.body?.user?.id === kabirId, 'Req 40: Phone-only account links Email/Password under same canonical ID');

  // Linked identity password recovery for Maya using her linked Google token
  const oldMayaJwt = mayaViaGoogleAfterLink.body.user.token;
  const resetRes = await requestApi('/api/auth/password-reset/verified', {
    method: 'POST',
    body: {
      email: 'maya@example.com',
      firebaseToken: mayaGoogleFbToken,
      newPassword: 'MayaResetPassword88!'
    }
  });
  assert(resetRes.status === 200 && resetRes.body?.user?.id === mayaId && Boolean(resetRes.body?.user?.token), 'Req 40: Verified linked-identity password reset succeeds & issues new session');

  const oldMayaMe = await requestApi('/api/auth/me', { token: oldMayaJwt });
  const oldMayaConn = await requestApi('/api/auth/connections', { token: oldMayaJwt });
  assert(oldMayaMe.body?.user === null && oldMayaConn.status === 401, 'Req 40: Password reset revokes all prior active JWT sessions immediately');

  const mayaNewPwLogin = await requestApi('/api/auth/login', {
    method: 'POST',
    body: { email: 'maya@example.com', password: 'MayaResetPassword88!' }
  });
  assert(mayaNewPwLogin.status === 200 && mayaNewPwLogin.body?.user?.id === mayaId, 'Req 40: Login with newly reset password succeeds');

  // ---------------------------------------------------------------------------
  // Req 41: Strict 3-User Isolation
  // ---------------------------------------------------------------------------
  const kabirLoginJwt = kabirReturn.body.user.token;
  const listElena = await requestApi('/api/scripts', { token: elenaToken });
  const listMarcus = await requestApi('/api/scripts', { token: marcusSessionJwt });
  const listKabir = await requestApi('/api/scripts', { token: kabirLoginJwt });

  assert(
    !listElena.body.scripts.some(s => s.id === marcusScriptId || s.id === kabirScript.body.script.id),
    'Req 41: Elena cannot list Marcus or Kabir scripts'
  );
  assert(
    !listMarcus.body.scripts.some(s => s.id === elenaScriptId || s.id === kabirScript.body.script.id),
    'Req 41: Marcus cannot list Elena or Kabir scripts'
  );
  assert(
    !listKabir.body.scripts.some(s => s.id === elenaScriptId || s.id === marcusScriptId),
    'Req 41: Kabir cannot list Elena or Marcus scripts'
  );
  const forbiddenCrossRead = await requestApi(`/api/scripts/${elenaScriptId}`, { token: kabirLoginJwt });
  assert(forbiddenCrossRead.status === 403, 'Req 41: Cross-user direct GET /api/scripts/:id returns 403 Forbidden');

  // ---------------------------------------------------------------------------
  // Req 42: Logout-All revocation, Account Deletion, Fail-Closed Production Check
  // ---------------------------------------------------------------------------
  const logoutAllRes = await requestApi('/api/auth/logout-all', { method: 'POST', token: elenaToken });
  assert(logoutAllRes.status === 200, 'Req 42: POST /api/auth/logout-all succeeds');
  const elenaMeAfterLogoutAll = await requestApi('/api/auth/me', { token: elenaToken });
  const elenaScriptsAfterLogoutAll = await requestApi('/api/scripts', { token: elenaToken });
  assert(elenaMeAfterLogoutAll.body?.user === null && elenaScriptsAfterLogoutAll.status === 401, 'Req 42: Logout-all immediately revokes active JWT (401)');

  const deleteKabirMissingPhrase = await requestApi('/api/auth/account', {
    method: 'DELETE',
    token: kabirLoginJwt
  });
  assert(deleteKabirMissingPhrase.status === 400, 'Req 42: Account deletion rejects missing confirmation phrase (400)');

  const deleteKabir = await requestApi('/api/auth/account', {
    method: 'DELETE',
    token: kabirLoginJwt,
    body: { confirmation: 'DELETE MY ACCOUNT' }
  });
  assert(deleteKabir.status === 200, 'Req 42: Account deletion removes canonical user', `status=${deleteKabir.status} body=${JSON.stringify(deleteKabir.body)}`);
  const kabirMeAfterDelete = await requestApi('/api/auth/me', { token: kabirLoginJwt });
  const kabirScriptsAfterDelete = await requestApi('/api/scripts', { token: kabirLoginJwt });
  assert(kabirMeAfterDelete.body?.user === null && kabirScriptsAfterDelete.status === 401, 'Req 42: Deleted user JWT immediately returns 401');

  // Production fail-closed verification in isolated subprocess with NO Supabase/Postgres configured
  const failClosedProbe = spawnSync(process.execPath, [
    '--input-type=module',
    '-e',
    `
      import { ensureDbReady } from './backend/app/models/db.js';
      try {
        await ensureDbReady();
        console.log('UNEXPECTED_PASS');
        process.exit(0);
      } catch (err) {
        console.log('FAIL_CLOSED:' + err.message);
        process.exit(42);
      }
    `
  ], {
    cwd: ROOT_DIR,
    env: {
      PATH: process.env.PATH,
      NODE_ENV: 'production'
    },
    encoding: 'utf8'
  });
  assert(
    failClosedProbe.status === 42 && (failClosedProbe.stdout || '').includes('FAIL_CLOSED:'),
    'Req 42: NODE_ENV=production fails closed when durable persistence env vars are missing',
    `status=${failClosedProbe.status} stdout=${failClosedProbe.stdout} stderr=${failClosedProbe.stderr}`
  );

} finally {
  await new Promise(resolve => server.close(resolve));
  try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch (_) {}
}

console.log(`\nCanonical Auth Verification Summary: ${passed} passed, ${failed} failed`);
if (failed > 0) {
  process.exit(1);
}
