---
title: "Design a Version Control System for Documentation"
summary: "Keep every version of every wiki page cheaply, show readable diffs, restore safely, support drafts and change requests with structured three-way merges, and stop concurrent saves from overwriting each other."
level: Advanced
tags: [system-design, version-control, documentation, diffs, content-addressed-storage, three-way-merge, wiki]
---

## The problem in context

A documentation platform (a Confluence-like wiki) holds 500 million pages for 100,000 organizations. Every save creates a version. Users want to see "what changed between v12 and v19", restore v12 after a bad edit, keep a draft while the published page stays unchanged, and, for regulated teams, propose changes through a change request that a reviewer approves and merges, like a pull request for docs.

Storing a full copy of every version is simple, but some pages have 4,000 versions of 200 KB each. Storing only diffs is compact, but opening v3 of a 4,000-version page means replaying thousands of patches.

This lesson focuses on **history**: versions, diffs, drafts, branches and merges. Real-time co-editing (cursors, operational transforms/CRDTs, live sync) is a separate problem covered in [Collaborative Document Editing & Real-Time Sync](/learn/system-design-l6/collaborative-document-editing). The two connect at one point: a co-editing session periodically produces a version in this history system.

## What must be true

- A published version is immutable and always retrievable until retention policy deletes it.
- Two people saving the same page from the same base never silently lose one save.
- Opening any version takes under 300 ms p95, regardless of how many versions exist.
- Restore creates a **new** version equal to the old content; it never rewrites history.
- Storage grows roughly with the amount of changed content, not with versions × page size.
- Attachments referenced by a version stay retrievable with that version.

## Practical response

1. **Separate metadata from content.** A `page_versions` table holds (page, version number, parent, author, message, content hash). Content lives in a blob store keyed by hash.

2. **Store content as snapshots plus deltas.** Every Nth version (or when the delta chain gets too large) store a full snapshot; between snapshots store deltas against the previous version. Reading any version needs at most one snapshot plus a bounded number of deltas.

3. **Use content-addressed blocks.** Split the structured document into blocks (paragraphs, tables, macros), hash each block, and store each unique block once. Unchanged blocks are shared across versions and across copied pages.

4. **Save with optimistic concurrency.** A save sends `base_version`. If the page's head is still `base_version`, the save becomes `base_version + 1`; otherwise the server attempts a three-way merge or returns a conflict.

5. **Model drafts and change requests as branches.** A draft or change request is a branch pointer starting from a base version. Merging applies a structured three-way merge (base, branch, current head).

6. **Render diffs at block and word level** from the structured content, not from raw HTML.

7. **Apply retention** per space: keep all versions for N days, then thin old versions while keeping published, restored and legally held ones.

### Walk through a failure and recovery

Maya opens the runbook at v41 and edits the "Rollback" section for 20 minutes. Meanwhile Tom fixes a typo in "Prerequisites" and saves v42. Maya clicks Save with `base_version = 41`.

The server sees head is 42, not 41. It loads base (v41), Maya's content, and head (v42), and runs a block-level three-way merge: Tom changed block `b3`, Maya changed `b9` and `b10`, so there is no overlap. The server writes v43 = merged content with parents `[42, Maya's draft]`, and tells Maya "merged with Tom's changes". If both had changed `b9`, the server would refuse with `409` and return the conflicting blocks; the editor shows both versions side by side for Maya to resolve.

Later the blob store has a partial outage while writing v43's new blocks. The version metadata row is inserted only **after** all blobs are durably written, so a failed save leaves orphaned blocks (cleaned by garbage collection) but never a version pointing at missing content.

## How to prove it worked

- Concurrency test: 30 clients save the same page from the same base; every accepted save appears in history, and no version's content is lost.
- Read-latency test on a page with 10,000 versions: p95 for random version reads stays under 300 ms.
- Storage check: a 200 KB page with 1,000 one-line edits uses roughly 200 KB × (snapshots) + small deltas, not 200 MB.
- Restore test: restoring v12 creates a new head whose hash equals v12's hash, and history still contains v13..vN.
- GC safety test: run garbage collection during active saves; no reachable block is deleted.

### Check your understanding

Why do we store a full snapshot every N versions even though deltas alone could rebuild everything? What would happen to read latency for an old version without them?

---

## Concepts and implementation details

## Requirements

**Functional**

- Create a version on every publish; optional autosave drafts that do not create published versions.
- List history with author, timestamp, message; view any version.
- Diff any two versions (block and word level), including formatting and table changes.
- Restore an old version.
- Drafts and change requests (branches) with review, approve and merge.
- Attachments versioned with the page.
- Retention policies and legal hold.
- Export a version (PDF/Markdown) and audit who viewed or restored what.

**Non-functional**

- Durability 11 nines for content (object storage).
- Version read p95 < 300 ms, save p95 < 500 ms.
- Storage efficiency: proportional to changed content.
- History is append-only and tamper-evident for regulated customers.

## Back-of-envelope estimation

| Quantity | Assumption | Result |
| --- | --- | --- |
| Pages | 500 M | — |
| Average versions/page | 25 | 12.5 B versions |
| Average page size | 40 KB structured JSON | — |
| Full copies | 12.5 B × 40 KB | **500 TB** (naive) |
| Changed content per version | ~2 KB of changed blocks | 12.5 B × 2 KB = 25 TB + snapshots |
| Snapshot every 50 versions | 500 M × (1 + 25/50) × 40 KB | ~30 TB |
| Total with dedup + compression (×3) | (25 + 30) / 3 | **~18 TB** |
| Saves | 30 M/day | ~350/s avg, ~2,000/s peak |
| Version reads (history, diff, restore) | 5 M/day | ~60/s; head reads are much higher but cached |
| Metadata rows | 12.5 B × 150 B | ~1.9 TB sharded |

The design saves roughly 25× storage over naive copies, and saves are not demanding. Read latency of old versions and correctness of merges are the hard parts.

## API

```text
GET  /pages/{id}                                  head (published) content + version
GET  /pages/{id}/versions?cursor=...              history list
GET  /pages/{id}/versions/{n}                     content of version n
GET  /pages/{id}/diff?from=12&to=19&granularity=word
POST /pages/{id}/versions                         { baseVersion: 41, content, message }
       -> 201 { version: 42 }  |  200 { version: 43, merged: true }  |  409 { conflicts: [...] }
POST /pages/{id}/restore                          { version: 12, baseVersion: 57 }  -> new version 58

POST /pages/{id}/branches                         { name: "cr-security-update", fromVersion: 57 } (draft/change request)
POST /branches/{bid}/commits                      { baseCommit, content, message }
POST /branches/{bid}/merge                        { strategy: "three-way" } -> merged version | conflicts
POST /pages/{id}/attachments                      -> upload URL; returns attachment version
```

## Data model

```sql
CREATE TABLE pages (
  tenant_id      BIGINT NOT NULL,
  page_id        BIGINT NOT NULL,
  space_id       BIGINT NOT NULL,
  head_version   INT    NOT NULL,            -- published head
  title          TEXT   NOT NULL,
  PRIMARY KEY (tenant_id, page_id)
);

CREATE TABLE page_versions (
  tenant_id      BIGINT NOT NULL,
  page_id        BIGINT NOT NULL,
  version        INT    NOT NULL,
  parent_version INT,                         -- first parent
  merge_parent   TEXT,                        -- branch commit id when merged
  author_id      BIGINT NOT NULL,
  message        TEXT,
  tree_hash      BYTEA  NOT NULL,             -- hash of ordered block-hash list
  storage_kind   TEXT   NOT NULL,             -- 'snapshot' | 'delta'
  storage_ref    TEXT   NOT NULL,             -- blob key of snapshot or delta
  delta_base     INT,                         -- version this delta applies to
  chain_depth    SMALLINT NOT NULL,           -- deltas since last snapshot
  kind           TEXT   NOT NULL,             -- 'edit' | 'restore' | 'merge'
  restored_from  INT,
  created_at     TIMESTAMPTZ NOT NULL,
  legal_hold     BOOLEAN NOT NULL DEFAULT false,
  PRIMARY KEY (tenant_id, page_id, version)
);

CREATE TABLE branches (
  tenant_id   BIGINT NOT NULL,
  branch_id   BIGINT NOT NULL,
  page_id     BIGINT NOT NULL,
  base_version INT  NOT NULL,                 -- fork point on main history
  head_commit TEXT  NOT NULL,                 -- content tree hash
  status      TEXT  NOT NULL,                 -- draft | in_review | approved | merged | abandoned
  author_id   BIGINT NOT NULL,
  PRIMARY KEY (tenant_id, branch_id)
);

CREATE TABLE version_attachments (
  tenant_id   BIGINT NOT NULL,
  page_id     BIGINT NOT NULL,
  version     INT    NOT NULL,
  attachment_name TEXT NOT NULL,
  blob_hash   BYTEA  NOT NULL,                -- content-addressed attachment bytes
  PRIMARY KEY (tenant_id, page_id, version, attachment_name)
);
```

Blob store keys:

```text
blocks/{sha256}            one block (paragraph/table/macro) – compressed JSON
trees/{sha256}             ordered list of block hashes for one version
deltas/{page}/{version}    delta from delta_base to version (block ops)
snapshots/{page}/{version} full tree materialized (for fast reads)
```

## Architecture

```mermaid
flowchart LR
  ED[Editor / co-editing session] --> VS[Version service<br/>save, merge, restore]
  UI[History & diff UI] --> VS
  VS --> META[(Metadata DB<br/>pages, versions,<br/>branches)]
  VS --> BLOB[(Object storage<br/>blocks, trees,<br/>deltas, snapshots)]
  VS --> CACHE[(Cache<br/>head + recent versions)]
  VS --> DIFF[Diff service<br/>block + word diff]
  DIFF --> BLOB
  VS -- outbox --> BUS[[Event bus]]
  BUS --> SEARCH[Search indexer]
  BUS --> NOTIF[Watchers / notifications]
  BUS --> AUDIT[(Audit log)]
  GC[Retention + GC job] --> META
  GC --> BLOB
```

## Deep dive 1: snapshots, deltas and content addressing

Three storage strategies:

| Strategy | Write cost | Read old version | Storage |
| --- | --- | --- | --- |
| Full snapshot each version | Whole page | 1 read | Huge |
| Forward deltas only | Small | Replay from v1: O(n) | Smallest |
| Snapshot every K + deltas | Small, occasional full | 1 snapshot + ≤K deltas | Small |

Use **snapshot every K deltas** with a dynamic rule: create a snapshot when `chain_depth ≥ 50` **or** cumulative delta size exceeds 50% of the page size. This bounds read cost.

**Content addressing at block level** makes even snapshots cheap: a snapshot is just a tree (list of block hashes). Unchanged blocks already exist in `blocks/`, so a "snapshot" of a 200 KB page where one paragraph changed writes one new block (~1 KB) and one tree (~2 KB of hashes).

```text
save(page, newDoc):
  blocks = split(newDoc)                       # stable block IDs from editor
  for b in blocks:
      h = sha256(canonical_json(b))
      if not blob.exists("blocks/" + h): blob.put("blocks/" + h, compress(b))
  tree = [ (b.id, h) for b in blocks ]
  treeHash = sha256(tree)
  blob.put("trees/" + treeHash, tree)          # idempotent
  # metadata row written last (see deep dive 2)
```

With block trees, "delta" becomes a cheap computed thing (which block hashes changed), so many teams store **trees for every version** and skip byte-level deltas entirely. Keep deltas for very large single blocks (a huge table) where block-level sharing does not help.

**Canonicalization** matters: serialize JSON with sorted keys and normalized whitespace, otherwise identical content produces different hashes and dedup fails.

## Deep dive 2: concurrent saves with optimistic version numbers

```sql
BEGIN;
SELECT head_version FROM pages
 WHERE tenant_id=$t AND page_id=$p FOR UPDATE;

-- if head_version = $base: fast path
INSERT INTO page_versions (..., version, parent_version, tree_hash, ...)
VALUES (..., $base + 1, $base, $treeHash, ...);
UPDATE pages SET head_version = $base + 1 WHERE tenant_id=$t AND page_id=$p;
INSERT INTO outbox (...) VALUES ('page_version_created', ...);
COMMIT;
```

If `head_version > base`, leave the transaction, run a three-way merge of (base, mine, head) outside the lock, and retry with `base = head`. The primary key `(page_id, version)` is the final guard: two writers cannot both create version 42.

Ordering for durability: **blobs first, metadata second.** A crash between them leaves unreferenced blobs, which GC removes. The reverse order would create a version pointing at nothing.

## Deep dive 3: drafts, change requests and three-way merge on structured documents

A branch stores its own commits (trees) starting from `base_version`. Merging into main uses the classic three-way algorithm, but on **blocks**, not lines:

```text
merge(base, ours=main head, theirs=branch head):
  for each block id in union(base, ours, theirs):
      b, o, t = base[id], ours[id], theirs[id]
      if o == t:            result = o                    # same change or untouched
      elif o == b:          result = t                    # only theirs changed
      elif t == b:          result = o                    # only ours changed
      elif is_text(o, t):   result = word_merge(b, o, t)  # try finer-grained merge
                            if conflict: record conflict(id)
      else:                 record conflict(id)           # e.g. both edited same table cell
  # deletions: block missing on one side and unchanged on the other -> delete
  # deleted on one side, edited on the other -> conflict
  order = merge_block_order(base.order, ours.order, theirs.order)  # list merge on ids
```

Why blocks? Line-based merge (like code VCS) works poorly for rich text: one paragraph is one long "line", and HTML formatting changes create noisy conflicts. Stable block IDs (assigned by the editor, never reused) let the system know that a paragraph moved rather than was deleted and re-added.

Table cells, lists and macros are blocks with nested children, so the merge recurses. Conflicts are returned as structured data `{ blockId, base, ours, theirs }` for the UI.

Change-request workflow:

```text
draft -> in_review (reviewers assigned, comments on blocks)
      -> approved (policy: N approvals, required reviewer group)
      -> merge: three-way merge into head
             success -> new main version (kind='merge', merge_parent=branch head)
             conflicts -> author rebases branch on new head, resolves, re-requests review
```

A simple **draft** (unpublished edits by one person) is the same mechanism with an automatic merge on publish.

## Deep dive 4: diff rendering

For history views compute diffs on demand and cache them:

1. **Block diff:** compare ordered block-id lists (Myers / LCS) → inserted, deleted, moved, modified blocks.
2. **Inline diff** for modified text blocks: word-level LCS, with semantic cleanup (merge tiny adjacent changes so the diff reads well).
3. **Attribute diff:** formatting changes (bold, link targets) shown as annotations, not deletions + insertions.
4. Tables: diff row/cell structure, then cell contents.

Cache key: `diff:{page}:{from}:{to}:{granularity}`. Versions are immutable, so cached diffs never go stale.

## Restore, attachments and retention

- **Restore** = new version with the old tree hash, `kind='restore'`, `restored_from=12`. No data rewrite, constant cost.
- **Attachments** are content-addressed blobs. Each version records which attachment hash it references (`version_attachments`), so viewing v12 shows the diagram as it was at v12. Uploading a new attachment revision does not affect older page versions.
- **Retention:** policies like "keep everything 90 days, then keep weekly versions for 2 years, always keep restored/merged/published milestones and legal-hold versions". Thinning deletes metadata rows; blocks are deleted only by GC.
- **Garbage collection** (mark and sweep): mark all block/tree hashes reachable from live version rows and branches; sweep unreferenced blobs older than a grace period (e.g. 7 days) so in-flight saves (blobs written, metadata not yet) are never removed.
- **Tamper evidence** (regulated tenants): include the previous version's hash in each version's hash, forming a hash chain; publish periodic chain heads to an append-only audit store.

## Failure modes

| Failure | Effect | Mitigation |
| --- | --- | --- |
| Concurrent saves from same base | Lost update | Version check under lock + three-way merge or 409 |
| Crash after blob write, before metadata | Orphan blobs | Metadata written last; GC with grace period |
| GC deletes block during save | Version references missing block | Grace period; mark phase includes recent writes |
| Long delta chain | Slow old-version reads | Snapshot when depth or delta size exceeds threshold |
| Non-canonical JSON | Dedup fails, storage grows | Canonical serialization before hashing |
| Merge of structural edits (table) | Corrupted table | Recursive structural merge; conflict instead of guess |
| Huge page (5 MB) saved every 5 s by autosave | Storage and write load | Autosave to draft branch; collapse drafts on publish |

## Trade-offs

| Decision | Option A | Option B | Choice |
| --- | --- | --- | --- |
| Storage | Full copies | Block trees + occasional deltas | Block trees: dedup and fast reads |
| Merge unit | Lines | Blocks with stable IDs, then words | Blocks: fewer false conflicts |
| Concurrency | Lock page while editing | Optimistic base version | Optimistic + auto-merge |
| Diffs | Precompute on save | Compute on demand + cache | On demand; most pairs never viewed |
| Restore | Rewrite head to old version | New version with old content | New version: history stays append-only |
| Retention | Keep all forever | Policy-based thinning | Policy, with legal hold override |

## Common interview follow-ups

- **How is this different from git?** Same ideas (content addressing, trees, three-way merge, branches), but the merge unit is a structured block, users are non-technical (auto-merge whenever safe), and history is linear per page for readers even when branches existed.
- **How does real-time co-editing fit?** The collaboration server holds the live state; it checkpoints to this service every few minutes or on session end, producing a version authored by all participants. See [Collaborative Document Editing](/learn/system-design-l6/collaborative-document-editing).
- **How do you move a page between spaces with full history?** Metadata rows move (or keep their page ID with a new space ID); blobs stay because they are content-addressed.
- **How do you show "who wrote this paragraph" (blame)?** Walk versions backwards per block hash; the first version where the block's hash changed is its author. Cache per page.
- **How do you scale metadata?** Shard by `tenant_id`; per-page history is small and always single-shard.
