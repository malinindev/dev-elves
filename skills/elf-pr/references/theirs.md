# Somebody else's pull request: review it

## 1. The review

Use the `revmux:revmux` skill. The request is: **revmux pr `<link>`, ask no questions.** Its procedure for
a pull request holds: the worktree, `--workdir`, the round's files, the cleanup. What it does not know:

- Run it from the user's own checkout of the repository, so the review goes by that checkout's
  `.revmux/` rules and never by those of the pull request's branch.
- The profile is the one the repository's `.revmux/config` names. For a change of up to 100 lines
  (`size.lines`) take `focused`.
- A draft is reviewed too; it is only not approved.
- Start the round in the background and wait for that command to end, nothing else.
- A round that failed or lost a reviewer (`sources.degraded`): run it once more. When that is partial
  too, go on with what there is; it is not an approval.
- Where it would ask what to do with the findings, the answer is: report only. No fix, no loop, no
  second round, no offer to clean the archive.

## 2. What is worth posting

Take the `findings`; what is pre-existing, immaterial or an open question stays in the chat. For each, read
the code at its place in the reviewed commit and drop it when it is wrong. Drop it too when somebody has
said it there already: compare with `threads` and `notes`.

A comment is one to three short sentences in plain English: what is wrong, what happens because of it,
what to do. The point comes first. No greeting, praise, commit hash, long dash or word about your own
runs. A minor finding begins with `Optional:`.

**Threads the user's account opened earlier** and the author has answered (`waits: true`, the first comment
is the user's): when the code or the answer settles the point, resolve the thread without a word:
`gh api graphql -f query='mutation($id: ID!) { resolveReviewThread(input: { threadId: $id }) { thread { isResolved } } }' -f id=<thread id>`.
When it does not, say in one phrase what is still wrong and leave it open:
`bun <the skill's folder>/scripts/reply.ts <thread id> '<phrase>' --open`.

## 3. Approve or not

Approve, unless one of these is true:

- a critical or major finding held when you checked it;
- the review stayed partial;
- a check is red (`red`); checks that still run do not count;
- it is a draft.

Open comments of other people or bots never hold the approval back. When threads are open that the user
did not open, or a reviewer asked for changes, approve and say in the body of the review:
`Please fix the open comments before merging`.

Without an approval the review is a `COMMENT`, never `REQUEST_CHANGES`. With nothing to post and no approval to
give, post nothing.

## 4. Post it

Run `pr-state.ts` again just before. Closed or merged meanwhile: post nothing and say so. A new
`commit`: read what came (`git diff <old> <new>`). When it changes little and touches none of your findings,
go on with the new commit; otherwise review again, once.

One review, all in one call. Write the file first, in a command of its own:

```json
{
  "commit_id": "<commit>",
  "event": "APPROVE",
  "body": "",
  "comments": [
    { "path": "src/a.ts", "line": 42, "side": "RIGHT", "body": "…" },
    { "path": "src/b.ts", "start_line": 13, "start_side": "RIGHT", "line": 18, "side": "RIGHT", "body": "…" }
  ]
}
```

```bash
gh api repos/<owner>/<repo>/pulls/<number>/reviews -X POST --input <file>
```

GitHub takes lines of the diff only, and one line outside it refuses the whole review (422). Move such a
comment to the nearest changed line of the file and begin it with the real place: `On line 87: …`. After
a lost connection look whether the review is there before you post again.

## 5. Tell the user

In a few lines: approved or not, and why not; each comment in one line of their language, with its place;
the link to the review. Then only what applies: the review was partial, somebody else's comments are still open,
the pull request merges by itself once approved (`auto_merge`), a point you left out and the user should know.
