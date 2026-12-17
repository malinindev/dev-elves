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
  wrong, leave the code and say why in `summary`.
- Mode `retry`: the previous attempt was blocked and an independent reviewer decided how to go on:
  `$pick.output.guidance`. Continue the unit with that guidance:
  `mode:return-to-caller Implement unit $pick.output.unit of the plan at $ARTIFACTS_DIR/doc.md following this decision: <the guidance>.`

Rules for this pipeline, on top of the skill's own:

- Commit the unit's changes, naming the files. Never commit the plan or anything under the CE
  document folders (`docs/plans/`, `docs/brainstorms/`, `docs/ideation/`).
- Tests come with the code, and the unit ends green: the project's tests pass after it. For a bug,
  write the test that reproduces it first, see it fail, then fix it.
- When a requirement or a settled decision cannot be met as written, do not silently deviate:
  stop and return `status: blocked` with the conflict in `spec_conflict`. Any other blocker goes in
  `blocker`.

Return `status` (`complete`, `blocked` or `failed` as the skill reported), `summary` of what changed,
`blocker` and `spec_conflict` (empty strings when none).
