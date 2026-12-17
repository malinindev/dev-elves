Run the `compound-engineering:ce-doc-review` skill as
`mode:non-interactive $ARTIFACTS_DIR/spec.md`.

This is an automated pipeline step and nobody answers questions. Let the skill apply the fixes it
applies in non-interactive mode and record what it leaves open in the document. Change no file in
the repository checkout.

Finish with the counts the review reported and one line for each item it left open.
