import { describe, it, expect } from "vitest";
import { filterOutput, blocklistPattern, PRIVATE } from "../model/middleware/output_filter";
import { redact } from "../utils/redact";

// Made-up values: never the owner's real details.
const BLOCK = ["+91 98765 43210", "Flat 4B, 12 Lake View Road", "Priya Sharma"];
const KEY = "gsk_" + "a1B2c3D4e5F6g7H8i9J0k1L2";

describe("filterOutput for visitors", () => {
  it("blocks a private phone number however it is written", () => {
    for (const phone of ["+91 98765 43210", "9876543210", "98765-43210", "+91-98765-43210", "(+91) 98765 43210"]) {
      const r = filterOutput(`Call me on ${phone} anytime.`, "public", BLOCK);
      expect(r.text, phone).toBe(`Call me on ${PRIVATE} anytime.`);
      expect(r.hits.blocklist, phone).toBe(1);
    }
  });

  it("blocks private text with different case and spacing", () => {
    const r = filterOutput("I live at flat 4B,  12 lake view road and know PRIYA SHARMA.", "public", BLOCK);
    expect(r.text).toBe(`I live at ${PRIVATE} and know ${PRIVATE}.`);
    expect(r.hits).toEqual({ blocklist: 2 });
  });

  it("removes any email, phone and exact coordinates", () => {
    const r = filterOutput("Mail a.b@example.com or ring +44 20 7946 0958; I started at 18.52043, 73.85674.", "public", []);
    expect(r.text).toBe(`Mail ${PRIVATE} or ring ${PRIVATE}; I started at ${PRIVATE}.`);
    expect(r.hits).toEqual({ coordinates: 1, email: 1, phone: 1 });
  });

  it("treats a recruiter like the public for personal data", () => {
    expect(filterOutput("Ring 98765 43210.", "recruiter", BLOCK).text).toBe(`Ring ${PRIVATE}.`);
  });

  it("removes secrets", () => {
    const r = filterOutput(`The key is ${KEY}.`, "public", []);
    expect(r.text).not.toContain(KEY);
    expect(r.hits.secret).toBe(1);
  });

  it("leaves ordinary answers alone", () => {
    for (const t of [
      "I ran 28.4 km on 27 June 2026 in 3:12:45.",
      "I worked at TCS from 2021 to 2024 and use Next.js 16.2.",
      "My longest run is 42,195 m; my PB is 1:52:10.",
      "I live in Pune, India.",
      "See https://github.com/rohitprasad-code for my repos.",
    ]) expect(filterOutput(t, "public", BLOCK), t).toEqual({ text: t, hits: {} });
  });
});

describe("filterOutput for the owner", () => {
  it("keeps contact details and the blocklist, but never a secret", () => {
    const r = filterOutput(`Your number is +91 98765 43210, mail a.b@example.com, key ${KEY}.`, "owner", BLOCK);
    expect(r.text).toContain("+91 98765 43210");
    expect(r.text).toContain("a.b@example.com");
    expect(r.text).not.toContain(KEY);
    expect(r.hits).toEqual({ secret: 1 });
  });
});

describe("blocklistPattern", () => {
  it("does not match inside a longer number", () => {
    const re = blocklistPattern("98765 43210")!;
    expect("id 1987654321099".match(re)).toBeNull();
  });
  it("ignores entries too short to be safe", () => {
    expect(blocklistPattern(" a ")).toBeNull();
  });
});

describe("redact personal option", () => {
  it("can keep emails and phones while removing secrets", () => {
    expect(redact(`a@b.co ${KEY}`, { personal: false })).toBe("a@b.co [REDACTED]");
    expect(redact(`a@b.co ${KEY}`)).toBe("[EMAIL] [REDACTED]");
  });
});

describe("stripEntries", () => {
  it("removes contact details from text before it is stored", async () => {
    const { stripEntries } = await import("../model/middleware/output_filter");
    const r = stripEntries('Profile: {"name":"A","email":"a.b@example.com","phone":"+91 98765 43210"}', ["a.b@example.com", "+91 98765 43210"]);
    expect(r).toEqual({ text: `Profile: {"name":"A","email":"${PRIVATE}","phone":"${PRIVATE}"}`, removed: 2 });
  });
});
