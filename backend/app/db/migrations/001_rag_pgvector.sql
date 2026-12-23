-- SCRIPTORA — Optional PostgreSQL + pgvector RAG Index Migration
-- Enable manually in Supabase SQL Editor when switching from supabase-storage shards to Postgres.
-- NEVER store E2EE plaintext in this table without explicit user authorization.

CREATE EXTENSION IF NOT EXISTS vector;

CREATE TABLE IF NOT EXISTS rag_chunks (
  id BIGSERIAL PRIMARY KEY,
  owner_id TEXT NOT NULL,
  script_id TEXT NOT NULL,
  chunk_id TEXT NOT NULL,
  scene_id TEXT,
  scene_number INTEGER,
  character_ids JSONB NOT NULL DEFAULT '[]'::jsonb,
  content_sha256 TEXT NOT NULL,
  chunk_text TEXT NOT NULL,
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
  embedding_provider TEXT NOT NULL,
  embedding_model TEXT NOT NULL,
  embedding_dimensions INTEGER NOT NULL,
  index_version TEXT NOT NULL,
  embedding vector(1024),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (owner_id, script_id, chunk_id, index_version)
);

CREATE INDEX IF NOT EXISTS idx_rag_chunks_owner_script ON rag_chunks (owner_id, script_id);
CREATE INDEX IF NOT EXISTS idx_rag_chunks_index_version ON rag_chunks (index_version);

ALTER TABLE rag_chunks ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS rag_chunks_owner_isolation ON rag_chunks;
CREATE POLICY rag_chunks_owner_isolation ON rag_chunks
  USING (owner_id = current_setting('app.current_user_id', true))
  WITH CHECK (owner_id = current_setting('app.current_user_id', true));
