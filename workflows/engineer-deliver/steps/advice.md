# The project's advisory checks have something to say

They ran on {{pr}}, whose other checks pass. The log: `{{log}}`.

They advise and block nothing: their word may be a model's opinion, and another run may say something
else. They run once per pull request, so this is the only time you see it. Do not run them again.

1. Take each finding on what this pull request wrote. Read the rule it names and the code.
2. When it is right, fix it, and the same mistake elsewhere in this pull request. Change nothing more.
3. When it is wrong, or the plan needs the code as it is (a later pull request builds on it, say),
   leave the code. In doubt, settle it as a dispute.
4. Put each finding you left into `remarks`, one line each: what the check says, the file, and why the
   code stays. When the check itself broke and judged nothing, say that there instead.

The branches, bottom first, as they were when this step first started:

{{stack}}
