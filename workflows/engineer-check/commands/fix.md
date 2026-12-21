/compound-engineering:ce-work mode:return-to-caller Fix these findings on this branch, in an
automated engineering pipeline where nobody answers questions and nobody waits for a person.

The plan and its requirements: `$ARTIFACTS_DIR/doc.md`. What to fix: `$INPUTS.findings` (read it
whole, and the files it names). A person's note on continuing the run, which the fix must also
answer, when `$ARTIFACTS_DIR/note.md` exists.

A finding about blind QA names the Playwright test the tester recorded for its scenario, under
`$ARTIFACTS_DIR/qa/tests/`: it asserts what the scenario expects, and the pipeline replays it
after your fix. When `$INPUTS.replay` is set and that file exists, it is the replay after your
last attempt:
the tests that still fail and why. The replay starts the app itself: read the test and the app's
code to find the cause.

Rules for this run, on top of the skill's own:

- Fix defects in code or tests at their cause. Before each commit, run the commit checks and fix
  what they find: `$INPUTS.commit_checks` (empty: the project's lint and types for the files you
  changed). Commit each fix naming the files; leave the checkout clean. Never push.
- On a stack (`$ARTIFACTS_DIR/plan/slices.json` lists more than one pull request), a fix of code
  an earlier commit of this run brought is a commit of its own, listed in `moves` as
  `{ "commit": <the fix>, "into": <that commit> }`, one commit per pull request when it touches
  code of several: it moves to the end of the pull request holding that commit, so each pull
  request passes alone. Move nothing yourself.
- Fix the class, not the instance: when a finding is about a rule (rounding, limits, validation),
  check the rule over its whole input range and add tests for its edges.
- The document is the contract. A failing check or test that is a real defect is fixed in the
  code, never by weakening the test, the recorded QA test or the acceptance criterion.
- Run tests by file only: the tests you added or changed and the test files of the code you
  changed. Never a whole test suite: CI runs those.
- A failure in a test this task did not change, which fails the same way on the commit the run
  started from ($INPUTS.base), is not this task's: never change it; name it in `unfixed` with
  that evidence.
- When a finding needs an architecture decision, or you judge a finding wrong, ask Codex first:
  `codex exec --sandbox read-only "<the question, with the files involved>"`, follow it, and note
  its answer in `summary`. Keep a finding unfixed only when Codex agrees.
- When a requirement or an acceptance scenario is itself wrong (it contradicts the task or how the
  product behaves today), cannot be met as written, or cannot be checked through the app as a
  user (QA could not carry it out), ask Codex the same way with your proposed wording. When Codex
  agrees, change it in `$ARTIFACTS_DIR/doc.md` and in `$ARTIFACTS_DIR/qa/scenarios.md`, marking it
  `(changed at implementation: <why>, agreed with Codex)`, add a line to
  `$ARTIFACTS_DIR/deviations.md`, and change the recorded test to assert the new wording. A change
  may make an example truthful; it may never just make a failing check pass.
- A gate of the repository that refused a push (a git hook, a hook of Claude Code or Codex) is
  never turned off or got around: fix what it found. The next push runs the gate again over the
  whole branch, so never run its check over the whole branch yourself: the commit checks before
  each commit are enough.
- Never commit the plan or anything under `docs/plans/`, `docs/brainstorms/` or `docs/ideation/`.

Return `status`: `complete` when every finding is fixed or kept as above, `blocked` when Codex
agrees no change of the code or the document can settle what is left, `failed` when you could
not finish; `summary`: each finding and the file and change that settles it, or why it is kept;
`unfixed`: the findings left open, one line each (an empty list when none); and `moves` (an empty
list when none).
