# Cost plan

What an answer costs, what a month costs at realistic traffic, and which levers move it, with what each one was measured to do. Prices are Groq's published per-million-token prices, checked on 2026-12-17 at console.groq.com/docs/models; re-check before relying on them, because they more than doubled in late 2026.

## 1. Cost per answer

Measured from `data/metrics/answers.jsonl` (142 answered requests with token counts; totals include every model call on the request, such as a grounding correction).

| Model | Price in / out ($ per 1M) | Avg input | Avg output | Calls per answer | **Cost per answer** |
|---|---|---|---|---|---|
| openai/gpt-oss-20b | 0.17 / 0.36 | 2,884 | 61 | 1.04 | **$0.00051** |
| openai/gpt-oss-120b | 0.33 / 0.71 | 4,567 | 205 | 1.72 | **$0.00165** |
| qwen/qwen3.8-27b | 0.80 / 4.00 | 3,502 | 118 | 1.18 | **$0.00327** |

- **Input is 86–96% of the bill.** About 2,050 input tokens are the system prompt, paid on every request; retrieved context is usually under 1,000.
- **The current default is the most expensive model.** `GROQ_CHAT_MODEL=auto` picks qwen3.8-27b, which costs 6.4× gpt-oss-20b per answer, and 2× gpt-oss-120b.
- **Embeddings are negligible:** a question is about 20 tokens, so even 10,000 questions a month is 200k embedding tokens.
- **Cache hits cost nothing:** an answer-cache hit makes no model call.

## 2. Expected traffic and monthly cost

A personal site: assume **300 questions a month** normally and **3,000** in a busy month (a post that gets shared). Nightly and weekly jobs (the judge, the weekly report) are not counted here; they sample a few answers and add little.

| Questions / month | gpt-oss-20b | gpt-oss-120b | qwen3.8-27b (today) | Routed 20b/120b (68/32) |
|---|---|---|---|---|
| 300 | $0.15 | $0.50 | $0.98 | $0.26 |
| 3,000 | $1.54 | $4.95 | $9.81 | $2.63 |

**Worst case, capped by the rate limits:** the global quota allows 200,000 tokens a day, about 6M a month. At qwen's blended rate (about $0.90 per million tokens for this mix) that is **about $5.40 a month**; on gpt-oss-20b, about $1. One address can use at most 40,000 tokens a day, about 11 answers on qwen or 8 on gpt-oss-120b. Raise both with `RATE_LIMIT_DAILY_TOKENS` and `RATE_LIMIT_GLOBAL_DAILY_TOKENS`.

## 3. Levers, with their measured effect

| Lever | Measured effect | Saving on the bill |
|---|---|---|
| **Default model** (`GROQ_CHAT_MODEL`) | gpt-oss-20b costs $0.00051 per answer against qwen's $0.00327. On 10 smoke questions gpt-oss-20b scored 7/10, the same as gpt-oss-120b | **84%** by switching qwen → 20b; confirm on the full smoke set before switching |
| **Model routing** (`MODEL_ROUTING=auto`) | 34 of 50 eval questions (68%) go to the small model; 4 of 5 multi-hop questions are wrongly sent small. Graded on 10 smoke questions: all-small 7/10, all-large 7/10, routed 8/10 (2 of 10 sent large). One question is 10 points, so no quality loss was detected, but none can be ruled out | **47%** against all-120b ($0.00088 vs $0.00165) |
| **Answer cache** (exact match by default) | Hit: 0 tokens, 49 ms, vs 5.7 s for a miss. The safe semantic threshold catches only 2 of 10 paraphrases | Saving = hit rate. Unknown yet on real traffic; repeated questions from recruiters are the likely hits |
| **Prompt caching** (Groq, gpt-oss models only) | An identical prompt was cached on 2 of 5 repeats (2,048 tokens each). Across modes, which share their first 2,006 tokens, 0 of 9 hits: Groq did not reuse a shared beginning between different prompts. Prefill is about 100 ms of an 800 ms time to first token | **Close to nothing** at this traffic: hits need identical prompts within 2 hours and are not guaranteed. At most about 22% of input cost on 120b if every request hit. qwen has no caching |
| **Context budgets** | Static route capped at 2,000 tokens: recall 0.783 vs 0.793 with about a quarter less context. Online on 8 smoke questions at budgets of 1,000, 2,000 and 4,000: input tokens identical at every budget for 6, about 100 fewer at 1,000 for the other 2, and no answer changed | **Under 3%** of input on these questions; matters only for questions that pull long notes sections |
| **Rate limits and quotas** | 20 requests per 10 min and 60k tokens a day per address; 1M tokens a day overall | Caps the worst case at about $27 a month instead of unbounded |
| **Shorter system prompt** (not done) | 2,046 tokens on every request, about 70% of a typical input | Trimming a quarter saves about 17% of input cost on every model |

## 4. Plan

1. **Switch the default to gpt-oss-20b** if the smoke eval holds within the 5% drop allowed in CI. Biggest saving, one setting.
2. **Fix multi-hop detection, then turn on routing** with gpt-oss-120b as the large model. On 10 questions routed quality matched all-large (8/10 vs 7/10); confirm on the full set first.
3. **Keep the answer cache on** and watch its hit rate in the Quality tab; turn on semantic matching only if the hit rate is low and wrong hits stay at zero.
4. **Trim the system prompt**, measuring the eval before and after.
5. **Keep the global quota** as the budget guard: 1M tokens a day caps a month at about $27 on qwen or $5 on gpt-oss-20b. Lower it if traffic grows and the cost becomes visible.

Expected result: about **$0.15–0.30 a month** at normal traffic and **$1.50–2.60** in a busy month, from about $1 and $10 today.
