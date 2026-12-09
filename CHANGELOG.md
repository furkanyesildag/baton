# Changelog

All notable changes to this project are documented here. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and the project uses [Semantic Versioning](https://semver.org/).

## [0.3.0] - 2026-12-09

### Added
- `baton setup`: connects the baton MCP server to every installed agent (Claude Code, Codex, Antigravity, Gemini CLI, Cursor) in one step. Supports `--dry-run`, and backs up config files before changing them.
- `baton doctor`: shows which agent CLIs are installed, which have MCP connected, the repo's bundle and drift state, and the bus status.
- Per-repo extra runner flags, e.g. `"claude": { "args": { "write": ["--allowedTools", "Bash(make e2e:*)"] } }`.
- A landing page (`docs/`), brand assets, an animated demo recorded from a real run, a social preview image, `server.json` for the MCP registry, `glama.json`, issue and PR templates, a security policy, and examples.

### Changed
- Claude Code `read` mode now uses default permissions with every editing tool removed, instead of plan mode, which produced plan-mode boilerplate in answers.
- Claude Code `write` mode can now run common verify commands: tests, linters, type checks and read-only git. This matches Codex's sandboxed `workspace-write`.
- Relay step previews strip markdown and cut at word boundaries.

### Verified
- Tested end to end with real Claude Code 2.1: `delegate` in read and write mode, `work` claiming and completing a board task, a full `relay` (plan → implement → review, approved), and the MCP server used from inside Claude Code (automatic `claude` identity, `baton_send`, `baton_task_create`).

## [0.2.0] - 2026-12-09

### Added
- Cross-vendor orchestration: `delegate`, `fanout`, `relay` (roles, VERDICT-based fix loop, cross-vendor default chain) and `work` (a task-board worker).
- Agent bus: locked, file-based messages, per-agent cursors, presence, and a task board with assignees and dependencies.
- MCP tools for delegation, fanout, tasks, messaging and presence; progress keepalive and cancellation.
- Google Antigravity: `.agents/rules` target, rule import (including legacy `.agent/rules`), brain-artifact handoffs, and the `agy` runner.
- Headless runners for `claude -p`, `codex exec`, `agy -p` and `gemini -p`, plus custom runners.

### Fixed
- Windows: npm `.cmd` shims are now run through node instead of a shell, and path lists are split on `path.delimiter`.

## [0.1.0] - 2026-12-09

### Added
- The `.baton/` bundle (context, scoped rules, memory), rendered into native files for Claude Code, AGENTS.md, Gemini CLI, Cursor, Copilot, Windsurf and Cline.
- `init`, `sync`, `check` and `import`, with protection for hand-edited files and backups.
- Session handoffs from Claude Code and Codex transcripts, with secret redaction, plus `switch` and `resume`.
- A dependency-free MCP server.
