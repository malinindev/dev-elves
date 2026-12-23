// A review round in the background: the author goes on writing the next unit meanwhile. The round
// reads a copy of the checkout at one commit, a worktree of its own without a branch, so nothing
// moves under the reviewers. `startReview` starts it and returns at once; its result is
// `<dir>/result.json`, written whole when the round is over. One review runs at a time.
//
// Run as a program (`bun review-job.ts <dir>`), it is that background process.
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, openSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Job } from './journal.ts';
import type { Reviewed } from './review-loop.ts';
import { reviewRound, type Round } from './revmux-round.ts';

/** A round ends itself within an hour; one still running after this hangs. */
const HANGS_MS = 70 * 60_000;
const copy = (artifacts = process.env.ARTIFACTS_DIR ?? '') => join(artifacts, 'review-copy');

function checkout(commit: string) {
  const at = copy();
  // A copy that a crash left half made (a lock of git's in it) is made anew.
  if (existsSync(at) && spawnSync('git', ['-C', at, 'checkout', '--quiet', '--force', '--detach', commit]).status !== 0) removeCopy();
  const run = existsSync(at) ? null : spawnSync('git', ['worktree', 'add', '--quiet', '--force', '--detach', at, commit], { encoding: 'utf8' });
  if (run && run.status !== 0) throw new Error(`The copy to review could not be made: ${run.stderr.trim()}`);
  spawnSync('git', ['-C', at, 'clean', '--quiet', '-fd']);
}

/** Starts a round over `commit`. */
export function startReview(round: Omit<Round, 'artifacts' | 'workdir'>, commit: string): Job {
  checkout(commit);
  const artifacts = process.env.ARTIFACTS_DIR ?? '';
  const started = Date.now();
  const dir = join(artifacts, 'review-jobs', `${round.task}-${started}`);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'round.json'), JSON.stringify({ ...round, artifacts, workdir: copy() } satisfies Round, null, 2));
  const log = openSync(join(dir, 'job.log'), 'a');
  const child = spawn(process.execPath, [import.meta.path, dir], { cwd: copy(), detached: true, stdio: ['ignore', log, log] });
  child.unref();
  return { key: round.task, dir, pid: child.pid ?? 0, started, outdated: false };
}

/** Whether the job's own process still runs: its pid may belong to another program after a restart. */
const alive = (job: Job) => spawnSync('ps', ['-o', 'args=', '-p', String(job.pid)], { encoding: 'utf8' }).stdout.includes(job.dir);

/** The job's result; `lost` when it died or hangs without one. */
export function reviewState(job: Job): { state: 'running' | 'lost' } | { state: 'over'; reviewed: Reviewed } {
  const file = join(job.dir, 'result.json');
  // Asked in this order: a job may write its result and end between the two questions.
  const running = alive(job) && Date.now() - job.started < HANGS_MS;
  if (existsSync(file)) return { state: 'over', reviewed: JSON.parse(readFileSync(file, 'utf8')) as Reviewed };
  return { state: running ? 'running' : 'lost' };
}

/** Stops the job with everything it started. */
export function stopReview(job: Job) {
  if (!job.pid || !alive(job)) return;
  try {
    process.kill(-job.pid, 'SIGTERM');
  } catch {
    // It ended in between.
  }
}

/** Removes the copy a run made; the reports stay. */
export function removeCopy(artifacts?: string) {
  const at = copy(artifacts);
  if (!existsSync(at)) return;
  spawnSync('git', ['worktree', 'remove', '--force', at]);
  rmSync(at, { recursive: true, force: true });
}

if (import.meta.main) {
  const dir = process.argv[2] ?? '';
  const reviewed = reviewRound(JSON.parse(readFileSync(join(dir, 'round.json'), 'utf8')) as Round);
  writeFileSync(join(dir, 'result.json.tmp'), JSON.stringify(reviewed, null, 2));
  renameSync(join(dir, 'result.json.tmp'), join(dir, 'result.json'));
}
