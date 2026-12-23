/**
 * SCRIPTORA — In-Memory Ephemeral Vector Retriever (pgvector-ready interface).
 * Enforces `index_version` compatibility so vectors from incompatible models
 * or dimensions are never mixed.
 */
import { embedTexts } from './embeddingProvider.js';

function cosineSim(a, b) {
  if (!a || !b || a.length !== b.length) return 0;
  let dot = 0;
  let ma = 0;
  let mb = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i];
    ma += a[i] * a[i];
    mb += b[i] * b[i];
  }
  const denom = Math.sqrt(ma) * Math.sqrt(mb);
  return denom > 0 ? dot / denom : 0;
}

export class VectorRetriever {
  constructor() {
    this.items = [];
    this.model = null;
    this.dimensions = 0;
    this.indexVersion = null;
    this.isProductionSemantic = false;
  }

  async index(chunks, options = {}) {
    const res = await embedTexts(
      chunks.map(c => `${c.scene_heading || ''}\n${c.text || ''}`),
      { ...options, inputType: 'passage' }
    );
    this.model = res.model;
    this.dimensions = res.dimensions;
    this.indexVersion = res.index_version || `${res.provider}:${res.model}:${res.dimensions}`;
    this.isProductionSemantic = Boolean(res.is_production_semantic);
    this.items = chunks.map((chunk, i) => ({ chunk, vector: res.vectors[i] }));
    return this;
  }

  async search(query, { topK = 8, sceneIdFilter = null, characterFilter = null, fetchImpl = undefined } = {}) {
    if (this.items.length === 0) return [];
    const qRes = await embedTexts([query], { inputType: 'query', fetchImpl });
    const qVer = qRes.index_version || `${qRes.provider}:${qRes.model}:${qRes.dimensions}`;
    if (this.indexVersion && qVer !== this.indexVersion) {
      throw new Error(`VECTOR_INDEX_VERSION_MISMATCH: index=${this.indexVersion} query=${qVer}. Re-indexing required.`);
    }
    const qVec = qRes.vectors[0];
    const scored = [];
    for (const it of this.items) {
      if (sceneIdFilter && it.chunk.scene_id !== sceneIdFilter) continue;
      if (characterFilter && !(it.chunk.character_ids || []).includes(characterFilter.toUpperCase())) continue;
      const sim = cosineSim(qVec, it.vector);
      scored.push({ chunk: it.chunk, score: Number(sim.toFixed(6)), method: 'dense' });
    }
    scored.sort((a, b) => b.score - a.score);
    return scored.slice(0, topK);
  }
}
