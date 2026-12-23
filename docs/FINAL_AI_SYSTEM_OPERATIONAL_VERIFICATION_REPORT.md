# SCRIPTORA — Final AI System Operational Verification Report

**Date:** 2026-12-23
**Branch:** `main`
**Live Backend:** `https://scriptora-vbxx.onrender.com`

## A. Consent & Security Fixes (Phase 1 & 2)
- **Fixed critical RAG consent gap:** Refactored `intelligenceRagService.js` into explicit `bm25_only` vs `hybrid` indexing modes. Without authoritative server-side consent (`db.ragConsents`), `VectorRetriever.index()` and `embedTexts()` are **never** invoked (`0` external embedding calls, `0` external LLM calls with screenplay text).
- **Direct routes hardened:** `POST /api/intelligence/:id/rag/index` now enforces server-side consent (`bm25_only` when absent). `POST/DELETE /api/intelligence/:id/rag/consent` persist consent durably via `cloudStore.js` (`rag_consent` shard) and **await** `deleteRagIndex()` on revocation.
- **E2EE protection:** Scripts marked `isE2ee`/`encrypted` are never persisted to Supabase Storage (`e2ee_memory_only: true`, `persistent_store: 'memory'`).

## B. Gemini Semantic Embeddings (`LIVE VERIFIED`)
- **Provider / Model:** `gemini` / `gemini-embedding-001` (`https://generativelanguage.googleapis.com/v1beta`, `x-goog-api-key`)
- **Dimensions:** `768` (L2-normalized, `outputDimensionality: 768`)
- **Phase 3C Live Synthetic Test:**
  - Document (`RETRIEVAL_DOCUMENT`): `768` dims, all finite
  - Query (`RETRIEVAL_QUERY`): `768` dims, all finite
  - **Cosine similarity:** **`0.836`** (`live_verified: true`, timestamp `2026-12-23T12:38:58.596Z`)

## C. RAG & Persistence
- Private `supabase-storage` shard persistence (`saveShard` / `loadShard` / `deleteShard`) with strict validation of `content_sha256`, `index_version`, `model`, `dimensions`, and chunk count on cold-start hydration.
- Async awaited deletion removes both in-memory cache and persistent shard.
- Fail-closed reporting: `persistent_store` reports `'memory'` whenever a write fails.

## D. Production ML — PROSE XGBoost (`PRODUCTION APPROVED`)
- **Model ID:** `scriptora_prose_storyboard_shot_size_v1` (`CC BY 4.0`, `creDreams/PROSE`)
- **Artifact SHA-256:** `37d7cbdad6191e8c403c760f4d79df47832c1cfc2f7989b03683cbd392fafaa1` (`84,250` bytes)
- **Feature Schema SHA-256:** `2a02533fd1d65f60008bb77a06b6e8da787a6ee8e638bc7e5e5b364569f6ad81`
- **Parity:** Pure-JS `xgbRunner.js` matches Python `xgboost` on all 5 × 4 = 20 probabilities (`< 1e-3`).
- **Scene Selection Fixed:** Supports explicit `sceneId`, `sceneNumber`, `"scene N"` in query, top RAG hit, or multi-scene assessment (up to 3 scenes). Structured prediction JSON is passed directly to Groq for explanation.
- **Health Truth:** `tier2Ml` now reflects actual SHA-256 verified runtime load (`getXgbRuntimeStatus().loaded`).
- **Limitation:** Modest LOPO Macro-F1 (`0.1905` vs `0.1238` baseline across 3 productions); always labeled as a director-style suggestion. All 77 `E:\OG_ML\` research models stay isolated.

## E. Test Counts (Actual Executed, No Double-Counting)
- `test-final-closure-security-and-xgb.mjs`: **5 / 5 passed**
- `test-prose-xgb-parity.mjs`: **3 / 3 passed**
- `test-gemini-embeddings.mjs`: **4 / 4 passed**
- `test-phase8-rag-and-governance.mjs`: **8 / 8 passed**
- `test-activation-providers-and-rag.mjs`: **9 / 9 passed**
- `test-ai-orchestrator-and-groq.mjs`: **4 / 4 passed**
- `test-phase5-2-deterministic-intelligence.mjs`: **52 / 52 passed**
- **Total backend tests:** **85 / 85 passed (0 failed)**
- **Frontend Vite production build:** **96 modules transformed, built in `11.40s`**

## F. Final Capability Table

| Capability | Implemented | Tested locally | Live verified |
|---|---|---|---|
| Groq LLM (`openai/gpt-oss-120b`) | Yes | Yes | IMPLEMENTED AND LIVE VERIFIED |
| Gemini semantic embeddings (`gemini-embedding-001`) | Yes | Yes | IMPLEMENTED AND LIVE VERIFIED |
| BM25 retrieval | Yes | Yes | IMPLEMENTED AND LOCALLY VERIFIED |
| Dense retrieval | Yes | Yes | IMPLEMENTED AND LOCALLY VERIFIED |
| Hybrid RAG | Yes | Yes | IMPLEMENTED AND LOCALLY VERIFIED |
| RRF fusion | Yes | Yes | IMPLEMENTED AND LOCALLY VERIFIED |
| RAG consent enforcement (`bm25_only` default) | Yes | Yes | IMPLEMENTED AND LOCALLY VERIFIED |
| E2EE protections (no persistent plaintext) | Yes | Yes | IMPLEMENTED AND LOCALLY VERIFIED |
| Persistent RAG storage (`supabase-storage`) | Yes | Yes | IMPLEMENTED BUT NOT LIVE VERIFIED |
| Cold-start hydration | Yes | Yes | IMPLEMENTED BUT NOT LIVE VERIFIED |
| Revocation and awaited deletion | Yes | Yes | IMPLEMENTED AND LOCALLY VERIFIED |
| XGBoost model registry | Yes | Yes | IMPLEMENTED AND LOCALLY VERIFIED |
| XGBoost artifact integrity (SHA-256) | Yes | Yes | IMPLEMENTED AND LOCALLY VERIFIED |
| XGBoost inference (pure-JS) | Yes | Yes | IMPLEMENTED AND LOCALLY VERIFIED |
| Multi-scene prediction | Yes | Yes | IMPLEMENTED AND LOCALLY VERIFIED |
| Groq + ML explanation | Yes | Yes | IMPLEMENTED AND LOCALLY VERIFIED |
| Main AI chatbot (3rd nav item) | Yes | Yes | IMPLEMENTED BUT NOT LIVE VERIFIED |
| Render deployment | Live | Health `200` on prior commit | IMPLEMENTED BUT NOT LIVE VERIFIED |
