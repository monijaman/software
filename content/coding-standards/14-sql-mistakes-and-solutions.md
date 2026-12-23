---
title: "SQL: Mistakes and Solutions"
summary: "SQL mistakes that give wrong results, slow pages or unsafe data: NULL traps, joins that multiply rows, missing indexes, lost updates, risky migrations and what AI gets wrong."
level: Intermediate
tags: [coding-standards, sql, postgresql, databases, performance, mistakes]
---

## The standard in short

- Parameters always; never join user input into a query.
- Name the columns; avoid `SELECT *` in application code.
- `NOT NULL`, `UNIQUE`, `CHECK` and foreign keys protect the data, not only the application.
- `NUMERIC` or integer cents for money, `TIMESTAMPTZ` for moments in time (PostgreSQL).
- Every schema change is a reviewed migration file.

Examples use PostgreSQL. SQL errors are dangerous because a wrong query often **runs happily** and returns a believable number.

## Wrong results

### 1. Comparing with NULL

```sql
SELECT * FROM users WHERE deleted_at = NULL;   -- ❌ never returns a row
SELECT * FROM users WHERE deleted_at IS NULL;  -- ✅
```

`WHERE status <> 'paid'` also skips rows where `status` is NULL. Use `status IS DISTINCT FROM 'paid'` to include them.

### 2. `NOT IN` with a NULL

```sql
-- ❌ Returns nothing if any customer_id is NULL
SELECT id FROM customers
WHERE id NOT IN (SELECT customer_id FROM orders);

-- ✅
SELECT c.id FROM customers c
WHERE NOT EXISTS (SELECT 1 FROM orders o WHERE o.customer_id = c.id);
```

### 3. A join that multiplies the total

An order with 3 items and 2 payments becomes 6 rows, so both sums are too high.

```sql
-- ❌
SELECT o.id, SUM(i.price_cents), SUM(p.amount_cents)
FROM orders o
JOIN items i ON i.order_id = o.id
JOIN payments p ON p.order_id = o.id
GROUP BY o.id;

-- ✅ Add up each table first, then join
SELECT o.id, i.items_cents, p.paid_cents
FROM orders o
LEFT JOIN (
  SELECT order_id, SUM(price_cents) AS items_cents FROM items GROUP BY order_id
) i ON i.order_id = o.id
LEFT JOIN (
  SELECT order_id, SUM(amount_cents) AS paid_cents FROM payments GROUP BY order_id
) p ON p.order_id = o.id;
```

`DISTINCT` is not the fix. It hides the duplicates and can remove real rows.

### 4. A `LEFT JOIN` that becomes an inner join

```sql
-- ❌ WHERE removes customers without orders
SELECT c.name, o.id FROM customers c
LEFT JOIN orders o ON o.customer_id = c.id
WHERE o.status = 'paid';

-- ✅ Put the condition in ON
SELECT c.name, o.id FROM customers c
LEFT JOIN orders o ON o.customer_id = c.id AND o.status = 'paid';
```

### 5. `BETWEEN` with timestamps

```sql
-- ❌ Misses almost all of 31 January
WHERE created_at BETWEEN '2026-01-01' AND '2026-01-31'

-- ✅ Includes the start, excludes the end
WHERE created_at >= '2026-01-01' AND created_at < '2026-02-01'
```

### 6. No `ORDER BY`

Without it, the database may return rows in any order. For pages, add a unique tiebreaker: `ORDER BY created_at DESC, id DESC`.

## Slow queries

### 7. A function around an indexed column

```sql
WHERE DATE(created_at) = '2026-01-10'                               -- ❌ cannot use a plain index
WHERE created_at >= '2026-01-10' AND created_at < '2026-01-11'      -- ✅
```

### 8. Missing or wrong indexes

- PostgreSQL does **not** automatically index a foreign key column.
- An index on `(account_id, created_at)` helps queries that filter by `account_id`. It usually helps little for `created_at` alone.
- Each index makes writes slower, so remove unused ones.

Check with real-sized data: `EXPLAIN (ANALYZE, BUFFERS) SELECT ...`. Be careful: `ANALYZE` **runs** the statement.

### 9. Large `OFFSET`

`OFFSET 100000` reads and throws away 100,000 rows. Continue from the last row instead:

```sql
SELECT id, created_at FROM orders
WHERE (created_at, id) < ($1, $2)
ORDER BY created_at DESC, id DESC
LIMIT 20;
```

## Unsafe changes

### 10. `UPDATE` or `DELETE` with a wrong filter

```sql
BEGIN;
UPDATE users SET active = false WHERE last_login < '2024-01-01';
-- Check the row count. Then COMMIT or ROLLBACK.
ROLLBACK;
```

### 11. Lost updates

```sql
-- ❌ The app read 100, calculated 90 and writes it, ignoring other changes
UPDATE accounts SET balance_cents = 90 WHERE id = 1;

-- ✅ Atomic and checked. Zero affected rows means "not enough money"
UPDATE accounts SET balance_cents = balance_cents - 10
WHERE id = 1 AND balance_cents >= 10;
```

### 12. Checking for duplicates in the application

Two requests can both see "email is free". Only a `UNIQUE` constraint is safe:

```sql
INSERT INTO users (email) VALUES ($1)
ON CONFLICT (email) DO NOTHING;
```

### 13. Migrations that lock the table

| ❌ Risky on a large, busy table | ✅ Safer in PostgreSQL |
| --- | --- |
| `CREATE INDEX` | `CREATE INDEX CONCURRENTLY` (outside a transaction) |
| Rename a column in one step | Add new, write both, copy, switch reads, drop old |
| Add a foreign key directly | Add it `NOT VALID`, then `VALIDATE CONSTRAINT` |
| Update millions of rows at once | Update in small batches |

## What AI often gets wrong

| AI habit | Your check |
| --- | --- |
| Invents table or column names | Give it the real schema |
| Mixes dialects, such as `DATEDIFF` or `IFNULL` in PostgreSQL | Name your database and version |
| Adds `DISTINCT` to hide a bad join | Compare totals with a small manual example |
| Adds an index for each query | Read the plan first |
| Forgets the tenant filter | Search for `account_id` in each query |
| Writes a migration with no way back | Ask for the rollback and the lock behaviour |

Never give an AI agent write access to the production database. A read-only user on a copy without personal data is enough for analysis.

## How to test a query

1. Create a tiny data set with a NULL, a duplicate, a parent with no children and a parent with several.
2. Calculate the answer by hand.
3. Compare.

## Key takeaways

- A query that runs is not a query that is right.
- Think about NULL and row multiplication at every join.
- Let the database protect uniqueness and atomic updates.

**Go deeper:** [SQL Queries, Locking and Security](/learn/sql).
