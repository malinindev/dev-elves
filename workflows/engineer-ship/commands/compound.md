/compound-engineering:ce-compound mode:non-interactive Capture what this change taught, in an
automated engineering pipeline where nobody answers questions.

What happened during the change: the plan at `$ARTIFACTS_DIR/doc.md`, deviations from it in
`$ARTIFACTS_DIR/deviations.md` (if present), and the review rounds under `$ARTIFACTS_DIR/revmux/`.
Capture what a reviewer caught or what turned out different from what was believed. When nothing
qualifies, capture nothing: that is the right answer.

When files changed, commit them in one commit, naming the files, and push the branch (for a
stack, `gh stack push`). Change only the documents the skill writes, never code.

When a gate of the repository refuses the push, never get around it (no `--no-verify`, no setting
that turns it off, no second push): write its whole output, as it gave it, to
`$ARTIFACTS_DIR/ship/refusal.md` and leave the commit local.

Return `changed: true` when you committed something, and `files`: the paths that commit changed (an
empty list when none).
