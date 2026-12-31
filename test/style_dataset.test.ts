import { describe, expect, it } from "vitest";
import { MAX_WORDS, dedupe, headingQuestion, isValidation, passages, scrub, toExample } from "../scripts/build_style_dataset";

const para = (n: number, w = "word") => Array.from({ length: n }, (_, i) => `${w}${i}`).join(" ");

describe("style dataset", () => {
  it("keeps prose under its heading and drops code, tables and short bits", () => {
    const doc = `---\ntitle: x\n---\n# Why I run\n\n${para(60)}\n\n\`\`\`ts\n${para(80, "code")}\n\`\`\`\n\n| a | b |\n|---|---|\n\n## Tiny\n\nToo short.`;
    const ps = passages(doc, "a.md");
    expect(ps).toHaveLength(1);
    expect(ps[0].heading).toBe("Why I run");
    expect(ps[0].text).not.toMatch(/code0|\|/);
  });

  it("drops comments, including nested and unclosed ones", () => {
    const doc = `# Why\n\n${para(60)} <!-<!-- x -->- secret one -->\n\n<!-- secret two`;
    const ps = passages(doc, "a.md");
    expect(ps).toHaveLength(1);
    expect(ps[0].text).toBe(para(60));
  });

  it("cuts long sections at paragraph breaks", () => {
    const doc = `# Long\n\n${para(200, "a")}\n\n${para(200, "b")}`;
    const ps = passages(doc, "a.md");
    expect(ps).toHaveLength(2);
    for (const p of ps) expect(p.text.split(/\s+/).length).toBeLessThanOrEqual(MAX_WORDS);
  });

  it("drops passages with personal data or secrets", () => {
    expect(scrub("I like trail running on weekends.")).not.toBeNull();
    expect(scrub("Mail me at someone@example.com")).toBeNull();
    expect(scrub("call +91 98765 43210")).toBeNull();
  });

  it("removes exact and near duplicates", () => {
    const base = para(50);
    const near = base.replace("word10", "other");
    const out = dedupe([{ text: base }, { text: base.toUpperCase() }, { text: near }, { text: para(50, "x") }]);
    expect(out).toHaveLength(2);
  });

  it("splits about 10% to validation, the same way every run", () => {
    const texts = Array.from({ length: 2000 }, (_, i) => `passage number ${i}`);
    const share = texts.filter((t) => isValidation(t)).length / texts.length;
    expect(share).toBeGreaterThan(0.08);
    expect(share).toBeLessThan(0.12);
    expect(texts.map((t) => isValidation(t))).toEqual(texts.map((t) => isValidation(t)));
  });

  it("makes a question from the heading and writes chat format", () => {
    expect(headingQuestion({ source: "", heading: "2. Why I run", text: "" })).toBe("What can you tell me about why I run?");
    expect(headingQuestion({ source: "", heading: "Q3. What broke?", text: "" })).toBe("What broke?");
    expect(toExample("q?", "a").messages.map((m) => m.role)).toEqual(["system", "user", "assistant"]);
  });
});
