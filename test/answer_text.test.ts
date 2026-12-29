import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { AnswerText } from "@/app/components/AnswerText";

const html = (text: string) => renderToStaticMarkup(createElement(AnswerText, { text }));

describe("AnswerText", () => {
  it("shows bold text, lists and links as formatting", () => {
    const out = html("Projects:\n\n- **digital.me** – an AI twin\n- [site](https://rohitprasad.dev)");
    expect(out).toContain("<strong>digital.me</strong>");
    expect(out.match(/<li>/g)).toHaveLength(2);
    expect(out).toMatch(/<a href="https:\/\/rohitprasad\.dev"[^>]*rel="noopener noreferrer"[^>]*>site<\/a>/);
    expect(out).not.toContain("**");
    expect(out).not.toContain("](");
  });

  it("keeps plain text and single line breaks", () => {
    const out = html("First line\nSecond line");
    expect(out).toContain("First line\nSecond line");
    expect(out).toContain("white-space:pre-wrap");
  });

  it("never loads an image", () => {
    const out = html("Hi ![x](https://evil.example/p.png?d=secret)");
    expect(out).not.toContain("<img");
    expect(out).not.toContain("evil.example");
  });

  it("drops script links and leaves raw HTML as text", () => {
    const out = html('[click](javascript:alert(1)) <img src=x onerror="alert(1)">');
    expect(out).not.toContain("javascript:");
    expect(out).not.toContain("<img");
  });
});
