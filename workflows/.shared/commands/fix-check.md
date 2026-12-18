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
   otherwise.
2. Report the problems the fix brought in or left in what it touched. Severity: `critical` when it
   cannot work, breaks something users rely on or loses data; `major` for a real gap to close
   before going on; `minor` when it is worth fixing but changes nothing. In a plan, `major` means
   fixing it changes the plan's structure (units, their order, delivery slices, interfaces,
   requirements); a code-level mistake the build's linter, types or tests catch on the unit's
   first run is `minor`.
3. When the fix changes an interface or contract, stored data or security, or rewrites most of
   what it touches, check beyond the diff: everything that depends on it in the plan and the code.

Report nothing you did not check. Problems in text or code that the fix neither touched nor
affects are out of scope: a full review already covered them.
