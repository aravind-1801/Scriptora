# SCRIPTORA — Phase 5.7 Remaining Work & Limitations

1. **Client-Side PDF ASCII Transliteration:** Offline browser PDF generation (`pdfExport.js` / `exportClient.js`) transliterates non-ASCII characters when using standard Type-1 Helvetica fonts; backend `pdf-lib` and CSV exports retain full UTF-8.
2. **Offline Beat Mutation Queue Replay:** Offline-created beats (`pending_sync: true`) are preserved and merged in `getPlanningBeats()`, while automatic background replay of offline edits/deletes on reconnect can be added to the existing sync queue in a future polish pass.
3. **Licensed Screenplay Data & Gold Labels (Unchanged from Phase 5.5/5.6):** Narrative ML remains disabled (`0` cleared modern live-action feature screenplays, `0` human dual-annotated gold batches).
