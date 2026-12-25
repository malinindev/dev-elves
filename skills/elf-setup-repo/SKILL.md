---
name: elf-setup-repo
description: "Set up the current repository for dev-elves: register it with Archon and the stage chain, prepare each run's checkout (dependencies, local env files), find the project's check and app-start commands, and save it all for this machine only or through a pull request for the team. Use when the user asks for /elf-setup-repo, or a launch skill says the repository is not set up."
argument-hint: "[only for me | pull request]"
---

# /elf-setup-repo

Run once per repository, from inside it. Rerunning is safe. Talk to the user in their language;
keep it short.

Two files hold the setup:

- `.archon/packs/malinindev.dev-elves.yaml`, the pack's settings: the checks and how
  blind QA starts the app.
- `.archon/config.yaml`, Archon's checkout setup: each run works in a fresh checkout of the base
  branch, without `node_modules` or gitignored files, so `worktree.postCreate` installs the
  dependencies and `worktree.copyFiles` copies the local files the project needs.

## 1. Connect

- `archon --version` prints 0.19.x. If `archon` is missing, tell the user to install
  dev-elves with the command from its README, and stop.
- `<repo>` is the repository's main checkout:
  `dirname "$(git rev-parse --path-format=absolute --git-common-dir)"`. From a git worktree that
  is the main checkout, where runs start and Archon reads the settings from. Only the team pull
  request (5b) writes them elsewhere, in its own temporary checkout.
- Run `~/.dev-elves/toolchain/setup.sh project <repo>`. It registers the repository
  with Archon and the chain Discovery → Specification → Engineering.

## 2. Already set up?

The pack was called engineering-workflows before 0.21. When git tracks
`.archon/packs/malinindev.engineering-workflows.yaml` and there is no settings file under the new
name, the settings only need the new name: do it as in 5b, with `git mv` in the temporary checkout and
the new path wherever `.archon/config.yaml` names the old one, and tell the user that runs take no
settings until it is merged.

When the settings file exists, show its `settings:` and the `worktree:` part of
`.archon/config.yaml`, then check it against step 3 and offer what is missing or out of date, one
line each; an existing setting keeps working as it is until the user takes the offer, except a
key 0.12.0 retired whose replacement is empty, which leaves the run without that check:

- `doc_language` or `title_language` missing: ask for them as in step 4.
- `verify_command` or `integration_command`: since 0.12.0 they do nothing. Offer `commit_checks`
  and `final_checks` in their place, as in step 3.
- `commit_checks` or `final_checks` runs a test suite, or a check over the whole repository that
  the tool could scope to the change: offer the targeted version.
- `commit_checks` reads only uncommitted files or the last commit: since 0.19.0 it runs once, after
  all the fixes of a review are committed. Offer the version scoped to the branch.
- A check command whose tool exits 0 on findings (see "Checks fail on what they find"): offer
  the wrapped version.
- A gate on the push that `publish_gates` does not name, names without `=<check>` (before
  0.12.8), or whose check `final_checks` does not run over the whole branch (see "Gates on the
  push"): offer the check in `final_checks` and the entry.
- `qa_login`: since 0.12.0 it does nothing. Offer `qa_login_test` in its place (see "What blind
  QA needs").
- A web UI whose QA settings lack `qa_login_test`, `qa_fixtures` or `qa_seed_command` though the
  project's e2e suite has accounts, files or seed data: offer them (see "What blind QA needs").
- `review_bots` missing: find the bots as in step 3 and offer the line.
- `approve_plan` (since 0.10.0), `check_rounds` (since 0.13.0), `review_rounds` and
  `plan_review_rounds` (since 0.18.0) do nothing; remove the line.
- Tasks that need an MCP server or a sign-in nothing checks (see `required_mcp` and `start_checks`
  in step 3): offer the lines.

Write what the user takes into the file where it is: a file tracked by git then needs a commit,
so say so. Then go to step 6: the machine is checked every time.

## 3. Find what the project needs

Read the project, do not run anything: `package.json` files and the package manager the lockfile
implies, the workspace layout, `Makefile` or `justfile`, CI workflows (`.github/workflows/`), and
`AGENTS.md`, `CLAUDE.md`, `CONTRIBUTING.md` or `README` for how the project is tested and
started.

Settings. Both check commands run only lint, types, other static checks and the tests of the
files the task changed. Never a test suite: not the repository's, not a package's or an app's
(such as `turbo run test --affected`), and never a browser or end-to-end suite. CI runs those,
split across machines. On one machine they take hours. A test the task breaks without changing it
is caught by CI: after the push the run waits for CI on every pull request and fixes a red one.

- `commit_checks`: lint and types, which the author runs once when a pull request's review has ended,
  for all of its fixes, and once after a fix of what QA found. Scope them to the whole branch, never to
  the last commit: in a monorepo the packages it changed and those that depend on them (such as
  `turbo run lint check-types --affected` with `TURBO_SCM_BASE=origin/$BASE_BRANCH`), elsewhere types
  and the lint of the files of `git diff -z --name-only --diff-filter=d --merge-base origin/$BASE_BRANCH` (into
  `xargs -0 -r`; `set -o pipefail`, so a failing `git diff` fails the command). It also runs in the
  check of the machine on the base branch, where it must find no change and pass. No tests, and no
  lint of single files between the rounds of a review: the author runs both itself.
- `final_checks`: the checks of a whole pull request, on its branch, once, before its review (after a
  fix CI runs them): what CI runs beyond the tests, scoped to what the change reaches (in a
  monorepo, the affected packages and those that depend on them, as CI does: for example
  `turbo run lint check-types --affected` with `TURBO_SCM_BASE=origin/$BASE_BRANCH`): lint,
  format, types, dead code, the size of a pull request, project rule checks, and the test files the branch changed: the files
  of `git diff --name-only --diff-filter=d origin/$BASE_BRANCH...HEAD` (three dots: since the
  branch forked) that are tests, passed to the test runner NUL-separated. Never a test run that
  pulls in every test importing a changed file (Vitest `--changed` or `related`): on a shared
  module that is hundreds of slow tests. A check that only runs over the whole repository (a
  dead-code check of exports, say) stays as it is only when it takes a few minutes at most. Leave
  it out when there is nothing beyond `commit_checks`.
- `advisory_checks`: a check that advises and never blocks. Only the owner of the repository decides
  this: never move a check here on your own. When a check asks a model, or its findings change from
  run to run, say so and ask whether it should block (`final_checks`) or advise. It runs once per
  pull request, before its review, scoped to `$PR_BASE...HEAD` (the branch below in the stack). The
  author fixes what is right and leaves the rest. Lint, types and tests never go here.
- `start_checks`: what else must work on the machine, one command per line, when some tasks
  need a sign-in or a service that would otherwise fail hours into a run, such as
  `pnpm exec ampli pull --help`. Only the check of the machine (step 6) runs them. Only commands that
  change no file. Leave it out when there is none.
- `required_mcp`: the MCP servers the project's tasks cannot do without, one per line as
  `<server>: <a request that only reads>`, such as `amplitude: list the events of project 123456`. Find
  them in what `AGENTS.md` and the docs tell agents to use; `claude mcp list` shows which are
  connected here. The check of the machine makes each request once. The agents get every connected
  server either way, so name only those without which the work would be wrong.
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
  `final_checks`, scoped to the whole branch as the gate scopes it (wrapped as above when its tool
  exits 0 on findings), and also into `commit_checks` when it is quick. Name every hook in `publish_gates`,
  comma-separated, each as `<id>=<words of the final_checks command that runs its check>`, such as
  `claude-pretooluse:1a2b3c4d=pnpm check-rules`, or `<id>=none` for one whose script turned out to
  stop nothing. A gate whose check the owner put into `advisory_checks` names its words there. The ids: `git-pre-commit`, `git-pre-push`, and for each hook
  command of Claude Code or Codex `claude-pretooluse:<id>` or `codex-pretooluse:<id>`, where the
  id is the first 8 characters of the SHA-256 of the command string as the JSON holds it
  (`printf %s "$command" | sha256sum | cut -c1-8`, with `command` read by `jq -r`); for a hook with
  no command (an HTTP or prompt hook), of the hook's object compacted by `jq -c`. The check
  of the machine names a hook this list does not have, or has with words
  neither `final_checks` nor `advisory_checks` holds, and gives its id.
  Tell the user every hook you found and what its script checks.
- How blind QA starts the app, only for a project with a web UI. A command listens on `$PORT`:
  pass the port the way that server takes it (`--port $PORT`, `-p $PORT`, or nothing when it
  reads `PORT` from the environment). Add a build step only when the app cannot start without
  one, and then with the word `build` in the command: QA starts the app while the code is still
  reviewed, and by that word it knows to start it again when the code has changed. Say what else the app needs to work in a browser, such as a backend or emulators. When the
  project starts that separately (for example with its dev command), do not start it in the QA
  command: tell the user it must be running during a task, and that such tasks then run one at a
  time, since they share it. When the QA command starts them itself, they stop with it: QA
  stops an app with SIGTERM to its process group, so a helper that leaves the group (an
  emulator's Java process) needs a `trap` on TERM that frees its ports, or the next start finds
  them taken.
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
  - `qa_login_test`: how a tester signs in, as the body of a Playwright test (`page` is in scope,
    `expect` imported) that ends signed in, written the way the e2e suite signs in. It runs
    without a model each time QA starts the apps, and the browser session it ends in
    (cookies, local storage, IndexedDB) is saved: every page the tester opens starts from it. Each secret is `process.env.NAME` of an environment variable, never its
    value:
    `await page.goto('/login'); await page.getByLabel('Email').fill(process.env.QA_EMAIL ?? ''); …`.
    An app with no sign-in among several is skipped with an `if`. A sign-in link that changes each time (an emulator's email link) is fetched by the code, as
    the e2e suite fetches it. Tell the user to put the values in `<repo>/.archon/.env` (kept out
    of git: add it to `.git/info/exclude` unless ignored) or `~/.archon/.env`; the check of
    the machine names one that is unset. When the project shows no way to sign in but the app has one, ask
    the user which variables hold a tester's account (names only, never the values). Leave it
    out for an app with no sign-in.
  - `qa_users`: the test accounts, a line per tester working at once, at most three lines. Each
    line has the tester's user and, when the app has sharing, roles or anything one user sees of
    another, a second account, comma-separated (`qa-owner-1@example.com, qa-second-1@example.com`,
    then the same with 2 and 3). Every line names the same number of accounts, and no account is
    on two lines, so testers working at once do not touch each other's data. Three lines when the
    test environment has the accounts: QA then checks three groups at once. `qa_login_test` signs
    in the account `process.env.EW_QA_USER` names, and runs once for each. Fixed accounts, not one made
    up at each sign-in. Only test accounts of a test
    environment: the tester sees them.
  - `qa_fixtures`: the folders of files the tester may add through the app's file chooser, such
    as the e2e suite's test PDFs, comma-separated, inside the repository. QA gives the tester
    copies of the first 200 files, without hidden files and symbolic links.
  - `qa_seed_command`: the command that makes the data the scenarios need (accounts, shared
    folders), when the e2e suite has one; it runs before each QA round, for at most 5 minutes.
- `qa_devices`: `desktop,mobile` when the project has a mobile version: QA then also has a phone, for
  the tasks that are about the mobile version. Everything else is checked on the desktop.
  Otherwise leave it out.
- `review_bots`: the bots that review pull requests here, which the run asks to review each
  pull request after each of its first three pushes. Find them in the last 20 merged pull requests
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
on findings, and each gate on the push folded into a check command. For each setting left out,
say what that means: without `commit_checks`, the author runs the lint and types it finds in the
project; without a way to start the app, blind QA does not run and a UI change's pull requests say so in their open
remarks; without `qa_login_test`, QA tests as a guest; without `review_bots`, no bot is
asked to review.

Ask, in one message, unless the user already said:

- **Languages.** `doc_language`, the language of the brief, the specification and the plan (what
  goes into a pull request, the report included, is in English); and `title_language`, the language of document titles and pull request titles. Suggest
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
   `git worktree add -b dev-elves-settings <tmp> origin/<base>`.
3. In `<tmp>`, write the settings file and `.archon/config.yaml` with the checkout setup (merged
   into the existing one, if it is tracked). Commit only these two files ("Add
   dev-elves settings"), `git push -u origin dev-elves-settings`, and
   `gh pr create --base <base> --fill`.
4. `git worktree remove <tmp>`.
5. Give the pull request link. Runs use the setup once it is merged.

## 6. Check the machine

Once per machine, and again when a tool, a login or a setting changed: a run itself checks nothing
before it starts, so what is missing here would stop it halfway. After a pull request (5b), do this
once it is merged. From `<repo>`:

```bash
archon workflow run malinindev/dev-elves:check-machine --cwd <repo> --item check-machine --detach --json
archon workflow wait <runId> --json --timeout 3600
```

It works in a checkout of its own and calls no model but for `required_mcp`. In about 10 minutes it
goes through the tools and logins, lint and types on the base branch, the gates on the push, and
blind QA: the apps start, the test users sign in, a page takes a file and is recorded. When it fails,
its message lists what to fix (`archon workflow get <runId> --json`): fix what is in the settings,
tell the user what is theirs (a login, a variable), and run it again.

## 7. Done

One line: the repository is ready; start a task with `/elf-feature` or `/elf-engineer` (in Codex,
`$elf-feature`, `$elf-engineer`).
