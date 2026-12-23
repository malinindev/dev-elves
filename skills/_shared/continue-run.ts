#!/usr/bin/env bun
// Goes on with an Engineering run on the version of the pack installed now:
//
//   bun continue-run.ts <run-id> [flags of `archon workflow run`]
//
// `archon workflow resume` keeps the version a run began with, so a run that met a fault of the
// pack goes on in a new run instead, which Archon gives the earlier one's checkout and artifacts
// (`--adopt`); the pack takes over its plan, code, reviews and results (.shared/take-over.ts).
// Archon hands a checkout over only once its run has ended, and only on the branch the run began
// on, while the pack works on the branches of its pull requests: this script sees to both, without
// touching a file of the checkout, and starts the new run with the inputs of the earlier one.
import { spawnSync } from 'node:child_process';
import { existsSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

type Run = {
  id: string;
  status: string;
  workflow_name: string;
  output_root: string;
  adopted_from_run_id: string | null;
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

const [id, ...flags] = process.argv.slice(2);
if (!id || id.startsWith('-')) fail('usage: bun continue-run.ts <run-id> [flags of `archon workflow run`]');

const asked = get(id);
if (!/(^|:)engineer$/.test(asked.workflow_name)) fail(`Run ${id} is of ${asked.workflow_name}. Only Engineering goes on this way; start any other stage again.`);
// The newest run that goes on from this one has the latest work.
let from = asked;
const heir = (each: Run) => (each.leave_behind?.adopted_by ?? []).map(get).find(adopted => adopted.metadata?.continuation?.mode !== 'supersede');
for (let next = heir(from); next; next = heir(next)) from = next;
if (from.id !== id && !ENDED.includes(from.status)) fail(`Run ${from.id} goes on from ${id} already and is ${from.status}: follow that one, or give its ID here to move it to this version of the pack.`);
if (!from.leave_behind?.worktreeLive || !from.leave_behind.worktree) fail(`The checkout of run ${from.id} is gone, as after a run that published its pull requests: go on in those, or start a new run.`);
if (!ENDED.includes(from.status)) {
  console.error(`Stopping run ${from.id}, which is ${from.status}.`);
  run('archon', ['workflow', 'abandon', from.id]);
}
// One refused before it took anything over (a login, a setting) has nothing: the one before it does.
while (!existsSync(join(artifactsOf(from), 'doc.md')) && !existsSync(join(artifactsOf(from), 'draft.md')) && from.adopted_from_run_id) from = get(from.adopted_from_run_id);

const checkout = from.leave_behind?.worktree ?? '';
const branch = from.leave_behind?.branch ?? '';
const git = (...args: string[]) => run('git', args, checkout);
const current = () => spawnSync('git', ['branch', '--show-current'], { cwd: checkout, encoding: 'utf8' }).stdout.trim();
if (!branch) fail(`Archon does not say which branch run ${from.id} began on.`);
// A half-done move of branches cannot change hands. Undone, it leaves them where they were before it.
for (const operation of ['rebase', 'merge', 'cherry-pick']) spawnSync('git', [operation, '--abort'], { cwd: checkout });
if (current() !== branch) {
  // HEAD alone moves; take-over.ts puts it back.
  writeFileSync(join(artifactsOf(from), 'checkout-head'), `${current() || git('rev-parse', 'HEAD')}\n`);
  git('symbolic-ref', 'HEAD', `refs/heads/${branch}`);
}

const repository = dirname(git('rev-parse', '--path-format=absolute', '--git-common-dir'));
const { item } = JSON.parse(run('archon', ['workflow', 'runs', '--item-of', from.id, '--json'], repository)) as { item?: { key?: string } | null };
const given = flags.flatMap((flag, at) => (flags[at - 1] === '--input' || flags[at - 1] === '--input-file' ? [flag.split('=')[0]] : []));
const inputs = (from.metadata?.dispatch?.supplied_inputs ?? ['task']).filter(name => !given.includes(name)).flatMap(name => ['--input', `${name}=${from.metadata?.inputs?.[name] ?? ''}`]);
// From a checkout of the pack (`--workflow-source`) its workflows have no publisher in their names.
const workflow = flags.includes('--workflow-source') ? 'engineer' : 'malinindev/engineering-workflows:engineer';
const key = item?.key ? ['--item', item.key] : [];
console.log(run('archon', ['workflow', 'run', workflow, '--cwd', repository, ...key, '--adopt', from.id, ...inputs, ...flags, '--detach', '--json'], repository));
