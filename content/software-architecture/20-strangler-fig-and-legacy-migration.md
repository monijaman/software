---
title: Strangler Fig and Legacy Migration
summary: Replace a legacy system without a risky big-bang rewrite. Learn the strangler fig pattern, the anti-corruption layer, branch by abstraction, data migration strategies, and a worked example.
level: Intermediate
tags: [architecture, migration, strangler-fig, legacy, anti-corruption-layer, modernization]
---

## The big idea

A **strangler fig** is a tree that grows around a host tree. Over years it replaces it, branch by branch, while the host keeps standing until the fig can stand alone.

**Strangler fig migration** replaces a legacy system the same way: build new pieces **around** it, move traffic over **one slice at a time**, and finally switch the old system off.

> 🔴 The alternative is the **big-bang rewrite**: stop features for 18 months, rebuild everything, switch on a Friday. It has a famous failure rate: the old system keeps changing, the new one is never "done", and the cutover is all-or-nothing.

```mermaid
flowchart LR
    subgraph T0["Start"]
      A0[Users] --> L0[Legacy monolith]
    end
    subgraph T1["Middle"]
      A1[Users] --> F1{{"Facade / proxy"}}
      F1 -->|"/orders, /search"| N1[New services]
      F1 -->|"everything else"| L1[Legacy]
    end
    subgraph T2["End"]
      A2[Users] --> N2[New system]
      L2[Legacy 🪦 switched off]
    end
    T0 --> T1 --> T2
```

## The four steps

1. **Put a facade in front.** A reverse proxy or API gateway that currently forwards everything to the legacy system.
2. **Pick a slice.** Choose one capability with clear edges and moderate value or risk (for example "product search").
3. **Build it new, route to it.** Send that slice's traffic to the new code; everything else still goes to legacy.
4. **Repeat, then retire.** When no traffic reaches a legacy module, delete it.

```nginx
# The facade: routing decides who serves what
location /api/search { proxy_pass http://new-search-service; }
location /api/orders { proxy_pass http://new-orders-service; }
location /            { proxy_pass http://legacy-monolith; }   # default: still legacy
```

### Release the slice safely

```mermaid
flowchart LR
    A["Shadow<br/>new code gets copies,<br/>responses ignored"] --> B["Compare<br/>diff old vs new results"] --> C["Canary<br/>1% → 10% → 50%"] --> D["100%<br/>delete old code"]
```

```ts
// Gateway: percentage rollout per user, so each user sees a consistent system
const useNew = hash(user.id) % 100 < flags.ordersRolloutPercent;
return useNew ? newOrders.handle(req) : legacy.forward(req);
```

If something breaks, set the percentage back to 0. **Rollback is a config change.**

## Anti-corruption layer (ACL)

The new code must talk to the legacy system for a while, and legacy models are often messy (`CUST_FLG = 'Y'`, 40-column tables, status codes like `7`). An **ACL** translates, so legacy mess **doesn't leak** into the new domain model.

```mermaid
flowchart LR
    New["✨ New domain model<br/>Customer { status: 'active' }"] --> ACL{{"🛡️ Anti-corruption layer<br/>translate + adapt"}} --> Old["🏚️ Legacy<br/>CUST_FLG='Y', STAT=7"]
```

```ts
// Adapter in the new code base
class LegacyCustomerGateway implements CustomerRepository {
  async findById(id: string): Promise<Customer> {
    const row = await legacyDb.query("SELECT * FROM CUST WHERE CUST_ID = ?", [id]);
    return new Customer({
      id: row.CUST_ID,
      status: row.CUST_FLG === "Y" ? "active" : "closed",   // legacy code → domain term
      email: row.EMAIL_ADDR?.trim().toLowerCase(),
    });
  }
}
```

When the slice is later migrated, you swap the adapter for a real repository and nothing else changes. This is just **Hexagonal architecture** used as a migration tool.

## Branch by abstraction (migrating *inside* a codebase)

When there's no network seam, create one in code:

```mermaid
flowchart LR
    C[Callers] --> I["Interface<br/>PaymentGateway"]
    I --> O[OldPaymentImpl]
    I -.-> N[NewPaymentImpl]
```

1. Introduce an interface over the old behaviour.
2. Make all callers use the interface.
3. Write the new implementation behind it, enable via a flag.
4. Remove the old implementation.

## The hard part: data

| Strategy | How | Trade-off |
| --- | --- | --- |
| **Shared database (temporary)** | New service reads and writes the legacy tables | Fast start, but couples schemas |
| **Sync via CDC** | Change Data Capture (Debezium) streams legacy changes to the new DB | Legacy stays the source of truth until cutover |
| **Dual write** | App writes to both | ⚠️ Risky: partial failures cause divergence. Prefer outbox plus events |
| **Migrate then cut over** | Backfill, verify, flip the source of truth, keep reverse sync briefly | Needs a verification step |

```mermaid
flowchart LR
    L[(Legacy DB)] -->|"CDC stream"| K{{Kafka}} --> N[(New service DB)]
    N -.->|"after cutover: reverse sync<br/>for safety"| L
```

Verify before cutover: row counts, checksums, and **sampled business comparisons** ("do both systems compute the same invoice total?").

## Worked example: moving "Search" out of a PHP monolith

| Step | Action |
| --- | --- |
| 1 | Put Nginx in front of the monolith (no behaviour change) |
| 2 | Build `search-service` with Elasticsearch, fed by CDC from the product table |
| 3 | Shadow traffic: compare top-10 results; fix relevancy gaps |
| 4 | Canary 5% → 25% → 100% by user hash |
| 5 | Delete the monolith's search module and its tables |
| 6 | Next slice: Orders |

## Choosing slices

| Good first slice | Why |
| --- | --- |
| Read-heavy, few write dependencies (search, catalogue, reports) | Low data-consistency risk |
| Features that change often | Immediate payoff |
| Capabilities with clear business boundaries | Align with bounded contexts (DDD) |
| ❌ Avoid first | The deeply entangled core (billing, ledger) |

## Pitfalls

- 🔴 **The facade becomes a new monolith.** Keep it as dumb routing.
- 🔴 **Never finishing.** Track "legacy % remaining" and keep killing modules; a half-strangled system doubles your costs.
- 🟡 **Rewriting bugs.** Characterisation tests capture legacy behaviour first.
- 🟡 **Dual-run cost.** Plan to run both systems for a long time.
- 🟡 **Copying the old design.** An ACL lets you model the *new* domain cleanly.

## Key takeaways

- Replace legacy **incrementally**: facade, slice, route, repeat, retire.
- Use **shadow traffic and canaries**; rollback should be a config flip.
- An **anti-corruption layer** keeps legacy models out of new code.
- **Branch by abstraction** does the same inside a single codebase.
- Data is the hard part: prefer CDC and verified cutovers over naive dual writes.
