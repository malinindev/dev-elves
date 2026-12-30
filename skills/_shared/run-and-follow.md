# Run a workflow and follow it to the end

This is the procedure every launch skill of dev-elves follows. The skill that sent you
here names the workflow and its inputs. Talk to the user in their language; keep it short.

## 1. Check the machine and the project

- `archon --version` prints 0.21.x. If `archon` is missing, tell the user to install
  dev-elves with the command from its README, and stop.
- `<chat>` is the directory this chat was opened in, as it was before any `cd` of yours. It is inside the
  product repository, in its main checkout or in a git worktree of the chat's own.
- `<repo>` is the repository's main checkout:
  `dirname "$(git -C <chat> rev-parse --path-format=absolute --git-common-dir)"`. The pack's settings live there.
- The repository is set up: `archon project list --json` lists `<repo>` as a `path`; its `id` is the
  `<project>` of the commands below. If not, tell the user
  to run `/elf-setup-repo` (in Codex, `$elf-setup-repo`) first, and stop.
- When `<repo>/.archon/packs/malinindev.dev-elves.yaml` is missing, say in one line
  that blind QA will not run without settings (not for `/elf-engineer-lite`, which has none), and the author
  will look for the project's checks itself, and that `/elf-setup-repo` finds both; then go on.

Run every `archon` command from `<repo>` (`cd <repo> && archon …`): `workflow runs --item` reads the
project from the directory.

## 2. Pick the item

All runs of one task share an Archon item, so stages pass results to each other.

- If the user named a tracker issue (such as `PPW-123`), that ID is the item key. When you can
  read the issue with the tools you have, put its title and description into the task text.
- Otherwise make a key: `ew-<yyyymmdd>-<two or three words of the task, kebab-case>`. Say which
  key you used.
- Continuing an earlier task (the user names it, or `archon workflow runs --item <key> --json`
  shows runs): reuse its key.

## 3. Start

```bash
bun <this skill's folder>/scripts/start-run.ts <chat> <workflow> --item <key> \
  --input task="<the task text>" [--input <setting>=<value> ...]
```

Keep the task text complete: the problem, why it matters, the expected outcome and any
constraint the user stated. Run the command in the background if your shell tool can, with the longest time
limit it has: it first deletes what old runs left and installs the project's dependencies.

A chat with a git worktree of its own gets the run in it. For a chat in the main checkout Archon makes a
worktree, which stays until the pull request is merged or closed. The JSON has the `runId` and the run's
`checkout`; tell the user the run started, with the item key. A warning in the output is no error, but pass on
the one about commits that go into the pull request without a review.

When it ends with an error, show the user why. Nothing runs then, but for a run the message tells you to
end. Changes that are not committed are the user's: never commit, stash or delete them on your own to get past
it. After a run that was stopped they may be its unfinished work: say so.

**Until the run has ended, its checkout is the run's**, also while it waits for an answer, and in
`/elf-feature` until the last stage has ended: change no file there, commit nothing, switch no branch. A change
the user made there meanwhile is not lost: the run's file `undone.md` names the git refs it is kept under.

## 4. Follow until the item stops moving

Keep the current run's ID; it changes when one stage starts the next.

1. Wait, in the background if your shell tool can, with the longest time limit it has:

   ```bash
   bun <this skill's folder>/scripts/follow-run.ts <runId> <progress lines you have passed on, 0 at first>
   ```

   It returns when the run finishes, pauses for an answer or needs attention (the JSON says which), or
   when a part of Engineering's work is over: each line under `PROGRESS` is one (the plan, the code, the
   review, QA, the pull request is open). Pass each on to the user in one short line of your own, in
   their language, and wait again. Say nothing else meanwhile, but for a usage limit.

   `USAGE LIMIT until <time>`: a model's limit ran out and Archon paused the run, with the work kept. The
   command waits for the reset and sets the run going itself (`RESUMED`); you do nothing. Tell the user
   once, in one line, until when the run waits, and that it goes on by itself. When your shell cuts the command
   off, start it again: it goes on waiting. Only when it ends with `usage_limit` in the JSON did the run not go
   on after the reset: show the user what it printed and stop following.
   `CHECKOUT <path> is on <branch>`: Engineering has ended, and its checkout is on the branch of the pull request,
   of the top one in a stack. Small fixes go there (section 6).
2. **Paused for approval** (`attention.form` is `select` with `approve`, `reject`, `stop`): read
   the document named in the message with `archon workflow artifacts <runId> <file>` (`brief.md`
   or `spec.md`). Show the user the summary from the message and the parts that matter
   for the decision: for a brief, the problem and the proposed solution; for a specification, the
   requirements, acceptance examples and key decisions. Offer the whole file on
   request. After the user asked for changes, the message starts with what changed since the
   version they saw: show only those items, before and after, from the diff
   (`archon workflow artifacts <runId> spec.diff`), and the check's line, not the
   whole document again. When the message carries an open question, put it to the user too: their answer goes
   back as a requested change. Then ask: approve, request changes (with what to change), or stop.
   Answer with the `ref` from the wait (`attention.ref`, `<runId>:<occurrence>`):
   - approve: `archon workflow answer --ref <ref> --choose approve`
   - changes: `archon workflow answer --ref <ref> --choose reject --text "<the user's words>"`
   - stop: `archon workflow answer --ref <ref> --choose stop --text "<reason>"`

   **After every answer**, here and below, set the run going with `archon workflow resume --run <runId>`: an
   answer alone is only recorded. A refusal that the run is live already is fine: Archon's server went
   on with it first. Then wait again on the same run.
3. **Paused after 48 hours** (Engineering; `form` is `select` with `continue` and `stop`): say what
   is done and what is left, from the `journal.json` artifact (`prs` with their units and status,
   `stage`), and ask whether to go on. `continue` works on for 48 hours more, `stop` publishes the
   pull requests that are ready: `archon workflow answer --ref <ref> --choose <continue|stop>`.
   **Paused for a sign-in** (Engineering; the message names what to sign in to and the command): a
   login expired, and the run does not go on without it. Show the user the message and the machine the run
   is on, and wait for their word. Once they have signed in, check it with the tool's own status
   command (`gh auth status`, `codex login status`, `claude auth status`), answer `archon workflow
   answer --ref <ref> --choose continue`: the step is done again from where it was. When Claude's own login expired, the run fails instead; after the sign-in,
   `archon workflow resume --run <runId>`.
   **Paused for an MCP server** (any stage; `form` is `select` with `continue` and `without`): a server
   the work needs does not answer or asks for a sign-in. Show the message. `continue` once the user has
   seen to it (`claude mcp list` shows it connected), `without` when they want the work done as far as it
   goes without it: `archon workflow answer --ref <ref> --choose <continue|without>`.
   **Paused with a question** (`form` is `message`): put the question to the user and answer with
   `archon workflow answer --ref <ref> --text "<their answer>"`.
4. **Finished**: read the result with `archon workflow get <runId> --json`
   (`terminal_record.returns.value`; the outcome is also `completed_outcome`) and say what
   happened in one or two lines:
   - `continue`, `needs-spec`, `needs-brief`: the next stage starts by itself on the
     same item. Find it: `archon workflow runs --item <key> --json` lists the item's runs; the next
     one has `cause.runId` equal to the run that just ended. When it appears, say which stage
     started and continue from step 1 with its ID. Until it appears, the same JSON says where the
     start is: under `queued` or `held` it waits for a free slot and starts by itself (keep
     waiting, however long); under `skipped` it was refused, with the reason. A run whose
     `awaitingExecution.state` is `unowned` was admitted but nothing runs it: show the user the
     `archon trigger execute` command `archon trigger inspect <request-id>` gives. When nothing at
     all appears within 5 minutes, `archon workflow attention` says why a start was refused (a
     start limit, a missing setting file); show that. Only when it names nothing are the chain
     bindings missing for this repository: tell the user to run `setup.sh project <repo>` and
     start the next stage by hand.
   - `ready`: this stage is done and nothing follows it; show where the document is
     (`archon workflow artifacts <runId> brief.md` or `spec.md`). Stop following.
   - `pr-ready`: show the pull request links from `pr_urls` and the report
     (`archon workflow artifacts <runId> report.md`, which ends with the time and cost of each
     step). When the summary has `Left out on purpose`, name each point and its reason, and ask
     nothing about it: the user decides whether it becomes a task. Stop following.
   - `pr-with-remarks`: the same, and say how many open remarks the run left: they are in the
     "Open remarks" section of each pull request's description and in the report. Stop following.
   - `stopped`: say so. Stop following.
   - `not-published`: the push did not go through, such as a hook that still refuses after the
     author fixed what it named. Show the reason from the result's `summary`, and say the finished
     code is on the local branches of the run's checkout (`CHECKOUT` says where; the branches are in its
     `journal.json` artifact). Once
     the cause is gone the user can push those branches, or start the stage again. Stop following.
   - `failed`: there is nothing to publish, such as a plan that could not be written. Show the
     reason from the result's `summary`; after the cause is fixed, start the stage again on the
     same item. Stop following.
   - The run itself `failed` (no outcome): show the error from `archon workflow get <runId> --json`.
     - A tool or a login is missing on the machine: the message names it. It is the user's to fix, and
       `/elf-setup-repo` checks the whole machine; then `archon workflow resume --run <runId>`.
     - A step failed on the infrastructure (the model's service, the network, a timeout, a restart
       of the machine, an MCP server that "could not connect" or does not answer, also when the message says that
       retrying will not help): continue it yourself with `archon workflow resume --run <runId>`, say so in one
       line, and wait again on the same run. The run keeps its journal and does nothing twice.
       When it fails again at the same place, resume once more after 10 minutes; a third time,
       show the error and stop following. A usage limit is not such a failure until it resets:
       say when that is and resume then.
     - The pack itself is at fault: section 5.
     - Before you stop, look for what it published: `archon workflow artifacts <runId> ship/prs.json`
       lists the pull requests, `remarks.md` the open remarks. Show them.
5. **Needs attention for another reason** (an overdue tool, a lost owner): show it and stop.

Never approve on the user's behalf, and never answer a question yourself, unless the user told you
to run without approvals (then the run was started with the approval settings off). Engineering
asks only for a sign-in, about a needed MCP server, and whether to go on after 48 hours: once it starts, follow it to its result.

## 5. When the pack is at fault

The pack's own script throws, a step gets the wrong thing, or the run goes round in a circle: no
retry gets past it, and the fix belongs in the pack, not here. Do not edit the pack and do not do
the run's work by hand.

1. Report it to whoever keeps the pack: the thread or person the user named, otherwise the user.
   Give the run ID, the step, the error word for word, and what it should have done. The run may
   stay as it is.
2. Wait for the version that fixes it. Install it on the machine the run is on:
   `curl -fsSL https://raw.githubusercontent.com/malinindev/dev-elves/main/install.sh | bash`.
   Another run on the machine keeps the version it began with.
3. Move the run to it, from `<repo>`: `bun <this skill's folder>/scripts/continue-run.ts <runId>`.
   `archon workflow resume` would go on with the old version. The script stops the run if it still
   works and starts a new one, on the same item, in the same checkout, with the plan, the code, the
   reviews and the results of the checks there are; the step that was cut off is done again. A plan
   whose review had not ended is written again from its draft. Settings kept on this machine
   only are read anew from `<repo>/.archon/packs/`; one that is committed is changed with
   `--input <setting>=<value>` at the end.
4. Take the new `runId` from the JSON it prints, say in one line that the run goes on in it, and
   follow it from section 4. When it says that the run has published, go on in its pull requests (section 6).
   When it says that the checkout is gone, start a new run on the same item.

Only Engineering runs move this way. A Discovery or Specification run is started again on its item.

## 6. Finish

End with the outcome, the pull request links (if any) and the item key, so the user can come back
to it with `archon workflow runs --item <key>`.

**A small fix the user asks for afterwards** goes into the same pull request, without a run:

1. Work in the checkout `CHECKOUT` named, on its branch; in a stack, on the branch of the pull request the
   fix belongs to. Never in the main checkout. Take in what came meanwhile: `git pull --ff-only origin <branch>`.
2. Make the fix, run the tests of what you changed and the linter on those files, commit, and
   `git push origin <branch>`.
3. In a stack, move the pull requests above onto it, `git rebase --update-refs <the fixed branch> <the top branch>`,
   and push each of their branches with `--force-with-lease`.
4. When the user can see the fix in the app, end with one line: `/elf-qa` (in Codex, `$elf-qa`) checks it in the
   browser. Never start it on your own.

The next run in this chat goes back to the chat's own branch by itself.
