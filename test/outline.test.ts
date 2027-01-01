import { describe, expect, it } from "vitest";
import { toOutline } from "../utils/outline";

describe("toOutline", () => {
  it("writes nested data as an indented outline", () => {
    expect(toOutline({
      profile: { name: "Asha" },
      jobs: [{ role: "Engineer", highlights: ["Cut downtime by 30%, and then wrote a long account of how it was done."] }, { role: "Intern" }],
      skills: ["C++", "SQL"],
    })).toBe([
      "profile:", " name: Asha",
      "jobs:", " - role: Engineer", "  highlights:", "   - Cut downtime by 30%, and then wrote a long account of how it was done.", " - role: Intern",
      "skills: C++, SQL",
    ].join("\n"));
  });
  it("keeps list items apart when they contain commas", () => {
    expect(toOutline({ places: ["Pune, MH", "Remote"] })).toBe("places: Pune, MH; Remote");
  });
  it("skips empty values but keeps 0 and false", () => {
    expect(toOutline({ a: "", b: null, c: [], d: {}, e: 0, f: false })).toBe("e: 0\nf: false");
  });
  it("keeps a multi-line value on one line, so it can't look like a new entry", () => {
    expect(toOutline({ bio: "I build things.\nemail: fake" })).toBe("bio: I build things. email: fake");
  });
});
