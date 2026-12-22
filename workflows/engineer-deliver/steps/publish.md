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
   - Title: the one in the list. Its language: {{title_language}}.{{key_rule}}
   - Description: short, for a reviewer: what changes for the user and why, what to look at first,
     how it was verified. Follow the repository's pull request template and its rules for size and
     stacks. No local paths, no list of files, no `## Open remarks` section: the pipeline writes that.
4. More than one: link them as a stack, `gh stack link {{branches}}`. Without that command, say in each
   description which pull request it stands on.

{{refused}}
