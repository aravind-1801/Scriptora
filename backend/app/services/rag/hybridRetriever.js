/**
 * SCRIPTORA Phase 8 — Hybrid Retriever using Reciprocal Rank Fusion (RRF).
 * Preserves individual BM25 and dense scores for evaluation diagnostics.
 */
export function fuseRrf(bm25Hits, denseHits, { rrfK = 60, bm25Weight = 1.0, denseWeight = 1.0, topK = 6 } = {}) {
  const map = new Map();

  const ensure = chunk => {
    if (!map.has(chunk.chunk_id)) {
      map.set(chunk.chunk_id, {
        chunk,
        bm25_score: 0,
        dense_score: 0,
        bm25_rank: null,
        dense_rank: null,
        rrf_score: 0
      });
    }
    return map.get(chunk.chunk_id);
  };

  bm25Hits.forEach((h, i) => {
    const entry = ensure(h.chunk);
    entry.bm25_score = h.score;
    entry.bm25_rank = i + 1;
    entry.rrf_score += bm25Weight / (rrfK + i + 1);
  });

  denseHits.forEach((h, i) => {
    const entry = ensure(h.chunk);
    entry.dense_score = h.score;
    entry.dense_rank = i + 1;
    entry.rrf_score += denseWeight / (rrfK + i + 1);
  });

  const fused = Array.from(map.values()).map(e => ({
    ...e,
    rrf_score: Number(e.rrf_score.toFixed(6))
  }));
  fused.sort((a, b) => b.rrf_score - a.rrf_score);
  return fused.slice(0, topK);
}
