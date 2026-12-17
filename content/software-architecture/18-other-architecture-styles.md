---
title: More Architecture Styles You Will Meet
summary: A tour of styles beyond the core course. CQRS and event sourcing, pipes and filters, service-based, space-based, cell-based, micro-frontends, data mesh, and AI-era styles like RAG and compound AI systems.
level: Intermediate
tags: [architecture, cqrs, event-sourcing, pipeline, space-based, cell-based, micro-frontends, rag]
---

## The big idea

Yes, there are many more architecture styles than the ones in the earlier lessons. Most are **answers to one specific pain**. Learn the pain first and the style makes sense.

| If your pain is... | Look at |
| --- | --- |
| Reads and writes need very different shapes | CQRS |
| You need a full audit trail or time travel | Event sourcing |
| Data flows through transformation steps | Pipes and filters |
| Microservices are too heavy, a monolith too big | Service-based |
| One database melts under extreme load | Space-based |
| One bad deploy takes everybody down | Cell-based |
| Many teams, one giant frontend | Micro-frontends |
| Central data team is a bottleneck | Data mesh |
| LLM must answer from your own data | RAG |
| LLM calls tools to act | Agent-driven (previous lesson) |

## 1. CQRS: separate reads from writes

**Command Query Responsibility Segregation.** Commands change state; queries read it. Each side gets its own model and, optionally, its own database.

```mermaid
flowchart LR
    UI[Client] -->|"command: PlaceOrder"| W["✍️ Write model<br/>(validates rules)"]
    W --> DB[(Write DB)]
    W -->|OrderPlaced event| P[Projector]
    P --> RDB[("Read DB<br/>denormalised view")]
    UI -->|"query: MyOrders"| RDB
```

```ts
// Write side: rules and invariants
class PlaceOrderHandler {
  async handle(cmd: PlaceOrder) {
    const order = Order.create(cmd);          // domain rules live here
    await this.orders.save(order);
    await this.bus.publish(new OrderPlaced(order.id, order.total));
  }
}

// Read side: a flat table shaped exactly for the screen
async function myOrders(userId: string) {
  return db.query("SELECT id, status, total FROM order_summaries WHERE user_id = $1", [userId]);
}
```

✅ Fast, tailored reads; scale sides independently. ❌ Eventual consistency; more moving parts. **Use it** where read and write needs truly differ, not for plain CRUD.

## 2. Event sourcing: store the events, not the state

Instead of saving "balance = 70", save **every fact** and compute state by replaying.

```text
AccountOpened(100) → Withdrawn(50) → Deposited(20)   ⇒  balance = 70
```

```ts
type Event = { type: "Deposited" | "Withdrawn"; amount: number };

const balance = (events: Event[]) =>
  events.reduce((sum, e) => (e.type === "Deposited" ? sum + e.amount : sum - e.amount), 0);
```

✅ Perfect audit log, replay bugs, build new views later. ❌ Event versioning, replay cost (use snapshots), steep learning curve. Often paired with CQRS. Typical in banking, ledgers, logistics.

## 3. Pipes and filters (pipeline)

Data flows through **independent steps**. Each filter does one transformation and knows nothing about the others.

```mermaid
flowchart LR
    S[(Source)] --> F1[Parse] --> F2[Validate] --> F3[Enrich] --> F4[Transform] --> K[(Sink)]
```

```ts
const pipeline = [parse, validate, enrich, toWarehouseRow];
const result = pipeline.reduce((data, step) => step(data), rawInput);
```

**Examples:** Unix `cat log | grep ERROR | sort | uniq -c`, ETL jobs, CI/CD pipelines, image processing, compilers. ✅ Easy to reorder, test and reuse steps. ❌ Awkward for interactive flows, shared state is hard.

## 4. Service-based architecture

A **middle path**: a handful (4 to 12) of coarse-grained services, usually sharing **one database**. Far simpler than microservices.

```mermaid
flowchart TB
    UI[Web / Mobile] --> A[Orders service]
    UI --> B[Catalogue service]
    UI --> C[Accounts service]
    A & B & C --> DB[(Shared database)]
```

✅ Independent deploys for big domains, simple transactions, low ops cost. ❌ Shared DB couples schema changes. A great **first step away from a monolith**.

## 5. Space-based architecture (tuple space / cloud-scale in-memory)

When a database is the bottleneck (ticket sales, auctions, flash sales), keep the **hot data in memory grids** spread across many processing units, and write to the database **asynchronously**.

```mermaid
flowchart TB
    LB[Load balancer] --> PU1["Processing unit 1<br/>app + in-memory data"]
    LB --> PU2["Processing unit 2<br/>app + in-memory data"]
    LB --> PU3["Processing unit 3<br/>app + in-memory data"]
    PU1 <-->|replicate| PU2
    PU2 <-->|replicate| PU3
    PU1 & PU2 & PU3 -.->|"async write-behind"| DB[(Database)]
```

✅ Extreme elasticity and throughput. ❌ Complex, data consistency is hard, costly. Rarely the right first choice.

## 6. Cell-based architecture

Split the whole system into **identical, isolated cells**, each serving a slice of users. A failure or bad deploy hits **one cell**, not everyone. Used by large cloud providers.

```mermaid
flowchart TB
    R{{"Cell router<br/>(by customer id)"}} --> C1["Cell 1<br/>full stack + own DB"]
    R --> C2["Cell 2<br/>full stack + own DB"]
    R --> C3["Cell 3<br/>full stack + own DB"]
    C3 -.->|"💥 bad deploy:<br/>only ~33% affected"| X[ ]
```

✅ Small **blast radius**, safe canary rollouts, predictable scaling. ❌ Cross-cell queries are hard; operational complexity.

## 7. Micro-frontends

Microservices idea applied to the browser: **each team owns a vertical slice of the UI** (header, catalogue, checkout) and deploys it independently.

```mermaid
flowchart TB
    Shell["Shell app (routing, auth, shared design system)"] --> M1["Catalogue (Team A, React)"]
    Shell --> M2["Checkout (Team B, Vue)"]
    Shell --> M3["Account (Team C, React)"]
```

```ts
// Module Federation: shell loads a remote at runtime
const Checkout = React.lazy(() => import("checkout/CheckoutPage"));
```

✅ Autonomous teams, incremental upgrades. ❌ Bundle size, inconsistent UX, shared state. Worth it only with **many teams**.

## 8. Data mesh and data lakehouse

For analytics at scale. **Data mesh** treats data as a product: each domain team publishes high-quality datasets with owners, SLAs and contracts, on a shared self-serve platform with federated governance. It fixes the "one central data team is a bottleneck" problem, and costs organisational maturity.

## 9. AI-era styles

### RAG (Retrieval-Augmented Generation)

The model answers using **your documents**, retrieved at question time.

```mermaid
flowchart LR
    Q[Question] --> E[Embed] --> V[("Vector DB")]
    V -->|top-k chunks| P["Prompt =<br/>question + chunks"] --> L{{LLM}} --> A["Answer + citations"]
```

### Compound AI system

A product built from **several components** (retrievers, models, tools, validators, caches), not one giant model call. Most real AI products are this. Agent-driven architecture is the version where the model also chooses the steps.

### Event-driven agents

Agents triggered by events instead of chat: `InvoiceReceived` → extraction agent → `InvoiceExtracted` → approval workflow. This combines the earlier event-driven lesson with agents.

## Comparison at a glance

| Style | Core idea | Main benefit | Main cost |
| --- | --- | --- | --- |
| **CQRS** | Split read and write models | Tailored fast reads | Eventual consistency |
| **Event sourcing** | Store events, derive state | Audit and replay | Complexity |
| **Pipes and filters** | Chain of transformations | Reusable steps | Poor for interaction |
| **Service-based** | Few coarse services, shared DB | Simplicity with some independence | Shared schema |
| **Space-based** | In-memory data grid | Massive scale | Complexity, cost |
| **Cell-based** | Isolated replicas of the stack | Small blast radius | Ops overhead |
| **Micro-frontends** | UI split by team | Team autonomy | UX and performance |
| **Data mesh** | Data as a domain product | Scales data ownership | Needs maturity |
| **RAG / compound AI** | LLM plus retrieval and components | Answers grounded in your data | Quality and eval work |
| **Agent-driven** | Model chooses next step | Handles open-ended tasks | Unpredictability, cost |

## Mix them

Real systems blend styles. For example: a **modular monolith** (shape) with **Hexagonal modules** (code), **CQRS** for the reporting module, **event-driven** integration with other systems, and an **agent-driven support assistant** built on top, using **RAG** over the help centre.

## Key takeaways

- Every style solves a specific pain; name the pain before picking the style.
- **CQRS** and **event sourcing** pair well but are separate decisions.
- **Service-based** is the pragmatic step between monolith and microservices.
- **Cell-based** and **space-based** are for extreme scale and reliability.
- **RAG**, **compound AI** and **agent-driven** are the architecture styles of the AI era.
- Combine styles, and always record the choice in an ADR.
