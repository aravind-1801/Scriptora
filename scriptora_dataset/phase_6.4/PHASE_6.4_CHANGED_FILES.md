# SCRIPTORA — Phase 6.4 Changed Files

## New Files
- `backend/app/services/deterministic/advancedIntelligence.js` — Phase 6.4 deterministic intelligence engine.
- `frontend/src/engine/advancedIntelligence.js` — Byte-identical frontend ESM mirror.
- `tests/test-phase6-4-intelligence.mjs` — Automated Phase 6.4 correctness, immutability, FDX, Tamil/Malayalam, and 120-scene performance suite.
- `scriptora_dataset/phase_6.4/*.md` — 6 Phase 6.4 documentation deliverables.

## Modified Files
- `backend/app/services/deterministic/screenplayAnalytics.js` — Wired `computeAdvancedIntelligence()` into `analyzeScreenplayDeterministic()` and `buildEmptyAnalysisResponse()`.
- `frontend/src/engine/screenplayAnalytics.js` — Byte-identical frontend mirror.
- `frontend/src/screens/individualAnalysis.js` — Surfaced Dialogue Patterns + Editor jump links, Location Variants, Character Co-Occurrence Pairs, Explicit Act Breakdown, and Exploratory Recurring Terms.

## Pre-Existing Uncommitted Changes Preserved
All pre-existing Phase 5.2–5.8 and Phase 6.2–6.3 working-tree files remain intact; `mlInferenceAdapter.js` and Phase 3/4/5/6.1–6.3 deliverables remain untouched.
