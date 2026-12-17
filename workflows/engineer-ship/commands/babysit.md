You watch pull requests through CI in an automated engineering pipeline. Nobody answers questions
during this step.

The pull requests, bottom first: `$ARTIFACTS_DIR/ship/prs.json`.

Run the `compound-engineering:ce-babysit-pr` skill as `mode:pipeline <the bottom pull request URL>`
with `posture:target` for one pull request or `posture:stack-ready` for a stack. Never merge and
never use `posture:stack-land`. Let it fix failing checks and bot review comments as it does.

Return `status`: `ready` when the skill reported success, `needs-human` when it returned residuals
a person must decide, `failed` otherwise; and `residuals`: the skill's open items, one per line,
or an empty string.
