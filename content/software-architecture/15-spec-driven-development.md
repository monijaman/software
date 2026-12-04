---
title: Spec-Driven Development
summary: Write the spec first, then let humans and AI agents build from it. Learn the spec, plan, tasks, implement loop, EARS requirements, a full worked example, and when specs are overkill.
level: Intermediate
tags: [architecture, spec-driven, ai, specs, requirements, kiro, spec-kit]
---

## The big idea

When you hire a builder, you don't say "make me a nice house" and walk away. You hand over **blueprints**. If the house is wrong, you check the blueprints first: was the plan wrong, or was the build wrong?

**Spec-driven development (SDD)** applies this to software. The **specification** is the main artifact. Code is something you *generate and verify against the spec*, not the other way around.

It became popular because of AI coding assistants. Give an agent a vague prompt ("add login") and you get a lucky guess, often called **vibe coding**. Give it a clear spec and you get something you can **review and test**.

```mermaid
flowchart LR
    V["🎲 Vibe coding<br/>prompt → code → fix → fix → fix"] -.->|"unclear intent,<br/>hard to review"| X[😵]
    S["📐 Spec-driven<br/>intent → spec → plan → tasks → code"] -->|"reviewable at every step"| Y[✅]
```

## The four-step loop

Most tools (AWS Kiro, GitHub Spec Kit, OpenSpec, Tessl) follow the same shape:

```mermaid
flowchart LR
    A["1️⃣ Specify<br/>WHAT and WHY<br/>(requirements)"] --> B["2️⃣ Plan<br/>HOW<br/>(design, tech choices)"]
    B --> C["3️⃣ Tasks<br/>small, testable steps"]
    C --> D["4️⃣ Implement<br/>agent or human,<br/>one task at a time"]
    D -->|"review against spec"| A
```

| Step | Question | Output | Who reviews |
| --- | --- | --- | --- |
| **Specify** | What should it do, and for whom? | `requirements.md` with acceptance criteria | Product + engineers |
| **Plan** | How will we build it? | `design.md`: components, data model, APIs, risks | Architect / tech lead |
| **Tasks** | What are the small steps? | `tasks.md`: ordered checklist, each linked to a requirement | Engineers |
| **Implement** | Do one task | Code + tests | You, with the diff and the spec side by side |

> 💡 Each step is a **checkpoint**. You fix a wrong assumption in a 10-line requirement instead of in 2,000 lines of code.

## A good spec says WHAT, not HOW

| ❌ Vague or too technical | ✅ Clear and testable |
| --- | --- |
| "Add a login page with JWT and bcrypt" (HOW too early) | "Users can sign in with email and password" |
| "Make it fast" | "The product list responds in under 300 ms at p95 with 1,000 concurrent users" |
| "Handle errors" | "If the payment fails, the order stays `PENDING` and the user sees a retry option" |

### EARS: a simple sentence template

**EARS** (Easy Approach to Requirements Syntax) is used by Kiro. Each requirement follows a pattern:

```text
WHEN <trigger> THE SYSTEM SHALL <response>
IF <unwanted condition> THEN THE SYSTEM SHALL <response>
WHILE <state> THE SYSTEM SHALL <behaviour>
```

Because each line has a trigger and a response, it converts almost directly into a test.

## Worked example: "Wishlist" for an online shop

### 1. Requirements (`requirements.md`)

```md
# Feature: Wishlist

## User story
As a shopper, I want to save products to a wishlist so I can buy them later.

## Acceptance criteria
1. WHEN a signed-in user clicks "Save" on a product THE SYSTEM SHALL add it to their wishlist.
2. WHEN the product is already saved THE SYSTEM SHALL ignore the duplicate and return success.
3. IF the user is not signed in THEN THE SYSTEM SHALL return 401.
4. WHEN a saved product is out of stock THE SYSTEM SHALL still show it, marked "Unavailable".
5. THE SYSTEM SHALL limit a wishlist to 200 items and return 409 beyond that.

## Out of scope
Sharing wishlists, price-drop alerts.
```

Note the **Out of scope** section. It stops the agent (and the team) from gold-plating.

### 2. Design (`design.md`)

```md
## Components
- `WishlistController` (driving adapter): POST/DELETE/GET /wishlist/items
- `AddToWishlist` use case: enforces limit + idempotency
- `WishlistRepository` port → Postgres adapter

## Data model
wishlist_items(user_id, product_id, added_at, PRIMARY KEY (user_id, product_id))

## Decisions
- Composite primary key makes "add" naturally idempotent (INSERT ... ON CONFLICT DO NOTHING).
- No separate wishlist table: one user = one wishlist (YAGNI until sharing is needed).

## Risks
- Counting rows per request: fine under 200 items, revisit if the limit grows.
```

### 3. Tasks (`tasks.md`)

```md
- [ ] 1. Migration: create wishlist_items (req 1, 2)
- [ ] 2. WishlistRepository port + Postgres adapter, with integration test (req 1, 2)
- [ ] 3. AddToWishlist use case: limit of 200, duplicate is a no-op (req 2, 5)
- [ ] 4. POST /wishlist/items with auth guard (req 1, 3)
- [ ] 5. GET /wishlist/items joins product stock status (req 4)
```

Every task points back to a requirement number, so you can verify **coverage** ("is requirement 5 tested anywhere?").

### 4. Implement one task at a time

```text
Prompt to the agent:
"Implement task 3 from tasks.md. Follow design.md. Write tests for
requirements 2 and 5 first. Don't touch other tasks."
```

The result is small, reviewable and tied to a spec line:

```ts
export class AddToWishlist {
  constructor(private readonly repo: WishlistRepository) {}

  async execute(userId: string, productId: string): Promise<void> {
    if (await this.repo.has(userId, productId)) return;          // req 2
    if ((await this.repo.count(userId)) >= 200) {                // req 5
      throw new WishlistFullError();
    }
    await this.repo.add(userId, productId);
  }
}
```

## The "constitution": rules that apply to every feature

Spec Kit calls it a **constitution**; other tools use steering files or `AGENTS.md` / `CLAUDE.md`. It holds project-wide rules so you don't repeat them in every spec:

```md
# Project principles
- TypeScript strict mode; no `any`.
- Hexagonal architecture: use cases never import the database driver.
- Every public endpoint needs an integration test.
- Money is stored as integer cents.
- Never log personal data.
```

## Spec-driven vs other approaches

| | Vibe coding | TDD | Spec-driven |
| --- | --- | --- | --- |
| Starts with | A prompt | A failing test | A reviewed spec |
| Best at | Prototypes, throwaway scripts | Small units of logic | Whole features, team work, AI agents |
| Weakness | No record of intent | Tests alone don't explain *why* | Upfront writing cost |
| Combines with | | ✅ Tests come *from* the spec's acceptance criteria | |

## Pitfalls

| Pitfall | What happens | Fix |
| --- | --- | --- |
| **Spec as a novel** | Nobody reads 20 pages | One page per feature; bullet points |
| **Spec drifts from code** | Docs lie | Update the spec in the same PR as the code; treat it as source |
| **Too much HOW** | You're writing code in English | Keep requirements about behaviour; put tech in the design |
| **Waterfall in disguise** | Big spec, big bang | Small specs per feature, iterate often |
| **Skipping review** | Agent faithfully builds the wrong thing | Humans approve spec and plan *before* implementation |

## When to use it

✅ Features with several moving parts, work done by AI agents, teams that need shared understanding, regulated or long-lived systems.

❌ One-line fixes, exploratory spikes, throwaway prototypes. Just write the code.

## Key takeaways

- The **spec is the source of truth**; code is generated and checked against it.
- Loop: **Specify → Plan → Tasks → Implement**, reviewing at every step.
- Requirements say **what** (testable, EARS-style); the design says **how**.
- Link tasks to requirements so you can check coverage.
- Keep specs small, living, and stored in the repo next to the code.
