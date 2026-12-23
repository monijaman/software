---
title: "Python: Mistakes and Solutions"
summary: "Python mistakes that cause real bugs, from mutable defaults to blocking async code, plus Django and FastAPI pitfalls and the habits AI brings to Python code."
level: Intermediate
tags: [coding-standards, python, django, fastapi, asyncio, mistakes]
---

## The standard in short

- Follow PEP 8. Let **Ruff** format and lint.
- Type hints on public functions, checked with mypy or Pyright.
- `with` for files, locks and connections.
- `pathlib` for paths, f-strings for text, `dataclass` for simple data.
- One virtual environment per project, with locked dependencies.

## Language mistakes

### 1. Mutable default arguments

```python
# ❌ The list is created once and shared by all calls
def add_tag(tag, tags=[]):
    tags.append(tag)
    return tags

add_tag("a")  # ['a']
add_tag("b")  # ['a', 'b']

# ✅
def add_tag(tag: str, tags: list[str] | None = None) -> list[str]:
    return [*(tags or []), tag]
```

In a dataclass, use `field(default_factory=list)`.

### 2. Catching everything

```python
# ❌ Also hides typos and real bugs
try:
    port = int(config["port"])
except:
    port = 8080

# ✅ Only the failure you expect
try:
    port = int(config["port"])
except KeyError:
    port = 8080
```

An invalid port such as `"80a"` now raises an error, which is what you want. A bare `except:` even catches Ctrl+C.

### 3. Losing the original error

```python
try:
    data = json.loads(text)
except json.JSONDecodeError as exc:
    raise ConfigError(f"Invalid config: {path}") from exc   # ✅ keeps the cause
```

### 4. `is` instead of `==`

```python
if status is "paid": ...   # ❌ compares identity; may work by luck
if status == "paid": ...   # ✅
if value is None: ...      # ✅ None is the right use of "is"
```

### 5. Truthiness that hides zero

```python
if discount: ...              # ❌ skips a discount of 0, and also None
if discount is not None: ...  # ✅ when 0 is a real value
```

### 6. Changing a list while looping

```python
nums = [2, 4, 5]
for n in nums:
    if n % 2 == 0:
        nums.remove(n)   # ❌ skips elements: nums is [4, 5]

odds = [n for n in nums if n % 2]   # ✅ build a new list
```

### 7. Late binding in closures

```python
funcs = [lambda: i for i in range(3)]
[f() for f in funcs]        # ❌ [2, 2, 2]

funcs = [lambda i=i: i for i in range(3)]
[f() for f in funcs]        # ✅ [0, 1, 2]
```

### 8. Class attributes shared by all objects

```python
class Cart:
    items = []            # ❌ every cart shares this list

class Cart:
    def __init__(self) -> None:
        self.items: list[str] = []   # ✅
```

### 9. Using a generator twice

```python
squares = (n * n for n in range(3))
sum(squares)   # 5
sum(squares)   # ❌ 0, already used up
```

Use a list when you need the values more than once.

### 10. `assert` for validation

`python -O` removes assertions, so never use them for security or input checks. Raise `ValueError` instead. They are fine in tests.

### 11. Naive dates and float money

```python
from datetime import datetime, UTC
from decimal import Decimal

datetime.utcnow()       # ❌ deprecated, has no time zone
datetime.now(UTC)       # ✅

Decimal(0.1)            # ❌ copies the float error
Decimal("0.1")          # ✅
```

### 12. Naming a file like a module

A file called `random.py` or `json.py` in your project can hide the standard one. The result is a confusing import error.

## Concurrency mistakes

### 13. Blocking inside `async`

```python
# ❌ Freezes every request in this process
async def get_rate():
    time.sleep(1)
    return requests.get(URL).json()

# ✅
async def get_rate(client: httpx.AsyncClient):
    response = await client.get(URL, timeout=5)
    response.raise_for_status()
    return response.json()
```

If a library has no async version, use `await asyncio.to_thread(blocking_function)`.

### 14. Threads for CPU work

In the standard CPython build, the GIL lets only one thread run Python code at a time. Use threads or asyncio for **waiting**, and processes for **calculating**. Free-threaded builds change this, but check that your libraries support them.

### 15. Lost tasks

```python
asyncio.create_task(send_email())   # ❌ may be garbage collected; errors get lost

async with asyncio.TaskGroup() as tg:   # ✅ waits, and reports errors
    tg.create_task(send_email())
    tg.create_task(update_stats())
```

## Security mistakes

| ❌ | Why | ✅ |
| --- | --- | --- |
| `pickle.loads(user_data)` | Can run any code | JSON plus validation |
| `yaml.load(text, Loader=yaml.Loader)` | Can build arbitrary objects | `yaml.safe_load(text)` |
| `subprocess.run(f"ls {name}", shell=True)` | Command injection | `subprocess.run(["ls", "--", name], check=True)` |
| `cursor.execute(f"... {user_id}")` | SQL injection | `cursor.execute("... WHERE id = %s", [user_id])` |
| `random.choice` for tokens | Predictable | `secrets.token_urlsafe(32)` |

## Django mistakes

```python
# ❌ Two requests at once can lose an update
product.stock -= 1
product.save()

# ✅ The database does the check and the change together
from django.db.models import F
updated = Product.objects.filter(id=product.id, stock__gt=0).update(stock=F("stock") - 1)
if not updated:
    raise OutOfStock()
```

- **N+1 queries:** `select_related` for a single related object, `prefetch_related` for many.
- **Ownership:** `get_object_or_404(Invoice, pk=pk, owner=request.user)`.
- **`fields = "__all__"`** in a form or serializer exposes new fields automatically. List them.
- **`null=True` on text fields** creates two kinds of empty. Usually `blank=True, default=""` is enough.
- Send emails and start jobs with `transaction.on_commit`, so they do not run if the transaction is rolled back.

## FastAPI mistakes

- `async def` with a blocking database driver freezes the server. Use an async driver, or plain `def`, which FastAPI runs in a thread pool.
- Returning a database object without a `response_model` can expose `password_hash`.
- Creating a new HTTP client or engine per request is slow. Create it once in the app's lifespan.

## What AI often gets wrong

| AI output | Fix |
| --- | --- |
| `except Exception: return None` | Catch the specific error |
| `from typing import List, Optional` | `list[str]`, `str \| None` on current versions |
| Pydantic v1 `@validator`, `.dict()` | v2: `@field_validator`, `.model_dump()` |
| `requirements.txt` with invented or unpinned versions | Let your tool resolve and lock them |
| A class with one method | A function |
| `requests.get(url)` with no timeout | `timeout=5` |

## Key takeaways

- Defaults and class attributes are shared. Create fresh objects.
- Catch narrow errors, and keep the cause with `from`.
- Inside `async def`, never call something that blocks.

## Try it yourself

```python
def load_scores(path, cache={}):
    try:
        if path not in cache:
            cache[path] = [int(x) for x in open(path)]
        return cache[path]
    except:
        return []
```

<details><summary>Answer</summary>

- The mutable default works as a hidden, unlimited, permanent cache.
- `open` without `with` may leave the file open.
- The bare `except` makes a missing file look like an empty one.
- The caller gets the cached list itself and can change it.

```python
from pathlib import Path

def load_scores(path: Path) -> list[int]:
    with path.open(encoding="utf-8") as file:
        return [int(line) for line in file if line.strip()]
```

</details>
