# Contributing

Thanks for helping agents get along!

- **No dependencies.** headagent runs on plain Node ≥ 18. Please keep it that way.
- **Tests:** `npm test`. Add a fixture under `test/fixtures/` for any new transcript format.
- **Agent instructions for this repo** live in `.headagent/` — edit there and run `node bin/headagent.js sync` (CI checks for drift).

## Adding a target

Add an entry to `TARGETS` in `src/targets.js` with a `render(bundle)` that returns `[{ path, content }]`, and — if the agent has its own rule files — teach `detectSources()` to import them. Add a test in `test/bundle.test.js`.

## Adding a transcript reader

Create `src/sessions/<agent>.js` exporting `AGENT`, `findSessions(cwd, { all })` and `parseSession(path)` that returns the normalized session described at the top of `src/sessions/common.js`, then register it in `src/sessions/index.js`. Fixtures must be synthetic or fully redacted — never commit real transcripts.

## Adding a headless runner

Add an entry to `RUNNERS` in `src/runners.js`: `bin`, `args(prompt, mode, ctx)` returning the CLI arguments for each mode (`read` / `write` / `yolo`), and `parse(stdout, ctx)` returning `{ output, isError? }`. Link the CLI's docs for its non-interactive flags in the PR. Test the argument mapping in `test/orchestrate.test.js`. Never call real agent CLIs from tests: use the fake agent in `test/fixtures/fake-agent.js` through a custom runner instead.
