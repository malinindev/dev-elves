import { describe, expect, test } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { runScript, scratch, writeJson } from './helpers.ts';

type State = {
  units: { id: string; status: string; rounds: number; consults: number; mode: string; findings: string; guidance: string }[];
  blocked: string;
  token: string;
  applied: string[];
  carried: { unit: string; id: string; title: string; file: string; report: string }[];
  last_done?: string;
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
  const inputs: Record<string, string> = { unit, review_rounds: '3', implemented: 'null', consulted: 'null', consulted_rounds: 'null', checked: 'null', reviewed: 'null', fix_checked: 'null' };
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

  const serious = JSON.stringify([{ id: 'grounding-1', title: 'Null check missing' }, { id: 'adversarial-1', title: 'Race on save' }]);
  const flawed = { complete: true, clean: false, report: '/r/findings.md', serious };

  test('review findings send the unit back for a fix round, and the fix gets a check, not a full review', () => {
    const artifacts = setup();
    expect(pick(artifacts)).toMatchObject({ since: '' });
    record(artifacts, 'U1', { implemented: complete, reviewed: flawed });
    const next = pick(artifacts);
    expect(next).toMatchObject({ unit: 'U1', mode: 'fix', round: 2, review: '/r/findings.md', serious });
    expect(String(next?.since)).toMatch(/^[0-9a-f]{40}$/);
    expect(String(next?.findings)).toContain('/r/findings.md');
  });

  test('a check that settles every serious finding ends the unit', () => {
    const artifacts = setup();
    pick(artifacts);
    record(artifacts, 'U1', { implemented: complete, reviewed: flawed });
    pick(artifacts);
    const settled = { resolved: [{ id: 'grounding-1', status: 'fixed', evidence: 'guard added' }, { id: 'adversarial-1', status: 'justified', evidence: 'saves are serialized' }], findings: [] };
    expect(record(artifacts, 'U1', { implemented: complete, fix_checked: settled })).toMatchObject({ done: 1 });
    expect(state(artifacts).units[0]).toMatchObject({ status: 'done', review: '' });
  });

  test('a check that leaves a finding open or finds a new one is another round from its own report', () => {
    const artifacts = setup();
    pick(artifacts);
    record(artifacts, 'U1', { implemented: complete, reviewed: flawed });
    pick(artifacts);
    const partial = { resolved: [{ id: 'grounding-1', status: 'fixed', evidence: 'ok' }], findings: [{ severity: 'critical', issue: 'The guard swallows errors', fix: 'rethrow' }] };
    record(artifacts, 'U1', { implemented: complete, fix_checked: partial });
    const next = pick(artifacts);
    expect(next).toMatchObject({ mode: 'fix', round: 3 });
    expect(JSON.parse(String(next?.serious))).toEqual([{ id: 'adversarial-1', title: 'Race on save' }, { id: 'C2-1', title: 'The guard swallows errors' }]);
    expect(readFileSync(String(next?.review), 'utf8')).toContain('CRITICAL C2-1');
  });

  test('failing project checks after a fix keep the review findings', () => {
    const artifacts = setup();
    pick(artifacts);
    record(artifacts, 'U1', { implemented: complete, reviewed: flawed });
    pick(artifacts);
    record(artifacts, 'U1', { implemented: complete, checked: { ran: true, passed: false, log: '/c/verify.log' } });
    const next = String(pick(artifacts)?.findings);
    expect(next).toContain('/c/verify.log');
    expect(next).toContain('/r/findings.md');
  });

  test('an incomplete review is no base for a check: the next review is a full one', () => {
    const artifacts = setup();
    pick(artifacts);
    record(artifacts, 'U1', { implemented: complete, reviewed: { complete: false, clean: false, report: '/r/partial.md', serious: '[]' } });
    expect(pick(artifacts)).toMatchObject({ mode: 'fix', since: '' });
  });

  test('a review that could not complete costs no round; twice in a row stops the unit with that reason', () => {
    const artifacts = setup();
    pick(artifacts);
    record(artifacts, 'U1', { implemented: complete, reviewed: flawed });
    const failed = { complete: false, clean: false, report: '/r/partial.md', serious: '[]' };
    pick(artifacts);
    record(artifacts, 'U1', { implemented: complete, reviewed: failed });
    expect(state(artifacts).units[0]).toMatchObject({ status: 'pending', rounds: 1 });
    // The earlier findings still stand for the next fix.
    expect(String(pick(artifacts)?.findings)).toContain('/r/findings.md');
    record(artifacts, 'U1', { implemented: complete });
    expect(state(artifacts).units[0]).toMatchObject({ status: 'blocked', rounds: 1 });
    expect(state(artifacts).blocked).toContain('could not complete 2 times in a row');
  });

  test('a completed review in between resets the count of failed ones', () => {
    const artifacts = setup();
    const failed = { complete: false, clean: false, report: '/r/partial.md', serious: '[]' };
    pick(artifacts);
    record(artifacts, 'U1', { implemented: complete, reviewed: failed });
    pick(artifacts);
    record(artifacts, 'U1', { implemented: complete, reviewed: flawed });
    pick(artifacts);
    record(artifacts, 'U1', { implemented: complete });
    expect(state(artifacts).units[0]).toMatchObject({ status: 'pending', review_failures: 1 });
  });

  test('a serious finding about documentation only is carried to the final check, not held by the unit', () => {
    const artifacts = setup();
    pick(artifacts);
    const docs = JSON.stringify([{ id: 'adversarial-6', title: 'The guide describes the old events', file: 'apps/paperwork/docs/analytics.md' }]);
    record(artifacts, 'U1', { implemented: complete, reviewed: { complete: true, clean: false, report: '/r/findings.md', serious: docs } });
    expect(state(artifacts).units[0]).toMatchObject({ status: 'done' });
    expect(state(artifacts).carried).toEqual([{ unit: 'U1', id: 'adversarial-6', title: 'The guide describes the old events', file: 'apps/paperwork/docs/analytics.md', report: '/r/findings.md' }]);
    expect(readFileSync(join(artifacts, 'build', 'carried.md'), 'utf8')).toContain('adversarial-6 (U1)');
  });

  test('code findings still hold the unit, and a check of the fix carries a new documentation finding', () => {
    const artifacts = setup();
    pick(artifacts);
    const mixed = JSON.stringify([{ id: 'bugs-1', title: 'Null check missing', file: 'src/a.ts' }, { id: 'adversarial-6', title: 'Stale guide', file: 'docs/a.md' }]);
    record(artifacts, 'U1', { implemented: complete, reviewed: { complete: true, clean: false, report: '/r/findings.md', serious: mixed } });
    expect(JSON.parse(String(pick(artifacts)?.serious))).toEqual([{ id: 'bugs-1', title: 'Null check missing', file: 'src/a.ts' }]);
    const check = { resolved: [{ id: 'bugs-1', status: 'fixed', evidence: 'guard added' }], findings: [{ severity: 'major', issue: 'README names the old flag', fix: 'rename', file: 'README.md' }] };
    record(artifacts, 'U1', { implemented: complete, fix_checked: check });
    expect(state(artifacts).units[0]).toMatchObject({ status: 'done' });
    expect(state(artifacts).carried.map(f => f.id)).toEqual(['adversarial-6', 'C2-1']);
  });

  test('a check of the fix after failed project checks keeps the carried report, numbers its own and shows it to the fix', () => {
    const artifacts = setup();
    pick(artifacts);
    record(artifacts, 'U1', { implemented: complete, reviewed: flawed });
    pick(artifacts);
    const failing = { ran: true, passed: false, log: '/c/verify.log' };
    const docs = { resolved: [{ id: 'grounding-1', status: 'fixed', evidence: 'ok' }, { id: 'adversarial-1', status: 'fixed', evidence: 'ok' }], findings: [{ severity: 'major', issue: 'README names the old flag', fix: 'rename', file: 'README.md' }] };
    record(artifacts, 'U1', { implemented: complete, checked: failing, fix_checked: docs });
    const carriedReport = state(artifacts).carried[0]?.report ?? '';
    // The fix of the checks also sees the documentation finding it could settle cheaply.
    expect(pick(artifacts)?.review).toBe(carriedReport);
    const code = { resolved: [], findings: [{ severity: 'critical', issue: 'The guard swallows errors', fix: 'rethrow', file: 'src/a.ts' }] };
    record(artifacts, 'U1', { implemented: complete, checked: { ran: true, passed: true, log: '' }, fix_checked: code });
    expect(readFileSync(carriedReport, 'utf8')).toContain('C2-1');
    expect(JSON.parse(String(pick(artifacts)?.serious))).toEqual([{ id: 'C3-1', title: 'The guard swallows errors', file: 'src/a.ts' }]);
  });

  test('carried findings are written before the state, so an iteration interrupted between them is applied once', () => {
    const artifacts = setup();
    pick(artifacts);
    const docs = JSON.stringify([{ id: 'adversarial-6', title: 'Stale guide', file: 'docs/a.md' }]);
    const results = { implemented: complete, reviewed: { complete: true, clean: false, report: '/r/findings.md', serious: docs } };
    // The state cannot be written: the iteration stops after the carried list.
    mkdirSync(join(artifacts, 'build', 'state.json.tmp'));
    record(artifacts, 'U1', results);
    expect(readFileSync(join(artifacts, 'build', 'carried.md'), 'utf8')).toContain('adversarial-6 (U1)');
    expect(state(artifacts).carried).toEqual([]);
    rmSync(join(artifacts, 'build', 'state.json.tmp'), { recursive: true });
    record(artifacts, 'U1', results);
    expect(state(artifacts).carried.map(f => f.id)).toEqual(['adversarial-6']);
  });

  test('failed project checks are a fix round, and the review of the same code still counts', () => {
    const artifacts = setup();
    pick(artifacts);
    record(artifacts, 'U1', { implemented: complete, checked: { ran: true, passed: false, log: '/c/verify.log' }, reviewed: flawed });
    expect(state(artifacts).units[0]).toMatchObject({ mode: 'fix', checks: 1, rounds: 1 });
    const next = pick(artifacts);
    expect(String(next?.findings)).toContain('/c/verify.log');
    expect(String(next?.findings)).toContain('/r/findings.md');
    expect(next).toMatchObject({ serious });
  });

  test('a clean review does not end a unit whose checks fail: the fix of the checks gets a check', () => {
    const artifacts = setup();
    pick(artifacts);
    const failing = { ran: true, passed: false, log: '/c/verify.log' };
    record(artifacts, 'U1', { implemented: complete, checked: failing, reviewed: { complete: true, clean: true, report: '' } });
    expect(state(artifacts).units[0]).toMatchObject({ status: 'pending', mode: 'fix', checks: 1, rounds: 0 });
    const next = pick(artifacts);
    expect(String(next?.since)).toMatch(/^[0-9a-f]{40}$/);
    expect(next).toMatchObject({ review: '', serious: '[]' });
    record(artifacts, 'U1', { implemented: complete, checked: { ran: true, passed: true, log: '' }, fix_checked: { resolved: [], findings: [] } });
    expect(state(artifacts).units[0]).toMatchObject({ status: 'done' });
  });

  // Three rounds of a finding that stays open, the first a review and the others checks of the fix.
  const open = { resolved: [{ id: 'bugs-1', status: 'open', evidence: 'a retry still loses the scroll' }], findings: [] };
  function spendRounds(artifacts: string) {
    pick(artifacts);
    record(artifacts, 'U1', { implemented: complete, reviewed: { complete: true, clean: false, report: 'r', serious: JSON.stringify([{ id: 'bugs-1', title: 'Scroll lost' }]) } });
    for (let round = 2; round <= 3; round += 1) {
      pick(artifacts);
      record(artifacts, 'U1', { implemented: complete, fix_checked: open });
    }
  }
  const go = (guidance: string) => ({ decision: 'continue', guidance, spec_amendment: '' });

  test('a unit whose rounds ran out gets an independent decision, not a stop', () => {
    const artifacts = setup();
    spendRounds(artifacts);
    expect(state(artifacts)).toMatchObject({ blocked: '', units: [{ status: 'pending', mode: 'consult', rounds: 3 }, {}] });
    expect(pick(artifacts)).toMatchObject({ unit: 'U1', mode: 'consult', serious: JSON.stringify([{ id: 'bugs-1', title: 'Scroll lost' }]) });
  });

  test('a decision to go on gives exactly one more round, checked against the same findings, with its guidance', () => {
    const artifacts = setup();
    spendRounds(artifacts);
    pick(artifacts);
    record(artifacts, 'U1', { consulted_rounds: go('keep the request until the dataset caught up') });
    // The history the next decision reads: every round with its report and what stayed open, and the decision.
    const history = readFileSync(join(artifacts, 'build', 'U1-history.md'), 'utf8').split('\n');
    expect(history[0]).toBe('- Round 1: project checks not run; review, r; serious findings open: bugs-1');
    expect(history[2]).toContain('- Round 3: project checks not run; check of the fix, ');
    expect(history[2]).toContain('U1-fix-check-3.md; serious findings open: bugs-1');
    expect(history[3]).toBe('- Decision 1 (the rounds ran out): continue. keep the request until the dataset caught up');
    const next = pick(artifacts);
    expect(next).toMatchObject({ mode: 'fix', round: 4, guidance: 'keep the request until the dataset caught up' });
    expect(String(next?.since)).toMatch(/^[0-9a-f]{40}$/);
    expect(JSON.parse(String(next?.serious))).toEqual([{ id: 'bugs-1', title: 'Scroll lost' }]);
    record(artifacts, 'U1', { implemented: complete, fix_checked: open });
    expect(readFileSync(join(artifacts, 'build', 'U1-fix-check-4.md'), 'utf8')).toContain('OPEN bugs-1');
    // The round used the guidance; the next round needs a decision of its own.
    expect(pick(artifacts)).toMatchObject({ mode: 'consult', guidance: '', round: 5 });
  });

  test('the round a decision gave ends the unit when the check settles the findings', () => {
    const artifacts = setup();
    spendRounds(artifacts);
    pick(artifacts);
    record(artifacts, 'U1', { consulted_rounds: go('change the predicate') });
    pick(artifacts);
    record(artifacts, 'U1', { implemented: complete, checked: { ran: true, passed: true, log: '' }, fix_checked: { resolved: [{ id: 'bugs-1', status: 'fixed', evidence: 'one scroll' }], findings: [] } });
    expect(state(artifacts).units[0]).toMatchObject({ status: 'done', guidance: '' });
    expect(pick(artifacts)).toMatchObject({ unit: 'U2', mode: 'implement' });
  });

  test('past the decisions a unit gets, the next round still open stops the build', () => {
    const artifacts = setup();
    spendRounds(artifacts);
    for (let decision = 1; decision <= 4; decision += 1) {
      pick(artifacts);
      record(artifacts, 'U1', { consulted_rounds: go(`try ${decision}`) });
      pick(artifacts);
      record(artifacts, 'U1', { implemented: complete, fix_checked: open });
    }
    expect(state(artifacts).units[0]).toMatchObject({ status: 'blocked', rounds: 7, consults: 4 });
    expect(state(artifacts).blocked).toContain('U1: its rounds ran out (7 on review findings, 0 on failing project checks). Still open: review findings, ');
    expect(state(artifacts).blocked).toContain('U1-fix-check-7.md. No independent decision is left of the 4 a unit gets.');
    expect(pick(artifacts)).toMatchObject({ finished: true });
  });

  test('a decision to stop when the rounds ran out stops the build with its reason', () => {
    const artifacts = setup();
    spendRounds(artifacts);
    pick(artifacts);
    record(artifacts, 'U1', { consulted_rounds: { decision: 'stop', guidance: 'the findings contradict R3', spec_amendment: '' } });
    expect(state(artifacts).units[0]).toMatchObject({ status: 'blocked', consults: 1 });
    expect(state(artifacts).blocked).toContain('An independent reviewer stopped it: the findings contradict R3');
  });

  test('failing project checks run out the same way, and a stop names them as what is open', () => {
    const artifacts = setup();
    pick(artifacts);
    record(artifacts, 'U1', { implemented: complete, checked: { ran: true, passed: false, log: '/1.log' }, reviewed: { complete: true, clean: true, report: '' } });
    for (let round = 2; round <= 3; round += 1) {
      pick(artifacts);
      record(artifacts, 'U1', { implemented: complete, checked: { ran: true, passed: false, log: `/${round}.log` }, fix_checked: { resolved: [], findings: [] } });
    }
    expect(readFileSync(join(artifacts, 'build', 'U1-history.md'), 'utf8')).toContain('- Round 3: project checks failed, /3.log; check of the fix, ');
    expect(state(artifacts).units[0]).toMatchObject({ status: 'pending', mode: 'consult', rounds: 0, checks: 3 });
    expect(pick(artifacts)).toMatchObject({ mode: 'consult', serious: '[]', findings: "The project's checks failed after this unit. Read the log: /3.log" });
    record(artifacts, 'U1', { consulted_rounds: { decision: 'stop', guidance: 'the suite needs a database', spec_amendment: '' } });
    expect(state(artifacts).blocked).toBe("U1: its rounds ran out (0 on review findings, 3 on failing project checks). Still open: The project's checks failed after this unit. Read the log: /3.log. An independent reviewer stopped it: the suite needs a database");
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

  test('decisions on a stuck implementer and on rounds that ran out share one ceiling', () => {
    const artifacts = setup();
    pick(artifacts);
    for (let decision = 1; decision <= 2; decision += 1) {
      record(artifacts, 'U1', { implemented: { status: 'blocked', summary: '', blocker: `problem ${decision}`, spec_conflict: '' }, consulted: go(`way ${decision}`) });
      expect(pick(artifacts)).toMatchObject({ mode: 'retry', guidance: `way ${decision}`, can_consult: true });
    }
    record(artifacts, 'U1', { implemented: complete, reviewed: { complete: true, clean: false, report: 'r', serious: JSON.stringify([{ id: 'bugs-1', title: 'Scroll lost' }]) } });
    for (let round = 2; round <= 3; round += 1) {
      pick(artifacts);
      record(artifacts, 'U1', { implemented: complete, fix_checked: open });
    }
    pick(artifacts);
    record(artifacts, 'U1', { consulted_rounds: go('try 3') });
    pick(artifacts);
    record(artifacts, 'U1', { implemented: { status: 'blocked', summary: '', blocker: 'problem 4', spec_conflict: '' }, consulted: go('way 4') });
    expect(pick(artifacts)).toMatchObject({ mode: 'retry', can_consult: false });
    record(artifacts, 'U1', { implemented: { status: 'blocked', summary: '', blocker: '', spec_conflict: 'R2 needs an API that is missing' } });
    expect(state(artifacts).units[0]).toMatchObject({ status: 'blocked', consults: 4 });
    expect(state(artifacts).blocked).toBe('U1: R2 needs an API that is missing No independent decision is left of the 4 a unit gets.');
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

describe('a stack of pull requests', () => {
  const units = ['U1', 'U2', 'U3', 'U4'].map(id => ({ id, title: id, depends_on: [] }));
  const wide = 'pnpm knip && pnpm test:user-paths';
  const pickWith = (artifacts: string) => runScript('engineer-build/scripts/pick.ts', { integration_command: wide }, { artifacts, cwd: join(artifacts, '..') }).output;
  const finish = (artifacts: string, unit: string) => record(artifacts, unit, { implemented: complete, checked: { ran: true, passed: true, log: '' }, reviewed: { complete: true, clean: true, report: '' } });

  test("units are built a pull request at a time, and each one's last unit also passes the checks of the whole task", () => {
    const artifacts = setup(units);
    writeJson(join(artifacts, 'plan', 'slices.json'), [{ name: 'a', units: ['U1', 'U3'] }, { name: 'b', units: ['U2', 'U4'] }]);
    const order = [];
    for (let unit = 0; unit < 4; unit += 1) {
      const picked = pickWith(artifacts);
      order.push([picked?.unit, picked?.integration]);
      finish(artifacts, String(picked?.unit));
    }
    // The last pull request's end is the final check's.
    expect(order).toEqual([['U1', ''], ['U3', wide], ['U2', ''], ['U4', '']]);
  });

  test('a unit that ends a pull request keeps the checks of the whole task in every round until it is done', () => {
    const artifacts = setup(units.slice(0, 2));
    writeJson(join(artifacts, 'plan', 'slices.json'), [{ name: 'a', units: ['U1'] }, { name: 'b', units: ['U2'] }]);
    expect(pickWith(artifacts)).toMatchObject({ unit: 'U1', integration: wide });
    record(artifacts, 'U1', { implemented: complete, checked: { ran: true, passed: false, log: '/wide.log' }, reviewed: { complete: true, clean: true, report: '' } });
    expect(pickWith(artifacts)).toMatchObject({ unit: 'U1', mode: 'fix', integration: wide, findings: "The project's checks failed after this unit. Read the log: /wide.log" });
  });

  test('the unit done last is recorded for a continued run to reopen', () => {
    const artifacts = setup(units.slice(0, 2));
    writeJson(join(artifacts, 'plan', 'slices.json'), [{ name: 'a', units: ['U2'] }, { name: 'b', units: ['U1'] }]);
    for (const unit of ['U2', 'U1']) {
      expect(pickWith(artifacts)).toMatchObject({ unit });
      finish(artifacts, unit);
    }
    expect(state(artifacts)).toMatchObject({ last_done: 'U1' });
  });

  test('a unit already started goes on before a lower slice starts: a continued run picks up where it stopped', () => {
    const artifacts = setup(units.slice(0, 2));
    writeJson(join(artifacts, 'plan', 'slices.json'), [{ name: 'a', units: ['U2'] }, { name: 'b', units: ['U1'] }]);
    const saved = state(artifacts);
    writeJson(join(artifacts, 'build', 'state.json'), { ...saved, units: saved.units.map(u => (u.id === 'U1' ? { ...u, start_sha: 'abc', mode: 'retry' } : u)) });
    expect(pickWith(artifacts)).toMatchObject({ unit: 'U1', mode: 'retry' });
  });

  test('one pull request has no checks of the whole task in the build', () => {
    const artifacts = setup();
    writeJson(join(artifacts, 'plan', 'slices.json'), []);
    expect(pickWith(artifacts)).toMatchObject({ unit: 'U1', integration: '' });
    finish(artifacts, 'U1');
    expect(pickWith(artifacts)).toMatchObject({ unit: 'U2', integration: '' });
  });

  test('the build runs the fast checks between pull requests and both at the end of one', () => {
    const artifacts = join(scratch(), 'artifacts');
    const verify = (integration: string) => runScript('.shared/scripts/check-command.ts', { label: 'verify', command: integration, fallback: 'echo fast', first: 'echo fast' }, { artifacts }).output;
    expect(readFileSync(String(verify('')?.log), 'utf8').match(/fast|wide/g)).toEqual(['fast', 'fast']);
    expect(readFileSync(String(verify('echo wide')?.log), 'utf8').match(/fast|wide/g)).toEqual(['fast', 'fast', 'wide', 'wide']);
  });
});

describe('build loop edge cases', () => {
  test('a state an earlier pack version wrote gets the fields units have now', () => {
    const artifacts = setup();
    // As the pack before v0.8.0 wrote it: no review fields on a unit that never ran.
    const old = { id: 'U2', title: 'two', depends_on: ['U1'], status: 'pending', start_sha: null, rounds: 0, checks: 0, consults: 0, mode: 'implement', findings: '', guidance: '' };
    writeJson(join(artifacts, 'build', 'state.json'), { units: [{ ...old, id: 'U1', depends_on: [], status: 'done' }, old], blocked: '', token: '', applied: [] });
    const picked = pick(artifacts);
    // Archon checks every field the pick's output_format requires.
    const pickNode = readFileSync(join(import.meta.dir, '..', 'workflows', 'engineer-build', 'engineer-build.yaml'), 'utf8').split('- id: pick')[1] ?? '';
    const required = /required: \[([^\]]+)\]/.exec(pickNode)?.[1].split(',').map(name => name.trim()) ?? [];
    expect(required).toContain('review');
    expect(Object.keys(picked ?? {}).sort()).toEqual(required.sort());
    expect(picked).toMatchObject({ unit: 'U2', since: '', review: '', serious: '[]' });
  });

  test('a dependency cycle blocks the build instead of looping', () => {
    const artifacts = setup([{ id: 'U1', title: 'a', depends_on: ['U2'] }, { id: 'U2', title: 'b', depends_on: ['U1'] }]);
    expect(pick(artifacts)).toMatchObject({ finished: true });
    expect(state(artifacts).blocked).toContain('No unit can start');
    expect(record(artifacts, '', {})).toMatchObject({ finished: true });
  });
});

describe('fixes of earlier commits, and a build that changed nothing', () => {
  test("the implementer's moves are kept for the final check, by full commit, the latest move of a commit winning", () => {
    const artifacts = setup();
    const repo = join(artifacts, '..');
    const git = (...args: string[]) => execFileSync('git', ['-c', 'user.email=t@example.com', '-c', 'user.name=t', ...args], { cwd: repo, encoding: 'utf8' }).trim();
    const broke = git('rev-parse', 'HEAD');
    git('commit', '-q', '--allow-empty', '-m', 'fix');
    const fix = git('rev-parse', 'HEAD');
    pick(artifacts);
    const moving = (into: string) => JSON.stringify({ status: 'complete', summary: '', blocker: '', spec_conflict: '', moves: [{ commit: fix.slice(0, 10), into }] });
    record(artifacts, 'U1', { implemented: moving('nowhere'), reviewed: flawedReview });
    pick(artifacts);
    record(artifacts, 'U1', { implemented: moving(broke.slice(0, 10)), checked: { ran: true, passed: true, log: '' }, reviewed: { complete: true, clean: true, report: '' } });
    expect((state(artifacts) as State & { moves: unknown[] }).moves).toEqual([{ commit: fix, into: broke }]);
    expect(readFileSync(join(artifacts, 'build', 'U1-history.md'), 'utf8')).toContain('Moves for the final check');
  });

  test('code is simplified again unless an earlier build ended simplified and this one changed nothing', () => {
    const artifacts = setup();
    const status = () => runScript('engineer-build/scripts/status.ts', {}, { artifacts }).output;
    const result = (blocked: string) => runScript('engineer-build/scripts/result.ts', { blocked }, { artifacts }).output;
    // An earlier build that stopped before it simplified left no mark.
    expect(status()).toMatchObject({ changed: true });
    expect(result('U1 is blocked')).toMatchObject({ status: 'blocked' });
    expect(status()).toMatchObject({ changed: true });
    expect(result('')).toMatchObject({ status: 'done' });
    expect(status()).toMatchObject({ changed: false });
    // Changed code needs it again, also when the run that changed it stopped before its end.
    writeFileSync(join(artifacts, '..', 'changed.txt'), 'changed\n');
    execFileSync('git', ['add', 'changed.txt'], { cwd: join(artifacts, '..') });
    execFileSync('git', ['-c', 'user.email=t@example.com', '-c', 'user.name=t', 'commit', '-q', '-m', 'U1'], { cwd: join(artifacts, '..') });
    expect(status()).toMatchObject({ changed: true });
    // Code the final checks judged counts too: their fixes are not simplified again.
    writeFileSync(join(artifacts, '..', '.git', 'info', 'exclude'), 'artifacts/\n');
    expect(runScript('engineer-check/scripts/snapshot.ts', { base: 'HEAD~1' }, { artifacts }).output).toMatchObject({ clean: true });
    expect(status()).toMatchObject({ changed: false });
  });
});

const flawedReview = { complete: true, clean: false, report: '/r/findings.md', serious: JSON.stringify([{ id: 'grounding-1', title: 'Null check missing' }]) };
