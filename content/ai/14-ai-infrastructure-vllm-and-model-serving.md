---
title: "AI Infrastructure: vLLM and Model Serving"
summary: "Decide when to self-host a model, size GPUs with step-by-step arithmetic, serve open-weight models with vLLM behind an OpenAI-compatible API, deploy on Docker, Kubernetes and AWS, and benchmark and plan capacity before production."
level: Advanced
tags: [ai, vllm, inference, gpu, kubernetes, ollama, quantization, serving]
---

## What you will learn

- Decide with numbers whether to self-host a model or keep using an API.
- Size GPU memory for 7B, 13B and 70B models at FP16, INT8 and INT4, including the KV cache people forget.
- Explain how an inference engine works: prefill, decode, KV cache, PagedAttention, continuous batching, prefix caching, speculative decoding.
- Run `vllm serve`, call it with the `openai` SDK, and use structured output and LoRA adapters.
- Deploy a model server on Docker, Kubernetes GPU nodes and AWS.
- Benchmark with TTFT and inter-token latency, then write a capacity plan.

This is lesson 14 of the roadmap. Previous: [LLMOps, Observability and Cost](/learn/ai/llmops-observability-and-cost). Next: [AI System Design](/learn/ai/ai-system-design). The tool-calling client from [LLM API Engineering](/learn/ai/llm-api-engineering) (lesson 04) is what we point at our own server in the lab.

Running example: the support assistant for the online store "Brightwell Goods". It works against a hosted API today. Now someone asks: "Can we run this ourselves, and should we?"

## Self-host or use an API

**Analogy.** An API is a taxi. Self-hosting is owning a car. The car is cheaper per trip only if you drive it a lot, and you pay for parking, insurance and repairs either way.

Every provider API is the system you are about to build: GPUs running an inference engine behind an HTTP server, operated by a team. You either rent a slice per token, or you rent the whole machine and operate it.

### The six decision axes

| Axis | API wins when | Self-hosting wins when |
|---|---|---|
| Cost | Traffic is low, spiky or unknown | Traffic is high and steady, so GPUs stay busy |
| Privacy | Provider terms (zero retention, regional processing) satisfy legal | Data may not leave your network |
| Latency | A provider region is close and fast enough | You need predictable latency, or tiny local models as components |
| Quality | You need the strongest frontier model | A small open model passes your evals |
| Control | Defaults are fine | You need pinned versions, custom fine-tunes, custom decoding |
| Ops burden | Nobody wants a GPU pager | You have platform engineers, or savings justify hiring |

Honest default: start with an API, build an eval set, and self-host only when you have a hard privacy rule, a measured cost problem, a fine-tuned small model, or a control requirement.

### Cost break-even: a worked example

API cost is linear in tokens. GPU cost is fixed per hour, busy or idle. So the question is: how many tokens per month make the fixed cost cheaper per token?

Use placeholders and replace them with current quotes. Here `G` is the monthly cost of one GPU server and `P` is the API price per million tokens for a model of equal quality on your evals.

1. Measure throughput in your benchmark. Say one GPU serves 1,200 output tokens/s at your latency target.
2. Plan for 40 percent average utilisation, not 100. Monthly capacity is 1,200 x 86,400 x 30 x 0.40, about 1.24 billion tokens.
3. You need two replicas for availability, so cost is 2 x `G`.
4. Self-hosted cost per million tokens is `2G / 1,240` (about 1,240 million tokens per GPU, so 2,480 million for two).
5. Compare with `P`. If `2G / 2,480` is below `P` and your traffic really reaches that volume, self-hosting wins on cost.
6. Add the hidden costs: engineer time, upgrades, evals per new model, on-call.

**Bad vs good.** Bad: "A GPU costs X per hour and the API costs Y per token, so the GPU is cheaper." Good: "At our measured throughput and 40 percent utilisation, two redundant GPUs cost Z per million tokens, which beats the API only above N million tokens a month."

Rule of thumb: if you cannot say "this GPU will be at least a third busy on average", an API is probably cheaper. Prompt caching and batch APIs (lesson 13) lower API cost too, so include them in the comparison.

### Privacy, latency, control

- **Privacy** is the most defensible reason. But self-hosted does not mean secure: prompts sit in GPU and CPU memory, logs may hold user data, and an unauthenticated server is an open door (lesson 12).
- **Latency:** the network hop to a provider is usually small next to generation time. Self-hosting helps most for tiny components (a 20 ms local classifier beats a 300 ms remote call).
- **Control:** a provider can retire a model. Your weights file does not change unless you change it.

Many teams run a hybrid: small local models for routing, PII redaction and embeddings; an API for hard reasoning. Keep everything behind one OpenAI-compatible interface so you can mix.

**In short:** self-host for privacy, steady high volume or control; otherwise an API is cheaper and simpler. Compare at realistic utilisation, with redundancy.

## The open-weight model landscape

**Open-weight** means you can download the trained weights. It does not always mean open source: training data and code may be withheld, and licences range from permissive to restrictive.

| Family | Typical sizes | Licence style (verify) | Notes |
|---|---|---|---|
| Llama (Meta) | small to very large | Custom community licence with acceptable-use policy | Broadest tooling support |
| Qwen (Alibaba) | tiny to very large, dense and MoE | Many sizes Apache 2.0, some other terms | Strong multilingual and code |
| Mistral | small to large | Mix of Apache 2.0 and restrictive licences | Check each model card |
| DeepSeek | very large MoE plus distilled small models | Often MIT-style; verify per release | Large ones need multi-GPU nodes |
| Gemma (Google) | small to medium | Gemma terms of use | Good single-GPU models |
| gpt-oss (OpenAI) | medium and large reasoning | Apache 2.0 at release; verify | Medium model targets one large GPU |

This table is a map, not a source of truth. Names, sizes and licences change every few months. Before adopting a model:

1. Read the licence on the official model card, not a blog summary.
2. Check your use is allowed (commercial use, fine-tuning, redistribution, size thresholds).
3. Check your engine version supports it, and which chat template and tool-call parser it needs.
4. Run your own eval set on it.

Three terms you will meet:

- **Dense vs MoE.** A mixture-of-experts model has many expert sub-networks and uses only a few per token. Analogy: a hospital with 100 specialists where each patient sees 2. You must still store all weights, but compute per token is lower.
- **Instruct vs base vs reasoning.** Serve the instruct variant for assistants. Reasoning models think at length, which multiplies output tokens and decode cost.
- **Context length.** A model's advertised context only works if you have KV cache memory for it. You usually cap it with `--max-model-len`.

**In short:** you can download weights and run them, but licences differ, so read the model card and run your own evals.

## Hardware basics

### What lives in GPU memory

**Analogy.** The GPU is a workshop. The weights are the tools on the wall (fixed size). The KV cache is the work in progress on tables (grows with every customer). Activations are the floor space you need to move around.

```text
VRAM needed = weights + KV cache + activations/overhead
```

### Step 1: weights

Formula: `parameters x bytes per parameter`. FP16/BF16 is 2 bytes, INT8/FP8 is 1 byte, INT4 is 0.5 byte.

Tiny example, 7B at FP16: 7,000,000,000 x 2 bytes = 14 GB. At INT4: 7,000,000,000 x 0.5 = 3.5 GB.

The full table (1 GB = 10^9 bytes, fine for estimates):

| Model | FP16 (2 B) | INT8 or FP8 (1 B) | INT4 (0.5 B) |
|---|---|---|---|
| 7B | 7 x 2 = 14 GB | 7 x 1 = 7 GB | 7 x 0.5 = 3.5 GB |
| 13B | 13 x 2 = 26 GB | 13 x 1 = 13 GB | 13 x 0.5 = 6.5 GB |
| 70B | 70 x 2 = 140 GB | 70 x 1 = 70 GB | 70 x 0.5 = 35 GB |

What that means on real cards:

- 7B FP16 (14 GB) fits on a 24 GB card with room for cache.
- 13B FP16 (26 GB) does not fit on 24 GB, but 13B INT8 (13 GB) does.
- 70B FP16 (140 GB) needs at least two 80 GB GPUs for weights alone, realistically four.
- 70B INT4 (35 GB) fits on one 48 GB or 80 GB GPU with limited cache.

### Step 2: the KV cache

The KV cache stores attention keys and values for every token of every active sequence. Per token:

```text
KV bytes per token = 2 (K and V) x layers x kv_heads x head_dim x bytes per element
```

Worked example for a Llama-3-8B-class shape: 32 layers, 8 KV heads (grouped-query attention), head dimension 128, FP16.

1. 2 x 32 = 64
2. 64 x 8 = 512
3. 512 x 128 = 65,536
4. 65,536 x 2 bytes = 131,072 bytes = 128 KiB per token

So an 8,192-token sequence holds 8,192 x 128 KiB = 1 GiB. Fifty such sequences hold about 50 GiB.

A 70B-class shape (80 layers, 8 KV heads, head dim 128): 2 x 80 x 8 x 128 x 2 = 327,680 bytes, about 320 KiB per token, so 2.5 GiB per 8k sequence.

Find the real numbers in the model's `config.json`: `num_hidden_layers`, `num_key_value_heads`, and `head_dim` (or `hidden_size / num_attention_heads`). A model without grouped-query attention has many more KV heads and a much bigger cache.

### Step 3: put it together on one 80 GB GPU

Serving the 8B model in FP16 with `--gpu-memory-utilization 0.90`:

1. Usable memory: 80 x 0.90 = 72 GB.
2. Weights: 8B x 2 bytes = 16 GB.
3. Activations and overhead: about 4 GB (estimate).
4. KV cache budget: 72 - 16 - 4 = 52 GB.
5. Tokens that fit: 52 GB / 128 KiB = about 400,000 tokens.
6. Concurrent sequences at 3,000 tokens each: 400,000 / 3,000 = about 130.

Two levers from this math: INT8 weights free 8 GB (about 60,000 more tokens), and an FP8 KV cache doubles token capacity. Quantization is a capacity tool, not just a way to fit.

### Memory bandwidth vs compute

Generation has two phases (more below). Prefill is **compute-bound**: big matrix multiplies. Decode is **memory-bandwidth-bound**: for each new token the GPU reads all the weights from memory to do a tiny amount of math.

**Analogy.** Decode is a chef who must walk to the pantry for every single ingredient. Faster legs (bandwidth) matter more than more hands (compute).

Worked example: a 14 GB FP16 model on a GPU with about 2,000 GB/s of bandwidth can read its weights 2,000 / 14 = about 140 times per second. So one sequence decodes at best around 140 tokens/s. Batching helps because one weight read serves many sequences. INT4 weights (3.5 GB) raise the ceiling to about 570 tokens/s.

When comparing GPUs, look at memory capacity and bandwidth first, FLOPS second.

### Tensor parallelism

If a model does not fit on one GPU, split every layer across several. With `--tensor-parallel-size 4`, each GPU holds a quarter of every layer and they combine results after each layer.

- It needs fast links (NVLink inside one machine). Across machines on ordinary Ethernet it is slow.
- Use 2, 4 or 8; the size must divide the attention head count.
- Use the smallest TP that fits, then add whole replicas for throughput (data parallelism).

Example: 70B FP16 on 4 x 80 GB with TP 4: each GPU holds 35 GB of weights, leaving about 30 GB each for cache and overhead.

### CPU inference

llama.cpp runs quantized models on CPUs. Decode is bandwidth-bound there too, and system RAM is far slower than GPU memory, so expect single digits to low tens of tokens/s for small models. Fine for laptops, dev environments and low-traffic tools. Poor for many concurrent users. Apple Silicon is a good developer machine because of its fast unified memory.

**In short:** VRAM = weights + KV cache + overhead. Decode speed is limited by memory bandwidth, not compute.

## Quantization

**Analogy.** Quantization is saving a photo at lower quality. The file shrinks and loads faster; you lose a little detail.

| Method | What it is | Runs on | Notes |
|---|---|---|---|
| GPTQ | Post-training weight-only quantization, usually 4-bit | GPU engines like vLLM | Mature, many ready checkpoints |
| AWQ | 4-bit that protects the weights that matter most for activations | GPU engines like vLLM | Often better quality than naive 4-bit |
| GGUF | A file format from llama.cpp with many schemes (Q8_0, Q5_K_M, Q4_K_M) | llama.cpp, Ollama; CPU, Apple, GPU | Name encodes bit width; Q4_K_M is a common default |
| FP8 | 8-bit floating point for weights, optionally activations and KV cache | GPUs with FP8 hardware | Near-FP16 quality for most models |
| INT8 | 8-bit integer | Broad support | Safe default without FP8 hardware |

Quality trade-offs, in plain terms:

- 8-bit usually costs very little. It is the safe first step.
- 4-bit often costs a small but measurable drop. Big models tolerate it better than small ones. A 70B at 4-bit usually beats a 13B at FP16.
- Below 4 bits, quality falls faster.
- Tool calling, exact JSON, math, code and non-English text are the most sensitive.

**Example of how to decide.** Run the FP16 model and the INT4 model on your 200-case eval set. If the scores are 88 and 87 percent, ship INT4 and enjoy 4x smaller weights. If 88 and 79, try INT8 or FP8 instead. Public leaderboards do not answer this; your eval set does.

Prefer quantized checkpoints from the model's authors or well-known organisations, and pin the revision.

**In short:** fewer bits means a smaller, faster model with a small, task-dependent quality loss. Always test on your own evals.

## Inference engine internals

An inference engine turns "weights plus requests" into tokens efficiently. Knowing the internals tells you which flag to turn when something is slow.

### Prefill and decode

**Analogy.** Prefill is reading the whole question before answering: fast, done all at once. Decode is writing the answer one word at a time: slow, each word needs the previous one.

```mermaid
sequenceDiagram
    participant U as User request
    participant E as Engine
    participant G as GPU
    U->>E: Prompt (1,500 tokens)
    E->>G: Prefill: all prompt tokens in parallel
    G-->>E: KV cache built, first token ready
    E-->>U: First token (TTFT ends)
    loop Decode, one token per step
        E->>G: Read weights and KV cache
        G-->>E: Next token, KV appended
        E-->>U: Stream token
    end
```

- **TTFT** (time to first token) is queueing plus prefill. Long prompts raise it.
- **ITL** (inter-token latency, also called TPOT) is the time between streamed tokens. Many busy sequences raise it.

### KV cache

Without a cache, producing token 500 would recompute keys and values for all 499 earlier tokens. The cache stores them, so each step computes only the new token. The price is memory, as we computed above.

### PagedAttention

**Analogy.** Old engines reserved a whole bookshelf for each reader, sized for the longest possible book. Most shelves sat mostly empty. PagedAttention hands out one small shelf at a time, as needed.

Technically, vLLM stores the KV cache in small fixed-size blocks mapped through a block table, like virtual memory pages. Waste drops to a small fraction, so many more sequences fit. Blocks can also be shared, which makes prefix caching cheap.

Example: a request that stops at 200 tokens used to reserve space for 8,000 tokens: 8,000 x 128 KiB = about 1 GiB. With paging it holds about 200 x 128 KiB = 25 MiB plus a partly filled last block.

### Continuous batching

**Bad vs good.** Static batching is a bus that waits until everyone reaches the last stop before anyone new boards. Continuous batching lets a new passenger take a seat the moment someone gets off.

The engine schedules one decoding step at a time. When a sequence finishes, a waiting request takes its slot on the next step. The GPU stays full. This is the main reason an engine beats a simple `model.generate` loop by a large factor.

If KV blocks run out, the engine **preempts** some sequences (evicts and recomputes them later), which hurts latency. Watch `vllm:num_preemptions`.

### Prefix caching

Many requests start with identical tokens: system prompt, tool definitions, few-shot examples. Prefix caching keeps the KV blocks for those prefixes and skips their prefill.

**Bad vs good** for the support assistant:

```text
Bad  (changes every request, nothing cached):
  [2025-03-14 09:12:07] You are the Brightwell Goods support assistant... (2,000 tokens)

Good (stable prefix first, volatile part last):
  You are the Brightwell Goods support assistant... (2,000 tokens)
  [2025-03-14 09:12:07] Customer: where is my order?
```

With the good layout, only the few new tokens at the end are prefilled. The shared part must be identical token for token and come first. Same discipline as provider prompt caching (lesson 13).

### Chunked prefill

A 30,000-token prompt can hog the GPU for one long step and freeze everyone else's decoding (an ITL spike). Chunked prefill splits long prefills into pieces mixed into the same steps as decode. Everyone keeps moving, at a small cost to the long request's TTFT. Recent vLLM versions enable it by default for most setups; check the docs for your version.

### Speculative decoding

Decode leaves compute idle because it waits on memory. So a cheap **drafter** (a small model or lookup) guesses several next tokens, and the big model checks all of them in one pass, keeping the correct prefix.

Example: the drafter proposes 4 tokens, the big model accepts 3 and replaces the 4th. You got 4 tokens for the price of about one big step. The output is the same as normal decoding. Gains are high for predictable text (code edits, extraction) and at low concurrency; smaller when the GPU is already saturated. Watch the `vllm:spec_decode_*` metrics.

**In short:** prefill is compute-bound, decode is bandwidth-bound. Batching, paged KV memory and prefix caching are what make engines fast.

## vLLM in depth

vLLM is the most widely used open-source engine for serving LLMs on GPUs. Flags and defaults change between releases, so treat the commands here as correct for the time of writing and check `vllm serve --help` for your version.

### Install

vLLM needs Linux, a supported GPU and matching CUDA drivers. The docs recommend `uv`:

```bash
uv venv --python 3.12 --seed --managed-python
source .venv/bin/activate
uv pip install vllm --torch-backend=auto
vllm download-kernels      # run after every install or upgrade (per the docs)
vllm --version
```

Plain `pip install vllm` also works but may need an extra index URL for your CUDA variant; follow the installation page for your GPU. Pin the version in production. On a laptop without NVIDIA, use Ollama or llama.cpp.

### The smallest possible server

```bash
vllm serve Qwen/Qwen3-0.6B
```

That downloads the model on first start, then listens on port 8000. Check it:

```bash
curl localhost:8000/v1/models
```

```text
{"object":"list","data":[{"id":"Qwen/Qwen3-0.6B", ...}]}
```

Now add the flags that matter. Each one below has a before and after.

### Flag walk-through

**`--max-model-len`** caps tokens (prompt plus output) per request.

- Before: default is the model's full context, say 131,072 tokens. One maximum sequence needs 131,072 x 128 KiB = 16 GiB of KV cache. On a small GPU the server may refuse to start.
- After: `--max-model-len 8192`. One maximum sequence needs 1 GiB, so far more sequences fit.
- Use: set it to the longest context you really need.

**`--gpu-memory-utilization`** is the fraction of each GPU vLLM may use (weights + cache + activations).

- Before: 0.90 on an 80 GB card gives 72 GB.
- After: `0.95` gives 76 GB, about 4 GB more cache (about 32,000 more tokens at 128 KiB). But if another process shares the GPU, you risk out-of-memory.
- Use: raise slowly; leave headroom on shared GPUs.

**`--tensor-parallel-size`** shards the model over GPUs.

- Before: 70B FP16 on one 80 GB GPU fails (140 GB of weights).
- After: `--tensor-parallel-size 4` puts 35 GB per GPU and it starts.

**`--quantization`** names the checkpoint's quantization (`awq`, `gptq`, `fp8`, and others). It is often auto-detected.

- Before: 8B FP16 uses 16 GB of weights.
- After: an AWQ 4-bit checkpoint uses about 4 to 5 GB, leaving about 11 GB more for KV cache.

**`--enable-prefix-caching`** reuses KV blocks for repeated prefixes. Recent versions enable it by default; confirm for yours.

- Before: every request prefills the full 2,000-token system prompt.
- After: repeated requests prefill only the new tokens, so TTFT drops sharply for prompt-heavy workloads.

Other useful flags:

| Flag | Meaning |
|---|---|
| `--served-model-name` | The name clients must send. Set a stable name like `support-llm` |
| `--api-key` | Require a bearer token. Always set outside localhost |
| `--max-num-seqs` | Cap on concurrent sequences per step (raise for throughput, lower for latency) |
| `--dtype` | Compute type (`auto`, `bfloat16`, `float16`) |
| `--enable-lora`, `--lora-modules` | Serve LoRA adapters (see below) |

A production-style command putting it together:

```bash
vllm serve Qwen/Qwen3-8B \
  --served-model-name support-llm \
  --max-model-len 8192 \
  --gpu-memory-utilization 0.90 \
  --enable-prefix-caching \
  --api-key "$VLLM_API_KEY"
```

Note: `/health` is not protected by `--api-key` (per the docs), which is convenient for probes. Do not expose it publicly anyway.

### Tool calling needs extra flags

For `tools=[...]` to work, the server must know how to parse the model's tool-call format. You need `--enable-auto-tool-choice` plus a parser matching the model family:

```bash
# Qwen2.5 and Hermes-format models
vllm serve <model> --enable-auto-tool-choice --tool-call-parser hermes

# Llama 3.1/3.2/4 (JSON tool calls); some models also need a chat template
vllm serve meta-llama/Llama-3.1-8B-Instruct \
  --enable-auto-tool-choice --tool-call-parser llama3_json \
  --chat-template examples/tool_chat_template_llama3.1_json.jinja
```

Other parsers listed in the docs include `mistral`, `pythonic`, `deepseek_v3`, `granite` and `qwen3_xml`. Read the tool-calling page and the model card for your model, because the parser must match.

### Common startup failures

| Symptom | Likely cause | Fix |
|---|---|---|
| Out of memory while loading | Weights do not fit | Quantized checkpoint, more GPUs, smaller model |
| Complaint that the KV cache cannot hold one full sequence | `--max-model-len` too large for the memory left | Lower `--max-model-len` or raise memory utilisation |
| Hangs on multi-GPU start | Missing shared memory or IPC, or GPUs cannot talk | `--ipc=host` in Docker, check NCCL and interconnect |
| 401 downloading a model | Gated model | Set `HF_TOKEN`, accept the licence on the model page |

### Calling the OpenAI-compatible server

vLLM exposes `/v1/chat/completions`, `/v1/completions`, `/v1/models`, `/v1/embeddings` (for embedding models), `/health` and Prometheus `/metrics`. Because it speaks the OpenAI protocol, lesson 04's client works by changing the base URL.

The minimal call:

```python
import os
from openai import OpenAI

client = OpenAI(
    base_url=os.environ.get("LLM_BASE_URL", "http://localhost:8000/v1"),
    api_key=os.environ.get("LLM_API_KEY", "not-needed-locally"),
)
MODEL = os.environ.get("LLM_MODEL", "support-llm")  # must match --served-model-name

r = client.chat.completions.create(
    model=MODEL,
    messages=[{"role": "user", "content": "What is your return window for unopened items?"}],
    max_tokens=100,
)
print(r.choices[0].message.content)
```

Output (text will vary):

```text
Unopened items can usually be returned within 30 days of delivery...
```

Add `stream=True` and iterate chunks to stream, exactly as in lesson 04. Differences from a hosted API to expect:

- The model name is whatever you served.
- Some fields and features differ, and vLLM-only options go in `extra_body`.
- Small models follow instructions and tool schemas less reliably. Re-run your evals.

### Offline batch inference

When you do not need HTTP (nightly classification of ten thousand tickets, dataset generation, evals), use the `LLM` class. It batches internally and saturates the GPU.

```python
from vllm import LLM, SamplingParams

tickets = [
    "My package arrived damaged and I want a refund.",
    "How do I change the delivery address for order 4821?",
    "Do you ship to Canada?",
]
prompts = [
    f"Classify the ticket as one of: refund, shipping, other.\nTicket: {t}\nLabel:"
    for t in tickets
]

llm = LLM(model="Qwen/Qwen3-0.6B", max_model_len=4096, gpu_memory_utilization=0.85)
params = SamplingParams(temperature=0.0, max_tokens=16)

for ticket, out in zip(tickets, llm.generate(prompts, params)):
    print(f"{out.outputs[0].text.strip():10s} <- {ticket}")
```

Expected output shape (a small model may be imperfect):

```text
refund     <- My package arrived damaged and I want a refund.
shipping   <- How do I change the delivery address for order 4821?
shipping   <- Do you ship to Canada?
```

Bad vs good: submitting one prompt per call in a loop wastes the batching. Pass all prompts in one `generate` call. For chat-formatted input use `llm.chat(...)`, which applies the chat template.

### Structured output

**Analogy.** Asking a model "please return JSON" is like asking a person to fill a form neatly. Constrained decoding is a form that physically refuses wrong characters.

At every step the engine masks tokens that would break the schema, so invalid JSON becomes impossible. vLLM supports JSON schema, regex, choice lists and grammars. In recent versions the old `guided_*` request fields were replaced by `structured_outputs`, so check your version.

Example 1, a JSON schema through the standard `response_format`:

```python
import json
import os
from openai import OpenAI
from pydantic import BaseModel

client = OpenAI(base_url=os.environ.get("LLM_BASE_URL", "http://localhost:8000/v1"),
                api_key=os.environ.get("LLM_API_KEY", "x"))
MODEL = os.environ.get("LLM_MODEL", "support-llm")


class Triage(BaseModel):
    category: str
    urgent: bool
    summary: str


resp = client.chat.completions.create(
    model=MODEL,
    messages=[{"role": "user",
               "content": "Triage: 'My card was charged twice for order 991 and I need it fixed today.'"}],
    response_format={"type": "json_schema",
                     "json_schema": {"name": "triage", "schema": Triage.model_json_schema()}},
)
print(Triage.model_validate(json.loads(resp.choices[0].message.content)))
```

```text
category='billing' urgent=True summary='Customer was charged twice for order 991.'
```

Example 2, force one label from a fixed list (vLLM extension via `extra_body`):

```python
label = client.chat.completions.create(
    model=MODEL,
    messages=[{"role": "user", "content": "Sentiment: 'Shipping was slow but support was great.'"}],
    extra_body={"structured_outputs": {"choice": ["positive", "negative", "mixed"]}},
)
print(label.choices[0].message.content)   # always exactly one of the three
```

A schema guarantees syntax and types, not truth. The model can still put a wrong value in a valid field, so validate meaning in code (lessons 03 and 04).

### Serving LoRA adapters

A **LoRA adapter** is a small file (tens to hundreds of MB) of extra weights that specialises a base model. **Analogy:** the base model is a general-purpose employee; each adapter is a thin job-specific handbook. vLLM loads the base once and swaps handbooks per request.

```bash
vllm serve meta-llama/Llama-3.2-3B-Instruct \
  --enable-lora \
  --max-lora-rank 64 \
  --lora-modules support-tone=/models/adapters/support-tone \
                 sql-helper=/models/adapters/sql-helper
```

The client picks the adapter with the `model` field:

```python
client.chat.completions.create(model="support-tone", messages=[...])                         # adapter
client.chat.completions.create(model="meta-llama/Llama-3.2-3B-Instruct", messages=[...])     # base
```

Set `--max-lora-rank` to at least your highest adapter rank, and check `vllm serve --help` for the flag controlling how many adapters stay loaded at once. Runtime loading over HTTP exists (`VLLM_ALLOW_RUNTIME_LORA_UPDATING=True`, then `/v1/load_lora_adapter`), but the docs warn about security risk. Use it only in isolated, trusted environments.

**In short:** `vllm serve` gives you an OpenAI-compatible server in one command. The flags that matter are `--max-model-len`, `--gpu-memory-utilization`, `--tensor-parallel-size`, `--quantization` and `--enable-prefix-caching`.

## Alternatives

| Engine | Strength | Weakness | Use when |
|---|---|---|---|
| vLLM | Broad model support, high throughput, OpenAI-compatible API | Fast-moving flags; GPU-centric | Default for self-hosted GPU serving |
| SGLang | Strong prefix reuse, fast structured generation, agentic programs | Smaller ecosystem | Heavy prefix sharing, multi-call programs |
| TensorRT-LLM | Peak speed on NVIDIA via compiled engines | Build step per model and GPU; NVIDIA only | One fixed model at large scale |
| TGI (Hugging Face) | Mature, integrates with Hugging Face tools | Check current maintenance status | You are deep in the Hugging Face ecosystem |
| llama.cpp | CPU, Apple Silicon, small GPUs; GGUF | Low throughput under concurrency | Edge, laptops |
| Ollama | One-command local models, OpenAI-compatible endpoint | Not built for high-concurrency production | Local development, demos |
| Triton Inference Server | Multi-framework serving, hosts vLLM or TensorRT-LLM backends | More moving parts | One platform for LLM, embedding, reranker, vision models |

Verify feature support (quantization formats, multimodal, tool calling) for your model on your engine before committing. Keep your app on the OpenAI protocol so swapping engines is a config change.

### Ollama for development

Install Ollama, pull a model, and use its OpenAI-compatible endpoint at `http://localhost:11434/v1/` with any non-empty API key:

```python
from openai import OpenAI

client = OpenAI(base_url="http://localhost:11434/v1/", api_key="ollama")  # key is ignored
r = client.chat.completions.create(
    model="gpt-oss:20b",  # any model you pulled; see `ollama list`
    messages=[{"role": "user", "content": "Say this is a test"}],
)
print(r.choices[0].message.content)
```

Workflow: develop on Ollama locally, deploy on vLLM, keep both behind the same base URL and model-name config.

**In short:** vLLM is the default GPU engine, Ollama is for local development, llama.cpp is for CPU and edge.

## Docker and Compose

You need an NVIDIA GPU, the NVIDIA driver and the NVIDIA Container Toolkit on the host.

### One container

```bash
docker run --runtime nvidia --gpus all \
  -v ~/.cache/huggingface:/root/.cache/huggingface \
  --env "HF_TOKEN=$HF_TOKEN" \
  -p 8000:8000 \
  --ipc=host \
  vllm/vllm-openai:latest \
  --model Qwen/Qwen3-0.6B --max-model-len 8192
```

What each part does:

| Part | Why |
|---|---|
| `--runtime nvidia --gpus all` | Gives the container the GPUs |
| `-v ~/.cache/huggingface:...` | Keeps downloaded weights across restarts |
| `--ipc=host` | Shared memory for multi-GPU tensor parallelism (or use `--shm-size`) |
| Everything after the image name | Passed to the server as flags |

In production, pin an exact image tag instead of `latest` so a redeploy cannot silently upgrade the engine.

### Compose

```yaml
# docker-compose.yml
services:
  vllm:
    image: vllm/vllm-openai:latest      # pin an exact tag in production
    command: >
      --model Qwen/Qwen3-0.6B
      --served-model-name support-llm
      --max-model-len 8192
      --gpu-memory-utilization 0.85
    ports: ["8000:8000"]
    ipc: host
    environment:
      HF_TOKEN: ${HF_TOKEN:-}
    volumes:
      - hf-cache:/root/.cache/huggingface
    deploy:
      resources:
        reservations:
          devices:
            - driver: nvidia
              count: all
              capabilities: [gpu]
volumes:
  hf-cache:
```

Run it and test it:

```bash
docker compose up -d
curl localhost:8000/health -o /dev/null -w "%{http_code}\n"
```

```text
200
```

Until the model finishes loading, the health call fails. Add a Compose `healthcheck` with generous `retries` and `start_period` (model loading can take minutes) if other services depend on it. Ollama works similarly: run the `ollama/ollama` image with the GPU enabled, publish port 11434, mount a models volume, then `ollama pull` inside it. Check the Ollama Docker docs for the exact GPU flags on your host.

**In short:** pin image tags, mount a cache volume, use `--ipc=host`, and give health checks time for model loading.

## Kubernetes with GPU nodes

```mermaid
flowchart LR
    C["Clients<br/>AI gateway"] --> SVC["Service<br/>ClusterIP"]
    SVC --> P1["vLLM pod 1<br/>1 GPU"]
    SVC --> P2["vLLM pod 2<br/>1 GPU"]
    P1 --> PVC["Model weights<br/>PVC or object storage"]
    P2 --> PVC
    P1 --> M["/metrics"]
    P2 --> M
    M --> PR["Prometheus"]
    PR --> HPA["Autoscaler<br/>queue depth"]
    HPA --> SVC
    GN["GPU node pool<br/>device plugin<br/>taint: nvidia.com/gpu"] -.hosts.-> P1
    GN -.hosts.-> P2
```

### The seven pieces

1. **GPU nodes with drivers.** Managed Kubernetes offers GPU node images; otherwise install the NVIDIA GPU Operator (driver, container toolkit, device plugin, DCGM exporter).
2. **The NVIDIA device plugin.** It advertises GPUs to the scheduler as `nvidia.com/gpu`. Without it, pods cannot request GPUs.
3. **GPU limits.** GPUs go in `limits`. If you also set a request, it must equal the limit. Counts are whole numbers.
4. **Taints.** Taint GPU nodes so ordinary pods stay off expensive hardware. Model pods add a matching toleration and a node selector.
5. **Model weights.** Do not bake 15 to 140 GB into the image if you can avoid it (options below).
6. **Probes** tuned for slow loading.
7. **Autoscaling** on the right signal.

### Getting weights to the pod

| Approach | How | Pros | Cons |
|---|---|---|---|
| Download at start | Server pulls from Hugging Face into a volume | Simplest | Slow cold start, external dependency, rate limits |
| Shared PVC | Read-only volume pre-populated with weights | Fast start, shared by replicas | Needs suitable storage; throughput matters |
| Init container from object storage | Copies from S3 or similar to local disk | Private, versioned | Copy time on every start |
| Pre-pulled on node | Weights in node image or a node cache | Fastest | Operationally heavy |

For production, mirror weights into your own storage at a pinned revision and record a checksum. Cold starts become predictable, and you do not depend on a public hub at 3 a.m.

### The Deployment, in four pieces

These four pieces form one YAML file; join them in order.

**Piece 1: identity, rollout and placement.** Where the pods run and how updates roll.

```yaml
apiVersion: apps/v1
kind: Deployment
metadata:
  name: vllm-support
spec:
  replicas: 2
  strategy:
    type: RollingUpdate
    rollingUpdate: { maxUnavailable: 0, maxSurge: 1 }   # needs a spare GPU while the new pod loads
  selector:
    matchLabels: { app: vllm-support }
  template:
    metadata:
      labels: { app: vllm-support }
      annotations:
        prometheus.io/scrape: "true"
        prometheus.io/port: "8000"
        prometheus.io/path: "/metrics"
    spec:
      nodeSelector: { workload: gpu-inference }
      tolerations:
        - { key: nvidia.com/gpu, operator: Exists, effect: NoSchedule }
```

If you have exactly N GPUs for N replicas, use `maxUnavailable: 1, maxSurge: 0` and accept reduced capacity during an update.

**Piece 2: the container and its resources.** The server flags and the GPU request.

```yaml
      containers:
        - name: vllm
          image: vllm/vllm-openai:v0.0.0     # placeholder: use the exact tag you tested
          args:
            - --model=/models/qwen3-8b
            - --served-model-name=support-llm
            - --max-model-len=8192
            - --gpu-memory-utilization=0.90
          env:
            - name: VLLM_API_KEY
              valueFrom: { secretKeyRef: { name: vllm-secrets, key: api-key } }
          ports: [{ containerPort: 8000 }]
          resources:
            limits: { nvidia.com/gpu: 1, memory: 32Gi }
            requests: { cpu: "4", memory: 32Gi }
```

For multi-GPU, set `nvidia.com/gpu: 4` and add `--tensor-parallel-size=4`. All GPUs must be on one node.

**Piece 3: probes for slow model loading.** The most common Kubernetes mistake with LLMs is a liveness probe that kills a pod that is still loading.

```yaml
          startupProbe:
            httpGet: { path: /health, port: 8000 }
            periodSeconds: 10
            failureThreshold: 90      # up to 15 minutes to load weights
          readinessProbe:
            httpGet: { path: /health, port: 8000 }
            periodSeconds: 10
          livenessProbe:
            httpGet: { path: /health, port: 8000 }
            periodSeconds: 30
            failureThreshold: 5
```

The startup probe runs first; liveness and readiness start only after it passes. A liveness probe without a startup probe creates a crash loop on slow starts.

**Piece 4: volumes and the Service.**

```yaml
          volumeMounts:
            - { name: models, mountPath: /models, readOnly: true }
            - { name: shm, mountPath: /dev/shm }
      volumes:
        - name: models
          persistentVolumeClaim: { claimName: model-weights }
        - name: shm
          emptyDir: { medium: Memory, sizeLimit: 8Gi }
---
apiVersion: v1
kind: Service
metadata: { name: vllm-support }
spec:
  selector: { app: vllm-support }
  ports: [{ port: 80, targetPort: 8000 }]
```

Apply and check:

```bash
kubectl apply -f vllm.yaml
kubectl get pods -l app=vllm-support -w
```

```text
vllm-support-6d9f...   0/1   Running   0   2m    # loading, not Ready yet
vllm-support-6d9f...   1/1   Running   0   6m    # Ready, receives traffic
```

Also: run behind your AI gateway, add a `NetworkPolicy` so only the gateway can reach port 8000, and mount `/dev/shm` as memory for multi-GPU pods (default container shared memory is tiny).

### Autoscaling

CPU and memory say almost nothing about an LLM server. A GPU at 100 percent can be fine or hopelessly queued. Scale on the signals vLLM exposes:

- `vllm:num_requests_waiting`: queued requests. The best early warning.
- `vllm:kv_cache_usage_perc`: near 1.0 means preemptions are coming.
- TTFT and ITL histograms as SLO signals.

Example rule: scale up when the average of `num_requests_waiting` per pod stays above 4 for 2 minutes. Export to Prometheus and use KEDA or a metrics adapter.

Remember the delays. A new node can take minutes, and model load adds minutes more. Autoscaling reacts over tens of minutes, not seconds, so handle spikes with headroom, queueing, rate limits and degraded modes (lesson 15). Scale down slowly to avoid thrash.

### KServe and KubeRay overview

- **KServe** is a Kubernetes-native serving layer. You declare an `InferenceService` and it handles routing, autoscaling and canary rollouts, with a Hugging Face and vLLM-based runtime for LLMs. It suits platform teams serving many models. It adds components, and its LLM features change quickly, so check the current docs.
- **KubeRay** runs Ray clusters on Kubernetes. Ray Serve can host vLLM with multi-node serving, multi-model pipelines and batch jobs.
- For "a few replicas behind a Service", the plain Deployment above is easier to debug. Adopt either when you have enough models and teams to justify a platform.

Scale-to-zero is tempting, but with multi-minute cold starts it suits only batch or rarely used internal models.

**In short:** GPU pods need the device plugin, `nvidia.com/gpu` limits, taints, a startup probe, and autoscaling on queue depth rather than CPU.

## AWS options

| Option | What it is | Fits when | Watch out for |
|---|---|---|---|
| Bedrock | Managed API for hosted models, with IAM and VPC endpoints | No GPU ops, data stays in AWS | Catalogue and regions vary; per-token pricing; limited weight control |
| SageMaker endpoints | Managed hosting for your own model containers | Managed deploys without running Kubernetes | Costlier than raw instances; cold starts |
| EC2 GPU instances | Plain VMs with GPUs | One or two nodes, full control | You own patching, scaling and recovery; capacity can be tight |
| EKS with GPU nodes | Kubernetes with the manifests above | You already run Kubernetes and many services | Node and driver management; GPU quota |
| Inferentia and Trainium (Neuron) | AWS custom accelerators | Cost optimisation at scale | Needs the Neuron toolchain and supported models |

Practical advice:

- Request GPU quota early; approval can take days.
- GPU capacity may exist in one zone and not another, so test your zone plan.
- Use Spot instances only for batch or for replicas behind an on-demand fallback. A reclaim gives about two minutes of notice and a model load takes longer.
- If the goal is "private, in my AWS account, no ops", look at Bedrock first.
- Get prices from the AWS pricing pages; they vary by region and change.

**In short:** Bedrock for no ops, SageMaker for managed hosting, EC2 or EKS for control. Request GPU quota early.

## Benchmarking

You do not know your capacity until you measure it.

| Metric | Meaning | Why it matters |
|---|---|---|
| TTFT | Request sent to first streamed token | What users feel as "it started". Queueing plus prefill |
| ITL / TPOT | Time between output tokens | Streaming smoothness: 20 to 50 ms feels fast, over 100 ms feels laggy |
| End-to-end latency | Request to last token | Matters for non-streaming and agents |
| Output tokens/s | All output tokens per second, all requests | GPU cost efficiency |
| Requests/s | Completed requests per second | Capacity in user terms |
| Error rate | Failed or rejected requests | The real SLO |

Report percentiles (p50, p95, p99), not averages. Users complain about the tail.

### The concurrency sweep

At concurrency 1, latency is best and throughput is low. As you add concurrent requests, throughput rises (batching) until the GPU saturates. After that, latency climbs with no extra throughput.

Example of reading a sweep (illustrative):

| Concurrency | Tokens/s | p95 TTFT | p95 ITL | Verdict |
|---|---|---|---|---|
| 1 | 84 | 48 ms | 13 ms | Underused |
| 16 | 980 | 140 ms | 21 ms | Good |
| 32 | 1,150 | 400 ms | 38 ms | The knee: still within SLO |
| 64 | 1,220 | 2,100 ms | 75 ms | Saturated: latency up, throughput flat |

If your SLO is p95 TTFT under 1 s and ITL under 60 ms, the operating point is about 32 to 40 concurrent requests per GPU. Use a realistic workload: your real prompt length distribution (including the shared system prompt), real output lengths, streaming on. A test with 20-token prompts proves nothing for a RAG system sending 6,000-token prompts.

### The built-in tool

vLLM ships a benchmark client. Start a server, then in another terminal:

```bash
vllm bench serve \
  --backend vllm \
  --model Qwen/Qwen3-0.6B \
  --endpoint /v1/completions \
  --dataset-name random \
  --random-input-len 512 \
  --num-prompts 100 \
  --max-concurrency 10
```

It reports request throughput, output tokens/s, and TTFT, TPOT and ITL (mean, median, p99). The docs warn that repeated runs on one server can reuse prefix-cache entries and inflate results, so vary `--seed` or restart between runs. Check `vllm bench serve --help` for your version.

### Our own load-test script, in four pieces

The built-in tool is great for standard datasets. Your own script lets you replay your real prompts. Join the pieces into `loadtest.py`.

**Piece 1: imports, a realistic prompt, and a percentile helper.**

```python
import argparse
import asyncio
import os
import time

from openai import AsyncOpenAI

SYSTEM = "You are a support assistant for an online store. Answer concisely and politely. " * 20
QUESTIONS = [
    "How do I return an item I bought last week?",
    "My order has not arrived after ten days. What are my options?",
    "Can I change the shipping address after placing an order?",
    "Explain your warranty policy for electronics in detail.",
]


def pct(values: list[float], p: float) -> float:
    if not values:
        return float("nan")
    s = sorted(values)
    return s[min(len(s) - 1, int(round(p / 100 * (len(s) - 1))))]
```

`pct(values, 95)` returns the 95th percentile: sort the values and pick the one 95 percent of the way along.

**Piece 2: send one streaming request and time it.** TTFT is the delay to the first chunk. ITL is each gap between chunks.

```python
async def one_request(client, model, i, max_tokens):
    start = time.perf_counter()
    first, last, gaps, chunks = None, start, [], 0
    try:
        stream = await client.chat.completions.create(
            model=model,
            messages=[{"role": "system", "content": SYSTEM},
                      {"role": "user", "content": QUESTIONS[i % len(QUESTIONS)]}],
            max_tokens=max_tokens, temperature=0.7, stream=True,
        )
        async for chunk in stream:
            if not chunk.choices or not chunk.choices[0].delta.content:
                continue
            now = time.perf_counter()
            if first is None:
                first = now - start
            else:
                gaps.append(now - last)
            last = now
            chunks += 1
    except Exception as exc:  # a load test should count failures, not crash
        print(f"request {i} failed: {type(exc).__name__}: {exc}")
        return None
    return None if first is None else (first, gaps, time.perf_counter() - start, chunks)
```

It returns `(ttft, gaps, total_time, chunk_count)`, or `None` on error. Streamed chunks approximate tokens (usually one token per chunk, not guaranteed).

**Piece 3: run many requests at a fixed concurrency and print one summary line.** A semaphore caps how many are in flight.

```python
async def run_level(client, model, concurrency, n_requests, max_tokens):
    sem = asyncio.Semaphore(concurrency)

    async def guarded(i):
        async with sem:
            return await one_request(client, model, i, max_tokens)

    t0 = time.perf_counter()
    results = await asyncio.gather(*(guarded(i) for i in range(n_requests)))
    wall = time.perf_counter() - t0
    ok = [r for r in results if r]
    ttfts = [r[0] for r in ok]
    itls = [g for r in ok for g in r[1]]
    chunks = sum(r[3] for r in ok)
    print(f"c={concurrency:<3d} ok={len(ok)}/{n_requests} req/s={len(ok) / wall:5.2f} "
          f"tok/s~{chunks / wall:7.1f} "
          f"TTFT p50={pct(ttfts, 50) * 1000:5.0f}ms p95={pct(ttfts, 95) * 1000:5.0f}ms "
          f"ITL p50={pct(itls, 50) * 1000:4.1f}ms p95={pct(itls, 95) * 1000:4.1f}ms")
```

**Piece 4: the command line and the sweep.** One warm-up request first, because the first call includes warm-up effects.

```python
async def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--base-url", default=os.environ.get("LLM_BASE_URL", "http://localhost:8000/v1"))
    ap.add_argument("--model", default=os.environ.get("LLM_MODEL", "support-llm"))
    ap.add_argument("--levels", type=int, nargs="+", default=[1, 4, 16, 32])
    ap.add_argument("--requests", type=int, default=64)
    ap.add_argument("--max-tokens", type=int, default=200)
    args = ap.parse_args()

    client = AsyncOpenAI(base_url=args.base_url, api_key=os.environ.get("LLM_API_KEY", "x"), timeout=300)
    await one_request(client, args.model, 0, 16)   # warm-up
    for level in args.levels:
        await run_level(client, args.model, level, args.requests, args.max_tokens)


if __name__ == "__main__":
    asyncio.run(main())
```

Run it and expect lines like this (numbers are illustrative, not a benchmark):

```bash
python loadtest.py --levels 1 4 16 32 64
```

```text
c=1   ok=64/64 req/s= 0.42 tok/s~   84.0 TTFT p50=   35ms p95=   48ms ITL p50=11.8ms p95=13.0ms
c=16  ok=64/64 req/s= 4.90 tok/s~  980.0 TTFT p50=   60ms p95=  140ms ITL p50=14.5ms p95=21.0ms
c=64  ok=64/64 req/s= 6.10 tok/s~ 1220.0 TTFT p50=  900ms p95= 2100ms ITL p50=40.0ms p95=75.0ms
```

Run the generator on a different machine than the server so it does not steal CPU, and repeat runs. For exact token counts, request `stream_options={"include_usage": True}` and read the last chunk's usage.

**In short:** measure TTFT and ITL percentiles across a concurrency sweep with a realistic workload, then read the knee.

## Capacity planning: a numbered walk-through

Goal: size the GPUs for the support assistant. All inputs are assumptions; replace them with measurements.

**Inputs**

- 200,000 conversations a month, 4 turns each, so 800,000 model calls a month.
- Peak is 5 times average.
- Prompt 2,500 tokens, output 250 tokens.
- SLO: p95 TTFT under 1.5 s, p95 ITL under 60 ms, p95 end-to-end under 15 s.

**Steps**

1. **Average rate.** 800,000 / (30 x 24 x 3,600 s) = about 0.31 requests/s.
2. **Peak rate.** 0.31 x 5 = about 1.5 requests/s. (Use real hourly curves when you have them; peaks are often sharper.)
3. **Concurrency (Little's law).** In-flight requests = arrival rate x latency = 1.5 x 8 s = 12. Add burst headroom: plan for 30.
4. **Token rates at peak.** Output: 1.5 x 250 = 375 tokens/s. Prompt: 1.5 x 2,500 = 3,750 tokens/s (much less with prefix caching).
5. **Compare with the benchmark.** Suppose one GPU meets the SLO at concurrency 32 and gives 1,200 output tokens/s. Needed for throughput: 375 / 1,200 = 0.31 GPU. Needed for concurrency: 30 / 32 = 0.94 GPU. So one GPU covers the peak.
6. **Add redundancy.** Minimum 2 replicas: one can fail or restart, and rolling updates need spare capacity. Check: can one replica carry peak alone? 375 < 1,200 tokens/s, yes.
7. **KV memory check.** At concurrency 32 and 2,750 tokens per sequence: 88,000 tokens x 128 KiB = about 11 GiB. Fits next to the weights on a 40 or 80 GB GPU.
8. **Cost check.** Two GPUs run all month and are idle most of the time. For 800,000 calls (2 billion input and 200 million output tokens), compare with the API using the current price sheet and cached-input discount. At this volume an API is likely cheaper unless privacy forces self-hosting. At 50 times the traffic, the same two GPUs are about 50 percent busy and the answer flips.
9. **Safety checks.** Load test at 2x peak. Define behaviour when the queue grows (reject with 429, or fall back to a hosted API). Alert if `vllm:num_requests_waiting` stays above 0 for a minute.

**In short:** capacity = peak load divided by measured throughput at SLO, then add redundancy and compare cost with an API.

## Fine-tuning overview

**Fine-tuning** changes model weights using your examples. Reach for it last, after prompting, retrieval and tools, because it is slower to iterate and harder to evaluate.

### When it makes sense (with examples)

| Situation | Example | Fine-tune? |
|---|---|---|
| Consistent format or tone prompting cannot reach | Replies must follow a strict brand voice | Yes, maybe |
| Teach a narrow task to a small model | Ticket triage on a 3B model instead of a large one | Yes |
| Up-to-date facts | "What is today's return policy?" | No, use retrieval |
| General hallucinations | Wrong answers on many topics | No, fix retrieval and evals |

### LoRA and QLoRA

Full fine-tuning updates every weight and needs memory for gradients and optimiser state, several times the model size. **LoRA** freezes the base and trains tiny low-rank matrices, typically under 1 percent of the parameters. **QLoRA** loads the frozen base in 4-bit and trains LoRA on top, so larger models fit on one GPU. Typical libraries are Hugging Face `transformers`, `peft`, `trl` and `bitsandbytes`; their APIs change often, so follow their current docs. Some hosted providers offer managed fine-tuning, which avoids GPU work.

### Data preparation, step by step

1. Collect real inputs (with consent and PII handling).
2. Write target outputs using the best available source: an expert, or a stronger model whose output a human reviewed.
3. Format examples with the exact chat template and system prompt you will serve with.
4. Deduplicate, remove contradictions, balance categories, and include refusals and edge cases.
5. Split into train, validation and a held-out test set. Reuse your lesson 11 eval set as the test set.
6. Train, then compare with the un-tuned, prompted baseline on the same test set.

One training example looks like this:

```json
{"messages": [
  {"role": "system", "content": "You are the Brightwell Goods support assistant."},
  {"role": "user", "content": "My blender arrived cracked."},
  {"role": "assistant", "content": "I am sorry about that. I can send a prepaid return label or a replacement. Which would you prefer?"}
]}
```

A few hundred to a few thousand high-quality examples beat tens of thousands of noisy ones for narrow tasks. If the gain over the baseline is small, do not ship the fine-tune.

### Serving the result

Two options: merge the adapter into the base weights and serve it like any model, or keep it separate and serve it with `--enable-lora` (many specialisations on one GPU). Version the adapter with the base model id, data hash and eval scores. Deploy behind the gateway with a canary and a rollback path.

**In short:** fine-tune last, with LoRA or QLoRA on clean data, and prove it beats the prompted baseline.

## GPU monitoring

Two sources:

1. **NVIDIA DCGM exporter** (installed by the GPU Operator) gives GPU-level metrics for Prometheus: utilisation, memory, temperature, power, clocks, and error counters like XID and ECC. It catches hardware problems such as throttling or a GPU dropping off the bus.
2. **vLLM's `/metrics`** gives engine-level metrics:

| Metric | Use |
|---|---|
| `vllm:num_requests_running`, `vllm:num_requests_waiting` | Concurrency, queueing, autoscaling signal |
| `vllm:kv_cache_usage_perc` | Cache pressure; near 1.0 means preemptions |
| `vllm:time_to_first_token_seconds` | TTFT histogram |
| `vllm:inter_token_latency_seconds` | ITL histogram |
| `vllm:e2e_request_latency_seconds` | End-to-end latency |
| `vllm:request_queue_time_seconds` | Time waiting before scheduling |
| `vllm:prompt_tokens`, `vllm:generation_tokens` | Token throughput counters |
| `vllm:prefix_cache_hits`, `vllm:prefix_cache_queries` | Prefix cache hit rate (hits / queries) |
| `vllm:num_preemptions` | Memory pressure events |

Metric names change between versions (older ones used `gpu_cache_usage_perc`), so check the metrics page for your pinned version.

Example alert rules in words:

- Queue waiting above 0 for 2 minutes: scale up or shed load.
- p95 TTFT above SLO for 5 minutes: page.
- KV cache above 90 percent: raise capacity.
- Any DCGM XID error: drain the node.

Feed the same data into the cost dashboards from lesson 13 so "tokens served per GPU-hour" is a number someone looks at weekly.

Security of the serving layer: require an API key, restrict network access, do not expose `/metrics` or runtime LoRA endpoints publicly, verify the provenance of model files (prefer `safetensors`, avoid untrusted pickled weights), and keep the engine patched.

**In short:** watch queue depth, KV cache usage and latency histograms from vLLM, plus DCGM for hardware health.

## Hands-on lab

Goal: serve a small open model in Docker, point lesson 04's client at it, and measure it. Time: 3 to 5 hours.

**Part 1: serve (about 1 hour).**

1. Pick a small instruct model you may legally use and your GPU can hold (0.5B to 3B for small GPUs). No GPU? Use Ollama and a small pulled model.
2. Run the Docker or Compose example with `--served-model-name support-llm`, `--max-model-len 4096` and an API key.
3. Confirm `curl localhost:8000/v1/models` and the `/health` check.

**Part 2: use lesson 04's client unchanged (about 1 hour).** Lesson 04 builds the support assistant's tool loop in `tool_loop_openai.py` with `client = OpenAI()` and `MODEL = os.environ.get("OPENAI_MODEL", ...)`. The `openai` SDK reads `OPENAI_BASE_URL` and `OPENAI_API_KEY` from the environment, so you can redirect it with no code changes:

```bash
export OPENAI_BASE_URL=http://localhost:8000/v1
export OPENAI_API_KEY="$VLLM_API_KEY"
export OPENAI_MODEL=support-llm
python tool_loop_openai.py
```

4. Restart vLLM with tool calling enabled: add `--enable-auto-tool-choice --tool-call-parser <parser for your model>`.
5. Run the lesson 04 order-lookup example. Note whether the small model emits valid tool calls.
6. Run your lesson 04 structured-output (ticket classification) example with a JSON schema through `response_format`, and confirm every output validates.
7. Write down what differed from the hosted API (tool-call reliability, JSON quality, latency).

**Part 3: measure (about 2 hours).**

8. Run `python loadtest.py --levels 1 2 4 8 16 32 64` and save the table.
9. Find the knee for your SLO (for example TTFT under 1 s, ITL under 60 ms).
10. Run once with and once without `--enable-prefix-caching` (a long system prompt shows the difference) and record TTFT at the same concurrency.
11. During a run, `curl localhost:8000/metrics` and note `vllm:num_requests_waiting`, `vllm:kv_cache_usage_perc` and `vllm:num_preemptions`.
12. Write a half-page capacity plan following the walk-through above, using your measured numbers.

**Acceptance criteria**

- Lesson 04's tool loop and classifier run against vLLM with only environment variables changed.
- A results table with at least five concurrency levels and p50 and p95 TTFT and ITL.
- A stated operating point and a replica count for a stated peak, including redundancy.
- A note on at least one behaviour that differed from the hosted API.

**Stretch goals:** repeat on a cloud GPU instance; add a second replica behind Nginx or your gateway and show throughput roughly doubling; compare FP16 and a quantized checkpoint on your eval set and on throughput; add a LoRA adapter selected per request; try the Kubernetes manifest on a real GPU node and watch the startup probe; scrape metrics into Prometheus and Grafana.

## Common mistakes

- **Comparing prices without utilisation.** Fix: compute cost per million tokens at realistic average utilisation, with redundancy and engineering time.
- **Sizing only for weights.** Fix: add KV cache for target concurrency times context, plus overhead, using the per-token formula from `config.json`.
- **Leaving `--max-model-len` at the model maximum.** Fix: set it to what you need; it frees cache for concurrency.
- **Autoscaling on CPU or GPU utilisation.** Fix: scale on queue depth, KV cache usage and latency, and keep warm headroom.
- **No startup probe.** Fix: startup probe with a generous threshold; readiness for traffic.
- **Unrealistic benchmarks.** Fix: replay real prompt lengths, include the system prompt, stream, report p95.
- **`latest` image tags and unpinned model revisions.** Fix: pin both and test upgrades against your evals.
- **Server without authentication.** Fix: API key, network policy, gateway in front, TLS at the edge.
- **Assuming quantized or fine-tuned models are equivalent.** Fix: run evals on every variant before rollout.
- **Ignoring licences.** Fix: record licence and version for each production model and get review for customer-facing use.

## Interview and design questions

- Q: When would you self-host an LLM instead of using an API? A: For a hard privacy requirement, steady high volume that keeps GPUs busy so cost per token beats the API, a fine-tuned small model that meets quality, or a need for pinned versions. Otherwise start with an API. Include redundancy and operations cost in the comparison.
- Q: How much GPU memory does a 70B model need? A: Weights are 140 GB at FP16, 70 GB at INT8 or FP8, about 35 GB at INT4, plus KV cache and overhead. FP16 needs at least two 80 GB GPUs for weights alone and realistically four with tensor parallelism; INT4 can fit one large GPU with a limited cache.
- Q: Why is decode memory-bound and prefill compute-bound? A: Prefill processes many tokens in one pass, so matrix-multiply throughput limits it. Decode makes one token per sequence per step but reads all weights and the KV cache each time, so bandwidth limits it. That is why batching and quantization help decode.
- Q: What does PagedAttention solve? A: It stores the KV cache in small on-demand blocks instead of one maximum-length reservation per sequence, removing waste and fragmentation so more sequences fit, and it enables cheap sharing for prefix caching.
- Q: Explain continuous batching. A: Scheduling per decoding step, so finished sequences leave and waiting requests join immediately. The GPU stays full instead of waiting for a whole static batch.
- Q: p95 TTFT doubled after a prompt change. How do you investigate? A: Check prompt length growth, whether the stable prefix moved (prefix cache hit rate), queue time versus prefill time, KV cache usage and preemptions, and any concurrency or chunked-prefill changes. Reproduce with the load test using the new prompt distribution.
- Q: How do you autoscale vLLM on Kubernetes? A: Expose Prometheus metrics, scale on waiting requests per pod and KV cache usage via KEDA or a metrics adapter, keep minimum replicas for redundancy, scale up early because node plus model load takes minutes, scale down slowly, and use rate limits and fallbacks for shorter spikes.
- Q: Trade-offs of 4-bit quantization? A: About four times smaller weights than FP16, faster decode and more cache room, for a small task-dependent quality loss that is larger on small models and on tool calling, math and code. Validate on your evals and fall back to 8-bit or FP8 if needed.
- Q: How do you serve many tenants with custom behaviour on few GPUs? A: One base model with many LoRA adapters chosen per request, per-tenant routing at the gateway, adapter versioning and per-adapter evals. Avoid runtime adapter loading in untrusted environments.

## Checklist

- [ ] I can state the break-even logic for self-hosting with utilisation and redundancy included.
- [ ] I computed weights plus KV cache memory for my target model and context.
- [ ] I recorded the licence and exact version of each open-weight model I use.
- [ ] I can explain prefill vs decode, KV cache, PagedAttention and continuous batching.
- [ ] I served a model with `vllm serve` (or Ollama) and called it with the `openai` SDK.
- [ ] I ran lesson 04's tool loop and a structured-output call against it.
- [ ] I deployed it in Docker with pinned versions, a cache volume and a health check.
- [ ] I know the Kubernetes pieces: device plugin, GPU limits, taints, weights storage, startup probe, queue-based autoscaling.
- [ ] I ran a concurrency sweep and found the knee for my SLO.
- [ ] I wrote a capacity plan with a redundancy margin and a degraded-mode plan.
- [ ] Authentication, network policy and monitoring (vLLM metrics and DCGM) are in place.

## Next step

You can now run models yourself. The final skill is putting models, retrieval, tools, queues and caches together into a system that stays reliable, safe and affordable at scale. Continue to [AI System Design](/learn/ai/ai-system-design).
