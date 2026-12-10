---
title: Your First SQL Queries
summary: Start from zero. Meet tables, rows and columns, set up the shop practice database, and write SELECT queries with WHERE, ORDER BY, LIMIT, DISTINCT, LIKE, IN, BETWEEN and NULL handling.
level: Beginner
tags: [sql, select, where, order-by, null, postgresql]
---

## The big idea

A **database** is a set of **tables**. A table is like a spreadsheet: **columns** define what you store (name, price), **rows** are the individual records. **SQL** (Structured Query Language) is how you **ask questions** of those tables.

> 🗣️ SQL is **declarative**: you describe *what* you want ("customers from Dhaka, newest first"), not *how* to loop and filter. The database decides the best way to fetch it.

All examples in this course use **PostgreSQL** (the notes call out MySQL and SQL Server differences where they matter). The SQL itself is 90% portable.

## The practice database: a small online shop

Run this once in any PostgreSQL (a free local install, Docker, or an online sandbox). Every lesson reuses it.

```sql
CREATE TABLE customers (
    id          SERIAL PRIMARY KEY,
    name        TEXT NOT NULL,
    email       TEXT UNIQUE NOT NULL,
    city        TEXT,
    created_at  DATE NOT NULL
);

CREATE TABLE products (
    id          SERIAL PRIMARY KEY,
    name        TEXT NOT NULL,
    category    TEXT NOT NULL,
    price       NUMERIC(10,2) NOT NULL CHECK (price >= 0),
    stock       INT NOT NULL DEFAULT 0
);

CREATE TABLE orders (
    id          SERIAL PRIMARY KEY,
    customer_id INT NOT NULL REFERENCES customers(id),
    status      TEXT NOT NULL DEFAULT 'pending',   -- pending, paid, shipped, cancelled
    ordered_at  TIMESTAMP NOT NULL DEFAULT now()
);

CREATE TABLE order_items (
    order_id    INT NOT NULL REFERENCES orders(id),
    product_id  INT NOT NULL REFERENCES products(id),
    quantity    INT NOT NULL CHECK (quantity > 0),
    unit_price  NUMERIC(10,2) NOT NULL,
    PRIMARY KEY (order_id, product_id)
);

INSERT INTO customers (name, email, city, created_at) VALUES
 ('Asha Rahman',  'asha@example.com',  'Dhaka',      '2025-01-10'),
 ('Ben Carter',   'ben@example.com',   'London',     '2025-02-14'),
 ('Chen Wei',     'chen@example.com',  'Singapore',  '2025-03-02'),
 ('Dana Ortiz',   'dana@example.com',  NULL,         '2025-03-20'),
 ('Emre Yilmaz',  'emre@example.com',  'Istanbul',   '2025-04-05'),
 ('Fatima Khan',  'fatima@example.com','Dhaka',      '2025-05-11');

INSERT INTO products (name, category, price, stock) VALUES
 ('Wireless Mouse',   'electronics', 19.99, 120),
 ('Mechanical Keyboard','electronics', 89.00, 45),
 ('USB-C Cable',      'electronics',  7.50, 300),
 ('Notebook A5',      'stationery',   3.25, 500),
 ('Gel Pen Pack',     'stationery',   5.00, 0),
 ('Desk Lamp',        'home',        34.90, 60),
 ('Water Bottle',     'home',        12.00, 80);

INSERT INTO orders (customer_id, status, ordered_at) VALUES
 (1, 'paid',      '2025-06-01 10:15'),
 (1, 'shipped',   '2025-06-20 09:00'),
 (2, 'paid',      '2025-06-03 14:30'),
 (3, 'cancelled', '2025-06-05 11:45'),
 (3, 'paid',      '2025-07-02 16:10'),
 (5, 'pending',   '2025-07-04 08:20');

INSERT INTO order_items (order_id, product_id, quantity, unit_price) VALUES
 (1, 1, 1, 19.99), (1, 3, 2, 7.50),
 (2, 2, 1, 89.00),
 (3, 4, 10, 3.25), (3, 5, 2, 5.00),
 (4, 6, 1, 34.90),
 (5, 7, 2, 12.00), (5, 1, 1, 19.99),
 (6, 3, 5, 7.50);
```

```mermaid
erDiagram
    customers ||--o{ orders : places
    orders ||--|{ order_items : contains
    products ||--o{ order_items : "appears in"
    customers {
        int id PK
        text name
        text email
        text city
        date created_at
    }
    products {
        int id PK
        text name
        text category
        numeric price
        int stock
    }
    orders {
        int id PK
        int customer_id FK
        text status
        timestamp ordered_at
    }
    order_items {
        int order_id FK
        int product_id FK
        int quantity
        numeric unit_price
    }
```

Notice **Dana has no city (NULL)** and **order 4 is cancelled**, on purpose; they make later lessons more interesting.

## SELECT: reading data

```sql
SELECT * FROM customers;                         -- every column (fine for exploring, avoid in apps)

SELECT name, city FROM customers;                -- only the columns you need

SELECT name AS customer_name, city AS home_city  -- AS renames the output column (alias)
FROM customers;
```

Result of the second query:

| name | city |
| --- | --- |
| Asha Rahman | Dhaka |
| Ben Carter | London |
| Chen Wei | Singapore |
| Dana Ortiz | *NULL* |
| Emre Yilmaz | Istanbul |
| Fatima Khan | Dhaka |

SQL keywords aren't case-sensitive (`select` = `SELECT`); the convention is UPPERCASE keywords, lowercase identifiers. Statements end with `;`. Comments: `-- one line` and `/* block */`.

### The logical order SQL really runs in

You **write** `SELECT` first, but the database **evaluates** it in a different order. This explains many "why can't I use my alias here?" moments.

```mermaid
flowchart LR
    F["1 FROM<br/>pick tables"] --> W["2 WHERE<br/>filter rows"] --> G["3 GROUP BY<br/>make groups"] --> H["4 HAVING<br/>filter groups"] --> S["5 SELECT<br/>choose columns"] --> D["6 DISTINCT"] --> O["7 ORDER BY<br/>sort"] --> L["8 LIMIT<br/>cut"]
```

## WHERE: filtering rows

```sql
SELECT name, price FROM products WHERE price > 10;
SELECT * FROM products WHERE category = 'electronics';      -- text uses SINGLE quotes
SELECT * FROM products WHERE category = 'electronics' AND price < 50;
SELECT * FROM products WHERE category = 'home' OR stock = 0;
SELECT * FROM products WHERE NOT category = 'home';
```

| Operator | Meaning |
| --- | --- |
| `=`  `<>` (or `!=`) | Equal / not equal |
| `<`  `<=`  `>`  `>=` | Comparisons |
| `AND`  `OR`  `NOT` | Combine conditions (`AND` binds tighter than `OR`: use parentheses!) |
| `BETWEEN a AND b` | Inclusive range |
| `IN (a, b, c)` | Matches any in the list |
| `LIKE` | Pattern match |
| `IS NULL` / `IS NOT NULL` | Test for missing values |

```sql
SELECT * FROM products WHERE price BETWEEN 5 AND 20;           -- 5 <= price <= 20
SELECT * FROM products WHERE category IN ('home', 'stationery');
SELECT * FROM customers WHERE city IN ('Dhaka', 'London');

-- Parentheses change the meaning!
SELECT * FROM products WHERE category = 'home' OR category = 'electronics' AND price > 50;     -- AND first
SELECT * FROM products WHERE (category = 'home' OR category = 'electronics') AND price > 50;
```

### Pattern matching with LIKE

```sql
SELECT * FROM customers WHERE name LIKE 'A%';        -- starts with A      (% = any number of characters)
SELECT * FROM customers WHERE email LIKE '%@example.com';
SELECT * FROM customers WHERE name LIKE '_en%';      -- _ = exactly one character → Ben
SELECT * FROM customers WHERE name ILIKE 'asha%';    -- ILIKE: case-insensitive (PostgreSQL)
```

> ⚠️ `LIKE '%text%'` (leading wildcard) can't use a normal index and is slow on big tables. Use full-text search or trigram indexes for that (see the indexes lesson).

## NULL: "unknown", not zero and not empty

`NULL` means **no value / unknown**. It behaves differently from everything else:

```sql
SELECT * FROM customers WHERE city = NULL;      -- ❌ returns NOTHING (NULL = anything is unknown)
SELECT * FROM customers WHERE city IS NULL;     -- ✅ Dana
SELECT * FROM customers WHERE city IS NOT NULL;
```

| Expression | Result |
| --- | --- |
| `NULL = NULL` | NULL (not true!) |
| `NULL + 5` | NULL |
| `NULL AND FALSE` | FALSE |
| `NULL OR TRUE` | TRUE |
| `COUNT(city)` | Ignores NULLs; `COUNT(*)` counts rows |

SQL uses **three-valued logic** (true, false, unknown). `WHERE` keeps only rows where the condition is **true**: unknown is dropped.

```sql
SELECT * FROM customers WHERE city <> 'Dhaka';
-- Returns Ben, Chen, Emre. NOT Dana! Because NULL <> 'Dhaka' is unknown.
-- To include Dana:
SELECT * FROM customers WHERE city <> 'Dhaka' OR city IS NULL;
-- or the NULL-safe operator:
SELECT * FROM customers WHERE city IS DISTINCT FROM 'Dhaka';
```

`COALESCE(a, b, ...)` returns the first non-NULL value:

```sql
SELECT name, COALESCE(city, 'Unknown') AS city FROM customers;
```

## ORDER BY, LIMIT, OFFSET, DISTINCT

```sql
SELECT name, price FROM products ORDER BY price DESC;             -- highest first (ASC is the default)
SELECT name, category, price FROM products ORDER BY category, price DESC;   -- by category, then price within it
SELECT name, price FROM products ORDER BY price DESC LIMIT 3;     -- top 3 most expensive
SELECT name FROM products ORDER BY id LIMIT 3 OFFSET 3;           -- page 2 of size 3

SELECT DISTINCT city FROM customers;                              -- unique values (NULL appears once)
SELECT DISTINCT category, stock > 0 AS in_stock FROM products;    -- unique combinations
```

Without `ORDER BY`, row order is **not guaranteed**. Never rely on it. `LIMIT` without `ORDER BY` returns an arbitrary few rows.

`NULLS FIRST` / `NULLS LAST` control where NULLs sort: `ORDER BY city NULLS LAST`.

## Expressions and calculated columns

```sql
SELECT name, price, price * 1.15 AS price_with_tax FROM products;
SELECT name, ROUND(price * 1.15, 2) AS price_with_tax FROM products;
SELECT name || ' (' || category || ')' AS label FROM products;    -- string concatenation (PostgreSQL ||)
SELECT name, stock, stock = 0 AS sold_out FROM products;          -- boolean column
```

## Writing readable SQL

```sql
-- ✅ one clause per line, aligned, meaningful aliases
SELECT
    c.name,
    c.city
FROM customers AS c
WHERE c.city IS NOT NULL
  AND c.created_at >= DATE '2025-03-01'
ORDER BY c.created_at DESC
LIMIT 10;
```

## Practice

Try these before peeking at the answers.

1. Names and prices of products costing less than 10.
2. Customers whose name starts with `F`.
3. The three cheapest electronics.
4. Customers with **no** city.
5. Orders that are `paid` or `shipped`, newest first.

```sql
-- 1
SELECT name, price FROM products WHERE price < 10;
-- 2
SELECT * FROM customers WHERE name LIKE 'F%';
-- 3
SELECT name, price FROM products WHERE category = 'electronics' ORDER BY price LIMIT 3;
-- 4
SELECT * FROM customers WHERE city IS NULL;
-- 5
SELECT * FROM orders WHERE status IN ('paid', 'shipped') ORDER BY ordered_at DESC;
```

## Common beginner mistakes

| Mistake | Fix |
| --- | --- |
| Double quotes around text (`"Dhaka"`) | Single quotes for strings; double quotes are for identifiers |
| `= NULL` | `IS NULL` |
| Mixing `AND`/`OR` without parentheses | Add parentheses |
| `SELECT *` in application code | List the columns |
| Expecting a sorted result without `ORDER BY` | Always sort explicitly |
| Using an alias in `WHERE` | Aliases exist only after `SELECT` runs; repeat the expression or use a subquery |

## Key takeaways

- Tables hold rows; **SELECT … FROM … WHERE … ORDER BY … LIMIT** answers most beginner questions.
- SQL evaluates `FROM → WHERE → GROUP BY → HAVING → SELECT → ORDER BY → LIMIT`.
- **NULL** means unknown: use `IS NULL`, `COALESCE`, and remember `WHERE` drops unknown rows.
- Use single quotes for text, parentheses for mixed `AND`/`OR`, and always `ORDER BY` when order matters.
