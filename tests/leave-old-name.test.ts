// toolchain/leave-old-name.sh in a home of its own, with stand-ins for Archon, Claude Code and setup.sh:
// what it moves from engineering-workflows, the pack's old name, and what it leaves alone.
import { describe, expect, test } from 'bun:test';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { PACK, scratch, writeJson } from './helpers.ts';

const SCRIPT = resolve(PACK, '..', 'toolchain', 'leave-old-name.sh');
const [OLD, NEW] = ['.archon/packs/malinindev.engineering-workflows.yaml', '.archon/packs/malinindev.dev-elves.yaml'];
const CHAIN = 'malinindev.engineering-workflows-o-r-engineer-after-specify.json';

/** A machine with the old pack and one connected repository, whose path has a space. */
function machine({ runs = [] as object[], tracked = false, installed = true, projectFails = false } = {}) {
  const home = scratch();
  const [bin, repo, archon, checkout, log] = ['bin', 'my repo', 'archon', 'old', 'log'].map(name => join(home, name)) as [string, string, string, string, string];
  const write = (file: string, text: string, mode?: number) => {
    mkdirSync(resolve(file, '..'), { recursive: true });
    writeFileSync(file, text, { mode });
  };
  const git = (...args: string[]) => execFileSync('git', ['-c', 'user.email=t@example.com', '-c', 'user.name=t', ...args], { cwd: repo });
  write(log, '');
  write(join(home, 'installed'), installed ? 'malinindev/engineering-workflows/workflows  workflow-pack\n' : '');
  writeJson(join(home, 'runs.json'), { runs });
  write(join(bin, 'archon'), `#!/bin/sh\ncase "$1 $2" in\n"plugin list") cat "$HOME/installed" ;;\n"workflow status") cat "$HOME/runs.json" ;;\n*) echo "archon $*" >>"$HOME/log" ;;\nesac\n`, 0o755);
  write(join(bin, 'claude'), `#!/bin/sh\ncase "$*" in\n"plugin marketplace list --json") echo '[{"name":"engineering-workflows"},{"name":"dev-elves"}]' ;;\n*) echo "claude $*" >>"$HOME/log" ;;\nesac\n`, 0o755);
  write(join(bin, 'setup'), `#!/bin/sh\necho "setup $*" >>"$HOME/log"\nexit ${projectFails ? 1 : 0}\n`, 0o755);
  mkdirSync(repo);
  git('init', '-q');
  write(join(repo, OLD), 'settings: {}\n');
  if (tracked) git('add', OLD), git('commit', '-qm', 'settings');
  else {
    write(join(repo, '.archon', 'config.yaml'), `worktree:\n  copyFiles:\n    - .env\n    - ${OLD}\n`);
    write(join(repo, '.git', 'info', 'exclude'), `.archon/config.yaml\n${OLD}\n`);
  }
  for (const folder of ['triggers', 'bindings/o/r']) {
    writeJson(join(archon, folder, CHAIN), { binding: { launch: { cwd: repo } } });
    writeJson(join(archon, folder, 'someone.else.json'), {});
  }
  write(join(checkout, 'install.sh'), '# https://github.com/malinindev/engineering-workflows\n');
  mkdirSync(join(home, '.claude', 'skills'), { recursive: true });
  for (const [name, from] of [['engineer', checkout], ['feature', join(home, 'theirs')]] as const) {
    mkdirSync(join(from, 'skills', name), { recursive: true });
    symlinkSync(join(from, 'skills', name), join(home, '.claude', 'skills', name));
  }
  const run = (...args: string[]) => spawnSync('bash', [SCRIPT, ...args], { encoding: 'utf8', env: { ...process.env, HOME: home, ARCHON_HOME: archon, PATH: `${bin}:${process.env.PATH}` } });
  return {
    repo, git,
    check: () => run('check'),
    move: () => run('move', join(bin, 'setup')),
    read: (file: string) => readFileSync(join(repo, file), 'utf8'),
    did: () => readFileSync(log, 'utf8').trim().split('\n').filter(Boolean),
    chains: () => ['triggers', 'bindings/o/r'].flatMap(folder => readdirSync(join(archon, folder))),
    skills: () => readdirSync(join(home, '.claude', 'skills')).sort(),
  };
}

test('settings, chain and plugins move, the old pack goes last, and what is not ours stays', () => {
  const on = machine();
  expect(on.move()).toMatchObject({ status: 0, stderr: '' });
  expect(on.did()).toEqual([`setup project ${on.repo}`, 'claude plugin marketplace remove engineering-workflows', 'archon plugin remove malinindev/engineering-workflows/workflows']);
  expect([existsSync(join(on.repo, OLD)), on.read(NEW)]).toEqual([false, 'settings: {}\n']);
  expect(on.read('.archon/config.yaml')).toBe(`worktree:\n  copyFiles:\n    - .env\n    - ${NEW}\n`);
  expect(on.git('status', '--porcelain').toString()).toBe('');
  expect(on.chains()).toEqual(['someone.else.json', 'someone.else.json']);
  expect(on.skills()).toEqual(['feature']);
});

test('settings in git stay, and the user is told what to do', () => {
  const on = machine({ tracked: true });
  const { status, stderr } = on.move();
  expect([status, on.read(OLD), existsSync(join(on.repo, NEW))]).toEqual([0, 'settings: {}\n', false]);
  expect(stderr).toContain('run /elf-setup-repo there, which renames it in a pull request');
});

describe('nothing is removed', () => {
  test('while a run of the old name has not ended; a run of another pack does not count', () => {
    const run = (workflow_name: string) => ({ id: `id-of-${workflow_name}`, status: 'paused', workflow_name });
    const on = machine({ runs: [run('malinindev/engineering-workflows:engineer'), run('other')] });
    for (const { status, stderr } of [on.check(), on.move()]) {
      expect(status).toBe(1);
      expect(stderr).toContain('id-of-malinindev/engineering-workflows:engineer paused');
      expect(stderr).not.toContain('id-of-other');
    }
    expect([on.did(), on.read(OLD), on.skills()]).toEqual([[], 'settings: {}\n', ['engineer', 'feature']]);
    expect(machine({ runs: [run('other')] }).check().status).toBe(0);
  });
  test('when a repository could not be connected again, so the next install does the move again', () => {
    const on = machine({ projectFails: true });
    expect(on.move().status).not.toBe(0);
    expect(on.did()).toEqual([`setup project ${on.repo}`]);
    expect(on.chains()).toContain(CHAIN);
  });
  test('on a machine without the old pack', () => {
    const on = machine({ installed: false });
    expect([on.check().status, on.move().status, on.did(), on.read(OLD)]).toEqual([0, 0, [], 'settings: {}\n']);
  });
});
