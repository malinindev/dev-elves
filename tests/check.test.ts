import { describe, expect, test } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { runScript, scratch, writeJson } from './helpers.ts';

const met = { items: [{ id: 'R1', status: 'met', evidence: 'src/a.ts:1' }] };
const qaPassed = { ran: true, passed: true, report: 'r', problem: '' };
const remarks = (artifacts: string) => (existsSync(join(artifacts, 'remarks.json')) ? (JSON.parse(readFileSync(join(artifacts, 'remarks.json'), 'utf8')) as { scope: string; text: string }[]).map(r => r.text) : []);

function verdict(overrides: Record<string, unknown> = {}, doc = '- R1. Resets.\n', artifacts = join(scratch(), 'artifacts')) {
  mkdirSync(join(artifacts, 'check'), { recursive: true });
  writeFileSync(join(artifacts, 'doc.md'), doc);
  const log = join(artifacts, 'integration.log');
  writeFileSync(log, 'type error in src/a.ts');
  const values: Record<string, unknown> = {
    integrate: { passed: true, log },
    snapshot: { sha: 'abc', clean: true, problems: '' },
    place: { status: 'nothing', findings: '' },
    requirements: met,
    qa: null,
    ui: false,
    fixes_left: true,
    retried: '',
    fingerprint: 'f1',
    saved: '',
    ...overrides,
  };
  const integrate = values.integrate as { passed: boolean; log: string };
  if (!integrate.passed) integrate.log = log;
  const inputs = Object.fromEntries(Object.entries(values).map(([k, v]) => [k, typeof v === 'string' ? v : k === 'ui' || k.endsWith('_left') ? String(v) : JSON.stringify(v)]));
  const output = runScript('engineer-check/scripts/verdict.ts', inputs, { artifacts }).output;
  return { output, artifacts, findings: output?.findings ? readFileSync(String(output.findings), 'utf8') : '' };
}

describe('the snapshot of the judged commit', () => {
  test('a planning document in the change is refused; one only its history holds is an open remark', () => {
    const dir = scratch();
    const git = (...args: string[]) => execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', ...args], { cwd: dir, encoding: 'utf8' }).trim();
    git('init', '-q');
    writeFileSync(join(dir, '.git', 'info', 'exclude'), 'artifacts/\n');
    git('commit', '-q', '--allow-empty', '-m', 'base');
    const base = git('rev-parse', 'HEAD');
    mkdirSync(join(dir, 'docs', 'plans'), { recursive: true });
    writeFileSync(join(dir, 'docs', 'plans', 'план.md'), 'plan');
    writeFileSync(join(dir, 'docs', 'plans', 'kept.md'), 'plan');
    git('add', '.');
    git('commit', '-q', '-m', 'work');
    const work = git('rev-parse', '--short', 'HEAD');
    git('rm', '-q', 'docs/plans/план.md');
    git('commit', '-q', '-m', 'drop a plan');
    const artifacts = join(dir, 'artifacts');
    const { output } = runScript('engineer-check/scripts/snapshot.ts', { base }, { artifacts, cwd: dir });
    expect(output).toMatchObject({ clean: false, problems: 'Planning documents are committed and must not be: docs/plans/kept.md. Remove them from the branch.' });
    expect(remarks(artifacts)).toEqual([`Commit ${work} added the planning document docs/plans/план.md, and a later commit deleted it: it stays in the pull request's history unless the pull request is squash-merged.`]);
  });
});

describe('validation verdict', () => {
  test('green checks, a clean checkout and met requirements are accepted, with no remark', () => {
    const { output, artifacts } = verdict();
    expect(output).toMatchObject({ decision: 'accept', summary: 'Validated.' });
    expect(remarks(artifacts)).toEqual([]);
  });
  test('failed project checks are a fix, with their log', () => {
    const { output, findings } = verdict({ integrate: { passed: false, log: '' } });
    expect(output).toMatchObject({ decision: 'fix' });
    expect(findings).toContain('type error in src/a.ts');
  });
  test('an unclean checkout is a fix', () => {
    expect(verdict({ snapshot: { sha: 'a', clean: false, problems: 'docs/plans/x.md committed' } }).output).toMatchObject({ decision: 'fix' });
  });
  test('fixes that could not move to their pull requests are a fix', () => {
    expect(verdict({ place: { status: 'failed', findings: 'pull request one fails its checks' } }).output).toMatchObject({ decision: 'fix' });
  });
  test('a stack whose pull requests cannot be told apart is a remark, and the change is delivered', () => {
    const { output, artifacts } = verdict({ place: { status: 'blocked', findings: 'cannot be told apart' } });
    expect(output).toMatchObject({ decision: 'accept', summary: 'Validated, with open remarks.' });
    expect(remarks(artifacts)[0]).toContain('cannot be told apart');
  });
  test('a fix of what a gate refused that could not move to its pull request is fixed again, not delivered', () => {
    const artifacts = join(scratch(), 'artifacts');
    writeJson(join(artifacts, 'check', 'state.json'), { phase: 'validate', fix_origin: 'gate' });
    expect(verdict({ place: { status: 'blocked', findings: 'cannot be told apart' } }, undefined, artifacts).output).toMatchObject({ decision: 'fix' });
  });
  test('an unmet requirement is a fix', () => {
    expect(verdict({ requirements: { items: [{ id: 'R1', status: 'not-met', evidence: 'no reset' }] } }).output).toMatchObject({ decision: 'fix' });
  });
  test('a requirement that could not be shown met is a remark', () => {
    const { output, artifacts } = verdict({ requirements: { items: [{ id: 'R1', status: 'met', evidence: 'x' }, { id: 'R2', status: 'unclear', evidence: 'no test' }] } }, '- R1. a\n- R2. b\n');
    expect(output).toMatchObject({ decision: 'accept' });
    expect(remarks(artifacts)).toEqual(['Requirement R2 could not be shown met: no test']);
  });
  test('past the fixes the check_rounds setting allows, what is unfixed is delivered as a remark', () => {
    const { output, artifacts } = verdict({ integrate: { passed: false, log: '' }, fixes_left: false });
    expect(output).toMatchObject({ decision: 'accept' });
    expect(remarks(artifacts)).toEqual([
      'The requirements check and blind QA did not run, since the project checks failed or the checkout was not clean.',
      expect.stringContaining('(no fix of the final check was left for it)'),
    ]);
  });
  test('an unclean checkout or committed planning documents are never delivered, even past the fixes', () => {
    const { output, artifacts } = verdict({ snapshot: { sha: 'a', clean: false, problems: 'Planning documents are committed and must not be: docs/plans/x.md.' }, fixes_left: false });
    expect(output).toMatchObject({ decision: 'stop', summary: expect.stringContaining('docs/plans/x.md') });
    expect(remarks(artifacts)).toEqual([]);
  });
  test('what the reviewer found unrequested or off the plan is a remark', () => {
    const { output, artifacts } = verdict({ requirements: { ...met, unrequested: ['adds a telemetry call'], deviations: ['keeps the old store'] } });
    expect(output).toMatchObject({ decision: 'accept', summary: 'Validated, with open remarks.' });
    expect(remarks(artifacts)).toEqual(['The change does what no requirement asks: adds a telemetry call', 'The change departs from the plan: keeps the old store']);
  });
});

describe('validation gates for UI changes', () => {
  test('QA that failed a scenario is a fix', () => {
    expect(verdict({ ui: true, qa: { ran: true, passed: false, report: 'r', problem: 'failed' } }).output).toMatchObject({ decision: 'fix' });
  });
  test('QA with no app configured, no tool, or no scenario is a remark, not a stop', () => {
    for (const qa of [null, { ran: false, passed: false, report: '', problem: 'not-configured' }, { ran: false, passed: false, report: 'no browser', problem: 'tool-missing' }, { ran: false, passed: false, report: '', problem: 'no-scenarios' }]) {
      const { output, artifacts } = verdict({ ui: true, qa });
      expect(output).toMatchObject({ decision: 'accept' });
      expect(remarks(artifacts)).toHaveLength(1);
    }
  });
  test('passed QA is accepted', () => {
    expect(verdict({ ui: true, qa: qaPassed }).output).toMatchObject({ decision: 'accept', summary: 'Validated.' });
  });
  test('QA that could carry out no scenario runs once more, then is a remark, never a fix of the code', () => {
    const environment = { ran: false, passed: false, report: 'qa/report.md', problem: 'environment' };
    const first = verdict({ ui: true, qa: environment });
    expect(first.output).toMatchObject({ decision: 'revalidate', summary: expect.stringContaining('could not carry out any scenario') });
    expect(existsSync(join(first.artifacts, 'check', 'saved.json'))).toBe(false);
    const again = verdict({ ui: true, qa: environment, retried: 'f1' });
    expect(again.output).toMatchObject({ decision: 'accept', summary: 'Validated, with open remarks.' });
    expect(remarks(again.artifacts)).toEqual([expect.stringContaining('It ran again with its apps and data made again')]);
    // Kept, so a redelivery of the same code takes it instead of running QA a third time.
    expect(existsSync(join(again.artifacts, 'check', 'saved.json'))).toBe(true);
  });
  test('an unmet requirement is fixed before QA that could not run is tried again', () => {
    const qa = { ran: false, passed: false, report: 'r', problem: 'environment' };
    expect(verdict({ ui: true, qa, requirements: { items: [{ id: 'R1', status: 'not-met', evidence: 'no reset' }] } }).output).toMatchObject({ decision: 'fix' });
  });
});

describe('requirements coverage', () => {
  test('a check that did not report, returned nothing, or could not judge most is run again', () => {
    expect(verdict({ requirements: null }).output).toMatchObject({ decision: 'revalidate' });
    expect(verdict({ requirements: { items: [] } }).output).toMatchObject({ decision: 'revalidate' });
    const items = [{ id: 'R1', status: 'met', evidence: 'x' }, { id: 'R2', status: 'unclear', evidence: '' }, { id: 'R3', status: 'unclear', evidence: '' }];
    expect(verdict({ requirements: { items } }, '- R1. a\n- R2. b\n- R3. c\n').output).toMatchObject({ decision: 'revalidate' });
  });
  test('a check that ran twice without judging leaves a remark and the change is delivered', () => {
    const { output, artifacts } = verdict({ requirements: null, retried: 'f1' });
    expect(output).toMatchObject({ decision: 'accept' });
    expect(remarks(artifacts)[0]).toContain('It ran again and still did not judge them all.');
  });
  test('an unmet requirement is fixed even when the check skipped another', () => {
    const { output, findings } = verdict({ requirements: { items: [{ id: 'R1', status: 'not-met', evidence: 'no reset' }] } }, '- R1. a\n- R2. b\n');
    expect(output).toMatchObject({ decision: 'fix' });
    expect(findings).toContain('Requirement R1 is not met: no reset');
    expect(findings).toContain('skipped R2');
  });
  test('acceptance examples written as the planner writes them are required', () => {
    const doc = '- R1. Resets.\n\n- AE1 (R1). Given defaults, when Reset ...\n### AE2: copy\n';
    const items = [{ id: 'R1', status: 'met', evidence: 'x' }, { id: 'AE1', status: 'met', evidence: 'x' }];
    expect(verdict({ requirements: { items } }, doc).output).toMatchObject({ decision: 'revalidate', summary: expect.stringContaining('AE2') });
  });
  test('a requirement dropped from the working document is still required', () => {
    const artifacts = join(scratch(), 'artifacts');
    mkdirSync(join(artifacts, 'plan'), { recursive: true });
    writeFileSync(join(artifacts, 'plan', 'approved-doc.md'), '- R1. a\n- R2. b\n');
    writeFileSync(join(artifacts, 'doc.md'), '- R1. a\n');
    const inputs = { integrate: JSON.stringify({ passed: true, log: '' }), snapshot: JSON.stringify({ sha: 'a', clean: true, problems: '' }), place: 'null', requirements: JSON.stringify(met), qa: 'null', ui: 'false', fixes_left: 'true', retried: '', fingerprint: '', saved: '' };
    expect(runScript('engineer-check/scripts/verdict.ts', inputs, { artifacts }).output).toMatchObject({ decision: 'revalidate', summary: expect.stringContaining('R2') });
  });
  test('a condition of approval an earlier pack wrote must be shown met; an AC line elsewhere is none', () => {
    const doc = '- R1. Resets.\n\n## Verification\n\n- AC7. A contract line\n\n## Conditions of approval\n\n- AC1. Settle M1 in the code\n';
    const items = [{ id: 'R1', status: 'met', evidence: 'x' }, { id: 'AC1', status: 'unclear', evidence: 'no test shows it' }];
    const { output, findings } = verdict({ requirements: { items } }, doc);
    expect(output).toMatchObject({ decision: 'fix' });
    expect(findings).toContain('Condition of approval AC1 is not shown met');
  });
});

describe('a validation of the same code', () => {
  test('one whose blind QA could not run on this machine is not saved', () => {
    for (const problem of ['tool-missing', 'app-failed', 'incomplete']) {
      const { artifacts } = verdict({ ui: true, qa: { ran: false, passed: false, report: 'r', problem } });
      expect(existsSync(join(artifacts, 'check', 'saved.json'))).toBe(false);
    }
  });
  test('a fresh, clean one is saved for a later round, and a taken one goes through the same gates', () => {
    const { artifacts } = verdict();
    const saved = JSON.parse(readFileSync(join(artifacts, 'check', 'saved.json'), 'utf8'));
    expect(saved).toMatchObject({ fingerprint: 'f1', outputs: { requirements: met, qa: null } });
    const taken = JSON.stringify({ requirements: { items: [{ id: 'R1', status: 'not-met', evidence: 'x' }] }, qa: null });
    expect(verdict({ requirements: null, saved: taken }).output).toMatchObject({ decision: 'fix' });
  });
  test('a taken one that must run again is dropped, so the next round runs it', () => {
    const { artifacts } = verdict();
    const taken = JSON.stringify({ requirements: { items: [] }, qa: null });
    expect(verdict({ requirements: null, saved: taken }, undefined, artifacts).output).toMatchObject({ decision: 'revalidate' });
    expect(existsSync(join(artifacts, 'check', 'saved.json'))).toBe(false);
  });
});

describe('the steps of the final check', () => {
  function setup() {
    const dir = scratch();
    execFileSync('git', ['init', '-q'], { cwd: dir });
    writeFileSync(join(dir, '.git', 'info', 'exclude'), 'artifacts/\n');
    execFileSync('git', ['-c', 'user.email=t@example.com', '-c', 'user.name=t', 'commit', '-q', '--allow-empty', '-m', 'init'], { cwd: dir });
    return join(dir, 'artifacts');
  }
  const git = (artifacts: string, ...args: string[]) => execFileSync('git', ['-c', 'user.email=t@example.com', '-c', 'user.name=t', ...args], { cwd: join(artifacts, '..'), encoding: 'utf8' }).trim();
  const commit = (artifacts: string, name: string) => {
    writeFileSync(join(artifacts, '..', `${name}.txt`), name);
    git(artifacts, 'add', `${name}.txt`);
    git(artifacts, 'commit', '-q', '-m', name);
  };
  const state = (artifacts: string) => JSON.parse(readFileSync(join(artifacts, 'check', 'state.json'), 'utf8'));
  /** What delivery records when a gate refuses the push: the code tree it refused. */
  const gateRefuses = (artifacts: string, refusal = '/a/ship/refusal-1.md') => {
    const file = join(artifacts, 'ship', 'refused.json');
    mkdirSync(join(artifacts, 'ship'), { recursive: true });
    const earlier = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : [];
    writeFileSync(file, JSON.stringify([...earlier, { tree: git(artifacts, 'rev-parse', 'HEAD^{tree}'), refusal }]));
  };
  const pick = (artifacts: string, rounds = '3') => runScript('engineer-check/scripts/pick.ts', { check_rounds: rounds, integration_command: 'pnpm knip' }, { artifacts, cwd: join(artifacts, '..') }).output;
  function record(artifacts: string, phase: string, results: Record<string, unknown> = {}, rounds = '3') {
    const inputs: Record<string, string> = { phase, check_rounds: rounds, review_rounds: '5', verdict: 'null', shipped: 'null', fixed: 'null', review_fixed: 'null', reviewed: 'null', checked: 'null' };
    for (const [name, value] of Object.entries(results)) inputs[name] = typeof value === 'string' ? value : JSON.stringify(value);
    return runScript('engineer-check/scripts/record.ts', inputs, { artifacts, cwd: join(artifacts, '..') }).output;
  }
  const accept = { decision: 'accept', findings: '', summary: 'Validated.' };
  const ready = (fields: Record<string, unknown> = {}) => ({ status: 'ready', pr_urls: ['https://github.com/o/r/pull/1'], moved: false, problem: '', note: '', residuals: '', ...fields });
  const result = (artifacts: string) => runScript('engineer-check/scripts/result.ts', { summary: 's' }, { artifacts }).output;
  function review(artifacts: string, blocking: number) {
    const list = join(artifacts, `list-${Math.random().toString(36).slice(2)}.json`);
    writeFileSync(list, JSON.stringify(Array.from({ length: blocking }, (_, i) => ({ id: `g-${i}`, severity: 'major', title: `Problem ${i}` }))));
    return { complete: true, clean: blocking === 0, blocking, minor: 0, report: `${list}.md`, list, serious: '[]', round: 1, last: false };
  }

  test('an accepted change delivered ready ends published, as pr-ready', () => {
    const artifacts = setup();
    expect(pick(artifacts)).toMatchObject({ finished: false, phase: 'validate', fixes_left: true, retried: '', fix_moves: 'null' });
    expect(record(artifacts, 'validate', { verdict: accept, shipped: ready() })).toEqual({ finished: true });
    expect(pick(artifacts)).toMatchObject({ finished: true, phase: 'done' });
    expect(result(artifacts)).toEqual({ status: 'pr-ready', pr_urls: ['https://github.com/o/r/pull/1'], remarks: 0, reason: '', summary: 's' });
  });

  test('pull requests the open remarks could not be written into are named in the summary', () => {
    const artifacts = setup();
    pick(artifacts);
    record(artifacts, 'validate', { verdict: accept, shipped: ready() });
    const unsynced = JSON.stringify(['https://github.com/o/r/pull/1: HTTP 502']);
    expect(runScript('engineer-check/scripts/result.ts', { summary: 's', unsynced }, { artifacts }).output).toMatchObject({
      summary: 's\n\nThe open remarks could not be written into https://github.com/o/r/pull/1: HTTP 502. They are in remarks.md.',
    });
  });

  test("what delivery left unanswered becomes remarks, and the result is pr-with-remarks", () => {
    const artifacts = setup();
    pick(artifacts);
    record(artifacts, 'validate', { verdict: accept, shipped: ready({ residuals: 'Copilot did not answer' }) });
    expect(remarks(artifacts)).toEqual(['Copilot did not answer']);
    expect(result(artifacts)).toMatchObject({ status: 'pr-with-remarks', remarks: 1 });
  });

  test('what a delivery that changed the code left unanswered stays a remark, though another delivery follows', () => {
    const artifacts = setup();
    pick(artifacts);
    record(artifacts, 'validate', { verdict: accept, shipped: ready({ moved: true, note: 'fixed lint', residuals: 'Codex did not answer' }) });
    expect(state(artifacts)).toMatchObject({ phase: 'validate', deliveries: 1 });
    pick(artifacts);
    record(artifacts, 'validate', { verdict: accept, shipped: ready() });
    expect(remarks(artifacts)).toEqual(['Codex did not answer']);
  });

  test('a push a gate refused is fixed apart from check_rounds and published again; past two fixes the run is not published', () => {
    const artifacts = setup();
    const refusal = join(artifacts, 'ship', 'refusal-1.md');
    mkdirSync(join(artifacts, 'ship'), { recursive: true });
    writeFileSync(refusal, 'src/a.ts:3 comment retells the code');
    const refused = { ...ready(), status: 'refused', pr_urls: [], problem: refusal, note: 'pre-push hook' };
    pick(artifacts, '1');
    gateRefuses(artifacts, refusal);
    record(artifacts, 'validate', { verdict: accept, shipped: refused }, '1');
    const first = state(artifacts);
    expect(first).toMatchObject({ phase: 'fix', gate_fixes: 1, fix_origin: 'gate' });
    expect(readFileSync(first.findings, 'utf8')).toContain(`It is in ${refusal}`);
    for (const round of [1, 2]) {
      pick(artifacts, '1');
      commit(artifacts, `gate-fix-${round}`);
      record(artifacts, 'fix', { fixed: { status: 'complete', summary: 'fixed', blocker: '', moves: [] } }, '1');
      expect(state(artifacts)).toMatchObject({ phase: 'review', fixes: 0, loop: { key: `gate-fixes-${round}` } });
      // The review loop over the fix ends clean, and the change is validated and pushed again.
      writeJson(join(artifacts, 'check', 'state.json'), { ...state(artifacts), phase: 'validate', loop: { ...state(artifacts).loop, phase: 'done' } });
      expect(pick(artifacts, '1')).toMatchObject({ phase: 'validate', fixes_left: true });
      gateRefuses(artifacts, refusal);
    record(artifacts, 'validate', { verdict: accept, shipped: refused }, '1');
    }
    expect(state(artifacts)).toMatchObject({ phase: 'done', outcome: 'not-published', gate_fixes: 2 });
    expect(result(artifacts)).toMatchObject({ status: 'not-published', pr_urls: [], reason: expect.stringContaining('refused the push again after 2 fixes') });
  });

  test('the same code a gate refused is never pushed again: a fix that changed nothing ends the run', () => {
    for (const fixed of [{ status: 'complete', summary: 'every finding judged wrong, Codex agrees', blocker: '', moves: [] }, { status: 'blocked', summary: '', blocker: 'cannot be fixed', moves: [] }]) {
      const artifacts = setup();
      pick(artifacts);
      gateRefuses(artifacts);
      record(artifacts, 'validate', { verdict: accept, shipped: { ...ready(), status: 'refused', pr_urls: [], problem: '/a/ship/refusal-1.md' } });
      pick(artifacts);
      record(artifacts, 'fix', { fixed });
      expect(state(artifacts)).toMatchObject({ phase: 'done', outcome: 'not-published', fixes: 0 });
      expect(result(artifacts)).toMatchObject({ status: 'not-published', reason: expect.stringContaining('left the code as the gate refused it') });
    }
  });

  test('code any earlier refusal named is never pushed again, also when a later fix goes back to it', () => {
    const artifacts = setup();
    const refused = { ...ready(), status: 'refused', pr_urls: [], problem: '/a/ship/refusal-1.md' };
    const fix = { fixed: { status: 'complete', summary: 'fixed', blocker: '', moves: [] } };
    pick(artifacts);
    gateRefuses(artifacts);
    record(artifacts, 'validate', { verdict: accept, shipped: refused });
    pick(artifacts);
    commit(artifacts, 'b');
    record(artifacts, 'fix', fix);
    writeJson(join(artifacts, 'check', 'state.json'), { ...state(artifacts), phase: 'validate', loop: { ...state(artifacts).loop, phase: 'done' } });
    pick(artifacts);
    gateRefuses(artifacts);
    record(artifacts, 'validate', { verdict: accept, shipped: refused });
    pick(artifacts);
    git(artifacts, 'revert', '--no-edit', 'HEAD');
    record(artifacts, 'fix', fix);
    expect(state(artifacts)).toMatchObject({ phase: 'review' });
    writeJson(join(artifacts, 'check', 'state.json'), { ...state(artifacts), phase: 'review', loop: { ...state(artifacts).loop, phase: 'done' } });
    pick(artifacts);
    record(artifacts, 'review', { reviewed: review(artifacts, 0) });
    expect(state(artifacts)).toMatchObject({ phase: 'done', outcome: 'not-published' });
  });

  test('a validation that judged nothing runs again once per fingerprint: changed code, documents or settings get their own', () => {
    const environment = { ran: false, passed: false, report: 'r', problem: 'environment' };
    expect(verdict({ ui: true, qa: environment, retried: 'f0' }).output).toMatchObject({ decision: 'revalidate', fingerprint: 'f1' });
    expect(verdict({ ui: true, qa: environment, retried: 'f1' }).output).toMatchObject({ decision: 'accept' });
    const artifacts = setup();
    pick(artifacts);
    record(artifacts, 'validate', { verdict: { decision: 'revalidate', findings: '', summary: 'QA could not start', fingerprint: 'f1' } });
    expect(pick(artifacts)).toMatchObject({ retried: 'f1' });
  });

  test('a delivery that could not publish fails', () => {
    const artifacts = setup();
    pick(artifacts);
    record(artifacts, 'validate', { verdict: accept, shipped: { ...ready(), status: 'failed', note: 'push refused' } });
    expect(result(artifacts)).toMatchObject({ status: 'failed', reason: 'Delivery failed. push refused' });
    const closed = setup();
    pick(closed);
    record(closed, 'validate', { verdict: accept, shipped: { ...ready(), status: 'failed', problem: 'Delivery check: a is closed, not open.' } });
    expect(result(closed)).toMatchObject({ status: 'failed', reason: 'Delivery failed. Delivery check: a is closed, not open.' });
  });

  test('a fix of validation findings gets a review loop over its commits, then the change is validated again', () => {
    const artifacts = setup();
    pick(artifacts);
    record(artifacts, 'validate', { verdict: { decision: 'fix', findings: join(artifacts, 'findings.md'), summary: 'R1 not met' } });
    const base = git(artifacts, 'rev-parse', 'HEAD');
    expect(pick(artifacts)).toMatchObject({ phase: 'fix', findings: join(artifacts, 'findings.md') });
    commit(artifacts, 'fix');
    record(artifacts, 'fix', { fixed: { status: 'complete', summary: '', blocker: '', moves: [{ commit: 'abc', into: 'def' }] }, checked: { passed: true, log: '' } });
    const round = pick(artifacts);
    expect(round).toMatchObject({ phase: 'review', task: 'check-fixes-1', start: base, profile: 'comprehensive', fix_moves: JSON.stringify({ moves: [{ commit: 'abc', into: 'def' }] }) });
    expect(String(round?.scope)).toContain(`git diff ${base} HEAD`);
    record(artifacts, 'review', { reviewed: review(artifacts, 1) });
    expect(pick(artifacts)).toMatchObject({ phase: 'review-fix', task: 'check-fixes-1' });
    commit(artifacts, 'review-fix');
    record(artifacts, 'review-fix', { review_fixed: { status: 'fixed', summary: '', prose_only: false, widened: false, code: 0, repeated: [], moves: [] }, checked: { passed: true, log: '' } });
    expect(pick(artifacts)).toMatchObject({ phase: 'review', profile: 'final' });
    record(artifacts, 'review', { reviewed: review(artifacts, 0) });
    expect(pick(artifacts)).toMatchObject({ phase: 'validate', fixes_left: true });
    // The placement that ran with this validation took the moves.
    record(artifacts, 'validate', { verdict: accept, shipped: ready() });
    expect(state(artifacts)).toMatchObject({ fix_moves: null, fixes: 1, outcome: 'published' });
  });

  test('a fix that changed no code goes straight to a last validation, with no fix left after it', () => {
    const artifacts = setup();
    pick(artifacts);
    record(artifacts, 'validate', { verdict: { decision: 'fix', findings: '/f.md', summary: '' } });
    pick(artifacts);
    record(artifacts, 'fix', { fixed: { status: 'complete', summary: 'already fine', blocker: '', moves: [] } });
    expect(pick(artifacts)).toMatchObject({ phase: 'validate', fixes_left: false });
  });

  test('a fix that did not complete is undone and tried once more; then it is a remark and fixes run out', () => {
    const artifacts = setup();
    pick(artifacts);
    record(artifacts, 'validate', { verdict: { decision: 'fix', findings: '/f.md', summary: '' } });
    pick(artifacts);
    const base = git(artifacts, 'rev-parse', 'HEAD');
    commit(artifacts, 'half');
    // A file it created and never staged goes too: it must not reach the next attempt or the pull request.
    writeFileSync(join(artifacts, '..', 'scratch.txt'), 'half');
    record(artifacts, 'fix', { fixed: { status: 'failed', summary: '', blocker: 'tests would not run', moves: [] } });
    expect(git(artifacts, 'rev-parse', 'HEAD')).toBe(base);
    expect(existsSync(join(artifacts, '..', 'scratch.txt'))).toBe(false);
    expect(pick(artifacts)).toMatchObject({ phase: 'fix' });
    commit(artifacts, 'half-again');
    record(artifacts, 'fix', { fixed: { status: 'failed', summary: '', blocker: 'R2 contradicts R4', moves: [] } });
    expect(git(artifacts, 'rev-parse', 'HEAD')).toBe(base);
    expect(remarks(artifacts)[0]).toContain('R2 contradicts R4');
    expect(pick(artifacts)).toMatchObject({ phase: 'validate', fixes_left: false });
  });

  test('a fix that found its findings cannot be settled is not tried again', () => {
    const artifacts = setup();
    pick(artifacts);
    record(artifacts, 'validate', { verdict: { decision: 'fix', findings: '/f.md', summary: '' } });
    pick(artifacts);
    record(artifacts, 'fix', { fixed: { status: 'blocked', summary: '', blocker: 'R2 contradicts R4', moves: [] } });
    expect(remarks(artifacts)[0]).toContain('R2 contradicts R4');
    expect(pick(artifacts)).toMatchObject({ phase: 'validate', fixes_left: false });
  });

  test('a check that could not judge runs again once', () => {
    const artifacts = setup();
    expect(pick(artifacts)).toMatchObject({ phase: 'validate', retried: '' });
    record(artifacts, 'validate', { verdict: { decision: 'revalidate', findings: '', summary: '', fingerprint: 'f1' } });
    expect(pick(artifacts)).toMatchObject({ phase: 'validate', retried: 'f1' });
  });

  test('code that delivery changed is validated again, up to three deliveries, then shipped with a remark', () => {
    const artifacts = setup();
    for (let delivery = 1; delivery <= 2; delivery += 1) {
      pick(artifacts);
      expect(record(artifacts, 'validate', { verdict: accept, shipped: ready({ moved: true, note: 'babysitting fixed lint' }) })).toEqual({ finished: false });
    }
    pick(artifacts);
    record(artifacts, 'validate', { verdict: accept, shipped: ready({ moved: true, note: 'babysitting fixed lint' }) });
    expect(state(artifacts)).toMatchObject({ phase: 'done', outcome: 'published', deliveries: 2 });
    expect(remarks(artifacts)[0]).toContain('Delivery changed the code after the last of 3 validations');
  });

  test('a test CI found broken in a lower pull request is fixed there while fixes are left, else a remark', () => {
    const artifacts = setup();
    pick(artifacts);
    // Babysitting names the tests, how they ran and the head in residuals, as the ship result passes them on.
    record(artifacts, 'validate', { verdict: accept, shipped: ready({ status: 'regression', residuals: 'test x fails on b (head abc123) and on a' }) });
    const fixing = pick(artifacts);
    expect(fixing).toMatchObject({ phase: 'fix' });
    expect(readFileSync(String(fixing?.findings), 'utf8')).toContain('test x fails on b (head abc123) and on a');

    const last = setup();
    writeJson(join(last, 'check', 'state.json'), { fixes: 3 });
    pick(last);
    record(last, 'validate', { verdict: accept, shipped: ready({ status: 'regression', residuals: 'test x fails on b' }) });
    expect(state(last)).toMatchObject({ phase: 'done', outcome: 'published' });
    expect(remarks(last)[0]).toContain('no fix of the final check was left for them: test x fails on b');
  });

  test('red CI that is not this change\'s is a remark, and the change is delivered', () => {
    const artifacts = setup();
    pick(artifacts);
    record(artifacts, 'validate', { verdict: accept, shipped: ready({ status: 'needs-human', residuals: 'test y fails on the base too' }) });
    expect(result(artifacts)).toMatchObject({ status: 'pr-with-remarks', remarks: 2 });
    expect(remarks(artifacts)).toEqual(['test y fails on the base too', expect.stringContaining('CI red in tests that are not')]);
  });

  test('a delivery GitHub does not confirm is delivered once more, then its problem is a remark', () => {
    const artifacts = setup();
    const problem = ready({ status: 'needs-human', problem: 'Delivery check: a is a draft.' });
    pick(artifacts);
    record(artifacts, 'validate', { verdict: accept, shipped: problem });
    expect(pick(artifacts)).toMatchObject({ phase: 'validate' });
    record(artifacts, 'validate', { verdict: accept, shipped: problem });
    expect(state(artifacts)).toMatchObject({ phase: 'done', outcome: 'published', redelivered: true });
    expect(remarks(artifacts)).toContain('Delivery check: a is a draft.');
  });

  test('code a delivery changed is validated again even when CI then stayed red for another reason', () => {
    const artifacts = setup();
    pick(artifacts);
    record(artifacts, 'validate', { verdict: accept, shipped: ready({ status: 'needs-human', moved: true, residuals: 'test y fails on the base too' }) });
    expect(state(artifacts)).toMatchObject({ phase: 'validate', deliveries: 1 });
  });

  test('a replayed iteration is applied once', () => {
    const artifacts = setup();
    pick(artifacts);
    writeJson(join(artifacts, 'check', 'state.json'), { ...state(artifacts), fixes: 0 });
    record(artifacts, 'validate', { verdict: { decision: 'fix', findings: '/f.md', summary: '' } });
    record(artifacts, 'validate', { verdict: { decision: 'fix', findings: '/f.md', summary: '' } });
    expect(state(artifacts)).toMatchObject({ phase: 'fix', applied: [expect.any(String)] });
  });

  test("pick's output has every field its output_format requires", () => {
    const artifacts = setup();
    writeJson(join(artifacts, 'check', 'state.json'), {});
    const picked = pick(artifacts);
    const node = readFileSync(join(import.meta.dir, '..', 'workflows', 'engineer-check', 'engineer-check.yaml'), 'utf8').split('- id: next')[1] ?? '';
    const required = /required: \[([^\]]+)\]/.exec(node)?.[1].split(',').map(name => name.trim()) ?? [];
    expect(Object.keys(picked ?? {}).sort()).toEqual(required.sort());
  });
});
