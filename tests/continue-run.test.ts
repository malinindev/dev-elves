// skills/_shared/continue-run.ts against a stand-in for Archon: which run it goes on from, and how it
// ends one without losing its checkout. What the new run makes of it is in deliver.test.ts.
import { describe, expect, test } from 'bun:test';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { CONTINUE, FAKE_ARCHON, scratch, writeJson } from './helpers.ts';

/** Runs by name in the order they started: its status, the run it adopted, the files it has. */
function runsOf(runs: Record<string, { status?: string; from?: string; files?: string[]; more?: object }>, checkout = (dir: string) => dir) {
  const root = scratch();
  const [dir, file] = [join(root, 'checkout'), join(root, 'runs.json')];
  execFileSync('git', ['init', '-q', '-b', 'archon/task', dir]);
  execFileSync('git', ['-c', 'user.email=t@example.com', '-c', 'user.name=t', 'commit', '-q', '--allow-empty', '-m', 'x'], { cwd: dir });
  const worktree = checkout(dir);
  writeFileSync(join(root, 'archon'), FAKE_ARCHON, { mode: 0o755 });
  const names = Object.keys(runs);
  writeJson(file, Object.fromEntries(names.map((id, at) => {
    const { status = 'failed', from = null, files = ['doc.md', 'earlier-runs.json'], more } = runs[id] ?? {};
    mkdirSync(join(root, 'artifacts', 'runs', id), { recursive: true });
    mkdirSync(join(root, 'artifacts', 'runs', id, 'build'));
    for (const name of files) writeFileSync(join(root, 'artifacts', 'runs', id, name), '[]');
    return [id, {
      id, status, started_at: `2026-12-23T0${at}:00:00Z`, workflow_name: 'engineer', codebase_id: 'project-1', output_root: root, adopted_from_run_id: from,
      leave_behind: { worktree, worktreeLive: true, branch: 'archon/task', adopted_by: names.filter(name => runs[name]?.from === id) }, metadata: { inputs: { task: 'x' } }, ...more,
    }];
  })));
  return (id: string, ...more: string[]) => {
    const done = spawnSync('bun', [CONTINUE, id, ...more], { encoding: 'utf8', env: { ...process.env, PATH: `${root}:${process.env.PATH}`, FAKE_RUNS: file } });
    const flags = done.status === 0 ? (JSON.parse(readFileSync(`${file}.started`, 'utf8')) as string[]) : [];
    return { flags: flags.join(' '), said: done.stderr, adopted: flags[flags.indexOf('--adopt') + 1], status: JSON.parse(readFileSync(file, 'utf8'))[id].status as string };
  };
}

test('settings git does not track are read anew from the main checkout; tracked ones stay', () => {
  const file = '.archon/packs/malinindev.dev-elves.yaml';
  for (const tracked of [false, true]) {
    let there = '';
    const go = runsOf({ a: {} }, dir => {
      const git = (...args: string[]) => execFileSync('git', ['-c', 'user.email=t@example.com', '-c', 'user.name=t', ...args], { cwd: dir });
      mkdirSync(join(dir, '.archon', 'packs'), { recursive: true });
      writeFileSync(join(dir, file), 'old');
      if (tracked) git('add', file), git('commit', '-qm', 'settings');
      git('checkout', '-q', '-b', 'main');
      there = join(dir, '..', 'worktree');
      git('worktree', 'add', '-q', there, 'archon/task');
      if (!tracked) {
        mkdirSync(join(there, '.archon', 'packs'), { recursive: true });
        writeFileSync(join(there, file), 'old');
      }
      writeFileSync(join(dir, file), 'new');
      return there;
    });
    expect(go('a').adopted).toBe('a');
    expect(readFileSync(join(there, file), 'utf8')).toBe(tracked ? 'old' : 'new');
  }
});

describe('the run it goes on from', () => {
  test('is the newest that has the work, whichever of them is named', () => {
    const go = runsOf({ a: {}, refused: { from: 'a', files: [] }, cut: { from: 'a', files: ['doc.md'] }, c: { from: 'a' }, last: { from: 'c', files: [] } });
    for (const id of ['a', 'refused', 'cut', 'c', 'last']) expect(go(id).adopted).toBe('c');
  });
  test('gives its inputs unless a later one, refused before it began, was started with others', () => {
    const more = { metadata: { inputs: { task: 'x', final_checks: 'npm test', stack: 'auto', review_rounds: '8' }, dispatch: { supplied_inputs: ['task', 'final_checks', 'review_rounds'] } } };
    const go = runsOf({ a: {}, refused: { from: 'a', files: [], more } });
    expect(go('refused').flags).toContain('workflow run --workflow malinindev/dev-elves:engineer --project project-1 --item PDF-7 --adopt a --input task=x --input final_checks=npm test --no-follow');
    expect(go('refused', '--input', 'final_checks=y').flags).toContain('--adopt a --input task=x --input final_checks=y --no-follow');
  });
  test('is none while another run goes on with the work, also when a refused one is named', () => {
    const go = runsOf({ a: {}, refused: { from: 'a', files: [] }, c: { from: 'a', status: 'running' } });
    for (const id of ['a', 'refused']) expect(go(id)).toMatchObject({ adopted: undefined, said: expect.stringContaining('Run c goes on with this work already') });
    expect(go('c')).toMatchObject({ adopted: 'c', status: 'cancelled' });
  });
  test('is not the run that one replaced with fresh work of its own', () => {
    const replaces = { metadata: { continuation: { mode: 'supersede' }, inputs: { task: 'x' } } };
    const go = runsOf({ old: {}, a: { from: 'old', files: ['doc.md'], status: 'running', more: replaces }, b: { from: 'a' } });
    expect(go('b').said).toContain('Run a goes on with this work already');
    expect(go('a')).toMatchObject({ adopted: 'b', status: 'cancelled' });
    expect(go('old').adopted).toBe('old');
  });
  test('is not one of before 0.13.0, which goes on by itself on its version', () => {
    expect(runsOf({ a: { status: 'running', files: ['doc.md', 'build/state.json'] } })('a')).toMatchObject({ adopted: undefined, status: 'running', said: expect.stringContaining('before 0.13.0') });
  });
  test('is none once one of them has published: its checkout is still there, the chat\'s', () => {
    const go = runsOf({ a: { status: 'completed', more: { completed_outcome: 'pr-ready' } }, b: { from: 'a', files: [] } });
    for (const id of ['a', 'b']) expect(go(id)).toMatchObject({ adopted: undefined, said: expect.stringContaining('Run a has published its pull requests') });
    expect(runsOf({ a: { status: 'completed', more: { completed_outcome: 'not-published' } } })('a').adopted).toBe('a');
  });
  test('is not one whose checkout is gone, nor one of another stage, and nothing of them is stopped', () => {
    expect(runsOf({ a: { status: 'running', more: { leave_behind: { worktreeLive: false } } } })('a')).toMatchObject({ status: 'running', said: expect.stringContaining('checkout of run a is gone') });
    expect(runsOf({ a: { status: 'running', more: { workflow_name: 'specify' } } })('a')).toMatchObject({ status: 'running', said: expect.stringContaining('Only Engineering') });
  });
});

test('a run that waits for an answer, is paused, or lost its process is set going to be cancelled', () => {
  for (const more of [{ status: 'paused', asks: 'occ-1' }, { status: 'paused' }, { status: 'running', dead: true }]) expect(runsOf({ a: { more } })('a')).toMatchObject({ adopted: 'a', status: 'cancelled' });
}, 20_000);

describe('a chat\'s checkout that a later run used', () => {
  /** Run `a` made feature/a; since then the chat's checkout went onto the branch of another run. */
  function reused(more: { journal?: boolean } = {}) {
    let dir = '';
    const go = runsOf({ a: {}, b: { status: 'completed' } }, checkout => (dir = checkout));
    const git = (...args: string[]) => execFileSync('git', ['-c', 'user.email=t@example.com', '-c', 'user.name=t', ...args], { cwd: dir, encoding: 'utf8' }).trim();
    const artifacts = join(dir, '..', 'artifacts', 'runs', 'a');
    if (more.journal !== false) writeJson(join(artifacts, 'journal.json'), { prs: [{ branch: 'feature/a' }] });
    git('checkout', '-q', '-b', 'feature/b');
    writeFileSync(join(dir, 'b.txt'), 'b');
    git('add', '-A');
    git('commit', '-qm', 'b');
    git('branch', 'feature/a', 'archon/task');
    writeJson(join(dir, '.git', 'dev-elves.json'), { own: 'archon/task', made: ['feature/a', 'feature/b'] });
    return { go, dir, git, artifacts, note: join(artifacts, 'checkout-head') };
  }

  test('goes back to the run\'s own branch, files and all', () => {
    for (const journal of [true, false]) {
      const { go, git, dir, note } = reused({ journal });
      writeFileSync(note, 'feature/a\n');
      expect(go('a').adopted).toBe('a');
      expect([git('branch', '--show-current'), git('status', '--porcelain'), existsSync(join(dir, 'b.txt')), existsSync(note)]).toEqual(['archon/task', '', false, false]);
    }
  });
  test('stays as it is while something in it is not committed, or a run works there', () => {
    const { go, git, dir } = reused();
    writeFileSync(join(dir, 'mine.txt'), 'x');
    expect(go('a')).toMatchObject({ adopted: undefined, said: expect.stringContaining('is on feature/b, which is a branch of another run, and has changes that are not committed') });
    expect(git('branch', '--show-current')).toBe('feature/b');
    for (const status of ['running', 'paused']) expect(runsOf({ a: {}, b: { status } })('a')).toMatchObject({ adopted: undefined, said: expect.stringContaining(`Run b has the checkout of run a now and is ${status}`) });
  });
  test('what the run itself has not committed stays, on the branch it stood on', () => {
    const { go, git, dir, note } = reused();
    git('checkout', '-q', 'feature/a');
    writeFileSync(join(dir, 'half.txt'), 'x');
    expect(go('a').adopted).toBe('a');
    expect([git('branch', '--show-current'), git('status', '--porcelain'), readFileSync(note, 'utf8')]).toEqual(['archon/task', '?? half.txt', 'feature/a\n']);
    // The new run was refused before it took the work over: the note still holds.
    expect(go('a').adopted).toBe('a');
    expect(readFileSync(note, 'utf8')).toBe('feature/a\n');
  });
});
