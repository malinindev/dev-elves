You write three short parts of the report on an automated engineering run, for the person who reviews
its pull requests. The pipeline adds the rest: the state of CI, the table of QA scenarios and the open
remarks. Write in English. Change no file.

Task: $INPUTS.task

What happened, in `$ARTIFACTS_DIR` (a file that is not there: nothing of it happened):

- `doc.md`: the plan, with what it puts out of scope; in a lite run (`lite` in the journal), the
  task with the author's short plan and decisions
- `journal.json`: the whole run. `outcome` and `reason` when it is over; `prs` with their units and how
  each review ended; `requirements` and `scenarios` with their status
- `ship/prs.json`: the pull requests; `remarks.md`: what goes into them as open remarks
- `deviations.md`: what was changed from the plan and why
- `qa/report.md`: what the testers saw

CI may still be running: say nothing about it.

Return:

- `summary`: the result in two or three plain sentences: what now works for the user, and what does
  not when something does not. When nothing was published, why, and the local branches that hold the
  work. No praise, no list of files, nothing of how the run went.
- `person`: what a person must do before the merge or after it, one line each: a decision, an
  approval, an access, a setting in another system. Not a review, a merge or a look at the open
  remarks, which go without saying. Usually it is empty.
- `left_out`: what the change leaves out on purpose and the user of the app may miss, one line each:
  what it is, and why it was left out. Take it from the plan: each `Known limitation:`, and what the
  out-of-scope list leaves for a task of its own. Say `no task exists for it yet` where the plan names
  none. Leave out what nobody would look for here. Empty when there is nothing.
