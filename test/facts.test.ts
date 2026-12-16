import { describe, it, expect, beforeEach } from "vitest";
import fs from "fs/promises";
import os from "os";
import path from "path";
import { parseFacts, mightHoldFact, extractFacts } from "../memory/facts/extractor";
import { FactStore, type StoredFact } from "../memory/facts/fact_store";
import { compactHistory, SUMMARY_PREFIX, type Turn } from "../model/history";

describe("fact extractor", () => {
  it("parses fenced JSON, clamps confidence and drops weak or empty facts", () => {
    const raw = '```json\n{"facts":[{"text":"Rohit moved to Berlin.","confidence":1.4},{"text":"","confidence":0.9},{"text":"Rohit likes tea.","confidence":0.1},{"text":"Rohit runs.","confidence":"x"}]}\n```';
    expect(parseFacts(raw)).toEqual([{ text: "Rohit moved to Berlin.", confidence: 1 }]);
  });

  it("returns nothing for broken JSON", () => {
    expect(parseFacts("sorry, no facts")).toEqual([]);
    expect(parseFacts('{"facts": [')).toEqual([]);
  });

  it("skips pure questions without calling the model", async () => {
    expect(mightHoldFact("Where does Rohit work?")).toBe(false);
    expect(mightHoldFact("Rohit joined Acme last week. Did you know?")).toBe(true);
    let calls = 0;
    const chat = async () => { calls++; return { content: '{"facts":[]}' }; };
    await extractFacts([{ role: "user", content: "What did you build last month?" }], chat);
    expect(calls).toBe(0);
  });

  it("sends only the last user turn and the reply before it", async () => {
    let sent = "";
    const chat = async (m: { content: string }[]) => {
      sent = m[1].content;
      return { content: '{"facts":[{"text":"Rohit started at Acme.","confidence":0.9}]}' };
    };
    const facts = await extractFacts(
      [
        { role: "user", content: "old question here?" },
        { role: "assistant", content: "Earlier reply." },
        { role: "user", content: "I started a new job at Acme." },
      ],
      chat,
    );
    expect(facts).toHaveLength(1);
    expect(sent).toContain("Assistant: Earlier reply.");
    expect(sent).not.toContain("old question");
  });
});

describe("fact store", () => {
  let store: FactStore;
  beforeEach(async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "facts-"));
    store = new FactStore(path.join(dir, "facts.json"));
  });

  it("stores new facts as pending and skips ones already proposed", async () => {
    await store.addPending([{ text: "Rohit moved to Berlin.", confidence: 0.9 }], "I moved to Berlin");
    const again = await store.addPending([{ text: "rohit moved to berlin", confidence: 0.8 }], "again");
    expect(again).toHaveLength(0);
    expect(await store.list("pending")).toHaveLength(1);
  });

  it("embeds only on approve, with the edited text", async () => {
    const [a, b] = await store.addPending(
      [{ text: "Fact A.", confidence: 0.9 }, { text: "Fact B.", confidence: 0.6 }],
      "msg",
    );
    const embedded: StoredFact[] = [];
    const embed = async (f: StoredFact) => { embedded.push({ ...f }); };
    expect(await store.resolve(a.id, "approve", embed, "Fact A, edited.")).toEqual({ ok: true });
    expect(await store.resolve(b.id, "reject", embed)).toEqual({ ok: true });
    expect(embedded.map((f) => f.text)).toEqual(["Fact A, edited."]);
    expect((await store.list("approved"))[0].text).toBe("Fact A, edited.");
    expect(await store.resolve(a.id, "reject", embed)).toEqual({ ok: false, error: "Already resolved" });
  });

  it("keeps a fact pending when embedding fails", async () => {
    const [a] = await store.addPending([{ text: "Fact C.", confidence: 0.9 }], "msg");
    await expect(store.resolve(a.id, "approve", async () => { throw new Error("embed down"); })).rejects.toThrow();
    expect(await store.list("pending")).toHaveLength(1);
  });
});

describe("history compaction", () => {
  const turns = (n: number): Turn[] =>
    Array.from({ length: n }, (_, i) => ({ role: i % 2 === 0 ? "user" : "assistant", content: `turn ${i}` }));

  it("leaves short histories alone", async () => {
    const t = turns(9);
    expect((await compactHistory(t, async () => "x")).turns).toBe(t);
  });

  it("summarises older turns and keeps roles alternating", async () => {
    let covered = 0;
    const res = await compactHistory(turns(13), async (older) => { covered = older.length; return "they talked"; });
    expect(res.turns[0]).toEqual({ role: "user", content: `${SUMMARY_PREFIX}\nthey talked` });
    expect(res.turns[1].role).toBe("assistant");
    expect(res.turns.at(-1)!.content).toBe("turn 12");
    expect(covered).toBe(res.summarised);
    for (let i = 1; i < res.turns.length; i++) expect(res.turns[i].role).not.toBe(res.turns[i - 1].role);
  });

  it("reuses a cached summary for the same older turns", async () => {
    let calls = 0;
    const t = turns(15).map((x) => ({ ...x, content: `${x.content} cache` }));
    await compactHistory(t, async () => { calls++; return "s"; });
    await compactHistory(t, async () => { calls++; return "s"; });
    expect(calls).toBe(1);
  });
});
