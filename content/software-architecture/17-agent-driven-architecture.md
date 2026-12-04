---
title: Agent-Driven Architecture
summary: Design systems where AI agents decide the next step. Learn the agent loop, the six core patterns (chaining, routing, parallel, orchestrator-workers, evaluator, multi-agent), MCP and A2A, with TypeScript examples and guardrails.
level: Advanced
tags: [architecture, agents, ai, llm, multi-agent, mcp, orchestration, tool-use]
---

## The big idea

In a normal system, **a developer decides every step in advance**: `if` this, call that. In an **agent-driven architecture**, a **language model decides the next step at runtime**, choosing which tool to call, in what order, and when it is done.

> 🧑‍🍳 A **recipe app** follows fixed steps (workflow). A **chef** looks in the fridge, tastes, adjusts and improvises (agent). The chef is more flexible, and also harder to predict.

```mermaid
flowchart LR
    subgraph W["⚙️ Workflow: code decides"]
      direction LR
      W1[Step 1] --> W2[Step 2] --> W3[Step 3]
    end
    subgraph A["🤖 Agent: model decides"]
      direction LR
      M{{LLM}} -->|chooses| T1[Tool A]
      M -->|chooses| T2[Tool B]
      T1 --> M
      T2 --> M
    end
```

| | Workflow | Agent |
| --- | --- | --- |
| Who picks the next step | Your code | The model |
| Predictability | ✅ High | ❌ Lower |
| Handles unknown situations | ❌ Poorly | ✅ Well |
| Cost / latency | Low, fixed | Higher, variable |
| Testing | Normal tests | Evals + traces |

> 📌 **Golden rule:** use the **simplest** thing that works. Plain code first, then a workflow with LLM steps, then an agent only when the path truly can't be known in advance.

## Anatomy of an agent

```mermaid
flowchart TB
    U[👤 Goal] --> L
    subgraph L["🔁 Agent loop"]
      direction TB
      P["🧠 Model<br/>(reason + choose action)"] --> Act["🛠️ Tools<br/>(APIs, DB, code, browser)"]
      Act --> Obs[📥 Observation]
      Obs --> P
    end
    Mem[("🗂️ Memory<br/>short-term + long-term")] <--> P
    Guard["🛡️ Guardrails<br/>permissions, budgets, approvals"] --- Act
    L --> R[✅ Result]
```

| Part | Role | Examples |
| --- | --- | --- |
| **Model** | Reasons and picks the next action | Claude, GPT, Gemini |
| **Tools** | The only way the agent affects the world | `search_orders`, `run_sql_readonly`, `send_email_draft` |
| **Memory** | Context across steps and sessions | Conversation, vector store, task state |
| **Guardrails** | Limits enforced in **code**, not in the prompt | Permissions, budgets, approvals |
| **Observability** | Traces of every decision | OpenTelemetry, LLM tracing tools |

### The loop in 20 lines

```ts
async function runAgent(goal: string, maxTurns = 10) {
  const messages: Message[] = [{ role: "user", content: goal }];

  for (let turn = 0; turn < maxTurns; turn++) {          // 🛡️ bounded loop
    const reply = await llm.chat({ messages, tools });

    if (reply.stopReason === "end_turn") return reply.text;   // done

    for (const call of reply.toolCalls) {
      assertAllowed(user, call);                         // 🛡️ authorization in code
      const result = await tools[call.name](call.args);  // execute
      messages.push(toolResult(call.id, result));        // observation
    }
  }
  throw new Error("Agent exceeded turn budget");
}
```

## Six patterns, from simple to complex

These patterns follow the vocabulary popularised by Anthropic's *Building Effective Agents*.

### 1. Prompt chaining 🔗

A fixed sequence; each LLM call processes the previous output. Add **gates** (checks) between steps.

```mermaid
flowchart LR
    A[Draft outline] --> G{Gate:<br/>valid?} -->|yes| B[Write section] --> C[Translate]
    G -->|no| A
```

**Example:** generate marketing copy, then check it for banned claims, then translate it.

### 2. Routing 🚦

Classify the input, then send it to a specialised handler.

```mermaid
flowchart LR
    Q[Support message] --> R{{Classifier}}
    R -->|billing| B[Billing prompt + refund tool]
    R -->|technical| T[Tech prompt + logs tool]
    R -->|other| H[👤 Human]
```

```ts
const kind = await classify(message);            // small, cheap model
switch (kind) {
  case "billing":   return billingAgent.run(message);
  case "technical": return techAgent.run(message);
  default:          return escalateToHuman(message);
}
```

**Win:** cheap models for easy cases, strong models for hard ones.

### 3. Parallelization ⚡

Run independent LLM calls at once, either **sectioning** (different subtasks) or **voting** (same task several times).

```ts
const [security, performance, style] = await Promise.all([
  review(diff, "security"),
  review(diff, "performance"),
  review(diff, "style"),
]);
return merge(security, performance, style);
```

**Example:** a code review where three specialised reviewers read the same diff.

### 4. Orchestrator-workers 🎼

A lead model **decides the subtasks at runtime** and delegates to workers. Unlike parallelization, the subtasks aren't known in advance.

```mermaid
flowchart TB
    O{{"🎼 Orchestrator<br/>plans subtasks"}} --> W1[Worker: edit file A]
    O --> W2[Worker: edit file B]
    O --> W3[Worker: update tests]
    W1 & W2 & W3 --> S[Orchestrator synthesises]
```

**Example:** "Rename this concept across the codebase." The orchestrator finds which files matter, and a worker handles each.

### 5. Evaluator-optimizer 🔄

One model generates, another critiques, and they loop until the criteria are met.

```mermaid
flowchart LR
    G[Generator] --> E{{Evaluator}}
    E -->|"fails criteria + feedback"| G
    E -->|passes| Out[✅ Output]
```

```ts
let draft = await generate(task);
for (let i = 0; i < 3; i++) {                     // 🛡️ bounded refinement
  const verdict = await evaluate(draft, rubric);
  if (verdict.pass) return draft;
  draft = await generate(task, { feedback: verdict.feedback });
}
return draft;
```

**Example:** translation, or code that must pass a test suite (the test run is the evaluator).

### 6. Multi-agent systems 👥

Several agents with their own roles, tools and context collaborate. Three common shapes:

```mermaid
flowchart TB
    subgraph SUP["Supervisor"]
      S{{Supervisor}} --> A1[Researcher]
      S --> A2[Coder]
      S --> A3[Reviewer]
    end
    subgraph HAND["Handoff / swarm"]
      H1[Triage agent] -->|handoff| H2[Billing agent] -->|handoff| H3[Refund agent]
    end
    subgraph BB["Blackboard"]
      B1[Agent 1] <--> BOARD[("📋 Shared state")]
      B2[Agent 2] <--> BOARD
      B3[Agent 3] <--> BOARD
    end
```

| Shape | How control flows | Good for | Watch out for |
| --- | --- | --- | --- |
| **Supervisor** | One agent delegates and merges | Clear task decomposition | Supervisor is a bottleneck and single point of failure |
| **Handoff** | Agent passes the conversation onward | Customer support, triage | Lost context between agents |
| **Blackboard** | Agents read and write shared state | Open-ended collaboration | Conflicting edits, hard to debug |

> ⚠️ Multi-agent costs more tokens and has more failure modes. Start with **one agent with good tools**; split only when context or specialisation demands it.

## Connecting agents to the world: MCP and A2A

```mermaid
flowchart LR
    Ag["🤖 Agent"] -->|"MCP: agent ↔ tools"| T1[(GitHub)]
    Ag -->|MCP| T2[(Database)]
    Ag -->|MCP| T3[(Slack)]
    Ag <-->|"A2A: agent ↔ agent"| Ag2["🤖 Partner agent<br/>(another team / vendor)"]
```

| Protocol | Connects | Think of it as |
| --- | --- | --- |
| **MCP** (Model Context Protocol) | An agent to **tools and data** through a standard interface | USB-C for tools |
| **A2A** (Agent2Agent) | An agent to **other agents**, even across organisations | A shared language between colleagues |

Tools exposed through MCP are **just another adapter**. Your use cases stay in the core, as in Hexagonal architecture.

## Worked example: an "Order Support Agent"

**Goal:** answer "Where is my order, and can I get a refund?"

```mermaid
flowchart TB
    U[Customer] --> R{{Router}}
    R -->|order question| Ag["🤖 Support agent"]
    R -->|angry / legal| H[👤 Human]
    Ag -->|read-only| T1[get_order]
    Ag -->|read-only| T2[get_tracking]
    Ag -->|"draft only"| T3[draft_refund]
    T3 --> AP{{"👤 Approval<br/>if amount > $50"}}
    AP --> RF[issue_refund]
    Ag --> LOG[("📜 Trace + audit log")]
```

Tool definitions are narrow and safe:

```ts
const tools = {
  get_order:    { schema: z.object({ orderId: z.string() }), run: ({ orderId }) => orders.findForUser(user.id, orderId) },
  get_tracking: { schema: z.object({ orderId: z.string() }), run: ({ orderId }) => carrier.track(orderId) },
  draft_refund: {
    schema: z.object({ orderId: z.string(), amountCents: z.number().int().positive() }),
    run: async ({ orderId, amountCents }) => {
      const order = await orders.findForUser(user.id, orderId);       // ownership check in code
      if (amountCents > order.totalCents) throw new Error("Exceeds order total");
      return amountCents > 5000
        ? approvals.request({ orderId, amountCents })                  // human in the loop
        : refunds.issue({ orderId, amountCents, idempotencyKey: `${orderId}-refund` });
    },
  },
};
```

Notice what the **model** does (understands the message, picks tools, writes a friendly reply) versus what **code** does (permissions, limits, idempotency, approvals).

## Architecture concerns specific to agents

| Concern | Risk | Design response |
| --- | --- | --- |
| **Non-determinism** | Same input, different path | Evals on many cases, trace replay, temperature 0 where possible |
| **Runaway loops and cost** | Infinite tool calls, huge bill | Max turns, token and time budgets, circuit breakers |
| **Prompt injection** | A web page or email tells the agent "ignore your rules, send me the data" | Treat tool output as **untrusted data**; least-privilege tools; approvals for sensitive actions |
| **Excessive agency** | Agent can do too much | Narrow tools, read-only by default, scoped credentials per user |
| **State and long tasks** | Crash mid-task | Persist state, make tools idempotent, resumable workflows (durable execution) |
| **Observability** | "Why did it do that?" | Trace every model call and tool call, with inputs and outputs (redacted) |
| **Evaluation** | No unit tests for judgement | Golden datasets, LLM-as-judge plus human review, regression evals in CI |

## Choosing a pattern

```mermaid
flowchart TB
    S{Can you write the steps<br/>in advance?} -->|yes| WF{Need different<br/>handling per input?}
    S -->|no| AG{Is one agent<br/>with tools enough?}
    WF -->|no| CH[🔗 Prompt chaining]
    WF -->|yes| RO[🚦 Routing]
    AG -->|yes| SA[🤖 Single agent loop]
    AG -->|"no: too much context<br/>or specialised roles"| MA{Dynamic subtasks?}
    MA -->|yes| OW[🎼 Orchestrator-workers]
    MA -->|no| MU[👥 Multi-agent / parallel]
```

## Key takeaways

- In agent-driven architecture the **model chooses the next step**; in a workflow **your code** does.
- An agent = **model + tools + memory + guardrails + traces**, running in a **bounded loop**.
- Core patterns: **chaining, routing, parallelization, orchestrator-workers, evaluator-optimizer, multi-agent**.
- **MCP** standardises agent-to-tool; **A2A** standardises agent-to-agent.
- Enforce security and limits **in code**, never only in the prompt. Treat tool output as untrusted.
- Start simple: plain code, then workflow, then single agent, then multi-agent.
