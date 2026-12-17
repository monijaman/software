---
title: "Design an API Gateway for a Multi-Product Suite"
summary: "One front door for many product services: route by host and path, authenticate at the edge, resolve the tenant, enforce per-tenant limits, and roll out config and code changes without dropping a request."
level: Advanced
tags: [system-design, api-gateway, routing, authentication, rate-limiting, control-plane, canary, observability]
---

## The problem in context

A company sells several products (an issue tracker, a wiki, a code host, a chat tool) to the same customers. Each product is owned by a different team and runs as dozens of services. Customers, mobile apps and third-party integrations call all of them through public APIs. Interviewers often phrase this as "design an API gateway for Atlassian services". The shape is the same for any multi-product SaaS suite.

Today every product exposes its own load balancer and does its own token checks, rate limiting and logging, each slightly differently. A security fix to token validation has to ship in 40 places. One integration partner floods the wiki API and degrades it for everyone. The goal is a shared gateway that every request passes through.

## What must be true

- Every external request is authenticated, attributed to a tenant and an app, and routed to the right backend, with the gateway adding no more than **5 ms at p99**.
- One noisy tenant or app cannot exhaust capacity for others.
- Product teams change their routes and policies themselves, safely, without a gateway deploy.
- A bad config or a bad gateway build never takes down every product at once.
- The gateway is stateless on the request path. It must keep working when its own control plane is down.

## Practical response

1. **Split data plane and control plane.** The data plane is a fleet of stateless proxies (Envoy or a custom Go/Rust proxy) handling traffic. The control plane stores routes and policies, validates them and pushes versioned snapshots to the fleet.

2. **Run a fixed filter chain per request:** TLS termination → request ID and trace context → tenant resolution → authentication → authorization scope check → rate limit → route match → transform → proxy with timeout/retry/circuit breaker → response filters → access log.

3. **Authenticate locally.** Validate JWT signatures with cached JWKS keys, so most requests never call the identity service. Opaque tokens and API keys go through a small, cached introspection call.

4. **Resolve the tenant early** from the host (`acme.example.net`) or path (`/ex/{cloudId}/...`), and attach `X-Tenant-Id` so backends never trust client-supplied tenant headers.

5. **Limit per tenant, per app and per route** with local token buckets plus a shared counter for global quotas.

6. **Roll out config and code like a feature:** validate, canary to 1% of gateway instances, watch error rates, then promote. Keep the last good snapshot so a broken push is rolled back automatically.

### Walk through a failure and recovery

A wiki team pushes a route change with a regex that matches `/rest/api/*` across all products. The control plane's validator catches the overlap against other teams' routes and rejects it. Suppose it slips through anyway because the pattern looked narrow. The snapshot goes to the 2% canary cell first. The gateway's per-route 404 and 5xx rates jump for the issue-tracker routes in that cell. Automated analysis fails the canary within 3 minutes and the cell reverts to snapshot `v8121`. Only 2% of traffic saw errors for a few minutes, and no other cell ever loaded the bad config.

Later, the identity service has a 10-minute outage. JWTs keep validating because the JWKS keys are cached with a long stale-if-error window. API-key introspection results are cached for 60 seconds, after which the gateway serves known-good keys from a stale cache for a bounded time and rejects unknown keys. Logins fail, but already-authenticated traffic continues.

## How to prove it worked

Measure gateway-added latency (upstream time subtracted from total) at p50/p99 under peak load. Inject a tenant sending 50× its quota and show other tenants' error rates stay flat. Push a deliberately broken config and show it is rejected or auto-reverted from the canary. Kill the control plane for an hour and show traffic is unaffected. Roll a new gateway binary through all cells with zero 5xx from connection draining.

### Check your understanding

Why should the gateway, not each backend, strip any incoming `X-Tenant-Id` header and set its own? What breaks if it doesn't?

---

## Concepts and implementation details

Background on contracts, versioning and edge security: [API Contracts, Gateways and Security](/learn/system-design-l6/api-contracts-and-security).

## Requirements

**Functional**

- Route by host, path prefix, method and headers to backend clusters for many products.
- Authenticate OAuth 2.0 access tokens (JWT), opaque tokens, API keys and session cookies.
- Resolve the tenant and attach identity context to upstream requests.
- Rate limit and quota per tenant, per app (OAuth client), per user and per route.
- Request/response transformation: header injection and removal, path rewrite, version mapping.
- Weighted and header-based routing for canaries and blue/green.
- WebSocket and HTTP/2/gRPC passthrough.
- Self-service route and policy config for product teams.

**Non-functional**

- Gateway overhead under 5 ms p99, 99.99% availability.
- Horizontal scale, no per-request call to a central database.
- Config propagation under 30 s, with versioned rollbacks.
- Strong isolation: one product's misconfiguration cannot affect another product.

## Back-of-envelope estimation

| Quantity | Assumption | Result |
| --- | --- | --- |
| Peak requests | 200,000 req/s across all products | — |
| Per-instance capacity | ~10,000 req/s per 8-vCPU Envoy at small payloads | 20 instances at 100% |
| Headroom | Run at ≤40% CPU, N+1 per zone, 3 zones | ~60 instances per region |
| Routes | 30 products × ~300 routes | ~9,000 routes, < 5 MB snapshot |
| Tenants | 250,000 tenants with custom domains | Tenant map ~50 MB in memory |
| Access logs | 200k req/s × 1 KB | 200 MB/s, ~17 TB/day before sampling |
| Rate-limit counters | 250k tenants × ~5 dimensions | ~1.25 M keys, small in Redis |

Two conclusions follow. First, the whole route table and tenant map fit in memory on every instance, so routing never needs a network call. Second, access logging is the biggest cost, so batch it asynchronously and sample successful requests.

## API

The gateway has two surfaces: the traffic it proxies, and the admin API that product teams use.

```text
# Data plane (what clients see)
GET  https://api.example.net/ex/{tenantId}/tracker/rest/v3/issue/PROJ-1
GET  https://acme.example.net/wiki/api/v2/pages/123
Authorization: Bearer <jwt> | X-Api-Key: <key>

Upstream receives:
  X-Request-Id, traceparent, X-Tenant-Id, X-Principal-Id, X-App-Id, X-Scopes
  (all client-supplied copies of these headers are stripped first)

Errors:
  401 invalid/expired token     403 missing scope or tenant mismatch
  429 rate limited (+ Retry-After, RateLimit-* headers)
  502/503/504 upstream failure, with X-Request-Id for support

# Control plane (product teams, CI/CD)
PUT  /admin/v1/products/{product}/routes        # declarative route set
POST /admin/v1/products/{product}/routes:validate
GET  /admin/v1/snapshots/{version}
POST /admin/v1/rollouts                         # {snapshot, stages:[1%,10%,100%]}
POST /admin/v1/rollouts/{id}:abort
```

## Data model

The control plane holds the source of truth. The data plane only holds compiled snapshots.

```sql
CREATE TABLE route (
  id            UUID PRIMARY KEY,
  product       TEXT NOT NULL,            -- ownership boundary
  host_pattern  TEXT NOT NULL,            -- 'api.example.net' or '*.example.net'
  path_prefix   TEXT NOT NULL,            -- '/ex/{tenant}/wiki/'
  methods       TEXT[] NOT NULL,
  upstream      TEXT NOT NULL,            -- cluster name 'wiki-api'
  auth_policy   TEXT NOT NULL,            -- 'oauth:read:wiki' | 'public' | 'session'
  rate_policy   TEXT,
  timeout_ms    INT  NOT NULL DEFAULT 10000,
  retry_policy  JSONB,
  version       BIGINT NOT NULL,
  UNIQUE (host_pattern, path_prefix, product)
);

CREATE TABLE tenant_binding (
  tenant_id     UUID PRIMARY KEY,
  custom_host   TEXT UNIQUE,              -- acme.example.net
  region        TEXT NOT NULL,            -- data residency: which cell serves it
  status        TEXT NOT NULL             -- active | suspended
);

CREATE TABLE snapshot (
  version       BIGINT PRIMARY KEY,
  created_at    TIMESTAMPTZ NOT NULL,
  content_hash  TEXT NOT NULL,
  blob_url      TEXT NOT NULL,            -- compiled, signed config in object storage
  status        TEXT NOT NULL             -- validated | canary | live | rolled_back
);
```

Each product team can only write routes where `product` equals their product, and the validator rejects any route whose host+prefix overlaps another product's routes.

## Architecture

```mermaid
flowchart LR
  C["Clients<br/>browsers, mobile, integrations"] --> DNS["GeoDNS / Anycast"]
  DNS --> LB["L4 load balancer<br/>per region"]
  LB --> GW["Gateway fleet<br/>Envoy data plane<br/>filter chain"]
  GW --> TR["Tracker services"]
  GW --> WK["Wiki services"]
  GW --> CH["Chat services<br/>WebSocket"]
  GW -. "JWKS fetch, cached" .-> IDP["Identity service"]
  GW -. "global quota counters" .-> RL[("Redis rate-limit cluster")]
  GW -. "async batched logs and spans" .-> OBS["Log and trace pipeline"]
  CP["Control plane<br/>validate, compile, rollout"] -- "xDS / signed snapshot" --> GW
  CP --> CFG[("Config DB<br/>routes, tenants")]
  CP --> BLOB[("Snapshot store")]
  TEAM["Product team CI"] --> CP
```

Deploy the gateway in **cells**: each region runs several independent gateway groups, each serving a slice of tenants. A bad rollout or a poisoned request pattern is limited to one cell.

## Deep dive 1: the request filter chain

Order matters. Cheap rejections go first so attacks cost little, and nothing that depends on identity runs before identity is known.

```text
on_request(req):
  req_id   = req.header("X-Request-Id") valid? keep : uuid()
  trace    = parse_or_start(req.header("traceparent"))
  strip(req, ["X-Tenant-Id", "X-Principal-Id", "X-App-Id", "X-Scopes"])

  route    = route_table.match(req.host, req.path, req.method)   # in-memory trie
  if !route: return 404

  tenant   = resolve_tenant(req.host, req.path)                   # custom host map, or {tenantId} in path
  if tenant.status != active: return 403

  principal = authenticate(req, route.auth_policy)                # JWT local verify, or cached introspection
  if !principal: return 401
  if principal.tenant != tenant.id and !principal.cross_tenant_allowed: return 403
  if !principal.scopes ⊇ route.required_scopes: return 403

  if !rate_limiter.allow(keys(tenant, principal.app, principal.user, route)): return 429

  upstream_req = transform(req, route)                            # path rewrite, version mapping
  set_headers(upstream_req, tenant, principal, req_id, trace)
  return proxy(upstream_req, route.timeout, route.retry_policy, breaker[route.upstream])
```

The route table compiles into a radix trie keyed by host then path segments, so matching takes microseconds even with 9,000 routes.

## Deep dive 2: authentication at the edge

**JWT validation without a network call.** The identity service publishes signing keys at a JWKS endpoint. The gateway caches them by `kid`:

```text
verify_jwt(token):
  header = decode_header(token)
  key = jwks_cache.get(header.kid)
  if !key:                                   # new key after rotation
     key = jwks_cache.refresh_once_per_10s(header.kid)   # single-flight, rate limited
  if !key: return invalid
  claims = verify_signature(token, key, allowed_algs=["RS256","ES256"])  # never "none"
  check claims.exp > now - 30s skew, claims.iss, claims.aud == "api.example.net"
  return principal(claims.sub, claims.tenant, claims.client_id, claims.scope)
```

- Fetch keys proactively every few minutes. On an unknown `kid`, refresh once with single-flight, so a flood of forged tokens with random `kid`s cannot turn into a flood of JWKS calls.
- Keep serving cached keys if the identity service is down (stale-if-error).
- Access tokens are short-lived (5–15 minutes), so the gateway does not need a revocation check on every request. For urgent revocation (a compromised app), push a small denylist of `jti`s or client IDs through the control plane.

**API keys and opaque tokens** need introspection. Cache the result keyed by `sha256(key)` for 30–60 s, with negative caching for invalid keys (shorter, 5 s) so brute-force attempts do not hit the identity service.

## Deep dive 3: config distribution with zero-downtime reloads

```text
Team CI ──PUT routes──▶ Control plane
                         1. schema + policy lint (timeouts set? auth policy set?)
                         2. ownership + overlap check across all products
                         3. compile full snapshot vN, hash, sign
                         4. store blob, mark 'validated'
                         5. rollout: cell canary 1% → 10% → 100%, gated on SLOs
Gateway instance:
   watch (xDS stream or poll every 10s) for new version
   download, verify signature + hash, build new route trie off the hot path
   atomically swap pointer: new requests use vN, in-flight requests keep vN-1
   report applied version + health back to control plane
```

Key properties:

- **Atomic swap**, not incremental mutation. A half-applied config is worse than an old one.
- **Last known good on disk.** A restarting instance boots from the local snapshot if the control plane is unreachable. The data plane never needs the control plane to serve traffic.
- **Binary upgrades** use connection draining: the load balancer stops sending new connections, the instance finishes in-flight requests (up to a deadline, e.g. 30 s, longer for WebSockets with a "reconnect" frame), then exits.

## Deep dive 4: upstream resilience, canaries and WebSockets

- **Timeouts per route**, with a total deadline passed upstream (`X-Request-Deadline`), so backends stop work the client has given up on.
- **Retries** only for idempotent methods or requests carrying an `Idempotency-Key`, only on connect errors and 503, at most 1–2 retries, with a **retry budget** (for example, retries ≤ 10% of requests per upstream) to avoid amplification.
- **Circuit breaker / outlier detection** per upstream host: eject hosts with consecutive 5xx; cap concurrent requests per cluster so one slow product cannot use all gateway connections and memory.
- **Canary routing**: weighted clusters (`wiki-api-v2: 5%`) or header-based (`X-Canary: 1` for internal users). Use **sticky assignment by tenant** so one tenant does not flip between versions on each request.
- **Version mapping**: `/rest/api/2/` and `/rest/api/3/` can route to different upstream clusters, or the gateway can rewrite v2 paths to a v3 service with a compatibility transform while v2 is deprecated. Add `Deprecation` and `Sunset` response headers.
- **WebSockets**: the gateway authenticates the upgrade request, then becomes a byte pipe. Long-lived connections make deploys slow, so set a max connection age (for example 1 hour) and have servers send a reconnect message before draining.

## Observability

- Generate `X-Request-Id` and W3C `traceparent` at the edge and propagate them, so a support ticket with a request ID maps to a full trace.
- RED metrics (rate, errors, duration) per route, per upstream, per tenant tier. Keep tenant ID out of metric labels; put it in logs and traces to avoid a cardinality explosion.
- Separate **gateway-added latency** from upstream latency. That is the number the gateway team owns.
- Access logs go to a local buffer and ship asynchronously. If the log pipeline is down, drop and count logs; never block requests.

## Failure modes

| Failure | Impact if unhandled | Mitigation |
| --- | --- | --- |
| Control plane down | No config changes | Data plane serves last good snapshot indefinitely |
| Bad config pushed | Global outage | Validation, overlap checks, cell canary, auto-rollback on SLO breach |
| Identity service down | All auth fails | Local JWT verification with cached JWKS; stale cached introspection for a bounded time |
| Redis rate-limit cluster down | Limits unknown | Fall back to local per-instance buckets (limit ÷ instance count); fail open for most routes |
| One upstream slow | Gateway threads/memory exhausted | Per-route timeouts, per-cluster concurrency caps, circuit breakers |
| Retry storm | Upstream overload amplified | Retry budgets, retry only idempotent requests, jittered backoff |
| Noisy tenant | Shared capacity exhausted | Per-tenant and per-app limits; isolate large tenants in their own cells |
| Gateway deploy | Dropped connections | Drain, health-check gates, rolling by cell |
| Header spoofing | Tenant impersonation | Strip identity headers at the edge; backends trust only gateway-set headers over mTLS |

## Trade-offs

| Decision | Option A | Option B | Choose when |
| --- | --- | --- | --- |
| Gateway product | Managed (cloud API gateway) | Self-run Envoy/custom | Managed for small scale; self-run for custom auth, cells, cost at 200k req/s |
| One shared gateway vs per-product | Shared: consistent security | Per-product: team autonomy | Shared data plane, per-product config ownership gives both |
| Authorization depth | Coarse scope check at edge | Fine-grained in services | Edge checks scopes and tenant; object-level permission stays in the product |
| Token type | JWT (local verify) | Opaque (introspect) | JWT for first-party speed; opaque for third-party keys needing instant revocation |
| Rate-limit state | Local only | Global Redis | Hybrid: local for burst, global for quotas |
| BFF / aggregation | In gateway | Separate BFF services | Keep the gateway thin; put aggregation in BFFs owned by product teams |

## Common interview follow-ups

- **How do you avoid the gateway becoming a monolith?** Keep only cross-cutting policy (auth, limits, routing, observability) in it. Business logic and response aggregation belong in product services or BFFs. Product teams own their route config.
- **How do you handle data residency?** The tenant binding includes a region. The edge routes the request to the gateway cell in that region, and backends in other regions never see it.
- **How does a backend trust the identity headers?** Only the gateway can reach backends (network policy plus mTLS with service identities). Backends verify the caller is the gateway before trusting `X-Principal-Id`. Optionally, the gateway mints a short-lived internal JWT that backends verify.
- **What if a client sends a 2 GB upload?** Set body size limits per route, and route large uploads to pre-signed object-storage URLs instead of through the gateway.
- **How do you test a route change before rollout?** A validate endpoint runs the new snapshot against recorded real request samples ("shadow match") and shows which routes each request would now hit.
- **GraphQL?** Treat it as one route, but enforce query depth/cost limits, and rate limit on computed cost rather than request count.
