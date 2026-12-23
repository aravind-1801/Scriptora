# Commercial XGBoost Activation Report

**Date:** 2026-12-23
**Model ID:** `scriptora_prose_storyboard_shot_size_v1`
**Status:** **`PRODUCTION APPROVED`** (scoped shot-size suggestion prototype; all 77 `E:\OG_ML\` models remain isolated & `RESEARCH_ONLY`).

| Requirement | Actual Result |
|---|---|
| Dataset rights | **Verified (`CC BY 4.0`)** — `Copyright (c) 2026 The PROSE Authors` |
| Dataset provenance | **Verified** — `https://github.com/creDreams/PROSE` @ `0b33135d4731876c2619b898ac51557bb2f69225` |
| Dataset size | **2,241 raw shots → 1,878 usable labeled shots** (`68` episodes) |
| Independent productions | **3** (`beyond-the-wall`, `his-toyboy`, `my-cure`) |
| Training labels | 4 canonical classes (`WS` / `MS` / `MCU` / `CU`) |
| XGBoost model | **Trained** (`multi:softprob`, 60 rounds × 4 classes = 240 trees, `max_depth=3`) |
| Baseline performance (LOPO) | Majority baseline Macro-F1: **`0.1238`**, Balanced Acc: **`0.1640`** |
| Held-out LOPO evaluation | XGBoost Macro-F1: **`0.1905` (+53.9% rel.)**, Balanced Acc: **`0.1951`** — **beats baseline on 3 / 3 held-out productions** |
| Model artifact SHA-256 | `37d7cbdad6191e8c403c760f4d79df47832c1cfc2f7989b03683cbd392fafaa1` (`84,250` bytes) |
| Feature schema SHA-256 | `2a02533fd1d65f60008bb77a06b6e8da787a6ee8e638bc7e5e5b364569f6ad81` |
| Commercial registry | **Approved** (`1` model in `APPROVED_COMMERCIAL_MODELS`) |
| Production inference | **Implemented** — pure-JS zero-dependency tree evaluator (`xgbRunner.js`), Python-vs-JS parity verified |
| Orchestrator integration | **Tested** — invoked automatically for shot-size / storyboard / XGBoost prompts |
| Limitations | Only 3 independent productions & 8 surface scene features; Macro-F1 `0.1905` is modest. Always labeled as a *director-style suggestion*, never a definitive creative decision. |
