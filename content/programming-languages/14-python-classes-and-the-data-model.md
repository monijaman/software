---
title: "Python Classes and the Data Model in Depth"
summary: "Go beyond basic classes: dunder methods, properties, class vs static methods, inheritance and the MRO, abstract classes and Protocols, dataclasses in depth, enums, __slots__ and how Python really looks up attributes."
level: Intermediate
tags: [languages, python, oop, dunder-methods, dataclasses, protocols, enum]
---

## The big idea

In Python, almost everything you do with an object (`len(x)`, `x + y`, `for a in x`, `x[0]`, `with x:`) is secretly a **call to a special method** with double underscores ("dunder" methods). This hidden contract is the **Python data model**. Learn it and your own classes feel like built-in types.

> 🔌 Think of dunder methods as **standard sockets**. If your class has the right socket (`__len__`), Python's built-in plugs (`len()`) just work.

## Anatomy of a class

```python
class BankAccount:
    bank_name = "PyBank"                  # class attribute: shared by all instances

    def __init__(self, owner: str, balance: float = 0.0):
        self.owner = owner                # instance attributes: per object
        self._balance = balance           # leading _ = "internal, please don't touch"

    def deposit(self, amount: float) -> None:
        if amount <= 0:
            raise ValueError("amount must be positive")
        self._balance += amount

    @property
    def balance(self) -> float:           # read like an attribute: acct.balance
        return self._balance

    @balance.setter
    def balance(self, value: float) -> None:
        raise AttributeError("use deposit()/withdraw()")
```

| Concept | Meaning |
| --- | --- |
| `self` | The instance the method was called on; Python passes it automatically |
| Class attribute | One copy on the class (constants, counters) |
| Instance attribute | One copy per object |
| `_name` | Convention for "internal" |
| `__name` | **Name mangling** to `_Class__name`; avoids clashes in subclasses (not real privacy) |
| `@property` | Method that behaves like an attribute; add validation later without changing callers |

> ⚠️ **Mutable class attribute trap.** `tags = []` at class level is shared by every instance. Create mutable state inside `__init__`.

## Three kinds of methods

```python
class Temperature:
    def __init__(self, celsius: float):
        self.celsius = celsius

    def to_fahrenheit(self) -> float:            # instance method: needs an object
        return self.celsius * 9 / 5 + 32

    @classmethod
    def from_fahrenheit(cls, f: float) -> "Temperature":   # alternative constructor
        return cls((f - 32) * 5 / 9)

    @staticmethod
    def is_valid(celsius: float) -> bool:        # plain function living in the class namespace
        return celsius >= -273.15

t = Temperature.from_fahrenheit(212)             # 100.0 °C
```

Use **`@classmethod` for alternative constructors** (it also works correctly in subclasses because `cls` is the subclass).

## Dunder methods you'll actually use

### Representation

```python
class Point:
    def __init__(self, x, y):
        self.x, self.y = x, y

    def __repr__(self):                  # for developers: unambiguous, ideally eval-able
        return f"Point({self.x!r}, {self.y!r})"

    def __str__(self):                   # for users: print(p)
        return f"({self.x}, {self.y})"
```

Always define `__repr__`; it shows up in logs, debuggers and the REPL.

### Comparison and hashing

```python
from functools import total_ordering

@total_ordering                          # define __eq__ and one of <, then get the rest
class Version:
    def __init__(self, major, minor):
        self.major, self.minor = major, minor

    def __eq__(self, other):
        if not isinstance(other, Version):
            return NotImplemented        # lets Python try the other side
        return (self.major, self.minor) == (other.major, other.minor)

    def __lt__(self, other):
        return (self.major, self.minor) < (other.major, other.minor)

    def __hash__(self):                  # required if you define __eq__ and want set/dict-key use
        return hash((self.major, self.minor))
```

> Rule: **if two objects are equal, their hashes must be equal.** Defining `__eq__` without `__hash__` makes the class unhashable.

### Operators and containers

```python
class Money:
    def __init__(self, cents: int):
        self.cents = cents
    def __add__(self, other):            # a + b
        return Money(self.cents + other.cents)
    def __bool__(self):                  # if money:
        return self.cents != 0

class Playlist:
    def __init__(self, songs):
        self._songs = list(songs)
    def __len__(self):                   # len(p)
        return len(self._songs)
    def __getitem__(self, i):            # p[0], p[1:3], and iteration works too
        return self._songs[i]
    def __contains__(self, song):        # "x" in p
        return song in self._songs
    def __iter__(self):                  # for s in p
        return iter(self._songs)
```

### Callable objects and context managers

```python
class Counter:
    def __init__(self): self.n = 0
    def __call__(self):                  # counter() works like a function
        self.n += 1
        return self.n

class Timer:
    def __enter__(self):
        import time; self.start = time.perf_counter(); return self
    def __exit__(self, exc_type, exc, tb):
        import time; print(f"took {time.perf_counter() - self.start:.3f}s")
        return False                     # don't swallow exceptions
```

| Dunder | Triggered by |
| --- | --- |
| `__init__` / `__new__` | Creating an object |
| `__repr__` / `__str__` | `repr(x)` / `str(x)`, `print(x)` |
| `__eq__`, `__lt__`, `__hash__` | `==`, `<`, dict key and set use |
| `__add__`, `__mul__`, `__radd__` | `+`, `*`, and reflected versions |
| `__len__`, `__getitem__`, `__iter__`, `__contains__` | `len`, `[]`, `for`, `in` |
| `__enter__` / `__exit__` | `with` |
| `__call__` | `obj(...)` |
| `__getattr__` / `__setattr__` | Missing or any attribute access |

## Inheritance, `super()` and the MRO

```python
class Animal:
    def __init__(self, name):
        self.name = name
    def speak(self):
        return "..."

class Dog(Animal):
    def __init__(self, name, breed):
        super().__init__(name)           # run the parent's init
        self.breed = breed
    def speak(self):                     # override
        return "Woof"
```

With **multiple inheritance**, Python linearises the parents into the **Method Resolution Order (MRO)** (the C3 algorithm). `super()` means "next class in the MRO", not "my parent".

```python
class A:
    def hi(self): print("A")
class B(A):
    def hi(self): print("B"); super().hi()
class C(A):
    def hi(self): print("C"); super().hi()
class D(B, C):
    def hi(self): print("D"); super().hi()

D().hi()           # D B C A  : each class runs once, in MRO order
print(D.__mro__)   # (D, B, C, A, object)
```

> 💡 **Prefer composition over inheritance.** Use inheritance for true "is-a" relationships, and mixins only for small, stateless behaviour.

## Abstract classes and Protocols

```python
from abc import ABC, abstractmethod
from typing import Protocol

# Nominal: subclasses MUST implement; instantiating the base fails
class PaymentGateway(ABC):
    @abstractmethod
    def charge(self, cents: int) -> str: ...

# Structural ("duck typing" for type checkers): any class with charge() fits
class Charger(Protocol):
    def charge(self, cents: int) -> str: ...

def checkout(gateway: Charger, total: int) -> str:
    return gateway.charge(total)
```

| | `ABC` | `Protocol` |
| --- | --- | --- |
| Must inherit? | ✅ Yes | ❌ No (structural) |
| Checked | Runtime (on instantiation) | By type checkers (mypy, pyright) |
| Use for | Shared base behaviour, plug-in contracts | Decoupled interfaces, easy test fakes |

## Dataclasses in depth

```python
from dataclasses import dataclass, field

@dataclass(frozen=True, slots=True, order=True)
class Product:
    sku: str
    price_cents: int
    tags: list[str] = field(default_factory=list, compare=False)   # never use tags=[]

    def __post_init__(self):                     # validation hook
        if self.price_cents < 0:
            raise ValueError("price must be >= 0")
```

| Option | Effect |
| --- | --- |
| `frozen=True` | Immutable and hashable (safe dict keys, thread-safe) |
| `slots=True` | Less memory, faster attribute access, no stray attributes |
| `order=True` | Generates `<`, `<=`, `>`, `>=` from field order |
| `kw_only=True` | All fields must be passed by keyword |
| `field(default_factory=...)` | Fresh mutable default per instance |
| `dataclasses.replace(obj, price_cents=5)` | "Modify" a frozen instance by copying |

`dataclass` = quick internal data holder. For **validation and parsing external input** (JSON, requests) use **Pydantic**.

## Enums

```python
from enum import Enum, StrEnum, auto

class OrderStatus(StrEnum):          # members ARE strings: JSON/DB friendly
    PENDING = auto()                 # "pending"
    PAID = "paid"
    SHIPPED = "shipped"

OrderStatus("paid") is OrderStatus.PAID    # True; invalid value raises ValueError
```

Use enums instead of magic strings. Type checkers then flag impossible values.

## Attribute lookup and `__slots__`

An instance normally stores attributes in a `__dict__`. `__slots__` replaces it with fixed slots:

```python
class Pixel:
    __slots__ = ("x", "y")           # no __dict__: ~40% less memory per object
    def __init__(self, x, y): self.x, self.y = x, y
```

Lookup order for `obj.name`: data descriptors on the class (properties) → instance `__dict__` → non-data descriptors and class attributes up the MRO → `__getattr__` as a last resort. Properties, methods and `classmethod` are all built on the **descriptor protocol**.

## Common mistakes

| Mistake | Fix |
| --- | --- |
| `def __init__(self, items=[])` | `items=None` then `items = items or []` |
| Comparing with `==` to `None` | Use `is None` |
| Overriding `__eq__` and forgetting `__hash__` | Define both or use a frozen dataclass |
| Deep inheritance trees | Compose small objects |
| Catching everything in `__exit__` | Return `False` unless you mean to suppress |
| Using `isinstance` checks everywhere | Prefer Protocols and polymorphism |

## Key takeaways

- Dunder methods are the **data model**: implement them and your objects work with built-ins.
- Always write `__repr__`; define `__eq__` together with `__hash__`.
- Use `@property` for validated attributes and `@classmethod` for alternative constructors.
- `super()` follows the **MRO**; prefer **composition**.
- `ABC` for shared bases, **Protocol** for structural interfaces, **dataclass** for data, **Enum** for fixed choices.
