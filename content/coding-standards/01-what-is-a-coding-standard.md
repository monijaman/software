---
title: "What Is a Coding Standard?"
summary: "What a coding standard is, which rules matter most, how to order them when they conflict, and a one-page standard you can copy into your own project."
level: Beginner
tags: [coding-standards, clean-code, conventions, teamwork]
---

## The big idea

A **coding standard** is a set of agreements about how code is written in a project. Think of traffic rules: driving on the left is not better than driving on the right, but everyone must pick the same side.

A good standard does three jobs:

1. **Prevents bugs**: "always handle a failed request" stops a real failure.
2. **Makes code predictable**: you can open any file and know where things are.
3. **Ends repeated arguments**: decide once, automate it, move on.

It matters even more now that AI writes code. An AI assistant copies the patterns it sees. Clear rules and consistent code give it something good to copy.

## Three kinds of rules

| Kind | Example | Who should enforce it |
| --- | --- | --- |
| **Style** | Indentation, quotes, line length | A formatter, automatically |
| **Correctness** | No unhandled promises, no mutable defaults | A linter, type checker and tests |
| **Design** | One responsibility per module, clear boundaries | People, in code review |

> 💡 If a tool can check a rule, a person should not spend review time on it.

## What to put first when rules conflict

```mermaid
flowchart TD
    A["1. Correct and secure"] --> B["2. Easy to read"]
    B --> C["3. Easy to change and test"]
    C --> D["4. Consistent with the codebase"]
    D --> E["5. Fast enough, based on measurement"]
    E --> F["6. Short or clever"]
```

For example, a one-line expression that nobody understands loses to four clear lines. A slow but correct function beats a fast one that sometimes returns the wrong total.

Performance moves up the list when you have a **measured** problem or a known limit, such as a query that will scan millions of rows.

## Core rules for any language

### 1. Names say what a thing means

```ts
// ❌ What is d? What is 86400000?
const d = (b - a) / 86400000;

// ✅
const MS_PER_DAY = 24 * 60 * 60 * 1000;
const daysUntilDue = (dueAt - now) / MS_PER_DAY;
```

- Functions are verbs: `sendInvoice`, `parseDate`.
- Booleans are yes/no questions: `isActive`, `hasAccess`, `canRefund`.
- Include the unit when it is not obvious: `timeoutMs`, `priceCents`, `sizeBytes`.

### 2. One function, one job

If you need the word "and" to describe a function, consider splitting it.

### 3. Keep the main path flat

Handle the special cases first and return early, instead of nesting `if` inside `if`.

### 4. Never hide an error

Handle it, add context and pass it on, or let it stop the operation. An empty `catch` is a bug waiting for a victim.

### 5. Check data at the boundary

Requests, files, environment variables and third-party responses are untrusted. Validate them once where they enter, then use typed data inside.

### 6. Comments explain *why*

```python
# ❌ Repeats the code
retries += 1  # add one to retries

# ✅ Gives a reason the code cannot show
# The payment provider locks a card for 30 s after a timeout, so wait longer than that.
time.sleep(35)
```

### 7. Follow the language's own conventions

| Language | Functions and variables | Types | Usual formatter |
| --- | --- | --- | --- |
| JavaScript / TypeScript | `camelCase` | `PascalCase` | Prettier |
| Python | `snake_case` | `PascalCase` | Ruff or Black |
| Go | `camelCase`, or `PascalCase` when exported | same rule | `gofmt` |
| Rust | `snake_case` | `PascalCase` | `rustfmt` |
| SQL | `snake_case` is common | table names: singular or plural, pick one | SQLFluff |

## A one-page standard you can copy

```md
# Coding standard

## Always
- Format and lint before committing. CI fails if they fail.
- Validate all external input at the boundary.
- Handle every error or pass it on with context.
- Add a test for each new behaviour and each fixed bug.
- Store money as integer minor units or decimal, never float.
- Store timestamps in UTC.

## Never
- Commit secrets, or write secrets or personal data to logs.
- Build SQL, shell commands or HTML by joining strings with user input.
- Skip or weaken a test to make the build pass.
- Mix a refactor with a behaviour change in one commit.

## Prefer
- Existing helpers and dependencies over new ones.
- Early returns over nested conditions.
- Plain functions over classes when there is no state to protect.
- Composition over inheritance.
```

Keep it short. A 60-page standard is not read, and rules nobody reads do not protect anyone.

## When to break a rule

Rules are defaults. Break one when following it makes the code worse, and leave the reason in a comment:

```ts
// eslint-disable-next-line no-await-in-loop -- the provider allows one request at a time
await syncAccount(account);
```

## Common mistakes with standards

| Mistake | Better |
| --- | --- |
| Arguing about formatting in reviews | Use a formatter with default settings |
| Copying a big company's guide unchanged | Start with ten rules that solve *your* problems |
| Reformatting the whole codebase in a feature branch | One separate formatting-only commit |
| Rules with no reason | Write one line of "why" next to each rule |

## Key takeaways

- A standard exists to prevent bugs and make code predictable.
- Automate style, use tools for correctness, and save human review for design.
- Correct, readable and changeable come before short and clever.

**Next:** turn these rules into a repeatable way of writing a function.
