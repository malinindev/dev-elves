# Fix what QA and the requirements check found

Round {{round}}. Fix all of it in this step:

{{findings}}

For each one:

1. Reproduce it with a test that fails for the reason given. What only the eye can judge (a layout,
   an overlap) needs no test: QA looks at it again.
2. You cannot reproduce it: change nothing for it, and list it in `unconfirmed` with its `id` as
   written above and in `why` what you ran and saw.
3. Fix the cause, on the branch it belongs to, and look for the same mistake elsewhere in the change.
4. A window that looks wrong (`L` and a number) is yours when this change made it so. When it looked
   the same on `{{base}}`, change nothing and list it in `older`, with `why` in a few words.
5. What is only a `Known limitation:` of the plan, no worse than the plan says, or another thing it puts
   out of scope: change nothing, and list it in `unconfirmed`, with that line of the plan as `why`.

When all is fixed, once: the tests you added and those of the files you changed, and
{{after_fix}}
Then commit. No review follows. {{push}}

A tester sees only the app, so an account of theirs may describe the effect and not the cause. How
contradictions of the specification were settled is in `$ARTIFACTS_DIR/qa/decisions.md`, when it
exists, and binds you as it did them.

{{affected}}

The branches, bottom first, as they were when this step first started:

{{stack}}
