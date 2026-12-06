---
title: "AI Developer Roadmap: 15 Topics in 6 Months"
summary: "The complete path from LLM fundamentals to AI system design and coding agents: what to learn, in what order, which stack to use, and how to know you are ready for AI Engineer, Lead AI Engineer or AI Solutions Architect roles."
level: Beginner
tags: [ai, roadmap, llm, rag, agents, mcp, learning-path]
---

## What you will learn

- The 15 topics that make up a complete modern AI developer, and why they appear in this order
- Which five topics matter most and why the rest depend on them
- A recommended technology stack, so you learn one concrete toolset instead of everything
- A month-by-month schedule with weekly time budgets
- How the lessons in this path fit together, and how to study each one
- How to tell when you are ready to move from "builds AI features" to "leads AI systems"

This path replaces the older machine-learning-first track. It is written for **software engineers** who want to build, ship and operate AI products, not research new model architectures. You will use models through APIs and open-weight servers, and you will learn exactly as much theory as you need to debug them.

## What "AI developer" means in 2026

An AI developer builds software where a language model is one component in a larger system. The model is powerful but unreliable, expensive and slow compared with ordinary code. Almost every real skill in this field is about **wrapping that component so the whole system is reliable, safe, measurable and affordable**.

That is why the roadmap has fifteen topics, and only the first few are about the model itself. Think of a web developer: the database engine is one box, but the job is schema design, queries, caching, migrations, security, monitoring and scaling. AI work is the same shape.

```mermaid
flowchart TB
    subgraph Foundation
      F1["1. LLM fundamentals"] --> F2["2. Prompt and context engineering"]
      F2 --> F3["3. LLM API engineering"]
    end
    subgraph Knowledge
      F3 --> K1["4. RAG"]
      K1 --> K2["5. Vector databases"]
    end
    subgraph Autonomy
      F3 --> A1["6. AI agents"]
      A1 --> A2["7. Agent frameworks"]
      A2 --> A3["8. MCP"]
      A3 --> A4["9. Multi-agent systems"]
    end
    subgraph Trust
      K2 --> T1["10. Evaluation"]
      A4 --> T1
      T1 --> T2["11. Security"]
      T2 --> T3["12. LLMOps"]
    end
    subgraph Scale
      T3 --> S1["13. AI infrastructure"]
      S1 --> S2["14. AI system design"]
      S2 --> S3["15. AI coding agents"]
    end
```

## The 15 topics

| # | Topic | Lesson | What you should be able to do afterwards |
| --- | --- | --- | --- |
| 1 | LLM fundamentals | [LLM Fundamentals](/learn/ai/llm-fundamentals) | Explain tokens, context windows, embeddings and transformers; estimate cost and latency from token counts |
| 2 | Prompt and context engineering | [Prompt and Context Engineering](/learn/ai/prompt-and-context-engineering) | Write system prompts, get structured outputs, manage what goes into the context window |
| 3 | LLM API engineering | [LLM API Engineering](/learn/ai/llm-api-engineering) | Call OpenAI, Claude and Gemini; use function calling and streaming; build a resilient client |
| 4 | RAG | [RAG](/learn/ai/rag-retrieval-augmented-generation) | Process documents, chunk, retrieve, rerank and generate cited answers |
| 5 | Vector databases | [Vector Databases and pgvector](/learn/ai/vector-databases-and-pgvector) | Run semantic and hybrid search on PostgreSQL with pgvector |
| 6 | AI agents | [AI Agents](/learn/ai/ai-agents) | Build an agent loop with tools, planning, memory and budgets |
| 7 | Agent frameworks | [OpenAI Agents SDK and LangGraph](/learn/ai/agent-frameworks-openai-agents-sdk-and-langgraph) | Implement stateful, resumable agents in both frameworks and choose between them |
| 8 | MCP | [Model Context Protocol](/learn/ai/model-context-protocol-mcp) | Build MCP servers and clients, and connect tools to any host |
| 9 | Multi-agent systems | [Multi-Agent Systems](/learn/ai/multi-agent-systems) | Orchestrate specialists with handoffs, and know when not to |
| 10 | AI evaluation | [AI Evaluation](/learn/ai/ai-evaluation) | Build golden datasets, test hallucinations, evaluate RAG and agents in CI |
| 11 | AI security | [AI Security](/learn/ai/ai-security) | Defend against prompt injection, enforce authorization, protect data |
| 12 | LLMOps | [LLMOps, Observability and Cost](/learn/ai/llmops-observability-and-cost) | Trace, monitor and budget AI features with Langfuse |
| 13 | AI infrastructure | [AI Infrastructure and vLLM](/learn/ai/ai-infrastructure-vllm-and-model-serving) | Serve open-source models and size GPU capacity |
| 14 | AI system design | [AI System Design](/learn/ai/ai-system-design) | Design scalable AI architectures with gateways, queues and pipelines |
| 15 | AI coding agents | [AI Coding Agents](/learn/ai/ai-coding-agents) | Use Claude Code and Codex for autonomous, reviewed development |

The path ends with a [capstone project and career guide](/learn/ai/capstone-and-ai-architect-career) that combines all fifteen topics into one portfolio system.

## Why this order

Each topic removes a blocker for the next.

1. **Fundamentals before prompts.** If you do not know what a token is, you cannot reason about cost, truncation or why the model "forgot" something.
2. **Prompts before APIs.** The API is a thin wrapper; the quality of the output comes from the prompt and the context.
3. **APIs before RAG and agents.** Both are programs that call the API in loops and pipelines. You need streaming, retries and tool calling first.
4. **RAG before vector databases.** Learn what retrieval is for, with an in-memory prototype, then learn how to make it fast and durable.
5. **Agents before frameworks.** Build the loop by hand once. Then a framework's abstractions are shortcuts you understand, not magic.
6. **MCP after agents.** MCP standardizes how agents reach tools. It only makes sense once you have written tool-using code.
7. **Multi-agent last among the building blocks.** It multiplies every problem of single agents. Learn to make one agent solid first.
8. **Evaluation, security and LLMOps before scale.** You cannot responsibly scale what you cannot measure, defend or observe.
9. **Infrastructure and system design after that.** These decisions need the earlier topics to make sense: capacity depends on workload, and architecture depends on quality targets.
10. **Coding agents last, but start using them on day one.** They are both a topic and a tool. You will use them throughout; the final lesson is about using them well.

## The five topics that matter most

If time is short, prioritize these. They carry the most value in interviews and in real projects.

| Priority | Topic | Why |
| --- | --- | --- |
| 1 | LLM engineering (lessons 02-04) | Everything else calls the model through this layer. |
| 2 | RAG (lessons 05-06) | The most common production pattern: grounding answers in company data. |
| 3 | AI agents (lessons 07-09) | The pattern behind most new products: models that take actions. |
| 4 | MCP (lesson 09) | The emerging standard for connecting tools and data to agents. |
| 5 | AI system design (lesson 15) | What separates a Lead AI Engineer or Solutions Architect from a feature builder. |

Evaluation (lesson 11) is not on this list only because it is a multiplier on all five. A team that can measure quality improves faster than one that cannot, regardless of topic.

## Recommended technology stack

Pick one tool per job and go deep. Switching later is cheap once you understand the concepts.

| Layer | Choice | Why this one |
| --- | --- | --- |
| Language | Python 3.11+ | Every SDK and framework supports it first. |
| Models | OpenAI, Claude, Gemini | Learn all three APIs so you can compare and avoid lock-in. |
| Agents | OpenAI Agents SDK, LangGraph | Two contrasting designs: a light SDK and an explicit state machine. |
| Retrieval | PostgreSQL and pgvector | You likely already run Postgres; one database gives you joins, transactions and access control. |
| Tool integration | MCP | An open standard supported by many hosts and models. |
| Evaluation | Ragas, Promptfoo | Ragas for RAG metrics, Promptfoo for prompt regression tests in CI. |
| Observability | Langfuse | Open-source tracing, prompt management and datasets. |
| Infrastructure | Docker, AWS, Kubernetes, vLLM | The standard way to package, host and serve models. |

SDKs and model names change quickly. Every lesson shows concrete code, but treat it as one implementation of a stable idea, and check the official documentation for current names before you copy anything into production.

## Month-by-month schedule

The schedule assumes about **10 to 12 hours per week**: roughly two hours on three weekdays reading and experimenting, and a longer weekend session building.

| Month | Focus | Lessons | Weekly rhythm |
| --- | --- | --- | --- |
| 1 | LLM fundamentals and APIs | 02, 03, 04 | Read a lesson, run every example, finish its lab |
| 2 | RAG and vector databases | 05, 06 | Build the document assistant; swap in pgvector |
| 3 | AI agents | 07, 08 | Hand-built agent first, then both frameworks |
| 4 | MCP and multi-agent systems | 09, 10 | Ship an MCP server; add a supervisor with specialists |
| 5 | Evaluation, security and LLMOps | 11, 12, 13 | Add an eval gate, guardrails and tracing to your project |
| 6 | Infrastructure, system design, coding agents, capstone | 14, 15, 16, 17 | Serve a model, design reviews, finish the capstone |

```mermaid
gantt
    title Six-month plan
    dateFormat  YYYY-MM-DD
    axisFormat  Month %m
    section Build the base
    LLM fundamentals + APIs        :a1, 2026-12-01, 30d
    RAG + vector databases         :a2, after a1, 30d
    section Build the product
    AI agents                      :a3, after a2, 30d
    MCP + multi-agent              :a4, after a3, 30d
    section Make it trustworthy
    Evaluation, security, LLMOps   :a5, after a4, 30d
    section Scale it
    Infra, system design, capstone :a6, after a5, 30d
```

Do not treat the calendar as a deadline. If a topic takes six weeks, take six weeks. What matters is that you finish each lab with working code.

## How to study each lesson

Every lesson has the same shape so you always know where you are:

1. **What you will learn** states the outcomes. Check them against the end.
2. **Concept sections** explain the idea from first principles, how it fails, and what to do about it.
3. **Code** is complete and runnable. Type it out rather than pasting, change one thing, and break it on purpose.
4. **Hands-on lab** is the real test. If you cannot finish it, reread the concepts.
5. **Common mistakes** are the bugs you will otherwise discover in production.
6. **Interview and design questions** let you rehearse explaining the topic aloud.
7. **Checklist** is your honest self-assessment.

Three habits make the biggest difference.

- **Keep one project growing.** Start the document assistant in lesson 04 and add to it in every lesson: pgvector, tools, MCP, evals, tracing. By the end it is your portfolio.
- **Measure before you tune.** From lesson 11 onward, no prompt or retrieval change merges without an eval number. Practice the habit early with a small spreadsheet.
- **Read traces, not just outputs.** When something goes wrong, open the full list of messages, tool calls and token counts. Most bugs are visible there.

## Prerequisites

You do not need machine-learning math. You do need:

- Comfortable Python: functions, classes, type hints, `async`/`await`, virtual environments, `pip`
- HTTP and JSON basics, and the ability to read API documentation
- SQL basics: tables, joins, indexes
- Docker basics: run a container, write a `Dockerfile`, use `docker compose`
- Git and a terminal

If any of these are shaky, spend a few days on them first. They will pay back every week of the path.

## Set up your workspace once

```bash
python3 -m venv .venv
source .venv/bin/activate
pip install anthropic openai google-genai pydantic httpx tiktoken numpy python-dotenv
```

Put your keys in a `.env` file that is listed in `.gitignore`, never in code:

```bash
# .env  (do not commit)
ANTHROPIC_API_KEY=...
OPENAI_API_KEY=...
GEMINI_API_KEY=...
```

Verify the setup with one call:

```python
import os
from dotenv import load_dotenv
import anthropic

load_dotenv()
client = anthropic.Anthropic()  # reads ANTHROPIC_API_KEY

response = client.messages.create(
    model="claude-sonnet-5-5",
    max_tokens=100,
    messages=[{"role": "user", "content": "Reply with the single word: ready"}],
)
print(response.content[0].text)
print("tokens:", response.usage.input_tokens, "in,", response.usage.output_tokens, "out")
```

Set a **spending limit** on every provider account before you begin. A loop with a bug can spend real money in minutes, and the budget habit is part of the job (see [LLMOps, Observability and Cost](/learn/ai/llmops-observability-and-cost)).

## Where the path leads

| Role | Typical scope | Where this path gets you |
| --- | --- | --- |
| AI Engineer | Builds features: prompts, RAG, tools, evals | Lessons 02-11 done well |
| Lead AI Engineer | Owns quality, cost and reliability of an AI product; mentors others | All lessons, with depth in evaluation, security and LLMOps |
| AI Solutions Architect | Designs end-to-end solutions, picks build vs buy, communicates trade-offs to stakeholders | All lessons plus system design and the career guide |

The [capstone and career guide](/learn/ai/capstone-and-ai-architect-career) contains a self-assessment matrix, a 25-question interview bank, and a solution-proposal template.

## Common mistakes on this path

1. **Learning frameworks before concepts.** Fix: build the agent loop and the RAG pipeline by hand first.
2. **Collecting tutorials instead of building.** Fix: finish every lab and keep one project.
3. **Skipping evaluation because "it looks right."** Fix: write ten test questions before changing anything.
4. **Using the biggest model for everything.** Fix: start with a cheap model and escalate only where evaluation shows a gap.
5. **Ignoring security until the end.** Fix: apply least privilege to tools from the first agent you write.
6. **Memorizing model names and prices.** Fix: learn the criteria for choosing; look up current values.
7. **Ignoring cost and latency until launch.** Fix: log tokens and timing from the first call.
8. **Trying to learn everything in parallel.** Fix: follow the order; one topic per fortnight is plenty.

## Interview and design questions

- **What is the difference between an LLM feature and an AI system?** A feature is one model call. A system adds retrieval, tools, state, evaluation, security, monitoring and cost control around the call, and is judged on reliability, not just output quality.
- **Why start new work with the simplest design?** A single well-prompted call is cheapest, fastest and easiest to evaluate. Add retrieval, tools or agents only when measurements show the simpler design fails.
- **Which skills separate a Lead AI Engineer from an AI Engineer?** Ownership of quality metrics, security and cost; the ability to design for failure; and the judgment to say no to an agent when a workflow will do.
- **How do you keep up when models and SDKs change monthly?** Learn the stable concepts, keep an eval set so you can test a new model in an afternoon, and pin versions in production.
- **Why is PostgreSQL with pgvector a sensible default for retrieval?** It adds vector search to a database you already operate, with transactions, joins, filtering and access control, and it is enough for most workloads until you reach very large scale.

## Checklist

- [ ] I can name the 15 topics and explain why they are in this order
- [ ] I have chosen my stack and set up Python, keys and spending limits
- [ ] I have made my first API call and printed the token usage
- [ ] I have a plan for hours per week and a month-by-month target
- [ ] I have created a repository for the project I will grow across the path

## Next step

Start with [LLM Fundamentals](/learn/ai/llm-fundamentals) to build the vocabulary and mental models that every later lesson relies on.
