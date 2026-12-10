---
title: Transactions and Isolation Levels
summary: ACID in practice. BEGIN, COMMIT, ROLLBACK and savepoints, MVCC, the concurrency anomalies (dirty read, non-repeatable read, phantom, lost update, write skew), the four isolation levels in PostgreSQL and MySQL, and how to choose and retry safely.
level: Advanced
tags: [sql, transactions, acid, isolation, mvcc, serializable, anomalies]
---

## The big idea

A **transaction** groups statements into **one all-or-nothing unit**. Transferring money is two updates; if the server dies between them, you must not lose or create money.

```sql
BEGIN;
UPDATE accounts SET balance = balance - 100 WHERE id = 1;
UPDATE accounts SET balance = balance + 100 WHERE id = 2;
COMMIT;            -- both become permanent
-- ROLLBACK;       -- or neither does
```

## ACID

| Letter | Promise | How |
| --- | --- | --- |
| **A**tomicity | All statements succeed, or none | Undo on rollback / crash |
| **C**onsistency | Constraints hold before and after | Constraints, triggers, your logic |
| **I**solation | Concurrent transactions don't see each other's half-done work | MVCC + locks |
| **D**urability | Once committed, it survives a crash | Write-ahead log (WAL) flushed to disk |

```mermaid
sequenceDiagram
    participant App
    participant DB
    App->>DB: BEGIN
    App->>DB: UPDATE accounts (−100)
    App->>DB: UPDATE accounts (+100)
    alt everything fine
        App->>DB: COMMIT (WAL flushed)
        DB-->>App: durable ✅
    else error or crash
        App->>DB: ROLLBACK (or the connection drops)
        DB-->>App: nothing changed ✅
    end
```

## Controlling a transaction

```sql
BEGIN;                                    -- or START TRANSACTION
  INSERT INTO orders (customer_id) VALUES (1) RETURNING id;
  SAVEPOINT before_items;                 -- a checkpoint inside the transaction
  INSERT INTO order_items VALUES (...);   -- suppose this violates a constraint
  ROLLBACK TO SAVEPOINT before_items;     -- undo ONLY back to the savepoint
  -- try something else, then:
COMMIT;
```

- In PostgreSQL an **error aborts the whole transaction** (`current transaction is aborted`) until you `ROLLBACK` or roll back to a savepoint.
- **Autocommit**: outside `BEGIN`, each statement is its own transaction.
- DDL (`CREATE`, `ALTER`) is **transactional in PostgreSQL**, so migrations can roll back; in MySQL, DDL implicitly commits.

### Keep transactions short

A transaction holds locks and keeps old row versions alive until it ends.

| ❌ Don't | ✅ Do |
| --- | --- |
| Hold a transaction open while waiting for a user or an HTTP call | Do the I/O first, then a quick transaction |
| One giant transaction for a million-row job | Batches |
| Forget to close it (idle in transaction) | `idle_in_transaction_session_timeout` |

## MVCC: readers don't block writers

PostgreSQL (and Oracle, and MySQL/InnoDB) use **Multi-Version Concurrency Control**: an update doesn't overwrite a row; it creates a **new version**. Each transaction sees a **snapshot** of the data that was committed when it (or its statement) started.

```mermaid
flowchart LR
    T1["Tx A starts<br/>snapshot sees price = 10"] --> R1["reads price = 10 ✅"]
    T2["Tx B: UPDATE price = 12<br/>(new row version)"] --> C2["COMMIT"]
    R1 --> R2["Tx A reads again…"]
    C2 -.-> R2
    R2 --> Q{"Isolation level?"}
    Q -->|"READ COMMITTED"| X["sees 12 (new statement, new snapshot)"]
    Q -->|"REPEATABLE READ"| Y["still sees 10 (same snapshot)"]
```

Result: **reads never block writes and writes never block reads.** Writers still block *other writers of the same row*, and old versions are cleaned up by `VACUUM`.

## The concurrency anomalies

Two accounts: `a = 100`, `b = 100`.

| Anomaly | What happens | Example |
| --- | --- | --- |
| **Dirty read** | Read another transaction's **uncommitted** change | Tx2 sees a balance Tx1 later rolls back |
| **Non-repeatable read** | Read the same row twice, get different values | Tx1 reads stock = 5, Tx2 commits stock = 3, Tx1 re-reads 3 |
| **Phantom read** | Re-run a range query and new rows appear | `COUNT(*) WHERE status='pending'` changes between two reads |
| **Lost update** | Two read-modify-write cycles overwrite each other | Both read balance 100, both write 100 + 10 → 110 instead of 120 |
| **Write skew** | Two transactions read overlapping data, write **different** rows, and together break a rule | Two on-call doctors both go off-call, leaving none |

### Lost update demo

```text
Tx A: SELECT stock → 10                    Tx B: SELECT stock → 10
Tx A: UPDATE stock = 10 - 1  (9)           Tx B: UPDATE stock = 10 - 1  (9)     ← one sale vanished!
```

Fixes: do the arithmetic **in SQL**, lock the row, use a version check, or run at a stricter isolation level.

```sql
UPDATE products SET stock = stock - 1 WHERE id = 1 AND stock > 0;     -- atomic; check the affected row count
```

### Write skew demo (on-call rule: at least one doctor)

```sql
-- Both transactions run this concurrently under REPEATABLE READ:
BEGIN;
SELECT COUNT(*) FROM doctors WHERE on_call;          -- both see 2 → "safe to leave"
UPDATE doctors SET on_call = false WHERE id = :me;   -- different rows, so no row conflict
COMMIT;                                              -- result: 0 doctors on call
```

Only **SERIALIZABLE** (or explicit locking such as `SELECT ... FOR UPDATE` on the rows you read) prevents this.

## The four isolation levels

```sql
BEGIN ISOLATION LEVEL REPEATABLE READ;      -- or: SET TRANSACTION ISOLATION LEVEL ...
```

| Level | Dirty read | Non-repeatable | Phantom | Lost update / write skew |
| --- | --- | --- | --- | --- |
| **READ UNCOMMITTED** | Possible (PostgreSQL treats it as READ COMMITTED) | Possible | Possible | Possible |
| **READ COMMITTED** (PostgreSQL default) | ❌ prevented | Possible | Possible | Possible |
| **REPEATABLE READ** (MySQL InnoDB default) | ❌ | ❌ | PG: ❌ (snapshot) · MySQL: mostly ❌ | PG: lost update → error; **write skew possible** |
| **SERIALIZABLE** | ❌ | ❌ | ❌ | ❌ (some transactions fail with a serialization error) |

Details that matter:

| Database | READ COMMITTED | REPEATABLE READ | SERIALIZABLE |
| --- | --- | --- | --- |
| **PostgreSQL** | New snapshot **per statement** | One snapshot per **transaction**; conflicting updates raise `could not serialize access` | **SSI**: detects dangerous dependency cycles, aborts one transaction (`SQLSTATE 40001`) |
| **MySQL / InnoDB** | Snapshot per statement | Snapshot per transaction + **next-key locks** (gap locks) for locking reads | Turns plain reads into shared locks (`LOCK IN SHARE MODE`): more blocking |
| **SQL Server** | Locks by default (or RCSI snapshot) | Locks held to end of transaction | Range locks; `SNAPSHOT` is a separate level |

### Choosing a level

| Need | Level |
| --- | --- |
| Typical web request: simple reads and single-row updates | **READ COMMITTED** + atomic SQL updates |
| A report that must be consistent across several queries | **REPEATABLE READ** (read-only) |
| Business rules that depend on **sets of rows** (no overlap bookings, minimum staffing, unique-ish rules) | **SERIALIZABLE** + retry, or explicit locks |
| Money transfers | Atomic updates / `FOR UPDATE` in a fixed order; or SERIALIZABLE |

## Handling serialization failures: retry!

At REPEATABLE READ or SERIALIZABLE, PostgreSQL **may abort** a transaction with SQLSTATE `40001` (serialization_failure) or `40P01` (deadlock_detected). That's by design: **your code must retry the whole transaction**.

```python
import psycopg
from psycopg import errors

def run_in_tx(conn, fn, retries=5):
    for attempt in range(retries):
        try:
            with conn.transaction():          # BEGIN … COMMIT / ROLLBACK
                return fn(conn)
        except (errors.SerializationFailure, errors.DeadlockDetected):
            if attempt == retries - 1:
                raise
            time.sleep(0.05 * 2 ** attempt + random.random() * 0.05)    # backoff + jitter
```

Transactions you retry must be **idempotent** with respect to the outside world: don't send an email inside; do it after commit.

## Patterns that avoid anomalies without SERIALIZABLE

```sql
-- 1. Atomic update with a guard (lost-update safe, no explicit lock)
UPDATE products SET stock = stock - :qty WHERE id = :id AND stock >= :qty;     -- 0 rows → insufficient stock

-- 2. Pessimistic: lock the row, then decide
BEGIN;
SELECT stock FROM products WHERE id = :id FOR UPDATE;
-- app logic …
UPDATE products SET stock = stock - :qty WHERE id = :id;
COMMIT;

-- 3. Optimistic: version column
UPDATE products SET price = :new, version = version + 1 WHERE id = :id AND version = :seen_version;
-- 0 rows → someone else changed it: reload and retry

-- 4. Constraints as the last line of defence
ALTER TABLE bookings ADD CONSTRAINT no_overlap
    EXCLUDE USING gist (room_id WITH =, tstzrange(starts_at, ends_at) WITH &&);   -- impossible to double-book
CREATE UNIQUE INDEX one_primary_address ON addresses (customer_id) WHERE is_primary;
```

Database **constraints** (unique, exclusion, check, foreign keys) are enforced regardless of isolation level, which makes them the cheapest and most reliable protection against write skew when they can express the rule.

## Two-phase commit and distributed transactions (brief)

A transaction spanning **two databases** needs 2PC (`PREPARE TRANSACTION`) or, more practically, a **saga** with compensating actions and an **outbox** (see the microservices and Kafka courses). Avoid distributed transactions when you can; keep one transaction per database.

## Practice

1. Reproduce a lost update with two `psql` sessions at READ COMMITTED; fix it with `SET stock = stock - 1`.
2. In two sessions, see a non-repeatable read at READ COMMITTED but not at REPEATABLE READ.
3. Write a booking table that **cannot** double-book using an exclusion constraint.

## Common mistakes

| Mistake | Fix |
| --- | --- |
| Read-modify-write in application code (`SELECT` then `UPDATE` with a computed value) | Do the math in SQL, or lock the row |
| Assuming READ COMMITTED gives consistent multi-query reads | REPEATABLE READ for reports |
| Using SERIALIZABLE without retry logic | Always retry on `40001` and `40P01` |
| Long transactions holding locks and blocking vacuum | Keep them short; set timeouts |
| Network calls inside a transaction | Move outside, or use an outbox |
| Ignoring that MySQL and PostgreSQL defaults differ | Set and document the level explicitly |
| Swallowing an error and continuing in an aborted PostgreSQL transaction | Roll back (or to a savepoint) |

## Key takeaways

- A transaction is **all-or-nothing**; ACID gives atomicity, consistency, isolation and durability.
- **MVCC** gives each transaction a snapshot; readers and writers don't block each other.
- Know the anomalies: dirty read, non-repeatable read, phantom, **lost update**, **write skew**.
- Defaults: **READ COMMITTED** (PostgreSQL) and **REPEATABLE READ** (MySQL). Use **SERIALIZABLE** for set-based rules, and **retry** on serialization and deadlock errors.
- Prefer atomic SQL, constraints and short transactions; use locks deliberately (next lesson).
