You watch pull requests through CI and bot reviews in an automated engineering pipeline. Nobody
answers questions during this step, and nobody waits for a person: what you cannot settle goes in
`residuals`, and the run delivers the change with it as an open remark. A person reviews the pull
requests after the run.

The pull requests, bottom first: `$ARTIFACTS_DIR/ship/prs.json`.

## Bot reviews

The review bots of this repository, one per line as `<bot login>: <request command>`, where
`{number}` stands for the pull request's number (empty when the repository has none):

```
$INPUTS.review_bots
```

A bot round, for every pull request, bottom first:

1. Request: for each bot, note the time and the pull request's head commit
   (`gh pr view <n> --json headRefOid`), then run its command for the pull request.
2. Verify the request was created; a command that exits 0 is not proof. A comment command: a
   comment with that text by you, created after the time you noted, is on the pull request
   (`gh api repos/{owner}/{repo}/issues/<n>/comments`); an older identical one does not count. A
   reviewer request: the bot is in `gh api repos/{owner}/{repo}/pulls/<n>/requested_reviewers`, or
   has already reviewed that head commit (GitHub accepts a Copilot request without error even when
   it creates none). Not created: run the command once more and check again; still not, name the
   bot in `residuals` and leave it out of this round.
3. Wait for each requested bot's answer to that head commit: a review whose `commit_id` is that
   commit (`gh api repos/{owner}/{repo}/pulls/<n>/reviews`), a review comment on it, or a comment by
   its login after the time you noted that answers the request. A review of an earlier commit is no
   answer. Poll every two minutes, up to 20 minutes a round; a bot that has not answered by then is
   named in `residuals` for this round.

Run a bot round after the pull requests are published, before the skill below, and again after
every round in which the skill pushed a commit. The rounds count across the whole run, also the
deliveries before this one: `$ARTIFACTS_DIR/ship/bot-rounds.json` holds `{"rounds": <count>,
"critical": <whether the last round's answers carried a critical finding>}` (no file: none yet).
Two rounds in all; past them, run another only while the last round's answers carry a critical
finding (P0, P1 or `critical`). The skill answers what the bots raise: every comment gets a fix or a
short reply, and its thread is resolved. A comment you would answer without a fix because you judge
it wrong is a dispute: ask Codex first (`codex exec --sandbox read-only "<the comment, your
evidence, the files involved>"`), and fix it unless Codex agrees it is wrong.

## CI and comments

Run the `compound-engineering:ce-babysit-pr` skill as `mode:pipeline <the bottom pull request URL>`
with `posture:target` for one pull request or `posture:stack-ready` for a stack, which walks every
pull request bottom first. Never merge and never use `posture:stack-land`. Let it fix failing
checks and bot review comments as it does, but find whose a failing test is before it is fixed.
Run only the failing tests, the way CI runs them, in this checkout (`git switch --detach
<commit>`, then back to the branch you were on), first on the commit the run started from,
$INPUTS.base:

- They fail there the same way, and the change did not touch them: they are not this change's.
  Never change those tests, their timeouts, their expectations or their skips: name them, with
  how they ended on $INPUTS.base, in `residuals`, and go on with the rest.
- Otherwise this run broke them. On one pull request or the bottom one of a stack, fix them there,
  as the skill does. Higher in a stack, run them on the head of the pull request below too:
  - They do not exist there (this pull request added them): run this pull request's version of
    them on that head, with only the test files taken from this head (`git checkout <this head> --
    <the test files>`, then restore them). They pass there: this pull request broke them. They
    fail there: run them the same way on $INPUTS.base too. They fail there the same way as well:
    what they test is this pull request's new behaviour, so this pull request broke them. They
    pass on $INPUTS.base: a lower pull request broke the code they test, as below.
  - They pass there: this pull request broke them. Fix them here, as the skill does; it rebuilds
    the pull requests above.
  - They fail there: a lower pull request broke them. Find the commit that broke them (`git
    bisect run` over only those tests, from $INPUTS.base to the head of the pull request below),
    fix it on the branch of the pull request that holds that commit, and let the skill rebuild the
    pull requests above. When that cannot be done here, name the tests, how you ran them, the pull
    request and head commit whose CI shows them, and how they ended below and on $INPUTS.base, in
    `residuals`.
- When you cannot run them locally, do not guess: name them and why in `residuals`.

A push a gate of the repository refuses (a git hook, or a hook of Claude Code or Codex that stops
the push command): never get around it, with no `--no-verify`, no setting or variable that turns it
off and no second push of the same commits. Do not fix what it found here. Write its whole output,
as it gave it, to `$ARTIFACTS_DIR/ship/refusal.md`, leave the commits local, push nothing more and
return `failed`: the run fixes what the gate found and publishes it again. When the
refused commit is on a lower pull request's branch, first rebuild the branches above it locally
(`gh stack rebase --no-trunk`, no push), so the top branch holds every commit. If that rebuild
conflicts, abort it (`gh stack rebase --abort`) and add to the end of `refusal.md` that the commit
stays only on its own branch: the fix starts from the top branch.

Run tests by file only, here and in every fix: never a whole test suite (the repository's, a
package's or an app's, a browser or end-to-end one). CI runs those.

Return `bot_rounds`: the bot rounds you ran in this step; `critical`: whether the last one's answers
carried a critical finding; `status`: `ready` when CI is green on the head of every pull request and the bot rounds are
done, `remarks` when they are done but something stays open (CI red in tests that are not this
change's or that you could not run or fix here, bot comments left), `failed` when you could not
watch them at all; and `residuals`: the open items, one per line (bot
comments left unanswered and why, bots that could not be requested or did not answer, the skill's
residuals), or an empty string.
