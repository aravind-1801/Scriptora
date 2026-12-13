# SCRIPTORA — Dataset & Model Governance Status

## 1. Current Tier Boundaries (Phase 5.5 -> Phase 5.6 Enforced)
| Tier | Records | License / Status | Permitted Usage | Prohibited Usage |
|---|---:|---|---|---|
| **Tier A** | 138 | `Apache-2.0` (`ds_32_ordinary_screenplays`) | Animated TV/web episode shot-script formatting & structural experiments | Misrepresenting as live-action 110p feature screenplays |
| **Tier B** | 449 | `CC0-1.0` DraCor (`<=1928`) + PD Gutenberg plays | Dramatic-text dialogue/speaker/act-structure research | `modern_screenplay_ml` training (blocked by `mlInferenceAdapter.js`) |
| **Tier C** | 112 | `MIT` (`nyousefi/Fountain` 12 fixtures + `DramaDynamics` 100 synthetic) | Parser/lint fixtures & unit tests | Narrative screenplay model training |
| **Outside A/B/C** | 10 | Cleared PD novels/craft manuals | Non-dramatic historical reference only | Screenplay or drama counts/training |
| **Tier D** | 82 | `CC BY-SA 4.0 / 3.0 US` (`dracor_greek`, `dracor_rom`) | Isolated in `phase_5.4/conditional_use/` | All approved commercial training & inference |
| **Tier E** | 541 | `LICENCE_UNVERIFIED` (Romansh, post-1928 DraCor, IA, unverified PG) | Excluded pending legal proof | All commercial training & inference |

## 2. Research-Only Separation & Fail-Closed Enforcement
- Phase 4 models (`P0`, `P1`) and datasets (`ds_33`, `ds_34`, `MENSA`, `ScriptBase`, `eval_only`) remain strictly isolated and untouched.
- `backend/app/services/mlInferenceAdapter.js` enforces fail-closed rejection on:
  - Missing manifests or missing/unknown `license_spdx`
  - Any `eligibility !== 'COMMERCIAL_PRODUCTION_APPROVED'`
  - Blocked Phase 4 sources AND Phase 5.5 downgraded/conditional/excluded sources
  - Blocked Tiers (`TIER_D_CONDITIONAL`, `TIER_E_RESTRICTED_OR_UNVERIFIED`, `OUTSIDE_TIER_ABC_NON_DRAMATIC_PD`) and Tier B when `taskScope === 'modern_screenplay_ml'`
- **Training Readiness:** Ready only for deterministic rule benchmarking and small Tier A/C parser experiments; **NOT ready** for commercial modern live-action screenplay ML training (`0` modern feature screenplays).
