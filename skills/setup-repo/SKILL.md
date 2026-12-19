---
name: setup-repo
description: "Set up the current repository for engineering-workflows: register it with Archon and the stage chain, prepare each run's checkout (dependencies, local env files), find the project's check and app-start commands, and save it all for this machine only or through a pull request for the team. Use when the user asks for /setup-repo, or a launch skill says the repository is not set up."
argument-hint: "[only for me | pull request]"
---

# /setup-repo

Run once per repository, from inside it. Rerunning is safe. Talk to the user in their language;
keep it short.

Two files hold the setup:

- `.archon/packs/malinindev.engineering-workflows.yaml`, the pack's settings: the checks and how
  blind QA starts the app.
- `.archon/config.yaml`, Archon's checkout setup: each run works in a fresh checkout of the base
  branch, without `node_modules` or gitignored files, so `worktree.postCreate` installs the
  dependencies and `worktree.copyFiles` copies the local files the project needs.

## 1. Connect

- `archon --version` prints 0.19.x. If `archon` is missing, tell the user to install
  engineering-workflows with the command from its README, and stop.
- `<repo>` is the repository's main checkout:
  `dirname "$(git rev-parse --path-format=absolute --git-common-dir)"`. From a git worktree that
  is the main checkout, where runs start and Archon reads the settings from. Only the team pull
  request (5b) writes them elsewhere, in its own temporary checkout.
- Run `~/.engineering-workflows/toolchain/setup.sh project <repo>`. It registers the repository
  with Archon and the chain Discovery → Specification → Engineering.

## 2. Already set up?

When the settings file exists, show its `settings:` and the `worktree:` part of
`.archon/config.yaml`, then check it against step 3 and offer what is missing or out of date, one
line each; an existing setting keeps working as it is until the user takes the offer:

- `doc_language` or `title_language` missing: ask for them as in step 4.
- `verify_command` or `integration_command` runs a test suite, or a check over the whole
  repository that the tool could scope to the change: offer the targeted version.
- A check command whose tool exits 0 on findings (see "Checks fail on what they find"): offer
  the wrapped version.
- A gate on the push that `publish_gates` does not name, or whose check `integration_command`
  does not run (see "Gates on the push"): offer both.
- A web UI whose QA settings lack `qa_login`, `qa_fixtures` or `qa_seed_command` though the
  project's e2e suite has accounts, files or seed data: offer them (see "What blind QA needs").
- `review_bots` missing: find the bots as in step 3 and offer the line.
- `approve_plan`: since 0.10.0 the plan has no approval and it does nothing; remove the line.

Write what the user takes into the file where it is: a file tracked by git then needs a commit,
so say so. With nothing to offer, say the repository is ready and stop here.

## 3. Find what the project needs

Read the project, do not run anything: `package.json` files and the package manager the lockfile
implies, the workspace layout, `Makefile` or `justfile`, CI workflows (`.github/workflows/`), and
`AGENTS.md`, `CLAUDE.md`, `CONTRIBUTING.md` or `README` for how the project is tested and
started.

Settings. Both check commands run only lint, types, other static checks and the tests of the
files the task changed. Never a test suite: not the repository's, not a package's or an app's
(such as `turbo run test --affected`), and never a browser or end-to-end suite. CI runs those,
split across machines. On one machine they take hours, and the checks run again at the end of
every pull request of a stack and on every validation round. A test the task breaks without
changing it is caught by CI: delivery waits for CI on every pull request and fixes a red one in
the pull request whose commit broke it.

- `verify_command`: the fast checks after each subtask, the way the project runs them. Lint and
  types over what the change reaches (in a monorepo, the affected packages, as CI does: for
  example `turbo run lint check-types --affected` with `TURBO_SCM_BASE=origin/$BASE_BRANCH`),
  and only the test files the task itself changed: the files from
  `git diff --name-only --diff-filter=d origin/$BASE_BRANCH...HEAD` (three dots: since the branch
  forked, so a test changed only on the base branch is not picked up) that are tests, passed to
  the test runner NUL-separated (`git diff -z` into `xargs -0 -r`); with none, skip the run. A
  failing `git diff` must fail the command (`set -o pipefail`), not run nothing. Never a test
  run that pulls in every test importing a changed file (Vitest `--changed` or `related`): on a
  shared module that is hundreds of slow tests, which time out under load and block the task
  for code it did not touch.
- `integration_command`: the checks of the whole task, which run at the end of each pull request
  of a stack, before independent validation and after every fix: the static checks CI runs
  beyond `verify_command`, such as dead-code or project rule checks, scoped to what the change
  reaches the same way (the affected packages, or the files of
  `git diff origin/$BASE_BRANCH...HEAD`) wherever the tool takes a scope. A check that only runs
  over the whole repository (a dead-code check of exports, say) stays as it is only when it takes
  a few minutes at most. No tests beyond those of `verify_command`. Leave it out when there is
  nothing more; `verify_command` then runs instead.
- **Checks fail on what they find.** For each tool a check command runs, find out from its
  documentation (`--help`, its README, the project's docs about it) whether it exits non-zero
  when it finds something. A tool that exits 0 either way counts as passed whatever it found, so
  wrap it: keep its output in a file, print it into the log, and fail on what it reports, such
  as `R=$(mktemp) && trap 'rm -f "$R"' EXIT && pnpm -s check-rules > "$R" && cat "$R" && jq -se 'length > 0 and all(.[]; .violations == [] and .failures == [])' "$R" > /dev/null`.
  Compare with the empty list, not a length, and read the whole output (`-s`): the wrapper must
  also fail when the tool printed nothing, broken output, output without the field, or several
  reports of which only the last is clean.
- **Gates on the push.** Find what checks a push before it leaves, and read each one's script:
  git `pre-commit` and `pre-push` hooks (`git rev-parse --git-path hooks`, or the tool that installs
  them: husky, lefthook, pre-commit), and `PreToolUse` hooks on the shell tool in
  `.claude/settings.json`, `.claude/settings.local.json` and `.codex/hooks.json`. A gate the run
  first meets at the push refuses it after hours of work, so put each gate's check into
  `integration_command`, scoped to the change as the gate scopes it (wrapped as above when its
  tool exits 0 on findings), and name every hook in `publish_gates`, comma-separated, also one
  whose script turned out to stop nothing: `git-pre-commit`, `git-pre-push`, and for each hook
  command of Claude Code or Codex `claude-pretooluse:<id>` or `codex-pretooluse:<id>`, where the
  id is the first 8 characters of the SHA-256 of the command string as the JSON holds it
  (`printf %s "$command" | sha256sum | cut -c1-8`, with `command` read by `jq -r`); for a hook with
  no command (an HTTP or prompt hook), of the hook's object compacted by `jq -c`. A run refuses
  to start while the repository has a hook this list does not name, and its message gives the id.
  Tell the user every hook you found and what its script checks.
- How blind QA starts the app, only for a project with a web UI. A command listens on `$PORT`:
  pass the port the way that server takes it (`--port $PORT`, `-p $PORT`, or nothing when it
  reads `PORT` from the environment). Add a build step only when the app cannot start without
  one. Say what else the app needs to work in a browser, such as a backend or emulators. When the
  project starts that separately (for example with its dev command), do not start it in the QA
  command: tell the user it must be running during a task, and that such tasks then run one at a
  time, since they share it.
  - One app: `qa_start_command`, and `qa_ready_path` only when it does not answer at `/`.
  - Several apps: `qa_apps` instead, a YAML list in a block string:

    ```yaml
    qa_apps: |
      - name: shop
        paths: [apps/shop/]
        start: pnpm --filter shop dev --port $PORT
      - name: admin
        paths: [apps/admin/]
        start: pnpm --filter admin dev --port $PORT
        ready: /login
    ```

    QA starts the apps whose `paths` the change touches, or all of them when it touches none.
- **What blind QA needs**, from the project's e2e suite (its config, fixtures, global setup and
  docs) and its docs for testers:
  - `qa_login`: how a tester signs in, as text the tester reads, with the accounts the e2e suite
    uses, and a second account when scenarios share data between people. Write each secret as
    `$NAME` of an environment variable, never its value: `Sign in at /login with $QA_EMAIL and
    $QA_PASSWORD. Sharing: $QA_EMAIL_2 and $QA_PASSWORD_2.` Tell the user to put the values in
    `<repo>/.archon/.env` (kept out of git: add it to `.git/info/exclude` unless ignored) or
    `~/.archon/.env`; a run refuses to start while one is unset. When the project shows no way to
    sign in but the app has one, ask the user which variables hold a tester's account (names
    only, never the values). Leave it out for an app with no sign-in.
  - `qa_fixtures`: the folders of files the tester may add through the app's file chooser, such
    as the e2e suite's test PDFs, comma-separated, inside the repository. QA gives the tester
    copies of the first 200 files, without hidden files and symbolic links.
  - `qa_seed_command`: the command that makes the data the scenarios need (accounts, shared
    folders), when the e2e suite has one; it runs before each QA round, for at most 5 minutes.
- `qa_devices`: `desktop,mobile` when the project's docs require the mobile version to work (an
  emulated phone checks every scenario too); otherwise leave it out, and QA checks the desktop.
- `review_bots`: the bots that review pull requests here, which delivery asks to review each
  pull request and every fix it pushes. Find them in the last 20 merged pull requests
  (`gh pr list --state merged --limit 20 --json number`): the logins ending in `[bot]` in each one's
  reviews and review comments (`gh api repos/{owner}/{repo}/pulls/<n>/reviews` and `…/comments`),
  and the comments people wrote to start them (`gh api repos/{owner}/{repo}/issues/<n>/comments`),
  such as `@codex review` or `bugbot run`. Only bots that review code: not CI, deploy, dependency
  or tracker bots. One line per bot, `<bot login>: <request command>`, `{number}` for the pull
  request; the command is the trigger the history shows, as a comment, or for Copilot a reviewer
  request:

  ```yaml
  review_bots: |
    chatgpt-codex-connector[bot]: gh pr comment {number} --body '@codex review'
    cursor[bot]: gh pr comment {number} --body 'bugbot run'
    copilot-pull-request-reviewer[bot]: gh pr edit {number} --add-reviewer @copilot
  ```

  Leave it out when no bot reviewed the recent pull requests.

Checkout setup, in this shape (both keys are lists):

```yaml
worktree:
  postCreate:
    - pnpm install --frozen-lockfile
  postCreateTimeout: 900000
  copyFiles:
    - apps/web/.env.local
```

- `postCreate`: the install command the lockfile implies, such as
  `pnpm install --frozen-lockfile`, `npm ci`, `yarn install --immutable` or
  `bun install --frozen-lockfile`. `postCreateTimeout` (milliseconds) only for a large install.
  Leave both out when the project has no dependencies to install.
- `copyFiles`: the gitignored local files the checks or the apps read. List the paths only;
  never read or print what is in them. A path that is missing on a machine is skipped.

Leave out what you cannot find. Never invent a script the project does not have.

## 4. Ask the languages and how to save

Show both files as YAML. Say that the checks run only lint, types and the tests of the changed
files, and the full test suites stay in CI; name each check you wrapped because its tool exits 0
on findings, and each gate on the push folded into `integration_command`. For each setting left
out, say what that means: without `verify_command`, only the implementer checks its own work;
without a way to start the app, blind QA does not run and a UI change's pull requests say so in
their open remarks; without `qa_login`, QA tests as a guest; without `review_bots`, no bot is
asked to review.

Ask, in one message, unless the user already said:

- **Languages.** `doc_language`, the language of the brief, the specification, the plan and the
  report; and `title_language`, the language of document titles and pull request titles. Suggest
  what the repository shows: the language of recent pull request titles
  (`gh pr list --state merged --limit 10 --json title`) for titles, and the language the user
  writes to you in for documents. Write both as the language's English name, such as `Russian`.
- **How to save:**

  - **Only for me.** Works right away; nothing enters git.
  - **Pull request for the team.** Everyone gets it once it is merged.

## 5a. Only for me

Archon starts each run from the base branch on GitHub, so it does not see an uncommitted settings
file; `copyFiles` copies it in. Archon reads `.archon/config.yaml` from the working tree, so that
one works uncommitted.

1. If `<repo>/.archon/config.yaml` is tracked by git (`git ls-files --error-unmatch`), do not
   change it: say this option needs changes to that shared file, and offer the pull request
   instead.
2. Write the settings file.
3. Write `<repo>/.archon/config.yaml` (keep what is there): the checkout setup from step 3, and
   the settings file under `worktree.copyFiles`.
4. Keep both files out of git on this machine only: append their paths, one per line, to
   `$(git rev-parse --git-common-dir)/info/exclude` unless they are listed there already.

## 5b. Pull request for the team

Leave the user's checkout as it is; work in a temporary one.

1. Base branch: `gh repo view --json defaultBranchRef --jq .defaultBranchRef.name`.
2. `git fetch origin <base>`, then
   `git worktree add -b engineering-workflows-settings <tmp> origin/<base>`.
3. In `<tmp>`, write the settings file and `.archon/config.yaml` with the checkout setup (merged
   into the existing one, if it is tracked). Commit only these two files ("Add
   engineering-workflows settings"), `git push -u origin engineering-workflows-settings`, and
   `gh pr create --base <base> --fill`.
4. `git worktree remove <tmp>`.
5. Give the pull request link. Runs use the setup once it is merged.

## 6. Done

One line: the repository is ready; start a task with `/feature` or `/engineer` (in Codex,
`$feature`, `$engineer`).
