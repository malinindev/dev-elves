#!/usr/bin/env bun
// Deletes what nothing needs any more: the files of runs that ended more than 14 days ago, and the
// checkouts of work that is over. Before every start (start-run.ts, /elf-setup-repo), or by hand:
//
//   bun clean-up.ts
//
// Archon judges a checkout by the branch it made for the run. The pack works on the branches of the pull
// requests, so that one has no commits, and to Archon work that has only begun looks merged. So each
// checkout is looked at here first: one still needed is locked for as long as Archon deletes, and one whose
// pull requests are merged or closed goes back to the run's branch, where nothing holds it.
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { gitDir, readBranches } from '../../workflows/.shared/checkout.ts';
import { commitOf, currentBranch, git, isClean, within } from '../../workflows/.shared/git-stack.ts';

type Run = { workflow_name: string; working_path: string | null; files_retired_at: string | null };
type Project = { environments: { branchName: string; workingPath: string }[] };
const LOCK = 'dev-elves: its work is not over';

const warn = (what: string, why: unknown) => console.error(`Warning, not an error: ${what} failed: ${String(why).trim().slice(-500)}`);
/** What a command prints, or null and a warning. No time limit: deleting some gigabytes takes minutes, and a checkout deleted by half is worse than an old one. */
function read(command: string, ...args: string[]): string | null {
  const done = spawnSync(command, args, { encoding: 'utf8', maxBuffer: 1024 * 1024 * 1024 });
  if (done.status === 0) return done.stdout;
  warn(`\`${command} ${args.join(' ')}\``, done.stderr || done.stdout || done.error?.message);
  return null;
}
const json = <T>(command: string, ...args: string[]) => JSON.parse(read(command, ...args) ?? 'null') as T | null;

/** `over`: pull requests that are merged or closed have all of the branch. `open`: something of it is only here, or nobody can say. */
function stateOf(branch: string, own: string): 'open' | 'over' | 'empty' {
  const prs = json<{ number: number; state: string }[]>('gh', 'pr', 'list', '--head', branch, '--state', 'all', '--json', 'number,state');
  if (prs && !prs.length) return within(`refs/heads/${branch}`, `refs/heads/${own}`) ? 'empty' : 'open';
  const hasAll = ({ number }: { number: number }) => read('git', 'fetch', '--quiet', 'origin', `refs/pull/${number}/head`) !== null && within(`refs/heads/${branch}`, 'FETCH_HEAD');
  return prs?.every(pr => pr.state !== 'OPEN') && prs.some(hasAll) ? 'over' : 'open';
}

/** Whether the current checkout is still needed; puts one whose work is over on the run's branch, `own`. */
function isNeeded(own: string, hasFailed: boolean): boolean {
  const branches = [...new Set([...readBranches().made, currentBranch()])].filter(branch => branch && branch !== own && commitOf(`refs/heads/${branch}`));
  const states = branches.map(branch => stateOf(branch, own));
  if (states.includes('open') || (hasFailed && !states.includes('over'))) return true;
  // Commits on no branch, and changes that are not committed, are Archon's to judge where they are.
  if (states.length && currentBranch() && isClean()) git('checkout', '--quiet', own);
  return false;
}

const lockFile = () => join(gitDir(), 'locked');
/** Takes this script's lock off the current checkout; one somebody else put there stays. */
function unlock() {
  if (existsSync(lockFile()) && readFileSync(lockFile(), 'utf8').trim() === LOCK) git('worktree', 'unlock', '.');
}

function deleteCheckouts() {
  const live = json<{ runs: Run[] }>('archon', 'workflow', 'status', '--all', '--json');
  const failed = json<{ runs: Run[] }>('archon', 'workflow', 'runs', '--all', '--status', 'failed', '--limit', '1000', '--json');
  const listed = json<{ projects: Project[] }>('archon', 'isolation', 'list', '--json');
  // Without one of them nobody knows what is needed.
  if (!live || !failed || !listed) return;
  const has = ({ runs }: { runs: Run[] }, path: string) => runs.some(run => run.working_path === path);
  // `archon workflow resume` goes on with a failed run while its files are there. The check of a machine is run anew.
  const resumable = { runs: failed.runs.filter(run => !run.files_retired_at && !run.workflow_name.endsWith('check-machine')) };
  const seen: string[] = [];
  let isAnyOver = false;
  for (const { branchName, workingPath } of listed.projects.flatMap(project => project.environments)) {
    if (!existsSync(workingPath)) continue;
    try {
      process.chdir(workingPath);
      // Archon's own mark of a checkout it made. It deletes no other, and a chat's is not touched here.
      if (!existsSync(join(gitDir(), 'archon-creation-id'))) continue;
      if (has(live, workingPath)) continue;
      seen.push(workingPath);
      // Locked until it is known to be over: an error on the way leaves it so.
      if (!existsSync(lockFile())) git('worktree', 'lock', '--reason', LOCK, '.');
      if (isNeeded(branchName, has(resumable, workingPath))) continue;
      unlock();
      isAnyOver ||= isClean();
    } catch (error) {
      // Such as one whose repository was deleted.
      warn(`looking at ${workingPath}`, error);
    }
  }
  // Archon asks GitHub about every checkout there is, for seconds each.
  if (isAnyOver) read('archon', 'isolation', 'cleanup', '--merged');
  for (const path of seen.filter(existsSync)) {
    process.chdir(path);
    unlock();
  }
}

/** The ID of the process that cleans up now: a second one would take the locks off under the first. */
const TURN = join(process.env.ARCHON_HOME || join(homedir(), '.archon'), 'dev-elves-clean-up.pid');
function takeTurn(): boolean {
  if (existsSync(TURN)) {
    try {
      process.kill(Number(readFileSync(TURN, 'utf8')), 0);
      return false;
    } catch {
      // That process was cut off.
      rmSync(TURN, { force: true });
    }
  }
  writeFileSync(TURN, String(process.pid), { flag: 'wx' });
  return true;
}

/** What stays old is no reason to stop the work: nothing here fails a start. */
export function cleanUp() {
  const start = process.cwd();
  try {
    if (!takeTurn()) return;
    try {
      read('archon', 'workflow', 'cleanup', '--retention', '--yes');
      deleteCheckouts();
    } finally {
      rmSync(TURN, { force: true });
    }
  } catch (error) {
    warn('deleting what old runs left', error);
  }
  process.chdir(start);
}

if (import.meta.main) cleanUp();
