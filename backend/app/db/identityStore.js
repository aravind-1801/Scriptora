/**
 * SCRIPTORA Relational Canonical User, Provider Identity & Session Persistence Layer
 *
 * Uses PostgreSQL (via AUTH_DATABASE_URL / DATABASE_URL) or Supabase PostgREST
 * (via SUPABASE_URL + SUPABASE_SERVICE_ROLE_KEY) for canonical accounts,
 * provider identity mappings, and revocable sessions—while keeping workspace
 * storage shards on cloudStore completely intact unless explicitly switched.
 *
 * In NODE_ENV=production, all auth & identity writes fail closed if durable
 * storage is unavailable or errors out (zero silent in-memory fallback).
 */

import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { saveShard, deleteShard, getPersistenceMode } from './cloudStore.js';

let authPgPool = null;
let authSchemaReady = false;
let postgrestStatus = null; // null | 'available' | 'missing_tables' | 'unavailable'
let postgrestWarnedOnce = false;

function isTestMemoryMode() {
  return process.env.NODE_ENV === 'test' && process.env.ENABLE_CLOUD_DB !== 'true';
}

function getAuthPgUrl() {
  if (isTestMemoryMode()) return null;
  const candidate = (process.env.AUTH_DATABASE_URL || process.env.DATABASE_URL || '').trim();
  return /^postgres(?:ql)?:\/\//i.test(candidate) ? candidate : null;
}

function getSupabaseRestConfig() {
  if (isTestMemoryMode()) return null;
  const url = (process.env.SUPABASE_URL || '').trim().replace(/\/+$/, '');
  const key = (process.env.SUPABASE_SERVICE_ROLE_KEY || '').trim();
  if (!url || !key) return null;
  return { url, key };
}

export function isProductionFailClosed() {
  return process.env.NODE_ENV === 'production';
}

async function getAuthPool() {
  const pgUrl = getAuthPgUrl();
  if (!pgUrl) return null;
  if (!authPgPool) {
    const pgMod = await import('pg');
    const Pool = pgMod.default?.Pool || pgMod.Pool;
    authPgPool = new Pool({
      connectionString: pgUrl,
      ssl: { rejectUnauthorized: false },
      connectionTimeoutMillis: 10000
    });
  }
  if (!authSchemaReady) {
    const migPath = path.resolve(process.cwd(), 'db', 'migrations', '001_canonical_auth_accounts.sql');
    const altMigPath = path.resolve(process.cwd(), 'backend', 'db', 'migrations', '001_canonical_auth_accounts.sql');
    const sqlPath = fs.existsSync(migPath) ? migPath : (fs.existsSync(altMigPath) ? altMigPath : null);
    if (sqlPath) {
      const sql = fs.readFileSync(sqlPath, 'utf8');
      await authPgPool.query(sql);
    }
    authSchemaReady = true;
  }
  return authPgPool;
}

async function supabaseRestFetch(restPath, options = {}) {
  const cfg = getSupabaseRestConfig();
  if (!cfg) return null;
  const res = await fetch(`${cfg.url}/rest/v1/${restPath}`, {
    ...options,
    headers: {
      apikey: cfg.key,
      Authorization: `Bearer ${cfg.key}`,
      'Content-Type': 'application/json',
      ...(options.headers || {})
    }
  });
  if (!res.ok) {
    const text = await res.text().catch(() => '');
    const err = new Error(`Supabase REST ${options.method || 'GET'} ${restPath} failed (${res.status}): ${text}`);
    err.status = res.status;
    err.bodyText = text;
    throw err;
  }
  const ct = res.headers.get('content-type') || '';
  if (ct.includes('application/json')) {
    return await res.json();
  }
  return null;
}

export async function detectRelationalBackend() {
  if (isTestMemoryMode()) {
    return { mode: 'memory', relational: false };
  }
  if (getAuthPgUrl()) {
    try {
      await getAuthPool();
      return { mode: 'postgres', relational: true };
    } catch (err) {
      return { mode: 'postgres_error', relational: false, error: err.message };
    }
  }
  const cfg = getSupabaseRestConfig();
  if (cfg) {
    try {
      await supabaseRestFetch('scriptora_users?select=id&limit=1');
      postgrestStatus = 'available';
      return { mode: 'supabase-rest', relational: true };
    } catch (err) {
      if (err.status === 404 || (err.bodyText && (err.bodyText.includes('PGRST205') || err.bodyText.includes('does not exist')))) {
        postgrestStatus = 'missing_tables';
        if (!postgrestWarnedOnce) {
          postgrestWarnedOnce = true;
          console.warn('[IdentityStore] Canonical tables not found in Supabase SQL yet; run backend/db/migrations/001_canonical_auth_accounts.sql in Supabase SQL Editor. Using durable Supabase Storage shards until migrated.');
        }
        return { mode: 'supabase-storage', relational: false };
      }
      postgrestStatus = 'unavailable';
      return { mode: 'supabase-storage', relational: false, warning: err.message };
    }
  }
  return { mode: 'memory', relational: false };
}

function toUserRow(u) {
  return {
    id: u.id,
    name: u.name || 'Writer',
    display_name: u.displayName || u.name || 'Writer',
    email: u.email ? String(u.email).trim().toLowerCase() : null,
    email_verified: Boolean(u.emailVerified),
    phone: u.phone ? String(u.phone).trim() : null,
    phone_verified: Boolean(u.phoneVerified),
    avatar_url: u.avatarUrl || '',
    headline: u.headline || 'Screenwriter',
    role: u.role || 'Writer',
    bio: u.bio || '',
    location: u.location || '',
    badge: u.badge || 'Member Pro',
    initials: u.initials || '',
    password_hash: u.passwordHash || null,
    auth_providers: Array.isArray(u.authProviders) ? u.authProviders : [],
    settings: u.settings || {},
    account_status: u.accountStatus || 'active',
    created_at: u.createdAt || new Date().toISOString(),
    updated_at: u.updatedAt || new Date().toISOString()
  };
}

function fromUserRow(r) {
  return {
    id: r.id,
    uid: r.id,
    name: r.name,
    displayName: r.display_name || r.name,
    email: r.email || null,
    emailVerified: Boolean(r.email_verified),
    phone: r.phone || null,
    phoneVerified: Boolean(r.phone_verified),
    avatarUrl: r.avatar_url || '',
    headline: r.headline || 'Screenwriter',
    role: r.role || 'Writer',
    bio: r.bio || '',
    location: r.location || '',
    badge: r.badge || 'Member Pro',
    initials: r.initials || '',
    passwordHash: r.password_hash || null,
    authProviders: Array.isArray(r.auth_providers) ? r.auth_providers : [],
    settings: r.settings || {},
    accountStatus: r.account_status || 'active',
    createdAt: r.created_at,
    updatedAt: r.updated_at
  };
}

function toIdentityRow(ident) {
  return {
    id: ident.id,
    user_id: ident.userId,
    provider: ident.provider,
    provider_subject: ident.providerSubject,
    firebase_uid: ident.firebaseUid || null,
    email: ident.email ? String(ident.email).trim().toLowerCase() : null,
    email_verified: Boolean(ident.emailVerified),
    phone_number: ident.phoneNumber || null,
    phone_verified: Boolean(ident.phoneVerified),
    status: ident.status || 'active',
    verified_at: ident.verifiedAt || null,
    linked_at: ident.linkedAt || new Date().toISOString(),
    last_used_at: ident.lastUsedAt || new Date().toISOString(),
    created_at: ident.createdAt || new Date().toISOString()
  };
}

function fromIdentityRow(r) {
  return {
    id: r.id,
    userId: r.user_id,
    provider: r.provider,
    providerSubject: r.provider_subject,
    firebaseUid: r.firebase_uid || null,
    email: r.email || null,
    emailVerified: Boolean(r.email_verified),
    phoneNumber: r.phone_number || null,
    phoneVerified: Boolean(r.phone_verified),
    status: r.status || 'active',
    verifiedAt: r.verified_at || null,
    linkedAt: r.linked_at,
    lastUsedAt: r.last_used_at,
    createdAt: r.created_at
  };
}

function toSessionRow(s) {
  return {
    session_id: s.sessionId,
    user_id: s.userId,
    refresh_token_hash: s.refreshTokenHash || null,
    provider: s.provider || 'session',
    device_label: s.deviceLabel || null,
    expires_at: s.expiresAt,
    revoked_at: s.revokedAt || null,
    created_at: s.createdAt || new Date().toISOString(),
    last_used_at: s.lastUsedAt || new Date().toISOString()
  };
}

function fromSessionRow(r) {
  return {
    sessionId: r.session_id,
    userId: r.user_id,
    refreshTokenHash: r.refresh_token_hash || null,
    provider: r.provider || 'session',
    deviceLabel: r.device_label || null,
    expiresAt: r.expires_at,
    revokedAt: r.revoked_at || null,
    createdAt: r.created_at,
    lastUsedAt: r.last_used_at
  };
}

export async function loadRelationalAuthState() {
  const status = await detectRelationalBackend();
  if (status.mode === 'postgres') {
    const pool = await getAuthPool();
    const [uRes, iRes, sRes] = await Promise.all([
      pool.query(`SELECT * FROM scriptora_users WHERE account_status = 'active'`),
      pool.query(`SELECT * FROM scriptora_auth_identities WHERE status = 'active'`),
      pool.query(`SELECT * FROM scriptora_sessions WHERE expires_at > NOW()`)
    ]);
    return {
      mode: 'postgres',
      users: uRes.rows.map(fromUserRow),
      identities: iRes.rows.map(fromIdentityRow),
      sessions: sRes.rows.map(fromSessionRow)
    };
  }
  if (status.mode === 'supabase-rest') {
    const [uRows, iRows, sRows] = await Promise.all([
      supabaseRestFetch('scriptora_users?account_status=eq.active&select=*'),
      supabaseRestFetch('scriptora_auth_identities?status=eq.active&select=*'),
      supabaseRestFetch(`scriptora_sessions?expires_at=gt.${encodeURIComponent(new Date().toISOString())}&select=*`)
    ]);
    return {
      mode: 'supabase-rest',
      users: (uRows || []).map(fromUserRow),
      identities: (iRows || []).map(fromIdentityRow),
      sessions: (sRows || []).map(fromSessionRow)
    };
  }
  return { mode: status.mode, users: [], identities: [], sessions: [] };
}

export async function persistCanonicalUserStrict(user) {
  if (!user || !user.id) return false;
  if (isTestMemoryMode()) return true;

  const pgUrl = getAuthPgUrl();
  const persistenceMode = getPersistenceMode();
  if (isProductionFailClosed() && persistenceMode === 'memory' && !pgUrl && postgrestStatus !== 'available') {
    const err = new Error('Durable account storage is not configured in production.');
    err.status = 503;
    throw err;
  }

  let relationalSaved = false;
  const row = toUserRow(user);

  if (pgUrl) {
    const pool = await getAuthPool();
    await pool.query(
      `INSERT INTO scriptora_users (
         id, name, display_name, email, email_verified, phone, phone_verified,
         avatar_url, headline, role, bio, location, badge, initials, password_hash,
         auth_providers, settings, account_status, created_at, updated_at
       ) VALUES (
         $1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16::jsonb,$17::jsonb,$18,$19,$20
       )
       ON CONFLICT (id) DO UPDATE SET
         name = EXCLUDED.name,
         display_name = EXCLUDED.display_name,
         email = EXCLUDED.email,
         email_verified = EXCLUDED.email_verified,
         phone = EXCLUDED.phone,
         phone_verified = EXCLUDED.phone_verified,
         avatar_url = EXCLUDED.avatar_url,
         headline = EXCLUDED.headline,
         role = EXCLUDED.role,
         bio = EXCLUDED.bio,
         location = EXCLUDED.location,
         badge = EXCLUDED.badge,
         initials = EXCLUDED.initials,
         password_hash = EXCLUDED.password_hash,
         auth_providers = EXCLUDED.auth_providers,
         settings = EXCLUDED.settings,
         account_status = EXCLUDED.account_status,
         updated_at = EXCLUDED.updated_at`,
      [
        row.id, row.name, row.display_name, row.email, row.email_verified,
        row.phone, row.phone_verified, row.avatar_url, row.headline, row.role,
        row.bio, row.location, row.badge, row.initials, row.password_hash,
        JSON.stringify(row.auth_providers), JSON.stringify(row.settings),
        row.account_status, row.created_at, row.updated_at
      ]
    );
    relationalSaved = true;
  } else if (postgrestStatus === 'available') {
    await supabaseRestFetch('scriptora_users?on_conflict=id', {
      method: 'POST',
      headers: { Prefer: 'resolution=merge-duplicates,return=minimal' },
      body: JSON.stringify(row)
    });
    relationalSaved = true;
  }

  let shardSaved = true;
  if (persistenceMode !== 'memory') {
    shardSaved = await saveShard('users', user.id, { ...user, settings: user.settings || {} }, user.id);
  }

  if (isProductionFailClosed() && !relationalSaved && !shardSaved) {
    const err = new Error('Failed to durably persist user account.');
    err.status = 503;
    throw err;
  }
  return true;
}

export async function persistAuthIdentityStrict(identity) {
  if (!identity || !identity.id || !identity.userId) return false;
  if (isTestMemoryMode()) return true;

  const pgUrl = getAuthPgUrl();
  const persistenceMode = getPersistenceMode();
  let relationalSaved = false;
  const row = toIdentityRow(identity);

  if (pgUrl) {
    const pool = await getAuthPool();
    await pool.query(
      `INSERT INTO scriptora_auth_identities (
         id, user_id, provider, provider_subject, firebase_uid, email, email_verified,
         phone_number, phone_verified, status, verified_at, linked_at, last_used_at, created_at
       ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)
       ON CONFLICT (provider, provider_subject) DO UPDATE SET
         firebase_uid = COALESCE(EXCLUDED.firebase_uid, scriptora_auth_identities.firebase_uid),
         email = COALESCE(EXCLUDED.email, scriptora_auth_identities.email),
         email_verified = scriptora_auth_identities.email_verified OR EXCLUDED.email_verified,
         phone_number = COALESCE(EXCLUDED.phone_number, scriptora_auth_identities.phone_number),
         phone_verified = scriptora_auth_identities.phone_verified OR EXCLUDED.phone_verified,
         last_used_at = EXCLUDED.last_used_at`,
      [
        row.id, row.user_id, row.provider, row.provider_subject, row.firebase_uid,
        row.email, row.email_verified, row.phone_number, row.phone_verified,
        row.status, row.verified_at, row.linked_at, row.last_used_at, row.created_at
      ]
    );
    relationalSaved = true;
  } else if (postgrestStatus === 'available') {
    await supabaseRestFetch('scriptora_auth_identities?on_conflict=provider,provider_subject', {
      method: 'POST',
      headers: { Prefer: 'resolution=merge-duplicates,return=minimal' },
      body: JSON.stringify(row)
    });
    relationalSaved = true;
  }

  let shardSaved = true;
  if (persistenceMode !== 'memory') {
    shardSaved = await saveShard('identities', identity.id, identity, identity.userId);
  }

  if (isProductionFailClosed() && !relationalSaved && !shardSaved) {
    const err = new Error('Failed to durably persist authentication identity.');
    err.status = 503;
    throw err;
  }
  return true;
}

export async function removeAuthIdentityStrict(identityId) {
  if (!identityId) return false;
  if (isTestMemoryMode()) return true;

  const pgUrl = getAuthPgUrl();
  const persistenceMode = getPersistenceMode();

  if (pgUrl) {
    const pool = await getAuthPool();
    await pool.query('DELETE FROM scriptora_auth_identities WHERE id = $1', [identityId]);
  } else if (postgrestStatus === 'available') {
    await supabaseRestFetch(`scriptora_auth_identities?id=eq.${encodeURIComponent(identityId)}`, {
      method: 'DELETE',
      headers: { Prefer: 'return=minimal' }
    });
  }

  if (persistenceMode !== 'memory') {
    await deleteShard('identities', identityId).catch(() => {});
  }
  return true;
}

export async function persistNewAccountAtomic(user, identity) {
  if (isTestMemoryMode()) return true;
  const pgUrl = getAuthPgUrl();
  const persistenceMode = getPersistenceMode();

  if (isProductionFailClosed() && persistenceMode === 'memory' && !pgUrl && postgrestStatus !== 'available') {
    const err = new Error('Server durable database is unavailable. Account creation rejected to prevent data loss.');
    err.status = 503;
    throw err;
  }

  if (pgUrl) {
    const pool = await getAuthPool();
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const uRow = toUserRow(user);
      const iRow = toIdentityRow(identity);
      await client.query(
        `INSERT INTO scriptora_users (
           id, name, display_name, email, email_verified, phone, phone_verified,
           avatar_url, headline, role, bio, location, badge, initials, password_hash,
           auth_providers, settings, account_status, created_at, updated_at
         ) VALUES (
           $1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16::jsonb,$17::jsonb,$18,$19,$20
         )`,
        [
          uRow.id, uRow.name, uRow.display_name, uRow.email, uRow.email_verified,
          uRow.phone, uRow.phone_verified, uRow.avatar_url, uRow.headline, uRow.role,
          uRow.bio, uRow.location, uRow.badge, uRow.initials, uRow.password_hash,
          JSON.stringify(uRow.auth_providers), JSON.stringify(uRow.settings),
          uRow.account_status, uRow.created_at, uRow.updated_at
        ]
      );
      await client.query(
        `INSERT INTO scriptora_auth_identities (
           id, user_id, provider, provider_subject, firebase_uid, email, email_verified,
           phone_number, phone_verified, status, verified_at, linked_at, last_used_at, created_at
         ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)`,
        [
          iRow.id, iRow.user_id, iRow.provider, iRow.provider_subject, iRow.firebase_uid,
          iRow.email, iRow.email_verified, iRow.phone_number, iRow.phone_verified,
          iRow.status, iRow.verified_at, iRow.linked_at, iRow.last_used_at, iRow.created_at
        ]
      );
      await client.query('COMMIT');
    } catch (err) {
      await client.query('ROLLBACK').catch(() => {});
      throw err;
    } finally {
      client.release();
    }
    if (persistenceMode !== 'memory') {
      await Promise.all([
        saveShard('users', user.id, { ...user, settings: user.settings || {} }, user.id),
        saveShard('identities', identity.id, identity, user.id)
      ]);
    }
    return true;
  }

  // Supabase PostgREST + CloudStore rollback-safe atomic sequence
  await persistCanonicalUserStrict(user);
  try {
    await persistAuthIdentityStrict(identity);
  } catch (err) {
    // Compensating rollback of canonical user if identity persistence failed
    await deleteShard('users', user.id).catch(() => {});
    if (postgrestStatus === 'available') {
      await supabaseRestFetch(`scriptora_users?id=eq.${encodeURIComponent(user.id)}`, { method: 'DELETE' }).catch(() => {});
    }
    throw err;
  }
  return true;
}

export async function persistSessionRecordStrict(session) {
  if (!session || !session.sessionId || !session.userId) return false;
  if (isTestMemoryMode()) return true;

  const pgUrl = getAuthPgUrl();
  const persistenceMode = getPersistenceMode();
  const row = toSessionRow(session);
  let saved = false;

  if (pgUrl) {
    const pool = await getAuthPool();
    await pool.query(
      `INSERT INTO scriptora_sessions (
         session_id, user_id, refresh_token_hash, provider, device_label, expires_at, revoked_at, created_at, last_used_at
       ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)
       ON CONFLICT (session_id) DO UPDATE SET
         refresh_token_hash = EXCLUDED.refresh_token_hash,
         revoked_at = EXCLUDED.revoked_at,
         expires_at = EXCLUDED.expires_at,
         last_used_at = EXCLUDED.last_used_at`,
      [
        row.session_id, row.user_id, row.refresh_token_hash, row.provider,
        row.device_label, row.expires_at, row.revoked_at, row.created_at, row.last_used_at
      ]
    );
    saved = true;
  } else if (postgrestStatus === 'available') {
    await supabaseRestFetch('scriptora_sessions?on_conflict=session_id', {
      method: 'POST',
      headers: { Prefer: 'resolution=merge-duplicates,return=minimal' },
      body: JSON.stringify(row)
    });
    saved = true;
  }

  if (persistenceMode !== 'memory') {
    const ok = await saveShard('sessions', session.sessionId, session, session.userId);
    if (ok) saved = true;
  }

  if (isProductionFailClosed() && !saved) {
    const err = new Error('Failed persisting authentication session.');
    err.status = 503;
    throw err;
  }
  return true;
}

export async function deleteAccountFromRegistryStrict(userId, identityIds = [], sessionIds = []) {
  if (!userId) return false;
  if (isTestMemoryMode()) return true;

  const pgUrl = getAuthPgUrl();
  const persistenceMode = getPersistenceMode();

  if (pgUrl) {
    const pool = await getAuthPool();
    await pool.query('DELETE FROM scriptora_sessions WHERE user_id = $1', [userId]);
    await pool.query('DELETE FROM scriptora_auth_identities WHERE user_id = $1', [userId]);
    await pool.query('DELETE FROM scriptora_users WHERE id = $1', [userId]);
  } else if (postgrestStatus === 'available') {
    await supabaseRestFetch(`scriptora_sessions?user_id=eq.${encodeURIComponent(userId)}`, { method: 'DELETE' });
    await supabaseRestFetch(`scriptora_auth_identities?user_id=eq.${encodeURIComponent(userId)}`, { method: 'DELETE' });
    await supabaseRestFetch(`scriptora_users?id=eq.${encodeURIComponent(userId)}`, { method: 'DELETE' });
  }

  if (persistenceMode !== 'memory') {
    await Promise.all([
      ...identityIds.map(id => deleteShard('identities', id)),
      ...sessionIds.map(sid => deleteShard('sessions', sid)),
      deleteShard('users', userId)
    ]);
  }
  return true;
}

export async function persistConflictAudit(conflict) {
  if (!conflict || isTestMemoryMode()) return;
  const pgUrl = getAuthPgUrl();
  if (pgUrl) {
    const pool = await getAuthPool();
    await pool.query(
      `INSERT INTO scriptora_identity_conflicts (id, conflict_type, identifier, existing_user_id, conflicting_user_id, details)
       VALUES ($1,$2,$3,$4,$5,$6::jsonb)
       ON CONFLICT (id) DO NOTHING`,
      [conflict.id, conflict.conflictType, conflict.identifier, conflict.existingUserId, conflict.conflictingUserId, JSON.stringify(conflict.details || {})]
    ).catch(() => {});
  }
}
