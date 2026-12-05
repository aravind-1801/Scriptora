-- SCRIPTORA Migration 001: Canonical Permanent User Accounts, Provider Identity Registry & Session Store
-- Idempotent & non-destructive: safe to execute multiple times in Supabase SQL Editor or PostgreSQL.

-- 1. Canonical permanent user accounts (immutable SCRIPTORA user ID)
CREATE TABLE IF NOT EXISTS scriptora_users (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  display_name TEXT,
  email TEXT,
  email_verified BOOLEAN NOT NULL DEFAULT FALSE,
  phone TEXT,
  phone_verified BOOLEAN NOT NULL DEFAULT FALSE,
  avatar_url TEXT DEFAULT '',
  headline TEXT DEFAULT 'Screenwriter',
  role TEXT DEFAULT 'Writer',
  bio TEXT DEFAULT '',
  location TEXT DEFAULT '',
  badge TEXT DEFAULT 'Member Pro',
  initials TEXT,
  password_hash TEXT,
  auth_providers JSONB NOT NULL DEFAULT '[]'::jsonb,
  settings JSONB NOT NULL DEFAULT '{}'::jsonb,
  account_status TEXT NOT NULL DEFAULT 'active',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Enforce case-insensitive email uniqueness among active non-null emails
CREATE UNIQUE INDEX IF NOT EXISTS idx_scriptora_users_active_email_unique
  ON scriptora_users (LOWER(email))
  WHERE email IS NOT NULL AND email <> '' AND account_status = 'active';

-- Enforce E.164 phone uniqueness among active non-null phone numbers
CREATE UNIQUE INDEX IF NOT EXISTS idx_scriptora_users_active_phone_unique
  ON scriptora_users (phone)
  WHERE phone IS NOT NULL AND phone <> '' AND account_status = 'active';

-- 2. Provider identity registry (Email/Password, Google, Mobile OTP)
CREATE TABLE IF NOT EXISTS scriptora_auth_identities (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES scriptora_users(id) ON DELETE CASCADE,
  provider TEXT NOT NULL CHECK (provider IN ('email', 'google', 'phone')),
  provider_subject TEXT NOT NULL,
  firebase_uid TEXT,
  email TEXT,
  email_verified BOOLEAN NOT NULL DEFAULT FALSE,
  phone_number TEXT,
  phone_verified BOOLEAN NOT NULL DEFAULT FALSE,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'revoked', 'conflict')),
  verified_at TIMESTAMPTZ,
  linked_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  last_used_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (provider, provider_subject)
);

CREATE INDEX IF NOT EXISTS idx_scriptora_auth_identities_user_id
  ON scriptora_auth_identities (user_id);

CREATE UNIQUE INDEX IF NOT EXISTS idx_scriptora_auth_identities_provider_fbuid_unique
  ON scriptora_auth_identities (provider, firebase_uid)
  WHERE firebase_uid IS NOT NULL AND firebase_uid <> '';

CREATE UNIQUE INDEX IF NOT EXISTS idx_scriptora_auth_identities_phone_unique
  ON scriptora_auth_identities (phone_number)
  WHERE provider = 'phone' AND phone_number IS NOT NULL AND phone_number <> '' AND status = 'active';

-- 3. Durable server-side session & rotated refresh token registry (hashed tokens only)
CREATE TABLE IF NOT EXISTS scriptora_sessions (
  session_id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES scriptora_users(id) ON DELETE CASCADE,
  refresh_token_hash TEXT UNIQUE,
  provider TEXT,
  device_label TEXT,
  expires_at TIMESTAMPTZ NOT NULL,
  revoked_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  last_used_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_scriptora_sessions_user_id
  ON scriptora_sessions (user_id);

-- 4. Conflict audit table (flagged instead of silently merging conflicting legacy records)
CREATE TABLE IF NOT EXISTS scriptora_identity_conflicts (
  id TEXT PRIMARY KEY,
  conflict_type TEXT NOT NULL,
  identifier TEXT NOT NULL,
  existing_user_id TEXT,
  conflicting_user_id TEXT,
  details JSONB DEFAULT '{}'::jsonb,
  resolved BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Enable Row-Level Security (backend uses service-role / privileged server connection)
ALTER TABLE scriptora_users ENABLE ROW LEVEL SECURITY;
ALTER TABLE scriptora_auth_identities ENABLE ROW LEVEL SECURITY;
ALTER TABLE scriptora_sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE scriptora_identity_conflicts ENABLE ROW LEVEL SECURITY;

-- Optional non-destructive backfill from legacy app_users table if present
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM information_schema.tables
    WHERE table_schema = 'public' AND table_name = 'app_users'
  ) THEN
    INSERT INTO scriptora_users (
      id, name, display_name, email, email_verified, phone, phone_verified,
      role, bio, location, initials, password_hash, auth_providers, settings,
      account_status, created_at, updated_at
    )
    SELECT
      au.id,
      COALESCE(NULLIF(au.name, ''), 'Writer'),
      COALESCE(NULLIF(au.display_name, ''), NULLIF(au.name, ''), 'Writer'),
      NULLIF(LOWER(TRIM(au.email)), ''),
      FALSE,
      NULLIF(TRIM(au.phone), ''),
      FALSE,
      COALESCE(au.role, 'Writer'),
      COALESCE(au.bio, ''),
      COALESCE(au.location, ''),
      au.initials,
      au.password_hash,
      COALESCE(au.auth_providers, '["email"]'::jsonb),
      COALESCE(au.settings, '{}'::jsonb),
      'active',
      COALESCE(au.created_at, NOW()),
      COALESCE(au.updated_at, NOW())
    FROM app_users au
    ON CONFLICT (id) DO NOTHING;

    INSERT INTO scriptora_auth_identities (
      id, user_id, provider, provider_subject, email, email_verified, status, linked_at, created_at
    )
    SELECT
      'ident_mig_' || md5(au.id || ':email'),
      au.id,
      'email',
      LOWER(TRIM(au.email)),
      LOWER(TRIM(au.email)),
      FALSE,
      'active',
      COALESCE(au.created_at, NOW()),
      COALESCE(au.created_at, NOW())
    FROM app_users au
    WHERE au.email IS NOT NULL AND TRIM(au.email) <> ''
      AND (au.password_hash IS NOT NULL OR au.auth_providers ? 'email')
      AND EXISTS (SELECT 1 FROM scriptora_users su WHERE su.id = au.id)
    ON CONFLICT (provider, provider_subject) DO NOTHING;
  END IF;
END $$;
