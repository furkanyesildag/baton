# A team in three terminals

```bash
# Terminal 1: workers
headagent work --as codex --loop

# Terminal 2
headagent work --as antigravity --loop

# Terminal 3: you're the lead
headagent task add "Design the orders schema + migration" --to codex --desc "Postgres, include indexes"
headagent task add "Build the orders API (CRUD + pagination)" --to codex --after T1
headagent task add "Build the orders page" --to antigravity --after T2 --mode write
headagent task add "Review the API for security issues" --to antigravity --after T2 --mode read
headagent log -f            # watch them work
headagent tasks             # board status
```

Results from dependencies are handed to the next task automatically, so the UI task sees what the API task reported.
