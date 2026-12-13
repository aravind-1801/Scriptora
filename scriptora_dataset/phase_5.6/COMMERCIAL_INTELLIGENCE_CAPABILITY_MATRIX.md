# SCRIPTORA — Commercial Intelligence Capability Matrix

| Feature | Current Implementation | Evidence Type | Commercial Readiness | Limitations | Recommended Future Work |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **Fountain & FDX Parsing** | `screenplayParser.js` + `p2Rules.js` (byte-identical FE/BE) | Deterministic Rules (`95.06%` P2 seq / `96.43%` micro-F1 on 88-item benchmark) | **Ready** | Does not claim semantic story parsing | Maintain parity & edge-case tests |
| **Screenplay Linting** | `lintScreenplay()` deterministic P2 diagnostics | Deterministic Findings | **Ready** | Format & structural rules only; no subjective creative critique | Expand optional configurable style rules |
| **Structural Coverage & Telemetry** | `screenplayAnalytics.js` (`Structural Coverage` 0–100 + scene/word/dialogue counts) | Measured Facts + Proportional Coverage Formula | **Ready** | Measures coverage & formatting, not narrative quality or commercial success | Keep formula transparent in UI |
| **Continuity Checks** | Heading INT/EXT, time-of-day jumps, edit-distance-1 cue typos | Deterministic Heuristic | **Ready** | Lexical/structural checks only; no deep world-state semantics | Optional deterministic prop/time tracker |
| **Production Breakdown Extraction** | `productionExtractor.js` (`Needs Review` workflow, scene & snippet provenance) | Deterministic Extraction + Human Review | **Ready** | Explicit lexical matches only; never auto-confirms items | UI bulk-confirm & export polish |
| **Factual Brief & Grounded Q&A** | `screenplayQa.js` (`buildDeterministicBrief`, `answerQueryDeterministic`) | Measured Facts | **Ready** | Answers structural/telemetry queries; refuses subtext/theme guesses | Add more deterministic scene/cast aggregations |
| **Emotion / Theme / Cinema ML** | Disabled via `mlInferenceAdapter.js` (`Not Supported Yet` / `N/A` in UI) | None (Gated) | **Not Supported Yet** | `0` cleared modern feature screenplays & `0` human gold narrative labels | Acquire licensed modern scripts + run dual human annotation |
| **Predictive Narrative ML (`P0`/`P1`)** | Isolated in `phase_4.*` research directories | Research-Only (`RESEARCH_ONLY`) | **Prohibited** | Restricted non-commercial lineage (`ds_33`, `ds_34`, MENSA, ScriptBase) | Never promote to product |
