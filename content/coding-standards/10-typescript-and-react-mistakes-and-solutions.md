---
title: "TypeScript and React: Mistakes and Solutions"
summary: "TypeScript mistakes that switch off type safety, and React mistakes with effects, state, keys and server components, each with a clear fix."
level: Intermediate
tags: [coding-standards, typescript, react, nextjs, hooks, mistakes]
---

## The TypeScript standard in short

```json
{
  "compilerOptions": {
    "strict": true,
    "noUncheckedIndexedAccess": true,
    "noImplicitOverride": true
  }
}
```

- `unknown` for data you have not checked, never `any`.
- Let TypeScript infer local variables. Write types for public functions.
- Types vanish at runtime, so validate external data.

## TypeScript mistakes

### 1. `any` turns the checker off

```ts
// ❌ The typo compiles
function getEmail(user: any) { return user.emial; }

// ✅
function getEmail(user: { email: string }) { return user.email; }
```

### 2. Using `as` to silence an error

```ts
// ❌ A promise to the compiler that nobody checked
const user = (await res.json()) as User;

// ✅ Checked at runtime, and the type comes from the schema
const UserSchema = z.object({ id: z.string(), email: z.string() });
type User = z.infer<typeof UserSchema>;
const user = UserSchema.parse(await res.json());
```

The non-null `!` has the same problem: `users[0]!.name` crashes on an empty list.

### 3. Many optional fields instead of clear states

```ts
// ❌ Allows impossible states: loading with an error and data
type State = { loading: boolean; data?: User; error?: string };

// ✅ Only real states can be written
type State =
  | { status: "loading" }
  | { status: "success"; data: User }
  | { status: "error"; message: string };
```

### 4. Forgetting a case

```ts
function label(state: State): string {
  switch (state.status) {
    case "loading": return "Loading…";
    case "success": return state.data.email;
    case "error": return state.message;
    default: return state satisfies never; // compile error if a status is added
  }
}
```

### 5. Annotating away useful information

```ts
// ❌ Keys are now just "string"
const routes: Record<string, string> = { home: "/", about: "/about" };
routes.abuot; // no error

// ✅ Checked, and the exact keys are kept
const routes = { home: "/", about: "/about" } satisfies Record<string, string>;
routes.about;
```

### 6. Mixing up IDs

`transfer(toId, fromId)` compiles if both are strings. For risky functions, pass an object with names: `transfer({ from, to, amountCents })`.

### 7. Types that are too clever

If a conditional type needs ten minutes to understand, write two simple types.

## The React standard in short

- Components and hooks are pure during rendering.
- Keep the smallest possible state; calculate the rest.
- Effects are only for syncing with something **outside** React.
- Turn on the official hooks lint rules, and fix the warning instead of hiding it.

## React mistakes

### 8. An effect to calculate a value

```tsx
// ❌ Extra state and an extra render
const [fullName, setFullName] = useState("");
useEffect(() => {
  setFullName(`${first} ${last}`);
}, [first, last]);

// ✅
const fullName = `${first} ${last}`;
```

### 9. An effect for a user action

Sending an order belongs in the click handler, not in an effect that watches `submitted`. Effects may run more often than you expect; in development, Strict Mode runs them twice on purpose.

### 10. Changing state directly

```tsx
// ❌ Same array reference, so React may skip the update
items.push(newItem);
setItems(items);

// ✅
setItems((current) => [...current, newItem]);
```

### 11. Stale values

```tsx
// ❌ Adds 1, because both lines read the same count
setCount(count + 1);
setCount(count + 1);

// ✅ Adds 2
setCount((c) => c + 1);
setCount((c) => c + 1);
```

### 12. Effects without cleanup

```tsx
// ❌ A slow old response can replace a newer one
useEffect(() => {
  fetchUser(id).then(setUser);
}, [id]);

// ✅
useEffect(() => {
  let ignore = false;
  fetchUser(id).then((user) => {
    if (!ignore) setUser(user);
  });
  return () => { ignore = true; };
}, [id]);
```

Handle errors as well. In real apps a data library or server components usually do this for you.

### 13. Index as a key

```tsx
{todos.map((todo, i) => <Row key={i} todo={todo} />)}      // ❌ input text jumps rows after a delete
{todos.map((todo) => <Row key={todo.id} todo={todo} />)}   // ✅
```

### 14. A component defined inside a component

React sees a new component type on every render, so it remounts it and loses its state. Define it outside.

### 15. The accidental zero

```tsx
{items.length && <List items={items} />}       // ❌ shows "0" when empty
{items.length > 0 && <List items={items} />}   // ✅
```

### 16. Forgetting accessibility

```tsx
<div onClick={save}>Save</div>                    // ❌ no keyboard or screen reader support
<button type="button" onClick={save}>Save</button> // ✅
```

Give each input a `<label>`, and each meaningful image an `alt`.

## Next.js mistakes

| Mistake | Solution |
| --- | --- |
| `"use client"` at the top of everything | Add it only to the small interactive part |
| Passing a full database user to a client component | Pass only the needed fields; props reach the browser |
| Secret in a `NEXT_PUBLIC_` variable | That prefix publishes it in the browser code |
| No permission check in a Server Action | Treat it as a public endpoint: check login, ownership and input |
| `Date.now()` or `Math.random()` during render | Causes hydration mismatches; compute it on one side only |

## What AI often gets wrong

- Adds `useMemo` and `useCallback` everywhere. Measure first, and check whether the project uses the React Compiler, which does much of this automatically.
- Uses `useEffect` with `fetch` in a framework that can load data on the server.
- Fixes a type error with `as any` or `// @ts-ignore`.
- Writes older patterns such as `React.FC`, `forwardRef` or the Pages Router. State your React and Next.js versions.
- Leaves out the loading, empty and error states. Ask for all three.

## Key takeaways

- `strict` on, `any` off, external data validated.
- Model states so that impossible ones cannot be written.
- Before adding `useEffect`, ask: *what outside system am I syncing with?*

**Go deeper:** [TypeScript in Practice](/learn/programming-languages/typescript-in-practice).
