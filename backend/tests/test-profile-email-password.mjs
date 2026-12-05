import assert from 'assert';
import crypto from 'crypto';
import fs from 'fs';
import http from 'http';
import os from 'os';
import path from 'path';
import { execFileSync } from 'child_process';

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
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'scriptora-profile-cert-'));
  const keyPath = path.join(tmpDir, 'test-key.pem');
  const certPath = fs.join ? null : path.join(tmpDir, 'test-cert.pem');
  execFileSync(opensslBin, [
    'req', '-x509', '-newkey', 'rsa:2048', '-nodes',
    '-keyout', keyPath,
    '-out', certPath,
    '-days', '2',
    '-subj', '/CN=scriptora-test-profile-signer'
  ], { stdio: 'ignore' });
  return {
    tmpDir,
    privateKeyPem: fs.readFileSync(keyPath, 'utf8'),
    certPem: fs.readFileSync(certPath, 'utf8')
  };
}

const { tmpDir, privateKeyPem, certPem } = generateTestFirebaseCertMaterial();
const KID = 'scriptora-profile-kid-1';
process.env.NODE_ENV = 'test';
process.env.FIREBASE_PROJECT_ID = 'scriptora-1801';
process.env.SCRIPTORA_TEST_FIREBASE_CERT_JSON = JSON.stringify({ [KID]: certPem });

const { server } = await import('../app/server.js');
const { db, resetInMemoryDb } = await import('../app/models/db.js');
const authService = await import('../app/auth/authService.js');

function mintFirebaseToken({
  uid,
  email = null,
  emailVerified = false,
  phoneNumber = null,
  name = '',
  signInProvider = 'google.com',
  providerSubject = null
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
    iss: 'https://securetoken.google.com/scriptora-1801',
    aud: 'scriptora-1801',
    auth_time: nowSec - 5,
    user_id: uid,
    sub: uid,
    iat: nowSec,
    exp: nowSec + 3600,
    firebase: {
      identities,
      sign_in_provider: signInProvider
    }
  };
  if (email) {
    payloadObj.email = email;
    payloadObj.email_verified = Boolean(emailVerified);
  }
  if (phoneNumber) payloadObj.phone_number = phoneNumber;
  if (name) payloadObj.name = name;
  const payload = Buffer.from(JSON.stringify(payloadObj)).toString('base64url');
  const signingInput = `${header}.${payload}`;
  const sig = crypto.sign('sha256', Buffer.from(signingInput), privateKeyPem).toString('base64url');
  return `${signingInput}.${sig}`;
}

let baseUrl = '';

function request(urlPath, { method = 'GET', body = null, token = null } = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request(`${baseUrl}${urlPath}`, {
      method,
      headers: {
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
        ...(body ? { 'Content-Type': 'application/json' } : {})
      }
    }, (res) => {
      let data = '';
      res.on('data', chunk => { data += chunk; });
      res.on('end', () => {
        try {
          resolve({ status: res.statusCode, body: data ? JSON.parse(data) : {} });
        } catch {
          resolve({ status: res.statusCode, body: data });
        }
      });
    });
    req.on('error', reject);
    if (body) req.write(JSON.stringify(body));
    req.end();
  });
}

async function runTests() {
  resetInMemoryDb();
  const listener = server.listen(0, '127.0.0.1');
  await new Promise(resolve => listener.once('listening', resolve));
  const addr = listener.address();
  baseUrl = `http://127.0.0.1:${addr.port}/api`;

  try {
    console.log('1. Creating Email+Password account (no Google linked) and Google-linked account...');
    const regA = await request('/auth/register', {
      method: 'POST',
      body: { name: 'Elena Writer', email: 'elena.writer@scriptora.studio', password: 'OldPassword1!' }
    });
    assert.strictEqual(regA.status, 201);
    const idA = regA.body.user.id;
    const tokenA = regA.body.user.token;

    const googleRes = await request('/auth/google', {
      method: 'POST',
      body: {
        idToken: mintFirebaseToken({
          uid: 'fb_uid_google_1',
          providerSubject: 'google_sub_1',
          email: 'dir.google@gmail.com',
          emailVerified: true,
          name: 'Director Google'
        })
      }
    });
    assert.strictEqual(googleRes.status, 200);
    const googleUserId = googleRes.body.user.id;
    const googleSessionToken = googleRes.body.user.token;

    // Create screenplay owned by Google user
    const scriptRes = await request('/scripts', {
      method: 'POST',
      token: googleSessionToken,
      body: { title: 'Immutable Email Script' }
    });
    assert.strictEqual(scriptRes.status, 201);
    const scriptId = scriptRes.body.script.id;

    console.log('2. Ensuring PUT /profile cannot modify canonical email...');
    const putProf = await request('/profile', {
      method: 'PUT',
      token: tokenA,
      body: { name: 'Elena Director', email: 'spoof@scriptora.studio' }
    });
    assert.strictEqual(putProf.status, 200);
    assert.strictEqual(putProf.body.profile.email, 'elena.writer@scriptora.studio');

    console.log('3. Ensuring old /auth/email-change/* endpoints are completely removed...');
    const reqRemoved = await request('/auth/email-change/request', {
      method: 'POST',
      token: tokenA,
      body: { newEmail: 'spoof2@scriptora.studio', currentPassword: 'OldPassword1!' }
    });
    assert.strictEqual(reqRemoved.status, 404);

    const confirmRemoved = await request('/auth/email-change/confirm', {
      method: 'POST',
      token: tokenA,
      body: { verificationCode: '123456' }
    });
    assert.strictEqual(confirmRemoved.status, 404);

    console.log('4. Rejecting Google verification for user without linked Google account (never silently links)...');
    const unrelatedGoogleToken = mintFirebaseToken({
      uid: 'fb_uid_unrelated_99',
      providerSubject: 'google_sub_unrelated_99',
      email: 'stranger@gmail.com',
      emailVerified: true,
      name: 'Stranger'
    });
    const unlinkedVerify = await request('/auth/verify/google', {
      method: 'POST',
      token: tokenA,
      body: { firebaseToken: unrelatedGoogleToken }
    });
    assert.strictEqual(unlinkedVerify.status, 400);
    assert.strictEqual(unlinkedVerify.body.code, 'GOOGLE_NOT_LINKED');
    assert.strictEqual(db.users.length, 2, 'No new account created');
    assert.strictEqual(
      db.authIdentities.filter(i => i.userId === idA && i.provider === 'google').length,
      0,
      'Unrelated Google account was NOT silently linked'
    );

    console.log('5. Rejecting mismatched Google account when user already has a linked Google identity...');
    const mismatchVerify = await request('/auth/verify/google', {
      method: 'POST',
      token: googleSessionToken,
      body: { firebaseToken: unrelatedGoogleToken }
    });
    assert.strictEqual(mismatchVerify.status, 403);
    assert.strictEqual(mismatchVerify.body.code, 'GOOGLE_ACCOUNT_MISMATCH');
    assert.strictEqual(db.users.length, 2, 'No new account created on mismatch');

    console.log('6. Rejecting non-Google Firebase token (Phone OTP) on /auth/verify/google...');
    const phoneTokenSample = mintFirebaseToken({
      uid: 'fb_uid_google_1',
      phoneNumber: '+15551112222',
      signInProvider: 'phone'
    });
    const wrongProviderVerify = await request('/auth/verify/google', {
      method: 'POST',
      token: googleSessionToken,
      body: { firebaseToken: phoneTokenSample }
    });
    assert.strictEqual(wrongProviderVerify.status, 401);

    console.log('7. Succeeding on matching linked Google account while preserving ID, email, scripts & session...');
    const freshLinkedGoogleToken = mintFirebaseToken({
      uid: 'fb_uid_google_1',
      providerSubject: 'google_sub_1',
      email: 'dir.google@gmail.com',
      emailVerified: true,
      name: 'Director Google'
    });
    const okVerify = await request('/auth/verify/google', {
      method: 'POST',
      token: googleSessionToken,
      body: { firebaseToken: freshLinkedGoogleToken }
    });
    assert.strictEqual(okVerify.status, 200);
    assert.strictEqual(okVerify.body.verified, true);
    assert.strictEqual(okVerify.body.provider, 'google');
    assert.strictEqual(okVerify.body.email, 'dir.google@gmail.com');

    // Verify user remains signed in with exact same canonical ID, immutable email, and scripts intact
    const meAfter = await request('/auth/me', { token: googleSessionToken });
    assert.strictEqual(meAfter.status, 200);
    assert.strictEqual(meAfter.body.user.id, googleUserId);
    assert.strictEqual(meAfter.body.user.email, 'dir.google@gmail.com');

    const scriptsAfter = await request('/scripts', { token: googleSessionToken });
    assert.strictEqual(scriptsAfter.status, 200);
    assert.strictEqual(scriptsAfter.body.scripts.length, 1);
    assert.strictEqual(scriptsAfter.body.scripts[0].id, scriptId);

    console.log('8. Verifying Change Password & Set Password continue working cleanly...');
    const badPwChg = await request('/auth/password', {
      method: 'POST',
      token: tokenA,
      body: { currentPassword: 'Wrong', newPassword: 'NewStrongPassword2!' }
    });
    assert.strictEqual(badPwChg.status, 401);

    const goodPwChg = await request('/auth/password', {
      method: 'POST',
      token: tokenA,
      body: { currentPassword: 'OldPassword1!', newPassword: 'NewStrongPassword2!' }
    });
    assert.strictEqual(goodPwChg.status, 200);
    assert(!JSON.stringify(goodPwChg.body).includes('NewStrongPassword2!'));

    const rawUserA = db.users.find(u => u.id === idA);
    assert(!rawUserA.passwordHash.includes('NewStrongPassword2!'));

    const loginNewPw = await request('/auth/login', {
      method: 'POST',
      body: { email: 'elena.writer@scriptora.studio', password: 'NewStrongPassword2!' }
    });
    assert.strictEqual(loginNewPw.status, 200);
    assert.strictEqual(loginNewPw.body.user.id, idA);

    const phoneOnlyId = 'user_phone_only_test';
    db.users.push({
      id: phoneOnlyId,
      name: 'Phone Director',
      displayName: 'Phone Director',
      email: null,
      emailVerified: false,
      phone: '+15559990000',
      phoneVerified: true,
      passwordHash: null,
      authProviders: ['phone'],
      accountStatus: 'active',
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString()
    });
    const phoneSessionToken = authService.signSessionJwt({ id: phoneOnlyId, uid: phoneOnlyId, name: 'Phone Director' });
    const setPwRes = await request('/auth/link/password', {
      method: 'POST',
      token: phoneSessionToken,
      body: { email: 'phone.director@scriptora.studio', password: 'SetPassword99!' }
    });
    assert.strictEqual(setPwRes.status, 200);
    assert.strictEqual(setPwRes.body.user.hasPassword, true);

    console.log('ALL PROFILE ACCOUNT EMAIL & PASSWORD TESTS PASSED!');
  } finally {
    listener.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

runTests().catch(err => {
  console.error('PROFILE ACCOUNT EMAIL/PASSWORD TEST FAILED:', err);
  process.exit(1);
});
