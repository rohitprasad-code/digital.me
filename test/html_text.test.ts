import { describe, expect, it } from "vitest";
import { pageFacts, pageToMarkdown } from "../memory/data_processing/parsers/html_text";

describe("pageFacts", () => {
  it("reads the title, description and headings", () => {
    const html = `<title>A &amp; B</title><meta name="description" content="About"><h1>Top <em>one</em></h1><h3> Next </h3>`;
    expect(pageFacts(html)).toEqual({
      title: "A & B",
      description: "About",
      headings: [
        { level: 1, text: "Top one" },
        { level: 3, text: "Next" },
      ],
    });
  });

  it("leaves out what the page doesn't have", () => {
    expect(pageFacts("")).toEqual({});
  });
});

describe("pageToMarkdown", () => {
  it("keeps the content and drops menus, scripts and comments", () => {
    const html = `<header>menu</header><h2>Hi</h2><p>text<!-- note --></p><script>bad()</script><footer>end</footer>`;
    expect(pageToMarkdown(html)).toBe("## Hi\ntext");
  });

  it("writes tables as Markdown", () => {
    const html = `<table><tr><th>A<th>B<tr><td>1<td>2</table>`;
    expect(pageToMarkdown(html)).toBe("| A | B |\n|---|---|\n| 1 | 2 |");
  });

  it("keeps code that looks like HTML", () => {
    expect(pageToMarkdown(`<pre>return "&lt;div&gt;x&lt;/div&gt;";</pre>`)).toBe('```\nreturn "<div>x</div>";\n```');
  });

  it("copes with very deep nesting", () => {
    expect(pageToMarkdown("<div>".repeat(20_000) + "x")).toBe("x");
  });
});
