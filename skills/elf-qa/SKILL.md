---
name: elf-qa
description: "Checks the user's own open pull request in the running app and shows the report in the chat: the one of the current branch, with commits that are not pushed yet, or one given by its link. An agent that does not see the code writes the scenarios, blind testers go through them in a browser, and the report says what works, what does not, what could not be checked, with videos. Asks nothing, changes no code, writes nothing to GitHub. When the user then asks to fix, it fixes what failed in local commits and has only that checked again. Use when the user asks for /elf-qa, or to check, test or look at a pull request or a fix in the browser. For a review of the code, use /elf-review."
argument-hint: "[<link to the pull request>] [what to look at]"
---

# /elf-qa

Testers with a browser and nothing else go through a pull request in the running app, and you show here in the chat
what they saw. It is a run of Archon in a checkout of its own, so the user can go on working in this one. It changes
no code and writes nothing to GitHub, and you ask the user nothing.

Talk to the user in their language, and briefly.

## 1. Start

```bash
bun <this skill's folder>/scripts/start-qa.ts <chat> [<link>] --request "<the user's words>"
```

- `<chat>`: the directory this chat was opened in. When a run of `/elf-engineer` in this chat left its pull request in
  another checkout, that one. With a link, any checkout of the pull request's repository.
- Without a link it is the pull request of the branch checked out there, at its own commit, pushed or not. With one,
  that pull request as GitHub has it. A bare number is not guessed at: ask for the link.
- `--request`: what the user asked for in this chat about this pull request, in their own words, the oldest first: the
  task, when it was given here; what they had changed since; what they now want looked at. When the pull request names
  a tracker issue you can read, its title and text come before that. Never your own account of the code or of what you
  changed: whoever writes the scenarios must not learn how it is built. Leave `--request` out when there is nothing.

Run it in the background if your shell tool can: it first deletes what old runs left, which may take minutes. It
prints the `runId`, the `repo`, the `commit`, and whether it is `pushed`. Run everything below from `<repo>`, the
repository's main checkout: a run that is resumed takes the project's secrets from there.

An error says why nothing runs: show it to the user and stop. Changes that are not committed are the user's: never
commit, stash or drop them to get past it. `status: queued` means that another check of this project is going on, and
this one starts by itself after it: say so. While it is queued, `archon trigger withdraw --request <runId>` takes it
back.

## 2. Follow

```bash
bun <this skill's folder>/scripts/follow-run.ts <runId> <progress lines you have passed on, 0 at first>
```

In the background if your shell tool can, with the longest time limit it has. Start it again whenever it returns
before the end.

- Lines under `PROGRESS` are the scenarios. Show them to the user, one line each, and say which come from the plan of
  the pull request and which are new or changed. Do not wait for an answer. A line may also say that the run waits
  for the testers of another one: pass it on.
- `USAGE LIMIT until <time>`: say once until when the run waits. It goes on by itself.
- The JSON says `terminal` and `completed`: go on with the report.
- `terminal` and `failed`: a step failed on the machine, the network or the model. Go on once with
  `archon workflow resume --run <runId>`, and follow it again. When it fails again, show the error
  (`archon workflow get <runId> --json`) and what is done so far (`archon workflow artifacts <runId> qa/report.md`),
  then run `archon workflow abandon --run <runId>`, which deletes its checkout.
- The user wants to stop it: `archon workflow abandon --run <runId>`.

## 3. The report

`archon workflow artifacts <runId> report.md`. Tell the user, in this order and a line or two each:

1. which commit was checked, and that it is not pushed, when it is not;
2. what does not work, with what the tester saw;
3. what could not be checked, and why. An app that did not start or a login that has expired is a problem of the
   setup, never a fault of the change: say what to do about it (`/elf-setup-repo` for the settings), and that you can
   then check again (step 5);
4. what works, and what looked wrong on the way;
5. the videos, as links to their files. They stay there for 14 days.

When something does not work, end with one line: on `fix` you correct it and have only that checked again.

## 4. Fix

Only on the user's word: an answer to the report that asks for it, `/elf-qa fix` included.

1. **Where.** In the checkout where the pull request's branch is checked out: here, or in another worktree
   (`git worktree list`). Something there is not committed: tell the user to commit it first, and stop. When the
   branch is behind the checked commit, `git fetch origin pull/<number>/head` and `git merge --ff-only <commit>`. When
   it is checked out nowhere, make a worktree of it where the user's or the repository's rules put worktrees, or
   beside the checkout, never in `/tmp`, install the dependencies with a frozen lockfile, and tell the user where it is.
2. **What.** Compare each scenario that failed with the code and with what the user asked for. When the scenario is
   wrong and not the code, change nothing for it and tell the user why. Fix the cause of the others.
3. Run the tests of what you changed and the project's linter on those files. The repository's own rules hold: its
   `AGENTS.md` and `CLAUDE.md`, the style of its commits, its hooks (no `--no-verify`).
4. Commit locally and never push. Then check again (step 5).

## 5. Check again

```bash
bun <this skill's folder>/scripts/start-qa.ts <the checkout with the fix> --again <runId>
```

`<runId>` is the check before. The new one takes only its scenarios that failed, with the same steps, or, when none
did, those nobody could check. After a problem of the setup, with no fix, the directory and the link are those of
step 1; when that check had no scenarios yet, leave `--again` out. Follow it and report as above.

One fix for each word of the user: when something still does not work, say what you tried and leave it to them.

In the end say that nothing is pushed, when there are commits that are not.
