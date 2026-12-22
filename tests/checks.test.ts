// The project's own check commands, as the deliver loop runs them.
import { describe, expect, test } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { PACK, profileHome, scratch } from './helpers.ts';

type Checked = { ran: boolean; passed: boolean; log: string };
/** Runs the commands the way a script of the pack does, in a process of its own. */
function checked(first: string, main: string, at: { dir?: string; env?: Record<string, string> } = {}): Checked {
  const dir = at.dir ?? scratch();
  const code = `import { checkCommands, runChecks } from ${JSON.stringify(join(PACK, '.shared', 'run-checks.ts'))}; console.log(JSON.stringify(runChecks(checkCommands(process.env.FIRST, process.env.MAIN), 'pr-1')));`;
  return JSON.parse(execFileSync('bun', ['--no-env-file', '-e', code], { cwd: dir, encoding: 'utf8', env: { PATH: process.env.PATH ?? '', HOME: process.env.HOME ?? '', ARTIFACTS_DIR: join(dir, 'artifacts'), FIRST: first, MAIN: main, ...at.env } })) as Checked;
}

describe("the project's checks", () => {
  test('run in order, and the first that fails ends them', () => {
    const { passed, log } = checked('echo fast; false', 'echo slow');
    expect(passed).toBe(false);
    expect(readFileSync(log, 'utf8')).toContain('fast');
    expect(readFileSync(log, 'utf8')).not.toContain('slow');
    expect(checked('true', 'true')).toMatchObject({ ran: true, passed: true });
    expect(checked('true', 'exit 3')).toMatchObject({ passed: false });
  });
  test('a command that stops on its own error fails, followed by others or not', () => {
    expect(checked('set -e; false; echo fast', 'true')).toMatchObject({ ran: true, passed: false });
  });
  test('the same command runs once when it is both; none at all passes and says it did not run', () => {
    expect(readFileSync(checked('echo once', 'echo once').log, 'utf8').match(/once/g)?.length).toBe(2);
    expect(checked('', ' ')).toEqual({ ran: false, passed: true, log: '' });
  });
  test("run in the run's environment: a login profile puts no other program first", () => {
    expect(checked('', 'case "$PATH" in /from-profile*) exit 1;; esac', { env: { HOME: profileHome() } })).toMatchObject({ ran: true, passed: true });
  });
  test('a pass on the same clean commit is taken, but not once its message or the base branch changed', () => {
    const dir = scratch();
    const git = (...args: string[]) => execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', ...args], { cwd: dir, encoding: 'utf8' }).trim();
    git('init', '-q');
    writeFileSync(join(dir, '.git', 'info', 'exclude'), 'artifacts/\n');
    git('commit', '-q', '--allow-empty', '-m', 'base');
    git('update-ref', 'refs/remotes/origin/main', 'HEAD');
    const count = join(scratch(), 'count');
    const check = () => checked('', `echo ran >> ${count}`, { dir, env: { BASE_BRANCH: 'main' } });
    const runs = () => readFileSync(count, 'utf8').trim().split('\n').length;
    expect(check()).toMatchObject({ passed: true });
    check();
    expect(runs()).toBe(1);
    git('commit', '-q', '--allow-empty', '--amend', '-m', 'reworded');
    check();
    expect(runs()).toBe(2);
    git('commit', '-q', '--allow-empty', '-m', 'main moved');
    git('update-ref', 'refs/remotes/origin/main', 'HEAD');
    git('reset', '-q', '--hard', 'HEAD~1');
    check();
    expect(runs()).toBe(3);
  });
});
