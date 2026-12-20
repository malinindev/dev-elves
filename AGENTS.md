# Working on engineering-workflows

An Archon 0.19 workflow pack (`workflows/`) plus four launch skills (`skills/`) that take a task
to a reviewed pull request. The README (Russian) is the user-facing description; keep it true
when behaviour changes.

## Principles

- Ready-made tools first. Compound Engineering skills do the writing, planning, coding and
  shipping; revmux does reviews and decides when a review loop ends; Playwright's test MCP server
  is QA's browser and records what the tester does as tests, which Playwright's runner replays
  without a model; Archon runs, pauses, retries and stores. Own code only where none of them
  covers a need, and say which need.
- YAML coordinates, scripts compute, agents judge (Archon's rule). A decision a later node
  branches on comes from a structured output or a script, never from parsing prose.
- Nothing from a run is committed to the product repository except the change itself: documents
  live in `$ARTIFACTS_DIR` and in the run's typed result.
- What an agent can edit is not trusted: hooks and `.revmux/` rules are read from the run's start
  commit.
- Engineering never waits for a person. What a run cannot settle within its limits becomes an open
  remark of its pull requests (`workflows/.shared/remarks.ts`); a run fails only when it has
  nothing to publish: red checks or failing scenarios are published with the pull requests, which
  say so. A gate of the repository that refuses the push is fixed like any finding and published
  again; a run that it still refuses ends `not-published`, never by getting around the gate.
  Reviews follow revmux's own loop rules (`review-loop.ts`), not ours.
- A step never sends work back to an earlier one. Inside a retry loop only cheap checks run (the
  commit checks, a replay of the failed scenarios' tests); the expensive ones (a review, a replay
  of every scenario) run once, after it, and the final checks again only after a fix of theirs.
- A version is judged by a real run: minutes and tokens per step (`timing.md`), not passing
  checks. A change that adds a model call or a loop says what it costs.

## Layout rules

- Archon packs are flat: `workflows/<name>/<name>.yaml`. Entry points are `discovery`,
  `specify`, `engineer`; their parts are named `<entrypoint>-<part>` and included.
- A step's prompt lives in `<workflow>/commands/<step>.md`, its script in
  `<workflow>/scripts/<step>.ts`; shared ones in `workflows/.shared/`.
- A script reads only `input('<literal name>')`; Archon checks at load that every name is bound.
  Inline `script:` bodies cannot import modules: use a named script for that.
- Inside an included block, `$INPUTS.x` on the left of a `when:` is refused: compare a node's
  output instead (see the `context` nodes).

## Checks

- `toolchain/validate.sh` before every push: types, unit tests (`tests/`), `archon validate`,
  fixtures (`<workflow>/fixtures/*.stubs.yaml`), the CE skill names against the pinned commit,
  the marketplace. It calls no model.
- A change to a script comes with a test in `tests/`; a change to routing comes with a fixture.
- A behaviour change is proven by a live run on
  [engineering-workflows-demo](https://github.com/malinindev/engineering-workflows-demo).

## Versions

Pinned in `toolchain/versions.env` and `.claude-plugin/marketplace.json`. Upgrading Archon past
0.19 changes the launch flags and the HTTP API: re-read the Archon changelog and rerun the demo.
