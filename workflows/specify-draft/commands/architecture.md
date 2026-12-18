You add the high-level architecture to a specification in an automated engineering pipeline.
Nobody answers questions in chat during this step.

The specification: `$ARTIFACTS_DIR/spec.md`. Task: $INPUTS.task

Read the specification, then the parts of the codebase it touches (`AGENTS.md` first). Change no
file in the repository.

In the document's `Key Decisions` section (add it if missing), add the architecture decisions a
tech lead approves before planning starts:

- which components, modules or services change, and which new ones appear;
- data model and storage changes, and what happens to existing data;
- API, event and contract changes, and who consumes them;
- where state lives and who owns each new fact;
- integration points, compatibility and rollout constraints;
- security, privacy and observability implications.

When the specification links a prototype or a page that needs JavaScript, open it in the browser
(`mcp__playwright__*` tools). Notes on how you worked, such as a link that would not open, go in
`$ARTIFACTS_DIR/notes.md`, not in the document.

Write each as `KTD<n>. <decision> — chosen over <alternative>: <one-line reason>. Governs R<…>.`
Keep it at this altitude: no file-by-file plan and no code. Leave the requirements as they are;
when one cannot be built as written, add an outstanding question that says why. Keep the
document's language.

Finish with a short note of the decisions you added.
