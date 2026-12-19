Read the final plan at `$ARTIFACTS_DIR/doc.md` and return its execution data exactly as the
document states it. Change no file. Do not improve the plan; copy what it says.

- `units`: every Implementation Unit in order, with its U-ID, a short title and the U-IDs it
  depends on.
- `scenarios`: the acceptance examples a person can check through the app's interface without
  reading code, each as an ID (the AE-ID, or a new `QA<n>` for a reproduction step), a title,
  and steps written for a tester: what to do from the app's start page, and what must be seen.
  The tester gets the app's address separately: name no host, port, command or file, and say
  nothing about how the change is built. Empty when the change has no visible behaviour.
- `slices`: the delivery slices, each a short kebab-case name and the U-IDs it contains, bottom
  of the stack first. Empty when the plan ships as one pull request.
- `summary`: four to eight lines for the person reviewing the pull requests: the approach, the units,
  every `(changed at planning: …)` mark, and the open risks.
