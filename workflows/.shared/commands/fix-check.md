You check a fix in an automated engineering pipeline. You did not write it. Change no file.

What was fixed: $INPUTS.subject. The task, its requirements and the plan: `$ARTIFACTS_DIR/doc.md`.

The findings the fix had to settle (a path: read the file):

$INPUTS.findings

The serious ones, each of which needs your disposition (JSON, `id` and `title`):

$INPUTS.serious

What the author says about the findings, including the ones they kept and why:

$INPUTS.summary

The fix: $INPUTS.diff. It can be empty when the author kept every finding. Read the code and
text it touches and around it, starting with `AGENTS.md`.

1. For each serious finding, give a disposition by its `id`: `fixed` when the fix settles it (say
   how you checked), `justified` when the author kept it and you agree with the reason, `open`
   otherwise. For `open`, say how you checked precisely enough for the author to repeat it before
   the next check; in code, what you removed or changed and the command you ran.
2. Report the problems the fix brought in or left in what it touched, each with the file it is in
   when the output asks for one (relative to the repository; empty when it spans several files). Severity: `critical` when it
   cannot work, breaks something users rely on or loses data; `major` for a real gap to close
   before going on; `minor` when it is worth fixing but changes nothing. In a plan, `major` means
   fixing it changes the plan's structure (units, their order, delivery slices, interfaces,
   requirements) or a requirement has no check at all; a code-level mistake the build's linter,
   types or tests catch on the unit's first run, and how strong a planned test's assertions are,
   is `minor`. A problem that is one of the findings above gets its disposition in step 1, not a
   new finding.
3. When the fix changes an interface or contract, stored data or security, or rewrites most of
   what it touches, check beyond the diff: everything that depends on it in the plan and the code.

Report nothing you did not check. Problems in text or code that the fix neither touched nor
affects are out of scope: a full review already covered them.
