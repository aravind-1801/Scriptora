/**
 * SCRIPTORA Canonical Authentication, Provider Identity Registry & Authorization Service
 *
 * - Single permanent canonical SCRIPTORA user ID per registered person
 * - Explicit provider identity registry supporting Email/Password, Google, and Phone OTP
 * - Safe salted scrypt password hashing
 * - Cryptographically signed HS256 session JWTs with unique session IDs (jti) + rotated refresh tokens
 * - Pure cryptographic RS256 Firebase ID Token verification (Google x509 certs)
 * - Conflict-safe explicit account linking & recovery (zero silent merges across accounts)
 * - Fail-closed durable cloud persistence in production (never in-memory fallback)
 */

import crypto from 'crypto';
import {
  db,
  createDefaultSettings,
  persistUserState,
  persistScriptState,
  persistRevokedTokensState,
  getPersistenceMode,
  deleteShard
} from '../models/db.js';
import { hashIdentifier } from '../db/cloudStore.js';
import {
  persistCanonicalUserStrict,
  persistAuthIdentityStrict,
  removeAuthIdentityStrict,
  persistNewAccountAtomic,
  persistSessionRecordStrict,
  deleteAccountFromRegistryStrict
} from '../db/identityStore.js';

const pendingEmailChangeRequests = new Map();

const ACCESS_TOKEN_TTL_SECONDS = 7 * 24 * 3600; // 7 days access token TTL with server revocation check
const REFRESH_TOKEN_TTL_SECONDS = 30 * 24 * 3600; // 30 days rotating refresh session
const PENDING_LINK_TTL_SECONDS = 10 * 60; // 10 minutes for pending account link confirmation

function isStrictAuth() {
  return process.env.NODE_ENV === 'production' || process.env.STRICT_AUTH === 'true';
}

function getJwtSecret() {
  const secret = process.env.JWT_SECRET;
  if (secret && secret.trim().length >= 16) {
    return secret.trim();
  }
  if (isStrictAuth() && process.env.NODE_ENV === 'production') {
    throw Object.assign(new Error('JWT_SECRET must be configured with at least 16 characters in production.'), { status: 503 });
  }
  return secret || 'scriptora-local-dev-jwt-secret-change-in-production';
}

export function normalizeEmail(email) {
  if (!email || typeof email !== 'string') return null;
  const clean = email.trim().toLowerCase();
  if (!clean || !clean.includes('@')) return null;
  if (clean.endsWith('@phone.scriptora.studio')) return null;
  return clean;
}

export function normalizePhoneE164(phone, defaultCountryCode = '+91') {
  if (!phone || typeof phone !== 'string') return null;
  const trimmed = phone.trim();
  if (!trimmed) return null;
  const stripped = trimmed.replace(/[\s().-]/g, '');
  let e164 = '';
  if (stripped.startsWith('+')) {
    e164 = `+${stripped.slice(1).replace(/\D/g, '')}`;
  } else {
    const digits = stripped.replace(/\D/g, '');
    if (!digits) return null;
    if (digits.length === 10 && defaultCountryCode) {
      e164 = `${defaultCountryCode}${digits}`;
    } else if (digits.length >= 7 && digits.length <= 15) {
      e164 = `+${digits}`;
    } else {
      return null;
    }
  }
  if (!/^\+[1-9]\d{6,14}$/.test(e164)) return null;
  return e164;
}

export function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(String(password), salt, 64).toString('hex');
  return `${salt}:${derived}`;
}

export function verifyPassword(password, storedHash) {
  if (!password || !storedHash || !storedHash.includes(':')) return false;
  const [salt, expectedHex] = storedHash.split(':');
  if (!salt || !expectedHex) return false;
  try {
    const derived = crypto.scryptSync(String(password), salt, 64);
    const expected = Buffer.from(expectedHex, 'hex');
    if (derived.length !== expected.length) return false;
    return crypto.timingSafeEqual(derived, expected);
  } catch {
    return false;
  }
}

function hashToken(raw) {
  return crypto.createHash('sha256').update(String(raw)).digest('hex');
}

export function signSessionJwt(user, expiresInSec = ACCESS_TOKEN_TTL_SECONDS, sessionIdOverride = null) {
  const nowSec = Math.floor(Date.now() / 1000);
  const jti = sessionIdOverride || crypto.randomUUID();
  const header = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');
  const payload = Buffer.from(JSON.stringify({
    sub: user.id,
    uid: user.id,
    email: user.email || '',
    name: user.name || user.displayName || 'Writer',
    jti,
    iss: 'scriptora-api',
    iat: nowSec,
    exp: nowSec + expiresInSec
  })).toString('base64url');

  const signingInput = `${header}.${payload}`;
  const signature = crypto
    .createHmac('sha256', getJwtSecret())
    .update(signingInput)
    .digest('base64url');

  return `${signingInput}.${signature}`;
}

function decodeSignedJwtPayload(token) {
  if (!token || typeof token !== 'string') return null;
  const parts = token.split('.');
  if (parts.length !== 3) return null;
  try {
    const header = JSON.parse(Buffer.from(parts[0], 'base64url').toString('utf8'));
    if (header.alg !== 'HS256') return null;

    const signingInput = `${parts[0]}.${parts[1]}`;
    const expectedSig = crypto
      .createHmac('sha256', getJwtSecret())
      .update(signingInput)
      .digest();
    const actualSig = Buffer.from(parts[2], 'base64url');

    if (expectedSig.length !== actualSig.length || !crypto.timingSafeEqual(expectedSig, actualSig)) {
      return null;
    }

    return JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8'));
  } catch {
    return null;
  }
}

export function verifySessionJwt(token) {
  const payload = decodeSignedJwtPayload(token);
  if (!payload) return null;

  try {
    const nowSec = Math.floor(Date.now() / 1000);

    if (payload.iss !== 'scriptora-api') return null;
    if (payload.purpose) return null; // Reject pendingLinkTokens from acting as session tokens
    if (!payload.sub || typeof payload.sub !== 'string') return null;
    if (!payload.exp || payload.exp <= nowSec) return null;
    if (payload.iat && payload.iat > nowSec + 300) return null;
    if (payload.jti && db.revokedTokens && db.revokedTokens[payload.jti]) {
      return null;
    }
    if (payload.jti && Array.isArray(db.authSessions)) {
      const sess = db.authSessions.find(s => s.sessionId === payload.jti);
      if (sess && sess.revokedAt) {
        return null;
      }
    }

    const existing = db.users.find(u => u.id === payload.sub && u.accountStatus !== 'deleted');
    if (existing) {
      return sanitizeUser(existing);
    }
    return null;
  } catch {
    return null;
  }
}

function signPendingLinkToken(claims) {
  const nowSec = Math.floor(Date.now() / 1000);
  const header = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');
  const payload = Buffer.from(JSON.stringify({
    purpose: 'link_google',
    email: claims.email,
    providerSubject: claims.providerSubject,
    firebaseUid: claims.firebaseUid || null,
    name: claims.name || '',
    avatarUrl: claims.avatarUrl || '',
    iss: 'scriptora-api',
    iat: nowSec,
    exp: nowSec + PENDING_LINK_TTL_SECONDS
  })).toString('base64url');
  const signingInput = `${header}.${payload}`;
  const sig = crypto.createHmac('sha256', getJwtSecret()).update(signingInput).digest('base64url');
  return `${signingInput}.${sig}`;
}

function verifyPendingLinkToken(token) {
  const payload = decodeSignedJwtPayload(token);
  if (!payload) return null;
  const nowSec = Math.floor(Date.now() / 1000);
  if (payload.purpose !== 'link_google' || !payload.exp || payload.exp <= nowSec) return null;
  if (!payload.providerSubject || !payload.email) return null;
  return payload;
}

export function getUserConnectedIdentities(userId) {
  if (!userId) return [];
  return (db.authIdentities || [])
    .filter(i => i.userId === userId && i.status === 'active')
    .map(i => ({
      id: i.id,
      provider: i.provider,
      email: i.email || null,
      emailVerified: Boolean(i.emailVerified),
      phoneNumber: i.phoneNumber || null,
      phoneVerified: Boolean(i.phoneVerified),
      verifiedAt: i.verifiedAt || null,
      linkedAt: i.linkedAt || i.createdAt || null,
      lastUsedAt: i.lastUsedAt || null
    }));
}

export function sanitizeUser(user) {
  if (!user) return null;
  const safe = { ...user };
  delete safe.passwordHash;
  delete safe.password;
  if (!safe.uid && safe.id) safe.uid = safe.id;
  if (!safe.id && safe.uid) safe.id = safe.uid;
  const conns = getUserConnectedIdentities(safe.id);
  if (conns.length > 0) {
    safe.connectedIdentities = conns;
    const provs = new Set(Array.isArray(safe.authProviders) ? safe.authProviders : []);
    conns.forEach(c => provs.add(c.provider));
    safe.authProviders = [...provs];
  } else if (!Array.isArray(safe.authProviders)) {
    safe.authProviders = [];
  }
  safe.hasPassword = Boolean(user.passwordHash);
  return safe;
}

function buildInitials(name, email) {
  const source = (name || email || 'W').trim();
  const parts = source.split(/\s+/).filter(Boolean);
  if (parts.length >= 2) {
    return `${parts[0][0]}${parts[1][0]}`.toUpperCase();
  }
  return source.slice(0, 2).toUpperCase() || 'W';
}

function findUserById(userId) {
  if (!userId) return null;
  return db.users.find(u => u.id === userId && u.accountStatus !== 'deleted') || null;
}

function findUserByEmail(email) {
  const clean = normalizeEmail(email);
  if (!clean) return null;
  const ident = (db.authIdentities || []).find(
    i => i.status === 'active' && (i.email || '').toLowerCase() === clean
  );
  if (ident) {
    const u = findUserById(ident.userId);
    if (u) return u;
  }
  return db.users.find(u => u.accountStatus !== 'deleted' && (u.email || '').toLowerCase() === clean) || null;
}

function findUserByPhone(e164Phone) {
  const clean = normalizePhoneE164(e164Phone);
  if (!clean) return null;
  const ident = (db.authIdentities || []).find(
    i => i.provider === 'phone' && i.status === 'active' && (i.phoneNumber === clean || i.providerSubject === clean)
  );
  if (ident) {
    const u = findUserById(ident.userId);
    if (u) return u;
  }
  return db.users.find(u => u.accountStatus !== 'deleted' && normalizePhoneE164(u.phone) === clean) || null;
}

function findIdentity(provider, providerSubject, firebaseUid = null) {
  if (!provider) return null;
  return (db.authIdentities || []).find(i =>
    i.status === 'active' &&
    i.provider === provider &&
    ((providerSubject && i.providerSubject === providerSubject) ||
     (firebaseUid && i.firebaseUid && i.firebaseUid === firebaseUid))
  ) || null;
}

async function issueSessionBundle(user, provider = 'email', deviceLabel = '') {
  const sessionId = crypto.randomUUID();
  const refreshToken = crypto.randomBytes(32).toString('base64url');
  const now = Date.now();
  const expiresAtIso = new Date(now + REFRESH_TOKEN_TTL_SECONDS * 1000).toISOString();
  const accessToken = signSessionJwt(user, ACCESS_TOKEN_TTL_SECONDS, sessionId);
  const accessExpiresAt = new Date(now + ACCESS_TOKEN_TTL_SECONDS * 1000).toISOString();

  const sessionRec = {
    sessionId,
    userId: user.id,
    refreshTokenHash: hashToken(refreshToken),
    provider,
    deviceLabel: deviceLabel || '',
    expiresAt: expiresAtIso,
    revokedAt: null,
    createdAt: new Date(now).toISOString(),
    lastUsedAt: new Date(now).toISOString()
  };

  if (!Array.isArray(db.authSessions)) db.authSessions = [];
  db.authSessions.push(sessionRec);
  await persistSessionRecordStrict(sessionRec);

  const safeUser = sanitizeUser(user);
  return {
    ...safeUser,
    token: accessToken,
    refreshToken,
    sessionId,
    expiresAt: accessExpiresAt
  };
}

async function createCanonicalAccountWithIdentity({
  idOverride = null,
  name = '',
  displayName = '',
  email = null,
  emailVerified = false,
  phone = null,
  phoneVerified = false,
  avatarUrl = '',
  role = 'Writer',
  passwordHash = null,
  provider,
  providerSubject,
  firebaseUid = null
}) {
  const cleanEmail = normalizeEmail(email);
  const cleanPhone = normalizePhoneE164(phone);
  const nowIso = new Date().toISOString();

  const canonicalId = idOverride || `user_${crypto.randomUUID().replace(/-/g, '').slice(0, 16)}`;
  const resolvedName = (name || displayName || (cleanEmail ? cleanEmail.split('@')[0] : 'Writer')).trim();

  const newUser = {
    id: canonicalId,
    uid: canonicalId,
    firebaseUid: firebaseUid || null,
    name: resolvedName,
    displayName: (displayName || resolvedName).trim(),
    email: cleanEmail,
    emailVerified: Boolean(emailVerified),
    phone: cleanPhone,
    phoneVerified: Boolean(phoneVerified),
    headline: 'Screenwriter',
    role: role || 'Writer',
    bio: '',
    location: '',
    badge: 'Member Pro',
    initials: buildInitials(resolvedName, cleanEmail || cleanPhone || 'W'),
    avatarUrl: avatarUrl || '',
    provider,
    authProviders: [provider],
    passwordHash: passwordHash || null,
    settings: createDefaultSettings(),
    stats: { drafts: 0, coAuthors: 0, healthIndex: '100%' },
    accountStatus: 'active',
    createdAt: nowIso,
    updatedAt: nowIso
  };

  const identity = {
    id: `ident_${crypto.randomUUID().replace(/-/g, '').slice(0, 20)}`,
    userId: canonicalId,
    provider,
    providerSubject,
    firebaseUid: firebaseUid || null,
    email: cleanEmail,
    emailVerified: Boolean(emailVerified),
    phoneNumber: cleanPhone,
    phoneVerified: Boolean(phoneVerified),
    status: 'active',
    verifiedAt: (emailVerified || phoneVerified) ? nowIso : null,
    linkedAt: nowIso,
    lastUsedAt: nowIso,
    createdAt: nowIso
  };

  // Persist atomically first — in production, throw before committing in-memory!
  await persistNewAccountAtomic(newUser, identity);

  db.users.push(newUser);
  db.userSettings[newUser.id] = newUser.settings;
  if (!Array.isArray(db.authIdentities)) db.authIdentities = [];
  db.authIdentities.push(identity);

  return { user: newUser, identity };
}

async function attachIdentityToUser(user, {
  provider,
  providerSubject,
  firebaseUid = null,
  email = null,
  emailVerified = false,
  phoneNumber = null,
  phoneVerified = false
}) {
  const cleanEmail = normalizeEmail(email);
  const cleanPhone = normalizePhoneE164(phoneNumber);
  const nowIso = new Date().toISOString();

  const existingBySub = findIdentity(provider, providerSubject, firebaseUid);
  if (existingBySub) {
    if (existingBySub.userId !== user.id) {
      const err = new Error(`This ${provider} identity is already connected to another SCRIPTORA account.`);
      err.status = 409;
      err.code = 'IDENTITY_ALREADY_LINKED_TO_OTHER_USER';
      throw err;
    }
    existingBySub.lastUsedAt = nowIso;
    if (firebaseUid && !existingBySub.firebaseUid) existingBySub.firebaseUid = firebaseUid;
    if (cleanEmail && !existingBySub.email) existingBySub.email = cleanEmail;
    if (emailVerified) existingBySub.emailVerified = true;
    if (cleanPhone && !existingBySub.phoneNumber) existingBySub.phoneNumber = cleanPhone;
    if (phoneVerified) existingBySub.phoneVerified = true;
    await persistAuthIdentityStrict(existingBySub);
    return existingBySub;
  }

  if (provider === 'phone' && cleanPhone) {
    const phoneConflict = findUserByPhone(cleanPhone);
    if (phoneConflict && phoneConflict.id !== user.id) {
      const err = new Error('This mobile number is already registered to another SCRIPTORA account.');
      err.status = 409;
      err.code = 'PHONE_ALREADY_IN_USE';
      throw err;
    }
  }

  if ((provider === 'google' || provider === 'email') && cleanEmail) {
    const emailConflict = findUserByEmail(cleanEmail);
    if (emailConflict && emailConflict.id !== user.id) {
      const err = new Error('This email address is already registered to another SCRIPTORA account.');
      err.status = 409;
      err.code = 'EMAIL_ALREADY_IN_USE';
      throw err;
    }
  }

  const identity = {
    id: `ident_${crypto.randomUUID().replace(/-/g, '').slice(0, 20)}`,
    userId: user.id,
    provider,
    providerSubject,
    firebaseUid: firebaseUid || null,
    email: cleanEmail,
    emailVerified: Boolean(emailVerified),
    phoneNumber: cleanPhone,
    phoneVerified: Boolean(phoneVerified),
    status: 'active',
    verifiedAt: (emailVerified || phoneVerified) ? nowIso : null,
    linkedAt: nowIso,
    lastUsedAt: nowIso,
    createdAt: nowIso
  };

  await persistAuthIdentityStrict(identity);
  if (!Array.isArray(db.authIdentities)) db.authIdentities = [];
  db.authIdentities.push(identity);

  if (!Array.isArray(user.authProviders)) user.authProviders = [];
  if (!user.authProviders.includes(provider)) user.authProviders.push(provider);
  if (firebaseUid && !user.firebaseUid) user.firebaseUid = firebaseUid;
  if (cleanEmail && !user.email) user.email = cleanEmail;
  if (emailVerified) user.emailVerified = true;
  if (cleanPhone && !user.phone) user.phone = cleanPhone;
  if (phoneVerified) user.phoneVerified = true;
  user.updatedAt = nowIso;

  await persistCanonicalUserStrict(user);
  return identity;
}

export function getCurrentUser(sessionUser = null) {
  const target = sessionUser || (isStrictAuth() ? null : db.currentUser);
  if (!target) return null;
  const persisted = findUserById(target.id) || findUserByEmail(target.email);
  return sanitizeUser(persisted || target);
}

export async function updateProfile(updates = {}, currentUser = null) {
  const actor = currentUser || (isStrictAuth() ? null : db.currentUser);
  if (!actor || !actor.id) {
    const err = new Error('Authentication required');
    err.status = 401;
    throw err;
  }

  const user = findUserById(actor.id) || findUserByEmail(actor.email);
  if (!user) {
    const err = new Error('Account record not found');
    err.status = 404;
    throw err;
  }

  // Note: email & verified phone changes go through explicit identity verification/linking flows
  const allowedFields = ['name', 'displayName', 'headline', 'role', 'bio', 'location', 'avatarUrl'];
  for (const key of allowedFields) {
    if (updates[key] !== undefined && typeof updates[key] === 'string') {
      user[key] = updates[key];
    }
  }
  if (updates.displayName && !updates.name) user.name = updates.displayName;
  if (updates.name && !updates.displayName) user.displayName = updates.name;
  user.initials = buildInitials(user.displayName || user.name, user.email || user.phone || 'W');
  user.updatedAt = new Date().toISOString();

  if (!isStrictAuth() && db.currentUser && db.currentUser.id === user.id) {
    db.currentUser = sanitizeUser(user);
  }

  await persistCanonicalUserStrict(user);
  return sanitizeUser(user);
}

async function verifyGoogleToken(credentials = {}) {
  const fbToken = credentials.firebaseToken || credentials.idToken || credentials.token;
  if (fbToken) {
    // 1. Verify Firebase ID Token (RS256 cryptographically verified)
    const fbClaims = await verifyFirebaseIdToken(fbToken);
    if (fbClaims && fbClaims.email && fbClaims.emailVerified) {
      const subject = fbClaims.providerSubject || fbClaims.firebaseUid;
      return {
        firebaseUid: fbClaims.firebaseUid,
        providerSubject: subject,
        email: normalizeEmail(fbClaims.email),
        name: fbClaims.name,
        avatarUrl: fbClaims.avatarUrl || '',
        emailVerified: true,
        provider: 'google'
      };
    }

    // 2. Fallback: verify GIS Google ID Token via Google tokeninfo
    try {
      const res = await fetch(`https://oauth2.googleapis.com/tokeninfo?id_token=${encodeURIComponent(fbToken)}`);
      if (res.ok) {
        const info = await res.json();
        const expectedClientId = process.env.GOOGLE_CLIENT_ID || process.env.VITE_GOOGLE_CLIENT_ID;
        const audOk = !expectedClientId || !info.aud || info.aud === expectedClientId;
        if (audOk && info.email && (info.email_verified === 'true' || info.email_verified === true)) {
          return {
            firebaseUid: null,
            providerSubject: info.sub || normalizeEmail(info.email),
            email: normalizeEmail(info.email),
            name: info.name || info.email.split('@')[0],
            avatarUrl: info.picture || '',
            emailVerified: true,
            provider: 'google'
          };
        }
      }
    } catch {}
  }

  const accessToken = credentials.accessToken || credentials.access_token;
  if (accessToken) {
    try {
      const res = await fetch('https://www.googleapis.com/oauth2/v3/userinfo', {
        headers: { Authorization: `Bearer ${accessToken}` }
      });
      if (res.ok) {
        const info = await res.json();
        if (info.email && info.email_verified !== false) {
          return {
            firebaseUid: null,
            providerSubject: info.sub || normalizeEmail(info.email),
            email: normalizeEmail(info.email),
            name: info.name || info.email.split('@')[0],
            avatarUrl: info.picture || '',
            emailVerified: true,
            provider: 'google'
          };
        }
      }
    } catch {}
  }

  return null;
}

export async function loginWithGoogle(credentials = {}) {
  const verified = await verifyGoogleToken(credentials);

  if (verified) {
    // 1. Check verified Google identity registry first
    let ident = findIdentity('google', verified.providerSubject, verified.firebaseUid);
    if (ident) {
      const existingUser = findUserById(ident.userId);
      if (existingUser) {
        ident.lastUsedAt = new Date().toISOString();
        if (verified.firebaseUid && !ident.firebaseUid) ident.firebaseUid = verified.firebaseUid;
        await persistAuthIdentityStrict(ident);
        if (verified.avatarUrl && !existingUser.avatarUrl) {
          existingUser.avatarUrl = verified.avatarUrl;
          await persistCanonicalUserStrict(existingUser);
        }
        return await issueSessionBundle(existingUser, 'google');
      }
    }

    // 2. Check if another canonical account already owns this verified email
    const existingByEmail = findUserByEmail(verified.email);
    if (existingByEmail) {
      const hasGoogle = Array.isArray(existingByEmail.authProviders) && existingByEmail.authProviders.includes('google');
      const existingGoogleIdent = (db.authIdentities || []).find(
        i => i.userId === existingByEmail.id && i.provider === 'google' && i.status === 'active'
      );

      // If Google was already linked or created this account (e.g., legacy migrated user whose Google sub wasn't stored), update & allow sign-in
      if (hasGoogle || existingGoogleIdent || (!existingByEmail.passwordHash && existingByEmail.emailVerified)) {
        await attachIdentityToUser(existingByEmail, {
          provider: 'google',
          providerSubject: verified.providerSubject,
          firebaseUid: verified.firebaseUid,
          email: verified.email,
          emailVerified: true
        });
        return await issueSessionBundle(existingByEmail, 'google');
      }

      // Unlinked existing password account: never auto-merge silently! Require owner password confirmation.
      const pendingLinkToken = signPendingLinkToken(verified);
      const err = new Error(`An account for ${existingByEmail.email} already exists. Confirm your existing SCRIPTORA password once to link Google Sign-In and keep all your screenplays.`);
      err.status = 409;
      err.code = 'ACCOUNT_LINK_REQUIRED';
      err.email = existingByEmail.email;
      err.existingProviders = existingByEmail.authProviders || ['email'];
      err.pendingLinkToken = pendingLinkToken;
      throw err;
    }

    // 3. Brand-new Google user -> create permanent canonical account + google identity atomically
    const { user } = await createCanonicalAccountWithIdentity({
      name: verified.name,
      displayName: verified.name,
      email: verified.email,
      emailVerified: true,
      avatarUrl: verified.avatarUrl,
      provider: 'google',
      providerSubject: verified.providerSubject,
      firebaseUid: verified.firebaseUid
    });

    return await issueSessionBundle(user, 'google');
  }

  // Strictly reject unverified Google payloads in production or STRICT_AUTH
  if (isStrictAuth()) {
    const err = new Error('Google sign-in requires a verified Firebase or Google token.');
    err.status = 401;
    throw err;
  }

  // Legacy integration-test helper when NODE_ENV=test and not STRICT_AUTH
  const testEmail = normalizeEmail(credentials.email);
  if (!testEmail) {
    const err = new Error('Email or Google token is required');
    err.status = 400;
    throw err;
  }
  const existing = findUserByEmail(testEmail);
  if (existing) {
    return await issueSessionBundle(existing, 'google');
  }
  const { user } = await createCanonicalAccountWithIdentity({
    name: credentials.name || credentials.displayName || testEmail.split('@')[0],
    displayName: credentials.displayName || credentials.name,
    email: testEmail,
    emailVerified: true,
    avatarUrl: credentials.picture || credentials.avatarUrl || '',
    provider: 'google',
    providerSubject: credentials.sub || testEmail
  });
  if (process.env.NODE_ENV === 'test') {
    db.currentUser = sanitizeUser(user);
  }
  return await issueSessionBundle(user, 'google');
}

export async function completePendingGoogleLink({ pendingLinkToken, password }) {
  const linkClaims = verifyPendingLinkToken(pendingLinkToken);
  if (!linkClaims) {
    const err = new Error('Your Google account-linking confirmation expired. Please tap Continue with Google again.');
    err.status = 401;
    throw err;
  }
  if (!password) {
    const err = new Error('Please enter your existing account password to link Google Sign-In.');
    err.status = 400;
    throw err;
  }
  const existingUser = findUserByEmail(linkClaims.email);
  if (!existingUser || !existingUser.passwordHash) {
    const err = new Error('Original password account not found.');
    err.status = 404;
    throw err;
  }
  if (!verifyPassword(password, existingUser.passwordHash)) {
    const err = new Error('Incorrect password. Google identity was not linked.');
    err.status = 401;
    throw err;
  }

  await attachIdentityToUser(existingUser, {
    provider: 'google',
    providerSubject: linkClaims.providerSubject,
    firebaseUid: linkClaims.firebaseUid,
    email: linkClaims.email,
    emailVerified: true
  });
  if (linkClaims.avatarUrl && !existingUser.avatarUrl) {
    existingUser.avatarUrl = linkClaims.avatarUrl;
    await persistCanonicalUserStrict(existingUser);
  }

  return await issueSessionBundle(existingUser, 'google');
}

export async function login(credentials = {}) {
  if (credentials.provider === 'google' || credentials.idToken || credentials.firebaseToken || credentials.accessToken) {
    return await loginWithGoogle(credentials);
  }

  const email = normalizeEmail(credentials.email);
  const password = credentials.password;

  if (!email) {
    const err = new Error('Valid email is required');
    err.status = 400;
    throw err;
  }

  const existing = findUserByEmail(email);

  if (isStrictAuth() || existing?.passwordHash || password !== undefined) {
    if (!password) {
      const err = new Error('Password is required');
      err.status = 400;
      throw err;
    }
    if (!existing) {
      const err = new Error('Invalid email or password');
      err.status = 401;
      throw err;
    }
    if (!existing.passwordHash) {
      const providers = Array.isArray(existing.authProviders) ? existing.authProviders : [];
      const methodText = providers.includes('google') ? 'Google Sign-In' : 'Phone OTP';
      const err = new Error(`This account uses ${methodText}. Please sign in with ${methodText} and optionally set a password under Profile → Account Connections.`);
      err.status = 401;
      throw err;
    }
    if (!verifyPassword(password, existing.passwordHash)) {
      const err = new Error('Invalid email or password');
      err.status = 401;
      throw err;
    }

    const emailIdent = findIdentity('email', email);
    if (emailIdent) {
      emailIdent.lastUsedAt = new Date().toISOString();
      await persistAuthIdentityStrict(emailIdent);
    }

    const bundle = await issueSessionBundle(existing, 'email');
    if (process.env.NODE_ENV === 'test' && !isStrictAuth()) {
      db.currentUser = sanitizeUser(existing);
    }
    return bundle;
  }

  // Test-only convenience when NODE_ENV=test and not STRICT_AUTH
  if (existing) {
    const bundle = await issueSessionBundle(existing, 'email');
    if (process.env.NODE_ENV === 'test') db.currentUser = sanitizeUser(existing);
    return bundle;
  }

  const { user } = await createCanonicalAccountWithIdentity({
    email,
    name: credentials.name || email.split('@')[0],
    provider: 'email',
    providerSubject: email
  });
  const bundle = await issueSessionBundle(user, 'email');
  if (process.env.NODE_ENV === 'test') {
    db.currentUser = sanitizeUser(user);
  }
  return bundle;
}

export async function register(data = {}) {
  const email = normalizeEmail(data.email);
  const password = data.password;

  if (!email) {
    const err = new Error('A valid email address is required.');
    err.status = 400;
    throw err;
  }

  if (isStrictAuth() || password !== undefined) {
    if (!password || String(password).length < 6) {
      const err = new Error('Password must be at least 6 characters long.');
      err.status = 400;
      throw err;
    }
  }

  const existing = findUserByEmail(email);
  if (existing) {
    const err = new Error('An account with this email already exists. Please sign in instead.');
    err.status = 409;
    throw err;
  }

  const { user } = await createCanonicalAccountWithIdentity({
    name: (data.name || data.displayName || email.split('@')[0]).trim(),
    displayName: (data.displayName || data.name || email.split('@')[0]).trim(),
    email,
    emailVerified: false,
    role: data.role || 'Writer',
    provider: 'email',
    providerSubject: email,
    passwordHash: password ? hashPassword(password) : null
  });

  const bundle = await issueSessionBundle(user, 'email');
  if (process.env.NODE_ENV === 'test' && !isStrictAuth()) {
    db.currentUser = sanitizeUser(user);
  }

  return bundle;
}

export async function verifyOtp(payloadOrPhone) {
  const rawPhone = typeof payloadOrPhone === 'object' ? payloadOrPhone?.phone : payloadOrPhone;
  const requestedName = typeof payloadOrPhone === 'object' ? (payloadOrPhone?.name || payloadOrPhone?.displayName || '').trim() : '';
  const firebaseToken = typeof payloadOrPhone === 'object' ? (payloadOrPhone?.firebaseToken || payloadOrPhone?.idToken) : null;

  if (firebaseToken) {
    const fbClaims = await verifyFirebaseIdToken(firebaseToken);
    if (!fbClaims || !fbClaims.firebaseUid) {
      const err = new Error('Invalid or expired Firebase Phone verification token.');
      err.status = 401;
      throw err;
    }

    const verifiedPhone = normalizePhoneE164(fbClaims.phoneNumber || rawPhone);
    if (!verifiedPhone) {
      const err = new Error('Verified Firebase Phone token does not contain a valid mobile number.');
      err.status = 400;
      throw err;
    }

    // Check identity registry by E.164 phone OR Firebase UID
    const ident = findIdentity('phone', verifiedPhone, fbClaims.firebaseUid);
    if (ident) {
      const existingUser = findUserById(ident.userId);
      if (existingUser) {
        ident.lastUsedAt = new Date().toISOString();
        if (fbClaims.firebaseUid && !ident.firebaseUid) ident.firebaseUid = fbClaims.firebaseUid;
        await persistAuthIdentityStrict(ident);
        if (requestedName && (!existingUser.name || existingUser.name === 'Writer' || existingUser.name === 'Verified Writer')) {
          existingUser.name = requestedName;
          existingUser.displayName = requestedName;
          existingUser.initials = buildInitials(requestedName, verifiedPhone);
          await persistCanonicalUserStrict(existingUser);
        }
        return await issueSessionBundle(existingUser, 'phone');
      }
    }

    // Check if an existing user already has this phone attached without identity record
    const existingByPhone = findUserByPhone(verifiedPhone);
    if (existingByPhone) {
      const hasPhone = Array.isArray(existingByPhone.authProviders) && existingByPhone.authProviders.includes('phone');
      if (hasPhone || existingByPhone.phoneVerified) {
        await attachIdentityToUser(existingByPhone, {
          provider: 'phone',
          providerSubject: verifiedPhone,
          firebaseUid: fbClaims.firebaseUid,
          phoneNumber: verifiedPhone,
          phoneVerified: true
        });
        return await issueSessionBundle(existingByPhone, 'phone');
      }
      const err = new Error('This mobile number is associated with an unlinked account. Sign in to that account first to verify and link your mobile number.');
      err.status = 409;
      err.code = 'PHONE_OWNERSHIP_CONFLICT';
      throw err;
    }

    // Create brand-new permanent phone user (email remains optional / null)
    const { user } = await createCanonicalAccountWithIdentity({
      name: requestedName || 'Writer',
      displayName: requestedName || 'Writer',
      email: null,
      emailVerified: false,
      phone: verifiedPhone,
      phoneVerified: true,
      provider: 'phone',
      providerSubject: verifiedPhone,
      firebaseUid: fbClaims.firebaseUid
    });

    return await issueSessionBundle(user, 'phone');
  }

  if (isStrictAuth()) {
    const err = new Error('Mobile OTP verification requires a verified Firebase Phone authentication token.');
    err.status = 401;
    throw err;
  }

  // Test-only convenience when NODE_ENV=test and not STRICT_AUTH
  const cleanPhone = normalizePhoneE164(rawPhone || '+15550192831') || '+15550192831';
  const existing = findUserByPhone(cleanPhone);
  if (existing) {
    const bundle = await issueSessionBundle(existing, 'phone');
    if (process.env.NODE_ENV === 'test') db.currentUser = sanitizeUser(existing);
    return bundle;
  }
  const { user } = await createCanonicalAccountWithIdentity({
    name: requestedName || 'Verified Writer',
    phone: cleanPhone,
    phoneVerified: true,
    email: null,
    provider: 'phone',
    providerSubject: cleanPhone
  });
  const bundle = await issueSessionBundle(user, 'phone');
  if (process.env.NODE_ENV === 'test') {
    db.currentUser = sanitizeUser(user);
  }
  return bundle;
}

export async function linkGoogleToUser(currentUser, credentials = {}) {
  const actor = currentUser ? findUserById(currentUser.id) : null;
  if (!actor) {
    const err = new Error('Authentication required');
    err.status = 401;
    throw err;
  }
  const verified = await verifyGoogleToken(credentials);
  if (!verified || !verified.providerSubject) {
    const err = new Error('A valid verified Google or Firebase token is required to link Google Sign-In.');
    err.status = 401;
    throw err;
  }

  await attachIdentityToUser(actor, {
    provider: 'google',
    providerSubject: verified.providerSubject,
    firebaseUid: verified.firebaseUid,
    email: verified.email,
    emailVerified: true
  });
  if (verified.avatarUrl && !actor.avatarUrl) {
    actor.avatarUrl = verified.avatarUrl;
    await persistCanonicalUserStrict(actor);
  }

  return sanitizeUser(actor);
}

export async function linkPhoneToUser(currentUser, { firebaseToken, idToken, phone } = {}) {
  const actor = currentUser ? findUserById(currentUser.id) : null;
  if (!actor) {
    const err = new Error('Authentication required');
    err.status = 401;
    throw err;
  }
  const token = firebaseToken || idToken;
  const fbClaims = token ? await verifyFirebaseIdToken(token) : null;
  if (!fbClaims || !fbClaims.firebaseUid) {
    const err = new Error('A verified Firebase Phone OTP token is required to link your mobile number.');
    err.status = 401;
    throw err;
  }
  const verifiedPhone = normalizePhoneE164(fbClaims.phoneNumber || phone);
  if (!verifiedPhone) {
    const err = new Error('Verified Firebase token is missing an E.164 phone number.');
    err.status = 400;
    throw err;
  }

  await attachIdentityToUser(actor, {
    provider: 'phone',
    providerSubject: verifiedPhone,
    firebaseUid: fbClaims.firebaseUid,
    phoneNumber: verifiedPhone,
    phoneVerified: true
  });

  return sanitizeUser(actor);
}

async function verifyActorReauth(actor, { currentPassword = null, firebaseToken = null } = {}) {
  if (currentPassword && actor.passwordHash && verifyPassword(currentPassword, actor.passwordHash)) {
    return { ok: true, method: 'password' };
  }
  if (firebaseToken) {
    const claims = await verifyFirebaseIdToken(firebaseToken);
    if (claims) {
      const userIdents = (db.authIdentities || []).filter(i => i.userId === actor.id && i.status === 'active');
      const matchesLinked =
        (actor.firebaseUid && claims.firebaseUid === actor.firebaseUid) ||
        userIdents.some(i =>
          (claims.firebaseUid && i.firebaseUid === claims.firebaseUid) ||
          (claims.providerSubject && i.providerSubject === claims.providerSubject) ||
          (claims.phoneNumber && i.phoneNumber === claims.phoneNumber) ||
          (claims.email && claims.emailVerified && i.email && i.email.toLowerCase() === claims.email.toLowerCase())
        );
      if (matchesLinked) {
        return { ok: true, method: 'firebase', claims };
      }
    }
  }
  return { ok: false };
}

async function applyVerifiedEmailUpdate(actor, verifiedNewEmail) {
  const cleanNewEmail = normalizeEmail(verifiedNewEmail);
  const oldEmail = normalizeEmail(actor.email);

  const duplicate = findUserByEmail(cleanNewEmail);
  if (duplicate && duplicate.id !== actor.id) {
    const err = new Error('This email address is already registered to another SCRIPTORA account.');
    err.status = 409;
    throw err;
  }

  // Remove stale 'email' password-provider identity for oldEmail before attaching the new verified one
  const oldEmailIdents = (db.authIdentities || []).filter(
    i => i.userId === actor.id && i.provider === 'email' && i.status === 'active'
  );
  for (const oldIdent of oldEmailIdents) {
    if (oldIdent.providerSubject !== cleanNewEmail) {
      await removeAuthIdentityStrict(oldIdent.id);
      db.authIdentities = (db.authIdentities || []).filter(i => i.id !== oldIdent.id);
    }
  }

  actor.email = cleanNewEmail;
  actor.emailVerified = true;
  actor.updatedAt = new Date().toISOString();
  await persistCanonicalUserStrict(actor);

  // Preserve all existing Google & Phone identities untouched; update email login identity when password exists or active
  if (actor.passwordHash || oldEmailIdents.length > 0) {
    await attachIdentityToUser(actor, {
      provider: 'email',
      providerSubject: cleanNewEmail,
      email: cleanNewEmail,
      emailVerified: true
    });
  }

  // Keep owned script ownerEmail metadata synchronized with canonical owner email
  for (const s of db.scripts || []) {
    if (s.ownerId === actor.id && oldEmail && s.ownerEmail?.toLowerCase() === oldEmail) {
      s.ownerEmail = cleanNewEmail;
      persistScriptState(s.id);
    }
  }

  return sanitizeUser(actor);
}

async function dispatchVerificationCodeEmail(targetEmail, code, actorName = 'Writer') {
  const resendKey = (process.env.RESEND_API_KEY || '').trim();
  const webhookUrl = (process.env.MAIL_WEBHOOK_URL || '').trim();

  if (resendKey) {
    const fromAddr = (process.env.RESEND_FROM_EMAIL || 'SCRIPTORA <noreply@scriptora.studio>').trim();
    const res = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${resendKey}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        from: fromAddr,
        to: [targetEmail],
        subject: 'Verify your new SCRIPTORA account email',
        text: `Hello ${actorName},\n\nYour SCRIPTORA email verification code is: ${code}\n\nThis code expires in 15 minutes. If you did not request this change, ignore this email.`
      })
    });
    if (!res.ok) {
      const msg = await res.text().catch(() => '');
      throw Object.assign(new Error(`Unable to send verification email (${res.status}): ${msg || 'mail error'}`), { status: 502 });
    }
    return { delivered: true, transport: 'resend' };
  }

  if (webhookUrl) {
    const res = await fetch(webhookUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ to: targetEmail, code, purpose: 'email_change', recipientName: actorName })
    });
    if (!res.ok) {
      throw Object.assign(new Error('Verification email webhook failed'), { status: 502 });
    }
    return { delivered: true, transport: 'webhook' };
  }

  return { delivered: false, transport: null };
}

export function getPendingTestEmailVerificationCode(userId) {
  if (process.env.NODE_ENV !== 'test') return null;
  return pendingEmailChangeRequests.get(userId)?.testCode || null;
}

export async function requestEmailChange(currentUser, {
  newEmail,
  currentPassword = null,
  firebaseToken = null,
  newEmailFirebaseToken = null
} = {}) {
  const actor = currentUser ? findUserById(currentUser.id) : null;
  if (!actor) {
    const err = new Error('Authentication required');
    err.status = 401;
    throw err;
  }

  const targetEmail = normalizeEmail(newEmail);
  if (!targetEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(targetEmail)) {
    const err = new Error('Please enter a valid new email address.');
    err.status = 400;
    throw err;
  }

  if (actor.email && normalizeEmail(actor.email) === targetEmail) {
    const err = new Error('New email address is already your current canonical email.');
    err.status = 400;
    throw err;
  }

  const conflictUser = findUserByEmail(targetEmail);
  if (conflictUser && conflictUser.id !== actor.id) {
    const err = new Error('This email address is already registered to another SCRIPTORA account.');
    err.status = 409;
    throw err;
  }

  // Mandatory recent reauthentication before modifying canonical email
  const reauth = await verifyActorReauth(actor, { currentPassword, firebaseToken });
  if (!reauth.ok) {
    const err = new Error(
      actor.passwordHash
        ? 'Recent reauthentication required: enter your current password or verify with a linked Google/Phone identity.'
        : 'Recent reauthentication required: please verify your identity via your linked Google or Phone account.'
    );
    err.status = 401;
    err.code = 'REAUTH_REQUIRED';
    throw err;
  }

  // Option A: Ownership of newEmail proved directly via signed Google ID Token
  if (newEmailFirebaseToken) {
    const newClaims = await verifyFirebaseIdToken(newEmailFirebaseToken);
    if (!newClaims || !newClaims.emailVerified || normalizeEmail(newClaims.email) !== targetEmail) {
      const err = new Error('Verified Google account email did not match the requested new email address.');
      err.status = 400;
      throw err;
    }
    const updatedUser = await applyVerifiedEmailUpdate(actor, targetEmail);
    pendingEmailChangeRequests.delete(actor.id);
    return {
      completed: true,
      verificationMethod: 'google_oauth',
      user: updatedUser,
      connections: getUserConnectedIdentities(actor.id)
    };
  }

  // Option B: 6-digit single-use verification code to targetEmail
  const code = String(crypto.randomInt(100000, 1000000));
  const delivery = await dispatchVerificationCodeEmail(targetEmail, code, actor.displayName || actor.name);

  if (!delivery.delivered && process.env.NODE_ENV !== 'test') {
    const err = new Error(
      'Outbound email delivery (RESEND_API_KEY) is not configured on this server. Verify ownership with Google Sign-In for that email or configure email delivery.'
    );
    err.status = 422;
    err.code = 'EMAIL_VERIFICATION_TRANSPORT_UNAVAILABLE';
    throw err;
  }

  pendingEmailChangeRequests.set(actor.id, {
    userId: actor.id,
    oldEmail: actor.email || null,
    newEmail: targetEmail,
    codeHash: hashToken(code),
    attemptsRemaining: 5,
    expiresAt: Date.now() + 15 * 60 * 1000,
    ...(process.env.NODE_ENV === 'test' ? { testCode: code } : {})
  });

  return {
    completed: false,
    verificationSent: true,
    pendingEmail: targetEmail,
    expiresInSeconds: 900
  };
}

export async function confirmEmailChange(currentUser, { verificationCode = '', newEmailFirebaseToken = null } = {}) {
  const actor = currentUser ? findUserById(currentUser.id) : null;
  if (!actor) {
    const err = new Error('Authentication required');
    err.status = 401;
    throw err;
  }

  const reqEntry = pendingEmailChangeRequests.get(actor.id);
  if (!reqEntry || Date.now() > reqEntry.expiresAt) {
    pendingEmailChangeRequests.delete(actor.id);
    const err = new Error('Email verification request has expired or was not found. Please start again.');
    err.status = 410;
    throw err;
  }

  if (newEmailFirebaseToken) {
    const claims = await verifyFirebaseIdToken(newEmailFirebaseToken);
    if (!claims || !claims.emailVerified || normalizeEmail(claims.email) !== reqEntry.newEmail) {
      const err = new Error('Google verification email did not match your pending email change.');
      err.status = 400;
      throw err;
    }
  } else {
    if (reqEntry.attemptsRemaining <= 0) {
      pendingEmailChangeRequests.delete(actor.id);
      const err = new Error('Too many incorrect verification attempts. Please request a new verification code.');
      err.status = 429;
      throw err;
    }
    const cleanCode = String(verificationCode || '').trim();
    if (!cleanCode || hashToken(cleanCode) !== reqEntry.codeHash) {
      reqEntry.attemptsRemaining -= 1;
      const err = new Error(`Invalid verification code (${reqEntry.attemptsRemaining} attempts remaining).`);
      err.status = 400;
      throw err;
    }
  }

  const updatedUser = await applyVerifiedEmailUpdate(actor, reqEntry.newEmail);
  pendingEmailChangeRequests.delete(actor.id);
  return {
    completed: true,
    user: updatedUser,
    connections: getUserConnectedIdentities(actor.id)
  };
}

export async function linkPasswordToUser(currentUser, { email, password, firebaseToken = null } = {}) {
  const actor = currentUser ? findUserById(currentUser.id) : null;
  if (!actor) {
    const err = new Error('Authentication required');
    err.status = 401;
    throw err;
  }
  const targetEmail = normalizeEmail(email || actor.email);
  if (!targetEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(targetEmail)) {
    const err = new Error('A valid email address is required.');
    err.status = 400;
    throw err;
  }
  if (!password || String(password).length < 6) {
    const err = new Error('Password must be at least 6 characters long.');
    err.status = 400;
    throw err;
  }

  if (firebaseToken) {
    const reauth = await verifyActorReauth(actor, { firebaseToken });
    if (!reauth.ok) {
      const err = new Error('Identity reauthentication failed. Please sign in again with your linked provider.');
      err.status = 401;
      throw err;
    }
  }

  const emailOwner = findUserByEmail(targetEmail);
  if (emailOwner && emailOwner.id !== actor.id) {
    const err = new Error('This email address is already registered to another SCRIPTORA account.');
    err.status = 409;
    throw err;
  }

  // Note: phone-only user setting a brand new unverified email without prior email gets unverified email unless verified via Change Email flow
  const emailMatchesVerified = actor.email && normalizeEmail(actor.email) === targetEmail && Boolean(actor.emailVerified);
  actor.passwordHash = hashPassword(password);
  if (!actor.email) {
    actor.email = targetEmail;
    actor.emailVerified = Boolean(emailMatchesVerified);
  }
  await attachIdentityToUser(actor, {
    provider: 'email',
    providerSubject: actor.email,
    email: actor.email,
    emailVerified: Boolean(actor.emailVerified)
  });

  return sanitizeUser(actor);
}

export async function changePassword(currentUser, { currentPassword, newPassword } = {}) {
  const actor = currentUser ? findUserById(currentUser.id) : null;
  if (!actor) {
    const err = new Error('Authentication required');
    err.status = 401;
    throw err;
  }
  if (!actor.passwordHash) {
    const err = new Error('This account does not have a password yet. Use Link Email & Password instead.');
    err.status = 400;
    throw err;
  }
  if (!currentPassword || !verifyPassword(currentPassword, actor.passwordHash)) {
    const err = new Error('Current password is incorrect.');
    err.status = 401;
    throw err;
  }
  if (!newPassword || String(newPassword).length < 6) {
    const err = new Error('New password must be at least 6 characters long.');
    err.status = 400;
    throw err;
  }

  actor.passwordHash = hashPassword(newPassword);
  actor.updatedAt = new Date().toISOString();
  await persistCanonicalUserStrict(actor);
  return sanitizeUser(actor);
}

export async function resetPasswordViaVerifiedIdentity({ email, firebaseToken, newPassword } = {}) {
  const cleanEmail = normalizeEmail(email);
  if (!cleanEmail) {
    const err = new Error('Please provide your account email address.');
    err.status = 400;
    throw err;
  }
  if (!newPassword || String(newPassword).length < 6) {
    const err = new Error('New password must be at least 6 characters long.');
    err.status = 400;
    throw err;
  }

  const user = findUserByEmail(cleanEmail);
  if (!user) {
    const err = new Error('No SCRIPTORA account found for that email.');
    err.status = 404;
    throw err;
  }

  const fbClaims = firebaseToken ? await verifyFirebaseIdToken(firebaseToken) : null;
  if (!fbClaims) {
    const err = new Error('Identity verification via your linked Google or Phone OTP account is required before resetting password.');
    err.status = 401;
    throw err;
  }

  // Ensure the verified Firebase token belongs strictly to THIS canonical user
  const matchedGoogle = fbClaims.email && normalizeEmail(fbClaims.email) === cleanEmail && fbClaims.emailVerified;
  const matchedPhone = fbClaims.phoneNumber && user.phone && normalizePhoneE164(fbClaims.phoneNumber) === normalizePhoneE164(user.phone);
  const matchedLinkedIdent = (db.authIdentities || []).some(
    i => i.userId === user.id && i.status === 'active' &&
      ((fbClaims.firebaseUid && i.firebaseUid === fbClaims.firebaseUid) ||
       (fbClaims.providerSubject && i.providerSubject === fbClaims.providerSubject))
  );

  if (!matchedGoogle && !matchedPhone && !matchedLinkedIdent) {
    const err = new Error('The verified Google or Phone identity does not belong to this SCRIPTORA account.');
    err.status = 403;
    throw err;
  }

  user.passwordHash = hashPassword(newPassword);
  user.updatedAt = new Date().toISOString();
  await persistCanonicalUserStrict(user);
  await revokeAllUserSessions(user.id);

  return await issueSessionBundle(user, 'email');
}

export async function refreshSession(rawRefreshToken) {
  if (!rawRefreshToken || typeof rawRefreshToken !== 'string') {
    const err = new Error('Refresh token is required');
    err.status = 401;
    throw err;
  }

  const hashed = hashToken(rawRefreshToken);
  const nowMs = Date.now();
  const sess = (db.authSessions || []).find(
    s => s.refreshTokenHash === hashed && !s.revokedAt && new Date(s.expiresAt).getTime() > nowMs
  );

  if (!sess) {
    const err = new Error('Session expired or revoked. Please sign in again.');
    err.status = 401;
    throw err;
  }

  const user = findUserById(sess.userId);
  if (!user) {
    const err = new Error('Account no longer active.');
    err.status = 401;
    throw err;
  }

  // Rotate session: revoke old sessionId + old refreshTokenHash immediately
  const nowIso = new Date().toISOString();
  sess.revokedAt = nowIso;
  if (!db.revokedTokens) db.revokedTokens = {};
  db.revokedTokens[sess.sessionId] = Math.floor(Date.now() / 1000) + ACCESS_TOKEN_TTL_SECONDS;
  await Promise.all([
    persistSessionRecordStrict(sess),
    persistRevokedTokensState()
  ]);

  return await issueSessionBundle(user, sess.provider || 'session', sess.deviceLabel || '');
}

async function revokeAllUserSessions(userId) {
  if (!userId) return;
  const nowIso = new Date().toISOString();
  const expSec = Math.floor(Date.now() / 1000) + ACCESS_TOKEN_TTL_SECONDS;
  if (!db.revokedTokens) db.revokedTokens = {};

  for (const s of (db.authSessions || [])) {
    if (s.userId === userId && !s.revokedAt) {
      s.revokedAt = nowIso;
      db.revokedTokens[s.sessionId] = expSec;
      await persistSessionRecordStrict(s).catch(() => {});
    }
  }
  await persistRevokedTokensState();
}

function revokeTokenFromHeader(authHeaderOrToken) {
  if (!authHeaderOrToken || typeof authHeaderOrToken !== 'string') return false;
  const rawToken = authHeaderOrToken.startsWith('Bearer ')
    ? authHeaderOrToken.slice(7).trim()
    : authHeaderOrToken.trim();
  const payload = decodeSignedJwtPayload(rawToken);
  if (!payload || !payload.jti) return false;
  if (!db.revokedTokens) db.revokedTokens = {};
  db.revokedTokens[payload.jti] = payload.exp || (Math.floor(Date.now() / 1000) + ACCESS_TOKEN_TTL_SECONDS);

  const sess = (db.authSessions || []).find(s => s.sessionId === payload.jti);
  if (sess && !sess.revokedAt) {
    sess.revokedAt = new Date().toISOString();
    persistSessionRecordStrict(sess).catch(() => {});
  }
  return true;
}

export async function signOut(authHeaderOrToken = '', refreshToken = null) {
  let revoked = revokeTokenFromHeader(authHeaderOrToken);
  if (refreshToken) {
    const hashed = hashToken(refreshToken);
    const sess = (db.authSessions || []).find(s => s.refreshTokenHash === hashed && !s.revokedAt);
    if (sess) {
      sess.revokedAt = new Date().toISOString();
      if (!db.revokedTokens) db.revokedTokens = {};
      db.revokedTokens[sess.sessionId] = Math.floor(Date.now() / 1000) + ACCESS_TOKEN_TTL_SECONDS;
      await persistSessionRecordStrict(sess);
      revoked = true;
    }
  }
  if (revoked) {
    await persistRevokedTokensState();
  }
  if (process.env.NODE_ENV === 'test') {
    db.currentUser = null;
  }
  return { success: true, revoked };
}

export async function signOutAll(currentUser) {
  if (!currentUser?.id) {
    const err = new Error('Authentication required');
    err.status = 401;
    throw err;
  }
  await revokeAllUserSessions(currentUser.id);
  return { success: true };
}

export async function deleteAccount(confirmationText, currentUser = null, authHeaderOrToken = '') {
  const targetUser = currentUser || (!isStrictAuth() && process.env.NODE_ENV === 'test' ? db.currentUser : null);
  if (!targetUser || !targetUser.id) {
    const err = new Error('Authentication required to delete account.');
    err.status = 401;
    throw err;
  }

  const cleanConfirmation = (confirmationText || '').trim().toUpperCase();
  if (cleanConfirmation !== 'DELETE MY ACCOUNT') {
    const err = new Error('Confirmation mismatch. Please type "DELETE MY ACCOUNT" exactly to confirm account deletion.');
    err.status = 400;
    throw err;
  }

  const deletingEmail = normalizeEmail(targetUser.email) || '';
  const deletingId = String(targetUser.id);
  const persistenceMode = getPersistenceMode();

  const scriptsToKeep = [];
  const scriptsToDelete = [];
  const ownershipTransfers = [];

  for (const script of (db.scripts || [])) {
    const isOwned = (script.ownerId && String(script.ownerId) === deletingId) ||
      (deletingEmail && script.ownerEmail && script.ownerEmail.toLowerCase() === deletingEmail);
    if (!isOwned) {
      scriptsToKeep.push(script);
      continue;
    }

    const collabs = db.collaborators[script.id] || [];
    const remainingCollabs = collabs.filter(c =>
      (!deletingEmail || (c.email || '').toLowerCase() !== deletingEmail) && String(c.id) !== deletingId
    );

    if (remainingCollabs.length > 0) {
      const updatedCollabs = remainingCollabs.map(c => ({ ...c }));
      if (!updatedCollabs.some(c => c.role === 'Owner')) {
        updatedCollabs[0].role = 'Owner';
      }
      ownershipTransfers.push({ script, updatedCollabs });
      scriptsToKeep.push(script);
    } else {
      scriptsToDelete.push(script.id);
    }
  }

  const userIdentityIds = (db.authIdentities || []).filter(i => i.userId === deletingId).map(i => i.id);
  const userSessionIds = (db.authSessions || []).filter(s => s.userId === deletingId).map(s => s.sessionId);

  // Revoke active JWTs before deleting registry records
  await revokeAllUserSessions(deletingId);
  if (revokeTokenFromHeader(authHeaderOrToken)) {
    await persistRevokedTokensState();
  }

  if (persistenceMode !== 'memory') {
    for (const { script, updatedCollabs } of ownershipTransfers) {
      script.ownerId = updatedCollabs[0].id;
      script.ownerEmail = updatedCollabs[0].email || '';
      db.collaborators[script.id] = updatedCollabs;
      const persisted = await persistScriptState(script.id);
      if (!persisted) {
        const err = new Error('Failed to transfer shared script ownership in cloud storage.');
        err.status = 502;
        throw err;
      }
    }

    for (const scriptId of scriptsToDelete) {
      await Promise.all([
        deleteShard('scripts', scriptId),
        deleteShard('storyboards', scriptId)
      ]);
    }

    await deleteAccountFromRegistryStrict(deletingId, userIdentityIds, userSessionIds);
    await Promise.all([
      deleteShard('notifications', deletingId),
      deletingEmail ? deleteShard('userkeys', hashIdentifier(deletingEmail)) : Promise.resolve(true)
    ]);
  } else {
    for (const { script, updatedCollabs } of ownershipTransfers) {
      script.ownerId = updatedCollabs[0].id;
      script.ownerEmail = updatedCollabs[0].email || '';
      db.collaborators[script.id] = updatedCollabs;
    }
  }

  db.scripts = scriptsToKeep;
  for (const scriptId of scriptsToDelete) {
    delete db.screenplays[scriptId];
    delete db.collaborators[scriptId];
    delete db.versions[scriptId];
    delete db.joinCodes[scriptId];
    delete db.accessRequests[scriptId];
    delete db.invitations[scriptId];
    delete db.securityActivity[scriptId];
    delete db.e2ee[scriptId];
    if (Array.isArray(db.storyboards)) {
      db.storyboards = db.storyboards.filter(sb => sb.scriptId !== scriptId);
    }
  }

  if (Array.isArray(db.productionCallSheets)) {
    for (const cs of db.productionCallSheets) {
      if (cs.approvedBy && (cs.approvedBy.includes(targetUser.name) || cs.approvedBy.includes(targetUser.displayName))) {
        cs.approvedBy = 'Former Member (Deleted)';
      }
    }
  }

  // Purge in-memory canonical user, identities, sessions, settings & notifications
  db.users = db.users.filter(u => u.id !== deletingId);
  db.authIdentities = (db.authIdentities || []).filter(i => i.userId !== deletingId);
  db.authSessions = (db.authSessions || []).filter(s => s.userId !== deletingId);
  delete db.userSettings[deletingId];
  delete db.notificationsByUser[deletingId];
  if (deletingEmail && db.userKeys) {
    delete db.userKeys[deletingEmail];
  }

  if (process.env.NODE_ENV === 'test') {
    db.currentUser = null;
  }

  return {
    success: true,
    message: 'Account and associated personal records have been permanently deleted.',
    deletedUserId: deletingId
  };
}

let cachedGoogleCerts = null;
let certsExpiry = 0;

export async function fetchGooglePublicCerts() {
  if (process.env.NODE_ENV === 'test' && process.env.SCRIPTORA_TEST_FIREBASE_CERT_JSON) {
    try {
      return JSON.parse(process.env.SCRIPTORA_TEST_FIREBASE_CERT_JSON);
    } catch {}
  }
  const now = Date.now();
  if (cachedGoogleCerts && certsExpiry > now) {
    return cachedGoogleCerts;
  }
  try {
    const res = await fetch('https://www.googleapis.com/robot/v1/metadata/x509/securetoken@system.gserviceaccount.com');
    if (res.ok) {
      const data = await res.json();
      cachedGoogleCerts = data;
      const cc = res.headers.get('cache-control') || '';
      const match = cc.match(/max-age=(\d+)/i);
      const maxAgeSec = match ? parseInt(match[1], 10) : 21600;
      certsExpiry = now + maxAgeSec * 1000;
      return cachedGoogleCerts;
    }
  } catch (err) {
    console.warn('[authService] Could not reach Google public certs endpoint:', err.message);
  }
  return cachedGoogleCerts || {};
}

// Pure cryptographic Firebase ID Token verifier (never mutates db.users on verification!)
export async function verifyFirebaseIdToken(token) {
  if (!token || typeof token !== 'string') return null;

  const parts = token.split('.');
  if (parts.length !== 3) return null;

  try {
    const headerJson = Buffer.from(parts[0], 'base64url').toString('utf8');
    const header = JSON.parse(headerJson);
    if (header.alg !== 'RS256' || !header.kid) {
      return null;
    }

    const certs = await fetchGooglePublicCerts();
    const cert = certs[header.kid];
    if (!cert) {
      return null;
    }

    const signingInput = Buffer.from(`${parts[0]}.${parts[1]}`);
    const signature = Buffer.from(parts[2], 'base64url');
    const isSignatureValid = crypto.verify('sha256', signingInput, cert, signature);
    if (!isSignatureValid) {
      console.warn('[authService] Cryptographic signature verification failed');
      return null;
    }

    const payloadJson = Buffer.from(parts[1], 'base64url').toString('utf8');
    const payload = JSON.parse(payloadJson);
    const nowSec = Math.floor(Date.now() / 1000);
    const projectId = process.env.FIREBASE_PROJECT_ID || process.env.VITE_FIREBASE_PROJECT_ID || 'scriptora-1801';

    if (!payload.exp || payload.exp <= nowSec) return null;
    if (payload.iat && payload.iat > nowSec + 300) return null;
    if (payload.aud !== projectId) return null;
    if (payload.iss !== `https://securetoken.google.com/${projectId}`) return null;
    if (!payload.sub || typeof payload.sub !== 'string' || payload.sub.trim() === '') return null;

    const signInProvider = payload.firebase?.sign_in_provider || 'firebase';
    const googleSub = Array.isArray(payload.firebase?.identities?.['google.com'])
      ? payload.firebase.identities['google.com'][0]
      : null;

    return {
      firebaseUid: payload.sub,
      signInProvider,
      provider: signInProvider === 'google.com' ? 'google' : (signInProvider === 'phone' ? 'phone' : 'firebase'),
      providerSubject: googleSub || (signInProvider === 'phone' ? normalizePhoneE164(payload.phone_number) : null) || payload.sub,
      email: payload.email ? normalizeEmail(payload.email) : null,
      emailVerified: payload.email_verified === true,
      phoneNumber: payload.phone_number ? normalizePhoneE164(payload.phone_number) : null,
      name: payload.name || payload.displayName || (payload.email ? payload.email.split('@')[0] : ''),
      avatarUrl: payload.picture || ''
    };
  } catch {
    return null;
  }
}

export async function verifyAuthToken(authHeader, allowSessionFallback = true) {
  const strict = isStrictAuth();
  const isTestEnv = (process.env.NODE_ENV === 'test' || process.env.NODE_ENV === 'development') && !strict;

  if (authHeader) {
    const match = authHeader.match(/^Bearer\s+(.+)$/i);
    const token = match ? match[1].trim() : authHeader.trim();
    if (token) {
      // 1. Cryptographic HS256 Session JWT
      const jwtUser = verifySessionJwt(token);
      if (jwtUser) {
        return jwtUser;
      }

      // 2. Cryptographic RS256 Firebase ID Token -> resolve EXISTING canonical user only
      const fbClaims = await verifyFirebaseIdToken(token);
      if (fbClaims) {
        const ident = (db.authIdentities || []).find(
          i => i.status === 'active' &&
            ((i.firebaseUid && i.firebaseUid === fbClaims.firebaseUid) ||
             (fbClaims.providerSubject && i.providerSubject === fbClaims.providerSubject))
        );
        if (ident) {
          const user = findUserById(ident.userId);
          if (user) return sanitizeUser(user);
        }
        const byFb = db.users.find(u => u.accountStatus !== 'deleted' && (u.firebaseUid === fbClaims.firebaseUid || u.id === fbClaims.firebaseUid));
        if (byFb) return sanitizeUser(byFb);
      }

      // 3. Test-only helpers (NEVER active when NODE_ENV === 'production')
      if (process.env.NODE_ENV === 'test') {
        if (token.startsWith('mock-user:')) {
          const parts = token.split(':');
          return { id: parts[1], uid: parts[1], email: (parts[2] || '').toLowerCase(), name: parts[3] || 'Mock User' };
        }
        if (!strict) {
          if (token === 'dev-token' || token === 'test-token') {
            return db.currentUser || { id: 'test-user', uid: 'test-user', name: 'Test User', email: 'test@scriptora.studio' };
          }
          if (token.startsWith('token-')) {
            const parts = token.split('-');
            const tokenUid = parts[1];
            if (tokenUid) {
              return {
                id: tokenUid,
                uid: tokenUid,
                email: `${tokenUid}@scriptora.studio`,
                name: `Writer ${tokenUid.slice(0, 6)}`
              };
            }
          }
          if (db.currentUser && (token === db.currentUser.id || token === db.currentUser.email)) {
            return db.currentUser;
          }
          for (const list of Object.values(db.collaborators || {})) {
            const found = list.find(c => c.id === token || c.email === token);
            if (found) return found;
          }
        }
      }

      return null;
    }
  }

  if (allowSessionFallback && isTestEnv && db.currentUser) {
    return db.currentUser;
  }

  return null;
}

export function checkScriptAccess(user, scriptId, requiredRole = 'Viewer') {
  if (!user || !user.id) {
    return { allowed: false, status: 401, error: 'Authentication required' };
  }

  const script = (db.scripts || []).find(s => s.id === scriptId);
  if (!script) {
    return { allowed: false, status: 404, error: 'Script not found' };
  }

  const uid = String(user.id);
  const fbUid = user.firebaseUid ? String(user.firebaseUid) : null;
  const email = (user.email || '').toLowerCase().trim();

  const isOwner = (script.ownerId && (String(script.ownerId) === uid || (fbUid && String(script.ownerId) === fbUid))) ||
    (email && script.ownerEmail && script.ownerEmail.toLowerCase().trim() === email);

  if (isOwner) {
    return { allowed: true, role: 'Owner' };
  }

  if (script.isTemplate === true && script.ownerId === 'system' && requiredRole === 'Viewer') {
    return { allowed: true, role: 'Viewer' };
  }

  const collabs = (db.collaborators && db.collaborators[scriptId]) || [];
  const member = collabs.find(c =>
    (c.id && String(c.id) === uid) ||
    (fbUid && c.id && String(c.id) === fbUid) ||
    (email && c.email && c.email.toLowerCase().trim() === email)
  );

  if (!member) {
    return { allowed: false, status: 403, error: 'Access denied: You are not authorized for this project' };
  }

  const role = member.role || 'Viewer';
  const roleLevels = { Viewer: 1, 'Script Doctor': 2, Editor: 3, Producer: 3, Owner: 4 };
  const userLevel = roleLevels[role] || 1;
  const reqLevel = roleLevels[requiredRole] || 1;

  if (userLevel < reqLevel) {
    return { allowed: false, status: 403, error: `Insufficient permissions: Requires ${requiredRole} access` };
  }

  return { allowed: true, role };
}
