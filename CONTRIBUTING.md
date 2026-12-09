# Contributing

Thanks for helping agents get along!

- **No dependencies.** baton runs on plain Node ≥ 18. Please keep it that way.
- **Tests:** `npm test`. Add a fixture under `test/fixtures/` for any new transcript format.
- **Agent instructions for this repo** live in `.baton/` — edit there and run `node bin/baton.js sync` (CI checks for drift).

## Adding a target

Add an entry to `TARGETS` in `src/targets.js` with a `render(bundle)` that returns `[{ path, content }]`, and — if the agent has its own rule files — teach `detectSources()` to import them. Add a test in `test/bundle.test.js`.

## Adding a transcript reader

Create `src/sessions/<agent>.js` exporting `AGENT`, `findSessions(cwd, { all })` and `parseSession(path)` that returns the normalized session described at the top of `src/sessions/common.js`, then register it in `src/sessions/index.js`. Fixtures must be synthetic or fully redacted — never commit real transcripts.
