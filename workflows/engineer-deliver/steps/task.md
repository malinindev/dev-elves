# {{heading}}

{{part}} {{first}}

1. **Understand it.** Read the task whole, the repository's rules for the files it touches, and the
   code it changes with its callers. When the task names an original the result must look or work like,
   or has a screenshot or a design, look at that first.
2. **Look for what is there.** The design system, the installed packages and the code around may
   already do it. Take the ready-made one before you write your own. Of a simple way with a small flaw
   and a complex one without it, take the simple one.
3. **Decide what is unclear** with Codex, as in "Disputes": the reading that fits the task's words and
   the code best. Nobody can be asked.
4. **Plan it**, as far as the task needs it: a line or two for a small one. Append it to `{{doc}}` as a
   section `## Plan`: what changes, what shows that it works, and the pull requests, bottom first,
   with what goes into each. {{split}} Nobody approves the plan: go on at once. When it is
   there already, correct what you now know better, the pull requests still to come included.
5. **Do this pull request whole and nothing else**, in the smallest change that does it. A bug: a test
   that fails for its cause first, then the fix, there where the cause is.
6. **Commit**, in one commit or a few, each green. Lint, types and the review come next, in a step of
   their own.
7. **Write down your choices** in a section `## Decisions` of `{{doc}}`, ten lines at most: how you read
   what was unclear and why, and each flaw you left knowingly on a line of its own that starts with
   `Known limitation:`; it goes into the pull request from there, so leave it out of `remarks`. Nothing to
   say: no section. Never change the task itself.

Return in `name` what this pull request does, in a few words, and in `later` the same of each one still
to come, bottom first: once this one is reviewed, you get the first of them as your next step. Empty
when this one ends the task: what is neither done nor in `later` is lost.

The size of the task is no reason to stop. Return `stuck`, with the reason in `summary`, when it needs a
decision only a person can make, or cannot be done as asked: no part of it is quietly dropped or bent.
Find that out before you write the code. When there is nothing to change, because the code does it
already, commit nothing and say so in `summary`.
