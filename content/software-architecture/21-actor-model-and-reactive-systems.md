---
title: Actor Model and Reactive Systems
summary: Build concurrent systems from small isolated actors that talk only by messages. Learn mailboxes, supervision (let it crash), the reactive manifesto, backpressure, and where Erlang, Akka and Orleans shine.
level: Advanced
tags: [architecture, actor-model, reactive, concurrency, backpressure, erlang, akka]
---

## The big idea

Imagine an office where **nobody shares a desk or a notebook**. Each person has an **inbox**, handles one letter at a time, and replies by **sending letters**. Nobody ever grabs another person's papers, so nobody needs locks.

That's the **actor model**:

- An **actor** has **private state** that nothing else touches.
- It receives **messages** in a **mailbox** and processes them **one at a time**.
- In response it can: update its state, **send messages**, or **create new actors**.

```mermaid
flowchart LR
    A["🎭 Actor A<br/>private state"] -->|message| MB["📬 Mailbox of B"]
    MB --> B["🎭 Actor B<br/>private state"]
    B -->|reply message| A
    B -->|spawn| C["🎭 Actor C"]
```

## Why it matters: no shared state, no locks

Traditional threads share memory, so you need locks and risk **race conditions** and **deadlocks**. In the actor model, one actor's state is only ever touched by **that actor**, one message at a time. Concurrency is solved by structure.

```ts
// Conceptual bank-account actor (TypeScript-style pseudocode)
class AccountActor {
  private balance = 0;

  receive(msg: Msg) {
    switch (msg.type) {
      case "Deposit":  this.balance += msg.amount; break;
      case "Withdraw":
        if (this.balance >= msg.amount) this.balance -= msg.amount;
        else msg.replyTo.send({ type: "Insufficient" });
        break;
      case "GetBalance": msg.replyTo.send({ type: "Balance", value: this.balance }); break;
    }
  }
}
// 1 million accounts = 1 million tiny actors; no locks anywhere.
```

## Location transparency

You address an actor by **name or ID**, not by memory location. The runtime can place it on any thread, or any machine in the cluster, and the sender code doesn't change.

```mermaid
flowchart TB
    Client --> R{{"Actor runtime<br/>routes by ID"}}
    R --> N1["Node 1<br/>actors: acct-1, acct-2"]
    R --> N2["Node 2<br/>actors: acct-3, acct-4"]
    R --> N3["Node 3<br/>actors: acct-5 ..."]
```

Frameworks like **Orleans** call these **virtual actors (grains)**: they're activated on demand, deactivated when idle, and always addressable. This suits "one actor per user, device, game room or order".

## Supervision: "let it crash"

Erlang's philosophy: **don't write defensive code for every failure. Isolate failures and recover.** Actors form a **supervision tree**. A parent watches its children and decides what to do when one fails.

```mermaid
flowchart TB
    Root{{"Supervisor"}} --> S1{{"OrderSupervisor"}}
    Root --> S2{{"PaymentSupervisor"}}
    S1 --> O1["Order 1"]
    S1 --> O2["Order 2 💥"]
    S2 --> P1["Payment worker"]
    O2 -.->|"crashes → supervisor restarts it<br/>with clean state"| S1
```

| Strategy | Behaviour | Use when |
| --- | --- | --- |
| **Restart** | Replace the failed actor with a fresh one | Transient errors |
| **Resume** | Ignore the error, keep state | Harmless exceptions |
| **Stop** | Remove the actor | Permanently broken |
| **Escalate** | Let the parent's parent decide | Unknown failure |

## Reactive systems (the Reactive Manifesto)

Four properties that reinforce each other:

```mermaid
flowchart TB
    ME["📨 Message-driven<br/>async, non-blocking"] --> EL["📈 Elastic<br/>scales up and down"]
    ME --> RE["🛟 Resilient<br/>stays up despite failure"]
    EL --> RS["⚡ Responsive<br/>always answers in time"]
    RE --> RS
```

| Property | Meaning |
| --- | --- |
| **Responsive** | Replies quickly and consistently |
| **Resilient** | Failures are contained and recovered |
| **Elastic** | Adds or removes capacity with load |
| **Message-driven** | Components talk by asynchronous messages |

*Reactive* **systems** (architecture) differ from *reactive* **programming** (RxJS, Reactor), which is a coding style for event streams. The first can use the second.

## Backpressure: don't drown the slow consumer

If a fast producer sends faster than a consumer can process, queues grow until memory runs out. **Backpressure** lets the consumer tell the producer *"slow down"*.

```mermaid
flowchart LR
    P["Producer<br/>1000 msg/s"] --> B[("Bounded buffer")] --> C["Consumer<br/>100 msg/s"]
    C -.->|"demand signal:<br/>'send me 10 more'"| P
```

| Strategy | What happens at the limit |
| --- | --- |
| **Block / slow the producer** | Producer waits (pull-based demand, Reactive Streams) |
| **Drop** newest or oldest | Acceptable for metrics, live video |
| **Buffer (bounded)** | Absorbs short spikes only |
| **Reject (HTTP 429/503)** | Push the problem to the caller |

```ts
// Node streams give you backpressure for free via pipe()
readable.pipe(transform).pipe(writable);   // pauses upstream when downstream is full
```

## Where it's used

| Tech | Notes |
| --- | --- |
| **Erlang / Elixir (OTP)** | WhatsApp, telecom, Discord. Born for supervision and millions of lightweight processes |
| **Akka (JVM)** | Typed actors, cluster sharding, event sourcing |
| **Orleans (.NET)** | Virtual actors; Xbox Live and Halo backends |
| **Cloudflare Durable Objects** | One single-threaded actor per ID at the edge |
| **Dapr Actors, Temporal workflows** | Similar ideas as a service |

Good fits: chat and presence, IoT devices, game sessions, trading order books, per-entity state machines, collaborative editing.

## Trade-offs

| ✅ Benefits | ❌ Costs |
| --- | --- |
| No locks, simple per-entity reasoning | Debugging async message flows is harder |
| Natural horizontal scale | Eventual consistency between actors |
| Fault isolation and recovery | Message ordering and delivery guarantees to design for |
| Fits event-driven and DDD aggregates | Unfamiliar mental model; no cross-actor transactions (use sagas) |

## Key takeaways

- **Actors** = private state + mailbox + one message at a time; no shared memory, no locks.
- **Supervision trees** (“let it crash”) give resilience.
- **Location transparency** lets actors scale across a cluster.
- **Reactive systems** are responsive, resilient, elastic and message-driven; **backpressure** keeps them from drowning.
- Think **one actor per aggregate** (user, device, room, order), like DDD aggregates that can run anywhere.
