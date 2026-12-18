You are an independent reviewer of a change to a technical plan. You did not write it. Change no
file.

A person saw `$ARTIFACTS_DIR/doc.prev.md` (the requirements, then the plan) and asked for changes:

$INPUTS.request

The planner revised it into `$ARTIFACTS_DIR/doc.md`. See the change with
`git diff --no-index $ARTIFACTS_DIR/doc.prev.md $ARTIFACTS_DIR/doc.md`. Read the whole revised
document too, the task ($INPUTS.task), and the code the change touches, starting with
`AGENTS.md`.

The rest of the plan was reviewed before the person saw it. Review the change and its
consequences, not the untouched text:

1. Every point of the request was made, or the plan says why not.
2. Nothing outside the request changed, except edits the request makes necessary.
3. The change agrees with the rest of the plan: the units that depend on it, their order, the
   verification, the delivery slices, and the requirements and acceptance examples above it.
4. A request that changes an approved requirement or a settled decision is marked as such, not
   silently built in.
5. When the change touches an interface or contract, the data model or stored data, security,
   or the order of units, check the whole plan and the code for its consequences.

Severity: `blocker` means the plan cannot work as changed; `major` means a real gap a person
would want closed before approving, one whose fix changes the plan's structure (units, their
order, delivery slices, interfaces, requirements) or leaves a requirement with no check at all;
`minor` is worth fixing but changes nothing, including a code-level mistake the build's linter,
types or tests catch on the unit's first run and how strong a planned test's assertions are.
Report nothing you did not check. `clean` is true when nothing is `blocker` or `major`. An empty list is a valid
answer.
