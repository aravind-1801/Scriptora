# SCRIPTORA — Production Inference Architecture Proposal (Phase 5.1)

**Status:** Architecture Design Only (No runtime files modified in Phase 5.1)  
**Grounded Stack Reality:**
- **Frontend:** Vanilla JavaScript (ES Modules) + Vite `5.4.11` SPA (`frontend/package.json`), offline-first via IndexedDB (`localRepository.js`), client-side encryption via `crypto.js` (`promptAIConsentForEncryptedScript`), deployed on GitHub Pages (`.github/workflows/deploy.yml`).
- **Backend:** Node.js `>=20.0.0` pure `node:http` ESM server (`backend/app/server.js`, `2,137` lines), deployed on **Render Free Tier** (`render.yaml`, `plan: free`, `512 MB` RAM limit, ephemeral disk, cold starts on inactivity).
- **Persistence:** Postgres (`pg ^8.23.1`) or Supabase Storage (`_db` blob fallback via `cloudStore.js`), plus `identityStore.js` JWT `HS256` user isolation (`owner_id`).
- **External AI:** `storyboardService.js` optional external image APIs (`NVIDIA_API_KEY`, `OPENAI_API_KEY`, `GEMINI_API_KEY`, `STABILITY_API_KEY`, deterministic `scriptora-concept` fallback). **No Python/FastAPI service or active text LLM/ML inference exists in production today.**

---

## 1. Core Architectural Decision: Node-First Modular Tiering (Avoid Premature FastAPI Split)

### Why NOT Deploy a Separate Python/FastAPI Microservice Immediately?
1. **Infrastructure & RAM Budget Mismatch:** Render Free Tier allows `512 MB` RAM per web service and throttles/sleeps idle containers. Running a second Python FastAPI container on free tier doubles cold-start latency (`30–60s` chained cold starts) and requires internal service-to-service auth across public URLs unless upgraded to paid private networking.
2. **Offline-First & E2EE Requirement:** SCRIPTORA actively supports `isLocalMode()` (IndexedDB offline editing in `localRepository.js`) and client-encrypted scripts (`crypto.js`). Deterministic parsing, linting, and compact tabular/linear inference compiled to pure ES Modules work identically **both on the Node.js backend and inside a browser Web Worker**, preserving zero-knowledge privacy for E2EE users without transmitting plaintext off-device.

### Recommended 3-Tier Hybrid Inference Topology

```mermaid
flowchart LR
    subgraph Client["Frontend SPA (Vanilla JS + Vite / GitHub Pages)"]
        UI["Editor / Intelligence Dashboard / Individual Analysis"]
        E2EE["E2EE Consent Gate (crypto.js) & Offline Mode (isLocalMode)"]
        WASM_JS["Shared Isomorphic ESM Tier 1 Engine (P2 Parser + Quantitative Metrics)"]
    end

    subgraph NodeAPI["Existing Node.js 20 API (Render 512 MB Free Tier)"]
        Auth["JWT Owner Isolation & Rate Limiting (server.js)"]
        Engine["Unified Intelligence Orchestrator (intelligenceService.js v2)"]
        T1["Tier 1: Deterministic Engine (Fountain/FDX Parse, Lint, Metrics, Breakdown Pre-Fill)"]
        T2["Tier 2: Lightweight Commercial ML Runner (Pure-JS Tree/Linear JSON or onnxruntime-node)"]
        T3["Tier 3: Consented External LLM Adapter (Chat, Logline, Synopsis, Deep Critique)"]
        Reg["Startup Commercial Eligibility Guard & Signed Model Manifest"]
    end

    subgraph Future["Future Phase 5.4+ Optional Extraction"]
        PySidecar["Optional Python/FastAPI ML Sidecar (HTTP Internal Adapter)"]
    end

    UI --> E2EE
    E2EE -->|Local / E2EE Mode| WASM_JS
    E2EE -->|Cloud Mode + Auth| Auth --> Engine
    Engine --> Reg
    Engine --> T1
    Engine --> T2
    Engine --> T3
    Engine -.->|"INFERENCE_MODE=sidecar_http (Future Paid Tier Only)"| PySidecar
```

---

## 2. Inference Execution Tiers

### Tier 1: Deterministic Screenplay Engine (Immediate — Phase 5.2)
- **Capabilities:** P2 Fountain/FDX parser & linter (`ds_27` rules), exact scene/character/turn extraction, quantitative pacing curve (scene lengths, dialogue-to-action ratio, character speech share, scene position ratios), deterministic continuity checks (orphaned scene headings, missing time-of-day jumps, character name typo/alias drift), and deterministic pre-production breakdown seeding (characters, INT/EXT locations, props/SFX keyword dictionaries).
- **Packaging:** Pure zero-dependency ESM package (`shared/screenplayEngine/` or `backend/app/engine/` imported by both Node `server.js` and Vite frontend bundle).
- **Footprint:** `< 5 MB` RAM, `< 15 ms` per 120-page script, `100%` offline & E2EE compatible, zero external cost.

### Tier 2: Lightweight Commercial ML Scoring (Medium-Term — Phase 5.3/5.4)
- **Capabilities:** Clean-room commercial models trained strictly on `1_COMMERCIAL_TRAINING_ELIGIBLE` data (starting with compact pruned tree ensembles / calibrated linear scorers inspired conceptually by Phase 4.5 findings: compact `Top-100..150` features, `< 400 KB` serialized artifact).
- **Runtime Option A (Recommended Default):** Export tree ensemble / calibrated logistic/Platt parameters to versioned JSON (`commercial_registry/<model_id>/model.json`) evaluated by a pure-JS deterministic tree-walker/linear scorer (`0` native bindings, `< 2 MB` RAM, `< 10 ms` latency, works in both Node.js and Browser Web Worker).
- **Runtime Option B (When Needed for Embeddings/ONNX):** `onnxruntime-node` in Node.js (behind `INFERENCE_MODE=onnx_local`), keeping Python training completely offline/CI-only while runtime remains inside the single Node.js container (`< 150 MB` additional RAM).
- **Model Extraction Seam:** All calls flow through `backend/app/services/mlInferenceAdapter.js` implementing a transport-agnostic contract (`scoreScript()`, `scoreScenes()`). Switching from `in_process` JS/ONNX to `sidecar_http` (separate Python/FastAPI container if GPU/heavy NLP is ever purchased) requires zero route or frontend changes.

### Tier 3: Optional Consented External LLM Reasoning (Phase 5.3)
- **Capabilities:** Real contextual `logline`, `synopsis`, and interactive `aiChat` (`POST /api/intelligence/query`) replacing the `400ms setTimeout` and 4-if-branch keyword stub.
- **Privacy & Security Contract:**
  1. Never silently transmit user scripts to external APIs. If script is E2EE-encrypted (`crypto.js`), `promptAIConsentForEncryptedScript()` MUST obtain explicit opt-in before decryption/transmission.
  2. Never run LLMs as a substitute for deterministic formatting (`Tier 1`) or uncalibrated numeric scores (`0-100` telemetry).
  3. Ground LLM prompts with structured `Tier 1` JSON telemetry (scene list, character frequency, pacing stats) rather than blindly stuffing raw unparsed text when unnecessary, saving tokens and improving factual accuracy.
  4. Provide deterministic non-LLM fallback behavior when provider keys (`OPENAI_API_KEY`, `GEMINI_API_KEY`, etc.) are absent—explicitly returning structured factual script stats rather than fake demo prose.

---

## 3. Caching, Persistence & User Isolation Flow

1. **Tenant Isolation:** Every request enforces `owner_id` scoping (already established in `server.js` / `screenplayService.js` / `cloudStore.js`), plus explicit validation that cached analysis artifacts cannot bleed across `user_id` or `script_id`.
2. **Content-Addressed Analysis Cache:** Compute `script_sha256` from normalized blocks. Store analysis JSON keyed by `(script_id, script_sha256, engine_version, model_version)` in Postgres/Supabase (`intelligence_analyses` table or `_db` blob) and browser IndexedDB (`localRepository.js`). Re-opening unchanged scripts returns cached analysis in `< 5 ms`.
3. **Startup Fail-Closed Eligibility Verification:** On Node boot, `commercialRegistryGuard.js` inspects every registered ML artifact's `manifest.json` (`eligibility === "COMMERCIAL_PRODUCTION_APPROVED"`, valid `sha256`, zero `RESEARCH_ONLY` upstream IDs). Invalid or unapproved models fail to load, and Tier 2 endpoints fall back cleanly to `Tier 1` deterministic metrics with `ml_status: "unavailable"`.
4. **Compute & Rate Protection (Render 512 MB):** Enforce max script payload bounds (e.g., `<= 2 MB` normalized JSON / `<= 500` scenes per synchronous request), per-user rate limiting on `/query` LLM endpoints, and Worker/async chunking (`setImmediate` yield) so heavy script parsing never starves Node's `/api/health` event loop.
