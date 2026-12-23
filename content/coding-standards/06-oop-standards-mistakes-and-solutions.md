---
title: "OOP Standards: Mistakes and Solutions"
summary: "How to write good object-oriented code: when a class is worth it, protecting rules inside objects, composition, dependency injection, and ten common OOP mistakes with fixes."
level: Intermediate
tags: [coding-standards, oop, classes, composition, dependency-injection, solid]
---

## The big idea

A class is useful when **data and the rules that protect it belong together**. If there is no state to protect, a plain function is usually better.

```mermaid
flowchart TD
    A{"Does it hold state<br/>that changes over time?"} -- No --> F["Use a function"]
    A -- Yes --> B{"Are there rules that<br/>must always hold?"}
    B -- Yes --> C["Use a class"]
    B -- No --> D["Use a plain data type"]
```

New to classes? Start with the [Object-Oriented Programming](/learn/oop) section, then come back.

## The standard in eight rules

1. An object is **valid from the moment it is created**.
2. Fields are private by default. Expose behaviour, not data.
3. One class has one reason to change.
4. Prefer composition. Inherit only for a true "is a" relationship.
5. Pass dependencies in; do not create them inside.
6. Make fields `readonly` unless they must change.
7. Keep constructors simple: no network calls, no file reads.
8. Create an interface when you have a real need for one, such as two implementations or an outside boundary.

## Mistake 1: Objects that only hold data

This is called an **anemic model**: the rules live somewhere else, so anyone can break them.

```ts
// ❌ Nothing stops a negative balance
class Account {
  balanceCents = 0;
}
account.balanceCents -= 5000;

// ✅ The object protects its own rule
class Account {
  #balanceCents = 0;

  get balanceCents() {
    return this.#balanceCents;
  }

  deposit(cents: number) {
    if (!Number.isInteger(cents) || cents <= 0) throw new RangeError("Deposit must be positive cents");
    this.#balanceCents += cents;
  }

  withdraw(cents: number) {
    if (!Number.isInteger(cents) || cents <= 0) throw new RangeError("Withdrawal must be positive cents");
    if (cents > this.#balanceCents) throw new Error("Insufficient funds");
    this.#balanceCents -= cents;
  }
}
```

Simple data carriers, such as an API response, are fine without methods. The problem is only when the data **has rules**.

## Mistake 2: A getter and setter for every field

`setStatus("shipped")` lets anyone jump to any status. A method with a business name can check the rule:

```ts
// ❌
order.setStatus("shipped");

// ✅
order.ship(trackingNumber); // throws if the order is not paid
```

## Mistake 3: The god class

`UserManager` handles login, email, billing, reports and avatars. Every change touches it, and nobody understands all of it.

**Fix:** split by **reason to change**: `Authenticator`, `BillingService`, `AvatarStorage`. Names like `Manager`, `Helper` and `Utils` are often a hint that the responsibility is unclear.

## Mistake 4: Inheritance just to reuse code

```ts
// ❌ A Stack is not an Array: callers can now break the order
class Stack<T> extends Array<T> {}
const s = new Stack<number>();
s.push(1, 2);
s.shift(); // removes from the wrong end

// ✅ Has an array, exposes only stack operations
class Stack<T> {
  #items: T[] = [];
  push(item: T) { this.#items.push(item); }
  pop(): T | undefined { return this.#items.pop(); }
  get size() { return this.#items.length; }
}
```

## Mistake 5: A subclass that breaks the parent's promise

```ts
// ❌ Code written for Bird crashes with a Penguin
class Bird { fly() { /* ... */ } }
class Penguin extends Bird {
  fly() { throw new Error("Cannot fly"); }
}

// ✅ Only things that can fly promise to fly
interface Bird { eat(): void }
interface FlyingBird extends Bird { fly(): void }
```

If an override throws "not supported" or does nothing, the hierarchy is wrong. This is the [Liskov Substitution Principle](/learn/clean-code/liskov-substitution).

## Mistake 6: Creating dependencies inside

```ts
// ❌ Every test sends a real email
class SignupService {
  private mailer = new SmtpMailer("smtp.example.com");
}

// ✅ Tests can pass a fake
interface Mailer {
  send(to: string, subject: string): Promise<void>;
}

class SignupService {
  constructor(private readonly mailer: Mailer) {}

  async signUp(email: string) {
    await this.mailer.send(email, "Welcome!");
  }
}
```

You do not need a framework for this. Passing an argument **is** dependency injection.

## Mistake 7: Leaking internal state

```ts
class Team {
  #members: string[] = [];

  // ❌ The caller receives the real array and can change it
  getMembersUnsafe() { return this.#members; }

  // ✅ Return a copy
  get members(): readonly string[] { return [...this.#members]; }
}
```

## Mistake 8: The same `switch` in many places

If `switch (shape.type)` appears in `area`, `draw` and `export`, adding a shape means finding every copy. Use polymorphism:

```ts
interface Shape { area(): number }

class Circle implements Shape {
  constructor(private readonly radius: number) {}
  area() { return Math.PI * this.radius ** 2; }
}

class Square implements Shape {
  constructor(private readonly side: number) {}
  area() { return this.side ** 2; }
}
```

A **single** switch over a small, fixed set of types is fine. Do not replace it with six classes.

## Mistake 9: Global singletons

A singleton is a global variable with a nicer name. Tests affect each other, and dependencies become invisible. **Fix:** create one instance when the program starts and pass it to whoever needs it.

## Mistake 10: Temporal coupling

```ts
// ❌ Works only if the caller remembers the correct order
const report = new Report();
report.setData(rows);
report.init();
report.render();

// ✅ Impossible to use wrongly
const report = new Report(rows);
report.render();
```

## What AI gets wrong with OOP

| AI habit | What to ask for |
| --- | --- |
| Wraps one function in a class | "Use a plain function" |
| Adds an interface with one implementation, everywhere | "Only add an interface at an external boundary" |
| Adds Factory, Strategy or Repository layers nobody requested | "Simplest version for today's requirement" |
| Generates getters and setters for all fields | "Expose behaviour with business names" |
| Deep inheritance such as `BaseAbstractService` | "Use composition" |
| Puts validation in the controller, leaving the object unprotected | "The object must never be invalid" |

## Review checklist

- [ ] Can this object ever exist in an invalid state?
- [ ] Could this class be a function?
- [ ] Can I describe the class in one sentence, without "and"?
- [ ] Can I test it without a network or database?
- [ ] Can every subclass replace its parent safely?

## Key takeaways

- Use classes to protect rules, not to group functions.
- Behaviour with business names is better than setters.
- Compose first, inherit rarely, inject what you depend on.

## Try it yourself

What is wrong here, and how would you fix it?

```ts
class Booking {
  start!: Date;
  end!: Date;
}
```

<details><summary>Answer</summary>

A `Booking` can exist without dates, or end before it starts. Require both values in the constructor, check `end > start`, and make them private or `readonly`. A `Date` is itself mutable, so copy it on the way in, for example `new Date(start)`, and do not hand out the internal object.

</details>
