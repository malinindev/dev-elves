// The last step of a run: the checkout ends on the branch Archon gave the run, and clean.
import { expect, test } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { runScript, scratch } from './helpers.ts';

function checkout() {
  const dir = scratch();
  const git = (...args: string[]) => execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', ...args], { cwd: dir, encoding: 'utf8' }).trim();
  git('init', '-q', '-b', 'bb/chat');
  for (const [key, value] of [['user.email', 't@t'], ['user.name', 't']]) git('config', key ?? '', value ?? '');
  writeFileSync(join(dir, '.git', 'info', 'exclude'), 'artifacts/\n');
  writeFileSync(join(dir, 'app.ts'), 'as it was');
  git('add', '-A');
  git('commit', '-qm', 'base');
  return { dir, git, artifacts: join(dir, 'artifacts') };
}

test('the checkout goes back to the branch of the run, and what a tool left in it is put aside', () => {
  const { dir, git, artifacts } = checkout();
  git('checkout', '-q', '-b', 'feature/a');
  writeFileSync(join(dir, 'a.txt'), 'a');
  git('add', '-A');
  git('commit', '-qm', 'a');
  writeFileSync(join(artifacts, 'own-branch'), 'bb/chat\n');
  const leave = () => runScript('.shared/scripts/leave-checkout.ts', {}, { artifacts, cwd: dir }).output;
  expect(leave()).toEqual({ branch: 'bb/chat' });
  expect([git('branch', '--show-current'), existsSync(join(dir, 'a.txt')), existsSync(join(artifacts, 'undone.md'))]).toEqual(['bb/chat', false, false]);

  git('checkout', '-q', 'feature/a');
  writeFileSync(join(dir, 'app.ts'), 'rewritten by the dev server');
  writeFileSync(join(dir, 'new.txt'), 'x');
  expect(leave()).toEqual({ branch: 'bb/chat' });
  expect([git('branch', '--show-current'), git('status', '--porcelain'), readFileSync(join(dir, 'app.ts'), 'utf8')]).toEqual(['bb/chat', '', 'as it was']);
  const [, ref = ''] = /(refs\/ew\/undone\/\S+)/.exec(readFileSync(join(artifacts, 'undone.md'), 'utf8')) ?? [];
  expect([git('show', `${ref}:app.ts`), git('show', `${ref}:new.txt`)]).toEqual(['rewritten by the dev server', 'x']);
});

test('what is staged is put aside too when the file was changed again since, or put back', () => {
  for (const now of ['third version', 'as it was']) {
    const { dir, git, artifacts } = checkout();
    writeFileSync(join(dir, 'app.ts'), 'second version');
    git('add', 'app.ts');
    writeFileSync(join(dir, 'app.ts'), now);
    runScript('.shared/scripts/leave-checkout.ts', {}, { artifacts, cwd: dir });
    expect(git('status', '--porcelain')).toBe('');
    const refs = readFileSync(join(artifacts, 'undone.md'), 'utf8').match(/refs\/ew\/undone\/[^\s,]+/g) ?? [];
    expect(refs.map(ref => git('show', `${ref}:app.ts`))).toEqual(now === 'as it was' ? ['second version'] : ['third version', 'second version']);
  }
  // Staged as it is in the file: one copy is enough.
  const { dir, git, artifacts } = checkout();
  writeFileSync(join(dir, 'app.ts'), 'second version');
  git('add', 'app.ts');
  runScript('.shared/scripts/leave-checkout.ts', {}, { artifacts, cwd: dir });
  expect(readFileSync(join(artifacts, 'undone.md'), 'utf8').match(/refs\/ew\/undone\/[^\s,]+/g)).toHaveLength(1);
});

test('every stage notes the branch it begins on, and locks the checkout when Archon made it: Archon would take it for merged', () => {
  for (const script of ['discovery/scripts/start.ts', 'specify/scripts/start.ts', 'engineer/scripts/start.ts']) {
    for (const isArchons of [true, false]) {
      const { git } = checkout();
      const dir = join(scratch(), 'worktree');
      git('worktree', 'add', '-q', '-b', 'dev-elves/ABC-1', dir);
      const [artifacts, own] = [join(scratch(), 'artifacts'), git('-C', dir, 'rev-parse', '--absolute-git-dir')];
      if (isArchons) writeFileSync(join(own, 'archon-creation-id'), 'x');
      writeFileSync(join(artifacts, 'archon'), '#!/bin/sh\necho \'{"item":{"key":"ABC-1"},"runs":[]}\'\n', { mode: 0o755 });
      const { status, stderr } = runScript(script, { task: 'x', brief: '', previous: '', spec: 'null' }, { artifacts, cwd: dir, env: { CLAUDE_CONFIG_DIR: artifacts, ARCHON_CLI_COMMAND: JSON.stringify([join(artifacts, 'archon')]) } });
      expect([script, status, status && stderr]).toEqual([script, 0, 0]);
      expect([script, readFileSync(join(artifacts, 'own-branch'), 'utf8'), JSON.parse(readFileSync(join(own, 'dev-elves.json'), 'utf8'))]).toEqual([script, 'dev-elves/ABC-1\n', { own: 'dev-elves/ABC-1', made: [] }]);
      expect([script, git('worktree', 'list', '--porcelain').includes('\nlocked dev-elves: its work is not over')]).toEqual([script, isArchons]);
    }
  }
});

test('a stage without branches of its own leaves the checkout clean for the next one', () => {
  const { dir, git, artifacts } = checkout();
  writeFileSync(join(dir, 'notes.md'), 'x');
  expect(runScript('.shared/scripts/leave-checkout.ts', {}, { artifacts, cwd: dir }).output).toEqual({ branch: '' });
  expect([git('branch', '--show-current'), git('status', '--porcelain')]).toEqual(['bb/chat', '']);
});
