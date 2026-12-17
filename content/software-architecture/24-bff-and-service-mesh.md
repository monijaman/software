---
title: Backend for Frontend and Service Mesh
summary: Two infrastructure architecture patterns. Build a tailored backend per client with BFF, and move networking concerns like mTLS, retries and observability out of code with a service mesh and sidecars.
level: Advanced
tags: [architecture, bff, service-mesh, sidecar, istio, api-gateway, mtls]
---

## Part 1: Backend for Frontend (BFF)

### The big idea

A restaurant doesn't give dine-in guests, delivery drivers and the accountant the **same menu**. Each gets what suits them. Likewise, a **web app, an iOS app and a partner API** need different shapes of the same data.

A **BFF** is a small backend **owned by each frontend team**, tailored to that client.

```mermaid
flowchart TB
    W["🌐 Web"] --> BW["BFF-Web"]
    M["📱 Mobile"] --> BM["BFF-Mobile"]
    P["🤝 Partners"] --> BP["BFF-Public API"]
    BW --> S1[Orders service]
    BW --> S2[Catalogue service]
    BM --> S1
    BM --> S2
    BM --> S3[Loyalty service]
    BP --> S1
```

### Problem it solves

One generic API for everyone leads to **over-fetching** (mobile downloads fields it never shows), **chatty** screens (10 calls to build one page), and constant **negotiation** between frontend and backend teams.

```ts
// BFF-Mobile: one call returns exactly what the home screen needs
app.get("/home", async (req, res) => {
  const [user, orders, promos] = await Promise.all([
    users.get(req.userId),
    orders.recent(req.userId, 3),
    loyalty.promos(req.userId),
  ]);
  res.json({
    greeting: `Hi ${user.firstName}`,
    recentOrders: orders.map((o) => ({ id: o.id, status: o.status, total: o.totalFormatted })),
    banner: promos[0] ?? null,
  });                                    // small, mobile-shaped payload
});
```

### BFF vs API gateway vs GraphQL

| | API gateway | BFF | GraphQL |
| --- | --- | --- | --- |
| **Purpose** | Cross-cutting edge concerns: auth, rate limit, routing | Client-specific aggregation and shaping | Client-chosen fields from one schema |
| **Owned by** | Platform team | **Frontend team** | Shared or frontend |
| **Has business logic?** | ❌ No | A little (composition, formatting) | Resolvers |
| **Typical combo** | In front of everything | Behind the gateway | Can *be* a BFF |

✅ Fast frontend iteration, smaller payloads, per-client security (for example, the browser BFF keeps tokens in HTTP-only cookies). ❌ More services to run; duplication across BFFs. Keep **business rules in domain services**, not in BFFs.

---

## Part 2: Service mesh and sidecars

### The big idea

With 50 microservices, every one needs the same plumbing: **TLS, retries, timeouts, circuit breaking, tracing, metrics, traffic splitting**. Re-implementing that in every service and every language is painful.

A **service mesh** moves that plumbing into **sidecar proxies** running next to each service, managed by a central control plane.

```mermaid
flowchart TB
    CP{{"🎛️ Control plane<br/>(Istiod / Linkerd)<br/>pushes config and certs"}}
    subgraph PodA["Pod: Orders"]
      A[Orders app] <--> SA["🛡️ Sidecar proxy<br/>(Envoy)"]
    end
    subgraph PodB["Pod: Payments"]
      B[Payments app] <--> SB["🛡️ Sidecar proxy<br/>(Envoy)"]
    end
    SA <-->|"mTLS, retries, metrics"| SB
    CP -.-> SA
    CP -.-> SB
```

The app just calls `http://payments`. The sidecars handle encryption, retries and telemetry **transparently**.

| Plane | Role |
| --- | --- |
| **Data plane** | Sidecar proxies that carry all traffic |
| **Control plane** | Distributes policy, certificates and routing rules |

### What a mesh gives you

| Capability | Example |
| --- | --- |
| **mTLS everywhere** | Every service-to-service call is encrypted and identity-verified (zero-trust) |
| **Traffic management** | Canary 5% to v2, mirroring, header-based routing |
| **Resilience** | Timeouts, retries with budgets, circuit breaking, outlier detection |
| **Observability** | Golden-signal metrics, distributed traces and access logs, with no code changes |
| **Policy** | "Only `orders` may call `payments`" |

```yaml
# Istio: send 90% of traffic to v1 and 10% to v2, with retries
apiVersion: networking.istio.io/v1
kind: VirtualService
metadata: { name: payments }
spec:
  hosts: [payments]
  http:
    - route:
        - destination: { host: payments, subset: v1 }
          weight: 90
        - destination: { host: payments, subset: v2 }
          weight: 10
      retries: { attempts: 2, perTryTimeout: 1s, retryOn: "5xx,connect-failure" }
---
apiVersion: security.istio.io/v1
kind: AuthorizationPolicy
metadata: { name: payments-allow-orders }
spec:
  selector: { matchLabels: { app: payments } }
  rules:
    - from: [{ source: { principals: ["cluster.local/ns/shop/sa/orders"] } }]
```

### Costs and alternatives

| Concern | Reality |
| --- | --- |
| **Complexity** | One more system to learn, upgrade and debug |
| **Resource overhead** | A proxy per pod: CPU, memory and a little latency |
| **Debugging** | Failures can now hide in the proxy layer |
| **Sidecarless options** | Istio **ambient mode** and Cilium use node-level proxies or eBPF, reducing overhead |

| Option | When |
| --- | --- |
| **No mesh** (libraries such as Resilience4j or Polly plus an ingress) | Under ~10 services, one or two languages |
| **Service mesh** | Dozens of services, many languages, strict security or compliance, need uniform mTLS and traffic control |
| **Sidecar pattern without a mesh** | A single helper like a log shipper or secrets agent |

### The sidecar pattern, more broadly

A **sidecar** is any helper container deployed with the main app, sharing its lifecycle: log shippers, config and secrets agents, proxies, Dapr. Its sibling patterns are **ambassador** (proxy to outside services) and **adapter** (normalise output, such as metrics format).

## Key takeaways

- **BFF**: one tailored backend per client type, owned by the frontend team; compose and shape data but keep business rules in services.
- **Gateway** handles shared edge concerns; **BFF** handles client-specific shaping; they work together.
- **Service mesh** moves mTLS, retries, routing and telemetry out of code and into **sidecar proxies**, driven by a **control plane**.
- Adopt a mesh only when the number of services and the security needs justify the extra complexity.
