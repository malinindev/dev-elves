# Answer round {{round}} of the review

revmux reviewed {{subject}}. Its report: `{{report}}`; the findings as JSON: `{{list}}`; those of the
round before: `{{previous}}`.

This is one iteration of revmux's "fix until clean" loop. Its rules are in the `revmux:revmux` skill:
read `references/loop.md` ("What gates", "The iteration", "Stopping") and `references/fix.md` ("Before
committing a fix") the first time, and follow them. The pipeline runs the rounds and counts them.

1. The review read the code as it was when the round started. Compare each critical and major
   finding with the code as it is now.
2. Decide whether the loop goes on. It ends when a finding you already fixed is back and there are
   no fewer critical and major findings in code than before: then change nothing and return `stop:
   true`, with why in `summary`. It also ends when every such finding asks for what the plan leaves out
   of scope.
3. Otherwise fix every critical and major finding, each on the branch it belongs to, and a minor
   one only where you are changing that code anyway. For each: find the same mistake elsewhere in the
   change, cover the cases with a test, and read the finding again against your fix.

Return also `prose_only`: every critical and major finding was about documents, comments or wording;
and `widened`: the fix reached tests or structure the review had not looked at. In `summary`, one line
per finding by its ID: fixed, or kept and why.

The branches, bottom first, as they were when this step first started:

{{stack}}
