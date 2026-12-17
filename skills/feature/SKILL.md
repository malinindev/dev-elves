---
name: feature
description: "Run the whole engineering-workflows chain for a feature, from a raw idea to a reviewed pull request: Discovery (brief), Specification (spec), Engineering (plan, code, validation, PR), each approved by a person. Use when the user asks for /feature or wants an idea taken all the way to a PR."
argument-hint: "<the idea or feature, or a tracker ID> [no approvals]"
---

# /feature

Starts Discovery with the chain's target set to Engineering. Each stage starts the next on the
same item by itself once it finishes; the user approves the brief, the specification and the
plan along the way.

Follow `references/run-and-follow.md` with:

- workflow: `discovery`
- inputs: `task` = the idea or feature, complete; `target` = `engineer`.
- when the user asks to run without approvals, add
  `--input approve_brief=false --input approve_spec=false --input approve_plan=false`.
