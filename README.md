<div align="center">

# 🏃‍♂️🪄 baton

**Pass the baton between coding agents.**

One portable context for Claude Code, Codex, Cursor, Gemini CLI, Copilot, Windsurf & Cline —
plus **session handoffs**, so when you switch tools mid-task, the next agent picks up exactly where the last one stopped.

[![CI](https://github.com/furkanyesildag/baton/actions/workflows/ci.yml/badge.svg)](https://github.com/furkanyesildag/baton/actions/workflows/ci.yml)
![zero dependencies](https://img.shields.io/badge/dependencies-0-brightgreen)
![node](https://img.shields.io/badge/node-%3E%3D18-blue)
![license](https://img.shields.io/badge/license-MIT-black)

</div>

```console
$ baton switch codex
✓ Claude Code → codex  (handoff saved to .baton/handoffs/2026-12-09T14-02-11Z-claude-add-jwt-auth.md)
# …Codex starts, with this as its first prompt:

You are continuing a coding task that another AI coding agent started in this repository.
<handoff>
# Handoff: Add JWT auth
## Goal
> Add JWT auth to the API. Use the existing user model.
## Progress
- [x] Add auth middleware
- [ ] **(in progress)** Add refresh tokens
- [ ] Write tests
## Files touched
| `src/auth.ts` | 2 | yes |   | `src/server.ts` | 1 | yes |
## Recent commands
- `npm test` — **failed**
## Where it left off
> Middleware is done; refresh tokens are half-way. Tests in auth.test.ts still fail on expiry.
</handoff>
```

Hit your Claude rate limit at 80% done? Codex budget gone? Want a second opinion from Gemini?
**One command** moves the task — goal, plan, files touched, failing commands, the agent's last words, and your working tree — to another agent. No copy-pasting, no "let me re-explain everything."

---

## Why

Every agent invented its own file and its own memory:

| Agent | Reads |
|---|---|
| Claude Code | `CLAUDE.md` |
| Codex, Amp, Jules, OpenCode, Zed… | `AGENTS.md` |
| Gemini CLI | `GEMINI.md` |
| Cursor | `.cursor/rules/*.mdc` |
| GitHub Copilot | `.github/copilot-instructions.md`, `.github/instructions/*.instructions.md` |
| Windsurf | `.windsurf/rules/*.md` |
| Cline | `.clinerules/` |

So teams copy-paste the same rules into five files that slowly drift apart — and **the actual work in progress lives in a transcript only one tool can read.** OpenAI, Microsoft, Nvidia and Notion have pledged to make context interoperable across agents, but there's no spec yet. `baton` is a small, boring, working answer you can use today.

## What it does

- **🗂 One source of truth** — `.baton/` holds your context, scoped rules and shared memory. `baton sync` renders each agent's *native* format (Cursor gets real `globs:` rules, Copilot gets real `applyTo:` instructions — not one blob copied everywhere).
- **🔁 Session handoff** — reads Claude Code and Codex transcripts straight from disk and writes a compact, agent-neutral handoff: goal, follow-ups, final todo list, files touched (and whether they're still uncommitted), recent commands with failures flagged, `git status`, and where the agent left off.
- **🚀 `baton switch <agent>`** — handoff + launch the next agent with it, in one go.
- **🔌 MCP server** — agents read context, write their own handoffs and save memories *live*: "Codex, continue what Claude was doing" just works.
- **🧠 Shared memory** — `baton remember "staging DB is read-only on Fridays"` and every agent knows it after the next sync.
- **🛡 Safe by default** — never overwrites a file you wrote or hand-edited (it tells you, and `baton import` pulls your edits back); originals are backed up; secrets (API keys, tokens, DB passwords, JWTs, private keys) are redacted from handoffs; handoffs are git-ignored unless you opt in.
- **🪶 Zero dependencies** — plain Node ≥ 18. Read the whole thing in one sitting.

## Install

```bash
npm install -g github:furkanyesildag/baton
# or run without installing
npx -y github:furkanyesildag/baton --help
```

## 60-second tour

```bash
cd your-repo

baton init          # finds CLAUDE.md, AGENTS.md, .cursorrules, .cursor/rules, copilot files…
                    # merges + de-duplicates them into .baton/, then regenerates every agent file

$EDITOR .baton/context.md
baton sync          # CLAUDE.md, AGENTS.md, GEMINI.md, Cursor/Copilot/Windsurf rules — all updated

baton remember "Use pnpm, never npm"

# …work with Claude Code until it runs out of budget…
baton switch codex  # or: gemini · cursor · opencode · claude
```

Prefer to paste it yourself?

```bash
baton handoff                 # summarize the latest session → .baton/handoffs/
codex "$(baton resume)"       # any agent that takes a prompt
baton resume | pbcopy         # or paste it anywhere (Cursor chat, ChatGPT, …)
```

## The `.baton/` bundle

```
.baton/
├── baton.json        # { "version": "0.1", "targets": ["claude", "agents", "cursor", "gemini", "copilot"] }
├── context.md        # instructions every agent gets
├── rules/
│   └── migrations.md # ---\n globs: [db/**/*.sql]\n ---\n Never edit an applied migration…
├── memory.md         # - (2026-12-09, claude) Staging DB is read-only on Fridays
└── handoffs/         # git-ignored by default
```

It's plain markdown + frontmatter. The full format is in [`spec/BATON-SPEC.md`](spec/BATON-SPEC.md) — a deliberately small, vendor-neutral proposal for interoperable agent context. Feedback very welcome.

### How each target is rendered

| Target | Always-on context | Scoped rules (`globs`) |
|---|---|---|
| `claude` · `agents` · `gemini` · `cline` | one file | inlined, labelled *"Applies to: …"* |
| `cursor` | `.cursor/rules/baton.mdc` (`alwaysApply: true`) | one `.mdc` per rule with `globs:` |
| `copilot` | `.github/copilot-instructions.md` | `.github/instructions/<rule>.instructions.md` with `applyTo:` |
| `windsurf` | `.windsurf/rules/baton.md` (`trigger: always_on`) | `trigger: glob` rule files |

Every generated file carries a `baton:generated` marker with a content hash, which is how baton knows whether it's safe to rewrite.

## MCP server

```bash
baton mcp --setup    # prints copy-paste config for each agent
```

```bash
claude mcp add baton -- npx -y github:furkanyesildag/baton mcp
```

```toml
# ~/.codex/config.toml
[mcp_servers.baton]
command = "npx"
args = ["-y", "github:furkanyesildag/baton", "mcp"]
```

| Tool | What it's for |
|---|---|
| `baton_latest_handoff` | Start of session: "what was I/the other agent doing?" |
| `baton_read_session` | Summarize *another* agent's latest session from its transcript |
| `baton_write_handoff` | Before stopping: the agent writes its own, high-quality handoff |
| `baton_get_context` | Shared instructions (optionally only rules matching a file path) |
| `baton_remember` | Persist a learned fact to shared memory |
| `baton_list_handoffs` | Browse previous handoffs |

Also exposed as resources: `baton://context`, `baton://handoff/latest`.

## Automatic handoffs (Claude Code hooks)

Never lose a session to a rate limit or a context compaction again — add to `.claude/settings.json`:

```json
{
  "hooks": {
    "PreCompact": [{ "hooks": [{ "type": "command", "command": "baton handoff --from claude --short" }] }],
    "SessionEnd": [{ "hooks": [{ "type": "command", "command": "baton handoff --from claude" }] }]
  }
}
```

## Keep agent files honest in CI

```yaml
- run: npx -y github:furkanyesildag/baton check   # exits 1 if any agent file drifted from .baton/
```

## Commands

```
baton init                 Import existing agent files into .baton/ and generate the rest
baton sync                 Regenerate all agent files            [--force] [--dry-run]
baton check                Exit 1 on drift (CI / pre-commit)
baton import <file…>       Pull hand edits back into .baton/
baton remember "<fact>"    Append to shared memory
baton context [--path f]   Print merged context (only rules matching f)
baton targets              List supported agents

baton switch <agent>       Handoff + launch claude | codex | gemini | cursor | opencode
baton handoff              Summarize latest session  [--from claude|codex] [--session id|path] [--note ".."] [--short] [--stdout]
baton resume [ref]         Print a ready-to-paste continuation prompt
baton sessions [--all]     List Claude Code / Codex sessions for this directory
baton handoffs             List saved handoffs

baton mcp [--setup]        Run (or show how to install) the MCP server
```

## FAQ

**How is this different from symlinking `AGENTS.md` everywhere?**
Symlinks give every tool the same blob. baton renders native formats (scoped Cursor/Copilot/Windsurf rules), de-duplicates what you already have, guards hand edits — and the context sync is only half of it: the handoff + MCP side is about moving *work in progress*, not just static rules.

**Does it send my code or transcripts anywhere?**
No. baton is fully local, makes no network calls, and uses no LLM. Handoffs are built deterministically from your transcripts and `git`. (Want a smarter summary? Have the agent call `baton_write_handoff` itself.)

**Which transcripts can it read?**
Claude Code (`~/.claude/projects/…`) and Codex CLI (`~/.codex/sessions/…`), honouring `CLAUDE_CONFIG_DIR` / `CODEX_HOME`. These formats are undocumented and change — parsers are tolerant, and if one breaks for you please open an issue with a (redacted) snippet. Gemini CLI, Cursor and OpenCode readers are on the roadmap; until then any of them can still *receive* handoffs and use the MCP server.

## Roadmap

- [ ] Session readers for Gemini CLI, OpenCode, Cursor
- [ ] `baton watch` — continuous handoff snapshots
- [ ] Optional LLM-polished handoffs (bring your own model, off by default)
- [ ] Skills / slash-command sync across agents
- [ ] Align `spec/` with whatever interoperable-context standard emerges

## Contributing

Issues and PRs welcome — especially new targets and transcript readers. `npm test` runs the full suite (no install step: there are no dependencies). See [CONTRIBUTING.md](CONTRIBUTING.md).

## License

MIT
