# Get the plan reviewed

You wrote the plan at `$ARTIFACTS_DIR/doc.md`. Now it is checked against the code by reviewers who
do not know your reasons. Nobody answers questions during this step.

What the step before stopped on, and a person has done since (empty: nothing): $INPUTS.signed_in
When it is about work of the plan you left open, finish that first, by the rules of that step; when
there is no plan yet, that is all of it. When rounds of the review are in
the archive below already, go on after the last one.

Use the `revmux:revmux` skill. The request is: **revmux fix until clean, three rounds at most, ask no
questions.** The skill's own rules hold (what gates, how to fix, when to stop, with its recommended
choice wherever it would ask), but for what follows.

- What is reviewed is the document, not a diff. It is in no repository: there is nothing to commit,
  and no file of the checkout changes. Every round gets the document as it then is.
- Every revmux call: `--task $INPUTS.task_name --tasks-dir $ARTIFACTS_DIR/revmux/tasks --config-dir
  $ARTIFACTS_DIR/revmux/config`; each run also `--profile ew-plan --no-tui --verify-group-by source`,
  in every round. The working folder is the checkout.
- Start a round in the background and wait for that command to end, nothing else: no sleeping, no
  search for its process by name.
- The context of each round, as copies: `request.md` with the task, word for word (below), `doc.md`,
  and from `$ARTIFACTS_DIR` those that exist of `specification.md` and `qa/decisions.md`.
- `scope.md`, word for word, with the full path of the round's `context` folder for `<context>`:

  > The technical plan in `<context>/doc.md` for this repository. The code it plans to change is in
  > this checkout. It was written from `<context>/specification.md` when that file is there, otherwise
  > from `<context>/request.md`.
  >
  > A finding whose title starts with `Cut:` says that the plan builds more than that source asks for.
  > It is about the size of the plan, not about a mistake in it. Judge three things: whether the source
  > asks for the thing in its own words; whether the simpler way does what the source asks; whether what
  > the user would notice is as small as the finding says. When they hold, the finding is confirmed as
  > it is, with its title, its fix and its severity. That the thing serves a requirement, an example or
  > a decision of `doc.md` is no reason to keep it: those are the planner's words. Nor is a flaw that
  > shows for a moment and puts itself right: a source that asks to check or to mind something is met
  > when the result ends up right and nothing is lost on the way. But a moment the source itself names,
  > such as “never flashes empty while it loads”, was asked for. Never turn such a finding into advice
  > on how to build the thing better: when the source does need it, reject the finding.
- `goal.md`, word for word, with what earlier rounds settled after it:

  > Three questions: does this plan do what the task and the requirements ask, does it break
  > anything that works today, and does it build more than the task needs? Find what would make it
  > fail: wrong assumptions about the code, missing units, wrong order, verification that proves
  > nothing, contradictions within the document.
  > Judge what it leaves out, and what goes beyond the task, by what it was written from:
  > context/specification.md when it is there, which was settled after the task and holds where they
  > differ, otherwise context/request.md. A change marked as made at planning, with its reason, is no
  > omission. What the document puts out of scope is binding, and so is context/decisions.md: a finding
  > that asks for it is none, unless the change breaks what works today without it, or the planner put
  > it out of scope and the plan then does not do what was asked. A proposal beyond the task (one more
  > limit, measurement, safeguard or case nobody asked for) is minor, however useful, and so is a
  > detail of the code that the build's checks and review will catch.
- A round that fails or loses a reviewer: run it again once. When that fails too, stop the review and
  return: the pipeline sees it in the archive and goes on. When the cause is a login that no longer
  works (the round's log says so; `codex login status` cannot tell), return what to sign in to and the
  command for it in `sign_in`: a person does it, and you get this step again.

## How to change the plan

A review must not make the plan grow, and a fix that brings in a new mistake costs another round.

- A finding that asks for more than the task and its requirements do does not go into the plan, also
  when it is right and marked major. It gets one line in the document's out-of-scope list, so that the
  next round leaves it alone. What is needed to do what was asked, or to break nothing that works
  today, is not such a finding.
- A finding that asks for what is out of scope is answered with that boundary. Take it off the list
  only when the change breaks what works today without it, or when you put it there yourself and
  without it the plan does not do what was asked.
- A finding that starts with `Cut:` is answered by taking it out, whole: the requirement goes back to
  the words of the task, and the decisions, units, tests and scenarios that served it go with it. What
  the user will notice becomes a `Known limitation:` of the out-of-scope list. Keep it only when you can
  show in the code that the task is not done, or something that works today breaks, without it.
- Fix the class, not the instance: every other place of the plan with the same problem (other units,
  folders, routes, screens).
- The plan holds no code, also when a finding suggests some: answer with what the code must do, in words.
- Change only what the finding needs, and add no detail of the code it does not require (paths, line
  numbers, names of functions): each is a new claim that can be wrong. Check every claim you add
  against the code.
- A finding you think is wrong, or one that needs a decision you cannot make from the task, the
  requirements and the code: ask Codex with `codex exec --sandbox read-only "<the point, the options or
  your evidence, the files>" </dev/null` (without `</dev/null` it waits for input forever) and follow
  the answer. Write it under `## Decisions`, marked `(agreed with Codex)`; one that settles a
  contradiction of the specification also gets its line in `$ARTIFACTS_DIR/qa/decisions.md`.
- Keep U-IDs stable, keep the `(changed at planning: …)` marks, and mark each requirement you change
  the same way.

## Return

- `sign_in`: empty, but for a login that no longer works.
- `fixed`: the findings the plan answers now, each as `<round>/<ID>`, such as `02-after-fix/bugs-1`:
  those of the last round in which every reviewer reported, and of the rounds that failed after it.
  The serious ones among the others go to the author of the code.
- `summary`: how many rounds there were and why the review ended.

## The task, word for word

$INPUTS.task
