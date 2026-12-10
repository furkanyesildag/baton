---
name: refactor-safely
description: Restructure code without changing its behaviour: secure it with tests or characterization tests first, then move in small steps, one kind of change per commit, running tests after each. Use for renames, extractions, moves, and cleanups where behaviour must stay the same.
---

# Refactor Safely

A refactor changes structure, never behaviour. The way to keep that promise
is a test net under the code and steps small enough that any break is
obvious.

## When to use

- Renaming, extracting functions or modules, moving files, removing
  duplication, simplifying conditionals, changing internal data shapes.
- Preparing code so a later feature is easy to add.

If the change also needs new behaviour, do the refactor first, land it, then
add the feature separately.

## Steps

1. Run the test suite and confirm it is green before you touch anything.
2. Check coverage of the code you will change. If tests are thin, write
   characterization tests: call the code with representative inputs and
   assert on whatever it returns today, including odd results. They pin
   current behaviour, right or wrong.
3. List the steps of the refactor. Each step should be one kind of change:
   rename, move, extract, inline, change signature, delete dead code.
4. Make one step. Keep it mechanical. Use the editor's or language's
   rename and move tools where available, and search the whole repo for
   string references (configs, docs, dynamic lookups, scripts).
5. Run the tests. If anything fails, fix it or revert the step. Don't
   stack more changes on a red build.
6. Commit the step with a message that says what moved and that behaviour
   is unchanged.
7. Repeat until done. Then remove any characterization tests that only
   pinned accidental behaviour, but only once real tests cover the code.

## Keeping behaviour the same

- Preserve public names, signatures, output formats, error messages, and
  exit codes unless changing them is the explicit goal.
- When changing an interface used elsewhere, add the new form, migrate
  callers, then remove the old form, in separate steps.
- Watch for side effects that move: order of operations, logging, timing,
  default values, lazy versus eager evaluation.

## Don't

- Don't mix bug fixes or features into a refactor commit. If you find a
  bug, note it and fix it in its own change.
- Don't reformat whole files in the same commit as a real change.
- Don't edit tests to match new behaviour; if a test changes, behaviour
  changed.
- Don't do a large rewrite in one step when a series of small ones works.

## Done when

- The full test suite passes with no test weakened.
- Each commit contains one kind of change and passes tests on its own.
- Public behaviour is identical to before, and the diff shows only
  structural changes.
