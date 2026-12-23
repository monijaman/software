---
title: "Rust: Mistakes and Solutions"
summary: "Idiomatic Rust rules and common mistakes: cloning to silence the borrow checker, unwrap in production, stringly types, blocking in async, locks across await and unsafe code."
level: Intermediate
tags: [coding-standards, rust, ownership, errors, async, mistakes]
---

## The standard in short

- `cargo fmt` and `cargo clippy -- -D warnings` in CI.
- Borrow in parameters (`&str`, `&[T]`); return owned values.
- `Result` for failures, `Option` for absence, `panic!` for bugs.
- Use enums so that wrong states cannot be written.
- Avoid `unsafe`. If you need it, explain why it is sound.

Rust prevents many memory bugs and data races in safe code. It does **not** prevent wrong logic, deadlocks or bad SQL.

## Ownership mistakes

### 1. Cloning to silence the compiler

```rust
// ❌ Copies the whole list just to read it
fn total(prices: Vec<u64>) -> u64 {
    prices.iter().sum()
}
let sum = total(prices.clone());

// ✅ Borrow
fn total(prices: &[u64]) -> u64 {
    prices.iter().sum()
}
let sum = total(&prices);
```

A clone is fine when you really need a second owner. `Arc::clone` is cheap: it only increases a counter.

### 2. Parameters that are too specific

```rust
fn greet(name: &String) {}  // ❌ callers must have a String
fn greet(name: &str) {}     // ✅ accepts String and literals
```

In the same way, prefer `&[T]` to `&Vec<T>`.

### 3. Fighting the borrow checker with `Rc<RefCell<T>>`

`RefCell` moves the check to runtime, where a mistake panics. First try to restructure: one clear owner, indexes instead of references, or shorter borrows.

### 4. Lifetimes everywhere

If a struct with lifetimes becomes painful, let it own its data (`String` instead of `&str`). Optimise later, if measurements say so.

## Error mistakes

### 5. `unwrap` in production paths

```rust
// ❌ Bad input stops the thread
let port: u16 = text.parse().unwrap();

// ✅ The caller decides
fn parse_port(text: &str) -> Result<u16, std::num::ParseIntError> {
    text.trim().parse()
}
```

`unwrap` is fine in tests and examples. When something truly cannot fail, use `expect` with the reason.

### 6. `String` as the error type

```rust
// ❌ Callers must compare text
fn load() -> Result<Config, String>

// ✅ Callers can match
#[derive(Debug)]
enum ConfigError {
    Missing(String),
    InvalidPort(std::num::ParseIntError),
}
```

Common practice: `thiserror` for libraries, `anyhow` for applications.

### 7. Ignoring a `Result`

```rust
let _ = file.sync_all();   // ❌ the failure disappears
file.sync_all()?;          // ✅
```

## Type mistakes

### 8. Strings and booleans instead of enums

```rust
// ❌ What does (true, false) mean? What about "shiped"?
struct Order { status: String, paid: bool, shipped: bool }

// ✅ Shipped always has a tracking number
enum OrderStatus {
    Pending,
    Paid,
    Shipped { tracking: String },
}
```

### 9. The wildcard that hides new cases

```rust
match status {
    OrderStatus::Paid => ship(),
    _ => {}   // ❌ a new variant is silently ignored
}
```

List the variants of your own enums, and the compiler will show every place to update.

### 10. Number surprises

```rust
let small = 300_i32 as u8;          // ❌ 44, silently cut
let safe = u8::try_from(300_i32);   // ✅ Err
```

With default settings, integer overflow panics in debug builds but wraps in release builds. Use `checked_add` or `saturating_sub` when it can happen.

### 11. Slicing text by bytes

```rust
let name = "é1";
// &name[0..1];                          // ❌ panics: inside a character
let first = name.chars().next();         // ✅ Some('é')
```

## Async and concurrency mistakes

### 12. Blocking an async task

```rust
std::thread::sleep(Duration::from_secs(1));        // ❌ blocks a runtime worker
tokio::time::sleep(Duration::from_secs(1)).await;  // ✅
```

Use `tokio::task::spawn_blocking` for blocking library calls.

### 13. Holding a lock across `.await`

```rust
// ❌ Other tasks may wait for a long time, or deadlock
let mut data = state.lock().unwrap();
data.value = fetch().await;

// ✅ Do the slow work first, then lock briefly
let value = fetch().await;
state.lock().unwrap().value = value;
```

### 14. Futures that never run

`send_email();` on an async function does nothing. Futures are lazy, so write `send_email().await`. The compiler warns about this, so do not ignore warnings.

### 15. Deadlocks

Rust does not prevent two threads from locking A then B, and B then A. Always lock in the same order, and hold locks briefly.

## What AI often gets wrong

| AI output | Better |
| --- | --- |
| `.clone()` after each compiler error | Ask: "Who should own this?" |
| `.unwrap()` everywhere | `?` with a real error type |
| Invented crate features or old crate APIs | Check docs.rs for your exact version |
| `Arc<Mutex<_>>` around everything | One owner, channels, or a smaller lock |
| Index loops: `for i in 0..v.len()` | Iterators |
| `unsafe` to get around an error | Redesign; almost never needed in applications |
| `Box<dyn Trait>` by default | Generics or an enum when the types are known |

## Key takeaways

- A borrow checker error is a design question about ownership, not a request for `.clone()`.
- Put states in enums and failures in `Result`.
- In async code, never block, and never hold a lock while waiting.

**Go deeper:** [Rust Ownership and Borrowing](/learn/programming-languages/rust-ownership-and-borrowing).
