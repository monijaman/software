---
title: "Enforcing Standards: Tools, CI, Reviews and a Master Checklist"
summary: "Make the standard automatic with formatters, linters, type checks, hooks and CI, run kind and useful code reviews, introduce rules into an old codebase, and use one checklist for every change."
level: Intermediate
tags: [coding-standards, linting, ci-cd, code-review, checklist, tooling]
---

## The big idea

A rule that depends on memory will be forgotten. Put each rule at the **earliest and cheapest** place that can check it.

```mermaid
flowchart LR
    A["Editor<br/>seconds"] --> B["Commit hook<br/>seconds"] --> C["CI<br/>minutes"] --> D["Review<br/>hours"] --> E["Production<br/>expensive"]
```

This also makes AI safer. An assistant can run the linter and tests, see its own mistakes and correct them.

## Tools by language

| Language | Format | Lint | Types and safety | Tests |
| --- | --- | --- | --- | --- |
| JavaScript / TypeScript | Prettier | ESLint | `tsc --noEmit` | Vitest, Jest or `node --test` |
| Python | `ruff format` | `ruff check` | mypy or Pyright | pytest |
| Go | `gofmt` | `go vet`, golangci-lint | compiler, `-race` | `go test` |
| Rust | `cargo fmt` | `cargo clippy` | compiler | `cargo test` |
| SQL | SQLFluff | SQLFluff | database constraints | Queries on a small test data set |

## One command for everything

Give people, CI and AI the same command:

```json
{
  "scripts": {
    "format:check": "prettier --check .",
    "lint": "eslint . --max-warnings 0",
    "typecheck": "tsc --noEmit",
    "test": "vitest run",
    "check": "npm run format:check && npm run lint && npm run typecheck && npm test"
  }
}
```

```yaml
# .github/workflows/check.yml
name: check
on: [pull_request]
permissions:
  contents: read
jobs:
  check:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-node@v4
        with:
          node-version: 22
          cache: npm
      - run: npm ci
      - run: npm run check
```

Make the check **required** in your branch settings. A failing check that can be ignored will be ignored. Hooks can be skipped, so CI is the real gate.

Add automatic checks for **secrets** and **vulnerable dependencies** too.

## Adding rules to an old codebase

1. Format everything in **one separate commit** and list it in `.git-blame-ignore-revs`.
2. Turn on a few rules that catch real bugs first.
3. Apply strict rules to new and changed files.
4. Lower the number of old warnings gradually, and never let it rise.

Do not fix 4,000 warnings in one pull request. Nobody can review it.

## Commits and pull requests

- One purpose per pull request. Aim for a size that can be reviewed in one sitting.
- The title says **what**; the description says **why** and **how it was tested**.
- Separate refactoring from behaviour changes.
- Say which parts were written by AI if your team asks for it, and review them yourself first.

## Useful review comments

| ❌ | ✅ |
| --- | --- |
| "This is wrong." | "With an empty cart this divides by zero. Could we return early?" |
| "Why did you do it like this?" | "What was the reason for a second query here?" |
| "Rename this." | "nit: `daysUntilDue` would say the unit." |

- Mark optional comments with `nit:`.
- Discuss the code, not the person.
- If the same comment appears three times, turn it into a lint rule.

## The master checklist

### Correct

- [ ] Does what the requirement says, with nothing extra
- [ ] Empty, one, many, missing, boundary and duplicate cases handled
- [ ] Two requests at the same time cannot break the data
- [ ] Money, dates and rounding are exact

### Safe

- [ ] Input validated on the server
- [ ] Permission **and** ownership checked
- [ ] No string-built SQL, shell commands or HTML
- [ ] No secrets or personal data in code or logs

### Reliable

- [ ] Errors are handled or passed on with context, never hidden
- [ ] Network calls have timeouts; retries are limited and safe
- [ ] Files, connections, timers and locks are released

### Readable

- [ ] Names show meaning and units
- [ ] The main path is easy to follow
- [ ] Follows existing patterns and reuses existing helpers
- [ ] No unused code, options or abstractions

### Proven

- [ ] New behaviour has a test that fails without the change
- [ ] No test was skipped or weakened
- [ ] Format, lint, types and tests pass, and someone saw the output

### Extra for AI-written code

- [ ] Every imported package and method exists in our version
- [ ] Assumptions were listed and confirmed
- [ ] Only the requested files changed
- [ ] I can explain each line

## A 30-day plan

| Week | Do this |
| --- | --- |
| 1 | Add a formatter and one `check` command |
| 2 | Add linting and types to CI, and make it required |
| 3 | Write a one-page standard and an `AGENTS.md` |
| 4 | Review the last ten bugs. Which rule or test would have caught each one? |

## Key takeaways

- Automate style, test behaviour, and use people for judgement.
- Same command everywhere: laptop, CI and AI assistant.
- Grow the standard from **your real bugs**, and delete rules that do not help.

**Practice:** take a recent change of yours, go through the master checklist, and fix the first two problems you find.
