// Records the commit the run started on and lays out the specification as the document the plan
// is written into. A specification from a run that did not end well is not used. An item keyed
// by a tracker issue (PDF-123) gives the task key that branch names and PR titles carry. Gives the
// agent steps their MCP servers.
//
// A run started with `--adopt <run>` goes on from that run's approved plan instead: Archon hands
// over its branch, and this script copies its plan, research and build folder. Units that were
// done stay done; a blocked unit starts again with fresh budgets, a full review and the person's
// note. With no blocked unit (the run stopped in the final checks), the last unit opens again with
// the note, and a check of the changes it makes.
import { execFileSync, spawnSync } from 'node:child_process';
import { cpSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { emit, input, item, refuse } from 'archon:script';
import type { State } from '../../.shared/build-state.ts';
import { writeStepMcp } from '../../.shared/mcp.ts';

const artifacts = process.env.ARTIFACTS_DIR ?? '';
const adopted = process.env.ADOPTED_RUN_DIR ?? '';
const git = (...args: string[]) => execFileSync('git', args, { encoding: 'utf8' }).trim();

type RunRecord = {
  adopted_from_run_id?: string;
  checkout_baseline?: { commit?: string };
  metadata?: { inputs?: { task?: string }; continuation?: { mode?: string } };
};

/**
 * Archon's record of the first run of the adopted chain (`archon workflow get`; the script API reads
 * no other run's record): a run that adopted another started on that run's work, with a note for a
 * task. Its start commit is the base, never taken from artifacts or git refs, which agents could
 * rewrite: hooks and review rules are read from it. A `--supersedes` run records its predecessor
 * the same way but started on a fresh checkout, so the chain ends there.
 */
function firstRun(): { base: string; task: string } {
  let id = basename(adopted);
  for (let hops = 0; hops < 20; hops += 1) {
    const answer = spawnSync('archon', ['workflow', 'get', id, '--json'], { encoding: 'utf8' });
    const run = (answer.status === 0 ? JSON.parse(answer.stdout) : null) as RunRecord | null;
    if (run?.adopted_from_run_id && (run.metadata?.continuation?.mode ?? 'adopt') === 'adopt') {
      id = run.adopted_from_run_id;
      continue;
    }
    const commit = run?.checkout_baseline?.commit ?? '';
    return { base: /^[0-9a-f]{40}$/.test(commit) ? commit : '', task: run?.metadata?.inputs?.task ?? '' };
  }
  return { base: '', task: '' };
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
  // The build folder with its state, its reports and each unit's history, which later decisions read.
  for (const name of ['doc.md', 'research.md', 'research.json', 'deviations.md', 'plan', 'qa/scenarios.md', 'build']) {
    if (existsSync(join(adopted, name))) cpSync(join(adopted, name), join(artifacts, name), { recursive: true });
  }
  const note = input('task').trim();
  const file = join(artifacts, 'build', 'state.json');
  if (!existsSync(file)) return;
  const state = JSON.parse(readFileSync(file, 'utf8')) as State;
  const fresh = { status: 'pending', rounds: 0, checks: 0, consults: 0, mode: 'retry', findings: '', review: '', serious: [], review_failures: 0 };
  const finished = state.units.every(u => u.status === 'done');
  for (const unit of state.units.filter(u => u.status === 'blocked')) {
    const why = `The earlier run stopped here: ${state.blocked}. A person continued it${note ? ` with this note: ${note}` : ''}.`;
    const work = unit.start_sha ? ` The unit's earlier work since ${unit.start_sha} is in the checkout: go on from it.` : '';
    Object.assign(unit, fresh, { guidance: why + work, reviewed_sha: null });
  }
  // A state an earlier pack version wrote has no `last_done`: its last iteration's token,
  // `<unit>-<time>`, names the unit done last.
  const lastId = state.last_done ?? state.token.replace(/-\d+$/, '');
  const last = state.units.find(u => u.id === lastId) ?? state.units.at(-1);
  if (note && finished && last) {
    // The run stopped in the final checks. What the note asks for is done as more of the last
    // unit, and only those changes are checked.
    Object.assign(last, fresh, { guidance: `The run stopped in its final checks after every unit was done. A person continued it with this note: ${note}`, reviewed_sha: git('rev-parse', 'HEAD') });
  }
  state.blocked = '';
  writeFileSync(file, JSON.stringify(state, null, 2));
}

const skipped = await writeStepMcp();
if (skipped.length) console.error(`MCP servers left out: ${skipped.join(', ')}`);

type Spec = { outcome?: string; document?: string; approved?: boolean } | null;
const text = input('spec');
const spec = (text && text !== 'null' ? JSON.parse(text) : null) as Spec;
const usable = (spec?.outcome === 'continue' || spec?.outcome === 'ready') && Boolean(spec?.document?.trim());
const key = item()?.item.key ?? '';
const taskKey = /^[A-Za-z][A-Za-z0-9]*-\d+$/.test(key) ? key : '';
const first = adopted ? firstRun() : { base: git('rev-parse', 'HEAD'), task: input('task') };
const why = adopted ? unadoptable(first.base) : '';

if (why) {
  refuse(why);
} else if (adopted) {
  adopt();
  // The task the later steps work on is the first run's; this run's input is a note on going on.
  const task = `${first.task || 'The task planned in the document.'}\n\nContinued after the run stopped, with this note: ${input('task').trim()}`;
  emit({ base: first.base, task, has_spec: false, spec_approved: false, task_key: taskKey, adopted: true });
} else {
  if (usable) writeFileSync(join(artifacts, 'doc.md'), spec?.document ?? '');
  emit({ base: first.base, task: first.task, has_spec: usable, spec_approved: usable && spec?.approved === true, task_key: taskKey, adopted: false });
}
