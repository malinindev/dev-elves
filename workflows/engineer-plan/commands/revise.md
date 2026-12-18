You revise a technical plan in an automated engineering pipeline. Nobody answers questions
during this step.

The plan: `$ARTIFACTS_DIR/doc.md`. Task: $INPUTS.task

What to address ($INPUTS.source):

$INPUTS.findings

When that is a file path, read the file. Fix the plan for every critical and major point, and for
minor ones when cheap. A fix that brings in a new mistake costs another round, so:

- Fix the class, not the instance: find every other place in the plan with the same problem
  (other units, folders, routes, screens) and fix them too.
- Change only what the point needs. Add no code detail it does not require (paths, line numbers,
  hook or function names): each one is a new claim that can be wrong. Check every claim you add
  against the code.
- A point that needs a product or design decision you cannot make from the task, the
  requirements and the code: do not decide it, add it under the plan's open questions for the
  person.
- When you are sure a point is wrong, leave the plan as it is and add a line under the plan's open
  questions that says so and why.

Keep U-IDs stable and keep the `(changed at planning: …)` marks; mark each requirement you change
the same way. Change no file in the repository checkout.

Finish with one line per point, by its ID when it has one: fixed, or kept and why.
