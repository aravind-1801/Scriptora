# SCRIPTORA — Pacing Telemetry Specification (Phase 5.2)

**Implementation:** [screenplayAnalytics.js](file:///C:/Users/DELL/Desktop/SCRIPTORA/backend/app/services/deterministic/screenplayAnalytics.js) (`analysis.telemetry`)  
**Policy:** Quantitative indicators measure text structure and length distribution strictly — **never subjective storytelling quality**.

---

## 1. Pacing Telemetry Indicators (`analysis.telemetry.*`)

| Indicator | Exact Computation | Purpose / Interpretation Caution |
|---|---|---|
| `sceneWordCountProgression` | Ordered list per scene: `{ sceneNumber, positionNorm, words, dialogueWords, actionWords, dialogueRatio, lengthBucket }`. `positionNorm = idx / (N - 1)`. | Drives the real SVG line/area curve in `individualAnalysis.js`. |
| `dialogueToActionRatio` | `totalDialogueWords / totalActionWords` (rounded to 3 decimals; `0` if empty; `totalDialogueWords` if `totalActionWords === 0`). | Quantifies dialogue vs action balance without claiming an "ideal" genre target. |
| `sceneLengthVariation` | `{ stdDevWords, coefficientOfVariation, iqrWords }` computed across all authored scene word counts. | Measures pacing variability across short vs extended scenes. |
| `dialogueDensity` | `totalDialogueWords / totalWords` (`0.000`–`1.000`). | Fraction of total script words inside spoken blocks. |
| `consecutiveLongSceneDetection` | Runs of `>= 2` adjacent scenes where `words >= longThreshold && words > mean` (`longThreshold = clamp(mean + 0.5*stdDev, 200, 400)`). | Highlights sustained heavy/long blocks of scenes empirically. |
| `consecutiveShortSceneDetection` | Runs of `>= 2` adjacent scenes where `words <= shortThreshold` (`shortThreshold = clamp(mean - 0.35*stdDev, 30, 75)`). | Highlights rapid sequence/montage stretches empirically. |
| `sceneTransitionFrequency` | `{ explicitTransitions, transitionsPerScene }` counting `transition` blocks across scenes. | Tracks explicit transition density (`CUT TO:`, `SMASH CUT TO:`, `FADE OUT.`, etc.). |
| `characterPresenceProgression` | Top-12 characters by dialogue volume showing `[Q1, Q2, Q3, Q4]` scene appearance counts across quartiles + scene span `first-last`. | Summarizes cast distribution across start, middle, and ending segments. |
| `positionalQuartileWords` | `{ q1Words, q2Words, q3Words, q4Words, totalWords }` slicing scenes into 4 equal index quartiles. | Transparent positional balance ONLY (explicitly distinguishes itself from ML act/plot-point detection). |

---

## 2. UI Presentation Rules
- Every dashboard card and pacing SVG plot displays:
  - Underlying sample sizes (`N scenes`, `W words`, `Median w`, `D:A ratio`, `StdDev`).
  - Explicit telemetry disclaimer: *"These values measure quantitative word counts, variance, and consecutive runs—not subjective artistic pacing quality."*
- Replaced the legacy hardcoded `"Scene 14–24"` cubic Bezier demo SVG path in `frontend/src/screens/individualAnalysis.js` with `renderRealPacingChart()`, dynamically plotting actual coordinates with `data-jump-scene` click-to-edit handlers.
