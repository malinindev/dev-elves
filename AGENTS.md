# Working on dev-elves

An Archon 0.21 workflow pack (`workflows/`) plus the skills that launch it (`skills/`) and take a task
to a reviewed pull request, one that reviews a change in the chat, one that checks a pull request in the browser,
and two for a pull request that is open already. The README (Russian) is the pack's only documentation, one
file: do not split it into `docs/`. Its four diagrams (the whole pack, how a command reaches a skill, the
stages, Engineering) explain the pack and stay. Keep text and diagrams true when behaviour changes, in
plain words, and put no history of versions, no runs and no times there.

## Principles

- Ready-made tools first. Compound Engineering skills write the specification and the plan; revmux
  does reviews, and its skill's own rules for "fix until clean" decide when one ends; Playwright's
  MCP server is QA's browser and records its videos, process-compose runs the apps for it; Archon runs, pauses, retries and stores. Own code only where none of them
  covers a need, and say which need.
- YAML coordinates, scripts compute, agents judge (Archon's rule). A decision a later node
  branches on comes from a structured output or a script, never from parsing prose.
- Nothing from a run is committed to the product repository except the change itself: documents
  live in `$ARTIFACTS_DIR` and in the run's typed result.
- What an agent can edit is not trusted: hooks and `.revmux/` rules are read from the run's start
  commit.
- Engineering needs no person's judgement. What a run cannot settle within its limits becomes an
  open remark of its pull requests (`workflows/.shared/remarks.ts`); a dispute goes to Codex. It asks
  a person three things only: to sign in again when a login has expired (`logins.ts`), never going on
  without it; what to do about an MCP server the work needs that does not answer; and whether to go
  on, 48 hours after the start. It ends `not-published` only when the push
  does not go through; a gate is fixed for, never got around, but for a hook that runs a check the
  owner made advisory and itself lets the same commits through the second time.
- One author writes all the code of a run: the `author` node of `engineer-deliver`, one session kept
  across the loop (`context: same`). Do not add a fixer with a session of its own: it reads the code
  again and knows none of the reasons. The author asks revmux for the review of its own pull request
  and answers it; the pack reads the last report (`review.ts`) and never runs a round. Whoever judges the work (revmux, QA, Codex) never sees the
  author's session.
- `/elf-engineer-lite` is a mode of `engineer`, not a workflow of its own: `lite.ts` lays the task out where
  the plan's files would be, and the journal's `lite` skips QA and the requirements check. Its author
  plans in a few lines in `doc.md` and after each pull request names those still to come (`partDone` in
  `flow.ts`). It is a second node, `author-lite`, because Archon puts no input into `model`; a run uses
  one of the two.
  What a step says of a plan or of QA has to be true in both modes.
- What happens next is a rule, not an agent's choice: `workflows/.shared/flow.ts` is the whole order
  and every limit, a pure function of the journal (`journal.ts`, `$ARTIFACTS_DIR/journal.json`),
  which scripts alone write. `pick` writes a step down before it runs and `record` applies its
  result, so a crash loses one step at most. A new circle gets its limit in `LIMITS` and a row in
  the table "Пределы" of the README.
- A started run can move to a newer version: `skills/_shared/continue-run.ts` starts a run in the
  checkout of the earlier one, and `workflows/.shared/take-over.ts` brings its plan, code, reviews
  and results. So the files of a run are read by later versions: a new field of the journal gets
  its default in `START` (`workflows/.shared/journal.ts`) and whoever reads a journal of another run
  reads it through `current`, a renamed or moved file is read under
  its old name too, and a file that only one run may use goes on the list take-over leaves behind.
- Archon pauses a run on a model's usage limit and goes on after the reset only where `archon serve` or its
  wake job runs. The pack asks for neither: `skills/_shared/follow-run.ts`, with which a skill waits for its run,
  resumes it, without a call of the model, whose limit may be the same one.
- One task, one checkout. `skills/_shared/start-run.ts` starts every run that writes code: in the chat's own git
  worktree when it has one, which Archon takes for its own through a link at the path where it would make one, and
  never deletes, because it did not make it. Otherwise Archon makes a worktree on a branch the script names: one Archon names
  itself it deletes when the run ends. Every edge of the chain says `checkout: ended-run`.
- So a checkout can hold a person's work. A start is refused while something in it is not committed, and nothing
  the pack takes away is lost: `clearAway` (`git-stack.ts`) keeps it under `refs/ew/undone/`. What Archon does
  only in a checkout it makes (the local files, the dependencies, the newest base) is in `.shared/checkout.ts`.
- Archon fails a run that ends on another branch than the one it gave it: every stage notes that one as it begins
  (`beginOnOwnBranch`), and its last step, `leave-checkout`, goes back to it, after the hook of the end.
  `follow-run.ts` then puts the checkout on the branch of the pull request.
- Old files go before each start (`skills/_shared/clean-up.ts`), never by a timer: Archon's own also goes on with
  paused runs, and may have no access to Claude's login. Archon judges a checkout by the branch it gave the run,
  which has no commits here, so work that goes on looks merged to it, also to its server, which deletes every few
  hours. So every stage locks a checkout Archon made for git as it begins. The script takes the lock off once the
  branches the runs noted in the checkout (`noteBranches`) are merged or closed.
- Archon fails a step when a server of its `mcp:` file does not connect. So before every step with
  `mcp:` the script `servers` (`.shared/mcp.ts`) writes the file anew with the servers Claude Code
  reaches now; in `engineer-deliver` `pick` does it. A needed server that is down is waited for, then
  asked about. Archon lets a loop pause only at the end of its body: a stage asks in the block
  `mcp-servers` before its loops, and a loop asks through the pause it ends in, if that fits.
- The pack runs no lint, types or tests of the project: the author runs them once before its review,
  once after it and once after a later fix, and CI checks the published code. Between the rounds of a
  review it runs only the tests of what it changed and the linter on those files.
- A run records three videos at most: one per action of the user, the most important first.
- A tester's browser is Playwright's own MCP server with its own options (`qa-browser.ts`): do not put a
  proxy before it. What it has no option for is in the page of `--init-page` (the sign-in, which the
  tester must not see, and the slow network) and in three tools of the pack (`qa-tools.ts`). A secret of
  `qa_login_test` goes to that server's environment through Archon's `${NAME}`, never to a file.
- A tester's answer is QA's result. After a later change QA checks again what the change touched,
  and only that.
- Everything the pack writes in a pull request is in English, short, and about the finished code.
- `/elf-review` and `/elf-pr` on somebody else's pull request make the same review, written once in
  `skills/_shared/review.md`; they differ in what becomes of the findings. `/elf-pr` does not review the user's own
  pull request: the watch calls it on every comment and every red check, and each call would start a full
  review. `/elf-engineer` keeps its own request to revmux: its author fixes in a loop and hands the reviewers the
  task and the plan, and a run stays on the version it began with, while the skills of the machine are
  updated at once.
- revmux reads a change with `git diff`, which leaves out what git does not track. So `local-changes.ts` puts all
  that is not committed into a commit on no branch, with an index of its own, and the reviewers get two hashes.
  Nothing `/elf-review` does before a `fix` may show in the user's checkout, `.revmux/tasks/` included.
- `/elf-qa` is a workflow of its own, `qa`, around the block `engineer-qa`. The scenarios are fixed before the block and
  not in it: `/elf-engineer` calls the block in a loop with those of its plan, and a repeated check has to test the
  same. Whoever writes them (`qa/commands/write.md`) gets texts and no tool: one who sees the code writes down
  what the code does. The words the chat passes on (`--request`) are the user's own for the same reason.
- It checks one commit in a checkout Archon makes (`--from`), never the chat's: `skills/_shared/start-qa.ts` starts
  it, for `start-run.ts` does the opposite. Archon deletes that checkout at the end only when it is clean and has no
  commit that is on no remote, and `/elf-qa` also checks what is not pushed. So the last step, `leave`, moves it to the
  commit the change starts from and deletes its branch, which only a workflow with `mutates_checkout: false` may do. It
  does not run after a failure: a resumed run goes on where the checkout stands.
- All checks of a project are on one Archon item, `browser-qa`, so that Archon runs them one after another: they
  share the test accounts and data. For the testers of an Engineering run, which Archon does not know of, its step
  `turn` waits; Engineering does not wait for a check. No hook runs in `qa`, because a hook may write to GitHub.
- The block goes on past a tester that failed for good: its last steps are `all_done`. In `qa` it is in a loop of one
  pass, as it is in Engineering's loop. So the step fails, the report and `leave` do not run, and a resumed run
  waits its turn, starts the app and calls the testers again.
- `/elf-pr` and `/elf-pr-watch` are plain skills, without Archon: one session does the pass. Why not
  Compound Engineering's `ce-resolve-pr-feedback` and `ce-babysit-pr`, which cover the same: they quote each comment
  and answer in long templates, and the first one does it inside the second. The watch has one rule: look, call
  `/elf-pr` when something waits, look again in 20 minutes.
- How a comment is judged and answered is written once, in `workflows/.shared/comments.md`, for
  `/elf-pr` and the author's step `fix-delivery` alike; `reply.ts` beside it refuses a long answer. What GitHub shows of
  a pull request is read in one place too, `pull-request-view.ts`. What a pass is done with and GitHub has no
  mark for goes into `settled.ts`, or the watch would take it up again for ever.
- A version is judged by a real run: minutes and tokens per step (`timing.md`), not passing
  checks. A change that adds a model call or a loop says what it costs.

## Layout rules

- Archon packs are flat: `workflows/<name>/<name>.yaml`. Entry points are `discovery`,
  `specify`, `engineer`, `check-machine` (what /elf-setup-repo runs once per machine) and `qa` (/elf-qa); the parts of
  the first three are named `<entrypoint>-<part>` and included.
- A step's prompt lives in `<workflow>/commands/<step>.md`, its script in
  `<workflow>/scripts/<step>.ts`; shared ones in `workflows/.shared/`. The author's prompt is one,
  `engineer-deliver/commands/author.md`; the text of each task it gets is a template in
  `engineer-deliver/steps/`, filled by `.shared/step-text.ts`.
- What a skill shares with the workflows lives in `workflows/.shared/`, because Archon installs that folder
  alone, and reaches the skill by a link in its `references/` or `scripts/`. What only skills share is in
  `skills/_shared/`.
- A script reads only `input('<literal name>')`; Archon checks at load that every name is bound.
  Inline `script:` bodies cannot import modules: use a named script for that. A knob for the tests
  (a poll, a time limit) goes through `.shared/pace.ts`.
- Inside an included block, `$INPUTS.x` on the left of a `when:` is refused: compare a node's
  output instead, as the steps of `engineer-deliver` compare `pick`'s.

## Checks

- `toolchain/validate.sh` before every push: types, unit tests (`tests/`), `archon validate`,
  fixtures (`<workflow>/fixtures/*.stubs.yaml`), the CE skill names against the pinned commit,
  the marketplace. It calls no model. The tests of the browser and the apps need `toolchain/setup.sh qa-tools`:
  without it they are left out here, never in CI.
- A change to the requirements check's prompt (`engineer-deliver/commands/requirements.md`) is measured with
  `bun evals/run.ts` before and after, and stays only when it finds no fewer bugs with no more false alarms.
  Codex finds every bug of these small examples; that a prompt misses less shows only on large real tasks
  nobody had in view when writing it: a text written after a missed bug finds that bug. An example has no dependency and knows no other project; what Codex rightly finds in it beside
  its bug is fixed in the example.
- A change to a script comes with a test in `tests/`; a change to routing comes with a fixture.
  `tests/flow.test.ts` drives the rules alone, `tests/deliver.test.ts` the real scripts on a real
  repository with stand-ins for GitHub and revmux.
- A behaviour change is proven by a live run on a real project.

## Versions

Pinned in `toolchain/versions.env` and `.claude-plugin/marketplace.json`. A minor version of Archon
changes its commands and what a workflow may do: before raising it, read its page `archon.diy/upgrading/<version>`
and make a live run.
