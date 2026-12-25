import { describe, expect, test } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { runScript, scratch } from './helpers.ts';

describe("Engineering's result", () => {
  /** The finish step of a run on an item whose earlier Engineering runs ended `outcomes`. */
  function finish(inputs: Record<string, unknown>, outcomes: string[] = []) {
    const dir = scratch();
    const artifacts = join(dir, 'artifacts');
    writeFileSync(join(artifacts, 'doc.md'), '# Plan');
    const runs = [...outcomes.map((outcome, i) => ({ id: `run-0${i}`, pack: { key: 'ew', workflow: 'engineer' }, outcome })), { id: 'run-1', pack: { key: 'ew', workflow: 'engineer' }, outcome: null }];
    const cli = join(dir, 'archon');
    writeFileSync(cli, `#!/bin/sh\necho '${JSON.stringify({ item: { key: 'PDF-7' }, runs })}'\n`, { mode: 0o755 });
    const values = { plan: null, deliver: null, timing: null, max_returns: '2', ...inputs };
    const strings = Object.fromEntries(Object.entries(values).map(([k, v]) => [k, typeof v === 'string' ? v : JSON.stringify(v)]));
    return runScript('engineer/scripts/finish.ts', strings, { artifacts, env: { ARCHON_CLI_COMMAND: JSON.stringify([cli]) } }).output;
  }
  const approved = { status: 'approved', reason: '' };
  const delivered = (status: string, fields: Record<string, unknown> = {}) => ({ status, pr_urls: ['https://github.com/o/r/pull/1'], remarks: 0, reason: '', summary: 'Built and validated.', ...fields });

  test('published pull requests end the run, with the time, tokens and cost of its steps', () => {
    expect(finish({ plan: approved, deliver: delivered('pr-ready'), timing: { total: '32 min over 6 steps, 1.0M tokens, $2.35' } })).toEqual({
      outcome: 'pr-ready',
      summary: 'Built and validated.\nTime, tokens and cost: 32 min over 6 steps, 1.0M tokens, $2.35; by step in timing.md.',
      pr_urls: ['https://github.com/o/r/pull/1'],
      document: '# Plan',
    });
    expect(finish({ plan: approved, deliver: delivered('pr-with-remarks', { remarks: 3 }) })).toMatchObject({ outcome: 'pr-with-remarks', summary: expect.stringContaining('3 open remarks') });
    expect(finish({ plan: approved, deliver: delivered('not-published', { reason: 'the gate refused it', pr_urls: [] }) })).toMatchObject({ outcome: 'not-published', summary: 'the gate refused it\nBuilt and validated.' });
  });
  test('a task the planner found not enough goes back to Specification, at most max_returns times', () => {
    const needsSpec = { status: 'needs-spec', reason: 'Which totals count?' };
    expect(finish({ plan: needsSpec }, ['needs-spec'])).toMatchObject({ outcome: 'needs-spec', summary: 'Which totals count?' });
    expect(finish({ plan: needsSpec }, ['needs-spec', 'failed', 'needs-spec'])).toMatchObject({ outcome: 'failed', summary: 'Would go back to Specification a 3th time: Which totals count?' });
  });
  test('a plan that could not be made, or a delivery that never came, fails the run', () => {
    expect(finish({ plan: { status: 'blocked', reason: 'U3 cannot work' } })).toMatchObject({ outcome: 'failed', summary: 'Planning failed: U3 cannot work' });
    expect(finish({ plan: approved })).toMatchObject({ outcome: 'failed', summary: 'The run ended without publishing its pull requests.', pr_urls: [] });
  });
});

describe('the start of a lite run', () => {
  /** What `start` makes of a task, in a repository with one commit. */
  function start(inputs: Record<string, string>) {
    const dir = scratch();
    const artifacts = join(dir, 'artifacts');
    const git = (...args: string[]) => execFileSync('git', args, { cwd: dir, encoding: 'utf8' });
    git('init', '-q');
    git('-c', 'user.email=t@example.com', '-c', 'user.name=t', 'commit', '-q', '--allow-empty', '-m', 'init');
    const cli = join(dir, 'archon');
    writeFileSync(cli, `#!/bin/sh\necho '${JSON.stringify({ item: { key: 'PDF-7' }, runs: [] })}'\n`, { mode: 0o755 });
    const { output, stderr } = runScript('engineer/scripts/start.ts', { spec: 'null', ...inputs }, { artifacts, cwd: dir, env: { CLAUDE_CONFIG_DIR: dir, ARCHON_CLI_COMMAND: JSON.stringify([cli]) } });
    const file = (name: string) => readFileSync(join(artifacts, name), 'utf8');
    return { artifacts, output, stderr, file };
  }

  test('lays out the task where a plan would be: one pull request, one unit, nothing to check', () => {
    const { output, file, artifacts } = start({ lite: 'true', branch: 'fix/pdf-7-total', task: '# Round the total\n\nIt shows 36.6666.' });
    expect(output).toMatchObject({ planned: true, has_spec: false, task_key: 'PDF-7' });
    expect(file('doc.md')).toBe('# Round the total\n\nIt shows 36.6666.\n');
    expect(file('plan/approved-doc.md')).toBe(file('doc.md'));
    expect(JSON.parse(file('plan/slices.json'))).toEqual([{ name: 'Round the total', title: 'Round the total', branch: 'fix/pdf-7-total', units: [{ id: 'task', title: 'Round the total' }] }]);
    expect([file('plan/requirements.json'), file('qa/scenarios.json')]).toEqual(['[]', '[]']);
    expect(existsSync(join(artifacts, 'plan', 'lite'))).toBe(true);
  });
  test('gives the author the specification of the item with the task', () => {
    const { file } = start({ lite: 'true', task: 'Do PDF-7.', spec: JSON.stringify({ outcome: 'continue', document: '# Spec\n\nR1. Totals are rounded.', approved: true }) });
    expect(file('doc.md')).toBe('# Spec\n\nR1. Totals are rounded.\n\n## The task as it was given to this run\n\nDo PDF-7.\n');
  });
  test('any other run is planned', () => {
    const { output, artifacts } = start({ lite: 'false', task: 'Round the total.' });
    expect(output).toMatchObject({ planned: false });
    expect(existsSync(join(artifacts, 'plan', 'lite'))).toBe(false);
  });
});
