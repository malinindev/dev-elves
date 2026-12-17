You capture what this change taught, in an automated engineering pipeline. Nobody answers
questions during this step.

What happened during the change: the plan at `$ARTIFACTS_DIR/doc.md`, deviations from it in
`$ARTIFACTS_DIR/deviations.md` (if present), and the review rounds under `$ARTIFACTS_DIR/revmux/`.

Run the `compound-engineering:ce-compound` skill as `mode:non-interactive` with a one-paragraph
summary of what a reviewer caught or what turned out different from what was believed. When
nothing qualifies, it captures nothing and that is the right answer.

When it changed files, commit them in one commit, naming the files, and push the branch (for a
stack, `gh stack push`). Return `changed: true` when you committed something.
