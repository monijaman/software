---
title: "Design a Search System for Knowledge Base Articles"
summary: "Index millions of help-center and wiki articles through an outbox pipeline, rank them with BM25 plus semantic signals, enforce per-user permissions inside the query and reindex without downtime."
level: Advanced
tags: [system-design, search, elasticsearch, opensearch, bm25, permissions, embeddings, autocomplete]
---

## The problem in context

A company hosts knowledge bases for 50,000 customer organizations. Each organization has public help articles plus internal pages restricted to certain teams. An agent types `reset 2fa for sso users` and expects the right internal runbook in the first three results. A customer types `pasword reset` (typo) on the public help center and should still find "Reset your password".

Today search is a `LIKE '%term%'` query on the article table. It is slow, ignores relevance, cannot handle typos and once returned a restricted HR page title in the results list.

## What must be true

- A user never sees a result, snippet, count or suggestion from an article they cannot read.
- A published or edited article appears in search within 10 seconds; an unpublished or permission-revoked article disappears within 10 seconds.
- Search p95 under 200 ms, autocomplete p95 under 50 ms.
- Results are relevant: the team can measure relevance and improve it without guessing.
- Reindexing (mapping change, new analyzer) happens without search downtime.

## Practical response

1. **Keep the article database as the source of truth.** Every write also inserts an outbox row (`article_changed`, `acl_changed`) in the same transaction.

2. **Stream changes to an indexer.** A relay publishes outbox events to a log; indexers load the current article, render it to plain text, compute fields (title, headings, body, labels, space, ACL principals, embedding) and upsert the document by article ID with an external version.

3. **Use an inverted index** (OpenSearch/Elasticsearch) with language analyzers, BM25 scoring and field boosts (title > headings > body).

4. **Filter permissions inside the query.** Each document stores the list of principals allowed to read it. The query adds a filter `allowed_principals ∈ user's groups ∪ {user, "public"}`.

5. **Add typo tolerance, autocomplete and semantic matching** step by step: fuzzy matching on title, an edge n-gram or completion field for prefixes, and vector search for natural-language questions, combined with reciprocal rank fusion.

6. **Log every query and click** so you can find zero-result queries, poor rankings and test changes offline and with A/B experiments.

### Walk through a failure and recovery

An admin restricts the "Layoff plan" page to the HR group at 14:02. The ACL change writes `acl_changed` to the outbox. The relay is down for 3 minutes, so the index still says `allowed_principals: [all-employees]`. During that window an engineer searches "layoff" and the page is matched.

Two layers prevent the leak. First, the search service runs a **post-check** on the final page of results against the authoritative permission service (cheap: at most 20 IDs, cached), dropping anything now forbidden. Second, the alerting on outbox lag pages the on-call engineer after 60 seconds. Once the relay recovers, it publishes from its last offset, and the indexer re-reads the article's current ACL (not the event payload), so even out-of-order events converge to the correct state.

## How to prove it worked

- Permission test suite: for random (user, article) pairs, the search results equal the set the permission service allows. Run it after every mapping or query change.
- Measure end-to-end freshness: publish a canary article every minute and measure time until it is searchable; alert above 10 seconds.
- Relevance: maintain a judged query set (query → expected top articles) and track NDCG@10 / MRR offline before shipping ranking changes; track click-through rate and zero-result rate online.
- Reindex rehearsal: build a new index version while serving traffic and switch the alias; search error rate must stay flat.

### Check your understanding

Why is "search everything, then remove forbidden results" worse than filtering in the query, even if it never leaks a title?

---

## Concepts and implementation details

## Requirements

**Functional**

- Full-text search over title, headings, body, labels, attachments' extracted text.
- Filters: space/category, author, label, last updated, language, article type.
- Typo tolerance, synonyms (`2fa` ↔ `two-factor`), stemming (`resetting` → `reset`).
- Autocomplete on titles and popular queries.
- Highlighted snippets.
- Natural-language question matching ("why can't I log in with Okta").
- Permission-aware results for internal content; public help-center search for anonymous users.
- Search analytics for admins.

**Non-functional**

- Freshness ≤ 10 s; search p95 ≤ 200 ms; autocomplete p95 ≤ 50 ms.
- 99.9% availability; degrade to keyword-only if the vector component fails.
- Tenant isolation: one tenant's reindex or query storm must not slow others.

## Back-of-envelope estimation

| Quantity | Assumption | Result |
| --- | --- | --- |
| Articles | 50,000 tenants × avg 2,000 | 100 M articles |
| Average indexed text | 8 KB per article | 800 GB raw text; index ~1.2–1.5× → ~1.2 TB |
| Replicas | 1 primary + 1 replica | ~2.4 TB on search nodes |
| Embeddings | 768 dims × 4 bytes, 3 chunks/article | 9 KB/article → ~900 GB (int8 quantized ~230 GB) |
| Searches | 20 M/day | ~230/s avg, ~1,500/s peak |
| Autocomplete | 5 keystrokes per search (debounced) | ~7,500/s peak |
| Article writes | 2 M edits/day | ~25/s avg, bursts of 2,000/s from imports |

The write rate is low; the cost is in index size and query fan-out across shards. Size shards at 20–50 GB, so about 40–60 primary shards for the shared index.

## API

```text
GET  /search?q=reset+2fa&space=IT&label=sso&lang=en&cursor=...&limit=20
     -> { results: [{ id, title, snippet, url, score, updatedAt }], nextCursor, total: "100+" }
GET  /search/suggest?q=pass        -> ["password reset", "Password policy", ...]
POST /search/feedback              { queryId, articleId, action: "click" | "helpful" | "not_helpful" }
GET  /admin/search/analytics?from=...&to=...   top queries, zero-result queries, CTR
POST /admin/search/synonyms        { terms: ["2fa", "two-factor", "mfa"] }

Internal
POST /internal/reindex             { tenantId?, indexVersion }
```

Return `total` as an approximation ("100+") for large result sets: exact counts across shards are expensive and can leak information about restricted content.

## Data model

Source of truth (relational):

```sql
CREATE TABLE articles (
  tenant_id   BIGINT NOT NULL,
  article_id  BIGINT NOT NULL,
  space_id    BIGINT NOT NULL,
  title       TEXT   NOT NULL,
  body_json   JSONB  NOT NULL,      -- structured editor content
  status      TEXT   NOT NULL,      -- draft | published | archived
  language    TEXT   NOT NULL,
  version     BIGINT NOT NULL,
  updated_at  TIMESTAMPTZ NOT NULL,
  PRIMARY KEY (tenant_id, article_id)
);

CREATE TABLE article_restrictions (
  tenant_id    BIGINT NOT NULL,
  article_id   BIGINT NOT NULL,
  principal    TEXT   NOT NULL,     -- "group:hr", "user:1001", "public"
  PRIMARY KEY (tenant_id, article_id, principal)
);
```

Search document:

```json
{
  "id": "42:981233",
  "tenant_id": 42,
  "space_id": 7,
  "title": "Reset two-factor authentication for SSO users",
  "headings": ["Before you start", "Reset from the admin console"],
  "body": "plain text rendered from body_json ...",
  "labels": ["sso", "2fa"],
  "language": "en",
  "status": "published",
  "allowed_principals": ["group:it-support", "group:admins"],
  "updated_at": "2026-11-18T10:12:00Z",
  "popularity": 0.73,
  "embedding": [0.012, -0.044, ...],
  "doc_version": 57
}
```

`doc_version` is used as an **external version** on upsert: the engine rejects an update whose version is lower than the stored one, so a delayed old event cannot overwrite a newer document.

## Architecture

```mermaid
flowchart LR
  ED[Editor / admin UI] --> API[Article service]
  API --> DB[(Article DB<br/>articles, ACLs, outbox)]
  DB -- outbox relay / CDC --> LOG[[Change log<br/>partitioned by article]]
  LOG --> IDX[Indexer workers<br/>render, enrich, embed]
  IDX --> EMB[Embedding model]
  IDX --> ES[(Search cluster<br/>alias: kb-current)]
  U[Users] --> SS[Search service<br/>parse, rewrite, permissions]
  SS --> PERM[Permission service<br/>user to groups, cached]
  SS --> ES
  SS --> AC[(Autocomplete index)]
  SS --> QLOG[[Query + click log]]
  QLOG --> AN[Analytics + relevance tuning]
```

## Deep dive 1: the inverted index and BM25

An inverted index maps each term to the list of documents containing it (postings list), with term frequency and positions:

```text
"reset"  -> [doc 12 (tf=3, pos 1,40,88), doc 981233 (tf=2), ...]
"2fa"    -> [doc 981233 (tf=4), doc 55 (tf=1), ...]
```

A query intersects/unions postings lists and scores each candidate with **BM25**:

```text
score(d, q) = Σ over terms t in q:
  IDF(t) · tf(t,d)·(k1+1) / ( tf(t,d) + k1·(1 − b + b·|d|/avgdl) )
```

- **IDF** rewards rare terms (`2fa` matters more than `the`).
- **tf saturation** (`k1 ≈ 1.2`) stops a page that repeats "reset" 40 times from winning.
- **Length normalization** (`b ≈ 0.75`) stops long pages from matching everything.

Practical relevance tuning on top of BM25:

```json
{
  "query": {
    "function_score": {
      "query": {
        "bool": {
          "must": { "multi_match": {
            "query": "reset 2fa for sso users",
            "fields": ["title^4", "headings^2", "labels^2", "body"],
            "type": "best_fields" } },
          "filter": [
            { "term":  { "tenant_id": 42 } },
            { "term":  { "status": "published" } },
            { "terms": { "allowed_principals": ["user:1001", "group:it-support", "group:all", "public"] } }
          ]
        }
      },
      "functions": [
        { "field_value_factor": { "field": "popularity", "modifier": "log1p" } },
        { "gauss": { "updated_at": { "scale": "180d", "decay": 0.5 } } }
      ],
      "boost_mode": "multiply"
    }
  }
}
```

Analyzer chain per language: tokenizer → lowercase → ASCII folding → stop words (carefully: "how to" queries) → stemmer → synonym graph at query time (so synonym changes do not require reindexing).

## Deep dive 2: permission-aware search

Three options:

| Approach | How | Problem |
| --- | --- | --- |
| Post-filter | Search, then drop forbidden hits | Pages come back short or empty; counts and facets leak; deep pagination is slow |
| Pre-filter by ACL in the index | Store `allowed_principals`; filter by the user's principals | Must re-index all affected documents when an ACL changes |
| Per-user index | Separate index per user | Impossible at scale |

Use **pre-filtering**, with these details:

- Store **principals**, not users. A page readable by `group:engineering` stores one value, not 3,000 user IDs. Group membership changes then need no reindex; only the user's principal list (fetched from the permission service, cached 60 s) changes.
- **Inherited restrictions** (a page restricted because its parent is restricted) are flattened at index time into the effective principal set. When a parent's ACL changes, the indexer enqueues all descendants: a potentially large fan-out, processed in a high-priority lane.
- A user in 5,000 groups produces a huge `terms` filter. Cap it: use the engine's terms-lookup or a bitset filter cached per user, or index a coarser `space_id` filter first.
- Keep the **final-page post-check** as defence in depth for the freshness window.

## Deep dive 3: typos, autocomplete and semantic search

**Typo tolerance:** fuzzy matching with edit distance (`fuzziness: AUTO` → 0 edits for ≤2 chars, 1 for 3–5, 2 for longer) on title and headings only; fuzzy on body is slow and noisy. Add a "did you mean" from a spelling dictionary built from the corpus and popular queries.

**Autocomplete:** a separate small index of titles and popular successful queries, using edge n-grams (`pas`, `pass`, `passw`...) or a completion suggester (in-memory FST). Debounce keystrokes at 150 ms on the client, cache prefixes for public help centers at the CDN, and apply the same permission filter (titles are sensitive).

**Semantic search (hybrid):** keyword search fails on "why can't I log in with Okta" if the article says "SSO sign-in errors". Chunk each article (~300 tokens), embed chunks, store vectors in an HNSW index with the same tenant and ACL fields. At query time run both:

```text
bm25_hits   = keyword_search(q, filters)          # top 100
vector_hits = knn(embed(q), k=100, filters)       # same filters!
final = reciprocal_rank_fusion(bm25_hits, vector_hits, k=60)
      -> optional cross-encoder re-rank of top 30
```

RRF score = Σ 1 / (60 + rank). It needs no score calibration between the two systems. Apply the permission filter **inside** the kNN search (filtered HNSW), not after, for the same reasons as above. If the embedding model is down, serve keyword-only results.

## Deep dive 4: freshness and zero-downtime reindexing

**Freshness path:** DB commit → outbox → relay (≤1 s) → indexer (render + embed ~1–3 s) → index refresh interval (1 s) → searchable. Embedding is the slowest step; index text first and add the vector in a second update so keyword search is fresh immediately.

**Idempotent, ordered indexing:** partition the log by `article_id`; the indexer always re-reads the current row and writes with `version_type=external`. Deletes and unpublishes write a tombstone/delete with the version.

**Reindexing with aliases:**

```text
1. create index kb-v8 with new mapping/analyzer
2. record log position P; bulk-load kb-v8 from a DB snapshot at P
3. replay change log from P into kb-v8 (and keep writing to kb-v7)
4. when lag ≈ 0: run judged query set against kb-v8, compare metrics
5. atomically switch alias kb-current: kb-v7 -> kb-v8
6. keep kb-v7 for a day for rollback, then delete
```

## Multi-tenant index strategy

| Strategy | Good for | Risk |
| --- | --- | --- |
| One shared index, `tenant_id` filter + routing | Many small tenants | Mapping is shared; custom analyzers per tenant hard |
| Index per tenant | Few large tenants | Thousands of indices → cluster-state and shard overhead |
| Hybrid | Real SaaS | Small tenants shared, large/regulated tenants dedicated |

Use routing by `tenant_id` in the shared index so a query hits one shard instead of 60. Large tenants (or tenants with data-residency needs) get dedicated indices, possibly in a regional cluster.

## Search analytics

Log `query_id, tenant, normalized query, filters, result IDs, latency, clicks, dwell time, "helpful" votes`. Build:

- **Zero-result queries** → missing content or missing synonyms (e.g. "mfa" → add synonym).
- **Low CTR queries** → ranking problems.
- **Queries followed by a support ticket** → content gaps; high-value report for support teams.
- **Click models** for learning-to-rank later, correcting for position bias (people click result 1 more just because it is first).

Strip or hash PII from logged queries; respect tenant retention settings.

## Failure modes

| Failure | Effect | Mitigation |
| --- | --- | --- |
| Outbox relay stalls | Stale results, possible ACL leak window | Lag alert, final-page permission post-check |
| Old event applied after new | Index regresses to old content | External version on upsert; indexer re-reads current row |
| Huge ACL fan-out (parent restricted) | Thousands of reindex jobs | High-priority lane, batch bulk updates |
| Embedding service down | No vectors for new docs | Index text first; keyword-only fallback; backfill later |
| Hot tenant query storm | Cluster CPU saturation | Per-tenant rate limits, query timeouts, dedicated index |
| Bad mapping change | Broken relevance | Alias switch after judged-set check; rollback alias |
| Node loss | Shards unavailable | Replicas across zones; adaptive replica selection |

## Trade-offs

| Decision | Option A | Option B | Choice |
| --- | --- | --- | --- |
| Index update | Synchronous with write | Async outbox | Async; seconds of lag accepted |
| Permissions | Post-filter | Pre-filter + post-check | Pre-filter, post-check last page |
| ACL representation | User IDs | Principals (groups) | Principals; membership changes free |
| Semantic | Vector-only | Hybrid with BM25 | Hybrid; keywords catch exact codes/error IDs |
| Tenancy | Index per tenant | Shared + routing | Hybrid by tenant size |
| Counts | Exact | Approximate | Approximate beyond a threshold |

## Common interview follow-ups

- **Why not search in PostgreSQL full-text?** It works for small corpora and is a good start. At 100 M documents with fuzzy matching, synonyms, autocomplete, highlighting and vectors, a dedicated engine scales and tunes better.
- **How do you search attachments?** Extract text (PDF, DOCX) in the indexer pipeline with size and time limits, index as a child field with lower boost.
- **How do you support multiple languages?** Detect language per article, use per-language fields (`body.en`, `body.de`) with the right analyzer, and query the user's language fields first.
- **How would you add learning-to-rank?** Generate features (BM25 score, title match, freshness, popularity, vector similarity), train on judged + click data, re-rank the top 100 with the model.
- **What if a user loses access while viewing results?** Opening an article always checks permission against the source of truth, independent of search.
