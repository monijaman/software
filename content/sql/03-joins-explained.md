---
title: SQL Joins Explained
summary: Combine tables with INNER, LEFT, RIGHT, FULL and CROSS joins, self joins and many-to-many joins. Learn the row-multiplication trap, anti-joins, join conditions vs filters, and join order with practical shop queries.
level: Beginner
tags: [sql, joins, left-join, inner-join, self-join, anti-join]
---

## The big idea

Good schemas **split data into tables** (customers, orders, products) so nothing is stored twice. A **join** stitches related rows back together, matching on keys: `orders.customer_id = customers.id`.

> 🪪 Picture two guest lists at a wedding. A join matches people who appear on both (or keeps everyone from one list even without a match).

## The join types at a glance

```mermaid
flowchart TB
    subgraph IJ["INNER JOIN: only matches"]
      A1((A)) --- B1((B))
    end
    subgraph LJ["LEFT JOIN: all of A + matches from B"]
      A2((A ✔ all)) --- B2((B))
    end
    subgraph FJ["FULL JOIN: everything from both"]
      A3((A ✔ all)) --- B3((B ✔ all))
    end
```

| Join | Keeps | Unmatched rows |
| --- | --- | --- |
| `INNER JOIN` | Rows with a match on **both** sides | Dropped |
| `LEFT JOIN` | **All** left rows + matches | Right columns become NULL |
| `RIGHT JOIN` | All right rows + matches | Left columns become NULL (rarely used: swap the tables and use LEFT) |
| `FULL JOIN` | All rows from both | NULLs on whichever side is missing |
| `CROSS JOIN` | Every left row × every right row | No condition at all |

## INNER JOIN

```sql
SELECT o.id AS order_id, c.name, o.status, o.ordered_at
FROM orders AS o
INNER JOIN customers AS c ON c.id = o.customer_id        -- INNER keyword is optional: JOIN
ORDER BY o.id;
```

| order_id | name | status | ordered_at |
| --- | --- | --- | --- |
| 1 | Asha Rahman | paid | 2025-06-01 |
| 2 | Asha Rahman | shipped | 2025-06-20 |
| 3 | Ben Carter | paid | 2025-06-03 |
| 4 | Chen Wei | cancelled | 2025-06-05 |
| 5 | Chen Wei | paid | 2025-07-02 |
| 6 | Emre Yilmaz | pending | 2025-07-04 |

Dana and Fatima don't appear: **they have no orders**, so no match.

Use **aliases** (`o`, `c`) and prefix every column (`o.id`) so it's obvious where each comes from and ambiguity errors disappear.

## LEFT JOIN: keep everyone on the left

```sql
SELECT c.name, COUNT(o.id) AS orders
FROM customers c
LEFT JOIN orders o ON o.customer_id = c.id
GROUP BY c.id, c.name
ORDER BY orders DESC, c.name;
```

| name | orders |
| --- | --- |
| Asha Rahman | 2 |
| Chen Wei | 2 |
| Ben Carter | 1 |
| Emre Yilmaz | 1 |
| Dana Ortiz | 0 |
| Fatima Khan | 0 |

`COUNT(o.id)` counts non-NULL order IDs, so customers with no orders correctly show **0**. (`COUNT(*)` would wrongly show 1.)

### Anti-join: "find rows with NO match"

```sql
-- Customers who have never ordered
SELECT c.id, c.name
FROM customers c
LEFT JOIN orders o ON o.customer_id = c.id
WHERE o.id IS NULL;                                  -- the unmatched ones have NULLs on the right

-- Equivalent and often clearer:
SELECT c.id, c.name FROM customers c
WHERE NOT EXISTS (SELECT 1 FROM orders o WHERE o.customer_id = c.id);
```

> ⚠️ Avoid `NOT IN (subquery)` for this: if the subquery returns even one NULL, the whole thing returns **no rows**. Prefer `NOT EXISTS`.

## ON vs WHERE in a LEFT JOIN

This trips up almost everyone:

```sql
-- Goal: every customer, with their PAID orders only (customers with none still shown)

-- ✅ Filter in ON: unmatched customers are kept
SELECT c.name, o.id
FROM customers c
LEFT JOIN orders o ON o.customer_id = c.id AND o.status = 'paid';

-- ❌ Filter in WHERE: customers without paid orders vanish
SELECT c.name, o.id
FROM customers c
LEFT JOIN orders o ON o.customer_id = c.id
WHERE o.status = 'paid';          -- NULL status fails the test → behaves like an INNER JOIN
```

Rule: conditions about the **optional (right) side** go in `ON`; conditions about the **kept (left) side** go in `WHERE`.

## Joining three or more tables

```sql
-- What did each customer buy?
SELECT c.name, o.id AS order_id, p.name AS product, oi.quantity, oi.unit_price,
       oi.quantity * oi.unit_price AS line_total
FROM customers c
JOIN orders o       ON o.customer_id = c.id
JOIN order_items oi ON oi.order_id   = o.id
JOIN products p     ON p.id          = oi.product_id
WHERE o.status <> 'cancelled'
ORDER BY c.name, o.id;
```

`order_items` is a **junction table** that turns the many-to-many relationship (orders ↔ products) into two one-to-many links.

## The row-multiplication trap

A join returns **one row per matching pair**. Joining a "one" to a "many" repeats the "one" side, and **aggregating afterwards double-counts**.

```sql
-- Imagine orders had a shipping_fee column. An order with 3 items becomes 3 rows after the join,
-- so its fee is repeated 3 times.
SELECT SUM(o.shipping_fee) FROM orders o JOIN order_items oi ON oi.order_id = o.id;   -- ❌ counts the fee once per item
```

Safer approaches: aggregate **before** joining, or aggregate in a subquery:

```sql
SELECT c.name, t.items_bought
FROM customers c
JOIN (SELECT o.customer_id, SUM(oi.quantity) AS items_bought
      FROM orders o JOIN order_items oi ON oi.order_id = o.id
      GROUP BY o.customer_id) t ON t.customer_id = c.id;
```

Always sanity-check: *"Is this join one-to-one, one-to-many or many-to-many?"* before you `SUM`.

## FULL JOIN and CROSS JOIN

```sql
-- Compare two lists and see what's only in one: e.g. products never ordered AND order lines with deleted products
SELECT p.name, oi.order_id
FROM products p
FULL JOIN order_items oi ON oi.product_id = p.id
WHERE p.id IS NULL OR oi.order_id IS NULL;

-- CROSS JOIN: all combinations (e.g. generate a size × colour grid, or a calendar × store grid)
SELECT s.size, c.colour FROM (VALUES ('S'),('M'),('L')) s(size)
CROSS JOIN (VALUES ('red'),('blue')) c(colour);        -- 6 rows
```

An accidental missing join condition creates an unintended CROSS JOIN: 1,000 × 1,000 = **1,000,000 rows**.

## Self join: a table joined to itself

Great for hierarchies and comparisons within one table.

```sql
CREATE TABLE employees (id INT PRIMARY KEY, name TEXT, manager_id INT REFERENCES employees(id));

SELECT e.name AS employee, m.name AS manager
FROM employees e
LEFT JOIN employees m ON m.id = e.manager_id;          -- LEFT so the CEO (no manager) is kept

-- Pairs of customers in the same city (a.id < b.id avoids duplicates and self-pairs)
SELECT a.name, b.name, a.city
FROM customers a
JOIN customers b ON a.city = b.city AND a.id < b.id;
```

## USING, NATURAL and non-equi joins

```sql
SELECT * FROM orders JOIN customers ON orders.customer_id = customers.id;
SELECT * FROM a JOIN b USING (customer_id);            -- when both columns have the SAME name; output has one copy
-- Avoid NATURAL JOIN: it silently joins on every same-named column and breaks when columns are added.

-- Non-equi join: match on ranges
SELECT o.id, t.label
FROM orders o
JOIN shipping_tiers t ON o.total BETWEEN t.min_total AND t.max_total;
```

## LATERAL: a join that can look at the left row

```sql
-- Each customer's 2 most recent orders
SELECT c.name, recent.id, recent.ordered_at
FROM customers c
CROSS JOIN LATERAL (
    SELECT o.id, o.ordered_at FROM orders o
    WHERE o.customer_id = c.id
    ORDER BY o.ordered_at DESC LIMIT 2
) recent;
```

(SQL Server: `CROSS APPLY`.) LATERAL is the clean way to write "top N per group" when N is small.

## How the database joins (and why indexes matter)

| Algorithm | Used when |
| --- | --- |
| **Nested loop** | Small outer side, **index** on the inner join column |
| **Hash join** | Larger, unsorted inputs; builds a hash table of the smaller side |
| **Merge join** | Both inputs already sorted on the join key |

**Index the foreign-key columns** (`orders.customer_id`, `order_items.product_id`). PostgreSQL does **not** do this automatically for foreign keys; unindexed joins and cascading deletes get slow as tables grow.

## Practice

1. List products never ordered.
2. Total quantity sold per product name (including products with 0).
3. Customers in Dhaka with their order count.

```sql
-- 1
SELECT p.name FROM products p LEFT JOIN order_items oi ON oi.product_id = p.id WHERE oi.product_id IS NULL;
-- 2
SELECT p.name, COALESCE(SUM(oi.quantity), 0) AS sold
FROM products p LEFT JOIN order_items oi ON oi.product_id = p.id GROUP BY p.id, p.name ORDER BY sold DESC;
-- 3
SELECT c.name, COUNT(o.id) AS orders FROM customers c LEFT JOIN orders o ON o.customer_id = c.id
WHERE c.city = 'Dhaka' GROUP BY c.id, c.name;
```

## Common mistakes

| Mistake | Fix |
| --- | --- |
| INNER JOIN when you wanted "include those with none" | LEFT JOIN |
| Filtering the right table in `WHERE` after a LEFT JOIN | Put it in `ON` |
| `COUNT(*)` after LEFT JOIN | `COUNT(right_table.id)` |
| Summing across a one-to-many join | Aggregate first, then join |
| Missing join condition (accidental cross join) | Check row counts; review `ON` |
| `NOT IN (subquery)` with NULLs | `NOT EXISTS` |
| No index on foreign keys | Index the join columns |

## Key takeaways

- **INNER** = matches only; **LEFT** = keep all left rows; **FULL** = keep both sides; **CROSS** = every combination.
- Find "missing" things with a **LEFT JOIN … WHERE right.id IS NULL** or `NOT EXISTS`.
- Conditions on the optional side belong in `ON`, not `WHERE`.
- Watch for **row multiplication** before aggregating.
- Alias tables, prefix columns, and **index your join keys**.
