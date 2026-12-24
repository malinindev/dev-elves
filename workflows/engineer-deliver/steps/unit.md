# Build unit {{unit}}: {{title}}

It belongs to {{pr}}. {{first}} What this pull request has changed so far: `git diff {{below}} HEAD`.

Read the unit's section of the plan and the requirements it cites. When the plan names an original
the result must look like, look at that original before you write the code. Build this unit and
nothing of later ones: the test, then the code, then one commit (or a few, each green). Lint, types
and the review come later, once for the whole pull request.

A requirement that cannot be met as written is not quietly bent: return `stuck` with the conflict.
