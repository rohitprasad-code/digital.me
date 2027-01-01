import { describe, expect, it, vi } from "vitest";

vi.mock("@/utils/workspace", () => ({
  getProfile: () => ({ profile: { name: "Asha", phone: "555-0100", email: "asha@example.com" }, skills: ["SQL"], system: { device: "Mac" } }),
}));

import { buildGroundingContext } from "../model/middleware/grounding_context";

describe("buildGroundingContext", () => {
  it("gives the checker the profile, without contact details", () => {
    const text = buildGroundingContext("<context>x</context>", []);
    expect(text).toContain("name: Asha");
    expect(text).toContain("skills: SQL");
    expect(text).not.toMatch(/555-0100|asha@example\.com/);
  });
  it("adds live results, so an answer that uses them isn't flagged", () => {
    expect(buildGroundingContext("ctx", ["commit abc"])).toContain("Real-time Tool Outputs:\ncommit abc");
  });
});
