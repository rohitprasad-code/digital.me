import { describe, it, expect, afterEach } from "vitest";
import { hybridSettings } from "../memory/vector_store/provider/postgres";

const KEYS = ["RRF_K", "HYBRID_VECTOR_CANDIDATES", "HYBRID_TEXT_CANDIDATES", "SEARCH_MODE"];

describe("hybridSettings", () => {
  afterEach(() => KEYS.forEach((k) => delete process.env[k]));

  it("defaults to k=60 and 4 x limit candidates per list", () => {
    expect(hybridSettings(10)).toEqual({ k: 60, vectorCandidates: 40, textCandidates: 40 });
  });

  it("reads k and candidate counts from the environment", () => {
    Object.assign(process.env, { RRF_K: "20", HYBRID_VECTOR_CANDIDATES: "15", HYBRID_TEXT_CANDIDATES: "5" });
    expect(hybridSettings(10)).toEqual({ k: 20, vectorCandidates: 15, textCandidates: 5 });
  });

  it("turns one list off for vector-only and text-only modes", () => {
    process.env.SEARCH_MODE = "vector";
    expect(hybridSettings(10).textCandidates).toBe(0);
    process.env.SEARCH_MODE = "text";
    expect(hybridSettings(10).vectorCandidates).toBe(0);
  });

  it("ignores values that are not numbers", () => {
    process.env.RRF_K = "abc";
    expect(hybridSettings(10).k).toBe(60);
  });
});
