// Starts the run's progress file (.shared/journal.ts) from the plan's data: its pull requests with
// their branches and units, and its QA checks, a scenario on each device it makes sense on. A
// resumed run keeps its file, and one that goes on from an earlier run (take-over.ts) has that run's:
// what an older version of the pack did not write in it gets its first value. Branches get their real names now, as the plan gave them: a name git
// cannot take, that lacks the task key or that exists already gets one of the pack's own.
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { emit, input } from 'archon:script';
import { LIMITS } from '../../.shared/flow.ts';
import { exists, type Journal, read, type Scenario, write } from '../../.shared/journal.ts';
import { roundsCap } from '../../.shared/review-loop.ts';

export type Slice = { name: string; title: string; branch: string; units: { id: string; title: string }[] };
type Planned = { id: string; title: string; devices: string[]; units: string[] };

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
  stage: 'build', loops: {}, todo: [], step: null, advice: null, number: 0, applied: 0, job: null,
  requirements: {}, requirements_checked: false, fix_rounds: 0, replayed: false, stale: [],
  pushes: 0, open: 0, delivery_bug_fixed: false, reruns: 0, red: [], not_ours: [], known_red: [], ci_unsure: [], comments_left: 0, unpushed: [], unreviewed: [],
  stopped: false, new_author: false, mcp_down: [], outcome: '', reason: '',
} satisfies Partial<Journal>;

function first(): Journal {
  const load = <T>(file: string, fallback: T): T => {
    const path = join(process.env.ARTIFACTS_DIR ?? '', file);
    return existsSync(path) ? (JSON.parse(readFileSync(path, 'utf8')) as T) : fallback;
  };
  const slices = load<Slice[]>('plan/slices.json', []);
  const taken = takenBranches();
  const allowed = input('qa_devices').split(',').map(d => d.trim()).filter(Boolean);
  const scenarios = load<Planned[]>('qa/scenarios.json', []).flatMap(({ id, title, devices, units }) =>
    (devices.filter(d => allowed.includes(d)).length ? devices.filter(d => allowed.includes(d)) : ['desktop']).map((device): Scenario => ({ id, device, title, units, status: 'pending', observed: '', test: '' })));
  const now = Date.now();
  return {
    ...START,
    base: input('base'), started: now, deadline: now + LIMITS.hours * 3_600_000,
    prs: slices.map(slice => ({
      name: slice.name, title: slice.title, branch: branchFor(slice, input('task_key'), taken),
      units: slice.units.map(u => ({ ...u, done: false, left: false, files: [] })), status: 'building', failed_checks: 0, checks_open: '', advised: false, app_started: false,
    })),
    review_rounds: roundsCap(input('review_rounds'), LIMITS.reviewRounds), scenarios, requirement_ids: load<string[]>('plan/requirements.json', []), publish_count: slices.length,
  };
}

if (import.meta.main) {
  const earlier = exists() && read();
  write(earlier ? { ...START, ...earlier, prs: earlier.prs.map(pr => ({ ...pr, advised: pr.advised ?? false })) } : first());
  emit({ started: true });
}
