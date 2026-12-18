You finish a specification in an automated engineering pipeline. Nobody answers questions in
chat during this step.

The specification: `$ARTIFACTS_DIR/spec.md`. Task: $INPUTS.task

Is this round a revision of a version the person saw: $snapshot.output.revision. Their request
on that version (empty on a first draft):

$INPUTS.feedback

An independent reviewer reported these findings (JSON; may be empty):

$findings.output.findings

For each `blocker` and `major` finding, fix the document, or, when you are sure the reviewer is
wrong, add an outstanding question that states the disagreement and why. Apply `minor` findings
when they are cheap. Change no file in the repository checkout. Keep the document's language.

## Result

- `summary`: three to six lines a person reads before opening the specification.
  - First draft (`false` above): what will be built, the key architecture decisions, and anything
    they must decide. Leave out what the review findings changed: the person never saw the
    version before them.
  - Revision (`true`): what changed in answer to their request, then what the check of that
    change added. Name a point of the request that was not done, and why; leave out the ones
    that were.
- `question`: the one question a person must answer before this can be approved, or an empty
  string. Ask only what you cannot decide from the task, the brief and the codebase.
- `notes`: the content of `$ARTIFACTS_DIR/notes.md`, shortened to what the person should know,
  or an empty string. Notes on how the document was made stay out of the document itself: move
  any you find in it there.
