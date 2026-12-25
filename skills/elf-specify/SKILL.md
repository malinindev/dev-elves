---
name: elf-specify
description: "Turn a task or an approved brief into a specification a person approves (requirements, acceptance examples, scope, high-level architecture) with the dev-elves Archon pack. Use when the user asks for /elf-specify or a spec for a feature whose direction is known. Not for bugs or technical tasks (use /elf-engineer)."
argument-hint: "<the feature, or a tracker ID> [no approval]"
---

# /elf-specify

Starts the Specification workflow. When the item already has an approved brief, it uses it; when
the task is too raw to specify, the workflow runs Discovery first by itself and comes back.

Follow `references/run-and-follow.md` with:

- workflow: `specify`
- inputs: `task` = the feature, complete.
- add `--input approve_spec=false` only when the user asks to skip the approval.
- To revise an existing specification, reuse its item key and describe the change in `task`.
