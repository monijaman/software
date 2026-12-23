---
title: "Errors, Validation and Security Standards"
summary: "The rules that keep production safe: expected vs unexpected errors, adding context, validating at the boundary, timeouts and retries, logging without leaking data, and secure defaults."
level: Intermediate
tags: [coding-standards, error-handling, validation, security, logging]
---

## The big idea

Most code is written for the day everything works. A standard for errors, input and security covers the other days.

## Two kinds of errors

| | Expected | Unexpected |
| --- | --- | --- |
| Meaning | A normal outcome of the business | A bug or a broken dependency |
| Examples | Card declined, email already used | Null access, database down |
| What to do | Return a clear result to the user | Log it, return a generic message, alert |
| HTTP status | 4xx | 5xx |

## Rule 1: Never swallow an error

```js
// ❌ The payment failed and nobody will ever know
try {
  await chargeCard(order);
} catch (e) {
  console.log(e);
}
await markAsPaid(order);

// ✅ Add context, keep the original error, stop the operation
try {
  await chargeCard(order);
} catch (error) {
  throw new Error(`Could not charge order ${order.id}`, { cause: error });
}
await markAsPaid(order);
```

Catch an error only when you can do one of these: **recover**, **add useful context**, or **turn it into a response** at the edge of the system.

## Rule 2: Handle or log, but not both at every level

If each layer logs and rethrows, one failure creates five log entries. Add context on the way up and log **once**, at the top.

## Rule 3: Validate at the boundary

```mermaid
flowchart LR
    R["Request, file, queue, API"] --> V{"Validate and parse"}
    V -- "invalid" --> E["Clear 4xx error"]
    V -- "valid, typed" --> D["Business logic"] --> DB["Database constraints"]
```

```ts
import { z } from "zod";

const CreateOrder = z.object({
  productId: z.string().min(1),
  quantity: z.number().int().min(1).max(100),
});

const parsed = CreateOrder.safeParse(await request.json());
if (!parsed.success) {
  return Response.json({ error: "Invalid order" }, { status: 400 });
}
await createOrder(parsed.data); // typed and checked
```

Browser validation is for the user's comfort. Server validation is for safety. You need the server one always. Database constraints (`NOT NULL`, `UNIQUE`, `CHECK`) are the last line of defence.

## Rule 4: Every network call has a timeout

```js
// ❌ May wait far too long
const res = await fetch(url);

// ✅
const res = await fetch(url, { signal: AbortSignal.timeout(5000) });
if (!res.ok) throw new Error(`Rates API returned ${res.status}`);
```

`fetch` does **not** reject for a 404 or 500 response, so check `res.ok`.

**Retry** only when all three are true:

- The failure is temporary (timeout, 429, 503).
- The operation is safe to repeat, or has an idempotency key.
- You limit the attempts and wait longer each time.

Retrying a payment without an idempotency key can charge a customer twice.

## Rule 5: Log to help, not to leak

```js
// ❌ Password and card number are now in the log system
logger.info("login", req.body);

// ✅ Structured, searchable, no secrets
logger.info("login_failed", { userId: user.id, reason: "bad_password", requestId });
```

Never log passwords, tokens, full card numbers or full request bodies. Do not send stack traces to users.

## Rule 6: Secure defaults

| Risk | ❌ Never | ✅ Always |
| --- | --- | --- |
| SQL injection | Join user input into SQL | Use query parameters |
| XSS | Put raw input into HTML | Use the framework's escaping |
| Command injection | `exec("convert " + name)` | `execFile("convert", [name])` |
| Broken access control | Load a record by ID only | Also check who owns it |
| Leaked secrets | Keys in the code | Environment or secret manager |
| Weak passwords | MD5 or SHA-256 | Argon2id or bcrypt |
| Guessable tokens | `Math.random()` | `crypto.randomBytes` or `randomUUID` |

The access-control mistake deserves an example, because the code *looks* finished:

```js
// ❌ Any logged-in user can read any invoice by changing the ID in the URL
const invoice = await db.invoice.findUnique({ where: { id } });

// ✅ Ownership is part of the query
const invoice = await db.invoice.findFirst({ where: { id, accountId: user.accountId } });
if (!invoice) return notFound();
```

## Rule 7: Clean up, also when something fails

Files, connections, locks and timers must be released on every path. Use the tool your language gives you: `finally` in JavaScript, `with` in Python, `defer` in Go, and automatic dropping in Rust.

## Checklist

- [ ] Can any error disappear silently?
- [ ] Is each external input validated on the server?
- [ ] Does each network call have a timeout?
- [ ] Is each retry safe to repeat?
- [ ] Does each query check that the user may see this record?
- [ ] Are logs free of secrets?

## Key takeaways

- Expected failures are results. Unexpected failures are incidents.
- Validate once at the edge, then trust your types inside.
- "Is this user logged in?" and "May this user see *this* record?" are different questions.

**Go deeper:** [SQL injection and safe queries](/learn/sql/sql-injection-and-safe-queries) and [error handling in Clean Code](/learn/clean-code/error-handling).
