# SCRIPTORA — ML Inference, LLM, Embedding & Render Deployment Activation Report

**Date:** 2026-12-23
**Branch:** `phase-8-intelligence-engine`
**Remote:** `https://github.com/aravind-1801/Scriptora.git` (Note: `origin/main` is the default branch connected to Render)

## 1. Final Capability Status

| Capability | Final State | Evidence & Notes |
|---|---|---|
| Production ML inference | `LICENSING_BLOCKED` | Commercial gate strictly fail-closed (`approved_models: []`, `inferenceMode: 'disabled_phase_5_2'`). Zero cleared modern live-action feature screenplay corpus exists. |
| 77 research models | `LICENSING_BLOCKED` | All 77 entries remain `RESEARCH_ONLY` (`0/77` commercially cleared) and physically isolated in `E:\OG_ML\`. |
| External LLM generation | `CONFIGURATION_REQUIRED` | Real OpenAI-compatible HTTP dispatch implemented in `llmProvider.js` (supports NVIDIA NIM, OpenAI, or custom base URL with timeout, retry, auth/rate-limit handling, and consent gating). Live verification requires valid API credentials in Render env vars. |
| Production embeddings | `CONFIGURATION_REQUIRED` | Real batch OpenAI-compatible `/embeddings` dispatch implemented in `embeddingProvider.js` with dimension validation & `index_version` compatibility enforcement in `vectorRetriever.js`. Fallback `local_hashed_fallback_v1` explicitly marked `is_production_semantic: false`. |
| Hybrid RAG | `IMPLEMENTED_AND_VERIFIED` | Full pipeline wired (`chunk -> BM25 + dense -> RRF -> rerank -> prompt fence -> LLM -> verbatim citation validator`) with Tamil/Unicode, cross-user isolation, index invalidation, deletion, and E2EE consent gating verified. |
| Consent and security | `IMPLEMENTED_AND_VERIFIED` | Explicit AI consent required, E2EE blocks zero-plaintext processing, prompt-injection fencing intact, no secrets exposed to frontend. |
| Render deployment | `CONFIGURATION_REQUIRED` | `render.yaml` updated with secret-free env declarations (`sync: false` for API keys). Commit/push target branch and Render dashboard env values require owner action if deploying from `main`. |

## 2. Automated Verification Results (All Executed Live)

| Test Suite | Passed | Failed |
|---|---:|---:|
| `backend/tests/test-phase8-rag-and-governance.mjs` | 8 | 0 |
| `backend/tests/test-activation-providers-and-rag.mjs` | 9 | 0 |
| `backend/tests/test-phase5-2-deterministic-intelligence.mjs` | 52 | 0 |
| **Total Backend Checks** | **69** | **0** |

## 3. Required Render Environment Variables (Secret Values Never Committed)

| Variable | Type | Default / Guidance |
|---|---|---|
| `SUPABASE_SERVICE_ROLE_KEY` | Secret (`sync: false`) | Existing required backend secret |
| `AUTH_DATABASE_URL` | Secret (`sync: false`) | Existing required PostgreSQL URL |
| `JWT_SECRET` | Auto-generated | Managed by Render (`generateValue: true`) |
| `NVIDIA_API_KEY` | Secret (`sync: false`) | Enables NVIDIA NIM for LLM & embeddings when set |
| `SCRIPTORA_LLM_PROVIDER` | Config | `nvidia` (or `openai` / `none`) |
| `SCRIPTORA_LLM_MODEL` | Config | `meta/llama-3.1-8b-instruct` |
| `SCRIPTORA_LLM_API_KEY` | Secret (`sync: false`) | Optional override for OpenAI/custom LLM provider |
| `SCRIPTORA_LLM_BASE_URL` | Config (`sync: false`) | Optional custom OpenAI-compatible base URL |
| `SCRIPTORA_EMBEDDING_PROVIDER` | Config | `nvidia` (or `openai` / `local_hashed`) |
| `SCRIPTORA_EMBEDDING_MODEL` | Config | `nvidia/nv-embedqa-e5-v5` |
| `SCRIPTORA_EMBEDDING_DIM` | Config | `1024` (must match provider output dimension) |
| `SCRIPTORA_EMBEDDING_API_KEY` | Secret (`sync: false`) | Optional override for OpenAI/custom embedding provider |
| `SCRIPTORA_EMBEDDING_BASE_URL` | Config (`sync: false`) | Optional custom OpenAI-compatible base URL |

## 4. Remaining Blockers

1. **Commercial ML training corpus (`LICENSING_BLOCKED`):** No commercially cleared modern live-action feature screenplay dataset exists. The fail-closed commercial gate must stay closed until a licensed corpus is procured, trained, and evaluated.
2. **External provider keys in Render (`CONFIGURATION_REQUIRED`):** Add `NVIDIA_API_KEY` (or `SCRIPTORA_LLM_API_KEY` + `SCRIPTORA_EMBEDDING_API_KEY`) manually in the Render dashboard.
3. **Production branch merge (`main`):** Changes are on branch `phase-8-intelligence-engine` so `main` stays untouched until explicit merge/PR approval.
