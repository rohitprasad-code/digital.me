import path from "path";
import { describe, expect, it, vi } from "vitest";
import { ingestFile } from "../memory/knowledge";
import { JsonParser } from "../memory/data_processing/parsers/json_parser";
import type { EmbeddingPipeline } from "../jobs/embedding_pipeline";

describe("files a sync leaves out", () => {
  const pipeline = {} as EmbeddingPipeline;

  it("never embeds the sample profile or the router config", async () => {
    const parse = vi.spyOn(JsonParser, "parse").mockResolvedValue(undefined);
    for (const name of ["me.example.json", "router_config.json"]) {
      expect(await ingestFile(path.resolve("public/codes", name), pipeline)).toBe(false);
    }
    expect(parse).not.toHaveBeenCalled();

    expect(await ingestFile(path.resolve("public/codes/me.json"), pipeline)).toBe(true);
    expect(parse).toHaveBeenCalledTimes(1);
    parse.mockRestore();
  });
});
