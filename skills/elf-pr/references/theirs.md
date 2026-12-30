# Somebody else's pull request: review it

## 1. The review

Follow `references/review.md`. The request to revmux is **revmux pr `<link>`**, and its procedure for a pull
request holds: the worktree, `--workdir`, the round's files, the cleanup. A draft is reviewed too; it is only
not approved.

## 2. What is worth posting

Of the findings that held, drop those somebody has said there already: compare with `threads` and `notes`. What
is pre-existing, immaterial or an open question stays in the chat.

A comment is one to three short sentences in plain English: what is wrong, what happens because of it,
what to do. The point comes first. No greeting, praise, commit hash, long dash or word about your own
runs. A minor finding begins with `Optional:`.

**Threads the user's account opened earlier.** When the code or an answer settles the point, resolve the
thread without a word: `bun <the skill's folder>/scripts/reply.ts <thread id>`. When somebody answered
(`waits: true`) and the point stands, say in one phrase what is still wrong and leave it open:
`bun <the skill's folder>/scripts/reply.ts <thread id> '<phrase>' --open`. One nobody has answered you leave alone.

## 3. Approve or not

Approve, unless one of these is true:

- a critical or major finding held when you checked it, also one you do not post because it was said already;
- such a point still stands in a thread the user's account opened earlier, also one the author has resolved
  (`resolved: true`: read the code, and leave the thread as it is);
- the review stayed partial;
- a check is red (`red`); checks that still run do not count;
- it is a draft.

Open comments of other people or bots never hold the approval back. When threads are open that the user
did not open, or `asked_for_changes` names somebody else, approve and say in the body of the review:
`Please fix the open comments before merging`.

Without an approval the review is a `COMMENT`, never `REQUEST_CHANGES`. With nothing to post and no approval to
give, post nothing.

## 4. Post it

Run `pr-state.ts` again just before, for minutes have passed. Closed or merged meanwhile: post nothing and say
so. A new `commit`: read what came (`git diff <old> <new>`). When it changes little and touches none of your
findings, go on with the new commit; otherwise review again, once, and look once more after that. Decide step 3
by the last look: a check may have turned red since the first. When the commit moves after the second review
too, post on the reviewed one, without an approval unless what came is small.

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
comment to the nearest changed line of the file and begin it with the real place: `On line 87: …`. When the
pull request does not change that file at all, the comment goes into `body`, with its path and line. After
a lost connection look whether the review is there before you post again.

## 5. Tell the user

In a few lines: approved or not, and why not; each comment in one line of their language, with its place;
the link to the review. Then only what applies: the review was partial, somebody else's comments are still open,
the pull request merges by itself once approved (`auto_merge`), a point you left out and the user should know.
