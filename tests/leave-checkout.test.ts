// The run's last step: the checkout ends on the branch Archon gave the run.
import { expect, test } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { runScript, scratch } from './helpers.ts';

test('the checkout goes back to the branch of the run, and work not committed stays with a note of where it was', () => {
  for (const dirty of [false, true]) {
    const dir = scratch();
    const git = (...args: string[]) => execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', ...args], { cwd: dir, encoding: 'utf8' }).trim();
    git('init', '-q', '-b', 'archon/task');
    writeFileSync(join(dir, '.git', 'info', 'exclude'), 'artifacts/\n');
    git('commit', '-q', '--allow-empty', '-m', 'base');
    git('checkout', '-q', '-b', 'feature/a');
    writeFileSync(join(dir, 'a.txt'), 'a');
    git('add', '-A');
    git('commit', '-qm', 'a');
    if (dirty) writeFileSync(join(dir, 'half.txt'), 'x');
    const artifacts = join(dir, 'artifacts');
    writeFileSync(join(artifacts, 'own-branch'), 'archon/task\n');
    expect(runScript('engineer/scripts/leave-checkout.ts', {}, { artifacts, cwd: dir }).output).toEqual({ branch: 'archon/task' });
    expect(git('branch', '--show-current')).toBe('archon/task');
    expect([existsSync(join(dir, 'a.txt')), existsSync(join(dir, 'half.txt'))]).toEqual([dirty, dirty]);
    expect(existsSync(join(artifacts, 'checkout-head')) && readFileSync(join(artifacts, 'checkout-head'), 'utf8')).toBe(dirty && 'feature/a\n');
  }
});
