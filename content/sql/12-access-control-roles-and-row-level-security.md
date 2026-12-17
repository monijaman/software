---
title: Access Control - Roles, Privileges and Row-Level Security
summary: Control who can do what. Authentication methods, roles and groups, GRANT and REVOKE, the least-privilege model, schema and column privileges, default privileges, views and SECURITY DEFINER, row-level security for multi-tenant apps, and a hardened PostgreSQL setup.
level: Advanced
tags: [sql, security, roles, grant, revoke, rls, least-privilege, postgresql, multi-tenant]
---

## The big idea

Security has layers. **Authentication** proves who connects; **authorisation** decides what they may do. The database has its own permission system; use it so that even a **bug or leaked password** can only do limited damage.

```mermaid
flowchart LR
    C["Client"] -->|"1 network: firewall / VPC / pg_hba.conf"| A["Authentication<br/>password (SCRAM) · cert · IAM · SSO"]
    A --> R["Role<br/>(who you are)"]
    R --> P["Privileges<br/>(schema · table · column)"]
    P --> RLS["Row-level security<br/>(which rows)"]
    RLS --> D[("Data")]
```

> 🏢 Think of an office: the **front door** is the network, your **badge** is authentication, the **floors you can enter** are privileges, and the **drawers you can open** inside a room are row-level security.

## Roles: users and groups are the same thing

In PostgreSQL a **role** is either a user (can log in) or a group (collects privileges) or both.

```sql
CREATE ROLE app_readonly NOLOGIN;                         -- a group: holds privileges
CREATE ROLE app_readwrite NOLOGIN;
CREATE ROLE migrator NOLOGIN;

CREATE ROLE shop_api LOGIN PASSWORD 'use-a-secret-manager' IN ROLE app_readwrite;   -- a login user in that group
CREATE ROLE analyst  LOGIN PASSWORD '…' IN ROLE app_readonly CONNECTION LIMIT 5;
GRANT app_readonly TO reporting_bot;                      -- add to a group later
ALTER ROLE shop_api VALID UNTIL '2026-12-31';             -- expiring credentials
ALTER ROLE analyst SET statement_timeout = '60s';         -- per-role safety limits
```

| Attribute | Meaning | Handle with care |
| --- | --- | --- |
| `LOGIN` | Can connect | |
| `SUPERUSER` | **Bypasses every check**, can read files, run `COPY … PROGRAM` | Only for the DBA. **Never** the app |
| `CREATEDB` / `CREATEROLE` | Can create databases / roles | Admin only |
| `BYPASSRLS` | Ignores row-level security | Admin/ETL only |
| `INHERIT` | Automatically uses privileges of groups it belongs to | Default |

## GRANT and REVOKE

```sql
-- The pattern: privileges go to GROUP roles; people/services join the groups
GRANT CONNECT ON DATABASE shop TO app_readonly, app_readwrite;
GRANT USAGE ON SCHEMA public TO app_readonly, app_readwrite;             -- required to "see inside" the schema

GRANT SELECT ON ALL TABLES IN SCHEMA public TO app_readonly;
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO app_readwrite;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO app_readwrite;  -- needed for serial/identity inserts

REVOKE DELETE ON orders FROM app_readwrite;                              -- orders are never deleted by the app
GRANT SELECT (id, name, city), UPDATE (city) ON customers TO support_agent;   -- COLUMN-level privileges
```

| Privilege | Allows |
| --- | --- |
| `SELECT`, `INSERT`, `UPDATE`, `DELETE` | The data operations |
| `TRUNCATE` | Empty the table (dangerous) |
| `REFERENCES` | Create foreign keys to it |
| `TRIGGER` | Create triggers |
| `EXECUTE` | Run a function/procedure |
| `USAGE` | Use a schema, sequence or type |
| `CREATE` | Create objects in a schema/database |
| `CONNECT` / `TEMP` | Connect to / create temp tables in a database |

### Tighten the defaults

By default PostgreSQL lets **everyone** (`PUBLIC`) connect, and (before version 15) **create tables in `public`**.

```sql
REVOKE ALL ON DATABASE shop FROM PUBLIC;
REVOKE CREATE ON SCHEMA public FROM PUBLIC;                 -- default in PG 15+, explicit for older
ALTER DATABASE shop SET search_path = app, public;          -- pin where unqualified names resolve
```

### Future tables: default privileges

`GRANT … ON ALL TABLES` only affects tables that exist **now**.

```sql
ALTER DEFAULT PRIVILEGES FOR ROLE migrator IN SCHEMA public
    GRANT SELECT ON TABLES TO app_readonly;
ALTER DEFAULT PRIVILEGES FOR ROLE migrator IN SCHEMA public
    GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO app_readwrite;
ALTER DEFAULT PRIVILEGES FOR ROLE migrator IN SCHEMA public
    GRANT USAGE, SELECT ON SEQUENCES TO app_readwrite;
```

### Inspect permissions

```sql
\du                                                 -- psql: roles
\dp customers                                       -- psql: table privileges
SELECT grantee, privilege_type FROM information_schema.role_table_grants WHERE table_name = 'customers';
SELECT has_table_privilege('shop_api', 'orders', 'DELETE');          -- false ⇒ good
SELECT rolname, rolsuper, rolcreaterole, rolbypassrls FROM pg_roles;   -- audit dangerous attributes
```

## The least-privilege blueprint

```mermaid
flowchart TB
    OWN["migrator (owns objects)<br/>used ONLY by deploy pipeline"] --> TBL[("tables")]
    RW["app_readwrite → shop_api<br/>SELECT/INSERT/UPDATE (+DELETE where needed)"] --> TBL
    RO["app_readonly → analyst, BI tools<br/>SELECT (no PII columns)"] --> TBL
    ADM["DBA (superuser)<br/>break-glass, MFA, audited"] --> TBL
```

| Principle | In practice |
| --- | --- |
| **Separate duties** | Different roles for migrations, application, reporting, backups |
| **No superuser in apps** | An injected query then can't touch files, extensions or other databases |
| **Owner ≠ app** | The application role does not **own** tables (owners can alter and drop them) |
| **Per-service roles** | Each microservice has its own role and ideally its own schema |
| **Time-bound access** | Break-glass accounts that expire; just-in-time access for humans |
| **Review regularly** | List who can do what; remove unused roles |

## Views, column security and masking

A **view** exposes a **controlled projection** of a table; grant the view, not the table.

```sql
CREATE VIEW customer_public AS
    SELECT id, name, city, created_at FROM customers;            -- no email, no phone

REVOKE ALL ON customers FROM support_agent;
GRANT SELECT ON customer_public TO support_agent;

-- Mask sensitive data
CREATE VIEW customer_masked AS
    SELECT id, name,
           regexp_replace(email, '(^.).*(@.*$)', '\1***\2') AS email,         -- a***@example.com
           'XXXX-XXXX-' || right(card_number, 4) AS card
    FROM customers;

-- security_barrier prevents leaking hidden rows through clever functions in the outer query
CREATE VIEW my_orders WITH (security_barrier) AS SELECT * FROM orders WHERE customer_id = current_setting('app.customer_id')::int;
```

PostgreSQL views run with the **view owner's** privileges by default (the point: they can read tables you can't). Since PG 15 use `WITH (security_invoker = on)` to run with the **caller's** privileges (and RLS) instead.

### SECURITY DEFINER functions: controlled escalation

```sql
CREATE FUNCTION transfer_funds(p_from INT, p_to INT, p_amount NUMERIC) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
    -- validate inside the function: check caller, amount > 0, limits…
    UPDATE accounts SET balance = balance - p_amount WHERE id = p_from AND balance >= p_amount;
    UPDATE accounts SET balance = balance + p_amount WHERE id = p_to;
END $$;

REVOKE ALL ON FUNCTION transfer_funds(INT, INT, NUMERIC) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION transfer_funds(INT, INT, NUMERIC) TO app_readwrite;     -- app can call it, but not touch accounts directly
```

Always `SET search_path` (otherwise an attacker can shadow functions), validate arguments, and revoke `EXECUTE` from `PUBLIC`.

## Row-Level Security (RLS): which rows

Table privileges are all-or-nothing per table. **RLS** adds **per-row policies**, enforced by the database for **every** query, including ones from a buggy or injected application.

```sql
ALTER TABLE orders ENABLE ROW LEVEL SECURITY;
ALTER TABLE orders FORCE ROW LEVEL SECURITY;      -- apply even to the table owner

-- Policy: a customer sees only their own orders
CREATE POLICY customer_isolation ON orders
    USING (customer_id = current_setting('app.customer_id')::int)              -- which rows are visible/updatable/deletable
    WITH CHECK (customer_id = current_setting('app.customer_id')::int);        -- which rows may be inserted/updated TO
```

```sql
-- The app sets the context at the start of each request/transaction
BEGIN;
SELECT set_config('app.customer_id', '3', true);       -- true = local to this transaction
SELECT * FROM orders;                                   -- only customer 3's rows, no WHERE needed
COMMIT;
```

```mermaid
sequenceDiagram
    participant App
    participant PG as PostgreSQL
    App->>PG: BEGIN; set_config('app.customer_id','3', true)
    App->>PG: SELECT * FROM orders  (forgot the WHERE!)
    PG->>PG: apply policy: customer_id = 3
    PG-->>App: only customer 3's rows ✅
```

### Multi-tenant policies

```sql
CREATE POLICY tenant_isolation ON invoices
    AS PERMISSIVE FOR ALL TO app_readwrite
    USING (tenant_id = current_setting('app.tenant_id')::uuid)
    WITH CHECK (tenant_id = current_setting('app.tenant_id')::uuid);

-- Role-specific: staff can see everything, customers only their rows
CREATE POLICY staff_all ON orders FOR ALL TO support_staff USING (true);
CREATE POLICY own_rows  ON orders FOR SELECT TO shop_customer USING (customer_id = current_setting('app.customer_id')::int);

-- Restrictive policies are ANDed with the rest (e.g. "never expose soft-deleted rows")
CREATE POLICY not_deleted ON orders AS RESTRICTIVE FOR SELECT USING (deleted_at IS NULL);
```

| Fact | Detail |
| --- | --- |
| Multiple **permissive** policies | Combined with **OR** |
| **Restrictive** policies | Combined with **AND** on top |
| `USING` | Filters existing rows (SELECT, UPDATE, DELETE) |
| `WITH CHECK` | Validates new/changed rows (INSERT, UPDATE) |
| No matching policy | **No rows** (deny by default) |
| Superusers and `BYPASSRLS` roles | Skip RLS, so don't connect the app as them |
| Table owners | Skip RLS **unless** `FORCE ROW LEVEL SECURITY` |

**Performance and pitfalls:** index the policy column (`tenant_id`); keep policy expressions simple and `STABLE`; with **connection pools** set the context with `SET LOCAL`/`set_config(..., true)` **inside a transaction** (otherwise a session-level value can leak to the next request on a reused connection); and test policies from the application role with two tenants.

## Authentication hardening

```conf
# pg_hba.conf: who may connect, from where, how (first match wins)
# TYPE   DATABASE  USER        ADDRESS         METHOD
local    all       postgres                    peer
hostssl  shop      shop_api    10.0.1.0/24     scram-sha-256       # TLS required, SCRAM password
hostssl  shop      analyst     10.0.9.0/24     scram-sha-256
hostssl  all       all         0.0.0.0/0       reject              # default deny
```

```conf
# postgresql.conf
password_encryption = scram-sha-256        # not md5
ssl = on                                   # + ssl_min_protocol_version = 'TLSv1.2'
listen_addresses = '10.0.1.5'              # don't listen on the world
log_connections = on
log_disconnections = on
```

| Control | Do |
| --- | --- |
| **Password storage** | `scram-sha-256` (never `md5` or `trust`) |
| **Credentials for apps** | Secret manager (AWS Secrets Manager, Vault); rotate; **never** in git |
| **Cloud IAM auth** | RDS/Cloud SQL IAM database auth: short-lived tokens instead of passwords |
| **Client certificates** | `hostssl … cert` for service-to-service |
| **Network** | Private subnets, security groups allowing only app servers, no public IP |
| **TLS** | Require encryption in transit; verify the server certificate (`sslmode=verify-full`) |
| **Humans** | Individual accounts + SSO/MFA via a bastion or proxy; no shared "admin" login |

## Other databases (quick map)

| Concept | MySQL | SQL Server |
| --- | --- | --- |
| Create user | `CREATE USER 'app'@'10.0.%' IDENTIFIED BY '…';` | `CREATE LOGIN … ; CREATE USER … FOR LOGIN …` |
| Grant | `GRANT SELECT, INSERT ON shop.* TO 'app'@'10.0.%';` | `GRANT SELECT ON SCHEMA::dbo TO app;` |
| Groups | Roles (8.0+) | Database roles (`db_datareader`) |
| Row-level security | None built in (use views/definers) | `CREATE SECURITY POLICY` |
| Masking | Views / Enterprise masking | Dynamic Data Masking (`MASKED WITH (FUNCTION = 'email()')`) |

## Security checklist

| ✅ | Item |
| --- | --- |
| ☐ | Apps connect as a **non-superuser, non-owner** role with only needed privileges |
| ☐ | `PUBLIC` has no database `CONNECT` or schema `CREATE` |
| ☐ | Separate roles: migrator, read-write app, read-only analytics |
| ☐ | Sensitive columns exposed through **views** or column privileges |
| ☐ | **RLS** (+ `FORCE`) for tenant or user isolation; tested with two tenants |
| ☐ | `scram-sha-256`, TLS required, `pg_hba.conf` default-deny, DB not public |
| ☐ | Credentials in a secret manager, rotated; short-lived IAM tokens where possible |
| ☐ | `SECURITY DEFINER` functions pin `search_path` and revoke `PUBLIC` execute |
| ☐ | Timeouts per role (`statement_timeout`, `lock_timeout`, `idle_in_transaction_session_timeout`) |
| ☐ | Regular access reviews; remove unused roles |

## Common mistakes

| Mistake | Fix |
| --- | --- |
| App connects as `postgres` / `root` | Dedicated least-privilege role |
| One shared role for everything | Role per purpose/service |
| App role owns the tables | Owner = migrator; app only gets DML grants |
| Forgot `GRANT USAGE ON SEQUENCES` and inserts fail | Grant sequence usage, set default privileges |
| `GRANT ALL` "to make it work" | List exact privileges |
| RLS context set at session level on pooled connections | `SET LOCAL` / `set_config(..., true)` in a transaction |
| Trusting only the app's `WHERE tenant_id = ?` | Add RLS as a second lock |
| `SECURITY DEFINER` without `search_path` | Always set it |
| Passwords in connection strings in the repo | Secret manager / IAM auth |

## Key takeaways

- Use **roles as groups**, grant privileges to groups, and follow **least privilege**: apps never use a superuser or an owner.
- **Revoke defaults** from `PUBLIC`; set **default privileges** for future tables.
- Expose sensitive data via **views, column privileges and masking**; use `SECURITY DEFINER` carefully.
- **Row-level security** enforces per-tenant or per-user access inside the database as defence in depth.
- Harden authentication: **SCRAM, TLS, private network, secret manager, IAM tokens, MFA for humans**.
