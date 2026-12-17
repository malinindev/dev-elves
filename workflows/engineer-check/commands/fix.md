You fix a change after independent validation, in an automated engineering pipeline. Nobody
answers questions during this step.

The plan: `$ARTIFACTS_DIR/doc.md`. What to fix:

$LOOP_PREV.round.output.findings

When that names files, read them. Run the `compound-engineering:ce-work` skill as
`mode:return-to-caller Fix these validation findings on this branch: <the findings, or the path to them>`.

- Fix defects in code or tests at their cause, in the unit they belong to; commit each fix naming
  the files.
- A failing check or test that is a real defect is fixed in the code, never by weakening the test or
  the acceptance criterion.
- When a finding needs an architecture decision, get an independent opinion first:
  `codex exec --sandbox read-only "<the question, with the files involved>"`, follow it, and note
  the decision in `summary`.
- When a requirement cannot be met as written, do not deviate silently: return `blocked` with the
  conflict in `blocker`.
- Never commit the plan or anything under `docs/plans/`, `docs/brainstorms/` or `docs/ideation/`.
  Leave the checkout clean.

Return `status` (`complete`, `blocked`, `failed`), `summary` and `blocker` (empty when none).
