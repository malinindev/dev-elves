---
name: discovery
description: "Research a raw business problem or idea and produce a product brief a person approves, with the engineering-workflows Archon pack. Use when the user asks for /discovery, or wants a problem or idea explored before requirements. Not for bugs or technical tasks (use /engineer) or ready requirements (use /specify)."
argument-hint: "<the problem or idea, or a tracker ID> [no approval]"
---

# /discovery

Starts the Discovery workflow: it researches the problem and the product, proposes a solution
and writes `brief.md`. The user approves the brief, asks for changes, or stops.

Follow `references/run-and-follow.md` with:

- workflow: `discovery`
- inputs: `task` = the user's problem or idea, complete.
- add `--input approve_brief=false` only when the user asks to skip the approval.
- look at analytics only when the user asks for it; then say so in the task text ("look at the
  analytics"). The steps use the analytics MCP server set up in Claude Code on the machine.
