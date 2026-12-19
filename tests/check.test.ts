import { describe, expect, test } from 'bun:test';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { runScript, scratch } from './helpers.ts';

const passed = { passed: true, log: '' };
const clean = { clean: true, problems: '' };

function verdict(inputs: { integrate?: unknown; snapshot?: unknown; code_review?: unknown; consolidate?: unknown; judge?: unknown; place?: unknown; saved?: unknown }) {
  const artifacts = join(scratch(), 'artifacts');
  mkdirSync(join(artifacts, 'check'), { recursive: true });
  const log = join(artifacts, 'integration.log');
  writeFileSync(log, 'type error in src/a.ts');
  const values: Record<string, unknown> = {
    ui: 'false',
    fixed: null,
    requirements: null,
    tests: null,
    qa: null,
    integrate: inputs.integrate ?? passed,
    snapshot: inputs.snapshot ?? clean,
    code_review: inputs.code_review ?? { complete: true, clean: true, report: '' },
    consolidate: inputs.consolidate === undefined ? { decision: 'accept', findings: '', summary: 'fine' } : inputs.consolidate,
    judge: inputs.judge ?? null,
    place: inputs.place ?? { moved: false, status: 'nothing', findings: '' },
    saved: inputs.saved ? JSON.stringify(inputs.saved) : '',
  };
  const integrate = values.integrate as { passed: boolean; log: string };
  if (!integrate.passed) integrate.log = log;
  const strings = Object.fromEntries(Object.entries(values).map(([k, v]) => [k, typeof v === 'string' ? v : JSON.stringify(v)]));
  return runScript('engineer-check/scripts/verdict.ts', strings, { artifacts }).output;
}

describe('validation verdict', () => {
  test('accepts what the consolidation accepts', () => {
    expect(verdict({})).toMatchObject({ decision: 'accept' });
  });
  test('failed integration checks are a fix, whatever the reviewers say', () => {
    expect(verdict({ integrate: { passed: false, log: '' } })).toMatchObject({ decision: 'fix' });
  });
  test('an unclean checkout is a fix', () => {
    expect(verdict({ snapshot: { clean: false, problems: 'docs/plans/x.md committed' } })).toMatchObject({ decision: 'fix' });
  });
  test('an incomplete code review cannot be accepted', () => {
    expect(verdict({ code_review: { complete: false, clean: false, report: '' } })).toMatchObject({ decision: 'revalidate' });
  });
  test('the judge decides over the consolidation', () => {
    expect(verdict({ judge: { decision: 'fix', findings: 'QA was right', summary: '' } })).toMatchObject({ decision: 'fix' });
  });
});

function round(artifacts: string, verdictValue: unknown, shipped: unknown, limit = '3', previous: unknown = null, fixed: unknown = null) {
  return runScript(
    'engineer-check/scripts/round.ts',
    { verdict: JSON.stringify(verdictValue), shipped: JSON.stringify(shipped), check_rounds: limit, previous: previous ? JSON.stringify(previous) : '', fixed: JSON.stringify(fixed) },
    { artifacts },
  ).output;
}

describe('validation and delivery rounds', () => {
  const accept = { decision: 'accept', findings: '', summary: '' };
  const ready = { status: 'ready', pr_urls: ['https://github.com/o/r/pull/1'], moved: false, note: '' };
  const fresh = () => {
    const artifacts = join(scratch(), 'artifacts');
    mkdirSync(join(artifacts, 'check'), { recursive: true });
    return artifacts;
  };

  test('done when accepted, delivered and nothing moved', () => {
    expect(round(fresh(), accept, ready)).toMatchObject({ next: 'done', pr_urls: ready.pr_urls });
  });
  test('code that moved after validation is validated again', () => {
    expect(round(fresh(), accept, { ...ready, moved: true })).toMatchObject({ next: 'revalidate' });
  });
  test('pull requests that need a person block the run', () => {
    expect(round(fresh(), accept, { ...ready, status: 'needs-human', note: 'conflict' })).toMatchObject({ next: 'blocked' });
  });
  test('a fix in the last allowed round blocks instead', () => {
    const artifacts = fresh();
    const fix = { decision: 'fix', findings: 'f', summary: 'still failing' };
    const first = round(artifacts, fix, null, '2');
    expect(first).toMatchObject({ next: 'fix', round: 1 });
    expect(round(artifacts, fix, null, '2', first)).toMatchObject({ next: 'blocked', round: 2 });
  });
  test('published pull requests are kept when a later round blocks', () => {
    const artifacts = fresh();
    const first = round(artifacts, accept, { ...ready, moved: true });
    expect(round(artifacts, { decision: 'blocked', findings: '', summary: 'x' }, null, '3', first)).toMatchObject({ next: 'blocked', pr_urls: ready.pr_urls });
  });
  test('a fixer that cannot go on blocks the run', () => {
    expect(round(fresh(), { decision: 'fix', findings: '', summary: '' }, null, '3', null, { status: 'blocked', blocker: 'R2 contradicts R4' })).toMatchObject({ next: 'blocked' });
  });
});

describe('validation gates for checks the judge cannot waive', () => {
  const qaPassed = { ran: true, passed: true, report: 'r', problem: '' };
  test('a UI change without QA configured is blocked', () => {
    expect(verdictWith({ ui: true, qa: null })).toMatchObject({ decision: 'blocked' });
  });
  test('a UI change whose QA failed a scenario is a fix, even when the consolidation accepts', () => {
    expect(verdictWith({ ui: true, qa: { ran: true, passed: false, report: 'r', problem: 'failed' } })).toMatchObject({ decision: 'fix' });
  });
  test('an unmet requirement is a fix', () => {
    expect(verdictWith({ ui: true, qa: qaPassed, requirements: { items: [{ id: 'R1', status: 'not-met', evidence: 'x' }] } })).toMatchObject({ decision: 'fix' });
  });
  test('a major test-quality problem is a fix', () => {
    expect(verdictWith({ tests: { problems: [{ severity: 'major', where: 'a.test.ts:3', problem: 'asserts nothing' }] } })).toMatchObject({ decision: 'fix' });
  });
  test('a review with blocking findings is a fix', () => {
    expect(verdictWith({ code_review: { complete: true, clean: false, blocking: 2, report: 'r' } })).toMatchObject({ decision: 'fix' });
  });
  test('everything green and passed QA is accepted', () => {
    expect(verdictWith({ ui: true, qa: qaPassed })).toMatchObject({ decision: 'accept' });
  });
});

function verdictWith(overrides: Record<string, unknown>) {
  const artifacts = join(scratch(), 'artifacts');
  mkdirSync(join(artifacts, 'check'), { recursive: true });
  const values: Record<string, unknown> = {
    integrate: { passed: true, log: '' },
    snapshot: { clean: true, problems: '' },
    code_review: { complete: true, clean: true, blocking: 0, report: '' },
    requirements: { items: [{ id: 'R1', status: 'met', evidence: 'src/a.ts:1' }] },
    tests: { problems: [] },
    qa: null,
    consolidate: { decision: 'accept', findings: '', summary: '' },
    judge: null,
    fixed: null,
    ui: false,
    ...overrides,
  };
  const inputs = Object.fromEntries(Object.entries(values).map(([k, v]) => [k, k === 'ui' ? String(v) : JSON.stringify(v)]));
  return runScript('engineer-check/scripts/verdict.ts', inputs, { artifacts }).output;
}

describe('more gates', () => {
  test('a fixer that could not go on blocks before delivery', () => {
    expect(verdictWith({ fixed: { status: 'blocked', blocker: 'R2 contradicts R4' } })).toMatchObject({ decision: 'blocked' });
  });
  test('a UI change with no checkable scenario is blocked', () => {
    expect(verdictWith({ ui: true, qa: { ran: false, passed: false, report: '', problem: 'no-scenarios' } })).toMatchObject({ decision: 'blocked' });
  });
  test('an empty requirements check is run again', () => {
    expect(verdictWith({ requirements: { items: [] } })).toMatchObject({ decision: 'revalidate' });
  });
});

describe('round three gates', () => {
  test('a fix that failed is fixed again, never accepted', () => {
    expect(verdictWith({ fixed: { status: 'failed', summary: 'tests still red', blocker: '' } })).toMatchObject({ decision: 'fix' });
  });
  test('a fix that failed is fixed again even when the review must be rerun', () => {
    expect(verdictWith({ fixed: { status: 'failed', summary: 's', blocker: '' }, code_review: { complete: false, clean: false, blocking: 0, report: '' } })).toMatchObject({ decision: 'fix' });
  });
  test('a requirements check that could not judge most requirements is run again', () => {
    const items = [{ id: 'R1', status: 'met', evidence: 'x' }, { id: 'R2', status: 'unclear', evidence: '' }, { id: 'R3', status: 'unclear', evidence: '' }];
    expect(verdictWith({ requirements: { items } })).toMatchObject({ decision: 'revalidate' });
  });
  test('a requirement dropped from the working document is still required', () => {
    const artifacts = join(scratch(), 'artifacts');
    mkdirSync(join(artifacts, 'check'), { recursive: true });
    mkdirSync(join(artifacts, 'plan'), { recursive: true });
    writeFileSync(join(artifacts, 'plan', 'approved-doc.md'), '- R1. a\n- R2. b\n');
    writeFileSync(join(artifacts, 'doc.md'), '- R1. a\n');
    const inputs = {
      fixed: 'null', ui: 'false', integrate: JSON.stringify({ passed: true, log: '' }), snapshot: JSON.stringify({ clean: true, problems: '' }),
      code_review: JSON.stringify({ complete: true, clean: true, blocking: 0, report: '' }), tests: JSON.stringify({ problems: [] }), qa: 'null', judge: 'null',
      requirements: JSON.stringify({ items: [{ id: 'R1', status: 'met', evidence: 'x' }] }),
      consolidate: JSON.stringify({ decision: 'accept', findings: '', summary: '' }),
    };
    expect(runScript('engineer-check/scripts/verdict.ts', inputs, { artifacts }).output).toMatchObject({ decision: 'revalidate' });
  });
  test('a requirements check that judged nothing is run again', () => {
    expect(verdictWith({ requirements: { items: [{ id: 'R1', status: 'unclear', evidence: '' }] } })).toMatchObject({ decision: 'revalidate' });
  });
  test("the judge's reasoning reaches the fixer", () => {
    const result = verdictWith({
      requirements: { items: [{ id: 'R1', status: 'not-met', evidence: 'x' }] },
      judge: { decision: 'fix', findings: 'keep validation as is', summary: 'AE2 assumes a baseline the product never had' },
    });
    expect(readFileSync(String(result?.findings), 'utf8')).toContain('AE2 assumes a baseline the product never had');
  });
});

describe('requirements coverage', () => {
  test('acceptance examples written as the planner writes them are required', () => {
    const artifacts = join(scratch(), 'artifacts');
    mkdirSync(join(artifacts, 'check'), { recursive: true });
    writeFileSync(join(artifacts, 'doc.md'), '- R1. Resets.\n- R2. Copies.\n\n- AE1 (R1, R2). Given defaults, when Reset ...\n### AE2: copy\n');
    const inputs = {
      fixed: 'null', ui: 'false', integrate: JSON.stringify({ passed: true, log: '' }), snapshot: JSON.stringify({ clean: true, problems: '' }),
      code_review: JSON.stringify({ complete: true, clean: true, blocking: 0, report: '' }), tests: JSON.stringify({ problems: [] }), qa: 'null', judge: 'null',
      requirements: JSON.stringify({ items: [{ id: 'R1', status: 'met', evidence: 'x' }, { id: 'R2', status: 'met', evidence: 'x' }, { id: 'AE1', status: 'met', evidence: 'x' }] }),
      consolidate: JSON.stringify({ decision: 'accept', findings: '', summary: '' }),
    };
    expect(runScript('engineer-check/scripts/verdict.ts', inputs, { artifacts }).output).toMatchObject({ decision: 'revalidate', summary: expect.stringContaining('AE2') });
  });
  test('a condition the person approved the plan on is required like a requirement', () => {
    const artifacts = join(scratch(), 'artifacts');
    mkdirSync(join(artifacts, 'check'), { recursive: true });
    writeFileSync(join(artifacts, 'doc.md'), '- R1. Resets.\n\n## Conditions of approval\n\n- AC1. Settle M1 in the code\n');
    const inputs = {
      fixed: 'null', ui: 'false', integrate: JSON.stringify({ passed: true, log: '' }), snapshot: JSON.stringify({ clean: true, problems: '' }),
      code_review: JSON.stringify({ complete: true, clean: true, blocking: 0, report: '' }), tests: JSON.stringify({ problems: [] }), qa: 'null', judge: 'null',
      requirements: JSON.stringify({ items: [{ id: 'R1', status: 'met', evidence: 'x' }] }),
      consolidate: JSON.stringify({ decision: 'accept', findings: '', summary: '' }),
    };
    expect(runScript('engineer-check/scripts/verdict.ts', inputs, { artifacts }).output).toMatchObject({ decision: 'revalidate', summary: expect.stringContaining('AC1') });
  });
  test('a condition of approval must be shown met, and an AC line elsewhere is no condition', () => {
    const artifacts = join(scratch(), 'artifacts');
    mkdirSync(join(artifacts, 'check'), { recursive: true });
    writeFileSync(join(artifacts, 'doc.md'), '- R1. Resets.\n\n## Verification\n\n- AC7. Some contract line\n\n## Conditions of approval\n\n- AC1. Settle M1 in the code\n\n## Notes\n\n- AC9. Not a condition\n');
    const inputs = {
      fixed: 'null', ui: 'false', integrate: JSON.stringify({ passed: true, log: '' }), snapshot: JSON.stringify({ clean: true, problems: '' }),
      code_review: JSON.stringify({ complete: true, clean: true, blocking: 0, report: '' }), tests: JSON.stringify({ problems: [] }), qa: 'null', judge: 'null',
      requirements: JSON.stringify({ items: [{ id: 'R1', status: 'met', evidence: 'x' }, { id: 'AC1', status: 'unclear', evidence: 'no test shows it' }] }),
      consolidate: JSON.stringify({ decision: 'accept', findings: '', summary: '' }),
    };
    const result = runScript('engineer-check/scripts/verdict.ts', inputs, { artifacts }).output;
    expect(result?.decision).toBe('fix');
    expect(readFileSync(String(result?.findings), 'utf8')).toContain('Condition of approval AC1 is not shown met');
  });
  test('a requirements check that skips a requirement of the document is run again', () => {
    const artifacts = join(scratch(), 'artifacts');
    mkdirSync(join(artifacts, 'check'), { recursive: true });
    writeFileSync(join(artifacts, 'doc.md'), '## Requirements\n\n- R1. Shows two decimals.\n- R2. Rejects zero people.\n\n## Examples\n\n- AE1. Given 100, 10, 3 ...\n');
    const inputs = {
      fixed: 'null', ui: 'false', integrate: JSON.stringify({ passed: true, log: '' }), snapshot: JSON.stringify({ clean: true, problems: '' }),
      code_review: JSON.stringify({ complete: true, clean: true, blocking: 0, report: '' }), tests: JSON.stringify({ problems: [] }), qa: 'null', judge: 'null',
      requirements: JSON.stringify({ items: [{ id: 'R1', status: 'met', evidence: 'x' }, { id: 'AE1', status: 'met', evidence: 'x' }] }),
      consolidate: JSON.stringify({ decision: 'accept', findings: '', summary: '' }),
    };
    expect(runScript('engineer-check/scripts/verdict.ts', inputs, { artifacts }).output).toMatchObject({ decision: 'revalidate' });
  });
});

describe('fixes moved to their pull requests, and a validation taken from an earlier run', () => {
  test('fixes that could not move are a fix, whatever the reviewers say', () => {
    expect(verdict({ place: { moved: false, status: 'failed', findings: 'Pull request one fails the checks' } })).toMatchObject({ decision: 'fix' });
  });
  test('a stack whose pull requests cannot be told apart blocks', () => {
    expect(verdict({ place: { moved: false, status: 'blocked', findings: 'cannot be told' } })).toMatchObject({ decision: 'blocked' });
  });
  test('moved fixes do not stop an accepted change', () => {
    expect(verdict({ place: { moved: true, status: 'placed', findings: 'Moved a fix' } })).toMatchObject({ decision: 'accept' });
  });
  test("a taken validation goes through the same gates as the round's own", () => {
    const accepted = { code_review: { complete: true, clean: true, report: '' }, requirements: null, tests: null, qa: null, consolidate: { decision: 'accept', findings: '', summary: 'fine' }, judge: null };
    expect(verdict({ consolidate: null, saved: accepted })).toMatchObject({ decision: 'accept' });
    const blocking = { ...accepted, code_review: { complete: true, clean: false, blocking: 2, report: '/r.md' } };
    expect(verdict({ consolidate: null, saved: blocking })).toMatchObject({ decision: 'fix' });
  });
});
