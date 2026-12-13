# SCRIPTORA — Phase 6.4 Intelligence Audit

## 1. Existing Architecture & Baseline Capabilities
- Shared pure-JS deterministic modules (`backend/app/services/deterministic/` synced byte-identical to `frontend/src/engine/`): `p2Rules.js`, `screenplayParser.js`, `screenplayAnalytics.js`, `productionExtractor.js`, `screenplayQa.js`.
- Existing baseline provided scene/word/character counts, dialogue-to-action ratio, quartile word balance, P2 lint diagnostics, and basic INT/EXT + Day/Night + edit-distance-1 cue typo checks.

## 2. Verified Gaps Addressed in Phase 6.4
1. **No standardized 12-field evidence schema** linking findings to exact `sceneNumber`, `sceneId`, `character`, `excerpt`, `derivation`, `confidenceLabel`, `limitations`, and `suggestedQuestion`.
2. **No explicit ACT/SEQUENCE marker detection** vs positional quartile separation.
3. **No character co-occurrence network or extended-absence gap tracking**.
4. **No dialogue repetition (bigrams), question/exclamation rates, or lexical diversity (TTR)** with longest-block scene links.
5. **No location-heading edit-distance variant detection** (`HARBOR DOCK` vs `HARBOUR DOCK`) or **exploratory cross-scene recurring terms**.
