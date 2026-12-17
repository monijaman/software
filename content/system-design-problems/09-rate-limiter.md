---
title: "Design a Rate Limiter"
summary: "Protect shared capacity and enforce fair use: choose an algorithm, place the limiter, keep distributed counters correct under races, decide what happens when the limiter itself fails, and tell clients when to retry."
level: Advanced
tags: [system-design, rate-limiting, token-bucket, redis, lua, api-gateway, fairness, resilience]
---

## The problem in context

A public API serves 50,000 customer tenants and their integrations. One customer's script has a bug and calls `GET /issues` in a tight loop at 8,000 requests per second. Database CPU climbs to 95%, and every other customer sees timeouts. Separately, an attacker tries 30,000 passwords per minute against the login endpoint from rotating IPs. The free plan promises 100 requests per minute; the enterprise plan promises 5,000 per minute with short bursts allowed.

You need a rate limiter that enforces these rules consistently across 60 API servers in three regions, adds almost no latency, and does not become the thing that takes the API down.

## What must be true

- A client over its limit is rejected **quickly and cheaply** with `429` and a useful `Retry-After`. Clients under the limit are almost never rejected wrongly.
- Limits are enforced **across all servers**, not per server, within a small tolerance (for example ±5%).
- Overhead is **under 1 ms p99** per request.
- If the limiter's storage fails, the API keeps serving, with a known, deliberate policy.
- Rules can change without redeploying the API.

## Practical response

1. **Identify the key** for each request: API key or OAuth client, user, tenant, IP for unauthenticated routes, and the route class (`login`, `search`, `write`).

2. **Use a token bucket** per key: capacity = burst size, refill rate = sustained limit. It allows short bursts but enforces the average rate.

3. **Store buckets in Redis** and update them with one **atomic Lua script** per request, so concurrent requests on different servers cannot both take the last token.

4. **Layer limits:** a cheap local in-memory limiter on each server for obvious floods, then the global Redis limiter for accurate per-tenant quotas, and a final concurrency limit protecting each backend.

5. **Fail open (with local fallback) for most routes, fail closed for security-sensitive routes** like login and OTP verification.

6. **Return standard headers** (`RateLimit-Limit`, `RateLimit-Remaining`, `RateLimit-Reset`, `Retry-After`) so well-behaved clients slow down by themselves.

### Walk through a failure and recovery

The buggy integration starts at 8,000 req/s. Its enterprise bucket (5,000/min ≈ 83/s, burst 500) empties in under a second, and from then on 99% of its requests get `429` from the gateway after one Redis round-trip. The database never sees them. Its key also becomes a **hot key**: 8,000 Redis ops/s on one shard. The local limiter on each API server notices that key has been denied repeatedly and caches "denied until T+1s" in memory, so Redis load from that key falls to a few hundred ops/s.

Ten minutes later the Redis primary for one shard fails. Calls time out after 5 ms. Through a circuit breaker, the servers switch to **local-only** limiting, using each server's share of the limit (`limit / number of servers`). Limits become approximate for about 15 seconds until the replica is promoted. Login keeps a fail-closed limiter backed by a second, separate store, so the password-spraying attacker gains nothing from the outage.

## How to prove it worked

Load-test one key at 100× its limit across all servers and measure accepted rate (target: within 5% of the limit) and p99 added latency. Run concurrent requests that race for the last token and assert no overshoot beyond the tolerance. Kill a Redis shard during the test and verify the declared fallback policy. Check that `Retry-After` values are honest: clients that wait exactly that long get accepted.

### Check your understanding

A user's bucket has capacity 10 and refills 1 token per second. It is empty at t=0. How many requests can succeed between t=0 and t=30 if the user sends 100 requests at t=30 exactly?

---

## Concepts and implementation details

## Requirements

**Functional**

- Limit by any combination of key dimensions: API key, user, tenant, IP, route, method.
- Multiple rules per request (per-second burst and per-day quota); the request passes only if all pass.
- Plan-based limits (free, standard, enterprise) and per-customer overrides.
- Return `429` with headers; expose usage to customers.
- Shadow mode: evaluate new rules and log, without rejecting.

**Non-functional**

- < 1 ms p99 overhead; 300,000 decisions/s.
- Accuracy within ~5% of configured limits.
- Highly available; defined behavior when storage fails.
- Rule changes take effect within 30 seconds.

## Back-of-envelope estimation

| Quantity | Assumption | Result |
| --- | --- | --- |
| Request rate | 300,000 req/s peak | ~2 rules per request → 600k evaluations/s |
| Redis capacity | ~100k simple Lua ops/s per shard | 6–8 shards plus headroom → 12 shards |
| Active keys | 50k tenants + 2 M users + 1 M IPs | ~3 M buckets |
| Memory | ~100 bytes per bucket hash | ~300 MB, trivial |
| Latency budget | Same-AZ Redis RTT ~0.3 ms | Fits the 1 ms budget; cross-region does not |

The numbers say: memory is not a problem, **operations per second and round-trip latency** are. That drives batching per request (one script call evaluating all rules), sharding by key, and keeping the limiter store in the same zone or region.

## Choosing an algorithm

| Algorithm | How it works | Memory per key | Bursts | Accuracy | Notes |
| --- | --- | --- | --- | --- | --- |
| Fixed window counter | `INCR key:minute`, reset each window | 1 counter | Up to 2× at window boundary | Low | Simplest; fine for daily quotas |
| Sliding window log | Store timestamp of every request; count those in last N s | O(requests) | None beyond limit | Exact | Too much memory at high limits |
| Sliding window counter | Weighted mix of current and previous fixed windows | 2 counters | Smooth | ~99% | Good default for "N per minute" |
| Token bucket | Tokens refill at rate r up to capacity b; each request takes one | 2 numbers | Allows controlled bursts of b | Exact average | Best fit for APIs; used by most gateways |
| Leaky bucket (queue) | Requests queue and drain at a fixed rate | Queue | Smooths output | Exact | For shaping outbound traffic, adds latency |

**Fixed window boundary problem:** with 100/min, a client sends 100 at 10:00:59 and 100 at 10:01:00, so 200 pass within 2 seconds. Sliding window counter fixes it:

```text
estimated = current_count + previous_count × (1 - elapsed_in_current / window)
# 10:01:15 with prev=100, curr=20 → 20 + 100 × (1 - 15/60) = 95 → allow
```

## API and rule configuration

```text
# Internal decision API (if run as a sidecar/service; usually it's a library + Redis)
POST /v1/ratelimit:check
  { "descriptors": [ {"tenant":"t_88","route":"search"}, {"api_key":"k_123"} ], "cost": 1 }
  → { "allowed": false, "limit": 5000, "remaining": 0, "reset_s": 12, "retry_after_s": 1,
      "rule": "enterprise-search-per-min" }

# Response to the client when limited
HTTP/1.1 429 Too Many Requests
Retry-After: 1
RateLimit-Limit: 5000
RateLimit-Remaining: 0
RateLimit-Reset: 12
Content-Type: application/problem+json
{"type":"https://docs.example.net/errors/rate-limited","title":"Too many requests",
 "detail":"Limit 5000/min for search on your plan","retry_after":1}
```

Rules are declarative and pushed to all servers:

```yaml
rules:
  - name: login-per-ip
    match: { route: "POST /login" }
    key: [ip]
    limit: { capacity: 10, refill_per_s: 0.17 }     # ~10/min
    on_store_failure: fail_closed
  - name: login-per-account
    match: { route: "POST /login" }
    key: [body.email_hash]
    limit: { capacity: 5, refill_per_s: 0.0056 }    # ~20/hour
    on_store_failure: fail_closed
  - name: api-per-tenant
    match: { route_class: "*" }
    key: [tenant]
    limit_by_plan: { free: 100/min, standard: 1000/min, enterprise: 5000/min }
    burst_multiplier: 0.1
    on_store_failure: local_fallback
  - name: search-cost
    match: { route: "GET /search" }
    key: [tenant]
    cost: "query.complexity"                         # weighted: expensive calls take more tokens
    mode: shadow                                     # log only while tuning
```

## Data model

Each bucket is a small Redis hash, sharded by key with hash tags so all rules for one tenant can live on the same shard if needed:

```text
key:    rl:{tenant:t_88}:search
fields: tokens = 312.5      (float)
        ts     = 1763546400123   (ms of last refill)
TTL:    capacity / refill_rate × 2   (idle buckets expire; a missing bucket = full)
```

Rules and overrides live in a config database owned by the platform team and are compiled into a snapshot that every limiter instance loads.

## Architecture

```mermaid
flowchart LR
  C["Clients"] --> EDGE["CDN / WAF<br/>coarse IP and bot limits"]
  EDGE --> GW["API gateway<br/>rate-limit filter"]
  GW --> LOCAL["Local limiter<br/>in-memory buckets,<br/>deny cache"]
  GW -- "1 Lua call per request" --> R[("Redis cluster<br/>sharded buckets<br/>same region")]
  GW --> SVC["API services<br/>concurrency limits"]
  SVC --> DB[("Databases")]
  CFG["Rule config service"] -- "versioned rules" --> GW
  GW -. "decisions, 429 counts" .-> MET["Metrics and<br/>usage analytics"]
```

## Deep dive 1: atomic token bucket in Redis

The race to avoid: two servers both read `tokens = 1`, both decide "allow", both write `tokens = 0`. Two requests pass where one should. A read-modify-write must be atomic, which a Lua script gives you because Redis runs it without interleaving.

```lua
-- KEYS[1] = bucket key
-- ARGV: capacity, refill_per_ms, now_ms, cost
local capacity   = tonumber(ARGV[1])
local refill     = tonumber(ARGV[2])
local now        = tonumber(ARGV[3])
local cost       = tonumber(ARGV[4])

local b      = redis.call('HMGET', KEYS[1], 'tokens', 'ts')
local tokens = tonumber(b[1]) or capacity
local ts     = tonumber(b[2]) or now

-- refill based on elapsed time (clamp negative if clocks differ)
local elapsed = math.max(0, now - ts)
tokens = math.min(capacity, tokens + elapsed * refill)

local allowed = 0
local retry_after_ms = 0
if tokens >= cost then
  tokens = tokens - cost
  allowed = 1
else
  retry_after_ms = math.ceil((cost - tokens) / refill)
end

redis.call('HSET', KEYS[1], 'tokens', tokens, 'ts', now)
redis.call('PEXPIRE', KEYS[1], math.ceil(capacity / refill) * 2)
return { allowed, math.floor(tokens), retry_after_ms }
```

Details that matter:

- **Clock source:** use Redis server time (`redis.call('TIME')`) instead of `now_ms` from each API server, so skewed server clocks do not mint tokens. (On Redis 5+ with script effects replication this is allowed.)
- **Multiple rules:** pass all bucket keys for the request into one script so the request costs one round-trip; only deduct if *all* rules allow, otherwise a rejected request would still consume tokens from the other buckets.
- **Cluster mode:** keys in one script must be in the same hash slot. Use hash tags (`rl:{t_88}:search`, `rl:{t_88}:day`), or split rules across calls when keys belong to different entities.

## Deep dive 2: where to put the limiter

| Layer | Limits | Why |
| --- | --- | --- |
| CDN / WAF | Per IP, bot signatures, very coarse | Drops floods before they cost you anything |
| API gateway | Per API key, tenant, user, route | Knows identity and plan; central and consistent |
| Service | Concurrency (in-flight) limits, adaptive (e.g. based on latency) | Protects real capacity, not just quotas |
| Client SDK | Respect `Retry-After`, backoff with jitter | Reduces wasted work |

**Rate limits** protect fairness ("you get 5,000/min"). **Concurrency limits and load shedding** protect the system ("this DB can handle 400 queries in flight"). You need both: a bucket full of tokens does not help if the database is already overloaded by legitimate traffic.

## Deep dive 3: local + global hybrid, hot keys and multi-region

A Redis call per request is accurate but adds latency and load. Common hybrids:

1. **Deny cache:** when Redis says "denied, retry after 800 ms", cache that locally for 800 ms. Abusive keys stop hitting Redis.
2. **Token leasing:** each server takes a batch of tokens (say 10% of the remaining budget) from Redis and spends them locally. Far fewer Redis calls; slight overshoot or unfairness at the end of a window.
3. **Local-first with async sync:** count locally and push deltas to Redis every 100 ms; read global totals back. Accuracy depends on sync interval; good for very high-volume, low-stakes limits.

**Hot keys:** a single massive tenant can concentrate load on one Redis shard. Shard the counter (`rl:{t_88}:search:0..7`, each with limit/8, pick one randomly or by server), or use token leasing for that tenant.

**Multi-region:** a truly global exact limit needs cross-region coordination on every request (50–150 ms), which is too slow. Options:

| Approach | Behavior |
| --- | --- |
| Per-region limit = global / regions | Simple; a tenant using one region gets only part of its limit |
| Per-region limit with periodic rebalancing | Regions share usage every few seconds and shift budget toward where traffic is |
| Home-region routing | Route each tenant's traffic to one home region, so its limit lives in one place |

Usually per-region enforcement with async rebalancing, plus exact daily quotas reconciled later from usage logs, is good enough.

## Deep dive 4: failure policy and client behavior

```text
check(request):
  rules = matching_rules(request)
  if local_deny_cache.hit(keys): return deny
  try (timeout 5 ms, circuit breaker on redis shard):
      return redis_eval(token_bucket, keys, args)
  catch timeout/error:
      for rule in rules:
          if rule.on_store_failure == fail_closed: return deny("temporarily unavailable", 503)
      return local_bucket(keys, limit / healthy_server_count)   # approximate, fail-open-ish
```

- **Fail open** keeps the product available but removes protection, so pair it with service-level concurrency limits that still protect the database.
- **Fail closed** is right where abuse costs more than unavailability (login, OTP, password reset, SMS sending).
- **Client guidance:** document `429` and `Retry-After`, and make SDKs retry with exponential backoff and jitter. Without jitter, all rejected clients retry in the same second and the limit becomes a synchronized wave.

## Failure modes

| Failure | Impact | Mitigation |
| --- | --- | --- |
| Redis shard down | No global state | Circuit breaker → local fallback; fail-closed rules use a separate store |
| Redis slow | Added latency on every request | 5 ms timeout; skip limiter for low-risk routes |
| Hot key | One shard saturated | Deny cache, counter sharding, token leasing |
| Clock skew between servers | Tokens minted or lost | Use Redis `TIME` inside the script |
| Rule misconfiguration | Legit traffic blocked | Shadow mode first, gradual rollout, per-rule 429 alerts |
| Retry storm after limit | Repeated spikes | `Retry-After`, jittered backoff in SDKs |
| Attacker rotates IPs | Per-IP limits bypassed | Also limit per account/target, use WAF reputation and device signals |
| Window boundary burst | 2× traffic | Sliding window counter or token bucket |

## Trade-offs

| Decision | Option A | Option B | Guidance |
| --- | --- | --- | --- |
| Accuracy vs latency | Redis on every request | Local / leased tokens | Exact for paid quotas and security; hybrid for high-volume read limits |
| Algorithm | Token bucket | Sliding window counter | Token bucket for APIs with bursts; sliding window for "N per period" quotas |
| On failure | Fail open | Fail closed | Per-rule choice, set by the cost of abuse vs unavailability |
| Placement | Gateway library + Redis | Separate rate-limit service (e.g. Envoy RLS) | Library is faster; a service centralizes logic for many gateways |
| Cost model | Count requests | Weight by cost | Weight expensive endpoints (search, export, GraphQL complexity) |

## Common interview follow-ups

- **Why not just `INCR` with `EXPIRE`?** That is a fixed window: simple, but it allows 2× bursts at boundaries and the `INCR`/`EXPIRE` pair must be atomic (use `SET NX EX` then `INCR`, or a script) or keys can live forever.
- **How do you rate limit GraphQL?** Compute a query cost (fields × list sizes) before execution and take that many tokens.
- **How does a customer see their usage?** Emit every decision with its key to a metrics stream, and aggregate into a per-tenant usage view. Don't query Redis for dashboards.
- **How do you limit something that isn't requests, like concurrent exports?** Use a semaphore: a Redis sorted set of active job IDs with expiry scores, add only if `ZCARD < limit`, remove on completion, and clean up stale entries.
- **Can the limiter queue instead of reject?** Yes, for internal work (leaky bucket shaping outbound calls to a provider). For user-facing APIs, rejecting fast is usually better than holding connections open.
