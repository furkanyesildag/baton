<div align="center">

# 🏃 baton

### The team layer for AI coding agents.

**Make Claude Code, Codex, Antigravity and Gemini CLI work as one team** —
they share one context, message each other, split work on a shared task board, delegate to each other headlessly, review each other's code, and hand off unfinished sessions.
Local-first. Zero dependencies. One `npx` away.

[![CI](https://github.com/furkanyesildag/baton/actions/workflows/ci.yml/badge.svg)](https://github.com/furkanyesildag/baton/actions/workflows/ci.yml)
![dependencies: 0](https://img.shields.io/badge/dependencies-0-brightgreen)
![node ≥ 18](https://img.shields.io/badge/node-%E2%89%A518-blue)
![MCP server](https://img.shields.io/badge/MCP-server-8A2BE2)
![license: MIT](https://img.shields.io/badge/license-MIT-black)

[Quick start](#-quick-start) · [Orchestration](#-orchestration-agents-working-together) · [Agent bus](#-the-agent-bus) · [Handoffs](#-handoffs) · [Shared context](#-one-context-every-agent) · [MCP](#-mcp-server) · [Safety](#-safety-model) · [Spec](spec/BATON-SPEC.md)

</div>

```console
$ baton relay "Add rate limiting to the API"
Relay · claude:plan → codex:implement → antigravity:review  (⟲ up to 1 fix round)

▶  1. claude:plan (read)
✓  1. claude:plan 41s
▶  2. codex:implement (write)
✓  2. codex:implement 3m12s
▶  3. antigravity:review (read)
✓  3. antigravity:review 58s  CHANGES
     1. Limiter keys on IP only — authenticated users behind a NAT share a bucket.
▶  4. codex:fix (write)
✓  4. codex:fix 1m05s
▶  5. antigravity:review (read)
✓  5. antigravity:review 37s  APPROVE

Result: approved  · full log: .baton/runs/2026-12-09T14-02-11Z-relay-add-rate-limiting-to-the-api.md
```
<sub>Example run. Each step is a real, headless run of that vendor's own CLI in your repo — no API keys of ours, no proxy, no cloud.</sub>

---

## Why baton?

You already pay for more than one coding agent. Each is better at something — and each lives on its own island:

- 🏝 **Separate context.** `CLAUDE.md`, `AGENTS.md`, `GEMINI.md`, `.cursor/rules`, `.agents/rules`, Copilot instructions… the same rules copy-pasted into files that slowly drift apart.
- 🧱 **No way to talk.** Claude can't ask Codex to implement something. Antigravity can't review Claude's diff. Nobody knows who's editing `auth.ts`.
- 🕳 **Work dies with the session.** Rate limit at 80%? Context compacted? The plan, the half-done todo list and the failing test live in a transcript only one tool can read.

Vendors have promised interoperable agent context, but there's no spec yet. **baton is the small, boring, working layer you can use today** — and its format is an [open draft spec](spec/BATON-SPEC.md).

## What you get

| | | |
|---|---|---|
| 🎼 **Orchestrate** | `relay` · `delegate` · `fanout` · `work` | Plan with one agent, build with another, review with a third. Fan a question out to all of them. Turn any CLI into a worker. |
| 📨 **Talk** | the agent bus | Agents message each other and share a task board with assignments and dependencies — over MCP, from inside their normal sessions. |
| 🔁 **Hand off** | `switch` · `handoff` · `resume` | Move an unfinished session to another agent with goal, plan, files, failing commands and git state. |
| 🗂 **Share context** | `init` · `sync` · `remember` | One `.baton/` folder → every agent's *native* rule format, with shared memory. |

## ⚡ Quick start

```bash
npm install -g github:furkanyesildag/baton      # or: npx -y github:furkanyesildag/baton <command>

cd your-repo
baton init                       # import CLAUDE.md, AGENTS.md, Cursor/Copilot/Windsurf/Antigravity rules → .baton/
baton agents                     # which agent CLIs can baton drive on this machine?

baton relay "Add a /health endpoint with tests"          # plan → implement → cross-review
baton fanout "Is there a race in src/queue.ts?" --to claude,codex,antigravity
baton switch codex               # hit your Claude limit? continue in Codex, with full context
```

Then give every agent the bus (one line each, see [MCP setup](#-mcp-server)) and they can coordinate on their own.

## Supported agents

| Agent | Context file baton writes | Scoped rules | Handoff *from* (reads its sessions) | Headless runner (relay/delegate/work) | MCP bus |
|---|---|---|---|---|---|
| **Claude Code** | `CLAUDE.md` | inlined | ✅ transcripts | ✅ `claude -p` | ✅ |
| **Codex CLI** | `AGENTS.md` | inlined | ✅ rollouts | ✅ `codex exec` | ✅ |
| **Google Antigravity** (IDE + `agy`) | `AGENTS.md` / `GEMINI.md` + `.agents/rules/` | ✅ `trigger: glob / model_decision` | ✅ brain artifacts (`task.md`, plan, walkthrough) | ✅ `agy -p` | ✅ |
| **Gemini CLI** | `GEMINI.md` | inlined | — | ✅ `gemini -p` | ✅ |
| **Cursor** | `.cursor/rules/*.mdc` | ✅ `globs` | — | via [custom runner](#custom-runners) | ✅ |
| **GitHub Copilot** | `.github/copilot-instructions.md` | ✅ `applyTo` | — | — | ✅ (VS Code) |
| **Windsurf** | `.windsurf/rules/*.md` | ✅ `trigger` | — | — | ✅ |
| **Cline**, Amp, Jules, OpenCode, Zed… | `.clinerules/`, `AGENTS.md` | inlined | — | via [custom runner](#custom-runners) | ✅ |

## 🎼 Orchestration: agents working together

### `baton relay` — a pipeline across vendors

```bash
baton relay "Migrate the date utils to Temporal" \
  --chain claude:plan,codex:implement,codex:test,antigravity:review --rounds 2
```

Roles: `plan` (read-only), `implement`, `test`, `fix`, `docs` (write), `review` (read-only, must answer `VERDICT: APPROVE | CHANGES`). Every step sees the full relay log so far. If the last reviewer requests changes, the last implementer fixes and the reviewer re-reviews, up to `--rounds` times. Without `--chain`, baton builds one from what's installed and **always tries to have a different vendor review than the one that wrote the code**.

### `baton delegate` — one agent, one task, one answer

```bash
baton delegate codex "Implement pagination for GET /orders per docs/api.md" --mode write
baton delegate antigravity "Review the uncommitted diff for security issues"
```

### `baton fanout` — second opinions in parallel

```bash
baton fanout "Propose a caching strategy for the product catalog" --to claude,codex,antigravity,gemini
```

### Agents orchestrating agents (MCP)

The same powers are MCP tools, so an agent can run the team itself. Ask Claude Code:

> *"Split the checkout feature into tasks. Have Codex build the API, Antigravity build the UI, then ask both for a review of each other's part."*

```mermaid
sequenceDiagram
    participant U as You
    participant C as Claude Code (lead)
    participant B as baton bus (.baton/bus)
    participant X as Codex (worker)
    participant A as Antigravity
    U->>C: Build checkout, split the work
    C->>B: baton_task_create "API" → codex
    C->>B: baton_task_create "UI" → antigravity (after T1)
    X->>B: baton_task_claim → T1
    X-->>B: baton_task_complete T1 (+ result)
    B-->>C: inbox: "T1 done by codex"
    A->>B: baton_task_claim → T2 (sees T1's result)
    C->>A: baton_delegate antigravity "review codex's API diff"
    A-->>C: VERDICT: APPROVE
```

### `baton work` — turn any CLI into a teammate

```bash
baton work --as codex --loop          # executes every task assigned to codex, forever
baton work --as antigravity --loop    # in another terminal
baton task add "Write e2e tests for checkout" --to antigravity --after T2
baton tasks
```

## 📨 The agent bus

A tiny file-based message board and task board in `.baton/bus/` (git-ignored). No daemon, no port, no account — every agent's MCP server and the CLI read and write the same files with a cross-process lock.

```bash
baton send codex "I'm refactoring src/auth — don't touch it for 20 min"
baton inbox --as codex
baton log -f                       # watch the team talk, live
```

Each agent appears on the bus under its own name automatically (detected from its MCP client; override with `BATON_AGENT=name`). Agents can long-poll (`baton_inbox` with `wait_seconds`) to wait for each other's replies.

## 🔁 Handoffs

```bash
baton switch codex          # summarize your latest session (any agent) and launch Codex with it
baton handoff               # just write .baton/handoffs/<time>-<agent>-<title>.md
codex "$(baton resume)"     # paste-able continuation prompt for any tool
```

A handoff contains the **goal**, follow-up requests, the agent's **final todo list**, **files touched** (and whether they're still uncommitted), **recent commands with failures flagged**, `git status`, and the agent's last words. Sources:

- **Claude Code** — `~/.claude/projects/**.jsonl` (respects `CLAUDE_CONFIG_DIR`)
- **Codex** — `~/.codex/sessions/**/rollout-*.jsonl` (respects `CODEX_HOME`)
- **Antigravity** — `~/.gemini/antigravity{,-cli}/brain/<id>/{task.md,implementation_plan.md,walkthrough.md}`, matched to your repo via the `file://` links in those artifacts

Never lose a session to a limit or compaction — Claude Code hook (`.claude/settings.json`):

```json
{ "hooks": {
    "PreCompact": [{ "hooks": [{ "type": "command", "command": "baton handoff --from claude --short" }] }],
    "SessionEnd": [{ "hooks": [{ "type": "command", "command": "baton handoff --from claude" }] }] } }
```

## 🗂 One context, every agent

```
.baton/
├── baton.json      # spec version, targets, optional custom runners
├── context.md      # instructions every agent gets
├── rules/*.md      # scoped rules: globs / always / "apply when relevant"
├── memory.md       # shared facts — `baton remember "…"` or the baton_remember tool
├── handoffs/       # ┐
├── bus/            # ├ runtime state, git-ignored
└── runs/           # ┘ relay reports
```

`baton sync` renders native formats — Cursor gets real `globs`, Copilot real `applyTo`, Antigravity and Windsurf real `trigger:` rules — and **never overwrites a file you wrote or hand-edited** (it tells you; `baton import` pulls your edits back; originals go to `.baton/backup/`). Antigravity already reads `AGENTS.md`, so baton doesn't duplicate your context into `.agents/rules/`. Put `baton check` in CI to fail on drift.

## 🔌 MCP server

```bash
baton mcp --setup     # prints all of these
```

<details open><summary><b>Claude Code</b></summary>

```bash
claude mcp add baton -- npx -y github:furkanyesildag/baton mcp
```
</details>
<details><summary><b>Codex</b> — <code>~/.codex/config.toml</code></summary>

```toml
[mcp_servers.baton]
command = "npx"
args = ["-y", "github:furkanyesildag/baton", "mcp"]
tool_timeout_sec = 1800   # delegation can take minutes
```
</details>
<details><summary><b>Antigravity</b> — <code>~/.gemini/config/mcp_config.json</code> or <code>.agents/mcp_config.json</code></summary>

```json
{ "mcpServers": { "baton": { "command": "npx", "args": ["-y", "github:furkanyesildag/baton", "mcp"] } } }
```
</details>
<details><summary><b>Gemini CLI</b> — <code>~/.gemini/settings.json</code> · <b>Cursor</b> — <code>.cursor/mcp.json</code></summary>

```json
{ "mcpServers": { "baton": { "command": "npx", "args": ["-y", "github:furkanyesildag/baton", "mcp"] } } }
```
</details>

| Tool | Use it to |
|---|---|
| `baton_delegate` | run another agent headlessly on a subtask and get its answer |
| `baton_fanout` | ask several agents the same thing in parallel |
| `baton_task_create` · `_list` · `_claim` · `_complete` | split work on the shared board, with assignees and dependencies |
| `baton_send` · `baton_inbox` | message teammates; long-poll for replies |
| `baton_agents` | see who's online and which CLIs can be delegated to |
| `baton_latest_handoff` · `baton_read_session` · `baton_write_handoff` | pick up / leave unfinished work |
| `baton_get_context` · `baton_remember` | shared instructions and memory |

Resources: `baton://context`, `baton://handoff/latest`, `baton://tasks`.

## 🛡 Safety model

| Mode | Meaning | Claude Code | Codex | Antigravity | Gemini CLI |
|---|---|---|---|---|---|
| `read` *(default)* | inspect & answer only | `--permission-mode plan` | `--sandbox read-only` | `--mode plan` | `--approval-mode default` |
| `write` | edit files in the workspace | `acceptEdits` | `--sandbox workspace-write` | `--mode accept-edits` | `auto_edit` |
| `yolo` | anything, no approvals | `bypassPermissions` | `--dangerously-bypass-approvals-and-sandbox` | `--mode auto` | `yolo` |

- `yolo` **cannot be requested by an agent over MCP** unless you start the server with `BATON_ALLOW_YOLO=1`.
- **No infinite agent loops:** delegation depth is tracked across processes (`BATON_DEPTH`, max 2 by default, `BATON_MAX_DEPTH` to change).
- Timeouts on every run (`--timeout`, default 15 min); runs are logged on the bus and in `.baton/runs/`.
- Handoffs redact API keys, tokens, DB passwords, JWTs and private keys, and stay git-ignored.
- 100 % local: baton makes **no network calls** and uses **no LLM** of its own. Agents run with your own logins.

### Custom runners

CLI flags drift. Override or add any agent in `.baton/baton.json` — this is also how you plug in Cursor's CLI, OpenCode, Aider, or an internal tool:

```json
{
  "agents": {
    "cursor": { "command": ["cursor-agent", "-p", "{prompt}", "--output-format", "json"], "output": "json:result" },
    "aider":  { "command": ["aider", "--yes", "--message", "{prompt}"], "output": "text" }
  }
}
```

## How is this different from…

| | baton | Symlinking `AGENTS.md` | Rules-sync tools | One vendor's sub-agents |
|---|:-:|:-:|:-:|:-:|
| Native formats per agent (globs/applyTo/trigger) | ✅ | ❌ | ✅ | — |
| Hand-edit protection + import back | ✅ | — | varies | — |
| Cross-vendor handoff of a live session | ✅ | ❌ | ❌ | ❌ |
| Agents message each other / shared task board | ✅ | ❌ | ❌ | same vendor only |
| Cross-vendor delegation, review loops | ✅ | ❌ | ❌ | ❌ |
| Dependencies | 0 | 0 | varies | — |

## FAQ

**Does baton need API keys?** No. It drives the CLIs you already have, with your existing logins and subscriptions.

**Will two agents edit the same files at once?** Only if you ask them to. `relay` runs steps sequentially; `fanout` defaults to read-only; for parallel writes use the task board with separate areas, or separate git worktrees.

**How stable are the transcript formats and CLI flags?** Claude Code and Codex flags follow their official headless docs; Antigravity CLI details come from its CLI reference and community guides and are newer. The formats are undocumented and change — parsers are tolerant, runners are overridable, and a broken format is a one-fixture PR. Please open an issue.

**Windows?** Supported by design (no shell, no POSIX-only calls); the CI matrix covers Linux, macOS and Windows on Node 18/20/22.

## Roadmap

- [ ] Session readers for Gemini CLI, Cursor, OpenCode
- [ ] Git-worktree isolation for parallel `write` workers
- [ ] `baton watch` — continuous handoff snapshots
- [ ] Web dashboard for the bus
- [ ] Align `spec/` with the interoperable-context standard once it exists

## Contributing

PRs welcome — new targets, transcript readers and runners especially. `npm test` (no install step; there are no dependencies). See [CONTRIBUTING.md](CONTRIBUTING.md). The repo dogfoods itself: its own `CLAUDE.md`, `AGENTS.md` and `GEMINI.md` are generated from `.baton/`.

If baton saved you a re-explaining session, a ⭐ helps others find it.

## License

[MIT](LICENSE)
