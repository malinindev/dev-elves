// The stack's branches in the run's checkout: one per pull request, bottom first, each on top of
// the one below, the lowest on the commit the run started from.
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';

/** Branch names with the commit each points at. */
export type Refs = Record<string, string>;

const run = (...args: string[]) => spawnSync('git', args, { encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 });
export function git(...args: string[]): string {
  const out = run(...args);
  if (out.status !== 0) throw new Error(`git ${args.join(' ')} failed: ${(out.stderr || out.error?.message || '').trim()}`);
  return out.stdout.trim();
}
/** The commit a ref names, or ''. */
export const commitOf = (ref: string) => run('rev-parse', '--verify', '--quiet', `${ref}^{commit}`).stdout.trim();
export const isClean = () => git('status', '--porcelain') === '';
export const currentBranch = () => run('branch', '--show-current').stdout.trim();
const within = (lower: string, upper: string) => run('merge-base', '--is-ancestor', lower, upper).status === 0;

export const refsOf = (branches: string[]): Refs => Object.fromEntries(branches.map(b => [b, commitOf(`refs/heads/${b}`)]).filter(([, sha]) => sha));

/** Whether a rebase, merge or cherry-pick was left half done. */
export const midOperation = () => ['rebase-merge', 'rebase-apply', 'MERGE_HEAD', 'CHERRY_PICK_HEAD'].some(name => existsSync(git('rev-parse', '--git-path', name)));

/** Undoes a half-done operation and everything not committed; ignored files stay. */
export function cleanUp() {
  for (const operation of ['rebase', 'merge', 'cherry-pick']) run(operation, '--abort');
  run('bisect', 'reset');
  git('reset', '--quiet', '--hard');
  git('clean', '--quiet', '-fd');
}

/**
 * Keeps what is about to be undone under refs of its own: each branch that moved, and what was not
 * committed. Returns the refs made.
 */
export function keepUndone(under: string, before: Refs): string[] {
  const kept: [string, string][] = Object.entries(refsOf(Object.keys(before))).filter(([branch, sha]) => sha !== before[branch]);
  // Commits made on no branch are on none of the above.
  const head = commitOf('HEAD');
  if (!currentBranch() && !Object.keys(before).some(branch => within(head, `refs/heads/${branch}`))) kept.push(['head', head]);
  // `stash create` makes the commit and changes neither the checkout nor the stash; it cannot during a conflict.
  if (!isClean() && run('add', '--all').status === 0) kept.push(['uncommitted', run('stash', 'create').stdout.trim()]);
  return kept.filter(([, sha]) => sha).map(([name, sha]) => {
    git('update-ref', `${under}/${name}`, sha);
    return `${under}/${name}`;
  });
}

/** Puts the branches back where `refs` has them, with `branch` checked out. */
export function restore(refs: Refs, branch: string) {
  cleanUp();
  git('checkout', '--quiet', '--detach');
  for (const [name, sha] of Object.entries(refs)) git('update-ref', `refs/heads/${name}`, sha);
  git('checkout', '--quiet', branch);
}

/** What is wrong with the checkout after an agent's step, or '': the next step needs it whole. */
export function stackProblem(base: string, branches: string[], expected: string): string {
  if (midOperation()) return 'A rebase, merge or cherry-pick is left unfinished.';
  const dirty = git('status', '--porcelain');
  if (dirty) return `The checkout has uncommitted changes: ${dirty.split('\n').slice(0, 20).join(', ')}.`;
  let below = base;
  for (const branch of branches) {
    const tip = commitOf(`refs/heads/${branch}`);
    if (!tip) return `Branch ${branch} is gone.`;
    if (!within(below, tip)) return `Branch ${branch} is not on top of ${below === base ? 'the commit the run started from' : 'the branch below it'}.`;
    below = `refs/heads/${branch}`;
  }
  const current = currentBranch();
  return current === expected ? '' : `The checkout is on ${current || 'a detached HEAD'}, not on ${expected}.`;
}

/** A fingerprint of what each branch itself changes, whatever it stands on; indentation counts. */
export function ownChanges(base: string, refs: Refs, branches: string[]): string[] {
  let below = base;
  return branches.map(branch => {
    const tip = refs[branch] ?? '';
    if (!tip) return '';
    const diff = run('diff', '--full-index', '--binary', below, tip).stdout;
    below = tip;
    return spawnSync('git', ['patch-id', '--verbatim'], { input: diff, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 }).stdout.split(' ')[0] ?? '';
  });
}
export const changedFiles = (from: string, to: string) => (from && to && from !== to ? git('diff', '--name-only', from, to).split('\n').filter(Boolean) : []);

/** Where the stack leaves the base branch now: `base`, or a later commit of it the stack was moved onto. */
export function forkPoint(base: string, bottom: string): string {
  const fork = run('merge-base', `origin/${process.env.BASE_BRANCH ?? ''}`, bottom).stdout.trim();
  return fork && within(base, fork) ? fork : base;
}
