# Answer CI and the reviewers

What is red and which comments wait: `{{watched}}`. Settle all of it in this step. {{only}}

**Red checks.** Read the log (`gh run view <run> --log-failed`). First compare with `{{base_branch}}`: the
same check there (`gh run list --branch {{base_branch}} --workflow <file>`), or the same test run
locally on commit `{{base}}`.

- It fails there the same way: it is not this change's. Change nothing and put it in `not_ours`:
  the check's name, as the file above writes it, and the number of the pull request. Only where you
  compared: the same check may be red on another one for this change's own reason.
- It passes there: this change broke it. In a stack the full tests may run on the top pull request
  only, so run the failing test locally on each branch from the bottom up, find the first where it
  fails, and fix it there. See the test pass before you finish.
- It passes for you everywhere and the log points to chance (a timeout, a lost runner): run it again
  with `gh run rerun <run> --failed`, return `rerun: true` and name the test in `remarks`. A test this
  change added is never "chance": make it steady.
- `conflict with <branch>`: `git fetch origin {{base_branch}}`, then move the whole stack onto it once,
  with `git rebase --update-refs origin/{{base_branch}} <top branch>`.

**Comments.** Judge each against the code as it is now.

- Right: fix it, look for the same mistake elsewhere in the change, answer in one line what you did.
- Wrong, by the evidence and with Codex's agreement: answer with that evidence.
- Settled before, or the same point in another place: one decision for all; answer that it is settled
  and link it.
- Asks for a decision only a person can make: answer so, leave the thread open, add it to `remarks`.

Answer in the thread, in the language it is written in, and resolve it (`gh api graphql` with
`addPullRequestReviewThreadReply` and `resolveReviewThread`, by the thread's ID). A comment that says
there is nothing to fix needs no answer.

**After your fixes**, run only the tests of what you changed, commit, and answer the threads once the
push has gone through. {{push}}

{{affected}}

These open remarks go into the pull requests at the end. Give in `settled` the numbers of those that
your fixes settled:

{{remarks}}

The branches, bottom first, as they were when this step first started:

{{stack}}
