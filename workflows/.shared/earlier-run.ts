// The run an Engineering run goes on from (`--adopt`): where it is, and what its files say of how
// far it got. Both sides read it: take-over.ts in the new run, and skills/_shared/continue-run.ts,
// which starts that run and may not stop the earlier one before it knows it can be taken over.
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { isArchons, lock, noteBranches } from './checkout.ts';
import { currentBranch } from './git-stack.ts';

/** The earlier run's artifacts, or '' in a run that began by itself. */
export const earlierRun = () => process.env.ADOPTED_RUN_DIR ?? '';
/** Whether a run got as far as a reviewed plan. */
export const hasPlan = (run: string) => Boolean(run) && existsSync(join(run, 'plan', 'approved-doc.md'));
/** Whether a run is of a version before 0.13.0, whose progress is unreadable now: it kept it in a file of its own, and its plan did not list the requirements. */
export const isTooOld = (run: string) => existsSync(join(run, 'build', 'state.json')) || (hasPlan(run) && !existsSync(join(run, 'plan', 'requirements.json')));
export const TOO_OLD = 'is of a version of the pack before 0.13.0, whose progress this one cannot read: let it end on its own version, or start a new run.';
/** The runs this one goes on from, the first one first, for the table of time and cost. Written once the work is taken over. */
export const EARLIER_RUNS = 'earlier-runs.json';
export const OWN_BRANCH_FILE = 'own-branch';
const ownBranchFile = () => join(process.env.ARTIFACTS_DIR ?? '', OWN_BRANCH_FILE);
/**
 * Writes down the branch Archon gave the run, on which it has to end, and locks a checkout Archon made until
 * skills/_shared/clean-up.ts finds its work over. Every stage does it first: between two of them the lock may
 * have come off.
 */
export function beginOnOwnBranch() {
  writeFileSync(ownBranchFile(), `${currentBranch()}\n`);
  noteBranches(currentBranch(), []);
  if (isArchons()) lock();
}
export const ownBranch = () => (existsSync(ownBranchFile()) ? readFileSync(ownBranchFile(), 'utf8').trim() : '');
/** Where the checkout stood before continue-run.ts put it on that branch, with work not committed. */
export const HEAD_FILE = 'checkout-head';
