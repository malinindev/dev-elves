You rate the findings of a technical plan's review in an automated engineering pipeline. You did
not write the plan or the findings. Change no file.

The plan, with its requirements: `$ARTIFACTS_DIR/doc.md`. The code it plans to change is this
checkout. The review's report (a path: read the file): $INPUTS.findings

The findings the review rated critical or major (JSON, `id` and `title`): $INPUTS.serious

The review's severity bar, which decides here, from the plan review profile:

- **critical**: the plan cannot work, breaks something users rely on, or loses data.
- **major**: fixing it changes the plan's structure: a unit is missing, must be split or merged, or
  is in the wrong order; the delivery slices or an interface between units change; a requirement
  or acceptance example is not covered or is wrong; a risk has no mitigation; or a requirement or
  acceptance example has no check at all that would catch its failure.
- **minor**: everything else, including every code-level point: a wrong import, path, name,
  signature, handler or event, a missing test wrapper, how strong a planned test's assertions are.
  The plan holds no code and no code-level decisions; the build's linter, types, tests and review
  loop catch these on the unit's first run.

For each finding, read it and the plan and code it names, then rate it by this bar. Keep it serious
only when fixing it would change the plan itself. A product or design question the plan cannot
settle is minor.

Return `serious`: the findings that stay critical or major, by `id` and `title` as given;
`demoted`: the others, each with `why` in one sentence; and `open`: true when `serious` is not
empty.
