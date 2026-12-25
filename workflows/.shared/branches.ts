// The names of the run's branches: free ones, here and on GitHub.
import { execFileSync, spawnSync } from 'node:child_process';

/** The branch of a pull request: the one wanted for it when git can take it, it carries the key and nobody has it. */
export function branchFor(pr: { name: string; branch: string }, key: string, taken: Set<string>): string {
  const valid = spawnSync('git', ['check-ref-format', '--branch', pr.branch]).status === 0;
  const words = pr.name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || 'change';
  const wanted = valid && pr.branch.toLowerCase().includes(key.toLowerCase()) ? pr.branch : `feature/${[key.toLowerCase(), words].filter(Boolean).join('-')}`;
  // A branch `a` and a branch `a/b` cannot both exist: a number at the end helps the first, not the second.
  const free = [...taken].some(other => wanted.startsWith(`${other}/`)) ? wanted.replaceAll('/', '-') : wanted;
  const clashes = (name: string) => [...taken].some(other => other === name || other.startsWith(`${name}/`));
  let name = free;
  for (let n = 2; clashes(name); n += 1) name = `${free}-${n}`;
  taken.add(name);
  return name;
}

export const localBranches = (): string[] => execFileSync('git', ['for-each-ref', '--format=%(refname:short)', 'refs/heads'], { encoding: 'utf8' }).split('\n').filter(Boolean);
/** Throws when GitHub does not answer or refuses the login. */
export const remoteBranches = (): string[] => execFileSync('git', ['ls-remote', '--heads', 'origin'], { encoding: 'utf8', timeout: 60_000 }).split('\n').map(line => line.split('refs/heads/')[1] ?? '').filter(Boolean);
