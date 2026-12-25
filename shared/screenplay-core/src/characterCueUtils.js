/**
 * Shared authoritative character cue normalization & validation.
 * Used identically by screenplayAnalytics.js and advancedIntelligence.js so
 * production labels, timestamps, overlays, scene headings, and transitions
 * can never pollute Dialogue Word Share or character voice patterns.
 */

const CHAR_EXT_STRIP_RE = /\s*\((?:V\.O\.|O\.S\.|O\.C\.|CONT'D|CONT’D|CONTD|PRE-LAP|FILTERED|SUBTITLED?|ON\s+PHONE|ON\s+CALL|PHONE|OFF\s+SCREEN|VOICE\s+OVER)\)\s*/gi;

const NON_CHARACTER_PREFIX_RE = /^(?:(?:INT\.\/EXT\.|INT\/EXT|EXT\/INT|I\/E|INT\.?|EXT\.?|EST\.?)(?:\s|$)|(?:SUPER(?:\s+IMPOSE)?|SUPERIMPOSE|TITLE(?:\s+CARD)?|TEXT\s+ON\s+SCREEN|ON\s+SCREEN|ON\s+PHONE|ON\s+THE\s+PHONE|CHYRON|CAPTION|INSERT|MONTAGE|SERIES\s+OF\s+SHOTS|INTERCUT|SUBTITLE|FLASHBACK|END\s+FLASHBACK|CLOSE\s+ON|ANGLE\s+ON|WIDE\s+ON|BACK\s+TO\s+SCENE|MATCH\s+CUT|SMASH\s+CUT|JUMP\s+CUT|TIME\s+CUT|CUT\s+TO|DISSOLVE\s+TO|FADE\s+(?:IN|OUT|TO)|IRIS\s+(?:IN|OUT)|POV|CAMERA|SFX|MUSIC)\b)/i;

const NON_CHARACTER_EXACT_RE = /^(?:CONTINUED|CONT'D|CONTD|MORE|END|THE\s+END|FIN|LATER|MOMENTS\s+LATER|NEXT\s+DAY|NEXT\s+MORNING|CONTINUOUS|SAME\s+TIME|VOICE\s+OVER|BLACK\s+SCREEN|WHITE\s+SCREEN|SILENCE|PAUSE|BEAT|TITLE|CARD|SUPER|INSERT|PHONE|TEXT|MESSAGE|NOTIFICATION)$/i;

const TIMESTAMP_OR_DURATION_RE = /\b\d{1,2}\s*[:.\s]\s*\d{2}\s*(?:AM|PM)\b|\b\d+\s*(?:SEC|SECS|SECOND|SECONDS|MIN|MINS|MINUTE|MINUTES|HR|HRS|HOUR|HOURS|DAY|DAYS|WEEK|WEEKS|MONTH|MONTHS|YEAR|YEARS)\s+(?:LATER|EARLIER|AGO)\b/i;

export function cleanCharacterCue(raw) {
  if (!raw || typeof raw !== 'string') return '';
  return raw
    .replace(/\^$/, '')
    .replace(CHAR_EXT_STRIP_RE, ' ')
    .replace(/&(?:amp;)*nbsp;?/gi, ' ')
    .replace(/[\u200B\u00A0]/g, ' ')
    .replace(/[^\p{L}\p{M}\p{N}\s'.-]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .toUpperCase();
}

export function isValidCharacterCue(raw) {
  if (!raw || typeof raw !== 'string') return false;
  const trimmed = raw.trim();
  if (!trimmed) return false;
  // Reject raw sluglines/transitions/overlays before stripping parentheses
  if (NON_CHARACTER_PREFIX_RE.test(trimmed)) return false;
  if (/\b(?:CUT|FADE|DISSOLVE)\s+TO\s*:?\s*$/i.test(trimmed)) return false;
  if (TIMESTAMP_OR_DURATION_RE.test(trimmed)) return false;

  const cleaned = cleanCharacterCue(trimmed);
  if (!cleaned || cleaned.length < 2) return false;
  if (NON_CHARACTER_EXACT_RE.test(cleaned)) return false;
  if (NON_CHARACTER_PREFIX_RE.test(cleaned)) return false;
  if (TIMESTAMP_OR_DURATION_RE.test(cleaned)) return false;
  // Reject pure numbers/punctuation
  if (!/\p{L}/u.test(cleaned)) return false;
  // Reject excessively long non-cue lines (> 45 chars or > 6 words)
  if (cleaned.length > 45 || cleaned.split(/\s+/).length > 6) return false;
  return true;
}

export function normalizeCanonicalSpeakerId(cleanedName) {
  return String(cleanedName || '')
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, '_')
    .replace(/^_+|_+$/g, '');
}
