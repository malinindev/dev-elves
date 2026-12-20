You wrote the plan at `$ARTIFACTS_DIR/doc.md`, and an independent review (revmux, Claude and
Codex) read it against the code. Nobody answers questions during this step.

The review's report: `$INPUTS.findings`. Its findings as JSON, by ID: the file of the same name
ending in `.json`. The round before's findings as JSON, empty on the first round:
`$INPUTS.previous`, and its count of critical and major findings you classified: `$INPUTS.code`.

First classify this round's critical and major findings, before you change anything:

- `excluded`: the IDs of those that ask for what the document puts out of scope. They do not count.
- `code`: how many of the rest there are.
- `repeated`: the IDs of the rest that are the same problem in the same place as a critical or
  major finding of the round before, however they are worded. IDs are not stable across rounds:
  compare by what is wrong and where.
- When the round before had a count, this `code` is not lower than it, and `repeated` is not empty,
  the fixes are not landing: change nothing and return `status: stalled`.

Then fix the plan for every critical and major finding, and for minor ones when cheap. Answer an
excluded finding with the boundary and change nothing for it. Add no new requirement the
specification does not make. A fix that brings in a new mistake costs another round, so:

- Fix the class, not the instance: find every other place in the plan with the same problem
  (other units, folders, routes, screens) and fix them too.
- The plan holds no code: no code blocks, snippets, signatures or diffs, also when a point
  suggests one. Answer such a point with what the code must do, in words.
- Change only what the point needs. Add no code detail it does not require (paths, line numbers,
  hook or function names): each one is a new claim that can be wrong. Check every claim you add
  against the code.
- A point that needs a product or design decision you cannot make from the task, the
  requirements and the code, or a point you think is wrong: do not decide alone. Ask Codex with
  `codex exec --sandbox read-only "<the point, the options or your evidence, the files involved>"`
  and follow its answer. Write the decision and its reason in the plan under `## Decisions`, marked
  `(agreed with Codex)`; nobody answers open questions during the run.

Keep U-IDs stable and keep the `(changed at planning: …)` marks; mark each requirement you change
the same way. Change no file in the repository checkout.

Return `status` (`fixed`, `stalled`, or `failed` when you could not revise the plan), `code`,
`repeated`, `excluded`, and in `summary` one line per point, by its ID: fixed, or kept and why.
