import { describe, expect, it } from "vitest";
import { securityHeaders } from "../utils/security_headers";

const value = (production: boolean, key: string) => securityHeaders(production).find((h) => h.key === key)?.value;

describe("securityHeaders", () => {
  it("keeps the page's requests on this site and out of other sites' frames", () => {
    const csp = value(true, "Content-Security-Policy") ?? "";
    expect(csp).toContain("connect-src 'self';");
    expect(csp).toContain("frame-ancestors 'none'");
    expect(csp).not.toContain("unsafe-eval");
  });

  it("leaves out what would break the development server", () => {
    expect(value(false, "Content-Security-Policy")).toBeUndefined();
    expect(value(false, "Strict-Transport-Security")).toBeUndefined();
    expect(value(false, "X-Frame-Options")).toBe("DENY");
  });

  it("allows Cloudflare's visitor-stats script and no other outside address", () => {
    const csp = value(true, "Content-Security-Policy") ?? "";
    expect(csp.match(/https?:\/\/[^\s;]+/g)).toEqual(["https://static.cloudflareinsights.com"]);
  });

  it("still allows voice questions", () => {
    expect(value(true, "Permissions-Policy")).toContain("microphone=(self)");
  });
});
