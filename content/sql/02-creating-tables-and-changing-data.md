---
title: Creating Tables and Changing Data
summary: Build and modify data safely. Data types, CREATE TABLE with constraints, INSERT, UPDATE, DELETE, upserts with ON CONFLICT, RETURNING, ALTER TABLE, TRUNCATE, and habits that prevent accidents on production.
level: Beginner
tags: [sql, ddl, dml, insert, update, delete, constraints, upsert]
---

## The big idea

SQL has two halves:

| Half | Stands for | Commands | Changes |
| --- | --- | --- | --- |
| **DDL** | Data **Definition** Language | `CREATE`, `ALTER`, `DROP`, `TRUNCATE` | The **structure** (tables, columns) |
| **DML** | Data **Manipulation** Language | `INSERT`, `UPDATE`, `DELETE`, `SELECT` | The **data** (rows) |

> 🧱 DDL is building the shelves; DML is putting things on them and taking them off.

## Choosing data types

| Need | PostgreSQL type | Notes |
| --- | --- | --- |
| Whole numbers | `INT` / `BIGINT` / `SMALLINT` | Use `BIGINT` for IDs that may exceed 2 billion |
| Money and exact decimals | `NUMERIC(10,2)` | **Never `FLOAT` for money**: binary floats round (0.1 + 0.2 ≠ 0.3) |
| Text | `TEXT` / `VARCHAR(n)` | In PostgreSQL both perform the same; use `TEXT` unless you need a length rule |
| True / false | `BOOLEAN` | |
| Dates and times | `DATE`, `TIMESTAMP`, `TIMESTAMPTZ` | Store instants as **`TIMESTAMPTZ`** (UTC-aware) |
| Unique IDs | `UUID` | Hard to guess; good for public identifiers |
| Structured blobs | `JSONB` | Indexed, queryable JSON |
| Auto-numbering | `GENERATED ALWAYS AS IDENTITY` (or legacy `SERIAL`) | |

## CREATE TABLE with constraints

**Constraints** are rules the database enforces **for every writer**: your app, a script, a tired admin at midnight. They're your last line of defence against bad data.

```sql
CREATE TABLE reviews (
    id           BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    product_id   INT          NOT NULL REFERENCES products(id) ON DELETE CASCADE,
    customer_id  INT          NOT NULL REFERENCES customers(id),
    rating       SMALLINT     NOT NULL CHECK (rating BETWEEN 1 AND 5),
    title        TEXT         NOT NULL,
    body         TEXT,
    verified     BOOLEAN      NOT NULL DEFAULT false,
    created_at   TIMESTAMPTZ  NOT NULL DEFAULT now(),
    UNIQUE (product_id, customer_id)                 -- one review per customer per product
);
```

| Constraint | Guarantees |
| --- | --- |
| `PRIMARY KEY` | Each row is uniquely identifiable; implies `NOT NULL` + `UNIQUE` |
| `FOREIGN KEY` / `REFERENCES` | The referenced row exists (no orphans) |
| `NOT NULL` | A value is always present |
| `UNIQUE` | No duplicates (allows multiple NULLs in PostgreSQL) |
| `CHECK (...)` | A custom rule holds (`price >= 0`) |
| `DEFAULT` | Value used when none is given |

### Foreign key actions

```sql
REFERENCES customers(id) ON DELETE RESTRICT      -- default behaviour: block deleting a parent that has children
REFERENCES orders(id)    ON DELETE CASCADE       -- delete children automatically
REFERENCES users(id)     ON DELETE SET NULL      -- keep children, clear the link
```

Choose deliberately: `CASCADE` on the wrong relationship silently deletes business data.

## INSERT: adding rows

```sql
INSERT INTO customers (name, email, city, created_at)
VALUES ('Gita Sen', 'gita@example.com', 'Kolkata', '2025-06-01');

-- Several rows in one statement (much faster than one by one)
INSERT INTO products (name, category, price, stock) VALUES
    ('Stapler',   'stationery', 6.40, 90),
    ('Mouse Pad', 'electronics', 4.99, 150);

-- Insert from another query
INSERT INTO archived_orders SELECT * FROM orders WHERE ordered_at < '2025-01-01';
```

Always **name the columns** in `INSERT`; positional inserts break when someone adds a column.

### RETURNING: get generated values back (PostgreSQL)

```sql
INSERT INTO orders (customer_id) VALUES (2) RETURNING id, ordered_at;
UPDATE products SET stock = stock - 1 WHERE id = 1 RETURNING id, stock;
DELETE FROM reviews WHERE rating = 1 RETURNING *;
```

(MySQL: `LAST_INSERT_ID()`; SQL Server: `OUTPUT inserted.id`.)

## UPDATE: changing rows

```sql
UPDATE products SET price = 21.99 WHERE id = 1;

UPDATE products
SET price = ROUND(price * 1.10, 2),      -- 10% increase
    stock = stock + 50
WHERE category = 'stationery';

-- Update using another table
UPDATE orders o
SET status = 'cancelled'
FROM customers c
WHERE o.customer_id = c.id AND c.email = 'ben@example.com' AND o.status = 'pending';
```

> 🔴 **`UPDATE` and `DELETE` without `WHERE` change every row.** This is the classic "I just wiped the table" incident.

## DELETE and TRUNCATE

```sql
DELETE FROM reviews WHERE id = 7;
DELETE FROM orders WHERE status = 'cancelled' AND ordered_at < now() - INTERVAL '1 year';

TRUNCATE TABLE temp_import;                      -- remove ALL rows instantly, resets storage; takes a heavy lock
TRUNCATE TABLE a, b RESTART IDENTITY CASCADE;    -- also reset counters and follow foreign keys: dangerous
```

| | `DELETE` | `TRUNCATE` | `DROP TABLE` |
| --- | --- | --- | --- |
| Removes | Selected rows | All rows | Rows **and** the table |
| `WHERE` | ✅ | ❌ | ❌ |
| Speed on big tables | Slow (row by row) | Very fast | Instant |
| Rollback in a transaction | ✅ | ✅ in PostgreSQL | ✅ in PostgreSQL |
| Fires row triggers | Yes | No | n/a |

**Soft delete** alternative: add `deleted_at TIMESTAMPTZ` and filter `WHERE deleted_at IS NULL`. It keeps history but adds a filter to every query (a partial index helps).

## Upsert: insert or update

```sql
INSERT INTO products (id, name, category, price, stock)
VALUES (1, 'Wireless Mouse', 'electronics', 21.99, 120)
ON CONFLICT (id)
DO UPDATE SET price = EXCLUDED.price,           -- EXCLUDED = the row we tried to insert
              stock = EXCLUDED.stock;

INSERT INTO customers (name, email, created_at)
VALUES ('Ben Carter', 'ben@example.com', CURRENT_DATE)
ON CONFLICT (email) DO NOTHING;                 -- skip duplicates quietly
```

(MySQL: `INSERT ... ON DUPLICATE KEY UPDATE`; SQL Server and Oracle: `MERGE`.) The upsert is **atomic**: no race between "check if it exists" and "insert".

## ALTER TABLE: evolving the structure

```sql
ALTER TABLE customers ADD COLUMN phone TEXT;
ALTER TABLE customers ADD COLUMN is_vip BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE customers RENAME COLUMN phone TO mobile;
ALTER TABLE customers ALTER COLUMN city SET DEFAULT 'Unknown';
ALTER TABLE customers ALTER COLUMN name TYPE VARCHAR(120);
ALTER TABLE customers DROP COLUMN mobile;

ALTER TABLE orders ADD CONSTRAINT chk_status CHECK (status IN ('pending','paid','shipped','cancelled'));
ALTER TABLE orders DROP CONSTRAINT chk_status;
CREATE INDEX idx_orders_customer ON orders (customer_id);
DROP TABLE IF EXISTS temp_import;
```

On **large production tables** some `ALTER`s take a lock that blocks all reads and writes. See the locking lesson on safe migrations before running them.

## Transactions: all or nothing (preview)

```sql
BEGIN;
UPDATE accounts SET balance = balance - 100 WHERE id = 1;
UPDATE accounts SET balance = balance + 100 WHERE id = 2;
COMMIT;        -- both changes become permanent together
-- or ROLLBACK; -- undo both
```

If the server crashes between the two updates, neither survives. The transactions lessons cover this in depth.

## Safe habits for changing data

```sql
-- 1. SELECT first, with the exact same WHERE
SELECT * FROM orders WHERE status = 'cancelled' AND ordered_at < '2025-01-01';
-- 2. Do it inside a transaction and check the row count
BEGIN;
DELETE FROM orders WHERE status = 'cancelled' AND ordered_at < '2025-01-01';
-- "DELETE 14": is that the number you expected?
-- 3. Only then
COMMIT;      -- or ROLLBACK;
```

| Habit | Why |
| --- | --- |
| `SELECT` with the same `WHERE` before `UPDATE`/`DELETE` | See what you're about to touch |
| Use a transaction and check the affected count | Easy undo |
| Never run ad-hoc writes on production without a backup and review | Humans make mistakes |
| Give people read-only accounts for exploring | Least privilege (security lessons) |
| Batch huge updates (10,000 rows at a time) | Avoid long locks and giant transactions |
| Use `psql` setting `\set AUTOCOMMIT off` in interactive prod sessions | Forces explicit `COMMIT` |

## Practice

1. Add a customer and get their new `id` back.
2. Increase every `home` product's price by 5%.
3. Make "set stock for product 5 to 40, or create it if missing" a single atomic statement.
4. Add a `last_login TIMESTAMPTZ` column to customers.

```sql
-- 1
INSERT INTO customers (name, email, created_at) VALUES ('Hari Das', 'hari@example.com', CURRENT_DATE) RETURNING id;
-- 2
UPDATE products SET price = ROUND(price * 1.05, 2) WHERE category = 'home';
-- 3
INSERT INTO products (id, name, category, price, stock) VALUES (5, 'Gel Pen Pack', 'stationery', 5.00, 40)
ON CONFLICT (id) DO UPDATE SET stock = EXCLUDED.stock;
-- 4
ALTER TABLE customers ADD COLUMN last_login TIMESTAMPTZ;
```

## Common mistakes

| Mistake | Fix |
| --- | --- |
| `UPDATE`/`DELETE` without `WHERE` | SELECT first; use a transaction |
| `FLOAT` for money | `NUMERIC(p,s)` or integer cents |
| No constraints ("the app validates it") | Put rules in the database too |
| `ON DELETE CASCADE` everywhere | Choose per relationship |
| One `INSERT` per row in a loop | Multi-row insert or `COPY` |
| Check-then-insert race conditions | `ON CONFLICT` |
| Storing local times without zones | `TIMESTAMPTZ` in UTC |

## Key takeaways

- **DDL** shapes the tables; **DML** changes the rows.
- Pick correct types (`NUMERIC` for money, `TIMESTAMPTZ` for time) and enforce rules with **constraints**.
- `INSERT … RETURNING`, multi-row inserts and **`ON CONFLICT`** upserts are the everyday tools.
- Treat `UPDATE`/`DELETE` as dangerous: preview, wrap in a transaction, check the count.
- `TRUNCATE`/`DROP`/`ALTER` can take heavy locks; plan them on big tables.
