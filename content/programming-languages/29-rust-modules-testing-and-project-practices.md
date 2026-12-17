---
title: "Rust Modules, Cargo Workspaces, Testing and Project Practices"
summary: "Structure real Rust projects: modules and visibility, crates and workspaces, features, unit, integration and property tests, doc tests, benchmarks, clippy and rustfmt, logging with tracing, unsafe and FFI basics, and release builds."
level: Intermediate
tags: [languages, rust, cargo, modules, workspaces, testing, clippy, tracing, unsafe]
---

## The big idea

Rust's language lessons get you compiling. This one gets you **shipping**: organising code into modules and crates, testing at every level, keeping quality automatic with clippy and CI, and understanding the (small, explicit) escape hatch called `unsafe`.

## Modules and visibility

```text
my_app/
├── Cargo.toml
└── src/
    ├── main.rs            # binary crate root
    ├── lib.rs             # library crate root (optional, recommended)
    ├── config.rs          # mod config;
    └── orders/
        ├── mod.rs         # mod orders; (or src/orders.rs + src/orders/ folder)
        ├── model.rs
        └── service.rs
```

```rust
// lib.rs
pub mod config;                 // declares the module; file is src/config.rs
pub mod orders;

// orders/mod.rs
mod model;                      // private: only visible inside `orders`
pub mod service;                // public submodule
pub use model::Order;           // re-export: callers use my_app::orders::Order

// orders/model.rs
pub struct Order {
    pub id: u64,                // public field
    pub(crate) status: String,  // visible inside this crate only
    total_cents: u64,           // private: only this module
}

impl Order {
    pub fn new(id: u64) -> Self { Self { id, status: "new".into(), total_cents: 0 } }
    pub fn total(&self) -> u64 { self.total_cents }      // controlled access
}
```

| Visibility | Visible to |
| --- | --- |
| *(none)* | The current module (and its children) |
| `pub(super)` | The parent module |
| `pub(crate)` | The whole crate |
| `pub` | Everyone who can reach the module |

Bring names into scope with `use`:

```rust
use std::collections::{HashMap, HashSet};
use crate::orders::{Order, service::place_order};      // crate:: = absolute from the crate root
use super::helpers;                                     // relative to the parent
```

Modules **default to private**: your public API is exactly what you mark `pub`. Keep it small.

## Cargo in depth

```toml
# Cargo.toml
[package]
name = "my_app"
version = "0.3.0"
edition = "2024"
rust-version = "1.85"                # minimum supported Rust version (MSRV)

[dependencies]
serde = { version = "1", features = ["derive"] }
tokio = { version = "1", features = ["rt-multi-thread", "macros"], optional = true }

[dev-dependencies]                   # only for tests, examples and benches
pretty_assertions = "1"
proptest = "1"

[features]
default = []
async = ["dep:tokio"]                # opt-in: cargo build --features async

[profile.release]
lto = "thin"                         # smaller, faster binary
codegen-units = 1
strip = true
panic = "abort"                      # smaller, if you don't need unwinding
```

| Command | Does |
| --- | --- |
| `cargo check` | Type-check fast without building binaries |
| `cargo build --release` | Optimised build in `target/release` |
| `cargo run -- args` | Build and run |
| `cargo test` | All tests |
| `cargo clippy -- -D warnings` | Lints as errors |
| `cargo fmt` | Format code |
| `cargo doc --open` | Generate and open documentation |
| `cargo add serde` / `cargo update` | Manage dependencies |
| `cargo tree -d` | Show duplicate dependency versions |
| `cargo audit` / `cargo deny check` | Security advisories and licence policy |

### Workspaces: many crates, one repo

```toml
# Cargo.toml (root)
[workspace]
members = ["crates/domain", "crates/api", "crates/cli"]
resolver = "2"

[workspace.dependencies]              # one place to pin versions
serde = { version = "1", features = ["derive"] }
tokio = { version = "1", features = ["full"] }

# crates/api/Cargo.toml
[dependencies]
domain = { path = "../domain" }
serde = { workspace = true }
```

```mermaid
flowchart LR
    CLI["crates/cli"] --> D["crates/domain<br/>pure business logic"]
    API["crates/api<br/>(axum, sqlx)"] --> D
```

Splitting a **pure `domain` crate** (no I/O) from adapters (HTTP, DB, CLI) gives faster incremental builds and enforces clean architecture: the domain *cannot* import axum.

## Testing

### Unit tests live next to the code

```rust
pub fn apply_discount(cents: u64, percent: u8) -> Result<u64, String> {
    if percent > 100 { return Err("percent must be 0..=100".into()); }
    Ok(cents - cents * percent as u64 / 100)
}

#[cfg(test)]                                   // compiled only for `cargo test`
mod tests {
    use super::*;                               // can test private functions too

    #[test]
    fn ten_percent_off() {
        assert_eq!(apply_discount(1000, 10), Ok(900));
    }

    #[test]
    fn rejects_over_100() {
        assert!(apply_discount(1000, 101).is_err());
    }

    #[test]
    #[should_panic(expected = "index out of bounds")]
    fn panics_as_expected() { let v: Vec<i32> = vec![]; let _ = v[0]; }

    #[test]
    fn returns_result() -> Result<(), String> {     // tests can return Result and use ?
        let n = apply_discount(200, 50)?;
        assert_eq!(n, 100);
        Ok(())
    }
}
```

### Integration tests: `tests/` directory

```rust
// tests/checkout.rs: uses only the PUBLIC API, like a real user of your crate
use my_app::orders::service::place_order;

#[test]
fn placing_an_order_succeeds() {
    let order = place_order(vec!["sku-1"]).unwrap();
    assert_eq!(order.total(), 1000);
}
```

### Doc tests: examples that can't go stale

````rust
/// Adds two numbers.
///
/// ```
/// let sum = my_app::add(2, 3);
/// assert_eq!(sum, 5);
/// ```
pub fn add(a: i32, b: i32) -> i32 { a + b }
````

`cargo test` compiles and runs every code block in your doc comments.

### Property-based testing

```rust
use proptest::prelude::*;

proptest! {
    #[test]
    fn discount_never_exceeds_price(cents in 0u64..1_000_000, pct in 0u8..=100) {
        let result = apply_discount(cents, pct).unwrap();
        prop_assert!(result <= cents);                  // must hold for ALL generated inputs
    }
}
```

It generates hundreds of random inputs and **shrinks** failures to the smallest counterexample.

### Mocking: use traits

```rust
trait Mailer { fn send(&self, to: &str, body: &str) -> Result<(), String>; }

struct Signup<M: Mailer> { mailer: M }
impl<M: Mailer> Signup<M> {
    fn register(&self, email: &str) -> Result<(), String> { self.mailer.send(email, "Welcome!") }
}

struct FakeMailer { sent: std::cell::RefCell<Vec<String>> }
impl Mailer for FakeMailer {
    fn send(&self, to: &str, _b: &str) -> Result<(), String> { self.sent.borrow_mut().push(to.into()); Ok(()) }
}

#[test]
fn sends_welcome_email() {
    let s = Signup { mailer: FakeMailer { sent: Default::default() } };
    s.register("a@x.com").unwrap();
    assert_eq!(s.mailer.sent.borrow().as_slice(), ["a@x.com"]);
}
```

For auto-generated mocks use `mockall`. For snapshot tests use `insta`. For benchmarks use `criterion` (stable) with `cargo bench`.

### Test tips

| Tip | Command |
| --- | --- |
| Run one test | `cargo test discount` |
| Show `println!` output | `cargo test -- --nocapture` |
| Run sequentially | `cargo test -- --test-threads=1` |
| Faster runner | `cargo nextest run` |
| Coverage | `cargo llvm-cov` |

## Quality gates: clippy, fmt, CI

```bash
cargo fmt --all -- --check
cargo clippy --all-targets --all-features -- -D warnings
cargo test --all
cargo audit
```

```yaml
# .github/workflows/ci.yml
name: ci
on: [push, pull_request]
jobs:
  rust:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: dtolnay/rust-toolchain@stable
        with: { components: "clippy, rustfmt" }
      - uses: Swatinem/rust-cache@v2
      - run: cargo fmt --all -- --check
      - run: cargo clippy --all-targets -- -D warnings
      - run: cargo test --all
```

Clippy catches real mistakes (needless clones, `unwrap` misuse, off-by-one patterns) and teaches idiomatic Rust. Treat its warnings as a free code reviewer.

## Logging and observability with `tracing`

```rust
use tracing::{info, warn, error, instrument};

#[instrument(skip(db), fields(order_id = %order_id))]     // creates a span; arguments become fields
async fn charge(db: &PgPool, order_id: u64, cents: u64) -> Result<(), PayError> {
    info!(cents, "charging card");
    if cents == 0 { warn!("zero amount"); }
    // ...
    Ok(())
}

fn init_logging() {
    tracing_subscriber::fmt()
        .with_env_filter("info,sqlx=warn")                // RUST_LOG-style filtering
        .json()                                            // structured logs for production
        .init();
}
```

`tracing` records **spans** (operations with a duration) and **events**, so you can follow one request through async tasks. Export to OpenTelemetry with `tracing-opentelemetry`.

## Unsafe Rust: small and explicit

`unsafe` doesn't turn off the borrow checker; it unlocks five extra abilities that **you** must uphold the safety rules for:

1. Dereference raw pointers
2. Call `unsafe` functions
3. Access mutable statics
4. Implement `unsafe` traits (`Send`, `Sync`)
5. Access union fields

```rust
// Safe API wrapping a small unsafe core
pub fn first_byte(s: &[u8]) -> Option<u8> {
    if s.is_empty() { return None; }
    // SAFETY: we just checked the slice is non-empty
    Some(unsafe { *s.get_unchecked(0) })
}
```

| Guideline | Why |
| --- | --- |
| Wrap `unsafe` in a **safe function** | Callers can't misuse it |
| Write a `// SAFETY:` comment for every block | Documents the invariant you rely on |
| Prefer existing safe crates | Others already audited the tricky parts |
| Test with **Miri** (`cargo +nightly miri test`) | Detects undefined behaviour |

### FFI: calling C

```rust
unsafe extern "C" { fn abs(x: i32) -> i32; }       // `extern` blocks are `unsafe` in the 2024 edition

fn main() {
    let n = unsafe { abs(-5) };
    println!("{n}");
}
```

For serious bindings use `bindgen` (generate Rust from C headers), `cbindgen` (the reverse), and `PyO3` or `napi-rs` to write **Python or Node.js extensions in Rust**, a popular way to speed up hot paths.

## Release builds and deployment

```bash
cargo build --release
# static, tiny Linux binary
rustup target add x86_64-unknown-linux-musl
cargo build --release --target x86_64-unknown-linux-musl
```

```dockerfile
FROM rust:1.85 AS build
WORKDIR /app
COPY . .
RUN cargo build --release

FROM gcr.io/distroless/cc-debian12
COPY --from=build /app/target/release/my_app /my_app
USER nonroot
ENTRYPOINT ["/my_app"]
```

Cache dependencies in Docker with `cargo-chef`, and cross-compile with `cross` or `cargo zigbuild`.

## Common mistakes

| Mistake | Fix |
| --- | --- |
| Everything `pub` | Private by default; `pub(crate)` for internals |
| One giant crate | Split pure domain from adapters in a workspace |
| `unwrap()` sprinkled through library code | Return `Result` |
| Ignoring clippy | `-D warnings` in CI |
| `unsafe` for convenience | Find the safe API; if unavoidable, isolate and document |
| Tests that need the network | Inject traits and fakes; `#[sqlx::test]` for DBs |
| Committing without `Cargo.lock` for binaries | Commit it for apps, not for libraries |

## Key takeaways

- Modules are **private by default**; design a small public API and re-export with `pub use`.
- **Workspaces** share one lock file and `workspace.dependencies`; keep a pure domain crate.
- Test at all levels: **unit** (in-file), **integration** (`tests/`), **doc**, **property** tests.
- Run **fmt, clippy `-D warnings`, test and audit** in CI.
- Use **`tracing`** for structured, span-based logs.
- **`unsafe`** is a tiny, documented, well-tested core behind a safe API.
