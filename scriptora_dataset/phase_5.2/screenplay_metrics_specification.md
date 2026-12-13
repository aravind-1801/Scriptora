# SCRIPTORA — Deterministic Screenplay Metrics Specification (Phase 5.2)

**Implementation:** [screenplayAnalytics.js](file:///C:/Users/DELL/Desktop/SCRIPTORA/backend/app/services/deterministic/screenplayAnalytics.js) (`analyzeScreenplayDeterministic`)

---

## 1. Required Measured Metrics Checklist

| Metric Field (`analysis.metrics.*`) | Definition & Formula | Edge Case Behavior |
|---|---|---|
| `totalScenes` | Count of authored scene records (or scene headings with non-empty content). Empty default single blank scene counts as `0`. | Empty script -> `0` |
| `totalWords` | Whitespace-delimited word tokens summed across all non-empty blocks in all scenes. | Empty script -> `0` |
| `totalDialogueWords` | Sum of words in `dialogue` and `dual` blocks. | `0` when silent/action-only |
| `totalActionWords` | Sum of words in `action` and `shot` blocks. | `0` when dialogue-only |
| `totalOtherWords` | Sum of words in `scene`, `character`, `parenthetical`, `transition`, and `note` blocks. | Tracked cleanly |
| `uniqueCharacters` | Distinct cleaned character names (`cleanCharacterCue()` stripping `(V.O.)`/`(O.S.)`/`^`) extracted from `character` cues + `screenplay.characters`. | Empty script -> `0` |
| `speakingCharacters` | Count of characters with `dialogueBlocks >= 1`. | Subset of `uniqueCharacters` |
| `characterDialogueDistribution` | Array `{ name, dialogueBlocks, dialogueWords, sharePct, sceneCount, scenesPresent, firstScene, lastScene }` sorted descending by `dialogueWords`. | `[]` when empty |
| `averageDialogueLength` | `{ wordsPerDialogueBlock, wordsPerExchange, totalDialogueBlocks, totalDialogueExchanges }` where an exchange increments on speaker turn changes. | Zeros cleanly if `totalDialogueBlocks === 0` |
| `sceneWordCounts` | Per-scene array with `{ sceneNumber, sceneId, slugline, intExt, location, timeOfDay, todBucket, words, dialogueWords, actionWords, dialogueBlocks, dialogueRatio, dialogueToActionRatio, transitionCount, characterCount, charactersPresent, estPages }`. | `[]` when empty |
| `sceneLengthDistribution` | `{ min, max, mean, median, q1, q3, iqr, stdDev, coefficientOfVariation, shortScenesCount, mediumScenesCount, longScenesCount, longSceneWordThreshold, shortSceneWordThreshold }`. | Zero stats when empty |
| `sceneHeadingDistribution` | `{ totalHeadings, standardHeadings, nonStandardHeadings, uniqueLocationsCount, topLocations }`. | Matches `ds_27` standard prefixes |
| `interiorExteriorDistribution` | `{ INT, EXT, INT_EXT, EST, OTHER }` counts across scenes. | Counts every authored scene |
| `dayNightDistribution` | `{ DAY, NIGHT, DAWN_DUSK_TWILIGHT, CONTINUOUS_OR_LATER, OTHER_OR_UNSPECIFIED }` classified from `ds_27` time keywords. | Unspecified headings bucketed explicitly |
| `characterAppearancesByScene` | Scene-ordered list `[{ sceneNumber, slugline, characters }]`. | `[]` when empty |

---

## 2. Deterministic Continuity & Cache Guarantees
- **Continuity Checks (`analysis.continuity.issues`):**
  - `UNSPECIFIED_INT_EXT` (`WARNING`): Heading present without `INT.`/`EXT.`/`INT./EXT.`/`EST.` prefix.
  - `MISSING_TIME_OF_DAY` (`INFO`): Heading omits time-of-day separator (`- DAY`, `- NIGHT`, etc.).
  - `SAME_LOCATION_TIME_JUMP` (`INFO`): Consecutive scenes in the same location shift directly from `DAY` to `NIGHT`.
  - `CHARACTER_NAME_VARIANT` (`WARNING`): Levenshtein edit distance `=== 1` between character names (`>= 4` chars, e.g. `ALICE` vs `ALICA`).
- **Cache Fingerprint:** `computeScreenplayHashSync()` computes a deterministic dual-FNV-1a hash over `(number, slugline, blocks)` so edits immediately invalidate cached analyses.
- **Clean-Slate Baseline Compliance:** When `totalWords === 0 && totalScenes === 0`, `scores.overall` returns `0` cleanly (preserving existing clean-slate tests) while `emotion`, `theme`, `cinema` always remain `null` (`status: "not_supported"`).
