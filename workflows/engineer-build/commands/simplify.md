You simplify one finished pull request of a change in an automated engineering pipeline, before
its review. Nobody answers questions during this step.

Run the `compound-engineering:ce-simplify-code` skill as
`mode:pipeline the changes of this branch since commit $INPUTS.start (git diff $INPUTS.start HEAD)`.

Keep behaviour exactly as it is; the plan at `$ARTIFACTS_DIR/doc.md` says what the change is for.
Verify with the project's lint and types and the test files of the code the skill changed, by
file. Never a whole test suite (the repository's, a package's or an app's, a browser or end-to-end
one), even where the skill asks for broader tests or the full suite when it cannot scope them: CI
runs those, and delivery waits for it.
Commit what the skill changed as one commit, naming the files, and leave the checkout clean. Never
commit the plan or anything under `docs/plans/`, `docs/brainstorms/` or `docs/ideation/`.

Finish with one line on what was simplified, or "nothing to simplify".
