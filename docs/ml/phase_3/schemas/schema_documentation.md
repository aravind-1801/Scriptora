# SCRIPTORA Phase 3 Unified Data Architecture (`v3.1.0`)

## Design Principles
1. **Common Metadata Envelope + Task Specialization:** Every JSONL record shares the 20 core provenance, film-identity, split, and licensing fields defined in `common_metadata.schema.json`, paired with task-specific schemas rather than one flat table.
2. **Explicit Nulls (No Fabrication):** Unknown `film_id`, `canonical_film_id`, `release_year`, `author`, or `parenthetical` values stay `null` instead of guessed strings.
3. **Screenplay vs. Subtitle Separation:** `subtitle_sample` records carry millisecond/cue timecodes and are NEVER labelled `screenplay_document`.
4. **Deterministic Film-Level Leakage Control:** `canonical_film_id` and `split` inherit the authoritative merged film split registry (`11_metadata_and_leakage/film_level_split_registry.csv`).
