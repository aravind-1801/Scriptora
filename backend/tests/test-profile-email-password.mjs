import assert from 'assert';
import http from 'http';
import { server } from '../app/server.js';
import { db, resetInMemoryDb } from '../app/models/db.js';
import * as authService from '../app/auth/authService.js';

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
    console.log('1. Creating Account A (elena.old) and Account B (taken)...');
    const regA = await request('/auth/register', {
      method: 'POST',
      body: { name: 'Elena Writer', email: 'elena.old@scriptora.studio', password: 'OldPassword1!' }
    });
    assert.strictEqual(regA.status, 201);
    const canonicalId = regA.body.user.id;
    let tokenA = regA.body.user.token;

    const regB = await request('/auth/register', {
      method: 'POST',
      body: { name: 'Other Account', email: 'taken@scriptora.studio', password: 'OtherPassword1!' }
    });
    assert.strictEqual(regB.status, 201);

    // Attach a mock linked phone identity on Account A to verify preservation across email changes
    db.authIdentities.push({
      id: 'ident_mock_phone_a',
      userId: canonicalId,
      provider: 'phone',
      providerSubject: '+15551112222',
      phoneNumber: '+15551112222',
      phoneVerified: true,
      status: 'active',
      createdAt: new Date().toISOString()
    });
    const rawUserA = db.users.find(u => u.id === canonicalId);
    rawUserA.phone = '+15551112222';
    rawUserA.phoneVerified = true;
    rawUserA.authProviders = ['email', 'phone'];

    // Create screenplay owned by Account A
    const scriptRes = await request('/scripts', {
      method: 'POST',
      token: tokenA,
      body: { title: 'Profile Continuity Script' }
    });
    assert.strictEqual(scriptRes.status, 201);
    const scriptId = scriptRes.body.script.id;

    console.log('2. Ensuring updateProfile ignores silent email tampering...');
    const putProf = await request('/profile', {
      method: 'PUT',
      token: tokenA,
      body: { name: 'Elena Director', email: 'spoof@scriptora.studio' }
    });
    assert.strictEqual(putProf.status, 200);
    assert.strictEqual(putProf.body.profile.email, 'elena.old@scriptora.studio', 'Direct profile edit cannot bypass email verification');

    console.log('3. Rejecting duplicate email & bad reauth password on Change Email...');
    const dupReq = await request('/auth/email-change/request', {
      method: 'POST',
      token: tokenA,
      body: { newEmail: 'taken@scriptora.studio', currentPassword: 'OldPassword1!' }
    });
    assert.strictEqual(dupReq.status, 409, 'Rejects email already used by another account');

    const badReauthReq = await request('/auth/email-change/request', {
      method: 'POST',
      token: tokenA,
      body: { newEmail: 'elena.new@scriptora.studio', currentPassword: 'WrongPassword!' }
    });
    assert.strictEqual(badReauthReq.status, 401, 'Rejects incorrect current password on reauthentication');

    console.log('4. Requesting Change Email + failing wrong code + confirming genuine 6-digit code...');
    const okReq = await request('/auth/email-change/request', {
      method: 'POST',
      token: tokenA,
      body: { newEmail: 'elena.new@scriptora.studio', currentPassword: 'OldPassword1!' }
    });
    assert.strictEqual(okReq.status, 200);
    assert.strictEqual(okReq.body.verificationSent, true);
    assert.strictEqual(okReq.body.pendingEmail, 'elena.new@scriptora.studio');
    assert.strictEqual(okReq.body.testCode, undefined, 'Raw code never exposed in HTTP JSON response');

    const badConfirm = await request('/auth/email-change/confirm', {
      method: 'POST',
      token: tokenA,
      body: { verificationCode: '000000' }
    });
    assert.strictEqual(badConfirm.status, 400);

    const verificationCode = authService.getPendingTestEmailVerificationCode(canonicalId);
    assert(verificationCode && verificationCode.length === 6);

    const goodConfirm = await request('/auth/email-change/confirm', {
      method: 'POST',
      token: tokenA,
      body: { verificationCode }
    });
    assert.strictEqual(goodConfirm.status, 200);
    assert.strictEqual(goodConfirm.body.completed, true);
    assert.strictEqual(goodConfirm.body.user.id, canonicalId, 'Canonical user ID preserved');
    assert.strictEqual(goodConfirm.body.user.email, 'elena.new@scriptora.studio');
    assert.strictEqual(goodConfirm.body.user.emailVerified, true);
    assert.strictEqual(goodConfirm.body.user.phone, '+15551112222', 'Phone identity preserved');

    console.log('5. Signing in with NEW email works & OLD email is rejected...');
    const oldLogin = await request('/auth/login', {
      method: 'POST',
      body: { email: 'elena.old@scriptora.studio', password: 'OldPassword1!' }
    });
    assert.strictEqual(oldLogin.status, 401, 'Old email no longer signs into account');

    const newLogin = await request('/auth/login', {
      method: 'POST',
      body: { email: 'elena.new@scriptora.studio', password: 'OldPassword1!' }
    });
    assert.strictEqual(newLogin.status, 200);
    assert.strictEqual(newLogin.body.user.id, canonicalId);
    tokenA = newLogin.body.user.token;

    const scriptsCheck = await request('/scripts', { token: tokenA });
    assert.strictEqual(scriptsCheck.body.scripts.length, 1);
    assert.strictEqual(scriptsCheck.body.scripts[0].id, scriptId);

    console.log('6. Changing password with reauth + verifying no plaintext storage...');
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
    assert(!JSON.stringify(goodPwChg.body).includes('NewStrongPassword2!'), 'Plaintext password never returned');
    assert(!rawUserA.passwordHash.includes('NewStrongPassword2!'), 'Password hashed cleanly with scrypt');

    const loginNewPw = await request('/auth/login', {
      method: 'POST',
      body: { email: 'elena.new@scriptora.studio', password: 'NewStrongPassword2!' }
    });
    assert.strictEqual(loginNewPw.status, 200);
    assert.strictEqual(loginNewPw.body.user.id, canonicalId);

    console.log('7. Testing Set Password flow for Phone-only / Google-only user without password...');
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
    const phoneToken = authService.signSessionJwt({ id: phoneOnlyId, uid: phoneOnlyId, name: 'Phone Director' });
    const setPwRes = await request('/auth/link/password', {
      method: 'POST',
      token: phoneToken,
      body: { email: 'phone.director@scriptora.studio', password: 'SetPassword99!' }
    });
    assert.strictEqual(setPwRes.status, 200);
    assert.strictEqual(setPwRes.body.user.hasPassword, true);

    const loginAfterSet = await request('/auth/login', {
      method: 'POST',
      body: { email: 'phone.director@scriptora.studio', password: 'SetPassword99!' }
    });
    assert.strictEqual(loginAfterSet.status, 200);
    assert.strictEqual(loginAfterSet.body.user.id, phoneOnlyId);

    console.log('ALL PHASE E PROFILE EMAIL & PASSWORD MANAGEMENT TESTS PASSED!');
  } finally {
    listener.close();
  }
}

runTests().catch(err => {
  console.error('PROFILE EMAIL/PASSWORD TEST FAILED:', err);
  process.exit(1);
});
