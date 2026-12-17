---
title: "Load Testing: How Do You Test 1,000 Concurrent Users?"
summary: "A step-by-step method for proving a backend handles 1,000 concurrent users: define the goal, model real traffic, script it with k6, watch the server, find the bottleneck and test concurrency bugs such as double booking."
level: Intermediate
tags: [backend, load-testing, performance, k6, concurrency, interviews]
---

## The big idea

"Can it handle 1,000 concurrent users?" is not answered by opening 1,000 browser tabs or by a gut feeling. You answer it with an experiment:

1. Decide what "handle" means, in numbers.
2. Simulate 1,000 users doing realistic things with a load-testing tool.
3. Watch both the client results (latency, errors) and the server (CPU, memory, database, queues).
4. Find the first thing that breaks, fix it and run the test again.

> 🧪 A load test is a science experiment for your system. You state a hypothesis ("p95 stays under 300 ms with 1,000 users"), run a controlled experiment, and accept whatever the numbers say.

![Load test ramp profile with stages: warm up, ramp to 1,000 users, hold, spike and ramp down, while watching latency, errors and server metrics](/img/backend/load-test-profile.svg)

## Step 0: what does "1,000 concurrent users" actually mean?

This is the first thing to clarify, and the most common mistake. **1,000 concurrent users is not 1,000 requests per second.**

A real user clicks, reads the page for a few seconds, then clicks again. That pause is called **think time**. While a user is thinking, they are "online" but sending nothing to your server.

**Little's Law** connects the numbers:

```text
concurrent users = requests per second × time per cycle (response time + think time)
```

Example:

- 1,000 users are online.
- Each user does one request, then waits about 10 seconds before the next one.
- Throughput ≈ 1,000 ÷ 10 = **about 100 requests per second**.

But if the question means **1,000 requests in flight at the same moment** (no think time, for example 1,000 mobile apps polling at once, or a flash sale where everyone clicks "Buy" at 12:00:00), the load is far higher. With a 200 ms response time that is about 1,000 ÷ 0.2 = **5,000 requests per second**.

Same phrase, a 50x difference in load. So always ask:

| Question to ask | Why it matters |
|---|---|
| Are they online users or simultaneous requests? | Decides 100 RPS vs 5,000 RPS |
| What do users actually do? (browse, search, checkout) | Reads are cheap, writes and searches are expensive |
| How fast do they arrive? Gradually or all at once? | Ramp vs spike test |
| What is "acceptable"? | Without a target there is no pass or fail |

## Step 1: define success before you test

Write the pass criteria down first. A typical set:

| Metric | Target example |
|---|---|
| p95 latency | under 300 ms for API reads, under 800 ms for checkout |
| p99 latency | under 1 s |
| Error rate | under 1% (and zero data corruption) |
| Throughput | sustains the expected RPS for the whole test |
| Server health | CPU under ~70%, no memory growth, DB pool not exhausted |

Use **percentiles, not averages**. An average of 120 ms can hide that 1 in 20 users waits 4 seconds. p95 means "95% of requests were faster than this".

## Step 2: model realistic user journeys

Hitting only `GET /health` 1,000 times proves nothing. Real users follow journeys with a traffic mix, for example:

| Journey | Share of users | Endpoints |
|---|---|---|
| Browse | 60% | `GET /products`, `GET /products/:id` |
| Search | 25% | `GET /search?q=...` |
| Checkout | 10% | `POST /cart`, `POST /orders` |
| Login | 5% | `POST /auth/login` |

Get the mix from production analytics or access logs if you have them. Also prepare:

- **Test data**: many different users, products and search terms. If all 1,000 virtual users request product 42, everything is served from cache and the test lies to you.
- **Authentication**: create test accounts and tokens before the test, or log in once per virtual user in the setup step, not on every request.
- **Think time**: add `sleep(1–5 s)` between steps, randomised, so the traffic looks human.

## Step 3: choose a tool

| Tool | Language for scripts | Good for |
|---|---|---|
| **k6** | JavaScript | Developer-friendly, CI-friendly, thresholds built in. A great default. |
| **Gatling** | Scala/Java/Kotlin | Very high load from one machine, rich HTML reports |
| **Locust** | Python | Python teams, complex user logic |
| **JMeter** | GUI + XML | Older enterprise standard, many protocols |
| **Artillery** | YAML + JS | Quick tests of HTTP, WebSocket and Socket.IO |
| `autocannon`, `wrk`, `hey` | CLI | Quick benchmark of a single endpoint, not full journeys |

The rest of this lesson uses **k6**. One normal laptop or VM can usually drive 1,000 k6 virtual users for HTTP APIs; for much bigger tests you run k6 on several machines or a cloud service.

## Step 4: write the test (k6)

Install k6 (`brew install k6`, `choco install k6`, or the Docker image `grafana/k6`), then create `load-test.js`:

```js
import http from "k6/http";
import { check, sleep, group } from "k6";

const BASE = __ENV.BASE_URL || "https://staging.example.com";

export const options = {
  // Ramp up gradually: a sudden jump hides WHERE things start to fail.
  stages: [
    { duration: "2m", target: 100 },   // warm up: caches, JIT, connection pools
    { duration: "5m", target: 1000 },  // ramp to 1,000 virtual users
    { duration: "10m", target: 1000 }, // hold: does it stay stable?
    { duration: "2m", target: 0 },     // ramp down: does it recover?
  ],
  // Pass/fail rules. k6 exits with a non-zero code if any fails, so CI can block a release.
  thresholds: {
    http_req_failed: ["rate<0.01"],                 // under 1% errors
    http_req_duration: ["p(95)<300", "p(99)<1000"], // latency in ms
    "http_req_duration{journey:checkout}": ["p(95)<800"],
  },
};

// Runs once per virtual user (VU) iteration. Each VU is one simulated user.
export default function () {
  const productId = Math.floor(Math.random() * 5000) + 1; // spread across many products
  const roll = Math.random();

  if (roll < 0.6) {
    group("browse", () => {
      const res = http.get(`${BASE}/api/products/${productId}`, { tags: { journey: "browse" } });
      check(res, { "product 200": (r) => r.status === 200 });
    });
  } else if (roll < 0.85) {
    group("search", () => {
      const res = http.get(`${BASE}/api/search?q=shoes`, { tags: { journey: "search" } });
      check(res, { "search 200": (r) => r.status === 200 });
    });
  } else {
    group("checkout", () => {
      const res = http.post(
        `${BASE}/api/orders`,
        JSON.stringify({ productId, quantity: 1 }),
        { headers: { "Content-Type": "application/json" }, tags: { journey: "checkout" } }
      );
      check(res, { "order created": (r) => r.status === 201 });
    });
  }

  sleep(Math.random() * 4 + 1); // think time: 1 to 5 seconds
}
```

Run it:

```bash
k6 run -e BASE_URL=https://staging.example.com load-test.js
```

### Two ways to generate load: users vs arrival rate

The script above is a **closed model**: 1,000 virtual users, each waits for its response before sending the next request. If the server slows down, the users automatically send less, which can hide the problem.

When you need a fixed **number of requests per second** no matter how slow the server gets (an **open model**, closer to real internet traffic), use an arrival-rate scenario:

```js
export const options = {
  scenarios: {
    flash_sale: {
      executor: "constant-arrival-rate",
      rate: 1000,            // start 1,000 iterations...
      timeUnit: "1s",        // ...every second
      duration: "5m",
      preAllocatedVUs: 1000, // VUs ready to run them
      maxVUs: 3000,          // k6 adds more if responses get slow
    },
  },
};
```

Rule of thumb: use **VUs** for "1,000 people using the app" and **arrival rate** for "we must sustain X requests per second".

## Step 5: run different kinds of tests

One test is not enough. Each type answers a different question:

| Test type | Shape | Question it answers |
|---|---|---|
| **Smoke** | 1–5 users, 1 minute | Does the script even work? Run this first. |
| **Load** | Ramp to 1,000, hold 10–30 min | Does it meet targets at expected load? |
| **Stress** | Keep ramping past 1,000 (2,000, 3,000…) | Where is the breaking point and how does it fail? |
| **Spike** | 0 → 1,000 in a few seconds | Can it survive a sudden rush (flash sale, push notification)? |
| **Soak** | 1,000 users for 2–8 hours | Memory leaks, connection leaks, disk filling with logs |

A stress test that finds the break at 2,400 users is good news: you now know you have about 2.4x headroom over the 1,000-user target.

## Step 6: watch the server, not just k6

k6 tells you **that** it got slow. Server metrics tell you **why**. Open dashboards (Grafana, CloudWatch, Datadog) for the same time window and watch:

| Layer | Metrics to watch | Typical bottleneck sign |
|---|---|---|
| App servers | CPU, memory, event loop lag (Node), GC pauses, thread pool | CPU at 100%, memory climbing steadily |
| Connection pools | DB pool in-use and wait time, HTTP client pool | Requests waiting for a free connection |
| Database | QPS, slow queries, locks, CPU, connections | One slow query, lock waits, `too many connections` |
| Cache | Hit rate, evictions, latency | Hit rate drops, DB load jumps |
| Load balancer / proxy | 5xx, 502/504, active connections | Timeouts, upstream errors |
| OS | Open file descriptors, TCP connections, `TIME_WAIT` | `EMFILE: too many open files` |
| Queues | Queue depth, consumer lag | Backlog keeps growing |

Distributed tracing (OpenTelemetry, Jaeger) shows exactly which call inside a slow request takes the time.

## Step 7: read the results

k6 prints a summary like this:

```text
     ✓ product 200
     ✗ order created
      ↳  97% — ✓ 11640 / ✗ 360

     http_req_duration..............: avg=142ms  p(90)=210ms  p(95)=480ms  p(99)=2.1s
       { journey:checkout }.........: avg=690ms  p(90)=1.4s   p(95)=2.3s
     http_req_failed................: 1.8%
     http_reqs......................: 128441  178/s
     vus_max........................: 1000

   ✗ http_req_duration p(95)<300
   ✗ http_req_failed rate<0.01
```

How to read it:

- The average (142 ms) looks fine, but **p95 is 480 ms and p99 is 2.1 s**. The tail is bad.
- Checkout is much slower than browsing, so the problem is on the **write path**.
- 1.8% errors, all on order creation.

Now line it up with server metrics at the moment latency rose. Say the DB pool was at 10/10 with requests queuing for a connection, and `INSERT INTO orders` was waiting on a row lock on `inventory`. That is your bottleneck.

## Step 8: fix one thing, run again

Performance work is a loop:

```text
measure → find the biggest bottleneck → fix ONE thing → re-run the same test → compare
```

Change one variable at a time; otherwise you will not know which change helped. Common fixes, roughly from cheapest:

1. **Add a missing index** or fix an N+1 query.
2. **Tune pool sizes** (DB connection pool, HTTP keep-alive). Bigger is not always better; the DB has its own limit.
3. **Cache** hot reads (Redis, CDN for static content).
4. **Move slow work to a queue** (emails, PDFs, notifications) and return quickly.
5. **Scale horizontally**: more app instances behind the load balancer (they must be stateless).
6. **Read replicas** for read-heavy traffic.
7. **Rate limiting and back-pressure** so overload produces fast `429`s instead of everything timing out.

Keep the results of every run (a spreadsheet or the k6 JSON output) so you can show "p95 went from 480 ms to 190 ms after adding the index".

## Testing concurrency correctness (not just speed)

Sometimes "test 1,000 concurrent users" means: **does the logic stay correct when 1,000 users hit the same thing at the same time?** Classic examples:

- 1,000 users try to buy the **last 10 tickets**. Do you sell exactly 10, or 14?
- A user double-clicks "Pay". Are they charged twice?
- 1,000 users like the same post. Is the counter exactly 1,000?

These are **race conditions**. A speed test will not catch them; you need a test that fires requests at **the same instant** at **the same resource**, then checks the final state.

### With k6: everyone hits the same resource at once

```js
import http from "k6/http";

export const options = {
  scenarios: {
    last_tickets: {
      executor: "per-vu-iterations",
      vus: 1000,        // 1,000 users
      iterations: 1,    // each tries once
      maxDuration: "30s",
    },
  },
};

export default function () {
  http.post(
    `${__ENV.BASE_URL}/api/events/42/book`,
    JSON.stringify({ userId: `user-${__VU}` }),
    { headers: { "Content-Type": "application/json" } }
  );
}
```

Before the run, set event 42 to 10 seats. After the run, assert in the database:

```sql
SELECT COUNT(*) FROM bookings WHERE event_id = 42; -- must be exactly 10
SELECT seats_left FROM events WHERE id = 42;       -- must be exactly 0, never negative
```

### In an automated test (Node.js + Jest)

```js
test("1,000 concurrent bookings never oversell", async () => {
  await db.query("UPDATE events SET seats_left = 10 WHERE id = 42");

  // Fire all 1,000 requests at once, don't await one by one.
  const results = await Promise.allSettled(
    Array.from({ length: 1000 }, (_, i) =>
      request(app).post("/api/events/42/book").send({ userId: `u${i}` })
    )
  );

  const ok = results.filter((r) => r.status === "fulfilled" && r.value.status === 201);
  expect(ok).toHaveLength(10);

  const { rows } = await db.query("SELECT seats_left FROM events WHERE id = 42");
  expect(rows[0].seats_left).toBe(0);
});
```

### In Go

```go
func TestConcurrentBooking(t *testing.T) {
    resetSeats(t, 42, 10)

    var wg sync.WaitGroup
    var success atomic.Int64
    start := make(chan struct{}) // a starting gun so all goroutines fire together

    for i := 0; i < 1000; i++ {
        wg.Add(1)
        go func(id int) {
            defer wg.Done()
            <-start
            if err := svc.Book(ctx, 42, fmt.Sprintf("u%d", id)); err == nil {
                success.Add(1)
            }
        }(i)
    }
    close(start)
    wg.Wait()

    if success.Load() != 10 {
        t.Fatalf("expected 10 bookings, got %d", success.Load())
    }
}
```

Run Go tests with `go test -race` so the race detector also catches unsafe memory access inside the process.

If the test fails, the usual fixes are an **atomic conditional update** (`UPDATE events SET seats_left = seats_left - 1 WHERE id = 42 AND seats_left > 0`), a **row lock** (`SELECT ... FOR UPDATE`), **optimistic locking** with a version column, a **unique constraint**, or an **idempotency key** for payments.

## Common mistakes

| Mistake | Why it gives wrong results | Do this instead |
|---|---|---|
| Testing from your laptop over Wi-Fi | Your network or CPU becomes the bottleneck, not the server | Run the generator on a VM close to the target; check its CPU stays under ~80% |
| Every VU requests the same data | 100% cache hits, unrealistically fast | Randomise IDs, users and search terms |
| Looking only at the average | Hides slow tail requests | Use p95 and p99 |
| No think time with VUs | Each VU becomes a tight loop, far more load than real users | Add realistic `sleep()` or use arrival rate |
| Testing on a tiny staging box | Results do not translate to production | Use production-like size, config and data volume, or scale results carefully |
| Rate limiter or WAF blocks the test | All you measure is `429`s | Allowlist the generator IPs or use test API keys |
| No warm-up | Cold caches and JIT make the start look terrible | Ramp gradually and ignore the first minutes |
| Running against production without warning | Real users suffer, on-call gets paged | Use staging, or schedule it, tell the team and have a kill switch |
| Calling third-party APIs for real | You load-test Stripe or SendGrid and get billed or blocked | Use sandbox keys or mocks for external services |
| Generator hits OS limits | `too many open files`, port exhaustion | Raise `ulimit -n`, reuse connections (keep-alive) |

## Making it part of the pipeline

- Keep a short **smoke + small load test** (for example 100 VUs for 2 minutes) in CI on every merge to `main`. The k6 thresholds fail the build if latency regresses.
- Run the **full 1,000-user load, stress and soak tests** before big releases, before expected traffic events and after major infrastructure changes.
- Store the results over time so you can spot slow regressions ("p95 has grown 10% per month").

```yaml
# .github/workflows/load-test.yml (smoke-level test on every push to main)
name: load-test
on:
  push:
    branches: [main]
jobs:
  k6:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: grafana/setup-k6-action@v1
      - run: k6 run -e BASE_URL=${{ secrets.STAGING_URL }} tests/smoke.js
```

## Interview answer

**Q: How do you test 1,000 concurrent users?**

> "First I clarify what 1,000 concurrent users means: 1,000 people online with think time is roughly 100 requests per second, while 1,000 simultaneous requests could be thousands per second. Then I set pass criteria, such as p95 under 300 ms, error rate under 1%, and CPU under 70%.
>
> I model realistic journeys from production traffic, like 60% browse, 25% search and 10% checkout, with varied test data and think time. I script it in a tool like k6 or Gatling and run it from a separate machine against a production-like staging environment. I start with a smoke test, then ramp to 1,000 users and hold for 10 to 30 minutes, then do stress, spike and soak tests to find the breaking point and any leaks.
>
> While it runs I watch p95 and p99 latency, error rate and throughput from the tool, plus server metrics: CPU, memory, DB connection pool, slow queries, cache hit rate, and traces. I find the first bottleneck, fix one thing, re-run the same test and compare.
>
> Separately, for correctness, I fire 1,000 simultaneous requests at the same resource, for example booking the last 10 seats, and assert the final database state, so race conditions like overselling or double charging show up. Finally I put a small version of the load test in CI with thresholds so regressions fail the build."

### Follow-up questions to expect

- **Why p95 and not average?** Averages hide the slow tail; the users in the tail are real users having a bad experience.
- **What is coordinated omission?** In a closed model, when the server stalls, the tool stops sending requests, so the stall is under-reported. Arrival-rate (open model) tests avoid this.
- **The test passes in staging but production falls over. Why?** Different data volume, cache state, instance sizes, third-party limits, or a traffic mix that differs from what you modelled.
- **How many load generator machines do you need?** As many as it takes to keep each generator's CPU and network below ~80%. If the generator is saturated, you are measuring the generator.

## Checklist

- [ ] Clarified users vs requests per second, and the traffic mix
- [ ] Written pass criteria: p95, p99, error rate, resource limits
- [ ] Realistic journeys with varied test data and think time
- [ ] Production-like environment; external services mocked or sandboxed
- [ ] Smoke test passes before the big run
- [ ] Load, stress, spike and soak tests run
- [ ] Server dashboards and traces open during the test
- [ ] Bottleneck found, one fix applied, test re-run and compared
- [ ] Concurrency correctness test on shared resources (no oversell, no double charge)
- [ ] Small load test with thresholds in CI

## Key takeaways

- "1,000 concurrent users" must be translated into requests per second using think time and Little's Law.
- Define pass/fail numbers first, and use percentiles, not averages.
- Simulate realistic journeys and data, ramp gradually and run several test types.
- The load tool shows symptoms; server metrics and traces show the cause.
- Speed and correctness are different tests: also fire simultaneous requests at the same resource and check the final state.
