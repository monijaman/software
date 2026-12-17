---
title: "Rust Data Modelling: Structs, Enums and Pattern Matching in Depth"
summary: "Model your domain so invalid states can't exist: struct kinds, impl blocks, enums with data, exhaustive match, if let and let-else, guards and bindings, the newtype and typestate patterns, and derive macros."
level: Intermediate
tags: [languages, rust, structs, enums, pattern-matching, newtype, typestate]
---

## The big idea

In many languages you model a payment with a string `status` and a pile of nullable fields, then hope you check them all. In Rust you model it so that **an impossible state cannot even be written down**, and the compiler forces you to handle every case.

> 🧩 A struct is **"this AND that"** (a user has a name *and* an email). An enum is **"this OR that"** (a payment is pending *or* paid *or* failed). Combining the two lets you describe almost any domain precisely.

## Structs

```rust
// 1. Named-field struct
#[derive(Debug, Clone, PartialEq)]
struct User {
    id: u64,
    name: String,
    email: String,
    active: bool,
}

// 2. Tuple struct: fields by position
struct Meters(f64);
struct Rgb(u8, u8, u8);

// 3. Unit struct: no data, useful as a marker
struct Marker;
```

```rust
let mut u = User { id: 1, name: "Asha".into(), email: "a@x.com".into(), active: true };
u.name = String::from("Asha K");               // the whole binding must be `mut`

let u2 = User { id: 2, ..u.clone() };           // struct update syntax: copy the rest
println!("{:?}", u2);                            // {:?} uses Debug; {:#?} pretty-prints
```

### `impl` blocks: methods and associated functions

```rust
impl User {
    // Associated function (no self): called as User::new(...)
    fn new(id: u64, name: &str, email: &str) -> Self {
        Self { id, name: name.to_string(), email: email.to_string(), active: true }
    }

    // &self: read-only borrow
    fn display_name(&self) -> String {
        format!("{} <{}>", self.name, self.email)
    }

    // &mut self: modifies in place
    fn deactivate(&mut self) {
        self.active = false;
    }

    // self: takes ownership (consumes the value)
    fn into_email(self) -> String {
        self.email
    }
}
```

| Receiver | Meaning | Caller afterwards |
| --- | --- | --- |
| `&self` | Borrow to read | Can still use the value |
| `&mut self` | Borrow to change | Can still use the value |
| `self` | Take ownership | Value is moved (gone) |
| none | Associated function (constructor, helper) | n/a |

## Enums: a value that is one of several variants

```rust
#[derive(Debug)]
enum PaymentStatus {
    Pending,                                        // no data
    Paid { receipt_id: String, cents: u64 },        // named fields
    Failed(String),                                 // tuple-style: the reason
    Refunded { cents: u64 },
}
```

Each variant carries **exactly the data that makes sense for it**: a `Pending` payment has no receipt, so there's no `receipt: Option<String>` to forget to check.

### `match`: exhaustive by force

```rust
fn describe(status: &PaymentStatus) -> String {
    match status {
        PaymentStatus::Pending => "waiting".to_string(),
        PaymentStatus::Paid { receipt_id, cents } => format!("paid {cents}c, receipt {receipt_id}"),
        PaymentStatus::Failed(reason) => format!("failed: {reason}"),
        PaymentStatus::Refunded { cents } => format!("refunded {cents}c"),
    }
}
```

If you later add `PaymentStatus::Disputed`, **every `match` that lacks a `_` arm stops compiling** until you handle it. That's the refactoring safety net other languages lack.

> ⚠️ A catch-all `_ => ...` arm silences that safety. Use it deliberately, not by habit.

### Everything is an expression

```rust
let label = match status {
    PaymentStatus::Paid { .. } | PaymentStatus::Refunded { .. } => "settled",   // | combines patterns; .. ignores fields
    PaymentStatus::Pending => "open",
    PaymentStatus::Failed(_) => "error",
};
```

## Pattern matching in detail

```rust
fn classify(n: i32) -> &'static str {
    match n {
        i32::MIN..=-1 => "negative",
        0 => "zero",
        1..=9 => "small",
        x if x % 2 == 0 => "big and even",     // match guard: extra condition
        _ => "big and odd",
    }
}

// Binding with @: keep the matched value AND test it
match age {
    n @ 13..=19 => println!("teen aged {n}"),
    n => println!("age {n}"),
}

// Destructuring tuples, structs, references, nested enums
let (x, y) = (3, 4);
let User { name, active, .. } = &user;                     // borrow fields out
match (a, b) {
    (0, 0) => "origin",
    (x, 0) | (0, x) => "on an axis",
    _ => "elsewhere",
};
```

### Slice patterns

```rust
match items.as_slice() {
    [] => println!("empty"),
    [only] => println!("one: {only}"),
    [first, .., last] => println!("{first} … {last}"),
}
```

### `if let`, `let else` and `while let`

```rust
// When you care about ONE variant
if let PaymentStatus::Paid { receipt_id, .. } = &status {
    send_receipt(receipt_id);
}

// let-else: unwrap or bail out early (keeps the happy path unindented)
fn parse_port(s: &str) -> Result<u16, String> {
    let Some(raw) = s.strip_prefix("port=") else {
        return Err("missing 'port=' prefix".into());
    };
    raw.parse().map_err(|e| format!("bad port: {e}"))
}

// while let: loop until the pattern stops matching
let mut stack = vec![1, 2, 3];
while let Some(top) = stack.pop() {
    println!("{top}");
}
```

## Option and Result are just enums

```rust
enum Option<T> { None, Some(T) }          // simplified from std
enum Result<T, E> { Ok(T), Err(E) }
```

Nothing magic: `null` doesn't exist, and "might be missing" or "might fail" must appear in the **type**. (Their combinators and the `?` operator are in the types and errors lesson and the error-handling lesson that follows.)

## Modelling a real domain: a state machine

```rust
enum OrderState {
    Draft { items: Vec<Item> },
    Placed { items: Vec<Item>, placed_at: u64 },
    Shipped { tracking: String },
    Cancelled { reason: String },
}

impl OrderState {
    fn place(self, now: u64) -> Result<OrderState, String> {
        match self {
            OrderState::Draft { items } if !items.is_empty() => Ok(OrderState::Placed { items, placed_at: now }),
            OrderState::Draft { .. } => Err("cannot place an empty order".into()),
            other => Err(format!("cannot place an order in state {}", other.name())),
        }
    }

    fn name(&self) -> &'static str {
        match self {
            OrderState::Draft { .. } => "draft",
            OrderState::Placed { .. } => "placed",
            OrderState::Shipped { .. } => "shipped",
            OrderState::Cancelled { .. } => "cancelled",
        }
    }
}
```

Compare with a class holding `status: String`, `tracking: Option<String>`, `cancel_reason: Option<String>`: nothing prevents `status = "draft"` with a `tracking` number.

## The newtype pattern: make illegal values unrepresentable

```rust
struct UserId(u64);
struct OrderId(u64);

fn load_order(id: OrderId) { /* ... */ }

load_order(UserId(5));         // ❌ compile error: mismatched types, no more mixed-up IDs

// Validated constructor: a value of this type is always valid
#[derive(Debug, Clone)]
struct Email(String);

impl Email {
    fn parse(s: &str) -> Result<Self, String> {
        if s.contains('@') && s.len() > 3 { Ok(Email(s.to_lowercase())) }
        else { Err(format!("invalid email: {s}")) }
    }
    fn as_str(&self) -> &str { &self.0 }
}
```

Everywhere after parsing, you hold an `Email`, not an unchecked `String`: **"parse, don't validate."** There's zero runtime cost.

## The typestate pattern: encode state in the type

```rust
use std::marker::PhantomData;

struct Open;
struct Closed;

struct Door<State> { _s: PhantomData<State> }

impl Door<Closed> {
    fn new() -> Self { Door { _s: PhantomData } }
    fn open(self) -> Door<Open> { Door { _s: PhantomData } }
}
impl Door<Open> {
    fn close(self) -> Door<Closed> { Door { _s: PhantomData } }
}

let door = Door::new();      // Door<Closed>
let door = door.open();      // Door<Open>
// door.open();              // ❌ no method `open` on Door<Open>: caught at compile time
```

Used by builders that can't be `build()`-ed until required fields are set, connection types (`Connection<Authenticated>`), and embedded hardware APIs.

## Builder pattern (no default arguments in Rust)

```rust
#[derive(Debug, Default)]
struct ServerConfig { host: String, port: u16, tls: bool, workers: usize }

struct ServerConfigBuilder { cfg: ServerConfig }

impl ServerConfigBuilder {
    fn new(host: &str) -> Self {
        Self { cfg: ServerConfig { host: host.into(), port: 8080, tls: false, workers: 4 } }
    }
    fn port(mut self, port: u16) -> Self { self.cfg.port = port; self }
    fn tls(mut self, on: bool) -> Self { self.cfg.tls = on; self }
    fn build(self) -> ServerConfig { self.cfg }
}

let cfg = ServerConfigBuilder::new("0.0.0.0").port(443).tls(true).build();
```

## Derive macros you'll use constantly

| Derive | Gives you |
| --- | --- |
| `Debug` | `{:?}` printing |
| `Clone` / `Copy` | Explicit `.clone()` / implicit bitwise copy (small plain data only) |
| `PartialEq` / `Eq` | `==` (and `Eq` for full equivalence; needed for `HashMap` keys with `Hash`) |
| `PartialOrd` / `Ord` | `<`, sorting; compares fields in declaration order |
| `Hash` | Use as a `HashMap` / `HashSet` key |
| `Default` | `Type::default()`; pairs with `..Default::default()` |
| `serde::{Serialize, Deserialize}` | JSON and other formats (crate `serde`) |

## Common mistakes

| Mistake | Fix |
| --- | --- |
| A `String` field for a status | An enum |
| Several `Option` fields that are only valid together | Enum variants carrying that data |
| `_ =>` everywhere | List variants so new ones force a review |
| `.unwrap()` on `Option` to get the value | `match`, `if let`, `let else` or `?` |
| Raw `u64` IDs for different entities | Newtypes |
| Giant structs with every field `pub` | Private fields plus validated constructors |

## Key takeaways

- **Structs = AND, enums = OR.** Put data inside the variants that need it.
- `match` is **exhaustive**: adding a variant makes the compiler list every place to update.
- Use `if let`, `let else` and `while let` for the single-case and early-exit patterns.
- **Newtypes** and **typestate** turn runtime bugs into compile errors.
- `Option` and `Result` are ordinary enums, not special cases.
