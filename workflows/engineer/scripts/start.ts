// Records the commit the run started on and lays out the specification as the document the plan
// is written into. A specification from a run that did not end well is not used. An item keyed
// by a tracker issue (PDF-123) gives the task key that branch names and PR titles carry. Gives the
// agent steps their MCP servers.
//
// A run started with `--adopt <run>` goes on from that run's approved plan instead: Archon hands
// over its branch, and this script copies its plan, research and build state. Units that were
// done stay done; a blocked unit starts again with fresh budgets, a full review and the person's
// note.
import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { emit, input, item, refuse } from 'archon:script';
import type { State } from '../../.shared/build-state.ts';
import { writeStepMcp } from '../../.shared/mcp.ts';

const artifacts = process.env.ARTIFACTS_DIR ?? '';
const adopted = process.env.ADOPTED_RUN_DIR ?? '';
const git = (...args: string[]) => execFileSync('git', args, { encoding: 'utf8' }).trim();

/** Why the adopted run cannot be continued, or '' when it can. */
function unadoptable(): string {
  const run = basename(adopted);
  if (!existsSync(join(adopted, 'plan', 'units.json')) || !existsSync(join(adopted, 'plan', 'approved-doc.md'))) {
    return `Run ${run} has no approved plan to go on from: start a new run instead of adopting it.`;
  }
  if (existsSync(join(adopted, 'ship', 'prs.json'))) {
    return `Run ${run} already opened its pull requests: continue the work in them instead of adopting the run.`;
  }
  return '';
}

/**
 * Takes over the adopted run and returns the commit it started on. That commit comes from git, the
 * fork point of the branch from the base branch, never from the earlier run's artifacts, which its
 * agents could write: hooks and review rules are read from it.
 */
function adopt(): string {
  for (const name of ['doc.md', 'research.md', 'research.json', 'deviations.md', 'plan', 'qa/scenarios.md', 'build/state.json']) {
    if (existsSync(join(adopted, name))) cpSync(join(adopted, name), join(artifacts, name), { recursive: true });
  }
  const file = join(artifacts, 'build', 'state.json');
  if (existsSync(file)) {
    const state = JSON.parse(readFileSync(file, 'utf8')) as State;
    const note = input('task').trim();
    for (const unit of state.units.filter(u => u.status === 'blocked')) {
      const why = `The earlier run stopped here: ${state.blocked}. A person continued it${note ? ` with this note: ${note}` : ''}.`;
      const work = unit.start_sha ? ` The unit's earlier work since ${unit.start_sha} is in the checkout: go on from it.` : '';
      Object.assign(unit, { status: 'pending', rounds: 0, checks: 0, consults: 0, mode: 'retry', findings: '', guidance: why + work, reviewed_sha: null, review: '', serious: [] });
    }
    state.blocked = '';
    writeFileSync(file, JSON.stringify(state, null, 2));
  }
  return git('merge-base', 'HEAD', `origin/${process.env.BASE_BRANCH ?? ''}`);
}

const skipped = await writeStepMcp();
if (skipped.length) console.error(`MCP servers left out: ${skipped.join(', ')}`);

type Spec = { outcome?: string; document?: string; approved?: boolean } | null;
const text = input('spec');
const spec = (text && text !== 'null' ? JSON.parse(text) : null) as Spec;
const usable = (spec?.outcome === 'continue' || spec?.outcome === 'ready') && Boolean(spec?.document?.trim());
const key = item()?.item.key ?? '';
const taskKey = /^[A-Za-z][A-Za-z0-9]*-\d+$/.test(key) ? key : '';
const why = adopted ? unadoptable() : '';

if (why) {
  refuse(why);
} else if (adopted) {
  emit({ base: adopt(), has_spec: false, spec_approved: false, task_key: taskKey, adopted: true });
} else {
  if (usable) writeFileSync(join(artifacts, 'doc.md'), spec?.document ?? '');
  emit({ base: git('rev-parse', 'HEAD'), has_spec: usable, spec_approved: usable && spec?.approved === true, task_key: taskKey, adopted: false });
}
