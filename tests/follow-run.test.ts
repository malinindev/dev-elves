// skills/_shared/follow-run.ts against a stand-in for Archon that answers from a list.
import { expect, test } from 'bun:test';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { scratch, writeJson } from './helpers.ts';

const FOLLOW = resolve(import.meta.dir, '..', 'skills', '_shared', 'follow-run.ts');
const ARCHON = `#!/usr/bin/env bun
import { appendFileSync, readFileSync, writeFileSync } from 'node:fs';
const state = JSON.parse(readFileSync(process.env.FAKE_RUN, 'utf8'));
const action = process.argv[3];
const save = () => writeFileSync(process.env.FAKE_RUN, JSON.stringify(state));
if (action === 'artifacts') {
  const text = process.argv[5] === 'journal.json' ? state.journal && JSON.stringify(state.journal) : state.progress;
  if (!text) process.exit(1);
  process.stdout.write(text);
} else if (action === 'get') {
  console.log(JSON.stringify({ working_path: state.checkout ?? null, leave_behind: { branch: 'bb/chat' } }));
} else if (action === 'status') {
  console.log(JSON.stringify({ runs: (state.live ?? []).map(working_path => ({ working_path })) }));
} else if (action === 'resume') {
  appendFileSync(process.env.FAKE_RUN + '.resumed', Date.now() + '\\n');
  if (state.refuse) { console.error('the run is live already'); process.exit(2); }
  state.waits.shift();
  save();
} else {
  const now = state.waits[0];
  if (now === 'works') { state.waits.shift(); save(); process.exit(3); }
  console.log(JSON.stringify(now));
}
`;
const limit = (resumeAt: number) => ({ result: 'attention', attention: { kind: 'usage_limit', runId: 'run-1', nodeId: 'author', resumeAt: new Date(resumeAt).toISOString() } });
const ENDED = { result: 'attention', attention: { kind: 'terminal', runId: 'run-1', status: 'completed' } };

function follow(state: { waits: unknown[]; progress?: string; refuse?: boolean; checkout?: string; journal?: object; live?: string[] }, told = '0') {
  const root = scratch();
  const file = join(root, 'run.json');
  writeFileSync(join(root, 'archon'), ARCHON, { mode: 0o755 });
  writeJson(file, state);
  const done = spawnSync('bun', [FOLLOW, 'run-1', told], { encoding: 'utf8', env: { ...process.env, PATH: `${root}:${process.env.PATH}`, FAKE_RUN: file, EW_POLL_MS: '20' } });
  const resumed = existsSync(`${file}.resumed`) ? readFileSync(`${file}.resumed`, 'utf8').trim().split('\n').map(Number) : [];
  return { said: done.stdout.trim().split('\n'), status: done.status, resumed };
}

test('a run on a usage limit is resumed after the reset, not before, and followed to its end', () => {
  const reset = Date.now() + 1500;
  const { said, status, resumed } = follow({ waits: ['works', limit(reset), 'works', ENDED] });
  expect(said).toEqual([`USAGE LIMIT until ${new Date(reset).toISOString()}`, 'RESUMED', JSON.stringify(ENDED)]);
  expect(status).toBe(0);
  expect(resumed).toHaveLength(1);
  expect(resumed[0]).toBeGreaterThanOrEqual(reset);
});

test('a second limit after the first is waited for too', () => {
  const [first, second] = [Date.now() - 1000, Date.now() + 1000];
  const { said, resumed } = follow({ waits: [limit(first), limit(second), ENDED] });
  expect(said.filter(line => line.startsWith('USAGE LIMIT'))).toHaveLength(2);
  expect(resumed).toHaveLength(2);
  expect(resumed[1]).toBeGreaterThanOrEqual(second);
});

test('a run that never goes on after the reset is handed over, with the reason', () => {
  const { said, status, resumed } = follow({ waits: [limit(Date.now() - 1000)], refuse: true });
  expect(resumed).toHaveLength(5);
  expect(said).toContain('the run is live already');
  expect(said.at(-1)).toContain('usage_limit');
  expect(status).toBe(1);
});

test('new progress ends the wait, what was passed on already does not', () => {
  const progress = 'The plan is ready\nThe code is ready\n';
  expect(follow({ waits: ['works', ENDED], progress }).said).toEqual(['PROGRESS', 'The plan is ready', 'The code is ready']);
  expect(follow({ waits: ['works', ENDED], progress }, '1').said).toEqual(['PROGRESS', 'The code is ready']);
  expect(follow({ waits: ['works', ENDED], progress }, '2').said).toEqual([JSON.stringify(ENDED)]);
});

test('a question of the run is handed over at once', () => {
  const asks = { result: 'attention', attention: { kind: 'attention', ref: 'run-1:a', form: 'select' } };
  expect(follow({ waits: [asks] })).toMatchObject({ said: [JSON.stringify(asks)], status: 0, resumed: [] });
});

/** A chat's checkout, on its own branch, after a run that made two pull requests. */
function chat() {
  const dir = scratch();
  const git = (...args: string[]) => execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', ...args], { cwd: dir, encoding: 'utf8' }).trim();
  git('init', '-q', '-b', 'bb/chat');
  git('commit', '-q', '--allow-empty', '-m', 'base');
  for (const branch of ['feature/a', 'feature/b']) git('branch', branch);
  return { dir, git, run: { checkout: dir, journal: { prs: [{ branch: 'feature/a' }, { branch: 'feature/b' }, { branch: 'never/made' }] } } };
}

test('the checkout of a run that ended goes onto its pull request, the top one of a stack, once', () => {
  const { dir, git, run } = chat();
  // A failed run goes on where its checkout stood, and one that only paused is not over.
  const failed = { result: 'attention', attention: { kind: 'terminal', runId: 'run-1', status: 'failed' } };
  expect(follow({ ...run, waits: [failed] }).said).toEqual([JSON.stringify(failed)]);
  expect(git('branch', '--show-current')).toBe('bb/chat');
  writeFileSync(join(dir, 'mine.txt'), 'x');
  expect(follow({ ...run, waits: [ENDED] }).said[0]).toBe(`CHECKOUT ${dir} is on bb/chat with changes that are not committed; the pull request is on feature/b`);
  execFileSync('rm', [join(dir, 'mine.txt')]);
  for (let time = 0; time < 2; time += 1) {
    expect(follow({ ...run, waits: [ENDED] }).said).toEqual([`CHECKOUT ${dir} is on feature/b`, JSON.stringify(ENDED)]);
  }
  // Discovery and Specification have no journal, and a checkout Archon deleted is no place to go to.
  expect(follow({ checkout: dir, waits: [ENDED] }).said).toEqual([JSON.stringify(ENDED)]);
  expect(follow({ ...run, checkout: join(dir, 'gone'), waits: [ENDED] }).said).toEqual([JSON.stringify(ENDED)]);
});

test('a checkout the chat has gone on in since is left alone', () => {
  const { dir, git, run } = chat();
  expect(follow({ ...run, waits: [ENDED], live: [dir] }).said).toEqual([JSON.stringify(ENDED)]);
  expect(git('branch', '--show-current')).toBe('bb/chat');
  git('checkout', '-q', '-b', 'feature/of-the-next-run');
  expect(follow({ ...run, waits: [ENDED], live: ['/elsewhere'] }).said).toEqual([JSON.stringify(ENDED)]);
  expect(git('branch', '--show-current')).toBe('feature/of-the-next-run');
});

test('the result of a run is said also when its checkout cannot be put on the pull request', () => {
  const { dir, git, run } = chat();
  git('worktree', 'add', '-q', join(scratch(), 'elsewhere'), 'feature/b');
  const { said, status } = follow({ ...run, waits: [ENDED] });
  expect(said[0]).toStartWith('CHECKOUT is where the run left it, on its own branch: Error: git checkout --quiet feature/b failed');
  expect([said.at(-1), status, git('branch', '--show-current'), existsSync(dir)]).toEqual([JSON.stringify(ENDED), 0, 'bb/chat', true]);
});
