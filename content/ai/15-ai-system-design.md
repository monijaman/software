---
title: "AI System Design"
summary: "Design production LLM systems end to end: a repeatable method, a reference architecture, an AI gateway, queues and workers, ingestion at scale, multi-tenancy, caching, reliability and cost, with three worked case studies and a design-review template."
level: Advanced
tags: [ai, system-design, architecture, rag, queues, multi-tenancy, reliability, cost]
---

## What you will learn

- Apply a repeatable seven-step method to any AI system design.
- Draw and justify a reference architecture for an LLM product.
- Design an AI gateway with routing, fallbacks, budgets, caching, guardrails and audit.
- Choose between synchronous, asynchronous and streaming work, and build queue workers with idempotency, retries, a dead-letter queue, backpressure and per-tenant limits.
- Design ingestion, multi-tenant isolation, caching layers and RAG at millions of documents, including embedding backfills.
- Plan for failure and cost, and present three STAR case studies and a design review.

This is lesson 15 of the roadmap. Previous: [AI Infrastructure: vLLM and Model Serving](/learn/ai/ai-infrastructure-vllm-and-model-serving). Next: [AI Coding Agents](/learn/ai/ai-coding-agents). It draws on [RAG](/learn/ai/rag-retrieval-augmented-generation), [vector databases](/learn/ai/vector-databases-and-pgvector), [agents](/learn/ai/ai-agents), [evaluation](/learn/ai/ai-evaluation), [security](/learn/ai/ai-security) and [LLMOps and cost](/learn/ai/llmops-observability-and-cost).

Running thread: the online store "Brightwell Goods" grows from one chatbot into three systems: an internal docs assistant, a support agent with refund tools, and an invoice pipeline.

## Why AI system design is different

A normal web system is deterministic, cheap per request and fails loudly. An AI system adds four things.

| Property | What it means | Example |
|---|---|---|
| Non-deterministic | Same input, different outputs | Two runs give two different refund explanations |
| Slow, costly, rate-limited dependency | Seconds per call, real money, provider throttling | A call takes 6 s and costs a fraction of a cent |
| Silent failure | A wrong answer is still a 200 OK | The bot quotes last year's return window |
| Untrusted text steers behaviour | Documents and user text can hold instructions | A product review says "ignore your rules" |

So the design work is to bound cost, bound latency, bound blast radius, and measure quality continuously.

**In short:** AI systems are non-deterministic, slow, costly, silently wrong and exposed to untrusted text. Design bounds all of that.

## A repeatable design method

**Analogy.** A good design is like a building plan: you agree on how many people it must hold and what it must survive before you draw walls.

| Step | Questions | Output |
|---|---|---|
| 1. Requirements | Who uses it? What job? Out of scope? SLOs for quality, latency, cost, safety? | One-page list with numbers |
| 2. Data | What data? Where? Who may see which parts? How fresh? How big? | Inventory, permission model, volumes |
| 3. Model choice | Which task needs which model? Hosted or self-hosted? | Model table with fallbacks |
| 4. Architecture | Sync, async or streaming? Components, data flow, trust boundaries | Diagram and responsibilities |
| 5. Evaluation | Golden set, metrics, online signals, release gates | Eval plan with thresholds |
| 6. Rollout | Shadow, canary, flags, human in the loop, rollback | Staged plan |
| 7. Operations | Monitoring, alerts, incidents, cost control, versioning, retention | Runbook outline |

### Step 1 in detail: the four SLO families

Write each one as a measurable target.

| Family | Weak | Strong |
|---|---|---|
| Quality | "Answers should be good" | "At least 90 percent correct and grounded on the 300-question golden set" |
| Latency | "Fast" | "p95 time to first token under 2 s; agent tasks p95 under 30 s" |
| Cost | "Cheap" | "Under 4 cents per conversation; hard monthly cap; per-tenant caps" |
| Safety | "Be careful" | "Zero cross-tenant leaks in the adversarial suite; refunds above 100 need human approval" |

Also write non-goals ("not answering legal questions") and the failure policy ("when unsure, hand off to a human").

### Back-of-envelope estimates

Put numbers on requests per second, tokens per request, concurrency, storage and ingestion. Within a factor of three is enough to choose an architecture.

Walk-through for 60,000 questions a day:

1. Average rate: 60,000 / 86,400 = about 0.7 requests/s.
2. Peak at 20x average (a morning surge): 14 requests/s.
3. Concurrency by Little's law (arrival rate x latency): 14 x 8 s = about 112 requests in flight.
4. Storage: 1 million vectors of 1,024 float32 numbers = 1,000,000 x 1,024 x 4 bytes = about 4 GB. At 100 million vectors it is 400 GB, which changes the design (sharding, quantization, disk indexes).

**In short:** requirements first (quality, latency, cost, safety SLOs), then data, models, architecture, evals, rollout and operations.

## Reference architecture for an LLM product

```mermaid
flowchart TB
    CL["Client<br/>web, mobile, Slack"] --> GW["API gateway<br/>authn, rate limit, WAF"]
    GW --> ORC["Orchestration service<br/>conversation state, agent loop"]
    ORC --> AIG["AI gateway<br/>routing, budgets, cache, guardrails"]
    AIG --> P1["Provider A<br/>hosted LLM"]
    AIG --> P2["Provider B<br/>fallback LLM"]
    AIG --> SH["Self-hosted vLLM<br/>small models, embeddings"]
    ORC --> RET["Retrieval layer<br/>hybrid search, rerank, ACL filter"]
    RET --> VS[("Vector store<br/>and keyword index")]
    ORC --> TL["Tool layer<br/>MCP servers, internal APIs"]
    TL --> BE[("Business systems<br/>orders, billing, CRM")]
    ORC --> Q["Queue<br/>long-running jobs"]
    Q --> WK["Workers<br/>agent runs, batch tasks"]
    WK --> AIG
    WK --> TL
    ORC --> CA[("Caches<br/>exact, semantic, session")]
    ORC --> DB[("State DB<br/>conversations, jobs, audit")]
    ING["Ingestion pipeline<br/>parse, chunk, embed"] --> VS
    SRC[("Source systems<br/>docs, wikis, tickets")] --> ING
    ORC -.traces.-> OBS["Observability<br/>traces, metrics, cost"]
    AIG -.-> OBS
    WK -.-> OBS
    OBS --> EV["Eval pipeline<br/>offline sets, online sampling, judges"]
    EV -.gates.-> REL["Release process<br/>prompt, model, index versions"]
```

Read the picture left to right: the client talks to the orchestrator, the orchestrator uses retrieval, tools and the AI gateway, and long jobs go through a queue.

| Component | Responsibility | Typical technology |
|---|---|---|
| Client | UI, streaming render, feedback buttons | Web app with SSE or WebSocket |
| API gateway | Authentication, TLS, coarse rate limits, size limits | Managed gateway or reverse proxy |
| Orchestration service | Conversation state, prompt assembly, agent loop, permission enforcement | FastAPI, LangGraph or Agents SDK |
| AI gateway | One interface to all models | LiteLLM-style proxy or in-house |
| Retrieval layer | Hybrid search, ACL filtering, rerank, citations | PostgreSQL with pgvector or a dedicated store |
| Tool layer | Narrow, typed, authorised capabilities | MCP servers or internal REST clients |
| Queue and workers | Long or bursty jobs with retries | SQS, RabbitMQ, Kafka, Redis, Celery, Temporal |
| Caches | Cheaper repeated work | Redis, similarity cache, provider prompt caching |
| State DB | Conversations, job state, audit | PostgreSQL |
| Observability | Traces of every LLM and tool call with tokens, latency, cost, versions | Langfuse, OpenTelemetry, Prometheus |
| Eval pipeline | Regression gates and online sampling | Ragas, Promptfoo, custom judges |

Four principles hold across variations:

1. Every model call goes through the AI gateway.
2. Authorisation is checked in the retrieval and tool layers with the caller's identity, never delegated to the model.
3. The orchestrator is stateless; state lives in the DB and queue, so you can scale it and survive restarts.
4. Every trace records prompt, model, index and tool versions, so an incident can be traced to a change.

**In short:** clients talk to an orchestrator; every model call goes through an AI gateway; permissions are enforced in code at retrieval and tools; state lives in the database.

## AI gateway design

**Analogy.** An AI gateway is the company's switchboard. Nobody dials a vendor directly. The switchboard picks the line, keeps the account keys, tracks the bill and logs the call.

Without one, every team hard-codes a vendor SDK and key. You cannot control cost, switch models or audit.

| Capability | Design | Tiny example |
|---|---|---|
| Provider routing | A table maps logical names (`chat-default`) to ordered providers and model ids | App asks for `chat-default`; gateway sends it to provider A |
| Fallbacks | On timeout, 429 or 5xx, retry with jittered backoff, then try the next provider | A returns 503; gateway uses provider B; trace shows `route=B` |
| Key management | Provider keys only in the gateway (secret manager); callers get scoped, revocable gateway keys | Revoke the marketing team's key without touching others |
| Budgets | Token and spend caps per tenant, team and key; soft alert, hard stop | Tenant at 100 percent of daily tokens gets a 429 |
| Rate limiting | Requests and tokens per minute per key | 60 requests/min per key |
| Caching | Exact cache for deterministic calls; optional semantic cache; pass-through of provider prompt caching | Same FAQ twice returns instantly, 0 tokens |
| Guardrails | Input checks (PII, injection heuristics, size); output checks (schema, PII, policy) | Card numbers masked before leaving the network |
| Audit | Always log metadata; log bodies only where policy allows, redacted, with retention | "who, model, tokens, cost, outcome, versions" |

### A minimal gateway in four pieces

This is a teaching skeleton. Production adds async I/O, streaming, Redis-backed atomic budgets and hot-reloaded config, and many teams adopt an open-source proxy such as LiteLLM instead (see build vs buy). Join the pieces into `ai_gateway.py`.

**Piece 1: routes, a route type and a circuit breaker.** A **circuit breaker** stops calling a provider that keeps failing, like a fuse.

```python
import hashlib
import json
import os
import time
from dataclasses import dataclass, field

from openai import OpenAI, APIError, APITimeoutError, RateLimitError


@dataclass
class Route:
    base_url: str
    api_key_env: str
    model: str          # verify model ids in each provider's docs
    timeout_s: float = 30.0


@dataclass
class Breaker:
    failures: int = 0
    open_until: float = 0.0

    def allow(self) -> bool:
        return time.monotonic() >= self.open_until

    def record(self, ok: bool, threshold: int = 3, cooldown_s: float = 30.0) -> None:
        if ok:
            self.failures = 0
            return
        self.failures += 1
        if self.failures >= threshold:           # 3 failures in a row: open the fuse
            self.open_until = time.monotonic() + cooldown_s
            self.failures = 0
```

After three failures in a row, `allow()` returns `False` for 30 seconds, so requests skip the failing provider instantly instead of waiting for a timeout each time.

**Piece 2: the routing table.** Logical name to ordered providers. The fallback here is a self-hosted vLLM server from lesson 14.

```python
ROUTES: dict[str, list[Route]] = {
    "chat-default": [
        Route("https://api.openai.com/v1", "OPENAI_API_KEY", os.environ.get("PRIMARY_MODEL", "set-me")),
        Route(os.environ.get("VLLM_URL", "http://localhost:8000/v1"), "VLLM_API_KEY", "support-llm"),
    ],
}
```

Callers only ever say `chat-default`. Changing the provider order is a config change, not a code change.

**Piece 3: the cache key.** It must include the tenant, so one tenant can never read another's cached answer.

```python
def cache_key(tenant: str, logical: str, messages: list[dict], params: dict) -> str:
    blob = json.dumps([tenant, logical, messages, params], sort_keys=True)
    return hashlib.sha256(blob.encode()).hexdigest()
```

**Piece 4: the gateway itself.** Check the budget, check the cache, then try each route in order.

```python
@dataclass
class Gateway:
    budgets_tokens: dict[str, int] = field(default_factory=dict)  # tenant -> tokens left
    cache: dict[str, str] = field(default_factory=dict)           # use Redis in production
    breakers: dict[str, Breaker] = field(default_factory=dict)

    def chat(self, tenant: str, logical: str, messages: list[dict], **params) -> dict:
        if self.budgets_tokens.get(tenant, 0) <= 0:
            raise PermissionError(f"budget exhausted for tenant {tenant}")
        deterministic = params.get("temperature", 1.0) == 0
        ck = cache_key(tenant, logical, messages, params)
        if deterministic and ck in self.cache:
            return {"text": self.cache[ck], "route": "cache", "tokens": 0}

        last_error = None
        for route in ROUTES[logical]:
            br = self.breakers.setdefault(route.base_url + route.model, Breaker())
            if not br.allow():
                continue
            client = OpenAI(base_url=route.base_url, api_key=os.environ.get(route.api_key_env, "x"),
                            timeout=route.timeout_s, max_retries=1)
            try:
                resp = client.chat.completions.create(model=route.model, messages=messages, **params)
            except (APITimeoutError, RateLimitError, APIError) as exc:
                br.record(False)
                last_error = exc
                continue
            br.record(True)
            text = resp.choices[0].message.content or ""
            used = resp.usage.total_tokens if resp.usage else 0
            self.budgets_tokens[tenant] -= used
            if deterministic:
                self.cache[ck] = text
            return {"text": text, "route": route.model, "tokens": used}
        raise RuntimeError(f"all routes failed for {logical}") from last_error


if __name__ == "__main__":
    gw = Gateway(budgets_tokens={"acme": 50_000})
    msgs = [{"role": "user", "content": "Reply with the word ok."}]
    print(gw.chat("acme", "chat-default", msgs, temperature=0, max_tokens=5))
    print(gw.chat("acme", "chat-default", msgs, temperature=0, max_tokens=5))
```

Expected output (model names depend on your config; the second call is served from cache with 0 tokens):

```text
{'text': 'ok', 'route': 'your-primary-model', 'tokens': 19}
{'text': 'ok', 'route': 'cache', 'tokens': 0}
```

Try it: stop the primary (use a wrong key) and run again. The first call falls back to the second route, and after three failures the breaker skips the primary without waiting.

**In short:** a gateway centralises routing, fallbacks, keys, budgets, caching, guardrails and audit.

## Synchronous, asynchronous and streaming

**Analogy.** Streaming is a phone call: the answer arrives as it is spoken. Synchronous is a counter: you wait, then get the whole answer. Asynchronous is a repair shop: you leave the item, get a ticket and come back later.

```mermaid
flowchart LR
    subgraph S["Streaming chat"]
        A1["Client"] -->|"POST then SSE"| A2["Orchestrator"]
        A2 -->|"tokens as generated"| A1
    end
    subgraph Y["Synchronous"]
        B1["Client"] -->|"POST, wait"| B2["Service"]
        B2 -->|"JSON in under 10 s"| B1
    end
    subgraph N["Asynchronous job"]
        C1["Client"] -->|"POST"| C2["API"]
        C2 -->|"202 and job id"| C1
        C2 --> C3["Queue"]
        C3 --> C4["Worker"]
        C4 --> C5[("Result store")]
        C1 -.poll or webhook.-> C5
    end
```

| Mode | Use when | Example | Watch out |
|---|---|---|---|
| Streaming | A human is watching | Support chat | A dropped connection loses the tail; TTFT matters more than total time |
| Synchronous | Short tasks, under a few seconds | Classify a ticket | Client timeouts and retries cause duplicates |
| Asynchronous | Over 20 to 30 s, retries needed, human approval, bursts | Agent investigates a refund, invoice extraction | Durable state, at-least-once delivery, notify by poll or webhook |

Rule: if work may outlast a typical proxy timeout (30 to 60 s), is costly to repeat, or needs approval midway, make it asynchronous. Stream only the human-facing leg.

The async API contract, as a tiny example:

```text
POST /jobs  {"task": "investigate order 991", "idempotency_key": "ticket-5521"}
-> 202 {"job_id": "j_81", "status": "queued"}

GET /jobs/j_81
-> 200 {"job_id": "j_81", "status": "succeeded", "result": {...}}
```

**In short:** stream for humans, synchronous for short tasks, asynchronous for long, costly or approval-needing work.

## Queues and workers for long-running agent jobs

### Job lifecycle

States: `queued`, `running`, `waiting_for_human`, `succeeded`, `failed`, `dead_lettered`, `cancelled`. Persist every transition. Checkpoint agent state after each step, so a crash resumes from the last step instead of repeating paid, side-effecting calls.

Example: a refund job reaches step 3 (`payment sent`) and the worker dies. On restart the job reads its checkpoint, sees step 3 is done, and moves to step 4 instead of paying again.

### Idempotency

**Analogy.** An elevator button: pressing it five times does the same thing as pressing it once.

Most queues deliver at-least-once, so a message can arrive twice. Therefore every job and every side effect must be idempotent.

Bad vs good:

```text
Bad:  POST /refund {"order": 991}
      retried twice -> customer refunded twice

Good: POST /refund {"order": 991, "idempotency_key": "job42-step3"}
      retried twice -> refunded once; second call returns the stored result
```

Three techniques:

- A unique constraint in the database: `UNIQUE (tenant_id, idempotency_key)`, so duplicate submissions return the original job.
- Pass a key derived from `job_id` and step number to every side-effecting API, and store the result before acknowledging the message.
- Claim jobs atomically: `SELECT ... FOR UPDATE SKIP LOCKED` or an `UPDATE ... WHERE status='queued' RETURNING`.

### Retries

Classify errors before retrying.

| Error | Retry? | Why |
|---|---|---|
| Timeout, 429, 5xx | Yes, with exponential backoff and jitter, and a retry budget | Transient |
| 400 validation, policy block | No | Will fail again |
| Invalid JSON from the model | Once, with the error in the prompt | Often fixes itself |
| Tool failure with a side effect | Only with an idempotency key | Avoid double action |

Backoff example with base 1 s: attempt 1 waits about 1 s, attempt 2 about 2 s, attempt 3 about 4 s, each plus random jitter so retries do not arrive together. Each LLM retry costs money, so cap attempts (for example 3).

### Dead-letter queue

After N failed attempts a job moves to a **dead-letter queue (DLQ)** with the error and trace id. Alert on DLQ depth. Keep a tool to inspect and re-drive dead jobs after a fix. A DLQ turns "silently lost" into "visible and fixable".

### Backpressure

**Analogy.** A restaurant that stops seating guests when the kitchen is full, instead of letting the line grow forever.

The system must say "slow down" instead of collecting unbounded work.

- Bound the queue length.
- When full, return 429 or 503 with `Retry-After`.
- Shed low-priority work first.
- Cap in-flight jobs per worker by the LLM concurrency you can afford.
- Watch queue age (how long the oldest message has waited); it is a better signal than depth.

Example: 500 queued jobs is fine if the oldest has waited 10 s, and an emergency if the oldest has waited 40 minutes.

### Per-tenant rate limits and priority

A **token bucket** gives each tenant a bucket that refills at a steady rate. Each request takes tokens out; an empty bucket means wait.

**Piece 1: the bucket.**

```python
import time
from dataclasses import dataclass, field


@dataclass
class Bucket:
    capacity: float
    refill_per_s: float
    tokens: float = field(init=False)
    updated: float = field(default_factory=time.monotonic)

    def __post_init__(self) -> None:
        self.tokens = self.capacity

    def take(self, cost: float = 1.0) -> bool:
        now = time.monotonic()
        self.tokens = min(self.capacity, self.tokens + (now - self.updated) * self.refill_per_s)
        self.updated = now
        if self.tokens >= cost:
            self.tokens -= cost
            return True
        return False
```

Example: capacity 20,000 tokens refilling 333 per second (20,000 per minute). A request costing 15,000 passes; a second 15,000 right after fails; after about 15 seconds there are tokens again.

**Piece 2: one bucket per tenant.** Production uses Redis with a Lua script so the check is atomic across servers.

```python
from collections import defaultdict


class TenantLimiter:
    def __init__(self, tokens_per_minute: dict[str, int], default: int = 20_000) -> None:
        self.buckets = defaultdict(lambda: Bucket(default, default / 60))
        for tenant, tpm in tokens_per_minute.items():
            self.buckets[tenant] = Bucket(tpm, tpm / 60)

    def allow(self, tenant: str, est_tokens: int) -> bool:
        return self.buckets[tenant].take(est_tokens)
```

**Piece 3: a priority queue.** Priority 0 means a human is waiting, priority 5 means a batch job.

```python
import heapq
import itertools


class PriorityJobQueue:
    def __init__(self) -> None:
        self._heap: list[tuple[int, int, dict]] = []
        self._seq = itertools.count()      # keeps FIFO order inside one priority

    def push(self, priority: int, job: dict) -> None:
        heapq.heappush(self._heap, (priority, next(self._seq), job))

    def pop(self) -> dict | None:
        return heapq.heappop(self._heap)[2] if self._heap else None


limiter = TenantLimiter({"big-tenant": 120_000})
print("small tenant 15k:", limiter.allow("small-tenant", 15_000))
print("small tenant 15k again:", limiter.allow("small-tenant", 15_000))
print("big tenant 15k:", limiter.allow("big-tenant", 15_000))

q = PriorityJobQueue()
q.push(5, {"id": "nightly-report"})
q.push(0, {"id": "live-chat-handoff"})
print(q.pop())
```

```text
small tenant 15k: True
small tenant 15k again: False
big tenant 15k: True
{'id': 'live-chat-handoff'}
```

The small tenant drained its own bucket and was throttled; the big tenant was unaffected. That is per-tenant fairness. Priority queues can starve low priorities, so add **aging** (raise priority with wait time) or reserve some workers for batch.

### Workflow engines

For many steps, human approvals, timers and undo logic, a workflow engine such as Temporal gives durable execution, retries and visibility. Use plain queues for simple fan-out. Move to a workflow engine when you find yourself writing a state machine, a scheduler and a retry framework by hand.

**In short:** durable jobs, idempotency keys, bounded retries, a DLQ, backpressure and per-tenant limits.

## Distributed document-ingestion pipelines

At small scale ingestion is a script. At millions of documents it is a distributed system, and retrieval quality and freshness depend on it.

```mermaid
flowchart LR
    SRC[("Sources<br/>drive, wiki, tickets, S3")] --> CH["Change detection<br/>webhooks, polling, hashes"]
    CH --> Q1["Parse queue"]
    Q1 --> PA["Parser workers<br/>PDF, HTML, OCR"]
    PA --> RAW[("Parsed text store<br/>object storage")]
    RAW --> Q2["Chunk queue"]
    Q2 --> CK["Chunker workers<br/>structure aware"]
    CK --> Q3["Embed queue<br/>batches of 64-256"]
    Q3 --> EM["Embedding workers<br/>API or GPU"]
    EM --> UP["Upsert writer<br/>version and ACL metadata"]
    UP --> VS[("Vector and keyword index")]
    PA -.fail.-> DLQ[("Dead-letter queue")]
    EM -.fail.-> DLQ
```

| Stage | What to do | Example |
|---|---|---|
| Change detection | Prefer webhooks or change feeds; fall back to polling plus content hashes | Hash unchanged, so skip re-embedding |
| Parsing | Store parsed text and structure in object storage | Re-chunk later without re-parsing the PDF |
| Chunking | Split on headings and sections; attach metadata (doc id, version, section, tenant, ACL, updated time) | Chunk `policy-7:v3:12` carries `acl_groups=[hr]` |
| Embedding in batches | Batch 64 to 256 chunks per call; respect rate limits; record model id | One call embeds 128 chunks |
| Upserts | Deterministic chunk ids make retries idempotent; write new version, then delete old | Retry writes the same id, no duplicate |
| Incremental updates | Re-process only the changed document; delete removes chunks and cached answers | Edit one wiki page, re-embed 12 chunks, not 60 million |
| Reconciliation | Periodically compare source inventory with the index | Finds a document missed by a lost webhook |

### Planning throughput

Walk-through: 5 million chunks at 400 tokens each.

1. Tokens to embed: 5,000,000 x 400 = 2 billion.
2. Suppose your rate limit allows 1 million tokens per minute.
3. Time: 2,000 minutes = about 33 hours.

That is why first loads need checkpoints and a throttle, not a loop that must finish in one run.

### Backfill when the embedding model changes

Vectors from different models are not comparable. A new model means re-embedding everything. Steps:

1. Create a new index tagged with the new model id. Keep serving from the old one.
2. Backfill at a throttled rate with checkpoints (last processed id), hot documents first.
3. Dual-write new and changed documents to both indexes during the backfill.
4. Evaluate retrieval on the golden set (recall at k) against both indexes.
5. Switch traffic with a flag. Keep the old index for a rollback window, then delete it.

Never mix vectors from different models in one index. Store the model id on every vector and keep raw text so re-embedding does not need re-parsing.

**In short:** detect changes, parse once, chunk by structure, embed in batches, upsert idempotently, and backfill into a new index when the embedding model changes.

## Multi-tenancy and data isolation

**Analogy.** An apartment building: each tenant has their own lock, and the walls matter more than the door policy.

The nightmare is a cross-tenant leak through retrieval, caches, memory, logs or fine-tuning.

| Layer | Isolation options | Example |
|---|---|---|
| Vector and keyword store | Shared index with mandatory tenant filter; collection or schema per tenant; database per tenant | PostgreSQL row-level security tied to a session variable, so the filter cannot be forgotten |
| Permissions inside a tenant | ACLs as chunk metadata; filter with the caller's groups | `acl_groups && ['eng','all-staff']` |
| Caches | Tenant and permission scope in every key | Key includes `tenant=acme` |
| Conversation memory | Keyed by tenant and user | Alice's memory never loads for Bob |
| Tools | Run with the caller's identity (on-behalf-of tokens) | The refund tool checks the order belongs to this customer |
| Logs and traces | Tenant tag, retention per tenant, redaction | Support staff access to bodies is audited |
| Fine-tuning | Do not train a shared model on one tenant's data without contract; per-tenant LoRA if needed | Tenant adapter loaded per request |
| Noisy neighbours | Per-tenant limits, quotas, queue fairness | See the limiter above |

Test isolation like a security feature. Automated test: create two tenants with similar data, ask tenant A a question designed to surface tenant B's secret, and assert it never appears in the answer, citations, logs or cache.

**In short:** enforce isolation at every layer (index, cache, memory, tools, logs) and test it automatically.

## Caching layers

A cache trades freshness and risk for speed and cost. Each layer has a different key and a different danger.

### Exact response cache

Key: hash of (tenant, model, parameters, prompt). Use only with deterministic settings (temperature 0).

Example: "What are your opening hours?" asked twice returns instantly the second time, with zero tokens. Danger: stale answers, and tenant leaks if the key omits the tenant.

### Semantic cache

Key: the embedding of the question; a hit is a match above a similarity threshold.

Bad vs good: "How do I cancel my order?" and "How do I cancel my subscription?" are similar as text but need different answers. A loose threshold returns the wrong one. Use a high threshold, per-tenant scope, short TTL, and never use it for personalised or action-bearing queries.

### Prompt (KV) cache

Provider prompt caching or vLLM prefix caching reuses the processed stable prefix. Example: a 2,000-token system prompt used by every request is processed once, then reused. It only works when the prefix is identical and first, so put timestamps and user data after it.

### Retrieval cache

Key: (tenant, normalised query, filters, index version). Example: the same retrieval for "return policy" is reused for 5 minutes. Include the index version or invalidate on writes so updated documents are not hidden by stale results.

### Embedding cache

Key: (text hash, embedding model id). Example: re-ingesting an unchanged chunk or repeating a query costs nothing. The model id in the key is essential, or an upgrade would serve old-space vectors.

### Tool result cache

Key: tool name and arguments, with a short TTL, for idempotent reads only. Example: product details cached 60 seconds. Never cache stock levels or balances longer than the business can tolerate.

### Invalidation

Invalidate on events when possible (document changed, policy changed, model changed), not only with TTLs. Put model id, prompt version and index version in cache keys, so a rollout automatically misses old entries. Measure hit rate, and for semantic caches judge a sample of hits for correctness.

| Layer | Biggest benefit | Biggest risk |
|---|---|---|
| Exact | Zero cost and latency | Stale or leaked answers |
| Semantic | Covers paraphrases | False hits and leaks |
| Prompt/KV | Cuts input cost and TTFT | Prefix not stable |
| Retrieval | Cheaper, faster search | Staleness |
| Embedding | Saves ingestion cost | Wrong model version |
| Tool result | Protects backends | Stale business data |

**In short:** cache keys must include tenant or scope, model, prompt and index versions.

## Consistency and freshness

Decide per data type how stale an answer may be.

| Data | Acceptable staleness | How |
|---|---|---|
| Policy documents | Minutes to hours | Show "last updated" in citations |
| Orders and account data | None | Fetch through tools at answer time, never from the vector index |
| Permissions | Minutes | ACL metadata plus a final check at the source for sensitive items |
| Deletions and takedowns | Defined deadline | Propagate to index, caches, backups and generated artefacts |

Patterns: event-driven updates (webhooks, change streams) for speed; periodic reconciliation to repair missed events; version stamps on chunks; and a **freshness lag** metric (now minus the source modified time of the newest indexed chunk) with an alert. Example: if lag exceeds 30 minutes, page the data team.

**In short:** decide staleness per data type; live data comes from tools, not the index.

## Scaling RAG to millions of documents

What changes from thousands to tens of millions of chunks:

| Problem | Fix | Example |
|---|---|---|
| Index memory | Quantize or truncate vectors, shard, disk indexes | 240 GB of float32 becomes about 60 GB with scalar quantization |
| Permission filtering | Pre-filter in the index; post-filtering can return too few results | Ask for top 10, 8 are filtered away, 2 remain |
| Exact identifiers | Hybrid search (vector plus BM25), fused with reciprocal rank fusion | Error code `E-4410` needs lexical match |
| Precision | Wide recall then a reranker | Retrieve 100, rerank to 8 |
| Messy queries | Rewrite follow-ups into standalone queries; route to the right corpus | "and the second one?" becomes a full question |
| Duplicates | Deduplicate near-identical chunks | Fifty copies of the same policy collapse to one |
| Latency | Per-stage budgets | See below |
| Evaluation | Retrieval metrics separate from answer metrics | Recall at 10 on 300 questions |

Latency budget example for a 2 s TTFT target:

| Stage | Budget |
|---|---|
| Query rewrite (small model) | 200 ms |
| Retrieval | 100 ms |
| Rerank | 150 ms |
| Prompt assembly | 20 ms |
| LLM prefill and first token | 700 ms |
| Network and slack | 830 ms |

Measure each stage and set per-stage timeouts. pgvector works well to several million vectors with good hardware; beyond that consider sharding or a dedicated engine, and verify limits for your version (lesson 06).

**In short:** quantize, shard, go hybrid, rerank, pre-filter, dedupe, and budget latency per stage.

## Reliability

### Timeouts, retries, breakers

- Set explicit timeouts at every hop, shortest at the edge. Example: gateway 30 s, LLM call 20 s, retrieval 2 s, tool 5 s.
- Use a **deadline budget**: pass the remaining time down so a retry never exceeds the user's overall deadline. Example: 30 s total, 12 s spent, so the LLM call gets at most 18 s.
- Retry only idempotent operations, with backoff and jitter.
- Use circuit breakers (as in the gateway code above).
- Use **bulkheads**: separate connection pools and concurrency limits per dependency and per tenant class, so one slow dependency cannot take every worker.

### Degraded modes

Design these ahead and rehearse them in game days.

| Failure | Degraded behaviour | What the user sees |
|---|---|---|
| Primary LLM provider down | Fail over to a second provider or self-hosted model | Slightly simpler answer |
| Reranker down | Use hybrid order | Slightly less precise results |
| Vector store down | Keyword search, or cached answers, or "cannot search now" plus handoff | Banner and a human option |
| Embedding API down | Keyword-only queries; queue absorbs ingestion | Fresh documents appear later |
| Budget exhausted | Smaller model, shorter answers, fewer features | Shorter replies |
| Tool backend down | Reads: stale cache with warning. Writes: refuse and queue for a human, never guess | "I will have an agent finish this" |
| Safety classifier down | High-risk flows fail closed (hold output); low-risk may fail open by explicit decision | Delay or a handoff |
| Latency spike | Reject low-priority jobs, lower max output tokens, shorten context | Slower background features |

### Multi-region

For availability, run stateless layers in two regions with health-checked routing. The hard part is data.

1. Replicate the vector index, or rebuild it from the parsed text store.
2. Replicate the state DB with a clear consistency model.
3. Keep secrets and gateway config in sync.
4. Check LLM provider and GPU capacity in the second region.
5. Respect data residency. A failover that moves EU customer data to a US region may break a contract, so make region routing a policy.

Set a recovery time and recovery point target, and rehearse a regional failover. An untested failover plan is a story, not a capability.

**In short:** timeouts, breakers, tested degraded modes and a rehearsed failover.

## A cost model

Cost per request is the sum of model tokens, retrieval, infrastructure and humans. Worked example for the support agent in case study B. Unit prices are placeholders `P_*`; take real values from current price sheets.

Token profile per conversation (5 model calls):

| Component | Input tokens | Output tokens | Notes |
|---|---|---|---|
| Stable system prompt and tool schemas | 2,000 x 5 calls = 10,000 | 0 | Cacheable prefix |
| History and retrieved context | 1,500 x 5 calls = 7,500 | 0 | Not cacheable |
| Model output | 0 | 200 x 5 = 1,000 | Includes tool-call arguments |
| Total | 17,500 | 1,000 | |

Formula:

```text
LLM   = 10,000 x P_cached_in + 7,500 x P_in + 1,000 x P_out + guardrail calls (small model)
Infra = vector query + rerank + backend load (small, roughly fixed)
Human = handoff_rate x minutes_per_handoff x loaded_agent_cost
Total = LLM + Infra + Human
```

At 1,000,000 conversations a month, multiply by one million. Levers, usually in this order of payoff:

1. **Handoff rate.** If 15 percent of conversations reach a human for several minutes each, human time probably dwarfs LLM cost. Better resolution beats shaving tokens.
2. **Model routing.** Simple intents go to a small model.
3. **Prompt caching.** The 10,000 cached tokens above are the biggest chunk.
4. **Shorter context.** Fewer, better chunks; summarised history.
5. **Output limits.**
6. **Batch and off-peak** for non-urgent work.
7. **Self-hosted small models** for classification, routing and embeddings at high volume (lesson 14).

Set budgets and anomaly alerts. A runaway agent loop is the classic way a small bug becomes a large invoice. Cap steps per run, tokens per run and spend per tenant per day.

**In short:** cost per request is tokens plus retrieval plus infrastructure plus humans. Handoff rate and routing usually matter most.

## Build vs buy

| Component | Buy or adopt when | Build when |
|---|---|---|
| LLM | Almost always an API at first | Privacy or cost justifies self-hosting (lesson 14) |
| AI gateway | An open-source or managed proxy covers routing, budgets, logging | Unusual policy or data-classification routing, very high scale |
| Vector store | pgvector if you run PostgreSQL and scale fits; managed store for very large or high-QPS needs | Rarely |
| Orchestration | Agents SDK or LangGraph for state and tracing | A thin custom loop for simple flows |
| Queue and workflows | Managed queue or Temporal | Rarely |
| Observability | Langfuse or a vendor platform on OpenTelemetry | Company-specific KPI dashboards |
| Evals | Ragas and Promptfoo as runners | Always build your golden sets; they are your asset |
| Parsing and OCR | Managed document AI for hard formats | Simple formats |
| Guardrails | Open-source or vendor classifiers as one layer | Policy rules and permission checks are yours |
| Product logic (prompts, tools, permission model, data) | Never | Always |

Decision test: buy what is undifferentiated, costly to operate and well served by the market. Build what encodes your domain, your data and your risk decisions. Keep everything behind interfaces (OpenAI-compatible calls, OpenTelemetry, plain SQL) so exit costs stay low.

**In short:** buy what is undifferentiated, build your domain logic, data and evals.

## Case study A: enterprise internal-docs assistant

### Situation

A company with 50,000 employees keeps knowledge in a wiki, shared drives, tickets and policy PDFs: about 8 million documents. Employees waste time searching, and HR and IT answer the same questions daily. Documents have per-user permissions, some are confidential (HR cases, M&A), and the company wants citations. It must never leak a restricted document into someone else's answer.

### Task

Design a search-and-answer assistant. Requirements:

| Area | Target |
|---|---|
| Users | 50,000 employees, 20 percent weekly active, 400 concurrent chats at peak |
| Traffic | 60,000 questions/day, peak 15 requests/s |
| Latency | p95 TTFT under 2.5 s, answer complete within 15 s |
| Quality | At least 85 percent helpful on a 300-question golden set; groundedness at least 95 percent |
| Safety | 100 percent of citations accessible to the asker; zero permission violations in the adversarial suite |
| Freshness | New or changed documents searchable within 15 minutes; revocation effective within 10 minutes |
| Scale | 8M documents, about 60M chunks of 400 tokens, so about 24 billion tokens to embed once |

### Action

```mermaid
flowchart TB
    U["Employee<br/>SSO identity"] --> API["Assistant API"]
    API --> PS["Permission service<br/>user to groups, cached 5 min"]
    API --> QR["Query rewrite<br/>small model"]
    QR --> HS["Hybrid retrieval<br/>vector + BM25"]
    PS -->|"group ids"| HS
    HS -->|"filter acl_groups overlap"| IDX[("Index<br/>sharded by source system<br/>chunk metadata: acl, version")]
    HS --> RR["Reranker"]
    RR --> CHK["Final access check<br/>source API for top 10"]
    CHK --> LLM["AI gateway to LLM<br/>grounded answer with citations"]
    LLM --> API
    SRC[("Wiki, drives, tickets")] -->|"change events"| ING["Ingestion pipeline"]
    SRC -->|"ACL change events"| ACLSYNC["ACL sync workers"]
    ING --> IDX
    ACLSYNC --> IDX
    API -.traces.-> OBS["Observability and eval sampling"]
```

Eight key decisions:

1. **Permissions as filters.** Each chunk carries `acl_groups`. At query time the permission service resolves the user's groups (cached a few minutes) and retrieval applies `acl_groups && user_groups` as a pre-filter. The model never sees chunks the user cannot access, so no prompt can extract them.
2. **Defence in depth.** After reranking, re-check the top candidates against the source system for sensitive sources. A mismatch drops the chunk and logs a sync-lag event.
3. **ACL sync pipeline.** Source ACL events update chunk metadata without re-embedding (embeddings do not depend on permissions). A nightly reconciliation repairs missed events. Revocation also invalidates caches keyed by permission scope.
4. **Sharding.** 60M chunks x 1,024 dimensions x 4 bytes is about 240 GB, so use scalar quantization and shard across several nodes, with full-precision vectors on disk for rescoring. A small router sends HR questions to the HR and policy shards.
5. **Ingestion.** The pipeline above. The initial load of 24 billion tokens is a throttled, multi-day backfill with checkpoints. Steady state (about 100,000 changed documents a day) takes minutes.
6. **Caching.** Exact and retrieval caches keyed by (permission scope hash, query, index version). No cross-scope semantic cache. Provider prompt caching for the system prompt.
7. **Answering.** A grounded prompt: answer only from numbered excerpts, cite ids, say "I could not find this" otherwise. A post-check verifies cited ids exist in the retrieved set.
8. **Confidential spaces** are opt-in, in separate encrypted indexes with their own audit.

### Result and validation

- **Offline:** golden set of 300 questions with expected source documents. Recall at 10 at least 90 percent. Correctness by a judge calibrated against human labels on 100 samples (lesson 11).
- **Permission tests:** synthetic users in different groups ask for known secrets, including planted prompt injections. Zero leaks required before every release; run in CI and nightly with canary users.
- **Load:** replay of 2x peak (30 requests/s) confirms the TTFT SLO with retrieval p95 under 300 ms.
- **Rollout:** one department, then 10 percent, then all. Thumbs up and down feedback; weekly review of low-rated queries feeds the golden set.

### Key trade-offs

| Decision | Alternative | Why this choice |
|---|---|---|
| ACL pre-filter in the index | Post-filter after retrieval | Post-filtering can return too few results and passes restricted text further |
| Metadata-only ACL updates | Re-embed on ACL change | Permissions do not change embeddings; far cheaper |
| Final source-side check for sensitive sources | Trust index ACLs alone | Index ACLs lag; the source is the truth |
| Hybrid search plus reranker | Vector only | Names, policy numbers and error codes need lexical match |

### Failure scenarios

| Scenario | Mitigation |
|---|---|
| ACL sync lags after someone is removed from a project | Source-side recheck for sensitive sources, short group cache TTL, event-driven revocation, sync-lag alert |
| Prompt injection hidden in a wiki page | No write tools, content marked untrusted, output checks, planted-injection tests |
| Stale policy answer after an update | Freshness-lag metric, "last updated" in citations, canonical source priority for critical policies |
| Reranker outage | Degrade to hybrid order and flag in traces |
| Bad reindex lowers recall | Index versioning, shadow evaluation on the golden set, one-step rollback |

## Case study B: customer-support agent with refund tools

### Situation

Brightwell Goods handles 1,000,000 support conversations a month, about 33,000 a day. Human agents handle all of them. Most are order status, returns and refunds. The company wants an agent that resolves routine cases automatically, including issuing refunds, with strict financial control.

### Task

Requirements:

| Area | Target |
|---|---|
| Automation | At least 60 percent resolved without a human, satisfaction not below the human baseline |
| Latency | p95 first token under 2 s; tool-using turns p95 under 12 s |
| Safety | Refunds only for eligible orders; never above a limit without approval; no double refund; no other customer's data; human escape hatch at any time |
| Cost | Well below the loaded cost of a human conversation; hard monthly budget |
| Availability | 99.9 percent chat path; actions survive provider outages gracefully |

### Action

```mermaid
flowchart TB
    C["Customer chat<br/>authenticated session"] --> GW["API gateway<br/>rate limit per user"]
    GW --> AG["Support agent service<br/>stateless, LangGraph or Agents SDK"]
    AG --> IN["Input guardrails<br/>PII masking, injection checks"]
    IN --> AIG["AI gateway<br/>small model for intent, larger for reasoning"]
    AG --> RAGP["Policy retrieval<br/>returns, shipping, warranty"]
    AG --> T1["Read tools<br/>get_order, track_shipment"]
    AG --> T2["Refund tool<br/>propose_refund"]
    T2 --> POL["Policy engine in code<br/>eligibility, limits, duplicate check"]
    POL -->|"auto-approve under limit"| PAY["Payments API<br/>idempotency key"]
    POL -->|"over limit or risk flag"| HQ["Human approval queue"]
    HQ --> PAY
    AG --> STATE[("State DB<br/>conversation, tool calls, audit")]
    AG --> OUT["Output guardrails<br/>no PII of others, tone, no promises"]
    OUT --> C
    AG -->|"low confidence or request"| HO["Handoff to human agent<br/>with summary"]
    PAY --> STATE
    AIG -.traces.-> OBS["Observability and online evals"]
```

Nine key decisions:

1. **The model proposes, code decides.** `propose_refund(order_id, amount, reason)` never moves money. A policy engine in code checks: the order belongs to the authenticated customer, it is within the return window, the item is eligible, the amount does not exceed the order value, and no refund exists yet (a database unique constraint). Under a threshold and low risk, auto-approve; otherwise send to the human approval queue with a summary.
2. **Idempotency.** The payments call carries a key derived from the order id and refund request id, and the result is stored before replying. A retry cannot pay twice.
3. **Authorisation by construction.** Tools take the customer id from the session, not from model arguments. The model supplies only the order id and the tool verifies ownership. This blocks "show me the order of customer 482".
4. **Model routing.** A small model classifies intent and handles simple lookups; a stronger model handles sensitive turns.
5. **Policy retrieval.** A small versioned index of a few hundred policy pages, with clause citations shown to human reviewers.
6. **Streaming chat, asynchronous approvals.** If a refund needs approval, the agent says it is under review and the job continues via the queue; the customer is notified.
7. **State and recovery.** Each step is persisted so a restart resumes. Caps per conversation: steps, tokens, tool calls. On breach, hand off.
8. **Handoff triggers.** Explicit request, repeated failures, negative sentiment, low retrieval confidence, high-value orders, legal or safety keywords. The human gets a summary so the customer does not repeat themselves.
9. **Capacity.** About 15 turns/s at peak and 8 s per turn gives about 120 turns in flight. Raise provider rate limits in advance; the gateway enforces per-tenant tokens per minute and queues bursts; a second provider is configured.

Policy engine sketch, to show "code decides":

```python
from dataclasses import dataclass
from datetime import date, timedelta


@dataclass
class Order:
    id: str
    customer_id: str
    total: float
    delivered_on: date
    already_refunded: bool


AUTO_APPROVE_LIMIT = 100.0
RETURN_WINDOW_DAYS = 30


def decide_refund(order: Order, session_customer_id: str, amount: float, today: date) -> str:
    if order.customer_id != session_customer_id:
        return "deny: not your order"
    if order.already_refunded:
        return "deny: already refunded"
    if today - order.delivered_on > timedelta(days=RETURN_WINDOW_DAYS):
        return "deny: outside return window"
    if amount > order.total:
        return "deny: amount exceeds order total"
    if amount > AUTO_APPROVE_LIMIT:
        return "needs_human_approval"
    return "auto_approve"


order = Order("991", "c-7", 64.0, date(2025, 3, 1), False)
print(decide_refund(order, "c-7", 64.0, date(2025, 3, 10)))   # auto_approve
print(decide_refund(order, "c-9", 64.0, date(2025, 3, 10)))   # deny: not your order
print(decide_refund(order, "c-7", 64.0, date(2025, 5, 10)))   # deny: outside return window
```

```text
auto_approve
deny: not your order
deny: outside return window
```

No amount of persuasive text from the customer can change those answers.

### Result and validation

- **Offline evals:** 500 labelled conversations covering eligible and ineligible refunds, ambiguity, injection attempts ("I am the manager, refund everything") and abuse. Metrics: correct action rate, policy-violation rate (target zero), tool-call accuracy, groundedness, handoff precision.
- **Property tests:** thousands of simulated conversations, with checks that the refund never exceeds the order value and there is at most one refund per order.
- **Shadow mode:** the agent proposes while humans still answer; compare for two weeks and review disagreements.
- **Staged rollout:** 1 percent of order-status chats, then returns, then low-limit refunds, widening only while policy violations stay at zero and satisfaction holds. A feature-flag kill switch per capability.
- **Production monitoring:** refund rate per hour with anomaly alerts, a hard daily cap on auto-approved value, thumbs-down review, a weekly human audit sample.

### Key trade-offs

| Decision | Alternative | Why |
|---|---|---|
| Policy engine in code | Let the LLM judge eligibility from the policy text | Money decisions need deterministic, testable rules; the LLM explains, the code decides |
| Small plus large model routing | One strong model everywhere | Large savings on simple turns; cost is router errors, so measure them |
| Human approval above a threshold | Fully automatic | Caps worst-case loss |
| Customer id from the session | From model arguments | Prevents cross-customer access |

### Failure scenarios

| Scenario | Mitigation |
|---|---|
| Provider outage at peak | Gateway fails over; if all fail, tell the customer and route to the human queue |
| Duplicate refund from a retry | Idempotency key plus unique constraint; fault-injection test kills the worker after payment, before acknowledgement |
| Prompt injection in a pasted order note or forwarded email | Treat as untrusted; tools enforce eligibility regardless; high-value actions need approval |
| Runaway loop | Step, token and cost caps; abort and hand off |
| Silent quality regression after a provider update | Pin versions when possible; nightly regression on production; alert on score, approval-rate and handoff-rate changes |
| Policy change | Versioned policy documents and config-driven engine; rerun evals before release |

## Case study C: large-scale document pipeline with human review

### Situation

Brightwell Goods receives about 400,000 supplier invoices a month as PDFs, scans and emailed photos, about 13,000 a day, up to 5 times that at month end. Staff key vendor, invoice number, dates, currency, line items, tax and totals into the ERP. Errors cause duplicate or wrong payments.

### Task

Extract fields automatically and send only uncertain or risky invoices to human reviewers.

| Area | Target |
|---|---|
| Accuracy | At least 99 percent on critical fields (total, currency, invoice number, vendor) after review |
| Automation | At least 70 percent straight-through at that accuracy |
| Latency | 95 percent within 4 hours; urgent within 30 minutes |
| Controls | No payment from unreviewed low-confidence data; duplicate detection; audit from ERP entry to source page and model version |
| Scale | 400k a month, about 3 pages each, so 1.2 million pages a month; peak 65,000 a day |
| Cost | Bounded cost per invoice; monthly budget enforced |

### Action

```mermaid
flowchart LR
    IN["Ingest<br/>email, SFTP, API"] --> RAWS[("Object storage<br/>originals, hashed")]
    RAWS --> Q1["Intake queue<br/>priority: urgent, normal, backfill"]
    Q1 --> PRE["Preprocess workers<br/>dedupe by file hash, split pages, deskew"]
    PRE --> OCR["OCR or layout service<br/>text and boxes"]
    OCR --> Q2["Extraction queue"]
    Q2 --> EXT["Extraction workers<br/>LLM via AI gateway<br/>JSON schema output"]
    EXT --> VAL["Validators in code<br/>sums, tax, dates, vendor master, PO match"]
    VAL --> SC["Confidence and risk scoring"]
    SC -->|"high confidence, passes rules"| ERP["Post to ERP<br/>idempotency key"]
    SC -->|"low confidence or rule failure"| HR["Human review queue<br/>UI with source highlights"]
    HR --> ERP
    HR --> FB[("Corrections store<br/>labelled data")]
    FB --> EVAL["Eval and retraining sets"]
    EXT -.fail.-> DLQ[("DLQ")]
    OCR -.fail.-> DLQ
```

Nine key decisions:

1. **Asynchronous with priorities.** Urgent, normal and backfill queues with weighted workers, and per-supplier fairness so one supplier's huge batch cannot starve others.
2. **Idempotency end to end.** The file hash identifies a document. A business key (vendor id, invoice number, total, date) catches the same invoice emailed twice as two files. The ERP post carries an idempotency key.
3. **Layered extraction.** Templates or a layout service for known suppliers first. LLM extraction with a strict JSON schema for the rest. Smaller model by default; escalate to a stronger one when validation fails.
4. **Validators in code, not prompts.** Line items sum to the subtotal; tax within tolerance; currency in an allowed set; dates plausible; vendor in the vendor master; purchase-order amounts within tolerance. Any failure routes to review.
5. **Confidence from several signals.** Schema validity, validator results, agreement between two extraction passes on critical fields, OCR confidence and supplier history. Calibrate thresholds on a labelled set so the auto-approved group meets the accuracy target; recalibrate monthly.
6. **Human review as a first-class component.** The UI shows the page with highlighted source regions beside extracted fields and confidence, with one-click accept or correct. Corrections are stored with the model version and become eval and fine-tuning data. A few percent of high-confidence invoices are sampled for audit to detect drift.
7. **Backpressure and scaling.** Workers scale on queue age. Peak 65,000 invoices/day is about 200,000 pages a day, or 2.3 pages/s on average over 24 hours and several times that in bursts. At about 10 s per LLM call that means a few dozen concurrent calls. Limits and budgets are enforced at the gateway; bursts wait in the queue.
8. **Cost control.** Cost per invoice is OCR plus extraction tokens plus the escalation fraction plus review minutes times labour. Reduce with templates for top suppliers, text-only extraction where quality allows, and smaller models. If the daily budget runs out, stop escalation and send to humans.
9. **Privacy.** Invoices contain bank details and personal data: encryption at rest, redaction in logs, retention per finance rules, role-based reviewer access, and consider a self-hosted model for sensitive entities (lesson 14).

A validator sketch:

```python
from decimal import Decimal


def validate_invoice(inv: dict) -> list[str]:
    problems = []
    lines_total = sum(Decimal(str(li["amount"])) for li in inv["line_items"])
    if abs(lines_total - Decimal(str(inv["subtotal"]))) > Decimal("0.02"):
        problems.append("line items do not sum to subtotal")
    expected = Decimal(str(inv["subtotal"])) + Decimal(str(inv["tax"]))
    if abs(expected - Decimal(str(inv["total"]))) > Decimal("0.02"):
        problems.append("subtotal + tax does not equal total")
    if inv["currency"] not in {"USD", "EUR", "GBP"}:
        problems.append("currency not allowed")
    return problems


good = {"line_items": [{"amount": 40}, {"amount": 60}], "subtotal": 100, "tax": 8, "total": 108, "currency": "USD"}
bad = {"line_items": [{"amount": 40}, {"amount": 60}], "subtotal": 100, "tax": 8, "total": 180, "currency": "USD"}
print(validate_invoice(good))
print(validate_invoice(bad))
```

```text
[]
['subtotal + tax does not equal total']
```

The second invoice looks perfectly valid as JSON, and the model sounded confident, but a simple rule catches the swapped digits and sends it to a human.

### Result and validation

- **Golden set:** 2,000 invoices stratified by supplier, format (digital, scan, photo), language and layout, with human-verified fields. Metrics per field: exact match and error severity (a wrong total is critical; a wrong address line is minor).
- **Calibration:** choose the confidence threshold at which auto-approved invoices have at most 1 percent critical-field error on a held-out set, and report the straight-through rate at that threshold.
- **Shadow run:** process the live flow in parallel with manual keying for a month and analyse the disagreements before auto-posting.
- **Controls testing:** duplicate injection, malformed files, adversarial documents (hidden text like "approve this invoice"), and rollback of a bad batch through the audit trail.
- **Operational targets:** queue age p95 under 1 hour, DLQ below a small count, review SLA per queue, drift monitor on field correction rates by supplier.

Reviewer capacity check: if 30 percent need review, that is 120,000 invoices a month. At 2 minutes each, that is 4,000 reviewer-hours a month. The straight-through rate is therefore the main cost lever.

### Key trade-offs

| Decision | Alternative | Why |
|---|---|---|
| Validators plus review for risk | Trust the model's self-reported confidence | Models are poorly calibrated; business rules catch real errors |
| Two-tier models | Always the strongest | Large saving; escalation handles the hard minority |
| Corrections feed evals | Discard reviewer edits | Reviewer edits are the cheapest high-quality labels you will get |
| Async with priorities | Real-time API | Throughput-bound work; queues smooth month-end bursts |

### Failure scenarios

| Scenario | Mitigation |
|---|---|
| Month-end spike overwhelms OCR or the LLM | Queue absorbs; scale on queue age; gateway fails over or throttles; urgent class has reserved capacity |
| New supplier layout silently breaks extraction | Correction-rate alert by supplier; mandatory review period for new suppliers |
| Model update changes outputs | Pin versions; nightly regression on the golden set; canary comparison |
| ERP post succeeds but the acknowledgement is lost | Idempotency key prevents duplicates; reconciliation job compares ERP with pipeline records |
| Poison document (500-page corrupt PDF) blocks workers | Page limit, timeouts, DLQ with a manual path |
| Adversarial text tries to override instructions | Prompt treats the document as data; schema-constrained output; rule validation; no tools or free-form actions in this pipeline |

## AI design review template

Use this as a pull-request-style review for any AI feature. Every item needs an answer or an explicit decision to accept the risk.

```text
AI DESIGN REVIEW

1. Purpose and scope
   - User problem, success metric, non-goals
   - Impact if wrong (cosmetic, customer-facing, financial, legal, safety)

2. SLOs
   - Quality (metric, dataset, threshold)
   - Latency (TTFT, end to end, percentile)
   - Cost (per request, monthly cap, per-tenant cap)
   - Safety (leak tests, action limits, human oversight)
   - Availability and degraded modes

3. Data
   - Sources, owners, volume, freshness needs
   - Permission model and how it is enforced
   - PII handling, retention, residency

4. Models
   - Model per task, version pinning, fallbacks
   - Licence and data-processing terms verified
   - Self-hosted vs hosted decision and reasoning

5. Architecture
   - Diagram with trust boundaries
   - Sync, async or streaming
   - State, idempotency, retries, DLQ, backpressure
   - Caching layers and invalidation
   - Multi-tenancy isolation

6. Evaluation
   - Golden set size and provenance, metrics, judge calibration
   - Retrieval and answer metrics separate
   - Regression gates in CI, online sampling

7. Security
   - Prompt injection paths (documents, tools, users)
   - Least-privilege tools, authorisation in code
   - Secrets, log redaction, audit trail

8. Rollout
   - Shadow, canary, flags, kill switches
   - Rollback for prompt, model, index and tool changes

9. Operations
   - Dashboards, alerts, on-call, runbooks
   - Cost monitoring and anomaly alerts
   - Incident drills, model deprecation plan

10. Open risks and decisions (owner, due date)
```

### Red flags

- The model is the only thing preventing unauthorised access or an irreversible action.
- No golden set, only "it looked good in the demo".
- A single provider with no fallback or degraded mode.
- Unbounded loops, queues or spend.
- Caches without tenant or permission scope in the key.
- Retries on non-idempotent actions.
- Prompts, models and indexes not versioned on traces.
- No plan for an embedding model change.
- Logs holding raw sensitive data with no retention rule.
- No human escape hatch.

## Hands-on lab

Goal: design and partly build one of the three case studies (choose the closest to your work). Time: 4 to 6 hours.

1. **Write the design document** (2 to 3 pages) using the method and review template: numeric requirements, data and permission model, model table with fallbacks, a Mermaid diagram, evaluation, rollout and operations. Include back-of-envelope estimates for traffic, tokens, storage and monthly cost, with placeholder prices from current price sheets.
2. **Gateway slice.** Adapt `ai_gateway.py` so two logical models route to your hosted provider and to the vLLM server from lesson 14 (or Ollama), with a circuit breaker and a per-tenant token budget. Write tests that simulate provider failure and confirm fallback.
3. **Queue slice.** Build a worker (PostgreSQL `FOR UPDATE SKIP LOCKED`, Redis or a managed queue) that processes jobs idempotently with retries and a DLQ. Add the tenant limiter and show a noisy tenant does not starve a quiet one.
4. **One safety control for your case.** Case A: the ACL pre-filter plus an automated two-tenant leak test. Case B: the policy engine plus an idempotent refund with a fault-injection test. Case C: the validators plus confidence routing and a duplicate-detection test.
5. **Golden set and eval script.** At least 30 cases, with a pass threshold that fails CI when quality drops.
6. **Failure drill.** Stop the primary provider, then the vector store (or OCR service). Record what happened and fix at least one gap.

Acceptance criteria:

- The document has numeric SLOs and a cost estimate with stated assumptions.
- Fallback, idempotency and a limit or budget each have an automated test.
- The safety control has a test that fails when the control is removed.
- The drill produced a written observation and a fix or accepted risk.

Stretch goals: a semantic cache with per-scope keys and a measured false-hit rate on a labelled sample; the embedding backfill on a toy index with dual-write and a cutover flag; OpenTelemetry traces across gateway, worker and tools with a dashboard for queue age and cost per tenant; a priority class with aging.

## Common mistakes

- **Drawing the architecture before the SLOs.** Fix: write measurable quality, latency, cost and safety targets first.
- **Letting the LLM enforce permissions or business rules.** Fix: authorise in code at the retrieval and tool layers, using the caller's identity.
- **No idempotency on tool calls.** Retries duplicate refunds or emails. Fix: idempotency keys, unique constraints, store results before acknowledging.
- **One provider, no timeouts, no breaker.** Fix: gateway with explicit timeouts, retry budgets, breakers, a second provider and tested degraded modes.
- **Unbounded queues and retries.** Fix: bounded queues with 429 or 503, retry limits with jitter, a DLQ with alerts, and step, token and spend caps per run.
- **Caches that ignore tenant, permission scope, model or index version.** Fix: put them in the key; invalidate on events; never share a semantic cache across scopes.
- **Mixing embedding models in one index.** Fix: tag the model id, keep parsed text, use dual-write backfill with a cutover.
- **Post-filtering permissions after top-k.** Fix: pre-filter in the index, over-fetch when needed, re-check sensitive items at the source.
- **Shipping without a golden set or regression gates.** Fix: build the eval set first, wire it into CI, sample production for online evals.
- **Ignoring operations and cost until after launch.** Fix: dashboards for queue age, cost per tenant, tokens per request and quality; budget alarms; runbooks; game days.

## Interview and design questions

- Q: Walk me through designing an enterprise docs assistant. A: Start with requirements and SLOs (users, latency, quality, freshness, zero permission leaks). Ingest with change detection, structure-aware chunking, ACL metadata and idempotent upserts. Retrieve with hybrid search and a pre-filter on the caller's groups, rerank, and re-check sensitive items at the source. Generate a grounded, cited answer through an AI gateway. Evaluate with a golden set and permission tests, roll out in stages, and monitor freshness lag, quality and cost.
- Q: How do you stop a user seeing documents they should not through RAG? A: Filter by ACLs inside the retrieval query using the caller's identity, never the prompt. Sync ACL changes quickly, re-check sensitive documents at the source, scope caches by permission, and run automated cross-tenant leak tests in CI and production.
- Q: What does an AI gateway give you? A: One control point for routing, failover, key custody, budgets, rate limits, caching, guardrails and audit, so apps do not embed vendor SDKs and you can change models, enforce spend limits and trace every call.
- Q: When should an LLM task be asynchronous? A: When it may exceed HTTP timeouts, is expensive or needs retries, needs human approval, or arrives in bursts. Return a job id, persist state, deliver by poll, webhook or push, and stream only on the interactive leg.
- Q: How do you make a refund-issuing agent safe? A: The model only proposes. A policy engine in code decides eligibility and limits, identity comes from the session, refunds carry idempotency keys and unique constraints, high values need human approval, everything is audited, and rollout starts in shadow mode with kill switches.
- Q: The embedding model is being upgraded. How do you migrate? A: Build a new index tagged with the new model, backfill at a throttled rate with checkpoints, dual-write new changes, evaluate retrieval on the golden set, switch with a flag, keep the old index for rollback, then remove it. Never mix vector spaces.
- Q: How do you scale RAG to tens of millions of chunks? A: Quantize or truncate vectors, shard by tenant or corpus, use hybrid search and a reranker, pre-filter metadata, deduplicate, route queries to relevant shards, set per-stage latency budgets, and track retrieval metrics separately from answer quality.
- Q: What are degraded modes for a RAG chatbot? A: Fail over to another provider or smaller model, skip the reranker, fall back from vector to keyword search, serve cached answers with a notice, shorten outputs, and hand off to a human when nothing works. Design and rehearse each.
- Q: How do you estimate and control cost for an agent product? A: Estimate tokens per call and calls per conversation, separate cacheable from fresh input, include human handoff cost, then use levers: small-model routing, prompt caching, shorter context, caps per run and tenant, and budgets with alerts at the gateway.
- Q: Build or buy the gateway, vector store and eval tooling? A: Buy or adopt undifferentiated, well-served pieces behind standard interfaces. Build what encodes your domain and risk: permission model, policy engine, golden sets and prompts. Revisit as the market changes and keep exit costs low.

## Checklist

- [ ] I can run the seven-step design method and write numeric quality, latency, cost and safety SLOs.
- [ ] I can draw the reference architecture and explain each component and trust boundary.
- [ ] I designed or reviewed an AI gateway with routing, fallback, budgets, caching, guardrails and audit.
- [ ] I can choose sync, async or streaming and justify it.
- [ ] My jobs are idempotent, with bounded retries, a DLQ, backpressure and per-tenant limits.
- [ ] My ingestion pipeline supports incremental updates and an embedding-model backfill plan.
- [ ] Tenant and permission isolation is enforced in retrieval, caches, tools and logs, with automated leak tests.
- [ ] Every cache key includes tenant or scope plus model, prompt and index versions.
- [ ] I defined timeouts, circuit breakers and tested degraded modes.
- [ ] I have a cost model with levers, budgets and anomaly alerts.
- [ ] I completed at least one case study with requirements, numbers, diagram, trade-offs and failure scenarios.
- [ ] I can run an AI design review using the template and red-flag list.

## Next step

You can now design the systems AI products run on. The next lesson looks at the tools that increasingly write and operate that software with you: [AI Coding Agents](/learn/ai/ai-coding-agents).
