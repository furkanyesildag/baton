---
name: commit-and-pr
description: Write clear commit messages (imperative subject of 72 chars or less, body explaining why) and PR descriptions (what, why, how verified, risks). Use when committing, splitting work into commits, or opening a pull request; keeps secrets and generated junk out.
---

# Commits and Pull Requests

History is read by people trying to understand why code looks the way it
does. Each commit should be one coherent change with a message that answers
that question.

## When to use

- Before running a commit, or when asked to write a commit message.
- When opening or updating a pull request.
- When a working tree has several unrelated changes mixed together.

## Steps for commits

1. Inspect what you are about to commit: `git status` and `git diff`, then
   `git diff --staged` after staging.
2. Split unrelated changes. Stage by file or by hunk (`git add -p`) so each
   commit does one thing: a fix, a refactor, a feature, a dependency bump.
3. Check the staged files for problems:
   - secrets: keys, tokens, passwords, `.env` files, private certificates,
   - generated output: build directories, coverage reports, bundles,
     compiled files, editor and OS files, large binaries,
   - stray debug code and commented-out blocks.
   Unstage and add to the ignore file where appropriate.
4. Run the project's tests and linters before committing.
5. Write the message:
   - Subject: imperative mood ("Add retry to upload", not "Added" or
     "Adds"), 72 characters or fewer, no trailing period. Follow the
     repo's prefix convention if it has one.
   - Blank line.
   - Body: why the change is needed and any non-obvious decision. Wrap at
     about 72 columns. Mention issue numbers if the project uses them.
   - Skip the body only for trivial changes.

## Steps for pull requests

1. Make sure the branch is up to date with its base and tests pass.
2. Title: same rules as a commit subject.
3. Description with these sections:
   - What: a short summary of the change.
   - Why: the problem or goal, with a link to the issue if any.
   - How verified: commands run, tests added, manual checks.
   - Risks: what could break, migration steps, rollout notes.
4. Keep the PR focused. If it grew to cover two topics, split it.

## Don't

- Don't commit with messages like "fix", "wip", or "updates".
- Don't describe the diff line by line; the diff already shows what.
- Don't commit secrets, even briefly. If one was committed, treat it as
  leaked: rotate it, then clean the history.
- Don't mix formatting-only changes with logic changes.

## Done when

- Each commit is one logical change with a clear subject and a why.
- No secrets or generated files are staged.
- The PR description covers what, why, how verified, and risks.
