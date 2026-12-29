// skills/_shared/clean-up.ts on a real repository: which checkouts Archon gets to delete. The stand-in for
// Archon deletes as the real one does: a checkout with no commits but those of the base branch, without force.
import { describe, expect, test } from 'bun:test';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { scratch, writeJson } from './helpers.ts';

const CLEAN_UP = resolve(import.meta.dir, '..', 'skills', '_shared', 'clean-up.ts');
const LOCK = 'dev-elves: its work is not over';
const ARCHON = `#!/usr/bin/env bun
import { spawnSync } from 'node:child_process';
import { appendFileSync, readFileSync } from 'node:fs';
const { live, failed, environments, broken } = JSON.parse(readFileSync(process.env.FAKE + '/state.json', 'utf8'));
const args = process.argv.slice(2).join(' ');
appendFileSync(process.env.FAKE + '/calls', args + '\\n');
if (broken && args.startsWith(broken)) { console.error('the database is locked'); process.exit(2); }
if (args.startsWith('workflow status')) console.log(JSON.stringify({ runs: live }));
if (args.startsWith('workflow runs')) console.log(JSON.stringify({ runs: failed }));
if (args.startsWith('isolation list')) console.log(JSON.stringify({ projects: [{ environments }] }));
if (args.startsWith('isolation cleanup')) for (const { workingPath } of environments) {
  const git = (...rest) => spawnSync('git', ['-C', workingPath, ...rest]).status === 0;
  if (!live.some(run => run.working_path === workingPath) && git('merge-base', '--is-ancestor', 'HEAD', 'origin/main')) spawnSync('git', ['-C', process.env.FAKE + '/app', 'worktree', 'remove', workingPath]);
}
`;
const GH = `#!/usr/bin/env bun
import { readFileSync } from 'node:fs';
const { pulls, offline } = JSON.parse(readFileSync(process.env.FAKE + '/state.json', 'utf8'));
if (offline) { console.error('error connecting to api.github.com'); process.exit(1); }
const branch = process.argv[process.argv.indexOf('--head') + 1];
console.log(JSON.stringify(pulls.filter(each => each.branch === branch).map(({ number, state }) => ({ number, state }))));
`;

type Work = {
  /** The states of each branch's pull requests; an empty list is a branch with a commit and no pull request. */
  prs?: Record<string, string[]>;
  /** The branches got one more commit, nobody pushed. */
  ahead?: boolean;
  /** Archon's own branch is checked out, as the last step of a run leaves it. */
  own?: boolean;
  /** Which branches the run noted; all by default. */
  noted?: string[];
  runs?: { live?: boolean; retired?: string; workflow?: string }[];
  dirty?: boolean;
  /** A commit on no branch is checked out. */
  loose?: boolean;
  lock?: string;
  /** Its repository was deleted, or the note of its branches cannot be read. */
  broken?: 'git' | 'note';
  /** The checkout is a chat's, not Archon's. */
  chat?: boolean;
};

function clean(work: Record<string, Work>, state: { broken?: string; offline?: boolean; turn?: number } = {}) {
  const root = realpathSync(scratch());
  const gitIn = (dir: string) => (...args: string[]) => execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', ...args], { cwd: dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  gitIn(root)('init', '-q', '--bare', '-b', 'main', 'origin.git');
  gitIn(root)('clone', '-q', 'origin.git', 'app');
  const main = gitIn(join(root, 'app'));
  main('commit', '-q', '--allow-empty', '-m', 'base');
  main('push', '-q', 'origin', 'HEAD:main');
  const [pulls, live, failed]: [object[], object[], object[]] = [[], [], []];
  const place = (name: string) => join(root, 'worktrees', name);
  const environments = Object.entries(work).map(([name, { prs = {}, ahead, own, noted = Object.keys(prs), runs = [], dirty, loose, lock, broken, chat }]) => {
    main('worktree', 'add', '-q', '-b', `run/${name}`, place(name), 'origin/main');
    const git = gitIn(place(name));
    const dir = git('rev-parse', '--absolute-git-dir');
    if (!chat) writeFileSync(join(dir, 'archon-creation-id'), 'x');
    for (const [branch, states] of Object.entries(prs)) {
      git('checkout', '-q', '-b', branch);
      git('commit', '-q', '--allow-empty', '-m', branch);
      for (const each of states) {
        pulls.push({ branch, state: each, number: pulls.length + 1 });
        git('push', '-q', 'origin', `HEAD:refs/pull/${pulls.length}/head`);
      }
      if (ahead) git('commit', '-q', '--allow-empty', '-m', 'a fix nobody pushed');
    }
    if (noted.length) writeJson(join(dir, 'dev-elves.json'), { own: `run/${name}`, made: noted });
    if (own) git('checkout', '-q', `run/${name}`);
    if (loose) git('checkout', '-q', '--detach'), git('commit', '-q', '--allow-empty', '-m', 'on no branch');
    if (dirty) writeFileSync(join(place(name), 'mine.txt'), 'x');
    if (lock) git('worktree', 'lock', '--reason', lock, '.');
    if (broken === 'note') writeFileSync(join(dir, 'dev-elves.json'), '{');
    if (broken === 'git') writeFileSync(join(place(name), '.git'), 'gitdir: /gone/for/ever');
    for (const { live: isLive, retired = null, workflow = 'engineer' } of runs) (isLive ? live : failed).push({ workflow_name: `malinindev/dev-elves:${workflow}`, working_path: place(name), files_retired_at: retired });
    return { branchName: `run/${name}`, workingPath: place(name) };
  });
  for (const [name, text] of [['archon', ARCHON], ['gh', GH]]) writeFileSync(join(root, name ?? ''), text ?? '', { mode: 0o755 });
  mkdirSync(join(root, 'home'));
  const turn = join(root, 'home', 'dev-elves-clean-up.pid');
  if (state.turn) writeFileSync(turn, String(state.turn));
  writeJson(join(root, 'state.json'), { pulls, live, failed, ...state, environments: [...environments, { branchName: 'run/gone', workingPath: place('gone') }] });
  const done = spawnSync('bun', [CLEAN_UP], { encoding: 'utf8', env: { ...process.env, PATH: `${root}:${process.env.PATH}`, FAKE: root, ARCHON_HOME: join(root, 'home') } });
  const left = Object.keys(work).filter(name => existsSync(place(name)));
  return {
    status: done.status,
    said: done.stderr,
    calls: existsSync(join(root, 'calls')) ? readFileSync(join(root, 'calls'), 'utf8').trim().split('\n') : [],
    left,
    on: Object.fromEntries(left.filter(name => work[name]?.broken !== 'git').map(name => [name, gitIn(place(name))('branch', '--show-current')])),
    locks: main('worktree', 'list', '--porcelain').split('\n').filter(line => line.startsWith('locked')),
    turn: existsSync(turn),
  };
}

test('it asks Archon for the files of old runs first, and for the checkouts once it knows what is needed', () => {
  const { calls, said, turn } = clean({ over: { prs: { 'feature/a': ['MERGED'] } } });
  expect(calls).toEqual(['workflow cleanup --retention --yes', 'workflow status --all --json', 'workflow runs --all --status failed --limit 1000 --json', 'isolation list --json', 'isolation cleanup --merged']);
  expect([said, turn]).toEqual(['', false]);
});

test('a checkout goes once the pull requests of its work are merged or closed, wherever its run left it', () => {
  const { left, on, locks, said } = clean({
    merged: { prs: { 'a/1': ['MERGED'] } }, closed: { prs: { 'a/2': ['CLOSED'] } }, 'closed-on-own': { prs: { 'a/3': ['CLOSED'] }, own: true }, stack: { prs: { 'a/4': ['MERGED'], 'a/5': ['CLOSED'] } },
    // Before 0.27 no run noted its branches: the one that is checked out counts.
    'not-noted': { prs: { 'a/6': ['CLOSED'] }, noted: [] },
    // It failed after it had published, and a person merged that.
    failed: { prs: { 'a/7': ['MERGED'] }, runs: [{}] },
    open: { prs: { 'b/1': ['OPEN'] } }, 'open-on-own': { prs: { 'b/2': ['OPEN'] }, own: true }, 'opened-again': { prs: { 'b/3': ['CLOSED', 'OPEN'] } }, 'half-a-stack': { prs: { 'b/4': ['MERGED'], 'b/5': ['OPEN'] }, own: true },
  });
  expect(left).toEqual(['open', 'open-on-own', 'opened-again', 'half-a-stack']);
  expect(on).toEqual({ open: 'b/1', 'open-on-own': 'run/open-on-own', 'opened-again': 'b/3', 'half-a-stack': 'run/half-a-stack' });
  expect([locks, said]).toEqual([[], '']);
});

test('work that is only here stays: commits GitHub does not have, changes that are not committed', () => {
  const work = { ahead: { prs: { 'a/1': ['CLOSED'] }, ahead: true }, 'ahead-on-own': { prs: { 'a/2': ['MERGED'] }, ahead: true, own: true }, 'not-published': { prs: { 'a/3': [] }, own: true }, dirty: { prs: { 'a/4': ['MERGED'] }, dirty: true }, loose: { prs: { 'a/5': ['MERGED'] }, loose: true } };
  const { left, on, locks } = clean(work);
  expect(left).toEqual(Object.keys(work));
  expect([on.dirty, on.loose, locks]).toEqual(['a/4', '', []]);
});

test('the checkout of a failed run stays while the run can be resumed, and one with a live run is not touched', () => {
  const { left, on, locks } = clean({
    failed: { runs: [{}] }, 'and-again': { runs: [{ retired: '2026-12-01T00:00:00Z' }, {}] }, live: { prs: { 'a/1': ['CLOSED'] }, runs: [{ live: true }] },
    'files-gone': { runs: [{ retired: '2026-12-01T00:00:00Z' }] }, check: { runs: [{ workflow: 'check-machine' }] }, completed: {},
  });
  expect(left).toEqual(['failed', 'and-again', 'live']);
  expect([on.live, locks]).toEqual(['a/1', []]);
});

test('Archon is not asked to delete when nothing is over: it looks at every checkout for seconds', () => {
  const { calls, left } = clean({ open: { prs: { 'a/1': ['OPEN'] } }, failed: { runs: [{}] }, dirty: { prs: { 'a/2': ['MERGED'] }, dirty: true }, chat: { prs: { 'a/3': ['MERGED'] }, chat: true } });
  expect([calls.includes('isolation cleanup --merged'), left]).toEqual([false, ['open', 'failed', 'dirty', 'chat']]);
});

test('a checkout that cannot be looked at stops nothing for the others', () => {
  const { left, locks, said } = clean({ 'repository-gone': { broken: 'git' }, over: { prs: { 'a/1': ['MERGED'] } }, 'bad-note': { prs: { 'a/2': ['MERGED'] }, broken: 'note' }, needed: { runs: [{}] } });
  expect([left, locks]).toEqual([['repository-gone', 'bad-note', 'needed'], []]);
  expect(said.split('\n').filter(line => line.startsWith('Warning, not an error: looking at '))).toEqual([expect.stringMatching(/repository-gone failed.*not a git repository/), expect.stringContaining('bad-note failed')]);
});

test('a lock a cut-off cleanup left goes, one of the user\'s stays', () => {
  const { left, locks } = clean({ 'cut-off': { prs: { 'a/1': ['MERGED'] }, lock: LOCK }, needed: { runs: [{}], lock: LOCK }, theirs: { prs: { 'a/2': ['OPEN'] }, lock: 'mine' } });
  expect(left).toEqual(['needed', 'theirs']);
  expect(locks).toEqual(['locked mine']);
});

test('a checkout Archon did not make is a chat\'s: its branch stays checked out', () => {
  expect(clean({ chat: { prs: { 'a/1': ['MERGED'] }, chat: true } }).on).toEqual({ chat: 'a/1' });
});

describe('nothing that is needed goes when', () => {
  const work = { failed: { runs: [{}] }, published: { prs: { 'a/1': ['OPEN'] }, own: true } };
  test('GitHub does not answer', () => {
    const { left, status, said } = clean({ ...work, merged: { prs: { 'a/2': ['MERGED'] } } }, { offline: true });
    expect([status, left]).toEqual([0, ['failed', 'published', 'merged']]);
    expect(said).toContain('Warning, not an error: `gh pr list --head a/1 --state all --json number,state` failed: error connecting to api.github.com');
  });
  for (const broken of ['workflow status', 'workflow runs', 'isolation list']) {
    test(`\`archon ${broken}\` fails`, () => {
      const { left, status, said, calls } = clean(work, { broken });
      expect([status, left, calls.includes('isolation cleanup --merged')]).toEqual([0, ['failed', 'published'], false]);
      expect(said.trim().split('\n')).toEqual([expect.stringContaining(`Warning, not an error: \`archon ${broken} `)]);
    });
  }
  test('another cleanup is at work, which it leaves alone', () => {
    expect(clean({ ...work, over: {} }, { turn: process.pid })).toMatchObject({ status: 0, said: '', calls: [], left: ['failed', 'published', 'over'], turn: true });
    // One that was cut off is not at work.
    const { pid } = spawnSync('true');
    expect(clean({ ...work, over: {} }, { turn: pid })).toMatchObject({ status: 0, said: '', left: ['failed', 'published'], turn: false });
  });
});
