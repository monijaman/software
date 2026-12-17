---
title: "Design a Parking Lot (Low-Level Design)"
summary: "A classic object-oriented design round: model levels, spot sizes, vehicles, tickets, gates and pricing; allocate spots safely under concurrency; apply Strategy, Factory and Observer; then extend to reservations, EV charging and many lots."
level: Intermediate
tags: [low-level-design, oop, parking-lot, design-patterns, typescript, concurrency, interview]
---

## The problem in context

"Design a parking lot." This is a low-level design (LLD) round: the interviewer wants classes, responsibilities, relationships and working code for the core flow, not a distributed system. A typical lot has several levels, spots of different sizes, entry and exit gates, tickets, and hourly pricing. Display boards show free spots per type.

The way to stand out is to ask the right questions first, keep each class focused on one job, make the allocation logic correct when two cars arrive at two gates at the same time, and show which parts would change when requirements change.

## What must be true

- A vehicle only gets a spot it fits in (a motorcycle can use a car spot; a bus cannot use a car spot).
- No spot is ever given to two vehicles, even with several entry gates working concurrently.
- Every parked vehicle has exactly one active ticket; exit charges the correct fee and frees the spot.
- Pricing rules can change without touching allocation or ticket code.
- Display boards reflect availability without the lot knowing how boards render.

## Practical response

1. **Clarify:** levels? spot types? vehicle types? payment at exit or at kiosks? reservations? EV charging? Agree on a core scope: multi-level lot, three spot sizes, entry/exit gates, hourly pricing, pay at exit.
2. **Identify the nouns:** `ParkingLot`, `Level`, `ParkingSpot`, `Vehicle`, `Ticket`, `EntryGate`, `ExitGate`, `PricingStrategy`, `Payment`, `DisplayBoard`.
3. **Assign responsibilities:** levels own spots and find free ones; the lot coordinates levels; gates handle the customer flow; pricing is pluggable; the ticket records the stay.
4. **Choose patterns where they remove real change pain:** Strategy for pricing and spot selection, Factory for vehicles from a license-plate reader, Observer for display boards.
5. **Make allocation atomic** so concurrent gates cannot assign the same spot.
6. **Write the code** for park and exit, with money in integer cents.
7. **Extend:** reservations, EV charging spots, many lots with a shared backend.

### Walk through a failure and recovery

The first version of `park()` looked like this:

```ts
const spot = level.findFreeSpot(vehicle);   // reads spot.isFree
await camera.capturePlate();                // async work in between
spot.assign(vehicle);                       // writes spot.vehicle
```

Gates A and B both call `findFreeSpot` for a car. Both see spot `L1-C07` free. During the `await`, neither has assigned it yet. Both then assign `L1-C07`, and two drivers are sent to the same spot.

**Fix:** finding and taking a spot must be one atomic step with no `await` in the middle. In a single Node.js process that means a synchronous `tryReserve()` that removes the spot from the free set and marks it occupied before returning. In a multi-process system it becomes a conditional database update (`UPDATE spots SET vehicle = ? WHERE id = ? AND vehicle IS NULL`) and the caller retries with the next spot if zero rows changed. The code below uses the synchronous version.

## How to prove it worked

- Unit tests per class: a bus does not fit in a compact spot; a motorcycle falls back to a compact spot when small spots are full; fee calculation for 0 minutes, 59 minutes, exactly 1 hour, 1 hour 1 minute and overnight.
- Concurrency test: start 1,000 `park()` calls in parallel against a lot with 500 car spots; assert exactly 500 tickets and 500 "lot full" results, and that all assigned spot ids are unique.
- Exit test: parking, paying and exiting returns the spot to the free set, and the display board count goes back up by one.

### Check your understanding

Where should the "motorcycles may use car spots" rule live: in `Vehicle`, in `ParkingSpot`, or in the spot selection strategy? What changes if the business later says "motorcycles may only use car spots on level 3"?

---

## Concepts and implementation details

## Requirements

**Functional (agreed scope)**

- Multiple levels; each level has small, compact and large spots, some with EV chargers.
- Vehicle types: motorcycle, car, van, bus. Each needs a minimum spot size.
- Entry gate issues a ticket and assigns a spot (nearest suitable); rejects if full.
- Exit gate computes the fee, takes payment, frees the spot.
- Display board per level shows free spots by type.
- Pricing: e.g. first hour 3.00, each further started hour 2.00, daily cap 20.00. Must be easy to change.

**Non-functional**

- Correct under concurrent gates.
- Easy to add vehicle types, spot types and pricing rules (open/closed).
- Testable without hardware (cameras, barriers, card readers behind interfaces).

## Class diagram

```mermaid
classDiagram
  class ParkingLot {
    -levels: Level[]
    -activeTickets: Map~string, Ticket~
    +park(vehicle) Ticket
    +exit(ticketId, payment) Receipt
  }
  class Level {
    +id: number
    -spots: Map~string, ParkingSpot~
    -free: Map~SpotSize, Set~string~~
    +tryReserve(vehicle, strategy) ParkingSpot
    +release(spotId)
  }
  class ParkingSpot {
    +id: string
    +size: SpotSize
    +hasCharger: boolean
    -vehicle: Vehicle
    +isFree() boolean
  }
  class Vehicle {
    <<abstract>>
    +plate: string
    +requiredSize: SpotSize
  }
  class Ticket {
    +id: string
    +plate: string
    +spotId: string
    +spotSize: SpotSize
    +levelId: number
    +entryTime: Date
    +status: TicketStatus
  }
  class PricingStrategy {
    <<interface>>
    +price(entry, exit, size) number
  }
  class SpotSelectionStrategy {
    <<interface>>
    +choose(candidates, vehicle) string
  }
  class AvailabilityObserver {
    <<interface>>
    +onAvailabilityChanged(levelId, counts)
  }
  class EntryGate
  class ExitGate
  class DisplayBoard
  ParkingLot "1" *-- "many" Level
  Level "1" *-- "many" ParkingSpot
  ParkingSpot o-- "0..1" Vehicle
  ParkingLot --> PricingStrategy
  ParkingLot --> SpotSelectionStrategy
  ParkingLot --> "many" AvailabilityObserver
  DisplayBoard ..|> AvailabilityObserver
  EntryGate --> ParkingLot
  ExitGate --> ParkingLot
  Vehicle <|-- Motorcycle
  Vehicle <|-- Car
  Vehicle <|-- Van
  Vehicle <|-- Bus
  ParkingLot --> "many" Ticket
```

## Core code (TypeScript)

### Sizes, vehicles and a factory

```ts
export enum SpotSize { Small = 1, Compact = 2, Large = 3 }

export abstract class Vehicle {
  constructor(public readonly plate: string) {}
  abstract readonly requiredSize: SpotSize;
  fits(size: SpotSize): boolean {
    return size >= this.requiredSize;
  }
}
export class Motorcycle extends Vehicle { readonly requiredSize = SpotSize.Small; }
export class Car        extends Vehicle { readonly requiredSize = SpotSize.Compact; }
export class Van        extends Vehicle { readonly requiredSize = SpotSize.Large; }
export class Bus        extends Vehicle { readonly requiredSize = SpotSize.Large; }

// Factory: the plate reader reports a class string; callers never `new` concrete types.
export type VehicleKind = "motorcycle" | "car" | "van" | "bus";
const vehicleCtors: Record<VehicleKind, new (plate: string) => Vehicle> = {
  motorcycle: Motorcycle, car: Car, van: Van, bus: Bus,
};
export function createVehicle(kind: VehicleKind, plate: string): Vehicle {
  return new vehicleCtors[kind](plate);
}
```

Adding an `Ambulance` means one class and one factory entry; nothing else changes.

### Spots and levels

```ts
export class ParkingSpot {
  private vehicle: Vehicle | null = null;
  constructor(
    public readonly id: string,
    public readonly size: SpotSize,
    public readonly distanceToEntrance: number,
    public readonly hasCharger = false,
  ) {}
  isFree() { return this.vehicle === null; }
  occupy(v: Vehicle) {
    if (this.vehicle) throw new Error(`Spot ${this.id} already occupied`);
    this.vehicle = v;
  }
  vacate() { this.vehicle = null; }
}

export interface SpotSelectionStrategy {
  choose(candidates: ParkingSpot[], vehicle: Vehicle): ParkingSpot | undefined;
}

// Smallest suitable size first (keeps large spots for buses), then nearest.
export class BestFitNearestStrategy implements SpotSelectionStrategy {
  choose(candidates: ParkingSpot[]) {
    return [...candidates].sort(
      (a, b) => a.size - b.size || a.distanceToEntrance - b.distanceToEntrance,
    )[0];
  }
}

export class Level {
  private readonly spots = new Map<string, ParkingSpot>();
  private readonly free = new Map<SpotSize, Set<string>>([
    [SpotSize.Small, new Set()], [SpotSize.Compact, new Set()], [SpotSize.Large, new Set()],
  ]);

  constructor(public readonly id: number, spots: ParkingSpot[]) {
    for (const s of spots) {
      this.spots.set(s.id, s);
      this.free.get(s.size)!.add(s.id);
    }
  }

  /** Synchronous on purpose: find + take is atomic in a single-threaded runtime. */
  tryReserve(vehicle: Vehicle, strategy: SpotSelectionStrategy): ParkingSpot | undefined {
    const candidates: ParkingSpot[] = [];
    for (const [size, ids] of this.free) {
      if (!vehicle.fits(size)) continue;
      for (const id of ids) candidates.push(this.spots.get(id)!);
    }
    const spot = strategy.choose(candidates, vehicle);
    if (!spot) return undefined;
    this.free.get(spot.size)!.delete(spot.id);
    spot.occupy(vehicle);
    return spot;
  }

  release(spotId: string) {
    const spot = this.spots.get(spotId);
    if (!spot || spot.isFree()) return;
    spot.vacate();
    this.free.get(spot.size)!.add(spot.id);
  }

  freeCounts(): Record<string, number> {
    return {
      small: this.free.get(SpotSize.Small)!.size,
      compact: this.free.get(SpotSize.Compact)!.size,
      large: this.free.get(SpotSize.Large)!.size,
    };
  }
}
```

Scanning every free spot is O(spots on the level), fine for a few hundred. For thousands, keep one min-heap per size ordered by distance, so `tryReserve` is O(log n).

### Pricing strategy

```ts
export interface PricingStrategy {
  /** Returns the fee in integer cents. Never use floating point for money. */
  price(entry: Date, exit: Date, size: SpotSize): number;
}

export class HourlyWithDailyCap implements PricingStrategy {
  constructor(
    private readonly firstHourCents = 300,
    private readonly extraHourCents = 200,
    private readonly dailyCapCents = 2000,
    private readonly graceMinutes = 10,
  ) {}

  price(entry: Date, exit: Date): number {
    const minutes = Math.ceil((exit.getTime() - entry.getTime()) / 60_000);
    if (minutes <= this.graceMinutes) return 0;
    const fullDays = Math.floor(minutes / (24 * 60));
    const rest = minutes % (24 * 60);
    const hours = Math.ceil(rest / 60);
    const restFee = hours === 0 ? 0
      : Math.min(this.dailyCapCents, this.firstHourCents + (hours - 1) * this.extraHourCents);
    return fullDays * this.dailyCapCents + restFee;
  }
}
```

Weekend pricing, size-based multipliers or a promo are new classes, selected by configuration; `ParkingLot` does not change.

### Tickets, observers and the lot

```ts
export type TicketStatus = "active" | "paid" | "lost";

export interface Ticket {
  id: string; plate: string; levelId: number; spotId: string; spotSize: SpotSize;
  entryTime: Date; status: TicketStatus; feeCents?: number;
}

export interface AvailabilityObserver {
  onAvailabilityChanged(levelId: number, counts: Record<string, number>): void;
}

export class DisplayBoard implements AvailabilityObserver {
  onAvailabilityChanged(levelId: number, counts: Record<string, number>) {
    console.log(`Level ${levelId}: small ${counts.small}, compact ${counts.compact}, large ${counts.large}`);
  }
}

export interface PaymentProcessor { charge(amountCents: number, ticketId: string): boolean; }
export interface Clock { now(): Date; }

export class LotFullError extends Error {}

export class ParkingLot {
  private readonly active = new Map<string, Ticket>();          // ticketId -> ticket
  private readonly plateToTicket = new Map<string, string>();   // one active ticket per plate
  private readonly observers: AvailabilityObserver[] = [];
  private nextId = 1;

  constructor(
    private readonly levels: Level[],
    private readonly pricing: PricingStrategy,
    private readonly selection: SpotSelectionStrategy,
    private readonly clock: Clock = { now: () => new Date() },
  ) {}

  subscribe(o: AvailabilityObserver) { this.observers.push(o); }

  park(vehicle: Vehicle): Ticket {
    if (this.plateToTicket.has(vehicle.plate)) {
      throw new Error(`Vehicle ${vehicle.plate} is already parked`);
    }
    for (const level of this.levels) {
      const spot = level.tryReserve(vehicle, this.selection);
      if (!spot) continue;
      const ticket: Ticket = {
        id: `T${this.nextId++}`, plate: vehicle.plate, levelId: level.id,
        spotId: spot.id, spotSize: spot.size, entryTime: this.clock.now(), status: "active",
      };
      this.active.set(ticket.id, ticket);
      this.plateToTicket.set(vehicle.plate, ticket.id);
      this.notify(level);
      return ticket;
    }
    throw new LotFullError(`No spot for ${vehicle.constructor.name}`);
  }

  quote(ticketId: string): number {
    const t = this.requireActive(ticketId);
    return this.pricing.price(t.entryTime, this.clock.now(), t.spotSize);
  }

  exit(ticketId: string, payments: PaymentProcessor): Ticket {
    const t = this.requireActive(ticketId);
    const fee = this.pricing.price(t.entryTime, this.clock.now(), t.spotSize);
    if (fee > 0 && !payments.charge(fee, t.id)) throw new Error("Payment declined");
    t.status = "paid";
    t.feeCents = fee;
    const level = this.levels.find((l) => l.id === t.levelId)!;
    level.release(t.spotId);
    this.active.delete(t.id);
    this.plateToTicket.delete(t.plate);
    this.notify(level);
    return t;
  }

  private requireActive(ticketId: string): Ticket {
    const t = this.active.get(ticketId);
    if (!t) throw new Error(`Unknown or closed ticket ${ticketId}`);
    return t;
  }

  private notify(level: Level) {
    const counts = level.freeCounts();
    for (const o of this.observers) o.onAvailabilityChanged(level.id, counts);
  }
}
```

Note the order in `exit()`: payment is charged **before** the spot is released and the ticket closed. If payment fails, nothing changes and the driver can retry. A `Clock` interface makes fee tests deterministic.

The gates stay thin — they translate hardware events into lot calls:

```ts
export class EntryGate {
  constructor(private readonly lot: ParkingLot) {}
  onVehicleDetected(kind: VehicleKind, plate: string) {
    try {
      const ticket = this.lot.park(createVehicle(kind, plate));
      return { open: true, message: `Go to level ${ticket.levelId}, spot ${ticket.spotId}`, ticket };
    } catch (e) {
      return { open: false, message: e instanceof LotFullError ? "Lot full" : "See attendant" };
    }
  }
}
```

## Design patterns used (and why)

| Pattern | Where | Why it helps |
| --- | --- | --- |
| **Strategy** | `PricingStrategy`, `SpotSelectionStrategy` | Pricing and allocation rules change often; swap without editing the lot |
| **Factory** | `createVehicle` | Hardware gives strings; one place maps them to types |
| **Observer** | `DisplayBoard`, mobile app, metrics | Many consumers of availability; the lot does not depend on them |
| **Singleton (caveat)** | Often suggested for `ParkingLot` | One lot per process is a *deployment* fact, not a class rule. A global singleton makes tests share state and blocks multi-lot support. Prefer creating one instance and injecting it |
| **State** (optional) | Ticket: `active → paid → exited`, `lost` | Useful once transitions get rules (grace period after payment) |

## Concurrency beyond one process

The synchronous `tryReserve` is atomic only inside one Node.js event loop. With several gate controllers or app servers sharing a database:

```sql
-- Pick a candidate and take it in one statement; SKIP LOCKED lets gates not block each other.
UPDATE spots SET occupied_by_ticket = $ticket_id
WHERE id = (
  SELECT id FROM spots
  WHERE lot_id = $lot AND size >= $required_size AND occupied_by_ticket IS NULL
  ORDER BY size, distance_to_entrance
  LIMIT 1
  FOR UPDATE SKIP LOCKED
)
RETURNING id, level_id;
```

No rows returned means the lot is full for that size. A partial unique index `UNIQUE (occupied_by_ticket) WHERE occupied_by_ticket IS NOT NULL` guarantees one spot per ticket.

## Edge cases

| Situation | Safe behavior |
| --- | --- |
| Two gates, last free spot | Atomic reserve; one gets the spot, the other "lot full" |
| Same plate enters twice (cloned plate, or missed exit) | Reject and alert attendant; do not issue a second active ticket |
| Lost ticket | Look up by plate; charge lost-ticket fee or daily max |
| Payment declined | Nothing released; barrier stays closed |
| Car parks in the wrong spot | Sensors report occupancy; reconcile and move the assignment |
| Clock change (DST) | Use absolute timestamps; duration is `exit - entry` in milliseconds |
| Stay of exactly 60 minutes | Defined by `Math.ceil(minutes / 60)` = 1 hour; write a test for the boundary |
| Power loss at gate | Gates queue events locally and sync; barriers fail open or closed by safety policy |

## Extensions

**Reservations:** add `Reservation { id, plate, lotId, size, window, status }`. Hold a spot count per size per time window instead of a specific spot (`reserved_capacity` table), and assign a real spot only on arrival. A no-show releases the hold after a grace period.

**EV charging:** spots get `hasCharger`; an `EvChargingAwareStrategy` prefers charger spots for EVs and avoids them for others when alternatives exist. Charging sessions are billed separately (`ChargingSession { ticketId, kWh, startedAt, endedAt }`) and composed into the final price with a `CompositePricing` strategy.

**Many lots (a small system design):**

```sql
lots(id, name, timezone, address)
levels(id, lot_id, number)
spots(id, level_id, lot_id, size, has_charger, distance_to_entrance, occupied_by_ticket)
tickets(id, lot_id, plate, spot_id, entry_at, exit_at, status, fee_cents)
payments(id, ticket_id, amount_cents, provider_ref, status, idempotency_key UNIQUE)
reservations(id, lot_id, plate, size, starts_at, ends_at, status)
```

Each lot's gates talk to a regional API; spot assignment stays local to a lot (no cross-lot transactions). An availability service publishes per-lot free counts to the mobile app via a cache, updated by events from each lot. Gates keep a local fallback so a network outage does not trap cars.

## Trade-offs

| Choice | Benefit | Cost |
| --- | --- | --- |
| Assign a specific spot at entry | Driver guidance, accurate boards | Wrong-spot parking must be reconciled |
| Only count capacity, no specific spot | Simpler, tolerant of driver behavior | No guidance; harder EV/size rules |
| Best-fit spot selection | Saves large spots for large vehicles | Small vehicles may park further away |
| Inheritance for vehicles | Clear, matches the domain | A data table (`kind → requiredSize`) may be simpler if types differ only by size |
| In-memory model | Fast, easy to test | Needs a DB-backed version for multiple controllers |

## Common interview follow-ups

**Why not put `fits()` on the spot?** Either works; putting it on `Vehicle` keeps size rules with the type that knows its needs. Business exceptions (level-specific rules) belong in the selection strategy, not in either entity.

**How do you test pricing?** Inject a fake `Clock`, and table-test boundaries: 0, grace limit, 59, 60, 61 minutes, 24 h, 24 h + 1 min.

**How do you scale display boards to a mobile app with 100k users?** Boards are observers in-process; for the app, publish availability events to a pub/sub channel and serve counts from a cache, never by querying spots per request.

**What is the time complexity of parking?** O(levels × free spots per level) with the simple scan; O(levels × log n) with per-size heaps; O(1) amortized if you only need "any spot of this size" from a free list.
