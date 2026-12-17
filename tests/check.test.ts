import { describe, expect, test } from 'bun:test';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { runScript, scratch } from './helpers.ts';

const passed = { passed: true, log: '' };
const clean = { clean: true, problems: '' };

function verdict(inputs: { integrate?: unknown; snapshot?: unknown; code_review?: unknown; consolidate?: unknown; judge?: unknown }) {
  const artifacts = join(scratch(), 'artifacts');
  mkdirSync(join(artifacts, 'check'), { recursive: true });
  const log = join(artifacts, 'integration.log');
  writeFileSync(log, 'type error in src/a.ts');
  const values = {
    integrate: inputs.integrate ?? passed,
    snapshot: inputs.snapshot ?? clean,
    code_review: inputs.code_review ?? { complete: true, clean: true, report: '' },
    consolidate: inputs.consolidate ?? { decision: 'accept', findings: '', summary: 'fine' },
    judge: inputs.judge ?? null,
  };
  const integrate = values.integrate as { passed: boolean; log: string };
  if (!integrate.passed) integrate.log = log;
  const strings = Object.fromEntries(Object.entries(values).map(([k, v]) => [k, JSON.stringify(v)]));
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

function round(artifacts: string, verdictValue: unknown, shipped: unknown, limit = '3') {
  return runScript(
    'engineer-check/scripts/round.ts',
    { verdict: JSON.stringify(verdictValue), shipped: JSON.stringify(shipped), check_rounds: limit },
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
    expect(round(artifacts, fix, null, '2')).toMatchObject({ next: 'fix', round: 1 });
    expect(round(artifacts, fix, null, '2')).toMatchObject({ next: 'blocked', round: 2 });
  });
});
