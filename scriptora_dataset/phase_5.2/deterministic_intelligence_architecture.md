# SCRIPTORA — Deterministic Intelligence Architecture (Phase 5.2)

**Status:** Implemented & Verified  
**Architecture Paradigm:** Zero-Dependency Pure-JS ESM Shared Engine (`Node.js 20` Backend + `Vanilla JS Vite 5.4.11` Frontend SPA)

---

## 1. Architectural Design & Deployment Parity

Because SCRIPTORA's production topology deploys `backend/` to Render Free Tier (`render.yaml`, `rootDir: backend`, `512 MB` RAM) and `frontend/` to GitHub Pages / Vercel (`frontend/` standalone build root), cross-directory imports across `backend/` and `frontend/` would break independent platform builds.

Phase 5.2 resolves this cleanly:
1. **Canonical Engine (`backend/app/services/deterministic/`):**
   - `p2Rules.js` — Commercial `ds_27` (`CC0-1.0`) + Fountain 1.1 + FDX XML rules (`1.0.0-js`).
   - `screenplayParser.js` — Pure-JS Fountain 1.1 & strict FDX XML parser, 9-rule `lintScreenplay()`, bidirectional `screenplayToFountainText()` & `parsedToScriptoraScreenplay()`.
   - `screenplayAnalytics.js` — Deterministic metric computation, pacing telemetry, continuity checks, synchronous `computeScreenplayHashSync()`.
   - `productionExtractor.js` — Grounded rule/gazetteer extraction for Cast, Locations, Props, Vehicles, Costumes, Practical FX, Animals, and Scene Notes.
   - `screenplayQa.js` — Deterministic factual briefs (`buildDeterministicBrief`) and screenplay-grounded Q&A (`answerQueryDeterministic`).
2. **Verified Synced Browser Mirror (`frontend/src/engine/`):**
   - Exact byte-identical ESM copies verified by SHA-256 checksum inside `backend/tests/test-phase5-2-deterministic-intelligence.mjs`.
3. **Future ML Boundary (`backend/app/services/mlInferenceAdapter.js`):**
   - Remains disabled (`inferenceMode: 'disabled_phase_5_2'`), enforcing `assertCommercialEligibility(manifest)` fail-closed checks blocking `RESEARCH_ONLY`, `P0`/`P1`, `ds_33`, `ds_34`, `rohitsaxena_mensa`, and `ds_01_scriptbase`.

---

## 2. Data & Evidence Classification in UI/API

Every output displayed to the user falls into one of four transparent categories:

| Class | Label in API / UI | Implemented Scope |
| :--- | :--- | :--- |
| **1. Measured Screenplay Facts** | `deterministic_telemetry` / `Measured Facts` | Scene count, word count, dialogue/action words, unique cast, speaker shares, `INT`/`EXT`, `DAY`/`NIGHT`, per-scene word series. |
| **2. Deterministic Heuristic Indicators** | `deterministic_rules_p2` / `deterministic_heuristic` / `partial_deterministic` | P2 formatting conformance (`ds_27`), `LINT_*` warnings, continuity heading/TOD/edit-distance cue flags, consecutive scene runs, rule-assisted breakdown candidates (`Needs Review`), positional segment balance & character scene presence. |
| **3. Optional External AI / LLM** | `aiGenerated: false` (Phase 5.2) | Generative creative loglines/chat disabled in Phase 5.2; telemetry briefs are strictly factual summaries. |
| **4. Not Yet Supported** | `status: "not_supported"`, `score: null` (`N/A` in UI) | `emotion`, `theme`, `cinema`, psychological arc depth, and turning-point ML inference are never fabricated or scored `0` on populated scripts. |
