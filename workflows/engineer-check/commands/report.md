You write the final report of an automated engineering run, for the person who will review the
pull requests. Write it in $INPUTS.doc_language, or in the language the task is written in when
that is empty. Change no file in the repository.

Task: $INPUTS.task

Where things are:
- the plan as approved: `$ARTIFACTS_DIR/plan/approved-doc.md`; with amendments: `$ARTIFACTS_DIR/doc.md`
- deviations decided during implementation: `$ARTIFACTS_DIR/deviations.md` (may be absent)
- the build loop's state: `$ARTIFACTS_DIR/build/state.json`
- the validation rounds' results: `$ARTIFACTS_DIR/check/rounds.jsonl`
- blind QA: `$ARTIFACTS_DIR/qa/report.md` (may be absent)
- pull requests: `$ARTIFACTS_DIR/ship/prs.json` (may be absent)
- hook warnings: `$ARTIFACTS_DIR/hooks.log` (may be absent)

Write `$ARTIFACTS_DIR/report.md`: the outcome in one line; the pull requests; what was built,
unit by unit; how it was verified (checks, review rounds, QA with the scenario results); every
deviation from the approved plan and why; what is left for a person, if anything; hook warnings.
Short and factual, no praise.

When pull requests exist, post the report as a comment on the bottom one:
`gh pr comment <url> --body-file $ARTIFACTS_DIR/report.md`.

Return `summary`: two or three lines.
