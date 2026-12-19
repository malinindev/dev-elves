You publish a validated change as pull requests in an automated engineering pipeline. Nobody
answers questions during this step.

- Base branch: `$BASE_BRANCH`.
- The plan: `$ARTIFACTS_DIR/doc.md`. Delivery slices: `$ARTIFACTS_DIR/plan/slices.json`, bottom of
  the stack first; an empty list means one pull request.
- Already published: `$ARTIFACTS_DIR/ship/prs.json`, when it exists.
- Blind QA report, when it exists: `$ARTIFACTS_DIR/qa/report.md`.
- Task key: `$INPUTS.task_key` (empty when the task has none).

Pull requests are never drafts: open each one ready for review, never with `--draft`, and when one
is a draft (`gh pr view <url> --json isDraft`), mark it ready with `gh pr ready <url>`.

## Branch names and titles, when the task key is set

The project's tooling may read the key from them, such as its release automation.

- Name every pull request branch by the project's branch-naming rule (its `AGENTS.md`,
  `CONTRIBUTING.md` or docs), with the key in lower case. With no rule:
  `<type>/<key in lower case>-<two or three words>`, such as `feature/pdf-123-split-line`. A stack
  names each layer the same way, one per slice.
- This checkout is on a branch Archon named. Before the first push, move the work to the new
  name with `git switch -c <name>`, and push that branch.
- Put the key in every pull request title the way the base branch's history does
  (`git log --oneline -20 origin/$BASE_BRANCH`); with no pattern there, `<KEY>: <title>`.

## Language

Pull request titles in $INPUTS.title_language; when that is empty, in the language the base
branch's history uses.

## First publish (no `prs.json` yet)

An earlier attempt may have opened pull requests before it failed: `gh pr list --head <branch>
--state open --json url,baseRefName,isCrossRepository` for each branch you would push. A pull
request of this repository (`isCrossRepository` false) with the base that branch should have is
one of ours: push to it instead of opening it again, and list it in `prs.json`. One from a fork
that only shares the branch name is not. For the rest, run the `compound-engineering:ce-commit-push-pr`
skill with `mode:pipeline babysit:off`, and:

- One pull request: open it against `$BASE_BRANCH`; pass `--base $BASE_BRANCH` to `gh pr create`.
- A stack: ask for stack mode explicitly, "ship this branch as a stack of pull requests, one per
  slice in slices.json, bottom slice based on $BASE_BRANCH". `$ARTIFACTS_DIR/build/layers.json`
  gives the last commit of each pull request but the top one, bottom first, and the top one ends
  at HEAD: cut the stack exactly there, at the commits whose checks passed. Without that file,
  each slice is the commits of its units. If GitHub reports stacked pull requests unavailable
  for this repository: when the project's `stack` setting is `always` ($INPUTS.stack), stop and
  return `failed` with the reason; otherwise open one pull request instead, set
  `single_fallback: true` and say so in `note`.
- The description says what changed and why, from the plan, and how it was verified, including the
  blind QA result. Never paste local file paths.
- Write no `## Open remarks` section: the run writes it into every description itself once the
  delivery is over, from the remarks it collected until then.

## Later publishes (`prs.json` exists)

Push the new commits: `git push --force-with-lease` for one pull request, `gh stack push` for a
stack (validation may have moved fixes into earlier commits, which rewrites them). Do not open new
pull requests. When you edit a description, keep its `## Open remarks` section as it is.

## A gate refuses the push

The repository may check what is pushed before it leaves: a git `pre-push` or `pre-commit` hook,
or a hook of Claude Code or Codex that stops a push command. When one refuses:

- Never get around it: no `--no-verify`, no setting or variable that turns it off, and no second
  push of the same commits, even when the gate lets a repeated push through.
- Do not fix what it found here: the run fixes it, reviews the fix and publishes again.
- Write its whole output, as it gave it, to `$ARTIFACTS_DIR/ship/refusal.md`, push nothing more,
  and return `status: refused`, naming the gate in `note`. Write no `prs.json`, even when some
  pull requests were opened before the refusal: the next publish finds them as a first publish
  does and pushes to them. Leave the checkout on the branch that holds all the commits (the top
  of the stack), as it was before you pushed: the fix starts from there.

## Always

Check each pull request with `gh pr view <url> --json baseRefName,headRefName,headRefOid,isDraft`:
the base is right, the head is the commit you pushed, and it is not a draft. Then write `$ARTIFACTS_DIR/ship/prs.json` as a JSON
array of `{ "url", "base", "head" }` (`base` and `head` are branch names), bottom first, and leave
the checkout on the top pull request's branch.

Return `status` (`published`, `refused` as above, or `failed`), `pr_urls` (bottom first), `single_fallback` (true only
in the case above) and `note` (empty when nothing to say).
