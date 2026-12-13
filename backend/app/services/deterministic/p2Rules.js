/**
 * SCRIPTORA — P2 Deterministic Screenplay Formatting & Linting Rules (JavaScript Port)
 *
 * Commercial Provenance:
 * - Derived strictly from ds_27_screenplay_format_conventions (CC0-1.0),
 *   Fountain 1.1 public syntax specification, and Final Draft FDX XML Paragraph schema.
 * - Matches frozen Phase 4.4 P2 rules v1.0.0 without relying on restricted datasets.
 */

export const P2_RULES = Object.freeze({
  rule_set_version: '1.0.0-js',
  provenance: 'ds_27_screenplay_format_conventions (CC0-1.0) + Fountain 1.1 + FDX XML',
  spec_sources: [
    'ds_27_screenplay_format_conventions/element_types.json',
    'ds_27_screenplay_format_conventions/scene_heading_grammar.json',
    'ds_27_screenplay_format_conventions/character_cue_rules.json',
    'ds_27_screenplay_format_conventions/transition_keywords.json',
    'Fountain 1.1 public syntax specification',
    'Final Draft FDX XML Paragraph Type schema'
  ],
  core_element_taxonomy: [
    'Scene Heading',
    'Action',
    'Character',
    'Dialogue',
    'Parenthetical',
    'Transition',
    'Shot',
    'Centered',
    'Lyrics',
    'Section',
    'Synopsis',
    'Note',
    'UNSUPPORTED',
    'UNCLASSIFIED'
  ],
  scene_heading: {
    prefixes: [
      'INT.', 'EXT.', 'INT./EXT.', 'EXT./INT.', 'INT/EXT.', 'I/E.', 'EST.',
      'INT ', 'EXT ', 'I/E ', 'INT/EXT ', 'EST '
    ],
    time_of_day_keywords: [
      'DAY', 'NIGHT', 'MORNING', 'EVENING', 'DAWN', 'DUSK', 'AFTERNOON',
      'CONTINUOUS', 'LATER', 'MOMENTS LATER', 'SAME TIME', 'THE NEXT DAY',
      'FLASHBACK', 'PRESENT DAY', 'MAGIC HOUR'
    ],
    forced_prefix: '.'
  },
  character_cue: {
    allowed_extensions: [
      '(V.O.)', '(O.S.)', '(O.C.)', "(CONT'D)", '(FILTERED)', '(SUBTITLED)'
    ],
    forced_prefix: '@',
    dual_dialogue_suffix: '^',
    require_adjacent_dialogue_line: true
  },
  transitions: {
    standard_keywords: [
      'CUT TO:', 'DISSOLVE TO:', 'SMASH CUT TO:', 'MATCH CUT TO:',
      'FADE IN:', 'FADE OUT.', 'WIPE TO:', 'INTERCUT WITH:'
    ],
    suffix_pattern: "^[A-Z0-9 '.-]+TO:$",
    forced_prefix: '>'
  },
  fountain_constructs: {
    forced_action_prefix: '!',
    section_prefix: '#',
    synopsis_prefix: '=',
    lyrics_prefix: '~',
    page_break_regex: '^={3,}\\s*$',
    centered_regex: '^>.*<$',
    note_regex: '^\\[\\[.*\\]\\]$',
    title_page_keys: [
      'Title', 'Credit', 'Author', 'Authors', 'Source',
      'Draft date', 'Contact', 'Copyright', 'Notes'
    ]
  },
  fdx_mapping: {
    'Scene Heading': 'Scene Heading',
    'Action': 'Action',
    'Character': 'Character',
    'Dialogue': 'Dialogue',
    'Parenthetical': 'Parenthetical',
    'Transition': 'Transition',
    'Shot': 'Shot',
    'General': 'Action'
  },
  linter_rules: [
    {
      rule_id: 'LINT_SH_LOWER',
      name: 'Lowercase scene heading prefix',
      category: 'Scene Heading',
      format: 'fountain',
      severity: 'WARNING',
      deterministic: true,
      suggestion: 'Use uppercase INT./EXT. prefix for standard industry readability.'
    },
    {
      rule_id: 'LINT_SH_NO_TOD',
      name: 'Missing time-of-day separator',
      category: 'Scene Heading',
      format: 'fountain',
      severity: 'INFO',
      deterministic: true,
      suggestion: "Add a time-of-day suffix such as '- DAY' or '- NIGHT' after the location."
    },
    {
      rule_id: 'LINT_CHR_ORPHAN',
      name: 'Uppercase cue without following dialogue',
      category: 'Character',
      format: 'fountain',
      severity: 'WARNING',
      deterministic: true,
      suggestion: 'Follow a character cue immediately with dialogue or a parenthetical without a blank line.'
    },
    {
      rule_id: 'LINT_CHR_EXT',
      name: 'Non-standard character extension',
      category: 'Character',
      format: 'both',
      severity: 'INFO',
      deterministic: true,
      suggestion: "Standard ds_27 extensions are (V.O.), (O.S.), (O.C.), (CONT'D), (FILTERED), (SUBTITLED)."
    },
    {
      rule_id: 'LINT_FDX_XML',
      name: 'Malformed FDX XML syntax',
      category: 'FDX Structure',
      format: 'fdx',
      severity: 'ERROR',
      deterministic: true,
      suggestion: 'Validate XML tag nesting and closing tags before exporting or importing Final Draft .fdx.'
    },
    {
      rule_id: 'LINT_FDX_CUSTOM',
      name: 'Unsupported custom FDX paragraph type',
      category: 'FDX Structure',
      format: 'fdx',
      severity: 'INFO',
      deterministic: true,
      suggestion: 'Map custom FDX paragraph styles to standard screenplay element types.'
    },
    {
      rule_id: 'LINT_EMPTY_INPUT',
      name: 'Empty or whitespace-only input',
      category: 'Input',
      format: 'both',
      severity: 'WARNING',
      deterministic: true,
      suggestion: 'Author screenplay scenes or paste Fountain/FDX text to run parsing diagnostics.'
    },
    {
      rule_id: 'LINT_LONG_LINE',
      name: 'Line exceeds 120 characters',
      category: 'Formatting Consistency',
      format: 'both',
      severity: 'INFO',
      deterministic: true,
      suggestion: 'Break long action or dialogue blocks into concise lines for readable script pagination.'
    },
    {
      rule_id: 'LINT_UNSUPPORTED_FOUNTAIN',
      name: 'Omitted or unsupported structural construct (boneyard/page-break/title-block)',
      category: 'Unsupported Construct',
      format: 'fountain',
      severity: 'INFO',
      deterministic: true,
      suggestion: 'Boneyard comments (/*...*/), page breaks (===), and title-page metadata are excluded from scene flow.'
    }
  ]
});

/**
 * Bidirectional mapping between P2 canonical types and SCRIPTORA Editor block types.
 */
export const P2_TO_BLOCK_TYPE = Object.freeze({
  'Scene Heading': 'scene',
  'Action': 'action',
  'Character': 'character',
  'Dialogue': 'dialogue',
  'Parenthetical': 'parenthetical',
  'Transition': 'transition',
  'Shot': 'shot',
  'Centered': 'action',
  'Lyrics': 'dialogue',
  'Section': 'note',
  'Synopsis': 'note',
  'Note': 'note',
  'UNSUPPORTED': 'action',
  'UNCLASSIFIED': 'action'
});

export const BLOCK_TO_P2_TYPE = Object.freeze({
  scene: 'Scene Heading',
  action: 'Action',
  character: 'Character',
  dialogue: 'Dialogue',
  dual: 'Dialogue',
  parenthetical: 'Parenthetical',
  transition: 'Transition',
  shot: 'Shot',
  note: 'Note'
});
