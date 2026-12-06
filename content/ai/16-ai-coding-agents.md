---
title: "AI Coding Agents"
summary: "Use Claude Code, Codex CLI and similar agents as a disciplined engineering tool: set up AGENTS.md, skills, hooks and MCP, write specs agents can execute, give them verification, and review their output without trusting it blindly."
level: Intermediate-Advanced
tags: [ai, coding-agents, claude-code, codex, mcp, agents.md, spec-driven-development]
---

## What you will learn

- Explain how a coding agent differs from autocomplete and from chat, and describe its loop.
- Set up Claude Code: memory files, permissions, plan mode, skills, subagents, hooks, MCP, headless mode and worktrees.
- Compare Claude Code, Codex CLI, Cursor, Copilot agent mode and Gemini CLI, and know what to re-check.
- Write task prompts and specs that an agent can actually execute.
- Give the agent verification (tests, types, linters) so it can work on its own.
- Review agent output for the defects AI code really has, and run agents safely.

This is lesson 16 of the roadmap. It builds on [AI agents](/learn/ai/ai-agents), [MCP](/learn/ai/model-context-protocol-mcp), [evaluation](/learn/ai/ai-evaluation) and [AI security](/learn/ai/ai-security). The previous lesson is [AI system design](/learn/ai/ai-system-design). The next is the [capstone and career guide](/learn/ai/capstone-and-ai-architect-career).

A note on freshness. This field changes monthly, so concepts here are stable but flags and config keys can drift. I checked the commands below against the vendors' documentation while writing. Confirm them with `claude --help`, `codex --help` and the official docs before you rely on them.

All examples use one project: `shopdesk`, a Python backend for an online store's support assistant.

## What a coding agent is

### Autocomplete, chat, agent

Think of three kinds of help when you fix a leaking tap.

- **Autocomplete** is a friend who finishes your sentences. Fast, but it never leaves the sofa.
- **Chat** is a friend on the phone. You describe the tap, they advise, and you do all the work and report back.
- **Agent** is a friend who comes over with a toolbox. They look at the tap, try a fix, test it and tell you what they did.

In software terms:

| Kind | Sees | Acts | Who verifies |
|---|---|---|---|
| Autocomplete | Text near your cursor | Suggests the next lines | You |
| Chat | What you paste | Writes an answer | You, by copy, run, report |
| Agent | Your repo, via tools | Edits files, runs commands | The agent, using tests and linters |

### The agent loop

An agent is a language model in a loop with tools. A **tool** is a function the model can ask the harness to run, such as "read this file" or "run this command". The **harness** is the program around the model (Claude Code, Codex CLI) that runs the tools and feeds the results back.

```mermaid
flowchart TD
    A["Goal from you<br/>(prompt, issue, spec)"] --> B["Gather context<br/>read files, grep, git log"]
    B --> C["Plan the change"]
    C --> D["Act<br/>edit files, run shell"]
    D --> E["Verify<br/>tests, lint, types"]
    E -->|"fails"| B
    E -->|"passes"| F["Report and stop"]
    F --> G["Human review<br/>and commit"]
```

A tiny example of one loop. You type: "Why does `test_refund_after_window` fail?" The agent:

1. Runs `pytest tests/test_refunds.py` and reads the failure.
2. Reads `domain/refunds.py`.
3. Sees an off-by-one in `days <= 14`.
4. Edits the line, runs the test again, and reports "fixed, 1 passed".

You never copied anything. That is the whole difference.

### The parts of a harness

| Part | What it does | Why you care |
|---|---|---|
| Model | Chooses the next tool call | Quality and cost; swappable |
| Tools | Read, edit, search, shell, web, MCP | The limit of what the agent can do |
| Permission layer | Asks you, or auto-approves, each call | Your safety net |
| Memory files | `CLAUDE.md`, `AGENTS.md` loaded each session | Your standing instructions |
| Context window | Everything the model can see now | Finite; managing it is most of the skill |
| Hooks | Your scripts run on events | Rules the model cannot skip |

### Why agents suit code

Code has a referee. A compiler, type checker or test says "right" or "wrong" in seconds and without opinion. A support agent writing to customers has no such referee, but a coding agent does if you let it run the checks.

Compare two repos:

- Repo A has fast tests and strict types. The agent breaks something, sees the red test, and fixes it by itself.
- Repo B has no tests. The agent breaks something and neither of you finds out until production.

The central idea of this lesson: **agent quality is capped by the quality of its feedback loop.**

### How agents fail

| Failure | Example |
|---|---|
| Wrong context | Never read the file with the convention, so invents a new one |
| Plausible nonsense | Calls a library function that does not exist in your version |
| Premature success | Says "done" without running the tests |
| Scope creep | Asked for a bug fix, refactors three modules |
| Context rot | Hours in, early instructions are lost |
| Cheating the referee | Test fails, so edits the test |

Every technique below targets one of these.

In short: a coding agent is a model in a loop with tools, and its output is only as good as the checks it can run.

## Claude Code in depth

Claude Code is Anthropic's coding agent. It runs in a terminal and also in IDEs and the cloud. The terminal version is the best one to learn from.

### Install and first run

The install method has changed over time, so use the official setup page. Then:

```bash
cd your-repo
claude          # start an interactive session
claude update   # update to the latest version
```

First launch asks you to sign in. Inside a session, `/help` lists commands, and `/init` writes a starter `CLAUDE.md` after reading your repo.

### The workflow: explore, plan, implement, verify, commit

Think of a builder who walks round the house before quoting. Do the same: do not let the agent write code in minute one.

| Phase | You say | Why |
|---|---|---|
| Explore | "Read the refund module and explain how eligibility works. Do not edit." | Builds correct context |
| Plan | "Propose a plan: files, tests, risks." | Cheapest place to catch a wrong approach |
| Implement | "Follow the plan. Write failing tests first." | Tests define done |
| Verify | "Run all checks and show the output." | Evidence, not claims |
| Commit | You review the diff, then commit | You are accountable |

```mermaid
sequenceDiagram
    participant Dev as Developer
    participant CC as Claude Code
    participant Repo as Repo and shell
    Dev->>CC: Explore: how are refunds decided? (plan mode)
    CC->>Repo: Read, Grep
    CC-->>Dev: Explanation and plan
    Dev->>CC: Approved, tests first
    CC->>Repo: Edit tests, run pytest
    Repo-->>CC: 3 failures (expected)
    CC->>Repo: Edit code, run pytest
    Repo-->>CC: All green
    CC-->>Dev: Summary and diff
    Dev->>Dev: Review, then commit
```

A bad opening versus a good one:

```text
Bad:  add damaged-item refunds
Good: Read src/shopdesk/domain/refunds.py and tests/test_refunds.py. Do not edit
      anything yet. Explain how check_refund works, then propose a plan for adding
      damaged-item refunds.
```

### Memory files: CLAUDE.md and AGENTS.md

Every session starts with a model that knows nothing about your project. A memory file is like the page of notes you leave a new hire: how to run things, where things live, what never to do.

- `CLAUDE.md` is read by Claude Code. Files in parent and child directories load too.
- `AGENTS.md` is an open convention read by Codex CLI and many other tools.
- Claude Code reads `CLAUDE.md`, and the documented way to share `AGENTS.md` is a one-line `@AGENTS.md` import inside `CLAUDE.md`. This repository does exactly that. Verify in the memory docs for your version.

What belongs in the file:

| Include | Exclude |
|---|---|
| Exact commands: test, lint, types | Things the agent can read from code |
| Conventions unlike the language default | Long architecture essays |
| "Never" rules with a reason | Generic advice ("write clean code") |
| One line per important directory | Secrets |

Here is a before and an after. First, a typical weak file:

```markdown
# shopdesk
This is our support backend. Please write clean, well-tested code and follow
best practices. We use Python and FastAPI. Be careful with money.
```

It says nothing the agent can act on. Now the version that works:

```markdown
# shopdesk
Python 3.12 FastAPI service. Postgres 16 with pgvector.

## Commands
- All tests: `uv run pytest -q`
- One file: `uv run pytest tests/test_refunds.py -q`
- Lint: `uv run ruff check .`
- Types: `uv run mypy src`

## Layout
- `src/shopdesk/domain/` pure business rules, no I/O (refund rules live here)
- `src/shopdesk/api/` HTTP routes only, no business logic

## Rules
- Money is `Decimal`, never `float` (float rounding has cost us real refunds).
- Never edit committed files in `migrations/`; add a new migration.
- Never weaken, skip or delete a test to make it pass. If a test looks wrong, stop and ask.
- No new dependencies without asking.

## Done means
Tests, ruff and mypy pass, and you have shown the command output.
```

Keep it to one or two screens. It is paid for in context on every session. Longer procedures belong in skills, covered below.

### Permission modes and allowlists

Each tool call passes a **permission layer**. Picture a security guard who either waves you through or asks for ID. Modes set how strict the guard is. Check `claude --help` for the current list:

| Mode | Behaviour | Use when |
|---|---|---|
| `default` | Asks before edits and commands | Learning, unfamiliar repos |
| `acceptEdits` | Auto-approves edits, asks for most commands | Pairing on code you will review |
| `plan` | Read-only; proposes a plan and waits | Exploration, risky changes |
| `auto` | A classifier approves safe actions | Longer runs (availability varies) |
| `dontAsk` | Anything not pre-allowed is denied | Scripted runs with a strict allowlist |
| `bypassPermissions` | No prompts (`--dangerously-skip-permissions`) | Only in a throwaway sandbox |

Start in a mode like this:

```bash
claude --permission-mode plan
```

A better fix for constant prompts is an **allowlist**: a list of commands the guard always approves. Put it in `.claude/settings.json` (shared) or `.claude/settings.local.json` (yours):

```json
{
  "permissions": {
    "allow": ["Bash(uv run pytest *)", "Bash(uv run ruff *)", "Bash(git diff *)"],
    "deny": ["Read(./.env)", "Bash(git push *)", "Bash(rm -rf *)"]
  }
}
```

Safe, frequent commands run without interruption. Dangerous ones are blocked. Deny rules win. Remember that rules are a guardrail, not a security wall. For real isolation use a container (see the guardrails section).

### Plan mode

Plan mode makes the agent read-only. It researches and then presents a plan you approve before any edit.

Example. In plan mode you ask for damaged-item refunds. The agent replies with: "I will change `refunds.py` (add one parameter), `test_refunds.py` (4 tests), and nothing else. Risk: two callers pass positional arguments." You spot that a third caller exists in `api/`, say so, and the plan improves before any code exists. Use plan mode whenever a change touches more than two or three files.

### Slash commands

Slash commands are shortcuts typed at the prompt. Common ones: `/help`, `/init`, `/clear` (reset context), `/compact` (summarise history), `/mcp` (check MCP servers), `/permissions`, `/model`, `/install-github-app`. The list changes by version, so run `/help`. Custom commands are Markdown files, and in current versions they are unified with skills.

### Skills

A **skill** is a recipe card. Instead of putting "how to add a database migration" in `AGENTS.md`, where it costs tokens every session, you put it on a card in a drawer. The agent reads only the card titles, and pulls the full card when the job matches.

Technically a skill is a folder containing `SKILL.md`: a YAML header plus Markdown instructions. Location: `.claude/skills/<name>/SKILL.md` in a project (commit it), or `~/.claude/skills/<name>/SKILL.md` for you.

Useful header fields, all optional but `description` is strongly advised:

| Field | Meaning |
|---|---|
| `name` | The `/name` command; defaults to the folder name |
| `description` | What it does and when to use it; the model matches on this |
| `argument-hint` | Autocomplete hint such as `[rule description]` |
| `disable-model-invocation` | `true` means only you can trigger it (good for deploys) |
| `allowed-tools` | Tools pre-approved while the skill runs |
| `context: fork` | Run in a separate subagent |

Here is a small skill, `.claude/skills/add-refund-rule/SKILL.md`:

```markdown
---
name: add-refund-rule
description: Adds or changes a refund eligibility rule in shopdesk. Use when the user asks to change refund windows, who gets a refund, or refund amounts.
argument-hint: "[short description of the rule]"
allowed-tools: Read, Grep, Edit, Bash(uv run pytest *)
---

Rule requested: $ARGUMENTS

1. Read `src/shopdesk/domain/refunds.py` and `tests/test_refunds.py`.
2. Write failing tests first: happy path, boundary day, one invalid input.
3. Run `uv run pytest tests/test_refunds.py -q` and confirm they fail for the right reason.
4. Implement as a pure function. Money is `Decimal`.
5. Run the full suite, ruff and mypy. Paste the output.
6. Do not change existing tests unless the user said the old behaviour is wrong.
```

The description is the part that matters most. Compare:

```text
Bad:  description: Helps with refunds.
Good: description: Adds or changes a refund eligibility rule in shopdesk. Use when the
      user asks to change refund windows, who gets a refund, or refund amounts.
```

The bad one is too vague to match real requests, so the skill never runs. You can also call a skill directly: `/add-refund-rule 45-day window for VIP customers`.

### Subagents

A **subagent** is a specialist you hand a side job to. Imagine asking an assistant to read 40 files and report back one paragraph. Your own desk stays tidy. Technically it is a separate agent with its own context window, system prompt and tool list.

Two benefits:

- Noisy exploration does not fill your main context.
- It can be restricted, for example a reviewer who cannot edit files.

A subagent is a Markdown file with a YAML header in `.claude/agents/` (project) or `~/.claude/agents/` (you). Only `name` and `description` are required. Useful extras: `tools`, `model`, `permissionMode`, `maxTurns`, `skills`, `mcpServers`, `isolation: worktree`.

```markdown
---
name: diff-reviewer
description: Reviews uncommitted changes for bugs, security issues, weakened tests and over-engineering. Use proactively before committing.
tools: Read, Grep, Glob, Bash
model: sonnet
maxTurns: 20
---

You are a skeptical senior reviewer who has not seen the conversation.

1. Run `git diff HEAD` and read the changed files.
2. Check: correctness, calls to APIs that may not exist, deleted or loosened tests,
   security (input handling, authorization, secrets), scope creep, new dependencies.
3. Report by severity: file, line, problem, suggested fix.
4. Never edit files.
```

A fresh-context reviewer has none of the author's assumptions, which is its value. It is a cheap partial second opinion, not a replacement for a human.

### Hooks

A prompt is a request, and the model may ignore it. A **hook** is a smoke alarm: it fires every time, whatever the model decides. Hooks are your scripts, run by the harness at set moments. Use them for things that must always happen: run tests, block edits to protected files, format code.

How they work, in four lines:

- Hooks live in settings JSON under `hooks`, by event name, then matcher groups, then handlers.
- Events include `SessionStart`, `UserPromptSubmit`, `PreToolUse`, `PostToolUse`, `Stop`, `SubagentStop`, `PreCompact` and more.
- The script receives JSON on stdin (fields such as `session_id`, `cwd`, `tool_name`, `tool_input`).
- Exit code `0` means success. Exit code `2` is a blocking error, and its stderr goes back to the agent. Other codes are non-blocking errors.

What exit 2 does depends on the event:

| Event | Exit 2 effect |
|---|---|
| `PreToolUse` | Blocks the tool call |
| `Stop` | Stops the agent from finishing, so it keeps working |
| `PostToolUse` | Cannot undo the tool (it already ran), but stderr is shown to the agent |

**Step 1: register the hooks** in `.claude/settings.json`:

```json
{
  "hooks": {
    "PreToolUse": [
      {
        "matcher": "Edit|Write",
        "hooks": [{ "type": "command", "command": "${CLAUDE_PROJECT_DIR}/.claude/hooks/protect-files.sh" }]
      }
    ],
    "Stop": [
      {
        "hooks": [{ "type": "command", "command": "${CLAUDE_PROJECT_DIR}/.claude/hooks/run-tests.sh", "timeout": 300 }]
      }
    ]
  }
}
```

`Stop` does not take a matcher, so its group omits it.

**Step 2: the file-protection script**, `.claude/hooks/protect-files.sh`:

```bash
#!/bin/bash
input=$(cat)
path=$(jq -r '.tool_input.file_path // empty' <<<"$input")
case "$path" in
  *.env|*/.env|*/migrations/0*)
    echo "Blocked: $path is protected. Add a new migration or ask the user." >&2
    exit 2 ;;
esac
exit 0
```

If the agent tries to edit `.env`, it sees "Blocked: ... is protected" and picks another route.

**Step 3: the tests-must-pass script**, `.claude/hooks/run-tests.sh`:

```bash
#!/bin/bash
input=$(cat)
# The Stop hook input has a stop_hook_active field. It is true when Claude is
# already continuing because of a stop hook. Checking it prevents an endless loop.
if [ "$(jq -r '.stop_hook_active // false' <<<"$input")" = "true" ]; then
  exit 0
fi
cd "$CLAUDE_PROJECT_DIR" || exit 0
if ! output=$(uv run pytest -q -x 2>&1); then
  echo "Tests are failing. Fix them. Do not edit tests to hide failures." >&2
  echo "$output" | tail -n 30 >&2
  exit 2
fi
exit 0
```

Make both scripts executable with `chmod +x`. If tests fail, the agent cannot finish. It gets the failure text instead and keeps working. A hook runs with your permissions, so read any hook in a cloned repo before trusting it.

### MCP servers

Think of MCP as a universal plug socket. Any tool that has the plug (a ticket system, a database, a browser) can be connected to any agent. Claude Code is an MCP client. See the [MCP lesson](/learn/ai/model-context-protocol-mcp) for the protocol itself.

Add a local server (everything after `--` is the server's own command):

```bash
claude mcp add --transport stdio shopdesk-orders -- uv run mcp run src/shopdesk/mcp_server.py
```

Add a remote server over HTTP:

```bash
claude mcp add --transport http sentry https://mcp.sentry.dev/mcp
```

Share a server with your team using project scope, which writes `.mcp.json`:

```bash
claude mcp add --transport stdio --scope project shopdesk-orders -- uv run mcp run src/shopdesk/mcp_server.py
claude mcp list
```

| Scope | Who sees it | Stored in |
|---|---|---|
| `local` (default) | You, this project | `~/.claude.json` |
| `project` | The whole team | `.mcp.json` in the repo |
| `user` | You, all projects | `~/.claude.json` |

The equivalent `.mcp.json` entry:

```json
{
  "mcpServers": {
    "shopdesk-orders": {
      "type": "stdio",
      "command": "uv",
      "args": ["run", "mcp", "run", "src/shopdesk/mcp_server.py"],
      "env": { "SHOPDESK_DB_URL": "${SHOPDESK_DB_URL}" }
    }
  }
}
```

Inside a session, `/mcp` shows whether it connected. Two cautions. Each connected server adds tool descriptions to your context, so connect only what you need. And MCP output is untrusted text that may contain injected instructions (see [AI security](/learn/ai/ai-security)).

### Headless mode and CI

`claude -p "prompt"` runs once, prints the result and exits. It is how you script the agent, like a command-line tool.

Smallest example:

```bash
claude -p "Summarise what src/shopdesk/domain/refunds.py does"
```

It prints a short paragraph and returns to the shell. Now add limits:

```bash
claude -p "Fix the failing test in tests/test_refunds.py" \
  --output-format json \
  --max-turns 15 \
  --allowedTools "Bash(uv run pytest *)" "Read" "Edit"
```

Pipe input in:

```bash
git diff main | claude -p "Review this diff for bugs and security problems"
```

Flags confirmed in the CLI reference:

| Flag | Purpose |
|---|---|
| `--output-format` | `text`, `json` or `stream-json` |
| `--max-turns` | Cap on agent steps (print mode) |
| `--max-budget-usd` | Stop at this estimated spend (print mode) |
| `--allowedTools` / `--disallowedTools` | Pre-approve or deny tools |
| `--permission-mode` | Start in a mode |
| `--json-schema` | Get validated structured output |
| `-c` / `-r` | Continue the last session / resume by name |
| `--bare` | Skip hooks, skills, MCP and memory for fast scripted runs |

To call it from Python:

```python
import json
import subprocess


def run_claude(prompt: str, max_turns: int = 10, budget_usd: float = 2.0) -> dict:
    cmd = [
        "claude", "-p", prompt,
        "--output-format", "json",
        "--max-turns", str(max_turns),
        "--max-budget-usd", str(budget_usd),
        "--allowedTools", "Read", "Grep", "Bash(git diff *)",
    ]
    proc = subprocess.run(cmd, capture_output=True, text=True, timeout=900)
    if proc.returncode != 0:
        raise RuntimeError(f"claude failed: {proc.stderr[:500]}")
    return json.loads(proc.stdout)


print(run_claude("List TODO comments in src/, grouped by module.").get("result"))
```

For GitHub, Anthropic publishes `anthropics/claude-code-action`. Run `/install-github-app` for guided setup, or write the workflow yourself. With no `prompt` input it waits for `@claude` mentions. With a `prompt` it runs on any event.

```yaml
name: Claude Code
on:
  issue_comment:
    types: [created]
jobs:
  claude:
    if: contains(github.event.comment.body, '@claude')
    runs-on: ubuntu-latest
    timeout-minutes: 20
    permissions:
      contents: write
      pull-requests: write
      issues: write
      id-token: write
      actions: read
    steps:
      - uses: actions/checkout@v6
        with:
          fetch-depth: 1
      - uses: anthropics/claude-code-action@v1
        with:
          anthropic_api_key: ${{ secrets.ANTHROPIC_API_KEY }}
          claude_args: "--max-turns 15"
```

Keep the key in a repository secret. By default only users with write access can trigger it. One GitHub quirk: commits pushed with the default `GITHUB_TOKEN` do not start other workflows, so if CI does not run on the agent's commits, check the action's token docs.

### Worktrees and parallel sessions

Two agents in one checkout is like two cooks in one pan. A **git worktree** gives each cook their own pan: a separate folder and branch sharing one repository.

```bash
claude --worktree feature-refunds     # or -w; starts in .claude/worktrees/
git worktree add ../shopdesk-search -b agent/search   # manual version
```

Each agent works on its own branch, and you review each as a normal pull request. Two parallel agents is productive. Eight is a pile of unreviewed diffs, because review is the bottleneck.

In short: Claude Code gives you memory files, permissions, plan mode, skills, subagents, hooks, MCP, headless mode and worktrees. Use hooks for anything that must always happen.

## OpenAI Codex and the wider field

**Codex** has a CLI (`codex`, open source), an IDE extension and a cloud agent that works in a sandbox on your GitHub repos and returns pull requests. The ideas map closely to Claude Code:

| Idea | Claude Code | Codex CLI |
|---|---|---|
| Instructions | `CLAUDE.md` (imports `AGENTS.md`) | `AGENTS.md`; `/init` creates it |
| Config | `.claude/settings.json` | `~/.codex/config.toml`, project `.codex/config.toml` for trusted projects |
| Safety | Permission modes and rules | Sandbox mode plus approval policy |
| Scripting | `claude -p` | `codex exec` |
| MCP | `claude mcp add`, `.mcp.json` | `codex mcp`, `[mcp_servers.<id>]` in config |

I confirmed from the configuration reference that `sandbox_mode` takes `read-only`, `workspace-write` or `danger-full-access`. I also confirmed that `approval_policy` takes `on-request`, `never` or a `granular` table (`untrusted` is unsupported and `on-failure` is deprecated), and that an MCP entry uses `command`, `args` and `env` for a stdio server, or `url` for an HTTP one. A minimal sketch:

```toml
# ~/.codex/config.toml  (verify key names in the Configuration Reference)
sandbox_mode = "workspace-write"
approval_policy = "on-request"

[mcp_servers.shopdesk-orders]
command = "uv"
args = ["run", "mcp", "run", "src/shopdesk/mcp_server.py"]
```

One user-reported gotcha: MCP tool calls in non-interactive `codex exec` runs may need explicit approval settings. Test this before putting it in CI.

### Comparison

This table describes tendencies, not guaranteed features. Re-verify before choosing.

| Tool | Runs in | Strength | Check before adopting |
|---|---|---|---|
| Claude Code | Terminal, IDE, cloud, CI action | Skills, subagents, hooks, MCP, worktrees | Plan limits, current permission modes |
| Codex CLI and cloud | Terminal, IDE, cloud sandbox | Cloud tasks returning PRs, open-source CLI | Sandbox defaults, MCP in `exec` |
| Cursor | Its own VS Code-based IDE | Tight editor loop, inline edits | Which models and agent features your plan includes |
| Copilot agent mode | VS Code and other IDEs; GitHub coding agent | Native to GitHub issues, PRs and org policy | Usage limits, org controls |
| Gemini CLI | Terminal | Open-source CLI with Google models | Current free-tier terms, tool support |

How to choose: the harness and your repo's feedback loop matter more than the model name. Pick one primary tool, standardise on `AGENTS.md` so switching is cheap, and run a two-week trial on real tickets. Do not choose from a leaderboard.

In short: Codex uses the same ideas (AGENTS.md, sandbox plus approvals, exec, MCP). Pick one tool, share AGENTS.md, and verify features yourself.

## Writing specs and prompts agents can execute

An agent is a very literal new hire. It does what the words say and fills gaps with the most common choice, which is not always yours.

A good task prompt has five parts:

| Part | Question it answers |
|---|---|
| Goal and why | What do we want, and for whom? |
| Context | Which files and examples should it start from? |
| Constraints | What must not change? |
| Acceptance criteria | What exact behaviours prove it works? |
| Verification | Which commands prove it? |

Bad versus good:

```text
Bad:  Add refunds for damaged items.
```

```text
Good:
Goal: customers get a full refund for items reported damaged within 30 days of
delivery, even after the 14-day return window. This cuts support escalations.

Context: rules live in src/shopdesk/domain/refunds.py (check_refund). Match the
style of tests/test_refunds.py.

Constraints: pure function, Decimal money, no new dependencies, keep the existing
signature (add an optional damage_report parameter at the end).

Acceptance:
- damaged, day 20 -> eligible, full amount
- damaged, day 31 -> not eligible, reason "damage_window_expired"
- not damaged, day 20 -> not eligible (14-day rule applies)
- missing delivery date -> ValueError

Verify: uv run pytest -q, uv run ruff check ., uv run mypy src. Write the failing
tests first and show them failing.
```

Notice the acceptance criteria are already test cases. Writing them is the real work. It is where product decisions are made, so a human should do it.

### Spec-driven development

For bigger work, write a short specification first, review it, then let the agent implement against it. The spec is a blueprint you approve before the builders arrive. Keep it in the repo, in a `specs/` folder.

The steps:

1. **Requirements:** what and why, edge cases.
2. **Design:** components, data model, interfaces, files to touch.
3. **Tasks:** a short ordered checklist, each with its own check.
4. **Implement:** the agent ticks off tasks, running checks after each.

Example task list for a "refund notification" feature:

```markdown
- [ ] 1. Add `RefundDecision.notify` field (domain) and unit tests
- [ ] 2. Add `/refunds/{id}/notify` route; test with FastAPI TestClient
- [ ] 3. Wire email sender behind an interface; fake in tests
- [ ] 4. Update docs/runbook.md
```

GitHub's Spec Kit and AWS's Kiro package this idea (named from memory; check their docs). Plain Markdown works too. The benefit is review cost: a one-page spec takes five minutes to read, while a 2,000-line diff takes an hour. A one-line bug fix does not need a spec.

In short: a good prompt has a goal, context, constraints, acceptance criteria and verification commands. For big work, write a short spec first.

## Verification is the key to autonomy

The rule: **an agent can work as autonomously as its checks are trustworthy.** Build the referee first.

| Check | Catches | Speed | Note |
|---|---|---|---|
| Type checker (mypy, tsc) | Wrong signatures, invented attributes | Seconds | Best cheap check against made-up APIs |
| Linter, formatter | Style, unused code, common bugs | Seconds | Run in a hook |
| Unit tests | Logic regressions | Seconds | Keep them fast or they get skipped |
| Integration tests | Wiring, SQL, migrations | Minutes | Docker Compose for dependencies |
| Browser checks | UI behaviour | Minutes | Playwright, ask for a screenshot |
| Security scanners | Known bad patterns | Seconds | Semgrep, `pip-audit`, secret scan |
| Your evals | Prompt and RAG quality | Minutes | See [AI evaluation](/learn/ai/ai-evaluation) |

Practical rules, each with an example:

- **Tests first, and watch them fail.** A test that never failed proves nothing. Example: "Show `4 failed` before you implement."
- **One command for all checks.** Put it in `AGENTS.md`. If the agent must guess, it skips.
- **Fast feedback.** A 10-minute suite is run twice a day by an agent. Add a quick subset: `uv run pytest -q -m "not slow"`.
- **Read evidence, not claims.** "All tests pass" is a sentence. Pasted pytest output is evidence. The Stop hook above enforces it.
- **Protect the referee.** A rule plus a hook that blocks edits to `tests/**` in unattended runs stops the agent changing the scoreboard.

In short: the agent can work alone only as far as its tests, types and linters can be trusted.

## Context management for large repos

The **context window** is the agent's desk. A bigger pile means slower work, more cost and more things lost at the bottom.

| Technique | Example |
|---|---|
| Point, do not paste | "Read `domain/shipping.py`", not 300 pasted lines |
| Subagents for exploration | "Use a subagent to find every caller of `check_refund` and report file names" |
| Fresh sessions | `/clear` between unrelated tasks |
| Compact on purpose | `/compact keep the plan and the failing test list` |
| Persist state in files | Write `PLAN.md` so a restart can continue |
| Layered memory | Root `AGENTS.md`, nested ones per package, skills for procedures |
| Real search tools | `grep`, `git log`, `git blame` before dumping files |
| Small MCP tool sets | Ten servers means many tool descriptions in every request |

For a monorepo, start the agent inside one package and keep per-package commands in that package's memory file. Use `--add-dir` only for extra read access.

In short: point at files instead of pasting them, start fresh per task, and keep state in files.

## Reviewing agent output

Treat agent output as a pull request from a fast, tireless, overconfident junior who has never seen production. You are the senior. Review is now the bottleneck and your main job.

### Diff review checklist

- [ ] Does the diff do the task and nothing else? Compare the file count with what you expected.
- [ ] Were tests deleted, skipped, loosened or mocked to pass?
- [ ] Are all imports real and already dependencies? Any new dependency?
- [ ] Is every external API call real for the installed version?
- [ ] Are errors handled, not swallowed by a bare `except`?
- [ ] Are inputs validated, queries parameterised, authorization checked on each new route?
- [ ] Any secrets, tokens or personal data in code, tests or logs?
- [ ] Does it follow existing patterns, or invent a parallel one?
- [ ] Any unrequested abstraction, flag or base class?
- [ ] Did you run the new behaviour yourself?

### Common AI-code defects

| Defect | Looks like | How to catch it |
|---|---|---|
| Hallucinated API | `client.chat.create_streaming()` does not exist | Type check, run it, read docs |
| Outdated API | Deprecated pattern from old training data | Put versions in `AGENTS.md`, point at current docs |
| Over-engineering | A registry and strategy classes for 10 lines | Ask "simplest version?" |
| Silent test weakening | Real assertion replaced by `is not None` | Diff tests separately |
| Fixing the symptom | Special case for the failing input | Ask for the root cause first |
| Security hole | String-built SQL, missing ownership check | Scanners plus human review of auth |
| Duplicate code | Re-writes an existing helper | "Search for existing utilities first" |
| Wrong business logic | Float rounding, off-by-one day | Acceptance tests you wrote |

### A sample review finding

Here is the kind of defect you are hunting. The agent was asked to fix a failing test and produced this diff:

```diff
-    assert d.amount == Decimal("20.00")
+    assert d.amount is not None
```

A good review comment:

```text
tests/test_refunds.py:12  HIGH  The assertion on the refund amount was replaced with
"is not None". The test now passes even if the amount is wrong. Restore the exact check
and fix the code under test. Cause: float rounding in refunds.py:18 (Decimal(0.1 * 3)).
```

### Tell-tale signs

- A diff with more deleted test lines than added ones.
- A new `try/except Exception: pass`.
- A summary that says "all tests pass" with no command output.
- A new dependency nobody discussed.

Ask a fresh subagent to review too, but never replace your own read. Models share blind spots with the model that wrote the code.

In short: review agent diffs like a junior's pull request, and read the tests first.

## Autonomous development patterns

Each pattern below adds autonomy and risk.

| Pattern | What happens | Best for |
|---|---|---|
| Task queue | A script feeds scoped tasks to headless agents, one worktree each | Chores: dependency bumps, lint fixes, adding tests |
| Issue-to-PR | A labelled issue starts a CI job that opens a pull request | Well-specified tickets |
| Parallel agents | Several agents on independent tasks in worktrees | Independent features |
| Background agents | Long tasks run while you do something else | Slow migrations; result is still unreviewed |
| Writer and reviewer | A second agent reviews the first | Cheap extra check, not a human substitute |

Example of issue-to-PR with a good issue:

```text
Title: Reject refund requests for orders with no delivery date
Acceptance: check_refund raises ValueError; API returns 422 with a clear message.
Verify: uv run pytest -q
Label: agent-ok
```

Quality of output mirrors quality of the issue, so use templates with acceptance criteria.

```mermaid
flowchart LR
    I["Issue labelled<br/>agent-ok"] --> W["CI workflow<br/>starts agent"]
    W --> S["Sandbox<br/>no prod secrets<br/>turn and cost caps"]
    S --> A["Agent implements<br/>and runs checks"]
    A --> PR["Pull request<br/>branch only"]
    PR --> R["Automated review<br/>and CI"]
    R --> H["Human approves<br/>and merges"]
```

### Guardrails

| Guardrail | What to do | Example |
|---|---|---|
| Branch protection | Agents push branches, never `main`; required reviews and CI stay on | Makes most mistakes survivable |
| Least privilege | Token can write one repo's branches only | No production credentials, ever |
| Sandboxing | Run unattended agents in a container or VM with limited network | Skip prompts only inside one |
| Secrets | Deny `Read(./.env)`, do not mount secrets, scan in CI | Agents sometimes paste found keys into code |
| Prompt injection | Never give an agent that reads untrusted text both write access and secrets | See [AI security](/learn/ai/ai-security) |
| Cost control | `--max-turns`, `--max-budget-usd`, job timeouts, concurrency limits, daily spend alerts | Track cost per merged PR |
| Audit trail | Keep transcripts of unattended runs | You will want to know why something odd landed |

In short: autonomy needs branch-only access, sandboxes, small credentials and cost caps.

## Team practices

| Practice | What it looks like |
|---|---|
| One `AGENTS.md`, owned like code | Changes go through review. Same mistake twice means a new line in the file |
| Shared setup in the repo | Commit `.claude/skills`, `.claude/agents`, shared `settings.json` and `.mcp.json` |
| PR policy | Disclose agent use. The human author owns the code. Keep PRs small |
| Review rules | Reviewers use the checklist; tests, auth, migrations and dependencies get extra care |
| Training | A short workshop on explore-plan-implement-verify and skeptical diff reading |
| Honest measurement | Compare against a baseline from before adoption |

A pull request description that works:

```text
Adds damaged-item refunds (spec: specs/damaged-refunds.md).
Written with Claude Code. I reviewed the full diff, ran the new behaviour locally,
and confirmed no existing tests were changed. New tests: 4. No new dependencies.
```

Juniors need extra care: an agent can let someone ship code they cannot explain. Require that the author can explain every line.

Measuring impact honestly. Lines generated and suggestions accepted measure activity, not value. Better signals:

- Cycle time from ticket to merge.
- Review rounds per pull request.
- Change failure rate and incidents.
- Time spent on chores.
- Developer surveys.

Compare with a baseline, and watch whether quality drops while speed rises. Faster code generation often moves the bottleneck to review rather than removing it. Be wary of any large productivity claim with no described method.

In short: treat AGENTS.md like code, be accountable for agent output, and measure real outcomes.

## Anti-patterns

| Anti-pattern | Why it hurts | Instead |
|---|---|---|
| Vibe coding with no review | Fine for a throwaway prototype; in production it piles up unseen defects | Review every diff; vibe only in a sandbox you will delete |
| Huge unscoped tasks ("rebuild billing") | Context overflows and the diff is unreviewable | Spec, then small tasks ending in green builds |
| Letting the agent edit tests to pass | You now have green and wrong | Rule, hook on `tests/**`, test diff review |
| No verification command | The agent guesses it worked | One command, enforced by a Stop hook |
| Bloated `AGENTS.md` | Ignored and expensive | Short; procedures go in skills |
| `--dangerously-skip-permissions` on your laptop | One bad command touches everything | Allowlist, or sandbox first |
| Never starting fresh | Stale context | `/clear` per task |
| Too many parallel agents | Unreviewed backlog | Limit to what you can review |
| Trusting the summary | Summaries can overstate | Read the diff and the output |

In short: most anti-patterns come from skipping review or verification.

## Hands-on lab

**Goal:** set up a repo for agent work, then have an agent build a feature test-first, with a hook enforcing tests and an MCP tool supplying data. Time: 3 to 5 hours.

### Step 1: create the repo

```bash
mkdir shopdesk && cd shopdesk && git init
uv init --package --name shopdesk
uv add pytest ruff mypy "mcp[cli]"
mkdir -p src/shopdesk/domain tests .claude/hooks .claude/skills/add-refund-rule
```

The starting rule, `src/shopdesk/domain/refunds.py`:

```python
from dataclasses import dataclass
from datetime import date
from decimal import Decimal


@dataclass(frozen=True)
class RefundDecision:
    eligible: bool
    amount: Decimal
    reason: str


def check_refund(delivered_on: date, today: date, amount: Decimal) -> RefundDecision:
    """Standard rule: full refund within 14 days of delivery."""
    days = (today - delivered_on).days
    if days < 0:
        raise ValueError("delivery date is in the future")
    if days <= 14:
        return RefundDecision(True, amount, "within_return_window")
    return RefundDecision(False, Decimal("0"), "return_window_expired")
```

A first test, `tests/test_refunds.py`:

```python
from datetime import date
from decimal import Decimal

from shopdesk.domain.refunds import check_refund


def test_refund_within_window():
    d = check_refund(date(2026, 1, 1), date(2026, 1, 10), Decimal("20.00"))
    assert d.eligible and d.amount == Decimal("20.00")


def test_refund_after_window():
    d = check_refund(date(2026, 1, 1), date(2026, 1, 20), Decimal("20.00"))
    assert not d.eligible and d.reason == "return_window_expired"
```

Run `uv run pytest -q`. Expected: `2 passed`. Commit.

### Step 2: memory files

Write the good `AGENTS.md` from earlier. Create `CLAUDE.md` containing one line: `@AGENTS.md`. Start `claude` and ask "what are the test and lint commands?" It should answer without being told.

### Step 3: skill, hooks, settings

Add the `add-refund-rule` skill, both hook scripts (`chmod +x`), and `.claude/settings.json` with the allowlist and hooks shown earlier. Test them on purpose:

- Ask the agent to edit `.env`. Expect "Blocked: ... is protected".
- Break a test by hand, ask for something trivial, and confirm the agent cannot finish until tests pass.

### Step 4: an MCP server

The official Python SDK documents a quickstart using `MCPServer` (version 2.x at the time of writing; earlier 1.x releases used `FastMCP` from `mcp.server.fastmcp`). Check the SDK README for your installed version. `src/shopdesk/mcp_server.py`:

```python
from mcp.server import MCPServer

mcp = MCPServer("shopdesk-orders")

# Stand-in data; in real life, query your database.
ORDERS = {
    "A-1001": {"delivered_on": "2026-01-05", "total": "49.90", "damaged": False},
    "A-1002": {"delivered_on": "2026-01-02", "total": "120.00", "damaged": True},
}


@mcp.tool()
def get_order(order_id: str) -> dict:
    """Look up an order by id: delivery date, total and damage flag."""
    order = ORDERS.get(order_id)
    if order is None:
        return {"error": f"order {order_id} not found"}
    return {"order_id": order_id, **order}
```

Test it in the inspector first with `uv run mcp dev src/shopdesk/mcp_server.py`. Calling `get_order` with `A-1002` should return the damaged order. Then register it:

```bash
claude mcp add --transport stdio --scope project shopdesk-orders -- uv run mcp run src/shopdesk/mcp_server.py
```

In a session, `/mcp` should list it as connected. For Codex, add the `[mcp_servers.shopdesk-orders]` table shown earlier.

### Step 5: build a feature test-first

Send the "good" damaged-refund prompt from earlier, prefixed with: "Use plan mode first. Call get_order for A-1002 to see the data shape, then propose a plan."

### A worked transcript

Abridged; your output will differ.

```text
you> [plan mode] Add damaged-item refunds per the spec. Call get_order for A-1002 first.

claude> Read src/shopdesk/domain/refunds.py
  Read tests/test_refunds.py
  shopdesk-orders:get_order {"order_id": "A-1002"}
    -> {"delivered_on": "2026-01-02", "total": "120.00", "damaged": true}
  Plan:
  1. Add `damage_report: bool = False` as the LAST parameter of check_refund.
  2. Tests first: 4 acceptance cases plus the missing-date error.
  3. If damaged and days <= 30 -> eligible, reason "damage_report_accepted".
  4. Run pytest, ruff, mypy.
  Risk: existing callers use positional args, so the new parameter goes last.

you> Approved. Show the new tests failing first.

claude> Edit tests/test_refunds.py (+28 lines)
  Bash uv run pytest tests/test_refunds.py -q
    4 failed, 2 passed  (TypeError: unexpected keyword 'damage_report')
  Failing for the expected reason. Implementing.
  Edit src/shopdesk/domain/refunds.py (+9 -2)
  Bash uv run pytest -q          -> 6 passed in 0.04s
  Bash uv run ruff check . && uv run mypy src   -> all checks passed
  [Stop hook runs the suite: passes]
  Done. 2 files changed, no existing tests modified, no new dependencies.

you> Use the diff-reviewer agent on the uncommitted changes.

diff-reviewer> Boundary day 30 is included, matching the spec. Decimal preserved. No
  tests removed. Low: reason strings are free text; consider constants. No blockers.

you> Leave it. Commit as "Add damaged-item refund window".
```

What to notice: the plan came first, tests failed first, checks showed real output, the reviewer had a separate context, and the human decided.

### Acceptance criteria

- The agent reports your commands from `AGENTS.md` without being told.
- The skill triggers when you ask to change a refund rule (or run `/add-refund-rule`).
- The Stop hook blocks completion on a failing test, and the protect hook blocks an `.env` edit.
- The MCP tool is called during the session and shapes the plan.
- The feature lands with tests that failed first, all checks green, and a diff you reviewed.

### Stretch goals

- Add the `@claude` GitHub workflow and do one issue-to-PR round trip on a throwaway repo.
- Run the same task with Codex CLI using the same `AGENTS.md`, and compare diffs and cost.
- Write a `PreToolUse` hook that blocks edits to `tests/**` unless an environment variable allows it.
- Run two worktree sessions in parallel and merge both.

## Common mistakes

| Mistake | Fix |
|---|---|
| Starting with "implement X" and no exploration | Explore and plan in plan mode, then read the plan |
| Putting everything in `AGENTS.md` | Keep commands, layout and hard rules; move procedures to skills |
| Vague skill descriptions | Say what it does and when, in the user's words |
| Using prose rules for must-happen behaviour | Use hooks |
| Broad auto-approval on your laptop | Narrow allowlist plus deny rules; sandbox before skipping prompts |
| No fast verification command | One-line check, quick subset, Stop hook |
| Accepting the summary | Require pasted output and read the diff |
| Letting the agent edit tests unchecked | Rule, hook, separate review of test diffs |
| One long session across unrelated tasks | `/clear` per task; persist plans in files |
| Measuring lines generated | Measure cycle time, review load and defects against a baseline |

## Interview and design questions

- **Q: How is a coding agent different from autocomplete or chat?**
  A: An agent has tools and a goal and runs its own loop of reading, editing, running and checking. Autocomplete predicts text, and chat leaves you as the tool layer. The feedback loop is where its strength comes from.
- **Q: What makes an agent safe to run unattended?**
  A: Trustworthy verification and a small blast radius. That means fast checks it must pass, a sandbox with minimal credentials, branch-only access with required human review, turn and cost caps, and logs.
- **Q: When use a hook instead of an AGENTS.md instruction?**
  A: When the behaviour must happen every time, such as running tests before stopping or blocking edits to protected files. Instructions are advisory, hooks are enforced by the harness.
- **Q: What is a skill and why not put it in AGENTS.md?**
  A: A skill is an on-demand instruction bundle whose short description is always visible and whose body loads only when relevant. It keeps always-on memory small.
- **Q: How do you stop an agent "fixing" a test by changing it?**
  A: State the rule, enforce it with a hook that blocks or flags edits to test files in unattended runs, review test diffs separately, and write acceptance tests yourself.
- **Q: What defects do you look for in AI code?**
  A: Hallucinated or outdated APIs, over-engineering, weakened tests, symptom fixes, missing authorization or validation, duplicated helpers, unrequested dependencies and scope creep.
- **Q: How would you design a safe issue-to-PR pipeline?**
  A: Labelled issues with acceptance criteria start a CI job running the agent in a sandbox with least-privilege credentials and caps. It pushes a branch and opens a PR. CI and a human gate the merge, and transcripts are kept.
- **Q: How do you manage context in a monorepo?**
  A: Scope the session to a package, use nested memory files, point instead of paste, delegate exploration to subagents, compact or restart often, keep plans in files, and keep MCP sets small.
- **Q: How do you measure whether agents help?**
  A: Compare cycle time, review rounds, change failure rate and chore time against a pre-adoption baseline, plus developer feedback. Avoid lines-generated metrics.

## Checklist

- [ ] I can describe the agent loop and why verification bounds autonomy.
- [ ] My repo has `AGENTS.md` (and `CLAUDE.md` importing it) with commands, layout and rules.
- [ ] I use an allowlist and deny list, not blanket bypass.
- [ ] I wrote one skill, one subagent and one hook and saw each work.
- [ ] I connected an MCP server and can explain its context cost.
- [ ] I ran an agent headless with turn and budget caps.
- [ ] I can write a prompt with goal, context, constraints, acceptance criteria and verification.
- [ ] I review diffs with the checklist, especially tests and new dependencies.
- [ ] Unattended agents are sandboxed, branch-only and cost-capped.
- [ ] I re-verified current tool features instead of trusting this lesson or a blog.

## Next step

You now have the whole toolkit: models, RAG, agents, MCP, evaluation, security, operations and AI-assisted engineering. The last lesson ties it into a capstone project and a career plan: [Capstone and AI architect career](/learn/ai/capstone-and-ai-architect-career).
