# Run a workflow and follow it to the end

This is the procedure every launch skill of engineering-workflows follows. The skill that sent you
here names the workflow and its inputs. Talk to the user in their language; keep it short.

## 1. Check the machine and the project

- `archon --version` prints 0.19.x. If `archon` is missing, tell the user to install
  engineering-workflows with the command from its README, and stop.
- The current directory is inside the product repository. `<repo>` is the repository's main
  checkout: `dirname "$(git rev-parse --path-format=absolute --git-common-dir)"`. From a git
  worktree that is the main checkout, not the worktree: Archon reads the pack's settings from the
  directory a run starts in, and they live in the main checkout.
- The repository is set up: `archon project list --json` lists `<repo>`. If not, tell the user
  to run `/setup-repo` (in Codex, `$setup-repo`) first, and stop.
- When `<repo>/.archon/packs/malinindev.engineering-workflows.yaml` is missing, say in one line
  that the project's checks and blind QA will not run without settings, and that `/setup-repo`
  finds them; then go on.

Run every `archon` command from `<repo>` (`cd <repo> && archon …`): `approve`, `reject` and
`respond` refuse to run outside a git checkout.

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
archon workflow run malinindev/engineering-workflows:<workflow> --cwd <repo> --item <key> \
  --input task="<the task text>" [--input <setting>=<value> ...] --detach --json
```

Keep the task text complete: the problem, why it matters, the expected outcome and any
constraint the user stated. Take `runId` from the JSON. Tell the user the run started, with the
item key.

## 4. Follow until the item stops moving

Keep the current run's ID; it changes when one stage starts the next.

1. `archon workflow wait <runId> --json --timeout 3600`. It returns when the run finishes, pauses
   for an answer, or needs attention. Exit 3 means nothing happened within the hour: wait again.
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
   Answer with the occurrence from the wait, then wait again on the same run:
   - approve: `archon workflow approve <runId> --occurrence <occ> --detach`
   - changes: `archon workflow reject <runId> "<the user's words>" --occurrence <occ> --detach`
   - stop: `archon workflow respond <runId> stop "<reason>" --occurrence <occ> --detach`
3. **Paused with a question** (`form` is `message`): put the question to the user and answer with
   `archon workflow approve <runId> "<their answer>" --occurrence <occ> --detach`.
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
     step). Stop following.
   - `pr-with-remarks`: the same, and say how many open remarks the run left: they are in the
     "Open remarks" section of each pull request's description and in the report. Stop following.
   - `stopped`: say so. Stop following.
   - `not-published`: a gate of the repository on the push (a git hook, a Claude Code or Codex
     hook) still refused after the run's fixes of what it found, or a fix left the code as the
     gate had refused it. Show the reason, the number of fixes and the findings from the result's
     `summary`, and say the code is on the local branches of the run's checkout. It goes on like
     a `failed` run below, with `--adopt`: code the gate refused is fixed first, and a note in
     `task` adds to that fix. Stop following.
   - `failed`: show the reason from the result's `summary`. An Engineering run that has a plan and
     opened no pull request goes on from that plan once the cause is fixed: start `engineer` again
     on the same item with `--adopt <runId>` added and `task` set to the user's note for the work
     ahead, or `--input task=" "` when there is none. It keeps the plan, the checkout as it is
     and everything finished: done units, pull requests whose review loop ended, a validation of
     the same code. A fix made outside that branch (on the base branch) reaches it only when the
     note asks to merge it. It also keeps the settings copied into that checkout when it was
     made: compare `.archon/packs/malinindev.engineering-workflows.yaml` there (the
     `working_path` of `archon workflow get <runId> --json`) with `<repo>`'s, and pass each
     setting that differs with `--input <name>=<value>`. When Archon refuses because that checkout
     is on another branch (a pack before 0.11.1 left it on the top pull request's branch) or on a
     detached HEAD (the run was stopped while it checked a lower pull request of the stack), switch
     it back to the branch the message names, `git -C
     <working_path> switch <branch>`, and start again. A run of a pack before 0.10.0 that already
     opened pull requests is not continued this way: the work goes on in those pull requests; one
     of 0.10.0 or later goes on from its final check with its pull requests. Any other failed run:
     after the cause is fixed, start the stage again on the same item. Stop following.
   - The run itself `failed` (no outcome): show the error from `archon workflow get <runId>`.
     Archon fails a run any of whose steps failed, also when the pack went on past it: a step that
     failed inside a loop of Engineering (a fix, a review, delivery) stops that loop, and the run
     still validates and publishes, with that failure among the open remarks. So first look for
     what it published: when `archon workflow artifacts <runId> report.md`, or the `pr_urls` of
     `archon workflow artifacts <runId> check/state.json` when there is no report, lists pull
     requests, show their links and the open remarks as for `pr-with-remarks`, and say Archon recorded the
     run as failed because of that step. After fixing the cause, `archon workflow resume <runId>` continues it from where it stopped,
     on the pack version it started with; an Engineering run goes on with a newer pack through
     `--adopt` as above. A run that refused to start names what to fix on the machine (a login,
     PATH, a check command that fails): fix it and start again. Stop following.
5. **Needs attention for another reason** (an overdue tool, a lost owner): show it and stop.

Never approve on the user's behalf, and never answer a question yourself, unless the user told you
to run without approvals (then the run was started with the approval settings off). Engineering
asks nothing: once it starts, follow it to its result.

## 5. Finish

End with the outcome, the pull request links (if any) and the item key, so the user can come back
to it with `archon workflow runs --item <key>`.
