#!/usr/bin/env bun
// Deletes what nothing needs any more: the files of runs that ended more than 14 days ago, and the
// checkouts of work that is over. Before every start (start-run.ts, start-qa.ts, /elf-setup-repo), or by hand:
//
//   bun clean-up.ts
//
// Archon judges a checkout by the branch it made for the run. The pack works on the branches of the pull
// requests, so that one has no commits, and to Archon work that has only begun looks merged. Its server deletes
// such checkouts too, every few hours. So every stage locks its checkout for git (`beginOnOwnBranch`), and the
// lock comes off here: once its pull requests are merged or closed, or nothing came of it.
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { isArchons, lock, readBranches, unlock } from '../../workflows/.shared/checkout.ts';
import { commitOf, currentBranch, git, isClean, within } from '../../workflows/.shared/git-stack.ts';

type Run = { workflow_name: string; working_path: string | null; files_retired_at: string | null };
type Project = { environments: { branchName: string; workingPath: string }[] };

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

const has = ({ runs }: { runs: Run[] }, path: string) => runs.some(run => run.working_path === path);
const liveRuns = () => json<{ runs: Run[] }>('archon', 'workflow', 'status', '--all', '--json');

function deleteCheckouts(chat: string) {
  const listed = json<{ projects: Project[] }>('archon', 'isolation', 'list', '--json');
  const live = liveRuns();
  const failed = json<{ runs: Run[] }>('archon', 'workflow', 'runs', '--all', '--status', 'failed', '--limit', '1000', '--json');
  // Without one of them nobody knows what is needed.
  if (!live || !failed || !listed) return;
  // `archon workflow resume` goes on with a failed run while its files are there. The check of a machine is run anew.
  const resumable = { runs: failed.runs.filter(run => !run.files_retired_at && !run.workflow_name.endsWith('check-machine')) };
  const others: string[] = [];
  let isAnyOver = false;
  for (const { branchName, workingPath } of listed.projects.flatMap(project => project.environments)) {
    if (!existsSync(workingPath)) continue;
    try {
      process.chdir(workingPath);
      // A chat's is not touched here, also when the chat was opened in one Archon made.
      if (workingPath === chat || !isArchons() || has(live, workingPath)) continue;
      // An error on the way leaves it locked.
      lock();
      if (isNeeded(branchName, has(resumable, workingPath))) {
        if (!readBranches().own) others.push(workingPath);
        continue;
      }
      // Once more: the next stage may have begun here meanwhile, and counts on the lock it put on.
      const now = liveRuns();
      if (!now || has(now, workingPath)) continue;
      unlock();
      isAnyOver ||= isClean();
    } catch (error) {
      // Such as one whose repository was deleted.
      warn(`looking at ${workingPath}`, error);
    }
  }
  // Archon asks GitHub about every checkout there is, for seconds each.
  if (isAnyOver) read('archon', 'isolation', 'cleanup', '--merged');
  // One of another workflow, or of an older version, is Archon's to release once its run is given up.
  for (const path of others) {
    process.chdir(path);
    unlock();
  }
}

/** What stays old is no reason to stop the work: nothing here fails a start. `chat`: a checkout that stays, whatever became of its work. */
export function cleanUp(chat = '') {
  const start = process.cwd();
  try {
    read('archon', 'workflow', 'cleanup', '--retention', '--yes');
    deleteCheckouts(chat);
  } catch (error) {
    warn('deleting what old runs left', error);
  }
  process.chdir(start);
}

if (import.meta.main) cleanUp();
