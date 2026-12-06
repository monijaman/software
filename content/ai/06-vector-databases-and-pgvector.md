---
title: "Vector Databases and pgvector"
summary: "Understand how vector search works (exact vs approximate, HNSW, IVFFlat, quantization), build a production-shaped pgvector schema with filtering, multi-tenancy and hybrid keyword plus semantic search, and know when to move to a dedicated vector store."
level: Intermediate
tags: [ai, vector-database, pgvector, postgresql, embeddings, hybrid-search, hnsw]
---

## What you will learn

- Explain what a vector database does and why "nearest neighbour" search needs special indexes.
- Choose between cosine, inner product and L2 distance, and between HNSW, IVFFlat and a plain scan.
- Set up PostgreSQL with pgvector in Docker, design a chunk table, and insert and query it from Python.
- Spot and fix the filtering pitfall: a filtered vector query that silently returns too few rows.
- Build hybrid search (keyword plus semantic) with reciprocal rank fusion, in one SQL statement.
- Size memory, back up, monitor, and decide when to leave Postgres for a dedicated store.

Where this sits in the roadmap: [lesson 05, RAG](/learn/ai/rag-retrieval-augmented-generation) taught you to chunk, embed and retrieve. Its demo kept vectors in a Python list. A list forgets everything on restart, cannot filter by customer, and gets slow as it grows. This lesson replaces it with a real database. The next lesson, [AI agents](/learn/ai/ai-agents), uses retrieval as one tool among several. For API background, see [LLM API engineering](/learn/ai/llm-api-engineering).

The running example is a support assistant for an online store that serves many merchants (tenants). Each merchant must only ever see their own documents.

## What a vector database does

Start with an everyday picture. A library has books (your text chunks). You do not read every book to find the three about "returning a parcel". You ask a librarian who knows which shelf is closest in topic. A vector database is that librarian.

An **embedding** is a list of numbers (say 1,536 of them) that represents the meaning of a text. Texts with similar meaning get similar lists. "Where is my parcel?" and "Track my order" end up close together. "Reset my password" ends up far away.

A vector database does three jobs:

1. **Stores** vectors together with the text and metadata you need at answer time.
2. **Indexes** them so "the K closest vectors to this one" does not require comparing against every row.
3. **Filters** while searching: "closest vectors, but only for tenant 42 and only English".

A tiny example. Real vectors have 1,536 numbers, but the idea works with 2. Take a query `q = [1, 0]`, and two stored vectors `a = [0.9, 0.1]` and `b = [0, 1]`. The cosine similarity of `q` and `a` is about 0.99 (nearly the same direction). Of `q` and `b` it is 0 (at right angles). So `a` is the nearest neighbour.

```mermaid
flowchart LR
    A["Documents"] --> B["Chunk"]
    B --> C["Embedding model"]
    C --> D[("Vector store<br/>text + metadata + vector")]
    Q["User question"] --> C2["Same embedding model"]
    C2 --> F["Query vector"]
    F --> D
    D --> G["Top-K chunks"]
    G --> H["LLM prompt"]
```

The two embedding boxes must be the same model. Vectors from different models live in different spaces, and comparing them is meaningless. We come back to this in the re-embedding section.

In short: a vector database stores embeddings next to their text and finds the closest ones fast, with filters.

## Exact versus approximate nearest neighbour

### Exact search

Exact search is like checking every book on every shelf. It computes the distance from the query to every row and keeps the K smallest. It is always correct (100% recall) and its cost grows linearly with the number of rows.

Rough numbers, so you can judge. One comparison over 1,536 floats is about 1,536 multiply-adds. For 100,000 rows that is about 150 million operations, which is tens of milliseconds on a modern CPU plus memory reads. For 10 million rows it is seconds. Measure on your own hardware.

Exact search is the right answer more often than people think. Under roughly 50,000 to 100,000 vectors, or whenever a filter already narrows the candidates to a few thousand rows, a plain scan is often fast enough. Do not add an index just because a tutorial did.

### Approximate search

Approximate nearest neighbour (ANN) indexes are like the library catalogue: you jump to the right neighbourhood and look at a few books. It is much faster. Occasionally a relevant book was filed one section over and you miss it.

The measure of that miss rate is **recall@K**: of the true K nearest neighbours, what fraction did the index return?

Example. The true top 5 for a query are rows `{3, 8, 12, 40, 41}`. The index returns `{3, 8, 12, 40, 77}`. Four of five match, so recall@5 = 0.8. Row 77 replaced row 41.

Is that acceptable? Often yes, because embeddings are fuzzy anyway. Swapping the 7th-closest chunk for the 8th rarely changes an answer. A silent 20% recall drop from a badly tuned index can, and you will not notice unless you measure.

Three things always trade against each other:

| Axis | Better means | Costs you |
|---|---|---|
| Recall | Better retrieval quality | Latency, sometimes memory |
| Latency | Faster, cheaper serving | Recall |
| Memory and build time | Faster queries, higher recall | RAM, slow builds and inserts |

In short: exact search is perfect but slow at scale. Approximate search is fast and slightly lossy, so measure recall.

## Distance metrics: cosine, inner product, L2

"Close" needs a definition. There are three common ones.

- **L2 (Euclidean) distance** is the straight-line distance between two points. Think of measuring with a ruler.
- **Cosine distance** compares the angle between two arrows and ignores their length. Two arrows pointing the same way are "close" even if one is longer.
- **Inner (dot) product** multiplies matching numbers and adds them up. Bigger means more similar, and it is affected by both angle and length.

Worked example with two vectors of length 1: `a = [0.6, 0.8]` and `b = [0.8, 0.6]`.

- Dot product: 0.6 x 0.8 + 0.8 x 0.6 = 0.96. Cosine similarity is also 0.96, so cosine distance is 0.04.
- Squared L2: (0.6 - 0.8)^2 + (0.8 - 0.6)^2 = 0.08. That equals 2 - 2 x 0.96.

Notice that all three tell the same story. That is general: **if vectors are normalised to length 1, cosine, dot product and L2 produce the same ranking.** Most modern text embedding models return unit-length vectors or are meant to be used with cosine. Check your model's documentation.

| Metric | pgvector operator | Operator class | Use when |
|---|---|---|---|
| Cosine distance | `<=>` | `vector_cosine_ops` | Default for text embeddings. Safe even if vectors are not normalised. |
| Inner product | `<#>` (returns the negative) | `vector_ip_ops` | Vectors are normalised and you want the cheapest maths, or the model was trained for dot product. |
| L2 distance | `<->` | `vector_l2_ops` | Magnitude carries meaning (some image embeddings), or the model docs say so. |
| L1 distance | `<+>` | `vector_l1_ops` | Rare. |

Two traps, each with an example:

**Trap 1: the operator must match the index.** You build an index with `vector_cosine_ops` and then query with `<->`. The query still works, but Postgres ignores the index and scans every row.

```sql
-- Index built with vector_cosine_ops
SELECT id FROM chunks ORDER BY embedding <=> '[...]' LIMIT 5;  -- uses the index
SELECT id FROM chunks ORDER BY embedding <-> '[...]' LIMIT 5;  -- sequential scan, silently slow
```

**Trap 2: `<#>` is the negative inner product.** Postgres indexes only support ascending order, so pgvector returns `-(a . b)`. To get a real similarity, multiply by -1. For cosine, `similarity = 1 - (a <=> b)`.

Default for the support assistant: cosine with `vector_cosine_ops`.

In short: use cosine for text unless the model docs say otherwise, and always match the operator to the index.

## Index types in depth

pgvector offers two ANN index types (HNSW and IVFFlat), plus the choice of no index at all.

### Flat scan (no index)

No index means Postgres reads every candidate row and sorts by distance. Recall is perfect, there is no build time and no extra memory. Query time grows linearly.

It composes perfectly with filters, because the `WHERE` runs first and distances are computed only for matching rows. Example: each tenant has 2,000 chunks. A query with `WHERE tenant_id = 'shop_a'` plus a btree index on `tenant_id` reads 2,000 rows and sorts them. That takes a few milliseconds and is exact. For many multi-tenant systems this is the best design.

### HNSW

HNSW stands for Hierarchical Navigable Small World. Picture a road network. There are motorways with few exits (top layers), A-roads (middle layers) and every street (bottom layer). To get to a house you take the motorway to the right region, an A-road to the town, then walk the streets.

Technically it is a multi-layer graph. Each vector is a node linked to its near neighbours. A query enters at the top, greedily moves toward the query vector, drops a layer, and repeats. At the bottom layer it explores a candidate list and returns the best K.

```mermaid
flowchart TB
    subgraph L2["Layer 2: few nodes, long jumps"]
        a2(("A")) --- d2(("D"))
    end
    subgraph L1["Layer 1: more nodes"]
        a1(("A")) --- b1(("B")) --- d1(("D")) --- f1(("F"))
    end
    subgraph L0["Layer 0: all nodes, short links"]
        a0(("A")) --- b0(("B")) --- c0(("C")) --- d0(("D")) --- e0(("E")) --- f0(("F"))
    end
    a2 -.-> a1
    d2 -.-> d1
    a1 -.-> a0
    d1 -.-> d0
```

Three parameters control it. The defaults below come from the pgvector README.

| Parameter | Set where | Default | Effect |
|---|---|---|---|
| `m` | `CREATE INDEX ... WITH (m = ...)` | 16 | Max links per node. Higher: better recall, more memory, slower build. |
| `ef_construction` | `CREATE INDEX ... WITH (ef_construction = ...)` | 64 | Candidate list size while building. Higher: better graph, much slower build. |
| `hnsw.ef_search` | `SET hnsw.ef_search = ...` | 40 | Candidate list size while querying. Higher: better recall, slower query. |

Creating the index with explicit parameters:

```sql
CREATE INDEX ON chunks USING hnsw (embedding vector_cosine_ops)
WITH (m = 16, ef_construction = 64);
```

Tuning example at query time (no rebuild needed):

```sql
SET hnsw.ef_search = 100;   -- default 40; try 40, 100, 200 and measure recall
SELECT id FROM chunks ORDER BY embedding <=> '[...]' LIMIT 10;
```

Practical guidance:

- Start with the defaults. They are decent for typical text embeddings.
- Tune `ef_search` first, because it needs no rebuild.
- If recall stays too low even at a high `ef_search`, rebuild with a larger `m` (24 or 32) and `ef_construction` (128 to 200).
- `ef_search` caps how many rows the index scan can return. `LIMIT 100` with `ef_search = 40` returns at most 40 rows. This is related to the filtering pitfall below.

Strengths: great recall for the speed, handles inserts without retraining, can be created on an empty table. Weaknesses: large, wants to live in RAM, slow and memory-hungry to build.

### IVFFlat

IVFFlat means inverted file with flat storage. Picture a supermarket. Products are grouped into aisles (clusters). To find pasta you do not search the whole shop. You walk to the nearest aisle or two and look there.

Technically, k-means clustering splits your vectors into `lists` groups around centroids. A query finds the `probes` nearest centroids and scans only the vectors in those groups.

```mermaid
flowchart LR
    Q["Query vector"] --> C{"Compare to<br/>all centroids"}
    C --> P1["Cell 7: scan all vectors"]
    C --> P2["Cell 12: scan all vectors"]
    C -. "skipped" .-> P3["Other cells"]
    P1 --> M["Merge and sort"]
    P2 --> M
    M --> R["Top-K"]
```

| Parameter | Set where | Default | Guidance (from the pgvector README) |
|---|---|---|---|
| `lists` | `CREATE INDEX ... WITH (lists = ...)` | 100 | `rows / 1000` up to 1M rows, `sqrt(rows)` above. |
| `ivfflat.probes` | `SET ivfflat.probes = ...` | 1 | Start near `sqrt(lists)`. `probes = lists` is an exact scan. |

Example for 500,000 rows:

```sql
CREATE INDEX ON chunks USING ivfflat (embedding vector_cosine_ops) WITH (lists = 500);
SET ivfflat.probes = 22;   -- about sqrt(500)
```

The catch: **the centroids are computed from the data present at build time.** Build on an empty table and the clusters are meaningless. Recall is bad and stays bad as data grows. Load representative data first, then build. Rebuild after the data changes a lot.

Strengths: fast builds, small footprint. Weaknesses: lower recall than HNSW at the same speed, and it needs data before the build.

### HNSW versus IVFFlat

| | HNSW | IVFFlat |
|---|---|---|
| Build time | Slow | Fast |
| Index size | Larger | Smaller |
| Speed at equal recall | Better | Worse |
| Needs data before build | No | Yes |
| Continuous inserts | Handles well | Degrades; rebuild now and then |

Default: use HNSW. Choose IVFFlat when build time or memory is your real bottleneck.

### Quantization and compact types

Memory is the main cost. A 1,536-dimension float32 vector takes 6,144 bytes. Four ways to shrink it:

| Option | What it does | Example |
|---|---|---|
| `halfvec` | 16-bit floats, half the size, small recall loss. Indexable up to 4,000 dimensions. | `embedding::halfvec(1536)` |
| `bit` (binary quantization) | One bit per dimension, 32x smaller. Search by Hamming distance, then re-rank. | `binary_quantize(embedding)::bit(1536)` |
| `sparsevec` | For sparse vectors, such as learned sparse models. | Rare in this path |
| Fewer dimensions | Some models allow truncation. OpenAI `text-embedding-3` models take a `dimensions` parameter. | 1,536 down to 512 |

Dimension limits for indexing, per the pgvector README: `vector` up to 2,000, `halfvec` up to 4,000, `bit` up to 64,000. A 3,072-dimension `vector` column cannot be indexed directly but can be indexed as `halfvec`.

Half-precision index over a full-precision column:

```sql
CREATE INDEX ON chunks USING hnsw ((embedding::halfvec(1536)) halfvec_cosine_ops);

-- The query must use the same expression, or the planner will not use the index
SELECT id FROM chunks
ORDER BY embedding::halfvec(1536) <=> '[...]'::halfvec(1536)
LIMIT 10;
```

Binary quantization with re-ranking. The first pass is cheap and approximate. The second pass re-sorts a small candidate set with full vectors.

```sql
CREATE INDEX ON chunks USING hnsw ((binary_quantize(embedding)::bit(1536)) bit_hamming_ops);

SELECT * FROM (
    SELECT id, embedding FROM chunks
    ORDER BY binary_quantize(embedding)::bit(1536) <~> binary_quantize('[...]'::vector)
    LIMIT 200
) candidates
ORDER BY embedding <=> '[...]'::vector
LIMIT 10;
```

Binary quality varies by model. Always measure recall. Check the pgvector README for your installed version, because syntax and features (`halfvec` and `sparsevec` came in 0.7, iterative scans in 0.8) move quickly.

### Trade-offs at a glance

| Goal | Move |
|---|---|
| Higher recall | Raise `ef_search` (or `probes`), then `m` and `ef_construction`, or use an exact scan on small filtered sets |
| Lower latency | Lower `ef_search`, use smaller vectors, keep the index in RAM |
| Lower memory | `halfvec`, fewer dimensions, binary plus re-rank, IVFFlat |
| Faster ingestion | Bulk load then build the index, more `maintenance_work_mem`, parallel workers |

In short: HNSW is the default, tune `ef_search` first, and shrink memory with `halfvec` or fewer dimensions.

## pgvector end to end

Why pgvector at all? Vectors are one more column next to data you already have: users, orders, tenants, permissions. One database to back up, one transaction, joins to real tables, row-level security, and no sync pipeline that can drift. You give up some peak performance at very large scale. We cover that boundary later.

### Step 1: run PostgreSQL with pgvector

The `pgvector/pgvector` image bundles Postgres and the extension. The README lists tags such as `pg17` and `pg18`. Check it for the current ones.

```bash
docker run -d --name pgvector \
  -e POSTGRES_PASSWORD=postgres \
  -p 5432:5432 \
  pgvector/pgvector:pg17
```

Enable the extension in each database that needs it, and confirm the version:

```sql
CREATE EXTENSION IF NOT EXISTS vector;
SELECT extversion FROM pg_extension WHERE extname = 'vector';
```

Expected: one row with a version such as `0.8.x`. On managed Postgres (RDS, Aurora, Cloud SQL, Azure, Supabase, Neon) the extension is available, but the version lags upstream. Check it before relying on iterative scans (0.8.0 and later).

### Step 2: design the chunk table

Design around how you will query. First, the document table:

```sql
CREATE TABLE documents (
    id         BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    tenant_id  TEXT NOT NULL,
    source     TEXT NOT NULL,                  -- e.g. "returns-policy.md"
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    UNIQUE (tenant_id, source)
);
```

Then the chunk table, which holds the text, the metadata and the vector:

```sql
CREATE TABLE chunks (
    id              BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    tenant_id       TEXT NOT NULL,
    document_id     BIGINT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
    chunk_index     INT NOT NULL,
    content         TEXT NOT NULL,
    content_hash    TEXT NOT NULL,             -- skip unchanged chunks on re-ingest
    metadata        JSONB NOT NULL DEFAULT '{}',
    embedding       VECTOR(1536) NOT NULL,
    embedding_model TEXT NOT NULL,             -- which model made this vector
    tsv             TSVECTOR GENERATED ALWAYS AS (to_tsvector('english', content)) STORED,
    UNIQUE (document_id, chunk_index)
);
```

Why each choice:

| Column | Reason |
|---|---|
| `tenant_id` as a real column | You filter on it in every query. A typed, indexed column is faster, has statistics, and row-level security keys on it. |
| `metadata JSONB` | Flexible, rarely filtered attributes (language, category, page). Anything filtered in nearly every query becomes a real column. |
| `embedding_model` | When you upgrade models you will briefly have two vector populations. You must know which row is which. |
| `content_hash` | Re-ingestion can skip unchanged chunks and save embedding cost. |
| `content` in the same row | One round trip at retrieval time. |
| `VECTOR(1536)` | The dimension is fixed in the type. A wrong-sized vector is rejected, which turns "I switched models and forgot" into an immediate error. |
| `tsv` generated column | Keeps keyword search data in sync automatically. |

Finally the indexes:

```sql
CREATE INDEX chunks_tenant_idx   ON chunks (tenant_id);
CREATE INDEX chunks_metadata_idx ON chunks USING gin (metadata jsonb_path_ops);
CREATE INDEX chunks_tsv_idx      ON chunks USING gin (tsv);
CREATE INDEX chunks_embedding_idx ON chunks
    USING hnsw (embedding vector_cosine_ops) WITH (m = 16, ef_construction = 64);
```

### Step 3: insert from Python with psycopg 3

Install the packages:

```bash
pip install "psycopg[binary]" pgvector numpy openai
```

The `pgvector` package teaches psycopg 3 about the `vector` type through `register_vector`. Its `Vector` class wraps a list or numpy array so the driver knows how to send it. The extension must already exist before you register.

```python
import psycopg
from pgvector import Vector
from pgvector.psycopg import register_vector

conn = psycopg.connect("postgresql://postgres:postgres@localhost:5432/postgres", autocommit=True)
register_vector(conn)

doc_id = conn.execute(
    "INSERT INTO documents (tenant_id, source) VALUES ('shop_a', 'demo.md') RETURNING id"
).fetchone()[0]

vec = Vector([0.01] * 1536)   # a fake embedding, just to prove the plumbing
conn.execute(
    "INSERT INTO chunks (tenant_id, document_id, chunk_index, content, content_hash, embedding, embedding_model) "
    "VALUES (%s, %s, %s, %s, %s, %s, %s)",
    ("shop_a", doc_id, 0, "Returns are accepted within 30 days.", "abc123", vec, "demo"),
)
print(conn.execute("SELECT count(*) FROM chunks").fetchone())
```

Expected output: `(1,)`.

With a connection pool, register the types for each new connection with the pool's `configure` callback. For async connections use `register_vector_async`. For hundreds of thousands of rows, use `COPY` instead of row-by-row inserts.

### Step 4: query by similarity

The simplest useful query: the 5 nearest chunks for one tenant.

```sql
SELECT id, content, 1 - (embedding <=> %(q)s) AS similarity
FROM chunks
WHERE tenant_id = %(tenant)s
ORDER BY embedding <=> %(q)s
LIMIT 5;
```

Expected output shape: five rows, highest similarity first, for example `0.91`, `0.87`, `0.83`.

For Postgres to use the vector index, the query needs all three of:

1. `ORDER BY <column> <operator> <constant>`, with the operator matching the index.
2. A `LIMIT`.
3. Ascending order (that is why `<#>` is negative).

Note that `WHERE embedding <=> q < 0.3` ("everything within a distance") does not use the ANN index. For a similarity cutoff, take the top K from the index in a subquery and drop weak rows in the outer query:

```sql
SELECT * FROM (
    SELECT id, content, 1 - (embedding <=> %(q)s) AS similarity
    FROM chunks ORDER BY embedding <=> %(q)s LIMIT 20
) top WHERE similarity > 0.7;
```

### Step 5: the filtering-versus-ANN pitfall

This is the most common production bug with vector search in Postgres. Use a mail-room analogy. You ask for the 40 letters most similar to your query out of a million, and only then ask "which of these are for Tenant A?" Most of the 40 belong to other tenants and are thrown away.

An ANN index knows nothing about your `WHERE` clause. Postgres gets the nearest `ef_search` candidates (40 by default), then applies the filter.

Numeric example. There are 1,000,000 chunks across 5,000 tenants. Tenant `shop_a` owns 200 chunks, which is 0.02% of the table. The index returns the 40 nearest vectors across everyone. The chance that any belong to `shop_a` is tiny. `LIMIT 5` returns 0 to 2 rows. There is no error and no warning. The assistant says "I could not find anything", and you blame the embedding model for a week.

```mermaid
flowchart LR
    A["ANN index scan<br/>returns 40 nearest,<br/>any tenant"] --> B{"WHERE tenant_id = 'shop_a'"}
    B -->|"38 rows rejected"| C["2 rows left"]
    C --> D["LIMIT 5 gives 2 rows<br/>silently too few"]
```

There are five fixes. Each has a small example.

**Fix 1: iterative index scans (pgvector 0.8.0 and later).** When the filter leaves too few rows, the scan keeps fetching more candidates until it has enough or reaches a cap.

```sql
SET hnsw.iterative_scan = relaxed_order;   -- or strict_order
SET hnsw.max_scan_tuples = 20000;          -- safety cap; 20000 is the default
-- IVFFlat has ivfflat.iterative_scan = relaxed_order and ivfflat.max_probes
```

`strict_order` guarantees exact distance order. `relaxed_order` may return slightly out-of-order rows but gives better recall and speed. You can re-sort the top K in an outer query. Before this setting, the shop_a query returned 2 rows. After it, it returns 5. Very selective filters can still exhaust the cap, so test them.

**Fix 2: use an exact scan for small segments.** If a tenant has 200 chunks, reading those 200 through the btree on `tenant_id` and sorting by distance is fast and exact. The planner often chooses this itself when statistics are current, so run `ANALYZE chunks;` after big loads. A crude override for one transaction:

```sql
BEGIN;
SET LOCAL enable_indexscan = off;   -- diagnostic or last resort, not a design
SELECT id FROM chunks WHERE tenant_id = 'shop_a'
ORDER BY embedding <=> '[...]' LIMIT 5;
COMMIT;
```

**Fix 3: partial indexes for a few big, known segments.** Three giant tenants and thousands of tiny ones? Give each giant its own index.

```sql
CREATE INDEX chunks_embedding_big_a ON chunks
    USING hnsw (embedding vector_cosine_ops) WHERE tenant_id = 'big_tenant_a';
```

The query must repeat the predicate `tenant_id = 'big_tenant_a'` for the planner to use it. This does not scale to thousands of tenants, but works for a handful of segments such as language.

**Fix 4: partitioning.** Partition `chunks` by tenant (hash partitioning bounds the count). A query that filters on tenant touches one partition with its own small HNSW index. This gives clean separation and good recall at the cost of more objects to manage.

```sql
-- Pattern only. Primary and unique keys on a partitioned table must include the partition key,
-- so adapt the DDL above and test it on your Postgres version.
CREATE TABLE chunks_p (LIKE chunks INCLUDING DEFAULTS) PARTITION BY HASH (tenant_id);
CREATE TABLE chunks_p0 PARTITION OF chunks_p FOR VALUES WITH (MODULUS 16, REMAINDER 0);
-- ... repeat for remainders 1 to 15, then create the HNSW index on the parent
```

**Fix 5: raise `ef_search`.** A blunt tool. Raising it from 40 to 400 helps a filter that keeps 10% of rows (about 40 survivors instead of 4). It cannot rescue a 0.02% filter.

How to detect the problem: compare rows returned with `LIMIT` in your retrieval code. Log a warning whenever a tenant you know has enough data gets fewer rows. Put it in your evaluation suite ([AI evaluation](/learn/ai/ai-evaluation)).

### Step 6: read EXPLAIN ANALYZE

`EXPLAIN` shows what Postgres plans to do. `ANALYZE` actually runs it and times each step.

```sql
EXPLAIN (ANALYZE, BUFFERS)
SELECT id FROM chunks
WHERE tenant_id = 'shop_a'
ORDER BY embedding <=> (SELECT embedding FROM chunks WHERE id = 1)
LIMIT 5;
```

A healthy plan contains lines like these (abridged, numbers will differ):

```
Limit
  -> Index Scan using chunks_embedding_idx on chunks
       Order By: (embedding <=> $0)
       Filter: (tenant_id = 'shop_a'::text)
       Rows Removed by Filter: 38
       Buffers: shared hit=412
Execution Time: 3.1 ms
```

What each part tells you:

| You see | It means |
|---|---|
| `Index Scan using chunks_embedding_idx` | The ANN index is used. |
| `Seq Scan` plus `Sort` | It is not. Wrong operator, no `LIMIT`, tiny table, or stale statistics. |
| `Rows Removed by Filter: 38` | The filtering pitfall in action. Large numbers are a warning. |
| `Buffers: shared read=...` large | The index is not in memory. Run again for the warm-cache time. |

Common causes of "my index is not used": operator mismatch, a cast on one side only (`embedding::halfvec` in the index but not in the query), a tiny table, stale statistics (`ANALYZE chunks;`).

### Step 7: tune the server

| Setting | Why |
|---|---|
| `shared_buffers` and OS cache | HNSW must be in memory to be fast. Size RAM for index plus hot data. |
| `maintenance_work_mem` | Index builds. If the graph does not fit, builds become very slow. Raise it for the build session. |
| `max_parallel_maintenance_workers` | Parallel HNSW builds. The README default is 2 (plus the leader), and its example uses 7. |
| `hnsw.ef_search`, `ivfflat.probes` | Recall versus latency. Use `SET LOCAL` per request when endpoints differ. |
| `work_mem` | Sorts and hybrid queries with CTEs. |
| Autovacuum | Updates and deletes leave dead entries in the graph. `REINDEX INDEX CONCURRENTLY` rebuilds without blocking reads. |

Index build session:

```sql
SET maintenance_work_mem = '4GB';
SET max_parallel_maintenance_workers = 7;
CREATE INDEX CONCURRENTLY chunks_embedding_idx
    ON chunks USING hnsw (embedding vector_cosine_ops) WITH (m = 16, ef_construction = 64);
```

### Step 8: plan for index build time

HNSW builds are CPU-heavy. Expect minutes for hundreds of thousands of rows, and hours for tens of millions with a high `ef_construction`. It depends on dimensions and hardware.

- **Bulk load first, index after.** Building once is far faster than inserting row by row into an existing HNSW index.
- `CREATE INDEX CONCURRENTLY` avoids blocking writes but takes longer.
- Treat a rebuild (changing `m`, switching to `halfvec`) as a deployment: build the new index next to the old one, check with `EXPLAIN`, then drop the old.
- Know your rebuild time before you need it during an incident.

### Step 9: upserts and re-embedding on model change

Documents change. Ingestion must be **idempotent**: running it twice gives the same state, and unchanged content costs no embedding calls.

An upsert that updates only when something changed:

```sql
INSERT INTO chunks (tenant_id, document_id, chunk_index, content, content_hash, metadata, embedding, embedding_model)
VALUES (%s, %s, %s, %s, %s, %s, %s, %s)
ON CONFLICT (document_id, chunk_index) DO UPDATE
SET content = EXCLUDED.content, content_hash = EXCLUDED.content_hash,
    metadata = EXCLUDED.metadata, embedding = EXCLUDED.embedding,
    embedding_model = EXCLUDED.embedding_model
WHERE chunks.content_hash IS DISTINCT FROM EXCLUDED.content_hash
   OR chunks.embedding_model IS DISTINCT FROM EXCLUDED.embedding_model;
```

The per-document flow:

1. Hash each new chunk.
2. Fetch existing hashes for the document.
3. Embed only new or changed chunks.
4. Upsert them.
5. Delete chunk indexes beyond the new count. A shrunk document otherwise leaves stale tail chunks.
6. Do all of it in one transaction so readers never see a half-updated document.

Example: a returns policy goes from 5 chunks to 4, and chunk 2 is edited. You embed 1 chunk, update 1 row, delete 1 row. The other 3 are untouched.

**Changing the embedding model is a migration, not a config change.** Vectors from model A and model B are not comparable. Mixing them returns confident nonsense. Safe procedure:

1. Add `embedding_v2 VECTOR(3072)` (or a second table) with its own index.
2. Backfill in batches with the new model and track progress.
3. Evaluate retrieval quality on your test set ([AI evaluation](/learn/ai/ai-evaluation)).
4. Dual-write, then switch reads behind a flag.
5. After a stable period, drop the old column and index.

### Step 10: row-level security for multi-tenant isolation

Application code that says `WHERE tenant_id = ...` is correct until someone forgets it in one query. In an AI product, that mistake leaks one customer's documents into another customer's answer. **Row-level security (RLS)** makes the database enforce the rule, like a door lock rather than a "please knock" sign.

First, a non-superuser role and the policy. Superusers and table owners bypass RLS, which is why `FORCE` is used.

```sql
CREATE ROLE app_user LOGIN PASSWORD 'change-me';
GRANT SELECT, INSERT, UPDATE, DELETE ON chunks, documents TO app_user;

ALTER TABLE chunks ENABLE ROW LEVEL SECURITY;
ALTER TABLE chunks FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation ON chunks
    USING      (tenant_id = current_setting('app.tenant_id', true))
    WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
```

Then, per request, set the tenant inside the transaction:

```python
with conn.transaction():
    conn.execute("SELECT set_config('app.tenant_id', %s, true)", (tenant_id,))  # true = this transaction only
    rows = conn.execute(search_sql, params).fetchall()
```

Rules that matter, each with the failure it prevents:

| Rule | Failure it prevents |
|---|---|
| Use `set_config(..., true)` (transaction-local), not a session-level `SET` | With a transaction-mode connection pool, the setting leaks to the next request. That is a cross-tenant leak. |
| Unset setting gives NULL, so no rows match | Forgetting to set the tenant returns nothing instead of everything. It fails closed. |
| Connect as a normal role, not the owner or a superuser | Those bypass the policy. |
| Test it | A policy typo is invisible until it leaks. |

RLS adds the policy predicate to every plan, so the filtering section applies to it too. Combine RLS with iterative scan or partitioning.

In short: one Postgres table holds text, metadata and vectors. The main trap is filters applied after the ANN scan. Enforce tenant isolation in the database with RLS.

## Semantic, keyword and hybrid search

### Why embeddings alone are not enough

An embedding captures meaning. It is poor at exact strings it has never seen as concepts. Compare two queries.

- "how long until I get my money back" has no word in common with the text "Refunds are issued within 5 to 7 business days", but a semantic search finds it.
- "TRK-123456" is just a rare token. Semantic search may rank it poorly. A keyword search finds the exact string at once.

| | Semantic | Keyword (full text) | Hybrid |
|---|---|---|---|
| Finds paraphrases | Yes | No | Yes |
| Exact IDs, codes, names | Weak | Strong | Strong |
| Typos | Tolerant | Weak | Tolerant |
| Why did it match? | Hard to say | Visible matching terms | Mixed |
| Cost | Embedding call plus ANN index | Cheap, built in | Both |

Hybrid search is the default recommendation for production RAG.

### PostgreSQL full-text search in two minutes

A `tsvector` is a normalised, stemmed bag of words. A `tsquery` is a search expression. `@@` tests a match and a GIN index makes it fast.

```sql
SELECT to_tsvector('english', 'Returns are accepted within 30 days');
```

Output: `'30':5 'accept':3 'day':6 'return':1 'within':4`. Stop words such as "are" are dropped and words are stemmed ("Returns" becomes "return").

```sql
SELECT websearch_to_tsquery('english', 'refund "30 days" -gift');
```

This parses quotes and minus like a web search box. Our `tsv` column and GIN index are already in the schema. Rank with `ts_rank_cd`.

Two caveats. Postgres ranking is not true BM25, because the default functions do not use corpus-wide inverse document frequency. It is adequate as one half of a hybrid system for a few hundred thousand chunks. Stronger keyword ranking needs an extension or a search engine. Also, pick the right configuration: `'english'` stems words, while `'simple'` does not, which suits product codes and names.

### Reciprocal rank fusion (RRF)

The two searches give scores on different scales: a cosine distance between 0 and 2, and a `ts_rank` that is a small arbitrary number. You cannot add them. RRF uses only **ranks**. Think of two judges who each rank contestants. You add up each contestant's reward, which is larger for a higher rank.

```
score(doc) = sum over lists of 1 / (k + rank_in_that_list)      (k is usually 60)
```

Numeric walk-through:

| Chunk | Semantic rank | Keyword rank | Score |
|---|---|---|---|
| X | 1 | 3 | 1/61 + 1/63 = 0.0164 + 0.0159 = 0.0323 |
| Z | missing | 1 | 1/61 = 0.0164 |
| Y | 2 | missing | 1/62 = 0.0161 |

Final order: X, Z, Y. Appearing in both lists wins, and no tuning is needed.

```mermaid
flowchart LR
    Q["Query"] --> S["Semantic: top 50 by vector"]
    Q --> K["Keyword: top 50 by ts_rank"]
    S --> F["Fuse: sum of 1 / (60 + rank)"]
    K --> F
    F --> T["Top 5 chunks"]
```

The whole thing as one SQL statement. Read it in three parts. The first CTE ranks by vector:

```sql
WITH semantic AS (
    SELECT id, row_number() OVER (ORDER BY embedding <=> %(qvec)s) AS rnk
    FROM chunks
    WHERE tenant_id = %(tenant)s
    ORDER BY embedding <=> %(qvec)s
    LIMIT 50
),
```

The second ranks by keyword:

```sql
keyword AS (
    SELECT id, row_number() OVER (ORDER BY ts_rank_cd(tsv, q) DESC) AS rnk
    FROM chunks, websearch_to_tsquery('english', %(qtext)s) AS q
    WHERE tenant_id = %(tenant)s AND tsv @@ q
    ORDER BY ts_rank_cd(tsv, q) DESC
    LIMIT 50
)
```

The final select fuses them. `FULL OUTER JOIN` keeps chunks found by only one method.

```sql
SELECT c.id, c.content,
       COALESCE(1.0 / (60 + s.rnk), 0) + COALESCE(1.0 / (60 + k.rnk), 0) AS rrf_score
FROM semantic s
FULL OUTER JOIN keyword k USING (id)
JOIN chunks c USING (id)
ORDER BY rrf_score DESC
LIMIT %(top_k)s;
```

Notes: each candidate list is capped at 50 so cost stays bounded. The `ORDER BY ... LIMIT` inside the first CTE is what lets the vector index kick in. Turn on iterative scan if the tenant filter is selective.

A common next step is a **reranker**: a cross-encoder model, or an LLM, that re-scores the fused top 20 to 50 and picks the final 5. It adds latency but is often the biggest quality gain after hybrid search. See [lesson 05](/learn/ai/rag-retrieval-augmented-generation) and [AI evaluation](/learn/ai/ai-evaluation).

In short: semantic search finds meaning, keyword search finds exact tokens, and RRF merges the two by rank.

## pgvector versus dedicated vector stores

| | pgvector | Qdrant | Pinecone | Weaviate | Milvus | OpenSearch |
|---|---|---|---|---|---|---|
| What it is | Extension in your SQL database | Purpose-built, open source, also managed | Fully managed service | Open source with managed option | Open source, distributed, also managed | Search engine with vector search |
| Ops burden | You already run Postgres | New service or cloud | None (vendor) | New service | Heaviest self-hosted | A cluster, familiar to search teams |
| Joins and transactions with business data | Yes, full ACID | No | No | Limited | No | No |
| Filtering with ANN | Post-filter by default, iterative scan helps | Filter-aware search | Built-in metadata filters | Built-in | Built-in | Built-in, engine-dependent |
| Hybrid keyword plus vector | DIY with tsvector and RRF | Supported | Supported | Built-in hybrid | Supported | Strongest keyword (BM25) |
| Scale sweet spot | Up to tens of millions on a good machine | Very large | Very large, managed | Large | Billions, distributed | Large |
| Multi-tenancy | RLS, partitions | Payload filters, collections | Namespaces | Native multi-tenancy | Partition keys | Index per tenant or filters |

This table maps design choices. It is not a benchmark, and features change fast. Check current documentation and benchmark with your own vectors, filters and recall target.

### When to leave Postgres

Stay on pgvector until you can name a concrete problem from this list.

- **Scale.** Hundreds of millions of vectors, or an index that no longer fits a RAM budget you can afford, and sharding Postgres is unattractive.
- **Throughput.** High-QPS vector search competes with your transactional load. Read replicas help first. A separate store comes next.
- **Filtering.** Complex, highly selective filters that iterative scan and partitioning do not solve.
- **Features.** You need native multi-vector, advanced hybrid, or fast bulk re-indexing.
- **Isolation.** Vector load must scale and fail independently.

If you move, keep Postgres as the source of truth and treat the vector store as a **derived index** you can rebuild at any time. That makes migration low risk and avoids data-drift disasters.

In short: stay on Postgres until scale, QPS or filtering needs prove otherwise, and keep Postgres as the source of truth.

## Scaling and operations

### Backups

Vectors are ordinary table data, so normal tools work: `pg_dump`, base backups with WAL archiving, managed snapshots. Two AI-specific points.

- **Embeddings are derived data**, but regenerating millions of them costs money and hours. Back them up anyway. Restoring is far cheaper.
- **HNSW indexes are slow to rebuild.** A logical dump restores data and then rebuilds the index, which can take hours at scale. Physical backups restore the index as it was. Rehearse a restore and write down how long it takes.

### Memory sizing math

Raw size is `rows x dimensions x bytes_per_dimension`. Example: 1,000,000 x 1,536 x 4 bytes = 6.14 GB.

| Rows | Dimensions | Type | Raw vector size |
|---|---|---|---|
| 100,000 | 1,536 | float32 | about 0.6 GB |
| 1,000,000 | 1,536 | float32 | about 6.1 GB |
| 1,000,000 | 1,536 | float16 (`halfvec`) | about 3.1 GB |
| 1,000,000 | 3,072 | float32 | about 12.3 GB |
| 10,000,000 | 1,536 | float32 | about 61 GB |
| 10,000,000 | 1,536 | binary (`bit`) | about 1.9 GB |

The vectors are stored in the table and again in the HNSW index (plus graph links). As a planning rule, the index is roughly the raw size plus 10 to 30%, and keeping table and index hot needs about twice the raw size. For 1M x 1,536 float32 that is roughly 12 to 16 GB of cache. These are estimates. Check the real numbers:

```sql
SELECT pg_size_pretty(pg_relation_size('chunks_embedding_idx')) AS index_size,
       pg_size_pretty(pg_table_size('chunks'))                 AS table_size;
```

### Monitoring

Track per retrieval endpoint:

- **Latency** p50, p95 and p99 of the SQL, separate from embedding API latency.
- **Rows returned versus LIMIT**, to catch the filtering pitfall.
- **Recall against exact search** on a sample of queries, offline daily or weekly. Run the same query with `SET enable_indexscan = off` and compare ids.
- **Index and table size, cache hit ratio, dead tuples, autovacuum activity.**
- **Slow queries**, through `pg_stat_statements`.
- **Ingestion lag**: age of the newest indexed document versus the source.

More in [LLMOps, observability and cost](/learn/ai/llmops-observability-and-cost).

In short: size RAM for table plus index, back up the embeddings, and monitor recall and rows returned, not just latency.

## Hands-on lab: upgrade the in-memory RAG to pgvector

You will build a multi-tenant hybrid-search knowledge base for the store assistant. It ingests documents for two tenants, stores chunks in pgvector, answers with hybrid RRF search, and proves tenant isolation with a test. Plan 2 to 4 hours, including the stretch goals.

### Lab step 1: infrastructure

Create a folder with `docker-compose.yml`, `init.sql` and `kb.py`. The compose file starts the database and runs `init.sql` on first start of an empty volume.

```yaml
services:
  db:
    image: pgvector/pgvector:pg17
    environment:
      POSTGRES_PASSWORD: postgres
      POSTGRES_DB: kb
    ports:
      - "5432:5432"
    volumes:
      - pgdata:/var/lib/postgresql/data
      - ./init.sql:/docker-entrypoint-initdb.d/init.sql:ro
    healthcheck:
      test: ["CMD-SHELL", "pg_isready -U postgres -d kb"]
      interval: 3s
      timeout: 3s
      retries: 20

volumes:
  pgdata:
```

`init.sql` part 1: the extension and tables. This is the same schema as Step 2, shortened to what the lab needs.

```sql
CREATE EXTENSION IF NOT EXISTS vector;

CREATE TABLE documents (
    id         BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    tenant_id  TEXT NOT NULL,
    source     TEXT NOT NULL,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    UNIQUE (tenant_id, source)
);

CREATE TABLE chunks (
    id              BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    tenant_id       TEXT NOT NULL,
    document_id     BIGINT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
    chunk_index     INT NOT NULL,
    content         TEXT NOT NULL,
    content_hash    TEXT NOT NULL,
    metadata        JSONB NOT NULL DEFAULT '{}',
    embedding       VECTOR(1536) NOT NULL,
    embedding_model TEXT NOT NULL,
    tsv             TSVECTOR GENERATED ALWAYS AS (to_tsvector('english', content)) STORED,
    UNIQUE (document_id, chunk_index)
);
```

`init.sql` part 2: indexes.

```sql
CREATE INDEX chunks_tenant_idx ON chunks (tenant_id);
CREATE INDEX chunks_tsv_idx ON chunks USING gin (tsv);
CREATE INDEX chunks_embedding_idx ON chunks
    USING hnsw (embedding vector_cosine_ops) WITH (m = 16, ef_construction = 64);
```

`init.sql` part 3: the application role and row-level security.

```sql
CREATE ROLE app_user LOGIN PASSWORD 'app_pw';
GRANT SELECT, INSERT, UPDATE, DELETE ON documents, chunks TO app_user;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO app_user;

ALTER TABLE chunks ENABLE ROW LEVEL SECURITY;
ALTER TABLE chunks FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON chunks
    USING (tenant_id = current_setting('app.tenant_id', true))
    WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
```

Start it and install the Python packages:

```bash
docker compose up -d
pip install "psycopg[binary]" pgvector numpy openai
```

### Lab step 2: build `kb.py` in small pieces

Put the pieces below into one file, in order. Each piece says what it does.

**Piece 1: imports and settings.** The embedding model name is a constant. Check the provider's current model list and make sure the vector size is 1536. Setting `EMBED_BACKEND=fake` runs the lab with no API key, using a hashing embedder. That embedder is lexical, not semantic, but it exercises every database feature.

```python
"""kb.py - multi-tenant hybrid search over pgvector."""
from __future__ import annotations

import hashlib
import os
import re

import numpy as np
import psycopg
from pgvector import Vector
from pgvector.psycopg import register_vector

DSN = os.environ.get("DATABASE_URL", "postgresql://app_user:app_pw@localhost:5432/kb")
EMBED_BACKEND = os.environ.get("EMBED_BACKEND", "openai")   # "openai" or "fake"
EMBED_MODEL = os.environ.get("EMBED_MODEL", "text-embedding-3-small")  # check the provider's model list
DIMS = 1536
```

**Piece 2: the sample corpus.** Two tenants. Note the tracking-number format `TRK-123456`, which the keyword half of hybrid search should find.

```python
CORPUS = {
    "shop_a": {
        "returns-policy.md": (
            "Returns are accepted within 30 days of delivery. Items must be unused and in original packaging.\n\n"
            "To start a return, open your account, choose the order and select Return item. "
            "A prepaid label is emailed within one hour.\n\n"
            "Refunds are issued to the original payment method within 5 to 7 business days "
            "after the warehouse inspects the item."
        ),
        "shipping.md": (
            "Standard shipping takes 3 to 5 business days. Express shipping takes 1 to 2 business days.\n\n"
            "Orders over 50 dollars ship free with standard delivery. "
            "Tracking numbers look like TRK-123456 and appear in the order page.\n\n"
            "We do not ship to PO boxes for express orders."
        ),
    },
    "shop_b": {
        "returns-policy.md": (
            "Shop B offers 14 day returns on all electronics. Opened software is not returnable.\n\n"
            "Contact support with your order id such as ORD-98765 to receive an RMA number."
        ),
    },
}
```

**Piece 3: embeddings.** The fake embedder hashes each word to a position in a 1,536-long vector, then normalises. The real one calls the API with the key from the environment.

```python
def _fake_embed(text: str) -> np.ndarray:
    vec = np.zeros(DIMS, dtype=np.float32)
    for tok in re.findall(r"[a-z0-9]+", text.lower()):
        h = int(hashlib.md5(tok.encode()).hexdigest(), 16)
        vec[h % DIMS] += 1.0 if (h >> 64) % 2 == 0 else -1.0
    n = np.linalg.norm(vec)
    return vec / n if n else vec


def embed(texts: list[str]) -> list[np.ndarray]:
    if EMBED_BACKEND == "fake":
        return [_fake_embed(t) for t in texts]
    from openai import OpenAI

    client = OpenAI()   # reads OPENAI_API_KEY from the environment
    resp = client.embeddings.create(model=EMBED_MODEL, input=texts)
    return [np.array(d.embedding, dtype=np.float32) for d in resp.data]
```

**Piece 4: helpers.** Paragraph chunking is crude on purpose. Swap in the token-aware chunker from lesson 05 for real data. `set_tenant` sets the RLS value for this transaction only.

```python
def chunk(text: str) -> list[str]:
    return [p.strip() for p in text.split("\n\n") if p.strip()]


def sha(text: str) -> str:
    return hashlib.sha256(text.encode()).hexdigest()


def set_tenant(conn: psycopg.Connection, tenant: str) -> None:
    conn.execute("SELECT set_config('app.tenant_id', %s, true)", (tenant,))  # true = transaction-local
```

**Piece 5: idempotent ingestion, part A.** Upsert the document row, then work out which chunks are new or changed by comparing hashes.

```python
def ingest_document(conn: psycopg.Connection, tenant: str, source: str, text: str) -> None:
    pieces = chunk(text)
    with conn.transaction():
        set_tenant(conn, tenant)
        doc_id = conn.execute(
            """INSERT INTO documents (tenant_id, source) VALUES (%s, %s)
               ON CONFLICT (tenant_id, source) DO UPDATE SET updated_at = now()
               RETURNING id""",
            (tenant, source),
        ).fetchone()[0]

        existing = dict(
            conn.execute(
                "SELECT chunk_index, content_hash FROM chunks WHERE document_id = %s", (doc_id,)
            ).fetchall()
        )
        todo = [(i, p) for i, p in enumerate(pieces) if existing.get(i) != sha(p)]
```

**Piece 5, part B.** Embed only what changed, upsert it, and delete stale tail chunks. This continues inside the same function and `with` block.

```python
        if todo:
            vectors = embed([p for _, p in todo])
            for (i, p), v in zip(todo, vectors):
                conn.execute(
                    """INSERT INTO chunks
                         (tenant_id, document_id, chunk_index, content, content_hash,
                          metadata, embedding, embedding_model)
                       VALUES (%s, %s, %s, %s, %s, %s::jsonb, %s, %s)
                       ON CONFLICT (document_id, chunk_index) DO UPDATE
                       SET content = EXCLUDED.content, content_hash = EXCLUDED.content_hash,
                           metadata = EXCLUDED.metadata, embedding = EXCLUDED.embedding,
                           embedding_model = EXCLUDED.embedding_model""",
                    (tenant, doc_id, i, p, sha(p), '{"lang": "en"}', Vector(v), EMBED_MODEL),
                )
        conn.execute(
            "DELETE FROM chunks WHERE document_id = %s AND chunk_index >= %s", (doc_id, len(pieces))
        )
    print(f"ingested {tenant}/{source}: {len(pieces)} chunks, {len(todo)} embedded")
```

**Piece 6: the hybrid search query.** This is the RRF statement from earlier. It has no tenant filter in the SQL because RLS adds it.

```python
HYBRID_SQL = """
WITH semantic AS (
    SELECT id, row_number() OVER (ORDER BY embedding <=> %(qvec)s) AS rnk
    FROM chunks
    ORDER BY embedding <=> %(qvec)s
    LIMIT 50
),
keyword AS (
    SELECT id, row_number() OVER (ORDER BY ts_rank_cd(tsv, q) DESC) AS rnk
    FROM chunks, websearch_to_tsquery('english', %(qtext)s) AS q
    WHERE tsv @@ q
    ORDER BY ts_rank_cd(tsv, q) DESC
    LIMIT 50
)
SELECT c.id, c.content,
       COALESCE(1.0 / (60 + s.rnk), 0) + COALESCE(1.0 / (60 + k.rnk), 0) AS rrf_score,
       s.rnk AS sem_rank, k.rnk AS kw_rank
FROM semantic s
FULL OUTER JOIN keyword k USING (id)
JOIN chunks c USING (id)
ORDER BY rrf_score DESC
LIMIT %(top_k)s
"""
```

**Piece 7: the search function.** It embeds the question, sets the tenant, and turns on iterative scan so a selective RLS filter does not starve the index scan. Iterative scan needs pgvector 0.8.0 or later. Delete those two `SET LOCAL` lines on an older version.

```python
def hybrid_search(conn: psycopg.Connection, tenant: str, query: str, top_k: int = 3):
    qvec = Vector(embed([query])[0])
    with conn.transaction():
        set_tenant(conn, tenant)
        conn.execute("SET LOCAL hnsw.iterative_scan = relaxed_order")
        conn.execute("SET LOCAL hnsw.ef_search = 100")
        return conn.execute(HYBRID_SQL, {"qvec": qvec, "qtext": query, "top_k": top_k}).fetchall()
```

**Piece 8: main, with the isolation checks.** It ingests everything, re-ingests one document to prove idempotence, runs three queries, and asserts that tenant B cannot see tenant A.

```python
def main() -> None:
    with psycopg.connect(DSN, autocommit=True) as conn:
        register_vector(conn)

        for tenant, docs in CORPUS.items():
            for source, text in docs.items():
                ingest_document(conn, tenant, source, text)
        ingest_document(conn, "shop_a", "returns-policy.md", CORPUS["shop_a"]["returns-policy.md"])

        for tenant, q in [
            ("shop_a", "how long until I get my money back"),
            ("shop_a", "TRK-123456"),
            ("shop_b", "can I return opened software"),
        ]:
            print(f"\n[{tenant}] {q}")
            for cid, content, score, sem, kw in hybrid_search(conn, tenant, q):
                print(f"  {score:.4f} sem={sem} kw={kw} id={cid}: {content[:70]}...")

        rows = hybrid_search(conn, "shop_b", "shipping express tracking")
        assert not any("TRK-" in r[1] or "Standard shipping" in r[1] for r in rows), "tenant leak"
        with conn.transaction():   # no tenant set: RLS should hide everything
            assert conn.execute("SELECT count(*) FROM chunks").fetchone()[0] == 0
        print("\nisolation checks passed")


if __name__ == "__main__":
    main()
```

Run it:

```bash
export OPENAI_API_KEY=...        # or: export EMBED_BACKEND=fake
python kb.py
```

Expected output shape (ids and scores will differ):

```
ingested shop_a/returns-policy.md: 3 chunks, 3 embedded
ingested shop_a/shipping.md: 3 chunks, 3 embedded
ingested shop_b/returns-policy.md: 2 chunks, 2 embedded
ingested shop_a/returns-policy.md: 3 chunks, 0 embedded

[shop_a] how long until I get my money back
  0.0328 sem=1 kw=1 id=3: Refunds are issued to the original payment method within 5 to 7 busines...
[shop_a] TRK-123456
  0.0164 sem=2 kw=1 id=5: Orders over 50 dollars ship free with standard delivery. Tracking nu...

isolation checks passed
```

Things to notice:

- The fourth line says `0 embedded`: ingestion is idempotent.
- With a real embedding model, the first query finds the refunds chunk even though "money back" never appears in it. The second finds the tracking chunk by exact keyword. That is why hybrid exists.
- With `EMBED_BACKEND=fake` the first query is a weaker match. That is instructive, because the fake model has no sense of meaning.
- The app connects as `app_user`, so RLS is enforced and the SQL has no tenant filter.

### Lab acceptance criteria

1. `docker compose up -d` then `python kb.py` runs end to end.
2. Re-running ingestion embeds nothing, and shrinking a document removes its stale chunks.
3. Tenant B cannot read tenant A rows, and a query with no tenant set returns nothing.
4. You captured `EXPLAIN (ANALYZE, BUFFERS)` for the semantic CTE and explain in two sentences whether the HNSW index was used.
5. You demonstrated the filtering pitfall: generate 50,000 random vectors for 500 tenants, run a tenant-filtered query with iterative scan off, count the rows, then turn it on and compare.

### Stretch goals

- Measure recall for 100 queries at `ef_search` 20, 40, 100 and 200 against the exact top 10, and plot recall against latency.
- Switch to a `halfvec` index and compare size, latency and recall.
- Add a reranker over the fused top 20.
- Plug `hybrid_search` into your lesson 05 pipeline as the retriever and re-run your evaluation questions.
- Implement the re-embedding migration with a second column and a feature flag.

## Common mistakes

- **No index, or one the query cannot use.** The operator does not match the operator class, or there is no `LIMIT`. Fix: confirm an index scan with `EXPLAIN`.
- **Building IVFFlat on an empty table.** The clusters are junk and recall stays poor. Fix: load representative data first, or use HNSW.
- **Silent under-returning with filters.** A selective `WHERE` after the ANN scan leaves fewer than K rows. Fix: iterative scan, partial indexes, partitioning or exact scan for small tenants. Log rows returned versus `LIMIT`.
- **Mixing embedding models in one column.** Old and new vectors are incomparable. Fix: store `embedding_model`, migrate through a new column, evaluate, then switch.
- **Tuning latency without measuring recall.** A lower `ef_search` makes dashboards green and answers worse. Fix: keep an offline recall check against exact search.
- **Session-level `SET` for the tenant behind a transaction-mode pool.** The setting leaks across requests. Fix: `set_config(..., true)` inside a transaction, and test the failure case.
- **Re-embedding everything on every ingest.** Wastes money. Fix: content hashes and conditional upserts.
- **Only semantic search for identifier-heavy queries.** Order numbers and SKUs are missed. Fix: add full-text search and RRF.
- **Underestimating memory.** An HNSW index that does not fit in RAM turns milliseconds into disk reads. Fix: do the sizing math, use `halfvec`, check `pg_relation_size` as you grow.
- **Assuming RLS works for the owner or a superuser.** They bypass it. Fix: use a dedicated role and `FORCE ROW LEVEL SECURITY`, and test in CI.

## Interview and design questions

- **Q: Why not just compute cosine similarity against every row?**
  A: You can, and for small or well-filtered sets it is best because recall is perfect. The cost grows linearly, so at hundreds of thousands to millions of rows you use an approximate index and trade a little recall for speed.
- **Q: Explain HNSW and its three parameters.**
  A: A layered proximity graph: queries descend from sparse top layers to a dense bottom layer. `m` is links per node, `ef_construction` is the candidate list size at build time, `ef_search` is the candidate list size at query time. Higher values improve recall and cost memory, build time or latency. Only `ef_search` changes without a rebuild.
- **Q: A tenant with plenty of data gets zero results from a filtered vector query. What is going on?**
  A: Post-filtering. The index returns the nearest `ef_search` vectors across all tenants, then the filter discards them. Fix with iterative scan, partial indexes or partitioning, or an exact scan for small tenants, and monitor rows returned versus requested.
- **Q: When do cosine, inner product and L2 rank identically?**
  A: When vectors are normalised to length 1. Otherwise they differ, and the metric should match what the model was trained with.
- **Q: How do you combine keyword and semantic results?**
  A: Run both, then fuse by rank with reciprocal rank fusion, `1/(60 + rank)` per list, because raw scores are not comparable. In Postgres it is two CTEs, a full outer join and a sort. Optionally rerank the top candidates.
- **Q: How do you change embedding models without downtime?**
  A: Add a new column or table with its own index, backfill in batches, evaluate on a test set, dual-write, switch reads behind a flag, then remove the old data. Never mix models in one query.
- **Q: How do you guarantee tenant isolation in a RAG system?**
  A: Defence in depth: a tenant filter in the app, plus row-level security keyed on a transaction-local setting, a non-owner role, and automated tests. For the strictest customers, add physical separation (partitions or separate databases).
- **Q: How much memory do 5 million 1,536-dimension vectors need?**
  A: Raw float32 is 5M x 1,536 x 4 bytes, about 31 GB. Table plus HNSW index stay hot at roughly double that, so plan for 60 to 70 GB of RAM. `halfvec` or fewer dimensions halve or better. Verify with `pg_relation_size`.
- **Q: When would you move off pgvector?**
  A: When scale, QPS or filtering needs exceed one tuned Postgres plus replicas, or vector load needs independent scaling. Keep Postgres as the source of truth and rebuild the dedicated index from it.

## Checklist

- [ ] I can explain exact versus approximate search and what recall@K means.
- [ ] I know which distance operator and operator class match my embedding model.
- [ ] I can choose between flat scan, HNSW and IVFFlat and name each one's parameters.
- [ ] My schema has `tenant_id`, JSONB metadata, `embedding_model` and a content hash.
- [ ] My ingestion is idempotent and skips unchanged chunks.
- [ ] I tested filtered queries for the too-few-rows problem and chose a fix.
- [ ] Hybrid search with RRF runs in SQL, and I can show a query where it beats either method alone.
- [ ] Row-level security is enforced for a non-owner role and tested in CI.
- [ ] I measured index size, build time and recall, and did the memory math for 10x my data.
- [ ] I have a plan for re-embedding on model change and for backup and restore.

## Next step

Retrieval is now a durable, tenant-safe service. Next you let the model decide when to call it, alongside other tools, in a loop: continue to [AI agents](/learn/ai/ai-agents).
