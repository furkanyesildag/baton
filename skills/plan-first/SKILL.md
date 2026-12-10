---
name: plan-first
description: Read the relevant code and write a numbered plan (files, approach, risks, verification) before editing. Use for any change that touches several files or modules; keep the plan updated as the work proceeds.
---

# Plan First

Changes that span several files go wrong when editing starts before the shape
of the change is clear. Read, write the plan down, then execute it step by
step.

## When to use

- The change touches three or more files, or more than one module.
- You are adding a feature, changing an interface, or moving code around.
- Another agent or a human will review or continue the work.

Skip it for single-file fixes where the whole change fits in your head.

## Steps

1. Read before writing. Find the entry points, callers, and tests for the
   code you will change. Search for every use of any function, type, or
   config key you plan to modify.
2. Write the plan as a numbered list. Each step names:
   - the file or files it touches,
   - what changes and why, in one or two sentences,
   - how you will know the step worked (test, command, output).
3. Add a short "Risks" section: what could break, who calls this code,
   migrations or compatibility concerns, anything you are unsure about.
4. Add a "Verify" section: the full test command, lint or type check, and
   any manual check of the final behaviour.
5. Order steps so the code builds and tests pass after each one where
   possible. Put interface changes before their callers, or add the new
   path before removing the old one.
6. Share the plan if a human or lead agent is involved. Wait for a go-ahead
   when the change is risky or the plan makes a non-obvious choice.
7. Execute one step at a time. After each step, run its check and mark it
   done in the plan.
8. When reality differs from the plan, update the plan first, then the code.
   Note what you learned in one line.

## Plan template

```
Goal: <one sentence>

1. <file(s)> - <change> - check: <how>
2. ...

Risks:
- ...

Verify:
- <test command>
- <manual check>
```

## Don't

- Don't write a plan without reading the code it describes.
- Don't let the plan go stale; a wrong plan is worse than none.
- Don't bundle unrelated cleanups into the plan.
- Don't skip the verify section.

## Done when

- Every step is marked done or explicitly dropped with a reason.
- The verify commands pass.
- The final plan matches what was actually changed.
