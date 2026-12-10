---
title: "Python Tooling: Packaging, Quality and Testing"
summary: "Set up a professional Python project: uv and pyproject.toml, ruff, mypy, pytest fixtures, parametrization and mocking, logging, pathlib, configuration with environment variables, and CI."
level: Intermediate
tags: [languages, python, uv, pyproject, ruff, mypy, pytest, logging, packaging]
---

## The big idea

Writing Python is one skill; **shipping it reliably** is another. A professional project has: isolated dependencies, one config file, an auto-formatter and linter, type checking, tests, logging and a CI pipeline. Set these up once and every future change is safer.

```mermaid
flowchart LR
    C["✍️ Code"] --> F["🧹 ruff format + lint"] --> T["🔎 mypy / pyright"] --> P["🧪 pytest"] --> CI["🤖 CI on every push"] --> R["📦 Build + deploy"]
```

## Project layout

```text
shop-api/
├── pyproject.toml          # ONE config file: metadata, deps, tool settings
├── uv.lock                 # exact versions (commit it for apps)
├── .python-version         # e.g. 3.13
├── src/
│   └── shop/
│       ├── __init__.py
│       ├── main.py
│       ├── config.py
│       └── orders/
│           ├── __init__.py
│           └── service.py
└── tests/
    ├── conftest.py
    └── test_orders.py
```

The **`src/` layout** stops you accidentally importing the local folder instead of the installed package.

## Dependencies and environments with uv

**uv** is a very fast, all-in-one tool (it replaces pip, venv, pip-tools and pyenv for most uses). `pip` + `venv` + `requirements.txt` still work; the ideas are identical.

```bash
uv init shop-api && cd shop-api
uv add fastapi "pydantic>=2"            # runtime dependency
uv add --dev pytest ruff mypy           # development-only
uv sync                                  # create .venv and install locked versions
uv run pytest                            # run inside the environment
uv run python -m shop.main
```

```toml
# pyproject.toml
[project]
name = "shop"
version = "0.1.0"
requires-python = ">=3.12"
dependencies = ["fastapi>=0.115", "pydantic>=2"]

[dependency-groups]
dev = ["pytest>=8", "ruff", "mypy"]

[tool.ruff]
line-length = 100
[tool.ruff.lint]
select = ["E", "F", "I", "B", "UP", "SIM", "ASYNC"]   # errors, pyflakes, imports, bugbear, upgrades

[tool.mypy]
strict = true

[tool.pytest.ini_options]
testpaths = ["tests"]
addopts = "-q --strict-markers"
```

| Concept | Meaning |
| --- | --- |
| **Virtual environment** | Isolated site-packages per project |
| **Lock file** | Exact versions of every transitive dependency, so builds are reproducible |
| **Dev dependencies** | Tools not needed at runtime |
| **Pinning** | Apps: lock exactly. Libraries: allow ranges |

## Linting and formatting with ruff

```bash
uv run ruff format .            # formatter (Black-compatible)
uv run ruff check . --fix       # linter with auto-fixes
```

Ruff replaces flake8, isort, pyupgrade and Black, and runs in milliseconds. Fix lint **before** review so humans discuss design, not commas.

## Type checking with mypy or pyright

```python
def total(prices: list[float], tax_rate: float = 0.0) -> float:
    return sum(prices) * (1 + tax_rate)

total(["10"])      # ❌ mypy: list[str] is not list[float], caught before running
```

Start with `strict = true` on new code, or enable it per module on legacy code. Types are **checked by tools, not at runtime**; use Pydantic when you need runtime validation.

## Configuration with environment variables

```python
# config.py: 12-factor style: config comes from the environment
from pydantic_settings import BaseSettings, SettingsConfigDict

class Settings(BaseSettings):
    model_config = SettingsConfigDict(env_file=".env", env_prefix="SHOP_")
    database_url: str
    debug: bool = False
    stripe_key: str

settings = Settings()          # fails fast at startup if something is missing
```

Never commit secrets; commit `.env.example` and add `.env` to `.gitignore`.

## Everyday standard-library helpers

```python
from pathlib import Path
import json, logging
from datetime import datetime, timezone, timedelta

# pathlib: objects instead of string paths
data_dir = Path(__file__).parent / "data"
for csv in data_dir.glob("*.csv"):
    text = csv.read_text(encoding="utf-8")

cfg = json.loads(Path("config.json").read_text())

# timezone-aware datetimes: always store UTC
now = datetime.now(timezone.utc)
expires = now + timedelta(hours=1)
```

### Logging, not print

```python
import logging

logger = logging.getLogger(__name__)           # one logger per module

def charge(order_id: str, cents: int):
    logger.info("charging order", extra={"order_id": order_id, "cents": cents})
    try:
        ...
    except Exception:
        logger.exception("charge failed", extra={"order_id": order_id})   # includes the traceback
        raise

# once, at startup
logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s %(message)s")
```

| Level | Use |
| --- | --- |
| `DEBUG` | Detail for developers |
| `INFO` | Normal events (order created) |
| `WARNING` | Odd but handled |
| `ERROR` / `exception` | Something failed |

Use **structured (JSON) logs** in production and never log secrets or personal data.

## Testing with pytest in depth

### Basics and parametrization

```python
# tests/test_pricing.py
import pytest
from shop.pricing import apply_discount

def test_ten_percent_off():
    assert apply_discount(100, 10) == 90

@pytest.mark.parametrize(
    ("price", "percent", "expected"),
    [(100, 0, 100), (100, 50, 50), (80, 25, 60), (0, 10, 0)],
)
def test_discount_table(price, percent, expected):
    assert apply_discount(price, percent) == expected

def test_rejects_negative_percent():
    with pytest.raises(ValueError, match="percent"):
        apply_discount(100, -5)
```

### Fixtures: reusable setup and teardown

```python
# tests/conftest.py
import pytest
from shop.db import make_engine, Base
from sqlalchemy.orm import Session

@pytest.fixture(scope="session")
def engine():
    eng = make_engine("sqlite:///:memory:")
    Base.metadata.create_all(eng)
    return eng

@pytest.fixture
def db(engine):
    with Session(engine) as session:
        yield session                 # test runs here
        session.rollback()            # isolation: undo changes after each test

@pytest.fixture
def paid_order(db):
    order = Order(total=1000, status="paid")
    db.add(order); db.flush()
    return order
```

Tests request fixtures **by parameter name**: `def test_refund(db, paid_order): ...`. Built-ins you'll use daily: `tmp_path`, `monkeypatch`, `capsys`, `caplog`.

### Mocking the outside world

```python
from unittest.mock import Mock, patch

def test_sends_email_on_signup():
    mailer = Mock()
    signup("a@b.com", mailer=mailer)                 # dependency injection: easiest
    mailer.send.assert_called_once_with("a@b.com", subject="Welcome")

def test_uses_current_time(monkeypatch):
    monkeypatch.setattr("shop.clock.now", lambda: datetime(2026, 1, 1))

@patch("shop.payments.stripe.Charge.create")         # patch where it is USED, not defined
def test_charge(mock_create):
    mock_create.return_value = {"id": "ch_1"}
    assert charge(500)["id"] == "ch_1"
```

> 💡 If something is hard to test, inject the dependency (pass the mailer or clock in) instead of patching globals.

### Async tests and coverage

```python
import pytest

@pytest.mark.asyncio                       # pip: pytest-asyncio
async def test_fetch_profile(client):
    r = await client.get("/profile/1")
    assert r.status_code == 200
```

```bash
uv run pytest --cov=shop --cov-report=term-missing --cov-fail-under=80
```

### The testing pyramid

```mermaid
flowchart TB
    E["🔺 Few end-to-end tests"] --> I["🔸 Some integration tests<br/>(real DB, real HTTP app)"] --> U["🟩 Many fast unit tests"]
```

## A minimal CI pipeline (GitHub Actions)

```yaml
name: ci
on: [push, pull_request]
jobs:
  test:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: astral-sh/setup-uv@v5
      - run: uv sync --frozen
      - run: uv run ruff check .
      - run: uv run ruff format --check .
      - run: uv run mypy src
      - run: uv run pytest --cov=shop --cov-fail-under=80
```

## Packaging and containers

```dockerfile
FROM python:3.13-slim
COPY --from=ghcr.io/astral-sh/uv:latest /uv /bin/uv
WORKDIR /app
COPY pyproject.toml uv.lock ./
RUN uv sync --frozen --no-dev --no-install-project      # cached dependency layer
COPY src ./src
RUN uv sync --frozen --no-dev
CMD ["uv", "run", "uvicorn", "shop.main:app", "--host", "0.0.0.0", "--port", "8000"]
```

To publish a library: `uv build` creates a wheel and sdist, `uv publish` uploads to PyPI.

## Common mistakes

| Mistake | Fix |
| --- | --- |
| Installing into the global Python | Always use a venv or `uv run` |
| No lock file for an app | Commit `uv.lock` |
| `print` debugging in production | `logging` with levels |
| Naive `datetime.now()` | Timezone-aware UTC |
| Tests that depend on order or shared state | Isolated fixtures, rollback |
| Mocking everything | Prefer real objects and fakes; mock only boundaries |
| Chasing 100% coverage | Cover behaviour that matters |

## Key takeaways

- One **`pyproject.toml`**, a **lock file**, and a **virtual environment** per project.
- **ruff** for format and lint, **mypy/pyright** for types, **pytest** for tests, all run in **CI**.
- Load config from **environment variables**, validated at startup.
- Use **logging**, **pathlib** and **timezone-aware datetimes**.
- Test with **parametrize, fixtures and dependency injection**; mock only at the edges.
