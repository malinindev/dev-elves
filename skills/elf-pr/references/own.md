# The user's own pull request: settle what waits

Unless `status` is `work`, or the user has decided about a thread that was left open, go straight to step 5.

## 1. A place to work

You need the pull request's `branch` at its `commit`. Take the first that fits:

1. the current checkout, when that branch is checked out in it and it has no uncommitted changes;
2. another worktree that has it, clean and with nobody working in it (`git worktree list`);
3. a new detached worktree at `commit`, where the user's or the repository's rules put worktrees, or
   beside the checkout, never in `/tmp`. Install the dependencies with a frozen lockfile.
   Push from it with `git push origin HEAD:<branch>` and remove it at the end.

With a `fork`, the branch lives there: `gh pr checkout <link>` in that place sets the remote up, and you push to
it, never to `origin`.

Changes in the checkout that are not yours are never committed, stashed or thrown away. The repository's own
rules hold: its `AGENTS.md` and `CLAUDE.md`, and the documents they name for the files you touch.

## 2. Settle it

**Comments.** Judge and answer each by `references/comments.md`; `<reply.ts>` is `scripts/reply.ts` of this
skill. Read it now. In a thread where the user had the last word, do what they ask there; what they answered to
a reviewer themselves stays open, for that reviewer.

**A red check.** Read its log (`gh run view <run> --log-failed`), then see whether the same check fails on
the base branch (`gh run list --branch <base> --workflow <file>`). It does: it is not this change's, leave it.
It does not: this change broke it, fix the cause and never weaken the check. When the log points to
chance, such as a timeout or a lost runner, run it again once with `gh run rerun <run> --failed`.

**Behind the base branch**, when `why` says so: `gh pr update-branch <link>`.

**A conflict.** Merge the base branch into the branch (`git fetch origin <base>`, `git merge origin/<base>`),
keeping what both sides do. In a stack (`stands_on`, or open pull requests on top of this one) move the
stack onto the base with `git rebase --update-refs` instead. It skips a branch that is checked out in another
worktree: such a one you push as `<its new commit>:<branch>`, and tell the user that their local branch is behind.

What takes a decision only a person can make you leave and tell the user about.

## 3. Check and push

Run the tests of what you changed and the project's linter on those files, and its types when types changed;
CI runs the rest. See a new test fail before the fix. When a fix made the description of the pull request
untrue, correct it. One commit for the pass, in the style of the branch's history, and a push without
force; no `--no-verify` or another way around a hook. After a rebase of a stack, `--force-with-lease`.

When other open pull requests stand on this branch, move them onto the new commit (`gh stack sync`, or
`git rebase --update-refs` as above) and push them too, with `--force-with-lease`.

Then answer the comments. A note you have dealt with, answered or not, you note as settled at once (step 6),
so that a pass that is cut off is not made twice.

## 4. Ask for a review again

Once in a pass, with the lists from the first look:

- each of `ask_again.people`, whether you fixed their points or refused them:
  `gh pr edit <link> --add-reviewer <login>`;
- each command of `ask_again.bots`, as it stands, only when you pushed.

Who has approved is on neither list, so leave them alone.

## 5. CI

When you pushed or checks still run, wait for them, in the background and with an hour's limit:

```bash
sleep 60; gh pr checks <link> --watch --interval 30 >/dev/null; bun <the skill's folder>/scripts/pr-state.ts <link>
```

What this change broke you fix and push, and wait again, three pushes at most. Nobody is asked for a review
again because of it. A test that was skipped has not passed: in a stack the tests may run on its top pull
request only, so look there before you call it green.

## 6. Close the pass

Note as settled what you are done with and GitHub has no mark for: every note, the red checks and the
conflict you left as they are (`conflict` is an id itself), and in a thread you leave open without a word the
id of its last comment. What `reply.ts` does in a thread it notes itself.

```bash
bun <the skill's folder>/scripts/pr-state.ts <link> --settled '<id>' '<id>'
```

What came in while you worked and you did not look at is not settled. Leave it: this was one pass.

Tell the user in a few lines: what you fixed; what you refused, each with its reason; what needs their
decision; CI; what came in meanwhile and is still open, which another `/elf-pr` or `/elf-pr-watch` takes. When a last
look says `ready`, say that it can be merged. Merging is theirs. When a fix of yours shows in the app, one line more:
`/elf-qa <link>` checks it in the browser. Never start it on your own.
