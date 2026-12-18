// Records the commit the run started on and lays out the specification as the document the plan
// is written into. A specification from a run that did not end well is not used. An item keyed
// by a tracker issue (PDF-123) gives the task key that branch names and PR titles carry. Gives the
// agent steps their MCP servers.
//
// A run started with `--adopt <run>` goes on from that run's approved plan instead: Archon hands
// over its branch, and this script copies its plan, research and build state. Units that were
// done stay done; a blocked unit starts again with fresh budgets, a full review and the person's
// note. With no blocked unit (the run stopped in the final checks), the note goes to their fixes.
import { execFileSync, spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { emit, input, item, refuse } from 'archon:script';
import type { State } from '../../.shared/build-state.ts';
import { writeStepMcp } from '../../.shared/mcp.ts';

const artifacts = process.env.ARTIFACTS_DIR ?? '';
const adopted = process.env.ADOPTED_RUN_DIR ?? '';
const git = (...args: string[]) => execFileSync('git', args, { encoding: 'utf8' }).trim();

/**
 * The commit the adopted run started on, as Archon recorded it (`archon workflow get`; the script
 * API reads no other run's record). Never from the run's artifacts or git refs, which its agents
 * could rewrite: hooks and review rules are read from that commit.
 */
function adoptedBase(): string {
  const answer = spawnSync('archon', ['workflow', 'get', basename(adopted), '--json'], { encoding: 'utf8' });
  const commit = answer.status === 0 ? JSON.parse(answer.stdout)?.checkout_baseline?.commit : undefined;
  return typeof commit === 'string' && /^[0-9a-f]{40}$/.test(commit) ? commit : '';
}

/** Why the adopted run cannot be continued, or '' when it can. */
function unadoptable(base: string): string {
  const run = basename(adopted);
  if (!existsSync(join(adopted, 'plan', 'units.json')) || !existsSync(join(adopted, 'plan', 'approved-doc.md'))) {
    return `Run ${run} has no approved plan to go on from: start a new run instead of adopting it.`;
  }
  if (existsSync(join(adopted, 'ship', 'prs.json'))) {
    return `Run ${run} already opened its pull requests: continue the work in them instead of adopting the run.`;
  }
  if (!base) return `Archon has no record of the commit run ${run} started on: start a new run instead of adopting it.`;
  return '';
}

/** Takes over the adopted run's plan, research and build state. */
function adopt() {
  for (const name of ['doc.md', 'research.md', 'research.json', 'deviations.md', 'plan', 'qa/scenarios.md', 'build/state.json']) {
    if (existsSync(join(adopted, name))) cpSync(join(adopted, name), join(artifacts, name), { recursive: true });
  }
  const note = input('task').trim();
  const file = join(artifacts, 'build', 'state.json');
  const state = existsSync(file) ? (JSON.parse(readFileSync(file, 'utf8')) as State) : null;
  if (note && !state?.units.some(u => u.status === 'blocked')) {
    // Read by the final checks' fixes as the oldest earlier findings.
    mkdirSync(join(artifacts, 'check'), { recursive: true });
    writeFileSync(join(artifacts, 'check', 'findings-0.md'), `A person continued this run after it stopped, with this note: ${note}\n`);
  }
  if (state) {
    for (const unit of state.units.filter(u => u.status === 'blocked')) {
      const why = `The earlier run stopped here: ${state.blocked}. A person continued it${note ? ` with this note: ${note}` : ''}.`;
      const work = unit.start_sha ? ` The unit's earlier work since ${unit.start_sha} is in the checkout: go on from it.` : '';
      Object.assign(unit, { status: 'pending', rounds: 0, checks: 0, consults: 0, mode: 'retry', findings: '', guidance: why + work, reviewed_sha: null, review: '', serious: [] });
    }
    state.blocked = '';
    writeFileSync(file, JSON.stringify(state, null, 2));
  }
}

const skipped = await writeStepMcp();
if (skipped.length) console.error(`MCP servers left out: ${skipped.join(', ')}`);

type Spec = { outcome?: string; document?: string; approved?: boolean } | null;
const text = input('spec');
const spec = (text && text !== 'null' ? JSON.parse(text) : null) as Spec;
const usable = (spec?.outcome === 'continue' || spec?.outcome === 'ready') && Boolean(spec?.document?.trim());
const key = item()?.item.key ?? '';
const taskKey = /^[A-Za-z][A-Za-z0-9]*-\d+$/.test(key) ? key : '';
const base = adopted ? adoptedBase() : git('rev-parse', 'HEAD');
const why = adopted ? unadoptable(base) : '';

if (why) {
  refuse(why);
} else if (adopted) {
  adopt();
  emit({ base, has_spec: false, spec_approved: false, task_key: taskKey, adopted: true });
} else {
  if (usable) writeFileSync(join(artifacts, 'doc.md'), spec?.document ?? '');
  emit({ base, has_spec: usable, spec_approved: usable && spec?.approved === true, task_key: taskKey, adopted: false });
}
