# SCRIPTORA — Phase 5.1 Commercial ML Productization Architecture Report

**Project:** `C:\Users\DELL\Desktop\SCRIPTORA`  
**Phase Status:** Architecture & Design Complete (Design-Only — zero runtime files modified, zero models trained, zero `RESEARCH_ONLY` assets promoted)  
**Target Artifact Directory:** [phase_5.1](file:///C:/Users/DELL/Desktop/SCRIPTORA/scriptora_dataset/phase_5.1)

---

## 1. Executive Summary

Phase 5.1 establishes an auditable, commercially defensible architecture to power SCRIPTORA's Narrative Intelligence, Screenplay Formatting, and Production Breakdown capabilities while preserving strict isolation from Phase 4 research models (`P0` and `P1`, both permanently classified `RESEARCH_ONLY — NOT CLEARED FOR COMMERCIAL USE`).

Two foundational discoveries from inspecting the actual repository shape every architectural decision in this report:

1. **Production Stack Reality (`Vanilla JS + Node.js 20` on Render `512 MB` Free Tier):**
   - Unlike older documentation framing, SCRIPTORA does **not** run React or Python/FastAPI in production. The frontend is a **Vanilla JavaScript ES Modules + Vite 5.4.11 SPA** with IndexedDB offline support (`localRepository.js`) and client-side E2EE consent gating (`crypto.js`), deployed on GitHub Pages. The backend is a **pure Node.js `>=20.0.0` `node:http` ESM monolith** (`backend/app/server.js`, `2,137` lines) backed by Postgres (`pg`) / Supabase Storage, running on **Render Free Tier (`512 MB` RAM limit)**.
   - **Architectural Consequence:** Instead of prematurely introducing a second Python/FastAPI microservice that would consume duplicate free-tier RAM and trigger double cold-starts, SCRIPTORA should implement a **3-tier modular architecture inside Node.js + shared isomorphic browser/Node ESM modules**, behind a clean `mlInferenceAdapter.js` boundary allowing zero-rewrite extraction to an external Python sidecar only if paid GPU/transformer scale is later required.

2. **Stubbed Intelligence vs. Ready Deterministic Value & Commercial Corpus Gap:**
   - All existing Narrative Intelligence views (`intelligenceDashboard.js`, `individualAnalysis.js`, `intelligenceService.js`) are currently stubs or prototypes (`score: 0`, hardcoded `"Scene 14–24"` SVG curve, `400ms setTimeout`, and `4` hardcoded keyword `if` branches).
   - Across all `61` sources in `source_rights_registry.csv`, only **`2`** qualify as `1_COMMERCIAL_TRAINING_ELIGIBLE`: `ds_27` (`CC0-1.0` formatting rules) and `ds_32` (`Apache-2.0`, `138` animated cartoon scenes). Three benchmarks (`ds_28`, `ds_29`, `ds_30`) are `2_COMMERCIAL_EVALUATION_ONLY`, while `ds_33`/`ds_34` (`P0`/`P1`), `ds_01_scriptbase`, `rohitsaxena_mensa`, and `9` pending-outreach targets cannot be used in commercial ML.
   - **Productization Consequence:** Phase 5.2 delivers immediate, 100% commercially clean production intelligence via **deterministic Tier 1 modules** (porting the Phase 4.4 P2 `ds_27` Fountain/FDX parser & linter + real quantitative pacing, dialogue balance, continuity checks, and pre-production breakdown pre-fill), while Phase 5.3–5.4 cleanly curate a permissive `>= 500`-script commercial corpus before training lightweight Tier 2 ML scorers.

---

## 2. Existing Application Ground-Truth Audit

See full subsystem breakdown in [current_application_architecture.md](file:///C:/Users/DELL/Desktop/SCRIPTORA/scriptora_dataset/phase_5.1/current_application_architecture.md).

| Layer / Feature Area | Ground-Truth Status | Verified Codebase Reality |
| :--- | :--- | :--- |
| **Frontend SPA & Offline Sync** | **Implemented and working** | Pure Vanilla JS ESM + Vite `5.4.11` (`frontend/package.json`), IndexedDB offline mode (`localRepository.js`), client E2EE (`crypto.js`), GitHub Pages + Vercel deployment. Zero React. |
| **Backend HTTP & Persistence** | **Implemented and working** | Node.js `>=20.0.0` `node:http` monolith (`backend/app/server.js`, `2,137` lines), JWT `HS256` user isolation (`owner_id`), Postgres / Supabase Storage `storyboards/_db/` persistence (`cloudStore.js`). Zero Python/FastAPI runtime. |
| **Screenplay Editor & PDF Import/Export** | **Implemented and working** | Block editor + clipboard parser (`editor.js`), PDF/OCR import (`pdfImportService.js`, `screenplayPdfStructurer.js`, `tesseract.js`), PDF export (`pdf-lib`). Missing Fountain 1.1 / FDX spec parser (`P2` lives offline only in Python). |
| **Pre-Production Suite & Storyboard Studio** | **Implemented and working** | Manual/deterministic CRUD (`breakdown.js`, `callSheets.js`, `schedule.js`, `productionService.js`); image generation (`storyboardService.js` supporting NVIDIA/OpenAI/Gemini/Stability keys + `scriptora-concept` SVG fallback). |
| **Narrative Intelligence & AI Chat** | **Prototype / Incomplete Stub** | `intelligenceService.js` (`/api/intelligence/query`) uses `4` hardcoded keyword `if` checks; `intelligenceDashboard.js` runs a `400ms setTimeout` returning stored `logline`/`synopsis`; `individualAnalysis.js` displays `score: 0` across 10 vectors and a hardcoded SVG demo curve. |

---

## 3. Commercial Data Eligibility & Readiness Synthesis

Full tables in [commercial_dataset_eligibility_matrix.csv](file:///C:/Users/DELL/Desktop/SCRIPTORA/scriptora_dataset/phase_5.1/commercial_dataset_eligibility_matrix.csv) and [ml_module_readiness_matrix.csv](file:///C:/Users/DELL/Desktop/SCRIPTORA/scriptora_dataset/phase_5.1/ml_module_readiness_matrix.csv).

### Dataset Classification Summary (`61` Audited Sources)
| Commercial Eligibility Tier | Count | Commercial Policy | Representative Assets |
| :--- | :---: | :--- | :--- |
| `1_COMMERCIAL_TRAINING_ELIGIBLE` | **2** | Permitted for commercial rule/ML training | `ds_27` (`CC0-1.0` rules/linter), `ds_32` (`Apache-2.0`, `138` cartoon scenes only) |
| `2_COMMERCIAL_EVALUATION_ONLY` | **3** | Strictly held-out evaluation only (`NO TRAINING`) | `ds_28` (`72` Fountain CC0), `ds_29` (`48` subtext CC0), `ds_30` (`16` FDX MIT) |
| `3_NON_COMMERCIAL_RESEARCH_DATA` | **10** | Blocked (`RESEARCH_ONLY`) | `rohitsaxena_mensa` (`CC-BY-NC-4.0`), `src_04_moviecoref`, `ds_02`, `ds_03` |
| `4_RESEARCH_ONLY_DATA` | **6** | Blocked (`RESEARCH_ONLY`) | `ds_01_scriptbase`, `ds_04`–`ds_08` |
| `5_PENDING_PERMISSION` | **9** | Blocked until signed commercial grant arrives | `ds_33`, `ds_34`, `src_03_stage`, `src_06`–`src_11` |
| `6_UNVERIFIED_SOURCES` | **5** | Blocked (`provenance / license unverified`) | `ds_11`, `ds_35`, `ds_38`, `ds_41`, `ds_42` |
| `7_EXCLUDED_SOURCES` | **26** | Permanently excluded (incl. contaminated/rejected) | Rejected web scrapes & Phase 3–4 contaminated `narrative_pacing_and_production_commercial` (`72/743` leaked `ds_33` rows) |

### Module Readiness Summary (`19` Capabilities Audited)
- **Ready for rule-based implementation (12 modules: 10 purely rule/deterministic + 2 hybrid rule-ready halves):** `MOD_PAR_01`–`04` (Fountain/FDX parse, lint, scene boundaries, block classification), `MOD_NAR_01`–`02` (quantitative pacing & dialogue balance), `MOD_PRD_01`–`02`, `04`–`05` (roster extraction, scene breakdown pre-fill, call-sheet pre-fill, stripboard constraint sorting), plus deterministic name normalization/lexical-state halves of `MOD_NAR_05` and `MOD_NAR_08`.
- **Requires additional commercial data / expert annotation / future model integration (7 pure ML/LLM capabilities + ML halves of `MOD_NAR_05`/`08`):** `MOD_NAR_03` (Scene Salience), `MOD_NAR_04` (Act/Turning Points), `MOD_NAR_06` (Emotion Progression), `MOD_NAR_07` (Dialogue Subtext), `MOD_NAR_09` (Theme & Motif), `MOD_NAR_10` (Consented LLM Chat/Summary), and `MOD_PRD_03` (Physical Prop/VFX ML NER).

---

## 4. Target Productization Architecture & Contracts

Detailed specifications across three companion documents:
- **16-Stage Clean-Room Commercial ML Pipeline:** [commercial_ml_pipeline_design.md](file:///C:/Users/DELL/Desktop/SCRIPTORA/scriptora_dataset/phase_5.1/commercial_ml_pipeline_design.md) — covers fail-closed intake gating, `split:script_id` anti-leakage hygiene, train-only preprocessing, compact `< 400 KB` training, validation-only Platt calibration, and signed `commercial_registry/` bundles.
- **Node-First 3-Tier Production Inference:** [production_inference_architecture.md](file:///C:/Users/DELL/Desktop/SCRIPTORA/scriptora_dataset/phase_5.1/production_inference_architecture.md) — details `Tier 1` (isomorphic browser + Node pure-JS deterministic engine), `Tier 2` (compact pure-JS JSON or `onnxruntime-node` ML behind `mlInferenceAdapter.js`), and `Tier 3` (user-consented external text LLM with E2EE checks and content-SHA256 caching).
- **REST & Offline API Contracts:** [api_contract_proposal.md](file:///C:/Users/DELL/Desktop/SCRIPTORA/scriptora_dataset/phase_5.1/api_contract_proposal.md) — specifies backward-compatible upgrades to `/api/intelligence/:id`, `/api/intelligence/query`, plus new routes `/api/screenplay/:id/lint`, `/api/intelligence/:id/analyze`, and `/api/production/:id/auto-breakdown`, returning honest `null` (`unavailable`) statuses instead of fake zeros.

---

## 5. Research-to-Product Boundary & Roadmap

- **Isolation Rules:** [research_to_product_boundary.md](file:///C:/Users/DELL/Desktop/SCRIPTORA/scriptora_dataset/phase_5.1/research_to_product_boundary.md) defines the permanent firewall between Phase 4 `P0`/`P1`/`ds_33`/`ds_34` weights/tables and future clean-room commercial code (`commercial_ml/`). Architectural principles from Phase 4.5 (position feature priority, compact `<= 150` non-redundant features, validation-only Platt calibration against `14.19% -> 33.25%` domain shift, and eliminating the `4` documented P2 edge cases) transfer solely as clean-room engineering specs.
- **14-Task Development Roadmap:** [model_development_roadmap.csv](file:///C:/Users/DELL/Desktop/SCRIPTORA/scriptora_dataset/phase_5.1/model_development_roadmap.csv) sequences work across **Phase 5.2** (`RDM_01`–`RDM_06`), **Phase 5.3** (`RDM_07`–`RDM_09`), **Phase 5.4** (`RDM_10`–`RDM_13`), and **Phase 5.5** (`RDM_14`).
- **Risks & Actionable Next Steps:** [phase5_1_risk_and_dependency_register.csv](file:///C:/Users/DELL/Desktop/SCRIPTORA/scriptora_dataset/phase_5.1/phase5_1_risk_and_dependency_register.csv) logs `10` technical, legal, privacy, and infrastructure risks; [phase5_1_recommendations.md](file:///C:/Users/DELL/Desktop/SCRIPTORA/scriptora_dataset/phase_5.1/phase5_1_recommendations.md) details the immediate Phase 5.2 action checklist.

---

## 6. Deliverable Index

All Phase 5.1 architecture artifacts under `scriptora_dataset/phase_5.1/`:
1. [current_application_architecture.md](file:///C:/Users/DELL/Desktop/SCRIPTORA/scriptora_dataset/phase_5.1/current_application_architecture.md)
2. [commercial_dataset_eligibility_matrix.csv](file:///C:/Users/DELL/Desktop/SCRIPTORA/scriptora_dataset/phase_5.1/commercial_dataset_eligibility_matrix.csv)
3. [ml_module_readiness_matrix.csv](file:///C:/Users/DELL/Desktop/SCRIPTORA/scriptora_dataset/phase_5.1/ml_module_readiness_matrix.csv)
4. [commercial_ml_pipeline_design.md](file:///C:/Users/DELL/Desktop/SCRIPTORA/scriptora_dataset/phase_5.1/commercial_ml_pipeline_design.md)
5. [production_inference_architecture.md](file:///C:/Users/DELL/Desktop/SCRIPTORA/scriptora_dataset/phase_5.1/production_inference_architecture.md)
6. [api_contract_proposal.md](file:///C:/Users/DELL/Desktop/SCRIPTORA/scriptora_dataset/phase_5.1/api_contract_proposal.md)
7. [model_development_roadmap.csv](file:///C:/Users/DELL/Desktop/SCRIPTORA/scriptora_dataset/phase_5.1/model_development_roadmap.csv)
8. [research_to_product_boundary.md](file:///C:/Users/DELL/Desktop/SCRIPTORA/scriptora_dataset/phase_5.1/research_to_product_boundary.md)
9. [phase5_1_risk_and_dependency_register.csv](file:///C:/Users/DELL/Desktop/SCRIPTORA/scriptora_dataset/phase_5.1/phase5_1_risk_and_dependency_register.csv)
10. [phase5_1_recommendations.md](file:///C:/Users/DELL/Desktop/SCRIPTORA/scriptora_dataset/phase_5.1/phase5_1_recommendations.md)
11. [phase5_1_productization_architecture_report.md](file:///C:/Users/DELL/Desktop/SCRIPTORA/scriptora_dataset/phase_5.1/phase5_1_productization_architecture_report.md)
12. [phase5_1_manifest.json](file:///C:/Users/DELL/Desktop/SCRIPTORA/scriptora_dataset/phase_5.1/phase5_1_manifest.json)
