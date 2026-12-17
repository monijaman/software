---
title: "Design a Scalable Authentication and Authorization System"
summary: "Prove who the caller is and decide what they may do, for millions of users and services: password and SSO login, MFA, token lifecycles with rotation and revocation, key rotation, and RBAC, ABAC and relationship-based permissions."
level: Advanced
tags: [system-design, authentication, authorization, oauth, oidc, jwt, rbac, rebac, zanzibar, security]
---

## The problem in context

A product suite has 20 million users across 200,000 customer organizations. Users sign in with a password, Google, or their company's SSO (Okta, Entra ID). Admins require MFA for their org. Inside the products, permissions are rich: "Alice can edit page 123 because she is in the Engineering group, which is an editor of the space that contains the page." Mobile apps stay signed in for months, third-party apps get scoped OAuth access, and 300 internal services call each other.

Every product used to have its own permission tables and its own session logic. A user removed from a group could still see a document in one product for an hour. Security wants one consistent system with fast revocation and a full audit trail.

## What must be true

- **Authentication:** credentials are never stored in recoverable form, brute force is throttled, and sessions survive months on mobile while still being revocable within seconds.
- **Authorization:** every check returns allow/deny in **under 10 ms at p99**, at **~1 M checks/s**. A permission removed now must not be honored a few seconds later for content created after the removal.
- **Availability:** login is important, but **checking** existing tokens and permissions must keep working even if the login service is down.
- **Audit:** every login, token issue, permission change and admin action is recorded immutably.

## Practical response

1. **Separate the three concerns:** an **Identity service** (accounts, credentials, MFA, SSO federation), a **Token service** (OAuth 2.0 / OIDC authorization server issuing access, refresh and ID tokens), and an **Authorization service** (permission model and `check` API).

2. **Short-lived access tokens, long-lived rotating refresh tokens.** Access tokens are signed JWTs valid for 10 minutes, verified locally by gateways and services with cached public keys. Refresh tokens are opaque, stored hashed, rotated on every use, and reuse of an old one revokes the whole session family.

3. **Authorization as a relationship graph** (Zanzibar-style): store tuples like `page:123#parent@space:eng`, `space:eng#editor@group:engineering#member`, `group:engineering#member@user:alice`, and answer `check(user:alice, edit, page:123)` by walking the graph with heavy caching.

4. **Consistency tokens** for permission changes: writes return a snapshot token, and content stores that token so checks are evaluated at a snapshot at least that fresh.

5. **Service-to-service:** mTLS with workload identities (SPIFFE-style certificates), plus forwarded end-user context so services act *on behalf of* a user, never as an all-powerful service.

### Walk through a failure and recovery

An attacker steals a mobile refresh token from a backup. The real app refreshes first, which rotates the token: old `RT1` becomes used and `RT2` is issued. Hours later the attacker presents `RT1`. The token service sees a **reused, already-rotated** token, treats it as theft, revokes the entire token family (all refresh tokens from that login), and adds the session ID to the revocation list. The attacker gets nothing. The real user is asked to sign in again on the next refresh, and a security event is raised.

Separately, the authorization service's primary database fails over. Checks keep working from replicas and caches because reads are served at a slightly stale snapshot, which is valid unless a request carries a newer consistency token. Permission writes fail for 40 seconds and admins see a retryable error. No check silently returns "allow" because of an error: errors fail closed.

## How to prove it worked

Test: credential-stuffing simulation (10k attempts/minute across 5k accounts) is throttled without locking out real users; refresh-token reuse revokes the family; a removed user loses access within the target window in every product; key rotation completes with zero 401s; checks meet 10 ms p99 at load with a cold cache and with a 100k-member group. Audit: every test action appears in the audit log with actor, target, IP and result.

### Check your understanding

Why can't you revoke a JWT access token by deleting it from a database, and which two tools give you revocation anyway?

---

## Concepts and implementation details

Related background: [API Contracts, Gateways and Security](/learn/system-design-l6/api-contracts-and-security) and [single-use OTPs with atomic consume](/learn/system-design-l6/single-use-otp-and-atomic-consume).

## Requirements

**Functional**

- Sign up, log in with password, social login, enterprise SSO (OIDC and SAML), passwordless/passkeys.
- MFA: TOTP, WebAuthn, SMS/email OTP as a fallback; org-level enforcement.
- OAuth 2.0 for first-party and third-party apps: authorization code + PKCE, client credentials, refresh tokens, scopes, consent.
- Session management: list devices, sign out everywhere, admin-forced logout.
- Authorization: org roles (RBAC), resource sharing (ReBAC), and conditions such as IP allowlists (ABAC).
- Audit log and security events.

**Non-functional**

- Login p99 < 500 ms (password hashing dominates); token verification local and < 1 ms; permission check p99 < 10 ms.
- 99.99% for verification and checks; 99.95% for login.
- Multi-tenant isolation; data residency for identity records.

## Back-of-envelope estimation

| Quantity | Assumption | Result |
| --- | --- | --- |
| Logins | 20 M users, ~1 login/day avg | ~230/s avg, ~2,000/s peak (Monday 9 am) |
| Password hashing | argon2id ~50 ms CPU per hash | 2,000/s × 50 ms = 100 CPU cores at peak |
| Token refreshes | 8 M active clients × refresh every 10 min | ~13,000/s |
| API requests | 300k req/s | Token verified locally: 0 calls to identity service |
| Permission checks | ~3 checks per request | ~1 M checks/s |
| Relation tuples | 200k orgs × ~20k tuples | ~4 B tuples, ~200 bytes each → ~800 GB |

The hashing cost is a deliberate defense, and it means login needs its own autoscaled compute pool so a credential-stuffing attack cannot starve token refresh. The check volume means authorization **must** be cache-heavy and sharded.

## API

```text
# OIDC / OAuth 2.0 (standard endpoints)
GET  /oauth/authorize?response_type=code&client_id&redirect_uri&scope&state&code_challenge
POST /oauth/token            grant_type=authorization_code | refresh_token | client_credentials
POST /oauth/revoke           token=<refresh or access token>
GET  /.well-known/openid-configuration
GET  /.well-known/jwks.json  # public signing keys, cached by verifiers

# Identity
POST /v1/login               {email, password} → {mfa_required, mfa_token} | session
POST /v1/login/mfa           {mfa_token, method, code | webauthn_assertion}
GET  /v1/sessions            DELETE /v1/sessions/{id}    DELETE /v1/sessions (sign out everywhere)

# Authorization
POST /v1/check               {subject:"user:alice", permission:"edit", resource:"page:123",
                              consistency:{at_least:"zk_8812"}, context:{ip:"..."}}
                             → {allowed:true, checked_at:"zk_8830"}
POST /v1/check:batch         up to 100 checks (list views)
POST /v1/relationships:write {writes:[...], deletes:[...], precondition?}  → {written_at:"zk_8831"}
POST /v1/lookup-resources    {subject, permission, resource_type} → stream of ids (for search filtering)
```

## Data model

```sql
CREATE TABLE account (
  id              UUID PRIMARY KEY,
  org_id          UUID,                         -- null for consumer accounts
  email           CITEXT UNIQUE NOT NULL,
  password_hash   TEXT,                         -- argon2id$v=19$m=65536,t=3,p=1$salt$hash
  status          TEXT NOT NULL,                -- active | locked | deactivated
  created_at      TIMESTAMPTZ NOT NULL
);

CREATE TABLE mfa_factor (
  id UUID PRIMARY KEY, account_id UUID NOT NULL REFERENCES account(id),
  type TEXT NOT NULL,                           -- totp | webauthn | sms
  secret_encrypted BYTEA, public_key BYTEA, sign_count BIGINT, created_at TIMESTAMPTZ
);

CREATE TABLE session (                          -- one per login on a device
  id              UUID PRIMARY KEY,
  account_id      UUID NOT NULL,
  device          TEXT, ip INET, created_at TIMESTAMPTZ, last_seen TIMESTAMPTZ,
  revoked_at      TIMESTAMPTZ
);

CREATE TABLE refresh_token (
  token_hash      BYTEA PRIMARY KEY,            -- sha256(token); raw token never stored
  session_id      UUID NOT NULL REFERENCES session(id),   -- the "family"
  client_id       TEXT NOT NULL,
  scopes          TEXT[] NOT NULL,
  expires_at      TIMESTAMPTZ NOT NULL,
  used_at         TIMESTAMPTZ,                  -- set on rotation
  replaced_by     BYTEA
);

-- Authorization: relationship tuples
CREATE TABLE relation_tuple (
  namespace   TEXT NOT NULL,   -- 'page'
  object_id   TEXT NOT NULL,   -- '123'
  relation    TEXT NOT NULL,   -- 'editor' | 'parent' | 'member'
  subject     TEXT NOT NULL,   -- 'user:alice' or 'group:eng#member'
  created_txn BIGINT NOT NULL, -- commit timestamp/revision
  deleted_txn BIGINT,          -- MVCC: tuple visible between created and deleted
  PRIMARY KEY (namespace, object_id, relation, subject, created_txn)
);
```

The tuple table is sharded by `(namespace, object_id)`. A reverse index by `subject` supports "what can Alice see?" lookups.

## Architecture

```mermaid
flowchart LR
  U["Users and apps"] --> GW["API gateway<br/>verify JWT locally"]
  U --> ID["Identity service<br/>login, MFA, SSO"]
  ID --> IDB[("Accounts DB<br/>sharded by account")]
  ID --> IDP["External IdPs<br/>OIDC / SAML"]
  ID --> TS["Token service<br/>OAuth 2.0 / OIDC"]
  TS --> RT[("Refresh tokens<br/>sessions")]
  TS --> KMS["KMS / HSM<br/>signing keys"]
  TS -- "publish JWKS" --> GW
  TS -- "revocation events" --> RV[("Revocation list<br/>pushed to edge")]
  RV --> GW
  GW --> SVC["Product services"]
  SVC -- "check()" --> AZ["Authorization service<br/>graph eval + cache"]
  AZ --> TDB[("Relation tuples<br/>Spanner / CockroachDB")]
  AZ --> CACHE[("Check cache<br/>per snapshot")]
  ID --> AUD[("Audit log<br/>append-only")]
  AZ --> AUD
```

## Deep dive 1: login, passwords, MFA and brute force

```text
login(email, password, ip):
  rate_limit(key="ip:"+ip, 20/min); rate_limit(key="acct:"+email, 10/15min)
  acct = accounts.find(email)
  # constant-time path: hash a dummy if no account, so timing doesn't reveal existence
  ok = argon2id_verify(acct?.password_hash ?? DUMMY_HASH, password)
  if !ok or !acct: record_failure(email, ip); return generic_error   # same message for both
  if breached_password_list.contains(sha1_prefix(password)): require_reset()
  if needs_rehash(acct.password_hash): update with stronger params
  if acct.org.requires_mfa or acct.has_factors:
     return { mfa_required: true, mfa_token: short_lived_signed(acct.id, 5 min, single_use) }
  return create_session(acct)
```

- **argon2id** (memory-hard) or **bcrypt** with a per-password salt; parameters stored in the hash string so they can be upgraded on next login.
- **Brute force:** per-IP and per-account rate limits, escalating delays, CAPTCHA after N failures; prefer **soft locks** (step-up challenge) to hard locks, because hard locks let an attacker lock out a victim.
- **MFA tokens and OTPs** are single-use and consumed atomically (see the OTP lesson).
- **SSO:** for an org with a verified domain, `alice@acme.com` is redirected to Acme's IdP. Validate the SAML assertion signature, audience, `NotOnOrAfter`, and replay-protect assertion IDs. With OIDC, validate `nonce`, `iss`, `aud`. Just-in-time provision the account and sync groups via SCIM.

## Deep dive 2: token lifecycle, rotation and revocation

| Token | Format | Lifetime | Where checked |
| --- | --- | --- | --- |
| Access token | JWT signed with ES256 | 10 min | Locally at gateway and services |
| Refresh token | Opaque 256-bit random | 30–90 days sliding | Only at token service |
| ID token | JWT | 10 min | Client, for identity display |
| Session cookie (web) | Opaque, `HttpOnly; Secure; SameSite=Lax` | Hours to days | Edge session store |

**Refresh rotation with reuse detection:**

```text
refresh(rt):
  row = refresh_tokens.get(sha256(rt))
  if !row or row.expires_at < now or session(row).revoked_at: return invalid_grant
  if row.used_at != null:
      if now - row.used_at < 10s and same client: return the replacement again  # benign race (two tabs)
      revoke_session(row.session_id); emit_security_event("refresh_reuse"); return invalid_grant
  BEGIN;
    UPDATE refresh_token SET used_at = now, replaced_by = :new_hash
     WHERE token_hash = :h AND used_at IS NULL;          # atomic: only one refresh wins
    INSERT refresh_token(new_hash, same session, ...);
  COMMIT;
  return { access_token: sign_jwt(...), refresh_token: new_rt }
```

**Revoking access tokens.** A JWT is valid until it expires; nothing on the server holds it. Two tools:

1. **Short lifetime** (10 min) bounds the damage.
2. **A revocation list** of session IDs or `jti`s, pushed to every verifier (small, because entries expire with the token). Checking `sid` in a local Bloom filter plus set costs microseconds. Use this for "sign out everywhere", account deactivation and incident response.

**Key rotation via JWKS:** keep keys in KMS/HSM. Publish the next key in JWKS **before** signing with it (at least one cache TTL ahead), switch signing to it, and keep the old public key published until all tokens signed by it have expired. Verifiers select keys by `kid`.

## Deep dive 3: authorization models

| Model | Idea | Good for | Weakness |
| --- | --- | --- | --- |
| RBAC | User → role → permissions | Org admin, billing admin | Role explosion for per-resource sharing |
| ABAC | Policy over attributes (`resource.org == user.org && ip in allowlist`) | Conditions, compliance rules | Hard to answer "who can see X?" |
| ReBAC | Permissions derived from relationships in a graph | Sharing, nested groups, folder inheritance | Graph walks need caching and careful consistency |

Use **ReBAC as the backbone**, express roles as relations (`org:acme#admin@user:bob`), and evaluate ABAC conditions (IP, time, device) as caveats at check time.

A schema in a Zanzibar-style language:

```text
definition user {}
definition group  { relation member: user | group#member }
definition space  {
  relation admin:  user | group#member
  relation editor: user | group#member
  relation viewer: user | group#member
  permission edit = editor + admin
  permission view = viewer + edit
}
definition page {
  relation parent: space
  relation restricted_viewer: user | group#member
  permission edit = parent->edit
  permission view = parent->view & (restricted_viewer + parent->admin)   # optional page restrictions
}
```

**Evaluating a check** is a graph search: `page:123#edit` → `parent` = `space:eng` → `space:eng#edit` = `editor ∪ admin` → `group:engineering#member` → contains `user:alice`? Optimizations:

- **Cache sub-results** keyed by `(object#relation, subject, snapshot)`, so popular groups and spaces are resolved once.
- **Request hedging and fan-out in parallel** over union branches; stop on first `true`.
- **Precompute nested group membership** (a "Leopard"-style transitive index) for deep group trees.
- **Batch checks** for list pages, and `lookup-resources` or pre-filtering in the search index for "show me everything I can see".

## Deep dive 4: consistency and the "new enemy" problem

Scenario: Alice removes Bob from a document's viewers, **then** adds secret content. If a stale replica still says Bob is a viewer, Bob sees content created after he was removed. This is the **new enemy problem**.

Fix with **snapshot tokens** (Zanzibar calls them zookies):

1. The ACL write returns `written_at = zk_8831`.
2. The product stores `zk_8831` with the content version it saves next.
3. When anyone reads that content, the check is sent with `at_least: zk_8831`. The authorization service evaluates at a snapshot no older than that, using a fresher replica or the leader if needed.

Checks without a token can use a slightly stale snapshot (a few seconds), which allows caching. This is how you get both 1 M checks/s and correctness where it matters. It requires a database with globally ordered commit timestamps (Spanner, CockroachDB) or a single-leader revision counter per shard.

## Multi-tenancy and service-to-service auth

- Every account, tuple and token carries `org_id`; tokens include an `org` claim, and checks reject cross-org subjects unless the resource is explicitly shared externally.
- Org admins configure SSO, MFA enforcement, session length and IP allowlists; these become caveats evaluated at login and check time.
- **Service identity:** each workload gets a short-lived X.509 certificate (SPIFFE ID `spiffe://prod/ns/wiki/sa/api`) via mTLS from a service mesh. Policy says which services may call which.
- **On behalf of the user:** services forward the user's access token, or exchange it for a narrower downstream token (OAuth token exchange), so a compromised service can't act for arbitrary users.

## Failure modes

| Failure | Impact | Mitigation |
| --- | --- | --- |
| Identity DB down | No new logins | Existing JWTs verify locally; refresh tokens served from replicas; clear "try again" UX |
| Signing key leaked | Forged tokens | Rotate immediately, remove `kid` from JWKS, revoke sessions issued with it |
| JWKS endpoint down | New keys unknown | Verifiers cache keys with stale-if-error; publish keys ahead of use |
| Authorization service slow | Requests time out | Cache, hedged requests, per-caller timeouts; fail **closed** for checks |
| Credential stuffing | CPU exhaustion, takeovers | Rate limits, breached-password check, bot detection, separate hashing pool |
| Clock skew | Valid tokens rejected | Allow ±30–60 s leeway on `exp`/`nbf`; NTP monitoring |
| Huge group (100k members) | Slow checks | Transitive membership index; cache group expansions |
| Stale permission read | New enemy leak | Snapshot tokens on content |

## Trade-offs

| Decision | Choice | Reason |
| --- | --- | --- |
| JWT vs opaque access tokens | JWT for first-party APIs | No network call per request; revocation via short TTL + list |
| Sessions for web | Server-side session + cookie | Instant revocation, no tokens in JS |
| Central vs embedded authorization | Central service with client-side cache | One model, one audit trail; caches keep latency low |
| Strong vs bounded-stale checks | Stale by default, strong with token | Throughput and correctness only where needed |
| Hard lockout vs soft challenge | Soft challenge | Avoids attacker-driven denial of service |

## Common interview follow-ups

- **Session cookie or JWT for a web app?** Cookie with a server-side session for the browser (safe from XSS token theft, instant revocation). JWTs between gateway and services, and for mobile/third-party clients.
- **How do you implement "sign out everywhere"?** Revoke all sessions for the account (which kills their refresh token families) and publish the session IDs to the access-token revocation list.
- **How does search show only results a user can see?** Pre-filter by indexing ACL principals with each document and filtering by the user's group set, then post-filter top results with batch checks to handle staleness.
- **How do you audit?** Append every security event to a write-once log (Kafka → object storage with object lock), including actor, action, target, decision, IP and request ID. Admins query a copy in a search index.
- **How do you migrate products from their own permission tables?** Dual-write tuples, run shadow checks comparing old and new decisions, alert on mismatches, then switch reads per product.
