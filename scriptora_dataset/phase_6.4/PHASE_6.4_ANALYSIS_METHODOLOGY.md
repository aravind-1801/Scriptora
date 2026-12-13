# SCRIPTORA — Phase 6.4 Analysis Methodology

| Capability | Input | Deterministic Rule / Calculation | Confidence Label | Explicit Limitation |
| :--- | :--- | :--- | :---: | :--- |
| **Explicit Act Detection** | `scenes[].blocks[]` | Matches `type === 'act'` or `ACT/SEQUENCE/TEASER/TAG` regex; aggregates scene/word span | `Measured` (or `Heuristic` if absent) | Does not infer unlabelled 3-act plot beats |
| **Character Co-Occurrence** | Unique speaking characters per scene | Counts unordered pairs `(charA, charB)` appearing in the same scene | `Measured` | Does not imply relationship sentiment or non-speaking presence |
| **Extended Absence Gap** | Sorted speaking scene indices per character | `max(scenes[i] - scenes[i-1] - 1)` flagged when `totalScenes >= 8` and `gap >= 5` | `Measured` | Non-speaking action mentions not counted |
| **Dialogue Patterns & TTR** | Character dialogue blocks | `questions/blocks`, `exclamations/blocks`, `vocab.size / words` (`>=40w`), non-stopword bigrams (`>=3x`) | `Measured` | TTR does not measure artistic voice quality |
| **Location Variants** | Parsed scene heading locations | Pairwise `Levenshtein <= 2` on location strings (`len >= 5`) | `Needs Review` | Intentional numbered locations (e.g. `PIER 1` vs `PIER 2`) may match |
| **Recurring Terms** | Scene action & dialogue tokens | Non-stopword tokens (`len >= 4`) appearing in `>= 3` distinct scenes | `Heuristic` | Textual repetition does not prove theme or symbol |
