---
title: Multi-Tenant Architecture
summary: Serve many customers from one SaaS product safely. Compare shared-schema, schema-per-tenant and database-per-tenant, enforce isolation with row-level security, and handle noisy neighbours and tenant onboarding.
level: Intermediate
tags: [architecture, multi-tenancy, saas, isolation, postgres, rls]
---

## The big idea

An **apartment building** houses many families under one roof. They share the plumbing and the foundations, but each has its **own locked door**. A **multi-tenant** system works the same way: one application serves many **tenants** (customer companies), and no tenant may ever see another's data.

> 🔴 The nightmare bug of SaaS: *Company A opens the dashboard and sees Company B's invoices.* Almost every design decision below exists to make that impossible.

## Three data-isolation models

```mermaid
flowchart TB
    subgraph S1["1️⃣ Shared schema (pool)"]
      A1[App] --> T1[("One DB, one table<br/>every row has tenant_id")]
    end
    subgraph S2["2️⃣ Schema per tenant (bridge)"]
      A2[App] --> D2[("One DB")]
      D2 --- X1[schema acme]
      D2 --- X2[schema globex]
    end
    subgraph S3["3️⃣ Database per tenant (silo)"]
      A3[App] --> Y1[("DB acme")]
      A3 --> Y2[("DB globex")]
    end
```

| | Shared schema | Schema per tenant | DB per tenant |
| --- | --- | --- | --- |
| **Isolation** | 🟡 Logical (code and RLS) | 🟡🟢 Namespace | 🟢 Strongest |
| **Cost per tenant** | 🟢 Lowest | 🟡 Medium | 🔴 Highest |
| **Tenants you can host** | Millions | Thousands | Hundreds |
| **Migrations** | ✅ One run | ❌ N runs | ❌ N runs |
| **Per-tenant backup/restore** | ❌ Hard | 🟡 Possible | ✅ Easy |
| **Noisy neighbour risk** | 🔴 High | 🟡 Medium | 🟢 Low |
| **Good for** | Self-serve SaaS, many small customers | Mid-size B2B | Enterprise, regulated (health, finance) |

> 💡 Many products are **hybrid**: small tenants in a shared pool, big or regulated tenants in their own database. Design the code so the *tenant → database* lookup is one function.

## Identify the tenant on every request

```mermaid
sequenceDiagram
    participant U as User
    participant G as Gateway
    participant A as App
    participant DB as Database
    U->>G: GET acme.myapp.com/invoices (token)
    G->>G: Resolve tenant from subdomain or JWT claim
    G->>A: Request + tenantId=acme
    A->>DB: SET app.tenant_id = 'acme'; SELECT ...
    DB-->>A: Only acme's rows
```

Take the tenant from a **trusted** place (verified JWT claim or subdomain mapped server-side), **never** from a client-supplied form field.

```ts
// Express middleware: resolve once, carry everywhere
app.use(async (req, res, next) => {
  const tenantId = req.auth.claims.tenant_id;           // from verified token
  if (!tenantId) return res.sendStatus(403);
  req.ctx = { tenantId };
  next();
});
```

## Enforce isolation in the database, not only in code

If every query must remember `WHERE tenant_id = ?`, one forgotten clause leaks data. **Row-Level Security (RLS)** in PostgreSQL makes the database enforce it:

```sql
ALTER TABLE invoices ENABLE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation ON invoices
  USING (tenant_id = current_setting('app.tenant_id')::uuid);
```

```ts
// Per request, inside a transaction
await db.query("SELECT set_config('app.tenant_id', $1, true)", [req.ctx.tenantId]);
const rows = await db.query("SELECT * FROM invoices");   // RLS filters automatically
```

Add a composite index starting with `tenant_id`, for example `(tenant_id, created_at)`, and include `tenant_id` in every unique constraint.

## Beyond the database

| Layer | Tenant-aware concern |
| --- | --- |
| **Cache** | Prefix keys: `tenant:acme:invoice:42`. A missing prefix leaks data |
| **Files (S3)** | `s3://bucket/tenants/acme/...` with IAM conditions per prefix |
| **Search** | One index with a tenant filter, or an index per big tenant |
| **Queues and jobs** | Put `tenantId` in every message; per-tenant concurrency limits |
| **Logs and metrics** | Tag with `tenantId` for debugging and billing |
| **Config and features** | Plans and feature flags per tenant |
| **Encryption** | Optional per-tenant keys (KMS) for enterprise |

## Noisy neighbours: fairness

One tenant running a giant export shouldn't slow everyone else.

```mermaid
flowchart LR
    R[Requests] --> RL{{"Per-tenant<br/>rate limit + quota"}} --> App
    App --> Q[("Job queue<br/>fair scheduling per tenant")]
    Q --> W[Workers]
```

- Rate limits and quotas **per tenant** (token bucket keyed by tenantId).
- Fair queues so one tenant can't fill the queue.
- Move a heavy tenant to **its own database or cluster** (the hybrid model).

## Onboarding and lifecycle

```text
Sign up → create tenant row → (provision schema/DB if silo) → seed defaults
        → create admin user → send invite → start trial/billing
Offboard → export data → soft-delete → purge after retention period
```

Automate this. Manual tenant setup doesn't scale past ten customers.

## Common mistakes

| Mistake | Fix |
| --- | --- |
| Trusting a `tenantId` sent by the client | Derive it from the verified token |
| Relying on `WHERE` clauses alone | Add RLS or a tenant-scoped repository |
| Unprefixed cache keys | Central key builder that requires a tenant |
| Tests that use a single tenant | Always test with **two** tenants and assert no cross-reads |
| Picking DB-per-tenant for 50,000 tiny customers | Start pooled; promote big tenants later |

## Key takeaways

- Multi-tenancy = one product, many isolated customers.
- Pick **shared schema** (cheap, scalable), **schema per tenant** (middle) or **DB per tenant** (strongest); hybrids are common.
- Resolve the tenant from a **trusted** source and enforce it with **RLS** as a second line of defence.
- Make **cache, files, queues, logs and search** tenant-aware too.
- Plan for **noisy neighbours**, onboarding automation and per-tenant data export and deletion.
