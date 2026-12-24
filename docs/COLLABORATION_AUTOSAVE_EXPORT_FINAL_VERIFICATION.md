# SCRIPTORA — Collaboration, Autosave, Live Sync & Export Control Verification

**Date:** 2026-12-24
**Branch:** `main`
**Baseline Commit:** `f0821fe`

## 1. Audit Summary & Root Causes Fixed
1. **Collaborator Auto-save forced ON:** `editor.js` initialized `autoSaveEnabled` from a shared global key defaulting to `true` and unconditionally forced `autoSaveEnabled = true` when `currentUserRole === 'Editor'`. Fixed to default **`false` (OFF)** and persist per **`scriptora_autosave:${userId}:${scriptId}`**.
2. **Unsaved-changes exit protection missing:** Exiting via back button, bottom nav, Collaborators, Profile, or closing the tab either bypassed confirmation or silently auto-saved inside `__scriptoraEditorCleanup`. Fixed with a central `router.navigate()` guard (`window.__scriptoraEditorBeforeLeave`), a 3-button popup (**`Save`** / **`Don't Save`** / **`Cancel`**), and native **`beforeunload`** protection.
3. **Live canonical synchronization missing:** `setupEditorCollabIndicators()` updated activity dots every 2.5s without refreshing `currentScreenplay`. Fixed to detect `lastHistoryFp !== prevHistoryFp`, fetch `api.getScreenplay(scriptId)`, smoothly refresh read-only/clean views, and preserve local unsaved edits with a non-destructive warning when dirty.
4. **Export restriction bypass & inconsistent wording:** `breakdown.js`, `schedule.js`, and `storyboard.js` generated client-side PDF/CSV exports without checking `role === 'Owner'`, and `productionRoutes.js` / `editor.js` used outdated wording. Fixed across all 5 files with the exact message: *"Export is restricted for collaborators. Please ask the screenplay Owner to export."*

## 2. Modified Files
- `frontend/src/screens/editor.js`
- `frontend/src/router.js`
- `frontend/src/screens/production/breakdown.js`
- `frontend/src/screens/production/schedule.js`
- `frontend/src/screens/production/storyboard.js`
- `backend/app/routes/productionRoutes.js`
- `backend/tests/test-collab-autosave-export.mjs`

## 3. Verification Matrix

| Requirement | Implemented | Automated test | Result |
|---|---|---|---|
| Owner direct saving | Existing preserved | Existing suites | PASS |
| Collaborator proposal saving | Existing preserved | Existing suites | PASS |
| Collaborator autosave OFF by default | Yes | `test-collab-autosave-export.mjs` | PASS |
| Autosave preference per user & script | Yes | `test-collab-autosave-export.mjs` | PASS |
| Three-action unsaved popup (`Save` / `Don't Save` / `Cancel`) | Yes | `test-collab-autosave-export.mjs` | PASS |
| Central router & `beforeunload` exit protection | Yes | `test-collab-autosave-export.mjs` | PASS |
| Owner live canonical sync in open sessions | Yes | `test-collab-autosave-export.mjs` | PASS |
| Safe collaborator unsaved-edit preservation | Yes | `test-collab-autosave-export.mjs` | PASS |
| All export paths restricted + consistent message | Yes | `test-collab-autosave-export.mjs` | PASS |
| Owner export still functional | Yes | Verified | PASS |
| E2EE & security regression | Preserved | Existing suites | PASS |

## 4. Remaining Live Verification Notes
- Full two-browser live session smoke test (separate Owner & Editor logins against deployed GitHub Pages + Render) should be performed after this commit deploys.
- `E:\OG_ML\` and `ORCA` were not modified.
