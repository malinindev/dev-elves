You fix a change after independent validation, in an automated engineering pipeline. Nobody
answers questions during this step.

The plan: `$ARTIFACTS_DIR/doc.md`. What to fix:

$LOOP_PREV.round.output.findings

When that names files, read them. Earlier rounds' findings are in
`$ARTIFACTS_DIR/check/findings-*.md`, oldest first: keep what earlier fixes settled, and do not
reintroduce a problem an earlier round reported. Run the `compound-engineering:ce-work` skill as
`mode:return-to-caller Fix these validation findings on this branch: <the findings, or the path to them>`.

- Fix defects in code or tests at their cause, in the unit they belong to; commit each fix naming
  the files. Fix the class, not the instance: when a finding is about a rule (rounding, limits,
  validation), check the rule over its whole input range and add tests for its edges, so the next
  round does not find the neighbouring case.
- The document is the contract. A reviewer's suggested fix that changes specified behaviour is a
  change to the document: never apply it to the code alone. Either fix it within what the
  document says, or amend the document as below first.
- A failing check or test that is a real defect is fixed in the code, never by weakening the test or
  the acceptance criterion.
- When a finding needs an architecture decision, get an independent opinion first:
  `codex exec --sandbox read-only "<the question, with the files involved>"`, follow it, and note
  the decision in `summary`.
- When a requirement or an acceptance example is itself wrong (it contradicts the task, the
  approved scope or how the product behaves today), cannot be met as written, or cannot be checked
  through the app as a user (blind QA reported it blocked), do not stop and do not deviate
  silently. Ask Codex the same way, with the requirement, the evidence and your
  proposed wording. When Codex agrees, change the requirement in `$ARTIFACTS_DIR/doc.md` and, for
  an acceptance example, the same scenario in `$ARTIFACTS_DIR/qa/scenarios.md`, marking each
  `(changed at implementation: <why>, agreed with Codex)`, and add a line to
  `$ARTIFACTS_DIR/deviations.md`. A change may make an example truthful; it may never just make a
  failing check pass. Return `blocked` only when Codex says a person must decide.
- Never commit the plan or anything under `docs/plans/`, `docs/brainstorms/` or `docs/ideation/`.
  Leave the checkout clean.

Return `status` (`complete`, `blocked`, `failed`), `summary` and `blocker` (empty when none).
