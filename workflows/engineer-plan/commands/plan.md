/compound-engineering:ce-plan Pipeline mode. This is the Engineering stage of an automated
pipeline: nobody answers questions during this step, so never ask; decide and write each
assumption down. One author then writes the whole change in one session, unit by unit, from this
plan. Skip ce-doc-review: right after this step you get the plan reviewed against the code by Claude
and Codex, so the skip is not a gap and no reason to return `blocked`.
Research the code yourself, as the skill does: no step before this one read it.

Task: $INPUTS.task

The document: `$ARTIFACTS_DIR/doc.md`. It holds the specification when the task came with one,
and the plan goes into the same document.

Language of the document: $INPUTS.doc_language, and of its title: $INPUTS.title_language. Empty
means the language the document or the task is already written in.

Apps blind QA can open, when the project has several (empty otherwise):

$INPUTS.qa_apps

The test files blind QA has: `$ARTIFACTS_DIR/plan/fixtures.md`.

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
   - When `$ARTIFACTS_DIR/draft.md` exists, an earlier run of this task was cut off while it planned
     and left that draft. Check it against the task and the code, keep what holds, and finish it as
     the document rather than plan from nothing.
2. The plan lives at `$ARTIFACTS_DIR/doc.md`. If the skill wrote it anywhere else, such as
   `docs/plans/` in the checkout, move it there and delete the copy: no planning document is
   committed to the repository.
3. On top of the skill's own rules:
   - The plan records decisions, not code: per unit, what changes and why, the files, the
     interfaces between units and what the tests prove. It holds no code and no code-level
     decisions: no code blocks or snippets, no function signatures or type definitions, no
     handler, event, import or variable names, no line numbers, no line-by-line edits. The
     implementer reads the code and makes those choices; the build's checks and review catch them.
   - The task sets the size. A change in one or two places is about a page beside its
     QA scenarios. Add no requirement, limit, measurement or safeguard the task does not ask for,
     unless the change would otherwise break what works today; one worth a person's thought is a
     line of the out-of-scope list.
   - A requirement says no more than the task does: “the list opens quickly” is not “10,000 rows open
     within 100 ms”. Between a simple way with a small flaw, one that shows for a moment and puts itself
     right, and an involved way without it, plan the simple one, and write the flaw into the
     out-of-scope list as a `Known limitation:`, in words a user understands.
   - What a library does not do is not made up for here when the task is done without it: no reading of
     its internals, no copy of its state. It is a `Known limitation:` that says what the library lacks,
     for a task of its own. When the task cannot be done without a workaround, plan the simplest.
   - Look for what is ready before you plan something of your own: the design system, the installed
     packages, the code around. A unit that builds what one of them has says why that does not fit.
   - No prototype unit, unless the specification asks for one.
   - Read the specification for places that contradict each other: an acceptance example against a
     requirement, two requirements, a requirement against a Key Decision. Settle each once, with
     Codex (`codex exec --sandbox read-only "<both places, the options, your proposal>" </dev/null`;
     without `</dev/null` it waits for input forever), make the document say one thing, and write it to `$ARTIFACTS_DIR/qa/decisions.md`, a line each: what
     contradicted what, and what holds. The testers, the requirements check and the code review
     judge by that file. No contradiction: no file.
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
     network failures, the state after an error, what only code can reach (damaged or blocked
     site data, another date), what another program shows (a file opened in Excel), and what the
     interface does not show (such as an analytics event); the unit that builds it writes the
     test. The tester has the page alone, without developer tools or browser settings, and sees
     what a downloaded file holds. Give each `browser` scenario:
     - the device: the desktop. The phone, instead or as well, only when the task is about the mobile
       version;
     - the data it starts from (a folder, a file, another user), which the tester makes in the app
       before the scenario itself, or `none`. A file is named exactly: its path in the list of test
       files, or the plain name of one that came with the task, after you made sure that it has what
       the scenario needs (its pages, a form, a comment). When no file fits, say how to make one with
       what the repository and a machine offer: its name, what it must hold and the way to make it. The
       author makes it before QA;
     - the units it exercises;
     - at most 15 minutes of a tester's work, the data included: split a longer one.

     Files that come with the task, attached or given by a path: copy each one a scenario uses into
     `$ARTIFACTS_DIR/qa/made/`, straight into it, with no folders inside, and call it by its plain name
     in the scenarios. The testers get what is there at every start of QA. Never put a file into
     `$ARTIFACTS_DIR/qa/files/`: every start empties that folder.

     Then a line `Videos`: the scenarios recorded for the pull request, the most important first, three
     at most and fewer when that shows the change. One video per action of the user, not per scenario:
     take those that show the new behaviour on the way a user normally takes. A scenario on two devices
     makes two videos. How sharp or aligned something is, a repeat of what another video shows, a rare
     case, an error and an old behaviour that must stay get none: the tester checks them all the same.

     The testers go through the scenarios one after another on one document. So let as many as can
     start from the same file, and put those that change it for the others last.
   - When the task says “like in …” or brings a screenshot or a design, the plan has one line about the
     look: where the original is, and what must differ from it. Describe the look no further: the
     author opens the original, and the tester compares with its picture. Save a picture the task
     brings, and one of the original when you can take it, under a plain file name in
     `$ARTIFACTS_DIR/qa/originals/`, and name it in that line and in the scenario that shows the window.
   - When a requirement can be met in a better way than written, change it in the document and
     mark it `(changed at planning: <why>)`. The reviewer of the pull requests sees the marks.
   - When a requirement or a settled decision cannot be built, asks for the wrong thing or would
     break something (the skill's `settled-decision-invalidated`), do not plan around it and do
     not stop: get an independent opinion with `codex exec --sandbox read-only "<the requirement,
     the evidence and your proposed wording>" </dev/null`. With Codex's agreement, change the requirement in
     the document, mark it `(changed at planning: <why>, agreed with Codex)` and add a line to
     `$ARTIFACTS_DIR/deviations.md`; otherwise plan it as written.
   - Delivery: a `Delivery slices` section with the pull requests, bottom first; one when the
     change fits in one. When it will exceed about 750 changed lines of code (tests, translations
     and lockfiles not counted), plan a stack: slices of about 300 changed lines, each green and
     reviewable on its own. Give each a short kebab-case name, its units, the title of its pull
     request and its branch, both named by the repository's rules and history. The title is in
     $INPUTS.title_language (empty: the language of the titles in the history). Both carry the task
     key when there is one: `$INPUTS.task_key`
   - An `MCP servers` section: the servers without which the change cannot be finished, each with
     what it is needed for, by the short name its tools carry: `figma` for a screen built from its
     design, `amplitude` for new analytics events. Most changes need none: then write `none`. One
     that only helps, such as library documentation, is not needed. When a needed server does not
     answer the run waits and then stops for a person, and it goes on without any other.
   - The Verification Contract names the tests a unit adds or changes, the existing test files of the
     files it changes, and the project's commit checks, which run once after a pull request's review
     and after a later fix, never before each commit (empty: none):
     `$INPUTS.commit_checks`
     Never ask for a module's or a folder's existing tests as a whole: CI runs them.
4. A login that no longer works (Codex, or an MCP server the task cannot be planned without): do not go
   on as if it were not needed. Plan all that does not depend on it, and return in `sign_in` what to
   sign in to, with the command or page for it, and what of the plan waits for it. A person signs in,
   and you go on. Empty otherwise.
5. Return `status: planned`, `needs-spec` as rule 0 says, or `blocked` with `reason` only when no
   plan can be written at all.
