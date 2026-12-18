// Records the commit the run started on and lays out the specification as the document the plan
// is written into. A specification from a run that did not end well is not used. An item keyed
// by a tracker issue (PDF-123) gives the task key that branch names and PR titles carry. Gives the
// agent steps their MCP servers.
//
// A run started with `--adopt <run>` goes on from that run's approved plan instead: Archon hands
// over its branch, and this script copies its plan, research and build state. Units that were
// done stay done; a blocked unit starts again with fresh budgets and the person's note.
import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { emit, input, item, refuse } from 'archon:script';
import type { State } from '../../.shared/build-state.ts';
import { writeStepMcp } from '../../.shared/mcp.ts';

const artifacts = process.env.ARTIFACTS_DIR ?? '';
const adopted = process.env.ADOPTED_RUN_DIR ?? '';
const git = (...args: string[]) => execFileSync('git', args, { encoding: 'utf8' }).trim();

/** The commit the adopted run started on: recorded by it, else where its first unit started. */
function adoptedBase(state: State | null): string {
  const recorded = join(artifacts, 'base');
  if (existsSync(recorded)) return readFileSync(recorded, 'utf8').trim();
  const starts = (state?.units ?? []).map(u => u.start_sha).filter((sha): sha is string => Boolean(sha));
  const depth = (sha: string) => Number(git('rev-list', '--count', sha));
  return starts.sort((a, b) => depth(a) - depth(b))[0] ?? git('rev-parse', 'HEAD');
}

function adopt(): string | null {
  if (!existsSync(join(adopted, 'plan', 'units.json')) || !existsSync(join(adopted, 'plan', 'approved-doc.md'))) {
    refuse(`Run ${basename(adopted)} has no approved plan to go on from: start a new run instead of adopting it.`);
    return null;
  }
  for (const name of ['doc.md', 'research.md', 'research.json', 'deviations.md', 'base', 'plan', 'qa/scenarios.md', 'build/state.json']) {
    if (existsSync(join(adopted, name))) cpSync(join(adopted, name), join(artifacts, name), { recursive: true });
  }
  const file = join(artifacts, 'build', 'state.json');
  const state = existsSync(file) ? (JSON.parse(readFileSync(file, 'utf8')) as State) : null;
  if (state) {
    const note = input('task').trim();
    for (const unit of state.units.filter(u => u.status === 'blocked')) {
      const why = `The earlier run stopped here: ${state.blocked}. A person continued it${note ? ` with this note: ${note}` : ''}.`;
      const work = unit.start_sha ? ` The unit's earlier work since ${unit.start_sha} is in the checkout: go on from it.` : '';
      Object.assign(unit, { status: 'pending', rounds: 0, checks: 0, consults: 0, mode: 'retry', findings: '', guidance: why + work });
    }
    state.blocked = '';
    writeFileSync(file, JSON.stringify(state, null, 2));
  }
  return adoptedBase(state);
}

const skipped = await writeStepMcp();
if (skipped.length) console.error(`MCP servers left out: ${skipped.join(', ')}`);

type Spec = { outcome?: string; document?: string; approved?: boolean } | null;
const text = input('spec');
const spec = (text && text !== 'null' ? JSON.parse(text) : null) as Spec;
const usable = (spec?.outcome === 'continue' || spec?.outcome === 'ready') && Boolean(spec?.document?.trim());
const key = item()?.item.key ?? '';
const taskKey = /^[A-Za-z][A-Za-z0-9]*-\d+$/.test(key) ? key : '';

const base = adopted ? adopt() : git('rev-parse', 'HEAD');
if (base !== null) {
  if (!adopted && usable) writeFileSync(join(artifacts, 'doc.md'), spec?.document ?? '');
  writeFileSync(join(artifacts, 'base'), base);
  emit({ base, has_spec: usable, spec_approved: usable && spec?.approved === true, task_key: taskKey, adopted: Boolean(adopted) });
}
