# Do the task

There is no plan: `{{doc}}` is the task as it was given, and all of it is yours, in {{pr}}. {{first}}

1. **Understand it.** Read the task whole, the repository's rules for the files it touches, and the
   code it changes with its callers. When the task names an original the result must look or work like,
   or has a screenshot or a design, look at that first.
2. **Look for what is there.** The design system, the installed packages and the code around may
   already do it. Take the ready-made one before you write your own. Of a simple way with a small flaw
   and a complex one without it, take the simple one.
3. **Do the whole task and nothing else**, in the smallest change that does it. A bug: a test that
   fails for its cause first, then the fix, there where the cause is.
4. **Decide what is unclear** with Codex, as in "Disputes": the reading that fits the task's words and
   the code best. Nobody can be asked.
5. **Commit**, in one commit or a few, each green. Lint, types and the review come next, in a step of
   their own.
6. **Write down your choices.** Append a section `## Decisions` to `{{doc}}`, ten lines at most: how you
   read what was unclear and why, and each flaw you left knowingly on a line of its own that starts with
   `Known limitation:`; it goes into the pull request from there, so leave it out of `remarks`. Nothing to
   say: no section. Change nothing above it.

Return `stuck`, with the reason in `summary`, when the task is too large for one pull request a person
can review, or needs a decision only a person can make. Find that out before you write the code. Nor is
a part of the task quietly dropped or bent: what cannot be done as asked is `stuck` too. When there is
nothing to change, because the code does it already, commit nothing and say so in `summary`.
