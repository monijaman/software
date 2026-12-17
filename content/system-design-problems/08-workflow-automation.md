---
title: "Design a Workflow Automation System"
summary: "Run millions of tenant-defined 'when this happens, if that is true, do this' rules: match events to rules fast, execute actions durably and idempotently, stop infinite loops, share capacity fairly and audit every run."
level: Advanced
tags: [system-design, workflow-automation, rules-engine, durable-execution, multi-tenancy, idempotency, sandboxing]
---

## The problem in context

A Jira-like product offers automation (similar in spirit to Zapier). Customers write rules such as:

- **When** an issue is created in project `SUP` **if** priority is `Highest` **then** assign to the on-call user, add label `p1` and post to a chat channel.
- **When** all sub-tasks are done **then** transition the parent to `Done`.
- **Every weekday at 09:00** **for** issues with no update in 7 days **then** comment "Is this still relevant?".
- **When** a webhook arrives from the CI system **then** create an issue and call a custom script.

There are 2 million rules across 200,000 tenants. Some tenants import 50,000 issues at once, firing 50,000 events. One badly written rule ("when issue is updated, update the issue") can trigger itself forever.

## What must be true

- Every matching event runs every enabled matching rule **at least once**, and actions are idempotent so effects happen **effectively once**.
- A rule that triggers itself, or two rules that trigger each other, cannot loop indefinitely.
- One tenant's burst does not delay other tenants' automations by more than a bounded amount.
- A failing external action (chat API down) is retried and finally reported, not silently dropped.
- Every run is auditable: which event, which rule version, which conditions passed, which actions ran, with what result.
- Typical rules complete within 10 seconds of the triggering event.

## Practical response

1. **Ingest events from a durable log.** Product services publish domain events (`issue_created`, `issue_transitioned`) via the outbox pattern to a partitioned log. External webhooks and schedules produce the same event shape.

2. **Match rules with an index, not a scan.** Rules are indexed by `(tenant_id, trigger_type, scope)`. A matcher reads each event, looks up candidate rules in a cache, and evaluates cheap trigger filters.

3. **Create a run record per (event, rule).** The run ID is deterministic: `hash(event_id, rule_id, rule_version)`. Inserting it with a unique constraint deduplicates redelivered events.

4. **Execute runs on a durable executor.** Each action is a step; step results are persisted so a crash resumes from the last completed step instead of re-running everything.

5. **Make actions idempotent.** Each action call carries an idempotency key `run_id:step_no`. Internal APIs dedupe on it; external calls use the provider's idempotency mechanism or a sent-log.

6. **Detect loops.** Events produced by an automation carry a causal chain (`automation_depth`, `origin_run_id`, rules visited). Stop above a depth limit and flag the rule.

7. **Share capacity fairly.** Per-tenant queues with weighted fair scheduling and per-tenant quotas (runs per hour, concurrent runs).

8. **Retry with backoff, then dead-letter.** Failed steps retry with exponential backoff and jitter; exhausted runs move to `failed` with full context, visible in the audit log and re-runnable.

### Walk through a failure and recovery

A tenant enables a rule: "When an issue is updated, set the field `Last touched` to now." The rule's own update emits `issue_updated`, which matches the same rule again.

Run 1 handles a user edit (event depth 0). Its action updates the issue with an event marked `{ automation_depth: 1, origin_run: R1, chain: [rule 88] }`. The matcher sees rule 88 already in the chain for this origin and, because the rule is not marked "allow re-trigger by automation", skips it. Had the tenant enabled re-triggering, the depth would increase each cycle and the engine would stop at depth 10, mark the run `loop_detected`, disable the rule after repeated loops, and notify the rule owner.

Separately, at 11:00 the chat provider returns `503` for 20 minutes. Post-message steps retry at 30 s, 1 min, 2 min, 4 min... with jitter. A per-connector circuit breaker opens, so new runs park those steps instead of hammering the provider. When the provider recovers, parked steps resume, each with idempotency key `run_id:step_no`, so messages already accepted before the outage started are not posted twice.

## How to prove it worked

- Chaos test: kill executor workers randomly during a 100,000-event burst; every run reaches a terminal state, no action applied twice (verify via idempotency logs).
- Loop test suite: self-trigger, A↔B cycles, three-rule cycles; all terminate within the depth limit.
- Fairness test: tenant A fires 1 M events while tenant B fires 100; B's p95 trigger-to-completion latency stays under target.
- Replay test: replay one hour of the event log; no duplicate side effects because run IDs already exist.
- Track: matcher lag, queue age per tenant, run success rate, retries per connector, DLQ size, loop detections.

### Check your understanding

Why is the run ID derived from `(event_id, rule_id, rule_version)` instead of a random UUID? What breaks if it is random?

---

## Concepts and implementation details

## Requirements

**Functional**

- Rule builder: trigger, optional conditions (with AND/OR), one or more actions, branches ("for each sub-task"), smart values (`{{issue.assignee.email}}`).
- Triggers: product events, scheduled (cron), incoming webhook, manual button.
- Actions: edit issue, transition, comment, create issue, send email/chat, outgoing HTTP request, run custom script.
- Rule scopes: single project, multiple projects, global.
- Versioned rules: edits create a new version; runs record which version executed.
- Audit log per rule with run details; re-run failed runs.
- Usage limits per plan.

**Non-functional**

- At-least-once triggering, effectively-once effects.
- Trigger-to-action p95 under 10 s for normal load.
- Tenant isolation for performance, security (no cross-tenant data access), and resource use of custom scripts.
- Horizontal scalability; no single global queue bottleneck.

## Back-of-envelope estimation

| Quantity | Assumption | Result |
| --- | --- | --- |
| Product events | 300 M/day | ~3,500/s avg, ~20,000/s peak |
| Rules | 2 M, avg 10 per tenant, some tenants 2,000 | — |
| Match rate | 3% of events match ≥1 rule; avg 1.5 rules | ~10 M runs/day, ~120/s avg, ~1,500/s peak |
| Actions per run | 3 | ~30 M actions/day; peaks ~5,000/s |
| Scheduled rules | 300,000 daily/hourly schedules | Bursts at :00 of each hour (spread with jitter) |
| Run log size | 2 KB/run + 1 KB/step | ~40 GB/day; 30-day retention ~1.2 TB |
| Matcher cache | 2 M rules × 3 KB | ~6 GB; fits in memory across matcher nodes |

The matcher must handle 20,000 events/s, most of which match nothing; it must reject non-matching events in microseconds. Execution volume is far lower but has long tails (external HTTP calls).

## API

```text
POST   /rules                         { name, scope, trigger, conditions, actions } -> { ruleId, version: 1 }
PUT    /rules/{id}                    new version; old runs keep old version
POST   /rules/{id}/enable | /disable
GET    /rules/{id}/runs?status=failed&cursor=...
GET    /runs/{runId}                  event, rule version, condition results, step results
POST   /runs/{runId}/retry
POST   /hooks/{tenant}/{secretToken}  incoming webhook trigger (HMAC verified)
POST   /rules/{id}/trigger            manual trigger { issueKey }
GET    /usage                         runs used this period, limits
```

## Data model

```sql
CREATE TABLE rules (
  tenant_id     BIGINT NOT NULL,
  rule_id       BIGINT NOT NULL,
  current_version INT  NOT NULL,
  enabled       BOOLEAN NOT NULL,
  owner_id      BIGINT NOT NULL,
  actor_mode    TEXT   NOT NULL,             -- run as 'automation_user' or 'rule_owner'
  allow_automation_trigger BOOLEAN NOT NULL DEFAULT false,
  PRIMARY KEY (tenant_id, rule_id)
);

CREATE TABLE rule_versions (
  tenant_id   BIGINT NOT NULL,
  rule_id     BIGINT NOT NULL,
  version     INT    NOT NULL,
  trigger_type TEXT  NOT NULL,              -- issue_created, issue_transitioned, schedule, webhook...
  scope       JSONB  NOT NULL,              -- { projects: [7, 9] } or { global: true }
  definition  JSONB  NOT NULL,              -- conditions + actions tree (compiled form cached)
  created_by  BIGINT NOT NULL,
  created_at  TIMESTAMPTZ NOT NULL,
  PRIMARY KEY (tenant_id, rule_id, version)
);

-- Matching index: what the matcher loads
CREATE INDEX rule_trigger_idx ON rule_versions (tenant_id, trigger_type);

CREATE TABLE runs (
  tenant_id   BIGINT NOT NULL,
  run_id      BYTEA  NOT NULL,              -- hash(event_id, rule_id, version)
  rule_id     BIGINT NOT NULL,
  rule_version INT   NOT NULL,
  event_id    TEXT   NOT NULL,
  origin_run_id BYTEA,                      -- causal chain root
  depth       SMALLINT NOT NULL,
  status      TEXT   NOT NULL,              -- queued, running, waiting_retry, succeeded, failed, skipped, loop_detected
  next_step   SMALLINT NOT NULL DEFAULT 0,
  attempts    SMALLINT NOT NULL DEFAULT 0,
  next_attempt_at TIMESTAMPTZ,
  created_at  TIMESTAMPTZ NOT NULL,
  finished_at TIMESTAMPTZ,
  PRIMARY KEY (tenant_id, run_id)
);

CREATE TABLE run_steps (
  tenant_id  BIGINT NOT NULL,
  run_id     BYTEA  NOT NULL,
  step_no    SMALLINT NOT NULL,
  action     TEXT   NOT NULL,
  status     TEXT   NOT NULL,               -- succeeded, failed, skipped
  input      JSONB,
  output     JSONB,                         -- persisted so later steps can use it on resume
  error      TEXT,
  duration_ms INT,
  PRIMARY KEY (tenant_id, run_id, step_no)
);

CREATE TABLE schedules (
  tenant_id  BIGINT NOT NULL,
  rule_id    BIGINT NOT NULL,
  cron       TEXT   NOT NULL,
  timezone   TEXT   NOT NULL,
  next_fire_at TIMESTAMPTZ NOT NULL,
  PRIMARY KEY (tenant_id, rule_id)
);
CREATE INDEX schedules_due ON schedules (next_fire_at);
```

## Architecture

```mermaid
flowchart LR
  PS[Product services<br/>issues, projects] -- outbox --> LOG[[Event log<br/>partitioned by tenant]]
  WH[Incoming webhooks<br/>HMAC verified] --> LOG
  SCH[Scheduler<br/>due schedules] --> LOG
  LOG --> M[Matcher<br/>rule index cache]
  RS[(Rule store<br/>rules, versions)] -- change events --> M
  M -- insert run, dedupe --> RUNS[(Run store<br/>runs, steps)]
  M --> Q[[Per-tenant run queues<br/>weighted fair scheduling]]
  Q --> EX[Executor workers<br/>durable steps]
  EX --> RUNS
  EX --> API[Internal product APIs<br/>idempotency key]
  EX --> CONN[Connectors<br/>email, chat, HTTP<br/>circuit breakers]
  EX --> SB[Script sandbox<br/>isolated, time + memory limits]
  API -- new events with causal chain --> LOG
  EX --> AUD[(Audit / run log UI)]
```

## Deep dive 1: matching rules at scale

Scanning 2 M rules per event is impossible at 20,000 events/s. Build an in-memory index in each matcher node:

```text
index[tenant_id][trigger_type] -> list of compiled rules
  each compiled rule has a cheap "pre-filter" from its scope + simple conditions:
     project_id ∈ {7, 9}, issue_type = Bug, to_status = "Done"
```

Matching:

```text
on event e:
  candidates = index[e.tenant][e.type]            # usually 0–5 rules
  for r in candidates:
     if not r.scope.matches(e): continue
     if not r.prefilter(e): continue              # field comparisons on event payload
     if loop_guard.blocks(e, r): record skipped; continue
     run_id = hash(e.id, r.id, r.version)
     INSERT INTO runs (...) ON CONFLICT DO NOTHING
     if inserted: enqueue(run_id, tenant=e.tenant)
  commit log offset after all inserts
```

- The log is **partitioned by tenant** (or tenant + issue for very large tenants) so events for one issue are processed in order.
- The index is updated by subscribing to rule change events; a full reload on startup. Version numbers prevent applying an older rule definition after a newer one.
- Conditions that need fresh data (e.g. "all sub-tasks are done") are **not** evaluated in the matcher; they run in the executor, which can query the product API.
- Committing the log offset only after run rows are durable gives at-least-once; the unique `run_id` makes reprocessing harmless.

## Deep dive 2: durable execution and idempotent actions

The executor is a small state machine per run:

```text
execute(run):
  rule = load version run.rule_version            # never the latest version
  ctx  = event payload + outputs of completed steps (from run_steps)
  for step in rule.steps starting at run.next_step:
      if step is condition and not eval(step, ctx): mark skipped; finish run
      key = run.run_id + ":" + step.no
      try:
          out = perform(step.action, render(step.params, ctx), idempotency_key=key, timeout=step.timeout)
          persist run_steps(step.no, succeeded, out); run.next_step = step.no + 1
      except Retryable as err:
          run.attempts += 1
          if run.attempts > MAX: mark failed, push to DLQ view; return
          run.next_attempt_at = now + backoff(run.attempts) with jitter
          run.status = waiting_retry; return       # timer service re-enqueues later
      except Permanent as err:                     # 400, permission denied, invalid field
          mark failed with error; return
  mark succeeded
```

**Why persist step outputs?** A rule "create issue, then comment on it with the new key" needs step 1's output in step 2. If the worker crashes after step 1, the resumed run must not create a second issue; it reads step 1's output from `run_steps`.

**The crash window:** a worker may perform an action and crash before persisting `run_steps`. On resume it performs the action again. That is why every action carries the idempotency key:

- Internal APIs keep an idempotency table `(key → response)` for 7 days and return the stored response on repeat.
- External connectors: use provider idempotency headers when available; otherwise accept at-least-once and document it (e.g. a chat message may rarely duplicate), or check-before-act (search for a message with the run ID tag).

**Leases:** a worker claims a run with a lease (`locked_by`, `lease_until`). If it dies, the lease expires and another worker resumes. Lease renewal for long steps; fencing on writes (`WHERE locked_by = me`) prevents a slow old worker from overwriting progress.

For complex multi-hour workflows (waits, approvals), use a durable workflow engine (Temporal-style event-sourced history) instead of hand-written state machines.

## Deep dive 3: loop detection

Every event carries automation context:

```json
{
  "event_id": "ev_9f2",
  "type": "issue_updated",
  "actor": "automation",
  "automation": { "origin_run_id": "R1", "depth": 2, "rules_in_chain": [88, 91] }
}
```

Executor actions pass the context to internal APIs, which attach it to the events they emit. Rules applied in the matcher:

1. **Default: automation-caused events do not trigger rules** unless the rule sets `allow_automation_trigger`. This alone removes most loops.
2. If allowed: skip when `rule_id ∈ rules_in_chain` (direct or indirect cycle) unless explicitly configured; always stop at `depth ≥ 10`.
3. **Rate-based breaker:** if one rule runs more than N times per minute on the same issue, throttle it and notify the owner; after repeated trips, auto-disable.

Depth limits catch cycles through external systems only if the context survives the round trip; for outgoing webhooks to the customer's own system that call back the API, include a header (`X-Automation-Origin`) and ask integrators to pass it back. Rate-based breakers catch the rest.

## Deep dive 4: fairness, quotas and sandboxed scripts

**Fairness:** a single FIFO queue lets one tenant's 1 M-event import delay everyone. Instead:

- Per-tenant logical queues (e.g. Redis streams or a DB table keyed by tenant) and a dispatcher that picks tenants round-robin, weighted by plan.
- Per-tenant concurrency cap (e.g. 20 concurrent runs) and per-tenant hourly run quota enforced at the matcher (excess runs are recorded `skipped_quota` with a visible message).
- Separate worker pools for **slow external actions** (HTTP, scripts) and **fast internal actions**, so a slow connector does not consume all workers (bulkheads).
- Bulk-imported events can be marked `suppress_automation` or routed to a low-priority lane.

**Scheduled triggers:** a scheduler polls `schedules WHERE next_fire_at <= now() FOR UPDATE SKIP LOCKED`, emits a `schedule_fired` event with `event_id = rule_id + fire_time` (deterministic, so double-firing is deduplicated), computes the next fire time in the tenant's timezone, and adds jitter so 300,000 hourly rules don't all fire at exactly :00. See the [Job Scheduler](/learn/system-design-problems/job-scheduler) lesson for the general design.

**Custom scripts:** never run tenant code in the executor process.

- Run in an isolated sandbox: a V8 isolate / WebAssembly runtime, or a microVM (Firecracker-style) for languages needing a full runtime.
- Limits: CPU time (e.g. 5 s), memory (128 MB), output size, no filesystem, network only through an egress proxy with allowlists and SSRF protection (block private IP ranges and metadata endpoints).
- Pass only scoped data in; the script gets a short-lived token limited to the tenant and the rule's actor permissions.
- Kill and record `timeout` beyond limits; count script time against the tenant's quota.

## Rule versioning and security

- Editing a rule creates a new version. In-flight runs finish on the version they started with, so behaviour does not change mid-run.
- Runs record the exact version; the audit UI shows the definition that actually ran.
- **Actor:** actions run as a dedicated automation user or the rule owner. Check permissions at execution time (the owner may have lost access since creating the rule), not only at rule creation.
- Secrets for connectors (chat tokens, API keys) are stored in a secrets manager, referenced by ID in the rule, and never written to run logs. Logs redact rendered smart values marked sensitive.

## Failure modes

| Failure | Effect | Mitigation |
| --- | --- | --- |
| Matcher crash after inserting runs, before log commit | Events reprocessed | Deterministic `run_id` + `ON CONFLICT DO NOTHING` |
| Worker crash mid-step | Action repeated | Idempotency key per step; persisted step outputs |
| Rule triggers itself | Infinite loop, quota burn | Causal chain, depth limit, rate breaker, auto-disable |
| External connector down | Many failing steps | Retry with backoff + jitter, circuit breaker, park and resume |
| One tenant floods events | Others delayed | Per-tenant queues, weighted fair dispatch, quotas, bulk lane |
| Rule edited during run | Inconsistent behaviour | Runs pinned to version |
| Malicious script | Data exfiltration, resource abuse | Isolated sandbox, egress proxy, scoped token, limits |
| Scheduler runs twice (two instances) | Duplicate scheduled runs | Row lock `SKIP LOCKED` + deterministic event ID |
| Matcher cache stale | Disabled rule still runs | Rule change events + version check in executor before running |

## Trade-offs

| Decision | Option A | Option B | Choice |
| --- | --- | --- | --- |
| Delivery | Exactly-once infrastructure | At-least-once + idempotent actions | At-least-once + idempotency |
| Condition evaluation | All in matcher | Pre-filter in matcher, data-dependent in executor | Split: fast matching, fresh data |
| Execution engine | Custom step state machine | Durable workflow engine | Custom for short rules; engine for long waits/approvals |
| Queueing | One global queue | Per-tenant fair queues | Per-tenant: isolation |
| Automation-caused triggers | Allowed by default | Off by default | Off by default; opt-in with depth limit |
| Scripts | In-process | Sandboxed isolate / microVM | Sandboxed, always |

## Common interview follow-ups

- **How do you guarantee ordering?** Per-issue ordering is preserved by partitioning the event log by tenant/issue and processing runs for the same issue serially when the rule requires it (a per-issue lock in the executor). Global ordering is unnecessary.
- **How do you handle a rule that waits ("wait 2 days, then if still open, escalate")?** Persist the run in `waiting` with `next_attempt_at = now + 2d`; the timer service re-enqueues it. Re-check conditions after the wait using fresh data.
- **How do you test a rule before enabling it?** Dry-run mode: evaluate against recent events and show what would have happened without performing actions.
- **How do you bill or limit usage?** Count runs at the matcher (when a run is created), not actions; show usage per rule so customers find expensive rules.
- **How do you scale the matcher?** Partition the event log by tenant; each matcher instance owns partitions and loads rules only for tenants in its partitions, so the cache per node is a fraction of the total.
