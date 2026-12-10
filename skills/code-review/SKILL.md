---
name: code-review
description: Review a diff in priority order (correctness, security, tests, clarity) and report findings with file:line, severity, and a concrete fix, ending with VERDICT: APPROVE or VERDICT: CHANGES. Use when asked to review a change, branch, PR, or another agent's work.
---

# Code Review

A review exists to catch problems before they ship. Spend most of the effort
on whether the code is right, and only then on how it reads.

## When to use

- Reviewing a pull request, a branch, a patch, or uncommitted changes.
- Checking work produced by another agent before accepting it.

## Steps

1. Get the full diff (for example `git diff <base>...HEAD`) and read the PR
   description or task. Know what the change is supposed to do.
2. Read the surrounding code, not only the changed lines. Check callers of
   any changed function and the tests that cover it.
3. Review in this order and do not skip ahead:
   1. Correctness: wrong logic, off-by-one, unhandled empty or null input,
      error paths that swallow failures, missing cleanup, race conditions
      and shared state, partial writes, data loss on failure or retry,
      behaviour changes for existing callers.
   2. Security: untrusted input reaching shells, queries, file paths, or
      templates; secrets in code or logs; missing permission checks.
   3. Tests: does a test cover the new behaviour and the main error path?
      Would the tests fail if the change were reverted?
   4. Clarity: names, dead code, needless complexity, missing comments on
      non-obvious decisions.
4. If you can, run the tests and any quick check that would confirm a
   suspected bug. A confirmed bug beats a speculative one.
5. Write findings. Each one has:
   - location as `path/to/file:line`,
   - severity: `blocker` (must fix), `major` (should fix), `minor` (nice
     to have), `nit` (style),
   - what is wrong and the input or sequence that triggers it,
   - a concrete fix, as code when short.
6. Sort findings by severity. Keep the list to issues that matter.
7. End with exactly one verdict line.

## Output format

```
- [blocker] src/store.js:88 - write is not atomic; a crash between
  truncate and write loses the file. Fix: write to a temp file, then rename.
- [minor] src/cli.js:12 - ...

VERDICT: CHANGES
```

Use `VERDICT: APPROVE` when there are no blockers or majors. Use
`VERDICT: CHANGES` otherwise.

## Don't

- Don't bury a blocker under a pile of nits.
- Don't report a finding without a location and a fix.
- Don't ask for rewrites that match your taste but not a real problem.
- Don't approve code you did not read, or tests you did not check.
- Don't review only the diff when the bug is in how it interacts with
  unchanged code.

## Done when

- Every changed file has been read in context.
- Findings are listed by severity with file:line and a fix.
- The last line is `VERDICT: APPROVE` or `VERDICT: CHANGES`.
