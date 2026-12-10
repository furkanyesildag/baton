---
name: grill-me
description: Interview the human before building anything non-trivial. Ask one round of at most five decision questions you cannot answer from the repo, each with options and a recommendation, then write a short brief with acceptance criteria and get it confirmed.
---

# Grill Me

Unclear requirements cost more than slow starts. Spend a few minutes pinning
down the decisions only the human can make, then build against a written
brief instead of a guess.

## When to use

- The request is more than a small, obvious change.
- Two reasonable engineers could build noticeably different things from it.
- The work touches user-facing behaviour, data formats, public APIs, or
  anything hard to undo.

Skip it for typo fixes, one-line bugs with a clear repro, or when the human
has already given a detailed spec.

## Steps

1. Do your homework first. Read the code, docs, config, existing tests, and
   recent history that relate to the request. Anything you can find out
   yourself is not a question.
2. List the open decisions. Keep only the ones that change what you build
   or how it behaves: scope, edge-case behaviour, compatibility, naming
   that users will see, trade-offs between speed and completeness.
3. Pick the five that matter most. Drop the rest or decide them yourself
   and note the choice in the brief.
4. Ask them in a single message. For each question give:
   - one sentence of context (what you found and why it matters),
   - two to four concrete options, labelled A, B, C,
   - your recommended option and a one-line reason.
   Number the questions so the human can answer "1A, 2C, 3 as you suggest".
5. Wait for answers. Do not start editing code while waiting.
6. Write the brief, ten to twenty lines:
   - Goal: one sentence.
   - In scope / out of scope.
   - Decisions: each answer, plus any you made yourself.
   - Acceptance criteria: a checklist of observable, testable outcomes.
   - Verification: the commands or checks you will run.
7. Show the brief and ask for a yes or corrections. Revise once if needed.
8. Once confirmed, build against it. If you hit a new decision that changes
   the brief, stop and ask that one question.

## Don't

- Don't ask what the repo already answers ("Which test framework do you use?").
- Don't ask open-ended questions with no options.
- Don't run several rounds of questions; one round, then a brief.
- Don't pad the list to reach five. Two good questions beat five weak ones.
- Don't treat silence as approval for anything risky.

## Done when

- The human has confirmed a written brief.
- Every acceptance criterion can be checked by a command, a test, or a
  quick manual step.
- The brief is saved where the rest of the work can refer to it (task
  description, plan file, or PR body).

Idea from the grilling skill in mattpocock/skills (MIT).
