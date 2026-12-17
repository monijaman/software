---
title: Indexes, EXPLAIN and Query Tuning
summary: Make slow queries fast. How B-tree and other indexes work, composite and partial indexes, covering indexes, reading EXPLAIN ANALYZE, scan and join types, statistics, sargable predicates, common anti-patterns, and a tuning workflow.
level: Advanced
tags: [sql, indexes, explain, query-plan, performance, postgresql, tuning]
---

## The big idea

A table without an index is a book without an index: to find "Dhaka" you read every page (**sequential scan**). An **index** is a sorted lookup structure that jumps straight to the right pages (**index scan**). Tuning = *measure first*, then give the planner what it needs.

```mermaid
flowchart LR
    Q["WHERE email = 'asha@…'"] --> P{"Planner picks<br/>cheapest plan"}
    P -->|"no usable index / most rows match"| S["Seq Scan<br/>read the whole table"]
    P -->|"selective + index"| I["Index Scan<br/>B-tree lookup → few pages"]
```

> 📏 Measure, don't guess. The cure for a slow query is almost never "add an index to every column".

## How a B-tree index works

```mermaid
flowchart TB
    R["Root: [M]"] --> A["[D, H]"]
    R --> B["[R, W]"]
    A --> L1["Leaf: A…D → row pointers"]
    A --> L2["Leaf: E…H"]
    A --> L3["Leaf: I…M"]
    B --> L4["Leaf: N…R"]
    B --> L5["Leaf: S…W"]
    B --> L6["Leaf: X…Z"]
```

A **B-tree** keeps keys sorted in a shallow, wide tree: finding one key among millions takes 3 to 4 page reads. Because it's sorted it also serves `<`, `>`, `BETWEEN`, `ORDER BY` and `LIKE 'abc%'`. Every index also **costs**: extra disk, slower `INSERT`/`UPDATE`/`DELETE`, more vacuum work.

```sql
CREATE INDEX idx_orders_customer ON orders (customer_id);
CREATE UNIQUE INDEX uq_customers_email ON customers (email);
DROP INDEX idx_orders_customer;
CREATE INDEX CONCURRENTLY idx_orders_status ON orders (status);   -- no write-blocking lock; use on live tables
```

(`PRIMARY KEY` and `UNIQUE` create indexes automatically. **Foreign keys do not**: index them yourself.)

## Index types in PostgreSQL

| Type | Good for | Example |
| --- | --- | --- |
| **B-tree** (default) | Equality, ranges, sorting | `ON orders (ordered_at)` |
| **Hash** | Equality only | rarely better than B-tree |
| **GIN** | Many values per row: JSONB, arrays, full-text | `USING GIN (payload)` |
| **GiST / SP-GiST** | Geometry, ranges, nearest-neighbour | PostGIS, exclusion constraints |
| **BRIN** | Huge, naturally ordered tables (time series); tiny index | `USING BRIN (created_at)` |
| **pg_trgm GIN/GiST** | `LIKE '%text%'`, fuzzy match | `USING GIN (name gin_trgm_ops)` |

## Composite indexes and column order

```sql
CREATE INDEX idx_orders_cust_status_date ON orders (customer_id, status, ordered_at);
```

An index on `(a, b, c)` works like a phone book sorted by last name, then first name:

| Query | Uses the index? |
| --- | --- |
| `WHERE a = 1` | ✅ |
| `WHERE a = 1 AND b = 2` | ✅ |
| `WHERE a = 1 AND b = 2 AND c > 5` | ✅ best case |
| `WHERE b = 2` | ❌ (or inefficient): the leading column is missing |
| `WHERE a = 1 AND c > 5` | ✅ partly (uses `a`, filters `c`) |
| `WHERE a = 1 ORDER BY b` | ✅ no extra sort |

**Rules of thumb for ordering columns:** equality columns first, then the range or sort column last; among equality columns put the **most selective** (or most-used) first. One composite index usually replaces several single-column ones.

### Partial, expression and covering indexes

```sql
-- Partial: index only the rows you query. Smaller and faster
CREATE INDEX idx_orders_open ON orders (ordered_at) WHERE status IN ('pending', 'paid');
CREATE UNIQUE INDEX uq_active_email ON users (lower(email)) WHERE deleted_at IS NULL;   -- unique among live rows only

-- Expression: index a computed value, then query it the same way
CREATE INDEX idx_customers_lower_email ON customers (lower(email));
SELECT * FROM customers WHERE lower(email) = 'asha@example.com';

-- Covering: INCLUDE extra columns so the query never touches the table ("index-only scan")
CREATE INDEX idx_orders_cust_cover ON orders (customer_id) INCLUDE (status, ordered_at);
```

## Reading EXPLAIN

```sql
EXPLAIN SELECT * FROM orders WHERE customer_id = 3;                    -- the plan, not executed
EXPLAIN (ANALYZE, BUFFERS) SELECT * FROM orders WHERE customer_id = 3; -- actually runs it, with real timings
```

```text
Index Scan using idx_orders_customer on orders  (cost=0.15..8.17 rows=2 width=24) (actual time=0.021..0.024 rows=2 loops=1)
  Index Cond: (customer_id = 3)
  Buffers: shared hit=3
Planning Time: 0.110 ms
Execution Time: 0.045 ms
```

| Field | Meaning |
| --- | --- |
| `cost=0.15..8.17` | Planner's estimate: startup..total (arbitrary units) |
| `rows=2` | **Estimated** rows |
| `actual time=… rows=2 loops=1` | **Real** time per loop (ms), real rows, how many times it ran |
| `Buffers: shared hit/read` | Pages found in cache / read from disk |
| `Execution Time` | Total real time |

> ⚠️ `EXPLAIN ANALYZE` **executes** the statement. Wrap `INSERT`/`UPDATE`/`DELETE` in `BEGIN; … ROLLBACK;`.

### Scan and join nodes you'll see

| Node | Meaning | Good or bad? |
| --- | --- | --- |
| **Seq Scan** | Read the whole table | Fine for tiny tables or when most rows are needed; suspicious on big tables with a selective filter |
| **Index Scan** | Walk the index, fetch table rows | Good for selective lookups |
| **Index Only Scan** | Answer from the index alone | Best (needs a vacuumed visibility map) |
| **Bitmap Index/Heap Scan** | Collect matching pages, read them in order | Good for medium selectivity or combining indexes |
| **Nested Loop** | For each outer row, probe the inner | Great for few outer rows + indexed inner |
| **Hash Join** | Hash the smaller side, probe with the other | Good for large unsorted inputs |
| **Merge Join** | Merge two sorted inputs | Good when both sides are sorted |
| **Sort / HashAggregate / Limit** | Ordering, grouping, cutting | Watch for `Sort Method: external merge Disk` (spilled to disk) |

### Spot the problem

1. **Big gap between estimated and actual rows** (`rows=1` vs `actual rows=50000`) → stale statistics or correlated columns → `ANALYZE`, or `CREATE STATISTICS`.
2. **Seq Scan with `Rows Removed by Filter: 999000`** → missing or unusable index.
3. **`loops=100000`** on an inner node → an N+1-style nested loop; check indexes and join order.
4. **`Sort Method: external merge`** → raise `work_mem` or add an index that provides the order.
5. **High `Buffers: read`** → cold cache or too much data touched; narrow columns or rows.

## Sargable predicates: let the index work

**SARGable** = "Search ARGument able": the condition can use an index.

| ❌ Not sargable (index ignored) | ✅ Sargable |
| --- | --- |
| `WHERE date(ordered_at) = '2025-06-01'` | `WHERE ordered_at >= '2025-06-01' AND ordered_at < '2025-06-02'` |
| `WHERE lower(email) = 'x'` (no expression index) | Create `ON (lower(email))`, or store normalised email |
| `WHERE price * 1.2 > 100` | `WHERE price > 100 / 1.2` |
| `WHERE name LIKE '%mouse'` | Trigram index, or full-text search |
| `WHERE customer_id::text = '5'` | `WHERE customer_id = 5` |
| `WHERE status <> 'paid'` on a skewed column | Positive filter on the minority values |
| `WHERE a = 1 OR b = 2` | `UNION` of two index-friendly queries, or bitmap-OR |
| `WHERE col = $1` where `col` is `varchar` and the parameter `int` | Match types |

## Statistics and the planner

PostgreSQL chooses plans from **statistics** about your data (value distribution, row counts).

```sql
ANALYZE orders;                                    -- refresh statistics (autovacuum normally does this)
SELECT relname, n_live_tup, n_dead_tup, last_autovacuum, last_autoanalyze FROM pg_stat_user_tables;

CREATE STATISTICS st_city_country (dependencies) ON city, country FROM customers;   -- correlated columns
ALTER TABLE orders ALTER COLUMN status SET STATISTICS 500;                          -- finer histogram
```

`VACUUM` reclaims dead rows left by updates and deletes (MVCC). A table with heavy churn and a stalled autovacuum gets bloated and slow.

## A tuning workflow

```mermaid
flowchart LR
    A["1 Find slow queries<br/>pg_stat_statements,<br/>slow query log"] --> B["2 EXPLAIN (ANALYZE, BUFFERS)"] --> C["3 Diagnose<br/>scan type, row estimates,<br/>sorts, loops"] --> D["4 Fix one thing<br/>index / rewrite / stats"] --> E["5 Re-measure"] --> F{"Better?"} -->|no| B
    F -->|yes| G["6 Keep a note +<br/>monitor"]
```

```sql
-- Top time consumers (needs the pg_stat_statements extension)
SELECT calls, round(total_exec_time) AS total_ms, round(mean_exec_time, 2) AS mean_ms, rows, query
FROM pg_stat_statements ORDER BY total_exec_time DESC LIMIT 10;

-- Unused indexes (candidates to drop: check on ALL replicas and over a full business cycle)
SELECT relname, indexrelname, idx_scan FROM pg_stat_user_indexes WHERE idx_scan = 0 ORDER BY pg_relation_size(indexrelid) DESC;
```

## Worked example

```sql
EXPLAIN (ANALYZE, BUFFERS)
SELECT o.id, o.ordered_at FROM orders o
WHERE o.customer_id = 42 AND o.status = 'paid' ORDER BY o.ordered_at DESC LIMIT 10;
```

Before (no index on `customer_id`): `Seq Scan … Rows Removed by Filter: 4,999,950 … Execution Time: 612 ms`, then `Sort`.

```sql
CREATE INDEX CONCURRENTLY idx_orders_cust_status_date ON orders (customer_id, status, ordered_at DESC);
```

After: `Index Scan using idx_orders_cust_status_date … Execution Time: 0.09 ms`. No `Sort` node at all, because the index already delivers rows in order, and `LIMIT 10` stops after 10 rows.

## Rewrites that often help

```sql
-- 1. Select only needed columns (enables index-only scans, less I/O)
-- 2. EXISTS instead of joining just to test presence
-- 3. Avoid SELECT DISTINCT used to hide join duplicates: fix the join
-- 4. Move filters inside before aggregating / joining
-- 5. Replace correlated subqueries with joins or window functions
-- 6. Keyset pagination instead of deep OFFSET
-- 7. Batch writes; COPY for bulk loads
-- 8. Pre-aggregate heavy reports into a materialised view
CREATE MATERIALIZED VIEW daily_sales AS
    SELECT date_trunc('day', ordered_at) AS day, SUM(total) AS revenue FROM order_totals_with_dates GROUP BY 1;
CREATE UNIQUE INDEX ON daily_sales (day);
REFRESH MATERIALIZED VIEW CONCURRENTLY daily_sales;     -- no blocking of readers
```

## When *not* to add an index

| Situation | Reason |
| --- | --- |
| Tiny tables (a few thousand rows) | Seq scan is as fast |
| Low-selectivity columns alone (`is_active`, `gender`) | Matches a large fraction of rows: planner ignores it (use a **partial** index instead) |
| Write-heavy tables with many indexes | Each write updates every index |
| Duplicated or prefix-redundant indexes | `(a)` is redundant when `(a, b)` exists |

## Common mistakes

| Mistake | Fix |
| --- | --- |
| Index on every column "just in case" | Index real query patterns; drop unused ones |
| Leaving foreign keys unindexed | Index them (joins and cascading deletes) |
| Judging by `EXPLAIN` alone | `EXPLAIN (ANALYZE, BUFFERS)` on realistic data volumes |
| Testing on 100 rows | Test with production-sized data |
| Functions on indexed columns in `WHERE` | Sargable form or expression index |
| `CREATE INDEX` (blocking) on a busy table | `CREATE INDEX CONCURRENTLY` |
| Ignoring bloat and stale statistics | Monitor autovacuum; `ANALYZE` after bulk loads |

## Key takeaways

- An index trades **write cost and space** for **fast reads**; B-tree serves equality, ranges and sorting.
- Order composite columns **equality first, then range/sort**; use **partial**, **expression** and **covering** indexes.
- Read `EXPLAIN (ANALYZE, BUFFERS)`: compare estimated vs actual rows, spot Seq Scans, sorts and loops.
- Keep predicates **sargable**; keep statistics fresh.
- Tune with a loop: find, explain, change one thing, re-measure.
