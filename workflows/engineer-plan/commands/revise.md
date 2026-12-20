You wrote the plan at `$ARTIFACTS_DIR/doc.md`, and an independent review (revmux, Claude and
Codex) read it against the code. Nobody answers questions during this step.

The review's report: `$INPUTS.findings`. Fix the plan for every critical and major finding, and for
minor ones when cheap. A finding that asks for what the document puts out of scope is no finding:
answer it with the boundary and change nothing. Add no new requirement the specification does not
make. A fix that brings in a new mistake costs another round, so:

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

Finish with one line per point, by its ID when it has one: fixed, or kept and why.
