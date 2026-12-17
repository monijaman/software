---
title: Expressions, Dates, Strings and JSON
summary: The everyday functions that make SQL useful. CASE, COALESCE and NULLIF, casting, text functions and regular expressions, date and time arithmetic with time zones, numeric functions, JSONB queries, arrays, and generated series.
level: Intermediate
tags: [sql, case, dates, strings, json, jsonb, functions, postgresql]
---

## The big idea

Real data is messy: names with extra spaces, timestamps in different zones, JSON from APIs, missing values. Mastering a **small toolbox of functions** turns messy columns into clean answers, inside the database where it's fastest.

## CASE: if / else in SQL

```sql
SELECT name, price,
       CASE
           WHEN price < 5   THEN 'budget'
           WHEN price < 30  THEN 'standard'
           ELSE 'premium'
       END AS tier
FROM products;

-- Simple form (compare one value)
SELECT id, CASE status WHEN 'paid' THEN 1 WHEN 'shipped' THEN 1 ELSE 0 END AS counts_as_sale FROM orders;

-- Conditional aggregation / pivot
SELECT customer_id,
       SUM(CASE WHEN status = 'paid'      THEN 1 ELSE 0 END) AS paid,
       SUM(CASE WHEN status = 'cancelled' THEN 1 ELSE 0 END) AS cancelled
FROM orders GROUP BY customer_id;
```

`CASE` checks branches **in order** and returns the first match; no `ELSE` means NULL.

## NULL helpers

```sql
COALESCE(city, 'Unknown')              -- first non-NULL
NULLIF(a, b)                           -- NULL if a = b, else a   (NULLIF(x, 0) prevents divide-by-zero)
GREATEST(a, b, c) / LEAST(a, b, c)     -- max / min across columns (PostgreSQL ignores NULLs)
SELECT total / NULLIF(count, 0) FROM stats;
```

## Casting and types

```sql
SELECT CAST('42' AS INT);              -- standard
SELECT '42'::INT, '2025-06-01'::DATE, 3.7::INT;      -- PostgreSQL shorthand (3.7::INT rounds to 4)
SELECT price::TEXT || ' USD' FROM products;
SELECT '3 days'::INTERVAL;
```

Implicit conversions can **disable indexes** (`WHERE varchar_col = 123` may cast every row). Compare like with like.

## String functions

```sql
SELECT
    UPPER(name), LOWER(name), LENGTH(name),
    TRIM('  hello  '),                          -- 'hello'   (LTRIM / RTRIM / TRIM(BOTH 'x' FROM s))
    SUBSTRING(email FROM 1 FOR 4),              -- or SUBSTR(email, 1, 4)
    LEFT(name, 3), RIGHT(name, 3),
    POSITION('@' IN email),                     -- 6
    SPLIT_PART(email, '@', 2) AS domain,        -- 'example.com'
    REPLACE(name, ' ', '_'),
    LPAD(id::TEXT, 6, '0'),                     -- '000042'
    CONCAT(name, ' <', email, '>'),             -- CONCAT treats NULL as '' ; || returns NULL if any part is NULL
    INITCAP('asha rahman')                      -- 'Asha Rahman'
FROM customers;

SELECT STRING_AGG(name, ', ' ORDER BY name) FROM customers;       -- 'Asha Rahman, Ben Carter, ...'
SELECT REGEXP_REPLACE(phone, '[^0-9]', '', 'g') FROM contacts;    -- keep only digits
SELECT name FROM customers WHERE email ~* '^[a-z]+@example\.com$';   -- regex match (case-insensitive)
```

| Task | Function |
| --- | --- |
| Case-insensitive compare | `LOWER(a) = LOWER(b)` (and an index on `LOWER(col)`) or the `citext` type |
| Fuzzy search | `pg_trgm` extension: `similarity()`, `LIKE '%x%'` with a GIN trigram index |
| Full-text search | `to_tsvector('english', body) @@ plainto_tsquery('english', 'wireless mouse')` |

## Numeric functions

```sql
SELECT ROUND(19.987, 2),        -- 19.99
       CEIL(4.1), FLOOR(4.9),   -- 5, 4
       ABS(-3), MOD(10, 3),     -- 3, 1
       POWER(2, 10), SQRT(81),
       10 / 4,                  -- 2   (integer division!)
       10 / 4.0,                -- 2.5
       10::NUMERIC / 4;         -- 2.5
```

> ⚠️ **Integer division** truncates (`1/2 = 0`). Cast one side to `NUMERIC` when you want decimals. Percentages: `100.0 * part / total`.

## Dates and times

```sql
SELECT now(),                          -- timestamp with time zone (start of transaction)
       CURRENT_DATE,                   -- date only
       CURRENT_TIMESTAMP,
       clock_timestamp();              -- real current time, changes within a statement

-- Arithmetic
SELECT CURRENT_DATE + 7;                              -- a week from now
SELECT now() - INTERVAL '30 days';
SELECT '2025-12-25'::date - '2025-06-01'::date;       -- 207 (days)
SELECT AGE('2025-12-25', '1990-03-14');               -- 35 years 9 mons 11 days

-- Extract parts
SELECT EXTRACT(YEAR FROM ordered_at), EXTRACT(DOW FROM ordered_at),   -- 0 = Sunday
       DATE_PART('month', ordered_at) FROM orders;

-- Truncate to a period: the key to "per month" reports
SELECT date_trunc('month', ordered_at) AS month, COUNT(*) FROM orders GROUP BY 1 ORDER BY 1;

-- Format
SELECT TO_CHAR(ordered_at, 'YYYY-MM-DD HH24:MI'), TO_CHAR(1234567.5, 'FM999,999,999.00');
SELECT TO_DATE('25/12/2025', 'DD/MM/YYYY'), TO_TIMESTAMP('2025-06-01 10:15', 'YYYY-MM-DD HH24:MI');
```

### Filtering by date range: the index-friendly way

```sql
-- ❌ Wraps the column in a function: can't use a plain index on ordered_at
WHERE EXTRACT(YEAR FROM ordered_at) = 2025 AND EXTRACT(MONTH FROM ordered_at) = 6

-- ✅ Half-open range: sargable, and correct for timestamps
WHERE ordered_at >= '2025-06-01' AND ordered_at < '2025-07-01'
```

Use `>= start AND < next_start`. **`BETWEEN` is inclusive on both ends**, so `BETWEEN '2025-06-01' AND '2025-06-30'` silently drops everything after midnight on June 30.

### Time zones

| Type | Stores | Use for |
| --- | --- | --- |
| `TIMESTAMPTZ` | An absolute instant (UTC internally), shown in the session's zone | **Events** (orders, logins, logs) |
| `TIMESTAMP` | A wall-clock reading with no zone | Rare: recurring local times like "opens 09:00" |
| `DATE` / `TIME` | Calendar date / time of day | Birthdays, schedules |

```sql
SELECT ordered_at AT TIME ZONE 'Asia/Dhaka' FROM orders;       -- convert for display
SET TIME ZONE 'UTC';
-- Per local day reporting: date_trunc('day', ordered_at AT TIME ZONE 'Asia/Dhaka')
```

Store UTC, convert at the edges (display).

### Generating calendars

```sql
-- Revenue per day, including days with NO orders
SELECT d::date AS day, COALESCE(SUM(t.total), 0) AS revenue
FROM generate_series('2025-06-01'::date, '2025-06-30'::date, '1 day') AS d
LEFT JOIN order_totals_with_dates t ON t.ordered_at::date = d::date
GROUP BY d ORDER BY d;
```

Joining against a generated series is how you avoid "missing days" gaps in charts.

## JSON and JSONB (PostgreSQL)

Use `JSONB` (binary, indexable) rather than `JSON`.

```sql
CREATE TABLE events (
    id         BIGSERIAL PRIMARY KEY,
    kind       TEXT NOT NULL,
    payload    JSONB NOT NULL,
    created_at TIMESTAMPTZ DEFAULT now()
);

INSERT INTO events (kind, payload) VALUES
 ('signup',   '{"user": {"id": 1, "email": "a@x.com"}, "plan": "pro", "tags": ["beta", "eu"]}'),
 ('purchase', '{"user": {"id": 1}, "amount": 49.5, "items": [{"sku": "A1", "qty": 2}, {"sku": "B2", "qty": 1}]}');
```

```sql
SELECT payload -> 'user'              AS user_obj,        -- JSON (keeps quotes)
       payload -> 'user' ->> 'email'  AS email,           -- ->> returns TEXT
       payload #>> '{user,id}'        AS user_id_text,    -- path operator
       (payload ->> 'amount')::numeric AS amount,
       payload -> 'tags' ->> 0        AS first_tag        -- array index
FROM events;

-- Filter
SELECT * FROM events WHERE payload @> '{"plan": "pro"}';          -- containment (uses a GIN index)
SELECT * FROM events WHERE payload ? 'amount';                    -- key exists
SELECT * FROM events WHERE payload -> 'tags' ? 'beta';            -- array contains element

-- Explode arrays into rows
SELECT e.id, item ->> 'sku' AS sku, (item ->> 'qty')::int AS qty
FROM events e, jsonb_array_elements(e.payload -> 'items') AS item
WHERE e.kind = 'purchase';

-- Build and modify JSON
SELECT jsonb_build_object('id', id, 'name', name) FROM customers;
SELECT jsonb_agg(jsonb_build_object('sku', sku, 'qty', qty)) FROM line_items GROUP BY order_id;
UPDATE events SET payload = jsonb_set(payload, '{plan}', '"enterprise"') WHERE id = 1;
UPDATE events SET payload = payload - 'tags';                      -- remove a key

CREATE INDEX idx_events_payload ON events USING GIN (payload);     -- fast @>, ?
CREATE INDEX idx_events_plan ON events ((payload ->> 'plan'));     -- index one extracted field
```

> 💡 JSONB is great for **flexible, rarely-joined attributes** (webhook payloads, settings). Keep **core, relational data** (IDs, money, status you filter and join on) in real columns with constraints.

(MySQL: `JSON_EXTRACT`, `->`, `->>`; SQL Server: `JSON_VALUE`, `OPENJSON`.)

## Arrays (PostgreSQL)

```sql
SELECT ARRAY[1, 2, 3], ARRAY['a','b'] || 'c';
SELECT * FROM posts WHERE tags @> ARRAY['sql'];            -- contains
SELECT * FROM posts WHERE 'sql' = ANY(tags);
SELECT unnest(ARRAY[10, 20, 30]);                          -- array → rows
SELECT ARRAY_AGG(name ORDER BY name) FROM customers;       -- rows → array
```

## Useful extras

```sql
SELECT gen_random_uuid();                              -- UUID v4 (built in since PG 13)
SELECT md5('text'), encode(sha256('text'::bytea), 'hex');
SELECT COUNT(*) FROM orders TABLESAMPLE SYSTEM (10);   -- estimate on a ~10% sample
SELECT * FROM orders ORDER BY random() LIMIT 5;        -- random rows (slow on big tables)
SELECT current_user, current_database(), version();
```

## Practice

1. Label each product `cheap` (< 10), `mid` (10 to 50), `premium` (> 50) and count per label.
2. Orders per month for 2025, including months with zero orders.
3. Extract the domain from each customer's email and count customers per domain.
4. From `events`, list each purchased `sku` with its total quantity.

```sql
-- 1
SELECT CASE WHEN price < 10 THEN 'cheap' WHEN price <= 50 THEN 'mid' ELSE 'premium' END AS label, COUNT(*)
FROM products GROUP BY 1;
-- 2
SELECT m::date AS month, COUNT(o.id) FROM generate_series('2025-01-01'::date, '2025-12-01', '1 month') m
LEFT JOIN orders o ON date_trunc('month', o.ordered_at) = m GROUP BY m ORDER BY m;
-- 3
SELECT SPLIT_PART(email, '@', 2) AS domain, COUNT(*) FROM customers GROUP BY 1;
-- 4
SELECT item ->> 'sku' AS sku, SUM((item ->> 'qty')::int) FROM events, jsonb_array_elements(payload -> 'items') item
WHERE kind = 'purchase' GROUP BY 1;
```

## Common mistakes

| Mistake | Fix |
| --- | --- |
| `BETWEEN` for timestamp ranges | `>= start AND < end` |
| Wrapping indexed columns in functions in `WHERE` | Compare the raw column, or create an expression index |
| `TIMESTAMP` without zone for real events | `TIMESTAMPTZ`, store UTC |
| Integer division | Cast to `NUMERIC` |
| Concatenating with `\|\|` when a part may be NULL | `CONCAT` or `COALESCE` |
| Storing everything as JSONB | Real columns for relational data |
| `ORDER BY random()` on millions of rows | `TABLESAMPLE` or a keyed approach |

## Key takeaways

- **CASE**, **COALESCE** and **NULLIF** handle logic and missing data.
- Use **half-open date ranges**, `date_trunc` for periods, and **`TIMESTAMPTZ`** stored in UTC.
- Text and regex functions clean data; trigram and full-text indexes make searching fast.
- **JSONB** with `->`, `->>`, `@>` and GIN indexes is great for flexible attributes; keep relational facts in columns.
- Join against **`generate_series`** to avoid missing periods.
