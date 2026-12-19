// Archon continues a run (`--adopt`) only on the branch it recorded for the run's checkout. The run
// notes that branch when it starts, and delivery, which leaves the checkout on a pull request's
// branch, brings it back there.
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const file = () => join(process.env.ARTIFACTS_DIR ?? '', 'run-branch');
const git = (...args: string[]) => spawnSync('git', args, { encoding: 'utf8' });
const currentBranch = () => git('branch', '--show-current').stdout.trim();

/** Notes the branch the run's checkout is on: the one Archon recorded for it. */
export function recordRunBranch() {
  const branch = currentBranch();
  if (branch) writeFileSync(file(), branch);
}

/**
 * Moves the run's branch up to the commit checked out now and switches to it, so the code stays
 * as it is. Returns why it could not, or an empty string.
 */
export function returnToRunBranch(): string {
  const run = existsSync(file()) ? readFileSync(file(), 'utf8').trim() : '';
  const current = currentBranch();
  if (!run || current === run) return '';
  const head = git('rev-parse', 'HEAD').stdout.trim();
  const old = git('rev-parse', '--verify', '--quiet', `refs/heads/${run}`).stdout.trim();
  const behind = Boolean(old) && git('merge-base', '--is-ancestor', old, head).status === 0;
  if (behind && git('update-ref', `refs/heads/${run}`, head, old).status === 0 && git('checkout', '--quiet', run).status === 0) return '';
  return `The checkout stays on ${current || 'a detached HEAD'}: the run's branch ${run} could not be moved up to it, so continuing the run with --adopt needs \`git switch ${run}\` and \`git merge --ff-only ${head.slice(0, 12)}\` first.`;
}
