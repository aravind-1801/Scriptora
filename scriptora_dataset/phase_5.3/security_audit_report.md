# SCRIPTORA — Security & Data Isolation Audit Report (Phase 5.3)

**Test Suite:** [test-phase5-3-security-xml-input.mjs](file:///C:/Users/DELL/Desktop/SCRIPTORA/backend/tests/test-phase5-3-security-xml-input.mjs)  
**Result:** **`23 / 23` adversarial security checks PASSED (`0` failed)**

---

## 1. API Authorization & Cross-User Isolation (`C1`)

Evaluated all 7 Phase 5.2 endpoints (`GET /api/intelligence/:id`, `GET /api/intelligence/:id/analysis`, `POST /api/intelligence/:id/analyze`, `POST /api/intelligence/:id/brief`, `POST /api/intelligence/query`, `POST /api/screenplay/:id/lint`, `POST /api/production/:id/auto-breakdown`):
- **Unauthenticated access (`401`):** `7 / 7` routes reject missing tokens cleanly with zero User A screenplay content leaked.
- **Cross-user access (`403`):** User B attempting access on User A's cached `scriptId` is denied `403` across all `7 / 7` routes (`0` cached metrics or private text exposed).
- **Non-existent resource (`404`):** Missing `scriptId` rejected `404`.
- **Fail-closed ML Boundary:** `mlInferenceAdapter` stays `disabled_phase_5_2` and rejects `RESEARCH_ONLY` / `ds_33` manifests.

---

## 2. Adversarial FDX XML Security (`C2`)

Hardened `parseXmlStrict()` and `parseFdx()` in both [backend screenParser](file:///C:/Users/DELL/Desktop/SCRIPTORA/backend/app/services/deterministic/screenplayParser.js) and [frontend screenParser](file:///C:/Users/DELL/Desktop/SCRIPTORA/frontend/src/engine/screenplayParser.js):
- **Blocked XXE / External Entities / DTD:** Explicit rejection of `<!DOCTYPE`, `<!ENTITY`, `<!ELEMENT`, `<!ATTLIST`, `<!NOTATION` (`MALFORMED_XML` + security error; zero file/network access). Verified against XXE `SYSTEM "file:///etc/passwd"` and Billion Laughs entity expansion.
- **Stack-Overflow & DoS Prevention:** Eliminated recursive tree traversal in `collectDescendants()` / `collectIterText()`; enforced `MAX_XML_DEPTH = 128`, `MAX_XML_ELEMENTS = 100,000`, `MAX_FDX_CHARS = 5 MB`, and null-byte rejection. Verified `5,000`-deep XML nesting fails safely without V8 `RangeError`.
- **Malformed & Numeric Reference Safety:** Rejected out-of-range `&#99999999;`, surrogate `&#xD800;`, unclosed comments/CDATA/tags, stray text outside root, and multiple root elements; verified clean UTF-8 & emoji support.

---

## 3. Input Validation & Resource Protection (`C3`)
- **HTTP Body Bounds (`readBody` in `server.js`):** Enforced `5 MB` max JSON body (`413 PAYLOAD_TOO_LARGE`) and explicit `400 INVALID_JSON` rejection for malformed JSON.
- **Route Input Bounds:** Verified `413` on `> 2 MB` lint strings, `400` on empty/whitespace queries and invalid `screenplay.scenes` overrides.
- **ReDoS Resilience:** Tested `50,000`-character spaces/parens/boneyard/heading stress lines; completed in **`2.86 ms`** (`< 500 ms` gate).
