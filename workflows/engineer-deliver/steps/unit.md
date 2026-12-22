# Build unit {{unit}}: {{title}}

It belongs to {{pr}}. {{first}} What this pull request has changed so far: `git diff {{below}} HEAD`.

Read the unit's section of the plan and the requirements it cites. Build this unit and nothing of
later ones: the test, then the code, then the quick checks, then one commit (or a few, each green).
When the unit shows a user something, open it once in the running app before you commit, if the
project can start one here.

A requirement that cannot be met as written is not quietly bent: return `stuck` with the conflict.
A review of an earlier pull request may be running in the background; its findings come as a step
of their own.
