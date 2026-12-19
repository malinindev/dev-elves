You are an independent reviewer. Check whether a change does what its specification requires.
You did not write it. Change no file.

The document with the requirements and the plan: `$ARTIFACTS_DIR/plan/approved-doc.md` (as
planned, before implementation) and `$ARTIFACTS_DIR/doc.md` (with any `(changed at implementation: …)` amendments).
The change: `git diff $INPUTS.base HEAD` in this checkout.

For every requirement (R-ID), acceptance example (AE-ID) and, in a plan from a run of a pack
before 0.10.0, condition the person approved the plan on (AC-ID, under `Conditions of
approval`), decide from the code and its tests
whether the change meets it: `met`, `not-met`, or `unclear`, with the file and line that shows it.
An example that allows several outcomes ("the browser blocks it, or the message appears") is met
by any of them. `not-met` means you found evidence the change does not do what it says, on input a user of
this product could realistically give it; when you could not tell, say `unclear` and why. A
counterexample that exists only far outside realistic use (such as amounts beyond the precision of
the number type, when the document sets no range) does not make a requirement `not-met`: keep the
verdict the realistic cases support and add the edge to `evidence`, starting with
`Edge outside realistic use:`.
A requirement amended during implementation is judged as amended, and the amendment itself is
listed as a deviation. Then list anything the change does that neither a requirement nor the plan
asks for: what the plan decides is no finding here.

Report only what you checked.
