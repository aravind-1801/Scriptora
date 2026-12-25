/**
 * SCRIPTORA Phase 8 — Strict RAG Response & Citation Validator.
 * Strips/flags any hallucinated scene_id, block_id, or non-verbatim quotation
 * that does not exist in the canonical screenplay.
 */
export function validateRagResponse(rawResponse, canonical) {
  const scenesById = new Map((canonical?.chunks || []).map(c => [c.scene_id, c]));
  const blocksById = canonical?.blocksById || new Map();

  const answer = typeof rawResponse?.answer === 'string' && rawResponse.answer.trim()
    ? rawResponse.answer.trim()
    : 'Insufficient grounded evidence to answer this query.';

  const allowedTypes = new Set(['fact', 'interpretation', 'recommendation']);
  const answerType = allowedTypes.has(rawResponse?.answer_type) ? rawResponse.answer_type : 'fact';

  const validatedEvidence = [];
  const rejectedCitations = [];
  const rawEvidence = Array.isArray(rawResponse?.evidence) ? rawResponse.evidence : [];

  for (const ev of rawEvidence) {
    const sid = String(ev?.scene_id || '');
    const scene = scenesById.get(sid);
    if (!scene) {
      rejectedCitations.push({ reason: 'unknown_scene_id', scene_id: sid });
      continue;
    }
    const reqBlocks = Array.isArray(ev?.block_ids) ? ev.block_ids : [];
    const validBlocks = reqBlocks.filter(bid => {
      const blk = blocksById.get(bid);
      return blk && blk.scene_id === sid;
    });
    const quote = String(ev?.quote || '').trim();
    const quoteValid = quote === '' || scene.text.includes(quote);
    if (!quoteValid) {
      rejectedCitations.push({ reason: 'non_verbatim_quote', scene_id: sid, quote: quote.slice(0, 80) });
      continue;
    }
    validatedEvidence.push({
      scene_id: sid,
      scene_number: scene.scene_number,
      scene_heading: scene.scene_heading,
      block_ids: validBlocks,
      quote,
      reason: String(ev?.reason || ''),
      source_label: 'MEASURED_FACT',
    });
  }

  const isDiagnosticText = (t) => /unverified citation|filtered (?:\d+ )?(?:unverified|citation)|verification note|backend (?:verification|review)|no verifiable screenplay quotation|retrieved screenplay passage|fallback references|embedding|rag retrieval|citation validation/i.test(String(t || ''));
  const rawLimitations = Array.isArray(rawResponse?.limitations)
    ? rawResponse.limitations.map(x => (typeof x === 'object' && x !== null ? String(x.description || x.text || '') : String(x)))
    : [];
  const limitations = [];
  const technicalDiagnostics = Array.isArray(rawResponse?.technical_diagnostics)
    ? rawResponse.technical_diagnostics.map(x => String(x))
    : [];

  for (const item of rawLimitations) {
    const clean = item.trim();
    if (!clean) continue;
    if (isDiagnosticText(clean)) {
      technicalDiagnostics.push(clean);
    } else {
      limitations.push(clean);
    }
  }
  if (rejectedCitations.length > 0) {
    technicalDiagnostics.push(`Filtered ${rejectedCitations.length} unverified citation(s) that did not match the canonical screenplay.`);
  }

  return {
    answer,
    answer_type: answerType,
    evidence: validatedEvidence,
    rejected_citations: rejectedCitations,
    limitations,
    technical_diagnostics: technicalDiagnostics,
  };
}
