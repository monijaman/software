---
title: "Django Views, Forms and Templates in Depth"
summary: "Function-based and class-based views, generic views, ModelForms with validation, the template language (inheritance, filters, custom tags), static and media files, messages, pagination and file uploads."
level: Intermediate
tags: [languages, python, django, views, forms, templates, cbv, pagination]
---

## The big idea

Views take a request and return a response. Forms **validate user input**. Templates **render HTML**. Django gives you each as a small, composable piece, and its generic views and ModelForms remove most CRUD boilerplate.

## Function-based views (FBV)

Plain functions: explicit and easy to read.

```python
from django.shortcuts import render, redirect, get_object_or_404
from django.contrib import messages
from django.contrib.auth.decorators import login_required
from django.views.decorators.http import require_http_methods

@login_required
@require_http_methods(["GET", "POST"])
def product_edit(request, pk):
    product = get_object_or_404(Product, pk=pk)
    if request.method == "POST":
        form = ProductForm(request.POST, request.FILES, instance=product)
        if form.is_valid():
            form.save()
            messages.success(request, "Product saved.")
            return redirect("shop:detail", pk=product.pk)       # POST → Redirect → GET
    else:
        form = ProductForm(instance=product)
    return render(request, "shop/product_form.html", {"form": form, "product": product})
```

> 🔁 **Post/Redirect/Get:** after a successful POST always redirect. Otherwise a browser refresh re-submits the form.

## Class-based views (CBV) and generic views

```python
from django.views.generic import ListView, DetailView, CreateView, UpdateView, DeleteView
from django.contrib.auth.mixins import LoginRequiredMixin, PermissionRequiredMixin
from django.urls import reverse_lazy

class ProductListView(ListView):
    model = Product
    paginate_by = 20
    template_name = "shop/product_list.html"      # default would be shop/product_list.html
    context_object_name = "products"

    def get_queryset(self):                       # customise the query
        qs = Product.objects.active().select_related("category")
        q = self.request.GET.get("q")
        return qs.filter(name__icontains=q) if q else qs

class ProductDetailView(DetailView):
    model = Product
    queryset = Product.objects.active().prefetch_related("tags")

class ProductCreateView(LoginRequiredMixin, PermissionRequiredMixin, CreateView):
    model = Product
    form_class = ProductForm
    permission_required = "shop.add_product"
    success_url = reverse_lazy("shop:list")

    def form_valid(self, form):                   # hook: runs when the form is valid
        form.instance.created_by = self.request.user
        return super().form_valid(form)
```

```python
# urls.py
urlpatterns = [
    path("", ProductListView.as_view(), name="list"),
    path("<int:pk>/", ProductDetailView.as_view(), name="detail"),
    path("new/", ProductCreateView.as_view(), name="create"),
]
```

| Generic view | Does |
| --- | --- |
| `ListView` | List objects, with pagination |
| `DetailView` | One object by `pk` or `slug` |
| `CreateView` / `UpdateView` | Form + save |
| `DeleteView` | Confirm + delete |
| `TemplateView`, `RedirectView` | Static page, redirect |
| `FormView` | A form not tied to a model |

### FBV or CBV?

| | Function-based | Class-based |
| --- | --- | --- |
| **Best for** | Custom or unusual flows | Standard CRUD with small tweaks |
| **Readability** | ✅ Obvious control flow | ❌ Need to know the hook methods (`get_queryset`, `form_valid`) |
| **Reuse** | Decorators, helpers | Mixins, inheritance |

Use CBVs for plain CRUD, FBVs when logic is bespoke. Mixing is perfectly normal. Keep views **thin**: put business rules in model methods or a `services.py`.

## Forms

### ModelForm: a form generated from a model

```python
from django import forms

class ProductForm(forms.ModelForm):
    class Meta:
        model = Product
        fields = ["name", "sku", "category", "price_cents", "stock", "status"]   # explicit allow-list
        widgets = {"name": forms.TextInput(attrs={"class": "input", "autofocus": True})}
        help_texts = {"price_cents": "Price in cents (1999 = $19.99)"}

    def clean_sku(self):                              # field-level validation: clean_<field>
        sku = self.cleaned_data["sku"].upper().strip()
        if not sku.isalnum():
            raise forms.ValidationError("SKU must be letters and digits only.")
        return sku

    def clean(self):                                  # cross-field validation
        data = super().clean()
        if data.get("status") == "active" and data.get("stock", 0) == 0:
            self.add_error("stock", "An active product needs stock.")
        return data
```

> 🔴 **Never use `fields = "__all__"`** on user-facing forms. A new sensitive field (like `is_staff`) would become editable silently. List fields explicitly.

### A plain form

```python
class ContactForm(forms.Form):
    email = forms.EmailField()
    subject = forms.CharField(max_length=120)
    message = forms.CharField(widget=forms.Textarea, min_length=10)
    copy_me = forms.BooleanField(required=False)
```

```python
form = ContactForm(request.POST)
if form.is_valid():
    data = form.cleaned_data          # validated, converted Python values
```

### Rendering forms

```html
<form method="post" enctype="multipart/form-data">
  {% csrf_token %}                        <!-- REQUIRED for POST forms -->
  {{ form.non_field_errors }}
  {% for field in form %}
    <div class="field">
      {{ field.label_tag }} {{ field }}
      {% if field.help_text %}<small>{{ field.help_text }}</small>{% endif %}
      {{ field.errors }}
    </div>
  {% endfor %}
  <button type="submit">Save</button>
</form>
```

### Formsets: many forms of one kind

```python
from django.forms import inlineformset_factory
ItemFormSet = inlineformset_factory(Order, OrderItem, fields=["product", "quantity"], extra=1, can_delete=True)
```

Perfect for "an order with several lines" editors.

## File uploads

```python
class Document(models.Model):
    file = models.FileField(upload_to="docs/%Y/%m/")
```

```python
# settings.py (dev only: in production use object storage such as S3 via django-storages)
MEDIA_URL = "/media/"
MEDIA_ROOT = BASE_DIR / "media"
```

Validate **size and type** (`FileExtensionValidator`, check content, not just the extension), never serve user uploads from the same origin as HTML without care, and don't trust the file name.

## Templates

### Inheritance: define a layout once

```html
<!-- templates/base.html -->
<!doctype html>
<html lang="en">
<head>
  <title>{% block title %}Shop{% endblock %}</title>
  {% load static %}
  <link rel="stylesheet" href="{% static 'css/site.css' %}">
</head>
<body>
  {% include "partials/nav.html" %}
  {% for m in messages %}<div class="flash {{ m.tags }}">{{ m }}</div>{% endfor %}
  <main>{% block content %}{% endblock %}</main>
  {% block scripts %}{% endblock %}
</body>
</html>
```

```html
<!-- shop/product_list.html -->
{% extends "base.html" %}
{% load shop_extras %}   {# the money filter is defined further down #}
{% block title %}Products{% endblock %}
{% block content %}
  {% for p in products %}
    <div class="card">
      <a href="{% url 'shop:detail' p.pk %}">{{ p.name }}</a>
      <span>{{ p.price_cents|money }}</span>
      {% if p.stock == 0 %}<em>Sold out</em>{% elif p.stock < 5 %}<em>Only {{ p.stock }} left</em>{% endif %}
    </div>
  {% empty %}
    <p>Nothing matches your search.</p>
  {% endfor %}
  {% include "partials/pagination.html" with page_obj=page_obj %}
{% endblock %}
```

### Language cheat sheet

| Syntax | Purpose |
| --- | --- |
| `{{ value }}` | Output (auto-escaped) |
| `{% tag %}` | Logic: `if`, `for`, `url`, `include`, `extends`, `block`, `load` |
| `{{ value\|filter:arg }}` | Transform: `date`, `truncatewords`, `default`, `length`, `floatformat`, `slugify`, `join` |
| `{# comment #}` | Comment |
| `{% csrf_token %}` | CSRF protection for POST forms |
| `{% url 'name' arg %}` | Reverse URL |
| `{% static 'path' %}` | Static file URL |

Templates deliberately **limit logic**. Compute things in the view, model or a template tag, not in HTML.

### Custom filters and tags

```python
# shop/templatetags/shop_extras.py   (folder needs __init__.py)
from django import template
register = template.Library()

@register.filter
def money(cents):
    return f"${cents / 100:,.2f}"

@register.simple_tag(takes_context=True)
def active_class(context, name):
    return "active" if context["request"].resolver_match.url_name == name else ""
```

```html
{% load shop_extras %}
{{ product.price_cents|money }}
<a class="{% active_class 'list' %}" href="{% url 'shop:list' %}">Shop</a>
```

### Context processors: variables for every template

```python
# shop/context_processors.py
def cart(request):
    return {"cart_count": len(request.session.get("cart", []))}
# add "shop.context_processors.cart" to TEMPLATES[0]["OPTIONS"]["context_processors"]
```

## Pagination and the messages framework

```python
from django.core.paginator import Paginator

def archive(request):
    paginator = Paginator(Post.objects.order_by("-created_at"), 20)
    page = paginator.get_page(request.GET.get("page"))     # handles bad page numbers gracefully
    return render(request, "blog/archive.html", {"page_obj": page})
```

```html
{% if page_obj.has_previous %}<a href="?page={{ page_obj.previous_page_number }}">Prev</a>{% endif %}
Page {{ page_obj.number }} of {{ page_obj.paginator.num_pages }}
{% if page_obj.has_next %}<a href="?page={{ page_obj.next_page_number }}">Next</a>{% endif %}
```

`messages.success/info/warning/error(request, "...")` stores one-time flash messages across a redirect.

## Static files

| Setting | Role |
| --- | --- |
| `STATIC_URL` | URL prefix, e.g. `/static/` |
| `STATICFILES_DIRS` | Extra source folders |
| `STATIC_ROOT` | Where `collectstatic` gathers files for production |
| In production | Serve with Nginx, a CDN, or **WhiteNoise** |

## Making pages dynamic without a SPA

For small interactive bits (search-as-you-type, inline edits) consider **HTMX**: your view returns an HTML **fragment**, and the page swaps it in. Combined with Django templates this avoids building a separate JavaScript front end.

```html
<input name="q" hx-get="{% url 'shop:search' %}" hx-trigger="keyup changed delay:300ms" hx-target="#results">
<div id="results"></div>
```

## Common mistakes

| Mistake | Fix |
| --- | --- |
| Forgetting `{% csrf_token %}` | Every POST form needs it |
| `fields = "__all__"` | Explicit field lists |
| Not redirecting after POST | Post/Redirect/Get |
| Heavy logic in templates | Compute in views, models or tags |
| Querying in a template loop | `select_related` / `prefetch_related` in the view |
| `\|safe` on user content | Let auto-escaping work; sanitise if HTML is required |
| Serving uploads from `MEDIA_ROOT` in production | Object storage plus signed or CDN URLs |

## Key takeaways

- Use **generic CBVs** for CRUD and **FBVs** for custom flows; keep views thin.
- **ModelForms** validate input and save; add `clean_<field>` and `clean()` for rules; list fields explicitly.
- Templates use **inheritance**, filters, tags and auto-escaping; always add `{% csrf_token %}`.
- Paginate lists, use the **messages** framework, and redirect after POST.
- Reach for **HTMX** before a full SPA for small interactions.
