import { describe, it, expect } from "vitest";
import { cosine } from "../eval/embed_similarity";
import { dot, l2norm, normalize, rankBy } from "../eval/vector_norms";

// Deterministic pseudo-random vectors, so the test never flakes.
function rand(seed: number, dims: number): number[] {
  let s = seed;
  return Array.from({ length: dims }, () => {
    s = (s * 1103515245 + 12345) % 2 ** 31;
    return s / 2 ** 31 - 0.5;
  });
}
const l2 = (a: number[], b: number[]) => -Math.sqrt(a.reduce((s, x, i) => s + (x - b[i]) ** 2, 0));

describe("similarity metrics", () => {
  const query = normalize(rand(1, 64));
  const docs = Array.from({ length: 30 }, (_, i) => normalize(rand(i + 2, 64)));

  it("normalize gives length 1", () => {
    expect(l2norm(query)).toBeCloseTo(1, 10);
  });

  it("cosine, dot product and L2 give the same ranking for normalized vectors", () => {
    const byCosine = rankBy(query, docs, cosine);
    expect(rankBy(query, docs, dot)).toEqual(byCosine);
    expect(rankBy(query, docs, l2)).toEqual(byCosine);
  });

  it("dot product ranks differently once lengths differ", () => {
    // Same directions, but scale one document up: cosine ignores it, dot product doesn't.
    const scaled = docs.map((d, i) => (i === 29 ? d.map((x) => x * 50) : d));
    const byCosine = rankBy(query, scaled, cosine);
    const byDot = rankBy(query, scaled, dot);
    expect(byCosine).toEqual(rankBy(query, docs, cosine));
    if (dot(query, docs[29]) > 0) expect(byDot[0]).toBe(29);
    else expect(byDot[byDot.length - 1]).toBe(29);
    expect(byDot).not.toEqual(byCosine);
  });

  it("for unit vectors, dot = cosine and L2² = 2 − 2·cosine", () => {
    const [a, b] = [docs[0], docs[1]];
    expect(dot(a, b)).toBeCloseTo(cosine(a, b), 10);
    expect(l2(a, b) ** 2).toBeCloseTo(2 - 2 * cosine(a, b), 10);
  });
});
