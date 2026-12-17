---
title: Advanced SQL Query Recipes
summary: Solve the classic hard problems with SQL - deduplication, latest row per group, keyset pagination, running balances, gaps and islands, sessionization, funnels, cohorts, pivoting, hierarchies, safe bulk updates and a 12-point query review checklist.
level: Advanced
tags: [sql, recipes, deduplication, pagination, gaps-and-islands, cohorts, funnels, pivot]
---

## The big idea

After the basics, most hard SQL problems are **variations of a dozen patterns**. This lesson is a cookbook: recognise the pattern, apply the recipe. All use PostgreSQL and the shop schema (extra tables are defined inline).

## 1. Remove duplicates (keep one)

```sql
-- Find duplicates
SELECT email, COUNT(*) FROM customers GROUP BY email HAVING COUNT(*) > 1;

-- Keep the OLDEST row per email, delete the rest
DELETE FROM customers c
USING (
    SELECT id, ROW_NUMBER() OVER (PARTITION BY lower(email) ORDER BY created_at, id) AS rn
    FROM customers
) d
WHERE c.id = d.id AND d.rn > 1;

-- Then make it impossible again
CREATE UNIQUE INDEX uq_customers_email ON customers (lower(email));
```

Preview with a `SELECT` of the same subquery first, and re-point foreign keys to the surviving row before deleting.

## 2. Latest row per group

```sql
-- Latest order for each customer: three equivalent ways
-- (a) DISTINCT ON (PostgreSQL, shortest)
SELECT DISTINCT ON (customer_id) customer_id, id, ordered_at
FROM orders ORDER BY customer_id, ordered_at DESC;

-- (b) window function (portable)
SELECT customer_id, id, ordered_at FROM (
    SELECT o.*, ROW_NUMBER() OVER (PARTITION BY customer_id ORDER BY ordered_at DESC) rn FROM orders o
) t WHERE rn = 1;

-- (c) LATERAL: fast with an index on (customer_id, ordered_at DESC), great for "top 3 per customer"
SELECT c.id, o.id, o.ordered_at
FROM customers c
LEFT JOIN LATERAL (SELECT * FROM orders WHERE customer_id = c.id ORDER BY ordered_at DESC LIMIT 1) o ON true;
```

## 3. Keyset (seek) pagination

`OFFSET 100000` makes the database read and discard 100,000 rows, and results shift if rows are inserted. **Keyset pagination** remembers the last seen key.

```sql
-- Page 1
SELECT id, ordered_at, status FROM orders ORDER BY ordered_at DESC, id DESC LIMIT 20;

-- Next page: pass the last row's (ordered_at, id)
SELECT id, ordered_at, status FROM orders
WHERE (ordered_at, id) < ('2025-06-20 09:00', 2)         -- row-value comparison
ORDER BY ordered_at DESC, id DESC
LIMIT 20;

CREATE INDEX idx_orders_page ON orders (ordered_at DESC, id DESC);
```

The tie-breaker (`id`) guarantees a stable, unique order. Cost stays constant on page 10,000. The limitation: you can't jump to "page 57", only next/previous.

## 4. Running balance (ledger)

```sql
SELECT id, account_id, amount,
       SUM(amount) OVER (PARTITION BY account_id ORDER BY created_at, id
                         ROWS BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW) AS balance
FROM ledger_entries;
```

## 5. Gaps and islands

**Islands** = consecutive runs; **gaps** = missing values between them. The trick: subtract a row number from the value; consecutive values give the same difference.

```sql
-- Which consecutive login-day streaks does each user have?
WITH days AS (SELECT DISTINCT user_id, login_date FROM logins),
grouped AS (
    SELECT user_id, login_date,
           login_date - (ROW_NUMBER() OVER (PARTITION BY user_id ORDER BY login_date))::int AS grp
    FROM days
)
SELECT user_id, MIN(login_date) AS streak_start, MAX(login_date) AS streak_end, COUNT(*) AS days
FROM grouped
GROUP BY user_id, grp
ORDER BY user_id, streak_start;

-- Missing order IDs (gaps in a sequence)
SELECT id + 1 AS gap_start, next_id - 1 AS gap_end
FROM (SELECT id, LEAD(id) OVER (ORDER BY id) AS next_id FROM orders) t
WHERE next_id - id > 1;
```

## 6. Sessionization: group events into sessions

A new session starts after 30 minutes of inactivity.

```sql
WITH flagged AS (
    SELECT user_id, ts,
           CASE WHEN ts - LAG(ts) OVER (PARTITION BY user_id ORDER BY ts) > INTERVAL '30 minutes'
                  OR LAG(ts) OVER (PARTITION BY user_id ORDER BY ts) IS NULL
                THEN 1 ELSE 0 END AS new_session
    FROM page_views
)
SELECT user_id, ts,
       SUM(new_session) OVER (PARTITION BY user_id ORDER BY ts) AS session_no      -- running count of "starts"
FROM flagged;
```

## 7. Funnels and conversion

```sql
WITH steps AS (
    SELECT user_id,
           MIN(ts) FILTER (WHERE event = 'view_product')  AS viewed,
           MIN(ts) FILTER (WHERE event = 'add_to_cart')   AS carted,
           MIN(ts) FILTER (WHERE event = 'checkout')      AS purchased
    FROM events
    WHERE ts >= now() - INTERVAL '7 days'
    GROUP BY user_id
)
SELECT COUNT(viewed)    AS viewed,
       COUNT(carted)    AS added_to_cart,
       COUNT(purchased) AS purchased,
       ROUND(100.0 * COUNT(carted)    / NULLIF(COUNT(viewed), 0), 1) AS view_to_cart_pct,
       ROUND(100.0 * COUNT(purchased) / NULLIF(COUNT(carted), 0), 1) AS cart_to_buy_pct
FROM steps;
```

## 8. Cohort retention

```sql
WITH first_order AS (
    SELECT customer_id, date_trunc('month', MIN(ordered_at)) AS cohort FROM orders GROUP BY customer_id
),
activity AS (
    SELECT DISTINCT customer_id, date_trunc('month', ordered_at) AS active_month FROM orders
)
SELECT f.cohort::date,
       (EXTRACT(YEAR FROM age(a.active_month, f.cohort)) * 12 + EXTRACT(MONTH FROM age(a.active_month, f.cohort)))::int AS months_since,
       COUNT(DISTINCT a.customer_id) AS active_customers
FROM first_order f
JOIN activity a USING (customer_id)
GROUP BY 1, 2
ORDER BY 1, 2;
```

Divide by the cohort size to get a retention percentage.

## 9. Pivot rows into columns

```sql
-- Portable: conditional aggregation
SELECT date_trunc('month', ordered_at)::date AS month,
       SUM(total) FILTER (WHERE category = 'electronics') AS electronics,
       SUM(total) FILTER (WHERE category = 'stationery')  AS stationery,
       SUM(total) FILTER (WHERE category = 'home')        AS home
FROM sales_lines GROUP BY 1 ORDER BY 1;
-- PostgreSQL also has crosstab() in the tablefunc extension; SQL Server/Oracle have PIVOT.
```

Pivot with a **fixed** list of columns. For dynamic columns, produce rows and pivot in the application.

## 10. Hierarchies: all descendants and paths

```sql
WITH RECURSIVE tree AS (
    SELECT id, name, parent_id, name::text AS path, 0 AS depth FROM categories WHERE parent_id IS NULL
    UNION ALL
    SELECT c.id, c.name, c.parent_id, tree.path || ' > ' || c.name, tree.depth + 1
    FROM categories c JOIN tree ON c.parent_id = tree.id
)
SELECT * FROM tree ORDER BY path;
-- "Electronics > Computers > Keyboards"
```

For read-heavy trees consider materialised path (`ltree`), closure tables, or nested sets.

## 11. Percentiles, medians and distributions

```sql
SELECT percentile_cont(0.5) WITHIN GROUP (ORDER BY total) AS median,
       percentile_cont(0.95) WITHIN GROUP (ORDER BY total) AS p95,
       AVG(total) AS mean
FROM order_totals;

-- Histogram buckets
SELECT width_bucket(total, 0, 200, 4) AS bucket, COUNT(*) FROM order_totals GROUP BY 1 ORDER BY 1;
```

Averages hide outliers. Report **median and p95** for money, latency and durations.

## 12. Safe bulk updates and deletes

Updating millions of rows in one statement holds locks, bloats the WAL and can run for hours. **Batch it.**

```sql
-- Repeat until 0 rows are affected (loop in a script, COMMIT between batches)
WITH batch AS (
    SELECT id FROM orders WHERE status = 'pending' AND ordered_at < now() - INTERVAL '90 days'
    ORDER BY id LIMIT 5000
    FOR UPDATE SKIP LOCKED                                -- don't wait on rows others hold
)
UPDATE orders o SET status = 'expired' FROM batch WHERE o.id = batch.id;
```

## 13. Upsert counters and idempotent writes

```sql
INSERT INTO daily_stats (day, product_id, views)
VALUES (CURRENT_DATE, 7, 1)
ON CONFLICT (day, product_id) DO UPDATE SET views = daily_stats.views + 1;      -- atomic increment, no race

-- Idempotent payment webhook: processing the same event twice does nothing
INSERT INTO processed_events (event_id) VALUES ('evt_123') ON CONFLICT DO NOTHING RETURNING event_id;
-- 0 rows returned → already processed → skip the side effects
```

## 14. Share values without reading them twice: `RETURNING` + CTE

```sql
WITH new_order AS (
    INSERT INTO orders (customer_id) VALUES (2) RETURNING id
)
INSERT INTO order_items (order_id, product_id, quantity, unit_price)
SELECT new_order.id, p.id, 1, p.price FROM new_order, products p WHERE p.id = 3;
```

## Query review checklist

| ✅ | Check |
| --- | --- |
| ☐ | **Correct grain**: what does one output row represent? |
| ☐ | Join multiplication checked before every `SUM` / `COUNT` |
| ☐ | `LEFT JOIN` filters in `ON`; NULL logic handled; `NOT EXISTS` instead of `NOT IN` |
| ☐ | Date ranges are half-open (`>= a AND < b`) and zone-aware |
| ☐ | Deterministic `ORDER BY` with a tie-breaker |
| ☐ | Division guarded with `NULLIF` |
| ☐ | Columns listed (no `SELECT *`) and limited rows for UIs |
| ☐ | Filters are index-friendly (no functions on indexed columns) |
| ☐ | `EXPLAIN (ANALYZE, BUFFERS)` shows no surprise full scans or huge row-estimate misses |
| ☐ | User input is **parameterised**, never concatenated (security lesson) |
| ☐ | Writes are wrapped in a transaction, batched, and idempotent |

## Key takeaways

- Most "hard" SQL is a known **pattern**: dedupe with `ROW_NUMBER`, latest-per-group with `DISTINCT ON`/`LATERAL`, gaps-and-islands with row-number subtraction, funnels with `FILTER`.
- Use **keyset pagination** for deep or live lists.
- **Batch** big writes with `SKIP LOCKED`; make writes **idempotent** with `ON CONFLICT`.
- Report **median/p95**, not just averages.
- Review every query for grain, joins, NULLs, dates, ordering, index use and parameterisation.
