---
name: engineer
description: "Take a bug, a technical task or an approved specification to a reviewed pull request (or a stack of them) with the engineering-workflows Archon pack: plan, approval, unit-by-unit implementation with review, independent validation, blind QA with video, CI. Use when the user asks for /engineer or to implement or fix something end to end."
argument-hint: "<the task, bug or tracker ID> [no approval]"
---

# /engineer

Starts the Engineering workflow. When the item has an approved specification, Engineering plans
from it; a bug or a technical task goes straight in. A feature too vague to plan is sent to
Specification first, by the workflow itself.

Follow `references/run-and-follow.md` with:

- workflow: `engineer`
- inputs: `task` = the task, complete. For a bug: what happens, what should happen, how to
  reproduce it.
- add `--input approve_plan=false` only when the user asks to skip the plan approval.
- to continue a blocked Engineering run of the item, add `--adopt <its run ID>` and set `task` to
  the user's note for the blocked unit (see `blocked` in the reference).
