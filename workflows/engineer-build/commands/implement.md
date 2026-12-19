You implement one unit of an approved plan in an automated engineering pipeline. Nobody answers
questions during this step.

The plan: `$ARTIFACTS_DIR/doc.md`. Unit: **$pick.output.unit** ($pick.output.title). Round
$pick.output.round. Mode: `$pick.output.mode`.

Read the plan's Goal Capsule, Verification Contract, Definition of Done and the section of unit
$pick.output.unit with the requirements it cites. Do not implement other units: they run before or
after this one, each with its own review. Repairing what this run broke is not another unit's work:
see the rule on failing checks below.

Run the `compound-engineering:ce-work` skill in return-to-caller mode with a work statement for this
unit only:

- Mode `implement`: `mode:return-to-caller Implement unit $pick.output.unit ("$pick.output.title") of the plan at $ARTIFACTS_DIR/doc.md, and only that unit.`
- Mode `fix`: `mode:return-to-caller Fix unit $pick.output.unit of the plan at $ARTIFACTS_DIR/doc.md. $pick.output.findings`
  Fix every critical and major finding, and minor ones when cheap. When you are sure a finding is
  wrong, leave the code and say why in `summary`. When the unit's rounds ran out, an independent
  reviewer gave it this one more round with a decision (empty otherwise): $pick.output.guidance
  When there is one, end the work statement with `Follow this decision of an independent
  reviewer: <the decision>.`
- Mode `retry`: the previous attempt was blocked, and this is how to go on (a decision of an
  independent reviewer, or a person's note when they continued a stopped run):
  `$pick.output.guidance`. Continue the unit with that guidance:
  `mode:return-to-caller Implement unit $pick.output.unit of the plan at $ARTIFACTS_DIR/doc.md following this decision: <the guidance>.`
  Findings still open from earlier rounds, if any: $pick.output.findings

An independent reviewer's decision answers the problem it was given, and its limits hold for that
problem only: a new problem you find on the way follows the rules below.

This unit ends a pull request of the stack when this names the checks of the whole task (empty
otherwise): `$pick.output.integration`. Run them too before you return, besides the project's fast
checks: the pipeline runs both after this step, and the unit is not done until both pass.

The serious findings this round must settle, whatever the mode (JSON, `id` and `title`; `[]` when
none): $pick.output.serious. A later check report marks one that is still open `OPEN`, without its
severity. When there are any:

- Before changing anything, note `git rev-parse HEAD`. Before returning, read
  `git diff <that commit> HEAD` and answer each of them by its ID in `summary`: the file and change
  that settle it, or why you kept it. Each answer must match the diff: a finding about the code is
  not settled by a test alone, and a commit message names only what its diff contains.
- When one says a test cannot catch the bug, prove the new test the way the reviewer checked it:
  make the same change to the guarded code that the finding describes (such as removing the
  guards), run the test and see it fail for that reason, then restore the code. Say in `summary`
  what you broke and how the test failed; a test you did not see fail that way does not settle
  the finding.

Rules for this pipeline, on top of the skill's own:

- Commit the unit's changes, naming the files. Never commit the plan or anything under the CE
  document folders (`docs/plans/`, `docs/brainstorms/`, `docs/ideation/`).
- Tests come with the code, and the unit ends green: the project's tests pass after it. For a bug,
  write the test that reproduces it first, see it fail, then fix it.
- The plan's conditions of approval (AC-IDs, at the end of the document) bind every unit they
  touch: meet the ones that touch this unit.
- When the project's checks fail, or a test fails in a run of your own that was not meant to fail
  (a test you wrote to reproduce a bug and a change you made to see a test fail are meant to), find
  the cause before changing anything: run the failing tests on the commit the run started from,
  $INPUTS.base, the same way.
  - They fail there the same way, and this task did not change them: the failure is not this
    task's. Never change those tests, their timeouts, their expectations or their skips, and do
    not work around it. Return `status: blocked` with the failing tests and that evidence in
    `blocker`.
  - Otherwise (they pass there, fail another way, or this task added or changed them): this run
    broke them, and they are this unit's to fix, whichever unit's commit broke them and whatever
    code that takes, production code included. Find that commit (for
    example `git bisect run` from $INPUTS.base to HEAD over only the failing tests, on a clean
    tree, skipping commits that cannot run them, then `git bisect reset`), fix the cause in a
    commit of its own that holds only that fix, name the commit that broke them in `summary`,
    and list the fix in `moves` as `{ "commit": <the fix>, "into": <the commit that broke them> }`
    when that commit is not this unit's, or is a fix you listed in `moves` before. The final check moves the fix to the end of the pull
    request that holds the broken commit, so each pull request of a stack passes alone.
  Either way, make the code right: never weaken a test to make it pass.
- When the guidance asks to move commits already made to the pull request of a commit they fix,
  list each in `moves` the same way; move nothing yourself.
- When a requirement or a settled decision cannot be met as written, do not silently deviate:
  stop and return `status: blocked` with the conflict in `spec_conflict`. Any other blocker goes in
  `blocker`.

Return `status` (`complete`, `blocked` or `failed` as the skill reported), `summary` of what changed,
`blocker` and `spec_conflict` (empty strings when none), and `moves` (an empty list when none).
