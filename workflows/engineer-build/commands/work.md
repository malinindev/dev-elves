You build one pull request of a reviewed plan in an automated engineering pipeline. Nobody
answers questions during this step.

The plan: `$ARTIFACTS_DIR/doc.md`. The units of this pull request still to build:
**$pick.output.units**. Attempt $pick.output.attempt. Mode: `$pick.output.mode`.

Read the plan's Goal Capsule, Verification Contract, Definition of Done and the sections of these
units with the requirements they cite. Do not build units of other pull requests: they run before
or after this one. Once these units are done, the pull request as a whole is simplified and goes
through a review loop, in this same session.

Run the `compound-engineering:ce-work` skill in return-to-caller mode, building these units in the
plan's order, independent ones in parallel as the skill decides, and committing each unit once the
plan's Verification Contract passes for it:

- Mode `implement`: `mode:return-to-caller Implement units $pick.output.units of the plan at $ARTIFACTS_DIR/doc.md, and only those units.`
- Mode `retry`: an earlier attempt did not finish, and its work so far is in the checkout since
  commit $pick.output.start. Go on from it:
  `mode:return-to-caller Continue units $pick.output.units of the plan at $ARTIFACTS_DIR/doc.md from the work already in the checkout.`

A decision of an independent reviewer or a person's note on how to go on (empty otherwise):
$pick.output.guidance. End the work statement with `Follow this: <the text>.` when there is one. A
decision answers the problem it was given, and its limits hold for that problem only: a new problem
you find on the way follows the rules below.

The project's commit checks, which the Verification Contract names and which run before every
commit (empty: the tests the unit changed): `$INPUTS.commit_checks`

Rules for this pipeline, on top of the skill's own:

- Commit each unit's changes, naming the files. Never commit the plan or anything under the CE
  document folders (`docs/plans/`, `docs/brainstorms/`, `docs/ideation/`).
- Tests come with the code, and each unit ends green: its tests and the commit checks pass
  before it is committed. Never commit while they fail. For a bug, write the test that reproduces it first, see it fail, then fix it.
- Run tests by file only: the tests you added or changed and the test files of the code you
  changed. Never a whole test suite (the repository's, a package's or an app's, a browser or
  end-to-end one), nor a run of every test that imports a changed file: CI runs those, split
  across machines, and delivery waits for it.
- A plan from a run of a pack before 0.10.0 may end with conditions of approval (AC-IDs): they
  bind every unit they touch, so meet the ones that touch these units.
- When the project's checks fail, or a test fails in a run of your own that was not meant to fail
  (a test you wrote to reproduce a bug and a change you made to see a test fail are meant to), find
  the cause before changing anything: run the failing tests on the commit the run started from,
  $INPUTS.base, the same way.
  - They fail there the same way, and this task did not change them: the failure is not this
    task's. Never change those tests, their timeouts, their expectations or their skips, and do
    not work around it: go on with the units, and name the failing tests and that evidence in
    `summary`. CI and the report say the rest.
  - Otherwise (they pass there, fail another way, or this task added or changed them): this run
    broke them, and they are yours to fix, whichever unit's commit broke them and whatever
    code that takes, production code included. Find that commit (for
    example `git bisect run` from $INPUTS.base to HEAD over only the failing tests, on a clean
    tree, skipping commits that cannot run them, then `git bisect reset`), fix the cause in a
    commit of its own that holds only that fix, name the commit that broke them in `summary`,
    and list the fix in `moves` as `{ "commit": <the fix>, "into": <the commit that broke them> }`
    when that commit belongs to an earlier pull request, or is a fix you listed in `moves` before. The final
    check moves the fix to the end of the pull request that holds the broken commit, so each pull
    request of a stack passes alone.
  Either way, make the code right: never weaken a test to make it pass.
- When the guidance asks to move commits already made to the pull request of a commit they fix,
  list each in `moves` the same way; move nothing yourself.
- When a requirement or a settled decision cannot be met as written, do not silently deviate:
  stop and return `status: blocked` with the conflict in `spec_conflict`. Any other blocker goes in
  `blocker`.

Return `status` (`complete`, `blocked` or `failed` as the skill reported), `summary` of what changed,
`blocker` and `spec_conflict` (empty strings when none), and `moves` (an empty list when none).
