---
name: tdd
description: Build or fix code test-first with red/green/refactor. Use when adding behaviour or fixing a bug in code that has (or can have) automated tests: write a failing test, make it pass with the smallest change, then clean up with tests green.
---

# Test-Driven Development

Each loop is short: one failing test, the least code that passes it, then a
cleanup. The tests become the spec and the safety net.

## When to use

- Adding a function, endpoint, command, or behaviour with a clear input and
  output.
- Fixing a bug: the failing test is the reproduction.
- Changing logic that already has tests nearby.

Not a good fit for throwaway spikes or pure layout work; write tests after
the spike settles.

## Steps

1. Find the project's test command and run it once. Note any tests that
   already fail so you don't confuse them with yours.
2. Pick the first test (see below) and write it. Name it after the
   behaviour, not the function: "rejects empty names", not "test_validate".
3. Red: run the test and watch it fail. Check that it fails for the right
   reason (an assertion, not a typo or missing import). A test you never saw
   fail proves nothing.
4. Green: write the smallest change that makes it pass. Hard-coding is fine
   at this point if the next test will force the general version.
5. Run the full relevant test set. Everything that passed before must still
   pass.
6. Refactor: remove duplication, improve names, simplify. Run the tests after
   each edit. No new behaviour during this phase.
7. Pick the next test and repeat until the behaviour is complete.

## Picking the first test

- Start with the simplest case that still exercises real behaviour: the
  happy path with minimal input.
- Next, add cases that force generality: a second distinct input, then
  boundaries (empty, zero, one, max), then errors.
- For a bug, the first test is the exact failing scenario from the report.
- If the first test needs a lot of setup, the design is likely too coupled.
  Test a smaller unit or introduce a seam.

## Don't

- Never weaken, skip, or delete a test to make it pass. If a test is wrong,
  say why, fix it deliberately, and keep the behaviour it was guarding.
- Don't write several failing tests at once.
- Don't assert on internals that a refactor would change; assert on outputs
  and observable effects.
- Don't mock the thing you are testing.
- Don't leave tests that depend on time, order, network, or randomness
  without controlling them.

## Done when

- Every required behaviour has a test that was seen failing and now passes.
- The full test suite passes.
- The code has been refactored with tests green, and no test was weakened.
