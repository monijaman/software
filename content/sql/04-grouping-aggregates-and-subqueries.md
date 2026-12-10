---
title: Grouping, Aggregates and Subqueries
summary: Summarise data with COUNT, SUM, AVG, MIN, MAX, GROUP BY and HAVING; write subqueries in SELECT, FROM and WHERE; use EXISTS, ANY and ALL; combine results with UNION, INTERSECT and EXCEPT.
level: Beginner
tags: [sql, group-by, having, aggregate, subquery, exists, union]
---

## The big idea

So far each query returned individual rows. **Aggregates** collapse many rows into one answer: *how many orders? what's the total revenue? the average price per category?* **Subqueries** let one query use the result of another.

> 📊 Rows are like individual receipts. `GROUP BY` sorts the receipts into piles (one per customer), and aggregates add up each pile.

## Aggregate functions

```sql
SELECT
    COUNT(*)            AS products,         -- number of rows
    COUNT(DISTINCT category) AS categories,
    SUM(stock)          AS units_in_stock,
    AVG(price)          AS avg_price,
    MIN(price)          AS cheapest,
    MAX(price)          AS priciest
FROM products;
```

| Function | Returns | NULL handling |
| --- | --- | --- |
| `COUNT(*)` | Number of rows | Counts all rows |
| `COUNT(col)` | Non-NULL values in `col` | Ignores NULLs |
| `COUNT(DISTINCT col)` | Distinct non-NULL values | Ignores NULLs |
| `SUM`, `AVG`, `MIN`, `MAX` | The usual | Ignore NULLs; return NULL if there are no values |
| `STRING_AGG(col, ', ')` | Values joined into text | Ignores NULLs |
| `ARRAY_AGG(col)` | Array of values | Keeps NULLs |

## GROUP BY: one result row per group

```sql
SELECT category, COUNT(*) AS products, ROUND(AVG(price), 2) AS avg_price
FROM products
GROUP BY category
ORDER BY products DESC;
```

| category | products | avg_price |
| --- | --- | --- |
| electronics | 3 | 38.83 |
| stationery | 2 | 4.13 |
| home | 2 | 23.45 |

**The golden rule:** every column in `SELECT` must either be **in `GROUP BY`** or **inside an aggregate**. Otherwise the database can't know which value to show for the pile.

```sql
SELECT category, name, COUNT(*) FROM products GROUP BY category;   -- ❌ which 'name' for a whole category?
```

Group by several columns:

```sql
SELECT customer_id, status, COUNT(*) AS orders
FROM orders
GROUP BY customer_id, status
ORDER BY customer_id, status;
```

Revenue per order (joins + grouping):

```sql
SELECT o.id, SUM(oi.quantity * oi.unit_price) AS order_total
FROM orders o
JOIN order_items oi ON oi.order_id = o.id
GROUP BY o.id
ORDER BY o.id;
```

## WHERE vs HAVING

| | `WHERE` | `HAVING` |
| --- | --- | --- |
| Filters | **Rows**, before grouping | **Groups**, after aggregation |
| Can use aggregates? | ❌ | ✅ |

```sql
-- Customers who spent more than 50 on non-cancelled orders
SELECT c.name, SUM(oi.quantity * oi.unit_price) AS spent
FROM customers c
JOIN orders o       ON o.customer_id = c.id
JOIN order_items oi ON oi.order_id   = o.id
WHERE o.status <> 'cancelled'            -- row filter FIRST (cheaper: fewer rows to group)
GROUP BY c.id, c.name
HAVING SUM(oi.quantity * oi.unit_price) > 50      -- group filter AFTER
ORDER BY spent DESC;
```

Put as much filtering as possible in `WHERE`; keep `HAVING` for conditions that need the aggregate.

### FILTER: conditional aggregates

```sql
SELECT
    COUNT(*)                                   AS total_orders,
    COUNT(*) FILTER (WHERE status = 'paid')    AS paid,
    COUNT(*) FILTER (WHERE status = 'cancelled') AS cancelled
FROM orders;

-- Portable alternative (works everywhere):
SELECT SUM(CASE WHEN status = 'paid' THEN 1 ELSE 0 END) AS paid FROM orders;
```

## Subqueries

A **subquery** is a `SELECT` inside another statement, in parentheses.

### 1. Scalar subquery (returns one value)

```sql
SELECT name, price
FROM products
WHERE price > (SELECT AVG(price) FROM products);              -- above-average products

SELECT name, price, price - (SELECT AVG(price) FROM products) AS vs_average FROM products;
```

### 2. List subquery (`IN`)

```sql
SELECT name FROM customers
WHERE id IN (SELECT customer_id FROM orders WHERE status = 'paid');
```

### 3. Derived table (subquery in `FROM`)

```sql
SELECT category, avg_price
FROM (SELECT category, AVG(price) AS avg_price FROM products GROUP BY category) AS t
WHERE avg_price > 10;                                          -- filtering on an aggregate result, like HAVING
```

### 4. Correlated subquery (refers to the outer row)

```sql
-- Each product's price vs the average of ITS OWN category
SELECT p.name, p.price,
       (SELECT AVG(p2.price) FROM products p2 WHERE p2.category = p.category) AS category_avg
FROM products p;
```

A correlated subquery conceptually runs **once per outer row**, so it can be slow. Joins or window functions (next lesson) often do the same work in one pass.

## EXISTS, ANY and ALL

```sql
-- EXISTS: "is there at least one matching row?" (stops at the first match)
SELECT c.name FROM customers c
WHERE EXISTS (SELECT 1 FROM orders o WHERE o.customer_id = c.id AND o.status = 'paid');

SELECT c.name FROM customers c
WHERE NOT EXISTS (SELECT 1 FROM orders o WHERE o.customer_id = c.id);       -- never ordered

-- ANY / ALL compare to a set
SELECT name, price FROM products WHERE price > ALL (SELECT price FROM products WHERE category = 'stationery');
SELECT name, price FROM products WHERE price = ANY (SELECT unit_price FROM order_items);
```

| Prefer | When |
| --- | --- |
| `JOIN` | You need columns from both tables |
| `EXISTS` | You only need to know whether a match exists (no duplicates produced) |
| `IN (subquery)` | Small, simple lists |
| `NOT EXISTS` | Safe "doesn't have" checks (NULL-proof, unlike `NOT IN`) |

## Combining result sets: UNION, INTERSECT, EXCEPT

```sql
-- Stack two result sets (same number of columns and compatible types)
SELECT city FROM customers WHERE city IS NOT NULL
UNION                                    -- removes duplicates (sorts/hashes)
SELECT 'Warehouse Hub';

SELECT name, 'product'  AS kind FROM products
UNION ALL                                -- keeps duplicates: faster; use when you know there are none or want them
SELECT name, 'customer' AS kind FROM customers;

SELECT customer_id FROM orders WHERE status = 'paid'
INTERSECT                                -- in BOTH
SELECT customer_id FROM orders WHERE status = 'shipped';

SELECT id FROM customers
EXCEPT                                   -- in the first but not the second (Oracle: MINUS)
SELECT customer_id FROM orders;
```

| Operator | Result |
| --- | --- |
| `UNION` | A or B, distinct |
| `UNION ALL` | A and B stacked, with duplicates |
| `INTERSECT` | Rows in both |
| `EXCEPT` | Rows in A not in B |

## Putting it together: a sales summary

```sql
SELECT
    p.category,
    COUNT(DISTINCT o.id)                   AS orders,
    SUM(oi.quantity)                       AS units,
    SUM(oi.quantity * oi.unit_price)       AS revenue,
    ROUND(100.0 * SUM(oi.quantity * oi.unit_price)
          / SUM(SUM(oi.quantity * oi.unit_price)) OVER (), 1) AS pct_of_total      -- window fn: next lesson
FROM order_items oi
JOIN orders o   ON o.id = oi.order_id AND o.status IN ('paid','shipped')
JOIN products p ON p.id = oi.product_id
GROUP BY p.category
ORDER BY revenue DESC;
```

## Practice

1. Number of orders per status.
2. Categories whose average price is above 10.
3. Customers who have **both** a paid and a cancelled order.
4. The most expensive product in each category (hint: correlated subquery or join to a grouped subquery).

```sql
-- 1
SELECT status, COUNT(*) FROM orders GROUP BY status;
-- 2
SELECT category FROM products GROUP BY category HAVING AVG(price) > 10;
-- 3
SELECT customer_id FROM orders WHERE status = 'paid'
INTERSECT SELECT customer_id FROM orders WHERE status = 'cancelled';
-- 4
SELECT p.* FROM products p
WHERE p.price = (SELECT MAX(price) FROM products WHERE category = p.category);
```

## Common mistakes

| Mistake | Fix |
| --- | --- |
| Selecting a non-grouped column | Add to `GROUP BY` or aggregate it |
| Aggregate in `WHERE` | Use `HAVING` (or a subquery) |
| `COUNT(col)` when you meant all rows | `COUNT(*)` |
| `AVG` of integers truncating in some databases | Cast: `AVG(x::numeric)` or `1.0 * x` |
| `NOT IN` with a NULL-containing subquery | `NOT EXISTS` |
| `UNION` when `UNION ALL` is fine | `UNION ALL` is cheaper |
| Subquery returning several rows where one is expected | Add `LIMIT 1`/aggregate, or fix the logic |

## Key takeaways

- **Aggregates** summarise; **GROUP BY** defines the piles; every selected column is grouped or aggregated.
- **WHERE** filters rows before grouping; **HAVING** filters groups after.
- Subqueries can be scalar, `IN` lists, derived tables or **correlated**; prefer `EXISTS`/`NOT EXISTS` for presence checks.
- `UNION ALL`, `INTERSECT` and `EXCEPT` combine result sets.
