Read the final plan at `$ARTIFACTS_DIR/doc.md` and return its execution data exactly as the
document states it. Change no file. Do not improve the plan; copy what it says.

- `units`: every Implementation Unit in order, with its U-ID, a short title and the U-IDs it
  depends on.
- `scenarios`: the plan's QA scenarios marked `browser`, each as an ID (the AE-ID, or `<AE-ID>.<n>`
  for a second scenario of the same example, or a new `QA<n>` for a reproduction step), the
  `criterion` it proves (the AE-ID or R-ID), `main` (true for the first scenario of each
  criterion, the one its video shows), a title, and steps written for a tester: first how to make
  the data it starts from, then what to do from the app's start page, and what must be seen. The tester gets the app's address separately: name
  no host, port, command or file of the code, and say nothing about how the change is built.
  Empty when no scenario is marked `browser`.
  - `files`: the text files the steps have the tester add whose whole contents the plan gives or
    the scenario settles (a CSV with the lines it names, a file with a bad line), each as a plain
    file name such as `bad-line.csv` and its exact contents; the steps choose it by that name.
    Empty when the scenario adds no file, or only a kind of file the project's own test files
    hold (a PDF, an image): the steps then say which kind to choose.
  - `devices`: the devices the plan gives the scenario, `desktop`, `mobile` or both; `desktop` when
    it names none.
  - `units`: the U-IDs the scenario exercises.
- `slices`: the plan's pull requests, bottom of the stack first, always at least one: each with its
  short kebab-case `name`, the `title` and `branch` the plan gives it, and the U-IDs it contains.
- `requirements`: the ID of every requirement (R-ID) and acceptance example (AE-ID) in the document,
  each once. Empty when it numbers none.
- `mcp`: the names in the plan's `MCP servers` section. Empty when it says none.
