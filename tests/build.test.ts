import { describe, expect, test } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { runScript, scratch, writeJson } from './helpers.ts';

type State = {
  units: { id: string; status: string; rounds: number; consults: number; mode: string; findings: string; guidance: string }[];
  blocked: string;
  token: string;
  applied: string[];
};

function setup(units = [{ id: 'U1', title: 'one', depends_on: [] }, { id: 'U2', title: 'two', depends_on: ['U1'] }]) {
  const dir = scratch();
  execFileSync('git', ['init', '-q'], { cwd: dir });
  execFileSync('git', ['-c', 'user.email=t@example.com', '-c', 'user.name=t', 'commit', '-q', '--allow-empty', '-m', 'init'], { cwd: dir });
  const artifacts = join(dir, 'artifacts');
  writeJson(join(artifacts, 'plan', 'units.json'), units);
  expect(runScript('engineer-build/scripts/init.ts', {}, { artifacts }).status).toBe(0);
  return artifacts;
}
const state = (artifacts: string) => JSON.parse(readFileSync(join(artifacts, 'build', 'state.json'), 'utf8')) as State;
const pick = (artifacts: string) => runScript('engineer-build/scripts/pick.ts', {}, { artifacts, cwd: join(artifacts, '..') }).output;
const complete = JSON.stringify({ status: 'complete', summary: '', blocker: '', spec_conflict: '' });
function record(artifacts: string, unit: string, results: Record<string, unknown>) {
  const inputs: Record<string, string> = { unit, review_rounds: '3', implemented: 'null', consulted: 'null', checked: 'null', reviewed: 'null' };
  for (const [name, value] of Object.entries(results)) inputs[name] = typeof value === 'string' ? value : JSON.stringify(value);
  return runScript('engineer-build/scripts/record.ts', inputs, { artifacts }).output;
}

describe('build loop state', () => {
  test('picks units in dependency order and finishes when all are reviewed clean', () => {
    const artifacts = setup();
    expect(pick(artifacts)).toMatchObject({ finished: false, unit: 'U1', mode: 'implement', round: 1 });
    expect(record(artifacts, 'U1', { implemented: complete, checked: { ran: true, passed: true, log: '' }, reviewed: { complete: true, clean: true, report: '' } })).toMatchObject({ finished: false, done: 1 });
    expect(pick(artifacts)).toMatchObject({ unit: 'U2' });
    expect(record(artifacts, 'U2', { implemented: complete, reviewed: { complete: true, clean: true, report: '' } })).toMatchObject({ finished: true, done: 2, blocked: '' });
    expect(pick(artifacts)).toMatchObject({ finished: true });
  });

  test('review findings send the unit back for a fix round with the report', () => {
    const artifacts = setup();
    pick(artifacts);
    record(artifacts, 'U1', { implemented: complete, reviewed: { complete: true, clean: false, report: '/r/findings.md' } });
    expect(pick(artifacts)).toMatchObject({ unit: 'U1', mode: 'fix', round: 2 });
    expect(state(artifacts).units[0].findings).toContain('/r/findings.md');
  });

  test('failed project checks are a fix round and skip review', () => {
    const artifacts = setup();
    pick(artifacts);
    record(artifacts, 'U1', { implemented: complete, checked: { ran: true, passed: false, log: '/c/verify.log' } });
    expect(state(artifacts).units[0]).toMatchObject({ mode: 'fix', checks: 1, rounds: 0 });
    expect(state(artifacts).units[0].findings).toContain('/c/verify.log');
  });

  test('a unit still failing after review_rounds blocks the build', () => {
    const artifacts = setup();
    for (let round = 0; round < 3; round += 1) {
      pick(artifacts);
      record(artifacts, 'U1', { implemented: complete, reviewed: { complete: true, clean: false, report: 'r' } });
    }
    expect(state(artifacts).blocked).toContain('U1');
    expect(pick(artifacts)).toMatchObject({ finished: true });
  });

  test('a blocked implementer retries with the consultant guidance and records a spec change', () => {
    const artifacts = setup();
    pick(artifacts);
    record(artifacts, 'U1', {
      implemented: { status: 'blocked', summary: '', blocker: 'R2 is impossible', spec_conflict: 'R2' },
      consulted: { decision: 'continue', guidance: 'use the cache', spec_amendment: 'R2 now reads from the cache' },
    });
    expect(pick(artifacts)).toMatchObject({ unit: 'U1', mode: 'retry', guidance: 'use the cache' });
    expect(readFileSync(join(artifacts, 'deviations.md'), 'utf8')).toContain('R2 now reads from the cache');
  });

  test('the consultant can stop the build', () => {
    const artifacts = setup();
    pick(artifacts);
    record(artifacts, 'U1', {
      implemented: { status: 'failed', summary: '', blocker: 'no access', spec_conflict: '' },
      consulted: { decision: 'stop', guidance: 'needs credentials', spec_amendment: '' },
    });
    expect(state(artifacts).blocked).toContain('no access');
  });

  test('a replayed iteration is applied once', () => {
    const artifacts = setup();
    pick(artifacts);
    const results = { implemented: complete, reviewed: { complete: true, clean: false, report: 'r' } };
    record(artifacts, 'U1', results);
    record(artifacts, 'U1', results);
    expect(state(artifacts).units[0].rounds).toBe(1);
  });
});

describe('build loop edge cases', () => {
  test('a dependency cycle blocks the build instead of looping', () => {
    const artifacts = setup([{ id: 'U1', title: 'a', depends_on: ['U2'] }, { id: 'U2', title: 'b', depends_on: ['U1'] }]);
    expect(pick(artifacts)).toMatchObject({ finished: true });
    expect(state(artifacts).blocked).toContain('No unit can start');
    expect(record(artifacts, '', {})).toMatchObject({ finished: true });
  });
});
