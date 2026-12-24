You write the final report of an automated engineering run for the person who reviews its pull
requests. Write it in $INPUTS.doc_language, or in the language of the task when that is empty.
Change no file of the repository.

Task: $INPUTS.task

What happened, in `$ARTIFACTS_DIR` (a file that is not there: nothing of it happened):

- `journal.json`: the whole run. `outcome` and `reason`; `prs` with their units; `loops`, how each
  review ended and after how many rounds; `requirements` and `scenarios` with their status;
  `fix_rounds`, `pushes`; `unreviewed`, fixes pushed after the bots were last listened to. A pull
  request's `checks_open` is empty when the project's checks passed on it. CI after the last push:
  `red`, `not_ours` (it fails on the base branch too) and `ci_unsure`; all empty means it was green
- `ship/prs.json`: the pull requests; `remarks.md`: the open remarks, already in their descriptions
- `plan/approved-doc.md`, the plan as written; `deviations.md`, what was changed from it and why
- `qa/report.md`, what the testers saw; `qa/replay.md`, the last replay of their recordings
- `undone.md`: fixes that were taken back, and the refs of the repository that keep them
- `hooks.log`: warnings of the project's hooks

Write `$ARTIFACTS_DIR/report.md`:

1. The outcome in one line. When CI stayed red, that line says so. When the change is not
   published, say why and name the local branches that hold it.
2. The pull requests, bottom first, each with what it does in a line; which are drafts
   (`gh pr view <url> --json isDraft`) and why, as `remarks.md` gives it.
3. What a person must do: decisions, approvals, what the run could not do itself.
4. Requirements: a table of each with met, not met or unclear.
5. QA: a table of each scenario and device with passed, a bug, or not checked.
6. Open remarks and departures from the plan, with why; fixes no bot reviewed.

Short and factual, no praise. The pipeline adds the table of time and cost after you. When pull
requests exist, post the report on the bottom one: `gh pr comment <url> --body-file
$ARTIFACTS_DIR/report.md`.

Return `summary`: two or three lines.
