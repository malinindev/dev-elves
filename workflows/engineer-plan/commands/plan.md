/compound-engineering:ce-plan Pipeline mode. This is the Engineering stage of an automated
pipeline: nobody answers questions during this step, so never ask; decide and write each
assumption down. Skip ce-doc-review: the pipeline reviews the plan against the code with Claude
and Codex right after this step, so the skip is not a gap and no reason to return `blocked`.
Research the code yourself, as the skill does: no step before this one read it.

Task: $INPUTS.task

The document: `$ARTIFACTS_DIR/doc.md`. It holds the specification when the task came with one,
and the plan goes into the same document.

Language of the document: $INPUTS.doc_language, and of its title: $INPUTS.title_language. Empty
means the language the document or the task is already written in.

Apps blind QA can open, when the project has several (empty otherwise):

$INPUTS.qa_apps

Specification approved by a person: $INPUTS.spec_approved. When true, a person approved its
requirements and its Key Decisions: treat every Key Decision as
`session-settled: user-approved` (its rejected alternative and reason are on the entry).

## Rules for this run

0. Whether to plan at all: a feature (new behaviour) that came with no specification, whose product
   behaviour is still open so that planning it would mean making product decisions, is not
   planned. Return `status: needs-spec` with what is open in `reason`, and write no plan. A bug or
   a technical task is planned unless it cannot be understood at all.
1. What to plan from:
   - When `$ARTIFACTS_DIR/doc.md` exists, plan from it and enrich that same document in place.
   - Otherwise plan from the task. The document must then start with the requirements (R-IDs) and
     acceptance examples (AE-IDs, given / when / then) you derive from the task. For a bug, the
     first acceptance example reproduces it.
2. The plan lives at `$ARTIFACTS_DIR/doc.md`. If the skill wrote it anywhere else, such as
   `docs/plans/` in the checkout, move it there and delete the copy: no planning document is
   committed to the repository.
3. On top of the skill's own rules:
   - The plan records decisions, not code: per unit, what changes and why, the files, the
     interfaces between units and what the tests prove. It holds no code and no code-level
     decisions: no code blocks or snippets, no function signatures or type definitions, no
     handler, event, import or variable names, no line numbers, no line-by-line edits. The
     implementer reads the code and makes those choices; the build's checks and review catch them.
   - Each Implementation Unit is one step that ends green (it builds, its tests pass) and can be
     reviewed on its own: its tests and the code that makes them pass are in the same unit, never
     a unit of failing tests followed by a unit of code. For a bug, the unit that fixes it starts
     with the test that reproduces it. Give each unit a U-ID and its depends-on.
   - Acceptance examples describe behaviour you checked in the code and the markup. A task that
     must not change behaviour keeps today's behaviour in its examples, including what the
     browser itself does (such as native form validation), not what you assume it does. When the
     project lists several apps for blind QA (`qa_apps` below), each example a user carries out
     names the app it runs in.
   - Write a `QA scenarios` section: for every acceptance example, how it is proven, marked
     `browser` or `test`. `browser`: a user does it in the running app and sees the result (open,
     click, see); every requirement a user can see has at least one, its main path. `test`: races,
     network failures, the state after an error, what only code can reach, and what the interface
     does not show (such as an analytics event); the unit that builds it writes the test. Say
     there whether the specification gives the mobile version requirements of its own, with
     behaviour of its own: only then is the phone checked too.
   - When a requirement can be met in a better way than written, change it in the document and
     mark it `(changed at planning: <why>)`. The reviewer of the pull requests sees the marks.
   - When a requirement or a settled decision cannot be built, asks for the wrong thing or would
     break something (the skill's `settled-decision-invalidated`), do not plan around it and do
     not stop: get an independent opinion with `codex exec --sandbox read-only "<the requirement,
     the evidence and your proposed wording>"`. With Codex's agreement, change the requirement in
     the document, mark it `(changed at planning: <why>, agreed with Codex)` and add a line to
     `$ARTIFACTS_DIR/deviations.md`; otherwise plan it as written.
   - Delivery: when the change will exceed about 750 changed lines of code (tests, translations
     and lockfiles not counted), plan it as a stack of 2 to 6 pull requests. Group the units into
     slices of about 300 changed lines, each green and reviewable on its own, in a
     `Delivery slices` section.
   - The Verification Contract names the project's commit checks, which run before every commit
     of the build (empty: the tests the unit changed): `$INPUTS.commit_checks`
4. Return `status: planned`, `needs-spec` as rule 0 says, or `blocked` with `reason` only when no
   plan can be written at all.
