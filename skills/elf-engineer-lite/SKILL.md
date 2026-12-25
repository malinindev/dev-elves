---
name: elf-engineer-lite
description: "Take a clear bug or task to a reviewed pull request (or a few of them) with the dev-elves Archon pack, the short way: no separate plan with its own review and no browser QA. Opus plans in a few lines and writes the code at once, revmux reviews it until clean, then come the pull request, CI and the bots' comments, without waiting for a person. Use when the user asks for /elf-engineer-lite. For a large, vague or risky task (payments, sign-in, data migration), or one that needs a check in the running app, use /elf-engineer."
argument-hint: "<the task, bug or tracker ID>"
---

# /elf-engineer-lite

Starts the Engineering workflow in its lite mode. One author on Opus reads the task and the code,
plans in a few lines and does it: in one pull request, or in several, one after another, when it is
large. revmux reviews each against the task; the run opens them and answers CI and the review bots.
Nobody reviews the plan, and there is no blind QA, no video and no requirements check, so nobody
looks at the change in the running app: say so when the run ends.

Follow `references/run-and-follow.md` with:

- workflow: `engineer`
- inputs:
  - `lite` = `true`
  - `task` = the task, complete and in the user's words: it is all the author gets, and what the
    review judges the code by. For a bug: what happens, what should happen, how to reproduce it.
  - `branch` = a name for the branch by the repository's own rules (its `AGENTS.md`, the names of
    recent branches), with the item key in it when that is a tracker ID. Further pull requests get the
    same name with a number.

When the run ends as `failed`, the task could not be started without a person's decision, or needed no
change: show the reason and ask what to do.

When the user asks to go on with a run after the pack was updated ("update and continue"), go to
section 5 of the same file.
