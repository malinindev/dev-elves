import { describe, expect, test } from 'bun:test';
import { writeFileSync } from 'node:fs';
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
