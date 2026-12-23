---
title: "Functional Programming Standards: Mistakes and Solutions"
summary: "How to write good functional code: pure functions, immutability, map/filter/reduce, composition and explicit errors, plus nine common functional mistakes with fixes."
level: Intermediate
tags: [coding-standards, functional-programming, immutability, pure-functions, composition]
---

## The big idea

Functional style builds programs from functions that take data and return **new** data. Think of a kitchen recipe card: the same ingredients always give the same dish, and reading the card does not change your fridge.

## The three core ideas

| Idea | Meaning | Benefit |
| --- | --- | --- |
| **Pure function** | Same input gives the same output, with no side effects | Easy to test and reason about |
| **Immutability** | Create a new value instead of changing the old one | No surprise changes elsewhere |
| **Composition** | Build big functions from small ones | Small, reusable parts |

```js
// ❌ Impure: reads a global and the clock, changes its argument
let taxRate = 0.1;
function finalize(order) {
  order.total = order.subtotal * (1 + taxRate);
  order.at = Date.now();
}

// ✅ Pure: everything comes in, a new value goes out
function finalizeOrder(order, taxPercent, now) {
  const taxCents = Math.round((order.subtotalCents * taxPercent) / 100);
  return { ...order, totalCents: order.subtotalCents + taxCents, finalizedAt: now };
}
```

## Functional core, imperative shell

A program with no side effects is useless: something must save the data. So push side effects to the edge and keep the middle pure.

```mermaid
flowchart LR
    A["Shell: read from DB"] --> B["Core: pure decisions"] --> C["Shell: save, send email"]
```

This one idea gives you most of the benefit, in any language.

## The standard in seven rules

1. Do not change arguments.
2. Pass in time, randomness and configuration.
3. Return a value, or cause an effect; avoid doing both.
4. Use `map` to transform, `filter` to select, and a loop when that is clearer.
5. Name the steps of a long chain.
6. Make "missing" and "failed" visible in the return type.
7. Stop when it becomes harder to read than a loop.

## Mistake 1: Changing data you do not own

```js
// ❌ sort() changes the caller's array
const topThree = (scores) => scores.sort((a, b) => b - a).slice(0, 3);

// ✅ toSorted() returns a new array
const topThree = (scores) => scores.toSorted((a, b) => b - a).slice(0, 3);
```

In JavaScript, `sort`, `reverse`, `splice`, `push` and `pop` change the array. `toSorted`, `toReversed`, `toSpliced`, `map`, `filter` and `slice` do not.

## Mistake 2: Believing a spread is a deep copy

```js
const user = { name: "Ana", address: { city: "Dhaka" } };

// ❌ Only the top level is copied; address is shared
const copy = { ...user };
copy.address.city = "Sylhet";
user.address.city; // "Sylhet"

// ✅ Copy each level you change
const moved = { ...user, address: { ...user.address, city: "Khulna" } };
```

## Mistake 3: Side effects inside `map`

```js
// ❌ map creates an array nobody uses, and the promises are not awaited
users.map((user) => sendEmail(user));

// ✅ An effect is a loop
for (const user of users) await sendEmail(user);

// ✅ Or run them together, when the number is small and order does not matter
await Promise.all(users.map((user) => sendEmail(user)));
```

## Mistake 4: `reduce` for everything

```js
// ❌ Clever, and copies the whole object on each step: O(n²)
const byId = users.reduce((acc, u) => ({ ...acc, [u.id]: u }), {});

// ✅ Clear and fast
const byId = new Map(users.map((u) => [u.id, u]));
```

Use `reduce` for real totals, like a sum. For grouping, JavaScript has `Object.groupBy` and `Map.groupBy`.

Changing a **local** variable inside a function is fine. Nobody outside can see it, so the function is still pure.

## Mistake 5: The unreadable chain

```js
// ❌ Read it three times
const r = o.filter(x => x.s === "paid").flatMap(x => x.i).filter(i => i.q > 0).map(i => i.p * i.q).reduce((a, b) => a + b, 0);

// ✅ Same steps, with names
const paidOrders = orders.filter((order) => order.status === "paid");
const soldItems = paidOrders.flatMap((order) => order.items);
const revenueCents = soldItems.reduce((sum, item) => sum + item.priceCents * item.quantity, 0);
```

## Mistake 6: Passing a function that takes more arguments than you think

```js
// ❌ map passes (value, index), so parseInt uses the index as the number base
["10", "10", "10"].map(parseInt); // [10, NaN, 2]

// ✅
["10", "10", "10"].map((text) => Number.parseInt(text, 10)); // [10, 10, 10]
```

## Mistake 7: Too much currying and point-free style

```js
// ❌ Impressive, but hard to debug
const getNames = compose(map(prop("name")), filter(propEq("active", true)));

// ✅
const getActiveNames = (users) => users.filter((u) => u.active).map((u) => u.name);
```

Use what your language and team read naturally. JavaScript is not Haskell.

## Mistake 8: Hiding failure

```ts
// ❌ Is 0 a real price, or an error?
function parsePrice(text: string): number {
  return Number(text) || 0;
}

// ✅ The caller must deal with failure
type Result<T> = { ok: true; value: T } | { ok: false; error: string };

function parsePriceCents(text: string): Result<number> {
  if (!/^\d+(\.\d{1,2})?$/.test(text)) return { ok: false, error: `Invalid price: ${text}` };
  const [whole, fraction = ""] = text.split(".");
  return { ok: true, value: Number(whole) * 100 + Number(fraction.padEnd(2, "0")) };
}
```

## Mistake 9: Caching an impure function

Memoization is safe only for pure functions. If you cache `getPrice(id)` and the price changes in the database, users see the old one. Also give every cache a size limit, or it becomes a memory leak.

## Deep recursion

Python stops at about 1,000 nested calls by default, and most JavaScript engines do not optimise tail calls. For long lists, use a loop. Recursion fits naturally nested data such as folders or comment trees.

## What AI gets wrong with functional code

| AI habit | Fix |
| --- | --- |
| Uses `reduce` with spread to build objects | Ask for `Map`, `Object.groupBy` or a loop |
| Calls a function "pure" while it reads the clock or a global | Ask for these as parameters |
| Uses `.sort()` on a prop or argument | Use `toSorted()` |
| Puts `async` callbacks inside `forEach` | Use `for...of` or `Promise.all` |
| Mixes three styles in one file | Point to one file as the example to follow |

## Review checklist

- [ ] Does the function change any argument?
- [ ] Does it secretly read the time, a random value or a global?
- [ ] Is a `map` result ignored?
- [ ] Would a simple loop be clearer?
- [ ] Can the caller see that it may fail?

## Key takeaways

- Pure core, side effects at the edge.
- Do not change what you do not own; local changes are fine.
- Readable beats clever. A loop is not a failure.

## Try it yourself

Make this function pure:

```js
const cart = { items: [] };
function addItem(item) {
  item.addedAt = Date.now();
  cart.items.push(item);
}
```

<details><summary>Answer</summary>

```js
function addItem(cart, item, now) {
  return { ...cart, items: [...cart.items, { ...item, addedAt: now }] };
}
```

The cart and the time come in as arguments, and neither the cart nor the item is changed.

</details>
