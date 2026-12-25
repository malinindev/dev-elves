# Publish the pull requests

The work is checked. Publish these branches, bottom first:

{{prs}}

1. Learnings, before the first push: `/compound-engineering:ce-compound mode:non-interactive`, for
   what a reviewer or a test caught that contradicts what the repository's documents say or that
   the next developer would trip over. Usually there is nothing: then write nothing. Change only
   documents; commit on the top branch.
2. Push the branches: `git push --force-with-lease origin {{branches}}`.
3. Open a pull request for each that has none open (`gh pr list --head <branch> --state open`), with
   `gh pr create --base <its base> --head <its branch>`, adding `--draft` where the list says so.
   - Title: {{title}}. Its language: {{title_language}}.{{key_rule}}
   - Description, in English: short, for a reviewer: what changes for the user and why, what to look
     at first, how it was verified, and each `Known limitation:` in `$ARTIFACTS_DIR/doc.md`. Follow the repository's
     pull request template and its rules for size and stacks. No local paths, no list of files, no screenshots or videos, no `## Open remarks`
     and no `## QA videos` section: the pipeline writes those.
4. More than one: link them as a stack, `gh stack link {{branches}}`. Without that command, say in each
   description which pull request it stands on.
5. These open remarks go into the pull requests at the end. Check each against the code as it is now,
   and give in `settled` the numbers of those that no longer hold:

{{remarks}}

{{refused}}

When a hook made you change code: {{affected}}

The branches, bottom first, as they were when this step first started:

{{stack}}
