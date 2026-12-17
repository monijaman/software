---
title: "Django Models and the ORM in Depth"
summary: "Model design and the QuerySet API in detail: fields, relationships, Meta options, managers, filtering with Q and F, aggregation, select_related and prefetch_related to kill N+1, transactions, and safe migrations."
level: Intermediate
tags: [languages, python, django, orm, queryset, migrations, n-plus-one, transactions]
---

## The big idea

A **model** is a Python class that maps to a database table; each attribute is a column; each instance is a row. The **ORM** (Object-Relational Mapper) turns Python calls into SQL, so you write `Order.objects.filter(status="paid")` instead of hand-written queries.

```mermaid
flowchart LR
    C["class Order(models.Model)"] -->|makemigrations| M["Migration file"] -->|migrate| T[("orders table")]
    Q["Order.objects.filter(...)"] -->|compiles to| SQL["SELECT ... FROM orders WHERE ..."] --> T
```

## Defining models

```python
# shop/models.py
from django.db import models
from django.conf import settings
from django.utils import timezone

class Category(models.Model):
    name = models.CharField(max_length=80, unique=True)
    slug = models.SlugField(unique=True)

    class Meta:
        verbose_name_plural = "categories"
        ordering = ["name"]

    def __str__(self):
        return self.name


class Product(models.Model):
    class Status(models.TextChoices):
        DRAFT = "draft", "Draft"
        ACTIVE = "active", "Active"
        ARCHIVED = "archived", "Archived"

    category = models.ForeignKey(Category, on_delete=models.PROTECT, related_name="products")
    name = models.CharField(max_length=200)
    sku = models.CharField(max_length=40, unique=True)
    price_cents = models.PositiveIntegerField()                      # money as integers
    stock = models.PositiveIntegerField(default=0)
    status = models.CharField(max_length=10, choices=Status, default=Status.DRAFT)
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        indexes = [models.Index(fields=["category", "status"])]
        constraints = [
            models.CheckConstraint(condition=models.Q(price_cents__gte=0), name="price_non_negative"),
        ]

    def __str__(self):
        return f"{self.name} ({self.sku})"
```

### Common field types

| Field | Use |
| --- | --- |
| `CharField(max_length)` / `TextField` | Short / long text |
| `IntegerField`, `PositiveIntegerField`, `BigIntegerField` | Whole numbers |
| `DecimalField(max_digits, decimal_places)` | Exact money (or store integer cents) |
| `BooleanField`, `DateField`, `DateTimeField` | The obvious |
| `EmailField`, `URLField`, `SlugField`, `UUIDField` | Validated text types |
| `JSONField` | Semi-structured data |
| `FileField`, `ImageField` | Uploads (store files in S3, not the DB) |
| `ForeignKey`, `OneToOneField`, `ManyToManyField` | Relationships |

Useful options: `null=True` (DB allows NULL), `blank=True` (forms allow empty), `default`, `unique`, `db_index`, `choices`, `validators`. **For text fields prefer `blank=True` with empty string over `null=True`.**

### `on_delete` choices

| Option | Behaviour |
| --- | --- |
| `CASCADE` | Delete children too (order lines with their order) |
| `PROTECT` | Block deleting the parent while children exist |
| `SET_NULL` | Set the FK to NULL (needs `null=True`) |
| `SET_DEFAULT` / `DO_NOTHING` | Rare |

## Relationships

```mermaid
erDiagram
    CATEGORY ||--o{ PRODUCT : has
    ORDER ||--|{ ORDER_ITEM : contains
    PRODUCT ||--o{ ORDER_ITEM : "ordered as"
    USER ||--o{ ORDER : places
    USER ||--|| PROFILE : has
    PRODUCT }o--o{ TAG : tagged
```

```python
class Order(models.Model):
    user = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.PROTECT, related_name="orders")
    status = models.CharField(max_length=12, default="pending")
    created_at = models.DateTimeField(default=timezone.now)

class OrderItem(models.Model):
    order = models.ForeignKey(Order, on_delete=models.CASCADE, related_name="items")
    product = models.ForeignKey(Product, on_delete=models.PROTECT)
    quantity = models.PositiveIntegerField()
    unit_price_cents = models.PositiveIntegerField()        # snapshot the price at purchase time

class Tag(models.Model):
    name = models.CharField(max_length=40, unique=True)
    products = models.ManyToManyField(Product, related_name="tags", blank=True)

class Profile(models.Model):
    user = models.OneToOneField(settings.AUTH_USER_MODEL, on_delete=models.CASCADE)
    phone = models.CharField(max_length=30, blank=True)
```

- **Always use `settings.AUTH_USER_MODEL`** (and start projects with a custom user model, even an empty one) so you can extend users later.
- `related_name` is the reverse accessor: `category.products.all()`, `order.items.all()`.

## QuerySets

Every `Model.objects` call returns a lazy **QuerySet**: **no SQL runs until you iterate, slice with a step, call `len()`, `list()`, `bool()` or `.count()`/`.exists()`**.

```python
qs = Product.objects.filter(status="active")           # no query yet
qs = qs.filter(price_cents__lt=5000).order_by("-created_at")   # still none (chainable)
for p in qs[:10]:                                       # query runs here (LIMIT 10)
    print(p.name)
```

### Filtering lookups

```python
Product.objects.filter(name__icontains="phone")          # case-insensitive LIKE
Product.objects.filter(price_cents__range=(1000, 5000))
Product.objects.filter(category__slug="audio")           # follow a relation with __
Product.objects.filter(tags__name__in=["sale", "new"]).distinct()
Product.objects.exclude(status="archived")
Product.objects.filter(created_at__year=2026)
Product.objects.filter(description__isnull=True)
```

| Lookup | Meaning |
| --- | --- |
| `exact`, `iexact` | Equals / case-insensitive equals |
| `contains`, `icontains`, `startswith`, `endswith` | Text matching |
| `gt`, `gte`, `lt`, `lte`, `range` | Comparisons |
| `in` | Membership |
| `isnull` | NULL check |
| `date`, `year`, `month` | Date parts |

### `Q` objects (OR / NOT) and `F` expressions (use other columns)

```python
from django.db.models import Q, F

Product.objects.filter(Q(status="active") & (Q(stock__lte=5) | Q(name__icontains="limited")))
Product.objects.filter(~Q(category__slug="archive"))

# Atomic update in the database: avoids read-modify-write races
Product.objects.filter(pk=7).update(stock=F("stock") - 1)

Product.objects.filter(stock__lt=F("reorder_level"))     # compare two columns
```

### Get, create and update

```python
p = Product.objects.get(sku="A100")                       # raises DoesNotExist / MultipleObjectsReturned
p = Product.objects.filter(sku="A100").first()            # None if missing
obj, created = Product.objects.get_or_create(sku="A100", defaults={"name": "Widget", "price_cents": 999, "category": cat})
Product.objects.update_or_create(sku="A100", defaults={"stock": 10})

Product.objects.bulk_create([Product(...), Product(...)])                   # one INSERT
Product.objects.filter(status="draft").update(status="archived")             # one UPDATE, skips save()/signals
p.save(update_fields=["stock"])                                              # write only some columns
p.delete()
```

### Aggregation and annotation

```python
from django.db.models import Count, Sum, Avg, Max

Product.objects.aggregate(avg=Avg("price_cents"), top=Max("price_cents"))    # → one dict

# annotate: add a computed column per row
cats = Category.objects.annotate(n=Count("products")).filter(n__gt=0).order_by("-n")

revenue = (OrderItem.objects
    .filter(order__status="paid")
    .values("product__name")                                                  # GROUP BY product
    .annotate(total=Sum(F("quantity") * F("unit_price_cents")))
    .order_by("-total")[:10])
```

## The N+1 query problem 🔴

```python
# ❌ 1 query for orders + 1 per order for the user + 1 per order for items = 1 + N + N
for order in Order.objects.all():
    print(order.user.email, [i.product.name for i in order.items.all()])
```

Fix with eager loading:

```python
orders = (Order.objects
    .select_related("user")                                    # SQL JOIN: for FK / one-to-one
    .prefetch_related("items__product"))                       # 2nd query + Python join: for reverse FK / M2M
```

| | `select_related` | `prefetch_related` |
| --- | --- | --- |
| Relationship | ForeignKey, OneToOne (single object) | Reverse FK, ManyToMany (many objects) |
| How | One SQL JOIN | Extra query per relation, joined in Python |

Use `Prefetch("items", queryset=OrderItem.objects.select_related("product"))` to customise. Other tools: `.only()` / `.defer()` for fewer columns, `.values()` / `.values_list()` for plain dicts and tuples, `.iterator()` for huge results, `.exists()` instead of `if qs:`.

**Debug queries:**

```python
from django.db import connection, reset_queries
from django.test.utils import CaptureQueriesContext

with CaptureQueriesContext(connection) as ctx:
    list(orders)
print(len(ctx), "queries")            # or use django-debug-toolbar in development
```

Write tests with `assertNumQueries(3)` so regressions fail in CI.

## Custom managers and querysets

```python
class ProductQuerySet(models.QuerySet):
    def active(self):
        return self.filter(status=Product.Status.ACTIVE)
    def in_stock(self):
        return self.filter(stock__gt=0)

class Product(models.Model):
    ...
    objects = ProductQuerySet.as_manager()

Product.objects.active().in_stock().order_by("name")       # readable, reusable, chainable
```

Put **query logic in the QuerySet** and **business rules in model methods or a service layer**, not scattered across views.

## Transactions

```python
from django.db import transaction

@transaction.atomic
def place_order(user, cart):
    order = Order.objects.create(user=user)
    for line in cart:
        # lock the row so two buyers can't both take the last item
        product = Product.objects.select_for_update().get(pk=line.product_id)
        if product.stock < line.qty:
            raise OutOfStock(product.sku)                 # exception → whole transaction rolls back
        product.stock = F("stock") - line.qty
        product.save(update_fields=["stock"])
        OrderItem.objects.create(order=order, product=product, quantity=line.qty,
                                 unit_price_cents=product.price_cents)
    transaction.on_commit(lambda: send_confirmation_email.delay(order.pk))   # only after commit
    return order
```

`ATOMIC_REQUESTS = True` in `DATABASES` wraps each request in a transaction. Use `transaction.on_commit` for side effects (emails, queue jobs) so they never fire for rolled-back work.

## Migrations

```bash
python manage.py makemigrations shop         # write migration files
python manage.py sqlmigrate shop 0003        # preview the SQL
python manage.py migrate                     # apply
python manage.py showmigrations
```

**Safe-migration rules for production:**

| Change | Safe approach |
| --- | --- |
| Add a column | Make it nullable or give a default; deploy; backfill; then tighten |
| Rename a column | Add new, copy data, switch code, drop the old one in a later release |
| Drop a column | First remove it from code and deploy, then drop |
| Add an index on a big table | `AddIndexConcurrently` (PostgreSQL) |
| Large data changes | `RunPython` in batches, not one giant transaction |

Commit migrations to git, never edit applied ones, and run them as a separate deploy step. Migrations must stay compatible with the **previous** code version for zero-downtime releases.

## Raw SQL: the escape hatch

```python
Product.objects.raw("SELECT * FROM shop_product WHERE price_cents > %s", [5000])   # ✅ parameterised
# ❌ Never: f"... WHERE name = '{user_input}'"   → SQL injection
```

## Common mistakes

| Mistake | Fix |
| --- | --- |
| N+1 queries in loops and templates | `select_related` / `prefetch_related` |
| `len(qs)` or `if qs:` just to check | `qs.count()` / `qs.exists()` |
| Floats for money | Integer cents or `DecimalField` |
| Read-modify-write on counters | `F()` expressions or `select_for_update` |
| `null=True` on text fields | Use `blank=True` and `""` |
| Editing applied migrations | Create a new migration |
| Business logic in `save()` overrides and signals everywhere | Explicit service functions |

## Key takeaways

- Models are tables; QuerySets are **lazy, chainable** and compile to SQL.
- Use **`__` lookups, `Q`, `F`, `annotate`, `aggregate`** to push work into the database.
- Kill **N+1** with `select_related` and `prefetch_related`; assert query counts in tests.
- Wrap multi-step changes in **`transaction.atomic`**, lock with `select_for_update`, and use `on_commit` for side effects.
- Treat migrations as production code: small, reversible, backwards-compatible.
