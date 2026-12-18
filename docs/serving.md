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
VLLM_MODEL=Qwen/Qwen2.5-3B-Instruct VLLM_API_KEY=<random> docker compose -f docker/docker-compose.yml --profile gpu up -d vllm
```

It listens on 127.0.0.1:8000 with the OpenAI chat-completions API. It downloads the model on first start (about 6 GB for a 3B model at FP16) into the `vllm_cache` volume.
