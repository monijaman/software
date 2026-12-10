---
title: "FastAPI Testing, Performance and Deployment"
summary: "Test FastAPI with TestClient and httpx AsyncClient, override dependencies, use a real test database, then ship: Uvicorn and Gunicorn workers, Docker, health checks, structured logging, metrics, caching, rate limits, OpenAPI client generation and CI/CD."
level: Advanced
tags: [languages, python, fastapi, testing, pytest, deployment, uvicorn, docker, observability]
---

## The big idea

A FastAPI app is easy to start and easy to ship badly. This lesson covers the loop that keeps it reliable: **test it** with the same dependency system you built it with, then **deploy it** with sensible workers, health checks, logs and metrics.

```mermaid
flowchart LR
    C["Code"] --> T["pytest<br/>unit + API + DB"] --> CI["CI: lint, types, tests"] --> I["Docker image"] --> D["Deploy<br/>(migrate first)"] --> M["Monitor<br/>logs, metrics, traces"] --> C
```

## Testing

```bash
pip install pytest pytest-asyncio httpx pytest-cov
```

### Quick: `TestClient` (sync)

```python
from fastapi.testclient import TestClient
from app.main import app

client = TestClient(app)

def test_health():
    r = client.get("/health")
    assert r.status_code == 200
    assert r.json() == {"status": "ok"}

def test_validation_error():
    r = client.post("/users", json={"email": "not-an-email", "name": "A", "password": "x"})
    assert r.status_code == 422
    assert any(e["loc"][-1] == "email" for e in r.json()["detail"])
```

### Async tests with `httpx.AsyncClient`

Use this when your app and database are async, so everything shares one event loop.

```python
# pyproject.toml → [tool.pytest.ini_options]  asyncio_mode = "auto"
import pytest, httpx
from httpx import ASGITransport

@pytest.fixture
async def client():
    async with httpx.AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as c:
        yield c

async def test_create_and_get_user(client):
    r = await client.post("/users", json={"email": "a@x.com", "name": "Asha", "password": "correct-horse-battery"})
    assert r.status_code == 201
    uid = r.json()["id"]
    assert "password" not in r.json() and "password_hash" not in r.json()     # response_model hides secrets
    assert (await client.get(f"/users/{uid}")).json()["email"] == "a@x.com"
```

### A real test database with per-test rollback

Mocks can't catch SQL mistakes. Test against **real PostgreSQL** (a throwaway container or CI service) and roll back after each test.

```python
# tests/conftest.py
import pytest
from sqlalchemy.ext.asyncio import create_async_engine, AsyncSession, async_sessionmaker
from app.db import Base
from app.deps import get_session

TEST_URL = "postgresql+asyncpg://test:test@localhost:5433/test"

@pytest.fixture(scope="session")
async def engine():
    eng = create_async_engine(TEST_URL)
    async with eng.begin() as conn:
        await conn.run_sync(Base.metadata.create_all)       # or run Alembic migrations to test them too
    yield eng
    await eng.dispose()

@pytest.fixture
async def db(engine):
    async with engine.connect() as conn:
        trans = await conn.begin()                           # outer transaction
        session = AsyncSession(bind=conn, join_transaction_mode="create_savepoint")
        yield session
        await session.close()
        await trans.rollback()                               # undo EVERYTHING this test did

@pytest.fixture
async def client(db):
    async def override_get_session():
        yield db                                             # handlers use the test session
    app.dependency_overrides[get_session] = override_get_session
    async with httpx.AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as c:
        yield c
    app.dependency_overrides.clear()
```

### Overriding auth and other dependencies

```python
@pytest.fixture
def as_user(db):
    async def _make(role="user"):
        user = User(email=f"{role}@x.com", name=role.title(), password_hash="x", role=role)
        db.add(user); await db.flush()
        app.dependency_overrides[get_current_user] = lambda: user        # skip real JWT in most tests
        return user
    return _make

async def test_user_cannot_read_other_users_order(client, db, as_user):
    alice = await as_user()
    bob_order = Order(user_id=(await make_user(db, "bob@x.com")).id)
    db.add(bob_order); await db.flush()
    r = await client.get(f"/orders/{bob_order.id}")
    assert r.status_code == 404                                           # IDOR protection verified
```

Keep **a few tests that go through the real login flow** (token issue, expiry, refresh rotation) and override auth for the rest.

### What to test

| Layer | Tests |
| --- | --- |
| **Services / domain** | Fast unit tests, no HTTP or DB when possible |
| **Endpoints** | Status codes, response shape, validation errors, auth (401/403/404), ownership |
| **Repositories** | Real DB: queries, constraints, eager loading, `assert query count` |
| **Migrations** | `alembic upgrade head` then `downgrade base` in CI |
| **Contract** | OpenAPI schema snapshot, so accidental breaking changes fail |

```python
def test_openapi_has_no_breaking_changes():
    schema = client.get("/openapi.json").json()
    assert "/orders/{order_id}" in schema["paths"]
    assert schema["components"]["schemas"]["UserOut"]["properties"].keys() >= {"id", "email", "name"}
```

```bash
pytest --cov=app --cov-report=term-missing --cov-fail-under=80
```

### Mock only the outside world

```python
async def test_signup_sends_email(client, monkeypatch):
    sent = []
    monkeypatch.setattr("app.services.users.send_welcome_email", lambda to: sent.append(to))
    await client.post("/signup", json={...})
    assert sent == ["a@x.com"]
```

For HTTP calls to third parties use `respx` (mocks `httpx`) so tests never touch the network.

## Performance

| Lever | Detail |
| --- | --- |
| **Don't block the loop** | Sync endpoints run in a thread pool; async endpoints must only `await` |
| **Fast JSON** | `ORJSONResponse` / `UJSONResponse` as `default_response_class` (or rely on Pydantic v2's Rust core) |
| **Database** | Eager loading, indexes, pooling, keyset pagination, `EXPLAIN ANALYZE` |
| **Caching** | Redis for hot reads; HTTP `Cache-Control` / `ETag`; `fastapi-cache2` |
| **Compression** | `GZipMiddleware` or at the proxy |
| **Connection reuse** | One shared `httpx.AsyncClient` in lifespan |
| **Concurrency inside a request** | `asyncio.gather` for independent calls |
| **Profiling** | `pyinstrument`, py-spy, APM traces |

```python
user, orders, prefs = await asyncio.gather(users.get(uid), orders.recent(uid), prefs.get(uid))   # 1 round of latency, not 3
```

## Running in production

### Uvicorn and workers

```bash
# Simple: Uvicorn manages several worker processes
uvicorn app.main:app --host 0.0.0.0 --port 8000 --workers 4 --proxy-headers --forwarded-allow-ips="*"

# Or Gunicorn as the process manager (restarts crashed workers, graceful reloads)
gunicorn app.main:app -k uvicorn_worker.UvicornWorker --workers 4 --bind 0.0.0.0:8000 --timeout 30 --graceful-timeout 30
```

| Setting | Guidance |
| --- | --- |
| **Workers** | Start with the number of CPU cores; each is a separate process with its own event loop |
| **Containers on Kubernetes** | Often **1 worker per pod** and scale pods instead |
| **`--proxy-headers`** | Trust `X-Forwarded-*` from your load balancer only |
| **Timeouts** | Set at the proxy, server and client |
| **No `--reload`** | Development only |

### Dockerfile

```dockerfile
FROM python:3.13-slim AS base
ENV PYTHONUNBUFFERED=1 PYTHONDONTWRITEBYTECODE=1
WORKDIR /app

COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt

COPY app ./app
COPY alembic.ini migrations ./
RUN useradd -m app && chown -R app /app
USER app                                                 # never run as root

EXPOSE 8000
HEALTHCHECK --interval=30s --timeout=3s CMD python -c "import urllib.request; urllib.request.urlopen('http://localhost:8000/health')"
CMD ["uvicorn", "app.main:app", "--host", "0.0.0.0", "--port", "8000", "--workers", "2"]
```

### Health, readiness and graceful shutdown

```python
@app.get("/health", include_in_schema=False)          # liveness: "the process is up"
async def health():
    return {"status": "ok"}

@app.get("/ready", include_in_schema=False)           # readiness: "I can serve traffic"
async def ready(db: Db):
    await db.execute(text("SELECT 1"))
    await app.state.redis.ping()
    return {"status": "ready"}
```

Kubernetes uses liveness to restart, readiness to route traffic. On `SIGTERM` Uvicorn stops accepting new connections and finishes in-flight requests (`lifespan` shutdown closes pools).

### Zero-downtime release

```mermaid
flowchart LR
    A["Build image<br/>+ tests pass"] --> B["alembic upgrade head<br/>(backwards-compatible)"] --> C["Rolling deploy new pods"] --> D{"/ready OK?"} -->|yes| E["Drain old pods"]
    D -->|no| F["Roll back image"]
```

## Observability

```python
# Structured JSON logs with a request ID (see middleware in the previous lesson)
import structlog
log = structlog.get_logger()
log.info("order_created", order_id=order.id, user_id=user.id, total_cents=order.total_cents)
```

| Signal | Tool |
| --- | --- |
| **Logs** | JSON to stdout; ship with your platform's collector; never log secrets or full PII |
| **Metrics** | `prometheus-fastapi-instrumentator` → request rate, latency percentiles, error rate (RED) |
| **Traces** | OpenTelemetry (`opentelemetry-instrumentation-fastapi`, `-sqlalchemy`, `-httpx`) |
| **Errors** | Sentry |
| **Alerts** | p95 latency, 5xx rate, queue depth, DB pool saturation |

```python
from prometheus_fastapi_instrumentator import Instrumentator
Instrumentator().instrument(app).expose(app, endpoint="/metrics", include_in_schema=False)
```

## Docs and client generation

- The OpenAPI schema is at `/openapi.json`; Swagger UI at `/docs`, ReDoc at `/redoc`. Disable docs in production if the API is private: `FastAPI(docs_url=None, redoc_url=None)`.
- Give endpoints `tags`, `summary`, `responses` and `operation_id`s, then **generate typed clients**:

```bash
npx @hey-api/openapi-ts -i http://localhost:8000/openapi.json -o src/client      # TypeScript client
```

- **Version** your API (`/api/v1`) and never break old clients without a deprecation period.

## CI pipeline

```yaml
name: ci
on: [push, pull_request]
jobs:
  test:
    runs-on: ubuntu-latest
    services:
      postgres:
        image: postgres:17
        env: { POSTGRES_USER: test, POSTGRES_PASSWORD: test, POSTGRES_DB: test }
        ports: ["5433:5432"]
        options: --health-cmd "pg_isready -U test" --health-interval 5s --health-retries 10
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-python@v5
        with: { python-version: "3.13" }
      - run: pip install -r requirements.txt -r requirements-dev.txt
      - run: ruff check . && ruff format --check .
      - run: mypy app
      - run: alembic upgrade head && alembic downgrade base      # migrations work both ways
      - run: pytest --cov=app --cov-fail-under=80
      - run: pip-audit
```

## FastAPI production checklist

| ✅ | Item |
| --- | --- |
| ☐ | `response_model` on every endpoint; `extra="forbid"` on inputs |
| ☐ | Secrets via environment; `DEBUG`/docs off where appropriate |
| ☐ | Per-request DB sessions; pool sized for all instances |
| ☐ | Timeouts on every outbound call; retries only for idempotent calls |
| ☐ | Auth + ownership tests (401/403/404) |
| ☐ | Health and readiness endpoints; graceful shutdown |
| ☐ | JSON logs with request IDs; metrics and alerts |
| ☐ | Migrations run as a deploy step; backwards-compatible |
| ☐ | Rate limits and CORS allow-list |
| ☐ | Dependency and container scanning in CI |

## Common mistakes

| Mistake | Fix |
| --- | --- |
| Tests against SQLite when production is PostgreSQL | Same engine in tests (container) |
| Shared state between tests | Rollback fixture; clear `dependency_overrides` |
| Mocking the DB so the test proves nothing | Real database, mock third parties |
| `--reload` or one worker in production without thinking | Right worker count; managed restarts |
| Running migrations in every replica at startup | One deploy step |
| No `/ready` check, so traffic hits unready pods | Readiness probe |
| Logging request bodies with passwords | Redact sensitive fields |
| Leaving `/docs` open on an internal admin API | Disable or protect |

## Key takeaways

- Test with **`httpx.AsyncClient`**, **`dependency_overrides`** and a **real PostgreSQL with per-test rollback**.
- Cover **auth, ownership, validation and query behaviour**, not just the happy path.
- Run **Uvicorn/Gunicorn workers** (or one per pod) in a **non-root Docker image** with health and readiness probes.
- Ship **JSON logs, Prometheus metrics, OpenTelemetry traces** and **Sentry**.
- Automate lint, types, migrations and tests in **CI**, and generate typed clients from OpenAPI.
