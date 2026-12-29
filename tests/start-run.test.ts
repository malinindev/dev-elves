// skills/_shared/start-run.ts on a real repository with chats of their own worktrees, against a stand-in
// for Archon that takes a checkout the way the real one does: by the path of the branch.
import { describe, expect, test } from 'bun:test';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, lstatSync, mkdirSync, readFileSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { scratch, writeJson } from './helpers.ts';

const START = resolve(import.meta.dir, '..', 'skills', '_shared', 'start-run.ts');
const ARCHON = `#!/usr/bin/env bun
import { execFileSync } from 'node:child_process';
import { appendFileSync, existsSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
const state = JSON.parse(readFileSync(process.env.FAKE_ARCHON, 'utf8'));
const args = process.argv.slice(2);
appendFileSync(process.env.FAKE_ARCHON + '.log', args.join(' ') + '\\n');
const [area, action] = args;
if (area === 'project') console.log(JSON.stringify({ projects: state.projects }));
else if (action === 'status') console.log(JSON.stringify({ runs: state.runs }));
else if (action === 'cleanup') {
  if (state.meanwhile) writeFileSync(state.meanwhile, 'x');
  process.exit(state.cleanup ?? 0);
}
else if (action === 'get' && state.blind) { console.error('the database is locked'); process.exit(1); }
else if (action === 'list') console.log(JSON.stringify({ projects: [] }));
else if (action === 'runs') console.log(JSON.stringify({ runs: [] }));
else if (action === 'run' || action === 'try') {
  if (state.refuse) { console.error(state.refuse); process.exit(1); }
  const branch = args[args.indexOf('--branch') + 1];
  const place = join(state.worktrees, branch);
  const made = join(state.worktrees, 'made', branch);
  if (branch.startsWith('dev-elves/') && !existsSync(place)) execFileSync('git', ['-C', state.projects[0].path, 'worktree', 'add', '-q', '-b', branch, made]);
  writeFileSync(process.env.FAKE_ARCHON + '.run', JSON.stringify({ id: 'run-1', status: state.status ?? 'running', working_path: state.status === 'queued' ? null : existsSync(place) ? realpathSync(place) : made }));
  console.log(JSON.stringify({ runId: 'run-1' }));
} else console.log(readFileSync(process.env.FAKE_ARCHON + '.run', 'utf8'));
`;

/** A repository on GitHub with a main checkout, and the chats' worktrees. */
function project(config = '') {
  const root = realpathSync(scratch());
  const [main, state, worktrees] = [join(root, 'app'), join(root, 'archon.json'), join(root, 'home', 'workspaces', 'me', 'app', 'worktrees')];
  const gitIn = (dir: string) => (...args: string[]) => execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', ...args], { cwd: dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  const git = gitIn(main.replace(/app$/, ''));
  git('init', '-q', '--bare', '-b', 'main', 'origin.git');
  git('clone', '-q', 'origin.git', 'app');
  const push = (file: string, text: string) => {
    writeFileSync(join(main, file), text);
    gitIn(main)('add', file);
    gitIn(main)('commit', '-qm', file);
    gitIn(main)('push', '-q', 'origin', 'HEAD:main');
    return gitIn(main)('rev-parse', 'HEAD');
  };
  push('README.md', 'x');
  mkdirSync(join(main, '.archon', 'packs'), { recursive: true });
  writeFileSync(join(main, '.archon', 'config.yaml'), config);
  writeFileSync(join(main, '.git', 'info', 'exclude'), '.archon/\n.env\ninstalled\nlocal/\n');
  writeFileSync(join(root, 'archon'), ARCHON, { mode: 0o755 });
  const now: Record<string, unknown> = { projects: [{ id: 'project-1', key: 'me/app', path: main, baseBranch: null }], runs: [], worktrees };
  const chat = (name: string, ...args: string[]) => {
    const dir = join(root, 'chats', name, 'app');
    gitIn(main)('worktree', 'add', '-q', ...(args.length ? args : ['-b', `bb/${name}`]), dir, 'origin/main');
    return { dir, git: gitIn(dir) };
  };
  const start = (dir: string, more: Record<string, unknown> = {}, ...flags: string[]) => {
    writeJson(state, { ...now, ...more });
    writeFileSync(`${state}.log`, '');
    const done = spawnSync('bun', [START, dir, 'engineer', '--item', 'ABC-1', '--input', 'task=x', ...flags], { encoding: 'utf8', cwd: root, env: { ...process.env, PATH: `${root}:${process.env.PATH}`, ARCHON_HOME: join(root, 'home'), FAKE_ARCHON: state, EW_WAIT_MS: '1500' } });
    const calls = readFileSync(`${state}.log`, 'utf8').trim().split('\n');
    return { said: done.stderr, run: done.status === 0 ? JSON.parse(done.stdout) : null, calls, started: calls.find(call => /^workflow (run|try) /.test(call)) ?? '' };
  };
  const link = (branch: string) => lstatSync(join(worktrees, branch), { throwIfNoEntry: false });
  return { root, main, worktrees, push, chat, start, link, git: gitIn(main) };
}

describe('a chat with a worktree of its own', () => {
  test('gets the run in it, on its own branch, after what nothing needs is deleted', () => {
    const { chat, start, link } = project();
    const { dir } = chat('one');
    const { run, calls, started } = start(dir);
    expect(run).toEqual({ runId: 'run-1', status: 'running', checkout: dir, branch: 'bb/one' });
    expect(started).toBe('workflow run --workflow malinindev/dev-elves:engineer --project project-1 --branch bb/one --item ABC-1 --input task=x --no-follow --json');
    expect(calls.slice(0, 3)).toEqual(['project list --json', 'workflow status --all --json', 'workflow cleanup --retention --yes']);
    expect(calls.indexOf('isolation cleanup --merged')).toBeLessThan(calls.indexOf(started));
    // Archon knows the checkout from now on, and a link left there would stop a later chat with this branch.
    expect(link('bb/one')).toBeUndefined();
  });

  test('is made ready: local files copied, none written over, dependencies installed', () => {
    const { main, chat, start } = project('worktree:\n  copyFiles: [.env, local, absent, ../outside, .archon/packs/malinindev.dev-elves.yaml]\n  postCreate: ["echo done >> installed"]\n');
    mkdirSync(join(main, 'local'));
    for (const [file, text] of [['.env', 'A=main'], ['local/a', 'main'], ['local/b', 'main'], ['.archon/packs/malinindev.dev-elves.yaml', 'settings: new']]) writeFileSync(join(main, file ?? ''), text ?? '');
    writeFileSync(join(dirname(main), 'outside'), 'x');
    const { dir } = chat('one');
    writeFileSync(join(dir, '.env'), 'A=chat');
    mkdirSync(join(dir, 'local'));
    writeFileSync(join(dir, 'local', 'a'), 'chat');
    // The pack's settings are the main checkout's: a copy here is only as old as the last run.
    mkdirSync(join(dir, '.archon', 'packs'), { recursive: true });
    writeFileSync(join(dir, '.archon', 'packs', 'malinindev.dev-elves.yaml'), 'settings: old');
    expect(start(dir).run.checkout).toBe(dir);
    const read = (file: string) => readFileSync(join(dir, file), 'utf8').trim();
    expect(['.env', 'local/a', 'local/b', '.archon/packs/malinindev.dev-elves.yaml', 'installed'].map(read)).toEqual(['A=chat', 'chat', 'main', 'settings: new', 'done']);
    expect(existsSync(join(dirname(dir), 'outside'))).toBe(false);
  });

  test('gets no run when its setup fails, and hears why', () => {
    const { chat, start, link } = project('worktree:\n  postCreate: ["echo no such package >&2; exit 3"]\n');
    const { said, started } = start(chat('one').dir);
    expect([started, link('bb/one')]).toEqual(['', undefined]);
    expect(said).toContain('worktree.postCreate failed');
    expect(said).toContain('no such package');
    expect(said).not.toContain('at setUp');
  });

  test('gets no run while it has changes that are not committed, and nothing of it is touched', () => {
    const { main, push, chat, start } = project();
    const { dir, git } = chat('one');
    push('later.md', 'x');
    const before = git('rev-parse', 'HEAD');
    writeFileSync(join(dir, 'README.md'), 'mine');
    writeFileSync(join(dir, 'new file.txt'), 'mine');
    expect(start(dir)).toMatchObject({ started: '', said: expect.stringContaining('README.md, new file.txt. Commit, stash or delete them') });
    expect([readFileSync(join(dir, 'README.md'), 'utf8'), git('rev-parse', 'HEAD')]).toEqual(['mine', before]);
    git('checkout', '-q', 'README.md');
    // A copy of the main checkout's own file, as copyFiles makes it, is nobody's work.
    writeFileSync(join(main, 'new file.txt'), 'mine');
    expect(start(dir).run.checkout).toBe(dir);
    // Staged, with the file put back since: only the index has it.
    writeFileSync(join(dir, 'README.md'), 'staged');
    git('add', 'README.md');
    writeFileSync(join(dir, 'README.md'), 'x');
    expect(start(dir)).toMatchObject({ started: '', said: expect.stringContaining('README.md. Commit') });
    expect(git('show', ':README.md')).toBe('staged');
  });

  test('gets no run when something in it was changed while old files were deleted', () => {
    const { chat, start } = project();
    const { dir } = chat('one');
    expect(start(dir, { meanwhile: join(dir, 'just-now.txt') })).toMatchObject({ started: '', said: expect.stringContaining('just-now.txt. Commit, stash or delete them') });
  });

  test('gets no run when the newest base branch would write over a local file of the chat', () => {
    const { push, chat, start, git: main } = project();
    const { dir, git } = chat('one');
    writeFileSync(join(dir, '.env'), 'A=chat');
    writeFileSync(join(dir, '..', '..', '..', 'app', '.env'), 'A=base');
    main('add', '--force', '.env');
    const before = git('rev-parse', 'HEAD');
    push('later.md', 'x');
    expect(start(dir)).toMatchObject({ started: '', said: expect.stringMatching(/would be overwritten by merge:\s+\.env/) });
    expect([readFileSync(join(dir, '.env'), 'utf8'), git('rev-parse', 'HEAD')]).toEqual(['A=chat', before]);
  });

  test('gets no second run while one has its checkout, or in the middle of a rebase', () => {
    const { chat, start } = project();
    const { dir, git } = chat('one');
    for (const [status, way] of [['running', 'cancel'], ['paused', 'abandon']]) expect(start(dir, { runs: [{ id: 'other', status, working_path: dir }] })).toMatchObject({ started: '', said: expect.stringContaining(`Run other has this checkout and is ${status}. Follow that one, or end it with \`archon workflow ${way} --run other\``) });
    writeFileSync(join(git('rev-parse', '--absolute-git-dir'), 'MERGE_HEAD'), git('rev-parse', 'HEAD'));
    expect(start(dir)).toMatchObject({ started: '', said: expect.stringContaining('is not finished') });
  });

  test('starts on the newest commit of the base branch, from a subfolder too, unless it has commits of its own', () => {
    const { push, chat, start } = project();
    const [behind, ahead] = [chat('behind'), chat('ahead')];
    writeFileSync(join(ahead.dir, 'mine.txt'), 'x');
    ahead.git('add', '-A');
    ahead.git('commit', '-qm', 'mine');
    const mine = ahead.git('rev-parse', 'HEAD');
    const newest = push('later.md', 'x');
    mkdirSync(join(behind.dir, 'src'));
    expect(start(join(behind.dir, 'src')).run.checkout).toBe(behind.dir);
    expect(behind.git('rev-parse', 'HEAD')).toBe(newest);
    expect(start(ahead.dir).said).toContain('that are not on main: 1. The work starts on top of them');
    expect(ahead.git('rev-parse', 'HEAD')).toBe(mine);
  });

  test('starts on the base branch it is told, not the usual one', () => {
    const { chat, start, git: main } = project('worktree:\n  baseBranch: main\n');
    const { dir, git } = chat('one');
    main('checkout', '-q', '-b', 'release');
    main('commit', '-q', '--allow-empty', '-m', 'of the release');
    main('push', '-q', 'origin', 'release');
    const { run, started } = start(dir, {}, '--base', 'release');
    expect([run.checkout, started]).toEqual([dir, expect.stringContaining('--base release')]);
    expect(git('log', '-1', '--format=%s')).toBe('of the release');
  });

  test('has a run whose ID is said, also when Archon cannot say more of it', () => {
    const { chat, start } = project();
    const { run, said } = start(chat('one').dir, { blind: true });
    expect(run).toEqual({ runId: 'run-1', status: 'pending', checkout: '', branch: 'bb/one' });
    expect(said).toContain('Warning, not an error: the run could not be looked at. Error: `archon workflow get` failed: the database is locked');
  });

  test('goes back to its own branch from one a run made, and only from there', () => {
    const { push, chat, start } = project();
    const { dir, git } = chat('one');
    const note = join(git('rev-parse', '--absolute-git-dir'), 'dev-elves.json');
    writeJson(note, { own: 'bb/one', made: ['feature/a', 'feature/b'] });
    git('checkout', '-q', '-b', 'feature/a');
    writeFileSync(join(dir, 'fix.txt'), 'a small fix');
    git('add', '-A');
    git('commit', '-qm', 'fix');
    const newest = push('later.md', 'x');
    expect(start(dir).run.branch).toBe('bb/one');
    expect([git('rev-parse', 'HEAD'), git('log', '-1', '--format=%s', 'feature/a')]).toEqual([newest, 'fix']);
    // Its own branch was deleted meanwhile: it is made anew.
    git('checkout', '-q', 'feature/a');
    git('branch', '-qD', 'bb/one');
    expect(start(dir).run.branch).toBe('bb/one');
    expect(git('rev-parse', 'HEAD')).toBe(newest);
    git('checkout', '-q', '-b', 'chosen/by-the-user');
    expect(start(dir).run.branch).toBe('chosen/by-the-user');
  });

  test('gets a branch when it has none, as in a worktree of the Codex app', () => {
    const { chat, start } = project();
    const { dir, git } = chat('one', '--detach');
    const { run } = start(dir);
    expect(run).toMatchObject({ checkout: dir, branch: git('branch', '--show-current') });
    expect(run.branch).toStartWith('dev-elves/app');
  });

  test('takes the place of a link an earlier chat with this branch left, and leaves none after a refused start', () => {
    const { chat, start, link, worktrees } = project();
    const { dir } = chat('one');
    mkdirSync(join(worktrees, 'bb'), { recursive: true });
    symlinkSync('/gone/for/ever', join(worktrees, 'bb', 'one'));
    expect(start(dir, { refuse: 'no such project' })).toMatchObject({ run: null, said: expect.stringContaining('no such project') });
    expect(link('bb/one')).toBeUndefined();
    symlinkSync('/gone/for/ever', join(worktrees, 'bb', 'one'));
    expect(start(dir).run.checkout).toBe(dir);
    // A run in a queue looks for its checkout later.
    expect(start(dir, { status: 'queued' }).run).toEqual({ runId: 'run-1', status: 'queued', checkout: '', branch: 'bb/one' });
    expect(realpathSync(join(worktrees, 'bb', 'one'))).toBe(dir);
  });

  test('is found where the project keeps its worktrees, and a run that went elsewhere is said', () => {
    const { main, worktrees, chat, start } = project('worktree:\n  path: .worktrees\n');
    const { dir } = chat('one');
    expect(start(dir, { worktrees: join(main, '.worktrees') }).run.checkout).toBe(dir);
    expect(start(dir)).toMatchObject({ run: null, said: expect.stringContaining(`works in ${join(worktrees, 'made', 'bb/one')} and not in this chat's checkout`) });
  });
});

test('a chat in the main checkout gets a worktree of Archon, on a new branch that keeps it after the run', () => {
  const { main, worktrees, git, start } = project('worktree:\n  postCreate: ["touch installed"]\n');
  writeFileSync(join(main, 'README.md'), 'work of the user');
  expect(start(main).run).toMatchObject({ branch: 'dev-elves/ABC-1', checkout: join(worktrees, 'made', 'dev-elves/ABC-1') });
  // Locked for git from the start, or Archon would take work with no commits yet for merged and delete it.
  expect(git('worktree', 'list', '--porcelain')).toContain('branch refs/heads/dev-elves/ABC-1\nlocked dev-elves: its work is not over');
  expect(start(main).run.branch).toBe('dev-elves/ABC-1-2');
  expect([git('branch', '--show-current'), existsSync(join(main, 'installed'))]).toEqual(['main', false]);
});

test('a cleanup that fails stops no run; a repository that is not set up gets none', () => {
  const { main, start } = project();
  expect(start(main, { cleanup: 2 })).toMatchObject({ run: { runId: 'run-1' }, said: expect.stringContaining('Warning, not an error: `archon workflow cleanup --retention --yes` failed') });
  expect(start(main, { projects: [] })).toMatchObject({ started: '', said: expect.stringContaining('run /elf-setup-repo first') });
});
