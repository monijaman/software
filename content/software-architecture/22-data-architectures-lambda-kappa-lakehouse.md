---
title: "Data Architectures: Lambda, Kappa and Lakehouse"
summary: How to design systems for analytics. Compare data warehouse, data lake and lakehouse, batch vs stream, Lambda and Kappa architectures, the medallion layers, and a worked clickstream example.
level: Advanced
tags: [architecture, data, lambda, kappa, lakehouse, streaming, etl, medallion]
---

## The big idea

Your app's database answers *"what is this customer's order?"* quickly (**OLTP**). Business questions are different: *"what were sales per region per week, and which campaign drove them?"* (**OLAP**). Running those on the production database slows the app, so we **copy data into a separate analytics system**. Data architectures describe how.

```mermaid
flowchart LR
    S1[(App DBs)] --> I["Ingest"]
    S2[Events and logs] --> I
    S3[SaaS APIs] --> I
    I --> ST[("Storage")] --> P["Process<br/>batch / stream"] --> SV["Serve<br/>BI · ML · APIs"]
```

## Where to store: warehouse, lake, lakehouse

| | Data warehouse | Data lake | Lakehouse |
| --- | --- | --- | --- |
| **Data** | Structured, modelled tables | Anything: raw files, JSON, images | Both |
| **Storage** | Proprietary columnar | Cheap object store (S3) | Object store + table format (Delta, Iceberg, Hudi) |
| **Schema** | On write (strict) | On read (flexible) | Enforced, evolvable |
| **Strength** | Fast SQL, trusted numbers | Cheap, holds everything | One copy for BI **and** ML, with ACID tables |
| **Weakness** | Cost, rigid | Becomes a "data swamp" | Newer, needs governance |
| **Examples** | Snowflake, BigQuery, Redshift | S3, ADLS | Databricks, Iceberg on S3 + Trino/Athena |

## Two ways to process: batch vs stream

| | Batch | Stream |
| --- | --- | --- |
| **Processes** | Big chunks on a schedule | Each event as it arrives |
| **Latency** | Minutes to hours | Milliseconds to seconds |
| **Tools** | Spark, dbt, Airflow | Kafka, Flink, Kinesis |
| **Good for** | Reports, backfills, ML training | Fraud alerts, live dashboards |

## Lambda architecture

Run **both** paths in parallel and merge at query time:

```mermaid
flowchart TB
    D[Events] --> B["🐢 Batch layer<br/>recompute everything, accurate<br/>(Spark nightly)"]
    D --> SP["🐇 Speed layer<br/>recent data only, approximate<br/>(Flink)"]
    B --> BV[(Batch views)]
    SP --> RV[(Real-time views)]
    BV --> SV{{"Serving layer<br/>merge both"}}
    RV --> SV
    SV --> Q[Queries]
```

✅ Accurate history **and** fresh results. ❌ **Two code bases** doing the same logic (batch and stream) that must agree. That duplication is Lambda's famous pain.

## Kappa architecture

Treat **everything as a stream**. Keep the full event log (Kafka with long retention). To reprocess, **replay the log** through the same code.

```mermaid
flowchart LR
    D[Events] --> LOG[("Immutable event log<br/>Kafka, long retention")] --> SP["Stream processor<br/>one code base"] --> V[(Serving store)]
    LOG -.->|"bug fix? replay from offset 0<br/>into a new view"| SP
```

✅ One code path, simple. ❌ Replaying huge history can be slow and costly; needs a good streaming engine. Modern stream engines and lakehouse formats (streaming reads of Iceberg or Delta) make Kappa-style designs practical.

| | Lambda | Kappa |
| --- | --- | --- |
| Code paths | Two (batch and stream) | One |
| Reprocessing | Rerun batch | Replay the log |
| Complexity | Higher | Lower |
| Use when | Batch logic differs a lot or tooling is legacy | Streaming-first teams |

## Medallion layers (bronze, silver, gold)

The most common way to organise a lakehouse:

```mermaid
flowchart LR
    R["Raw sources"] --> BR["🥉 Bronze<br/>raw, as received,<br/>append-only"] --> SI["🥈 Silver<br/>cleaned, deduplicated,<br/>conformed"] --> GO["🥇 Gold<br/>business-ready<br/>aggregates and marts"]
    GO --> BI[Dashboards]
    GO --> ML[ML features]
```

| Layer | Contents | Who uses it |
| --- | --- | --- |
| **Bronze** | Raw copies, nothing lost; lets you reprocess | Data engineers |
| **Silver** | Validated, typed, deduplicated, joined | Analysts, data scientists |
| **Gold** | KPIs and star-schema marts | Executives, BI tools |

## Getting data in: ETL vs ELT and CDC

| Style | Order | Note |
| --- | --- | --- |
| **ETL** | Extract → Transform → Load | Transform before storing; classic warehouses |
| **ELT** | Extract → Load → Transform | Load raw first, transform inside the warehouse (dbt); the modern default |
| **CDC** | Stream row-level changes from DB logs (Debezium) | Near-real-time, no heavy queries on production |

## Worked example: clickstream analytics for a shop

```mermaid
flowchart LR
    W["Web and app events"] --> K{{Kafka}}
    DB[(Orders DB)] -->|"CDC (Debezium)"| K
    K --> BR[("Bronze: S3 + Iceberg")]
    K --> FL["Flink: live conversion rate"] --> RT[("Redis / ClickHouse<br/>live dashboard")]
    BR --> DBT["dbt / Spark"] --> SI[(Silver)] --> GO[(Gold marts)] --> BI["BI: weekly revenue by campaign"]
    GO --> FS["Feature store → recommendation model"]
```

- **Live dashboard** (seconds): stream path from Kafka through Flink.
- **Weekly report** (accurate): batch path from bronze through silver to gold.
- A **single event schema** (with a schema registry) and idempotent writes keep both paths consistent.

## Data quality and governance

| Concern | Practice |
| --- | --- |
| **Schema changes** | Schema registry, backward-compatible evolution, data contracts |
| **Bad data** | Validation tests in the pipeline (dbt tests, Great Expectations), quarantine bad rows |
| **Duplicates and late events** | Idempotent upserts, event time vs processing time, watermarks |
| **Lineage** | Know which dashboards depend on which tables |
| **Privacy** | PII tagging, masking, deletion on request (GDPR), column-level access |
| **Cost** | Partitioning, columnar files (Parquet), lifecycle policies |

## Choosing

| Situation | Reach for |
| --- | --- |
| Mostly SQL reporting, small team | Warehouse + ELT (BigQuery/Snowflake + dbt) |
| Mixed BI and ML, lots of raw data | Lakehouse with medallion layers |
| Real-time needs everywhere | Kappa-style streaming on Kafka + Flink |
| Existing batch and a new realtime need | Lambda (but plan to converge) |
| Many domain teams, central bottleneck | Data mesh (see "More Architecture Styles") |

## Key takeaways

- Separate **analytics (OLAP)** from the **operational DB (OLTP)**.
- **Lakehouse** = cheap object storage + table format giving ACID and SQL, for BI and ML on one copy.
- **Lambda** = batch + speed layers (accurate, duplicated code). **Kappa** = one stream and replay.
- Organise data as **bronze, silver, gold**.
- Prefer **ELT** and **CDC**; invest early in **quality, contracts and lineage**.
