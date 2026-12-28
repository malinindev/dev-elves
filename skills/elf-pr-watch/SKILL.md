---
name: elf-pr-watch
description: "Keeps an eye on the user's own pull request, given by its link, until it can be merged: looks every 20 minutes and makes a pass of /elf-pr whenever comments wait, CI is red or the branch conflicts. Says when it can be merged, was closed or needs the user's decision, and never merges. Watches for 4 hours, or for as long as the user says. Use when the user asks for /elf-pr-watch or to watch or follow their pull request. For a single pass, or somebody else's pull request, use /elf-pr."
argument-hint: "<link to the pull request> [how long: 4h, 90m, 2d]"
---

# /elf-pr-watch

One loop: look at the pull request, call `/elf-pr` when something waits, look again. It asks nothing and never
merges. Talk to the user in their language, and briefly.

It watches for 4 hours, or for as long as the user said (`12h`, `90m`, `2d`; put their words into this form).
Say in one line that you are watching, for how long, and that it ends with this session. Then:

**1. Look.**

```bash
bun <this skill's folder>/scripts/pr-state.ts <link> --watch 4h
```

It prints `until`, the moment the watch ends. In every later look give that moment in place of the length, so that
the time is counted once.

Run it from a checkout of the pull request's repository. Without a link leave it out the first time: it takes
the pull request of the current branch, and its `url` is the link of every later look and pass. It looks at
once and then every 20 minutes, without a model, and ends when there is something to do or to say, or after
two hours.
Start it in the background with the longest time limit the tool has, and end your turn: its end wakes
you. Where nothing wakes you, as in Codex, keep waiting for the command itself.

**2. Go by its `status`.**

| `status` | What you do |
| --- | --- |
| `work` | One pass of the `elf-pr` skill over this link, the whole of it. Then step 1 |
| `wait`, `time_over: true` | The time is over: say what is still missing (`why`) and stop |
| `wait` | Nothing happened for two hours. Step 1 again, without a word |
| `ready` | Say that it can be merged, with the link, and stop |
| `blocked` | Say what holds it (`why`): only the user can move it on. Stop |
| `closed` | Say whether it was merged or closed, and stop |
| `theirs` | It is not the user's: say that `/elf-pr` reviews it, and stop |

A command that failed says why: tell the user and stop.

**3. In every pass of this watch:**

- The bots are asked for a review again once in the whole watch, in the first pass that pushes. In later ones skip
  `ask_again.bots`. People are asked in every pass that has any on its list.
- When it left something for the user to decide, say what and stop watching.
- Its report to the user is one or two lines: what came in and what became of it.
