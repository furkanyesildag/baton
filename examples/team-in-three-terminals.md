# A team in three terminals

```bash
# Terminal 1: workers
baton work --as codex --loop

# Terminal 2
baton work --as antigravity --loop

# Terminal 3: you're the lead
baton task add "Design the orders schema + migration" --to codex --desc "Postgres, include indexes"
baton task add "Build the orders API (CRUD + pagination)" --to codex --after T1
baton task add "Build the orders page" --to antigravity --after T2 --mode write
baton task add "Review the API for security issues" --to antigravity --after T2 --mode read
baton log -f            # watch them work
baton tasks             # board status
```

Results from dependencies are handed to the next task automatically, so the UI task sees what the API task reported.
