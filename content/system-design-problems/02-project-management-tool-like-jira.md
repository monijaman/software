---
title: "Design a Project Management / Ticketing Tool Like Jira"
summary: "Model projects, issues, custom fields and workflows for thousands of tenants, generate PROJ-123 keys safely, keep concurrent edits from overwriting each other and serve boards and JQL-style search fast."
level: Advanced
tags: [system-design, jira, ticketing, multi-tenancy, workflows, search, optimistic-locking]
---

## The problem in context

A software company sells a Jira-like tool as SaaS. Each customer (tenant) creates projects, files issues such as `PAY-1042`, moves them across a board (`To Do → In Progress → In Review → Done`), adds custom fields like "Customer impact", comments, attaches screenshots and searches with a query language: `project = PAY AND status != Done AND assignee = currentUser() ORDER BY priority DESC`.

Most tenants have 20 users. A few have 50,000 users and 30 million issues. Monday at 9:00 a.m. every team opens its board at once, and two engineers often edit the same issue during a busy incident.

The interviewer usually gives either "Design Jira" or "Design a ticketing system like Jira". They are the same problem: a multi-tenant, workflow-driven record system with strong per-issue correctness and flexible search.

## What must be true

- An issue key such as `PAY-1042` is unique within its project, never reused and generated without gaps that confuse users under normal operation.
- A status change obeys the project's workflow: you cannot move `To Do → Done` if the workflow does not allow it, and a transition's validators (for example "resolution required") run atomically with the change.
- Two people editing the same issue never silently overwrite each other.
- A user never sees an issue, comment or search result they lack permission for, including in search counts and autocomplete.
- Board loads in under 500 ms p95, issue view under 300 ms p95, and search reflects an edit within a few seconds.
- One huge tenant must not slow down everybody else.

## Practical response

1. **Partition by tenant.** Every row carries `tenant_id`; tenants are placed on database shards through a directory service. Large tenants get their own shard.

2. **Keep the issue in a relational store.** Issues, workflow state, comments and custom field values live in PostgreSQL per shard. That is the source of truth.

3. **Generate keys per project atomically.** `UPDATE projects SET next_issue_number = next_issue_number + 1 ... RETURNING` inside the same transaction that inserts the issue.

4. **Protect edits with optimistic concurrency.** Every issue has a `version`. Updates send the version they read; the database rejects a stale one and the client merges or retries.

5. **Run transitions as a state machine.** The workflow is data (states, allowed transitions, validators, post-functions). The service validates and applies the transition in one transaction and writes an outbox event.

6. **Search from a separate index.** An outbox/CDC pipeline feeds a search cluster that executes the query language with permission filters. Boards are search queries too.

7. **Fan out side effects asynchronously.** Notifications, automation rules, webhooks and the activity stream consume the issue events; none of them sits on the edit path.

### Walk through a failure and recovery

At 10:14 during an incident, Asha changes priority to `Highest` while Ben edits the description. Both read version 17. Asha's update commits as version 18. Ben's request arrives with `expected_version = 17`; the update matches zero rows and the API returns `409 Conflict` with the current issue. The client sees that Ben only changed the description and Asha only changed priority, so it re-submits Ben's field-level change against version 18 automatically. If both had changed the description, the client would show a "this issue changed while you were editing" merge dialog.

Five minutes later the search indexer falls behind because a large tenant bulk-imports 2 million issues. Boards come from search, so cards could show a stale column. The fix is to put bulk imports on a separate low-priority indexing lane, and for the issue a user just edited, the UI overlays the authoritative value from the write response ("read your own writes") instead of waiting for the index.

## How to prove it worked

- Run a concurrency test: 50 clients create issues in the same project simultaneously; assert keys are 1..N with no duplicates.
- Run 20 clients editing the same issue with random fields; assert no lost update (every accepted change appears in the history).
- Measure indexing lag p99 during a 2-million-issue import in one tenant while measuring board latency in another tenant.
- Permission test: a user removed from a project must stop seeing its issues in search within the stated SLA.

### Check your understanding

Why is a global auto-increment ID not enough to produce `PAY-1042`? What happens to the key when an issue is moved from project `PAY` to project `OPS`?

---

## Concepts and implementation details

## Requirements

**Functional**

- Tenants, users, groups, projects, roles and permission schemes.
- Issues with type (bug, story, task, epic), summary, description, assignee, reporter, priority, labels, links, parent/sub-tasks and custom fields.
- Configurable workflows per project and issue type, with transitions, conditions, validators and post-functions.
- Kanban/Scrum boards, sprints, backlog ranking (drag-and-drop order).
- Comments, mentions, attachments, watchers.
- Query language search, saved filters, dashboards.
- Activity history (who changed what and when) and audit log.
- Events for notifications, webhooks and automation.

**Non-functional**

- Strong consistency per issue; eventual consistency for search (seconds).
- 99.95% availability for read and edit paths.
- Tenant isolation for data and for performance (noisy neighbours).
- Data residency: a tenant may require its data in a region.

## Back-of-envelope estimation

| Quantity | Assumption | Result |
| --- | --- | --- |
| Tenants | 200,000 | — |
| Daily active users | 10 million | — |
| Issue reads | 50 views/user/day | 500 M/day ≈ 6,000/s avg, ~30,000/s peak |
| Board/search queries | 30/user/day | 300 M/day ≈ 3,500/s avg, ~18,000/s peak |
| Issue writes (create + edit + transition + comment) | 10/user/day | 100 M/day ≈ 1,200/s avg, ~6,000/s peak |
| Total issues | 200 k tenants × avg 15 k | 3 billion issues |
| Issue row + fields | ~4 KB with custom fields | ~12 TB primary data |
| Change history | 20 changes/issue × 300 B | ~18 TB |
| Attachments | 5 MB avg, 10% of issues | ~1.5 PB in object storage |

Reads dominate, but the writes are small and need transactions; a few dozen sharded PostgreSQL clusters handle 6,000 writes/s easily. The search cluster is the heavier component.

## API

```text
POST   /projects                                   create project
POST   /issues                                     { projectKey, type, summary, fields } -> { key: "PAY-1042", version: 1 }
GET    /issues/{key}?expand=comments,history
PATCH  /issues/{key}        If-Match: "17"         { fields: { priority: "Highest" } }
POST   /issues/{key}/transitions                   { transitionId: 31, fields: { resolution: "Fixed" } }
GET    /issues/{key}/transitions                   allowed transitions for current user + state
POST   /issues/{key}/comments                      { body }
POST   /issues/{key}/attachments                   -> pre-signed upload URL
GET    /search?jql=...&startAt=0&maxResults=50     paginated, permission-filtered
GET    /boards/{id}/issues?sprint=active
PUT    /boards/{id}/rank                           { issueKey, after: "PAY-1040" }
POST   /webhooks                                   subscribe to issue events
```

`If-Match` carries the version (or ETag) for optimistic concurrency. Transitions are a separate endpoint because they run workflow logic rather than a free-form field update.

## Data model

```sql
CREATE TABLE projects (
  tenant_id          BIGINT NOT NULL,
  project_id         BIGINT NOT NULL,
  project_key        TEXT   NOT NULL,          -- "PAY"
  name               TEXT   NOT NULL,
  workflow_scheme_id BIGINT NOT NULL,
  permission_scheme_id BIGINT NOT NULL,
  next_issue_number  BIGINT NOT NULL DEFAULT 1,
  PRIMARY KEY (tenant_id, project_id),
  UNIQUE (tenant_id, project_key)
);

CREATE TABLE issues (
  tenant_id    BIGINT NOT NULL,
  issue_id     BIGINT NOT NULL,               -- immutable internal id
  project_id   BIGINT NOT NULL,
  issue_number BIGINT NOT NULL,               -- 1042
  issue_type   TEXT   NOT NULL,
  status_id    BIGINT NOT NULL,
  summary      TEXT   NOT NULL,
  description  TEXT,
  assignee_id  BIGINT,
  reporter_id  BIGINT NOT NULL,
  priority     SMALLINT,
  rank         TEXT,                          -- lexicographic rank for boards
  security_level_id BIGINT,                   -- issue-level security
  version      INT    NOT NULL DEFAULT 1,
  created_at   TIMESTAMPTZ NOT NULL,
  updated_at   TIMESTAMPTZ NOT NULL,
  PRIMARY KEY (tenant_id, issue_id),
  UNIQUE (tenant_id, project_id, issue_number)
);

-- Old keys stay resolvable after a move between projects
CREATE TABLE issue_keys (
  tenant_id   BIGINT NOT NULL,
  project_key TEXT   NOT NULL,
  issue_number BIGINT NOT NULL,
  issue_id    BIGINT NOT NULL,
  PRIMARY KEY (tenant_id, project_key, issue_number)
);

CREATE TABLE custom_fields (
  tenant_id BIGINT NOT NULL,
  field_id  BIGINT NOT NULL,
  name      TEXT   NOT NULL,
  type      TEXT   NOT NULL,                  -- text, number, date, select, user, multi-select
  config    JSONB  NOT NULL,
  PRIMARY KEY (tenant_id, field_id)
);

CREATE TABLE issue_field_values (
  tenant_id BIGINT NOT NULL,
  issue_id  BIGINT NOT NULL,
  field_id  BIGINT NOT NULL,
  value     JSONB  NOT NULL,
  PRIMARY KEY (tenant_id, issue_id, field_id)
);

CREATE TABLE issue_changes (               -- activity history
  tenant_id  BIGINT NOT NULL,
  issue_id   BIGINT NOT NULL,
  change_id  BIGINT NOT NULL,
  actor_id   BIGINT NOT NULL,
  field      TEXT   NOT NULL,
  old_value  JSONB,
  new_value  JSONB,
  created_at TIMESTAMPTZ NOT NULL,
  PRIMARY KEY (tenant_id, issue_id, change_id)
);

CREATE TABLE outbox (
  id         BIGSERIAL PRIMARY KEY,
  tenant_id  BIGINT NOT NULL,
  aggregate  TEXT   NOT NULL,               -- "issue"
  aggregate_id BIGINT NOT NULL,
  event_type TEXT   NOT NULL,               -- issue_created, issue_updated, transitioned
  payload    JSONB  NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
```

Custom fields: an `issue_field_values` table (entity-attribute-value with typed JSON) keeps the schema stable for thousands of tenant-defined fields. An alternative is a single `custom JSONB` column on `issues` with GIN indexes. Either way, **search does not run on this table**; it runs on the index where each custom field becomes a typed field (`cf_10020: "High"`).

## Architecture

```mermaid
flowchart LR
  U[Web / mobile / API clients] --> GW[API gateway<br/>auth, rate limit,<br/>tenant routing]
  GW --> IS[Issue service]
  GW --> SS[Search service]
  GW --> BS[Board service]
  IS --> DIR[(Tenant directory<br/>tenant to shard)]
  IS --> DB[(PostgreSQL shards<br/>issues, workflows,<br/>history, outbox)]
  IS --> OBJ[(Object storage<br/>attachments)]
  DB -- outbox / CDC --> BUS[[Event bus<br/>partitioned by issue_id]]
  BUS --> IDX[Indexer] --> ES[(Search cluster<br/>per-tenant routing)]
  SS --> ES
  BS --> ES
  BUS --> NOTIF[Notification service]
  BUS --> AUTO[Automation engine]
  BUS --> HOOK[Webhook dispatcher]
  BUS --> ACT[Activity stream]
  IS --> CACHE[(Redis<br/>permission + issue cache)]
```

## Deep dive 1: issue key generation

The key must be per project, sequential and safe under concurrency. Do it in the same transaction as the insert:

```sql
BEGIN;
UPDATE projects
   SET next_issue_number = next_issue_number + 1
 WHERE tenant_id = $1 AND project_id = $2
RETURNING next_issue_number - 1 AS issue_number;

INSERT INTO issues (tenant_id, issue_id, project_id, issue_number, ...)
VALUES ($1, $snowflake_id, $2, $issue_number, ...);
INSERT INTO issue_keys (...) VALUES ($1, 'PAY', $issue_number, $snowflake_id);
INSERT INTO outbox (...) VALUES (..., 'issue_created', ...);
COMMIT;
```

The row lock on the project serializes creations **within one project**, which is fine: even a busy project creates a few issues per second. If the transaction rolls back, the number is not consumed. Different projects never contend.

Why not a global sequence? It would give `PAY-883421`, not a per-project counter. Why not `MAX(issue_number)+1`? Two transactions read the same max and collide.

**Moving an issue** from `PAY` to `OPS` allocates a new `OPS-77` key but keeps the same `issue_id`. The old key stays in `issue_keys`, so links to `PAY-1042` still redirect.

## Deep dive 2: workflows as data, transitions as transactions

A workflow is a graph stored per tenant:

```json
{
  "states": ["To Do", "In Progress", "In Review", "Done"],
  "transitions": [
    { "id": 11, "name": "Start",  "from": ["To Do"], "to": "In Progress",
      "conditions": ["isAssignee"] },
    { "id": 31, "name": "Resolve", "from": ["In Review"], "to": "Done",
      "validators": [{ "fieldRequired": "resolution" }],
      "postFunctions": ["setResolutionDate", "clearAssignee"] }
  ]
}
```

Applying a transition:

```text
transition(issueKey, transitionId, fields, expectedVersion):
  issue = load issue FOR UPDATE
  if issue.version != expectedVersion -> 409
  t = workflow(issue).transition(transitionId)
  require issue.status in t.from
  require all t.conditions(user, issue)       # permission-like checks
  require all t.validators(fields)            # e.g. resolution present
  apply fields + set status = t.to
  run synchronous post-functions (field updates only)
  version += 1; write issue_changes rows; write outbox event
  commit
```

Keep synchronous post-functions to pure data updates on the same issue. Anything that touches other systems (send email, call webhook, update a linked issue in another project) is an asynchronous consumer of the event. That keeps the transaction short and the failure surface small.

Workflow edits must not break existing issues: publishing a new workflow version maps old states to new ones, and issues in removed states are migrated in a background job.

## Deep dive 3: optimistic concurrency and field-level merges

```sql
UPDATE issues
   SET priority = $new, version = version + 1, updated_at = now()
 WHERE tenant_id = $t AND issue_id = $id AND version = $expected
```

Zero rows updated means someone else got there first. The API returns `409` with the current issue. Because a PATCH names only the fields it changes, the client (or server) can auto-merge when the conflicting changes touch different fields. Comments are separate rows and never conflict. Pessimistic locking would hold locks across a human's think time, which is unacceptable.

## Deep dive 4: search, boards and permissions

The query language is parsed into an AST and compiled into the search engine's query DSL:

```text
project = PAY AND status != Done AND assignee = currentUser()
  ->  bool.filter: [ tenant_id=42, project_id=7, assignee_id=1001 ]
      bool.must_not: [ status_category=done ]
      + permission filter
```

**Permission filtering must be in the query, not after it.** Post-filtering 50 results breaks pagination and leaks counts. Each indexed issue carries `project_id` and `security_level_id`; at query time the service resolves the user's browsable project IDs and security levels (cached in Redis, invalidated on permission change) and adds them as a filter. Large tenants use routing (`routing=tenant_id`) or a dedicated index so a query touches one shard group.

Boards are saved queries plus column mapping (status → column) and a rank. Ranking uses a **lexicographic rank string** (e.g. LexoRank style: inserting between `"0|hzzzzz"` and `"0|i00000"` produces a midpoint string) so drag-and-drop updates one row, not the whole column. Occasional rebalancing rewrites ranks in the background when strings grow long.

## Multi-tenancy and sharding

- **Shard key: `tenant_id`.** All of a tenant's projects, issues and history are on one shard, so cross-project queries within a tenant (links, epics) are local transactions.
- A **tenant directory** maps tenant → cell/shard/region. Small tenants share shards; a tenant above a threshold (say 5 M issues) moves to a dedicated shard via online migration (dual-write or logical replication, then cut over).
- **Cells:** groups of shards with their own services and search cluster. A bad deploy or an overloaded cell affects only a fraction of tenants.
- **Noisy neighbours:** per-tenant rate limits at the gateway, per-tenant query cost limits on search (max clauses, timeout), and separate bulk-import queues.

## Attachments, comments and activity

- Attachments go directly to object storage with a pre-signed URL; the issue stores metadata (name, size, hash, scan status). A virus scanner marks the attachment `clean` before downloads are allowed.
- Comments are their own table keyed by `(tenant_id, issue_id, comment_id)` and their own outbox events (mentions trigger notifications).
- The activity stream is built from `issue_changes`; the audit log for admin actions (permission scheme changed, user removed) is an append-only, separately retained store.

## Failure modes

| Failure | Effect | Mitigation |
| --- | --- | --- |
| Two creates in same project at once | Duplicate key | Row lock on `projects` counter + unique `(project_id, issue_number)` |
| Concurrent edits | Lost update | Version check, 409, field-level auto-merge |
| Search indexer lag | Board shows old column | Separate bulk lane, read-your-writes overlay, lag alert |
| Outbox relay down | No notifications/automation | Events stay in outbox; relay resumes from last ID; consumers are idempotent by event ID |
| Permission cache stale | User sees removed project | Invalidate on change event; short TTL; final check on issue open |
| Huge tenant import | Shard CPU saturated | Throttled import jobs, dedicated shard for large tenants |
| Shard primary fails | Tenants on shard cannot write | Synchronous standby, automated failover, cell isolation |
| Workflow edited mid-flight | Issues in deleted state | Versioned workflows with state mapping migration |

## Trade-offs

| Decision | Option A | Option B | Choice |
| --- | --- | --- | --- |
| Custom fields | EAV table | JSONB column | Either; search index is where querying happens |
| Search consistency | Synchronous index update | Async via outbox | Async + read-your-writes overlay |
| Concurrency | Pessimistic locks | Optimistic versions | Optimistic: human think time is long |
| Tenancy | Shared tables, tenant column | Database per tenant | Shared for small, dedicated shard for large |
| Board ordering | Integer positions | Lexicographic rank | Lexicographic: one-row update per drag |
| Side effects | In the transaction | Event consumers | Events: short transactions, isolated failures |

## Common interview follow-ups

- **How do you implement "watchers get notified"?** The notification service consumes `issue_updated`, loads watchers, applies user preferences and batching, and hands off to the notification system (see [Design a Reliable Notification System](/learn/system-design-l6/notification-system)).
- **How would you support `ORDER BY` on a custom field?** Index each custom field as a typed field (keyword, number, date) in the search engine; sort there, never in the database.
- **How do you delete a tenant (GDPR)?** Mark the tenant deleted, stop access, then background-delete shard rows, index documents, attachments and backups per retention policy; record proof of deletion.
- **How do you handle an issue linked across tenants?** You don't. Links are within one tenant, which keeps the shard key valid.
- **What if one project creates 100 issues/s via API?** The counter row becomes hot. Allocate numbers in small blocks per app node (gaps become possible) or rate-limit; most products choose the rate limit because gapless keys are a user expectation.
- **How do you rebuild the search index?** Build a new index from a database snapshot plus replay of the event stream from the snapshot position, then switch an alias.
