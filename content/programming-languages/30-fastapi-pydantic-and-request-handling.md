---
title: "FastAPI Request Handling and Pydantic in Depth"
summary: "Master FastAPI inputs and outputs: path, query, header, cookie and body parameters, Pydantic v2 models, validators, response models, status codes, error handling, routers, dependency injection and lifespan startup."
level: Intermediate
tags: [languages, python, fastapi, pydantic, validation, dependencies, routers, openapi]
---

## The big idea

FastAPI turns **Python type hints into an API**: it reads your function signature to parse the request, validate it, convert types, document it (OpenAPI/Swagger) and serialise the response. You write plain Python; FastAPI does the plumbing.

```mermaid
flowchart LR
    R["HTTP request"] --> P["Parse + validate<br/>(from type hints, Pydantic)"] --> D["Dependencies<br/>(db, auth, settings)"] --> H["Your function"] --> S["Serialise with<br/>response_model"] --> O["HTTP response"]
    P -.->|"invalid → 422 automatically"| E["Error response"]
```

> The same code gives you validation, **interactive docs at `/docs`**, and a machine-readable schema at `/openapi.json`.

## Where parameters come from

```python
from typing import Annotated
from fastapi import FastAPI, Path, Query, Header, Cookie, Body

app = FastAPI()

@app.get("/shops/{shop_id}/products")
def list_products(
    shop_id: Annotated[int, Path(ge=1, description="Shop ID")],                  # PATH  /shops/5/products
    q: Annotated[str | None, Query(min_length=2, max_length=50)] = None,         # QUERY ?q=phone
    tags: Annotated[list[str], Query()] = [],                                    # ?tags=a&tags=b
    page: Annotated[int, Query(ge=1)] = 1,
    limit: Annotated[int, Query(ge=1, le=100)] = 20,
    user_agent: Annotated[str | None, Header()] = None,                          # HEADER  User-Agent
    session: Annotated[str | None, Cookie()] = None,                             # COOKIE
):
    return {"shop": shop_id, "q": q, "tags": tags, "page": page, "limit": limit}
```

| Source | How FastAPI decides |
| --- | --- |
| **Path** | Name appears in the URL template `{shop_id}` |
| **Query** | Simple type (int, str, bool, list) not in the path |
| **Body** | A Pydantic model (or `Body(...)`) |
| **Header / Cookie** | Declared with `Header()` / `Cookie()` (underscores map to hyphens: `user_agent` → `User-Agent`) |
| **Form / File** | `Form()`, `File()`, `UploadFile` (needs `python-multipart`) |

A bad value (`/shops/abc/products`) returns **`422 Unprocessable Entity`** with a precise error list. You didn't write any of that.

## Pydantic v2 models

```python
from datetime import datetime
from decimal import Decimal
from enum import StrEnum
from pydantic import BaseModel, Field, EmailStr, HttpUrl, ConfigDict, field_validator, model_validator

class Role(StrEnum):
    USER = "user"
    ADMIN = "admin"

class Address(BaseModel):
    street: str
    city: str
    postcode: str = Field(pattern=r"^[A-Z0-9 -]{3,10}$")

class UserCreate(BaseModel):
    model_config = ConfigDict(str_strip_whitespace=True, extra="forbid")      # reject unknown fields

    email: EmailStr                                                           # pip install "pydantic[email]"
    name: str = Field(min_length=1, max_length=100)
    password: str = Field(min_length=12, repr=False)
    role: Role = Role.USER
    website: HttpUrl | None = None
    addresses: list[Address] = Field(default_factory=list, max_length=5)      # nested models + constraints

    @field_validator("name")
    @classmethod
    def no_digits(cls, v: str) -> str:
        if any(ch.isdigit() for ch in v):
            raise ValueError("name must not contain digits")
        return v.title()

    @model_validator(mode="after")
    def admin_needs_strong_password(self):
        if self.role is Role.ADMIN and len(self.password) < 16:
            raise ValueError("admins need 16+ character passwords")
        return self
```

| Feature | Notes |
| --- | --- |
| **Types** | `int`, `str`, `Decimal`, `datetime`, `UUID`, `EmailStr`, `HttpUrl`, `list[...]`, `dict[...]`, unions, `Literal["a","b"]` |
| **`Field(...)`** | `ge`, `le`, `gt`, `lt`, `min_length`, `max_length`, `pattern`, `default_factory`, `alias`, `description`, `examples` |
| **Validators** | `field_validator` (one field), `model_validator` (whole model, `before` or `after`) |
| **Config** | `extra="forbid"` rejects unknown keys (blocks mass assignment); `from_attributes=True` reads ORM objects; `frozen=True` |
| **Coercion** | `"5"` → `5` in lax mode; use `strict=True` to forbid coercion |

### Input, output and DB models are different things

```python
class UserBase(BaseModel):
    email: EmailStr
    name: str

class UserCreate(UserBase):
    password: str = Field(min_length=12)          # INPUT: has a password

class UserOut(UserBase):                          # OUTPUT: never includes the password or hash
    model_config = ConfigDict(from_attributes=True)
    id: int
    created_at: datetime
```

```python
@app.post("/users", response_model=UserOut, status_code=201)
def create_user(body: UserCreate) -> User:        # return the DB object; FastAPI filters it through UserOut
    ...
```

`response_model` **filters** fields, so a stray `password_hash` can't leak. This is one of FastAPI's best safety features.

### Partial updates (PATCH)

```python
class UserPatch(BaseModel):
    name: str | None = None
    email: EmailStr | None = None

@app.patch("/users/{user_id}", response_model=UserOut)
def patch_user(user_id: int, body: UserPatch, db: DbSession):
    user = db.get(User, user_id) or raise_404()
    for field, value in body.model_dump(exclude_unset=True).items():    # only what the client actually sent
        setattr(user, field, value)
    db.commit()
    return user
```

`exclude_unset=True` distinguishes "not sent" from "sent as null".

## Response control

```python
from fastapi import status, Response
from fastapi.responses import JSONResponse, RedirectResponse, StreamingResponse, FileResponse

@app.post("/orders", status_code=status.HTTP_201_CREATED, response_model=OrderOut,
          responses={409: {"description": "Out of stock"}}, tags=["orders"], summary="Place an order")
def place_order(order: OrderIn, response: Response):
    response.headers["Location"] = f"/orders/{new_id}"
    return created

@app.delete("/orders/{order_id}", status_code=204)       # no body for 204
def cancel(order_id: int): ...
```

## Errors

```python
from fastapi import HTTPException, Request
from fastapi.exceptions import RequestValidationError

@app.get("/orders/{order_id}")
def get_order(order_id: int):
    order = repo.get(order_id)
    if not order:
        raise HTTPException(status_code=404, detail="Order not found")
    return order

# Domain errors → HTTP in ONE place
class OutOfStock(Exception):
    def __init__(self, sku: str): self.sku = sku

@app.exception_handler(OutOfStock)
async def out_of_stock_handler(request: Request, exc: OutOfStock):
    return JSONResponse(status_code=409, content={"error": "out_of_stock", "sku": exc.sku})

# Consistent validation error shape
@app.exception_handler(RequestValidationError)
async def validation_handler(request: Request, exc: RequestValidationError):
    return JSONResponse(status_code=422, content={"error": "validation_failed", "details": exc.errors()})
```

Keep services free of `HTTPException` (an HTTP concern). Raise **domain exceptions** and translate them in handlers.

## Dependency injection

A **dependency** is a function FastAPI calls for you and passes the result into your endpoint. This is how you share DB sessions, auth, settings and pagination.

```python
from fastapi import Depends

def pagination(page: int = Query(1, ge=1), limit: int = Query(20, ge=1, le=100)):
    return {"offset": (page - 1) * limit, "limit": limit}

Pagination = Annotated[dict, Depends(pagination)]           # reusable alias

@app.get("/products")
def products(p: Pagination, db: DbSession):
    return db.query(Product).offset(p["offset"]).limit(p["limit"]).all()
```

```python
# Dependency with cleanup (yield): opens before the request, closes after the response
def get_db():
    db = SessionLocal()
    try:
        yield db
    finally:
        db.close()

DbSession = Annotated[Session, Depends(get_db)]

# Dependencies can depend on dependencies
def current_user(token: Annotated[str, Depends(oauth2_scheme)], db: DbSession) -> User: ...
def require_admin(user: Annotated[User, Depends(current_user)]) -> User:
    if user.role != "admin":
        raise HTTPException(403, "Admins only")
    return user

@app.delete("/users/{user_id}", dependencies=[Depends(require_admin)])   # run for the check; ignore the return value
def delete_user(user_id: int): ...
```

| Scope | How |
| --- | --- |
| One endpoint | `Depends(...)` parameter |
| Whole router | `APIRouter(dependencies=[Depends(auth)])` |
| Whole app | `FastAPI(dependencies=[...])` |
| Tests | `app.dependency_overrides[get_db] = fake_db` (see the testing lesson) |

## Routers and project structure

```python
# app/routers/orders.py
from fastapi import APIRouter
router = APIRouter(prefix="/orders", tags=["orders"], dependencies=[Depends(current_user)])

@router.get("/")
def list_orders(...): ...

# app/main.py
from fastapi import FastAPI
from app.routers import orders, users

app = FastAPI(title="Shop API", version="1.0.0")
app.include_router(users.router, prefix="/api/v1")
app.include_router(orders.router, prefix="/api/v1")
```

```text
app/
├── main.py
├── config.py            # pydantic-settings
├── deps.py              # shared dependencies
├── db.py                # engine, session
├── models/              # SQLAlchemy models
├── schemas/             # Pydantic models (in/out)
├── routers/             # HTTP layer only
├── services/            # business logic (no FastAPI imports)
└── tests/
```

## Lifespan: startup and shutdown

```python
from contextlib import asynccontextmanager
import httpx

@asynccontextmanager
async def lifespan(app: FastAPI):
    app.state.http = httpx.AsyncClient(timeout=10)        # create once, reuse everywhere
    await warm_cache()
    yield                                                   # app is running
    await app.state.http.aclose()                           # cleanup

app = FastAPI(lifespan=lifespan)
```

## Settings

```python
from pydantic_settings import BaseSettings, SettingsConfigDict
from functools import lru_cache

class Settings(BaseSettings):
    model_config = SettingsConfigDict(env_file=".env")
    database_url: str
    jwt_secret: str
    debug: bool = False

@lru_cache
def get_settings() -> Settings: return Settings()

@app.get("/info")
def info(s: Annotated[Settings, Depends(get_settings)]): return {"debug": s.debug}
```

## `async def` or `def`?

| Endpoint | Use |
| --- | --- |
| Calls async libraries (`httpx`, `asyncpg`, async SQLAlchemy) | `async def` |
| Calls blocking libraries (sync SQLAlchemy, `requests`) | **plain `def`**: FastAPI runs it in a thread pool |
| CPU-heavy | Background worker or process pool |

> 🔴 The most common FastAPI performance bug: **blocking calls inside `async def`** freeze the whole event loop. If in doubt, use plain `def`.

## Common mistakes

| Mistake | Fix |
| --- | --- |
| Returning ORM objects without `response_model` | Always declare an output model |
| One model for input, output and DB | Separate `Create`, `Out`, `Patch` schemas |
| `extra="allow"` on inputs | `extra="forbid"` |
| Blocking I/O in `async def` | `def`, or async libraries, or `run_in_threadpool` |
| Creating clients or engines per request | Lifespan or dependencies with caching |
| `HTTPException` raised deep in business logic | Domain exceptions + handlers |
| Mutable default arguments (`tags: list = []`) | `Field(default_factory=list)` or `None` |

## Key takeaways

- FastAPI reads **type hints**: path, query, header, cookie and body are validated automatically, with `422` errors for free.
- **Pydantic v2**: `Field` constraints, `field_validator`, `model_validator`, `extra="forbid"`, `from_attributes`.
- Use separate **input, output and patch** models; **`response_model`** prevents leaks.
- **Dependencies** (with `yield`) handle DB sessions, auth, settings and pagination.
- Organise with **routers** and a **services** layer; use **lifespan** for shared resources.
