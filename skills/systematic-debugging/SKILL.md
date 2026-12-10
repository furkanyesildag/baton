---
name: systematic-debugging
description: Find and fix a bug methodically: reproduce it, narrow the cause with bisecting, logs, and a minimal repro, test one hypothesis at a time, fix the root cause, and add a regression test. Use for any bug, test failure, or unexpected behaviour that is not obvious at a glance.
---

# Systematic Debugging

Guessing and patching wastes time and hides the real fault. Work from
evidence: make the bug happen on demand, shrink the search space, prove the
cause, then fix it.

## When to use

- A bug report, crash, failing test, or wrong output with no obvious cause.
- A fix you tried did not work.
- The bug is intermittent or only shows up in some environments.

## Steps

1. Reproduce. Get exact steps, inputs, versions, and environment. Run them
   and see the failure yourself. Write the repro down as a command or a
   failing test. If you cannot reproduce it, collect more data before
   changing code.
2. Read the error fully. Stack traces, exit codes, and the first error in
   the log usually matter more than the last.
3. Narrow the search:
   - If it used to work, run `git bisect start`, mark a good and a bad
     commit, and let `git bisect run <test command>` find the change.
   - Shrink the input until removing anything more makes the bug vanish.
   - Add temporary logs or assertions at boundaries to see where the data
     first goes wrong. Move inward from there.
   - Compare a working and a failing case side by side: config, inputs,
     environment variables, dependency versions.
4. Form one hypothesis. State it as "X happens because Y, so if I change Z,
   the result will be W."
5. Test it with the smallest experiment that could prove it wrong. Change
   one thing at a time. If the prediction fails, discard the hypothesis and
   go back to step 3 with the new evidence.
6. Fix the root cause. Ask why the bad state was possible, not only where it
   crashed. Prefer fixing the producer of bad data over guarding every
   consumer.
7. Add a regression test that fails without the fix and passes with it.
8. Remove temporary logs and debug code. Run the full test suite.
9. Check for siblings: search for the same pattern elsewhere in the code.

## Don't

- Don't change code before you can reproduce the bug.
- Don't change several things at once; you won't know which one mattered.
- Don't silence the symptom with a try/catch, a retry, a sleep, or a null
  check without knowing why the value is wrong.
- Don't trust a fix you have not seen turn the repro from failing to passing.
- Don't keep going in circles; after three failed hypotheses, write down
  what you know and what you ruled out, then step back.

## Done when

- The original repro now passes.
- A regression test covers the bug.
- You can explain the root cause in two sentences.
- Debug code is gone and the full suite passes.
