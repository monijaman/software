---
title: "OOP or Functional: How to Choose and Combine"
summary: "The same feature written in both styles, what each makes easy, a decision guide, and how to combine objects at the edges with pure functions in the middle."
level: Intermediate
tags: [coding-standards, oop, functional-programming, design, trade-offs]
---

## The big idea

OOP and functional programming are tools, not teams. Most good modern codebases use both.

- **OOP** asks: *who is responsible for this data?*
- **Functional** asks: *how does this data change from one form to another?*

## The same feature in both styles

A shipping cost depends on the method.

```ts
// Object-oriented: each type knows its own rule
interface ShippingMethod {
  costCents(weightKg: number): number;
}

class Standard implements ShippingMethod {
  costCents(weightKg: number) { return 500 + 100 * weightKg; }
}

class Express implements ShippingMethod {
  costCents(weightKg: number) { return 1500 + 200 * weightKg; }
}
```

```ts
// Functional: plain data plus a function
type Shipping = { kind: "standard" } | { kind: "express" };

function shippingCostCents(method: Shipping, weightKg: number): number {
  switch (method.kind) {
    case "standard":
      return 500 + 100 * weightKg;
    case "express":
      return 1500 + 200 * weightKg;
    default: {
      const missing: never = method; // compile error if a kind is forgotten
      return missing;
    }
  }
}
```

## What each style makes easy

| Change | OOP | Functional |
| --- | --- | --- |
| Add a new **type** (`Pickup`) | Easy: add one class | Edit every function that switches |
| Add a new **operation** (`deliveryDays`) | Edit every class | Easy: add one function |

This is called the **expression problem**. So ask: *what will change more often, the types or the operations?*

## Decision guide

| Situation | Good default |
| --- | --- |
| Calculations, transformations, reports | Pure functions |
| Fixed set of cases, many operations | Tagged union and `switch` or `match` |
| Open set of plugins or providers | Interface with several implementations |
| Long-lived state with rules (account, connection pool) | Class |
| Database, email, payment provider | Interface at the boundary |
| React user interface | Function components and hooks |

Your framework also has an opinion. NestJS and Django use classes; React and Go handlers lean on functions. **Follow the framework's style**, even if you prefer the other one.

## Combining them

```mermaid
flowchart LR
    C["Controller"] --> S["Service object<br/>holds dependencies"]
    S --> P["Pure functions<br/>decide"]
    S --> R["Repository object<br/>reads and writes"]
```

```ts
type Order = { id: string; totalCents: number; paidAt: Date | null };
type RefundDecision = { allowed: true; amountCents: number } | { allowed: false; reason: string };

const REFUND_WINDOW_MS = 30 * 24 * 60 * 60 * 1000;

// Pure: every rule is testable without a database
function decideRefund(order: Order, now: Date): RefundDecision {
  if (!order.paidAt) return { allowed: false, reason: "Order is not paid" };
  if (now.getTime() - order.paidAt.getTime() > REFUND_WINDOW_MS) {
    return { allowed: false, reason: "Refund window has closed" };
  }
  return { allowed: true, amountCents: order.totalCents };
}

interface OrderRepository { get(id: string): Promise<Order> }
interface PaymentGateway { refund(orderId: string, amountCents: number, idempotencyKey: string): Promise<void> }

// Object: holds dependencies and performs the effects
class RefundService {
  constructor(
    private readonly orders: OrderRepository,
    private readonly payments: PaymentGateway,
  ) {}

  async refund(orderId: string, now: Date): Promise<RefundDecision> {
    const order = await this.orders.get(orderId);
    const decision = decideRefund(order, now);
    if (decision.allowed) {
      await this.payments.refund(order.id, decision.amountCents, `refund-${order.id}`);
    }
    return decision;
  }
}
```

The idempotency key means that a repeated full refund for the same order should not pay twice, as long as the payment provider supports such keys.

## Mistakes when mixing styles

| Mistake | Solution |
| --- | --- |
| A class with only static methods | Export plain functions |
| A function with nine parameters passed through every layer | Group them in an object, or use a class |
| Objects that look immutable but have one hidden mutable field | Choose one and make it clear |
| "Pure" function that calls the repository | Load the data first, then call it |
| Two styles for the same job in one codebase | Agree on one and write it in the standard |

AI assistants often switch style between files, because each prompt is answered separately. Point to an existing file: *"Follow the structure of `refund-service.ts`."*

## Key takeaways

- Types change often: OOP. Operations change often: functional.
- Put decisions in pure functions, and effects in objects at the boundary.
- Consistency in one codebase matters more than winning the argument.

## Try it yourself

You are building a notification system: email, SMS, and later many third-party providers. Which style fits the providers?

<details><summary>Answer</summary>

An interface such as `Notifier` with one implementation per provider. The set of types is open and will grow, while the main operation (`send`) stays the same. The code that decides **who** should be notified can still be a pure function.

</details>
