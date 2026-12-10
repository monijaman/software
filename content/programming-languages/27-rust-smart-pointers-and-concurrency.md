---
title: "Rust Smart Pointers and Fearless Concurrency in Depth"
summary: "Heap and shared ownership with Box, Rc, Arc, Cell, RefCell and Weak; threads, scoped threads, channels, Mutex and RwLock, atomics, Send and Sync; plus avoiding deadlocks and choosing between shared state and message passing."
level: Advanced
tags: [languages, rust, box, rc, arc, mutex, channels, threads, send-sync]
---

## Part 1: Smart pointers

### The big idea

A **smart pointer** is a value that owns data elsewhere (usually the heap) and adds behaviour: cleanup on drop, shared ownership, runtime borrow checking. They implement `Deref` (use them like a reference) and `Drop` (automatic cleanup).

```mermaid
flowchart TB
    Q{"Who owns the data?"} -->|"exactly one owner, on the heap"| B["📦 Box&lt;T&gt;"]
    Q -->|"several owners, ONE thread"| RC["🔗 Rc&lt;T&gt;"]
    Q -->|"several owners, MANY threads"| ARC["🔗🔒 Arc&lt;T&gt;"]
    RC --> M1{"Need to mutate?"} -->|yes| RF["Rc&lt;RefCell&lt;T&gt;&gt;"]
    ARC --> M2{"Need to mutate?"} -->|yes| MX["Arc&lt;Mutex&lt;T&gt;&gt;<br/>or Arc&lt;RwLock&lt;T&gt;&gt;"]
```

| Pointer | Ownership | Thread-safe? | Mutation |
| --- | --- | --- | --- |
| `Box<T>` | One owner | If `T` is | Normal (`mut`) |
| `Rc<T>` | Shared, reference-counted | ❌ | Not by itself |
| `Arc<T>` | Shared, atomically counted | ✅ | Not by itself |
| `Cell<T>` | Single thread, `Copy`-like | ❌ | Replace the whole value through `&` |
| `RefCell<T>` | Single thread | ❌ | **Borrow rules checked at runtime** |
| `Mutex<T>` / `RwLock<T>` | Wraps data for threads | ✅ | One writer (or many readers) at a time |
| `Weak<T>` | Non-owning pointer to an `Rc`/`Arc` | Same as parent | Avoids reference cycles |

### Box: heap allocation and recursive types

```rust
// A recursive type needs indirection: the compiler must know the size
enum List {
    Cons(i32, Box<List>),
    Nil,
}
use List::{Cons, Nil};
let list = Cons(1, Box::new(Cons(2, Box::new(Nil))));

// Trait objects live behind a pointer
let handlers: Vec<Box<dyn Fn(&str) -> String>> = vec![Box::new(|s| s.to_uppercase()), Box::new(|s| s.repeat(2))];

// Move a large value to the heap cheaply
let big = Box::new([0u8; 1_000_000]);
```

### Rc and RefCell: shared, mutable, single-threaded

```rust
use std::rc::Rc;
use std::cell::RefCell;

#[derive(Debug)]
struct Node { value: i32, children: RefCell<Vec<Rc<Node>>> }

let leaf = Rc::new(Node { value: 3, children: RefCell::new(vec![]) });
let branch = Rc::new(Node { value: 5, children: RefCell::new(vec![Rc::clone(&leaf)]) });   // Rc::clone is cheap: count += 1

println!("leaf owners: {}", Rc::strong_count(&leaf));       // 2

let shared = Rc::new(RefCell::new(vec![1, 2]));
let other = Rc::clone(&shared);
other.borrow_mut().push(3);                                 // runtime-checked mutable borrow
println!("{:?}", shared.borrow());                          // [1, 2, 3]
```

`RefCell` moves the borrow rules from compile time to **run time**: two simultaneous `borrow_mut()` calls **panic**. Use it sparingly, typically for graphs, observers and test doubles.

### Weak: breaking reference cycles

```rust
use std::rc::{Rc, Weak};

struct TreeNode {
    value: i32,
    parent: RefCell<Weak<TreeNode>>,          // child → parent is weak: doesn't keep the parent alive
    children: RefCell<Vec<Rc<TreeNode>>>,     // parent → children is strong
}
// let p = child.parent.borrow().upgrade();   // Option<Rc<TreeNode>>: None if the parent was dropped
```

Two `Rc`s pointing at each other **leak** forever (counts never reach 0). Make the back-reference `Weak`.

## Part 2: Concurrency

### The big idea

Most languages let you write a data race and discover it in production at 3 a.m. Rust's **ownership and type system make data races compile errors**. The same rules that stop memory bugs stop thread bugs.

### Threads and `move` closures

```rust
use std::thread;

let data = vec![1, 2, 3];
let handle = thread::spawn(move || {               // `move`: the thread takes ownership of `data`
    println!("{:?}", data);
    data.iter().sum::<i32>()
});
let total = handle.join().unwrap();                 // wait; Err if the thread panicked
```

### Scoped threads: borrow instead of move

```rust
let mut nums = vec![1, 2, 3, 4, 5, 6];
let (left, right) = nums.split_at_mut(3);

thread::scope(|s| {
    s.spawn(|| left.iter_mut().for_each(|x| *x *= 2));     // borrows allowed: scope guarantees threads end first
    s.spawn(|| right.iter_mut().for_each(|x| *x *= 3));
});                                                          // all joined here
```

### Message passing with channels

> "Do not communicate by sharing memory; share memory by communicating."

```rust
use std::sync::mpsc;                                // multi-producer, single-consumer

let (tx, rx) = mpsc::channel::<String>();

for id in 0..3 {
    let tx = tx.clone();                            // each producer gets its own sender
    thread::spawn(move || {
        tx.send(format!("worker {id} done")).unwrap();
    });
}
drop(tx);                                           // close our copy so the receiver loop can end

for msg in rx {                                     // iterates until all senders are dropped
    println!("{msg}");
}
```

For bounded queues and multi-consumer use `std::sync::mpsc::sync_channel`, or the `crossbeam-channel` / `flume` crates.

### Shared state: `Arc<Mutex<T>>`

```rust
use std::sync::{Arc, Mutex};

let counter = Arc::new(Mutex::new(0));
let mut handles = vec![];

for _ in 0..8 {
    let counter = Arc::clone(&counter);
    handles.push(thread::spawn(move || {
        for _ in 0..1000 {
            let mut guard = counter.lock().unwrap();     // blocks until acquired
            *guard += 1;
        }                                                // guard dropped → lock released
    }));
}
for h in handles { h.join().unwrap(); }
println!("{}", *counter.lock().unwrap());                // 8000, always
```

The data **lives inside** the `Mutex`; you can only reach it through the lock guard. You *cannot* forget to lock.

### RwLock and atomics

```rust
use std::sync::RwLock;
let config = Arc::new(RwLock::new(Config::default()));
let r = config.read().unwrap();                  // many readers at once
// let mut w = config.write().unwrap();           // one exclusive writer

use std::sync::atomic::{AtomicUsize, Ordering};
static REQUESTS: AtomicUsize = AtomicUsize::new(0);
REQUESTS.fetch_add(1, Ordering::Relaxed);        // lock-free counter
```

| Need | Use |
| --- | --- |
| A counter or flag | `Atomic*` |
| Mostly reads, rare writes | `RwLock` |
| General shared mutable state | `Mutex` (consider `parking_lot::Mutex`) |
| Pass ownership between threads | Channels |
| One-time global init | `OnceLock`, `LazyLock` |

### `Send` and `Sync`: how the compiler knows

| Marker trait | Means | Examples |
| --- | --- | --- |
| `Send` | Safe to **move** to another thread | Most types. `Rc<T>` is **not** `Send` |
| `Sync` | Safe to **share** (`&T`) between threads | `Mutex<T>`, atomics. `RefCell<T>` is **not** `Sync` |

```rust
let rc = Rc::new(5);
thread::spawn(move || println!("{rc}"));
// ❌ error: `Rc<i32>` cannot be sent between threads safely
```

The compiler derives these automatically, so using `Rc` across threads is a **compile error**, not a race. Swap in `Arc`.

### Deadlocks and good habits

Rust prevents data races, **not deadlocks**.

```rust
// Thread 1: lock(a) then lock(b)      Thread 2: lock(b) then lock(a)    → deadlock
```

| Habit | Why |
| --- | --- |
| Always lock in the **same order** | Prevents lock-order inversion |
| Keep critical sections **tiny**; clone data out and release the guard | Less contention |
| **Never hold a `std` mutex guard across `.await`** | Can deadlock the async runtime; use `tokio::sync::Mutex` or restructure |
| Prefer **channels** or immutable `Arc<T>` snapshots | Fewer locks to reason about |
| Handle `PoisonError` deliberately | A panic while locked poisons the mutex |

### Data parallelism with rayon

```rust
use rayon::prelude::*;
let words: Vec<String> = load();
let total_len: usize = words.par_iter().map(|w| w.len()).sum();      // work-stealing thread pool
```

### Threads or async?

| | OS threads | async/await (Tokio) |
| --- | --- | --- |
| Best for | CPU-bound work, simple parallelism | Many I/O-bound tasks (sockets, HTTP) |
| Cost per unit | ~MBs of stack | Tiny state machine |
| Blocking calls | Fine | **Must not block the executor**: use `spawn_blocking` |

Mix them: async for I/O, `spawn_blocking` or rayon for CPU-heavy work.

## Common mistakes

| Mistake | Fix |
| --- | --- |
| `Rc` in multi-threaded code | `Arc` |
| `Rc<RefCell<…>>` as the default design | Restructure ownership; use indices or channels |
| Reference cycles with `Rc` | `Weak` for back-references |
| Holding a `Mutex` guard while doing slow work | Copy what you need, drop the guard |
| Forgetting to `drop(tx)` | The receiver loop never ends |
| `unwrap()` on every `lock()` | Fine in most apps, but decide your poisoning policy |
| Spawning a thread per task | Use a pool (rayon, Tokio) |

## Key takeaways

- **`Box`** = one owner on the heap; **`Rc`/`Arc`** = shared ownership; **`RefCell`/`Mutex`** = controlled mutation.
- Single thread → `Rc<RefCell<T>>`; multiple threads → `Arc<Mutex<T>>`. The compiler enforces which is legal.
- **Send** and **Sync** make data races compile errors; deadlocks are still your job.
- Prefer **message passing** and small, short locks.
- Use **threads/rayon for CPU work** and **async for I/O**, and never block the async executor.
