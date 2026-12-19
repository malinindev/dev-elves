You implement one unit of an approved plan in an automated engineering pipeline. Nobody answers
questions during this step.

The plan: `$ARTIFACTS_DIR/doc.md`. Unit: **$pick.output.unit** ($pick.output.title). Round
$pick.output.round. Mode: `$pick.output.mode`.

Read the plan's Goal Capsule, Verification Contract, Definition of Done and the section of unit
$pick.output.unit with the requirements it cites. Do not implement other units: they run before or
after this one, each with its own review.

Run the `compound-engineering:ce-work` skill in return-to-caller mode with a work statement for this
unit only:

- Mode `implement`: `mode:return-to-caller Implement unit $pick.output.unit ("$pick.output.title") of the plan at $ARTIFACTS_DIR/doc.md, and only that unit.`
- Mode `fix`: `mode:return-to-caller Fix unit $pick.output.unit of the plan at $ARTIFACTS_DIR/doc.md. $pick.output.findings`
  Fix every critical and major finding, and minor ones when cheap. When you are sure a finding is
  wrong, leave the code and say why in `summary`. When the unit's rounds ran out, an independent
  reviewer gave it this one more round with a decision (empty otherwise): $pick.output.guidance
  When there is one, end the work statement with `Follow this decision of an independent
  reviewer: <the decision>.`
- Mode `retry`: the previous attempt was blocked, and this is how to go on (a decision of an
  independent reviewer, or a person's note when they continued a stopped run):
  `$pick.output.guidance`. Continue the unit with that guidance:
  `mode:return-to-caller Implement unit $pick.output.unit of the plan at $ARTIFACTS_DIR/doc.md following this decision: <the guidance>.`
  Findings still open from earlier rounds, if any: $pick.output.findings

The serious findings this round must settle, whatever the mode (JSON, `id` and `title`; `[]` when
none): $pick.output.serious. A later check report marks one that is still open `OPEN`, without its
severity. When there are any:

- Before changing anything, note `git rev-parse HEAD`. Before returning, read
  `git diff <that commit> HEAD` and answer each of them by its ID in `summary`: the file and change
  that settle it, or why you kept it. Each answer must match the diff: a finding about the code is
  not settled by a test alone, and a commit message names only what its diff contains.
- When one says a test cannot catch the bug, prove the new test the way the reviewer checked it:
  make the same change to the guarded code that the finding describes (such as removing the
  guards), run the test and see it fail for that reason, then restore the code. Say in `summary`
  what you broke and how the test failed; a test you did not see fail that way does not settle
  the finding.

Rules for this pipeline, on top of the skill's own:

- Commit the unit's changes, naming the files. Never commit the plan or anything under the CE
  document folders (`docs/plans/`, `docs/brainstorms/`, `docs/ideation/`).
- Tests come with the code, and the unit ends green: the project's tests pass after it. For a bug,
  write the test that reproduces it first, see it fail, then fix it.
- The plan's conditions of approval (AC-IDs, at the end of the document) bind every unit they
  touch: meet the ones that touch this unit.
- When the project's checks fail, find the cause before changing anything. A failure in a test
  this task did not change, which the change does not cause (it fails the same way on the commit
  the run started from, $INPUTS.base, run the same way), is not this unit's to fix: never change
  that test, its timeouts, its expectations or its skips, and do not work around it. Return
  `status: blocked` with the failing tests and that evidence in `blocker`. The same holds for
  tests of this task: make the code right, never weaken a test to make it pass.
- When a requirement or a settled decision cannot be met as written, do not silently deviate:
  stop and return `status: blocked` with the conflict in `spec_conflict`. Any other blocker goes in
  `blocker`.

Return `status` (`complete`, `blocked` or `failed` as the skill reported), `summary` of what changed,
`blocker` and `spec_conflict` (empty strings when none).
