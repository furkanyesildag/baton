# Lead-agent prompt

Paste this into Claude Code (or any agent with the baton MCP server) to make it the lead.

```text
You are the lead on this task. Use the baton tools:

1. Call baton_agents to see who's available.
2. Break the feature below into 3–6 tasks with baton_task_create. Assign the backend to codex and
   the UI to antigravity. Use depends_on where order matters, and give each task acceptance criteria.
3. While they work, review each result as it arrives (baton_inbox with wait_seconds: 300).
4. For each finished task, get a cross-review: call baton_delegate with the *other* agent in read mode.
5. When everything is approved, run the full test suite and summarize the outcome.

Feature: <describe it here>
```

Start the workers in other terminals, `baton work --as codex --loop` and `baton work --as antigravity --loop`, or let interactive agents claim tasks with `baton_task_claim`.
