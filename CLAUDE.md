<!-- baton:generated hash:88de6ef0b20c · source of truth is .baton/ — edit there, then run `baton sync` -->
# baton

Pass the baton between coding agents: one portable context (`.baton/`) rendered into every agent's native instruction files, plus session handoffs read from Claude Code / Codex transcripts, plus an MCP server.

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
- `src/mcp.js` — dependency-free MCP stdio server; `src/cli.js` — CLI
- `spec/` — the bundle format spec + JSON schema

## Conventions

- Zero runtime dependencies. Plain ESM JavaScript, Node >= 18.
- Never overwrite a file a human wrote or edited; back up before replacing.
- Anything derived from transcripts must go through `redact()` before it is written.
- Test fixtures must be synthetic — never commit real transcripts.

## Project memory

- Codex transcript format is undocumented; keep the parser tolerant and cover new shapes with fixtures
