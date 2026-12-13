# SCRIPTORA — API Contract Proposal (Phase 5.1)

**Status:** Design Specification Only (No backend/frontend routes edited in Phase 5.1)  
**Compatibility Target:** Existing `backend/app/server.js` Node.js HTTP router + `frontend/src/screens/` & `localRepository.js` (offline parity).

---

## 1. Current vs. Proposed Endpoint Map

| Endpoint | Current Production Reality (`server.js`) | Proposed Phase 5.2+ Behavior |
| :--- | :--- | :--- |
| `GET /api/health` | Implemented (`plan: free` Render probe). | Add lightweight `capabilities` block (`tier1_deterministic`, `tier2_ml_models`, `tier3_llm_configured`) without exposing secrets or blocking `<50ms` probe. |
| `POST /api/scripts/import-pdf/parse` | Implemented (`pdfImportService.js` + `screenplayPdfStructurer.js` + Tesseract OCR). | Enrich returned structured blocks with `tier1` parse diagnostics (`format_warnings`, `canonical_fountain_valid`) before `/confirm`. |
| `GET /api/screenplay/:id` / `PUT` | Implemented (`screenplayService.js`). | Keep backwards-compatible payload; compute & store `content_sha256` for cache invalidation. |
| **`POST /api/screenplay/:id/lint`** *(New — Phase 5.2)* | Not implemented. | Deterministic P2 Fountain/FDX conformance parser & linter (`ds_27` rules). Returns exact element sequence, rule violations, line diagnostics, and auto-fix suggestions. |
| `GET /api/intelligence/:id` | Stub (`intelligenceService.js` reads unpopulated context, `score: 0`, hardcoded SVG curve in UI). | Returns unified versioned analysis report combining `Tier 1` real deterministic metrics, optional `Tier 2` calibrated commercial ML scores (when approved), and `calibration`/`model_version` provenance. Replaces all `0`/demo UI curves. |
| **`POST /api/intelligence/:id/analyze`** *(New — Phase 5.2)* | Not implemented (`Generate Logline/Synopsis` uses `400ms` UI `setTimeout`). | Triggers synchronous/cached `Tier 1` + optional `Tier 2` scoring for current `script_sha256`. Optional `include_llm_summary: true` requires explicit user consent header/flag (`X-AI-Consent: granted`). |
| `PUT /api/intelligence/:id/context` | Implemented persistence wrapper. | Preserves notes/target overrides while preventing user edits from forging `system_metrics` or `model_provenance`. |
| `POST /api/intelligence/query` | Stub (`4` keyword `if` statements in `intelligenceService.js`). | `Tier 3` grounded screenplay chat using `Tier 1` structural telemetry + consented script excerpt. Strict provenance badge (`source: "llm_grounded"` vs `"deterministic_fallback"` when keys absent). |
| `POST /api/production/:id/auto-breakdown` *(New — Phase 5.2)* | Manual/CRUD only (`productionService.js`). | Deterministic entity/tag pre-fill (`characters`, `locations`, `time_of_day`, `props`, `sfx`) tagged `origin: "rule_assisted"` and `review_status: "pending_human"` (never overwriting `human_verified` tags). |

---

## 2. Canonical Response Contracts (JSON Schemas)

### A. `POST /api/screenplay/:id/lint` (Deterministic Tier 1)
```json
{
  "scriptId": "scr_123",
  "contentSha256": "e3b0c44298fc...",
  "engineVersion": "p2-fountain-node-1.1.0",
  "eligibility": "COMMERCIAL_DETERMINISTIC_RULES_CC0",
  "summary": {
    "elementCount": 412,
    "sceneCount": 38,
    "errorCount": 2,
    "warningCount": 7,
    "conformanceRate": 0.978
  },
  "diagnostics": [
    {
      "blockIndex": 14,
      "line": 42,
      "severity": "warning",
      "ruleId": "FOUNTAIN_HEADING_PREFIX",
      "detectedType": "action",
      "suggestedType": "scene_heading",
      "message": "Line matches scene heading pattern without INT./EXT. prefix."
    }
  ]
}
```

### B. `GET /api/intelligence/:id` & `POST /api/intelligence/:id/analyze`
```json
{
  "scriptId": "scr_123",
  "contentSha256": "e3b0c44298fc...",
  "analyzedAt": "2026-12-08T12:00:00Z",
  "analysisMode": "deterministic_plus_commercial_ml",
  "consentVerified": true,
  "provenance": {
    "deterministicEngineVersion": "tier1-metrics-1.0.0",
    "mlModels": [
      {
        "moduleId": "scene_salience_scorer",
        "modelVersion": "0.1.0",
        "eligibility": "COMMERCIAL_PRODUCTION_APPROVED",
        "calibrated": true,
        "calibrationMethod": "platt_sigmoid_val_only"
      }
    ]
  },
  "vectors": {
    "pacing": {
      "status": "implemented_deterministic",
      "score": 74,
      "scale": "0_100_corpus_calibrated",
      "metrics": {
        "sceneCount": 48,
        "medianSceneLines": 22.5,
        "actBalance": [0.24, 0.52, 0.24],
        "dialogueToActionRatio": 1.38
      },
      "sceneSeries": [
        { "sceneIndex": 0, "sceneNorm": 0.0, "lineCount": 18, "dialogueRatio": 0.44 }
      ]
    },
    "continuity": {
      "status": "implemented_deterministic",
      "score": 88,
      "issues": [
        { "sceneIndex": 12, "code": "MISSING_TIME_OF_DAY", "detail": "INT. DINER lacks time token" }
      ]
    },
    "narrative_salience": {
      "status": "unavailable_pending_commercial_model",
      "score": null,
      "reason": "Commercial ML training model not yet approved; never falls back to fake values."
    }
  }
}
```
**Key Contract Rule:** Unimplemented or blocked AI vectors MUST return `status: "unavailable_..."` and `score: null` rather than `score: 0` disguised as an analysis score or hardcoded SVG demo curves.

### C. `POST /api/intelligence/query` (Grounded Chat — Tier 3)
- **Request:**
  ```json
  {
    "scriptId": "scr_123",
    "prompt": "Where does dialogue overtake action in Act 2?",
    "consentGranted": true,
    "includeScriptExcerpt": true
  }
  ```
- **Response:** Includes `answer`, `citations` (`[{ "sceneIndex": 18, "quote": "..." }]`), `groundingMode` (`"llm_with_tier1_telemetry"` or `"deterministic_telemetry_only"`), and `modelId`. When encrypted without `consentGranted: true`, HTTP `403` (`E2EE_CONSENT_REQUIRED`) is returned rather than attempting unauthorized cloud decryption.

### D. `POST /api/production/:id/auto-breakdown` (Deterministic Rule-Assisted Pre-Fill)
- Returns candidate breakdown items (`cast`, `locations`, `time_of_day`, `props_candidates`, `sfx_candidates`) annotated with `confidence` (`"rule_exact"` vs `"keyword_heuristic"`), `evidenceSpan`, and `verified: false`, integrated cleanly with existing `productionService.js` breakdown persistence.

---

## 3. Authentication, Rate Limits & Offline Compatibility Matrix

| Requirement | Cloud Mode (`server.js` + Postgres/Supabase) | Local / E2EE Mode (`localRepository.js` + `crypto.js`) |
| :--- | :--- | :--- |
| **Auth / Isolation** | Required `Authorization: Bearer <JWT>` (`owner_id` check enforced before read/cache hit). | Browser-local IndexedDB scoped to device; no cloud transmission without explicit E2EE consent. |
| **Tier 1 Execution** | Runs on Node `server.js` (`< 15 ms`), cached by `content_sha256`. | Identical pure-ESM library executed in browser/Web Worker (`100%` offline parity). |
| **Tier 2 Execution** | Runs via `mlInferenceAdapter.js` (`commercial_registry/` only). | Compact JSON tree/linear models runnable in Web Worker; if unavailable, cleanly marked `unavailable`. |
| **Tier 3 LLM** | Server-side API key (`OPENAI_API_KEY` / `GEMINI_API_KEY`), strict `20 req/min` user rate limit, `403` if E2EE unconsented. | Prompts for E2EE consent (`promptAIConsentForEncryptedScript`) before calling `/api/intelligence/query`; offline shows `LLM unavailable offline` + deterministic metrics. |
