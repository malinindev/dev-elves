# Get this pull request reviewed until it is clean

It is {{pr}}{{units}}. Its changes: `git diff {{below}} {{branch}}`.
{{above}}

**1. Read it over once**, the whole diff. Look for code the repository already has and you wrote
again, and for comments and documents the change made untrue. Fix what you find.

**2. Check it once.** Run the test files this pull request adds or changes, and these commands:

{{before_review}}

Fix what fails and run that alone again. {{advisory}}

Commit. {{made}}

**3. The review.** Use the `revmux:revmux` skill. The request is: **revmux fix until clean, ask no
questions.** The skill's own rules hold: what gates, how to fix, how many rounds, when to stop, with
its recommended choice wherever it would ask. What it does not know:

- Scope: this pull request, commits `{{below}}..{{branch}}` on branch `{{branch}}`. Commit on this branch;
  a finding about code of a lower pull request is fixed there, by the rule of the stack.
- What to judge by: {{judge_by}}
  {{out_of_scope}}
- Every revmux call: `--task {{task}} --tasks-dir {{tasks_dir}} --config-dir {{config_dir}}`; each
  run also `--no-tui --verify-group-by source`. The config holds the project's rules as of the start of
  the work, so the check for a branch that edits its own rules is done.
- Start a round in the background and wait for that command to end, nothing else: no sleeping, no
  search for its process by name.
- After the fixes of a round, before their commit: the tests of what you changed, and the project's
  linter on the files you changed alone. No types and no lint of a whole package between rounds.
- Once no critical or major finding is left, the skill would ask a person what to do with the minor
  ones. The answer is: fix each confirmed one that a user would notice or that makes the code do the
  wrong thing, five at most, when the fix is small and stays inside this pull request. No round
  follows for that. The rest stay as they are.
- A round that fails or loses a reviewer: run it again once. When that fails too, stop the review and
  return `done`: the pipeline sees it in the archive and goes on. When the cause is a login that no
  longer works (the round's log says so; `codex login status` cannot tell), return it in `sign_in`
  instead.
- Commit locally and never push.

{{changed_below}}

**4. Once the review has ended**, and only when it made you change code, run once, for all of its fixes:

{{after_fix}}

Fix what fails, run that alone again, and commit. No round follows for that.

Return `done` when the review has ended, clean or not. In `fixed`, the findings you fixed after their
round, each as `<round>/<ID>`, such as `02-after-fix/bugs-1`: those of the last round in which every
reviewer reported, and of the rounds that failed after it. Every other one goes into the pull request as
an open remark, so do not repeat them in `remarks`. In `summary`, how many rounds there were and why the review ended.

The branches, bottom first, as they were when this step first started:

{{stack}}
