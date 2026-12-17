# Run a workflow and follow it to the end

This is the procedure every launch skill of engineering-workflows follows. The skill that sent you
here names the workflow and its inputs. Talk to the user in their language; keep it short.

## 1. Check the machine and the project

- `archon --version` prints 0.19.x. If `archon` is missing, tell the user to run
  `toolchain/setup.sh` from the engineering-workflows checkout, and stop.
- The current directory is inside the product repository. Use its root as `<repo>`
  (`git rev-parse --show-toplevel`).
- The project is connected: `archon project list --json` lists `<repo>`. If not, run
  `~/.engineering-workflows/toolchain/setup.sh project <repo>` (or the user's checkout of
  engineering-workflows), which registers it and the chain bindings.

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

Repeat:

1. `archon workflow wait --item <key> --json --timeout 3600`. It returns when any run on the item
   finishes, pauses for an answer, or needs attention. Exit 3 means nothing happened within the
   hour: wait again.
2. For each result:
   - **Paused for approval** (`attention.form` is `select` with `approve`, `reject`, `stop`):
     read the document named in the message with
     `archon workflow artifacts <runId> <file>` (`brief.md`, `spec.md` or `doc.md`). Show the
     user the summary from the message and the parts that matter for the decision: for a brief,
     the problem and the proposed solution; for a specification, the requirements, acceptance
     examples and key decisions; for a plan, the units, every `(changed at planning: …)` mark and
     the risks. Offer the whole file on request. Then ask: approve, request changes (with what to
     change), or stop. Answer with the occurrence from the wait:
     - approve: `archon workflow approve <runId> --occurrence <occ> --detach`
     - changes: `archon workflow reject <runId> "<the user's words>" --occurrence <occ> --detach`
     - stop: `archon workflow respond <runId> stop "<reason>" --occurrence <occ> --detach`
   - **Paused with a question** (`form` is `message`): put the question to the user and answer
     with `archon workflow approve <runId> "<their answer>" --occurrence <occ> --detach`.
   - **Finished**: read the result with `archon workflow get <runId> --json`
     (`terminal_record.returns.value`) and tell the user what happened, in one or two lines:
     - `continue`, `needs-spec`, `spec-change`, `needs-brief`: the next stage starts by itself on
       the same item; say which and keep following.
     - `ready`: this stage is done and nothing follows it; show where the document is
       (`archon workflow artifacts <runId> brief.md` or `spec.md`). Stop following.
     - `pr-ready`: show the pull request links from `pr_urls` and the report
       (`archon workflow artifacts <runId> report.md`). Stop following.
     - `stopped`: say so. Stop following.
     - `blocked`, or a failed run: show the reason from the result's `summary` (or
       `archon workflow get <runId>` for a failure) and what the user can do:
       `archon workflow resume <runId>` after fixing the cause, or a new run. Stop following.
   - **Needs attention for another reason** (an overdue tool, a lost owner): show it and stop.

Never approve on the user's behalf, and never answer a question yourself, unless the user told you
to run without approvals (then the run was started with the approval settings off).

## 5. Finish

End with the outcome, the pull request links (if any) and the item key, so the user can come back
to it with `archon workflow runs --item <key>`.
