---
title: "Rust Traits, Generics and Lifetimes in Depth"
summary: "Write reusable Rust: traits and default methods, generics with bounds and where clauses, trait objects vs generics, associated types, operator overloading, standard conversion traits, impl Trait, lifetime annotations and common patterns."
level: Advanced
tags: [languages, rust, traits, generics, lifetimes, dyn, impl-trait, conversions]
---

## The big idea

A **trait** says *"anything that can do X"*; **generics** let one function work for *every* type that can. Together they give you abstraction **without runtime cost**: the compiler writes a specialised copy for each concrete type (*monomorphisation*), so `Vec<i32>` is as fast as hand-written code.

> 🔌 A trait is a **plug standard** (USB-C). Any device with the right plug works with any charger that accepts that plug, and the compiler checks the fit before you run anything.

## Defining and implementing traits

```rust
trait Shape {
    fn area(&self) -> f64;                          // required
    fn name(&self) -> String { "shape".to_string() } // default method (overridable)
    fn describe(&self) -> String {
        format!("{} with area {:.2}", self.name(), self.area())   // default can call required methods
    }
}

struct Circle { r: f64 }
struct Rect { w: f64, h: f64 }

impl Shape for Circle {
    fn area(&self) -> f64 { std::f64::consts::PI * self.r * self.r }
    fn name(&self) -> String { "circle".into() }
}
impl Shape for Rect {
    fn area(&self) -> f64 { self.w * self.h }
}
```

**Orphan rule:** you can implement a trait for a type only if **your crate owns the trait or the type**. This prevents two crates from fighting over the same implementation.

## Generics and trait bounds

```rust
// "T can be any type that implements Shape"
fn print_area<T: Shape>(item: &T) {
    println!("{}", item.describe());
}

// Multiple bounds, and the cleaner where-clause form
fn largest<T>(items: &[T]) -> Option<&T>
where
    T: PartialOrd,
{
    let mut it = items.iter();
    let mut best = it.next()?;
    for x in it {
        if x > best { best = x; }
    }
    Some(best)
}

fn summarise<T>(items: &[T]) -> String
where
    T: std::fmt::Display + Clone,
{
    items.iter().map(|i| i.to_string()).collect::<Vec<_>>().join(", ")
}
```

Generic structs and impls:

```rust
struct Stack<T> { items: Vec<T> }

impl<T> Stack<T> {
    fn new() -> Self { Stack { items: Vec::new() } }
    fn push(&mut self, x: T) { self.items.push(x); }
    fn pop(&mut self) -> Option<T> { self.items.pop() }
}

impl<T: std::fmt::Debug> Stack<T> {           // methods only when T is Debug
    fn dump(&self) { println!("{:?}", self.items); }
}
```

### Const generics

```rust
struct Matrix<const R: usize, const C: usize> { data: [[f64; C]; R] }
fn first_n<const N: usize>(v: &[i32]) -> [i32; N] { v[..N].try_into().unwrap() }
```

## `impl Trait`: shorthand for simple cases

```rust
fn show(x: impl std::fmt::Display) { println!("{x}"); }           // argument position ≈ generic

fn evens(limit: u32) -> impl Iterator<Item = u32> {                // return position: hides the concrete type
    (0..limit).filter(|n| n % 2 == 0)
}
```

Returning `impl Iterator` is the idiomatic way to return closures and iterator chains without naming their enormous types.

## Static vs dynamic dispatch: generics vs `dyn Trait`

```rust
// Static dispatch: compiled per type, inlined, fastest; binary grows
fn total_area<T: Shape>(shapes: &[T]) -> f64 { shapes.iter().map(|s| s.area()).sum() }

// Dynamic dispatch: one function, vtable lookup; allows MIXED types in one collection
fn total_area_dyn(shapes: &[Box<dyn Shape>]) -> f64 { shapes.iter().map(|s| s.area()).sum() }

let shapes: Vec<Box<dyn Shape>> = vec![Box::new(Circle { r: 1.0 }), Box::new(Rect { w: 2.0, h: 3.0 })];
```

| | Generics (`T: Trait`) | Trait objects (`dyn Trait`) |
| --- | --- | --- |
| **Dispatch** | Static (compile time) | Dynamic (vtable, small cost) |
| **Mixed types in one `Vec`** | ❌ One concrete type | ✅ |
| **Code size** | Larger (one copy per type) | Smaller |
| **Performance** | Fastest, inlinable | Tiny indirection |
| **Needs object safety** | No | Yes: no generic methods, no `Self` return |
| **Use for** | Hot paths, libraries | Plug-ins, heterogeneous collections, `Box<dyn Error>` |

## Associated types

```rust
trait Container {
    type Item;                                    // chosen by the implementor
    fn get(&self, i: usize) -> Option<&Self::Item>;
    fn first(&self) -> Option<&Self::Item> { self.get(0) }
}

impl Container for Vec<String> {
    type Item = String;
    fn get(&self, i: usize) -> Option<&String> { <[String]>::get(self, i) }
}
```

`Iterator` is the famous example: `type Item;` plus `fn next(&mut self) -> Option<Self::Item>`. Use an **associated type** when there's one natural choice per implementor, and a **generic parameter** (`trait From<T>`) when a type can implement the trait several ways.

## Operator overloading and standard traits

```rust
use std::ops::{Add, Mul, Index};
use std::fmt;

#[derive(Debug, Clone, Copy, PartialEq)]
struct Vec2 { x: f64, y: f64 }

impl Add for Vec2 {
    type Output = Vec2;
    fn add(self, o: Vec2) -> Vec2 { Vec2 { x: self.x + o.x, y: self.y + o.y } }
}
impl Mul<f64> for Vec2 {
    type Output = Vec2;
    fn mul(self, k: f64) -> Vec2 { Vec2 { x: self.x * k, y: self.y * k } }
}
impl fmt::Display for Vec2 {
    fn fmt(&self, f: &mut fmt::Formatter) -> fmt::Result { write!(f, "({}, {})", self.x, self.y) }
}

let v = Vec2 { x: 1.0, y: 2.0 } + Vec2 { x: 3.0, y: 4.0 } * 2.0;     // operators just call trait methods
println!("{v}");
```

### Conversion traits

| Trait | Purpose | Example |
| --- | --- | --- |
| `From<T>` / `Into<T>` | Infallible conversion (implement `From`, get `Into` free) | `String::from("x")`, `let s: String = "x".into()` |
| `TryFrom<T>` / `TryInto<T>` | Conversion that can fail | `u8::try_from(300)` → `Err` |
| `FromStr` | Parse from text | `"42".parse::<i32>()` |
| `AsRef<T>` | Cheap reference conversion for flexible args | `fn open<P: AsRef<Path>>(p: P)` |
| `Deref` | Smart-pointer auto-deref | `Box<T>`, `String` → `&str` |
| `Display` / `Debug` | `{}` / `{:?}` formatting | |
| `Default` | Zero-ish default value | |
| `Drop` | Cleanup on scope exit | |
| `Iterator` / `IntoIterator` | `for` loops | |

```rust
impl From<std::num::ParseIntError> for AppError {         // makes `?` convert errors automatically
    fn from(e: std::num::ParseIntError) -> Self { AppError::BadNumber(e.to_string()) }
}

fn greet(name: impl Into<String>) { let name: String = name.into(); println!("hi {name}"); }
greet("Asha");  greet(String::from("Raj"));               // accepts both
```

## Blanket implementations and supertraits

```rust
trait Loud { fn shout(&self) -> String; }
impl<T: std::fmt::Display> Loud for T {                   // every Display type gets .shout()
    fn shout(&self) -> String { self.to_string().to_uppercase() + "!" }
}
"hello".shout();   // "HELLO!"   42.shout() → "42!"

trait Entity: std::fmt::Debug + Send {                    // supertrait: implementors must also be Debug + Send
    fn id(&self) -> u64;
}
```

## Closures as trait bounds

```rust
fn apply<F: Fn(i32) -> i32>(f: F, x: i32) -> i32 { f(x) }

fn make_adder(n: i32) -> impl Fn(i32) -> i32 { move |x| x + n }       // `move` captures n by value

fn make_boxed(kind: &str) -> Box<dyn Fn(i32) -> i32> {                 // different closures → Box<dyn>
    match kind { "double" => Box::new(|x| x * 2), _ => Box::new(|x| x) }
}
```

| Trait | Closure may... |
| --- | --- |
| `Fn` | Only read captured data; callable many times |
| `FnMut` | Mutate captured data |
| `FnOnce` | Consume captured data; callable once |

Accept the **weakest** bound you can (`FnOnce` is the most permissive for callers).

## Lifetimes, in practice

(Fundamentals are in the ownership lesson.) Lifetimes appear when a function or struct **returns or stores references**.

```rust
// The result lives no longer than the shorter-lived input
fn longest<'a>(a: &'a str, b: &'a str) -> &'a str {
    if a.len() >= b.len() { a } else { b }
}

// A struct that BORROWS data must say how long
struct Parser<'src> {
    input: &'src str,
    pos: usize,
}

impl<'src> Parser<'src> {
    fn next_word(&mut self) -> Option<&'src str> {          // returned slice lives as long as the INPUT, not &mut self
        let rest = &self.input[self.pos..];
        let rest = rest.trim_start();
        if rest.is_empty() { return None; }
        let end = rest.find(' ').unwrap_or(rest.len());
        let word = &rest[..end];
        self.pos = self.input.len() - rest.len() + end;
        Some(word)
    }
}
```

| Rule | Detail |
| --- | --- |
| **Elision** | `fn first(s: &str) -> &str` needs no annotation; one input lifetime flows to the output |
| **`'static`** | Lives for the whole program: string literals, or owned values (`T: 'static` usually means "owns its data") |
| **Struct holding `&`** | Needs `<'a>`. If it's painful, **own the data** (`String`, `Arc`) instead |
| **Fighting the checker?** | Clone, restructure to return owned data, or use indices instead of references |

## Common mistakes

| Mistake | Fix |
| --- | --- |
| `dyn Trait` on hot paths without need | Generics for static dispatch |
| Reaching for lifetimes on structs by reflex | Store owned data until profiling says otherwise |
| `T: Clone` bounds that aren't needed | Borrow instead |
| Implementing `Into` directly | Implement `From`; you get `Into` free |
| Trait with generic methods used as `dyn` | Not object-safe: split the trait or use generics |
| Over-abstracting early | Write concrete code first; extract a trait at the second use |

## Key takeaways

- **Traits** define behaviour; **generics** with bounds reuse code at **zero runtime cost**.
- Use **`dyn Trait`** only when you need mixed types or smaller binaries.
- **Associated types** for one natural choice; **generic parameters** for many.
- Implement **`From`**, `Display`, `Default`, `Iterator` to make types feel native; `?` and `.into()` then just work.
- **Lifetimes** describe borrows; when they get hard, own the data.
