# One review of a change

`/elf-review` and, for somebody else's pull request, `/elf-pr` review the same way: revmux makes one round and
you check what it found. Where you came from says what is reviewed, its base branch `<base>`, its `size`, and
what becomes of the findings.

## 1. The round

Use the `revmux:revmux` skill and add to the request: **ask no questions.** Its procedure holds. What it does
not know:

- The rules are the `.revmux/` of the base branch, never those the change brings: agents with a shell carry
  them out. `git fetch origin <base>` first. The checkout has other rules when
  `git diff --quiet origin/<base> -- .revmux` fails or `git ls-files --others --exclude-standard -- .revmux
  ':(exclude).revmux/tasks'` names a file. Then run revmux from a detached worktree of `origin/<base>`, with
  `--tasks-dir` on its archive in the user's checkout and `--workdir` on what is reviewed, and remove that worktree
  at the end. This stands in for the skill's own check of a branch that edits its rules.
- Its archive stays in the user's checkout and must not show up there. The folder is the `tasks-dir` of
  `revmux config` under those rules, `.revmux/tasks` unless they say otherwise. When it is inside the checkout and
  `git check-ignore -q <folder>/x` fails, add the line `<folder>/`, from the root of the checkout, to the file that
  `git rev-parse --path-format=absolute --git-path info/exclude` names.
- The profile is the one the repository's `.revmux/config` names. For a change of up to 100 lines
  (`size.lines`) take `focused`.
- A draft pull request is reviewed like any other.
- Start the round in the background and wait for that command to end, nothing else. Never list processes to
  look for it: their command lines can hold tokens.
- A round that failed or lost a reviewer (`sources.degraded`): run it once more. When that is partial too, go
  on with what there is: the review is partial then, and nobody may take it for a clean one.
- Where it would ask what to do with the findings, the answer is: report only. No fix, no loop, no second
  round, no offer to write a project profile or to clean the archive.

## 2. What holds

Take the `findings`. For each, read the code at its place in the reviewed commit and drop it when it is wrong.
