---
title: "FastAPI with SQLAlchemy 2, Async Sessions and Alembic"
summary: "Connect FastAPI to PostgreSQL with SQLAlchemy 2.0: models with Mapped types, async engine and sessions, the repository pattern, relationships and eager loading, transactions, pagination, and schema migrations with Alembic."
level: Advanced
tags: [languages, python, fastapi, sqlalchemy, alembic, postgresql, async, migrations]
---

## The big idea

FastAPI doesn't include an ORM. The standard choice is **SQLAlchemy 2.0** (models and queries) plus **Alembic** (migrations). The key idea is one **session per request**: opened by a dependency, used by handlers, committed or rolled back, then closed.

```mermaid
flowchart LR
    R[Request] --> DEP["Depends(get_session)<br/>open session"] --> H["Handler / service"] --> Q["SQLAlchemy<br/>select(...) / session.add"] --> DB[("PostgreSQL")]
    H --> C{"success?"} -->|yes| CM["commit"] --> CL["close session"]
    C -->|no| RB["rollback"] --> CL
```

```bash
pip install fastapi "sqlalchemy[asyncio]>=2" asyncpg alembic
```

## Engine and session (async)

```python
# app/db.py
from sqlalchemy.ext.asyncio import create_async_engine, async_sessionmaker, AsyncSession
from sqlalchemy.orm import DeclarativeBase

engine = create_async_engine(
    "postgresql+asyncpg://shop:secret@localhost/shop",
    pool_size=10, max_overflow=20, pool_pre_ping=True,    # detect dead connections
)
SessionLocal = async_sessionmaker(engine, expire_on_commit=False)   # keep objects usable after commit

class Base(DeclarativeBase):
    pass

# app/deps.py
from typing import Annotated, AsyncIterator
from fastapi import Depends

async def get_session() -> AsyncIterator[AsyncSession]:
    async with SessionLocal() as session:
        try:
            yield session
            await session.commit()                 # request succeeded
        except Exception:
            await session.rollback()               # request failed: undo
            raise

Db = Annotated[AsyncSession, Depends(get_session)]
```

Prefer sync? Use `create_engine` + `sessionmaker` and plain `def` endpoints. The API is almost identical without `await`.

## Models with typed `Mapped[...]`

```python
# app/models.py
from datetime import datetime
from sqlalchemy import ForeignKey, String, Index, CheckConstraint, func
from sqlalchemy.orm import Mapped, mapped_column, relationship
from app.db import Base

class User(Base):
    __tablename__ = "users"

    id: Mapped[int] = mapped_column(primary_key=True)
    email: Mapped[str] = mapped_column(String(255), unique=True, index=True)
    name: Mapped[str] = mapped_column(String(100))
    password_hash: Mapped[str]
    is_active: Mapped[bool] = mapped_column(default=True)
    created_at: Mapped[datetime] = mapped_column(server_default=func.now())

    orders: Mapped[list["Order"]] = relationship(back_populates="user", cascade="all, delete-orphan")

class Order(Base):
    __tablename__ = "orders"
    __table_args__ = (
        CheckConstraint("total_cents >= 0", name="ck_orders_total_nonneg"),
        Index("ix_orders_user_created", "user_id", "created_at"),
    )

    id: Mapped[int] = mapped_column(primary_key=True)
    user_id: Mapped[int] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"))
    status: Mapped[str] = mapped_column(String(20), default="pending")
    total_cents: Mapped[int] = mapped_column(default=0)
    note: Mapped[str | None]                         # Optional → nullable column
    created_at: Mapped[datetime] = mapped_column(server_default=func.now())

    user: Mapped[User] = relationship(back_populates="orders")
    items: Mapped[list["OrderItem"]] = relationship(back_populates="order", cascade="all, delete-orphan")

class OrderItem(Base):
    __tablename__ = "order_items"
    id: Mapped[int] = mapped_column(primary_key=True)
    order_id: Mapped[int] = mapped_column(ForeignKey("orders.id", ondelete="CASCADE"))
    sku: Mapped[str] = mapped_column(String(40))
    quantity: Mapped[int]
    unit_price_cents: Mapped[int]
    order: Mapped[Order] = relationship(back_populates="items")
```

`Mapped[str | None]` means nullable; `Mapped[str]` means NOT NULL. The type hints *are* the schema.

## Queries (2.0 style)

```python
from sqlalchemy import select, update, delete, func, or_

# Read one
user = await db.get(User, 5)                                          # by primary key
user = await db.scalar(select(User).where(User.email == "a@x.com"))   # None if missing

# Read many with filters, ordering and paging
stmt = (select(Order)
        .where(Order.user_id == uid, Order.status.in_(["pending", "paid"]))
        .order_by(Order.created_at.desc())
        .limit(20).offset(0))
orders = (await db.scalars(stmt)).all()

# Aggregates
total = await db.scalar(select(func.sum(Order.total_cents)).where(Order.status == "paid"))
by_status = (await db.execute(select(Order.status, func.count()).group_by(Order.status))).all()

# Write
db.add(User(email="a@x.com", name="Asha", password_hash=h))
await db.flush()                      # sends INSERT, gets the generated id, still inside the transaction
await db.execute(update(Order).where(Order.id == oid).values(status="paid"))
await db.execute(delete(Order).where(Order.status == "cancelled"))
```

### The async gotcha: lazy loading doesn't work

```python
order = await db.get(Order, 1)
order.items            # ❌ MissingGreenlet: lazy load would need I/O in a sync attribute access
```

Load relationships **explicitly**:

```python
from sqlalchemy.orm import selectinload, joinedload

stmt = (select(Order)
        .options(joinedload(Order.user),              # JOIN: many-to-one
                 selectinload(Order.items))           # 2nd query IN (...): one-to-many (avoids row blow-up)
        .where(Order.id == 1))
order = (await db.scalars(stmt)).unique().one_or_none()
```

| Loader | SQL | Best for |
| --- | --- | --- |
| `joinedload` | One JOIN | Many-to-one / one-to-one |
| `selectinload` | Extra `SELECT ... WHERE id IN (...)` | One-to-many collections |
| `lazy="raise"` on the relationship | Raises if you forget to load | Catching N+1 early |

## Repository / service layer

Keep SQL out of routers so business logic is testable and swappable.

```python
# app/repositories/orders.py
class OrderRepository:
    def __init__(self, db: AsyncSession):
        self.db = db

    async def get(self, order_id: int) -> Order | None:
        stmt = select(Order).options(selectinload(Order.items)).where(Order.id == order_id)
        return (await self.db.scalars(stmt)).one_or_none()

    async def list_for_user(self, user_id: int, *, limit: int, offset: int) -> list[Order]:
        stmt = (select(Order).where(Order.user_id == user_id)
                .order_by(Order.created_at.desc(), Order.id.desc()).limit(limit).offset(offset))
        return list((await self.db.scalars(stmt)).all())

    def add(self, order: Order) -> None:
        self.db.add(order)

# app/services/orders.py
class OrderService:
    def __init__(self, db: AsyncSession):
        self.db, self.repo = db, OrderRepository(db)

    async def place(self, user_id: int, lines: list[LineIn]) -> Order:
        order = Order(user_id=user_id, items=[OrderItem(**l.model_dump()) for l in lines])
        order.total_cents = sum(i.quantity * i.unit_price_cents for i in order.items)
        self.repo.add(order)
        await self.db.flush()
        return order

# router
@router.post("/", response_model=OrderOut, status_code=201)
async def create_order(body: OrderIn, db: Db, user: CurrentUser):
    return await OrderService(db).place(user.id, body.items)       # commit happens in get_session
```

## Transactions and concurrency

```python
# Lock a row so two requests can't both buy the last item
async with db.begin_nested():                               # SAVEPOINT: partial rollback if needed
    row = await db.scalar(select(Stock).where(Stock.sku == sku).with_for_update())
    if row.quantity < qty:
        raise OutOfStock(sku)
    row.quantity -= qty
```

```python
# Atomic increment in SQL: avoids read-modify-write races
await db.execute(update(Stock).where(Stock.sku == sku, Stock.quantity >= qty)
                 .values(quantity=Stock.quantity - qty))
```

Make "create" endpoints **idempotent** with an `Idempotency-Key` header stored under a unique constraint, so client retries don't create duplicates.

## Pagination

| Style | Query | Notes |
| --- | --- | --- |
| **Offset** | `LIMIT 20 OFFSET 40` | Simple; slow for deep pages; rows can shift between requests |
| **Keyset (cursor)** | `WHERE (created_at, id) < (:c, :i) ORDER BY created_at DESC, id DESC LIMIT 20` | Fast at any depth; stable |

```python
from sqlalchemy import tuple_

stmt = (select(Order)
        .where(tuple_(Order.created_at, Order.id) < (cursor_ts, cursor_id))
        .order_by(Order.created_at.desc(), Order.id.desc())
        .limit(limit + 1))                      # fetch one extra to know if there's a next page
```

## Migrations with Alembic

```bash
alembic init -t async migrations
```

```python
# migrations/env.py (key lines)
from app.db import Base
from app import models                     # noqa: import so the models register
target_metadata = Base.metadata
```

```bash
alembic revision --autogenerate -m "create orders tables"    # diff models vs DB → migration file
alembic upgrade head                                          # apply
alembic downgrade -1                                          # undo the last one
alembic current && alembic history
```

```python
# migrations/versions/20261211_add_note.py
def upgrade():
    op.add_column("orders", sa.Column("note", sa.Text(), nullable=True))
    op.create_index("ix_orders_user_created", "orders", ["user_id", "created_at"], postgresql_concurrently=True)

def downgrade():
    op.drop_index("ix_orders_user_created", table_name="orders")
    op.drop_column("orders", "note")
```

| Rule | Why |
| --- | --- |
| **Always review** autogenerated migrations | It can miss renames (sees drop + add) |
| Add columns **nullable** or with a server default first | Avoid locking and failing on existing rows |
| Separate **schema** and **data** migrations | Easier rollback |
| Run `alembic upgrade head` as a **deploy step**, not at app startup with many replicas | Avoid races |
| Keep migrations backwards-compatible with the previous app version | Zero-downtime deploys |

## Tuning

| Concern | Practice |
| --- | --- |
| **Pool size** | `pool_size × app instances` must stay under the DB's `max_connections`; use PgBouncer if needed |
| **N+1** | `selectinload` / `joinedload`; set `lazy="raise"` in dev |
| **Slow queries** | `EXPLAIN ANALYZE`, index foreign keys and filter columns |
| **Large exports** | `yield_per` / streaming, not `.all()` |
| **Bulk inserts** | `db.execute(insert(Model), list_of_dicts)` |

## Common mistakes

| Mistake | Fix |
| --- | --- |
| Using one global session | Session per request via dependency |
| Lazy loading in async code | Explicit `selectinload` / `joinedload` |
| `expire_on_commit=True` in async | `expire_on_commit=False` |
| Sync driver (psycopg2) in async endpoints | `asyncpg`, or use sync endpoints |
| Committing inside repositories | Commit once, at the unit-of-work boundary |
| Using `Base.metadata.create_all()` in production | Alembic migrations |
| Returning ORM models with relationships unloaded | Load what the response schema needs |

## Key takeaways

- **SQLAlchemy 2.0** `Mapped[...]` models + **async engine** + **session per request** via `Depends`.
- Load relationships **explicitly** (`selectinload`, `joinedload`); lazy loading fails in async.
- Put queries in **repositories**, rules in **services**, and keep routers thin; commit at the request boundary.
- Prevent races with **`with_for_update`**, atomic `UPDATE`s and idempotency keys.
- Use **keyset pagination** for big tables and **Alembic** for reviewed, backwards-compatible migrations.
