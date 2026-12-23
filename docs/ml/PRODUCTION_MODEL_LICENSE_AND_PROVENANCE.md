# Production Model License & Provenance — `scriptora_prose_storyboard_shot_size_v1`

## 1. Dataset Source & License
- **Dataset:** `creDreams/PROSE` (PROfessional-director reference of Storyboard Exemplars)
- **Source URL:** https://github.com/creDreams/PROSE
- **Pinned Commit:** `0b33135d4731876c2619b898ac51557bb2f69225`
- **Declared License:** **Creative Commons Attribution 4.0 International (CC BY 4.0)**
- **License URL:** https://creativecommons.org/licenses/by/4.0/
- **Copyright Notice:** `Copyright (c) 2026 The PROSE Authors`

## 2. Attribution Statement
> This model incorporates statistical patterns derived from **PROSE** (`creDreams/PROSE`, https://github.com/creDreams/PROSE), copyright © 2026 The PROSE Authors, licensed under **CC BY 4.0** (https://creativecommons.org/licenses/by/4.0/). Raw screenplays and storyboards were transformed into anonymized numerical scene features and a compact decision-tree ensemble; no raw dataset texts are redistributed in SCRIPTORA.

## 3. Scope & Separation
- **Raw dataset storage:** Isolated outside both `SCRIPTORA` GitHub and `E:\OG_ML\`. Zero raw screenplay/storyboard CSV or Markdown files are committed to Git.
- **OG_ML isolation:** All **77** existing `E:\OG_ML\` research models (incl. MENSA / MovieSum / Cornell / TRIPOD / IndicDialogue) remain strictly `RESEARCH_ONLY` and untouched.
- **Intended prediction task:** Multiclass suggestion of canonical storyboard shot size (`WS` / `MS` / `MCU` / `CU`) from screenplay-derived numerical scene features.
- **Creative disclaimer:** Outputs are labeled *"ML-generated production suggestion based on director-authored storyboard training examples"* — never as objectively correct creative decisions or audience/success scores.

## 4. Approval Conditions
Commercial production activation in `commercialModelRegistry.js` requires:
1. CC BY 4.0 attribution maintained in repository documentation and model metadata.
2. Verified Leave-One-Production-Out (LOPO) evaluation beating the most-frequent-class baseline.
3. Exact SHA-256 verification of both the exported JSON model artifact and feature schema.
4. Verified numerical output parity between Python `xgboost` and pure-JS `xgbRunner.js`.
