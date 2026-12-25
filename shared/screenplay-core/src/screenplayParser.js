/**
 * SCRIPTORA — Deterministic Screenplay Parser & Linter (JavaScript ESM Port)
 *
 * Implements Phase 4.4 P2 deterministic rules (Fountain 1.1 & FDX XML) plus
 * bidirectional helpers for SCRIPTORA's native block/scene Editor model.
 * Zero ML/LLM dependencies. Zero third-party dependencies.
 */

import { P2_RULES, P2_TO_BLOCK_TYPE } from './p2Rules.js';

const BONEYARD_SPAN_RE = /\/\*[\s\S]*?\*\//g;
const PAREN_RE = /^\([^)]+\)$/;
const TRAILING_EXT_RE = /(?:\s*\([^)]*\))+\s*$/;
const SECTION_RE = /^#{1,6}\s*.+/;
const FORCED_SH_RE = /^\.(?!\.).+/;
const TITLE_LINE_RE = /^([A-Za-z][A-Za-z0-9 _-]{0,40}):(.*)$/;
const EXT_RE = /(\([^)]+\))/g;
const UPPER_CUE_CANDIDATE_RE = /^(?:\s*\([^)]*\)|[A-Z0-9 .'\-^])+$/;

function hasAlpha(str) {
  return /\p{L}/u.test(str);
}

function hasLower(str) {
  return /\p{Ll}/u.test(str);
}

function escapeRegExp(str) {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

const MAX_FDX_CHARS = 5 * 1024 * 1024;
const MAX_XML_DEPTH = 128;
const MAX_XML_ELEMENTS = 100000;

function isValidXmlCodePoint(cp) {
  if (!Number.isInteger(cp) || cp < 0 || cp > 0x10ffff) return false;
  if (cp >= 0xd800 && cp <= 0xdfff) return false;
  if (cp === 0x09 || cp === 0x0a || cp === 0x0d) return true;
  if (cp >= 0x20) return true;
  return false;
}

function decodeXmlEntities(str) {
  return String(str || '')
    .replace(/&#(\d+);/g, (_, dec) => {
      const cp = parseInt(dec, 10);
      if (!isValidXmlCodePoint(cp)) throw new Error(`invalid numeric XML character reference &#${dec};`);
      return String.fromCodePoint(cp);
    })
    .replace(/&#x([0-9a-fA-F]+);/g, (_, hex) => {
      const cp = parseInt(hex, 16);
      if (!isValidXmlCodePoint(cp)) throw new Error(`invalid hex XML character reference &#x${hex};`);
      return String.fromCodePoint(cp);
    })
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&');
}

function stripBoneyardPreserveLines(text) {
  const constructs = [];
  const outParts = [];
  let lastIdx = 0;
  BONEYARD_SPAN_RE.lastIndex = 0;

  let match;
  while ((match = BONEYARD_SPAN_RE.exec(text)) !== null) {
    const start = match.index;
    const end = start + match[0].length;
    outParts.push(text.slice(lastIdx, start));
    const spanText = match[0];
    const startLine = (text.slice(0, start).match(/\n/g) || []).length + 1;
    const newlineCount = (spanText.match(/\n/g) || []).length;
    const endLine = startLine + newlineCount;
    const lineNumbers = [];
    for (let l = startLine; l <= endLine; l++) lineNumbers.push(l);
    constructs.push({
      kind: 'boneyard',
      rule_id: 'PARSE_BON_01',
      line_numbers: lineNumbers,
      snippet: spanText.slice(0, 80)
    });
    outParts.push('\n'.repeat(newlineCount));
    lastIdx = end;
  }

  outParts.push(text.slice(lastIdx));
  return { cleanedText: outParts.join(''), constructs };
}

function detectTitlePageEnd(lines, rules) {
  if (!lines || lines.length === 0) return { startIdx: 0, constructs: [] };
  const allowedKeys = new Set(rules.fountain_constructs.title_page_keys.map(k => k.toLowerCase()));
  const firstMatch = TITLE_LINE_RE.exec(lines[0]);
  if (!firstMatch || !allowedKeys.has(firstMatch[1].trim().toLowerCase())) {
    return { startIdx: 0, constructs: [] };
  }

  let idx = 0;
  const blockLines = [];
  const titleFields = {};
  let lastKey = null;

  while (idx < lines.length) {
    const line = lines[idx];
    if (line.trim() === '') break;
    const keyMatch = TITLE_LINE_RE.exec(line);
    const isContinuation = line.startsWith(' ') || line.startsWith('\t');
    if (keyMatch && allowedKeys.has(keyMatch[1].trim().toLowerCase())) {
      lastKey = keyMatch[1].trim().toLowerCase();
      titleFields[lastKey] = keyMatch[2].trim();
      blockLines.push(idx + 1);
      idx++;
    } else if (isContinuation && blockLines.length > 0) {
      if (lastKey) {
        titleFields[lastKey] = `${titleFields[lastKey] || ''} ${line.trim()}`.trim();
      }
      blockLines.push(idx + 1);
      idx++;
    } else {
      if (idx === 0) return { startIdx: 0, constructs: [] };
      break;
    }
  }

  return {
    startIdx: idx,
    constructs: [
      {
        kind: 'title_page',
        rule_id: 'PARSE_BON_01',
        line_numbers: blockLines,
        snippet: `Title page block (${blockLines.length} line(s))`,
        fields: titleFields
      }
    ]
  };
}

function isSceneHeadingPrefix(stripped, prefixes) {
  const upper = stripped.toUpperCase();
  const sorted = [...prefixes].sort((a, b) => b.length - a.length);
  for (const prefix of sorted) {
    if (upper.startsWith(prefix.toUpperCase())) return true;
  }
  return false;
}

function isStandardCharacterCue(stripped) {
  let candidate = stripped;
  if (candidate.endsWith('^')) {
    candidate = candidate.slice(0, -1).trimEnd();
  }
  if (!candidate) return false;
  const namePart = candidate.replace(TRAILING_EXT_RE, '').trim();
  if (!namePart) return false;
  if (
    namePart.startsWith('(') ||
    namePart.startsWith('.') ||
    namePart.startsWith('#') ||
    namePart.startsWith('=') ||
    namePart.startsWith('>') ||
    namePart.startsWith('!') ||
    namePart.startsWith('~') ||
    namePart.startsWith('[[') ||
    namePart.endsWith(':')
  ) {
    return false;
  }
  return hasAlpha(namePart) && !hasLower(namePart);
}

/**
 * Deterministically parse Fountain 1.1 text using P2 rules.
 */
export function parseFountain(text, rules = P2_RULES) {
  const normalized = text.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  if (normalized.trim() === '') {
    return {
      parse_status: 'EMPTY',
      elements: [],
      element_sequence: [],
      dual_dialogue_detected: false,
      unsupported_constructs: [],
      warnings: ['Empty or whitespace-only input'],
      errors: [],
      metadata: { format: 'fountain', line_count: normalized ? normalized.split('\n').length : 0 }
    };
  }

  const { cleanedText, constructs: boneyardConstructs } = stripBoneyardPreserveLines(normalized);
  const lines = cleanedText.split('\n');
  const { startIdx, constructs: titleConstructs } = detectTitlePageEnd(lines, rules);
  const unsupported = [...boneyardConstructs, ...titleConstructs];

  const shPrefixes = rules.scene_heading.prefixes;
  const trKeywords = new Set(rules.transitions.standard_keywords.map(k => k.toUpperCase()));
  const trSuffixRe = new RegExp(rules.transitions.suffix_pattern);
  const pageBreakRe = new RegExp(rules.fountain_constructs.page_break_regex);
  const centeredRe = new RegExp(rules.fountain_constructs.centered_regex);
  const noteRe = new RegExp(rules.fountain_constructs.note_regex);

  const elements = [];
  const warnings = [];
  let dualDialogueDetected = false;
  let inDialogue = false;
  let prevWasBlank = true;

  for (let idx = startIdx; idx < lines.length; idx++) {
    const lineNo = idx + 1;
    const rawLine = lines[idx];
    const stripped = rawLine.trim();

    if (stripped === '') {
      inDialogue = false;
      prevWasBlank = true;
      continue;
    }

    if (pageBreakRe.test(stripped)) {
      unsupported.push({
        kind: 'page_break',
        rule_id: 'PARSE_BON_01',
        line_numbers: [lineNo],
        snippet: stripped
      });
      inDialogue = false;
      prevWasBlank = true;
      continue;
    }

    if (inDialogue) {
      if (noteRe.test(stripped)) {
        elements.push({
          type: 'Note',
          text: stripped,
          line_numbers: [lineNo],
          rule_id: 'PARSE_NOT_01',
          raw_type: 'Note'
        });
        prevWasBlank = false;
        continue;
      }
      if (PAREN_RE.test(stripped)) {
        elements.push({
          type: 'Parenthetical',
          text: stripped,
          line_numbers: [lineNo],
          rule_id: 'PARSE_PAR_01',
          raw_type: 'Parenthetical'
        });
        prevWasBlank = false;
        continue;
      }
      elements.push({
        type: 'Dialogue',
        text: stripped,
        line_numbers: [lineNo],
        rule_id: 'PARSE_DLG_01',
        raw_type: 'Dialogue'
      });
      prevWasBlank = false;
      continue;
    }

    const nextNonempty =
      idx + 1 < lines.length &&
      lines[idx + 1].trim() !== '' &&
      !pageBreakRe.test(lines[idx + 1].trim());
    const nextIsBlankOrEof =
      idx + 1 >= lines.length || lines[idx + 1].trim() === '';

    let elemType;
    let ruleId;

    if (SECTION_RE.test(stripped)) {
      elemType = 'Section';
      ruleId = 'PARSE_SEC_01';
    } else if (stripped.startsWith('=') && !pageBreakRe.test(stripped)) {
      elemType = 'Synopsis';
      ruleId = 'PARSE_SYN_01';
    } else if (noteRe.test(stripped)) {
      elemType = 'Note';
      ruleId = 'PARSE_NOT_01';
    } else if (stripped.startsWith('~')) {
      elemType = 'Lyrics';
      ruleId = 'PARSE_LYR_01';
    } else if (centeredRe.test(stripped)) {
      elemType = 'Centered';
      ruleId = 'PARSE_CEN_01';
    } else if (FORCED_SH_RE.test(stripped)) {
      elemType = 'Scene Heading';
      ruleId = 'PARSE_SH_02';
    } else if (isSceneHeadingPrefix(stripped, shPrefixes)) {
      elemType = 'Scene Heading';
      ruleId = 'PARSE_SH_01';
    } else if (stripped.startsWith('!')) {
      elemType = 'Action';
      ruleId = 'PARSE_ACT_01';
    } else if (stripped.startsWith('>') && !stripped.endsWith('<')) {
      elemType = 'Transition';
      ruleId = 'PARSE_TRN_01';
    } else if (
      prevWasBlank &&
      nextIsBlankOrEof &&
      (trKeywords.has(stripped.toUpperCase()) ||
        (trSuffixRe.test(stripped) && hasAlpha(stripped) && stripped === stripped.toUpperCase()))
    ) {
      elemType = 'Transition';
      ruleId = 'PARSE_TRN_02';
    } else if (stripped.startsWith('@') && nextNonempty) {
      elemType = 'Character';
      ruleId = 'PARSE_CHR_01';
      inDialogue = true;
      if (stripped.endsWith('^')) dualDialogueDetected = true;
    } else if (prevWasBlank && nextNonempty && isStandardCharacterCue(stripped)) {
      elemType = 'Character';
      ruleId = 'PARSE_CHR_02';
      inDialogue = true;
      if (stripped.endsWith('^')) dualDialogueDetected = true;
    } else {
      elemType = 'Action';
      ruleId = 'PARSE_ACT_02';
    }

    elements.push({
      type: elemType,
      text: stripped,
      line_numbers: [lineNo],
      rule_id: ruleId,
      raw_type: elemType
    });
    prevWasBlank = false;
  }

  if (unsupported.length > 0) {
    warnings.push(`Omitted ${unsupported.length} non-element structural construct(s)`);
  }

  return {
    parse_status: 'OK',
    elements,
    element_sequence: elements.map(e => e.type),
    dual_dialogue_detected: dualDialogueDetected,
    unsupported_constructs: unsupported,
    warnings,
    errors: [],
    metadata: {
      format: 'fountain',
      line_count: lines.length,
      non_empty_element_count: elements.length
    }
  };
}

/**
 * Lightweight strict XML parser for Final Draft .fdx without external deps.
 * Validates well-formedness (matching Python xml.etree.ElementTree.fromstring semantics)
 * so malformed XML produces MALFORMED_XML instead of silent corruption.
 */
function parseXmlStrict(xmlText) {
  const s = String(xmlText || '').replace(/^\uFEFF/, '');
  if (s.length > MAX_FDX_CHARS) {
    throw new Error(`XML security limit exceeded: input length (${s.length}) > ${MAX_FDX_CHARS} chars`);
  }
  if (s.includes('\u0000')) {
    throw new Error('XML security error: null byte disallowed in XML input');
  }
  let i = 0;
  const n = s.length;
  const stack = [];
  let rootNode = null;
  let sawRoot = false;
  let elementCount = 0;

  const skipWs = () => {
    while (i < n && (s[i] === ' ' || s[i] === '\t' || s[i] === '\r' || s[i] === '\n')) i++;
  };

  const readName = () => {
    const start = i;
    if (i >= n || !/[A-Za-z_:]/.test(s[i])) return '';
    i++;
    while (i < n && /[A-Za-z0-9_.:-]/.test(s[i])) i++;
    return s.slice(start, i);
  };

  while (i < n) {
    const lt = s.indexOf('<', i);
    if (lt === -1) {
      const trailing = s.slice(i);
      if (trailing.trim() !== '') {
        if (stack.length === 0) throw new Error('syntax error: stray text outside root element');
        stack[stack.length - 1].children.push({ kind: 'text', text: decodeXmlEntities(trailing) });
      }
      break;
    }

    if (lt > i) {
      const textChunk = s.slice(i, lt);
      if (stack.length > 0) {
        stack[stack.length - 1].children.push({ kind: 'text', text: decodeXmlEntities(textChunk) });
      } else if (textChunk.trim() !== '') {
        throw new Error('syntax error: text outside root element');
      }
    }

    i = lt;
    if (s.startsWith('<!--', i)) {
      const endComment = s.indexOf('-->', i + 4);
      if (endComment === -1) throw new Error('unclosed XML comment');
      i = endComment + 3;
      continue;
    }
    if (s.startsWith('<?', i)) {
      const endPi = s.indexOf('?>', i + 2);
      if (endPi === -1) throw new Error('unclosed XML processing instruction');
      i = endPi + 2;
      continue;
    }
    if (s.startsWith('<![CDATA[', i)) {
      if (stack.length === 0) throw new Error('CDATA outside root element');
      const endCdata = s.indexOf(']]>', i + 9);
      if (endCdata === -1) throw new Error('unclosed CDATA section');
      stack[stack.length - 1].children.push({ kind: 'text', text: s.slice(i + 9, endCdata) });
      i = endCdata + 3;
      continue;
    }
    if (s.startsWith('<!', i)) {
      const headUpper = s.slice(i, i + 16).toUpperCase();
      if (
        headUpper.startsWith('<!DOCTYPE') ||
        headUpper.startsWith('<!ENTITY') ||
        headUpper.startsWith('<!ELEMENT') ||
        headUpper.startsWith('<!ATTLIST') ||
        headUpper.startsWith('<!NOTATION')
      ) {
        throw new Error('XML security error: DOCTYPE, DTD, and ENTITY declarations are disabled');
      }
      const endDecl = s.indexOf('>', i + 2);
      if (endDecl === -1) throw new Error('unclosed XML declaration');
      i = endDecl + 1;
      continue;
    }
    if (s.startsWith('</', i)) {
      i += 2;
      const closeName = readName();
      if (!closeName) throw new Error('invalid closing tag name');
      skipWs();
      if (s[i] !== '>') throw new Error(`expected '>' closing </${closeName}>`);
      i++;
      if (stack.length === 0) throw new Error(`unexpected closing tag </${closeName}>`);
      const top = stack.pop();
      if (top.tag !== closeName) {
        throw new Error(`mismatched tag: expected </${top.tag}>, got </${closeName}>`);
      }
      continue;
    }

    // Opening tag
    i++; // skip '<'
    const tagName = readName();
    if (!tagName) throw new Error('syntax error: invalid tag start');

    const attrs = {};
    let selfClosing = false;
    while (i < n) {
      skipWs();
      if (s.startsWith('/>', i)) {
        selfClosing = true;
        i += 2;
        break;
      }
      if (s[i] === '>') {
        i++;
        break;
      }
      const attrName = readName();
      if (!attrName) throw new Error(`malformed attribute in <${tagName}>`);
      skipWs();
      if (s[i] !== '=') throw new Error(`expected '=' after attribute ${attrName}`);
      i++;
      skipWs();
      const quote = s[i];
      if (quote !== '"' && quote !== "'") throw new Error(`expected quoted value for ${attrName}`);
      i++;
      const valEnd = s.indexOf(quote, i);
      if (valEnd === -1) throw new Error(`unclosed attribute value for ${attrName}`);
      const rawVal = s.slice(i, valEnd);
      if (rawVal.includes('<')) throw new Error(`unescaped '<' inside attribute ${attrName}`);
      attrs[attrName] = decodeXmlEntities(rawVal);
      i = valEnd + 1;
    }

    if (i > n || (!selfClosing && s[i - 1] !== '>' && !s.startsWith('/>', i - 2))) {
      throw new Error(`unclosed start tag <${tagName}>`);
    }

    elementCount++;
    if (elementCount > MAX_XML_ELEMENTS) {
      throw new Error(`XML security limit exceeded: element count > ${MAX_XML_ELEMENTS}`);
    }
    const node = { kind: 'element', tag: tagName, attrs, children: [] };
    if (stack.length === 0) {
      if (sawRoot) throw new Error('multiple root elements in XML document');
      sawRoot = true;
      rootNode = node;
    } else {
      stack[stack.length - 1].children.push(node);
    }

    if (!selfClosing) {
      if (stack.length + 1 > MAX_XML_DEPTH) {
        throw new Error(`XML security limit exceeded: nesting depth > ${MAX_XML_DEPTH}`);
      }
      stack.push(node);
    }
  }

  if (stack.length > 0) {
    throw new Error(`no element found / unclosed tags remaining: ${stack.map(x => x.tag).join(', ')}`);
  }
  if (!rootNode) {
    throw new Error('no root XML element found');
  }
  return rootNode;
}

function collectDescendants(root, matchFn, out = []) {
  if (!root || root.kind !== 'element') return out;
  const work = [root];
  while (work.length > 0) {
    const node = work.shift();
    for (const child of node.children) {
      if (child.kind === 'element') {
        if (matchFn(child, node)) out.push(child);
        work.push(child);
      }
    }
  }
  return out;
}

function collectIterText(root) {
  if (!root) return '';
  if (root.kind === 'text') return root.text || '';
  const parts = [];
  const stack = [root];
  while (stack.length > 0) {
    const cur = stack.pop();
    if (cur.kind === 'text') {
      if (cur.text) parts.push(cur.text);
    } else if (Array.isArray(cur.children)) {
      for (let idx = cur.children.length - 1; idx >= 0; idx--) {
        stack.push(cur.children[idx]);
      }
    }
  }
  return parts.join('');
}

function extractFdxParagraphText(paraNode) {
  const directTextNodes = (paraNode.children || []).filter(c => c.kind === 'element' && c.tag === 'Text');
  if (directTextNodes.length > 0) {
    return directTextNodes.map(collectIterText).join('');
  }
  return collectIterText(paraNode);
}

/**
 * Deterministically parse Final Draft .fdx XML using P2 rules.
 */
export function parseFdx(text, rules = P2_RULES) {
  if (String(text || '').trim() === '') {
    return {
      parse_status: 'EMPTY',
      elements: [],
      element_sequence: [],
      dual_dialogue_detected: false,
      unsupported_constructs: [],
      warnings: ['Empty or whitespace-only input'],
      errors: [],
      metadata: { format: 'fdx' }
    };
  }

  let root;
  try {
    root = parseXmlStrict(text);
  } catch (exc) {
    return {
      parse_status: 'MALFORMED_XML',
      elements: [],
      element_sequence: [],
      dual_dialogue_detected: false,
      unsupported_constructs: [],
      warnings: [],
      errors: [`XML ParseError: ${exc.message}`],
      metadata: { format: 'fdx', root_tag: null }
    };
  }

  const fdxMapping = rules.fdx_mapping;
  let paragraphs = collectDescendants(
    root,
    (child, parent) => child.tag === 'Paragraph' && (parent.tag === 'Content' || parent.tag === 'DualDialogue')
  );
  if (paragraphs.length === 0) {
    paragraphs = collectDescendants(root, (child) => child.tag === 'Paragraph');
  }

  const dualDialogues = collectDescendants(root, (child) => child.tag === 'DualDialogue');
  const dualDialogueDetected = dualDialogues.length > 0;

  const elements = [];
  const unsupported = [];
  const warnings = [];

  paragraphs.forEach((para, idx) => {
    const paraNum = idx + 1;
    const rawType = para.attrs.Type || '';
    const paraText = extractFdxParagraphText(para).trim();
    if (!paraText) return;

    if (Object.prototype.hasOwnProperty.call(fdxMapping, rawType)) {
      const mappedType = fdxMapping[rawType];
      elements.push({
        type: mappedType,
        text: paraText,
        line_numbers: [paraNum],
        rule_id: 'PARSE_FDX_01',
        raw_type: rawType
      });
    } else {
      elements.push({
        type: 'UNSUPPORTED',
        text: paraText,
        line_numbers: [paraNum],
        rule_id: 'PARSE_FDX_01',
        raw_type: rawType || '<MISSING_TYPE>'
      });
      unsupported.push({
        kind: 'fdx_custom_paragraph_type',
        rule_id: 'PARSE_FDX_01',
        line_numbers: [paraNum],
        raw_type: rawType || '<MISSING_TYPE>',
        snippet: paraText.slice(0, 80)
      });
    }
  });

  if (unsupported.length > 0) {
    warnings.push(`Encountered ${unsupported.length} unsupported FDX Paragraph Type(s)`);
  }

  return {
    parse_status: 'OK',
    elements,
    element_sequence: elements.map(e => e.type),
    dual_dialogue_detected: dualDialogueDetected,
    unsupported_constructs: unsupported,
    warnings,
    errors: [],
    metadata: {
      format: 'fdx',
      root_tag: root.tag,
      paragraph_count: paragraphs.length
    }
  };
}

/**
 * Main P2 parser entrypoint (Fountain or FDX).
 */
export function parseScreenplay(text, fmt = 'fountain', rules = P2_RULES) {
  if (typeof text !== 'string') {
    return {
      parse_status: 'INVALID_INPUT',
      elements: [],
      element_sequence: [],
      dual_dialogue_detected: false,
      unsupported_constructs: [],
      warnings: [],
      errors: [`Expected string input, got ${typeof text}`],
      metadata: { format: fmt }
    };
  }

  const normFmt = String(fmt || '').trim().toLowerCase();
  if (normFmt === 'fdx') return parseFdx(text, rules);
  if (normFmt === 'fountain') return parseFountain(text, rules);

  return {
    parse_status: 'UNSUPPORTED_FORMAT',
    elements: [],
    element_sequence: [],
    dual_dialogue_detected: false,
    unsupported_constructs: [],
    warnings: [],
    errors: [`Unsupported screenplay format: ${fmt}`],
    metadata: { format: fmt }
  };
}

/**
 * Run all deterministic P2 LINT_* formatting & structural diagnostics.
 */
export function lintScreenplay(text, parseResult, fmt = 'fountain', rules = P2_RULES) {
  const ruleLookup = Object.fromEntries((rules.linter_rules || []).map(r => [r.rule_id, r]));
  const findings = [];
  const normFmt = String(fmt || '').trim().toLowerCase();

  // Build line -> element metadata map so every lint finding (including LINT_LONG_LINE) carries exact element_type & scene_number
  const lineToElem = new Map();
  let runningSceneNum = 0;
  for (const elem of (parseResult?.elements || [])) {
    if (elem.type === 'Scene Heading') runningSceneNum += 1;
    const scNum = runningSceneNum > 0 ? runningSceneNum : null;
    const lines = Array.isArray(elem.line_numbers) ? elem.line_numbers : [];
    for (const ln of lines) {
      if (ln != null && !lineToElem.has(ln)) {
        lineToElem.set(ln, { element_type: elem.type || null, source_text: String(elem.text || '').slice(0, 160), scene_number: scNum });
      }
    }
  }

  const emit = (ruleId, message, lineNumber = null, extra = {}) => {
    const meta = ruleLookup[ruleId] || {};
    const inferred = lineNumber != null ? (lineToElem.get(lineNumber) || {}) : {};
    findings.push({
      rule_id: ruleId,
      severity: meta.severity || 'INFO',
      category: meta.category || 'Formatting',
      message,
      suggestion: meta.suggestion || '',
      line_number: lineNumber,
      element_type: extra.element_type ?? inferred.element_type ?? null,
      source_text: extra.source_text ?? inferred.source_text ?? null,
      scene_number: extra.scene_number ?? inferred.scene_number ?? null
    });
  };

  if (typeof text !== 'string' || text.trim() === '') {
    emit('LINT_EMPTY_INPUT', 'Input text is empty or whitespace-only.', 1);
    return findings;
  }

  const normalized = text.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  const physicalLines = normalized.split('\n');

  // 1. Line length > 120 chars (tag with real parsed element_type so Action vs Dialogue never misclassifies)
  if (normFmt === 'fountain') {
    physicalLines.forEach((rawLine, i) => {
      if (rawLine.trim() && rawLine.length > 120) {
        const lineNo = i + 1;
        const elemMeta = lineToElem.get(lineNo) || {};
        emit('LINT_LONG_LINE', `Line ${lineNo} length (${rawLine.length}) exceeds 120 characters.`, lineNo, {
          element_type: elemMeta.element_type || null,
          source_text: rawLine.trim().slice(0, 160),
          scene_number: elemMeta.scene_number || null
        });
      }
    });
  } else {
    for (const elem of (parseResult?.elements || [])) {
      const elemText = elem.text || '';
      if (elemText && elemText.length > 120) {
        const lineNo = Array.isArray(elem.line_numbers) ? elem.line_numbers[0] : null;
        emit('LINT_LONG_LINE', `Element length (${elemText.length}) exceeds 120 characters.`, lineNo, {
          element_type: elem.type || null,
          source_text: elemText.trim().slice(0, 160)
        });
      }
    }
  }

  // 2. FDX structural rules
  if (normFmt === 'fdx') {
    if (parseResult?.parse_status === 'MALFORMED_XML') {
      const errMsg = (parseResult.errors || []).join('; ') || 'Malformed FDX XML.';
      emit('LINT_FDX_XML', errMsg, 1);
    }
    for (const item of (parseResult?.unsupported_constructs || [])) {
      if (item.kind === 'fdx_custom_paragraph_type') {
        const lineNo = Array.isArray(item.line_numbers) ? item.line_numbers[0] : null;
        emit('LINT_FDX_CUSTOM', `Unsupported custom FDX Paragraph Type: '${item.raw_type}'.`, lineNo);
      }
    }
  }

  // 3. Fountain unsupported constructs
  if (normFmt === 'fountain') {
    for (const item of (parseResult?.unsupported_constructs || [])) {
      const lineNo = Array.isArray(item.line_numbers) ? item.line_numbers[0] : null;
      emit('LINT_UNSUPPORTED_FOUNTAIN', `Omitted structural construct (${item.kind}).`, lineNo);
    }
  }

  // 4. Element-level Fountain & shared rules
  const shPrefixes = [...rules.scene_heading.prefixes].sort((a, b) => b.length - a.length);
  const todKeywords = rules.scene_heading.time_of_day_keywords.map(kw => kw.toUpperCase());
  const todPatterns = todKeywords.map(kw => new RegExp(`(?:-\\s*|,\\s*|\\b)${escapeRegExp(kw)}\\b`));
  const allowedExts = new Set(rules.character_cue.allowed_extensions.map(e => e.toUpperCase()));

  let lintSceneNum = 0;
  for (const elem of (parseResult?.elements || [])) {
    const elemType = elem.type;
    const elemText = elem.text || '';
    const lineNo = Array.isArray(elem.line_numbers) ? elem.line_numbers[0] : null;
    if (elemType === 'Scene Heading') lintSceneNum += 1;
    const curSceneNum = lintSceneNum > 0 ? lintSceneNum : null;
    const metaExtra = { element_type: elemType || null, source_text: elemText.trim().slice(0, 160), scene_number: curSceneNum };

    if (elemType === 'Scene Heading' && normFmt === 'fountain') {
      for (const prefix of shPrefixes) {
        if (elemText.toUpperCase().startsWith(prefix.toUpperCase())) {
          const actualPrefix = elemText.slice(0, prefix.length);
          if (hasLower(actualPrefix)) {
            emit('LINT_SH_LOWER', `Lowercase scene heading prefix '${actualPrefix}'.`, lineNo, metaExtra);
          }
          break;
        }
      }

      const upperText = elemText.toUpperCase();
      const hasTod = todPatterns.some(re => re.test(upperText));
      if (!hasTod && !elemText.includes('-')) {
        emit('LINT_SH_NO_TOD', "Scene heading lacks a standard time-of-day separator ('- DAY', '- NIGHT', etc.).", lineNo, metaExtra);
      }
    }

    if (elemType === 'Character') {
      EXT_RE.lastIndex = 0;
      let extMatch;
      while ((extMatch = EXT_RE.exec(elemText)) !== null) {
        if (!allowedExts.has(extMatch[1].toUpperCase())) {
          emit('LINT_CHR_EXT', `Non-standard character extension '${extMatch[1]}'.`, lineNo, metaExtra);
        }
      }
    }

    if (normFmt === 'fountain' && elemType === 'Action' && elem.rule_id === 'PARSE_ACT_02') {
      const stripped = elemText.trim();
      if (
        stripped.length >= 2 &&
        stripped.length <= 45 &&
        hasAlpha(stripped) &&
        !hasLower(stripped) &&
        !stripped.endsWith('.') &&
        !stripped.endsWith('!') &&
        !stripped.endsWith('?') &&
        !stripped.endsWith(':') &&
        UPPER_CUE_CANDIDATE_RE.test(stripped)
      ) {
        emit(
          'LINT_CHR_ORPHAN',
          `Uppercase cue-shaped line '${stripped}' lacks an adjacent dialogue line; parsed as Action.`,
          lineNo,
          { ...metaExtra, element_type: 'Character' }
        );
      }
    }
  }

  return findings;
}

/**
 * Convert SCRIPTORA's native { scenes: [{ blocks }] } screenplay object
 * into canonical Fountain 1.1 text so the P2 parser & linter can validate
 * any saved or live-edited screenplay deterministically.
 */
export function screenplayToFountainText(screenplay) {
  if (!screenplay || !Array.isArray(screenplay.scenes)) return '';
  const lines = [];

  for (const scene of screenplay.scenes) {
    const blocks = Array.isArray(scene.blocks) ? scene.blocks : [];
    const hasSceneBlock = blocks.some(b => b.type === 'scene' && String(b.content || '').trim());
    if (!hasSceneBlock && scene.slugline && String(scene.slugline).trim()) {
      if (lines.length > 0) lines.push('');
      lines.push(String(scene.slugline).trim());
      lines.push('');
    }

    for (let idx = 0; idx < blocks.length; idx++) {
      const b = blocks[idx];
      const text = String(b?.content || '').replace(/\r\n/g, '\n').trim();
      if (!text) continue;
      const bType = b.type || 'action';

      if (bType === 'scene') {
        if (lines.length > 0 && lines[lines.length - 1] !== '') lines.push('');
        lines.push(text);
        lines.push('');
      } else if (bType === 'character') {
        if (lines.length > 0 && lines[lines.length - 1] !== '') lines.push('');
        lines.push(text);
      } else if (bType === 'parenthetical') {
        const parenText = text.startsWith('(') ? text : `(${text})`;
        lines.push(parenText);
      } else if (bType === 'dialogue' || bType === 'dual') {
        lines.push(text);
      } else if (bType === 'transition') {
        if (lines.length > 0 && lines[lines.length - 1] !== '') lines.push('');
        lines.push(text);
        lines.push('');
      } else if (bType === 'note') {
        if (lines.length > 0 && lines[lines.length - 1] !== '') lines.push('');
        lines.push(text.startsWith('[[') ? text : `[[${text}]]`);
        lines.push('');
      } else {
        if (lines.length > 0 && lines[lines.length - 1] !== '') lines.push('');
        lines.push(text);
        lines.push('');
      }
    }
  }

  return lines.join('\n').trim();
}

/**
 * Parse raw Fountain or FDX text directly into SCRIPTORA's Editor { title, scenes, wordCount, pageCount } model.
 */
export function parsedToScriptoraScreenplay(rawText, { fallbackTitle = 'Imported Screenplay', format = 'auto' } = {}) {
  const clean = String(rawText || '');
  const detectedFmt = format === 'auto'
    ? (clean.trimStart().startsWith('<') && /<FinalDraft\b|<Paragraph\b/i.test(clean) ? 'fdx' : 'fountain')
    : format;

  const parseResult = parseScreenplay(clean, detectedFmt);
  const lintFindings = lintScreenplay(clean, parseResult, detectedFmt);

  const scenes = [];
  let currentScene = null;
  let blockSeq = 1;
  let preambleBlocks = [];

  const ensureScene = (slug = 'INT. IMPORTED SCENE - DAY', synthetic = true) => {
    const num = scenes.length + 1;
    const headingBlock = synthetic
      ? []
      : [{ id: `imp-p2-${num}-${blockSeq++}`, type: 'scene', content: slug }];
    const leading = preambleBlocks.length > 0 ? preambleBlocks : [];
    preambleBlocks = [];
    currentScene = {
      id: `scene-${num}`,
      number: num,
      slugline: slug,
      blocks: [...leading, ...headingBlock]
    };
    scenes.push(currentScene);
  };

  for (const elem of parseResult.elements) {
    if (elem.type === 'Scene Heading') {
      ensureScene(elem.text, false);
      continue;
    }
    const blockType = P2_TO_BLOCK_TYPE[elem.type] || 'action';
    if (!currentScene) {
      preambleBlocks.push({
        id: `imp-p2-pre-${blockSeq++}`,
        type: blockType,
        content: elem.text
      });
      continue;
    }
    currentScene.blocks.push({
      id: `imp-p2-${currentScene.number}-${blockSeq++}`,
      type: blockType,
      content: elem.text
    });
  }

  if (scenes.length === 0) {
    ensureScene('', true);
    if (scenes[0].blocks.length === 0) {
      scenes[0].blocks.push({ id: 'imp-p2-empty-1', type: 'scene', content: '' });
    }
  }

  const titleConstruct = (parseResult.unsupported_constructs || []).find(u => u.kind === 'title_page');
  const resolvedTitle = titleConstruct?.fields?.title || fallbackTitle;
  const wordCount = parseResult.elements.reduce((acc, el) => {
    const w = String(el.text || '').trim();
    return acc + (w ? w.split(/\s+/).length : 0);
  }, 0);

  return {
    screenplay: {
      title: resolvedTitle,
      draft: 'Imported 1.0',
      pageCount: Math.max(1, Math.ceil(wordCount / 220)),
      wordCount,
      scenes,
      importMetadata: {
        sourceFormat: detectedFmt,
        parseStatus: parseResult.parse_status,
        elementCount: parseResult.elements.length,
        dualDialogueDetected: parseResult.dual_dialogue_detected,
        lintCount: lintFindings.length
      }
    },
    parseResult,
    lintFindings
  };
}
