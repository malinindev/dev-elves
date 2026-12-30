// skills/_shared/local-changes.ts on a real repository, with a stand-in for GitHub: what is
// reviewed, and that the checkout is as it was.
import { describe, expect, test } from 'bun:test';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { PACK, scratch } from './helpers.ts';

const SCRIPT = resolve(PACK, '..', 'skills', 'elf-review', 'scripts', 'local-changes.ts');
type Changes = { branch: string; base: string; from: string; commit: string; uncommitted: string[]; size: { files: number; lines: number } };

/** A clone on the branch `feature`, one commit ahead of `main`, which has moved on since on GitHub. */
function checkout(pulls: object[] = []) {
  const root = scratch();
  const [origin, dir, bin] = [join(root, 'origin'), join(root, 'checkout'), join(root, 'bin')];
  const git = (cwd: string, ...args: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { cwd, encoding: 'utf8' }).trim();
  const put = (path: string, text: string, at = dir) => { mkdirSync(dirname(join(at, path)), { recursive: true }); writeFileSync(join(at, path), text); };
  const commit = (cwd: string, message: string) => { git(cwd, 'add', '-A'); git(cwd, 'commit', '-q', '-m', message); return git(cwd, 'rev-parse', 'HEAD'); };
  mkdirSync(origin);
  git(origin, 'init', '-q', '-b', 'main');
  for (const file of ['kept.ts', 'edited.ts', 'staged.ts', 'gone.ts']) put(file, 'one\n', origin);
  put('.gitignore', 'ignored.log\n', origin);
  const fork = commit(origin, 'first');
  git(root, 'clone', '-q', origin, dir);
  // This checkout has not heard of it yet.
  git(origin, 'branch', 'release');
  put('later.ts', 'later\n', origin);
  commit(origin, 'main moves on');
  git(dir, 'checkout', '-q', '-b', 'feature');
  put('committed.ts', 'first\nsecond\n');
  const head = commit(dir, 'the change');
  mkdirSync(bin);
  writeFileSync(join(bin, 'gh'), `#!/usr/bin/env bun
const args = process.argv.slice(2).join(' ');
if (process.env.DOWN) { console.error('no route to host'); process.exit(1); }
if (args.startsWith('pr list --head feature --state open')) console.log('${JSON.stringify(pulls)}');
else if (args.startsWith('pr list')) console.log('[]');
else if (args.startsWith('repo view')) console.log('main');
else process.exit(1);
`, { mode: 0o755 });
  const run = (cwd = dir, env = {}) => spawnSync('bun', [SCRIPT], { cwd, encoding: 'utf8', env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, EW_POLL_MS: '1', ...env } });
  const changes = (cwd = dir) => JSON.parse(run(cwd).stdout) as Changes;
  /** The files of the change, as the reviewers get them. */
  const reviewed = ({ from, commit }: Changes) => git(dir, 'diff', '--name-status', `${from}...${commit}`).split('\n').map(line => line.replace('\t', ' '));
  return { dir, fork, head, git: (...args: string[]) => git(dir, ...args), put, run, changes, reviewed };
}

describe('what is reviewed', () => {
  test('the commits of the branch since it left its base, not what the base has got since', () => {
    const { fork, head, changes, reviewed } = checkout();
    const found = changes();
    expect(found).toEqual({ branch: 'feature', base: 'main', from: fork, commit: head, uncommitted: [], size: { files: 1, lines: 2 } });
    expect(reviewed(found)).toEqual(['A committed.ts']);
  });

  test('everything that is not committed, new files too, and the checkout stays as it was', () => {
    const { dir, head, git, put, changes, reviewed } = checkout();
    put('edited.ts', 'one\ntwo\n');
    put('staged.ts', 'two\n');
    git('add', 'staged.ts');
    put('staged.ts', 'three\n');
    rmSync(join(dir, 'gone.ts'));
    put('new folder/новый.ts', 'new\n');
    put('ignored.log', 'x\n');
    const index = join(dir, '.git', 'index');
    const before = [git('status', '--porcelain'), git('diff', '--cached'), readFileSync(index, 'base64')];
    const found = changes();
    expect([git('status', '--porcelain'), git('diff', '--cached'), readFileSync(index, 'base64')]).toEqual(before);
    expect([git('rev-parse', 'HEAD'), git('branch', '--contains', found.commit), git('stash', 'list')]).toEqual([head, '', '']);
    expect(found.uncommitted.sort()).toEqual(['edited.ts', 'gone.ts', 'new folder/новый.ts', 'staged.ts']);
    expect(found.size).toEqual({ files: 5, lines: 7 });
    git('config', 'core.quotePath', 'false');
    expect(reviewed(found)).toEqual(['A committed.ts', 'M edited.ts', 'D gone.ts', 'A new folder/новый.ts', 'M staged.ts']);
    expect(git('show', `${found.commit}:staged.ts`)).toBe('three');
  });

  test('the whole checkout, also from a folder of it, but never the archive of earlier reviews', () => {
    const { dir, put, changes, reviewed } = checkout();
    put('src/a.ts', 'a\n');
    put('top.ts', 'top\n');
    put('.revmux/tasks/feature/01-initial/findings.json', '{}\n');
    // A review makes git ignore the archive, so the first one meets it in sight and every later one ignored.
    for (const ignored of [false, true]) {
      if (ignored) put('.git/info/exclude', '.revmux/tasks/\n');
      const found = changes(join(dir, 'src'));
      expect(found.uncommitted.sort()).toEqual(['src/a.ts', 'top.ts']);
      expect(reviewed(found)).toEqual(['A committed.ts', 'A src/a.ts', 'A top.ts']);
    }
  });

  test('a file staged as deleted, one that became a folder, one git ignores but tracks, and a name that looks like a pattern', () => {
    const { dir, git, put, changes, reviewed } = checkout();
    put('forced.log', 'one\n');
    put('.git/info/exclude', 'forced.log\n');
    git('add', '-f', 'forced.log');
    git('commit', '-q', '-m', 'tracked though ignored');
    put('forced.log', 'two\n');
    git('rm', '-q', 'gone.ts');
    rmSync(join(dir, 'kept.ts'));
    put('kept.ts/inside.ts', 'inside\n');
    put(':(top)*.ts', 'odd\n');
    expect(reviewed(changes())).toEqual(['A :(top)*.ts', 'A committed.ts', 'A forced.log', 'D gone.ts', 'D kept.ts', 'A kept.ts/inside.ts']);
    expect(git('show', `${changes().commit}:forced.log`)).toBe('two');
  });

  test('on the base branch itself, what is not pushed; nothing, when all of it is', () => {
    const { git, put, changes, reviewed } = checkout();
    git('checkout', '-q', 'main');
    expect(changes()).toMatchObject({ branch: 'main', base: 'main', uncommitted: [], size: { files: 0, lines: 0 } });
    put('new.ts', 'new\n');
    expect(reviewed(changes())).toEqual(['A new.ts']);
  });
});

describe('the base branch', () => {
  test('is that of the open pull request, and one from a fork with a branch of the same name does not count', () => {
    const fork = { baseRefName: 'elsewhere', isCrossRepository: true };
    expect(checkout([fork, { baseRefName: 'release', isCrossRepository: false }]).changes().base).toBe('release');
    expect(checkout([fork]).changes().base).toBe('main');
  });

  test('is the default branch on a detached HEAD', () => {
    const { git, head, changes } = checkout();
    git('checkout', '-q', '--detach');
    expect(changes()).toMatchObject({ branch: '', base: 'main', commit: head });
  });

  test('is never guessed when GitHub does not answer', () => {
    const { dir, run } = checkout();
    expect(run(dir, { DOWN: '1' })).toMatchObject({ status: 1, stdout: '', stderr: expect.stringContaining('no route to host') });
  });
});
