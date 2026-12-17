---
title: "Database Design Interview: From Requirements to Schema"
summary: "A repeatable method for database design rounds, worked end to end on a meeting-room booking system: entities, cardinality, access patterns, PostgreSQL DDL, an exclusion constraint against double booking, recurring events, audit, indexes, tenancy and safe migrations."
level: Intermediate
tags: [system-design, database-design, postgresql, schema, constraints, indexes, interview]
---

## The problem in context

The interviewer says: "Design the database for a meeting-room booking system used by many companies. Employees search for a free room with enough seats and a projector, book it, invite colleagues, and set up weekly meetings." There is no follow-up; you have 45 minutes and a whiteboard.

The trap is to start drawing tables immediately. A good answer shows a **method**: what the data means, how it is read and written, which rules the database must enforce by itself, and how the design grows.

Background reading: [Relations and Foreign Keys](/learn/databases/relations-and-foreign-keys) and [Indexes and Query Plans](/learn/databases/indexes-and-query-plans).

## What must be true

- A room can never be double booked, even if two people click "Book" in the same millisecond.
- A company can never see or book another company's rooms.
- Weekly meetings work, and a single occurrence can be moved or cancelled.
- Cancelled bookings stay visible in history and every change is auditable.
- The common queries (find free rooms, my calendar, room schedule for a day) are fast at hundreds of millions of bookings.

## Practical response

1. **Clarify** scope, scale and the key invariants (above). Write the invariants down; they become constraints.
2. **List entities and relationships** with cardinality: organization 1–N buildings 1–N rooms; room N–M amenities; booking N–1 room, N–1 organizer, N–M attendees; series 1–N bookings.
3. **List access patterns** with expected frequency. These drive indexes and any denormalization.
4. **Write the schema** in third normal form first, with keys, foreign keys, `NOT NULL`, `CHECK` and unique constraints.
5. **Enforce the hardest rule in the database**: an exclusion constraint on `(room_id, time range)` so overlapping confirmed bookings are impossible.
6. **Add indexes** only for listed queries, and say which query each index serves.
7. **Discuss scale**: partitioning by time, sharding by tenant, read replicas, caching of room metadata.
8. **Discuss change**: how you would migrate the schema without downtime.

### Walk through a failure and recovery

The first version checked availability in application code:

```sql
SELECT 1 FROM bookings WHERE room_id = 7 AND start_at < $end AND end_at > $start;
-- if no row: INSERT INTO bookings ...
```

Two users book room 7 for 10:00–11:00 at the same moment. Both `SELECT`s run before either `INSERT` commits, both see nothing, both insert. Under the default `READ COMMITTED` isolation, nothing stops it. Support finds two meetings in one room.

**Fix:** move the rule into the database with an exclusion constraint (shown below). Now the second transaction fails with `23P01 exclusion_violation`. The API catches that error code and returns `409 Conflict: room already booked`, and the UI offers the next free slot. No locking code, no race windows, and it also protects against scripts, admin tools and future services that bypass the API.

## How to prove it worked

- Concurrency test: 50 parallel transactions booking overlapping slots in one room; exactly one succeeds, 49 get `23P01`.
- Tenant test: try to insert a booking whose `room_id` belongs to another organization; the composite foreign key rejects it.
- `EXPLAIN (ANALYZE, BUFFERS)` on each listed access pattern with production-like data volume (e.g. 200M bookings); every query uses an index and reads a bounded number of pages.
- Migration rehearsal on a copy of production: measure lock times for each step.

### Check your understanding

Why does the overlap check use `[start, end)` (inclusive start, exclusive end)? What would break for back-to-back meetings 10:00–11:00 and 11:00–12:00 if both ends were inclusive?

---

## Concepts and implementation details

## Step 1: Clarify requirements

**Functional**

- Organizations, buildings (with a time zone), rooms (capacity, floor, amenities).
- Search free rooms by building, time window, minimum capacity and amenities.
- Create, move and cancel bookings; invite attendees who accept or decline.
- Recurring bookings (daily/weekly), with exceptions for single occurrences.
- History and audit of who changed what.

**Non-functional / scale**

| Quantity | Assumption | Result |
| --- | --- | --- |
| Organizations | 50,000 | |
| Rooms | average 10 per org | 500,000 rooms |
| Bookings | 20 per room per week | 10M/week, ~520M/year |
| Row size | booking ~200 B + indexes | ~250 GB/year incl. indexes |
| Reads vs writes | calendar views and searches dominate | ~20:1 read:write |
| Peak writes | Monday mornings | ~2,000 bookings/s |

This is comfortably one well-tuned PostgreSQL primary with replicas for a few years; sharding is a later step, but you should name the shard key now.

## Step 2: Entities, relationships and cardinality

```mermaid
erDiagram
  ORGANIZATION ||--o{ BUILDING : has
  ORGANIZATION ||--o{ APP_USER : employs
  BUILDING ||--o{ ROOM : contains
  ROOM }o--o{ AMENITY : "room_amenities"
  ROOM ||--o{ BOOKING : "is booked by"
  APP_USER ||--o{ BOOKING : organizes
  BOOKING ||--o{ BOOKING_ATTENDEE : invites
  APP_USER ||--o{ BOOKING_ATTENDEE : attends
  BOOKING_SERIES ||--o{ BOOKING : generates
  BOOKING ||--o{ BOOKING_AUDIT : "changes logged"
```

Questions worth asking aloud: Can a booking span several rooms? (No — model a multi-room event as several bookings sharing an `event_id` if needed.) Can external guests attend? (Store them as attendees with an email but no `user_id`.)

## Step 3: Access patterns

| # | Query | Frequency | Shape |
| --- | --- | --- | --- |
| Q1 | Free rooms in building B for [t1, t2) with capacity ≥ n and amenities | Very high | Filter rooms, anti-join bookings by overlap |
| Q2 | Schedule of room R for a day | High | Range scan by room and time |
| Q3 | My calendar for a week (organizer or attendee) | Very high | Range scan by user and time |
| Q4 | Create booking | Medium | Insert + constraint check |
| Q5 | Cancel/move one occurrence | Medium | Update by id |
| Q6 | Audit trail for a booking | Low | Lookup by booking id |

## Step 4: Schema (PostgreSQL)

```sql
CREATE EXTENSION IF NOT EXISTS btree_gist;  -- lets GiST index plain equality (room_id) with ranges

CREATE TABLE organizations (
  id          bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  name        text NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE app_users (
  id          bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  org_id      bigint NOT NULL REFERENCES organizations(id),
  email       text NOT NULL,
  full_name   text NOT NULL,
  deactivated_at timestamptz,
  UNIQUE (org_id, email),
  UNIQUE (org_id, id)                -- target for composite tenant-safe FKs
);

CREATE TABLE buildings (
  id          bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  org_id      bigint NOT NULL REFERENCES organizations(id),
  name        text NOT NULL,
  timezone    text NOT NULL,         -- IANA zone, e.g. 'Europe/London'
  UNIQUE (org_id, name),
  UNIQUE (org_id, id)
);

CREATE TABLE rooms (
  id          bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  org_id      bigint NOT NULL,
  building_id bigint NOT NULL,
  name        text NOT NULL,
  floor       int,
  capacity    int NOT NULL CHECK (capacity > 0),
  is_active   boolean NOT NULL DEFAULT true,
  FOREIGN KEY (org_id, building_id) REFERENCES buildings (org_id, id),
  UNIQUE (building_id, name),
  UNIQUE (org_id, id)
);

CREATE TABLE amenities (
  id     smallint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  code   text NOT NULL UNIQUE,       -- 'projector', 'video_conf', 'whiteboard'
  label  text NOT NULL
);

CREATE TABLE room_amenities (
  room_id    bigint   NOT NULL REFERENCES rooms(id) ON DELETE CASCADE,
  amenity_id smallint NOT NULL REFERENCES amenities(id),
  PRIMARY KEY (room_id, amenity_id)
);

CREATE TABLE booking_series (
  id            bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  org_id        bigint NOT NULL,
  room_id       bigint NOT NULL,
  organizer_id  bigint NOT NULL,
  title         text NOT NULL,
  rrule         text NOT NULL,        -- RFC 5545, e.g. 'FREQ=WEEKLY;BYDAY=MO'
  timezone      text NOT NULL,
  first_start_local timestamp NOT NULL, -- local wall-clock time of first occurrence
  duration      interval NOT NULL CHECK (duration > interval '0'),
  until_date    date,
  materialized_until timestamptz NOT NULL,
  FOREIGN KEY (org_id, room_id) REFERENCES rooms (org_id, id),
  FOREIGN KEY (org_id, organizer_id) REFERENCES app_users (org_id, id)
);

CREATE TABLE bookings (
  id            bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  org_id        bigint NOT NULL,
  room_id       bigint NOT NULL,
  organizer_id  bigint NOT NULL,
  series_id     bigint REFERENCES booking_series(id),
  title         text NOT NULL,
  during        tstzrange NOT NULL,
  status        text NOT NULL DEFAULT 'confirmed'
                CHECK (status IN ('confirmed', 'cancelled')),
  cancelled_at  timestamptz,
  version       int NOT NULL DEFAULT 1,  -- optimistic concurrency for edits
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (org_id, room_id)      REFERENCES rooms (org_id, id),
  FOREIGN KEY (org_id, organizer_id) REFERENCES app_users (org_id, id),
  CONSTRAINT during_is_half_open CHECK (
    NOT isempty(during) AND lower_inc(during) AND NOT upper_inc(during)
    AND lower(during) IS NOT NULL AND upper(during) IS NOT NULL
  ),
  CONSTRAINT cancelled_consistent CHECK ((status = 'cancelled') = (cancelled_at IS NOT NULL)),
  CONSTRAINT no_double_booking
    EXCLUDE USING gist (room_id WITH =, during WITH &&)
    WHERE (status = 'confirmed')
);

CREATE TABLE booking_attendees (
  booking_id  bigint NOT NULL REFERENCES bookings(id) ON DELETE CASCADE,
  user_id     bigint REFERENCES app_users(id),
  guest_email text,
  response    text NOT NULL DEFAULT 'pending'
              CHECK (response IN ('pending', 'accepted', 'declined', 'tentative')),
  CHECK ((user_id IS NULL) <> (guest_email IS NULL))
);
CREATE UNIQUE INDEX attendee_user_once  ON booking_attendees (booking_id, user_id)     WHERE user_id IS NOT NULL;
CREATE UNIQUE INDEX attendee_guest_once ON booking_attendees (booking_id, guest_email) WHERE guest_email IS NOT NULL;

CREATE TABLE booking_audit (
  id          bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  booking_id  bigint NOT NULL REFERENCES bookings(id),
  actor_id    bigint REFERENCES app_users(id),
  action      text NOT NULL,          -- created | moved | cancelled | attendee_added ...
  before      jsonb,
  after       jsonb,
  at          timestamptz NOT NULL DEFAULT now()
);
```

### Why these choices

- **`tstzrange` instead of two columns.** One value, half-open by constraint, and the `&&` (overlaps) operator makes the overlap rule declarative. Always store instants (`timestamptz`); convert to the building's time zone only for display.
- **Exclusion constraint with `WHERE status = 'confirmed'`.** Overlap is forbidden only among live bookings, so a cancelled booking does not block the slot. This is the "soft delete done right" pattern: the row stays for history, but leaves the uniqueness rule.
- **Composite foreign keys `(org_id, room_id)`.** A plain FK on `room_id` would let a buggy service attach org A's booking to org B's room. Requiring `UNIQUE (org_id, id)` on the parent and FKs on both columns makes cross-tenant links impossible.
- **`org_id` repeated on `bookings`.** Slight denormalization (it is derivable from the room), justified by tenant isolation, row-level security policies and the future shard key.
- **`version` column.** Edits use `UPDATE ... WHERE id = $1 AND version = $2`, so two people moving the same meeting do not silently overwrite each other.
- **Audit as an append-only table**, written in the same transaction as the change (by the application or a trigger). It is never updated.

## Step 5: Indexes, each tied to a query

```sql
-- Q1 and Q2: the exclusion constraint already created a GiST index on (room_id, during)
--            for confirmed rows; overlap lookups by room use it.

-- Q1: candidate rooms in a building
CREATE INDEX rooms_by_building ON rooms (building_id, capacity) WHERE is_active;

-- Q1: amenity filter
CREATE INDEX room_amenities_by_amenity ON room_amenities (amenity_id, room_id);

-- Q3: my calendar as organizer, and as attendee
CREATE INDEX bookings_by_organizer ON bookings (organizer_id, lower(during)) WHERE status = 'confirmed';
CREATE INDEX attendees_by_user     ON booking_attendees (user_id, booking_id);

-- Q5: occurrences of a series
CREATE INDEX bookings_by_series ON bookings (series_id, lower(during)) WHERE series_id IS NOT NULL;

-- Q6
CREATE INDEX audit_by_booking ON booking_audit (booking_id, at);
```

## Step 6: The queries

**Q1 — free rooms:**

```sql
SELECT r.id, r.name, r.capacity, r.floor
FROM rooms r
WHERE r.building_id = $1
  AND r.is_active
  AND r.capacity >= $2
  AND NOT EXISTS (                                   -- missing any required amenity?
        SELECT 1 FROM unnest($3::smallint[]) AS need(amenity_id)
        WHERE NOT EXISTS (SELECT 1 FROM room_amenities ra
                          WHERE ra.room_id = r.id AND ra.amenity_id = need.amenity_id))
  AND NOT EXISTS (                                   -- any overlapping confirmed booking?
        SELECT 1 FROM bookings b
        WHERE b.room_id = r.id
          AND b.status = 'confirmed'
          AND b.during && tstzrange($4, $5, '[)'))
ORDER BY r.capacity, r.floor
LIMIT 20;
```

**Q4 — book a room (the constraint does the hard work):**

```sql
BEGIN;
INSERT INTO bookings (org_id, room_id, organizer_id, title, during)
VALUES ($1, $2, $3, $4, tstzrange($5, $6, '[)'))
RETURNING id;
INSERT INTO booking_attendees (booking_id, user_id) SELECT $id, unnest($7::bigint[]);
INSERT INTO booking_audit (booking_id, actor_id, action, after) VALUES ($id, $3, 'created', $json);
COMMIT;
-- SQLSTATE 23P01 => 409 Conflict "room already booked"
```

**Q3 — my week:**

```sql
SELECT b.* FROM bookings b
WHERE b.organizer_id = $1 AND b.status = 'confirmed'
  AND lower(b.during) >= $2 AND lower(b.during) < $3
UNION
SELECT b.* FROM booking_attendees a JOIN bookings b ON b.id = a.booking_id
WHERE a.user_id = $1 AND b.status = 'confirmed'
  AND lower(b.during) >= $2 AND lower(b.during) < $3
ORDER BY lower(during);
```

If calendar reads become the bottleneck, add a denormalized `user_calendar(user_id, starts_at, booking_id)` table maintained on write — but only after measuring.

## Deep dive: recurring bookings

Two options:

| Option | How | Pros | Cons |
| --- | --- | --- | --- |
| Store only the rule, expand at read time | `booking_series.rrule`; compute occurrences when displaying | Tiny storage, infinite series | **Cannot use the exclusion constraint** — conflicts are checked in code, with races |
| **Materialize occurrences** (chosen) | Insert one `bookings` row per occurrence up to a horizon (e.g. 12 months); a nightly job extends `materialized_until` | Every occurrence is protected by the constraint; queries are plain range scans | More rows; series edits touch many rows |

Expanding the rule must happen in the **series time zone**: "Mondays 09:00 Europe/London" is 09:00 UTC in winter and 08:00 UTC in summer. Store `first_start_local` plus `timezone`, never a fixed UTC time.

Exceptions become ordinary row changes:

- **Cancel one occurrence:** set that row to `cancelled`.
- **Move one occurrence:** update its `during` (constraint re-checked).
- **Change "this and all following":** set the old series' `until_date` to the day before, cancel its future rows, create a new series from that date.

Creating a series that conflicts with an existing booking on, say, its 7th occurrence fails the whole transaction. Decide the product rule: reject the series, or create it and skip conflicting dates while reporting them.

## Deep dive: scaling

1. **Partition `bookings` carefully.** Time-range partitions are tempting for archiving, but PostgreSQL only allows an exclusion constraint on a partitioned table when it includes every partition key column compared with `=`. A range on `during` compared with `&&` does not qualify. So hash-partition by `org_id` and write the constraint as `EXCLUDE USING gist (org_id WITH =, room_id WITH =, during WITH &&)`. Archive old rows by moving them to a separate history table instead of dropping time partitions.
2. **Read replicas** for calendar views and search; route the booking write and the "did my booking succeed?" read to the primary.
3. **Cache** room and amenity metadata (changes rarely); do not cache availability for long, it changes every second.
4. **Shard by `org_id`** when one primary is not enough (e.g. with Citus or application-level sharding). Every invariant here — a room's bookings, tenant isolation, a user's calendar — lives inside one organization, so no cross-shard transactions are needed. A huge tenant can get a dedicated shard.

Why not shard by `room_id`? Search ("any free room in building B") and "my calendar" would then fan out across shards.

## Deep dive: zero-downtime migrations

Typical changes, each done without blocking bookings:

```sql
-- 1. Additive and instant (no default rewrite on PG 11+ for constant defaults)
ALTER TABLE rooms ADD COLUMN requires_approval boolean NOT NULL DEFAULT false;

-- 2. New indexes without blocking writes
CREATE INDEX CONCURRENTLY bookings_by_created ON bookings (created_at);

-- 3. New FK/CHECK without a long lock: add NOT VALID, then validate separately
ALTER TABLE bookings ADD CONSTRAINT bookings_series_fk
  FOREIGN KEY (series_id) REFERENCES booking_series(id) NOT VALID;
ALTER TABLE bookings VALIDATE CONSTRAINT bookings_series_fk;  -- weaker lock, scans table

-- 4. Backfills in small batches, never one giant UPDATE
UPDATE bookings SET ... WHERE id BETWEEN $lo AND $hi;
```

Use **expand → migrate → contract** for renames: add the new column, dual-write, backfill, switch reads, then drop the old column in a later release. Set `lock_timeout` so a migration waiting on a lock fails fast instead of queueing every request behind it. Note that exclusion constraints cannot be added `NOT VALID`; build them before the table is large, or on a new table that you backfill into.

## Edge cases

| Situation | Safe behavior |
| --- | --- |
| Two users book the same slot concurrently | Exclusion constraint; loser gets 409 |
| Back-to-back meetings 10–11 and 11–12 | Allowed because ranges are `[)` |
| User leaves the company | `deactivated_at`; their future bookings flagged for reassignment, not deleted |
| Room removed | `is_active = false`; future bookings cancelled with audit entries and notifications |
| Building time zone wrong and corrected | Instants stay correct; only display changes. Recurring series need re-expansion |
| Two people edit the same booking | `version` check; second gets 409 and reloads |
| Hard delete requested (privacy law) | Delete or anonymize attendee and audit personal data; keep anonymized booking rows for room utilisation stats |

## Trade-offs

| Decision | Benefit | Cost |
| --- | --- | --- |
| Constraints in the database | Correct for every writer, race-free | Error handling in the API; harder to change rules later |
| `tstzrange` + GiST | Declarative overlap rule and fast overlap queries | PostgreSQL-specific |
| Soft delete via status | History and audit; slot freed | Every query must filter `status`; partial indexes needed |
| Materialized recurrences | Constraint coverage | Extra rows, horizon job |
| `org_id` on child tables | Tenant safety, shard key | Small redundancy |

## Common interview follow-ups

**MySQL has no exclusion constraints — what then?** Lock the room row first (`SELECT ... FROM rooms WHERE id = ? FOR UPDATE`), then check overlap and insert in the same transaction. All bookings for one room serialize on that lock. Alternatively, model fixed slots (e.g. 15-minute buckets) with a unique key on `(room_id, slot_start)`.

**Would you use NoSQL?** For this domain, relational wins: the core value is enforcing invariants across rows. A document store would push the overlap check into application code.

**How do you support "hold this room for 5 minutes while I finish the form"?** Insert a booking with status `held` and `expires_at`, include `held` in the exclusion constraint's `WHERE`, and expire holds with a job.

**How do you report room utilisation?** Do not run analytics on the primary. Stream changes (CDC) to a warehouse and aggregate there.
