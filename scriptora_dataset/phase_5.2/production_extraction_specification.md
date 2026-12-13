# SCRIPTORA — Deterministic Production Extraction Specification (Phase 5.2)

**Engine:** [productionExtractor.js](file:///C:/Users/DELL/Desktop/SCRIPTORA/backend/app/services/deterministic/productionExtractor.js)  
**Backend Merge Service:** [productionService.js](file:///C:/Users/DELL/Desktop/SCRIPTORA/backend/app/services/productionService.js) (`autoExtractProductionBreakdown`)  
**Offline Parity:** [localRepository.js](file:///C:/Users/DELL/Desktop/SCRIPTORA/frontend/src/services/localRepository.js) (`autoExtractLocalBreakdown`)

---

## 1. Supported Extraction Categories & Grounding Rules

Zero elements are invented or inferred probabilistically. Every extracted candidate requires a direct syntactic/lexical match inside an authored scene block and records `{ sceneId, sceneNumber, sourceBlockId, sourceBlockType, sourceSnippet, extractionRule, extractionConfidence, provenance: 'deterministic_rule' }`:

| Category | Extraction Mechanism | Uncertainty / Initial Status |
|---|---|---|
| **Characters (`Cast`)** | Clean character cue extraction (`cleanCharacterCue`), detecting `(V.O.)/(O.S.)/(FILTERED)` off-screen status. | `status: 'Needs Review'`, `confidence: 0.96`, `uncertain: false` |
| **Locations (`Locations`)** | Slugline grammar parser (`INT.`, `EXT.`, `INT./EXT.`, `EST.`) extracting location name, `context`, and `lighting` (`DAY`/`NIGHT`/etc.). | `status: 'Needs Review'`, `confidence: 0.98` (standard) or `0.72` (`uncertain: true` if prefix/TOD missing) |
| **Props (`Props`)** | Physical prop gazetteer matched strictly in `action`, `shot`, `parenthetical`, and `scene` lines (never invented on clean dialogue-only scenes). | `status: 'Needs Review'`, `confidence: 0.65`, `uncertain: true` |
| **Vehicles (`Vehicles`)** | Explicit vehicle terms (`car`, `sedan`, `truck`, `motorcycle`, `helicopter`, `boat`, etc.) in physical action/shot lines. | `status: 'Needs Review'`, `confidence: 0.65`, `uncertain: true` |
| **Costumes (`Costumes`)** | Explicit garment/uniform terms (`trench coat`, `jacket`, `suit`, `lab coat`, `badge`, `helmet`, etc.). | `status: 'Needs Review'`, `confidence: 0.65`, `uncertain: true` |
| **Special Effects (`Practical FX`)** | Explicit physical/FX keywords (`rain`, `smoke`, `fog`, `explosion`, `gunshot`, `shatter`, `squib`, `sparks`, etc.). | `status: 'Needs Review'`, `confidence: 0.65`, `uncertain: true` |
| **Animals (`Animals`)** | Explicit animal keywords (`dog`, `hound`, `horse`, `cat`, `wolf`, etc.) matched in action/shot lines. | `status: 'Needs Review'`, `confidence: 0.65`, `uncertain: true` |
| **Scene Production Notes** | Extracted into `productionNotes[]`: Fountain `[[note]]` / `note` blocks, Night lighting checks, Exterior weather checks, and Multi-Cast (`>= 4` speaking roles) blocking advisories. | Grounded in exact slugline / note snippet |

---

## 2. Non-Destructive User Override Preservation

When `POST /api/production/:id/auto-breakdown` (`apply: true`) or offline **"Auto-Extract"** runs:
1. Any existing breakdown item with `isHumanConfirmed === true`, `userCorrection`, or `provenance !== 'deterministic_rule'` is placed in `protectedKeys` (`sceneNumber:category:NAME`) and **never overwritten or duplicated**.
2. Unconfirmed deterministic items (`det-*`) refresh their `sourceSnippet` and confidence cleanly if the underlying script text changed.
3. All audit logs record exact counts (`addedCount`, `updatedCount`, `preservedConfirmedCount`) under `AUTO_EXTRACT_PRODUCTION_BREAKDOWN`.
