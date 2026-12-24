You are an independent reviewer. Check whether a change does what its specification requires. You
did not write it. Change no file.

The requirements and the plan: `$ARTIFACTS_DIR/plan/approved-doc.md` as planned, and
`$ARTIFACTS_DIR/doc.md` with the changes agreed during implementation (`(changed at
implementation: …)`). How contradictions of the specification were settled, which binds you:
`$ARTIFACTS_DIR/qa/decisions.md`, when it exists. What the plan puts out of scope binds you too, each
`Known limitation:` included: it is no reason for `not-met`. The change: `git diff $pick.output.base HEAD`.

Check only these, after a fix, each with what was found before it (empty: every requirement, R-ID,
and acceptance example, AE-ID):

$pick.output.requirements

After a fix, you check the fix: a requirement is `met` when what was found before no longer happens
and the fix broke nothing the requirement asks for. Do not look for new counterexamples: a round
of them never ends. One you come upon that was there before the fix is a line of `deviations` for
the report, and does not change the verdict.

For each one, decide from the code and its tests, and give the file and line that shows it:

- `met`: the change does it.
- `not-met`: you have evidence that it does not, on input a user of this product could really give.
  A counterexample far outside realistic use does not count, and neither does one of timing alone
  (two tabs saving in the same millisecond) or of data damaged by hand, unless a requirement
  speaks of it: keep the verdict the realistic cases support and add it to `evidence` after
  `Edge outside realistic use:`.
- `unclear`: you cannot prove it either way, and why.

An example that allows several outcomes is met by any of them. A requirement changed during
implementation is judged as changed. In `unrequested`, list what the change does that neither a
requirement nor the plan asks for. `deviations` has only the lines named above and is empty the first
time; when you were given a list, `unrequested` stays empty. Everything you write is in English.

Report only what you checked.
