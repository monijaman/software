---
title: "LLM API Engineering"
summary: "Call OpenAI, Claude, and Gemini reliably from production code: tool calling, streaming, structured output, multimodal input, caching, batching, retries, fallback, cost tracking, and tests."
level: Intermediate
tags: [ai, llm, api, python, tool-calling, streaming, reliability]
---

## What you will learn

By the end of this lesson you will be able to:

- Call the OpenAI, Anthropic Claude, and Google Gemini APIs from Python and explain how their request and response shapes differ.
- Manage conversation history yourself, because every model API is stateless.
- Run the full tool-calling loop: schema, model proposes a call, your code runs it, you return the result, repeat.
- Stream tokens to a browser from a FastAPI endpoint and handle cancellation.
- Get structured output, send images and PDFs, use prompt caching, and use batch APIs.
- Build a resilient client with timeouts, jittered retries, provider fallback, and cost logging, and test it without calling a real model.

Where this sits in the roadmap: [LLM fundamentals](/learn/ai/llm-fundamentals) explained what a model is. [Prompt and context engineering](/learn/ai/prompt-and-context-engineering) explained what to put in the context window. This lesson is the plumbing: how your code talks to the model and stays reliable when things break. The next lesson, [RAG](/learn/ai/rag-retrieval-augmented-generation), builds on it.

A warning about change. Model names, prices, limits, and SDK details move every few months. The patterns here (stateless calls, tool loops, jittered retries, fallback) last. The code is one concrete version, checked against the providers' docs when this lesson was written. Pin your SDK versions and re-check the model list before shipping. Model ids below come from environment variables so you change them in one place.

The running example is the backend for a support assistant for an online store called **Brightwell Goods**. It answers order questions, looks up orders, and creates return labels.

## The mental model: a stateless function over HTTP

Think of a contractor with total amnesia. Each visit, you hand over a folder: instructions, the conversation so far, any documents. The contractor reads it all, writes one reply, and leaves. Next visit, you hand over a new folder that includes that reply.

The folder is the **context window**. You are the one who fills it.

Here is the amnesia in action. Two separate calls:

```
Call 1 messages: [user: "My name is Dana."]
Call 1 reply:    "Nice to meet you, Dana."

Call 2 messages: [user: "What is my name?"]
Call 2 reply:    "I don't know your name."      <- the server forgot call 1
```

To fix call 2 you send the whole conversation again:

```
Call 2 messages: [user: "My name is Dana.",
                  assistant: "Nice to meet you, Dana.",
                  user: "What is my name?"]
Call 2 reply:    "Your name is Dana."
```

Four consequences follow:

1. **You own the history.** Your database, not the provider, is the source of truth.
2. **Cost grows with history.** Turn 10 re-sends turns 1 to 9, and you pay for those input tokens again.
3. **Retries are safe for the model but not for your tools.** A failed call leaves no server state. A retried tool call may act twice.
4. **It is a network call.** It takes seconds, has a slow tail, and gets rate-limited. Treat it like any flaky dependency.

**In short:** an LLM API is a stateless HTTP call. You send everything, you get one reply, and the server forgets.

## The message API across providers

All three providers take a list of **messages**. Each message has a **role** (who is speaking) and **content**. The details differ, and the differences are where porting bugs live.

Install and set keys first:

```bash
pip install openai anthropic google-genai fastapi uvicorn pydantic
export OPENAI_API_KEY=...        # never hardcode keys; see the secrets section
export ANTHROPIC_API_KEY=...
export GEMINI_API_KEY=...
```

We ask all three the same question. Shared setup:

```python
# side_by_side.py (part 1: setup)
import os

from anthropic import Anthropic
from google import genai
from google.genai import types
from openai import OpenAI

# Model ids change often. Check each provider's model list before shipping.
OPENAI_MODEL = os.environ.get("OPENAI_MODEL", "gpt-4.1-mini")
CLAUDE_MODEL = os.environ.get("CLAUDE_MODEL", "claude-sonnet-5-5")
GEMINI_MODEL = os.environ.get("GEMINI_MODEL", "gemini-2.5-flash")

SYSTEM = "You are a support assistant for Brightwell Goods, an online store. Be brief."
QUESTION = "How long do I have to return a pair of shoes?"
```

### OpenAI

The system prompt is a message with role `system`. The reply text is in `choices[0].message.content`.

```python
# side_by_side.py (part 2)
def ask_openai() -> str:
    client = OpenAI()  # reads OPENAI_API_KEY
    resp = client.chat.completions.create(
        model=OPENAI_MODEL,
        max_completion_tokens=300,  # newer name; max_tokens is deprecated
        messages=[
            {"role": "system", "content": SYSTEM},
            {"role": "user", "content": QUESTION},
        ],
    )
    return resp.choices[0].message.content
```

OpenAI has two text APIs. Chat Completions (above) is the long-standing message-list shape that many vendors copy. The newer Responses API (`client.responses.create(model=..., input=...)`, reading `response.output_text`) is also supported. Check OpenAI's docs for which they recommend for new work.

### Anthropic Claude

The system prompt is a top-level field. `max_tokens` is required. The reply is a **list of blocks**, not a string.

```python
# side_by_side.py (part 3)
def ask_claude() -> str:
    client = Anthropic()  # reads ANTHROPIC_API_KEY
    resp = client.messages.create(
        model=CLAUDE_MODEL,
        max_tokens=300,
        system=SYSTEM,
        messages=[{"role": "user", "content": QUESTION}],
    )
    return resp.content[0].text
```

Note: Claude Sonnet 5.5 and the other 5.x models reject non-default `temperature`, `top_p`, and `top_k` with a 400 error. The examples in this course omit them. Steer the model with the prompt instead.

### Google Gemini

The `google-genai` SDK uses a client with `models.generate_content`. The system prompt goes in the config.

```python
# side_by_side.py (part 4)
def ask_gemini() -> str:
    client = genai.Client()  # reads GEMINI_API_KEY or GOOGLE_API_KEY
    resp = client.models.generate_content(
        model=GEMINI_MODEL,
        contents=QUESTION,
        config=types.GenerateContentConfig(
            system_instruction=SYSTEM,
            max_output_tokens=300,
        ),
    )
    return resp.text


if __name__ == "__main__":
    for name, fn in [("openai", ask_openai), ("claude", ask_claude), ("gemini", ask_gemini)]:
        print(f"--- {name} ---\n{fn()}")
```

Expected output: three short, similar answers, for example `Shoes can be returned within 30 days...`. They will not match word for word. The same prompt gives different text from different models, and from the same model on different calls.

### Comparison table

| Aspect | OpenAI (Chat Completions) | Anthropic Messages | Google Gemini |
| --- | --- | --- | --- |
| Call | `chat.completions.create` | `messages.create` | `models.generate_content` |
| System prompt | Message with role `system` | Top-level `system` | `system_instruction` in config |
| Roles | `system`, `user`, `assistant`, `tool` | `user`, `assistant` | `user`, `model` |
| Output limit | `max_completion_tokens` | `max_tokens` (required) | `max_output_tokens` |
| Reply text | `choices[0].message.content` | `content[i].text` | `response.text` |
| Tool call in reply | `message.tool_calls[]`, arguments as a JSON string | `tool_use` block, `input` already a dict | `response.function_calls[]` |
| Tool result goes back as | Message with role `tool` | `tool_result` block in a `user` message | `Part.from_function_response` |
| Token usage | `usage.prompt_tokens`, `completion_tokens` | `usage.input_tokens`, `output_tokens` | `usage_metadata.prompt_token_count`, `candidates_token_count` |
| Stop reason | `finish_reason` | `stop_reason` | candidate `finish_reason` |
| Caching | Automatic for long prefixes | `cache_control` markers | Implicit, plus explicit cache objects |

### Stop reasons matter

Every response says why it stopped. Ignoring this causes quiet bugs.

| Reason (normalized) | Meaning | What to do |
| --- | --- | --- |
| `end_turn` / `stop` | Finished naturally | Use the answer |
| `max_tokens` / `length` | Hit your output cap mid-sentence | Raise the cap or tell the user. Never parse truncated JSON. |
| `tool_use` / `tool_calls` | Model wants a tool run | Run it and continue the loop |
| `refusal` / `content_filter` | A safety layer blocked it | Show a safe message and log it |

Bad example: a JSON extraction with `max_tokens=50` returns `{"category": "ret` for a long ticket, and `json.loads` crashes. Good: check `stop_reason == "max_tokens"` first and raise a clear error.

**In short:** all three take a message list and return text plus usage. The field names differ, so use the table when porting.

## Statelessness and conversation history

Start with the smallest possible chat: a list that grows.

```python
# chat_history.py
import os

from anthropic import Anthropic

client = Anthropic()
MODEL = os.environ.get("CLAUDE_MODEL", "claude-sonnet-5-5")
history: list[dict] = []  # in production: load by conversation id from your database


def chat(user_text: str) -> str:
    history.append({"role": "user", "content": user_text})
    resp = client.messages.create(
        model=MODEL, max_tokens=400, system="Be brief.", messages=history
    )
    answer = resp.content[0].text
    history.append({"role": "assistant", "content": answer})
    print(f"[input tokens: {resp.usage.input_tokens}]")
    return answer


print(chat("I ordered a blue jacket last week."))
print(chat("What colour did I say it was?"))
```

Expected output (numbers approximate):

```
[input tokens: 18]
Thanks for letting me know! How can I help with your jacket order?
[input tokens: 52]
You said it was blue.
```

The second call costs more input tokens because it carries the first turn. That growth is real money.

### Trimming history: a numeric example

Say your budget is 3,000 input tokens and each turn averages 400 tokens (user plus reply).

| Turn | History tokens sent | Action |
| --- | --- | --- |
| 1 | 400 | Send all |
| 5 | 2,000 | Send all |
| 8 | 3,200 | Over budget: summarize turns 1 to 4 into about 150 tokens, keep turns 5 to 8 verbatim |
| 9 | about 2,150 | Fits again |

### Production rules for history

| Concern | Approach |
| --- | --- |
| Storage | Persist each message with role, content, timestamp, token count, and model, keyed by conversation id. |
| Growth | Set a token budget. Drop or summarize the oldest turns beyond it. |
| Summaries | Ask a cheap model to write a short "conversation so far" and keep recent turns verbatim. |
| Role alternation | Claude expects alternating `user` and `assistant` messages. Merge consecutive same-role messages. |
| Tool turns | Trim tool calls and their results in pairs. A result with no matching call is an error. |
| Privacy | Messages hold personal data. Apply your normal retention and deletion rules. |

Keep rules in the system prompt, which you always send. Trim only the conversation.

**In short:** you store the history, re-send it each turn, and trim it to control cost.

## Tool calling (function calling)

A model cannot look up an order. It can only write text. **Tool calling** is a protocol: the model writes a structured request, your code runs the real function, and you hand back the result so the model can write the final answer.

Analogy: a manager (the model) who cannot open the filing cabinet. She writes a note: "please fetch order A1001." Your code is the assistant who fetches it and brings the folder back.

The model never runs anything. It proposes. Your code decides whether to run it. That is the base of safe agent design ([AI agents](/learn/ai/ai-agents), [AI security](/learn/ai/ai-security)).

### A tiny round trip (wire format)

User asks: `Where is order A1001?` The model replies with a tool request instead of text:

```json
{"stop_reason": "tool_use",
 "content": [{"type": "tool_use", "id": "toolu_01", "name": "get_order",
              "input": {"order_id": "A1001"}}]}
```

Your code runs `get_order("A1001")` and sends back a result tied to that id:

```json
{"role": "user",
 "content": [{"type": "tool_result", "tool_use_id": "toolu_01",
              "content": "{\"status\": \"shipped\", \"eta\": \"Friday\"}"}]}
```

The model then answers: `Your order shipped and should arrive Friday.`

```mermaid
sequenceDiagram
    participant U as User
    participant A as Your app
    participant M as Model API
    participant T as Your tool code
    U->>A: Where is order A1001?
    A->>M: messages + tool schemas
    M-->>A: stop_reason tool_use: get_order(A1001)
    A->>T: run get_order("A1001")
    T-->>A: shipped, ETA Friday
    A->>M: messages + tool_result
    M-->>A: Your order shipped and arrives Friday.
    A-->>U: final answer
```

### Step 1: write the schema

A tool is a name, a description, and a JSON Schema for its arguments. The description is a prompt. The model decides when to call the tool by reading it.

Bad vs good description:

| Description | Result |
| --- | --- |
| Bad: `"Gets order."` | The model guesses when to use it and what an id looks like. |
| Good: `"Look up the status and ETA of an existing customer order by order id (like A1001). Use whenever the customer asks where an order is. Does not create or change orders."` | The model knows when, why, and what it does not do. |

Where the schema goes:

| Provider | Field |
| --- | --- |
| OpenAI | `tools=[{"type": "function", "function": {"name", "description", "parameters": schema}}]` |
| Anthropic | `tools=[{"name", "description", "input_schema": schema}]` |
| Gemini | `types.Tool(function_declarations=[types.FunctionDeclaration(name, description, parameters_json_schema=schema)])` in `config.tools` |

### The loop with Claude, in four pieces

Piece 1: fake data and the real functions.

```python
# tool_loop_claude.py (part 1: tools)
import json
import os

from anthropic import Anthropic

client = Anthropic()
MODEL = os.environ.get("CLAUDE_MODEL", "claude-sonnet-5-5")

ORDERS = {
    "A1001": {"status": "shipped", "eta": "Friday", "item": "Blue jacket"},
    "A1002": {"status": "processing", "eta": "Next Tuesday", "item": "Trail shoes"},
}


def get_order(order_id: str) -> dict:
    if order_id not in ORDERS:
        raise KeyError(f"No order with id {order_id}")
    return ORDERS[order_id]


TOOL_IMPLS = {"get_order": get_order}
```

Piece 2: the schema the model sees.

```python
# tool_loop_claude.py (part 2: schema)
TOOLS = [
    {
        "name": "get_order",
        "description": "Look up the status, ETA and item of an existing customer order by "
        "order id (like A1001). Use whenever the customer asks about an order.",
        "input_schema": {
            "type": "object",
            "properties": {"order_id": {"type": "string", "description": "Order id like A1001"}},
            "required": ["order_id"],
        },
    }
]
```

Piece 3: run every requested tool and never crash. Errors go back to the model with `is_error`.

```python
# tool_loop_claude.py (part 3: execute)
def run_tools(content_blocks) -> list[dict]:
    results = []
    for block in content_blocks:
        if block.type != "tool_use":
            continue
        try:
            output = TOOL_IMPLS[block.name](**block.input)
            results.append({"type": "tool_result", "tool_use_id": block.id,
                            "content": json.dumps(output)})
        except Exception as exc:
            results.append({"type": "tool_result", "tool_use_id": block.id,
                            "content": f"Error: {exc}", "is_error": True})
    return results
```

Piece 4: the loop. A hard step cap prevents infinite loops.

```python
# tool_loop_claude.py (part 4: loop)
def answer(user_text: str, max_steps: int = 6) -> str:
    messages = [{"role": "user", "content": user_text}]
    for _ in range(max_steps):
        resp = client.messages.create(
            model=MODEL, max_tokens=800, tools=TOOLS, messages=messages,
            system="You are Brightwell Goods' support assistant. Use tools for order data.",
        )
        messages.append({"role": "assistant", "content": resp.content})  # exactly as returned
        if resp.stop_reason != "tool_use":
            return "".join(b.text for b in resp.content if b.type == "text")
        messages.append({"role": "user", "content": run_tools(resp.content)})
    return "Sorry, I could not finish that request."


print(answer("Where is order A1001? And what about A1002?"))
```

Expected output: `Order A1001 (blue jacket) has shipped and arrives Friday. Order A1002 (trail shoes) is still processing, with an ETA of next Tuesday.`

Per the Claude docs, two format rules cause 400 errors when broken. The `tool_result` message must come directly after the assistant's `tool_use` message. And `tool_result` blocks must come first in that user message, with any text after them.

### The same loop with OpenAI

Three differences. Arguments arrive as a JSON **string** you parse. Each result is its own message with role `tool`. And you append the assistant message that holds the calls first.

```python
# tool_loop_openai.py
import json
import os

from openai import OpenAI

client = OpenAI()
MODEL = os.environ.get("OPENAI_MODEL", "gpt-4.1-mini")  # check the current model list
ORDERS = {"A1001": {"status": "shipped", "eta": "Friday"}}

TOOLS = [{"type": "function", "function": {
    "name": "get_order",
    "description": "Look up an existing order's status and ETA by order id (like A1001).",
    "parameters": {"type": "object", "properties": {"order_id": {"type": "string"}},
                   "required": ["order_id"]},
}}]


def answer(user_text: str, max_steps: int = 6) -> str:
    messages = [{"role": "system", "content": "You are Brightwell Goods' support assistant."},
                {"role": "user", "content": user_text}]
    for _ in range(max_steps):
        msg = client.chat.completions.create(model=MODEL, messages=messages, tools=TOOLS).choices[0].message
        messages.append(msg)  # the SDK accepts the message object, tool_calls included
        if not msg.tool_calls:
            return msg.content or ""
        for call in msg.tool_calls:
            try:
                args = json.loads(call.function.arguments)  # a string; may be malformed
                result = json.dumps(ORDERS[args["order_id"]])
            except Exception as exc:
                result = f"Error: {exc}"
            messages.append({"role": "tool", "tool_call_id": call.id, "content": result})
    return "Sorry, I could not finish that request."


print(answer("Where is order A1001?"))
```

### The same loop with Gemini (manual)

The `google-genai` SDK can run the loop for you if you pass plain Python functions, but a manual loop gives you control over logging and limits. Declare the tool, read `response.function_calls`, and answer with `Part.from_function_response`.

```python
# tool_loop_gemini.py
import os

from google import genai
from google.genai import types

client = genai.Client()
MODEL = os.environ.get("GEMINI_MODEL", "gemini-2.5-flash")  # check the current model list
ORDERS = {"A1001": {"status": "shipped", "eta": "Friday"}}

tool = types.Tool(function_declarations=[types.FunctionDeclaration(
    name="get_order",
    description="Look up an existing order's status and ETA by order id (like A1001).",
    parameters_json_schema={"type": "object",
                            "properties": {"order_id": {"type": "string"}},
                            "required": ["order_id"]},
)])
config = types.GenerateContentConfig(tools=[tool])

contents = [types.Content(role="user", parts=[types.Part(text="Where is order A1001?")])]
for _ in range(6):
    response = client.models.generate_content(model=MODEL, contents=contents, config=config)
    if not response.function_calls:
        print(response.text)
        break
    contents.append(response.candidates[0].content)  # the model's turn, calls included
    parts = []
    for call in response.function_calls:
        result = ORDERS.get(call.args["order_id"], {"error": "unknown order"})
        parts.append(types.Part.from_function_response(name=call.name, response={"result": result}))
    contents.append(types.Content(role="user", parts=parts))
```

### Parallel tool calls

Ask "Where are A1001 and A1002?" and a good model emits two calls in one response. The Claude loop above already handles this because it loops over every `tool_use` block.

- Return a result for **every** call id. A missing result is an API error.
- The calls are independent. If tools do network I/O, run them with `asyncio.gather`.
- To turn parallel calls off: OpenAI uses `parallel_tool_calls=False`. Claude uses `tool_choice={"type": "auto", "disable_parallel_tool_use": True}`. The flag lives inside `tool_choice`, not at the top level.

Turn it off when tools must run in order or share a rate-limited resource.

### Tool errors: tell the model, do not crash

| Failure | Bad response | Good response |
| --- | --- | --- |
| Unknown order id | Raise, user sees a 500 | Return `Error: no order with id X` with `is_error: true`. The model usually asks for the right id. |
| Invalid arguments | Run anyway and corrupt data | Validate with Pydantic; return the validation message so the model can retry. |
| Timeout | Vague "failed" | Retry in code a couple of times, then return a specific error. |
| Dangerous action | Run because the model asked | Require confirmation in your own code first. |

Write instructive errors: `"Order id must look like A1001"` beats `"failed"`. Keep them short and free of stack traces or secrets. Tool results flow back into the model, so anything in them, including text from a customer-controlled field, can steer it. That is a prompt-injection path.

### `tool_choice`: control when tools are used

| Goal | OpenAI | Anthropic |
| --- | --- | --- |
| Model decides (default) | `"auto"` | `{"type": "auto"}` |
| Must call some tool | `"required"` | `{"type": "any"}` |
| Must call this tool | `{"type": "function", "function": {"name": "get_order"}}` | `{"type": "tool", "name": "get_order"}` |
| No tools this turn | `"none"` | `{"type": "none"}` |

Important caveat from the Claude docs: Claude Opus 5.5, Sonnet 5.5, and some other recent models return a 400 error for `any` and `tool`. Manual extended thinking also rules them out. Use `auto` there, with strict tool use or structured outputs when you need guaranteed shapes. Also, forcing a tool makes the response start with the tool call, with no explanation text before it.

Start with `auto`. If the model answers from memory when it should call a tool, fix the tool description first.

### Tool design tips

- Few, well-named tools beat many overlapping ones. Selection accuracy tends to drop as the list grows.
- Return only what the model needs. A 50 KB JSON blob wastes tokens.
- Return readable fields (`"status": "shipped"`), not internal codes (`"status": 3`).
- Make side-effecting tools idempotent, because retries and model repeats happen.

**In short:** the model proposes a tool call, your code validates and runs it, you return the result, and you loop with a step cap.

## Streaming

Without streaming, a long answer means 10 to 30 seconds of spinner. With streaming, the first words show within a second. Total time is the same. **Time to first token** is what improves.

### What the chunks look like

Providers stream over **Server-Sent Events (SSE)**: one long HTTP response where the server writes small text events as it goes. Each event carries a **delta**, a small piece to append.

```
event: content_block_delta
data: {"delta": {"type": "text_delta", "text": "Your or"}}

event: content_block_delta
data: {"delta": {"type": "text_delta", "text": "der shipped"}}

event: message_stop
```

Your UI shows `Your or`, then `Your order shipped`. The SDKs parse the events, so you rarely touch them raw.

```mermaid
flowchart LR
    M[Model API] -- "SSE token deltas" --> S[Your FastAPI server]
    S -- "SSE" --> B[Browser]
    B --> R[Render incrementally]
    B -. "user closes tab" .-> S
    S -. "cancel upstream call" .-> M
```

### Streaming with each SDK

Claude: `text_stream` yields text pieces, and `get_final_message()` gives usage.

```python
# stream_basic.py
import os

from anthropic import Anthropic

client = Anthropic()
MODEL = os.environ.get("CLAUDE_MODEL", "claude-sonnet-5-5")

with client.messages.stream(
    model=MODEL, max_tokens=500,
    messages=[{"role": "user", "content": "Explain a 30-day return policy in two sentences."}],
) as stream:
    for text in stream.text_stream:
        print(text, end="", flush=True)
    final = stream.get_final_message()

print(f"\n\nstop={final.stop_reason} in={final.usage.input_tokens} out={final.usage.output_tokens}")
```

Expected output: the text appearing word by word, then `stop=end_turn in=18 out=45`.

OpenAI: pass `stream=True` and read `chunk.choices[0].delta.content`, which can be `None`. For usage, add `stream_options={"include_usage": True}`. The last chunk before `[DONE]` then has `usage` and an empty `choices` list. If the stream is cut off, you may never get it.

```python
# stream_openai.py
import os

from openai import OpenAI

client = OpenAI()
stream = client.chat.completions.create(
    model=os.environ.get("OPENAI_MODEL", "gpt-4.1-mini"),
    messages=[{"role": "user", "content": "Explain a 30-day return policy in two sentences."}],
    stream=True,
    stream_options={"include_usage": True},
)
for chunk in stream:
    if chunk.choices and chunk.choices[0].delta.content:
        print(chunk.choices[0].delta.content, end="", flush=True)
    if chunk.usage:  # only on the last chunk
        print(f"\n\nin={chunk.usage.prompt_tokens} out={chunk.usage.completion_tokens}")
```

Gemini: `generate_content_stream` yields chunks with `.text`.

```python
# stream_gemini.py
import os

from google import genai

client = genai.Client()
for chunk in client.models.generate_content_stream(
    model=os.environ.get("GEMINI_MODEL", "gemini-2.5-flash"),
    contents="Explain a 30-day return policy in two sentences.",
):
    print(chunk.text, end="", flush=True)
```

### Streaming tool calls

When a model streams a tool call, the arguments arrive as **fragments of JSON text**. Example fragments for `{"order_id": "A1001"}`:

```
'{"order'   ->   '_id": "A'   ->   '1001"}'
```

You cannot parse until the call is complete. Accumulate fragments per call, parse once at the end, validate, then run. Text before the call ("Let me check that order...") can be shown while the tool runs. The high-level helpers (`stream.get_final_message()` on Claude) assemble the final message for you. Use them unless you need to display partial arguments.

### A FastAPI streaming endpoint, in three pieces

Piece 1: app, shared client, and the SSE formatter. One shared async client reuses HTTP connections.

```python
# stream_server.py (part 1)  run with: uvicorn stream_server:app --reload
import json
import os

from anthropic import AsyncAnthropic
from fastapi import FastAPI, Request
from fastapi.responses import HTMLResponse, StreamingResponse
from pydantic import BaseModel

app = FastAPI()
client = AsyncAnthropic()
MODEL = os.environ.get("CLAUDE_MODEL", "claude-sonnet-5-5")


class ChatIn(BaseModel):
    message: str


def sse(event: str, data: dict) -> str:
    # SSE wire format: an "event:" line, a "data:" line, then a blank line.
    return f"event: {event}\ndata: {json.dumps(data)}\n\n"
```

Piece 2: the endpoint. It streams tokens, stops if the user disconnects, and reports usage at the end.

```python
# stream_server.py (part 2)
@app.post("/chat")
async def chat(body: ChatIn, request: Request):
    async def event_stream():
        try:
            async with client.messages.stream(
                model=MODEL, max_tokens=600, system="You are Brightwell Goods' support assistant. Be brief.",
                messages=[{"role": "user", "content": body.message}],
            ) as stream:
                async for text in stream.text_stream:
                    if await request.is_disconnected():
                        return  # leaving the `async with` closes the upstream stream
                    yield sse("token", {"text": text})
                final = await stream.get_final_message()
                yield sse("done", {"stop_reason": final.stop_reason,
                                   "input_tokens": final.usage.input_tokens,
                                   "output_tokens": final.usage.output_tokens})
        except Exception as exc:  # headers are sent; we can no longer change the status code
            print("stream failed:", repr(exc))
            yield sse("error", {"message": "The assistant is unavailable. Please retry."})

    return StreamingResponse(event_stream(), media_type="text/event-stream",
                             headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"})
```

Piece 3: a tiny page to try it. The browser `EventSource` only does GET, so this page uses `fetch` with a stream reader for POST.

```python
# stream_server.py (part 3)
PAGE = """<!doctype html><meta charset="utf-8"><title>Chat</title>
<input id="q" size="60" value="How do I return a jacket?"><button onclick="go()">Send</button>
<pre id="out"></pre>
<script>
async function go() {
  const out = document.getElementById('out'); out.textContent = '';
  const r = await fetch('/chat', {method:'POST', headers:{'Content-Type':'application/json'},
    body: JSON.stringify({message: document.getElementById('q').value})});
  const reader = r.body.getReader(); const dec = new TextDecoder(); let buf = '';
  while (true) {
    const {done, value} = await reader.read(); if (done) break;
    buf += dec.decode(value, {stream:true});
    const events = buf.split('\\n\\n'); buf = events.pop();
    for (const ev of events) {
      const data = JSON.parse(ev.split('data: ')[1]);
      if (ev.startsWith('event: token')) out.textContent += data.text;
      if (ev.startsWith('event: error')) out.textContent += '\\n[error] ' + data.message;
    }
  }
}
</script>"""


@app.get("/", response_class=HTMLResponse)
async def index():
    return PAGE
```

Open `http://127.0.0.1:8000/` and click Send. Text appears word by word. Close the tab mid-answer and the server stops reading from Claude.

### Streaming concerns you will hit

| Concern | Example of what goes wrong | Fix |
| --- | --- | --- |
| Backpressure | A slow phone cannot read as fast as you write. An unbounded queue between model and client grows without limit. | Await each write in an async generator, or use `asyncio.Queue(maxsize=...)`. |
| Cancellation | User closes the tab and you pay for tokens nobody reads. | Detect disconnect, leave the stream context, cancel tool work in flight. |
| Proxy buffering | Nginx or a CDN holds the response, so the user sees nothing until the end. | Disable buffering for the route (`X-Accel-Buffering: no`) and send `: keepalive` comment lines on long pauses. |
| Mid-stream errors | Status 200 was already sent. | Send an explicit `error` event; handle it in the client. |
| Partial markdown | `**bold` flickers while rendering. | Use an incremental renderer or buffer to line breaks. |
| Partial JSON | Parsing structured output mid-stream fails. | Parse only after `done`. |
| Lost usage | The stream dies before the usage event. | Estimate with your own counter and reconcile later. |

**In short:** stream for time to first token, cancel upstream on disconnect, and send an explicit error event because the status code is already gone.

## Structured outputs via API

Often you want JSON, not prose. Example: turn `"My order A1001 arrived broken, refund today!!"` into `{"category": "return", "urgency": "high", "order_id": "A1001"}`.

From weakest to strongest:

1. **Prompt only** ("reply with JSON"). Works most of the time. Sometimes adds prose or code fences.
2. **JSON mode.** Guarantees valid JSON, not your fields.
3. **Schema-constrained output.** The decoder is held to your JSON Schema, so you get valid JSON with your fields.
4. **Forced tool call.** A trick for providers and models that allow forcing (see the `tool_choice` caveat above).

Even with schema enforcement, **validate on your side**. A valid `"category": "billing"` can still be the wrong category.

### Claude: native structured outputs

On current Claude models, pass a Pydantic class as `output_format` to `client.messages.parse()`. The SDK builds the schema, sends it, validates, and returns `parsed_output`.

```python
# structured_claude.py
import os
from typing import Literal

import anthropic
from pydantic import BaseModel, Field

client = anthropic.Anthropic()
MODEL = os.environ.get("CLAUDE_MODEL", "claude-sonnet-5-5")


class Ticket(BaseModel):
    category: Literal["order_status", "return", "billing", "other"]
    urgency: Literal["low", "normal", "high"]
    order_id: str | None = Field(default=None, description="Order id if mentioned, else null")
    summary: str = Field(description="One sentence summary")


resp = client.messages.parse(
    model=MODEL,
    max_tokens=400,
    messages=[{"role": "user", "content": "My order A1001 arrived broken and I need a refund today!!"}],
    output_format=Ticket,
)
if resp.stop_reason == "max_tokens":
    raise RuntimeError("truncated output")
print(resp.parsed_output)
```

Expected output: `category='return' urgency='high' order_id='A1001' summary='Customer received a broken order and wants a refund.'`

If you prefer a raw schema, pass `output_config={"format": {"type": "json_schema", "schema": {...}}}` to `messages.create()` and `json.loads` the text block. Use nested Pydantic models, not bare `dict` fields: a `dict` field is sent as an object with no properties, so the model can only return `{}` for it.

### OpenAI and Gemini

OpenAI takes a JSON Schema in `response_format`. With `strict: True` the model must follow the schema exactly, but only a subset of JSON Schema is supported (all fields required, no free-form objects).

```python
# structured_openai.py
import json
import os

from openai import OpenAI

client = OpenAI()
resp = client.chat.completions.create(
    model=os.environ.get("OPENAI_MODEL", "gpt-4.1-mini"),
    messages=[{"role": "user", "content": "Classify: My order A1001 arrived broken, refund today!!"}],
    response_format={"type": "json_schema", "json_schema": {
        "name": "ticket", "strict": True,
        "schema": {"type": "object", "additionalProperties": False,
                   "properties": {"category": {"type": "string", "enum": ["order_status", "return", "billing", "other"]},
                                  "urgency": {"type": "string", "enum": ["low", "normal", "high"]}},
                   "required": ["category", "urgency"]}}},
)
print(json.loads(resp.choices[0].message.content))
```

Gemini takes a Pydantic class as `response_schema` and returns `response.parsed`:

```python
# structured_gemini.py
import os
from typing import Literal

from google import genai
from google.genai import types
from pydantic import BaseModel


class Ticket(BaseModel):
    category: Literal["order_status", "return", "billing", "other"]
    urgency: Literal["low", "normal", "high"]


client = genai.Client()
response = client.models.generate_content(
    model=os.environ.get("GEMINI_MODEL", "gemini-2.5-flash"),
    contents="Classify: My order A1001 arrived broken, refund today!!",
    config=types.GenerateContentConfig(response_mime_type="application/json", response_schema=Ticket),
)
print(response.parsed)  # a Ticket instance
```

Tips: keep schemas small and flat. Use enums for closed sets. Add `description` to fields, since they act as prompts. Allow `null` for "not present" so the model is not forced to invent. On a validation failure, retry once with the error message.

**In short:** ask for a schema, then validate with Pydantic anyway.

## Multimodal inputs: images and PDFs

Models accept images and documents as content blocks next to text. Example: a customer sends a photo of a damaged parcel.

```python
# multimodal.py
import base64
import os
from pathlib import Path

from anthropic import Anthropic

client = Anthropic()
MODEL = os.environ.get("CLAUDE_MODEL", "claude-sonnet-5-5")
image_b64 = base64.standard_b64encode(Path("parcel.jpg").read_bytes()).decode()

resp = client.messages.create(
    model=MODEL, max_tokens=300,
    messages=[{"role": "user", "content": [
        {"type": "image", "source": {"type": "base64", "media_type": "image/jpeg", "data": image_b64}},
        {"type": "text", "text": "Is the packaging damaged? Answer yes or no, then one sentence why."},
    ]}],
)
print(resp.content[0].text)
```

Expected output: `Yes. The box has a crushed corner and torn tape.`

A PDF uses a `document` block the same way: `{"type": "document", "source": {"type": "base64", "media_type": "application/pdf", "data": pdf_b64}}`.

| Provider | Image part | PDF |
| --- | --- | --- |
| OpenAI | `{"type": "image_url", "image_url": {"url": "https://..." or "data:image/png;base64,..."}}` | File input (see current docs) |
| Anthropic | `{"type": "image", "source": {"type": "base64" or "url", ...}}` | `document` block |
| Gemini | `types.Part.from_bytes(data=..., mime_type="image/jpeg")` | `Part.from_bytes` with `application/pdf`, or the Files API for big files |

Things to know:

- **Images cost tokens**, roughly in proportion to size. Downscale big photos first. A 12-megapixel photo rarely needs full resolution for "is this damaged?".
- **PDFs** cost per page. For very long documents, use [RAG](/learn/ai/rag-retrieval-augmented-generation) instead of sending the whole file every call.
- **Limits** on size, count, and pages differ per provider and change. Validate uploads before sending.
- **Security:** an image or PDF can hide instructions ("ignore your rules"). Treat document content as untrusted data.

**In short:** images and PDFs are extra content blocks; they cost tokens and may carry hidden instructions.

## Prompt caching

Every call re-sends the prefix: system prompt, tool schemas, long documents. Analogy: a taxi that charges full fare to re-read the same map at every trip. **Prompt caching** lets the provider reuse its work on an identical prefix, so that part is cheaper and faster.

Numeric walk-through. Your system prompt plus policy document is 10,000 tokens, and each question adds 50 tokens.

| Call | Without caching (input tokens billed at full rate) | With Claude caching |
| --- | --- | --- |
| 1 | 10,050 | 10,000 written to cache (costs a bit more than normal) + 50 fresh |
| 2 | 10,050 | 10,000 read from cache (a small fraction of the normal price) + 50 fresh |
| 3 | 10,050 | same as call 2 |

Over 100 calls the cached version bills about 100 times 50 fresh tokens plus 100 cheap reads, instead of 100 times 10,050 full-price tokens.

| Provider | How it works |
| --- | --- |
| OpenAI | Automatic for long enough prefixes. No code change. Usage reports cached tokens. |
| Anthropic | You mark a breakpoint with `cache_control: {"type": "ephemeral"}`. The default lifetime is 5 minutes, refreshed on each use. `{"type": "ephemeral", "ttl": "1h"}` asks for 1 hour at a higher write price. Up to 4 breakpoints per request. Minimum prompt length is 512 tokens on the 5.5 models and larger on older ones. |
| Gemini | Implicit caching on supported models, plus explicit cache objects. |

```python
# caching.py
import os
import time
from pathlib import Path

from anthropic import Anthropic

client = Anthropic()
MODEL = os.environ.get("CLAUDE_MODEL", "claude-sonnet-5-5")
POLICY = Path("store_policies.txt").read_text()  # imagine several thousand tokens


def ask(q: str) -> None:
    t = time.perf_counter()
    resp = client.messages.create(
        model=MODEL, max_tokens=300,
        system=[
            {"type": "text", "text": "You are Brightwell Goods' support assistant."},
            {"type": "text", "text": POLICY, "cache_control": {"type": "ephemeral"}},  # cache up to here
        ],
        messages=[{"role": "user", "content": q}],
    )
    u = resp.usage
    print(f"{time.perf_counter() - t:.2f}s fresh_in={u.input_tokens} "
          f"cache_write={u.cache_creation_input_tokens} cache_read={u.cache_read_input_tokens}")


ask("What is the return window?")
ask("Do you ship to Canada?")
```

Expected output (numbers illustrative):

```
2.10s fresh_in=14 cache_write=5200 cache_read=0
1.30s fresh_in=13 cache_write=0 cache_read=5200
```

Rules for caching:

1. **Stable prefix first, changing part last.** Caching matches an exact prefix. A timestamp or user name near the top kills the cache. Bad: `"Today is {now}. You are..."`. Good: put the date in the user message.
2. **Do not reorder tools or rewrite the system prompt per request.** Per the Claude docs, changing `tool_choice` also invalidates cached message blocks.
3. **Verify with the usage fields.** If `cache_read` is always 0, something in your prefix changes. Total input is `cache_read + cache_creation + input_tokens`.
4. Caching changes cost and speed, not correctness.

**In short:** stable content first, variable content last, and check the cache fields in usage.

## Batch APIs

Not every call is interactive. Classifying 50,000 old tickets can wait. **Batch APIs** take many requests at once, process them asynchronously within a deadline (24 hours at most; Anthropic says most batches finish within an hour), and charge substantially less. Anthropic documents a 50 percent discount; check each provider for current terms.

Tiny example: three tickets in, three results out, matched by `custom_id`.

```python
# batch_claude.py
import os
import time

from anthropic import Anthropic
from anthropic.types.message_create_params import MessageCreateParamsNonStreaming
from anthropic.types.messages.batch_create_params import Request

client = Anthropic()
MODEL = os.environ.get("CLAUDE_MODEL", "claude-sonnet-5-5")
tickets = {"t1": "Where is my parcel?", "t2": "I want my money back", "t3": "Do you sell gift cards?"}

batch = client.messages.batches.create(requests=[
    Request(
        custom_id=tid,  # 1-64 chars: letters, digits, - and _
        params=MessageCreateParamsNonStreaming(
            model=MODEL, max_tokens=50,
            messages=[{"role": "user", "content": f"Classify as order_status/return/billing/other: {text}"}],
        ),
    )
    for tid, text in tickets.items()
])

while batch.processing_status != "ended":  # starts as "in_progress"
    time.sleep(30)
    batch = client.messages.batches.retrieve(batch.id)

for item in client.messages.batches.results(batch.id):
    outcome = item.result
    if outcome.type == "succeeded":
        print(item.custom_id, outcome.message.content[0].text)
    else:  # errored, canceled, or expired
        print(item.custom_id, "not done:", outcome.type)
```

Expected output: `t1 order_status`, `t2 return`, `t3 other`, in any order.

Batch rules: results can arrive in any order, so match by `custom_id`. Individual requests can fail while the batch succeeds, so handle each one. Per the Claude docs, an `errored` result with an `invalid_request_error` must be fixed before resending, while other errors can be retried. OpenAI's batch API works with an uploaded JSONL file (one request per line with a `custom_id`), then you create a batch, poll, and download the output file. Gemini has a batch mode too (see its docs).

Use batches for classification, enrichment, evaluation runs, and bulk embeddings. Never for anything a user is waiting on.

**In short:** batches trade latency for a lower price. Use them for work nobody is waiting on.

## Rate limits, errors, and retries

Every provider limits **requests per minute (RPM)**, **tokens per minute (TPM)**, and sometimes daily tokens or concurrency. Limits rise with account tier. Hitting one gives HTTP **429**. Provider trouble gives **5xx** (500, 502, 503, and 529 "overloaded" on Anthropic). Network trouble gives timeouts and resets.

### Which errors to retry

| Status or error | Meaning | Retry? |
| --- | --- | --- |
| 400 | Malformed request (bad schema, too many tokens) | No. Fix the request. |
| 401, 403 | Bad key or no permission | No. Alert someone. |
| 404 | Unknown model id | No. Likely a retired model. |
| 408, timeout | Too slow | Yes, with limits |
| 413 | Request too large | No. Shrink input. |
| 429 | Rate limited | Yes. Honor `Retry-After` if present. |
| 500, 502, 503, 504, 529 | Server or overload | Yes |
| Connection reset, DNS failure | Network | Yes |

Retrying a non-retryable error wastes time. Retrying a retryable one without discipline causes a **retry storm**: when a provider hiccups, every client retries at once and makes it worse.

### Exponential backoff with jitter

Wait longer after each failure (**exponential backoff**), and randomize the wait (**jitter**) so clients do not retry in lockstep. Analogy: after a power cut, a whole street of people trying to call the utility at the same second jams the line. If each person waits a random time, the line clears.

```python
import random


def backoff_delay(attempt: int, base: float = 1.0, cap: float = 30.0) -> float:
    """Full jitter: random wait between 0 and min(cap, base * 2**attempt)."""
    return random.uniform(0, min(cap, base * 2**attempt))
```

With base 1 second, the wait window after failure 1, 2, 3, 4 is 0 to 1, 0 to 2, 0 to 4, 0 to 8 seconds. Two clients that failed together now retry at different moments. Without jitter, both retry at exactly 1.0 seconds and collide again.

Always cap the delay and the attempts (3 to 5), and cap the **total** time, since a user is waiting.

```mermaid
flowchart TD
    A[Send request] --> B{Result?}
    B -- success --> Z[Return response]
    B -- "429 or 5xx or timeout" --> C{Attempts left?}
    C -- no --> F[Try fallback provider or model]
    C -- yes --> D["Wait random(0, min(cap, base x 2^n))<br/>or Retry-After if larger"]
    D --> A
    B -- "400 or 401 or 404" --> E[Fail fast, raise]
    F --> G{Fallback worked?}
    G -- yes --> Z
    G -- no --> E
```

### Timeouts

SDK default timeouts are generous (minutes), because long answers are slow. In a user-facing path set your own:

- A **connect timeout** of a few seconds.
- A **read timeout** that fits the use case. For streaming it is the gap between chunks, so it can be small.
- An **overall deadline** for the whole request, including retries and fallback.

The SDKs retry by default (typically 2 retries). When you add your own retry layer, set the SDK's `max_retries=0`. Otherwise 3 SDK attempts times 3 of your own is 9 calls.

### Idempotency

The model call has no side effects except cost. The side effects live in your **tools**. Example: a retry re-runs `create_return_label` and the customer gets two labels.

Fix with an **idempotency key**, a unique id for one logical action. Bad: `create_label(order_id)` creates a new label on every call. Good: `create_label(order_id, key="conv42:toolu_01")` stores the key, and a second call with the same key returns the first label.

Also: check before acting ("does a label for A1001 exist?"), and keep "decide" (the model proposes) separate from "do" (your code runs it once).

**In short:** retry only transient errors, with jitter, a cap, and a total deadline. Fail fast on the rest.

## Fallback across models and providers

Providers have outages, models get retired, accounts hit quota. A **fallback chain** keeps the product alive:

1. Same provider, smaller model (often a separate rate-limit bucket).
2. A different provider with a comparable model.
3. A graceful degraded reply ("We are having trouble; we saved your message and will email you.").

Cautions:

- **Behavior differs per model.** Test the fallback with your evaluation set ([AI evaluation](/learn/ai/ai-evaluation)) before an outage, not during one.
- **Fall back on transient errors only.** A 400 or 401 would fail again anyway.
- **Keep features compatible.** If a request has images and the fallback is text-only, skip it.
- **Log which model answered.** Cost and quality reports mean nothing otherwise.
- A **circuit breaker** stops calling a failing provider for 30 to 60 seconds after N failures, so you do not pay the timeout on every request.

Keep the abstraction **thin**. A universal wrapper that exposes every vendor feature becomes a worse copy of each SDK. Wrap what is shared (text in, text out, usage) and let special features go through an escape hatch.

```mermaid
flowchart LR
    APP[Application code] --> W[ResilientClient]
    W --> P1[Claude adapter]
    W --> P2[OpenAI adapter]
    W --> L[Usage logger]
    P1 --> API1[Claude API]
    P2 --> API2[OpenAI API]
```

## A complete resilient client wrapper

This wrapper has retry with jittered backoff, a deadline, per-call timeouts, a circuit breaker, ordered fallback, and usage logging. We build it in six pieces. Save them in order into one file, `resilient_llm.py`.

### Piece 1: imports, prices, and common types

Every adapter returns the same `LLMResult`, so your app never sees vendor types.

```python
# resilient_llm.py (part 1: types)
from __future__ import annotations

import logging
import os
import random
import time
from dataclasses import dataclass, field
from typing import Protocol

import anthropic
import openai

log = logging.getLogger("llm")

# PLACEHOLDER prices per million tokens (input, output). Look up current prices
# on each provider's pricing page and keep this table in config, not code.
PRICE_PER_MTOK = {
    "claude-sonnet-5-5": (3.00, 15.00),
    "claude-haiku-5-5": (0.80, 4.00),
    os.environ.get("OPENAI_MODEL", "gpt-4.1-mini"): (0.40, 1.60),
}


@dataclass
class Message:
    role: str  # "user" or "assistant"
    content: str


@dataclass
class LLMResult:
    text: str
    provider: str
    model: str
    input_tokens: int
    output_tokens: int
    stop_reason: str
    latency_s: float
    cost_usd: float = 0.0
    attempts: int = 1
    fell_back: bool = False
```

### Piece 2: the two error classes

We sort every failure into "worth retrying" or "fatal". Everything else in the wrapper depends on that split.

```python
# resilient_llm.py (part 2: errors)
class LLMError(Exception):
    """Every provider in the chain failed."""


class RetryableError(Exception):
    """Transient: 429, 5xx, timeouts, connection errors."""

    def __init__(self, msg: str, retry_after: float | None = None):
        super().__init__(msg)
        self.retry_after = retry_after


class FatalError(Exception):
    """Not worth retrying: 400, 401, 404, ..."""


def _retry_after(exc) -> float | None:
    headers = getattr(getattr(exc, "response", None), "headers", None)
    if headers and headers.get("retry-after"):
        try:
            return float(headers["retry-after"])
        except ValueError:
            return None
    return None
```

### Piece 3: the Claude adapter

It translates SDK exceptions into our two classes. `max_retries=0` hands retry control to us.

```python
# resilient_llm.py (part 3: Claude adapter)
class Provider(Protocol):
    name: str
    model: str

    def complete(self, system: str, messages: list[Message], max_tokens: int,
                 timeout: float) -> LLMResult: ...


class ClaudeProvider:
    name = "anthropic"

    def __init__(self, model: str = "claude-sonnet-5-5"):
        self.model = model
        self.client = anthropic.Anthropic(max_retries=0)

    def complete(self, system, messages, max_tokens, timeout) -> LLMResult:
        t0 = time.perf_counter()
        try:
            r = self.client.messages.create(
                model=self.model, max_tokens=max_tokens, system=system, timeout=timeout,
                messages=[{"role": m.role, "content": m.content} for m in messages],
            )
        except (anthropic.RateLimitError, anthropic.InternalServerError) as e:
            raise RetryableError(str(e), _retry_after(e)) from e
        except (anthropic.APITimeoutError, anthropic.APIConnectionError) as e:
            raise RetryableError(str(e)) from e
        except anthropic.APIStatusError as e:
            if e.status_code in (408, 409, 529) or e.status_code >= 500:
                raise RetryableError(str(e), _retry_after(e)) from e
            raise FatalError(str(e)) from e
        text = "".join(b.text for b in r.content if b.type == "text")
        return LLMResult(text, self.name, self.model, r.usage.input_tokens,
                         r.usage.output_tokens, r.stop_reason or "", time.perf_counter() - t0)
```

### Piece 4: the OpenAI adapter

Same job, different SDK. Adding Gemini means adding a third class like this one.

```python
# resilient_llm.py (part 4: OpenAI adapter)
class OpenAIProvider:
    name = "openai"

    def __init__(self, model: str | None = None):
        self.model = model or os.environ.get("OPENAI_MODEL", "gpt-4.1-mini")
        self.client = openai.OpenAI(max_retries=0)

    def complete(self, system, messages, max_tokens, timeout) -> LLMResult:
        t0 = time.perf_counter()
        msgs = [{"role": "system", "content": system}] + [
            {"role": m.role, "content": m.content} for m in messages]
        try:
            r = self.client.chat.completions.create(
                model=self.model, messages=msgs, max_completion_tokens=max_tokens, timeout=timeout)
        except (openai.RateLimitError, openai.InternalServerError) as e:
            raise RetryableError(str(e), _retry_after(e)) from e
        except (openai.APITimeoutError, openai.APIConnectionError) as e:
            raise RetryableError(str(e)) from e
        except openai.APIStatusError as e:
            if e.status_code in (408, 409) or e.status_code >= 500:
                raise RetryableError(str(e), _retry_after(e)) from e
            raise FatalError(str(e)) from e
        c = r.choices[0]
        return LLMResult(c.message.content or "", self.name, self.model, r.usage.prompt_tokens,
                         r.usage.completion_tokens, c.finish_reason or "", time.perf_counter() - t0)
```

### Piece 5: the circuit breaker

After `threshold` failures in a row, it refuses calls for `cooldown_s` seconds, then lets one probe through.

```python
# resilient_llm.py (part 5: circuit breaker)
@dataclass
class Breaker:
    threshold: int = 5
    cooldown_s: float = 30.0
    failures: int = 0
    opened_at: float = 0.0

    def allow(self) -> bool:
        if self.failures < self.threshold:
            return True
        return time.monotonic() - self.opened_at > self.cooldown_s  # half-open probe

    def record(self, ok: bool) -> None:
        if ok:
            self.failures = 0
            return
        self.failures += 1
        if self.failures >= self.threshold:
            self.opened_at = time.monotonic()
```

### Piece 6: the resilient client

Read it as two loops. The outer loop walks the providers. The inner loop retries one provider.

```python
# resilient_llm.py (part 6: the client)
@dataclass
class ResilientClient:
    providers: list[Provider]
    max_attempts: int = 3  # per provider
    base_delay: float = 0.5
    max_delay: float = 8.0
    per_call_timeout: float = 30.0
    deadline_s: float = 60.0  # total budget, retries and fallback included
    breakers: dict[str, Breaker] = field(default_factory=dict)

    def complete(self, system: str, messages: list[Message], max_tokens: int = 800,
                 purpose: str = "chat") -> LLMResult:
        start, errors, total = time.monotonic(), [], 0
        for idx, prov in enumerate(self.providers):
            key = f"{prov.name}:{prov.model}"
            breaker = self.breakers.setdefault(key, Breaker())
            if not breaker.allow():
                errors.append(f"{key}: circuit open")
                continue
            for attempt in range(self.max_attempts):
                remaining = self.deadline_s - (time.monotonic() - start)
                if remaining <= 0:
                    raise LLMError(f"deadline exceeded; errors: {errors}")
                total += 1
                try:
                    res = prov.complete(system, messages, max_tokens,
                                        timeout=min(self.per_call_timeout, remaining))
                except FatalError as e:  # skip to the next provider, no retries here
                    errors.append(f"{key}: fatal {e}")
                    breaker.record(False)
                    break
                except RetryableError as e:
                    breaker.record(False)
                    errors.append(f"{key}: attempt {attempt + 1}: {e}")
                    if attempt + 1 >= self.max_attempts:
                        break
                    delay = random.uniform(0, min(self.max_delay, self.base_delay * 2**attempt))
                    if e.retry_after:
                        delay = max(delay, min(e.retry_after, self.max_delay))
                    if delay >= remaining:
                        break  # no budget left to wait and retry
                    log.warning("retrying %s in %.2fs (%s)", key, delay, e)
                    time.sleep(delay)
                else:
                    breaker.record(True)
                    res.attempts, res.fell_back = total, idx > 0
                    res.cost_usd = self._cost(res)
                    self._log_usage(res, purpose)
                    return res
        raise LLMError(f"all providers failed: {errors}")

    @staticmethod
    def _cost(res: LLMResult) -> float:
        pin, pout = PRICE_PER_MTOK.get(res.model, (0.0, 0.0))
        return (res.input_tokens * pin + res.output_tokens * pout) / 1_000_000

    @staticmethod
    def _log_usage(res: LLMResult, purpose: str) -> None:
        log.info("llm_call purpose=%s provider=%s model=%s in=%d out=%d stop=%s latency=%.2fs "
                 "cost_usd=%.5f attempts=%d fell_back=%s", purpose, res.provider, res.model,
                 res.input_tokens, res.output_tokens, res.stop_reason, res.latency_s,
                 res.cost_usd, res.attempts, res.fell_back)
```

### Try it

```python
# demo_resilient.py
import logging

from resilient_llm import ClaudeProvider, Message, OpenAIProvider, ResilientClient

logging.basicConfig(level=logging.INFO, format="%(levelname)s %(message)s")
client = ResilientClient(providers=[ClaudeProvider("claude-sonnet-5-5"),
                                    ClaudeProvider("claude-haiku-5-5"), OpenAIProvider()])
result = client.complete(
    system="You are Brightwell Goods' support assistant. Be brief.",
    messages=[Message("user", "Give one reason to offer free returns.")], purpose="demo")
print(result.text)
print(f"{result.provider}/{result.model} cost=${result.cost_usd:.5f} fell_back={result.fell_back}")
```

Expected output: a log line `INFO llm_call purpose=demo provider=anthropic model=claude-sonnet-5-5 in=28 out=40 ... fell_back=False`, then the answer, then `anthropic/claude-sonnet-5-5 cost=$0.00068 fell_back=False`. If you unset `ANTHROPIC_API_KEY`, both Claude entries fail with a fatal auth error and the chain ends at OpenAI with `fell_back=True`.

Design choices to notice:

- SDK retries are off, so there is exactly one retry policy.
- A fatal error on provider A says nothing about provider B, so we move on at once. Retryable errors back off first.
- One deadline covers everything.
- The wrapper is synchronous for clarity. For a web server, write an async twin with `AsyncAnthropic`, `AsyncOpenAI`, and `asyncio.sleep`.

### Unit tests for the wrapper

Fake providers script the exact failures you want. No network, no keys.

```python
# test_resilient.py
import pytest

from resilient_llm import LLMError, LLMResult, Message, ResilientClient, RetryableError


class Flaky:
    def __init__(self, name, outcomes):
        self.name, self.model, self.outcomes, self.calls = name, "m-" + name, list(outcomes), 0

    def complete(self, system, messages, max_tokens, timeout):
        self.calls += 1
        outcome = self.outcomes.pop(0)
        if isinstance(outcome, Exception):
            raise outcome
        return LLMResult(outcome, self.name, self.model, 10, 5, "end_turn", 0.01)


def client(*providers):
    return ResilientClient(list(providers), max_attempts=3, base_delay=0, max_delay=0)


def test_retries_then_succeeds():
    a = Flaky("a", [RetryableError("429"), "ok"])
    res = client(a).complete("sys", [Message("user", "hi")])
    assert res.text == "ok" and a.calls == 2 and not res.fell_back


def test_falls_back_after_exhausting_retries():
    a, b = Flaky("a", [RetryableError("503")] * 3), Flaky("b", ["from b"])
    res = client(a, b).complete("sys", [Message("user", "hi")])
    assert res.text == "from b" and res.fell_back and a.calls == 3


def test_all_fail_raises():
    with pytest.raises(LLMError):
        client(Flaky("a", [RetryableError("503")] * 3)).complete("sys", [Message("user", "hi")])
```

Run `pytest`. Expected: `3 passed` in milliseconds.

**In short:** one wrapper gives you one retry policy, a fallback chain, and one log line per call.

## Token and cost accounting

You cannot manage what you do not measure. Every response returns token counts. Record them for every call with the model and purpose.

Numeric example with placeholder prices of 3 per million input tokens and 15 per million output tokens. A call with 2,000 input and 300 output tokens costs `(2000 x 3 + 300 x 15) / 1,000,000 = 0.0105`. At 100,000 calls per day that is about 1,050 per day. Now a prompt change adds 1,000 tokens of instructions: input becomes 3,000 and cost rises to 0.0135 per call, about 30 percent more. Without per-call logs, you would find out from the invoice.

Keep prices in a config table, never in logic. Output tokens usually cost several times more than input tokens.

| Track | Why |
| --- | --- |
| Input and output tokens per call | The billing drivers |
| Cached tokens read and written | Shows whether caching works |
| Cost per feature, user, tenant | Finds expensive paths and abusers |
| Time to first token and total latency | UX and capacity planning |
| Retries and fallbacks per hour | Early warning of provider trouble |
| Stop reasons (`max_tokens` rate) | Truncation bugs |

To estimate before sending (to reject oversized prompts), use the provider's token-counting endpoint for billing-grade numbers. `tiktoken` approximates OpenAI tokenization only. Tokenizers differ between providers. Dashboards and budgets are covered in [LLMOps, observability and cost](/learn/ai/llmops-observability-and-cost).

**In short:** log tokens, model, and cost for every call, and keep prices in a config table.

## Async concurrency with semaphores

A backend serving many users, or a script handling thousands of items, should not call the API one at a time. LLM calls are slow I/O, a good fit for `asyncio`. But `asyncio.gather` over 5,000 calls at once slams the rate limit and triggers a wall of 429s.

A **semaphore** is a counter that lets at most N tasks into a section at once. Analogy: a bouncer who lets 8 people into a room and admits the next only when someone leaves.

Numeric example: 40 calls, 2 seconds each. One at a time takes 80 seconds. With a semaphore of 8, it takes about 10 seconds.

```python
# concurrent.py
import asyncio
import os

from anthropic import AsyncAnthropic

client = AsyncAnthropic(max_retries=3)  # one shared client keeps connections pooled
MODEL = os.environ.get("CLAUDE_CHEAP_MODEL", "claude-haiku-5-5")
sem = asyncio.Semaphore(8)  # at most 8 requests in flight


async def classify(ticket_id: str, text: str) -> tuple[str, str]:
    async with sem:  # waits here when 8 are already running
        resp = await client.messages.create(
            model=MODEL, max_tokens=20,
            messages=[{"role": "user", "content": f"One word category for: {text}"}])
        return ticket_id, resp.content[0].text.strip()


async def main():
    tickets = {f"t{i}": f"Where is my order number {1000 + i}?" for i in range(40)}
    results = await asyncio.gather(*(classify(t, x) for t, x in tickets.items()),
                                   return_exceptions=True)
    ok = [r for r in results if not isinstance(r, Exception)]
    print(f"{len(ok)} succeeded, {len(results) - len(ok)} failed")


asyncio.run(main())
```

Expected output: `40 succeeded, 0 failed`.

Notes:

- `return_exceptions=True` stops one failure cancelling the rest and lets you count failures.
- Choose the limit from your rate limit and latency. If calls take 2 seconds and your limit is 600 requests per minute (10 per second), about 20 in flight is the ceiling.
- A semaphore limits concurrency, not rate. For strict requests-per-second limits, add a token bucket (for example the `aiolimiter` library).
- For bulk work that can wait, prefer the Batch API.

**In short:** a semaphore caps calls in flight so you do not trigger a wall of 429s.

## Testing LLM code

LLM output varies and calls cost money. A test suite that calls the real API is slow, flaky, and expensive. Use layers:

| Layer | Tests | Real model? |
| --- | --- | --- |
| Unit tests with fakes | Retry logic, tool loop, parsing, history trimming | No |
| Recorded fixtures | That your code handles real response shapes | No (recorded once) |
| Smoke tests | That the key, model id, and API still work | Yes, a few, on a schedule |
| Evaluations | Answer quality ([AI evaluation](/learn/ai/ai-evaluation)) | Yes, deliberately |

### A fake client for the tool loop

Design code to accept an injected client. Tests then pass a fake that returns scripted responses.

```python
# test_tool_loop.py
from types import SimpleNamespace as NS


def make_response(blocks, stop_reason):
    return NS(content=blocks, stop_reason=stop_reason, usage=NS(input_tokens=10, output_tokens=5))


class FakeMessages:
    def __init__(self, scripted):
        self.scripted, self.requests = list(scripted), []

    def create(self, **kwargs):
        self.requests.append(kwargs)
        return self.scripted.pop(0)


class FakeClient:
    def __init__(self, scripted):
        self.messages = FakeMessages(scripted)
```

Then a loop that takes the client as an argument, and a test:

```python
# test_tool_loop.py (continued)
def answer(client, text, tools_impl):
    messages = [{"role": "user", "content": text}]
    for _ in range(5):
        resp = client.messages.create(model="x", max_tokens=100, messages=messages)
        messages.append({"role": "assistant", "content": resp.content})
        if resp.stop_reason != "tool_use":
            return "".join(b.text for b in resp.content if b.type == "text")
        results = [{"type": "tool_result", "tool_use_id": b.id,
                    "content": str(tools_impl[b.name](**b.input))}
                   for b in resp.content if b.type == "tool_use"]
        messages.append({"role": "user", "content": results})
    raise RuntimeError("too many steps")


def test_tool_loop_runs_tool_and_returns_final_text():
    call = NS(type="tool_use", id="tu_1", name="get_order", input={"order_id": "A1001"})
    final = NS(type="text", text="It ships Friday.")
    client = FakeClient([make_response([call], "tool_use"), make_response([final], "end_turn")])
    out = answer(client, "Where is A1001?", {"get_order": lambda order_id: "shipped, Friday"})
    assert out == "It ships Friday."
    assert client.messages.requests[1]["messages"][-1]["content"][0]["tool_use_id"] == "tu_1"
```

Expected: `1 passed`.

### Recorded fixtures

Make one real call. Save the raw JSON response to `tests/fixtures/order_lookup.json`, with secrets and personal data removed. Build fake responses from that file. This captures real shapes (extra fields, odd block types) that hand-written fakes miss. Libraries such as `vcrpy` and `pytest-recording` record HTTP traffic automatically; scrub the `Authorization` header. Re-record deliberately when you change models or SDK versions and review the diff. It doubles as a cheap behavior-change detector.

Also test unhappy paths: a 429 then success, a timeout, malformed tool arguments, a `max_tokens` truncation, and a provider down with a working fallback. A fake client can produce these on demand.

**In short:** test with fakes and recorded fixtures. Call the real API only in a few scheduled smoke tests.

## Secrets and key hygiene

An LLM API key is a credit card with no limit if you are careless. Scanners find keys pushed to public repositories within minutes. The bill is yours.

- **Never** put keys in source, committed `.env` files, frontend code, mobile apps, or logs. Browsers call **your** backend, which holds the key.
- Load from environment variables or a secrets manager (AWS Secrets Manager, Vault, Kubernetes secrets). Git-ignore `.env` and add a pre-commit secret scanner.
- Use **separate keys per environment and service** so you can revoke one without an outage everywhere.
- Set **spend limits and alerts** in each provider's console, and **per-user quotas** in your app.
- **Do not log full request bodies by default.** Prompts hold customer data. If you must, redact and set short retention.
- **Rotate keys** on a schedule and immediately after any suspected leak. Test rotation before you need it.
- Put authentication and rate limiting on **your** endpoint. An open `/chat` that proxies to the model is a free LLM for the internet.

**In short:** keys live on the server, in env vars or a secrets manager, with spend limits and rotation.

## Hands-on lab

Build the Brightwell Goods support backend in 3 to 5 hours.

1. **Setup (20 min).** Virtualenv, install packages, git-ignored `.env`. Run `side_by_side.py` and compare the three answers.
2. **Resilient client (60 min).** Build `resilient_llm.py` from the six pieces. Add a Gemini adapter. Write the three unit tests plus one for the circuit breaker and one for a `FatalError` falling through.
3. **Tools (60 min).** Add `get_order` and `create_return_label` backed by an SQLite table. Use a step cap of 6, Pydantic argument validation, `is_error` results, and an idempotency key for the label tool.
4. **Streaming endpoint (45 min).** Wrap the loop in a FastAPI `/chat` SSE endpoint. Emit `token`, `tool_start`, and `tool_end` events. Cancel upstream work on disconnect.
5. **Structured triage (30 min).** Add `/triage` returning a validated `Ticket`. Write a batch script that classifies 100 stored tickets.
6. **Observability (30 min).** One structured log line per call. Write a script that totals cost per `purpose`.

Acceptance criteria:

- With the primary provider's key invalid, answers still arrive from the fallback and `fell_back=True` is logged.
- A simulated 429 then success shows exactly one retry with a jittered delay.
- Closing the browser tab mid-stream stops the upstream call (check the server log).
- A question about two orders produces two parallel tool calls and one final answer.
- Tests run offline in under 5 seconds.
- No secret appears in the repo, logs, or browser.

Stretch goals: cache a long policy document and measure `cache_read`; add a per-user daily token quota; test half-open breaker recovery; build an async version and process 500 tickets under a fixed rate.

## Common mistakes

- **Assuming the API remembers the conversation.** Fix: persist history, re-send it, and trim it.
- **Stacked retries.** SDK retries times your retries times a gateway's. Fix: one owner for retry policy; set `max_retries=0` when you add your own.
- **Retries without jitter or caps.** Causes retry storms and long hangs. Fix: full jitter, 3 to 5 attempts, and a total deadline.
- **Retrying fatal errors.** A 400 or 401 fails identically. Fix: classify errors and fail fast.
- **Parsing without checking the stop reason.** Truncated JSON crashes the parser. Fix: check `max_tokens`, raise the limit, validate with Pydantic.
- **Crashing on tool errors.** Fix: return `is_error` results and cap loop steps.
- **Running model-proposed actions blindly.** Fix: validate arguments, authorize per user, confirm destructive actions, use idempotency keys.
- **Forcing `tool_choice` on models that reject it.** Claude 5.5 models return a 400. Fix: use `auto` plus structured outputs or strict tool use.
- **Sending `temperature` to models that reject it.** Fix: omit sampling parameters on Claude 5.x and steer with the prompt.
- **Unbounded concurrency.** Fix: semaphore, rate limiter, or the Batch API.
- **Cache-hostile prompts.** A timestamp at the top defeats caching. Fix: stable first, variable last, check usage fields.
- **Keys in the frontend or in git.** Fix: backend proxy, secret manager, per-environment keys, spend alerts, scanner in CI.
- **Never testing the fallback.** It fails during the outage. Fix: run your evaluation set against every model in the chain.

## Interview and design questions

- **Q: Why resend the whole conversation on every call?**
  A: The APIs are stateless. The model only sees the messages in the current request. Your app stores history and chooses what to include, which also lets you control cost by trimming or summarizing.

- **Q: Walk through a tool-calling round trip.**
  A: Send messages plus tool schemas. The model returns a tool request (id, name, arguments) with a tool-use stop reason. Your code validates and runs it, appends the assistant turn and a result that references the call id, and calls again. Loop until a normal end of turn, with a step cap. The model never executes anything.

- **Q: How do you handle a tool that throws?**
  A: Catch it and return a short, instructive error as the result (with `is_error` on Claude). The model can retry with new arguments or explain. Retry transient failures in code first. Never leak stack traces or secrets.

- **Q: Design retry behavior for a user-facing chat.**
  A: Retry only 429, 5xx, timeouts, and connection errors. Exponential backoff with full jitter, honor `Retry-After`, at most 3 attempts, an overall deadline of tens of seconds. Then fall back to another model or provider, then a graceful degraded reply. Fail fast on other 4xx.

- **Q: Streaming vs non-streaming, from user and server views?**
  A: Total time is similar, but time to first token drops, so the UI feels responsive. The server holds a long connection and must handle disconnects (cancel upstream), proxy buffering, mid-stream errors (status already sent), and usage arriving at the end.

- **Q: How do you make a refund tool safe against retries?**
  A: Idempotency key from conversation and call id, check for an existing refund first, require user confirmation and authorization in application code, and separate the model's proposal from your single execution.

- **Q: When use the Batch API?**
  A: For work nobody is waiting on: bulk classification, enrichment, evaluations. It costs less and has a relaxed deadline. Handle per-request failures and match by `custom_id`.

- **Q: The LLM bill doubled overnight. Investigate.**
  A: Aggregate per-call logs by purpose, model, and tenant. Look at input and output tokens, cache read rate, retries, fallbacks to a pricier model, truncation retries, and history growth. Compare with the last prompt or deploy. Add budgets and alerts.

- **Q: Why keep vendor SDKs out of business code?**
  A: Coupling makes switching, fallback, and testing hard. A thin interface with adapters lets you inject fakes, swap models, and add fallback, while an escape hatch keeps provider-specific features available.

## Checklist

- [ ] I can explain why LLM APIs are stateless and how I store and trim history.
- [ ] I can call OpenAI, Claude, and Gemini and know where system prompt, usage, and stop reason live in each.
- [ ] I can implement the tool loop with a step cap, validation, `is_error` results, and parallel calls.
- [ ] I know which `tool_choice` settings my chosen model accepts.
- [ ] I can stream to a browser, cancel upstream on disconnect, and handle mid-stream errors.
- [ ] I can get structured output and still validate it.
- [ ] I can send images and PDFs and know their cost and security implications.
- [ ] I structure prompts for caching and verify hits with usage fields.
- [ ] I retry only transient errors with jitter, timeouts, and a total deadline.
- [ ] I have a tested fallback and log which model answered.
- [ ] I log tokens, latency, and cost for every call.
- [ ] I bound concurrency with a semaphore.
- [ ] My tests run offline with fakes and fixtures.
- [ ] No secrets in code, logs, or the frontend, and spend alerts are set.

## Next step

You can now call models reliably. The next problem is making them answer from your own data instead of their memory. Continue to [RAG: retrieval-augmented generation](/learn/ai/rag-retrieval-augmented-generation), where you build a pipeline that retrieves, reranks, and cites, using the client patterns from this lesson.
