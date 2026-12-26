Read the final plan at `$ARTIFACTS_DIR/doc.md` and return its execution data exactly as the
document states it. Change no file. Do not improve the plan; copy what it says. Titles and steps are
in English, whatever the language of the plan: words the app shows stay as the app shows them.

- `units`: every Implementation Unit in order, with its U-ID, a short title and the U-IDs it
  depends on.
- `scenarios`: the plan's QA scenarios marked `browser`, each as an ID (the AE-ID, or `<AE-ID>.<n>`
  for a second scenario of the same example, or a new `QA<n>` for a reproduction step), the
  `criterion` it proves (the AE-ID or R-ID), a short
  title that says what it shows, and steps written for a tester: first how to make
  the data it starts from, then what to do from the app's start page, and what must be seen. The tester gets the app's address separately: name
  no host, port, command or file of the code, and say nothing about how the change is built.
  When the plan names a picture of the original for a window the scenario shows, the steps end with
  that file name and what must differ. Empty when no scenario is marked `browser`. Keep the plan's order.
  - `needs`: every file the steps have the tester add, as the steps name it: a test file of the project
    by its path, any other by its plain name, those of `files` and `to_make` included. Not a picture of
    the original, nor what the app itself gives to download. Empty when the tester adds no file.
    Files that came with the task are in `$ARTIFACTS_DIR/qa/made/`, from where the testers get them: name
    them in the steps and here by their plain name, also where the plan gives a path, and never as a
    file of `qa/files/`, which every start of QA empties. They are not in `files` or `to_make`.
  - `files`: the text files the steps have the tester add whose whole contents the plan gives or
    the scenario settles (a CSV with the lines it names, a file with a bad line), each as a plain
    file name such as `bad-line.csv` and its exact contents; the steps choose it by that name.
    Empty when the scenario adds no file, or one of the project's test files: the steps then name it by
    its path, as the plan does.
  - `to_make`: the files the plan says are to be made for the scenario, each with its plain file `name`,
    which the steps use, and `how`: what it must hold and the way to make it. Usually empty.
  - `devices`: the devices the plan gives the scenario, `desktop`, `mobile` or both; `desktop` when
    it names none.
  - `units`: the U-IDs the scenario exercises.
- `videos`: the IDs of the scenarios the plan's `Videos` line names, in its order. Empty when it names
  none.
- `slices`: the plan's pull requests, bottom of the stack first, always at least one: each with its
  short kebab-case `name`, the `title` and `branch` the plan gives it, and the U-IDs it contains.
- `requirements`: the ID of every requirement (R-ID) and acceptance example (AE-ID) in the document,
  each once. Empty when it numbers none.
- `mcp`: the names in the plan's `MCP servers` section. Empty when it says none.
