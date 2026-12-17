---
title: "Python Closures, Decorators, Generators and itertools"
summary: "Master the functional side of Python: scope and closures, decorators with arguments and functools.wraps, lazy generators and yield from, itertools, contextlib, and typed generics, with practical examples."
level: Intermediate
tags: [languages, python, closures, decorators, generators, itertools, contextlib, typing]
---

## The big idea

In Python, **functions are objects**. You can pass them around, return them and store them. That single fact powers closures, decorators, callbacks and lazy pipelines.

## Scope and closures

Python resolves names by **LEGB**: **L**ocal → **E**nclosing → **G**lobal → **B**uilt-in.

```python
def make_counter():
    count = 0                       # lives in the enclosing scope
    def increment():
        nonlocal count              # without this, "count += 1" would create a new local
        count += 1
        return count
    return increment                # returns the inner function plus its remembered 'count'

c = make_counter()
c(); c()          # 1, 2
```

A **closure** is a function that **remembers variables from where it was created**, even after the outer function has returned.

> ⚠️ **Late binding gotcha:** `[lambda: i for i in range(3)]` all return `2`, because they look up `i` when *called*. Fix with a default argument: `lambda i=i: i`.

## Functions as values

```python
def apply(fn, values):
    return [fn(v) for v in values]

apply(str.upper, ["a", "b"])                      # ['A', 'B']
sorted(users, key=lambda u: (u.age, u.name))      # function as an argument

from functools import partial
int_from_binary = partial(int, base=2)            # pre-fill arguments
int_from_binary("1010")                           # 10
```

## Decorators

A **decorator** takes a function and returns a (usually wrapped) function. `@decorator` is just shorthand for `fn = decorator(fn)`.

```python
import functools, time

def timed(fn):
    @functools.wraps(fn)                  # keep fn.__name__, __doc__, signature info
    def wrapper(*args, **kwargs):
        start = time.perf_counter()
        try:
            return fn(*args, **kwargs)
        finally:
            print(f"{fn.__name__} took {time.perf_counter() - start:.4f}s")
    return wrapper

@timed
def slow_sum(n):
    return sum(range(n))
```

Always use `functools.wraps`; otherwise debuggers, docs and frameworks see the name `wrapper`.

### Decorators with arguments (a factory)

```python
def retry(times=3, delay=0.5, exceptions=(Exception,)):
    def decorator(fn):
        @functools.wraps(fn)
        def wrapper(*args, **kwargs):
            for attempt in range(1, times + 1):
                try:
                    return fn(*args, **kwargs)
                except exceptions as exc:
                    if attempt == times:
                        raise
                    time.sleep(delay * attempt)      # simple backoff
        return wrapper
    return decorator

@retry(times=5, exceptions=(ConnectionError, TimeoutError))
def fetch_profile(user_id): ...
```

Three layers: `retry(...)` returns `decorator`, which returns `wrapper`.

### Real-world decorator uses

| Use | Example |
| --- | --- |
| **Caching** | `@functools.cache`, `@functools.lru_cache(maxsize=1024)` |
| **Auth / permissions** | Django's `@login_required`, Flask's `@jwt_required` |
| **Routing** | `@app.get("/users")` in FastAPI |
| **Logging, timing, metrics** | The `@timed` above |
| **Validation** | Check arguments before running |
| **Registration** | Add the function to a registry |

```python
@functools.lru_cache(maxsize=None)
def fib(n):                       # memoised: O(n) instead of O(2^n)
    return n if n < 2 else fib(n - 1) + fib(n - 2)
```

### Class-based decorator and stacking

```python
class CountCalls:
    def __init__(self, fn):
        functools.update_wrapper(self, fn)
        self.fn, self.calls = fn, 0
    def __call__(self, *a, **kw):
        self.calls += 1
        return self.fn(*a, **kw)

@timed          # applied last (outermost)
@CountCalls     # applied first
def work(): ...
```

Stacked decorators apply **bottom-up**: `@a @b def f` means `f = a(b(f))`.

## Generators: lazy sequences

A function containing `yield` returns a **generator**. It produces values **one at a time**, pausing between them, so memory use stays small.

```python
def read_large_file(path):
    with open(path) as f:
        for line in f:
            yield line.rstrip("\n")           # never loads the whole file

def grep(lines, word):
    return (ln for ln in lines if word in ln)  # generator expression: lazy too

errors = grep(read_large_file("app.log"), "ERROR")   # nothing has run yet
first_ten = [next(errors) for _ in range(10)]       # work happens on demand
```

```mermaid
flowchart LR
    F["📄 file lines<br/>(generator)"] --> G["🔍 filter ERROR<br/>(generator)"] --> P["✂️ parse<br/>(generator)"] --> S["💾 sink"]
```

Each item flows through the whole pipeline before the next is read: **constant memory**, even for a 50 GB log.

### `yield from`, `send` and infinite streams

```python
def flatten(nested):
    for item in nested:
        if isinstance(item, list):
            yield from flatten(item)         # delegate to a sub-generator
        else:
            yield item

list(flatten([1, [2, [3, 4]], 5]))           # [1, 2, 3, 4, 5]

def naturals():
    n = 0
    while True:                              # infinite is fine: it's lazy
        yield n
        n += 1
```

A generator is **single-use**. Once exhausted, create a new one.

## itertools: the lazy toolbox

```python
from itertools import islice, chain, groupby, product, combinations, accumulate, batched

list(islice(naturals(), 5))                       # [0,1,2,3,4]
list(chain([1, 2], [3], [4, 5]))                  # concatenate iterables
list(product("AB", [1, 2]))                       # [('A',1),('A',2),('B',1),('B',2)]
list(combinations("ABC", 2))                      # AB AC BC
list(accumulate([1, 2, 3, 4]))                    # running total [1,3,6,10]
list(batched(range(7), 3))                        # (0,1,2) (3,4,5) (6,)  (Python 3.12+)

# groupby needs SORTED input
for city, rows in groupby(sorted(users, key=lambda u: u.city), key=lambda u: u.city):
    print(city, len(list(rows)))
```

## Custom iterators

```python
class Countdown:
    def __init__(self, start): self.n = start
    def __iter__(self): return self          # the iterator is itself
    def __next__(self):
        if self.n <= 0:
            raise StopIteration
        self.n -= 1
        return self.n + 1
```

`for x in obj` calls `iter(obj)` then repeatedly `next(...)` until `StopIteration`. Generators are the easy way to write these.

## contextlib: context managers without classes

```python
from contextlib import contextmanager, suppress, ExitStack

@contextmanager
def temp_directory():
    import tempfile, shutil
    path = tempfile.mkdtemp()
    try:
        yield path                           # the 'with' body runs here
    finally:
        shutil.rmtree(path)                  # always cleans up

with temp_directory() as d: ...

with suppress(FileNotFoundError):            # ignore one specific error
    os.remove("maybe.txt")
```

## Typed generics and callables

```python
from collections.abc import Callable, Iterable, Iterator
from typing import TypeVar, ParamSpec

T = TypeVar("T")
P = ParamSpec("P")

def first(items: Iterable[T], default: T) -> T:
    return next(iter(items), default)

def logged(fn: Callable[P, T]) -> Callable[P, T]:      # keeps the wrapped signature for type checkers
    @functools.wraps(fn)
    def wrapper(*args: P.args, **kwargs: P.kwargs) -> T:
        print("calling", fn.__name__)
        return fn(*args, **kwargs)
    return wrapper

# Python 3.12+ also allows:  def first[T](items: Iterable[T], default: T) -> T: ...
```

## Common mistakes

| Mistake | Fix |
| --- | --- |
| Forgetting `functools.wraps` | Always add it |
| Reusing an exhausted generator | Recreate it or `list()` it once |
| Building a giant list when a generator would do | Use `( ... )` or `yield` |
| Mutating a variable from an outer scope without `nonlocal` | Declare `nonlocal` |
| `groupby` on unsorted data | Sort by the same key first |
| `lru_cache` on methods holding big `self` objects | Cache module-level functions or use `cached_property` |

## Key takeaways

- **Closures** remember their enclosing variables; use `nonlocal` to rebind them.
- A **decorator** wraps a function; use `functools.wraps`, and three layers when it takes arguments.
- **Generators** are lazy, single-use and memory-friendly; chain them into pipelines.
- **itertools** and **contextlib** remove a lot of boilerplate.
- Use `ParamSpec` and `TypeVar` so decorators stay type-safe.
