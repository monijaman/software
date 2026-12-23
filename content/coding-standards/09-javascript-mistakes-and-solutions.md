---
title: "JavaScript and Node.js: Mistakes and Solutions"
summary: "The JavaScript and Node.js mistakes that people and AI make most: equality, falsy values, async in loops, lost promises, dates, this, memory leaks and blocking the event loop."
level: Intermediate
tags: [coding-standards, javascript, nodejs, async, mistakes]
---

## The standard in short

- `const` by default, `let` when needed, never `var`.
- `===`, never `==` (the one accepted exception is `x == null`).
- Every promise is awaited, returned or explicitly handled.
- Use ES modules and named exports in new code.
- Format with Prettier, lint with ESLint.

## Values and equality

### 1. Using `||` for defaults

```js
// ❌ 0 is a valid quantity, but || replaces it
const quantity = input.quantity || 1;

// ✅ Only null and undefined use the default
const quantity = input.quantity ?? 1;
```

### 2. Wrong checks

```js
typeof null;            // "object"
typeof [];              // "object"
NaN === NaN;            // false
[1] === [1];            // false: different objects

Array.isArray(value);   // ✅ array check
Number.isNaN(value);    // ✅ NaN check
```

### 3. Sorting numbers as text

```js
[10, 9, 1].sort();                       // ❌ [1, 10, 9]
[10, 9, 1].toSorted((a, b) => a - b);    // ✅ [1, 9, 10]
```

### 4. Trusting `Number()` too much

```js
Number("");      // 0, not NaN
Number(null);    // 0
parseInt("12px", 10); // 12
```

**Solution:** validate the text first, then convert.

### 5. Money in floats

```js
0.1 + 0.2;       // ❌ 0.30000000000000004
10 + 20;         // ✅ integer cents: 30
```

## Async code

### 6. `await` inside `forEach`

```js
// ❌ forEach ignores promises, so "Done" prints too early
ids.forEach(async (id) => {
  await processItem(id);
});
console.log("Done");

// ✅ One after another
for (const id of ids) await processItem(id);

// ✅ At the same time
await Promise.all(ids.map((id) => processItem(id)));
```

### 7. Waiting one by one for independent work

```js
// ❌ Total time is the sum of both
const user = await getUser(id);
const news = await getNews();

// ✅ Total time is about the slowest one
const [user, news] = await Promise.all([getUser(id), getNews()]);
```

`Promise.all` rejects on the first failure, but the other calls keep running. Use `Promise.allSettled` when you need every result. For thousands of items, limit how many run together.

### 8. The forgotten `await`

```js
// ❌ A promise is always truthy, so everybody is an admin
if (isAdmin(user)) deleteAll();

// ✅
if (await isAdmin(user)) deleteAll();
```

**Solution:** TypeScript with the lint rules `no-floating-promises` and `no-misused-promises`.

### 9. `return` without `await` inside `try`

```js
// ❌ The rejection happens after leaving try, so catch never runs
async function load() {
  try { return fetchData(); } catch { return fallback; }
}

// ✅
async function load() {
  try { return await fetchData(); } catch { return fallback; }
}
```

### 10. Thinking `fetch` rejects on 404

```js
const res = await fetch(url, { signal: AbortSignal.timeout(5000) });
if (!res.ok) throw new Error(`Request failed: ${res.status}`); // ✅ needed
const data = await res.json();
```

## Objects and functions

### 11. Losing `this`

```js
class Counter {
  count = 0;
  increment() { this.count += 1; }
}
const counter = new Counter();

button.addEventListener("click", counter.increment);         // ❌ this is the button
button.addEventListener("click", () => counter.increment()); // ✅
```

### 12. Copying with JSON

```js
// ❌ Date becomes a string, undefined and functions disappear, Map becomes {}
const copy = JSON.parse(JSON.stringify(data));

// ✅ Handles Date, Map, Set and circular references (but throws on functions)
const copy = structuredClone(data);
```

### 13. Date surprises

```js
new Date(2026, 1, 1);        // February! Months start at 0
new Date("2026-02-01");      // midnight UTC
new Date("2026-02-01T00:00"); // midnight local time
```

**Solution:** store UTC ISO strings, and convert to the user's time zone only for display.

### 14. Merging untrusted objects

```js
// ❌ The client can send { "role": "admin" }
Object.assign(user, req.body);

// ✅ Pick allowed fields
const { name, bio } = req.body;
Object.assign(user, { name, bio });
```

Validate the types of `name` and `bio` too.

## Node.js

### 15. Blocking the event loop

Node runs your JavaScript on one main thread. A slow synchronous call stops **all** users.

```js
// ❌ In a request handler
const file = fs.readFileSync("report.csv");

// ✅
const file = await fs.promises.readFile("report.csv");
```

For heavy CPU work, use a worker thread or a job queue. For large files, use a stream.

### 16. Memory leaks

```js
// ❌ Grows forever
const cache = {};
app.get("/user/:id", async (req, res) => {
  cache[req.params.id] ??= await loadUser(req.params.id);
  res.json(cache[req.params.id]);
});
```

**Solution:** use a cache with a size limit and expiry. Also clear timers and remove listeners you added.

### 17. Reading configuration everywhere

```js
// ❌ process.env values are strings: "false" is truthy
if (process.env.DEBUG) enableDebug();

// ✅ Read and check once, at startup
export const config = {
  debug: process.env.DEBUG === "true",
  databaseUrl: requireEnv("DATABASE_URL"),
};
```

## What AI often gets wrong

| AI output | Problem | Ask for |
| --- | --- | --- |
| `require` in an ES module project | Fails at runtime | Match `"type"` in `package.json` |
| `moment`, `request`, `uuid` | Unneeded or retired packages | `Intl`, `fetch`, `crypto.randomUUID()` |
| `try/catch` in every function | Hides or repeats errors | Handle at the edge |
| `Math.random()` for a token | Predictable | `crypto.randomBytes` |
| `Promise.all` over 10,000 items | Overloads the database or API | A concurrency limit |

## Key takeaways

- `??` for defaults, `===` for comparison, integers for money.
- Look at each promise and ask who waits for it.
- Never block the event loop in a server.

## Try it yourself

Find three problems:

```js
async function total(ids) {
  let sum = 0;
  ids.forEach(async (id) => {
    const item = await getItem(id);
    sum += item.price || 10;
  });
  return sum;
}
```

<details><summary>Answer</summary>

1. `forEach` does not wait, so the function returns 0.
2. `||` turns a free item (price 0) into 10.
3. A failed `getItem` becomes an unhandled rejection, which stops a Node process by default.

```js
async function total(ids) {
  const items = await Promise.all(ids.map((id) => getItem(id)));
  return items.reduce((sum, item) => sum + (item.price ?? 10), 0);
}
```

Then ask whether a missing price should really be 10, or an error.

</details>

**Go deeper:** [Async JavaScript](/learn/programming-languages/async-javascript-promises-and-async-await).
