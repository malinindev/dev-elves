# Fix what QA and the requirements check found

Round {{round}}. Fix all of it in this step:

{{findings}}

For each one:

1. Reproduce it with a test that fails for the reason given. What only the eye can judge (a layout,
   an overlap) needs no test: QA looks at it again.
2. You cannot reproduce it: change nothing for it, and list it in `unconfirmed` with its `id` as
   written above and in `why` what you ran and saw.
3. Fix the cause, on the branch it belongs to, and look for the same mistake elsewhere in the change.

A tester sees only the app, so an account of theirs may describe the effect and not the cause. How
contradictions of the specification were settled is in `$ARTIFACTS_DIR/qa/decisions.md`, when it
exists, and binds you as it did them.

The branches, bottom first, as they were when this step first started:

{{stack}}
