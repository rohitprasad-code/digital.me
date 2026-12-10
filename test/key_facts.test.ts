import { describe, it, expect } from "vitest";
import { keyFacts } from "../memory/data_processing/parsers/json_parser";

const data = {
  profile: { name: "A Person", role: "Developer", bio: "Likes code.", location: "Ranchi, Jharkhand, India", email: "a@b.c", phone: "+91 1", github: "https://github.com/a-person" },
  experience: [
    { role: "Engineer", company: "Acme", location: "Pune", duration: "Nov 2024 - Present" },
    { role: "Intern", company: "Old Co", duration: "Aug 2023 - Jan 2024" },
  ],
  social_handles: { linkedin: "https://www.linkedin.com/in/aperson/" },
};

describe("keyFacts", () => {
  const facts = keyFacts(data);
  const by = (n: string) => facts.find((f) => f.name === n)?.text ?? "";
  it("makes one short chunk per fact", () => {
    expect(facts.map((f) => f.name)).toEqual(["location", "current_job", "linkedin_handle", "github_handle", "about_me"]);
    expect(by("location")).toContain("Location: Ranchi, Jharkhand, India");
    expect(by("location")).toContain("city of Ranchi, in India");
  });
  it("picks the job that is still going", () => {
    expect(by("current_job")).toContain("Engineer at Acme, since Nov 2024");
    expect(by("current_job")).not.toContain("Old Co");
  });
  it("turns profile URLs into usernames", () => {
    expect(by("github_handle")).toBe("My GitHub username is a-person (https://github.com/a-person).");
    expect(by("linkedin_handle")).toContain("username is aperson");
  });
  it("never includes email or phone", () => {
    expect(facts.map((f) => f.text).join(" ")).not.toMatch(/a@b\.c|\+91/);
  });
  it("returns nothing for an empty file", () => {
    expect(keyFacts({})).toEqual([]);
  });
});
