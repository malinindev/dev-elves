#!/usr/bin/env bun
// Starts a run of the pack from a chat, first removing what earlier runs left:
//
//   bun start-run.ts <the chat's directory> <workflow> --item <key> [flags of `archon workflow run`, or `--source <checkout of the pack>`]
//
// A chat with a git worktree of its own gets the run in it, so that its code is where the chat is. Archon
// takes a checkout that is at the path where it would make one for the branch: a link stands there until
// the run has the checkout. It never deletes one it did not make. For a chat in the main checkout Archon
// makes a worktree, on a branch named here: one it names itself it deletes as soon as the run ends. It is locked
// until its work is over (clean-up.ts).
import { spawnSync } from 'node:child_process';
import { lstatSync, mkdirSync, realpathSync, symlinkSync, unlinkSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { branchFor, localBranches } from '../../workflows/.shared/branches.ts';
import { catchUp, isMain, lock, mainCheckout, readBranches, setUp, uncommitted, worktreeSettings } from '../../workflows/.shared/checkout.ts';
import { commitOf, currentBranch, git, midOperation } from '../../workflows/.shared/git-stack.ts';
import { paced } from '../../workflows/.shared/pace.ts';
import { cleanUp } from './clean-up.ts';

type Project = { id: string; key: string; path: string; baseBranch: string | null };
const ENDED = ['completed', 'failed', 'cancelled'];
type Run = { id: string; status: string; working_path?: string | null; terminal_record?: { error?: string | null } };

function fail(why: string): never {
  console.error(why);
  process.exit(1);
}
process.on('uncaughtException', error => fail(error.message));
/** The JSON a command of Archon prints; throws when it fails. */
function json<T>(...args: string[]): T {
  const done = spawnSync('archon', [...args, '--json'], { cwd: main, encoding: 'utf8', maxBuffer: 1024 * 1024 * 1024 });
  if (done.status !== 0) throw new Error(`\`archon ${args.slice(0, 2).join(' ')}\` failed: ${(done.stderr || done.stdout || done.error?.message || '').trim().slice(-2000)}`);
  return JSON.parse(done.stdout) as T;
}
/** Deletes a link, never what it leads to. */
function unlink(path: string) {
  if (lstatSync(path, { throwIfNoEntry: false })?.isSymbolicLink()) unlinkSync(path);
}

const [chat = '', workflow = '', ...flags] = process.argv.slice(2);
const flag = (name: string) => (flags.includes(name) ? flags[flags.indexOf(name) + 1] : undefined);
const key = flag('--item') ?? '';
if (!workflow || workflow.startsWith('-') || !key) fail("usage: bun start-run.ts <the chat's directory> <workflow> --item <key> [flags of `archon workflow run`]");
process.chdir(chat);
process.chdir(git('rev-parse', '--show-toplevel'));
const main = mainCheckout();
const project = json<{ projects: Project[] }>('project', 'list').projects.find(each => each.path === realpathSync(main));
if (!project) fail(`${main} is not set up for dev-elves: run /elf-setup-repo first.`);

const here = process.cwd();
/** Refuses a chat's checkout in which a run could lose something. */
function assertFree() {
  const busy = json<{ runs: Run[] }>('workflow', 'status', '--all').runs.find(run => run.working_path === here);
  // Archon cancels no run that waits, and gives one up without touching a checkout it did not make.
  if (busy) fail(`Run ${busy.id} has this checkout and is ${busy.status}. Follow that one, or end it with \`archon workflow ${busy.status === 'paused' ? 'abandon' : 'cancel'} --run ${busy.id}\` first.`);
  if (midOperation()) fail(`A rebase, merge or cherry-pick is not finished in ${here}. Finish or abort it, then start again.`);
  const files = uncommitted(main);
  if (files.length) fail(`${here} has changes that are not committed, and a run would work over them: ${files.slice(0, 20).join(', ')}${files.length > 20 ? ` and ${files.length - 20} more` : ''}. Commit, stash or delete them, then start again.`);
}

/** Gets a chat's checkout ready for a run and returns its branch. */
function prepare(): string {
  const base = flag('--base') ?? worktreeSettings(main).baseBranch ?? project?.baseBranch ?? /^ref: refs\/heads\/(\S+)/.exec(git('ls-remote', '--symref', 'origin', 'HEAD'))?.[1] ?? '';
  // The last run left the chat on a branch of its own work; this one is another piece of work.
  const { own, made } = readBranches();
  if (own && made.includes(currentBranch())) {
    if (commitOf(`refs/heads/${own}`)) git('checkout', '--quiet', '--no-overwrite-ignore', own);
    else git('checkout', '--quiet', '--no-overwrite-ignore', '--no-track', '-b', own, `origin/${base}`);
  }
  const name = basename(git('rev-parse', '--absolute-git-dir'));
  if (!currentBranch()) git('checkout', '--quiet', '-b', branchFor({ name, branch: `dev-elves/${name}` }, '', new Set(localBranches())));
  catchUp(base);
  const commits = Number(git('rev-list', '--count', `origin/${base}..HEAD`));
  if (commits) console.error(`Commits of this branch that are not on ${base}: ${commits}. The work starts on top of them, and they go into its pull request without a review.`);
  setUp(main);
  return currentBranch();
}

/** The path where Archon looks for a checkout of the branch. */
function placeOf(branch: string) {
  const { path } = worktreeSettings(main);
  const folder = path ? join(main, path) : join(process.env.ARCHON_HOME || join(homedir(), '.archon'), 'workspaces', project?.key ?? '', 'worktrees');
  return join(folder, branch);
}

if (!isMain()) assertFree();
cleanUp();
// Again, for that may have taken minutes.
if (!isMain()) assertFree();
const own = isMain() ? '' : prepare();
const branch = own || branchFor({ name: key, branch: `dev-elves/${key.replace(/[^\w-]+/g, '-')}` }, '', new Set(localBranches()));
const place = own ? placeOf(own) : here;
let waits = false;
if (place !== here) {
  process.on('exit', () => waits || unlink(place));
  // One of an earlier chat with a branch of this name.
  unlink(place);
  mkdirSync(dirname(place), { recursive: true });
  symlinkSync(here, place);
}
// From a checkout of the pack its workflows have no publisher in their names.
const start = flags.includes('--source') ? ['try', '--workflow', workflow] : ['run', '--workflow', `malinindev/dev-elves:${workflow}`];
const { runId } = json<{ runId: string }>('workflow', ...start, '--project', project.id, '--branch', branch, ...flags, '--no-follow');

let run: Run = { id: runId, status: 'pending' };
let trouble = '';
for (const until = Date.now() + paced('EW_WAIT_MS', 90_000); !run.working_path && !ENDED.includes(run.status) && Date.now() < until; Bun.sleepSync(500)) {
  try {
    run = json<Run>('workflow', 'get', runId);
  } catch (error) {
    trouble = String(error);
  }
}
if (run.working_path && !own) {
  try {
    process.chdir(run.working_path);
    lock();
  } catch (error) {
    trouble = String(error);
  }
}
// The run has started, and whoever started it has to hear its ID.
if (trouble) console.error(`Warning, not an error: the run could not be looked at. ${trouble}`);
if (!run.working_path && ENDED.includes(run.status)) fail(`Run ${runId} did not start: ${run.terminal_record?.error ?? 'Archon gives no reason'}`);
// A run in a queue takes its checkout once its turn comes, and finds it by the link.
waits = !run.working_path;
if (own && run.working_path && run.working_path !== here) fail(`Run ${runId} works in ${run.working_path} and not in this chat's checkout, ${here}. Stop it with \`archon workflow cancel --run ${runId}\` and report this.`);
console.log(JSON.stringify({ runId, status: run.status, checkout: run.working_path ?? '', branch }));
