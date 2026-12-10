---
title: "Python Concurrency: asyncio, Threads and Processes"
summary: "Choose the right concurrency model. Understand the GIL, I/O-bound vs CPU-bound work, asyncio tasks and gather, TaskGroup, timeouts, semaphores, thread and process pools, and how to mix them safely."
level: Advanced
tags: [languages, python, asyncio, threading, multiprocessing, gil, concurrency]
---

## The big idea

A chef waiting for water to boil can **chop vegetables meanwhile**. A program waiting for a network reply can **do other work meanwhile**. That's concurrency. Python gives you three tools, and picking the right one is most of the skill:

| Tool | Runs | Best for | Memory |
| --- | --- | --- | --- |
| **asyncio** | One thread, tasks switch at `await` | Thousands of network connections (I/O-bound) | Tiny per task |
| **threading** | Several OS threads (one runs Python at a time) | Blocking I/O in libraries that aren't async | Small |
| **multiprocessing** | Several processes, each with its own interpreter | **CPU-bound** work (number crunching) | Large (separate memory) |

```mermaid
flowchart TB
    Q{What is slow?} -->|"waiting on network, DB, disk"| IO{"Is there an async library?"}
    Q -->|"heavy computation"| CPU["🧮 multiprocessing / ProcessPoolExecutor<br/>(or NumPy, Rust, C extensions)"]
    IO -->|yes| AS["⚡ asyncio"]
    IO -->|no| TH["🧵 threads / ThreadPoolExecutor"]
```

## The GIL in one minute

CPython has a **Global Interpreter Lock**: only **one thread executes Python bytecode at a time**.

- Threads waiting on I/O **release** the GIL, so threads still help with I/O.
- Threads doing CPU work **don't run in parallel**; they just take turns.
- Processes each have their own GIL, so they **do** run in parallel.
- Python 3.13+ offers an optional **free-threaded build** (no GIL), still maturing. Most code today still assumes the GIL.

## asyncio

### Coroutines and the event loop

```python
import asyncio

async def fetch(name: str, delay: float) -> str:
    await asyncio.sleep(delay)            # non-blocking: the loop runs other tasks meanwhile
    return f"{name} done"

async def main():
    result = await fetch("A", 1)          # sequential: waits 1s
    print(result)

asyncio.run(main())                       # create the loop, run main, close the loop
```

`async def` creates a **coroutine function**; calling it returns a coroutine object that does nothing until awaited or scheduled. `await` is the **only** point where other tasks can run, so a blocking call (`time.sleep`, `requests.get`) inside a coroutine **freezes everything**.

### Run things concurrently

```python
async def main():
    # gather: run together, wait for all; results keep input order
    a, b, c = await asyncio.gather(fetch("A", 1), fetch("B", 2), fetch("C", 1.5))
    # total ≈ 2s, not 4.5s
```

| Task | Sequential | Concurrent (`gather`) |
| --- | --- | --- |
| A (1 s) | 0 to 1 | 0 to 1 |
| B (2 s) | 1 to 3 | 0 to 2 |
| C (1.5 s) | 3 to 4.5 | 0 to 1.5 |
| **Total** | **4.5 s** | **2 s** (the slowest task) |

### TaskGroup (Python 3.11+): structured concurrency

```python
async def main():
    async with asyncio.TaskGroup() as tg:
        t1 = tg.create_task(fetch("A", 1))
        t2 = tg.create_task(fetch("B", 2))
    # leaving the block waits for both; if one fails the others are cancelled
    print(t1.result(), t2.result())
```

Prefer `TaskGroup` over bare `create_task`: errors propagate and nothing is left running by accident. Failures arrive as an `ExceptionGroup` (catch with `except*`).

### Timeouts, cancellation and limits

```python
async def call_api():
    try:
        async with asyncio.timeout(3):                 # 3.11+
            return await http_get("https://slow.example")
    except TimeoutError:
        return None

sem = asyncio.Semaphore(10)                            # at most 10 in flight

async def limited_fetch(url):
    async with sem:
        return await http_get(url)

async def crawl(urls):
    return await asyncio.gather(*(limited_fetch(u) for u in urls))
```

Always put a **timeout** on network calls and a **semaphore** around fan-out so you don't overwhelm a server or run out of file descriptors.

### Queues: producer / consumer

```python
async def producer(q: asyncio.Queue):
    for i in range(20):
        await q.put(i)
    await q.put(None)                       # sentinel

async def consumer(q: asyncio.Queue):
    while (item := await q.get()) is not None:
        await process(item)
        q.task_done()
```

A bounded queue (`asyncio.Queue(maxsize=100)`) gives you **backpressure**: producers wait when consumers are slow.

### Calling blocking code from async

```python
async def main():
    data = await asyncio.to_thread(read_big_file, "x.csv")   # runs in a worker thread
```

Use `asyncio.to_thread` for blocking libraries; use a **process pool** (below) for CPU-heavy work. Never call them directly from a coroutine.

### Async libraries

| Need | Library |
| --- | --- |
| HTTP client | `httpx`, `aiohttp` |
| PostgreSQL | `asyncpg`, SQLAlchemy 2 async |
| Redis | `redis.asyncio` |
| Web frameworks | FastAPI, Starlette, Django (async views) |

## Threads

```python
from concurrent.futures import ThreadPoolExecutor, as_completed
import requests

def download(url): return url, requests.get(url, timeout=10).status_code

with ThreadPoolExecutor(max_workers=8) as pool:
    futures = [pool.submit(download, u) for u in urls]
    for fut in as_completed(futures):             # results as each finishes
        print(fut.result())
```

### Race conditions and locks

Threads share memory, so unsynchronised updates break:

```python
import threading

counter = 0
lock = threading.Lock()

def work():
    global counter
    for _ in range(100_000):
        with lock:              # without the lock: lost updates ("counter += 1" isn't atomic)
            counter += 1
```

Prefer **queues** (`queue.Queue`) and immutable data over shared mutable state. Each thread should own its data.

## Processes for CPU-bound work

```python
from concurrent.futures import ProcessPoolExecutor

def is_prime(n: int) -> bool:
    if n < 2: return False
    return all(n % i for i in range(2, int(n ** 0.5) + 1))

if __name__ == "__main__":                       # REQUIRED on Windows/macOS (spawn)
    with ProcessPoolExecutor() as pool:           # defaults to number of CPU cores
        results = list(pool.map(is_prime, range(1_000_000, 1_000_200)))
```

| Note | Why |
| --- | --- |
| Arguments and results are **pickled** | Keep them small and picklable; no lambdas or open sockets |
| Startup has a cost | Use for tasks that run ≥ ~50 ms each; batch tiny ones |
| No shared memory by default | Use `multiprocessing.shared_memory` or pass data, don't mutate shared state |
| Often NumPy/Pandas/Polars already release the GIL | Try vectorising before multiprocessing |

## Combining them

```python
import asyncio
from concurrent.futures import ProcessPoolExecutor

async def main():
    loop = asyncio.get_running_loop()
    with ProcessPoolExecutor() as pool:
        # I/O in async, CPU in processes, without blocking the loop
        images = await download_all(urls)                       # async I/O
        thumbs = await asyncio.gather(*(loop.run_in_executor(pool, make_thumbnail, img) for img in images))
```

## Worked comparison: 100 HTTP requests (each ≈ 1 s)

| Approach | Approx. time | Notes |
| --- | --- | --- |
| Sequential `requests` | ~100 s | Simple, slow |
| `ThreadPoolExecutor(20)` | ~5 s | Easy win for legacy code |
| `asyncio` + `httpx` + semaphore(50) | ~2 s | Lowest overhead; scales to thousands |
| `multiprocessing` | ~5 s+ | Wrong tool: nothing CPU-bound here |

## Common mistakes

| Mistake | Fix |
| --- | --- |
| `time.sleep()` or `requests.get()` inside `async def` | `asyncio.sleep`, `httpx.AsyncClient`, or `to_thread` |
| Forgetting `await` (you get a coroutine object and a warning) | Turn on `python -X dev` and lint rules |
| Using threads for CPU-bound work | Use processes or native libraries |
| Unbounded `gather` over 100k items | Semaphore or batches |
| No timeouts | `asyncio.timeout`, `httpx` timeouts |
| Swallowing `CancelledError` | Re-raise it; clean up in `finally` |
| Mixing `asyncio.run` inside a running loop (Jupyter, FastAPI) | `await` instead |

## Key takeaways

- **I/O-bound** → `asyncio` (or threads); **CPU-bound** → processes or native libraries.
- The **GIL** lets only one thread run Python bytecode, but I/O releases it.
- Use `gather` or `TaskGroup` for concurrency, plus **timeouts** and **semaphores**.
- Never block the event loop; offload with `to_thread` or an executor.
- Avoid shared mutable state; use queues, immutability or locks.
