import { env } from "../src/env.js";

function hashEmbed(text: string, dim: number): number[] {
  const vec = new Array<number>(dim).fill(0);
  const tokens = text
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean);

  for (const token of tokens) {
    let hash = 2166136261;
    for (let i = 0; i < token.length; i++) {
      hash ^= token.charCodeAt(i);
      hash = Math.imul(hash, 16777619);
    }
    const idx = Math.abs(hash) % dim;
    vec[idx] = (vec[idx] ?? 0) + 1;
  }

  let sumSq = 0;
  for (const val of vec) {
    sumSq += val * val;
  }
  const norm = Math.sqrt(sumSq);
  if (norm === 0) {
    vec[0] = 1;
    return vec;
  }
  return vec.map((val) => val / norm);
}

/** Fake Gemini-column vector (EMBEDDING_DIM). */
export function fakeEmbedText(text: string): number[] {
  return hashEmbed(text, env.EMBEDDING_DIM);
}

/** Fake NIM-column vector (EMBEDDING_ALT_DIM). */
export function fakeEmbedAlt(text: string): number[] {
  return hashEmbed(text, env.EMBEDDING_ALT_DIM);
}
