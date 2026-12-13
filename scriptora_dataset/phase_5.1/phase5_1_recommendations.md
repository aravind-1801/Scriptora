# SCRIPTORA — Phase 5.1 Productization Recommendations & Execution Plan

This document prioritizes what SCRIPTORA should build next (Phases 5.2 -> 5.5), balancing commercial legality, actual codebase architecture (`Node.js 20` on Render `512 MB` Free Tier + `Vanilla JS Vite SPA`), and user-visible product value.

---

## 1. Strategic Sequencing Summary

| Phase | Core Theme | Key Engineering Deliverables | Commercial Data Required | User-Visible Impact |
| :--- | :--- | :--- | :--- | :--- |
| **Phase 5.2** *(Immediate, Zero ML Blockers)* | **Honest Deterministic Intelligence & P2 Engine** | Port P2 Fountain/FDX parser & linter (`ds_27` rules) to shared Node/Browser JS ESM; compute real quantitative pacing, dialogue balance, continuity flags, rule-based scene breakdown & stripboard sorting; replace `score: 0`, `400ms` timeout, and hardcoded SVG demo curve. | `ds_27` (`CC0-1.0`) + eval benchmarks `ds_28`/`ds_30`; zero new ML corpus needed. | Every script gets real, instant (<15ms), offline-compatible structural diagnostics, real pacing graphs, and one-click breakdown/call-sheet pre-fill. |
| **Phase 5.3** *(Near-Term)* | **Consented LLM Reasoning & Commercial Data Foundation** | Replace `intelligenceService.js` 4-branch chat stub & `logline`/`synopsis` stub with optional user-consented LLM gateway (`OPENAI`/`GEMINI` text APIs gated by `crypto.js` E2EE consent); execute formal clean-room acquisition of `>= 500` permissive scripts + fix `narrative_pacing_and_production_commercial` leakage (`72/743` rows). | Verified commercial text LLM key (BYOK or server env) + clean-room PD/CC0/CC-BY/opt-in acquisition ledger. | Real script-aware AI assistant chat, real logline/synopsis drafting (with zero-knowledge E2EE protection), and curated commercial ML training foundation. |
| **Phase 5.4** *(Medium-Term)* | **Clean-Room Lightweight Commercial ML (`Tier 2`)** | Train compact commercial models (`<= 150` features, `< 400 KB` JSON/ONNX) on `1_COMMERCIAL_TRAINING_ELIGIBLE` feature scripts for scene salience, genre pacing bands, emotion arc, and production prop/VFX NER; enforce val-only Platt calibration & `EligibilityGuard`. | `>= 500` clean-room feature scripts with human-adjudicated labels + gold eval split. | Real ML-backed salience heatmaps, genre-calibrated pacing benchmarks, and hybrid production entity tagging inside Render `512 MB` RAM. |
| **Phase 5.5** *(Long-Term / Scale)* | **Advanced Semantic ML & Optional Python Sidecar** | Evaluate adding external Python/FastAPI microservice ONLY if product graduates off Render Free Tier (`>= 2 GB` RAM / GPU) for transformer coreference, dialogue subtext (`ds_29` eval), and motif clustering. | Expert-annotated commercial subtext/coref datasets + paid compute tier. | Deep narrative critique without degrading baseline Node latency or free-tier stability. |

---

## 2. Specific Technical Recommendations Grounded in Audit Findings

### Recommendation 1: Fix Immediate UI Dishonesty First (Phase 5.2 Day 1)
- `individualAnalysis.js` currently renders a hardcoded SVG graph ("Scene 14–24" dip) and `score: 0` placeholders, while `intelligenceDashboard.js` runs a `400ms setTimeout` simulating logline/synopsis generation.
- **Action:** Replace hardcoded/zeroed metrics with deterministic `Tier 1` metrics (`pacing`, `dialogue`, `formatting`, `continuity` basic) computed from the user's actual screenplay blocks, and surface `null` (`"Not yet calibrated"`) for ML-only vectors (`narrative_salience`, `theme`, `subtext`) until clean commercial models pass Phase 5.4 gates.

### Recommendation 2: Keep Runtime Inside Node.js 20 Until Heavy NLP Actually Requires Python
- Do **not** spin up a separate FastAPI Python service on Render Free Tier for deterministic parsing or compact `Top-100..150` tabular inference.
- **Why:** Render Free Tier limits memory to `512 MB` and sleeps inactive containers. An isomorphic pure-JS ESM engine for `Tier 1` + pure-JS JSON tree/linear scoring (or `onnxruntime-node`) keeps single-service simplicity, cuts cold-start doubling, and preserves `localRepository.js` offline IndexedDB parity. Preserve a single clean adapter (`mlInferenceAdapter.js`) so moving to an external Python FastAPI sidecar later is a config flip (`INFERENCE_MODE=sidecar_http`), not a rewrite.

### Recommendation 3: Remediate & Retire Contaminated Research Tables Before Phase 5.3 Training
- Never build on `narrative_pacing_and_production_commercial` as-is (`72/743` rows contaminated from `ds_33`, and unverified/mixed upstream artifacts). Either archive it cleanly or rebuild a brand-new `commercial_ml/` pipeline strictly gated by `commercial_dataset_eligibility_matrix.csv` (`1_COMMERCIAL_TRAINING_ELIGIBLE` only).

### Recommendation 4: Resolve the 4 Spec Edge Cases Documented in Phase 4.4 P2 Before Shipping Deterministic Formatter
- Phase 4.4 P2 benchmark (`81` commercial items, `95.06%` exact sequence match, `0.964286` micro-F1) already isolated `4` Fountain spec edge cases (title-page key-value collisions, parenthetical precedence, forced action/character prefixes, dual-dialogue markers). Resolving those 4 deterministic parser rules in `Tier 1` will push commercial conformance near `100%` without touching a single byte of ML training data.

### Recommendation 5: Treat E2EE Consent & Local Mode as First-Class ML Architecture Constraints
- Any external LLM (`Tier 3`) endpoint MUST enforce explicit `crypto.js` consent verification and deterministic telemetry fallbacks when offline (`isLocalMode()`) or when no server API key is provisioned.
