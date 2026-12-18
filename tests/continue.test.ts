import { describe, expect, test } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { runScript, scratch, writeJson } from './helpers.ts';

/** A checkout with a base commit and a unit's earlier work, an Archon CLI that names the item, and an earlier run. */
function earlierRun(withPlan = true) {
  const dir = scratch();
  const git = (...args: string[]) => execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', ...args], { cwd: dir, encoding: 'utf8' }).trim();
  git('init', '-q');
  git('commit', '-q', '--allow-empty', '-m', 'base');
  const base = git('rev-parse', 'HEAD');
  git('commit', '-q', '--allow-empty', '-m', 'U1 work');
  const bin = join(dir, 'bin');
  mkdirSync(bin);
  writeFileSync(join(bin, 'archon'), `#!/bin/sh\necho '{"item":{"key":"PPW-373"}}'\n`, { mode: 0o755 });
  mkdirSync(join(dir, 'claude'));
  const old = join(dir, 'old-run');
  writeFileSync(join(dir, 'doc.md'), '');
  writeJson(join(old, 'build', 'state.json'), {
    units: [
      { id: 'U1', title: 'one', depends_on: [], status: 'blocked', start_sha: base, rounds: 1, checks: 3, consults: 0, mode: 'fix', findings: 'Read the log', guidance: '' },
      { id: 'U2', title: 'two', depends_on: ['U1'], status: 'pending', rounds: 0, checks: 0, consults: 0, mode: 'implement', findings: '', guidance: '' },
    ],
    blocked: 'U1: still failing project checks after 3 rounds.',
    token: 'U1-1',
    applied: ['U1-1'],
  });
  writeFileSync(join(old, 'doc.md'), '# Plan\n\n- R1. Sidebar.\n');
  if (withPlan) {
    writeJson(join(old, 'plan', 'units.json'), [{ id: 'U1', title: 'one', depends_on: [] }, { id: 'U2', title: 'two', depends_on: ['U1'] }]);
    writeFileSync(join(old, 'plan', 'approved-doc.md'), '# Plan\n');
  }
  const env = { ARCHON_CLI_COMMAND: JSON.stringify([join(bin, 'archon')]), CLAUDE_CONFIG_DIR: join(dir, 'claude'), ADOPTED_RUN_DIR: old };
  const start = (task: string) => runScript('engineer/scripts/start.ts', { spec: 'null', task }, { artifacts: join(dir, 'artifacts'), cwd: dir, env });
  return { artifacts: join(dir, 'artifacts'), base, start };
}

describe('a run that goes on from an earlier one', () => {
  test("takes over the approved plan and restarts the blocked unit with the person's note", () => {
    const { artifacts, base, start } = earlierRun();
    const result = start('The failing test is not ours: it was fixed on main.');
    expect(result.output).toMatchObject({ base, adopted: true, has_spec: false, task_key: 'PPW-373' });
    expect(readFileSync(join(artifacts, 'base'), 'utf8')).toBe(base);
    expect(readFileSync(join(artifacts, 'plan', 'approved-doc.md'), 'utf8')).toBe('# Plan\n');
    expect(readFileSync(join(artifacts, 'doc.md'), 'utf8')).toContain('R1. Sidebar');
    const state = JSON.parse(readFileSync(join(artifacts, 'build', 'state.json'), 'utf8'));
    expect(state.blocked).toBe('');
    expect(state.units[0]).toMatchObject({ status: 'pending', mode: 'retry', rounds: 0, checks: 0, consults: 0, findings: '' });
    expect(state.units[0].guidance).toContain('still failing project checks');
    expect(state.units[0].guidance).toContain('fixed on main');
    expect(state.units[0].guidance).toContain(base);
    expect(state.units[1]).toMatchObject({ status: 'pending', mode: 'implement' });
  });

  test('is refused when the earlier run has no approved plan', () => {
    const { start } = earlierRun(false);
    const result = start('go on');
    expect(result.status).not.toBe(0);
    expect(result.output).toBeNull();
    expect(result.stderr).toContain('no approved plan');
  });
});

describe('the research of a run', () => {
  const classification = { kind: 'bug', size: 'small', ui: false, enough: true, missing: '', summary: 'one line' };

  test('a run that goes on from an earlier one reuses its saved classification', () => {
    const artifacts = join(scratch(), 'artifacts');
    writeJson(join(artifacts, 'research.json'), classification);
    expect(runScript('engineer-research/scripts/saved.ts', { adopted: 'true' }, { artifacts }).output).toEqual({ ...classification, adopted: true });
  });

  test('without a saved classification it falls back to a large UI change, so blind QA still runs', () => {
    const artifacts = join(scratch(), 'artifacts');
    expect(runScript('engineer-research/scripts/saved.ts', { adopted: 'true' }, { artifacts }).output).toMatchObject({ size: 'large', ui: true, enough: true, adopted: true });
  });

  test('new research is saved for a later run and wins over the fallback', () => {
    const artifacts = join(scratch(), 'artifacts');
    const saved = JSON.stringify({ ...classification, size: 'large', adopted: false });
    const result = runScript('engineer-research/scripts/result.ts', { found: JSON.stringify(classification), saved }, { artifacts });
    expect(result.output).toEqual({ ...classification, adopted: false });
    expect(JSON.parse(readFileSync(join(artifacts, 'research.json'), 'utf8'))).toEqual(classification);
  });

  test('skipped research passes the saved classification through', () => {
    const artifacts = join(scratch(), 'artifacts');
    const saved = JSON.stringify({ ...classification, adopted: true });
    expect(runScript('engineer-research/scripts/result.ts', { found: 'null', saved }, { artifacts }).output).toEqual({ ...classification, adopted: true });
  });
});
