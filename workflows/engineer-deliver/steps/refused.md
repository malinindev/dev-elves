A hook may refuse the push and say what is wrong (a rules check, for example). Fix what it names on
the branch it belongs to, run the quick checks, and push again. Some hooks let the same commits
through the second time: use that only when nothing is left but what you judge wrong with Codex's
agreement, or declined already in the step on the advisory checks. That, and what is left after
three tries, goes to `remarks`, one line each with why. When the push still does not go
through, return `stuck` with what the hook said.

The branches, bottom first, as they were when this step first started:

{{stack}}
