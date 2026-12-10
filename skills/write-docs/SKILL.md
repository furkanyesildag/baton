---
name: write-docs
description: Write or update a README or project docs that lead with what the thing is and a working example, use task-oriented sections, and keep every example runnable and verified. Use when adding docs, changing user-facing behaviour, or when docs and code disagree.
---

# Write Docs

Readers arrive with a task. Tell them what the project is, show it working,
then help them do the thing they came for. Wrong docs are worse than none,
so check every example.

## When to use

- Creating or rewriting a README, guide, or reference page.
- Changing a command, flag, config key, API, or output that users rely on.
- Someone reports that docs and behaviour disagree.

## Steps

1. Identify the reader and their top tasks: install, first run, common
   configurations, troubleshooting. Read issues and questions if available.
2. Open with two parts:
   - one or two sentences saying what it is and who it is for,
   - a minimal working example: install, run, expected output.
3. Organize the rest by task, with headings phrased as goals ("Run against
   a remote server", "Add a custom check"), not by internal module names.
4. Put reference material (every flag, every config key) after the tasks,
   in tables or lists that are easy to scan.
5. Run every command and code sample yourself in a clean state. Paste real
   output, trimmed if long. Fix the docs or the code where they disagree.
6. Update docs in the same change as the code. If a flag is renamed, the
   README, help text, examples, and changelog change in that commit.
7. Search for stale references to anything you renamed or removed.
8. Read it once from the top as a newcomer would. Cut what does not help
   someone complete a task.

## Style

- Short sentences, active voice, second person ("Run", "Set", "You can").
- Show, then explain. An example first, a sentence after.
- Use fenced code blocks with the language tag. Keep placeholders obvious,
  like `<your-token>`, and say where to get the real value.
- State requirements and supported versions plainly.
- Prefer one clear way to do something over listing every alternative.

## Don't

- Don't open with history, walls of badges, or a feature list before the
  reader knows what the project does.
- Don't publish examples you did not run.
- Don't document planned features as if they exist.
- Don't leave docs for a later change; they will not get written.
- Don't paste real secrets, internal hostnames, or personal paths.

## Done when

- The first screen says what it is and shows a working example.
- Every example was run and its output matches.
- Docs changed in the same change as the code they describe.
- No references remain to removed or renamed features.
