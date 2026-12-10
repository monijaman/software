---
title: Database Locking in Depth
summary: Every kind of lock you will meet. Row, table, gap, advisory and DDL locks; FOR UPDATE, SHARE, NOWAIT and SKIP LOCKED; pessimistic vs optimistic locking; deadlocks and prevention; finding blockers; timeouts; safe migrations; queues and counters; and MySQL, SQL Server differences.
level: Advanced
tags: [sql, locking, deadlock, for-update, skip-locked, advisory-locks, lock-timeout, concurrency]
---

## The big idea

When two sessions want the same thing at the same time, one must **wait** or **fail**. A **lock** is the database's "occupied" sign. Locks protect correctness, but misused they cause **waiting, timeouts and deadlocks**. This lesson covers *every* lock you need, how to see them, and how to design so they rarely hurt.

> 🚻 Think of a restaurant restroom with a lock: one person at a time. A **row lock** is one stall; a **table lock** is closing the whole restroom; a **deadlock** is two people each holding a door the other needs.

## The lock landscape

```mermaid
flowchart TB
    L["Locks"] --> R["Row-level<br/>one row"]
    L --> T["Table-level<br/>whole table"]
    L --> P["Page / key-range<br/>(gap, next-key)"]
    L --> A["Advisory<br/>app-defined names"]
    L --> D["DDL / metadata<br/>schema changes"]
    R --> R1["FOR UPDATE · NO KEY UPDATE<br/>FOR SHARE · KEY SHARE"]
    T --> T1["ACCESS SHARE … ACCESS EXCLUSIVE<br/>(8 modes)"]
```

## 1. Implicit row locks (every write takes one)

`UPDATE` and `DELETE` automatically lock the rows they modify until the transaction ends.

```text
Session A                                   Session B
BEGIN;
UPDATE accounts SET balance = 50 WHERE id = 1;
                                            BEGIN;
                                            UPDATE accounts SET balance = 99 WHERE id = 1;   ← WAITS (row 1 locked)
COMMIT;                                     ← now B proceeds
```

| Rule | Detail |
| --- | --- |
| Lock lives until **COMMIT / ROLLBACK** | Not until the statement ends |
| **Readers don't take row locks** in PostgreSQL | Plain `SELECT` never blocks on, or blocks, row writes (MVCC) |
| Writers block only writers of the **same row** | Different rows run in parallel |
| `INSERT` conflicts only on unique/PK collisions | The second inserter waits for the first to commit or roll back |

## 2. Explicit row locks: `SELECT … FOR …`

Take a lock **without** modifying: "I read this and will decide something based on it, so nobody change it meanwhile."

```sql
BEGIN;
SELECT stock FROM products WHERE id = 1 FOR UPDATE;      -- exclusive: blocks other UPDATE/DELETE/FOR UPDATE/FOR SHARE
-- decide in application code…
UPDATE products SET stock = stock - 1 WHERE id = 1;
COMMIT;
```

| Clause | Blocks | Use for |
| --- | --- | --- |
| `FOR UPDATE` | Any other locker or writer of the row | "I'm going to update/delete this row" |
| `FOR NO KEY UPDATE` | Same, but allows `FOR KEY SHARE` (FK checks) | Updating non-key columns (what plain `UPDATE` takes) |
| `FOR SHARE` | Writers, but other `FOR SHARE` allowed | "This row must not change while I read it" (e.g. parent while inserting children) |
| `FOR KEY SHARE` | Only deletes and key changes | What foreign-key checks take |

### Controlling the waiting behaviour

```sql
SELECT * FROM jobs WHERE id = 5 FOR UPDATE NOWAIT;        -- fail IMMEDIATELY if locked (error 55P03)
SELECT * FROM jobs WHERE id = 5 FOR UPDATE SKIP LOCKED;   -- return nothing if locked (skip)
SET lock_timeout = '2s';                                  -- wait at most 2 seconds, then error
```

| Option | Behaviour | Typical use |
| --- | --- | --- |
| (default) | Wait indefinitely (until `lock_timeout` / `statement_timeout`) | Short critical sections |
| `NOWAIT` | Error immediately | Interactive: "someone else is editing this record" |
| `SKIP LOCKED` | Silently skip locked rows | **Work queues** |
| `lock_timeout` | Wait up to N, then error | Safety net everywhere, especially migrations |

### The job-queue pattern with `SKIP LOCKED`

Many workers pull jobs from one table without colliding or waiting:

```sql
-- Each worker runs this in its own transaction
BEGIN;
SELECT id, payload FROM jobs
WHERE status = 'pending'
ORDER BY created_at
LIMIT 1
FOR UPDATE SKIP LOCKED;          -- takes the first job nobody else has locked
-- process it …
UPDATE jobs SET status = 'done' WHERE id = :id;
COMMIT;                          -- if the worker crashes, the lock vanishes and the job is picked up again
```

```mermaid
flowchart LR
    J[("jobs table")] --> W1["Worker 1: locks job 1"]
    J --> W2["Worker 2: skips 1, locks job 2"]
    J --> W3["Worker 3: skips 1 and 2, locks job 3"]
```

(MySQL 8+ and Oracle also support `SKIP LOCKED` and `NOWAIT`; SQL Server uses `READPAST`.)

### Locking only the rows you really need

`SELECT … FOR UPDATE` on a big range locks **every** matching row. Lock narrowly (by primary key), and in a **consistent order** (see deadlocks).

```sql
SELECT * FROM accounts WHERE id IN (1, 2) ORDER BY id FOR UPDATE;       -- always lowest id first
```

## 3. Pessimistic vs optimistic locking

| | **Pessimistic** | **Optimistic** |
| --- | --- | --- |
| Idea | Lock first, then work | Work freely, detect conflicts at write time |
| Tool | `SELECT … FOR UPDATE` | A `version` / `updated_at` column + conditional `UPDATE` |
| Good when | **High contention**, short critical section, conflicts are costly | **Low contention**, long "think time" (a user editing a form) |
| Cost | Waiting, deadlock risk | Retries on conflict |
| Holds DB locks while user thinks? | Never do that | No |

```sql
-- Optimistic locking
SELECT id, price, version FROM products WHERE id = 7;                 -- user loads the form: version = 4
-- … user edits for 2 minutes (NO lock held) …
UPDATE products SET price = 24.00, version = version + 1
WHERE id = 7 AND version = 4;                                         -- succeeds only if nobody changed it
-- 0 rows updated → conflict: "This record was modified by someone else. Reload and retry."
```

ORMs implement this: Hibernate `@Version`, Rails `lock_version`, Django `F()` with filters, EF Core concurrency tokens.

## 4. Table-level locks

Every statement takes a table lock to protect against conflicting schema changes; most are harmless.

| Mode | Taken by | Conflicts with |
| --- | --- | --- |
| `ACCESS SHARE` | `SELECT` | Only `ACCESS EXCLUSIVE` |
| `ROW SHARE` | `SELECT … FOR UPDATE/SHARE` | `EXCLUSIVE`, `ACCESS EXCLUSIVE` |
| `ROW EXCLUSIVE` | `INSERT`/`UPDATE`/`DELETE` | `SHARE` and stronger |
| `SHARE UPDATE EXCLUSIVE` | `VACUUM`, `CREATE INDEX CONCURRENTLY`, `ANALYZE` | Itself and stronger (not normal writes) |
| `SHARE` | `CREATE INDEX` (plain) | Writes (`ROW EXCLUSIVE`) and stronger |
| `SHARE ROW EXCLUSIVE` | `CREATE TRIGGER`, some `ALTER TABLE` | Most |
| `EXCLUSIVE` | `REFRESH MATERIALIZED VIEW CONCURRENTLY` | Everything but `ACCESS SHARE` |
| `ACCESS EXCLUSIVE` | `DROP TABLE`, `TRUNCATE`, `VACUUM FULL`, most `ALTER TABLE`, `LOCK TABLE` | **Everything**, even plain `SELECT` |

```sql
LOCK TABLE products IN SHARE MODE;          -- explicit; rarely needed. Prefer row locks or constraints.
```

### The lock-queue trap (why "a quick ALTER" can take your site down)

```mermaid
sequenceDiagram
    participant L as Long query (holds ACCESS SHARE)
    participant M as Migration (wants ACCESS EXCLUSIVE)
    participant Q as New queries
    L->>L: running 10 minutes…
    M->>M: ALTER TABLE… waits for L
    Q->>M: SELECT… must queue BEHIND the ALTER
    Note over Q: ALL new queries now blocked<br/>by a waiting ALTER 💥
```

A waiting `ACCESS EXCLUSIVE` request blocks everyone who arrives after it. Always set a **short `lock_timeout`** for DDL and retry:

```sql
SET lock_timeout = '3s';
ALTER TABLE orders ADD COLUMN note TEXT;    -- fails fast instead of freezing the app; retry in a loop
```

## 5. Safe schema migrations

| Operation | Risky way | Safe way |
| --- | --- | --- |
| Add a nullable column | OK in all modern PG (instant) | Same; set `lock_timeout` |
| Add a column with a **default** | Old PG (< 11) rewrote the table | PG 11+ is instant for constant defaults |
| Add `NOT NULL` to a big table | Full scan under `ACCESS EXCLUSIVE` | Add `CHECK (col IS NOT NULL) NOT VALID`, then `VALIDATE CONSTRAINT` (light lock), then `SET NOT NULL` |
| Add a foreign key | Validates under heavy lock | `ADD CONSTRAINT … NOT VALID`, then `VALIDATE CONSTRAINT` |
| Create an index | `CREATE INDEX` blocks writes | `CREATE INDEX CONCURRENTLY` |
| Change a column type | Rewrites the table | Add new column, backfill in batches, swap, drop old |
| Rename a column | Breaks old app versions | Expand → migrate → contract over several deploys |
| Drop a column | Old code still reads it | Stop using it first, deploy, then drop |

```sql
-- Add a foreign key without blocking writes for long
ALTER TABLE order_items ADD CONSTRAINT fk_oi_product FOREIGN KEY (product_id) REFERENCES products (id) NOT VALID;
ALTER TABLE order_items VALIDATE CONSTRAINT fk_oi_product;       -- scans, but allows concurrent writes
```

Tools: `pg_repack`, `pgroll`, `strong_migrations` (Rails), `squawk` (lints SQL migrations for dangerous locks), `gh-ost` / `pt-online-schema-change` (MySQL).

## 6. Gap locks and next-key locks (MySQL InnoDB)

At **REPEATABLE READ**, InnoDB locks not just matching rows but the **gaps** between index entries to stop phantoms.

```sql
-- MySQL: ids 10, 20, 30 exist
BEGIN;
SELECT * FROM t WHERE id BETWEEN 15 AND 25 FOR UPDATE;   -- locks the GAP (10,20] and (20,30) → blocks INSERT of id 18
```

| Concept | Meaning |
| --- | --- |
| **Record lock** | One index entry |
| **Gap lock** | The space between entries (blocks inserts there) |
| **Next-key lock** | Record + the gap before it (the default at REPEATABLE READ) |

Consequences: inserts block unexpectedly, and deadlocks are more common. Remedies: use `READ COMMITTED` (disables most gap locking), lock by **unique key** equality, keep transactions short. PostgreSQL has no gap locks: it uses SSI at SERIALIZABLE instead.

## 7. Advisory locks: locks on *your* ideas

Locks the database doesn't tie to any row. You choose the key; the database just provides the mutual exclusion.

```sql
-- Only one instance of the nightly job may run
SELECT pg_try_advisory_lock(42);               -- true if acquired, false if someone else has it
-- … do the job …
SELECT pg_advisory_unlock(42);

-- Transaction-scoped: released automatically at COMMIT/ROLLBACK (safer)
SELECT pg_try_advisory_xact_lock(hashtext('send-invoices:customer:' || :id));

-- Serialise work per customer without locking rows
SELECT pg_advisory_xact_lock(:customer_id);    -- blocks until free
```

Use for: **single-flight cron jobs**, per-tenant serialisation, preventing duplicate processing, coordinating migrations. Prefer **`_xact_`** variants so a crashed session can't leave a lock stuck. (MySQL: `GET_LOCK(name, timeout)`; SQL Server: `sp_getapplock`.)

## 8. Deadlocks

A **deadlock** is a cycle of waits: nobody can proceed.

```mermaid
sequenceDiagram
    participant A as Session A
    participant B as Session B
    A->>A: UPDATE accounts WHERE id=1 (locks 1)
    B->>B: UPDATE accounts WHERE id=2 (locks 2)
    A->>B: UPDATE accounts WHERE id=2 … waits for B
    B->>A: UPDATE accounts WHERE id=1 … waits for A
    Note over A,B: Cycle! The database detects it<br/>and aborts ONE session
```

PostgreSQL detects it after `deadlock_timeout` (1 s) and aborts one transaction:

```text
ERROR:  deadlock detected
DETAIL: Process 123 waits for ShareLock on transaction 456; blocked by process 789.
SQLSTATE 40P01
```

### Preventing deadlocks

| Technique | Detail |
| --- | --- |
| **Consistent lock order** | Always touch rows/tables in the same order (lowest id first; table A before table B) |
| **Lock everything up front** | `SELECT … WHERE id IN (…) ORDER BY id FOR UPDATE` before updating |
| **Keep transactions short** | Less time to collide |
| **Fewer rows per transaction** | Batch in small, ordered chunks |
| **Index foreign keys and filter columns** | Unindexed updates lock/scan more than needed |
| **Avoid user interaction inside a transaction** | |
| **Retry on `40P01`** | A deadlock victim is normal at scale; retry the whole transaction with backoff |
| **Lower isolation / avoid gap locks** (MySQL) | `READ COMMITTED` |

```sql
-- Transfer that cannot deadlock against the reverse transfer
BEGIN;
SELECT id FROM accounts WHERE id IN (:from, :to) ORDER BY id FOR UPDATE;     -- both rows locked in id order
UPDATE accounts SET balance = balance - :amt WHERE id = :from;
UPDATE accounts SET balance = balance + :amt WHERE id = :to;
COMMIT;
```

**Foreign keys cause hidden deadlocks too:** inserting a child takes `FOR KEY SHARE` on the parent; concurrently updating the parent's non-key columns (`FOR NO KEY UPDATE`) is fine, but changing keys or deleting can collide. Updating many rows in different orders from different transactions is the other classic.

## 9. Finding and fixing blocking

### Who is blocking whom? (PostgreSQL)

```sql
SELECT blocked.pid  AS blocked_pid,
       blocked.query AS blocked_query,
       blocker.pid  AS blocker_pid,
       blocker.state AS blocker_state,
       blocker.query AS blocker_query,
       now() - blocker.xact_start AS blocker_tx_age
FROM pg_stat_activity blocked
JOIN LATERAL unnest(pg_blocking_pids(blocked.pid)) AS b(pid) ON true
JOIN pg_stat_activity blocker ON blocker.pid = b.pid
WHERE blocked.wait_event_type = 'Lock';
```

```sql
-- Every lock currently held or awaited
SELECT l.locktype, l.mode, l.granted, c.relname, a.pid, a.query
FROM pg_locks l
LEFT JOIN pg_class c ON c.oid = l.relation
JOIN pg_stat_activity a ON a.pid = l.pid
ORDER BY l.granted, a.pid;

-- Long-running or "idle in transaction" sessions (lock hoarders!)
SELECT pid, state, now() - xact_start AS tx_age, query FROM pg_stat_activity
WHERE state IN ('active', 'idle in transaction') ORDER BY xact_start;
```

```sql
SELECT pg_cancel_backend(pid);       -- cancel the current statement (polite)
SELECT pg_terminate_backend(pid);    -- kill the session (rolls back its transaction)
```

(MySQL: `SELECT * FROM performance_schema.data_lock_waits;`, `SHOW ENGINE INNODB STATUS\G` for the latest deadlock; SQL Server: `sys.dm_tran_locks`, `sp_who2`, deadlock graphs via Extended Events.)

### Safety-net settings

```sql
ALTER ROLE app_user SET lock_timeout = '5s';                           -- never wait forever on a lock
ALTER ROLE app_user SET statement_timeout = '30s';                     -- cap runaway queries
ALTER ROLE app_user SET idle_in_transaction_session_timeout = '60s';   -- kill forgotten open transactions
-- postgresql.conf: deadlock_timeout = 1s, log_lock_waits = on (log waits longer than deadlock_timeout)
```

## 10. Locking recipes

### Inventory: sell the last item once

```sql
-- Best: one atomic statement, no explicit lock
UPDATE products SET stock = stock - :qty WHERE id = :id AND stock >= :qty;
-- affected rows = 0 → out of stock
```

### Unique reservations without races

```sql
INSERT INTO seat_holds (event_id, seat, user_id) VALUES (:e, :s, :u)
ON CONFLICT (event_id, seat) DO NOTHING RETURNING seat;       -- returned a row → you got it
```

### Counters and sequences

```sql
UPDATE counters SET value = value + 1 WHERE name = 'invoice' RETURNING value;   -- row-lock hot spot (serialises writers)
-- For gap-tolerant unique numbers prefer a SEQUENCE: no row lock, but gaps after rollbacks
SELECT nextval('invoice_seq');
-- Very hot counters: shard into N rows (name, slot) and SUM them on read
```

### Read, then conditionally update (state machines)

```sql
UPDATE orders SET status = 'shipped' WHERE id = :id AND status = 'paid';      -- compare-and-set
-- 0 rows → someone else already moved it
```

### Leader election / single worker

```sql
SELECT pg_try_advisory_lock(hashtext('cron:reports'));      -- true on exactly one instance
```

## 11. Locking across databases (quick comparison)

| Topic | PostgreSQL | MySQL (InnoDB) | SQL Server |
| --- | --- | --- | --- |
| Default isolation | READ COMMITTED | REPEATABLE READ | READ COMMITTED (locking, or RCSI snapshot) |
| Readers block writers? | No (MVCC) | No for consistent reads | Yes unless snapshot/RCSI is on |
| Row-lock syntax | `FOR UPDATE [NOWAIT\|SKIP LOCKED]` | Same (8.0+) | Hints: `WITH (UPDLOCK, ROWLOCK, READPAST)` |
| Gap locks | No | Yes | Key-range locks at SERIALIZABLE |
| Lock escalation (row → table) | No | No | **Yes**, after ~5,000 locks |
| Deadlock detection | Timeout-based graph check | Immediate wait-for graph | Lock monitor, victim chosen by cost |
| Advisory locks | `pg_advisory_lock` | `GET_LOCK` | `sp_getapplock` |
| Transactional DDL | Yes | No (implicit commit) | Mostly yes |

## Practice

1. Open two `psql` sessions, update the same row in both, and watch B wait; then query `pg_blocking_pids`.
2. Reproduce a deadlock by updating rows 1 then 2 in session A and 2 then 1 in session B; fix it with ordered locking.
3. Build a three-worker queue with `FOR UPDATE SKIP LOCKED`.
4. Add a `NOT NULL` constraint to a large table with the `NOT VALID` / `VALIDATE` recipe.

## Common mistakes

| Mistake | Fix |
| --- | --- |
| Read-then-write without a lock or atomic statement | Atomic `UPDATE … WHERE`, or `FOR UPDATE` |
| Holding a transaction (and locks) open across user think-time or API calls | Optimistic locking; do I/O outside |
| `ALTER TABLE` on a busy table with no `lock_timeout` | `SET lock_timeout`, retry |
| Different lock order in different code paths | Standardise ordering |
| `SELECT … FOR UPDATE` on large ranges | Lock by key, narrow sets |
| No retry for `40P01` and `40001` | Retry the whole transaction |
| Using `LOCK TABLE` as a shortcut | Row locks, constraints, `ON CONFLICT` |
| Forgetting `idle in transaction` sessions | Timeout setting; fix leaked connections |
| Hot-row counters under heavy writes | Sequences, sharded counters, or batch increments |
| Killing sessions blindly | Find the **root blocker** first |

## Key takeaways

- Writers lock the **rows** they change until commit; plain reads don't lock in PostgreSQL (MVCC).
- Use **`FOR UPDATE`**, **`NOWAIT`**, **`SKIP LOCKED`** deliberately; `SKIP LOCKED` powers database-backed queues.
- **Pessimistic** locks suit hot spots; **optimistic** (version column) suits long, low-contention edits.
- Schema changes take **table locks**; always set **`lock_timeout`** and use the safe-migration recipes.
- **Deadlocks** come from inconsistent lock order; order your locks, keep transactions short, **retry** on `40P01`.
- Learn to **see** locks (`pg_locks`, `pg_blocking_pids`), and set `lock_timeout`, `statement_timeout`, `idle_in_transaction_session_timeout`.
