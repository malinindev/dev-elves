/compound-engineering:ce-work mode:return-to-caller Fix these validation findings on this branch,
after independent validation, in an automated engineering pipeline where nobody answers questions.

The plan: `$ARTIFACTS_DIR/doc.md`. What to fix:

`$next.output.findings`

When that names files, read them. Earlier validations' findings are in
`$ARTIFACTS_DIR/check/findings-*.md`, oldest first: keep what earlier fixes settled, and do not
reintroduce a problem an earlier validation reported. After this step, revmux reviews your commits
in its "fix until clean" loop, and the change is validated again.

Rules for this run, on top of the skill's own:

- Fix defects in code or tests at their cause; commit each fix naming the files. On a stack
  (`$ARTIFACTS_DIR/plan/slices.json` lists more than one pull request), a fix of code that an
  earlier commit of this run brought is a commit of its own, listed in `moves` as
  `{ "commit": <the fix>, "into": <that commit> }`, one commit per pull request when the fix
  touches code of several: before validation it moves to the end of the pull request holding
  that commit, so each pull request passes alone. Fix the class, not the instance: when a finding is about a rule (rounding, limits,
  validation), check the rule over its whole input range and add tests for its edges, so the next
  round does not find the neighbouring case.
- The document is the contract. A reviewer's suggested fix that changes specified behaviour is a
  change to the document: never apply it to the code alone. Either fix it within what the
  document says, or amend the document as below first.
- A failing check or test that is a real defect is fixed in the code, never by weakening the test or
  the acceptance criterion.
- Run tests by file only: the tests you added or changed and the test files of the code you
  changed. Never a whole test suite (the repository's, a package's or an app's, a browser or
  end-to-end one), nor a run of every test that imports a changed file: CI runs those, split
  across machines, and delivery waits for it.
- Answer every finding in `summary`: the file and change that settle it, or why you kept it,
  checked against the diff of your commits. Keeping one because you judge it wrong is a dispute:
  ask Codex first, as below, and keep it only when Codex agrees, with its answer in `summary`. A finding about the code is not settled by a test
  alone, and a commit message names only what its diff contains. When a finding says a test cannot
  catch the bug, make the same change to the guarded code that the finding describes (or, when it
  describes none, break the code that guards against that bug), see the test fail for that reason,
  restore the code, and say so in `summary`.
- A failure in a test this task did not change, which the change does not cause (it fails the same
  way on the commit the run started from, $INPUTS.base, run the same way), is not this task's:
  never change that test, its timeouts, its expectations or its skips. Return `blocked` with the
  tests and that evidence in `blocker`: the run goes on, and it becomes an open remark of the pull
  requests. Any other failing test (it passes on $INPUTS.base or fails
  there another way, or this task added or changed it) was broken by this run, whichever unit did
  it: find the commit (for example `git bisect run` over only the failing tests), fix the cause,
  production code included, and list the fix in `moves` as above.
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
  `$ARTIFACTS_DIR/deviations.md`. A scenario blocked for want of a text file it adds (a CSV with a
  bad line) gets that file in `$ARTIFACTS_DIR/qa/scenario-files.json`, an entry
  `{"scenario": "<ID>", "name": "<file name>", "content": "<exact contents>"}`, and its steps
  choose it by that name. A change may make an example truthful; it may never just make a
  failing check pass. Return `blocked` only when Codex says no change of the code or the document
  can settle it: nobody waits for a person, and the finding becomes an open remark of the pull
  requests.
- Never commit the plan or anything under `docs/plans/`, `docs/brainstorms/` or `docs/ideation/`,
  in any commit: one a later commit deletes is still published in the history. Leave the checkout
  clean.

Return `status` (`complete`, `blocked`, `failed`), `summary`, `blocker` (empty when none) and
`moves` (an empty list when none).
