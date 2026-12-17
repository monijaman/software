---
title: "Classic Distributed Styles: Client-Server, P2P and Master-Worker"
summary: The foundational styles behind every other architecture. Client-server, peer-to-peer, master-worker, blackboard and publish-subscribe, with diagrams, examples and the vocabulary interviewers expect.
level: Beginner
tags: [architecture, client-server, peer-to-peer, master-worker, blackboard, pub-sub, interview]
---

## The big idea

Before microservices and agents there were a handful of **classic styles**. Modern architectures are mostly combinations of these. Knowing their names helps you read papers, pass interviews and spot them inside bigger systems.

## 1. Client-server

Clients **request**; a server **responds**. The server owns the data and logic.

```mermaid
flowchart LR
    C1[📱 Client] -->|request| S[🖥️ Server]
    C2[💻 Client] -->|request| S
    S -->|response| C1
    S --> DB[(Database)]
```

- **Examples:** web browsing, email, REST APIs.
- ✅ Central control, easy security and updates. ❌ Server is a bottleneck and single point of failure unless replicated.
- **Variants:** *two-tier* (client to DB), *three-tier* (client, app server, DB), *n-tier*. This is the ancestor of layered architecture.

## 2. Peer-to-peer (P2P)

Every node is **both client and server**. There's no central authority.

```mermaid
flowchart LR
    A((Peer A)) <--> B((Peer B))
    B <--> C((Peer C))
    C <--> D((Peer D))
    D <--> A
    A <--> C
```

- **Examples:** BitTorrent, blockchain networks (Bitcoin, Ethereum), WebRTC video calls, IPFS.
- ✅ No single point of failure, capacity grows with peers, censorship-resistant. ❌ Hard discovery, consistency, trust and security; harder to update.
- **Hybrids** are common: Skype and Spotify (early) used central servers for lookup and P2P for data.

## 3. Master-worker (leader-follower, controller-worker)

A **master** splits work and hands pieces to **workers**, then gathers results.

```mermaid
flowchart TB
    M{{"👑 Master<br/>split, assign, merge"}} --> W1[Worker 1]
    M --> W2[Worker 2]
    M --> W3[Worker 3]
    W1 -->|result| M
    W2 -->|result| M
    W3 -->|result| M
```

```ts
// Master: fan out chunks, merge results
async function wordCount(files: string[]) {
  const results = await Promise.all(files.map((f) => workerPool.run("count", f)));
  return results.reduce(mergeCounts, {});
}
```

- **Examples:** MapReduce, Kubernetes control plane, build farms, job queues with a scheduler, database primary-replica (a leader accepts writes, followers replicate).
- ✅ Simple parallelism and load distribution. ❌ Master is a bottleneck and failure point, so it needs **leader election** and standby (Raft, ZooKeeper, etcd).

## 4. Publish-subscribe

Publishers send messages to a **topic**; subscribers receive what they follow. Neither knows the other.

```mermaid
flowchart LR
    P1[Publisher] --> T{{"Topic: order.created"}}
    T --> S1[Email service]
    T --> S2[Analytics]
    T --> S3[Inventory]
```

- **Examples:** Kafka topics, SNS, Redis Pub/Sub, MQTT for IoT, WebSocket rooms.
- This is the heart of **event-driven architecture** (earlier lesson).
- ✅ Decoupled, easy to add consumers. ❌ Delivery guarantees, ordering and debugging need care.

## 5. Blackboard

Specialist components **read from and write to a shared workspace** (the blackboard). A controller decides who runs next. Nobody calls anybody directly.

```mermaid
flowchart TB
    BB[("📋 Blackboard<br/>shared state and partial solutions")]
    K1[Speech recogniser] <--> BB
    K2[Grammar analyser] <--> BB
    K3[Meaning interpreter] <--> BB
    C{{"Controller:<br/>picks the next knowledge source"}} --> BB
```

- **Examples:** speech recognition (HEARSAY), expert systems, and **modern multi-agent AI** where agents share a common memory or task board (see agent-driven architecture).
- ✅ Great for problems with no fixed algorithm. ❌ Hard to test and to guarantee termination.

## 6. Pipes and filters, layered, broker (quick map)

| Style | One-line idea | Lesson |
| --- | --- | --- |
| **Layered / n-tier** | Stack of layers, each calls the one below | Layered Architecture |
| **Pipes and filters** | Data flows through independent steps | More Architecture Styles |
| **Broker** | Middleware routes requests between clients and servers (CORBA, gRPC with discovery, message brokers) | Event-Driven |
| **Microkernel** | Small core + plug-ins | Microkernel |
| **Event-driven** | Components react to events | Event-Driven |

## Comparison

| Style | Control | Failure point | Scales by | Typical use |
| --- | --- | --- | --- | --- |
| **Client-server** | Central (server) | Server | Replicating the server | Web, APIs |
| **P2P** | None (distributed) | None, but churn | Adding peers | File sharing, blockchain |
| **Master-worker** | Central (master) | Master | Adding workers | Batch, MapReduce, schedulers |
| **Pub-sub** | Broker mediates | Broker | Partitions and consumers | Events, notifications |
| **Blackboard** | Controller + shared state | The blackboard | More specialists | AI, expert systems |

## Spot them in real systems

```mermaid
flowchart LR
    B["🌐 Browser"] -->|"client-server"| API[API]
    API -->|"pub-sub"| K{{Kafka}}
    K --> WK["Worker pool<br/>(master-worker)"]
    WK --> DB[(Primary + replicas<br/>leader-follower)]
    B <-->|"WebRTC (P2P)"| B2["🌐 Other browser"]
```

One product, four classic styles.

## Interview cheat sheet

| Question | Short answer |
| --- | --- |
| "Client-server vs P2P?" | Central authority and a bottleneck vs no central authority and harder coordination |
| "How do you remove the master as a single point of failure?" | Replicate it and elect a leader (Raft/Paxos); workers are stateless |
| "Pub-sub vs queue?" | Pub-sub fans out to many subscribers; a queue gives each message to one consumer |
| "Where's blackboard today?" | Multi-agent AI with shared memory |

## Key takeaways

- **Client-server**: central server; **P2P**: every node is both; **master-worker**: one splits, many process.
- **Pub-sub** decouples senders from receivers; **blackboard** shares a workspace among specialists.
- Modern systems combine these styles; learn to recognise each part.
- Central roles need **replication and leader election** to avoid single points of failure.
