---
title: "Working With AI: Prompts, Rules and Review"
summary: "A practical workflow for getting good code from an AI assistant: write a clear task, add project rules, work in small steps, demand evidence and review the diff in the right order."
level: Intermediate
tags: [coding-standards, ai, prompting, code-review, agents]
---

## The big idea

Treat an AI assistant like a very fast new teammate who knows many languages but **joined your project today**. It needs context, a clear goal, and a way to check its own work.

```mermaid
flowchart LR
    A["Clear task"] --> B["Short plan"] --> C["Small change"] --> D["Run checks"] --> E["Human review"] --> F["Merge"]
    D -- "fails" --> C
    E -- "problem found" --> A
```

## Step 1: Write a task it can complete correctly

```text
❌ Add rate limiting to the login.
```

```text
✅ Goal: limit failed logins to 5 per 15 minutes, per account and IP address.

Context:
- Express 5, TypeScript, Redis client in src/lib/redis.ts
- The route is in src/routes/auth.ts
- Follow the middleware style in src/middleware/requireLogin.ts

Rules:
- A successful login resets the counter
- When limited, return 429 with a Retry-After header
- If Redis is down, allow the login and log a warning
- No new dependencies

Done when:
- Tests cover: 5th attempt, 6th attempt, reset, Redis down
- npm run typecheck and npm test pass; show me the output

Before coding, list your assumptions and anything unclear.
```

The five parts are **goal, context, rules, done when, assumptions**. The Redis line is the important kind of detail: allowing logins during an outage is a business decision, so a person should make it.

## Step 2: Put lasting rules in a file

Rules you repeat belong in the repository. Many tools read `AGENTS.md`; Claude Code reads `CLAUDE.md`, which can import it.

```md
# AGENTS.md

## Commands
- Type check: npm run typecheck
- Tests: npm test
- Lint: npm run lint

## Rules
- Next.js 16: read the docs in node_modules/next/dist/docs before using an API.
- Money is integer cents. Dates are UTC.
- Every query on customer data filters by accountId.
- Look in src/lib for a helper before writing a new one.
- Do not add dependencies without asking.
- Do not skip or weaken tests. If a test looks wrong, stop and explain.

## Done means
- Type check, lint and tests pass, and you ran them.
```

Write rules that are **specific and checkable**. "Write clean code" changes nothing. "Return early instead of nesting more than two levels" does. When the AI repeats a mistake, add one rule. When a rule stops being useful, delete it.

## Step 3: Work in small steps

- Ask for a plan first when the change touches several files.
- Keep each change small enough to review properly.
- Commit working states, so a bad step is easy to undo.
- If a conversation goes in circles after two or three failed fixes, start fresh with what you learned.

## Step 4: Demand evidence

| Instead of accepting | Ask for |
| --- | --- |
| "This should fix it" | A test that failed before and passes now |
| "All tests pass" | The command and its output |
| "This is faster" | Measurements before and after |
| "The library supports this" | The documentation page for our version |

## Step 5: Review in this order

1. **Scope**: do the changed files match the request?
2. **Tests**: were any removed, skipped or loosened? Do the expected values come from the requirement?
3. **Boundaries**: input validation, permissions, SQL, secrets.
4. **Logic**: walk through an empty, a boundary and a failing case by hand.
5. **Concurrency and scale**: two requests at once, 10,000 rows.
6. **Design**: duplicates, unneeded abstraction, new dependencies.
7. **Names and comments**: last, because they are cheap to fix.

> 💡 **The explain test:** if you cannot explain a line to a teammate, do not merge it yet. Ask what it does, or replace it with something you understand.

## Useful review prompts

```text
Review this diff for bugs only. For each one give the file, the line, an input
that triggers it, and the wrong result. If you find none, say so.
```

```text
Which edge cases does this function not handle? Do not change the code yet.
```

```text
What is the simplest version of this that still meets the requirement?
```

A fresh session often reviews better than the one that wrote the code, because it is not attached to earlier decisions. It can still share the same blind spots, so it supports human review and does not replace it.

## What to delegate and what to keep

| Delegate freely | Delegate, then review closely | Keep the decision yourself |
| --- | --- | --- |
| Boilerplate, small scripts | Business logic | Business rules and priorities |
| First draft of tests | Database migrations | Security model |
| Explaining unfamiliar code | Authentication and payments | Architecture that is hard to undo |
| Mechanical refactors with tests | Concurrency | What gets released |

Do not paste secrets, customer data or private keys into a tool your company has not approved for them.

## Common mistakes people make

- Accepting a 1,000-line change because reading it is tiring.
- Asking "are you sure?" The answer may change without new evidence. Ask for a test instead.
- Letting the same AI session write the code, the tests and the only review.
- Using AI for everything while learning. Try first, then ask for feedback, so you can still judge the result.

## Key takeaways

- Goal, context, rules, done when, assumptions.
- Put repeated rules in the repository and keep them checkable.
- Small changes, real evidence, tests reviewed first.

**Go deeper:** [AI Coding Agents](/learn/ai/ai-coding-agents) covers Claude Code and Codex, hooks, permissions and automation.
