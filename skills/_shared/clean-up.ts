#!/usr/bin/env bun
// Deletes what nothing needs any more: the files of runs that ended more than 14 days ago, and the
// checkouts of work that is merged or closed. Before every start (start-run.ts, /elf-setup-repo), or by hand:
//
//   bun clean-up.ts
//
// Archon keeps what is not committed or not pushed, but takes a branch without commits for a merged one. So
// it would delete the checkout of a run that failed while it planned, which `archon workflow resume` needs:
// that one is locked meanwhile, for as long as the files of its run are kept.
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

type Run = { status: string; workflow_name: string; working_path: string | null; files_retired_at: string | null };
const LOCK = 'dev-elves: its run can still be resumed';

const run = (command: string, ...args: string[]) => spawnSync(command, args, { encoding: 'utf8', timeout: 120_000, maxBuffer: 1024 * 1024 * 1024 });
function archon(...args: string[]): string {
  const done = run('archon', ...args);
  // What stays old is no reason to stop the work.
  if (done.status !== 0) console.error(`Warning, not an error: \`archon ${args.join(' ')}\` failed: ${(done.stderr || done.stdout || done.error?.message || '').trim().slice(-500)}`);
  return done.status === 0 ? done.stdout : '';
}

/** The checkouts whose last run failed and still has its files. The check of a machine is run anew, not resumed. */
function resumable(): string[] {
  const { runs } = JSON.parse(archon('workflow', 'runs', '--all', '--limit', '200', '--json') || '{"runs":[]}') as { runs: Run[] };
  const last = new Map<string, Run>();
  for (const each of runs) if (each.working_path && !last.has(each.working_path)) last.set(each.working_path, each);
  return [...last].filter(([path, { status, workflow_name, files_retired_at }]) => status === 'failed' && !files_retired_at && !workflow_name.endsWith('check-machine') && existsSync(path)).map(([path]) => path);
}

export function cleanUp() {
  archon('workflow', 'cleanup', '--retention', '--yes');
  const kept = resumable();
  // A lock of somebody else's stays, one of a cleanup that was cut off goes.
  for (const path of kept) run('git', '-C', path, 'worktree', 'lock', '--reason', LOCK, path);
  archon('isolation', 'cleanup', '--merged', '--include-closed');
  for (const path of kept) {
    const lock = join(run('git', '-C', path, 'rev-parse', '--absolute-git-dir').stdout.trim(), 'locked');
    if (existsSync(lock) && readFileSync(lock, 'utf8').trim() === LOCK) run('git', '-C', path, 'worktree', 'unlock', path);
  }
}

if (import.meta.main) cleanUp();
