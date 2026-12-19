// A check of a pull request that fixes moved into runs with that pull request's commit checked out.
// A run stopped meanwhile leaves the checkout there; this puts it back on its branch.
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';

/** Where the check of a moved-into pull request records the branch it left. */
export const placingFile = (artifacts: string) => join(artifacts, 'check', 'placing.json');

/**
 * Puts the checkout back on the branch an interrupted check left; does nothing without one. Away
 * from the branch, tracked changes are the check's own and are dropped; on it, they are a
 * person's, and stay.
 */
export function restoreBranch(file: string) {
  if (!existsSync(file)) return;
  const { branch } = JSON.parse(readFileSync(file, 'utf8')) as { branch: string };
  const current = spawnSync('git', ['symbolic-ref', '--quiet', '--short', 'HEAD'], { encoding: 'utf8' }).stdout.trim();
  if (current !== branch) {
    const back = spawnSync('git', ['checkout', '--quiet', '--force', branch], { encoding: 'utf8' });
    if (back.status !== 0) throw new Error(`Cannot put the checkout back on ${branch}: ${back.stderr.trim()}`);
  }
  rmSync(file);
}
