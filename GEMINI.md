<!-- baton:generated hash:68bfafeee51e · source of truth is .baton/ — edit there, then run `baton sync` -->
# baton

The team layer for AI coding agents: one portable context (`.baton/`) rendered into every agent's native instruction files, session handoffs (Claude Code / Codex transcripts, Antigravity brain artifacts), a file-based agent bus (messages + task board), headless orchestration across vendors (delegate / fanout / relay / work), and an MCP server exposing all of it.

## Commands

- Test: `npm test` (Node's built-in runner, no install step)
- Run the CLI from source: `node bin/baton.js <command>`
- After editing `.baton/`: `node bin/baton.js sync` — CI runs `baton check`

## Layout

- `src/bundle.js` — `.baton/` format: load/save, memory, unified rendering
- `src/targets.js` — per-agent renderers + importers, generated-file markers
- `src/ops.js` — init / sync / check / import
- `src/sessions/` — transcript readers (normalized event model in `common.js`)
- `src/handoff.js` — build/render/store handoffs; `src/redact.js` — secret redaction
- `src/bus.js` — agent bus: lock, messages, cursors, presence, task board
- `src/runners.js` — headless runners per CLI (flags per mode), custom runners, depth guard
- `src/orchestrate.js` — delegate / fanout / relay (roles, verdict loop) / work
- `src/setup.js` — `baton setup` (wire MCP into each agent's config, with backups) and `baton doctor`
- `src/mcp.js` — dependency-free async MCP stdio server; `src/cli.js` — CLI
- `docs/` — landing page + brand assets (`scripts/demo-svg.mjs` renders the README demo from `docs/assets/demo.json`, taken from a real run)
- `spec/` — the bundle format spec + JSON schema

## Conventions

- Zero runtime dependencies. Plain ESM JavaScript, Node >= 18.
- Never overwrite a file a human wrote or edited; back up before replacing.
- Anything derived from transcripts must go through `redact()` before it is written.
- Test fixtures must be synthetic — never commit real transcripts.
- Orchestration tests use `test/fixtures/fake-agent.js` via custom runners; never call real agent CLIs in tests.
- Every bus state change goes through `transact()` (lock held).

## Project memory

- Codex transcript format is undocumented; keep the parser tolerant and cover new shapes with fixtures
- Antigravity CLI flags (agy -p, --mode) come from community docs; keep them overridable via custom runners
