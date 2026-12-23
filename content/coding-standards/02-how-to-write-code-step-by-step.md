---
title: "How to Write Code Step by Step"
summary: "A repeatable method for turning a requirement into good code: clarify, list edge cases, design the signature, write the simple version, test, then clean up. With one full worked example."
level: Beginner
tags: [coding-standards, functions, testing, workflow, edge-cases]
---

## The big idea

Good code rarely comes from typing quickly. It comes from answering a few questions **before** typing, then improving the code in small steps.

```mermaid
flowchart LR
    A["1. Clarify"] --> B["2. List cases"] --> C["3. Signature"] --> D["4. Simple version"] --> E["5. Test"] --> F["6. Clean up"]
    E -- "a test fails" --> D
```

We will use one requirement for the whole lesson:

> "Apply a discount code to an order."

## Step 1: Clarify the requirement

That sentence hides many decisions. Ask:

- Is the discount a percentage, a fixed amount, or both?
- Can the total go below zero?
- What happens with an expired code?
- How do we round?

Suppose the answers are: percentage only, from 1 to 100; expired codes are rejected; round the discount **down** to a whole cent.

If you skip this step you still make these decisions. You just make them by accident.

## Step 2: List the cases before coding

| Case | Input | Expected |
| --- | --- | --- |
| Normal | 1000 cents, 10% | 900 |
| Rounding | 999 cents, 10% | 900 (discount 99.9 becomes 99) |
| Full discount | 1000 cents, 100% | 0 |
| Empty order | 0 cents, 10% | 0 |
| Expired code | expired yesterday | Rejected |
| Expires exactly now | `expiresAt == now` | Rejected |

A general checklist for any function:

- **Empty**: empty list, empty string, zero
- **One**: a single item
- **Many**: more than fits in one page or in memory
- **Missing**: null, absent field
- **Boundary**: exactly at the limit, one below, one above
- **Duplicate**: the same request arrives twice
- **Failure**: the network or database call fails halfway

## Step 3: Design the signature

The signature is a promise to the caller. Make it honest.

```ts
// ❌ Unclear units, hidden clock, unclear failure
function applyDiscount(total: number, code: any): number

// ✅ Units named, time passed in, both outcomes visible
type DiscountCode = { percent: number; expiresAt: Date };

type DiscountResult =
  | { ok: true; totalCents: number }
  | { ok: false; reason: "expired" };

function applyDiscount(totalCents: number, code: DiscountCode, now: Date): DiscountResult
```

Passing `now` in, instead of calling `new Date()` inside, lets a test check "expires exactly now" without waiting for the clock.

## Step 4: Write the simple version

```ts
function applyDiscount(totalCents: number, code: DiscountCode, now: Date): DiscountResult {
  if (code.expiresAt <= now) return { ok: false, reason: "expired" };

  const discountCents = Math.floor((totalCents * code.percent) / 100);
  return { ok: true, totalCents: totalCents - discountCents };
}
```

Notice what is **not** here: no `DiscountStrategyFactory`, no plugin system, no cache. Add those when a real requirement needs them.

Where is the check that `percent` is 1 to 100? It belongs where the code is created or loaded, so every `DiscountCode` in the system is already valid.

## Step 5: Test the behaviour

```ts
import assert from "node:assert/strict";
import { test } from "node:test";

const now = new Date("2026-01-10T00:00:00Z");
const active = { percent: 10, expiresAt: new Date("2026-02-01T00:00:00Z") };

test("rounds the discount down to a whole cent", () => {
  assert.deepEqual(applyDiscount(999, active, now), { ok: true, totalCents: 900 });
});

test("rejects a code at the exact moment it expires", () => {
  assert.deepEqual(applyDiscount(1000, { ...active, expiresAt: now }, now), {
    ok: false,
    reason: "expired",
  });
});
```

Test **what the function promises**, not how it works inside. Then you can rewrite the body without rewriting the tests.

To trust a test, see it fail once. Change `<=` to `<` and check that the second test goes red.

## Step 6: Clean up

With green tests, read the code as if someone else wrote it:

- [ ] Does every name say what it means?
- [ ] Can I delete anything?
- [ ] Is there an existing helper that already does this?
- [ ] Is the main path easy to see?
- [ ] Would a new team member understand it without asking me?

## Before and after: flattening a function

```js
// ❌ The real work is buried three levels deep
function canCheckout(user, cart) {
  if (user) {
    if (user.isActive) {
      if (cart.items.length > 0) {
        return true;
      } else {
        return false;
      }
    } else {
      return false;
    }
  } else {
    return false;
  }
}

// ✅ Each rule is one line
function canCheckout(user, cart) {
  if (!user) return false;
  if (!user.isActive) return false;
  return cart.items.length > 0;
}
```

## Separate decisions from side effects

Code that **decides** is easy to test. Code that **does** things (database, email, network) is harder. Keep them apart:

```ts
// Decides: plain data in, plain data out
function findOverdue(invoices: Invoice[], now: Date): Invoice[] {
  return invoices.filter((invoice) => !invoice.paidAt && invoice.dueAt < now);
}

// Does: loads, calls the decision, sends
async function remindOverdueCustomers(now: Date) {
  const invoices = await db.invoices.findUnpaid();
  for (const invoice of findOverdue(invoices, now)) {
    await mailer.sendReminder(invoice);
  }
}
```

## Key takeaways

- Clarify and list cases first. Most bugs are cases nobody listed.
- Put units, time and failure into the signature.
- Write the simplest version that passes, then clean up while tests protect you.
- Keep decisions separate from side effects.

## Try it yourself

Write `splitBill(totalCents, people)` using the six steps. What should happen with 1000 cents and 3 people?

<details><summary>Answer</summary>

1000 / 3 leaves one cent over, so returning `333` for everyone loses money. One good rule is to give the extra cents to the first people: `[334, 333, 333]`. Also decide what `people = 0` does (reject it), and test that the parts always add up to the total.

</details>
