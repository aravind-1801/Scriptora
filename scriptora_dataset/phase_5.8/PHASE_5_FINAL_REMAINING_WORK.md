# SCRIPTORA — Phase 5 Final Remaining Work

## 1. Critical Release Blockers (for Current Deterministic Product Scope)
- **None.** All security, owner isolation, offline persistence, sync conflict safety, and export integrity checks pass.

## 2. Noncritical Technical Improvements
- Embed CID-font `/ToUnicode` streams if selectable (non-image) Indic text inside PDF viewers is required in addition to the attached UTF-8 JSON and UTF-8 CSV exports.
- Add user-triggered background sync retry toast on reconnect if a queued operation enters `'failed'` after `MAX_SYNC_RETRIES`.

## 3. Commercial Data & Licensing Dependencies (for Future Narrative ML)
- License or commission modern live-action feature-film screenplays (`0` currently cleared in `Tier A`).
- Execute dual human annotation + adjudication using `scriptora_dataset/phase_5.5/annotation_pilot_package/` (`0` gold-adjudicated batches completed).

## 4. Future Product Opportunities
- Optional consent-gated Bring-Your-Own-Key (BYOK) external LLM feedback clearly labeled as external AI output.
