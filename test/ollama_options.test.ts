import { describe, expect, it } from "vitest";
import { requestOptions } from "../model/providers/ollama/client";

describe("Ollama request options", () => {
  it("sends the app's context size and temperature by default", () => {
    expect(requestOptions(undefined, false)).toMatchObject({ num_ctx: 8192 });
    expect(requestOptions(0.7, false).temperature).toBe(0.7);
  });

  it("leaves the model's own settings alone with OLLAMA_NUM_CTX=model", () => {
    expect(requestOptions(undefined, true)).toEqual({});
    expect(requestOptions(0, true)).toEqual({ temperature: 0 }); // an explicit caller choice still wins
  });
});
