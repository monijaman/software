---
title: "Design a Real-Time Analytics Platform"
summary: "Ingest billions of product events, aggregate them by event time within seconds, and serve fast dashboards. Handle late data, duplicates, schema change, high cardinality and replay."
level: Advanced
tags: [system-design, analytics, kafka, flink, stream-processing, olap, clickhouse, watermarks]
---

## The problem in context

A SaaS company wants live product dashboards: active users right now, page views per minute by product and country, conversion funnels, and per-customer usage that account managers can see. Events come from web and mobile SDKs and from backend services. Today a nightly batch job fills a warehouse, so dashboards are a day old. A launch-day dashboard showing yesterday's numbers is useless.

The new platform must show metrics that are **seconds to a minute fresh**, stay correct when mobile phones upload events hours late, and let analysts slice by dimensions without each query scanning terabytes.

## What must be true

- Dashboards reflect events within **about 10 s end to end** at p95.
- Counts are correct within a stated tolerance. No double counting from retries, and late events are included up to a defined cutoff, then corrected by a batch pass.
- Ingestion never blocks or slows the product. If the analytics pipeline is down, events are buffered, not lost.
- Dashboard queries return in **under 1 s** for the common slices over the last 30 days.
- Schema changes by product teams never break the pipeline.

## Practical response

1. **Collect:** SDKs batch events (with a client-generated `event_id` and the device's `event_time`) and send them to stateless collectors, which validate them against a schema registry and write to Kafka. Collectors return `202` as soon as Kafka acknowledges.

2. **Buffer durably:** Kafka topics partitioned by `tenant_id` (or `user_id` for sessionization), with 7 days of retention, so any downstream stage can be replayed.

3. **Process by event time:** Flink jobs deduplicate by `event_id`, enrich (geo, account plan), and compute windowed aggregates using **watermarks** so late events land in the correct minute.

4. **Serve:** write minute-level rollups and raw enriched events to a real-time OLAP store (ClickHouse, Druid or Pinot). Dashboards query rollups; ad-hoc drill-downs query raw data.

5. **Correct:** archive raw events to object storage (Parquet). A daily batch job recomputes yesterday's aggregates from the full data and overwrites the streamed values, absorbing very late events.

### Walk through a failure and recovery

A Flink TaskManager dies during peak traffic. The job restarts from its last checkpoint (taken every 30 s) and re-reads Kafka from the checkpointed offsets. Events from the last 30 s are processed a second time. Because the sink writes rollups as **idempotent upserts** keyed by `(tenant, metric, dims, window_start)`, with the full aggregate value rather than an increment, the replay overwrites rows with the same numbers instead of doubling them. Dashboards show a ~45 s freshness gap, which is visible on the "data delayed" banner driven by the consumer-lag metric, then catch up.

Separately, a mobile release has a bug that sets `event_time` to 1970. The ingestion validator rejects events older than 7 days or more than 5 minutes in the future into a quarantine topic, so they do not poison watermarks or create a window for 1 January 1970.

## How to prove it worked

Run a replay test: feed a recorded day of events through the pipeline twice and through the batch job once, then compare. Streamed and batch totals must agree within 0.1% for that day. Kill a Flink worker and the OLAP node mid-run and show no double counting. Inject a 2-hour Kafka consumer outage and measure catch-up time. Track freshness (now minus the newest window visible in dashboards), late-event rate, dedup rate and dashboard query p95.

### Check your understanding

If you set the allowed lateness to 5 minutes and a phone uploads events 3 hours late, where do those events end up, and when do the dashboards finally include them?

---

## Concepts and implementation details

For batch and lake/warehouse foundations, see [Big Data: ETL, Warehouses and Streaming](/learn/system-design-l6/big-data-processing).

## Requirements

**Functional**

- Ingest events from web, mobile and server SDKs with a common envelope.
- Real-time counters and distinct counts (active users), time series by dimensions, simple funnels.
- Dashboards with filters on time range, product, country, platform and plan; drill-down to raw events.
- Per-tenant usage views for customers, with tenant isolation.
- Replay and backfill when logic changes.

**Non-functional**

- Ingestion: 99.99% available, never on the user's critical path.
- Freshness: p95 under 10 s; correctness reconciled daily.
- Query: p95 under 1 s for dashboard queries over 30 days.
- Retention: raw events 13 months in cheap storage, minute rollups 90 days, hourly rollups 3 years.

## Back-of-envelope estimation

| Quantity | Assumption | Result |
| --- | --- | --- |
| Daily events | 50 M DAU × 100 events | 5 B events/day |
| Average rate | 5 B / 86,400 | ~58,000 events/s |
| Peak rate | 3× average | ~175,000 events/s |
| Event size | ~500 bytes JSON, ~150 bytes compressed Avro | — |
| Kafka ingress | 175k × 500 B | ~90 MB/s peak raw |
| Kafka storage | 5 B × 150 B × 7 days × RF 3 | ~16 TB |
| Raw archive | 5 B × ~80 B Parquet × 395 days | ~160 TB |
| Minute rollups | 1,440 min × 50k active dim combinations × 30 metrics | ~2 B rows/day before compaction |

The last row shows why **cardinality** matters more than event volume. Grouping by `user_id` or `url` in a rollup multiplies rows by millions. Dimensions in rollups must be bounded; unbounded ones stay in the raw table.

Kafka partitions: at ~10 MB/s per partition for comfortable consumer throughput, 90 MB/s needs about 10. Use 64–128 partitions to leave headroom for consumer parallelism.

## API

```text
# Ingestion (SDK → collector)
POST /v1/events/batch
  Headers: X-Write-Key: <project key>, Content-Encoding: gzip
  Body: { "events": [ { "event_id": "uuid-v7", "event_time": "2026-11-19T10:00:01.234Z",
                        "name": "page_viewed", "user_id": "u_42", "anonymous_id": "a_9",
                        "properties": { "page": "/board", "product": "tracker" },
                        "context": { "platform": "ios", "app_version": "8.2.0" } } ] }
  → 202 { "accepted": 48, "rejected": [ { "index": 3, "reason": "schema" } ] }

# Query (dashboard → query service)
POST /v1/query
  { "metric": "page_views", "from": "...", "to": "...", "granularity": "1m",
    "filters": { "product": "tracker", "country": ["DE","FR"] },
    "group_by": ["platform"] }
  → { "series": [...], "freshness_ts": "2026-11-19T10:00:50Z", "partial": false }
```

The response includes `freshness_ts`, so the dashboard can show "data up to 10:00:50" instead of quietly showing an incomplete minute as a drop.

## Data model

Event envelope (Avro or Protobuf in the schema registry, one subject per event name):

```text
event_id (uuid v7) | tenant_id | event_name | event_time | received_at
user_id | anonymous_id | session_id | platform | app_version | country
properties (typed per event schema)
```

OLAP tables (ClickHouse syntax as an example):

```sql
-- Raw enriched events: for drill-down and ad-hoc queries
CREATE TABLE events_raw (
  tenant_id   UInt64,
  event_date  Date,
  event_time  DateTime64(3),
  event_name  LowCardinality(String),
  event_id    UUID,
  user_id     String,
  country     LowCardinality(String),
  platform    LowCardinality(String),
  props       Map(String, String)
) ENGINE = ReplacingMergeTree
PARTITION BY toYYYYMM(event_date)
ORDER BY (tenant_id, event_name, event_time, event_id)
TTL event_date + INTERVAL 90 DAY;

-- Minute rollups written by Flink as full values (idempotent)
CREATE TABLE metrics_1m (
  tenant_id     UInt64,
  metric        LowCardinality(String),
  window_start  DateTime,
  product       LowCardinality(String),
  country       LowCardinality(String),
  platform      LowCardinality(String),
  value         Float64,
  users_hll     AggregateFunction(uniq, String),   -- mergeable distinct-count sketch
  version       UInt64                              -- higher version wins on replace
) ENGINE = ReplacingMergeTree(version)
ORDER BY (tenant_id, metric, window_start, product, country, platform);
```

`ReplacingMergeTree` with a version column makes rewrites idempotent: a replay or a batch correction writes the same key with a higher version and the old row disappears on merge (queries use `FINAL` or `argMax` until then).

## Architecture

```mermaid
flowchart LR
  SDK["Web, mobile,<br/>server SDKs"] --> COL["Collectors<br/>validate, batch"]
  COL --> SR[("Schema registry")]
  COL --> K[("Kafka<br/>events.raw<br/>7-day retention")]
  COL -. "invalid / far-off time" .-> Q[("Quarantine topic")]
  K --> FL["Flink<br/>dedup, enrich,<br/>event-time windows"]
  FL --> K2[("Kafka<br/>events.enriched")]
  FL --> RU[("OLAP rollups<br/>metrics_1m")]
  K2 --> RAW[("OLAP raw events")]
  K2 --> ARC["Archiver"] --> LAKE[("Object storage<br/>Parquet, by hour")]
  LAKE --> BATCH["Daily batch job<br/>Spark"] -- "corrected rollups,<br/>higher version" --> RU
  QS["Query service<br/>cache, tenant guard"] --> RU
  QS --> RAW
  DASH["Dashboards"] --> QS
```

## Deep dive 1: event time, watermarks and late data

Processing time (when the server sees the event) is easy but wrong: a phone that was offline on a train uploads 20 minutes of events at once, and processing time would put them all in the current minute. Analytics needs **event time**.

A **watermark** is the stream's statement that "no more events older than T are expected". When the watermark passes the end of a window, the window fires.

```java
events
  .assignTimestampsAndWatermarks(
     WatermarkStrategy.<Event>forBoundedOutOfOrderness(Duration.ofSeconds(10))
        .withTimestampAssigner((e, ts) -> e.eventTime)
        .withIdleness(Duration.ofMinutes(1)))        // idle partitions don't stall the watermark
  .keyBy(e -> e.tenantId + "|" + e.product + "|" + e.country + "|" + e.platform)
  .window(TumblingEventTimeWindows.of(Time.minutes(1)))
  .allowedLateness(Time.minutes(5))                  // re-fire window with updated full value
  .sideOutputLateData(lateTag)                       // later than that: to the lake only
  .aggregate(new CountAndHll(), new EmitFullWindowValue());
```

How the three time limits fit together:

| Event arrives | What happens |
| --- | --- |
| Within 10 s out-of-order bound | Counted in the first firing of its window |
| 10 s to 5 min late | Window re-fires; sink overwrites the row with the updated total |
| More than 5 min late | Side output to the lake; included by the nightly batch correction |
| More than 7 days old or in the future | Quarantined at ingestion |

The bound is a trade-off between **freshness and completeness**. A 10 s bound means a minute shows ~10 s after it ends. Measure your actual lateness distribution and choose the bound that captures ~99% of events.

## Deep dive 2: duplicates and "exactly-once" in practice

Duplicates come from SDK retries (the response was lost), collector retries to Kafka, and Flink restarts. Handle each layer:

1. **Producer side:** Kafka idempotent producer (`enable.idempotence=true`) removes broker-level duplicates from collector retries.
2. **Client retries:** dedupe by `event_id` in Flink using keyed state with a TTL a bit longer than the realistic retry window (for example 24 h). For 5 B events/day, storing 16-byte IDs for 24 h is ~80 GB of state. That is fine in RocksDB-backed state, or use a Bloom filter per hour to cut memory, accepting a tiny false-positive drop rate.
3. **Restarts:** Flink checkpoints state and Kafka offsets together. On restart it replays from the checkpoint. Sinks must be **idempotent** (upsert full values keyed by window) or **transactional** (two-phase commit to Kafka). Writing increments (`value = value + n`) to a sink is the classic mistake, because every replay double counts.

```text
sink(window_result):
  upsert metrics_1m
    key   = (tenant, metric, window_start, dims)
    value = window_result.total          # full value, not a delta
    version = window_result.fire_count + checkpoint_epoch * 1000
```

## Deep dive 3: distinct counts, cardinality and the query path

- **Distinct users** cannot be summed across minutes (a user active in two minutes would count twice). Store a **HyperLogLog sketch** per window (~1–12 KB, ~1–2% error). Sketches merge, so a 30-day DAU query merges 43,200 minute sketches, or better, pre-merged hourly and daily sketches.
- **Rollup tiers:** 1-minute rollups for 90 days, 1-hour for 3 years, 1-day forever. The query service picks the coarsest tier that satisfies the requested granularity.
- **Cardinality guard:** reject rollup definitions whose dimension combination is estimated above a limit (say 100k series per tenant per metric). High-cardinality fields like `url` and `user_id` go only in raw tables with sampling or top-K sketches.
- **Query service:** enforces `tenant_id` in every query (no cross-tenant leaks), caps scanned rows per query, caches results for closed windows (they won't change after the lateness period) and only re-queries the open edge window.
- **Funnels and retention** are expensive. Precompute common ones in Flink using session state, and run ad-hoc ones on raw events with time limits.

## Deep dive 4: lambda vs kappa, replay and backfill

| | Lambda | Kappa |
| --- | --- | --- |
| Paths | Stream for speed + batch for truth | One stream path; reprocess by replaying |
| Code | Two implementations of each metric | One implementation |
| Late data | Batch fixes everything | Limited by retention and lateness |
| Cost | Two pipelines | Long Kafka retention or tiered storage |

This design is a **pragmatic hybrid**: one stream implementation computes metrics, and the "batch" correction runs the *same* Flink job in batch mode over the Parquet lake for the previous day (Flink's unified API), so there is no second code base.

**Backfill when a metric definition changes:** deploy the new job version under a new metric name (`active_users_v2`), run it over historical lake data in batch mode and the live stream in parallel, compare against v1, then switch dashboards. Never rewrite history under the same name without a version bump.

## Failure modes

| Failure | Symptom | Mitigation |
| --- | --- | --- |
| Kafka unavailable | Collectors cannot write | Collectors buffer to local disk with a cap; SDKs keep batches and retry with backoff |
| Flink job crash | Dashboards stall | Restart from checkpoint; idempotent sinks; freshness banner from consumer lag |
| Skewed key (one huge tenant) | One subtask lags, watermark stalls | Two-stage aggregation: pre-aggregate on salted key, then merge; per-tenant sharding |
| Idle partition | Watermark never advances | `withIdleness` on sources |
| Bad client clock | Events in wrong windows | Reject far past/future at ingestion; optionally correct with `received_at - send_at` offset |
| Schema change breaks consumers | Deserialization errors | Registry enforces backward-compatible changes; unknown fields ignored |
| OLAP node loss | Query errors | Replicated shards; ingestion resumes from Kafka offsets |
| Expensive ad-hoc query | Cluster slowdown for all | Query cost limits, separate pools for dashboards vs ad-hoc |

## Trade-offs

| Decision | Choice | Cost |
| --- | --- | --- |
| Pre-aggregate vs query raw | Pre-aggregate common dashboards | Less flexibility; new dimension needs a backfill |
| Exact vs approximate distinct | HLL sketches | ~1–2% error, stated on the dashboard |
| Watermark bound | 10 s | Late events need re-firing and correction |
| OLAP engine | ClickHouse (simple ops, SQL) vs Druid/Pinot (built-in real-time ingestion, high concurrency) | Pinot/Druid suit thousands of concurrent user-facing queries; ClickHouse suits analyst workloads |
| Sampling | Sample raw events for debug views | Rare events may be missed in samples, never in rollups |

## Common interview follow-ups

- **How do you show "active users right now"?** A sliding 5-minute window of HLL sketches, updated every 10 s, or a Redis HLL per minute with `PFMERGE`. Label it as approximate.
- **What if the business wants exact billing numbers?** Don't bill from the real-time path. Billing comes from the reconciled batch layer, with exact counts and audit trails.
- **How do you keep one tenant's data from another?** `tenant_id` is the first column of every sort key, the query service injects the tenant filter, and per-tenant quotas prevent one customer's dashboard from starving others.
- **What about GDPR deletion?** Raw events keyed by user are deleted with a lightweight delete or partition rewrite. Aggregates are anonymous and usually kept. HLL sketches can't remove an individual, which is acceptable because they hold no recoverable identity.
- **Why not write directly from collectors into the OLAP store?** You lose replay, dedup, enrichment and a buffer against OLAP outages. Kafka decouples ingest availability from query-store availability.
