// skills/_shared/clean-up.ts: which checkouts git holds back while Archon deletes. The stand-in for Archon
// tries to remove each worktree as the real one does, without force.
import { expect, test } from 'bun:test';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { scratch, writeJson } from './helpers.ts';

const CLEAN_UP = resolve(import.meta.dir, '..', 'skills', '_shared', 'clean-up.ts');
const ARCHON = `#!/usr/bin/env bun
import { spawnSync } from 'node:child_process';
import { appendFileSync, readFileSync } from 'node:fs';
const { runs, main, broken, environments } = JSON.parse(readFileSync(process.env.FAKE_ARCHON, 'utf8'));
const args = process.argv.slice(2).join(' ');
appendFileSync(process.env.FAKE_ARCHON + '.log', args + '\\n');
if (broken) { console.error('the database is locked'); process.exit(2); }
if (args.startsWith('workflow runs')) console.log(JSON.stringify({ runs }));
if (args.startsWith('isolation list')) console.log(JSON.stringify({ projects: [{ environments }] }));
if (args.startsWith('isolation cleanup')) for (const { working_path } of runs) if (working_path) spawnSync('git', ['-C', main, 'worktree', 'remove', working_path]);
`;

function cleanUp(runs: Record<string, { status: string; workflow?: string; retired?: string; at?: string; lock?: string }>, broken = false) {
  const root = realpathSync(scratch());
  const [main, state] = [join(root, 'app'), join(root, 'archon.json')];
  const git = (...args: string[]) => execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', '-C', main, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  execFileSync('git', ['init', '-q', main]);
  git('commit', '-q', '--allow-empty', '-m', 'x');
  const place = (name: string) => join(root, 'worktrees', name);
  for (const [name, { at, lock }] of Object.entries(runs)) {
    if (!at) git('worktree', 'add', '-q', '-b', name, place(name));
    if (lock) git('worktree', 'lock', '--reason', lock, place(name));
  }
  writeFileSync(join(root, 'archon'), ARCHON, { mode: 0o755 });
  // Newest first, as Archon lists them.
  writeJson(state, { main, broken, environments: [], runs: Object.entries(runs).map(([name, { status, workflow = 'engineer', retired = null, at }]) => ({ status, workflow_name: `malinindev/dev-elves:${workflow}`, working_path: place(at ?? name), files_retired_at: retired })) });
  const done = spawnSync('bun', [CLEAN_UP], { encoding: 'utf8', env: { ...process.env, PATH: `${root}:${process.env.PATH}`, FAKE_ARCHON: state } });
  return { status: done.status, said: done.stderr, calls: readFileSync(`${state}.log`, 'utf8').trim().split('\n'), left: Object.keys(runs).filter(name => existsSync(place(name))), locks: git('worktree', 'list', '--porcelain').split('\n').filter(line => line.startsWith('locked')) };
}

test('the checkout of a failed run stays while the run can be resumed, and is not left locked', () => {
  const { left, locks, calls } = cleanUp({
    failed: { status: 'failed' }, published: { status: 'completed' }, 'files-gone': { status: 'failed', retired: '2026-12-01T00:00:00Z' }, 'check': { status: 'failed', workflow: 'check-machine' },
    // It failed, and a later run went on in its checkout and ended.
    'went-on': { status: 'completed' }, before: { status: 'failed', at: 'went-on' },
    // What a cleanup that was cut off left, and a lock of the user's.
    'cut-off': { status: 'failed', lock: 'dev-elves: its run can still be resumed' }, theirs: { status: 'failed', lock: 'mine' },
  });
  expect(calls).toEqual(['workflow cleanup --retention --yes', 'workflow runs --all --limit 200 --json', 'isolation cleanup --merged', 'isolation list --json']);
  expect(left).toEqual(['failed', 'cut-off', 'theirs']);
  expect(locks).toEqual(['locked mine']);
});

test('a cleanup Archon refuses is a warning', () => {
  expect(cleanUp({ failed: { status: 'failed' } }, true)).toMatchObject({ status: 0, left: ['failed'], said: expect.stringContaining('Warning, not an error: `archon workflow cleanup --retention --yes` failed: the database is locked') });
});

test('a checkout whose pull request was closed goes, unless it holds a commit GitHub does not have', () => {
  const root = realpathSync(scratch());
  const [main, state] = [join(root, 'app'), join(root, 'archon.json')];
  const git = (dir: string, ...args: string[]) => execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', '-C', dir, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  execFileSync('git', ['init', '-q', main]);
  git(main, 'commit', '-q', '--allow-empty', '-m', 'x');
  const pulls: Record<string, { state: string; headRefOid: string }[]> = {};
  const place = (run: string, prs: string[], more: { own?: boolean; ahead?: boolean; at?: string } = {}) => {
    const dir = join(root, 'worktrees', more.at ?? `dev-elves/${run}`);
    git(main, 'worktree', 'add', '-q', '-b', `dev-elves/${run}`, dir);
    if (!more.own) git(dir, 'checkout', '-q', '-b', `feature/${run}`);
    pulls[`feature/${run}`] = prs.map(each => ({ state: each, headRefOid: git(dir, 'rev-parse', 'HEAD') }));
    if (more.ahead) git(dir, 'commit', '-q', '--allow-empty', '-m', 'a fix nobody pushed');
    return { branchName: `dev-elves/${run}`, workingPath: dir };
  };
  const environments = [
    place('closed', ['CLOSED']), place('open', ['OPEN']), place('opened-again', ['CLOSED', 'OPEN']), place('ahead', ['CLOSED'], { ahead: true }), place('no-pull-request', []),
    place('own-branch', ['CLOSED'], { own: true }), place('of-a-chat', ['CLOSED'], { at: 'chats/one' }), { branchName: 'dev-elves/gone', workingPath: join(root, 'worktrees', 'dev-elves/gone') },
  ];
  writeFileSync(join(root, 'archon'), ARCHON, { mode: 0o755 });
  writeJson(join(root, 'pulls.json'), pulls);
  writeFileSync(join(root, 'gh'), `#!/usr/bin/env bun\nconsole.log(JSON.stringify(JSON.parse(require('node:fs').readFileSync('${root}/pulls.json', 'utf8'))[process.argv[process.argv.indexOf('--head') + 1]] ?? []));\n`, { mode: 0o755 });
  writeJson(state, { main, broken: false, runs: [], environments });
  const done = spawnSync('bun', [CLEAN_UP], { encoding: 'utf8', env: { ...process.env, PATH: `${root}:${process.env.PATH}`, FAKE_ARCHON: state } });
  expect(done.stderr).toBe('');
  expect(readFileSync(`${state}.log`, 'utf8').trim().split('\n').filter(call => call.startsWith('isolation complete'))).toEqual(['isolation complete --branch dev-elves/closed']);
});
