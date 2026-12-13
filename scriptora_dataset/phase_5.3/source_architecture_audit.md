# SCRIPTORA — Phase 5.3 Source & Architecture Audit Report

**Audit Scope:** Full inspection of Phase 5.2 deterministic engine, backend routes/auth, offline IndexedDB layer, Vite SPA screens, and sync integrity.  
**Authoritative Stack:** Vanilla JS ES Modules + Vite `5.4.11` (`frontend/`), Node.js `>=20.0.0` `node:http` (`backend/`), Postgres/Supabase cloud persistence, IndexedDB local-first storage.

---

## 1. Key Files Audited

- **Backend Deterministic Engine & Boundary:** `backend/app/services/deterministic/{p2Rules,screenplayParser,screenplayAnalytics,productionExtractor,screenplayQa}.js`, `backend/app/services/mlInferenceAdapter.js`
- **Backend Services & Router:** `backend/app/server.js`, `backend/app/auth/authService.js`, `backend/app/services/{intelligenceService,productionService,screenplayService}.js`, `backend/app/models/db.js`
- **Frontend Engine, Client & Screens:** `frontend/src/engine/*.js`, `frontend/src/utils/intelligenceClient.js`, `frontend/src/services/{api,localRepository,dataMode}.js`, `frontend/src/screens/{intelligenceSelector,intelligenceDashboard,individualAnalysisSelector,individualAnalysis,editor}.js`, `frontend/src/screens/production/breakdown.js`, `frontend/src/state/store.js`

---

## 2. Architecture Verification & Defects Identified

| ID | Severity | Component | Verified Defect & Root Cause | Resolution Applied in Phase 5.3 |
|---|---|---|---|---|
| **DEF-01** | **Critical (Security)** | `screenplayParser.js` (`parseXmlStrict` / `parseFdx` / tree walk) | Naive `<!` handling skipped `indexOf('>')` without blocking `<!DOCTYPE` or `<!ENTITY` (XXE/Billion Laughs), `collectDescendants` & `collectIterText` used recursive calls vulnerable to V8 stack overflow on deep XML, lacked `MAX_XML_DEPTH`/`MAX_XML_ELEMENTS`/`MAX_FDX_CHARS`/null-byte checks, and numeric entity decoding did not validate XML 1.0 codepoint bounds. | Added explicit rejection of `DOCTYPE`/`DTD`/`ENTITY`/`ELEMENT`/`ATTLIST`/`NOTATION`, iterative BFS/DFS traversal (`0` recursion), `MAX_XML_DEPTH=128`, `MAX_XML_ELEMENTS=100000`, `MAX_FDX_CHARS=5MB`, null-byte rejection, and strict codepoint validation; synced byte-identically to `frontend/src/engine/screenplayParser.js`. |
| **DEF-02** | **High (Resource / Validation)** | `backend/app/server.js` (`readBody`) | `readBody(req)` had unbounded string buffering (OOM risk on Render `512 MB` RAM) and silently swallowed malformed JSON into `{}` instead of returning `400`. | Enforced `5 MB` max JSON body (`413 PAYLOAD_TOO_LARGE`) and explicit `400 INVALID_JSON` on invalid JSON syntax. |
| **DEF-03** | **High (Data Integrity)** | `frontend/src/services/api.js` (`getScreenplay`) | In cloud mode, `getScreenplay(scriptId)` fetched remote cloud copy before checking `localStorage` `pending_sync[scriptId]`, risking silent overwrite of unsynced offline edits after reload/reconnect. | Prioritized `pending_sync[scriptId].screenplay` inside `getScreenplay()` before requesting potentially stale remote data. |
| **DEF-04** | **Medium (Fountain Round-Trip)** | `screenplayParser.js` (`parsedToScriptoraScreenplay`) | Pre-scene Fountain annotations (`# Section`, `= Synopsis`, `[[Note]]`) triggered synthetic `'INT. IMPORTED SCENE - DAY'` sluglines, injecting a synthetic scene header during `screenplayToFountainText()` serialization. | Used empty `slugline: ''` for leading preamble-only containers (`Section`/`Synopsis`/`Note`), achieving exact `0`-insertion round-trip parity. |
| **DEF-05** | **High (Data Loss — FDX)** | `screenplayParser.js` (`parseFdx`) | Querying only `(child, parent) => child.tag === 'Paragraph' && parent.tag === 'Content'` dropped `<Paragraph>` nodes nested inside `<Content><DualDialogue>`. | Updated selector to `parent.tag === 'Content' || parent.tag === 'DualDialogue'`, preserving 100% of dual-dialogue FDX blocks. |

---

## 3. Cleanliness & Sync Verification
- All `5` files in `frontend/src/engine/` remain **byte-for-byte SHA-256 identical** to `backend/app/services/deterministic/` (`5 / 5 PASS`).
- Zero `Score: 0` placeholders, hardcoded `"Scene 14–24"` curves, `400ms` timeouts, or canned keyword praise remain in active codepaths.
