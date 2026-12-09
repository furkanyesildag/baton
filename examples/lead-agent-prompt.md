# Lead-agent prompt

Paste this into Claude Code (or any agent with the headagent MCP server) to make it the lead.

```text
You are the lead on this task. Use the headagent tools:

1. Call headagent_agents to see who's available.
2. Break the feature below into 3–6 tasks with headagent_task_create. Assign the backend to codex and
   the UI to antigravity. Use depends_on where order matters, and give each task acceptance criteria.
3. While they work, review each result as it arrives (headagent_inbox with wait_seconds: 300).
4. For each finished task, get a cross-review: call headagent_delegate with the *other* agent in read mode.
5. When everything is approved, run the full test suite and summarize the outcome.

Feature: <describe it here>
```

Start the workers in other terminals, `headagent work --as codex --loop` and `headagent work --as antigravity --loop`, or let interactive agents claim tasks with `headagent_task_claim`.
