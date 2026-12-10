---
title: "Rust Error Handling, Collections and Iterators in Depth"
summary: "Handle failure properly with Result, the ? operator, thiserror and anyhow, and process data with Vec, HashMap, HashSet, BTreeMap, VecDeque, strings and iterator adapters: map, filter, fold, collect, zip, windows and chunks."
level: Intermediate
tags: [languages, rust, errors, thiserror, anyhow, collections, hashmap, iterators]
---

## Part 1: Error handling

### The big idea

Rust has **no exceptions**. A function that can fail says so in its return type, `Result<T, E>`, and the caller **must** deal with it. Failures are visible in signatures instead of hidden in surprise stack traces.

| Situation | Tool |
| --- | --- |
| Might be absent, not an error | `Option<T>` |
| Might fail, caller should decide | `Result<T, E>` |
| Bug / impossible state / tests | `panic!`, `unwrap()`, `expect()`, `assert!` |

### The `?` operator

```rust
use std::fs;
use std::num::ParseIntError;

fn read_port(path: &str) -> Result<u16, Box<dyn std::error::Error>> {
    let text = fs::read_to_string(path)?;          // on Err: return early, converting the error
    let port = text.trim().parse::<u16>()?;        // different error type, same `?`
    Ok(port)
}
```

`expr?` means: *if Ok, unwrap; if Err, convert it with `From` and return it.* It works on `Option` too (returns `None` early).

### Result combinators

```rust
let n: i32 = "42".parse().unwrap_or(0);                       // default on error
let n = "x".parse::<i32>().unwrap_or_else(|_| compute_default());
let doubled = "21".parse::<i32>().map(|n| n * 2);             // Result<i32, _>
let msg = "x".parse::<i32>().map_err(|e| format!("bad number: {e}"));   // change the error type
let id = find_user(5).ok_or(AppError::NotFound)?;             // Option → Result
let first = items.first().copied().unwrap_or_default();
let chained = parse(a).and_then(|x| validate(x));             // flat-map on success

// Collect a list of Results into ONE Result: stops at the first Err
let nums: Result<Vec<i32>, _> = ["1", "2", "x"].iter().map(|s| s.parse::<i32>()).collect();
```

### `unwrap` and `expect`: when allowed

```rust
let cfg = Config::from_env().expect("DATABASE_URL must be set");   // startup invariant: crash with a clear message
// In tests, examples and prototypes: fine.
// In library code and request handlers: avoid. Return the error.
```

### Libraries: `thiserror`; applications: `anyhow`

```toml
[dependencies]
thiserror = "2"
anyhow = "1"
```

```rust
// LIBRARY style: a precise error enum callers can match on
use thiserror::Error;

#[derive(Debug, Error)]
pub enum OrderError {
    #[error("order {0} not found")]
    NotFound(u64),
    #[error("insufficient stock for {sku}: wanted {wanted}, have {have}")]
    OutOfStock { sku: String, wanted: u32, have: u32 },
    #[error("database error")]
    Db(#[from] sqlx::Error),                 // #[from] generates From, so `?` converts automatically
    #[error(transparent)]
    Other(#[from] anyhow::Error),
}
```

```rust
// APPLICATION style: just bubble up with context
use anyhow::{Context, Result};

fn load_config(path: &str) -> Result<Config> {
    let text = std::fs::read_to_string(path)
        .with_context(|| format!("reading config file {path}"))?;
    let cfg: Config = toml::from_str(&text).context("parsing config")?;
    anyhow::ensure!(cfg.port != 0, "port must not be 0");
    Ok(cfg)
}

fn main() -> Result<()> {
    let cfg = load_config("app.toml")?;     // an Err prints: "Error: reading config file app.toml\n\nCaused by: No such file…"
    run(cfg)
}
```

| | `thiserror` | `anyhow` |
| --- | --- | --- |
| **For** | Libraries, domain layers | Binaries, CLI tools, top-level glue |
| **Error type** | Your own enum | One opaque `anyhow::Error` |
| **Caller can match variants?** | ✅ | ❌ (can downcast) |
| **Context chain** | Manual | `.context()` built-in |

### HTTP mapping example

```rust
impl IntoResponse for OrderError {              // axum: turn domain errors into responses in ONE place
    fn into_response(self) -> Response {
        let status = match &self {
            OrderError::NotFound(_) => StatusCode::NOT_FOUND,
            OrderError::OutOfStock { .. } => StatusCode::CONFLICT,
            _ => StatusCode::INTERNAL_SERVER_ERROR,
        };
        (status, self.to_string()).into_response()
    }
}
```

## Part 2: Collections

| Type | What | Pick it when |
| --- | --- | --- |
| `Vec<T>` | Growable array | Default sequence |
| `VecDeque<T>` | Ring buffer | Queue / double-ended push and pop |
| `HashMap<K, V>` | Hash table | Fast key lookup (unordered) |
| `BTreeMap<K, V>` | Sorted map | Ordered iteration, range queries |
| `HashSet<T>` / `BTreeSet<T>` | Unique values | Membership, dedupe, set maths |
| `BinaryHeap<T>` | Max-heap | Priority queue |
| `String` / `&str` | UTF-8 text | Always valid UTF-8 |

### Vec

```rust
let mut v = vec![3, 1, 4];
v.push(1);
v.extend([5, 9]);
v.sort();                       // in place; sort_by_key(|x| ...) / sort_by(|a, b| b.cmp(a))
v.dedup();                      // remove consecutive duplicates (sort first)
v.retain(|x| *x > 1);           // keep matching
let last = v.pop();             // Option<T>
let second = v.get(1);          // Option<&T>: no panic. v[1] panics when out of range
for x in &v { println!("{x}"); }          // borrow
for x in &mut v { *x += 1; }              // mutate
let slice: &[i32] = &v[1..3];
```

### HashMap and the entry API

```rust
use std::collections::HashMap;

let mut stock: HashMap<String, u32> = HashMap::new();
stock.insert("apple".into(), 5);

*stock.entry("apple".into()).or_insert(0) += 3;           // insert if missing, then update in place
stock.entry("pear".into()).or_default();                   // 0

if let Some(n) = stock.get("apple") { println!("{n}"); }
stock.remove("pear");

// Word frequency
let mut freq: HashMap<&str, usize> = HashMap::new();
for w in text.split_whitespace() {
    *freq.entry(w).or_insert(0) += 1;
}

// Group by key
let mut by_city: HashMap<String, Vec<User>> = HashMap::new();
for u in users { by_city.entry(u.city.clone()).or_default().push(u); }
```

Iteration order of `HashMap` is **random**. Use `BTreeMap` (sorted) or sort the keys when order matters. Keys need `Eq + Hash` (derive them).

### Sets

```rust
use std::collections::HashSet;
let a: HashSet<_> = [1, 2, 3].into_iter().collect();
let b: HashSet<_> = [2, 3, 4].into_iter().collect();
let common: HashSet<_> = a.intersection(&b).copied().collect();   // {2, 3}
let all: HashSet<_> = a.union(&b).copied().collect();
```

### Strings

```rust
let s = String::from("héllo wörld");
s.len();                  // BYTES (not characters!)
s.chars().count();        // characters (Unicode scalar values)
s.to_uppercase();
s.contains("wör");
s.split(' ').collect::<Vec<_>>();
s.trim().replace("l", "L");
let owned: String = format!("{}-{}", "a", 1);
// &s[0..2] slices BYTES and panics if it cuts a character in half: use .char_indices() or .get(0..2)
```

## Part 3: Iterators in depth

Iterators are **lazy**: nothing runs until a *consumer* (`collect`, `sum`, `for`, `count`...) pulls values. They compile down to loops as fast as hand-written ones ("zero-cost abstraction").

```mermaid
flowchart LR
    S["source<br/>.iter()"] --> A["adapter<br/>.filter()"] --> B["adapter<br/>.map()"] --> C["consumer<br/>.collect()"]
```

### Three ways to iterate

| Call | Yields | Collection afterwards |
| --- | --- | --- |
| `.iter()` | `&T` | Still usable |
| `.iter_mut()` | `&mut T` | Still usable |
| `.into_iter()` | `T` (owned) | **Moved** |

### Adapters (lazy)

```rust
let orders = vec![("a", 120), ("b", 40), ("a", 300), ("c", 75)];

let big_total: i32 = orders.iter()
    .filter(|(_, cents)| *cents > 50)
    .map(|(_, cents)| cents)
    .sum();                                           // 495

let names: Vec<String> = orders.iter().map(|(n, _)| n.to_string()).collect();

// enumerate, zip, chain, take, skip, rev, step_by, flat_map, filter_map, take_while, skip_while, inspect
for (i, (name, _)) in orders.iter().enumerate() { println!("{i}: {name}"); }
let pairs: Vec<_> = names.iter().zip(1..).collect();
let digits: Vec<u32> = ["1", "x", "3"].iter().filter_map(|s| s.parse().ok()).collect();   // skips failures
let flat: Vec<char> = vec!["ab", "cd"].iter().flat_map(|s| s.chars()).collect();
let windows: Vec<i32> = [1, 2, 4, 7].windows(2).map(|w| w[1] - w[0]).collect();           // diffs
let batches: Vec<&[i32]> = [1, 2, 3, 4, 5].chunks(2).collect();                           // [1,2] [3,4] [5]
```

### Consumers

```rust
let total: i32 = v.iter().sum();
let max = v.iter().max();                          // Option<&i32>
let best = users.iter().max_by_key(|u| u.score);
let any_neg = v.iter().any(|x| *x < 0);
let all_pos = v.iter().all(|x| *x > 0);
let first_even = v.iter().find(|x| *x % 2 == 0);
let pos = v.iter().position(|x| *x == 9);
let count = v.iter().filter(|x| **x > 3).count();
let (even, odd): (Vec<i32>, Vec<i32>) = v.iter().partition(|x| *x % 2 == 0);
let product = v.iter().fold(1, |acc, x| acc * x);   // general-purpose reduce
```

### `collect` into anything

```rust
let v: Vec<_> = iter.collect();
let s: String = chars.collect();
let m: HashMap<_, _> = pairs.into_iter().collect();
let set: HashSet<_> = iter.collect();
let r: Result<Vec<_>, _> = results.into_iter().collect();   // all Ok or the first Err
let o: Option<Vec<_>> = options.into_iter().collect();       // all Some or None
```

### Your own iterator

```rust
struct Fib { a: u64, b: u64 }
impl Iterator for Fib {
    type Item = u64;
    fn next(&mut self) -> Option<u64> {
        let out = self.a;
        (self.a, self.b) = (self.b, self.a + self.b);
        Some(out)
    }
}
let first: Vec<u64> = Fib { a: 0, b: 1 }.take(10).collect();   // 0 1 1 2 3 5 8 13 21 34
```

### Parallel iterators (rayon)

```rust
use rayon::prelude::*;
let sum: u64 = (1..=10_000_000u64).into_par_iter().map(|n| n * n % 7).sum();   // one word change: .iter() → .par_iter()
```

## Common mistakes

| Mistake | Fix |
| --- | --- |
| `.unwrap()` in request handlers | Return `Result`, map to HTTP errors |
| `Box<dyn Error>` in a library API | A `thiserror` enum |
| Losing context (`map_err(\|_\| ...)` dropping the cause) | `.context()` or `#[from]` / `#[source]` |
| Indexing `v[i]` on untrusted input | `.get(i)` |
| Depending on `HashMap` order | `BTreeMap` or sort keys |
| `s.len()` as character count | `s.chars().count()` |
| Collecting into a `Vec` just to loop once | Keep it an iterator |
| Calling `.clone()` to quiet the borrow checker in loops | Restructure or use `iter()` and references |

## Key takeaways

- Failures are values: **`Result` plus `?`**; never swallow them silently.
- **`thiserror`** for typed library errors, **`anyhow`** for applications; add `.context()`.
- Know your collections: **`Vec`, `HashMap` (entry API), `BTreeMap`, `HashSet`, `VecDeque`**.
- **Iterator chains** are lazy, expressive and fast; end them with a **consumer**.
- `collect()` can build collections, `String`, and a single `Result` or `Option`.
