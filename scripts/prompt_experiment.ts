/**
 * Compares the prompts that answered visitors: thumbs-up rate with its 95%
 * range, "I don't know" rate, latency and tokens.
 *   npx tsx scripts/prompt_experiment.ts [days]
 */
import { compareArms, readEvents } from "../memory/quality";

const days = Math.max(1, Number(process.argv[2]) || 30);
const arms = compareArms(readEvents(Date.now() - days * 86_400_000));
const pct = (x: number | null) => (x === null ? "-" : `${Math.round(x * 100)}%`);

console.log(`Last ${days} day(s)\n${"prompt".padEnd(24)}answers  votes  up    95% range    idk   p50 ms  tokens`);
for (const a of arms) {
  const range = a.upRange ? `${pct(a.upRange[0])}-${pct(a.upRange[1])}` : "-";
  console.log(
    `${a.prompt.padEnd(24)}${String(a.answers).padEnd(9)}${String(a.votes).padEnd(7)}${pct(a.upRate).padEnd(6)}${range.padEnd(13)}${pct(a.idkRate).padEnd(6)}${String(a.p50LatencyMs ?? "-").padEnd(8)}${a.avgTokens ? Math.round(a.avgTokens) : "-"}`,
  );
}
if (arms.length > 1) console.log("\nOverlapping ranges mean the votes can't tell the prompts apart yet.");
