#!/usr/bin/env bun
// Goes on with an Engineering run on the version of the pack installed now:
//
//   bun continue-run.ts <run-id> [flags of `archon workflow run`, or `--source <checkout of the pack>`]
//
// `archon workflow resume` keeps the version a run began with, so a run that met a fault of the
// pack goes on in a new run instead, which Archon gives the earlier one's checkout and artifacts
// (`--adopt`); the pack takes over its plan, code, reviews and results (.shared/take-over.ts).
// Archon hands a checkout over only once its run has ended, and only on the branch the run began
// on, while the pack works on the branches of its pull requests: this script sees to both, without
// touching a file of the run's work, and starts the new run with the inputs of the earlier one.
// It never calls `archon workflow abandon`, which deletes the checkout with all not committed.
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { mainCheckout, readBranches, renewSettings } from '../../workflows/.shared/checkout.ts';
import { EARLIER_RUNS, HEAD_FILE, isTooOld, TOO_OLD } from '../../workflows/.shared/earlier-run.ts';
import { branchesOf, type Journal } from '../../workflows/.shared/journal.ts';

type Run = {
  id: string;
  status: string;
  started_at: string;
  workflow_name: string;
  codebase_id: string;
  output_root: string;
  adopted_from_run_id: string | null;
  completed_outcome?: string | null;
  leave_behind?: { worktree?: string; worktreeLive?: boolean; branch?: string | null; adopted_by?: string[] };
  metadata?: { continuation?: { mode?: string }; inputs?: Record<string, string>; dispatch?: { supplied_inputs?: string[] } };
};

function fail(why: string): never {
  console.error(why);
  process.exit(1);
}
function run(command: string, args: string[], cwd?: string): string {
  const done = spawnSync(command, args, { cwd, encoding: 'utf8', maxBuffer: 1024 * 1024 * 1024 });
  if (done.status !== 0) fail(`\`${command} ${args.slice(0, 3).join(' ')}\` failed: ${(done.stderr || done.stdout || done.error?.message || '').trim().slice(-2000)}`);
  return done.stdout.trim();
}
const get = (id: string) => JSON.parse(run('archon', ['workflow', 'get', id, '--json'])) as Run;
const artifactsOf = (each: Run) => join(each.output_root, 'artifacts', 'runs', each.id);
const ENDED = ['completed', 'failed', 'cancelled'];
const ended = (each: Run) => ENDED.includes(each.status);

const [id = '', ...flags] = process.argv.slice(2);
if (!id || id.startsWith('-')) fail('usage: bun continue-run.ts <run-id> [flags of `archon workflow run`, or --source <checkout of the pack>]');

/** The run whose checkout this one took over; one that only replaced another (`--supersedes`) has its own. */
const parent = (each: Run) => (each.metadata?.continuation?.mode === 'supersede' ? null : each.adopted_from_run_id);
/** The runs of one work, oldest first: each took over the checkout of one before it. */
function family(of: Run): Run[] {
  let first = of;
  for (let above = parent(first); above; above = parent(first)) first = get(above);
  const runs = [first];
  for (const each of runs) runs.push(...(each.leave_behind?.adopted_by ?? []).map(get).filter(parent));
  return runs.sort((a, b) => Date.parse(a.started_at) - Date.parse(b.started_at));
}
/** Whether a run has the work: one refused before it took it over (a login, a setting) has none, and one cut off in that has not all. */
function carries(each: Run): boolean {
  const has = (file: string) => existsSync(join(artifactsOf(each), file));
  return (has('doc.md') || has('draft.md')) && (!parent(each) || has(EARLIER_RUNS));
}
/**
 * Ends a run and leaves its checkout. Archon cancels only a run some process works on, so one that
 * waits for an answer or whose process died is set going first; the step it is in is done again.
 */
function stop(each: Run) {
  const cancelled = () => {
    spawnSync('archon', ['workflow', 'cancel', '--run', each.id]);
    return ended(get(each.id));
  };
  if (cancelled()) return;
  const waits = JSON.parse(spawnSync('archon', ['workflow', 'wait', each.id, '--json', '--timeout', '1'], { encoding: 'utf8' }).stdout || '{}') as { attention?: { occurrence?: string } };
  const occurrence = each.status === 'paused' ? waits.attention?.occurrence : undefined;
  if (occurrence) run('archon', ['workflow', 'answer', '--ref', `${each.id}:${occurrence}`, '--choose', 'continue']);
  // After an answer another process of Archon may have set it going by now, and refuses this one.
  const resumed = spawnSync('archon', ['workflow', 'resume', '--run', each.id], { encoding: 'utf8' });
  if (resumed.status !== 0 && !occurrence) fail(`Run ${each.id} could not be set going to be stopped: ${(resumed.stderr || resumed.stdout).trim()}`);
  for (let tries = 0; tries < 60; tries += 1) {
    if (cancelled()) return;
    Bun.sleepSync(1000);
  }
  fail(`Run ${each.id} could not be stopped. Its checkout is as it was; see \`archon workflow get ${each.id}\`.`);
}

const asked = get(id);
if (!/(^|:)engineer$/.test(asked.workflow_name)) fail(`Run ${id} is of ${asked.workflow_name}. Only Engineering goes on this way; start any other stage again.`);
const runs = family(asked);
const other = runs.find(each => each.id !== id && !ended(each));
if (other) fail(`Run ${other.id} goes on with this work already and is ${other.status}: follow that one, or give its ID here to move it to this version of the pack.`);
const PUBLISHED = ['pr-ready', 'pr-with-remarks'];
const published = runs.find(each => PUBLISHED.includes(each.completed_outcome ?? ''));
if (published) fail(`Run ${published.id} has published its pull requests: go on in those, or start a new run.`);
// The newest one that has the work has all of it.
const from = runs.findLast(carries) ?? (runs[0] as Run);
if (!from.leave_behind?.worktreeLive || !from.leave_behind.worktree) fail(`The checkout of run ${from.id} is gone. Start a new run on the same item.`);
if (isTooOld(artifactsOf(from))) fail(`Run ${from.id} ${TOO_OLD}`);
const checkout = from.leave_behind.worktree;
const branch = from.leave_behind.branch ?? '';
if (!branch) fail(`Archon does not say which branch run ${from.id} began on.`);
if (!ended(asked)) {
  console.error(`Stopping run ${id}, which is ${asked.status}.`);
  stop(asked);
} else {
  const { runs: live } = JSON.parse(run('archon', ['workflow', 'status', '--all', '--json'])) as { runs: { id: string; status: string; working_path: string | null }[] };
  const busy = live.find(each => each.working_path === checkout);
  if (busy) fail(`Run ${busy.id} has the checkout of run ${from.id} now and is ${busy.status}. Go on with this one after it has ended.`);
}

process.chdir(checkout);
const git = (...args: string[]) => run('git', args);
const [head, isClean] = [git('branch', '--show-current'), git('status', '--porcelain') === ''];
const journal = join(artifactsOf(from), 'journal.json');
const branches = [branch, ...(existsSync(journal) ? branchesOf(JSON.parse(readFileSync(journal, 'utf8')) as Journal) : [])];
/** Another run in the same chat left the checkout on a branch of its work. */
const isElsewhere = readBranches().made.includes(head) && !branches.includes(head);
if (isElsewhere && !isClean) fail(`${checkout} is on ${head}, which is a branch of another run, and has changes that are not committed. Commit, stash or delete them, then try again.`);
if (isClean && (head === branch || isElsewhere)) {
  // Nothing here is this run's: take-over.ts goes to its branches itself, and a note of where it once stood is wrong.
  rmSync(join(artifactsOf(from), HEAD_FILE), { force: true });
  if (head !== branch) git('checkout', '--quiet', branch);
} else if (head !== branch) {
  // HEAD alone moves, a half-done rebase stays one; take-over.ts puts it back.
  writeFileSync(join(artifactsOf(from), HEAD_FILE), `${head || git('rev-parse', 'HEAD')}\n`);
  git('symbolic-ref', 'HEAD', `refs/heads/${branch}`);
}

const repository = mainCheckout();
renewSettings(repository);
// Archon answers with exit 1 for a run on no item.
const { item } = JSON.parse(spawnSync('archon', ['workflow', 'runs', '--item-of', from.id, '--json'], { cwd: repository, encoding: 'utf8' }).stdout || '{}') as { item?: { key?: string } | null };
// The last one's: a setting changed for a run that was then refused still counts.
const { metadata } = runs.at(-1) as Run;
const given = flags.flatMap((flag, at) => (flags[at - 1] === '--input' || flags[at - 1] === '--input-file' ? [flag.split('=')[0]] : []));
/** What the workflow of this version takes: Archon refuses a setting that is gone since the earlier run. */
const known = ['.pack/pack.yaml', 'engineer/engineer.yaml'].flatMap(file => Object.keys((Bun.YAML.parse(readFileSync(join(import.meta.dir, '../../workflows', file), 'utf8')) as { inputs: object }).inputs));
const inputs = (metadata?.dispatch?.supplied_inputs ?? ['task']).filter(name => known.includes(name) && !given.includes(name)).flatMap(name => ['--input', `${name}=${metadata?.inputs?.[name] ?? ''}`]);
// From a checkout of the pack its workflows have no publisher in their names.
const start = flags.includes('--source') ? ['try', '--workflow', 'engineer'] : ['run', '--workflow', 'malinindev/dev-elves:engineer'];
const key = item?.key ? ['--item', item.key] : [];
console.log(run('archon', ['workflow', ...start, '--project', asked.codebase_id, ...key, '--adopt', from.id, ...inputs, ...flags, '--no-follow', '--json'], repository));
