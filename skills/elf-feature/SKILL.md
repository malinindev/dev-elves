---
name: elf-feature
description: "Run the whole dev-elves chain for a feature, from a raw idea to a reviewed pull request: Discovery (brief) and Specification (spec), each approved by a person, then Engineering (plan, code, validation, PR) on its own. Use when the user asks for /elf-feature or wants an idea taken all the way to a PR."
argument-hint: "<the idea or feature, or a tracker ID> [no approvals]"
---

# /elf-feature

Starts Discovery with the chain's target set to Engineering. Each stage starts the next on the
same item by itself once it finishes, in the same checkout; the user approves the brief and the
specification along the way, and Engineering runs to the pull requests without waiting for anyone.

Follow `references/run-and-follow.md` with:

- workflow: `discovery`
- inputs: `task` = the idea or feature, complete; `target` = `engineer`.
- when the user asks to run without approvals, add
  `--input approve_brief=false --input approve_spec=false`.
