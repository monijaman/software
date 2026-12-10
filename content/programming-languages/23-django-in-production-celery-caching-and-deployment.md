---
title: "Django in Production: Celery, Caching, Security and Deployment"
summary: "Take Django live: background jobs with Celery, caching with Redis, signals, logging, the security checklist, Gunicorn and Nginx or Docker, static files, health checks and zero-downtime releases."
level: Advanced
tags: [languages, python, django, celery, redis, caching, gunicorn, deployment, security]
---

## The big idea

`runserver` is for development. A production Django system adds a **process manager and web server**, a **real database**, **cache**, **background workers**, **static file serving**, **HTTPS**, **monitoring** and a **repeatable deploy**.

```mermaid
flowchart LR
    U[👤 Users] --> CDN[CDN] --> NG["Nginx<br/>TLS, static, buffering"]
    NG --> G["Gunicorn / Uvicorn<br/>Django workers"]
    G --> DB[("PostgreSQL")]
    G --> R[("Redis<br/>cache + sessions + broker")]
    G -->|"enqueue job"| R
    R --> CW["Celery workers"] --> DB
    CB["Celery beat<br/>scheduler"] --> R
    G --> S3[("Object storage<br/>media files")]
```

## Background jobs with Celery

Anything slow or unreliable (emails, PDFs, image processing, webhooks, reports) should **not** run inside a web request.

```python
# config/celery.py
import os
from celery import Celery
os.environ.setdefault("DJANGO_SETTINGS_MODULE", "config.settings.prod")
app = Celery("config")
app.config_from_object("django.conf:settings", namespace="CELERY")
app.autodiscover_tasks()

# config/__init__.py
from .celery import app as celery_app
__all__ = ["celery_app"]

# settings.py
CELERY_BROKER_URL = os.environ["REDIS_URL"]
CELERY_TASK_ACKS_LATE = True                 # re-run if a worker dies mid-task
CELERY_TASK_TIME_LIMIT = 300
```

```python
# shop/tasks.py
from celery import shared_task
from django.core.mail import send_mail

@shared_task(bind=True, autoretry_for=(ConnectionError,), retry_backoff=True, retry_kwargs={"max_retries": 5})
def send_order_confirmation(self, order_id):
    order = Order.objects.select_related("user").get(pk=order_id)      # pass IDs, not objects
    send_mail("Your order", f"Order #{order.pk} confirmed", None, [order.user.email])
```

```python
# in the service, AFTER the DB commit
transaction.on_commit(lambda: send_order_confirmation.delay(order.pk))
```

```bash
celery -A config worker -l info --concurrency 4
celery -A config beat -l info          # periodic tasks (cron-like)
```

| Rule | Why |
| --- | --- |
| Pass **IDs**, not model instances | Data may change; instances aren't JSON |
| Make tasks **idempotent** | Retries and duplicates happen |
| Use `on_commit` | Avoid the task running before the row exists |
| Set **time limits and retries with backoff** | Don't let a task hang forever or hammer a down service |
| Separate queues for slow vs urgent | Reports must not delay password-reset emails |

Lighter options: **Django-Q2**, **Huey**, **RQ**, or the new **`django.tasks`** interface backed by a worker library as it matures.

## Caching

```python
# settings.py
CACHES = {
    "default": {
        "BACKEND": "django.core.cache.backends.redis.RedisCache",
        "LOCATION": os.environ["REDIS_URL"],
        "TIMEOUT": 300,
    }
}
```

| Level | How | Example |
| --- | --- | --- |
| **Per-view** | `@cache_page(60)` | Public, same-for-everyone pages |
| **Template fragment** | `{% cache 300 sidebar request.user.id %}` | Expensive sidebar |
| **Low-level** | `cache.get/set` | Computed results |
| **HTTP / CDN** | `Cache-Control`, `ETag` | Static and public API responses |

```python
from django.core.cache import cache

def top_products():
    key = "top_products:v1"
    data = cache.get(key)
    if data is None:
        data = list(Product.objects.active().order_by("-sales")[:10].values("id", "name"))
        cache.set(key, data, 300)                      # TTL
    return data

# invalidate on change
def on_product_saved(sender, instance, **kw):
    cache.delete("top_products:v1")
```

Cache **after** you've fixed slow queries. Version your keys (`:v1`), include tenant and user where data differs, and prefer short TTLs over clever invalidation. See the caching lesson in the backend course for stampede and invalidation patterns.

## Signals: use sparingly

```python
from django.db.models.signals import post_save
from django.dispatch import receiver

@receiver(post_save, sender=User)
def create_profile(sender, instance, created, **kwargs):
    if created:
        Profile.objects.create(user=instance)
```

Signals hide control flow. For core business steps prefer **explicit service calls**; keep signals for decoupled reactions and third-party apps. Register them in `AppConfig.ready()`.

## Logging and monitoring

```python
LOGGING = {
    "version": 1,
    "disable_existing_loggers": False,
    "formatters": {"json": {"()": "pythonjsonlogger.json.JsonFormatter", "format": "%(asctime)s %(levelname)s %(name)s %(message)s"}},
    "handlers": {"console": {"class": "logging.StreamHandler", "formatter": "json"}},
    "root": {"handlers": ["console"], "level": "INFO"},
}
```

Log to **stdout** (containers collect it). Add **Sentry** for errors, **OpenTelemetry** or **Prometheus** metrics, and a health endpoint:

```python
def health(request):
    from django.db import connection
    with connection.cursor() as c: c.execute("SELECT 1")
    return JsonResponse({"status": "ok"})
```

## Production security checklist

```bash
python manage.py check --deploy       # lists what's missing
```

```python
DEBUG = False
ALLOWED_HOSTS = ["shop.example.com"]
SECURE_SSL_REDIRECT = True
SECURE_HSTS_SECONDS = 31536000
SECURE_HSTS_INCLUDE_SUBDOMAINS = True
SESSION_COOKIE_SECURE = True
CSRF_COOKIE_SECURE = True
SECURE_CONTENT_TYPE_NOSNIFF = True
SECURE_PROXY_SSL_HEADER = ("HTTP_X_FORWARDED_PROTO", "https")      # behind Nginx/ELB
CSRF_TRUSTED_ORIGINS = ["https://shop.example.com"]
```

| Area | Practice |
| --- | --- |
| **Secrets** | Environment or a secret manager; rotate `SECRET_KEY` carefully |
| **Dependencies** | `pip-audit` / Dependabot; pin versions |
| **Injection** | ORM or parameterised SQL only; never f-strings in SQL |
| **XSS** | Keep auto-escaping; add a Content-Security-Policy (`django-csp`) |
| **CSRF** | Keep the middleware; `{% csrf_token %}` |
| **Uploads** | Validate type and size; store in object storage |
| **Rate limiting** | At the proxy, or `django-ratelimit` / DRF throttles |
| **Admin** | 2FA and restricted network access |

## Serving the app

### Gunicorn (WSGI) or Uvicorn (ASGI)

```bash
gunicorn config.wsgi:application --workers 4 --bind 0.0.0.0:8000 --timeout 30
# async / websockets:
gunicorn config.asgi:application -k uvicorn_worker.UvicornWorker --workers 4
```

Rule of thumb: workers ≈ `2 × CPU cores + 1` for sync apps. Django's async views help with **I/O fan-out**, but the ORM is mostly synchronous, so don't expect miracles.

### Static files

```python
# WhiteNoise: serve static files from the app process (simple deployments)
MIDDLEWARE.insert(1, "whitenoise.middleware.WhiteNoiseMiddleware")
STORAGES = {"staticfiles": {"BACKEND": "whitenoise.storage.CompressedManifestStaticFilesStorage"}}
```

```bash
python manage.py collectstatic --noinput
```

Or serve `STATIC_ROOT` from Nginx or a CDN, and media from S3 through `django-storages`.

### Nginx in front

```nginx
server {
    listen 443 ssl http2;
    server_name shop.example.com;

    location /static/ { alias /var/www/shop/staticfiles/; expires 30d; }
    location / {
        proxy_pass http://127.0.0.1:8000;
        proxy_set_header Host $host;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_set_header X-Real-IP $remote_addr;
    }
}
```

### Docker + Compose

```dockerfile
FROM python:3.13-slim
ENV PYTHONUNBUFFERED=1 PYTHONDONTWRITEBYTECODE=1
WORKDIR /app
COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt
COPY . .
RUN python manage.py collectstatic --noinput
RUN useradd -m app && chown -R app /app
USER app                                       # don't run as root
CMD ["gunicorn", "config.wsgi:application", "--bind", "0.0.0.0:8000", "--workers", "4"]
```

```yaml
# docker-compose.yml (excerpt)
services:
  web:     { build: ., env_file: .env, depends_on: [db, redis], ports: ["8000:8000"] }
  worker:  { build: ., command: celery -A config worker -l info, env_file: .env, depends_on: [db, redis] }
  beat:    { build: ., command: celery -A config beat -l info,   env_file: .env, depends_on: [redis] }
  db:      { image: postgres:17, volumes: ["pgdata:/var/lib/postgresql/data"], environment: { POSTGRES_PASSWORD: ${DB_PASSWORD} } }
  redis:   { image: redis:7 }
volumes: { pgdata: {} }
```

## Zero-downtime release flow

```mermaid
flowchart LR
    A["Build image + run tests"] --> B["Run migrations<br/>(backwards-compatible)"] --> C["Start new web + worker containers"] --> D{"Health check OK?"} -->|yes| E["Shift traffic, stop old"]
    D -->|no| F["Roll back to previous image"]
```

1. Tests pass in CI; build one immutable image.
2. Run **migrations first**, written so the **old code still works** (expand/contract).
3. Start new containers, health-check, then shift traffic.
4. Restart Celery workers with the new code (graceful shutdown finishes current tasks).
5. Keep the previous image so rollback is one command.

## Performance checklist

| Check | Tool |
| --- | --- |
| Query count and slow queries | `django-debug-toolbar` (dev), `pg_stat_statements`, APM |
| Missing indexes | `EXPLAIN ANALYZE`, `Meta.indexes` |
| DB connections | `CONN_MAX_AGE`, or PgBouncer for many workers |
| Heavy work in requests | Move to Celery |
| Repeated computations | Cache with TTL |
| Large responses | Pagination, gzip (Nginx), `.only()` / `.values()` |

## Common mistakes

| Mistake | Fix |
| --- | --- |
| Running `runserver` in production | Gunicorn or Uvicorn behind Nginx |
| `DEBUG=True` live | Environment flag; `check --deploy` in CI |
| Sending email inside the request | Celery task after commit |
| Non-idempotent tasks | Idempotency keys, upserts |
| Local disk for uploads on multiple servers | S3 via `django-storages` |
| Migrations that break the running version | Expand, deploy, contract |
| No health check or alerting | `/health/`, Sentry, uptime monitor |

## Key takeaways

- Production Django = **Nginx + Gunicorn/Uvicorn + PostgreSQL + Redis + Celery**.
- Offload slow or flaky work to **Celery**, enqueued with `on_commit`, with idempotent tasks and retries.
- **Cache** results after fixing queries; version keys and prefer short TTLs.
- Run `check --deploy`, enable HTTPS and secure cookies, and keep secrets out of code.
- Ship **immutable images**, backwards-compatible migrations and health-checked rollouts.
