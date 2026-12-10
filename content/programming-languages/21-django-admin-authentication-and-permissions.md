---
title: "Django Admin, Authentication and Permissions"
summary: "Customise the built-in admin, use the auth system with a custom user model, login and logout flows, password handling, groups and permissions, object-level access, sessions and two-factor or social login options."
level: Intermediate
tags: [languages, python, django, admin, authentication, permissions, custom-user-model, sessions]
---

## The big idea

Two of Django's biggest time-savers: an **admin site** that gives you a working back office from your models in minutes, and an **auth system** with users, groups, permissions, sessions and secure password hashing already done.

## The admin site

```python
# shop/admin.py
from django.contrib import admin
from .models import Product, Category, Order, OrderItem

@admin.register(Product)
class ProductAdmin(admin.ModelAdmin):
    list_display = ["name", "sku", "category", "price_display", "stock", "status"]
    list_filter = ["status", "category"]
    search_fields = ["name", "sku"]
    list_editable = ["stock", "status"]               # edit in the list view
    list_select_related = ["category"]                # avoid N+1 in the list page
    prepopulated_fields = {"slug": ("name",)}
    readonly_fields = ["created_at", "updated_at"]
    autocomplete_fields = ["category"]                # searchable dropdown for big tables
    date_hierarchy = "created_at"
    actions = ["archive_selected"]

    @admin.display(description="Price", ordering="price_cents")
    def price_display(self, obj):
        return f"${obj.price_cents / 100:,.2f}"

    @admin.action(description="Archive selected products")
    def archive_selected(self, request, queryset):
        n = queryset.update(status="archived")
        self.message_user(request, f"{n} products archived.")

class OrderItemInline(admin.TabularInline):           # edit related rows on the parent page
    model = OrderItem
    extra = 0
    raw_id_fields = ["product"]

@admin.register(Order)
class OrderAdmin(admin.ModelAdmin):
    inlines = [OrderItemInline]
    list_display = ["id", "user", "status", "created_at"]
    list_filter = ["status", ("created_at", admin.DateFieldListFilter)]
```

| Option | Effect |
| --- | --- |
| `list_display`, `list_filter`, `search_fields` | The list page's columns, side filters and search box |
| `inlines` | Edit child rows (order items) inline |
| `actions` | Bulk operations on selected rows |
| `readonly_fields`, `fieldsets` | Control the edit form layout and what's editable |
| `get_queryset()` / `has_*_permission()` | Restrict rows or actions per user |

> ⚠️ The admin is for **trusted staff**, not customers. Put it on a non-obvious URL, require 2FA or a VPN, and don't build your public product on it.

## Authentication basics

Django ships with `django.contrib.auth`: a `User` model, password hashing (PBKDF2 by default; Argon2 optional), login/logout views, password reset flows, sessions.

```python
# config/urls.py
urlpatterns = [
    path("accounts/", include("django.contrib.auth.urls")),   # login, logout, password_change, password_reset...
]
# settings.py
LOGIN_URL = "login"
LOGIN_REDIRECT_URL = "shop:list"
LOGOUT_REDIRECT_URL = "shop:list"
```

```html
<!-- templates/registration/login.html -->
<form method="post">{% csrf_token %}{{ form.as_p }}<button>Log in</button></form>
```

```python
from django.contrib.auth import authenticate, login, logout

def custom_login(request):
    user = authenticate(request, username=request.POST["email"], password=request.POST["password"])
    if user is not None:
        login(request, user)             # creates the session
```

### Who is the user?

```python
def dashboard(request):
    if request.user.is_authenticated:
        name = request.user.get_full_name()
```

In templates: `{% if user.is_authenticated %}Hi {{ user.first_name }}{% endif %}`.

## Always start with a custom user model

Changing the user model after the first migration is painful. Do it on day one, even if it's empty:

```python
# accounts/models.py
from django.contrib.auth.models import AbstractUser, BaseUserManager
from django.db import models

class UserManager(BaseUserManager):
    use_in_migrations = True
    def create_user(self, email, password=None, **extra):
        if not email:
            raise ValueError("Email is required")
        user = self.model(email=self.normalize_email(email), **extra)
        user.set_password(password)                       # hashes; never store raw
        user.save(using=self._db)
        return user
    def create_superuser(self, email, password, **extra):
        extra.setdefault("is_staff", True); extra.setdefault("is_superuser", True)
        return self.create_user(email, password, **extra)

class User(AbstractUser):
    username = None                                       # log in with email
    email = models.EmailField(unique=True)
    USERNAME_FIELD = "email"
    REQUIRED_FIELDS = []
    objects = UserManager()

# settings.py
AUTH_USER_MODEL = "accounts.User"
```

Reference users elsewhere via `settings.AUTH_USER_MODEL` (in model fields) or `get_user_model()` (in code).

## Protecting views

```python
from django.contrib.auth.decorators import login_required, permission_required, user_passes_test

@login_required
def account(request): ...

@permission_required("shop.change_product", raise_exception=True)    # 403 instead of redirect
def bulk_edit(request): ...

@user_passes_test(lambda u: u.is_staff)
def staff_only(request): ...
```

CBVs use `LoginRequiredMixin`, `PermissionRequiredMixin`, `UserPassesTestMixin`. Put mixins **first** in the base-class list.

## Permissions and groups

For every model Django creates four permissions: `add_`, `change_`, `delete_`, `view_` (for example `shop.change_product`).

```mermaid
flowchart LR
    U["👤 User"] --> G["👥 Group: Support"] --> P1["shop.view_order"]
    G --> P2["shop.change_order"]
    U -.->|"direct permission (rare)"| P3["shop.add_refund"]
```

```python
from django.contrib.auth.models import Group, Permission

support, _ = Group.objects.get_or_create(name="Support")
support.permissions.add(Permission.objects.get(codename="change_order"))
user.groups.add(support)

user.has_perm("shop.change_order")       # True via the group
```

**Assign permissions to groups, then users to groups**: it's far easier to audit. Superusers pass every check.

### Custom permissions

```python
class Order(models.Model):
    class Meta:
        permissions = [("refund_order", "Can refund an order")]

# check: user.has_perm("shop.refund_order")
```

### Object-level permissions: "only the owner"

Django's built-ins are **model-level** ("can edit any order"). For per-row rules, filter or check ownership yourself, or use `django-guardian` / `django-rules`.

```python
class OrderDetailView(LoginRequiredMixin, DetailView):
    def get_queryset(self):
        return Order.objects.filter(user=self.request.user)      # other users' orders → 404, not leaked
```

> 🔴 **IDOR (Insecure Direct Object Reference)**: `/orders/42/` must verify that order 42 belongs to the requester. Filter the queryset by user rather than trusting the ID in the URL.

## Passwords and sessions

```python
# settings.py
AUTH_PASSWORD_VALIDATORS = [
    {"NAME": "django.contrib.auth.password_validation.UserAttributeSimilarityValidator"},
    {"NAME": "django.contrib.auth.password_validation.MinimumLengthValidator", "OPTIONS": {"min_length": 12}},
    {"NAME": "django.contrib.auth.password_validation.CommonPasswordValidator"},
    {"NAME": "django.contrib.auth.password_validation.NumericPasswordValidator"},
]
PASSWORD_HASHERS = ["django.contrib.auth.hashers.Argon2PasswordHasher", "django.contrib.auth.hashers.PBKDF2PasswordHasher"]

SESSION_COOKIE_SECURE = True          # HTTPS only
SESSION_COOKIE_HTTPONLY = True        # not readable by JavaScript (default)
SESSION_COOKIE_AGE = 60 * 60 * 24 * 14
```

| Session backend | Notes |
| --- | --- |
| DB (default) | Simple, one query per request |
| Cache (Redis) | Fast; use `cached_db` for durability |
| Signed cookies | No server storage; limited size, can't revoke |

Call `request.session.flush()` (via `logout`) on logout. After a password change Django rotates the session hash, so other sessions are invalidated automatically.

## Sign-in options beyond passwords

| Need | Use |
| --- | --- |
| Google, GitHub, Microsoft login | `django-allauth` (also email verification, MFA) |
| Two-factor authentication | `django-allauth` MFA or `django-otp` |
| Enterprise SSO (SAML/OIDC) | `django-allauth`, `mozilla-django-oidc`, or an IdP such as Keycloak/Auth0 |
| API tokens / JWT | Django REST Framework token auth, `djangorestframework-simplejwt` (see the DRF lesson) |
| Brute-force protection | `django-axes` or rate limiting at the proxy |

## Auth flow overview

```mermaid
sequenceDiagram
    participant B as Browser
    participant D as Django
    participant DB as Database
    B->>D: POST /accounts/login (email, password, CSRF token)
    D->>DB: Fetch user, verify hash
    D->>DB: Create session row
    D-->>B: Set-Cookie sessionid (HttpOnly, Secure)
    B->>D: GET /orders (cookie)
    D->>DB: Load session → user → check permission
    D-->>B: 200 page for this user only
```

## Common mistakes

| Mistake | Fix |
| --- | --- |
| Default `User` model in a real project | Custom user model from the first migration |
| Storing passwords yourself | `set_password()` / `create_user()` |
| Checking only that a user is logged in | Also check permission and ownership |
| `/orders/<id>/` returning any order | Filter by `request.user` |
| Giving everyone `is_staff` | Groups with narrow permissions |
| Exposing `/admin/` publicly with weak passwords | 2FA, rate limits, IP allow-list |
| Long-lived sessions without HTTPS | `SESSION_COOKIE_SECURE=True`, HSTS |

## Key takeaways

- The **admin** is a free back office: tune it with `list_display`, filters, inlines and actions; keep it for staff.
- Start with a **custom user model** and use `AUTH_USER_MODEL`.
- Protect views with `login_required`, permissions and **ownership filtering** (avoid IDOR).
- Manage permissions via **groups**; add custom permissions in `Meta`.
- For social login, MFA and SSO use proven packages (**allauth**, **django-otp**).
