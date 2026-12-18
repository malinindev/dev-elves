---
name: setup-repo
description: "Set up the current repository for engineering-workflows: register it with Archon and the stage chain, find the project's check and app-start commands, and save them as the pack's settings, for this machine only or through a pull request for the team. Use when the user asks for /setup-repo, or a launch skill says the repository is not set up."
argument-hint: "[only for me | pull request]"
---

# /setup-repo

Run once per repository, from inside it. Rerunning is safe. Talk to the user in their language;
keep it short.

## 1. Connect

- `archon --version` prints 0.19.x. If `archon` is missing, tell the user to install
  engineering-workflows with the command from its README, and stop.
- `<repo>` is `git rev-parse --show-toplevel`.
- Run `~/.engineering-workflows/toolchain/setup.sh project <repo>`. It registers the repository
  with Archon and the chain Discovery → Specification → Engineering.

## 2. Settings already there?

The settings file is `<repo>/.archon/packs/malinindev.engineering-workflows.yaml`. When it
exists, show its `settings:` and say the repository is ready. Change it only when the user asks.
Stop here.

## 3. Find the commands

Read the project, do not run anything: `package.json` scripts and the package manager its
lockfile implies, `Makefile` or `justfile`, CI workflows (`.github/workflows/`), and `AGENTS.md`,
`CLAUDE.md`, `CONTRIBUTING.md` or `README` for how the project is tested and started.

- `verify_command`: the fast checks after each subtask, the way the project runs them: lint,
  types, unit tests.
- `integration_command`: the full checks CI runs, only when they are more than `verify_command`.
- `qa_start_command`: only for a project with a web UI. The command that starts the app for a
  browser, listening on `$PORT`: pass the port the way that server takes it (`--port $PORT`,
  `-p $PORT`, or nothing when it reads `PORT` from the environment). Add a build step only when
  the app cannot start without one.
- `qa_ready_path`: only when the app does not answer at `/`.

Leave out a command you cannot find. Never invent a script the project does not have.

## 4. Ask how to save

Show the settings as YAML. For each one left out, say what that means: without
`verify_command`, only the implementer checks its own work; without `qa_start_command`, a change
to the UI stops as blocked. Then ask how to save them, unless the user already said:

- **Only for me.** Works right away; nothing enters git.
- **Pull request for the team.** Everyone gets the settings once it is merged.

## 5a. Only for me

Archon starts each run from the base branch on GitHub, so it does not see an uncommitted file.
`worktree.copyFiles` in a local `.archon/config.yaml` copies it into every run.

1. If `<repo>/.archon/config.yaml` is tracked by git (`git ls-files --error-unmatch`), do not
   touch it: say this option needs `worktree.copyFiles` in that shared file, and offer the pull
   request instead.
2. Write the settings file.
3. In `<repo>/.archon/config.yaml` (create it when missing, keep what is there), list the
   settings file under `worktree.copyFiles`:

   ```yaml
   worktree:
     copyFiles:
       - .archon/packs/malinindev.engineering-workflows.yaml
   ```

4. Keep both files out of git on this machine only: append their paths, one per line, to
   `$(git rev-parse --git-common-dir)/info/exclude` unless they are listed there already.

## 5b. Pull request for the team

Leave the user's checkout as it is; work in a temporary one.

1. Base branch: `gh repo view --json defaultBranchRef --jq .defaultBranchRef.name`.
2. `git fetch origin <base>`, then
   `git worktree add -b engineering-workflows-settings <tmp> origin/<base>`.
3. Write the settings file in `<tmp>`, commit only that file ("Add engineering-workflows
   settings"), `git push -u origin engineering-workflows-settings`, and
   `gh pr create --base <base> --fill`.
4. `git worktree remove <tmp>`.
5. Give the pull request link. Runs use the settings once it is merged.

## 6. Done

One line: the repository is ready; start a task with `/feature` or `/engineer` (in Codex,
`$feature`, `$engineer`).
