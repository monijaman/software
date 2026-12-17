---
title: SQL Dialects Cheat Sheet and Best Practices
summary: One page to translate between PostgreSQL, MySQL, SQL Server and SQLite - limits, strings, dates, upserts, auto-increment, identifiers - plus a checklist of SQL style, performance, safety and migration best practices and a final self-test.
level: Intermediate
tags: [sql, postgresql, mysql, sql-server, sqlite, best-practices, cheat-sheet, interview]
---

## The big idea

SQL is a **standard with accents**. The core (`SELECT`, `JOIN`, `GROUP BY`, `WHERE`) is the same everywhere; **limits, dates, strings, upserts and procedural code** differ. Learn the standard shapes, keep a translation table, and **test on the real engine**.

## Dialect translation table

| Task | PostgreSQL | MySQL | SQL Server | SQLite |
| --- | --- | --- | --- | --- |
| Limit rows | `LIMIT 10 OFFSET 20` | `LIMIT 20, 10` or `LIMIT 10 OFFSET 20` | `ORDER BY … OFFSET 20 ROWS FETCH NEXT 10 ROWS ONLY` (or `TOP 10`) | `LIMIT 10 OFFSET 20` |
| Auto-increment key | `GENERATED … AS IDENTITY` / `SERIAL` | `AUTO_INCREMENT` | `IDENTITY(1,1)` | `INTEGER PRIMARY KEY` |
| Get new id | `RETURNING id` | `LAST_INSERT_ID()` | `OUTPUT inserted.id` / `SCOPE_IDENTITY()` | `last_insert_rowid()` / `RETURNING` |
| Upsert | `ON CONFLICT … DO UPDATE` | `ON DUPLICATE KEY UPDATE` | `MERGE` | `ON CONFLICT … DO UPDATE` |
| String concat | `a \|\| b` or `CONCAT` | `CONCAT(a, b)` | `a + b` or `CONCAT` | `a \|\| b` |
| Current time | `now()` | `NOW()` | `GETDATE()` / `SYSDATETIME()` | `datetime('now')` |
| Date add | `d + INTERVAL '7 days'` | `DATE_ADD(d, INTERVAL 7 DAY)` | `DATEADD(day, 7, d)` | `date(d, '+7 days')` |
| Truncate to month | `date_trunc('month', d)` | `DATE_FORMAT(d, '%Y-%m-01')` | `DATETRUNC(month, d)` (2022+) | `strftime('%Y-%m-01', d)` |
| Case-insensitive match | `ILIKE` | `LIKE` (collation-dependent) | `LIKE` (collation-dependent) | `LIKE` (ASCII case-insens.) |
| Boolean | `BOOLEAN` | `TINYINT(1)` | `BIT` | integer 0 / 1 |
| JSON | `JSONB`, `->`, `->>` | `JSON`, `->`, `->>` | `JSON_VALUE`, `OPENJSON` | JSON1 functions |
| Quote identifiers | `"name"` | `` `name` `` | `[name]` or `"name"` | `"name"` |
| Row locking | `FOR UPDATE [SKIP LOCKED]` | same (8.0+) | `WITH (UPDLOCK, READPAST)` | database-level lock only |
| Transactional DDL | ✅ | ❌ (implicit commit) | ✅ mostly | ✅ |
| Window functions / CTEs | ✅ | ✅ (8.0+) | ✅ | ✅ (3.25+) |
| `FULL OUTER JOIN` | ✅ | ❌ (emulate with `UNION`) | ✅ | ✅ (3.39+) |
| `EXCEPT` / `INTERSECT` | ✅ | ✅ (8.0.31+) | ✅ | ✅ |
| Names are case-sensitive? | Unquoted fold to **lowercase** | Tables on Linux: case-sensitive | Depends on collation | |
| Empty string vs NULL | Different | Different | Different | Different (Oracle treats `''` as NULL!) |

> In a Markdown table the pipe character in `a || b` is escaped as `\|\|`.

### Gotchas worth memorising

| Engine | Surprise |
| --- | --- |
| **MySQL** | `GROUP BY` used to allow non-grouped columns (`ONLY_FULL_GROUP_BY` is now default); `utf8` is a 3-byte subset: use **`utf8mb4`**; `0000-00-00` dates in old modes; MyISAM has no transactions (use InnoDB) |
| **SQL Server** | `+` returns NULL if any operand is NULL; `TOP` vs `LIMIT`; `NVARCHAR` for Unicode; locking reads by default unless RCSI |
| **PostgreSQL** | Unquoted identifiers fold to lowercase; errors abort the transaction; `NULLS` sort **last** on `ASC`; integer division truncates |
| **SQLite** | **Dynamic typing** (a column can hold any type unless `STRICT`); foreign keys are off unless `PRAGMA foreign_keys = ON`; single writer |
| **Oracle** | `''` is NULL; `FROM DUAL`; `ROWNUM` / `FETCH FIRST`; `MINUS` instead of `EXCEPT` |

## SQL style that teams can read

```sql
-- ✅ Consistent, explicit, easy to diff
SELECT
    o.id,
    c.name              AS customer_name,
    SUM(oi.quantity * oi.unit_price) AS order_total
FROM orders      AS o
JOIN customers   AS c  ON c.id = o.customer_id
JOIN order_items AS oi ON oi.order_id = o.id
WHERE o.status IN ('paid', 'shipped')
  AND o.ordered_at >= DATE '2025-06-01'
GROUP BY o.id, c.name
HAVING SUM(oi.quantity * oi.unit_price) > 100
ORDER BY order_total DESC
LIMIT 50;
```

| Convention | Why |
| --- | --- |
| `snake_case`, singular or plural **consistently** (`customers`, `order_items`) | Avoids quoting and confusion |
| Uppercase keywords, one clause per line | Scannable; clean diffs |
| Always alias tables; prefix every column | No ambiguity as schemas change |
| Explicit `JOIN … ON`, never comma joins | Clear; prevents accidental cross joins |
| Name constraints and indexes (`uq_customers_email`, `idx_orders_customer`) | Readable errors and migrations |
| Comment **why**, not what | Business rules, performance reasons |
| Format with a tool (`sqlfluff`, `pgFormatter`) in CI | No style debates |

## Schema design best practices

| Practice | Detail |
| --- | --- |
| **Every table has a primary key** | Prefer a surrogate `BIGINT` identity (or UUID v7) plus natural unique constraints |
| **Constrain in the database** | `NOT NULL`, `UNIQUE`, `CHECK`, foreign keys: apps and scripts all obey them |
| **Right types** | `NUMERIC` for money (or integer cents), `TIMESTAMPTZ`, `BOOLEAN`, `UUID`, `JSONB` sparingly |
| **Normalise first, denormalise deliberately** | 3NF for correctness; add summary columns or materialised views for measured hot paths |
| **Index foreign keys and real filters** | Not everything |
| **Audit columns** | `created_at`, `updated_at` (+ `created_by` where needed) |
| **Soft delete only when you need history** | And add a partial unique index and a filter plan |
| **Avoid EAV ("key/value everything") and "one big table"** | Use JSONB for truly flexible attributes only |
| **Plan time zones, collation and encoding on day one** | UTC, `utf8mb4` / UTF-8 |
| **Don't store lists in a text column** (`"1,2,3"`) | Child table or array/JSONB |
| **Migrations are code** | Versioned, reviewed, tested, reversible, lock-aware |

## Query best practices

| Practice | Detail |
| --- | --- |
| Select **only needed columns** | Less I/O, enables index-only scans |
| **Filter early**; keep predicates sargable | No functions on indexed columns |
| Prefer **set-based** SQL over row-by-row loops | One `UPDATE … FROM` beats 10,000 round trips |
| Avoid **N+1** from ORMs | Joins, `IN (...)`, eager loading |
| **Paginate** with keyset for big or live lists | Always `ORDER BY` with a tie-breaker |
| Use **`EXISTS`** for presence tests, `NOT EXISTS` for absence | NULL-safe |
| **Batch** writes; use `COPY`/bulk inserts for loads | |
| `EXPLAIN (ANALYZE, BUFFERS)` **before and after** tuning | Measure, don't guess |
| **Parameterise** every value | Security *and* plan caching |
| Set `statement_timeout` and `lock_timeout` for app roles | Protect the database from runaway work |
| Keep **transactions short**; never wait on the network inside one | |
| Make writes **idempotent** (`ON CONFLICT`, compare-and-set) | Safe retries |

## Operations best practices

| Area | Practice |
| --- | --- |
| **Backups** | PITR + restore drills; immutable copies |
| **Monitoring** | Slow queries (`pg_stat_statements`), locks and blockers, replication lag, connection counts, bloat, disk |
| **Connection pooling** | PgBouncer/RDS Proxy; size pools from DB capacity ÷ app instances |
| **Upgrades** | Test on a copy; read release notes; rehearse rollback |
| **Environments** | Same engine and version in dev, CI and prod; masked data |
| **Access** | Least privilege, separate roles, audited human access |
| **Capacity** | Track growth; partition or archive old data before it hurts |

## A learning path through this course

```mermaid
flowchart LR
    A["1 First queries"] --> B["2 Creating and changing data"] --> C["3 Joins"] --> D["4 Grouping and subqueries"]
    D --> E["5 CTEs and windows"] --> F["6 Functions, dates, JSON"] --> G["7 Query recipes"]
    G --> H["8 Indexes and EXPLAIN"] --> I["9 Transactions"] --> J["10 Locking"]
    J --> K["11 SQL injection"] --> L["12 Access control and RLS"] --> M["13 Encryption, audit, backups"]
```

## Final self-test

Answer without looking back, then check against the lessons.

1. Why does `WHERE city <> 'Dhaka'` exclude rows where `city` is NULL?
2. What's the difference between `WHERE` and `HAVING`, and where do you put a filter on the optional side of a `LEFT JOIN`?
3. Show a query for "the latest order per customer" in two ways.
4. Why is `WHERE date(ordered_at) = '2025-06-01'` slow, and how do you rewrite it?
5. What does `EXPLAIN (ANALYZE, BUFFERS)` add over plain `EXPLAIN`, and what mismatch signals stale statistics?
6. Name two anomalies READ COMMITTED allows and one that needs SERIALIZABLE (or explicit locks).
7. How do you sell the last item exactly once without an explicit lock?
8. What does `FOR UPDATE SKIP LOCKED` give you, and what is it perfect for?
9. Two transactions deadlock. What are the two prevention rules and the one coping rule?
10. Why can a waiting `ALTER TABLE` freeze your site, and which setting protects you?
11. Which parts of a SQL statement cannot be parameters, and how do you handle them safely?
12. Why must the web app not connect as the table owner or a superuser?
13. How does row-level security protect tenants even if the app forgets a `WHERE`?
14. When is disk encryption **not** enough, and what do you do for national-ID columns?
15. Why is a replica not a backup, and what is the only proof a backup works?

<details>
<summary>Short answers</summary>

1. `NULL <> 'Dhaka'` is unknown, and `WHERE` keeps only true. Use `IS DISTINCT FROM` or `OR city IS NULL`.
2. `WHERE` filters rows before grouping, `HAVING` filters groups after. Put the condition in the `ON` clause.
3. `DISTINCT ON (customer_id) … ORDER BY customer_id, ordered_at DESC`, or `ROW_NUMBER() OVER (PARTITION BY customer_id ORDER BY ordered_at DESC) = 1`, or `LATERAL … LIMIT 1`.
4. The function on the column defeats a plain index. Use `ordered_at >= '2025-06-01' AND ordered_at < '2025-06-02'`.
5. Real timings, row counts and buffer use. Estimated rows vs actual rows far apart means stale statistics: run `ANALYZE`.
6. Non-repeatable read and phantom (also lost update); write skew needs SERIALIZABLE or locking.
7. `UPDATE … SET stock = stock - 1 WHERE id = ? AND stock > 0` and check the affected row count.
8. It skips rows locked by others: ideal for multi-worker job queues.
9. Lock in a consistent order and keep transactions short; retry on `40P01`.
10. It queues behind a long reader and everything after it queues behind it; set `lock_timeout` and retry.
11. Identifiers, keywords and sort direction; use an allow-list or identifier quoting.
12. An injection or bug would then be able to alter or drop schema and read everything; least privilege limits the damage.
13. The policy filters every query inside the database, whatever the application sends.
14. Disk encryption protects only stolen media; use application or column-level encryption with KMS-managed keys.
15. It copies mistakes and corruption instantly; only a successful **restore test** proves a backup.

</details>

## Key takeaways

- The SQL core is portable; **limits, dates, strings, upserts and locking syntax** differ by engine: keep a translation table and test on the real one.
- Good SQL is **readable, parameterised, set-based, sargable and measured**.
- Good schemas are **constrained, correctly typed, indexed for real queries** and migrated safely.
- Good operations mean **least privilege, monitoring, tested backups and short transactions**.
