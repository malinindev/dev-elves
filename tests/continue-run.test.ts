// skills/_shared/continue-run.ts against a stand-in for Archon: which run it goes on from, and how it
// ends one without losing its checkout. What the new run makes of it is in deliver.test.ts.
import { describe, expect, test } from 'bun:test';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { CONTINUE, FAKE_ARCHON, scratch, writeJson } from './helpers.ts';

/** Runs by name in the order they started: its status, the run it adopted, the files it has. */
function runsOf(runs: Record<string, { status?: string; from?: string; files?: string[]; more?: object }>) {
  const root = scratch();
  const [dir, file] = [join(root, 'checkout'), join(root, 'runs.json')];
  execFileSync('git', ['init', '-q', '-b', 'archon/task', dir]);
  execFileSync('git', ['-c', 'user.email=t@example.com', '-c', 'user.name=t', 'commit', '-q', '--allow-empty', '-m', 'x'], { cwd: dir });
  writeFileSync(join(root, 'archon'), FAKE_ARCHON, { mode: 0o755 });
  const names = Object.keys(runs);
  writeJson(file, Object.fromEntries(names.map((id, at) => {
    const { status = 'failed', from = null, files = ['doc.md', 'earlier-runs.json'], more } = runs[id] ?? {};
    mkdirSync(join(root, 'artifacts', 'runs', id), { recursive: true });
    for (const name of files) writeFileSync(join(root, 'artifacts', 'runs', id, name), '[]');
    return [id, {
      id, status, started_at: `2026-12-23T0${at}:00:00Z`, workflow_name: 'engineer', output_root: root, adopted_from_run_id: from,
      leave_behind: { worktree: dir, worktreeLive: true, branch: 'archon/task', adopted_by: names.filter(name => runs[name]?.from === id) }, metadata: { inputs: { task: 'x' } }, ...more,
    }];
  })));
  return (id: string) => {
    const done = spawnSync('bun', [CONTINUE, id], { encoding: 'utf8', env: { ...process.env, PATH: `${root}:${process.env.PATH}`, FAKE_RUNS: file } });
    const flags = done.status === 0 ? (JSON.parse(readFileSync(`${file}.started`, 'utf8')) as string[]) : [];
    return { said: done.stderr, adopted: flags[flags.indexOf('--adopt') + 1], status: JSON.parse(readFileSync(file, 'utf8'))[id].status as string };
  };
}

describe('the run it goes on from', () => {
  test('is the newest that has the work, whichever of them is named', () => {
    const go = runsOf({ a: {}, refused: { from: 'a', files: [] }, cut: { from: 'a', files: ['doc.md'] }, c: { from: 'a' }, last: { from: 'c', files: [] } });
    for (const id of ['a', 'refused', 'cut', 'c', 'last']) expect(go(id).adopted).toBe('c');
  });
  test('is none while another run goes on with the work, also when a refused one is named', () => {
    const go = runsOf({ a: {}, refused: { from: 'a', files: [] }, c: { from: 'a', status: 'running' } });
    for (const id of ['a', 'refused']) expect(go(id)).toMatchObject({ adopted: undefined, said: expect.stringContaining('Run c goes on with this work already') });
    expect(go('c')).toMatchObject({ adopted: 'c', status: 'cancelled' });
  });
  test('is not one whose checkout is gone, nor one of another stage, and nothing of them is stopped', () => {
    expect(runsOf({ a: { status: 'running', more: { leave_behind: { worktreeLive: false } } } })('a')).toMatchObject({ status: 'running', said: expect.stringContaining('checkout of run a is gone') });
    expect(runsOf({ a: { status: 'running', more: { workflow_name: 'specify' } } })('a')).toMatchObject({ status: 'running', said: expect.stringContaining('Only Engineering') });
  });
});

test('a run that waits for an answer, is paused, or lost its process is set going to be cancelled', () => {
  for (const more of [{ status: 'paused', asks: 'occ-1' }, { status: 'paused' }, { status: 'running', dead: true }]) expect(runsOf({ a: { more } })('a')).toMatchObject({ adopted: 'a', status: 'cancelled' });
}, 20_000);
