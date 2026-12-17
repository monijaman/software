---
title: "LLMOps, Observability and Cost"
summary: "Trace, measure, and debug LLM applications with Langfuse and OpenTelemetry, then control cost and latency with routing, caching, budgets, safe rollouts, and an AI gateway."
level: Intermediate
tags: [ai, llmops, observability, langfuse, opentelemetry, cost, latency]
---

## What you will learn

- Explain what LLMOps is and how it differs from MLOps.
- Instrument an app with traces, spans, generations, tool calls, sessions, and user ids using Langfuse, then add scores, datasets, experiments, and versioned prompts.
- Describe how OpenTelemetry and the GenAI semantic conventions fit in.
- Pick the metrics, dashboards, and alert rules that matter for an LLM feature.
- Cut cost and latency with routing, caching, trimmed prompts, budgets, and streaming, and forecast spend with a step-by-step calculation.
- Roll out prompt and model changes safely, collect feedback into datasets, and debug a wrong answer from a trace.

This is lesson 13 of the AI developer roadmap. It builds on [LLM API engineering](/learn/ai/llm-api-engineering), [AI evaluation](/learn/ai/ai-evaluation), and [AI security](/learn/ai/ai-security). The next lesson, [AI infrastructure with vLLM and model serving](/learn/ai/ai-infrastructure-vllm-and-model-serving), moves from calling hosted models to running your own.

The running example is "Parcel", a support assistant for an online store. It answers questions with retrieval over help articles and can look up orders. Now imagine it is live and three questions arrive: why did that answer go wrong, why did the bill triple, and can we try a cheaper model safely?

## What LLMOps is

LLMOps is how you operate an LLM application day to day. It covers deploying, watching, costing, changing, and improving it.

Analogy: running a restaurant is different from building the kitchen. Building is development. Running means watching orders, food cost, and complaints, and changing the menu without upsetting customers. LLMOps is running the restaurant.

### How it differs from MLOps

Classical MLOps is about training your own model: data pipelines, training runs, a model registry, serving, drift. Many LLM teams train nothing. They call a hosted model, and the "model" is a prompt, a retrieval setup, some tools, and a model name.

| Aspect | Classical MLOps | LLMOps |
| --- | --- | --- |
| Main artefact | Trained weights | Prompts, retrieval config, tool definitions, model choice |
| What changes behaviour | Retraining | Editing a prompt, swapping a model, changing chunking |
| Ground truth | Labels and a clear metric | Often none; judged by rubrics, LLM judges, humans |
| Cost driver | Training and serving compute | Tokens per request, calls per task |
| Typical failure | Drift, bad features | Hallucination, provider model updates, prompt injection, agent loops |
| Debugging unit | One prediction and its features | A multi-step trace of prompts, context, and tool calls |
| Vendor risk | Low if self-hosted | High: providers change models, prices, limits |

Here is why observability is not optional. With normal code you can read the source to know what happened. With an LLM pipeline, what happened depends on the exact text the model saw. The only way to know that text is to have recorded it.

### The LLMOps loop

```mermaid
flowchart LR
    B["Build<br/>prompt, retrieval, tools"] --> D["Deploy<br/>flags, canary"]
    D --> O["Observe<br/>traces, metrics, cost"]
    O --> E["Evaluate<br/>scores, feedback, datasets"]
    E --> I["Improve<br/>prompt, model, config"]
    I --> B
```

Production traces feed datasets. Datasets feed offline experiments. Experiments justify a change. The change rolls out under observation.

**In short:** you operate prompts, retrieval, tools, and a model, so recording what the model saw is essential.

## Tracing concepts

Analogy: a trace is a restaurant receipt. The whole bill is the trace, each line item is a span, and the line items that involve the chef (the model) are generations.

| Term | Meaning | Example in Parcel |
| --- | --- | --- |
| Trace | One request or task, start to finish | One "Where is my order?" request |
| Span | A timed step of your code | `retrieve_docs`, `rerank`, `guardrail_check` |
| Generation | A span that is an LLM call, with model, input, output, tokens, cost | The call that writes the answer |
| Tool call | A span for a tool the model invoked, with arguments and result | `lookup_order(order_id="o-1001")` |
| Event | A point-in-time marker | "guardrail blocked output" |
| Session | A group of traces from one conversation | All turns of one chat |
| User id | The (pseudonymous) end user | A hashed `u-1` |
| Metadata and tags | Free-form filters | `feature=order-help`, `prompt_version=7` |
| Score | A quality number or label on a trace | `user_thumbs=1`, `groundedness=0.8` |

Here is what one trace looks like.

```mermaid
flowchart TD
    T["Trace: support-request<br/>user u-1, session s-42"] --> G["Span: guardrail_input"]
    T --> R["Span: retrieve<br/>top_k=5, 3 chunks"]
    T --> L1["Generation: plan<br/>model A, 1.2k in, 80 out"]
    L1 --> TC["Tool: lookup_order"]
    T --> L2["Generation: answer<br/>model A, 2.1k in, 220 out"]
    T --> GO["Span: guardrail_output"]
```

A sample trace written as text, with timings:

```text
support-request                       1.9 s   cost 0.0041
  guardrail_input                     0.01 s
  retrieve (3 chunks)                 0.18 s
  plan (generation, model A)          0.60 s  in 1,200  out 80
    lookup_order (tool)               0.12 s
  answer (generation, model A)        0.95 s  in 2,100  out 220
  guardrail_output                    0.02 s
```

From this one trace you can answer: what did the model see, what did it return, which tools ran, how long did each step take, and how much did it cost?

**In short:** a trace is one request, spans are its steps, and generations are the model calls.

## Langfuse in depth

Langfuse is an open-source platform for LLM tracing, prompt management, evaluation, datasets, and metrics. It is one concrete implementation of the ideas above. Other LLM observability products exist, and any OpenTelemetry backend can also work. APIs change, so confirm details in the current Langfuse docs. The examples use the Python SDK v3 style, built on OpenTelemetry.

### Run Langfuse

**Cloud.** Create a project, choose a region (EU or US, which matters for data residency), and copy the keys.

**Self-host with Docker Compose.** This is good for local work and small setups. The repository ships a `docker-compose.yml` with the web app, a worker, and backing stores (Postgres, ClickHouse, Redis, object storage). Check the self-hosting docs for the current component list and production advice. Kubernetes with Helm is the usual route for scale.

```bash
git clone https://github.com/langfuse/langfuse.git
cd langfuse
docker compose up        # the first start takes a few minutes
# open http://localhost:3000, create an account and a project, copy the keys
```

Change the default secrets in the compose file before you expose it beyond your laptop.

Set environment variables for your app:

```bash
export LANGFUSE_PUBLIC_KEY="pk-lf-..."
export LANGFUSE_SECRET_KEY="sk-lf-..."
export LANGFUSE_HOST="http://localhost:3000"   # or your cloud region URL
pip install langfuse openai anthropic
```

Newer SDK versions may also accept `LANGFUSE_BASE_URL`. Check the SDK docs for the name your version expects.

### Step 1: your first trace with `@observe`

Analogy: `@observe()` is a stopwatch and notebook you clip onto a function. It records the inputs, outputs, and time. Nested decorated functions become nested spans.

```python
# trace_basic.py
from langfuse import get_client, observe

langfuse = get_client()

@observe()
def retrieve(query: str) -> list[str]:
    return ["Refunds are available within 30 days of delivery.",
            "Standard shipping takes 3-5 business days."]

@observe()
def handle_request(question: str) -> str:
    ctx = retrieve(question)
    return f"Based on {len(ctx)} help articles: you can return items within 30 days."

print(handle_request("Can I return my order?"))
langfuse.flush()   # important in short-lived scripts
```

Output in the terminal:

```text
Based on 2 help articles: you can return items within 30 days.
```

In the Langfuse UI you will see one trace `handle_request` with a child span `retrieve`. The inputs and outputs are filled in for you.

### Step 2: mark an LLM call as a generation

A generation is a span with model and token details. With `as_type="generation"` and `update_current_generation`, Langfuse can show usage and compute cost.

```python
from langfuse import get_client, observe

langfuse = get_client()

@observe(as_type="generation", name="answer-generation")
def generate(question: str, context: list[str]) -> str:
    # Pretend LLM call. Attach the model name and token usage.
    langfuse.update_current_generation(
        model="example-model",
        usage_details={"input": 420, "output": 55},
    )
    return "You can return items within 30 days of delivery."
```

For models Langfuse knows, it infers cost from the model name and usage. For custom models, define prices in Langfuse's model settings, or send your own cost (shown in the lab).

### Step 3: the OpenAI drop-in wrapper

For OpenAI-compatible calls, replace `import openai` with the Langfuse wrapper. Each call is traced with model, parameters, input, output, tokens, and cost.

```python
# trace_openai.py
import os

from langfuse import get_client, observe, propagate_attributes
from langfuse.openai import openai   # drop-in replacement for `import openai`

MODEL = os.environ.get("CHAT_MODEL", "gpt-4o-mini")   # check your provider's current model list

@observe()
def answer(question: str, user_id: str, session_id: str) -> str:
    with propagate_attributes(
        user_id=user_id, session_id=session_id,
        tags=["support", "parcel"], metadata={"feature": "order-help"},
    ):
        resp = openai.chat.completions.create(
            model=MODEL,
            messages=[
                {"role": "system", "content": "You are Parcel's support assistant. Be concise."},
                {"role": "user", "content": question},
            ],
            max_tokens=200,
            name="answer-generation",   # Langfuse-specific kwarg that names the generation
        )
    return resp.choices[0].message.content

print(answer("What is your return window?", user_id="u-1", session_id="s-42"))
get_client().flush()
```

Points to know:

- Each OpenAI call makes its own trace unless it runs inside an `@observe` function. Decorate your request handler to group calls.
- `propagate_attributes` sets user id, session id, tags, and metadata on everything created inside the block. Confirm the exact parameters in your SDK version.
- For streaming, set `stream_options={"include_usage": True}`. The final chunk carries usage and has an empty `choices` list.
- Other providers work through their own integrations, OpenAI-compatible endpoints, or framework integrations. Otherwise create generations by hand, as in the next step.

### Step 4: manual observations for any provider

Use the context manager when no integration fits, for example for Claude or Gemini clients.

```python
from langfuse import get_client

langfuse = get_client()

with langfuse.start_as_current_observation(
    as_type="span", name="support-pipeline", input={"question": "Where is my order?"}
) as root:
    with langfuse.start_as_current_observation(
        as_type="generation", name="answer", model="claude-sonnet-5-5"
    ) as gen:
        # ... call the provider here ...
        gen.update(
            output="It shipped yesterday.",
            usage_details={"input": 900, "output": 40},
            cost_details={"input": 0.0027, "output": 0.0006},   # optional, USD; inferred if omitted
        )
    root.update(output={"answer": "It shipped yesterday."})
langfuse.flush()
```

Two notes from the Langfuse docs. If you pass `cost_details`, Langfuse uses them instead of inferring cost. And the usage buckets must not overlap: `input` should exclude cached input tokens, and `output` should exclude reasoning tokens.

### Step 5: tool calls

Wrap each tool with `@observe(name="tool:lookup_order")`. Arguments and results are captured. A tool that raises shows as an error. You can then count tool failures per tool.

```python
@observe(name="tool:lookup_order")
def lookup_order(order_id: str) -> dict:
    if order_id != "o-1001":
        raise KeyError(order_id)           # shows up as an error on this span
    return {"status": "shipped", "eta": "Friday"}
```

### Step 6: scores

A score is a number or label attached to a trace. Sources: user thumbs, automated checks, LLM judges, human review.

```python
from langfuse import get_client, observe

langfuse = get_client()

@observe()
def handle(question: str) -> str:
    answer = "Refunds take 5-7 days."
    langfuse.score_current_trace(name="schema_valid", value=1.0, data_type="NUMERIC")
    return answer
```

Later, a feedback endpoint that knows only the trace id can post a score:

```python
def record_feedback(trace_id: str, thumbs_up: bool, comment: str = ""):
    langfuse.create_score(
        trace_id=trace_id,
        name="user_thumbs",
        value=1.0 if thumbs_up else 0.0,
        data_type="NUMERIC",
        comment=comment,
    )
```

Return the trace id to your client so the UI can post feedback against it. The SDK exposes a way to read the current trace id. Check the reference for the helper name in your version.

### Step 7: datasets and experiments

A dataset is a list of inputs with optional expected outputs. An experiment runs a task function over a dataset, scores each result, and saves a run you can compare. This is how you test a prompt or model change before rollout.

First create a dataset (run once):

```python
from langfuse import get_client

langfuse = get_client()
langfuse.create_dataset(name="parcel-faq", description="Support questions with key facts")
for q, fact in [("What is the return window?", "30 days"),
                ("How long does standard shipping take?", "3-5 business days")]:
    langfuse.create_dataset_item(
        dataset_name="parcel-faq", input={"question": q}, expected_output={"fact": fact}
    )
```

Then define the task and the scoring functions:

```python
import os
from langfuse import Evaluation
from langfuse.openai import openai

MODEL = os.environ.get("CHAT_MODEL", "gpt-4o-mini")

def task(*, item, **kwargs):
    r = openai.chat.completions.create(
        model=MODEL,
        messages=[
            {"role": "system", "content": "Parcel policy: returns within 30 days; standard shipping 3-5 business days."},
            {"role": "user", "content": item.input["question"]},
        ],
        max_tokens=100,
    )
    return r.choices[0].message.content

def contains_fact(*, input, output, expected_output, **kwargs):
    ok = expected_output["fact"].lower() in output.lower()
    return Evaluation(name="contains_fact", value=1.0 if ok else 0.0)

def average(*, item_results, **kwargs):
    vals = [e.value for r in item_results for e in r.evaluations if e.name == "contains_fact"]
    return Evaluation(name="avg_contains_fact", value=sum(vals) / len(vals) if vals else None)
```

Finally run the experiment:

```python
dataset = langfuse.get_dataset("parcel-faq")
result = dataset.run_experiment(
    name=f"faq-{MODEL}", task=task, evaluators=[contains_fact], run_evaluators=[average]
)
print(result.format())
langfuse.flush()
```

Run it again with a different `CHAT_MODEL` and compare the two runs in the UI. For rubrics, judges, and regression gates see [AI evaluation](/learn/ai/ai-evaluation). Langfuse is where you store and compare the results.

### Step 8: prompt management with versions and labels

Analogy: a recipe card box. Each edit makes a new numbered card (a version). A sticky note (a label such as `production`) marks the card the kitchen uses. Moving the sticky note is the rollout, and moving it back is the rollback.

Without a registry, every wording change needs a deploy. With one, the app fetches the prompt by name and label.

Publish a new version:

```python
from langfuse import get_client

langfuse = get_client()

# Creating a prompt with an existing name adds a new version.
langfuse.create_prompt(
    name="parcel-support-system",
    type="chat",
    prompt=[
        {"role": "system",
         "content": "You are Parcel's support assistant. Tone: {{tone}}. Answer only from the context.\nContext:\n{{context}}"},
        {"role": "user", "content": "{{question}}"},
    ],
    labels=["staging"],     # promote to production later, in the UI or via the API
)
```

Fetch and use it:

```python
import os
from langfuse.openai import openai

MODEL = os.environ.get("CHAT_MODEL", "gpt-4o-mini")

def answer(question: str, context: str) -> str:
    # Fetch the version labelled "production". Check the SDK reference for `label=` / `version=`.
    prompt = langfuse.get_prompt("parcel-support-system", type="chat", label="production")
    messages = prompt.compile(tone="friendly", context=context, question=question)
    resp = openai.chat.completions.create(
        model=MODEL, messages=messages,
        langfuse_prompt=prompt,      # links this generation to the exact prompt version
        max_tokens=250,
    )
    return resp.choices[0].message.content
```

Linking the generation to the prompt version lets Langfuse show latency, cost, and scores per version. That is what makes A/B comparison and regression hunting possible. The SDK caches prompts and refreshes in the background, so a registry outage does not stop your app. Keep a local fallback prompt for cold starts.

**In short:** decorate your functions, use the OpenAI wrapper, then add scores, datasets, and versioned prompts.

## OpenTelemetry and the GenAI semantic conventions

OpenTelemetry (OTel) is a vendor-neutral standard for traces, metrics, and logs. Analogy: it is like a standard electrical plug. Any app that speaks it can feed any backend that accepts it. Langfuse's v3 Python SDK is built on it.

Why it matters: LLM spans can appear in the same trace as your HTTP, database, and queue spans. Then you can see that a slow answer was caused by a slow vector query, not the model.

The OTel project defines semantic conventions for generative AI. These are standard attribute names so tools understand your spans.

| Group | Examples |
| --- | --- |
| Operation and provider | `gen_ai.operation.name` (such as `chat`), `gen_ai.provider.name` |
| Request and response | `gen_ai.request.model`, `gen_ai.response.model`, temperature, max tokens |
| Token usage | `gen_ai.usage.input_tokens`, `gen_ai.usage.output_tokens` |
| Metrics | `gen_ai.client.token.usage`, `gen_ai.client.operation.duration` |
| Agents, tools, MCP | Conventions are being defined |

Caveats. These conventions have had "development" status and have changed, including renames (an older name for the provider attribute was `gen_ai.system`) and moves in where prompt and completion content is recorded. Content capture is usually opt-in because it can hold PII. The conventions now live in a dedicated GenAI semantic conventions repository. Check the current docs before depending on exact names, and prefer instrumentation libraries that track the spec for you.

A manual span with those attribute names (`pip install opentelemetry-sdk`):

```python
from opentelemetry import trace
from opentelemetry.sdk.trace import TracerProvider
from opentelemetry.sdk.trace.export import ConsoleSpanExporter, SimpleSpanProcessor

provider = TracerProvider()
provider.add_span_processor(SimpleSpanProcessor(ConsoleSpanExporter()))
trace.set_tracer_provider(provider)
tracer = trace.get_tracer("parcel.support")

with tracer.start_as_current_span("chat example-model") as span:
    span.set_attribute("gen_ai.operation.name", "chat")
    span.set_attribute("gen_ai.provider.name", "openai")
    span.set_attribute("gen_ai.request.model", "example-model")
    # ... call the model ...
    span.set_attribute("gen_ai.usage.input_tokens", 420)
    span.set_attribute("gen_ai.usage.output_tokens", 55)
```

The console prints the span as JSON, including those attributes. To ship spans to a backend, swap in an OTLP exporter. Langfuse can also receive OTLP traces, so you can instrument with OTel and keep its UI. Check its OpenTelemetry docs for the endpoint and headers.

| Approach | Strengths | Weaknesses |
| --- | --- | --- |
| LLM-specific platform (Langfuse and similar) | Prompt, cost, score, dataset UI out of the box | Another system to run or pay for |
| Generic OTel backend (Jaeger, Tempo, Datadog, Honeycomb) | One place for all telemetry, mature alerting | Less LLM-aware; you build cost and eval views |
| Both (OTel in, export to both) | No lock-in, best of each | More configuration |
| Home-grown logging to a table | Cheap to start | Hard to see nested steps; PII risk if unmanaged |

**In short:** OTel is the neutral standard, and the GenAI attribute names are still evolving.

## Metrics to monitor

Traces debug one request. Metrics tell you if the system is healthy overall.

| Metric | Why it matters | Notes |
| --- | --- | --- |
| Latency p50, p95, p99 | Users feel the tail, not the average | Break down by step and model |
| Time to first token (TTFT) | How fast a streaming UI feels | Depends on prompt length and provider load |
| Tokens per second (output) | Generation speed | Long answers take longer |
| Error rate | Provider 5xx, timeouts, 429s, schema failures | Count attempts too, since retries hide errors |
| Refusal rate | "I cannot help" answers | A jump often follows a prompt or model change |
| Cost per request, user, feature, tenant | Finds expensive paths | Needs token accounting |
| Tokens per request | Early warning for prompt bloat | Watch history growth |
| Cache hit rate | Savings from caches | Separate provider prompt cache from your own |
| Quality scores | Groundedness, thumbs rate, judge scores | Sample if judging is costly |
| Tool failure rate | Agents break when tools fail | Per tool |
| Retrieval hit rate | Did retrieval find a useful chunk? | Proxy: "no context found" rate |
| Guardrail and policy events | Attack and abuse signals | See [AI security](/learn/ai/ai-security) |
| Steps per agent task | Detects loops | Alert on p99 |

A quick example of why percentiles matter. Ten requests take 1, 1, 1, 1, 1, 1, 1, 1, 1, and 30 seconds. The average is 3.9 seconds, which describes nobody. The p50 is 1 second and the p99 is about 30 seconds, which tells the truth.

### Dashboards

Build a few, not dozens:

1. **Service health:** request rate, error rate, latency percentiles, TTFT, by model.
2. **Cost:** spend per hour and day, per feature, per tenant, top 10 users, tokens per request, cache hit rate.
3. **Quality:** thumbs-up rate, judge scores, refusal rate, groundedness, by prompt version.
4. **Agent health:** steps per task, tool failure rate, timeouts, loop-limit hits.

### Sample alert rules

Write alerts as plain rules before you wire a tool. These are examples. Learn real thresholds from a baseline week.

```yaml
alerts:
  - name: error-rate-high
    when: "error_rate > 5% for 5m"
    notify: engineering
  - name: latency-slo
    when: "p95_latency > 6s for 10m"
    notify: engineering
  - name: spend-spike
    when: "spend_per_hour > 3 x (same hour, 4-week median)"
    notify: [engineering, budget-owner]
  - name: user-over-cap
    when: "user_daily_cost > 5.00"
    notify: security
  - name: quality-drop
    when: "thumbs_down_rate(prompt_version=latest) > 2 x thumbs_down_rate(previous)"
    notify: engineering
  - name: rate-limit-near
    when: "provider_429_rate > 1% for 5m"
    notify: engineering
```

Send cost alerts to the engineering channel and the budget owner. Send abuse alerts to security.

**In short:** watch tail latency, cost, errors, refusals, and quality, not averages.

## Cost engineering

### Token accounting

A token is a chunk of text, roughly three-quarters of a word in English. Providers bill per token, with separate prices for input and output.

```text
request cost = input_tokens x input_price + output_tokens x output_price
```

Refinements:

- Cached input tokens usually cost less.
- Output tokens usually cost several times more than input tokens.
- Reasoning tokens (for reasoning models) bill as output even if you do not see them.
- Images and audio have their own accounting.

Prices change often and differ by provider and model. Keep them in one config table and read current numbers from the provider's pricing page. This lesson uses made-up round numbers.

Record input, output, and cached tokens, plus model, feature, and user, on every call. Use the usage the provider returns for billing-grade accounting. A local tokenizer (such as `tiktoken` for OpenAI models) is for estimating before a call.

### Worked example: one request

Illustrative prices: input 1.00 and output 4.00 per million tokens. A request has 1,000 input tokens and 200 output tokens.

```text
Step 1  input cost  = 1,000 / 1,000,000 x 1.00 = 0.00100
Step 2  output cost =   200 / 1,000,000 x 4.00 = 0.00080
Step 3  total       = 0.00100 + 0.00080        = 0.00180
```

### Worked example: a monthly forecast

Now scale it. Illustrative prices: input 1.00, output 4.00, cached input 0.10 per million. Parcel handles 200,000 chats a month, one request each.

An average request has a 600-token system prompt, 1,800 tokens of retrieved context, and 400 tokens of history plus the question. That is 2,800 input tokens. The output is 250 tokens.

```text
Step 1  input cost per request  = 2,800 / 1,000,000 x 1.00 = 0.0028
Step 2  output cost per request =   250 / 1,000,000 x 4.00 = 0.0010
Step 3  per request             = 0.0028 + 0.0010           = 0.0038
Step 4  per month               = 0.0038 x 200,000          = 760
```

Now apply optimisations one at a time. Each row builds on the previous one.

**Optimisation 1: prompt caching.** The 600-token system prompt is identical every time. Assume 80% of requests hit the cache.

```text
Cached part per request  = 600 x (0.8 x 0.10 + 0.2 x 1.00) = 600 x 0.28 = 168 effective tokens
Other input              = 2,800 - 600 = 2,200
Effective input          = 2,200 + 168 = 2,368
Cost per request         = 2,368 / 1,000,000 x 1.00 + 0.0010 = 0.003368
Per month                = 0.003368 x 200,000 = 674
```

**Optimisation 2: trim retrieved context from 1,800 to 1,000 tokens** (fewer, reranked chunks).

```text
Effective input  = 2,368 - 800 = 1,568
Cost per request = 0.001568 + 0.0010 = 0.002568
Per month        = 514
```

**Optimisation 3: cap output at 150 tokens** with a "be concise" instruction.

```text
Output cost      = 150 / 1,000,000 x 4.00 = 0.0006
Cost per request = 0.001568 + 0.0006 = 0.002168
Per month        = 434
```

**Optimisation 4: route 70% of traffic to a model 5x cheaper** (assume the same token counts).

```text
Cost per request = 0.3 x 0.002168 + 0.7 x (0.002168 / 5)
                 = 0.000650 + 0.000304 = 0.000954
Per month        = 191
```

| Change | Monthly cost |
| --- | --- |
| Baseline | 760 |
| + prompt caching | 674 |
| + trim context | 514 |
| + cap output | 434 |
| + route 70% to cheaper model | 191 |

The shape matters more than the numbers. No single trick dominates, but they multiply. The biggest lever is usually which model handles which traffic, then how much context you send. After each change, run an offline experiment. A cheaper wrong answer is not a saving.

A helper you can adapt:

```python
from dataclasses import dataclass

@dataclass
class Price:            # per million tokens; ILLUSTRATIVE, read yours from the provider
    input: float
    output: float
    cached_input: float

def request_cost(p: Price, in_tok: int, out_tok: int, cached_tok: int = 0) -> float:
    fresh = in_tok - cached_tok
    return (fresh * p.input + cached_tok * p.cached_input + out_tok * p.output) / 1_000_000

p = Price(input=1.00, output=4.00, cached_input=0.10)
per_req = request_cost(p, in_tok=2_800, out_tok=250, cached_tok=480)
print(f"per request: {per_req:.5f}  monthly at 200k: {per_req * 200_000:,.0f}")
```

Output:

```text
per request: 0.003368  monthly at 200k: 674
```

### Model routing and cascading

Analogy: you send simple questions to the front desk and hard ones to a specialist. Not every question needs your strongest model.

- **Static routing:** by feature. FAQ uses a small model, contract analysis a large one.
- **Classifier routing:** a cheap model or rules judge difficulty and pick a model.
- **Cascade:** try the small model first. Accept if a check passes (valid schema, grounded, confident). Otherwise escalate.

```mermaid
flowchart LR
    Q["Request"] --> S["Small model"]
    S --> C{"Check passes?<br/>schema, grounded,<br/>confidence"}
    C -->|"yes"| R["Return answer"]
    C -->|"no"| L["Large model"]
    L --> R
```

A cascade saves money only if the small model succeeds often enough. Example with illustrative costs: small = 1 unit, large = 5 units.

```text
Small succeeds 80%:  cost = 1 + 0.2 x 5 = 2.0 units per request   (vs 5.0 always-large)
Small succeeds 20%:  cost = 1 + 0.8 x 5 = 5.0 units per request   (no saving)
```

Log which model answered, so you can see the escalation rate.

### Prompt caching

Provider-side prompt caching gives a discount and a speedup when a prompt starts with the same text as a recent one. Put stable content first (system instructions, tool definitions, fixed examples) and variable content last (retrieved chunks, user message).

```text
Bad:   "Today is 2026-12-07. User: Jo. You are Parcel's assistant... [rules]... [question]"
Good:  "You are Parcel's assistant... [rules]... Today is 2026-12-07. User: Jo. [question]"
```

In the bad version the date and name come first, so the start of the prompt changes on every request and nothing is cached. Some providers cache automatically above a minimum length. Others need cache breakpoints, for example Anthropic's `cache_control`. Minimum size, time to live, and price differ, so verify in the provider docs.

### Semantic caching

A semantic cache returns a stored answer when a new question is close enough, in meaning, to an old one. It can make repeated questions nearly free. It also has real risks.

| Risk | Example | Fix |
| --- | --- | --- |
| Wrong answer for a subtly different question | "refund for order A" vs "refund for order B" | High similarity threshold; do not cache user-specific questions |
| Stale answer after a policy change | Old return window served for weeks | Version and TTL entries; invalidate on document changes |
| Cross-user leak | Answer with someone's address cached for another user | Key by tenant; never cache personal-data answers across users (see [AI security](/learn/ai/ai-security)) |

An exact-match cache (hash of normalised text) is the safe first step.

### Other levers

| Lever | How | Watch out for |
| --- | --- | --- |
| Shorter prompts | Remove redundant text, compress examples, drop unused tools | Test for quality drops |
| Output limits | `max_tokens`, concise style, structured output | Truncated answers; handle a length stop reason |
| Context pruning | Fewer reranked chunks, summarise old turns | Losing needed facts |
| Batching | Provider batch APIs for offline work (evals, embeddings) usually cost less for delayed results | Not for interactive paths |
| Embedding cache | Cache embeddings by content hash | Re-embed when the model changes |
| Fewer calls | Merge steps, cap agent loops | Over-merging hurts quality |
| Smaller specialised models | Fine-tuned or distilled for narrow tasks | Maintenance cost |
| Self-hosting | Cheaper at sustained high volume (see [AI infrastructure](/learn/ai/ai-infrastructure-vllm-and-model-serving)) | Needs high utilisation |

### Budgets and per-tenant quotas

Reporting is not control. Enforce limits.

1. **Soft budget:** alert at 50%, 80%, and 100% of the monthly budget per feature and tenant.
2. **Hard cap:** check a quota before each call. When exceeded, degrade (smaller model, shorter answers), queue, or refuse with a clear message.
3. **Provider limits:** set spend limits and project-scoped keys at the provider as a backstop.
4. **Per-feature keys:** separate keys (or gateway virtual keys) per feature and environment, so you can attribute spend and revoke one key.
5. **Tenant pricing:** if you resell AI features, meter tokens per tenant so pricing matches cost.

A pre-call check looks like this:

```python
def within_budget(spent_today: float, daily_cap: float, est_cost: float) -> str:
    if spent_today + est_cost > daily_cap:
        return "refuse"
    if spent_today + est_cost > 0.8 * daily_cap:
        return "degrade"      # switch to the small model, shorten the answer
    return "ok"

print(within_budget(spent_today=4.10, daily_cap=5.00, est_cost=0.02))   # degrade
```

**In short:** count tokens, route to cheaper models, cache stable prefixes, and enforce budgets.

## Latency engineering

Latency has three parts: time to first token (input processing and queueing), generation time (output tokens divided by speed), and your own overhead (retrieval, tools, guardrails, network).

Worked example. A request has retrieval 0.2 s, an input guardrail 0.1 s, an order lookup 0.3 s, and a model call of 1.5 s. Run in sequence, that is 2.1 s. If retrieval, guardrail, and lookup run in parallel, the wait before the model call is the longest of the three, 0.3 s, so the total is 1.8 s.

| Technique | Effect | Notes |
| --- | --- | --- |
| Streaming | Greatly lowers perceived latency | Show tokens as they arrive; output guardrails on partial text need care |
| Parallel calls | Cuts wall-clock time | Run independent steps with `asyncio.gather` |
| Smaller or faster model | Lowers TTFT and generation time | Combine with routing |
| Shorter prompts and outputs | Lower TTFT and generation time | Also cheaper |
| Prompt caching | Lowers TTFT on long stable prefixes | See above |
| Exact or semantic cache | Near-instant on hits | See above |
| Speculative work | Start likely-needed work early, such as prefetching retrieval for the probable intent | Wasted work if wrong; measure |
| Timeouts, hedging, fallback | Protects p99 | Beware duplicate side effects for tool calls |
| Connection reuse | Avoids repeated TLS setup | Reuse the HTTP client |

Parallel steps in code:

```python
import asyncio

async def handle(question: str, user_id: str):
    docs, order, verdict = await asyncio.gather(
        retrieve(question),
        lookup_recent_order(user_id),
        input_guardrail(question),
    )
    if not verdict.allowed:
        return "Sorry, I can't help with that."
    return await generate(question, docs, order)
```

Measure each step in the trace before optimising. The slow part is often not the model.

**In short:** stream, run independent steps in parallel, and measure each step first.

## Versioning, rollout, and rollback

Anything that changes behaviour is a release: the prompt, model id, tool definitions, retrieval settings, guardrails, even temperature. Version them together.

- Pin dated model versions where offered. "Latest" aliases change under you. Track deprecation notices.
- Store prompt version, model id, and a config hash in trace metadata, so every answer maps to an exact release.
- Gate changes on an offline experiment with a fixed dataset.

### Rollout strategies

| Strategy | How | When |
| --- | --- | --- |
| Shadow | Run the new variant on real traffic but hide its output; compare offline | Safest first step; costs extra tokens |
| Canary | Send 1 to 5% of traffic (or internal users) to the new variant | Catch regressions with a small blast radius |
| A/B test | Split traffic, compare success metrics with enough samples | Choosing between two reasonable options |
| Label flip | Move the prompt registry label (`production`, `staging`) | Prompt-only changes |
| Feature flags | Per-tenant or per-user flags | Gradual rollout, instant kill switch |

```mermaid
flowchart LR
    DS["Offline experiment<br/>fixed dataset"] -->|"pass"| SH["Shadow traffic"]
    SH -->|"no regressions"| CA["Canary 5%"]
    CA -->|"metrics ok"| FULL["100%"]
    CA -->|"regression"| RB["Rollback<br/>flip label or flag"]
    FULL -->|"regression"| RB
```

A simple canary split in code. Hashing the user id keeps each user on one variant.

```python
import hashlib

def variant_for(user_id: str, canary_percent: int = 5) -> str:
    bucket = int(hashlib.sha256(user_id.encode()).hexdigest(), 16) % 100
    return "new" if bucket < canary_percent else "stable"

print(variant_for("u-1"), variant_for("u-2"))
```

**Rollback** must be one action with no deploy: move the prompt label back, flip the flag, or switch the model alias in your gateway. Rehearse it. Decide rollback triggers (error rate, refusal rate, negative feedback rate, cost per request) before the rollout.

For A/B tests, set the primary metric up front (for example thumbs-up rate), plus guardrail metrics (cost, latency), the sample size, and the stopping rule. LLM output is noisy, so small differences need many samples.

**In short:** treat every prompt or model change as a release with a one-step rollback.

## Feedback loops

The cheapest improvement data is your own production traffic.

1. **Collect:** thumbs, a short reason, corrections ("this was wrong, the right answer is..."), escalations, and implicit signals such as rephrasing the same question.
2. **Attach:** record feedback as scores on the trace.
3. **Triage:** review negative traces weekly. Name the cause: retrieval miss, bad prompt, missing knowledge, tool failure, model error, or user misunderstanding.
4. **Promote to datasets:** add failing cases with the corrected answer, plus a few good cases to avoid overfitting.
5. **Fix and verify:** change the prompt, retrieval, or knowledge base, run the experiment, then roll out.

A failing trace becomes a dataset item like this:

```python
langfuse.create_dataset_item(
    dataset_name="parcel-regression",
    input={"question": "How long do I have to return a kettle?"},
    expected_output={"fact": "30 days"},
    metadata={"source_trace_id": "abc123", "cause": "stale document"},
)
```

Redact PII before copying production text into datasets, and restrict access. User corrections are untrusted input. Do not feed them straight into a knowledge base or fine-tuning set without review, because that is a data poisoning path.

**In short:** turn user feedback into reviewed dataset cases.

## Incident debugging with traces: a worked example

Report: a customer says the assistant said "Refunds are available for 60 days", but policy says 30. Support sends a screenshot and a time.

**Step 1: find the trace.** Filter by user id and time, or by session. Open it:

```text
support-request          user u-77   prompt_version 7
  guardrail_input        ok
  retrieve               5 chunks
  answer-generation      model A
  guardrail_output       ok
```

**Step 2: see what the model saw.** Open the generation. The context holds this as chunk 2:

```text
"Holiday returns: items bought in November may be returned for 60 days."
```

Chunk 1 is the real policy: "30 days". The model blended them.

**Step 3: check retrieval.** The `retrieve` span shows scores:

```text
chunk 1  return-policy        0.81
chunk 2  holiday-returns      0.78    <- expired seasonal article
```

Retrieval worked as designed. The corpus contained a stale document. The model did not hallucinate. It used bad context faithfully.

**Step 4: check the version.** The prompt version diff shows version 7, two days ago, added: "if multiple policies apply, prefer the most generous". That made blending more likely. Grouping traces by prompt version shows thumbs-down rising from 3% to 9% since version 7.

**Step 5: mitigate and fix.**

- Move the `production` label back to version 6 (immediate).
- Add a `valid_until` filter in retrieval and expire the holiday article.
- Add the failing question and the correct answer to the regression dataset.
- Add a test that expired documents are never retrieved.

**Step 6: verify.** Run the experiment on the dataset with the fix, then canary, then promote.

**Postmortem notes.** Root causes: no document expiry, an instruction change with no offline test, and no alert on negative feedback by prompt version. Add that alert.

Without the trace you would have guessed "the model hallucinated" and tweaked the prompt. The trace showed the cause was data and a prompt change. Most "model errors" are context errors.

**In short:** most wrong answers are context problems, which only a trace reveals.

## Data retention and PII in traces

Traces hold full prompts and outputs, often the most sensitive records you keep. Treat the observability stack like a regulated data store.

- **Minimise capture.** Disable input and output capture per function, for example `@observe(capture_input=False, capture_output=False)`.
- **Redact before logging.** The Langfuse SDK has a masking hook. The documented legacy form is `Langfuse(mask=fn)`, where `fn` takes keyword-only `data` and returns the masked value. Newer setups can use span-level masking. Check the current docs for the recommended option.
- **Pseudonymise user ids.** Log a hashed id, not an email.
- **Control access.** Use project roles and audit access.
- **Set retention.** For example 30 to 90 days for raw content and longer for aggregate metrics. Support erasure by user id.
- **Mind residency.** Pick a cloud region that matches your obligations, or self-host inside your boundary.
- **Scrub secrets.** Remove `Authorization` headers and API keys.
- **Sample.** At high volume, keep 100% of errors and negative-feedback traces and sample the rest.

A masking function that redacts emails:

```python
import re
from typing import Any
from langfuse import Langfuse

EMAIL = re.compile(r"\b[\w.+-]+@[\w-]+\.[\w.-]+\b")

def mask(*, data: Any, **kwargs: Any) -> Any:
    if isinstance(data, str):
        return EMAIL.sub("<EMAIL>", data)
    if isinstance(data, dict):
        return {k: mask(data=v) for k, v in data.items()}
    if isinstance(data, list):
        return [mask(data=v) for v in data]
    return data

langfuse = Langfuse(mask=mask)
```

A trace input `"My email is jo@example.com"` is stored as `"My email is <EMAIL>"`. Reuse the stronger redaction functions from [AI security](/learn/ai/ai-security).

**In short:** traces are sensitive data, so mask, restrict, and expire them.

## AI gateways

An AI gateway is a proxy between your apps and model providers. Analogy: a switchboard operator. Apps call one number and the operator connects them to the right provider, keeps the bills, and reroutes when a line is down.

Your code calls the gateway with an OpenAI-compatible API. LiteLLM Proxy is a well-known open-source example, and there are cloud and commercial options. Verify features in the docs of whichever you choose.

| Capability | Benefit |
| --- | --- |
| One API for many providers | Swap models with config, not code |
| Routing and fallbacks | Retry on provider B when A is down or rate-limited |
| Virtual keys | Per-team or per-feature keys that hide real provider keys and revoke independently |
| Budgets and rate limits | Spend caps and request limits per key, user, or team |
| Central logging and cost | One place to attribute spend; forward to Langfuse or OTel |
| Caching | Shared exact or semantic cache |
| Guardrail hooks | Central PII redaction and moderation |

```mermaid
flowchart LR
    A["App: support"] --> GW["AI gateway<br/>keys, budgets, routing,<br/>cache, logging"]
    B["App: search"] --> GW
    GW --> P1["Provider A"]
    GW --> P2["Provider B"]
    GW --> P3["Self-hosted model"]
    GW --> LF["Langfuse / OTel"]
```

Trade-offs. The gateway becomes a critical dependency, so run it highly available. It adds a hop of latency. It concentrates keys and data, so secure it like a secrets service. It pays off with several apps, several providers, or a need for central budgets. For one app and one provider, the provider SDK plus a thin wrapper is fine.

A LiteLLM-style config (names illustrative; check the current docs):

```yaml
model_list:
  - model_name: support-small
    litellm_params:
      model: openai/gpt-4o-mini            # check the provider's current model list
      api_key: os.environ/OPENAI_API_KEY
  - model_name: support-large
    litellm_params:
      model: anthropic/claude-sonnet-5-5
      api_key: os.environ/ANTHROPIC_API_KEY
router_settings:
  num_retries: 2
  fallbacks: [{"support-small": ["support-large"]}]
```

Your apps request `support-small` and never see provider names, so a model swap is a config change.

**In short:** a proxy centralises keys, routing, budgets, and logging at the price of another critical component.

## Hands-on lab: trace the lesson 04 resilient client and build a cost-per-feature report

Goal (2 to 4 hours): add Langfuse tracing to the `ResilientClient` you built in [LLM API engineering](/learn/ai/llm-api-engineering), and produce a cost-per-feature report.

That lesson's `resilient_llm.py` has providers (`ClaudeProvider`, `OpenAIProvider`) with a `complete(system, messages, max_tokens, timeout)` method, plus retry, backoff, fallback, a circuit breaker, and cost in `LLMResult.cost_usd`. We will not change it. We wrap each provider so every attempt becomes a Langfuse generation. Retries and fallbacks then show up in the trace by themselves.

Setup: save the client code from lesson 04 as `resilient_llm.py` in your project. Have Langfuse running with the environment variables above, plus `ANTHROPIC_API_KEY` and optionally `OPENAI_API_KEY`. Run `pip install langfuse anthropic openai`.

### Piece 1: a traced provider wrapper

Analogy: a thin glass case around each provider. The provider works as before, and the case records everything that goes in and out.

```python
# traced.py
from __future__ import annotations

from langfuse import get_client

from resilient_llm import FatalError, LLMResult, Message, ResilientClient, RetryableError

langfuse = get_client()


class TracedProvider:
    """Wraps any provider from lesson 04. Each attempt becomes one Langfuse generation."""

    def __init__(self, inner):
        self.inner = inner
        self.name = inner.name
        self.model = inner.model

    def complete(self, system: str, messages: list[Message], max_tokens: int, timeout: float) -> LLMResult:
        with langfuse.start_as_current_observation(
            as_type="generation",
            name=f"{self.name}-attempt",
            model=self.model,
            input={"system": system, "messages": [m.__dict__ for m in messages]},
            model_parameters={"max_tokens": max_tokens},
        ) as gen:
            try:
                res = self.inner.complete(system, messages, max_tokens, timeout)
            except (RetryableError, FatalError) as e:
                gen.update(level="ERROR", status_message=str(e)[:300],
                           metadata={"error_kind": type(e).__name__})
                raise
            cost = ResilientClient._cost(res)
            gen.update(
                output=res.text,
                usage_details={"input": res.input_tokens, "output": res.output_tokens},
                cost_details={"total": cost},
                metadata={"stop_reason": res.stop_reason, "latency_s": round(res.latency_s, 3)},
            )
            return res
```

What it does: it opens a generation before the call and fills in the model and input. On a retryable or fatal error it marks the generation as an error and re-raises, so the client's retry logic still works. On success it records output, tokens, and cost.

### Piece 2: a traced request handler with a usage ledger

The handler groups every attempt into one trace and tags it with the feature. It also appends one line per request to a local file. That file feeds the report.

```python
# app.py
from __future__ import annotations

import json
import time
from pathlib import Path

from langfuse import get_client, observe, propagate_attributes

from resilient_llm import ClaudeProvider, Message, OpenAIProvider, ResilientClient
from traced import TracedProvider

langfuse = get_client()
LEDGER = Path("usage_ledger.jsonl")

client = ResilientClient(providers=[
    TracedProvider(ClaudeProvider("claude-haiku-5-5")),   # cheap first
    TracedProvider(ClaudeProvider("claude-sonnet-5-5")),  # stronger fallback
    TracedProvider(OpenAIProvider()),                     # other provider as last resort
])


@observe(name="support-request")
def handle(feature: str, user_id: str, session_id: str, question: str, context: str = "") -> str:
    with propagate_attributes(
        user_id=user_id, session_id=session_id,
        tags=[f"feature:{feature}"], metadata={"feature": feature},
    ):
        res = client.complete(
            system=f"You are Parcel's support assistant. Answer briefly using the context.\nContext: {context}",
            messages=[Message("user", question)],
            max_tokens=200,
            purpose=feature,
        )
        with LEDGER.open("a") as f:
            f.write(json.dumps({
                "ts": time.time(), "feature": feature, "user": user_id,
                "provider": res.provider, "model": res.model,
                "input_tokens": res.input_tokens, "output_tokens": res.output_tokens,
                "attempts": res.attempts, "fell_back": res.fell_back, "cost": res.cost_usd,
            }) + "\n")
        return res.text
```

Note that the primary here is the cheap model, so the fallback chain doubles as a small-to-large cascade on errors. The price table in `resilient_llm.py` is placeholder. Replace it with current prices from each provider.

### Piece 3: the cost-per-feature report

This reads the ledger and groups by feature.

```python
# report.py
import json
from collections import defaultdict
from pathlib import Path


def cost_report(path: Path = Path("usage_ledger.jsonl")) -> None:
    rows = [json.loads(line) for line in path.read_text().splitlines() if line.strip()]
    agg = defaultdict(lambda: {"n": 0, "in": 0, "out": 0, "cost": 0.0, "fb": 0})
    for r in rows:
        a = agg[r["feature"]]
        a["n"] += 1
        a["in"] += r["input_tokens"]
        a["out"] += r["output_tokens"]
        a["cost"] += r["cost"]
        a["fb"] += 1 if r["fell_back"] else 0
    total = sum(a["cost"] for a in agg.values()) or 1.0
    print(f"{'feature':<14}{'reqs':>6}{'avg_in':>8}{'avg_out':>9}{'cost':>10}{'share':>8}{'fallback%':>11}")
    for feat, a in sorted(agg.items(), key=lambda kv: -kv[1]["cost"]):
        print(f"{feat:<14}{a['n']:>6}{a['in']/a['n']:>8.0f}{a['out']/a['n']:>9.0f}"
              f"{a['cost']:>10.5f}{a['cost']/total:>8.0%}{a['fb']/a['n']:>11.0%}")
```

### Piece 4: run a demo

```python
# run_demo.py
from app import LEDGER, handle, langfuse
from report import cost_report

LEDGER.unlink(missing_ok=True)
kb = "Returns: 30 days from delivery. Standard shipping: 3-5 business days. Express: 1-2 days."
demo = [
    ("faq", "u-1", "s-1", "What is the return window?", kb),
    ("faq", "u-2", "s-2", "How long is standard shipping?", kb),
    ("order-help", "u-1", "s-1", "Explain what happens after I request a refund.", kb * 5),
    ("summarise", "u-3", "s-3", "Summarise our shipping options in one sentence.", kb * 10),
]
for feature, user, session, q, ctx in demo:
    print(feature, "->", handle(feature, user, session, q, ctx)[:80])
langfuse.flush()
cost_report()
```

Expected output shape (numbers will differ):

```text
faq -> You can return items within 30 days of delivery.
faq -> Standard shipping takes 3-5 business days.
order-help -> After you request a refund, ...
summarise -> We offer standard (3-5 days) and express (1-2 days) shipping.
feature        reqs  avg_in  avg_out      cost   share  fallback%
summarise         1     640       38   0.00093     52%         0%
order-help        1     330       90   0.00062     35%         0%
faq               2      95       20   0.00022     13%         0%
```

### Check it in the Langfuse UI

1. Open Traces. Each `support-request` contains one or more `...-attempt` generations with model, usage, and cost.
2. Filter by tag `feature:summarise`. Compare the cost with your ledger. If they differ, one of the two price tables is wrong, so fix it.
3. Force a failure by setting `ANTHROPIC_API_KEY` to an invalid value. The Claude attempts show as errors, and the OpenAI attempt succeeds. The ledger shows `fell_back: true`.
4. Add a feedback function that posts `create_score` for a trace id, and filter traces by score.

Acceptance criteria:

- Every request makes one trace with user id, session id, and a `feature:` tag. Retries and fallbacks are visible as separate generations.
- The ledger totals are within a few percent of Langfuse's cost view for the same period.
- A feedback function posts a score for a trace id, and you can filter by it.
- The system prompt lives in Langfuse prompt management with a `production` label, and the code links generations to the prompt version.
- Emails in prompts are masked in stored traces.

Stretch goals:

- Add a per-user daily budget check from the ledger that degrades to the cheapest model near the cap.
- Make a dataset from your three lowest-scored traces and run an experiment comparing two models.
- Add an output check (schema, groundedness) and record the escalation rate of the cascade.
- Export the same spans through OpenTelemetry to a second backend.
- Put LiteLLM Proxy in front and attribute spend by virtual key.

## Common mistakes

- **Not tracing until something breaks.** Fix: instrument from the first prototype. The decorator and OpenAI wrapper take minutes.
- **Forgetting to flush in scripts, serverless functions, or workers.** Fix: call `flush()` or `shutdown()` before the process exits.
- **Splitting one request into many unrelated traces.** Fix: wrap the handler in a decorated function or root span, and attach session and user ids.
- **Tracking only averages.** Fix: monitor p95 and p99 latency and the cost of the top 1% of requests and users.
- **Estimating billing cost with your own tokenizer.** Fix: record provider-reported usage, including cached and reasoning tokens. Use local counts only to estimate before a call.
- **Hard-coding prompts so every edit needs a deploy.** Fix: use a prompt registry with versions and labels, link generations to versions, roll back by moving a label.
- **Semantic caching without scoping.** Fix: key by tenant, use a high similarity threshold, version and expire entries, never share personal-data answers across users.
- **Changing a prompt or model with no offline experiment or canary.** Fix: gate on a fixed dataset, then shadow or canary, with rollback triggers set beforehand.
- **Logging raw PII in traces with no retention policy.** Fix: mask before logging, pseudonymise ids, restrict access, set retention and deletion by user.
- **Relying on "latest" model aliases.** Fix: pin dated versions where offered, watch deprecation notices, rerun your experiment on every change.
- **Cost alerts that fire after the invoice.** Fix: hourly spend alerts, per-user caps, and provider-side hard limits.

## Interview and design questions

- **Q: How does LLMOps differ from MLOps?** A: MLOps centres on training and serving your own models with labelled metrics. LLMOps usually operates a prompt, retrieval, tools, and a hosted model. It versions prompts and configs, traces multi-step runs, evaluates open-ended output, controls token cost, and handles provider changes.
- **Q: What belongs in an LLM trace?** A: Nested spans for each step, generations with model, parameters, full input and output, token usage and cost, tool calls with arguments and results, per-step latency, user and session ids, prompt and model versions, scores, and errors.
- **Q: Which metrics go on a dashboard for a production RAG assistant?** A: Latency percentiles and TTFT by model, error and refusal rates, cost per request and feature, tokens per request, cache hit rate, retrieval hit rate, tool failure rate, quality scores and feedback by prompt version, and steps per task for agents.
- **Q: Costs tripled this week. How do you investigate?** A: Group cost by feature, tenant, user, model, and prompt version. Check tokens per request (context bloat, longer outputs), request volume, cache hit rate, retry or fallback spikes, agent loop length, and abuse. Compare with the release timeline, then roll back or cap the culprit.
- **Q: Design a cost-control strategy.** A: Account tokens per request, route by difficulty with a cascade, structure prompts for caching, trim context, cap outputs, batch offline work, set per-feature budgets and per-user quotas enforced before calls, add provider spend limits, and alert on hourly anomalies.
- **Q: When is a semantic cache a bad idea?** A: When answers depend on user data, change often, or when near-duplicate questions need different answers. Use exact-match caching, or scope and expire carefully.
- **Q: How do you roll out a new prompt safely?** A: Run an offline experiment on a fixed dataset, shadow traffic, then a canary at a small percentage with predefined metrics and rollback triggers, then full rollout. Rollback is a label or flag flip.
- **Q: What does OpenTelemetry add over an LLM-specific tool?** A: A vendor-neutral standard that puts LLM spans in the same trace as HTTP, database, and queue spans, avoids lock-in, and reuses mature backends and alerting. The GenAI conventions standardise attribute names but are still evolving.
- **Q: Why use an AI gateway?** A: Central routing and fallbacks, one API across providers, virtual keys, budgets, rate limits, and unified logging. The cost is another critical component and a concentration of secrets.
- **Q: A user says the bot gave a wrong answer yesterday. How do you debug it?** A: Find the trace by user and time, inspect the exact prompt and retrieved context, check retrieval scores and document freshness, check prompt and model version and recent changes, decide whether the cause was data, prompt, retrieval, tool, or model, mitigate by rollback or content fix, then add a regression case.

## Checklist

- [ ] Every LLM request produces one trace with user id, session id, feature tag, and prompt and model versions.
- [ ] Generations record provider-reported token usage and cost, and tool calls and failures are visible.
- [ ] Prompts live in a registry with versions and a `production` label, and generations link to the version.
- [ ] A fixed dataset and an experiment run exist for the main feature.
- [ ] Dashboards cover health, cost, quality, and agent behaviour, and alerts have baselines and owners.
- [ ] Cost per feature, tenant, and user is reported, and budgets and hard caps are enforced before calls.
- [ ] Prompt prefixes are structured for caching, and routing or cascading has been evaluated.
- [ ] Rollout uses shadow or canary with predefined rollback triggers and a one-step rollback.
- [ ] Feedback is captured as scores and flows into datasets after review.
- [ ] Traces are masked, access-controlled, retained for a defined period, and deletable per user.
- [ ] Flush is called in short-lived processes.
- [ ] I know which gateway or provider-side limits protect me from runaway spend.

## Next step

You can now observe, measure, and control a hosted-model application. Next, go below the API: [AI infrastructure with vLLM and model serving](/learn/ai/ai-infrastructure-vllm-and-model-serving) covers running open models yourself, GPU sizing, batching, and when self-hosting beats an API.
