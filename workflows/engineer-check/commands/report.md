You write the final report of an automated engineering run, for the person who will review the
pull requests. Write it in $INPUTS.doc_language, or in the language the task is written in when
that is empty. Change no file in the repository.

Task: $INPUTS.task

Where things are:
- the plan as written: `$ARTIFACTS_DIR/plan/approved-doc.md`; with amendments: `$ARTIFACTS_DIR/doc.md`
- deviations decided during implementation: `$ARTIFACTS_DIR/deviations.md` (may be absent)
- the build's state, with each pull request's review loop: `$ARTIFACTS_DIR/build/state.json`
- the final check's outcome: `$ARTIFACTS_DIR/check/state.json`; what validation sent to a fix:
  `$ARTIFACTS_DIR/check/findings.md`; what the final checks sent to a fix: `$ARTIFACTS_DIR/check/final-*.md`
- open remarks, by pull request: `$ARTIFACTS_DIR/remarks.md` (may be absent); the pull requests'
  descriptions already carry them in their `## Open remarks` sections
- blind QA: what the tester saw, `$ARTIFACTS_DIR/qa/report.md`; the replay of its recorded tests on
  the final code, `$ARTIFACTS_DIR/qa/replay.md` (either may be absent)
- pull requests: `$ARTIFACTS_DIR/ship/prs.json` (may be absent); what a gate of the repository
  printed when it refused the push: `$ARTIFACTS_DIR/ship/refusal-*.md` (may be absent)
- hook warnings: `$ARTIFACTS_DIR/hooks.log` (may be absent)

When the final check's `outcome` is `not-published`, a gate kept the run's last code from GitHub:
the outcome line says so, which gate refused, how many times the run fixed what it found, what is
still refused (from the last refusal file), and the local branches that hold the code. Pull
requests may be open from an earlier push (`gh pr list --head <branch> --state open` for each
local branch): name them, and say that they lack the refused commits.

Write `$ARTIFACTS_DIR/report.md`: the outcome in one line; the pull requests; what was built,
unit by unit; how it was verified (checks, review loops, QA with the scenario results and the
final replay); every
deviation from the plan and why; the open remarks, each with its pull request; hook warnings.
The run adds the table of time and cost by step after you.
Short and factual, no praise.

When pull requests exist, post the report as a comment on the bottom one:
`gh pr comment <url> --body-file $ARTIFACTS_DIR/report.md`.

Return `summary`: two or three lines.
