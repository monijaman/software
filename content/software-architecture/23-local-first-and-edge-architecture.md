---
title: Local-First and Edge Architecture
summary: Put data and logic close to the user. Learn local-first apps with sync and CRDTs, offline-first PWAs, edge compute and CDNs, JAMstack, and the consistency trade-offs each brings.
level: Advanced
tags: [architecture, local-first, offline, crdt, edge, cdn, jamstack, sync]
---

## The big idea

Most web apps are **thin clients**: every click waits for a server in another continent. If the network drops, the app dies.

Two ideas move work **closer to the user**:

| Idea | Moves work to... | Goal |
| --- | --- | --- |
| **Local-first** | The user's **device** | Instant, works offline, user owns data |
| **Edge** | A **data centre near the user** (CDN / edge nodes) | Low latency worldwide |

> 📝 *Notes apps like Apple Notes, Figma-style editors, Linear and Obsidian feel instant because the data is already on your device and syncs in the background.*

## Local-first architecture

The **local database is the source of truth for the UI**. The server is a **sync and backup** peer.

```mermaid
flowchart LR
    subgraph Device1["📱 Device 1"]
      UI1[UI] <--> L1[("Local DB<br/>SQLite / IndexedDB")]
    end
    subgraph Device2["💻 Device 2"]
      UI2[UI] <--> L2[("Local DB")]
    end
    L1 <-->|"sync when online"| S{{"Sync server<br/>relay + backup"}}
    L2 <-->|sync| S
```

| Principle | Meaning |
| --- | --- |
| **Instant UI** | Reads and writes hit the local DB; no spinners |
| **Offline by default** | Works on a plane; syncs later |
| **Multi-device** | Same data on phone and laptop |
| **Collaboration** | Several people edit at once |
| **Longevity and ownership** | Data survives the vendor, export is easy |

### The core problem: conflicts

Two people edit the same thing while offline. Who wins on sync?

| Strategy | How it works | Fits |
| --- | --- | --- |
| **Last write wins** | Newest timestamp overwrites | Simple fields; can lose edits |
| **Server decides** | Reject and ask the client to rebase | Strict business rules |
| **Manual merge** | Ask the user (git-style) | Rare, important conflicts |
| **CRDT** | Data type that **merges automatically** and always converges | Text, lists, counters, collaborative docs |
| **Operational transform (OT)** | Transform concurrent operations through a central server | Google Docs classic |

## CRDTs in one example

A **Conflict-free Replicated Data Type** is designed so that merging in **any order** gives the **same result**.

```mermaid
flowchart LR
    A["Device A offline:<br/>cart += 🍎"] --> M{{"Merge<br/>(set union)"}}
    B["Device B offline:<br/>cart += 🍌"] --> M
    M --> R["Both devices: {🍎, 🍌}"]
```

```ts
// A grow-only counter CRDT: each replica increments only its own slot
type GCounter = Record<string, number>;

const increment = (c: GCounter, replica: string): GCounter =>
  ({ ...c, [replica]: (c[replica] ?? 0) + 1 });

const merge = (a: GCounter, b: GCounter): GCounter => {
  const out: GCounter = { ...a };
  for (const [k, v] of Object.entries(b)) out[k] = Math.max(out[k] ?? 0, v);
  return out;
};

const value = (c: GCounter) => Object.values(c).reduce((s, n) => s + n, 0);

// phone: {phone:2}  laptop: {laptop:1}  → merge → {phone:2, laptop:1} → 3, on both
```

Libraries: **Yjs**, **Automerge**, **Loro** (documents); sync engines like **Replicache**, **ElectricSQL**, **PowerSync**, **Zero**.

## Offline-first PWA (a lighter step)

You don't need CRDTs to be offline-capable. A common recipe:

```mermaid
sequenceDiagram
    participant U as UI
    participant SW as Service Worker
    participant LQ as Local queue (IndexedDB)
    participant API as Server
    U->>LQ: Save change (optimistic UI)
    LQ->>API: Replay when online (with idempotency key)
    API-->>LQ: Ack or conflict
    LQ-->>U: Reconcile UI
```

```ts
// Service worker: cache-first for static files, network-first for data
self.addEventListener("fetch", (e) => {
  const url = new URL(e.request.url);
  if (url.pathname.startsWith("/api/")) {
    e.respondWith(fetch(e.request).catch(() => caches.match(e.request)));   // fallback to cache
  } else {
    e.respondWith(caches.match(e.request).then((hit) => hit ?? fetch(e.request)));
  }
});
```

Always send an **idempotency key** with queued writes so replays don't duplicate.

## Edge architecture

Run code and cache data in **points of presence (PoPs)** around the world, so a user in Dhaka doesn't wait on a server in Virginia.

```mermaid
flowchart TB
    U["👤 User"] --> E["🌍 Nearest edge location"]
    E -->|"cache hit"| U
    E -->|"cache miss / dynamic"| O["🏢 Origin region<br/>(database, core services)"]
    E --- F["λ Edge functions:<br/>auth, redirects, A/B tests,<br/>personalisation, geo rules"]
```

| Layer | What runs there | Examples |
| --- | --- | --- |
| **CDN cache** | Static files, cached API responses | CloudFront, Cloudflare, Fastly |
| **Edge functions** | Small, fast code at the PoP | Cloudflare Workers, Lambda@Edge, Vercel Edge |
| **Edge data** | Replicated KV, SQLite at the edge, Durable Objects | Workers KV, D1, Turso |
| **Origin** | Heavy logic and the primary database | Your regional services |

Good edge jobs: **auth checks, redirects, A/B bucketing, geolocation rules, header rewrites, image resizing, bot filtering, caching HTML**.

```ts
// Cloudflare-Worker-style edge function: redirect by country, personalise cache key
export default {
  async fetch(req: Request): Promise<Response> {
    const country = req.headers.get("cf-ipcountry") ?? "US";
    if (country === "BD") return Response.redirect("https://bd.example.com", 302);
    return fetch(req);        // pass through to origin (CDN-cached if cacheable)
  },
};
```

### The catch: data gravity

Code at the edge is easy; **data at the edge is hard**. Writing to a single primary DB from 200 locations brings latency back. Options:

| Approach | Trade-off |
| --- | --- |
| Cache reads at the edge, write to origin | Stale reads; simple |
| Read replicas near users | Replication lag |
| One actor per entity at the edge (Durable Objects) | Strong consistency per entity, locality limits |
| Globally distributed DB (Spanner, DynamoDB global tables, CockroachDB) | Cost and conflict rules |

## JAMstack and static-first

**JavaScript + APIs + Markup**: pre-build pages at deploy time, serve from a CDN, and call APIs for dynamic bits.

```mermaid
flowchart LR
    G[Git push] --> B["Build<br/>(Next.js, Astro, Hugo)"] --> CDN[("CDN<br/>static HTML/JS")] --> U[User]
    U -->|"dynamic data"| API["APIs / serverless"]
```

✅ Fast, cheap, secure (little to attack). ❌ Rebuild times for huge sites (solved by **incremental static regeneration**), and dynamic personalisation needs APIs or edge logic. This very site's static pages are an example of the idea.

## Choosing

| You need... | Choose |
| --- | --- |
| Instant UI, offline, real-time collaboration | **Local-first** with a sync engine or CRDTs |
| Just resilience to flaky networks | **Offline-first PWA** with a write queue |
| Fast global content and light logic | **CDN + edge functions** |
| Content sites and marketing | **JAMstack / static-first** |
| Strong global consistency | Keep writes **central**; cache and replicate reads |

## Key takeaways

- **Local-first**: the device's database drives the UI; the server syncs and backs up.
- **CRDTs** merge concurrent edits automatically; otherwise decide a conflict strategy explicitly.
- **Offline-first** needs a queue, idempotency keys and optimistic UI.
- **Edge** puts caching and small functions near users; **data gravity** is the hard part.
- **Static-first (JAMstack)** is the cheapest and fastest option when content doesn't change per request.
