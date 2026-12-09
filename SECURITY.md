# Security policy

headagent runs locally and launches the coding-agent CLIs you have installed, so we take security issues seriously.

## Reporting a vulnerability

Please report it privately through [GitHub Security Advisories](https://github.com/furkanyesildag/headagent/security/advisories/new). Do not open a public issue. You should get an answer within 72 hours.

These are in scope:
- ways for a delegated agent, or a message on the bus, to get more permissions than the requesting user allowed (for example, getting around the `yolo` gate or the delegation depth limit)
- secrets that leak into handoffs, bus messages or relay reports despite redaction
- `headagent sync`, `headagent setup` or `headagent import` writing outside the expected files
- command injection through prompts, task titles or custom runner templates

## Design notes

- Delegated runs default to `read`. Over MCP, `yolo` is refused unless the user starts the server with `HEADAGENT_ALLOW_YOLO=1`.
- `HEADAGENT_DEPTH` / `HEADAGENT_MAX_DEPTH` limit how deeply agents can delegate to each other.
- Runners spawn the agent CLI directly, without a shell, and pass the prompt as a single argument. On Windows, npm shims are run through node for the same reason.
- headagent makes no network calls of its own.
