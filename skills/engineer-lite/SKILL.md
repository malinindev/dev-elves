---
name: engineer-lite
description: "Take a small, clear bug or task to a reviewed pull request with the engineering-workflows Archon pack, the short way: no plan and no browser QA. Opus writes the code at once, revmux reviews it until clean, then come the pull request, CI and the bots' comments, without waiting for a person. Use when the user asks for /engineer-lite. For a task that needs a plan, several pull requests or a check in the running app use /engineer."
argument-hint: "<the task, bug or tracker ID>"
---

# /engineer-lite

Starts the Engineering workflow in its lite mode. One author on Opus reads the task and the code and
does the whole task in one pull request; revmux reviews it against the task; the run opens the pull
request and answers CI and the review bots. There is no plan, no blind QA, no video and no
requirements check, so nobody looks at the change in the running app: say so when the run ends.

Follow `references/run-and-follow.md` with:

- workflow: `engineer`
- inputs:
  - `lite` = `true`
  - `task` = the task, complete and in the user's words: it is all the author gets, and what the
    review judges the code by. For a bug: what happens, what should happen, how to reproduce it.
  - `branch` = a name for the branch by the repository's own rules (its `AGENTS.md`, the names of
    recent branches), with the item key in it when that is a tracker ID.

When the run ends as `failed` because the task is too large or needs a decision, show the reason and
offer `/engineer`, which plans it first. Do not start it yourself.

When the user asks to go on with a run after the pack was updated ("update and continue"), go to
section 5 of the same file.
