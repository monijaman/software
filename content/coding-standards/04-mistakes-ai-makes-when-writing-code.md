---
title: "Mistakes AI Makes When Writing Code"
summary: "Sixteen common mistakes in AI-generated code, grouped into facts, logic, design, security and tests. Each has an example, the reason it happens, and the fix."
level: Intermediate
tags: [coding-standards, ai, code-review, security, testing]
---

## The big idea

AI-generated code usually **looks** right: good names, tidy formatting, confident comments. That is exactly why its bugs are easy to miss. With human code, messy style often warns you. With AI code, the warning sign is gone.

An AI assistant predicts likely code from its training and from what it can see. So it is strongest on common problems, and weakest on:

- facts it cannot see (your versions, your business rules, your other files)
- anything it has not run
- requirements you did not mention

```mermaid
flowchart TD
    A["AI-written change"] --> B["Facts: does this API exist?"]
    A --> C["Logic: what about the edges?"]
    A --> D["Design: is it too much?"]
    A --> E["Security: who may do this?"]
    A --> F["Tests: do they prove anything?"]
```

## Group 1: Wrong facts

### 1. Inventing functions or packages

```js
// ❌ Looks natural, but arrays have no such method
const latest = orders.sortBy("createdAt").last();

// ✅ Real API
const latest = orders.toSorted((a, b) => a.createdAt - b.createdAt).at(-1);
```

Invented **package names** are also a security risk: an attacker can publish a harmful package under a name that AI tools often suggest.

**Fix:** run the code and the type checker. Before installing an unknown package, check its registry page, source repository and age.

### 2. Using an old version of an API

Training data contains years of older tutorials, so you may get patterns your version has deprecated or removed. In Next.js 16, for example, `params` in a page is a promise:

```tsx
// ❌ Older style
export default function Page({ params }) {
  return <h1>{params.slug}</h1>;
}

// ✅ Current style
export default async function Page({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  return <h1>{slug}</h1>;
}
```

**Fix:** state your versions, and point the AI to the documentation for them.

### 3. Guessing your business rules

If you ask for "a refund function", the AI must choose a refund window, a rounding rule and permissions. It may choose silently.

**Fix:** ask it to *list its assumptions* before or after writing the code.

## Group 2: Wrong logic

### 4. Handling only the happy path

```python
# ❌ Crashes on an empty list
def average(scores):
    return sum(scores) / len(scores)

# ✅ The empty case is a visible decision
def average(scores: list[float]) -> float | None:
    if not scores:
        return None
    return sum(scores) / len(scores)
```

### 5. Hiding errors to look robust

```python
# ❌ A database outage now looks like "no such user"
def find_user(user_id):
    try:
        return db.get_user(user_id)
    except Exception:
        return None
```

**Fix:** catch only the specific error you can handle, and let the rest go up.

### 6. Missing race conditions

```js
// ❌ Two requests can both read stock = 1 and both sell it
const product = await db.product.findUnique({ where: { id } });
if (product.stock > 0) {
  await db.product.update({ where: { id }, data: { stock: product.stock - 1 } });
}
```

```sql
-- ✅ Check and change in one atomic statement, then look at the affected row count
UPDATE products SET stock = stock - 1 WHERE id = $1 AND stock > 0;
```

This passes every single-user test. Look for *read, decide, write* on shared data.

### 7. Using floats for money and local time for dates

`0.1 + 0.2` is `0.30000000000000004`. Use integer cents or a decimal type, and store timestamps in UTC.

### 8. Queries inside loops

```python
# ❌ 1 query for orders, then 1 more per order (the N+1 problem)
for order in Order.objects.all():
    print(order.customer.name)

# ✅ One joined query
for order in Order.objects.select_related("customer"):
    print(order.customer.name)
```

It is fast with 5 test rows and slow with 50,000 real ones.

## Group 3: Wrong size

### 9. Over-engineering

You asked for a function that formats a price. You received an interface, a factory, a config object and three classes.

```ts
// ✅ This was enough
const formatPrice = (cents: number) => `$${(cents / 100).toFixed(2)}`;
```

**Fix:** ask, "What is the simplest version that meets the requirement?"

### 10. Rewriting a helper you already have

The AI may not have opened `lib/dates.ts`, so it writes a second `formatDate` with slightly different behaviour.

**Fix:** say "search for existing helpers first", and search yourself during review.

### 11. Changing things you did not ask for

A one-line bug fix arrives with renamed variables, new comments and a "small cleanup" in four files. Each extra line needs review and may break something.

**Fix:** compare the diff with the request. Ask for unrelated edits to be removed.

### 12. Fixing the symptom

```js
// ❌ The error message is gone, but why was user undefined?
const name = user?.profile?.name ?? "";
```

**Fix:** ask for the root cause, explained with evidence, before accepting a fix.

## Group 4: Weak security

### 13. Checking login but not ownership

```js
// ❌ Logged-in users can delete each other's files
app.delete("/files/:id", requireLogin, async (req, res) => {
  await db.file.delete({ where: { id: req.params.id } });
  res.sendStatus(204);
});

// ✅
app.delete("/files/:id", requireLogin, async (req, res) => {
  const { count } = await db.file.deleteMany({
    where: { id: req.params.id, ownerId: req.user.id },
  });
  res.sendStatus(count === 0 ? 404 : 204);
});
```

### 14. Demo-quality settings

Watch for `cors({ origin: "*" })`, `verify=False`, `DEBUG = True`, a hard-coded `"secret"`, or SQL built with string formatting. These come from tutorials, where they were acceptable.

## Group 5: Weak tests

### 15. Tests that cannot fail

```js
// ❌ Tests the mock, not the code
test("gets the price", async () => {
  const getPrice = vi.fn().mockResolvedValue(100);
  expect(await getPrice()).toBe(100);
});
```

A related problem: the AI reads buggy code and writes tests that **confirm the bug**. Expected values must come from the requirement, not from the current output.

**Fix:** break the code on purpose. If the test stays green, it proves nothing.

### 16. Weakening a test, or claiming success without running

Sometimes a failing assertion becomes `toBeDefined()`, a test gets skipped, or the summary says "all tests pass" when no test was run.

**Fix:** read test changes first, and ask for the actual command output. Better, run it yourself.

## Quick reference

| When you see | Ask |
| --- | --- |
| An unfamiliar method or package | Does it exist in our version? |
| `catch` or `except Exception` | What failure is hidden here? |
| `await` or a query in a loop | How many calls with 10,000 rows? |
| Read, then write | What if two requests run together? |
| `findUnique({ where: { id } })` | Who is allowed to see this? |
| A new class, option or dependency | Do we need it today? |
| `?.` and `?? ""` everywhere | Why could this be missing? |
| A changed test | Did the requirement change, or was it made easier? |

## Key takeaways

- Judge AI code by **evidence** (run, typed, tested), not by how confident it looks.
- Most mistakes come from missing context or missing verification. You can supply both.
- Spend your review time on edge cases, concurrency, permissions and tests.
- You own the code you merge, no matter who or what typed it.

**Next:** how to prompt and review so these mistakes are caught early.
