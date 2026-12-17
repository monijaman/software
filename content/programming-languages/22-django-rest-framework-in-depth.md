---
title: "Django REST Framework in Depth"
summary: "Build production-grade APIs with DRF: serializers and validation, ViewSets and routers, permissions, JWT authentication, filtering, pagination, throttling, nested writes, versioning, OpenAPI docs and API tests."
level: Advanced
tags: [languages, python, django, drf, rest, serializers, jwt, pagination, openapi]
---

## The big idea

**Django REST Framework (DRF)** adds to Django what an API needs: **serializers** (convert models to JSON and validate input), **API views and ViewSets**, **authentication and permissions**, **pagination**, **filtering**, **throttling** and **browsable docs**.

```mermaid
flowchart LR
    C["📱 Client JSON"] --> R["Router → ViewSet"]
    R --> A["Authentication<br/>who are you?"] --> P["Permissions<br/>may you?"] --> TH["Throttle<br/>too fast?"]
    TH --> V["View logic"] <--> S["Serializer<br/>validate / convert"] <--> M[("Model / DB")]
    V --> RESP["JSON Response"]
```

## Setup

```bash
pip install djangorestframework djangorestframework-simplejwt django-filter drf-spectacular
```

```python
# settings.py
INSTALLED_APPS += ["rest_framework", "django_filters", "drf_spectacular"]

REST_FRAMEWORK = {
    "DEFAULT_AUTHENTICATION_CLASSES": ["rest_framework_simplejwt.authentication.JWTAuthentication"],
    "DEFAULT_PERMISSION_CLASSES": ["rest_framework.permissions.IsAuthenticated"],   # secure by default
    "DEFAULT_PAGINATION_CLASS": "rest_framework.pagination.PageNumberPagination",
    "PAGE_SIZE": 20,
    "DEFAULT_FILTER_BACKENDS": [
        "django_filters.rest_framework.DjangoFilterBackend",
        "rest_framework.filters.SearchFilter",
        "rest_framework.filters.OrderingFilter",
    ],
    "DEFAULT_THROTTLE_CLASSES": ["rest_framework.throttling.UserRateThrottle", "rest_framework.throttling.AnonRateThrottle"],
    "DEFAULT_THROTTLE_RATES": {"user": "1000/hour", "anon": "60/hour"},
    "DEFAULT_SCHEMA_CLASS": "drf_spectacular.openapi.AutoSchema",
}
```

Setting **IsAuthenticated as the global default** means a forgotten permission fails closed, not open.

## Serializers

A serializer does two jobs: **output** (object → JSON) and **input validation** (JSON → validated data).

```python
from rest_framework import serializers
from .models import Product, Category

class CategorySerializer(serializers.ModelSerializer):
    class Meta:
        model = Category
        fields = ["id", "name", "slug"]

class ProductSerializer(serializers.ModelSerializer):
    category = CategorySerializer(read_only=True)                  # nested output
    category_id = serializers.PrimaryKeyRelatedField(              # flat input
        queryset=Category.objects.all(), source="category", write_only=True)
    price = serializers.SerializerMethodField()                    # computed field

    class Meta:
        model = Product
        fields = ["id", "name", "sku", "price_cents", "price", "stock", "status", "category", "category_id", "created_at"]
        read_only_fields = ["id", "created_at"]

    def get_price(self, obj):
        return f"{obj.price_cents / 100:.2f}"

    def validate_sku(self, value):                                  # field validation
        return value.upper()

    def validate(self, attrs):                                      # object validation
        if attrs.get("status") == "active" and attrs.get("stock", 0) == 0:
            raise serializers.ValidationError({"stock": "An active product needs stock."})
        return attrs
```

Invalid input produces an automatic `400` with a field-by-field error body:

```json
{ "sku": ["product with this sku already exists."], "stock": ["An active product needs stock."] }
```

### Separate read and write serializers

Different shapes for reading and writing are common and healthy:

```python
class ProductWriteSerializer(serializers.ModelSerializer):
    class Meta:
        model = Product
        fields = ["name", "sku", "price_cents", "stock", "status", "category"]

# in the ViewSet
def get_serializer_class(self):
    return ProductWriteSerializer if self.action in ("create", "update", "partial_update") else ProductSerializer
```

### Writable nested objects

DRF will **not** write nested data automatically; implement `create()` explicitly and wrap it in a transaction:

```python
class OrderItemSerializer(serializers.ModelSerializer):
    class Meta:
        model = OrderItem
        fields = ["product", "quantity"]

class OrderSerializer(serializers.ModelSerializer):
    items = OrderItemSerializer(many=True)

    class Meta:
        model = Order
        fields = ["id", "status", "items", "created_at"]
        read_only_fields = ["id", "status", "created_at"]

    @transaction.atomic
    def create(self, validated_data):
        items = validated_data.pop("items")
        order = Order.objects.create(user=self.context["request"].user, **validated_data)
        OrderItem.objects.bulk_create([
            OrderItem(order=order, unit_price_cents=i["product"].price_cents, **i) for i in items
        ])
        return order
```

## Views: from low-level to ViewSets

| Level | Class | Use |
| --- | --- | --- |
| Lowest | `APIView` | Full control, custom endpoints |
| Generic | `ListCreateAPIView`, `RetrieveUpdateDestroyAPIView` | One URL, standard behaviour |
| Highest | `ModelViewSet` + router | Full CRUD for a model with almost no code |

```python
from rest_framework import viewsets, permissions, status
from rest_framework.decorators import action
from rest_framework.response import Response

class ProductViewSet(viewsets.ModelViewSet):
    queryset = Product.objects.select_related("category")
    permission_classes = [permissions.IsAuthenticatedOrReadOnly]
    filterset_fields = ["status", "category"]
    search_fields = ["name", "sku"]
    ordering_fields = ["price_cents", "created_at"]
    ordering = ["-created_at"]

    def get_serializer_class(self):
        return ProductWriteSerializer if self.action in ("create", "update", "partial_update") else ProductSerializer

    @action(detail=True, methods=["post"], permission_classes=[permissions.IsAdminUser])
    def restock(self, request, pk=None):                       # POST /products/{id}/restock/
        product = self.get_object()
        qty = int(request.data.get("quantity", 0))
        if qty <= 0:
            return Response({"quantity": "Must be positive"}, status=status.HTTP_400_BAD_REQUEST)
        Product.objects.filter(pk=product.pk).update(stock=F("stock") + qty)
        return Response(status=status.HTTP_204_NO_CONTENT)
```

```python
# urls.py
from rest_framework.routers import DefaultRouter
router = DefaultRouter()
router.register("products", ProductViewSet, basename="product")
urlpatterns = [path("api/v1/", include(router.urls))]
```

Generated routes:

| Method + URL | Action |
| --- | --- |
| `GET /api/v1/products/` | list |
| `POST /api/v1/products/` | create |
| `GET /api/v1/products/{id}/` | retrieve |
| `PUT` / `PATCH /api/v1/products/{id}/` | update / partial update |
| `DELETE /api/v1/products/{id}/` | destroy |
| `POST /api/v1/products/{id}/restock/` | custom `@action` |

## Permissions

```python
from rest_framework import permissions

class IsOwner(permissions.BasePermission):
    def has_object_permission(self, request, view, obj):      # runs on detail routes
        return obj.user_id == request.user.id

class OrderViewSet(viewsets.ModelViewSet):
    serializer_class = OrderSerializer
    permission_classes = [permissions.IsAuthenticated, IsOwner]

    def get_queryset(self):                                    # first line of defence: only my rows
        return Order.objects.filter(user=self.request.user).prefetch_related("items")
```

| Built-in | Allows |
| --- | --- |
| `AllowAny` | Everyone |
| `IsAuthenticated` | Logged-in users |
| `IsAuthenticatedOrReadOnly` | Anyone reads; logged-in users write |
| `IsAdminUser` | Staff |
| `DjangoModelPermissions` | Uses Django's model permissions |

Filtering in `get_queryset` prevents **IDOR** (other people's records return 404). `has_object_permission` adds a second check.

## Authentication

| Scheme | How | Use for |
| --- | --- | --- |
| **Session** | Cookie + CSRF | Browser front end served by the same Django site |
| **Token** | `Authorization: Token <key>` | Simple scripts and internal tools |
| **JWT** (SimpleJWT) | Short-lived access token + refresh token | SPAs and mobile apps |
| **OAuth2 / OIDC** | External identity provider | Third parties, SSO |

```python
# urls.py
from rest_framework_simplejwt.views import TokenObtainPairView, TokenRefreshView
urlpatterns += [
    path("api/v1/auth/token/", TokenObtainPairView.as_view()),
    path("api/v1/auth/token/refresh/", TokenRefreshView.as_view()),
]
```

```bash
curl -X POST /api/v1/auth/token/ -d '{"email":"a@b.com","password":"..."}' -H "Content-Type: application/json"
# → {"access":"eyJ...","refresh":"eyJ..."}
curl /api/v1/orders/ -H "Authorization: Bearer eyJ..."
```

Keep access tokens short (5 to 15 minutes), rotate refresh tokens, and **never store tokens in `localStorage` if XSS is a risk**; prefer HttpOnly cookies for browser apps.

## Filtering, searching and ordering

```text
GET /api/v1/products/?status=active&category=3&search=phone&ordering=-price_cents
```

For rich filters define a `FilterSet`:

```python
import django_filters as df

class ProductFilter(df.FilterSet):
    min_price = df.NumberFilter(field_name="price_cents", lookup_expr="gte")
    max_price = df.NumberFilter(field_name="price_cents", lookup_expr="lte")
    class Meta:
        model = Product
        fields = ["status", "category"]
# in the ViewSet: filterset_class = ProductFilter
```

## Pagination

| Style | Shape | Good for |
| --- | --- | --- |
| `PageNumberPagination` | `?page=3` | Simple UIs |
| `LimitOffsetPagination` | `?limit=20&offset=40` | Flexible clients (slow on huge offsets) |
| **`CursorPagination`** | `?cursor=cD0yMDI2...` | **Large or fast-changing data**, stable ordering |

```python
from rest_framework.pagination import CursorPagination
class NewestFirst(CursorPagination):
    page_size = 50
    ordering = "-created_at"
```

## Throttling and error handling

Throttle classes (set globally above, or per view with `throttle_scope`) return `429 Too Many Requests`. Consistent error bodies matter to clients:

```python
from rest_framework.views import exception_handler

def api_exception_handler(exc, context):
    response = exception_handler(exc, context)
    if response is not None:
        response.data = {"error": {"status": response.status_code, "detail": response.data}}
    return response
# REST_FRAMEWORK["EXCEPTION_HANDLER"] = "shop.api.api_exception_handler"
```

## Versioning and documentation

```python
# URL versioning: /api/v1/..., /api/v2/...  (simple and cache-friendly)
urlpatterns = [path("api/v1/", include("shop.api.v1.urls")), path("api/v2/", include("shop.api.v2.urls"))]
```

```python
from drf_spectacular.views import SpectacularAPIView, SpectacularSwaggerView
urlpatterns += [
    path("api/schema/", SpectacularAPIView.as_view(), name="schema"),
    path("api/docs/", SpectacularSwaggerView.as_view(url_name="schema")),   # interactive Swagger UI
]
```

Never break v1 clients: add fields freely, but removing or renaming needs a new version and a deprecation period.

## Testing the API

```python
from rest_framework.test import APITestCase, APIClient
from django.urls import reverse

class OrderAPITests(APITestCase):
    def setUp(self):
        self.alice = User.objects.create_user("alice@x.com", "pw12345678")
        self.bob = User.objects.create_user("bob@x.com", "pw12345678")
        self.product = Product.objects.create(name="Pen", sku="PEN", price_cents=150, stock=10, category=Category.objects.create(name="Office", slug="office"))

    def test_user_sees_only_own_orders(self):
        Order.objects.create(user=self.bob)
        self.client.force_authenticate(self.alice)
        r = self.client.get(reverse("order-list"))
        self.assertEqual(r.status_code, 200)
        self.assertEqual(r.data["count"], 0)

    def test_create_order(self):
        self.client.force_authenticate(self.alice)
        r = self.client.post(reverse("order-list"), {"items": [{"product": self.product.pk, "quantity": 2}]}, format="json")
        self.assertEqual(r.status_code, 201)

    def test_anonymous_is_rejected(self):
        self.assertEqual(self.client.get(reverse("order-list")).status_code, 401)
```

Add `assertNumQueries` to catch N+1 regressions.

## Pitfalls

| Pitfall | Fix |
| --- | --- |
| N+1 in nested serializers | `select_related` / `prefetch_related` in `get_queryset` |
| Exposing every model field | Explicit `fields`, never `"__all__"` for public APIs |
| Missing object-level checks | Filter `get_queryset` by owner + `has_object_permission` |
| Business logic in serializers and views | Put it in service functions that views call |
| Offset pagination on millions of rows | Cursor pagination |
| Mass assignment (`is_staff` writable) | `read_only_fields`, separate write serializers |
| Unbounded list endpoints | Always paginate and cap `page_size` |
| Breaking API changes | Versioning and deprecation |

## DRF vs FastAPI vs Django Ninja

| | DRF | Django Ninja | FastAPI |
| --- | --- | --- | --- |
| Style | Serializers, ViewSets | Pydantic + type hints on Django | Pydantic + type hints, async-first |
| Best when | Big Django project, admin and ORM, mature ecosystem | Django project that wants a lighter, typed API | New service, high concurrency, lots of async I/O |
| Batteries | Auth, permissions, throttling, browsable API | Fewer | Fewer (compose yourself) |

## Key takeaways

- **Serializers** validate input and shape output; use separate read and write serializers when they differ.
- **ModelViewSet + router** gives CRUD with minimal code; add `@action` for custom endpoints.
- Secure by default: global `IsAuthenticated`, owner-filtered querysets, object permissions, throttling.
- Use **filtering, search, cursor pagination** and **OpenAPI docs** from day one.
- Version your API and **test** auth, permissions and query counts.
