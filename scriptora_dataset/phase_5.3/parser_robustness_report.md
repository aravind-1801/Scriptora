# SCRIPTORA — Fountain & FDX Parser Robustness Report (Phase 5.3)

**Test Suites:** [test-p2-parity.mjs](file:///C:/Users/DELL/Desktop/SCRIPTORA/backend/tests/test-p2-parity.mjs) (`88` commercial benchmark records) & [test-phase5-3-parser-extraction.mjs](file:///C:/Users/DELL/Desktop/SCRIPTORA/backend/tests/test-phase5-3-parser-extraction.mjs) (`19 / 19` PASS)

---

## 1. Verification Results
- **P2 Commercial Benchmark Parity:** **`88 / 88` (`100%` Python-to-JavaScript parity)** on `ds_28` (`72` `CC0-1.0` edge cases) + `ds_30` (`9` FDX + `7` Fountain `MIT` fixtures), matching Python P2 `v1.0.0` at `0.950617` exact sequence match (`77/81`) and `0.964286` micro-F1.
- **Two Real Parser Defects Fixed During Round-Trip Audit:**
  1. **FDX `<DualDialogue>` Container Fix (`DEF-05`):** `parseFdx()` previously checked `parent.tag === 'Content'` when `Content` paragraphs existed, dropping `<Paragraph>` tags nested inside `<DualDialogue>`. Updated to `(parent.tag === 'Content' || parent.tag === 'DualDialogue')`; verified all `7 / 7` FDX elements including `<DualDialogue>` survive round-trip.
  2. **Fountain Preamble Round-Trip Fix (`DEF-04`):** Pre-scene `# Section` / `= Synopsis` / `[[Note]]` annotations previously created a synthetic `'INT. IMPORTED SCENE - DAY'` heading during `screenplayToFountainText()`. Preserving empty `slugline: ''` for leading preamble containers yields zero synthetic insertions (`10==10`, `7==7`, `6==6` exact element-text preservation).

---

## 2. Explicit Support Boundary Classification
- **Supported (`PARSE_*`):** Standard & forced scene headings (`.`, `INT.`, `EXT.`, `INT./EXT.`, `EST.`), character cues, forced `@` cues, dual dialogue `^` (flag + FDX `<DualDialogue>`), dialogue, parentheticals, forced `!` action, standard & forced `>` transitions, FDX `Scene Heading`/`Action`/`Character`/`Dialogue`/`Parenthetical`/`Transition`/`Shot`/`General`.
- **Partially Supported:** `Centered` (`>..<`), `Lyrics` (`~`), `Section` (`#`), and `Synopsis` (`=`) are classified accurately by `parseFountain()` and stored safely in SCRIPTORA block IR (`action`/`dialogue`/`note`), losing Fountain prefix markers upon block-to-Fountain export unless raw text is retained. `boneyard`, `===` page breaks, and title-page metadata are logged in `unsupported_constructs` cleanly without crashing.
- **Unsupported / Rejected Safely:** Custom FDX `<Paragraph Type="...">` elements map to `UNSUPPORTED` + `LINT_FDX_CUSTOM` (preserving text 100%); malformed XML, `<!DOCTYPE>`, `<!ENTITY>`, `> 128` nesting depth, `> 100,000` nodes, `> 5 MB` inputs, and invalid non-string types fail deterministically (`MALFORMED_XML`, `EMPTY`, `INVALID_INPUT`, `UNSUPPORTED_FORMAT`).
