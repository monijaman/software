---
title: "Design a Distributed Job Scheduler"
summary: "Run cron and one-off delayed jobs on time, at scale, without double execution: separate definitions from runs, claim due work safely, fence stale schedulers, handle retries, missed runs, time zones and per-tenant fairness."
level: Advanced
tags: [system-design, job-scheduler, cron, delayed-jobs, leases, fencing, idempotency, interview]
---

## The problem in context

A SaaS product lets customers schedule things: "send the sprint report every Monday at 09:00 Berlin time", "close this ticket if nobody replies in 72 hours", "run the nightly export at 02:30". Internally, teams also need recurring maintenance jobs. Today it is a single server with a crontab; when it reboots jobs are silently skipped, and when someone started a second copy every customer got two reports.

You need a scheduler service that fires millions of jobs on time, survives node failures, and never runs the same scheduled occurrence twice *in effect*.

> If your problem is "accept slow work from an HTTP request and process it in the background", that is a queue + worker pipeline, covered in [500 Users Upload Documents at Once](/learn/system-design-l6/background-jobs-for-document-processing). This lesson adds the *time* dimension: deciding **when** work becomes due, reliably.

## What must be true

- Every scheduled occurrence runs at least once, close to its due time (target: start within 5 seconds of due time at p99).
- Duplicate starts of the same occurrence are harmless (idempotent) and rare.
- A crashed scheduler or worker does not lose jobs or leave them stuck forever.
- Cron schedules follow the customer's time zone, including daylight saving changes.
- One tenant scheduling a million jobs at 09:00 cannot starve everyone else.

## Practical response

1. **Separate definitions from executions.** A `job` row holds *what* and *when* (cron expression or a single run time, time zone, payload, retry policy). A `job_run` row is one concrete occurrence with a unique key `(job_id, scheduled_for)`.
2. **Materialize the next occurrence ahead of time.** When a job is created or a run is scheduled, compute the *next* fire time in UTC and insert the run row. Only one future run per job exists at a time.
3. **Find due work with an index on `due_at`**, partitioned into shards so several scheduler nodes share the load.
4. **Claim with a lease.** A dispatcher moves due runs to `dispatched` with `FOR UPDATE SKIP LOCKED`, a `lease_until` and a fencing token, then pushes them to a work queue.
5. **Workers heartbeat and finish.** On success the run becomes `succeeded`; on failure it is rescheduled with exponential backoff, or `dead` after max attempts.
6. **A reaper recovers expired leases**, returning stuck runs to `pending`.
7. **Pass an idempotency key** (`job_id:scheduled_for`) to whatever the job calls, so a duplicate execution has no extra effect.

### Walk through a failure and recovery

At 09:00:00 the dispatcher on node S2 claims run `r-77` (weekly report for tenant `acme`) with lease token 41 and `lease_until = 09:00:30`. Worker W5 starts generating the report, then freezes in a 45-second GC pause.

- 09:00:30: the lease expires. The reaper sets `r-77` back to `pending`, attempt 2, and the dispatcher hands it to worker W9 with token 42.
- 09:00:40: W9 builds the report and calls the email service with idempotency key `job-123:2026-11-23T08:00Z`. It succeeds and marks the run done **only if** `lease_token = 42`.
- 09:00:46: W5 wakes up, finishes, tries to mark the run done with token 41. The conditional update matches zero rows, so W5 discards its result. It also called the email service, but with the same idempotency key, so no second email is sent.

The customer receives one report. The run history shows two attempts, which is exactly what operators need to see.

## How to prove it worked

- Schedule 1M jobs due in the same minute. Measure start delay (actual start − due time) p50/p99 and confirm it recovers within the target.
- Kill scheduler and worker nodes randomly during the burst; then verify each `(job_id, scheduled_for)` has exactly one `succeeded` run and the downstream side-effect count equals the run count.
- Freeze the clock tests: create cron jobs in `Europe/Berlin` and `America/New_York` across DST transitions and assert the computed fire times.
- Metrics: due-but-not-started backlog, start delay, lease expirations, retry rate, dead-letter count, per-tenant queued runs.

### Check your understanding

A job runs every minute and takes 3 minutes to finish. What happens with no overlap policy? Which policy would you choose for "sync calendar" vs "charge subscription"?

---

## Concepts and implementation details

## Requirements

**Functional**

- Create, update, pause, resume, delete jobs.
- Schedules: cron expression with time zone, fixed interval, or one-off `run_at`.
- Payload: a target (HTTP endpoint, queue topic or internal handler) plus arguments.
- Retry policy: max attempts, backoff, timeout.
- Overlap policy: allow, skip if running, or queue.
- Missed-run policy: run once on recovery, run every missed occurrence, or skip.
- Run history and manual "run now".

**Non-functional**

- 100M job definitions; 1M runs/minute in bursts at round times (top of hour), ~20k/s average.
- Start within 5 s of due time at p99.
- At-least-once execution with idempotency; no lost runs.
- Horizontal scale; no single scheduler node as a bottleneck or single point of failure.

## Back-of-the-envelope estimation

| Quantity | Calculation | Result |
| --- | --- | --- |
| Average fires | ~1.7B runs/day ÷ 86,400 | ~20k/s |
| Peak at :00 | 1M jobs at the same minute, wanting a 5 s start | ~200k/s claims for a few seconds |
| Run rows/day | 1.7B × ~300 bytes | ~500 GB/day before cleanup |
| History retention | keep 30 days hot, older in cheap storage | ~15 TB hot |

The peak drives the design: claiming must be sharded and batched, and you should add **jitter** to customer schedules that do not need exact minutes (many "daily" jobs can run anywhere in a window).

## API

```http
POST /v1/jobs
{
  "name": "weekly-sprint-report",
  "schedule": { "type": "cron", "expr": "0 9 * * MON", "timezone": "Europe/Berlin" },
  "target":   { "type": "http", "url": "https://reports.internal/run", "method": "POST" },
  "payload":  { "projectId": "P-42" },
  "retry":    { "maxAttempts": 5, "backoff": "exponential", "initialSeconds": 30 },
  "timeoutSeconds": 600,
  "overlap": "skip",
  "misfire": "run_once"
}
-> 201 { "id": "job-123", "nextRunAt": "2026-11-23T08:00:00Z" }

POST   /v1/jobs/{id}:pause | :resume | :run-now
GET    /v1/jobs/{id}/runs?status=failed
DELETE /v1/jobs/{id}
```

One-off delayed job: `"schedule": { "type": "once", "runAt": "2026-11-22T14:00:00Z" }`.

## Data model

```sql
CREATE TABLE jobs (
  id              bigint PRIMARY KEY,
  tenant_id       bigint NOT NULL,
  shard           smallint NOT NULL,           -- hash(id) % 1024
  schedule_type   text NOT NULL CHECK (schedule_type IN ('cron','interval','once')),
  cron_expr       text,
  timezone        text NOT NULL DEFAULT 'UTC', -- IANA name, never a fixed offset
  target          jsonb NOT NULL,
  payload         jsonb NOT NULL,
  retry_policy    jsonb NOT NULL,
  timeout_seconds int NOT NULL,
  overlap_policy  text NOT NULL,
  misfire_policy  text NOT NULL,
  priority        smallint NOT NULL DEFAULT 5,
  status          text NOT NULL DEFAULT 'active',  -- active | paused | deleted
  version         int NOT NULL DEFAULT 1
);

CREATE TABLE job_runs (
  id             bigint PRIMARY KEY,
  job_id         bigint NOT NULL REFERENCES jobs(id),
  tenant_id      bigint NOT NULL,
  shard          smallint NOT NULL,
  scheduled_for  timestamptz NOT NULL,          -- the logical occurrence
  due_at         timestamptz NOT NULL,          -- scheduled_for + jitter, or retry time
  status         text NOT NULL,                 -- pending | dispatched | running | succeeded | failed | dead | skipped
  attempt        int NOT NULL DEFAULT 1,
  lease_owner    text,
  lease_token    bigint,
  lease_until    timestamptz,
  last_error     text,
  UNIQUE (job_id, scheduled_for)                -- one row per occurrence: dedup at the source
);

CREATE INDEX job_runs_due ON job_runs (shard, due_at) WHERE status = 'pending';
CREATE INDEX job_runs_lease ON job_runs (lease_until) WHERE status IN ('dispatched','running');
```

The partial index keeps the "what is due?" query small: only pending rows are in it, no matter how much history accumulates. Move finished runs to a history table (or partition `job_runs` by day and drop old partitions).

## Architecture

```mermaid
flowchart LR
  UI[API / UI] --> API[Job API]
  API --> DB[(Jobs + runs DB<br/>sharded by shard id)]
  COORD[(Coordinator<br/>etcd: shard leases)] --- D1
  COORD --- D2
  D1[Dispatcher node 1<br/>owns shards 0-511] -- claim due runs --> DB
  D2[Dispatcher node 2<br/>owns shards 512-1023] -- claim due runs --> DB
  D1 -- run ids --> Q[Work queues<br/>per priority / tenant]
  D2 --> Q
  Q --> W[Workers<br/>heartbeat, execute target]
  W -- complete / fail with token --> DB
  W -- idempotency key --> T[Targets<br/>HTTP, topics, handlers]
  R[Reaper + next-run planner] --> DB
```

## Deep dive 1: finding due work

Three common designs:

| Approach | How it works | When to use |
| --- | --- | --- |
| **Indexed due table** (this design) | `WHERE shard = ? AND status='pending' AND due_at <= now()` on a partial index | Durable, queryable, simple; good to hundreds of thousands of claims/s when sharded |
| **Timing wheel in memory** | Array of N buckets (e.g. 1 s each); a run due in t seconds goes to bucket `(now + t) % N`; a pointer advances every tick | Very many short timers (timeouts, retries) inside one process; rebuild from DB on restart |
| **Sorted set in Redis** | `ZADD due <epoch> runId`, `ZRANGEBYSCORE due -inf now` | Fast, but durability depends on Redis persistence; treat as a cache over the DB |

A practical hybrid: the DB is the source of truth; each dispatcher loads the next ~60 seconds of its shards into an in-memory timing wheel, so it fires exactly on time without polling the DB every second.

## Deep dive 2: claiming without double dispatch

Each dispatcher owns some shards. Ownership comes from a lease in etcd/ZooKeeper; the lease carries a **fencing token** (a number that only goes up). Within a shard, claiming uses row locks so even an accidental second dispatcher cannot claim the same row:

```sql
WITH due AS (
  SELECT id
  FROM job_runs
  WHERE shard = ANY($1)               -- shards this node owns
    AND status = 'pending'
    AND due_at <= now()
  ORDER BY priority_rank, due_at
  LIMIT 500
  FOR UPDATE SKIP LOCKED              -- other claimers skip rows we are locking
)
UPDATE job_runs r
SET status = 'dispatched',
    lease_owner = $2,
    lease_token = nextval('lease_tokens'),
    lease_until = now() + interval '30 seconds'
FROM due
WHERE r.id = due.id
RETURNING r.id, r.job_id, r.lease_token;
```

Workers extend the lease with heartbeats (`UPDATE ... SET lease_until = now() + 30s WHERE id = $1 AND lease_token = $2`). Completion is also conditional on the token:

```sql
UPDATE job_runs
SET status = 'succeeded', lease_owner = NULL, lease_until = NULL
WHERE id = $1 AND lease_token = $2 AND status IN ('dispatched','running');
-- 0 rows updated => our lease was lost; discard the result
```

**Never rely on wall-clock leases alone** to prevent double execution — a paused process does not know its lease expired. The token check at write time and the idempotency key at the target are what make it correct.

## Deep dive 3: planning the next occurrence

When a cron run is created (at job creation, and when each run is claimed), the planner computes the next occurrence and inserts it. The `UNIQUE (job_id, scheduled_for)` constraint turns duplicate planning into a no-op:

```ts
import { CronExpressionParser } from "cron-parser";

function nextOccurrence(job: Job, after: Date): Date | null {
  if (job.scheduleType === "once") return null;
  const it = CronExpressionParser.parse(job.cronExpr, { currentDate: after, tz: job.timezone });
  return it.next().toDate(); // an absolute instant (UTC)
}

async function planNext(db: Db, job: Job, after: Date) {
  const at = nextOccurrence(job, after);
  if (!at) return;
  await db.query(
    `INSERT INTO job_runs (id, job_id, tenant_id, shard, scheduled_for, due_at, status)
     VALUES ($1, $2, $3, $4, $5, $5 + make_interval(secs => $6), 'pending')
     ON CONFLICT (job_id, scheduled_for) DO NOTHING`,
    [newId(), job.id, job.tenantId, job.shard, at, jitterSeconds(job)],
  );
}
```

Planning the next run when the current one is *claimed* (not when it finishes) keeps the schedule moving even if a run takes longer than the interval; the overlap policy then decides what to do.

### Time zones and daylight saving

Store the IANA zone (`Europe/Berlin`), never an offset like `+01:00`, and compute in that zone, then convert to UTC.

| Case | Example | Recommended behavior |
| --- | --- | --- |
| Nonexistent local time (spring forward) | `30 2 * * *` in New York on the March change day: 02:30 never happens | Run at the next valid instant (03:00), so a daily job is not skipped |
| Repeated local time (fall back) | 01:30 happens twice | Run once, at the first occurrence |
| Interval jobs | "every 6 hours" | Use plain UTC intervals; they should not shift with DST |

Write these as unit tests; they are the most common scheduler bug.

### Missed runs (misfires)

If the system was down from 01:00 to 05:00, an hourly job missed four occurrences:

- **run_once:** run a single catch-up now, then continue normally. Good default (reports, syncs).
- **run_all:** run every missed occurrence in order. Needed when each occurrence matters (hourly billing aggregation).
- **skip:** just plan the next future occurrence. Good for "refresh cache" jobs.

## Deep dive 4: retries, timeouts, overlap and fairness

**Retries:** `due_at = now() + min(maxBackoff, initial × 2^(attempt-1)) × random(0.5, 1.5)`. Jitter stops all failed jobs retrying in the same second. After `maxAttempts`, status `dead` and an alert or a visible failure in the UI. Classify errors: 4xx-like "bad payload" should not retry.

**Timeouts:** the worker enforces `timeout_seconds` locally (cancel the call) and the lease prevents a hung worker holding the run forever.

**Overlap policy:** before dispatch, check if another run of the same job is `running`:

- `allow` — run in parallel.
- `skip` — mark the new run `skipped`.
- `queue` — leave it pending until the previous run finishes.

**Priorities and per-tenant fairness:** at 09:00 tenant A has 1M due runs and tenant B has 10. Strict FIFO by `due_at` would make B wait minutes. Options:

- Per-tenant queues with **weighted round-robin** or **deficit round-robin** in the dispatcher.
- A per-tenant concurrency cap (`max_running_per_tenant`), enforced with a counter.
- Separate high-priority queues (system jobs, paid tiers) with reserved worker capacity.

**DAG dependencies (briefly):** for "run B after A and C succeed", store edges `(parent_run, child_run)` and a `pending_parents` counter on the child; each success decrements its children's counters, and a child becomes `pending` when its counter hits zero. Full workflow engines (retries per step, compensation) are a separate problem — see [Design a Workflow Automation System](/learn/system-design-problems/workflow-automation).

## Failures and edge cases

| Situation | Safe behavior |
| --- | --- |
| Dispatcher node dies | Its shard leases expire; another node takes them with a higher fencing token |
| Two dispatchers think they own a shard | `SKIP LOCKED` prevents double claiming; token checks reject the stale one's writes |
| Worker dies mid-run | Lease expires; reaper returns the run to `pending` with attempt + 1 |
| Worker pauses then resumes | Its completion write fails the token check; target idempotency hides the duplicate effect |
| Target is down | Exponential backoff with jitter; circuit breaker per target to stop hammering it |
| Clock skew between nodes | Use the DB's `now()` for due checks and lease expiry, not each node's clock |
| Job updated while a run is pending | Run stores the job `version`; on dispatch, reload the job and re-plan if the schedule changed |
| Job deleted | Mark deleted; pending runs are skipped at dispatch time |
| Thundering herd at :00 | Jitter for flexible jobs, sharding, batched claims, pre-loaded timing wheels |

## Trade-offs

| Choice | Benefit | Cost |
| --- | --- | --- |
| DB as source of truth | Durable, auditable, easy queries | Needs sharding and partial indexes at high rates |
| In-memory timing wheel | Precise, cheap firing | Must be rebuilt from DB on restart |
| One future run per job | Small due table | Must re-plan correctly after every change |
| At-least-once + idempotency | Simple, robust | Every target must accept idempotency keys |
| Exactly-once claims via single leader | Simple reasoning | Leader is a throughput bottleneck and failover gap |
| Jitter | Smooths peaks | Jobs start a little later than the exact minute |

## Common interview follow-ups

**Why not just use one leader that scans everything?** It is simpler but caps throughput at one node and pauses all scheduling during failover. Sharding by `hash(job_id)` with leased shard ownership removes both limits.

**Can you guarantee exactly-once?** Not for external effects. You guarantee at-least-once delivery plus a stable idempotency key per occurrence, which gives exactly-once *effect* when targets honour it.

**How do you handle 10 million timers that fire in 30 seconds (e.g. "close if no reply")?** Most get cancelled. Store them durably with `due_at`, but cancel by deleting/marking the row; keep only the near-future window in memory.

**How do you show "next 5 runs" in the UI?** Compute them on the fly from the cron expression and time zone; do not store them.

**What do you monitor first?** Start delay p99 and the due-but-unclaimed backlog. If those grow, the system is behind, whatever else looks healthy.
