---
title: CTEs and Window Functions
summary: Write readable multi-step queries with WITH (CTEs) and solve ranking, running totals and comparisons with window functions - ROW_NUMBER, RANK, LAG, LEAD, SUM OVER, frames and PARTITION BY - using the shop dataset.
level: Intermediate
tags: [sql, cte, window-functions, row-number, rank, lag, running-total]
---

## Part 1: CTEs (Common Table Expressions)

### The big idea

Deeply nested subqueries are hard to read. A **CTE** gives a subquery a **name** you define up front with `WITH`, then use like a table. Think of it as writing a query in **labelled steps**.

```sql
WITH order_totals AS (                           -- step 1: total per order
    SELECT o.id AS order_id, o.customer_id, o.status,
           SUM(oi.quantity * oi.unit_price) AS total
    FROM orders o
    JOIN order_items oi ON oi.order_id = o.id
    GROUP BY o.id, o.customer_id, o.status
),
customer_spend AS (                              -- step 2: use step 1
    SELECT customer_id, SUM(total) AS spent, COUNT(*) AS orders
    FROM order_totals
    WHERE status <> 'cancelled'
    GROUP BY customer_id
)
SELECT c.name, cs.spent, cs.orders                -- step 3: the final answer
FROM customer_spend cs
JOIN customers c ON c.id = cs.customer_id
ORDER BY cs.spent DESC;
```

```mermaid
flowchart LR
    A["order_totals<br/>(per order)"] --> B["customer_spend<br/>(per customer)"] --> C["final SELECT<br/>+ customer names"]
```

| Benefit | Detail |
| --- | --- |
| **Readability** | Top-to-bottom steps with meaningful names |
| **Reuse** | Reference the same CTE several times in one query |
| **Debugging** | Run each step separately with `SELECT * FROM step_name` |
| **Data-modifying CTEs** | `WITH moved AS (DELETE ... RETURNING *) INSERT INTO archive SELECT * FROM moved;` (PostgreSQL) |

> PostgreSQL 12+ inlines simple CTEs (no performance penalty). Use `AS MATERIALIZED (...)` to force it to be computed once, or `NOT MATERIALIZED` to allow inlining.

### Recursive CTEs: trees and sequences

```sql
-- Org chart: everyone under manager 1, with their depth
WITH RECURSIVE org AS (
    SELECT id, name, manager_id, 1 AS depth          -- anchor: starting row(s)
    FROM employees WHERE id = 1
    UNION ALL
    SELECT e.id, e.name, e.manager_id, org.depth + 1 -- recursive step: join back to itself
    FROM employees e
    JOIN org ON e.manager_id = org.id
)
SELECT * FROM org ORDER BY depth, name;

-- Generate a number or date series
WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 10)
SELECT * FROM n;
-- PostgreSQL shortcut: SELECT generate_series(1, 10);  /  generate_series('2025-01-01'::date, '2025-01-31', '1 day')
```

Always make sure the recursion **terminates** (a `WHERE` limit or finite data); guard against cycles in graph data with a `depth` limit or a visited-path array.

## Part 2: Window functions

### The big idea

`GROUP BY` **collapses** rows into one per group. A **window function** computes a value *across a set of related rows* but **keeps every row**. You can show each order next to the customer's average, a running total, or a rank.

```mermaid
flowchart LR
    subgraph GB["GROUP BY: rows collapse"]
      direction TB
      G1["3 rows → 1 row"]
    end
    subgraph WF["Window function: rows stay"]
      direction TB
      W1["3 rows → 3 rows<br/>each gets the extra value"]
    end
```

Syntax: `function(...) OVER ( PARTITION BY ... ORDER BY ... frame )`

| Part | Meaning |
| --- | --- |
| `PARTITION BY` | Split rows into independent groups (omit it = one big window) |
| `ORDER BY` | Order inside each partition (needed for ranking and running totals) |
| frame (`ROWS BETWEEN ...`) | Which neighbouring rows the function sees |

### Aggregates as windows

```sql
SELECT id, customer_id, status,
       total,
       SUM(total) OVER ()                         AS grand_total,
       ROUND(100.0 * total / SUM(total) OVER (), 1) AS pct_of_all,
       AVG(total) OVER (PARTITION BY customer_id) AS customer_avg
FROM order_totals;
```

Every order row now also carries the grand total and its customer's average, **without collapsing** anything.

### Ranking functions

```sql
SELECT category, name, price,
       ROW_NUMBER() OVER (PARTITION BY category ORDER BY price DESC) AS row_num,
       RANK()       OVER (PARTITION BY category ORDER BY price DESC) AS rnk,
       DENSE_RANK() OVER (PARTITION BY category ORDER BY price DESC) AS dense_rnk
FROM products;
```

| Function | Ties (two items with price 10) | Example sequence |
| --- | --- | --- |
| `ROW_NUMBER()` | Arbitrary but unique | 1, 2, 3, 4 |
| `RANK()` | Same rank, then **gap** | 1, 2, 2, 4 |
| `DENSE_RANK()` | Same rank, **no gap** | 1, 2, 2, 3 |
| `NTILE(4)` | Splits into 4 equal buckets (quartiles) | 1,1,2,2,3,3,4,4 |
| `PERCENT_RANK()` | Relative position 0 to 1 | |

### Top-N per group (the most common use)

You can't filter on a window function in `WHERE` (windows run after it), so wrap it:

```sql
-- The 2 most expensive products in each category
SELECT *
FROM (
    SELECT category, name, price,
           ROW_NUMBER() OVER (PARTITION BY category ORDER BY price DESC) AS rn
    FROM products
) ranked
WHERE rn <= 2;

-- PostgreSQL alternative: DISTINCT ON (latest order per customer)
SELECT DISTINCT ON (customer_id) customer_id, id, ordered_at
FROM orders
ORDER BY customer_id, ordered_at DESC;
```

### LAG and LEAD: look at neighbouring rows

```sql
SELECT customer_id, id AS order_id, ordered_at,
       LAG(ordered_at)  OVER (PARTITION BY customer_id ORDER BY ordered_at) AS previous_order,
       ordered_at - LAG(ordered_at) OVER (PARTITION BY customer_id ORDER BY ordered_at) AS days_since_last,
       LEAD(id)         OVER (PARTITION BY customer_id ORDER BY ordered_at) AS next_order_id
FROM orders;
```

Perfect for **month-over-month change**, time between events and detecting gaps.

```sql
WITH monthly AS (
    SELECT date_trunc('month', ordered_at) AS month, SUM(total) AS revenue
    FROM order_totals_with_dates GROUP BY 1
)
SELECT month, revenue,
       revenue - LAG(revenue) OVER (ORDER BY month) AS change,
       ROUND(100.0 * (revenue - LAG(revenue) OVER (ORDER BY month)) / NULLIF(LAG(revenue) OVER (ORDER BY month), 0), 1) AS pct_change
FROM monthly;
```

`NULLIF(x, 0)` turns a zero into NULL so you never divide by zero.

### Running totals and moving averages (frames)

```sql
SELECT ordered_at::date AS day, total,
       SUM(total) OVER (ORDER BY ordered_at)                                   AS running_total,
       AVG(total) OVER (ORDER BY ordered_at ROWS BETWEEN 2 PRECEDING AND CURRENT ROW) AS moving_avg_3
FROM order_totals_with_dates
ORDER BY ordered_at;
```

| Frame | Meaning |
| --- | --- |
| `ROWS BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW` | From the start to this row (the default with `ORDER BY` uses `RANGE`, which treats ties as peers) |
| `ROWS BETWEEN 2 PRECEDING AND CURRENT ROW` | This row and the two before |
| `ROWS BETWEEN 1 PRECEDING AND 1 FOLLOWING` | Centered 3-row window |
| `ROWS BETWEEN UNBOUNDED PRECEDING AND UNBOUNDED FOLLOWING` | The whole partition |

Prefer `ROWS` over the default `RANGE` for running totals: with duplicate `ORDER BY` values, `RANGE` includes all tied rows at once.

### FIRST_VALUE, LAST_VALUE, NTH_VALUE

```sql
SELECT name, category, price,
       FIRST_VALUE(name) OVER (PARTITION BY category ORDER BY price DESC) AS priciest_in_category,
       price - MIN(price) OVER (PARTITION BY category)                    AS above_cheapest
FROM products;
-- LAST_VALUE needs an explicit frame to the end, otherwise it just returns the current row:
-- LAST_VALUE(x) OVER (PARTITION BY g ORDER BY y ROWS BETWEEN UNBOUNDED PRECEDING AND UNBOUNDED FOLLOWING)
```

### Named windows

```sql
SELECT name, category, price,
       RANK() OVER w AS rnk,
       AVG(price) OVER w AS avg_so_far
FROM products
WINDOW w AS (PARTITION BY category ORDER BY price DESC);
```

## Window function vs GROUP BY vs subquery

| Need | Best tool |
| --- | --- |
| One row per group (a summary) | `GROUP BY` |
| Detail rows **plus** a group figure | Window function |
| Rank / top-N per group | `ROW_NUMBER` in a subquery or CTE |
| Previous / next row comparison | `LAG` / `LEAD` |
| Running total or moving average | `SUM(...) OVER (ORDER BY ...)` |
| Percent of total | `x / SUM(x) OVER ()` |

## Performance notes

- A window with `PARTITION BY a ORDER BY b` benefits from an **index on `(a, b)`**.
- Several windows with the **same** `PARTITION BY` / `ORDER BY` share one sort; different ones cost an extra sort each.
- Filter rows **before** the window (in `WHERE` or a CTE) to shrink the work.

## Practice

1. Rank customers by total spend (non-cancelled).
2. For each customer, show each order and the previous order's date.
3. Show each product's price as a percentage of its category's total price.

```sql
-- 1
WITH spend AS (
  SELECT customer_id, SUM(total) AS spent FROM order_totals WHERE status <> 'cancelled' GROUP BY customer_id)
SELECT c.name, s.spent, DENSE_RANK() OVER (ORDER BY s.spent DESC) AS rank
FROM spend s JOIN customers c ON c.id = s.customer_id;
-- 2
SELECT customer_id, id, ordered_at, LAG(ordered_at) OVER (PARTITION BY customer_id ORDER BY ordered_at) AS previous
FROM orders;
-- 3
SELECT name, category, price, ROUND(100.0 * price / SUM(price) OVER (PARTITION BY category), 1) AS pct
FROM products;
```

## Common mistakes

| Mistake | Fix |
| --- | --- |
| Filtering a window result in `WHERE` | Wrap in a subquery or CTE |
| `LAST_VALUE` returns the current row | Specify the full frame |
| `RANK` when you need exactly N rows | `ROW_NUMBER` |
| Running total with ties giving odd jumps | `ROWS BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW` |
| Forgetting `PARTITION BY` | The window covers the entire table |
| Dividing by a possibly-zero window value | `NULLIF` |
| A giant 10-CTE query nobody can read | Break into views or intermediate tables, name steps well |

## Key takeaways

- **CTEs** (`WITH`) turn tangled subqueries into named, readable steps; **recursive CTEs** walk hierarchies.
- **Window functions** add per-group or running values **without collapsing rows**.
- Learn the set: `ROW_NUMBER/RANK/DENSE_RANK`, `LAG/LEAD`, `SUM/AVG OVER`, `FIRST_VALUE`, and frames.
- Top-N per group = rank in a subquery, then filter on the rank.
