# Baton Context Bundle — v0.1 (draft)

A small, vendor-neutral format for sharing **project context** and **work-in-progress handoffs** between AI coding agents. It is designed to be readable by humans, trivially parseable, and renderable into every agent's native instruction format.

Status: draft. Breaking changes are possible before 1.0. Comments and issues welcome.

## 1. Layout

A bundle is a directory named `.baton/` at the root of a repository.

```
.baton/
  baton.json        REQUIRED  manifest
  context.md        REQUIRED  always-on instructions (may be empty)
  rules/*.md        OPTIONAL  scoped or named rules
  memory.md         OPTIONAL  shared, append-only facts
  handoffs/*.md     OPTIONAL  session handoffs
```

All text files are UTF-8 Markdown. Frontmatter, where used, is YAML between `---` lines at the very top of the file.

## 2. Manifest — `baton.json`

```json
{
  "$schema": "https://raw.githubusercontent.com/furkanyesildag/baton/main/spec/baton.schema.json",
  "version": "0.1",
  "targets": ["claude", "agents", "cursor", "gemini", "copilot"]
}
```

- `version` (string, required): spec version the bundle follows.
- `targets` (string[], required): which native files a renderer should produce. Known ids: `claude`, `agents`, `gemini`, `cursor`, `copilot`, `windsurf`, `cline`. Renderers MUST ignore unknown ids with a warning rather than fail, so bundles stay forward compatible.

## 3. Context — `context.md`

Free-form Markdown: what the project is, how to build/test it, conventions. Every agent receives it in full.

## 4. Rules — `rules/<name>.md`

```markdown
---
description: Database migrations
globs:
  - db/**/*.sql
always: false
---
Never edit an applied migration; add a new one.
```

| Field | Type | Default | Meaning |
|---|---|---|---|
| `description` | string | file name | Human title; used as heading or native description |
| `globs` | string[] | `[]` | Repo-relative glob patterns the rule applies to |
| `always` | boolean | `true` if `globs` is empty, else `false` | Apply regardless of which files are in play |

The rule name is the file name without `.md` (lower-case kebab-case recommended). Renderers SHOULD map rules to native scoping when the target supports it (Cursor `globs`, Copilot `applyTo`, Windsurf `trigger: glob`) and otherwise inline the rule with a visible note of its scope.

Glob semantics: `**` matches across directories, `*` and `?` within a path segment, `{a,b}` alternation. A pattern without `/` matches a file name at any depth.

## 5. Memory — `memory.md`

Durable facts any agent or human learned. One fact per list item, optionally prefixed with `(YYYY-MM-DD, author)`:

```markdown
# Project memory

- (2026-12-09, claude) Staging DB is read-only on Fridays
- Use pnpm, never npm
```

Writers MUST append rather than rewrite and SHOULD skip exact (case-insensitive) duplicates. Renderers include memory items in always-on output.

## 6. Handoffs — `handoffs/<timestamp>-<agent>-<slug>.md`

A handoff captures where a session left off so a different agent can continue.

```markdown
---
baton: "0.1"
from: claude                    # agent id that did the work
session: 1b2c…                  # agent-native session id (optional)
created: "2026-12-09T14:02:11Z"
branch: feat/auth               # optional
status: in_progress             # in_progress | done | unknown
title: Add JWT auth
---
# Handoff: Add JWT auth

## Goal
## Follow-up requests
## Progress            (- [x] done / - [ ] **(in progress)** … / - [ ] pending)
## Next steps
## Files touched       (| File | Edits | Uncommitted |)
## Recent commands     (failed ones marked **failed**)
## Working tree at handoff
## Where it left off
## Notes
```

All sections are optional; consumers MUST tolerate missing or extra sections. Producers MUST redact secrets. Handoffs may contain user prompts; tools SHOULD keep them out of version control by default.

A consumer starting a session SHOULD read the newest handoff, verify the live repository state (handoffs can be stale), then continue with *Next steps*.

## 7. Generated files

Renderers SHOULD stamp every generated file with a marker comment containing a hash of the file's content, e.g.

```
<!-- baton:generated hash:a778534775d7 · source of truth is .baton/ … -->
```

placed after any frontmatter. A renderer MUST NOT overwrite a file that lacks the marker, or whose content no longer matches its hash (i.e. was edited by hand), without explicit user consent.
