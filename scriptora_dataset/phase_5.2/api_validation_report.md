# SCRIPTORA — API Validation & Security Report (Phase 5.2)

**Server Router:** [server.js](file:///C:/Users/DELL/Desktop/SCRIPTORA/backend/app/server.js)  
**Services:** [intelligenceService.js](file:///C:/Users/DELL/Desktop/SCRIPTORA/backend/app/services/intelligenceService.js), [productionService.js](file:///C:/Users/DELL/Desktop/SCRIPTORA/backend/app/services/productionService.js), [screenplayService.js](file:///C:/Users/DELL/Desktop/SCRIPTORA/backend/app/services/screenplayService.js), [mlInferenceAdapter.js](file:///C:/Users/DELL/Desktop/SCRIPTORA/backend/app/services/mlInferenceAdapter.js)

---

## 1. Validated HTTP Endpoints & Security Enforcement

| Endpoint | Auth & Access Guard | Validation & Functional Behavior | Verified Test Status |
|---|---|---|---|
| `GET /api/health` | Public Render probe | Non-blocking `<5ms` check returning `capabilities: { tier1Deterministic: true, tier2Ml: false, tier3Llm: false }`. | **PASS** (`200`) |
| `GET /api/intelligence/:id` & `/api/intelligence/:id/analysis` | `getAuthUser(req, true)` + `checkScriptAccess(user, id, 'Viewer')` | Fixes missing `/analysis` route. Computes & caches live deterministic analysis by `contentSha256`. Returns `0` for empty draft, `null` for `emotion`/`theme`/`cinema`. | **PASS** (`401` unauth, `403` cross-user, `200` owner) |
| `POST /api/intelligence/:id/analyze` | `getAuthUser` + `checkScriptAccess(..., 'Viewer')` | Validates optional `screenplay.scenes` array (`400` if invalid); recomputes on demand or honors cache; returns `mlAdapter` disabled status. | **PASS** |
| `POST /api/intelligence/:id/brief` | `getAuthUser` + `checkScriptAccess(..., 'Viewer')` | Returns deterministic factual `logline` or `synopsis` brief (`aiGenerated: false`), replacing the fake `400ms` UI timeout. | **PASS** (`200`) |
| `POST /api/intelligence/query` | `getAuthUser` + `checkScriptAccess(..., scriptId, 'Viewer')` | Validates non-empty string (`400`); answers pacing, dialogue, formatting, continuity, production, or `Scene N` deterministically; discloses `not supported` for interpretive subtext/theme. | **PASS** (`200` owner, `403` other user) |
| `POST /api/screenplay/:id/lint` | `getAuthUser` + `checkScriptAccess(..., id, 'Viewer')` | Validates `content` type (`400`) & `<= 2 MB` size limit (`413`); runs P2 parser & 9-rule linter (`ds_27` CC0-1.0) on Fountain/FDX or serialized stored scenes. | **PASS** (`200` owner, `403` other user) |
| `POST /api/production/:id/auto-breakdown` | Unified `/production/` guard (`Editor` required for `POST`) | Runs `extractProductionBreakdownDeterministic`; when `apply: true`, inserts unconfirmed `Needs Review` items idempotently while preserving all `isHumanConfirmed` and manual/edited items. | **PASS** (`200` owner, `403` other user) |

---

## 2. Fail-Closed Research Isolation Check
`mlInferenceAdapter.assertCommercialEligibility()` was explicitly unit-tested against `{ eligibility: 'RESEARCH_ONLY', commercial_sources: ['ds_33_screenplay_features'] }` and rejected access immediately with `COMMERCIAL_ELIGIBILITY_ERROR`.
