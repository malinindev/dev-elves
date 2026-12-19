---
name: engineer
description: "Take a bug, a technical task or an approved specification to a reviewed pull request (or a stack of them) with the engineering-workflows Archon pack, without waiting for a person: plan, implementation unit by unit, a revmux review loop per pull request, validation with blind QA and video, CI and bot reviews. Use when the user asks for /engineer or to implement or fix something end to end."
argument-hint: "<the task, bug or tracker ID>"
---

# /engineer

Starts the Engineering workflow. When the item has an approved specification, Engineering plans
from it; a bug or a technical task goes straight in. A feature too vague to plan is sent to
Specification first, by the workflow itself. Nothing in Engineering waits for a person: what the
run cannot settle goes to the "Open remarks" section of its pull requests.

Follow `references/run-and-follow.md` with:

- workflow: `engineer`
- inputs: `task` = the task, complete. For a bug: what happens, what should happen, how to
  reproduce it.
- to continue an Engineering run of the item that failed, was not published or was stopped (before its pull
  requests, or after them when the run is of pack 0.10.0 or later), add `--adopt <its run ID>` and set `task` to the user's note, or `" "` when there is
  none (see `failed` in the reference).
