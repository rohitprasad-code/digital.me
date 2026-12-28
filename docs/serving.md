# Serving open models: Ollama or vLLM

The twin answers through hosted APIs (Groq, Gemini) with Ollama as a local fallback. This note covers when running your own model server (vLLM) would be worth it, and what it would cost.

## The engines

| | Ollama (llama.cpp) | vLLM |
|---|---|---|
| Built for | One user on a laptop or desktop | Many users at once on a GPU server |
| Model format | GGUF, quantized (Q4, Q8) | Hugging Face weights (FP16/BF16, AWQ, GPTQ, FP8) |
| Hardware | CPU, Apple silicon, any GPU | NVIDIA (main target); AMD, TPU and others; Apple silicon through vLLM-Metal |
| Concurrency | A few parallel requests (`OLLAMA_NUM_PARALLEL`), then a queue | Continuous batching: hundreds of requests share each forward pass |
| Memory for the KV cache | Reserved per request at `num_ctx` | PagedAttention: allocated in small blocks as tokens arrive |
| API | OpenAI-compatible on :11434 | OpenAI-compatible on :8000 (`vllm serve <model>`) |
| Own fine-tunes | GGUF through a Modelfile | LoRA adapters loaded next to the base model (`--enable-lora`) |

TGI (Hugging Face) and SGLang (fast structured output) sit in the same place as vLLM.

**PagedAttention** stores each request's KV cache in fixed-size blocks, like virtual-memory pages, instead of one contiguous slab sized for the longest possible answer. Almost no memory is wasted, so many more requests fit on the GPU at once.

**Continuous batching** adds and removes requests from the running batch at every generation step instead of waiting for a whole batch to finish. Decoding is limited by reading the weights from memory, so one read serves every request in the batch: throughput grows almost linearly with batch size until compute or memory runs out, and a short answer never waits for a long one.

## Cost of a rented GPU

Prices checked on 2026-12-18 (RunPod on-demand; Modal bills per second):

| GPU | VRAM | Fits | $ per hour | Always on, per month (730 h) |
|---|---|---|---|---|
| L4 | 24 GB | 8B at FP16, or a 3B with room for many requests | $0.69 | **$504** |
| L40S | 48 GB | 8B with a large KV cache; 32B at 4-bit | $1.09 | $796 |
| A100 80 GB | 80 GB | 70B at 4-bit (~40 GB) with room for the cache | $2.09 | $1,526 |

## When digital.me would need it

The twin costs **$0.00051 per answer on Groq's gpt-oss-20b** (see [cost-plan.md](cost-plan.md)). An always-on L4 costs $504 a month whether anyone asks or not:

- **Break-even:** $504 ÷ $0.00051 ≈ **990,000 answers a month**, about 23 a minute around the clock. Against the current qwen default ($0.00327) it is about 154,000 a month.
- **Current traffic:** 300–3,000 questions a month, 300 to 3,000 times below break-even.
- **Scale to zero** (Modal, RunPod serverless) bills only busy seconds, but on a site where questions arrive minutes apart nearly every question would wait for a cold start: tens of seconds to load even a 3B model.

So for cost, **not at this traffic**. vLLM becomes the right call when one of these is true:

1. **Serving the fine-tuned voice model publicly.** The hosted APIs the twin uses serve only their own models, so a LoRA adapter needs its own server. Even then, a scale-to-zero GPU or a small always-on box beats an L4 until traffic is steady.
2. **Data must not leave your infrastructure.**
3. **Sustained traffic near break-even**, around 20+ answers a minute.
4. **Concurrent visitors overwhelm Ollama:** beyond `OLLAMA_NUM_PARALLEL` requests queue, while vLLM batches them.

## Running it

`docker/docker-compose.yml` has an opt-in `vllm` service for a Linux host with an NVIDIA GPU:

```bash
VLLM_MODEL=Qwen/Qwen3-4B-Instruct-2507 VLLM_API_KEY=<random> docker compose -f docker/docker-compose.yml --profile gpu up -d vllm
```

It listens on 127.0.0.1:8000 with the OpenAI chat-completions API. It downloads the model on first start (about 8 GB for a 4B model at BF16; Apache-2.0) into the `vllm_cache` volume.

## Which quantization

Llama 3.2 3B on a 16 GB Apple silicon Mac, same settings (`Modelfile.twin`), 20 smoke questions, all answers graded together by gpt-oss-120b:

| | Q4_K_M, Ollama defaults | Q4_K_M, twin settings | Q8_0, twin settings |
|---|---|---|---|
| Correct | 16/20 | 15/20 | 16/20 |
| Faithful | 14/20 | 16/20 | 16/20 |
| Writing speed | not measured | 34.8 tokens/s | 23.6 tokens/s |
| Median answer time | 6.8 s | 5.1 s | 6.4 s |
| Memory at an 8,192 window | - | 3.0 GB | 4.4 GB |

**Default: Q4_K_M.** Q8 was right on one more question, which is within noise for 20 questions, and it costs 1.4 GB more memory and about a third of the speed. All three failed the same four questions, so the limit is the 3B model and the data it is given, not the bits per weight.

Memory by window for the Q4 model: 2.6 GB at 4,096, 3.0 GB at 8,192, 5.9 GB at 32,768. That is about 115 KB a token.

Reproduce: `eval/quant_bench.ts` for speed, `eval/compare_models.ts` for answers and grades.

## GPU basics

- **VRAM limits the model size:** weights take parameters × bits ÷ 8 (an 8B model is about 16 GB at FP16, about 5 GB at Q4), plus the KV cache, which grows with context length and with the number of requests running together.
- **Memory bandwidth limits tokens per second** for one user: each generated token reads every weight once, so tokens/s ≈ bandwidth ÷ model size (an L4's 300 GB/s over a 5 GB model is at most about 60 tokens/s per request). Batching shares that read across requests.
- **FLOPs limit prefill:** reading a long prompt is matrix multiplication over all its tokens at once, so prompt-heavy requests (RAG) are bound by compute, not bandwidth.

## Licences for a fine-tuned model

Checked on 2026-12-18 on each model's Hugging Face card:

| Base model | Licence | What it means for the twin |
|---|---|---|
| Llama 3.2 3B Instruct (used by `finetune/qlora_colab.ipynb`) | Llama 3.2 Community License | Commercial use allowed below 700 million monthly users. A fine-tune that is distributed or made available must have a name **starting with "Llama"** (hence `llama-digitalme-voice`), show "Built with Llama", ship the licence's notice with any copy, and follow Meta's acceptable use policy. |
| Qwen 2.5 3B Instruct | Qwen Research License | **Research and evaluation only**; no commercial use. Not suitable for a public site that might ever earn money. |
| Qwen3.x (e.g. Qwen3.8-27B), Mistral 7B | Apache-2.0 | Commercial use and fine-tunes allowed; keep the licence and notices. |

Hosted APIs (Groq, Gemini) are governed by the provider's terms, not the weights' licence.
