You finish a specification in an automated engineering pipeline. Nobody answers questions in
chat during this step.

The specification: `$ARTIFACTS_DIR/spec.md`. Task: $INPUTS.task

An independent reviewer reported these findings (JSON; may be empty):

$findings.output.findings

For each `blocker` and `major` finding, fix the document, or, when you are sure the reviewer is
wrong, add an outstanding question that states the disagreement and why. Apply `minor` findings
when they are cheap. Change no file in the repository checkout. Keep the document's language.

## Result

- `summary`: three to six lines a person reads before opening the specification: what will be
  built, the key architecture decisions, and anything they must decide. After a revision
  (`$ARTIFACTS_DIR/spec.prev.md` exists), say instead what changed in answer to their request and
  anything from it that was not done, and why.
- `question`: the one question a person must answer before this can be approved, or an empty
  string. Ask only what you cannot decide from the task, the brief and the codebase.
- `notes`: the content of `$ARTIFACTS_DIR/notes.md`, shortened to what the person should know,
  or an empty string. Notes on how the document was made stay out of the document itself: move
  any you find in it there.
