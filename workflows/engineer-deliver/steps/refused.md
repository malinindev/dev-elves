A hook may refuse the push and say what is wrong (a rules check, for example). Fix what it names on
the branch it belongs to, run the quick checks, and push again. Some hooks let the same commits
through the second time: do not use that; fix first. What is left after three tries, and what you
judge wrong with Codex's agreement, goes to `remarks`, one line each. When the push still does not go
through, return `stuck` with what the hook said.

The branches, bottom first, as they were when this step first started:

{{stack}}
