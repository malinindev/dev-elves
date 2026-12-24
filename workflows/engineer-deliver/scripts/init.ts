// Starts the run's progress file (.shared/journal.ts) from the plan's data: its pull requests with
// their branches and units, and its QA checks, a scenario on each device it makes sense on. A
// resumed run keeps its file, and one that goes on from an earlier run (take-over.ts) has that run's:
// what an older version of the pack did not write in it gets its first value. Branches get their real
// names now, as the plan gave them: a name git cannot take, that lacks the task key or that exists
// already gets one of the pack's own.
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { emit, input } from 'archon:script';
import { LIMITS } from '../../.shared/flow.ts';
import { exists, type Journal, read, type Scenario, write } from '../../.shared/journal.ts';

export type Slice = { name: string; title: string; branch: string; units: { id: string; title: string }[] };
type Planned = { id: string; title: string; main: boolean; devices: string[]; units: string[] };

/** The branch of a slice: the plan's when git can take it, it carries the key and nobody has it. */
export function branchFor(slice: Slice, key: string, taken: Set<string>): string {
  const valid = spawnSync('git', ['check-ref-format', '--branch', slice.branch]).status === 0;
  const words = slice.name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || 'change';
  const wanted = valid && slice.branch.toLowerCase().includes(key.toLowerCase()) ? slice.branch : `feature/${[key.toLowerCase(), words].filter(Boolean).join('-')}`;
  // A branch `a` and a branch `a/b` cannot both exist: a number at the end helps the first, not the second.
  const free = [...taken].some(other => wanted.startsWith(`${other}/`)) ? wanted.replaceAll('/', '-') : wanted;
  const clashes = (name: string) => [...taken].some(other => other === name || other.startsWith(`${name}/`));
  let name = free;
  for (let n = 2; clashes(name); n += 1) name = `${free}-${n}`;
  taken.add(name);
  return name;
}

/** Every branch of the repository, here and on GitHub. */
function takenBranches(): Set<string> {
  const local = execFileSync('git', ['for-each-ref', '--format=%(refname:short)', 'refs/heads'], { encoding: 'utf8' }).split('\n');
  const remote = execFileSync('git', ['ls-remote', '--heads', 'origin'], { encoding: 'utf8', timeout: 60_000 }).split('\n').map(line => line.split('refs/heads/')[1] ?? '');
  return new Set([...local, ...remote].filter(Boolean));
}

/** Counters and lists before the first step; an older journal that lacks one gets it from here. */
const START = {
  stage: 'build', todo: [], step: null, number: 0, applied: 0, looks: [],
  requirements: {}, requirements_checked: false, fix_rounds: 0,
  pushes: 0, open: 0, delivery_bug_fixed: false, reruns: 0, red: [], not_ours: [], known_red: [], ci_unsure: [], comments_left: 0, unreviewed: [],
  stopped: false, new_author: false, mcp_down: [], outcome: '', reason: '',
} satisfies Partial<Journal>;

function load<T>(file: string, fallback: T): T {
  const path = join(process.env.ARTIFACTS_DIR ?? '', file);
  return existsSync(path) ? (JSON.parse(readFileSync(path, 'utf8')) as T) : fallback;
}

function first(): Journal {
  const slices = load<Slice[]>('plan/slices.json', []);
  const taken = takenBranches();
  const allowed = input('qa_devices').split(',').map(d => d.trim()).filter(Boolean);
  const scenarios = load<Planned[]>('qa/scenarios.json', []).flatMap(({ id, title, main, devices, units }) => {
    const own = devices.filter(d => allowed.includes(d));
    return (own.length ? own : ['desktop']).map((device): Scenario => ({ id, device, title, main, units, status: 'pending', observed: '' }));
  });
  const now = Date.now();
  return {
    ...START,
    base: input('base'), started: now, deadline: now + LIMITS.hours * 3_600_000,
    prs: slices.map(slice => ({
      name: slice.name, title: slice.title, branch: branchFor(slice, input('task_key'), taken),
      units: slice.units.map(u => ({ ...u, done: false, left: false })), status: 'building', reviewed: '', review: '',
    })),
    scenarios, requirement_ids: load<string[]>('plan/requirements.json', []), publish_count: slices.length,
  };
}

const STEPS = ['unit', 'review', 'fix-validation', 'publish', 'fix-delivery', 'consult', 'validate', 'watch', 'finish'];
const WORK = ['validate', 'fix-validation', 'publish', 'watch', 'fix-delivery'];
/**
 * A journal as this version reads it. Before 0.18.0 the pack checked and reviewed a pull request in
 * steps of its own and replayed QA's recordings: a pull request that was in those is reviewed by its
 * author now, and what was left of them later on is dropped.
 */
export function current(earlier: Journal): Journal {
  const journal: Journal = { ...START, ...earlier };
  const known = (step: Journal['step']) => Boolean(step && STEPS.includes(step.kind) && (!step.stuck || STEPS.includes(step.stuck.kind)));
  const main = new Set(load<Planned[]>('qa/scenarios.json', []).filter(s => s.main).map(s => s.id));
  return {
    ...journal,
    prs: journal.prs.map(pr => ({ ...pr, status: ['building', 'done'].includes(pr.status) ? pr.status : 'review', reviewed: pr.reviewed ?? '', review: pr.review ?? '' })),
    scenarios: journal.scenarios.map(s => ({ ...s, main: s.main ?? main.has(s.id) })),
    todo: journal.todo.filter(todo => WORK.includes(todo.kind)),
    step: known(journal.step) || journal.step?.kind === 'ask' ? journal.step : null,
  };
}

if (import.meta.main) {
  write(exists() ? current(read()) : first());
  emit({ started: true });
}
