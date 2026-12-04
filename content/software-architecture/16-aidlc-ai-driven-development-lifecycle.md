---
title: AIDLC, the AI-Driven Development Life Cycle
summary: A software life cycle where AI drives the routine work and humans make the decisions. Learn the Inception, Construction and Operations phases, bolts, mob elaboration, and how it differs from Agile and SDLC.
level: Intermediate
tags: [architecture, aidlc, ai, sdlc, agile, process, human-in-the-loop]
---

## The big idea

A classic **SDLC** (plan, design, build, test, deploy) was designed when humans did every step and each step took days. Agile made the loops shorter (sprints), but humans still wrote the code, the tests and the docs.

**AIDLC** (AI-Driven Development Life Cycle, introduced by AWS in 2025) asks: *what if AI does most of the generating, and people do the deciding?*

> 🚗 Think of **navigation in a car**. The AI proposes the route and handles the turn-by-turn. You still choose the destination and can override any turn.

Two rules sit at the heart of it:

1. **AI proposes, humans approve.** AI creates plans, designs, code and tests. Humans validate each step.
2. **AI asks, not guesses.** The AI asks clarifying questions before acting, instead of silently assuming.

## Three phases

```mermaid
flowchart LR
    subgraph I["🟦 Inception: WHAT and WHY"]
      I1[Business intent] --> I2["AI turns it into<br/>requirements, stories,<br/>units of work"]
    end
    subgraph C["🟩 Construction: HOW"]
      C1[Domain model +<br/>logical design] --> C2[Code + tests] --> C3[Architecture<br/>+ deployment units]
    end
    subgraph O["🟧 Operations: RUN"]
      O1[Deploy with IaC] --> O2[Monitor, incidents,<br/>feedback]
    end
    I --> C --> O
    O -.->|"context + learnings"| I
```

| Phase | What AI does | What humans do | Output |
| --- | --- | --- | --- |
| **Inception** | Asks questions, drafts requirements, user stories, and splits the work into **units** | Answer questions, correct, approve | Requirements, stories, units of work |
| **Construction** | Proposes domain model and design, generates code, tests and IaC | Review design, approve, run tests | Working, tested software |
| **Operations** | Drafts deployment, watches telemetry, suggests fixes | Approve releases, own incidents | Running system plus feedback |

## New vocabulary

| Term | Meaning | Replaces |
| --- | --- | --- |
| **Intent** | The high-level business goal ("let shoppers save items for later") | Epic / initiative |
| **Unit** | A cohesive, independently deliverable piece of the intent (like a bounded context) | Epic → feature split |
| **Bolt** | A very short work cycle: hours or days, not weeks | Sprint |
| **Mob elaboration** | The whole team (product, dev, QA) refines requirements *together* with the AI in one room | Backlog grooming |
| **Mob construction** | The team reviews AI-generated design and code together, and integrates across units | Hand-offs between teams |
| **Context** | The shared memory the AI reads: requirements, domain model, standards, past decisions | Scattered wiki pages |

> Why "bolts"? When AI can generate a working slice in hours, a two-week sprint is too slow a heartbeat.

## Worked example: "Wishlist" through AIDLC

### Inception, with mob elaboration

The product owner gives the **intent**:

```text
"Shoppers should be able to save products to buy later."
```

The AI does **not** start coding. It asks:

```text
AI: Before I draft requirements, a few questions:
 1. Must users be signed in, or can guests save items too?
 2. Is there a maximum number of saved items?
 3. What happens when a saved product goes out of stock?
 4. Should wishlists be shareable in this release?
```

The team answers in the room. The AI then drafts:

```text
Requirements: R1 save item · R2 remove item · R3 list items · R4 limit 200
User stories: "As a signed-in shopper, I can save a product so that..."
Units:
  Unit A: Wishlist service (API + storage)
  Unit B: Wishlist UI (button + page)
```

Humans review and approve. **That approval is the gate** to Construction.

### Construction, per unit, in bolts

```mermaid
sequenceDiagram
    participant H as 👥 Team
    participant AI as 🤖 AI
    H->>AI: Approved requirements for Unit A
    AI->>H: Proposed domain model + logical design
    H->>AI: Approve (or: "make the limit configurable")
    AI->>H: Code + unit tests + integration tests
    H->>H: Review diff, run tests
    AI->>H: IaC and deployment unit
    H->>AI: Approve → next bolt (Unit B)
```

### Operations

The AI drafts the deployment (Terraform / CDK), sets up dashboards and alerts from the requirements ("p95 under 300 ms"), and, in production, summarises incidents. Humans approve the release and own the pager.

## Where it comes from and how it relates

```mermaid
flowchart LR
    W["Waterfall / SDLC<br/>phases, documents"] --> A["Agile / Scrum<br/>sprints, human-written code"]
    A --> D["AIDLC<br/>bolts, AI-generated work,<br/>human approval gates"]
    S["Spec-driven development<br/>specs as source of truth"] -.->|"a technique used inside"| D
```

| | SDLC (waterfall) | Agile / Scrum | AIDLC |
| --- | --- | --- | --- |
| Rhythm | Months per phase | 1 to 4 week sprints | Hours to days (bolts) |
| Who generates artifacts | Humans | Humans | **AI**, validated by humans |
| Requirements gathering | Documents | Backlog grooming | **Mob elaboration** with AI questions |
| Planning unit | Project | Story / sprint | Intent → units → bolts |
| Main risk | Slow, late feedback | Human bottleneck on routine work | Blindly trusting AI output |

**AIDLC vs spec-driven development:** SDD is a *technique* (write a spec, build from it). AIDLC is the *whole life cycle and team workflow*, and its Inception and Construction phases naturally produce and use specs.

## Guardrails you must keep

| Guardrail | Why |
| --- | --- |
| **Human approval gate between phases** | AI can be confidently wrong |
| **Tests are non-negotiable** | The only reliable check on generated code |
| **Small units, small diffs** | Reviewable by a person in minutes |
| **Shared context in the repo** | Standards, ADRs and domain language the AI must follow |
| **Security and licence review** | Generated code can include vulnerabilities |
| **Audit trail** | Record which decisions were AI-proposed and who approved |

## Pitfalls

- 🔴 **Rubber-stamping.** Approving without reading removes the "human" from human-in-the-loop.
- 🔴 **Skipping Inception.** Jumping to code means you're back to vibe coding.
- 🟡 **Giant units.** If a unit can't be finished and reviewed in days, split it.
- 🟡 **Stale context.** If the AI's context is outdated, so is its output. Update it as decisions change.
- 🟡 **Skill atrophy.** Juniors still need to learn to design and debug; pair them in mob sessions.

## Key takeaways

- AIDLC = **AI generates and asks questions, humans decide and approve.**
- Three phases: **Inception** (what/why), **Construction** (how), **Operations** (run).
- Short cycles called **bolts**; team sessions called **mob elaboration / construction**.
- Spec-driven development is one of its core techniques; Agile ideas still apply, just faster.
- The gates, tests and shared context are what keep it safe.
