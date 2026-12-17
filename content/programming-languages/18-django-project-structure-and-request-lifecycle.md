---
title: "Django: Project Structure and the Request Lifecycle"
summary: "Start Django properly: how a request travels through middleware, URLs, views and templates, the MVT pattern, projects vs apps, settings per environment, and a worked blog project scaffold."
level: Beginner
tags: [languages, python, django, mvt, settings, urls, middleware]
---

## The big idea

**Django** is a "batteries-included" web framework: ORM, migrations, admin, authentication, forms, templates, security protections and a test runner all ship in the box. Where Flask or FastAPI give you a toolbox, Django gives you a **fully equipped workshop with house rules**. That's why it's loved for content sites, SaaS back offices and anything with lots of data and users.

> Django follows **MVT**: **M**odel (data), **V**iew (logic), **T**emplate (HTML). It's MVC with the "controller" role played by the framework's URL router.

```mermaid
flowchart LR
    B[🌐 Browser] --> M1["Middleware<br/>(security, sessions, auth)"]
    M1 --> U{{"urls.py<br/>route match"}}
    U --> V["views.py<br/>logic"]
    V <--> MO[("models.py<br/>ORM ↔ database")]
    V --> T["Template<br/>HTML"]
    T --> M2["Middleware (response)"] --> B
```

## Install and create a project

```bash
python -m venv .venv && source .venv/bin/activate
pip install "django>=5.1"
django-admin startproject config .        # the PROJECT (settings, root urls)
python manage.py startapp blog            # an APP (a feature module)
python manage.py runserver                # http://127.0.0.1:8000
```

```text
mysite/
├── manage.py                  # command-line entry: runserver, migrate, test...
├── config/                    # PROJECT package
│   ├── settings.py            # all configuration
│   ├── urls.py                # root URL table
│   ├── asgi.py / wsgi.py      # server entry points
└── blog/                      # an APP
    ├── models.py              # tables
    ├── views.py               # request handlers
    ├── urls.py                # app routes (you create this)
    ├── admin.py               # admin registration
    ├── forms.py               # (you create) forms
    ├── tests.py
    ├── migrations/            # schema history
    └── templates/blog/        # HTML
```

| Term | Meaning |
| --- | --- |
| **Project** | The whole site: settings and root routing |
| **App** | A reusable feature module (blog, accounts, billing); register it in `INSTALLED_APPS` |
| **Migration** | A versioned change to the database schema |
| **`manage.py`** | Wrapper that loads your settings and runs commands |

> 💡 Create apps around **business capabilities** (orders, accounts, catalogue), not technical layers. This keeps boundaries like the modular monolith in the architecture course.

## Settings you must understand

```python
# config/settings.py (key parts)
from pathlib import Path
import os

BASE_DIR = Path(__file__).resolve().parent.parent

SECRET_KEY = os.environ["DJANGO_SECRET_KEY"]       # never hard-code in production
DEBUG = os.environ.get("DJANGO_DEBUG") == "1"
ALLOWED_HOSTS = os.environ.get("ALLOWED_HOSTS", "").split(",")

INSTALLED_APPS = [
    "django.contrib.admin", "django.contrib.auth", "django.contrib.contenttypes",
    "django.contrib.sessions", "django.contrib.messages", "django.contrib.staticfiles",
    "blog",                                         # your app
]

MIDDLEWARE = [                                      # order matters: top-down on request, bottom-up on response
    "django.middleware.security.SecurityMiddleware",
    "django.contrib.sessions.middleware.SessionMiddleware",
    "django.middleware.common.CommonMiddleware",
    "django.middleware.csrf.CsrfViewMiddleware",
    "django.contrib.auth.middleware.AuthenticationMiddleware",
    "django.contrib.messages.middleware.MessageMiddleware",
    "django.middleware.clickjacking.XFrameOptionsMiddleware",
]

ROOT_URLCONF = "config.urls"

DATABASES = {
    "default": {
        "ENGINE": "django.db.backends.postgresql",
        "NAME": os.environ.get("DB_NAME", "mysite"),
        "USER": os.environ.get("DB_USER", "mysite"),
        "PASSWORD": os.environ.get("DB_PASSWORD", ""),
        "HOST": os.environ.get("DB_HOST", "localhost"),
    }
}

LANGUAGE_CODE = "en-us"
TIME_ZONE = "UTC"
USE_TZ = True                                       # store aware datetimes
STATIC_URL = "static/"
STATIC_ROOT = BASE_DIR / "staticfiles"              # collectstatic target
DEFAULT_AUTO_FIELD = "django.db.models.BigAutoField"
```

### Split settings per environment

```text
config/settings/
├── base.py        # shared
├── dev.py         # from .base import *; DEBUG = True; sqlite
└── prod.py        # from .base import *; security flags, real DB, logging
```

Choose with `DJANGO_SETTINGS_MODULE=config.settings.prod`. Read secrets from environment variables (or `django-environ`), never from git.

## URLs: routing

```python
# config/urls.py
from django.contrib import admin
from django.urls import path, include

urlpatterns = [
    path("admin/", admin.site.urls),
    path("blog/", include("blog.urls")),         # delegate to the app
]

# blog/urls.py
from django.urls import path
from . import views

app_name = "blog"                                # namespace: reverse("blog:detail", ...)
urlpatterns = [
    path("", views.post_list, name="list"),
    path("<slug:slug>/", views.post_detail, name="detail"),
    path("<int:year>/<int:month>/", views.archive, name="archive"),
]
```

| Converter | Matches |
| --- | --- |
| `<int:id>` | digits → `int` |
| `<slug:slug>` | letters, digits, `-`, `_` |
| `<uuid:id>` | UUID |
| `<str:name>` | any non-empty text without `/` |
| `<path:p>` | text including `/` |

Always **name** your URLs and generate links with `reverse()` / `{% url %}` instead of hard-coding paths.

```python
from django.urls import reverse
reverse("blog:detail", kwargs={"slug": "hello-world"})      # "/blog/hello-world/"
```

## A first view and template

```python
# blog/views.py
from django.shortcuts import render, get_object_or_404
from .models import Post

def post_list(request):
    posts = Post.objects.filter(published=True).order_by("-created_at")
    return render(request, "blog/post_list.html", {"posts": posts})

def post_detail(request, slug):
    post = get_object_or_404(Post, slug=slug, published=True)    # 404 instead of a 500
    return render(request, "blog/post_detail.html", {"post": post})
```

```html
<!-- blog/templates/blog/post_list.html -->
{% extends "base.html" %}
{% block content %}
  <h1>Latest posts</h1>
  {% for post in posts %}
    <article>
      <h2><a href="{% url 'blog:detail' post.slug %}">{{ post.title }}</a></h2>
      <p>{{ post.body|truncatewords:30 }}</p>
      <small>{{ post.created_at|date:"j M Y" }}</small>
    </article>
  {% empty %}
    <p>No posts yet.</p>
  {% endfor %}
{% endblock %}
```

Templates **auto-escape** output, which blocks most XSS. Don't use `|safe` on user content.

## The request and response objects

```python
def example(request):
    request.method              # "GET", "POST"
    request.GET.get("page", 1)  # query string ?page=2
    request.POST["email"]       # form body
    request.user                # set by AuthenticationMiddleware (AnonymousUser if not logged in)
    request.session["cart"] = [] # per-user server-side storage
    request.headers["User-Agent"]

    # Responses
    # HttpResponse("text"), JsonResponse({...}), redirect("blog:list"), render(...)
```

## Middleware: code around every request

```python
# blog/middleware.py
import time, logging
logger = logging.getLogger(__name__)

class TimingMiddleware:
    def __init__(self, get_response):
        self.get_response = get_response              # the next layer

    def __call__(self, request):
        start = time.perf_counter()
        response = self.get_response(request)         # run the rest (views etc.)
        logger.info("%s %s %.1fms", request.method, request.path, (time.perf_counter() - start) * 1000)
        return response
```

Add `"blog.middleware.TimingMiddleware"` to `MIDDLEWARE`. Good uses: logging, request IDs, tenant resolution, headers.

## The development loop

```bash
python manage.py makemigrations      # generate migration files from model changes
python manage.py migrate             # apply them
python manage.py createsuperuser     # admin login
python manage.py shell               # interactive Python with Django loaded
python manage.py check --deploy      # security/production warnings
python manage.py test                # run tests
```

## Common mistakes

| Mistake | Fix |
| --- | --- |
| `DEBUG=True` in production | Environment flag; run `check --deploy` |
| Committing `SECRET_KEY` | Read from the environment |
| One giant app | Split by business capability |
| Hard-coded URLs | `{% url %}` and `reverse()` |
| Business logic inside views and templates | Move it to models, managers or a `services.py` |
| Forgetting `makemigrations` | Commit migration files with the code |

## Key takeaways

- Django is **batteries-included**; **MVT**: models, views, templates, with URLs routing to views.
- A **project** holds settings; **apps** hold features.
- A request flows: **middleware, URL router, view, (model, template), response**.
- Use **named URLs**, environment-based **settings**, and keep secrets out of git.
