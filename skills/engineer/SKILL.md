---
name: engineer
description: "Take a bug, a technical task or an approved specification to a reviewed pull request (or a stack of them) with the engineering-workflows Archon pack, without waiting for a person: plan, implementation unit by unit by one author, a revmux review loop per pull request, blind QA with video and a requirements check, CI and bot reviews. Use when the user asks for /engineer or to implement or fix something end to end."
argument-hint: "<the task, bug or tracker ID>"
---

# /engineer

Starts the Engineering workflow. When the item has an approved specification, Engineering plans
from it; a bug or a technical task goes straight in. A feature too vague to plan is sent to
Specification first, by the workflow itself. Engineering waits for no person: what the run cannot
settle goes to the "Open remarks" section of its pull requests. Only a run that works for 48 hours
asks whether to go on.

Follow `references/run-and-follow.md` with:

- workflow: `engineer`
- inputs: `task` = the task, complete. For a bug: what happens, what should happen, how to
  reproduce it.

When the user asks to go on with a run after the pack was updated ("update and continue"), go to
section 5 of the same file.
