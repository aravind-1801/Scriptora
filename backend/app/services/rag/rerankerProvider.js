/**
 * SCRIPTORA Phase 8 — Optional Reranker Interface (Graceful Fallback).
 * Heavyweight Cross-Encoders must NOT run inside the primary Node HTTP process.
 */
export async function rerankCandidates(query, candidates) {
  return {
    reranker_used: false,
    reason: 'no_external_reranker_configured_graceful_hybrid_fallback',
    results: candidates
  };
}
