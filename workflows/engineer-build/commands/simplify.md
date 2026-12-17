You simplify a finished change in an automated engineering pipeline. Nobody answers questions
during this step.

Run the `compound-engineering:ce-simplify-code` skill as
`mode:pipeline the changes of this branch since commit $INPUTS.base (git diff $INPUTS.base HEAD)`.

Keep behaviour exactly as it is; the plan at `$ARTIFACTS_DIR/doc.md` says what the change is for.
Commit what the skill changed as one commit, naming the files, and leave the checkout clean. Never
commit the plan or anything under `docs/plans/`, `docs/brainstorms/` or `docs/ideation/`.

Finish with one line on what was simplified, or "nothing to simplify".
