/**
 * SCRIPTORA Phase 8 — BM25 Lexical Keyword Retriever.
 * Retrieves exact dialogue, character names, scene headings, props & locations.
 */
import { normalizeForSearch } from './screenplayChunker.js';

function tokenize(text) {
  const norm = normalizeForSearch(text);
  return norm ? norm.split(' ').filter(t => t.length > 0) : [];
}

export class Bm25KeywordRetriever {
  constructor({ k1 = 1.5, b = 0.75 } = {}) {
    this.k1 = k1;
    this.b = b;
    this.docs = [];
    this.avgDocLen = 0;
    this.df = new Map();
  }

  index(chunks) {
    this.docs = [];
    this.df = new Map();
    let totalLen = 0;

    for (const ch of chunks) {
      const tokens = tokenize(`${ch.scene_heading || ''} ${ch.text || ''}`);
      const tf = new Map();
      for (const tok of tokens) {
        tf.set(tok, (tf.get(tok) || 0) + 1);
      }
      for (const tok of tf.keys()) {
        this.df.set(tok, (this.df.get(tok) || 0) + 1);
      }
      totalLen += tokens.length;
      this.docs.push({ chunk: ch, len: tokens.length, tf });
    }
    this.avgDocLen = this.docs.length > 0 ? totalLen / this.docs.length : 1;
    return this;
  }

  search(query, { topK = 8, sceneIdFilter = null, characterFilter = null } = {}) {
    const qTokens = tokenize(query);
    const N = this.docs.length;
    if (N === 0 || qTokens.length === 0) return [];

    const scored = [];
    for (const doc of this.docs) {
      if (sceneIdFilter && doc.chunk.scene_id !== sceneIdFilter) continue;
      if (characterFilter && !(doc.chunk.character_ids || []).includes(characterFilter.toUpperCase())) continue;

      let score = 0;
      for (const tok of qTokens) {
        const f = doc.tf.get(tok) || 0;
        if (f === 0) continue;
        const nq = this.df.get(tok) || 0;
        const idf = Math.log(1 + (N - nq + 0.5) / (nq + 0.5));
        const denom = f + this.k1 * (1 - this.b + this.b * (doc.len / this.avgDocLen));
        score += idf * ((f * (this.k1 + 1)) / denom);
      }
      if (score > 0) {
        scored.push({ chunk: doc.chunk, score: Number(score.toFixed(6)), method: 'bm25' });
      }
    }
    scored.sort((a, b) => b.score - a.score);
    return scored.slice(0, topK);
  }
}
