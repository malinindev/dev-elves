You wrote the plan at `$ARTIFACTS_DIR/doc.md`, and an independent review (revmux, Claude and
Codex) read it against the code. Nobody answers questions during this step.

The review's report: `$INPUTS.findings`. Its findings as JSON, by ID: the file of the same name
ending in `.json`. The round before's findings as JSON, empty on the first round:
`$INPUTS.previous`

This is one iteration of revmux's "fix until clean" loop; the pipeline runs the rounds and counts
them. First decide whether it goes on. Only critical and major findings count, and not those that ask
for what the document puts out of scope: answer such a one with the boundary. A finding about it does
count in two cases; then take it off the out-of-scope list and fix the plan:
- without it the change breaks what works today;
- you put it there yourself, and without it the plan does not do what was asked. What the
  specification the plan was written from left out (`$ARTIFACTS_DIR/specification.md`, when there is
  one) was decided there and is no such case, also when the task's first wording asked for it.

The loop ends when a finding you already fixed is back (the same thing wrong in the same place,
however it is worded; IDs are not stable) and there are no fewer of them than the round before:
change nothing and return `status: stop`, with why in `summary`.

Otherwise fix the plan for every critical and major finding, and for a minor one when cheap.

A finding that asks for more than the task and its requirements do (one more limit, measurement,
safeguard or case nobody asked for) does not go into the plan, also when it is right and marked
major. Name it in one line of the document's out-of-scope list, so that the next round leaves it
alone, and in one line of `remarks`: what is proposed and what may happen without it. A person reads
those in the pull request. What is needed to do what was asked, or to break nothing that works
today, is not such a finding. When every critical and major finding is one, do this and return
`status: stop`.

A fix that brings in a new mistake costs another
round, so:

- Fix the class, not the instance: find every other place in the plan with the same problem
  (other units, folders, routes, screens) and fix them too.
- The plan holds no code: no code blocks, snippets, signatures or diffs, also when a point
  suggests one. Answer such a point with what the code must do, in words.
- Change only what the point needs. Add no code detail it does not require (paths, line numbers,
  hook or function names): each one is a new claim that can be wrong. Check every claim you add
  against the code.
- A point that needs a product or design decision you cannot make from the task, the
  requirements and the code, or a point you think is wrong: do not decide alone. Ask Codex with
  `codex exec --sandbox read-only "<the point, the options or your evidence, the files involved>" </dev/null`
  (without `</dev/null` it waits for input forever) and follow its answer. Write the decision and its reason in the plan under `## Decisions`, marked
  `(agreed with Codex)`; one that settles a contradiction of the specification also gets its line in
  `$ARTIFACTS_DIR/qa/decisions.md`, which the testers and the requirements check judge by.

Keep U-IDs stable and keep the `(changed at planning: …)` marks; mark each requirement you change
the same way. Change no file in the repository checkout.

Return `status` (`fixed`, `stop`, or `failed` when you could not revise the plan), and in `summary` one
line per point, by its ID: fixed, or kept and why. `remarks`: the lines named above, usually none.
