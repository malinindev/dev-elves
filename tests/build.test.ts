import { describe, expect, test } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { runScript, scratch, writeJson } from './helpers.ts';

type Loop = { key: string; scope: string; start: string; phase: string; round: number; profile: string; confirming: boolean; checks: string; fix_failures: number; outcome?: string };
type State = {
  units: { id: string; status: string; attempts: number; consults: number; mode: string; findings: string; guidance: string; start_sha: string | null }[];
  loops: (Loop | null)[];
  last_done?: string;
  moves?: { commit: string; into: string }[];
};
type Units = { id: string; title: string; depends_on: string[] }[];

function setup(units: Units = [{ id: 'U1', title: 'one', depends_on: [] }, { id: 'U2', title: 'two', depends_on: ['U1'] }]) {
  const dir = scratch();
  execFileSync('git', ['init', '-q'], { cwd: dir });
  writeFileSync(join(dir, '.git', 'info', 'exclude'), 'artifacts/\n');
  execFileSync('git', ['-c', 'user.email=t@example.com', '-c', 'user.name=t', 'commit', '-q', '--allow-empty', '-m', 'init'], { cwd: dir });
  const artifacts = join(dir, 'artifacts');
  writeJson(join(artifacts, 'plan', 'units.json'), units);
  expect(runScript('engineer-build/scripts/init.ts', {}, { artifacts }).status).toBe(0);
  return artifacts;
}
const git = (artifacts: string, ...args: string[]) => execFileSync('git', ['-c', 'user.email=t@example.com', '-c', 'user.name=t', ...args], { cwd: join(artifacts, '..'), encoding: 'utf8' }).trim();
const commit = (artifacts: string, name: string) => {
  writeFileSync(join(artifacts, '..', `${name}.txt`), name);
  git(artifacts, 'add', `${name}.txt`);
  git(artifacts, 'commit', '-q', '-m', name);
  return git(artifacts, 'rev-parse', 'HEAD');
};
const state = (artifacts: string) => JSON.parse(readFileSync(join(artifacts, 'build', 'state.json'), 'utf8')) as State;
const remarks = (artifacts: string) => (existsSync(join(artifacts, 'remarks.json')) ? (JSON.parse(readFileSync(join(artifacts, 'remarks.json'), 'utf8')) as { scope: string; text: string }[]) : []);
const pick = (artifacts: string, integration = '') => runScript('engineer-build/scripts/pick.ts', { integration_command: integration }, { artifacts, cwd: join(artifacts, '..') }).output;
function record(artifacts: string, phase: string, results: Record<string, unknown> = {}, unit = '') {
  const inputs: Record<string, string> = { phase, unit, review_rounds: '9', implemented: 'null', consulted: 'null', fixed: 'null', checked: 'null', reviewed: 'null' };
  for (const [name, value] of Object.entries(results)) inputs[name] = typeof value === 'string' ? value : JSON.stringify(value);
  return runScript('engineer-build/scripts/record.ts', inputs, { artifacts, cwd: join(artifacts, '..') }).output;
}

const complete = { status: 'complete', summary: '', blocker: '', spec_conflict: '' };
const passed = { ran: true, passed: true, log: '' };
const failedChecks = (log: string) => ({ ran: true, passed: false, log });
/** A review round as revmux.ts reports it, with its findings list on disk. */
function review(artifacts: string, findings: { id: string; severity: string; title: string; file?: string }[], complete = true) {
  const list = join(artifacts, `findings-${Math.random().toString(36).slice(2)}.json`);
  writeFileSync(list, JSON.stringify(findings));
  const blocking = findings.filter(f => f.severity === 'critical' || f.severity === 'major').length;
  return { complete, clean: blocking === 0, blocking, minor: findings.length - blocking, report: `${list}.md`, list, serious: '[]', round: 1, last: false };
}
const fix = (fields: Record<string, unknown> = {}) => ({ status: 'fixed', summary: '', prose_only: false, widened: false, code: 1, repeated: [], moves: [], ...fields });
const major = { id: 'grounding-1', severity: 'major', title: 'Null check missing', file: 'a.ts' };
const minor = { id: 'style-1', severity: 'minor', title: 'Long name', file: 'b.ts' };

/** Builds every unit of the current pull request with passing checks. */
function buildUnits(artifacts: string) {
  for (let next = pick(artifacts); next?.phase === 'implement'; next = pick(artifacts)) {
    commit(artifacts, String(next.unit));
    record(artifacts, 'implement', { implemented: complete, checked: passed }, String(next.unit));
  }
}
/** Builds the units and simplifies, so the pull request's loop is at its first review round. */
function toReview(artifacts: string) {
  buildUnits(artifacts);
  expect(pick(artifacts)).toMatchObject({ phase: 'simplify' });
  record(artifacts, 'simplify', { checked: passed });
  return pick(artifacts);
}

describe('units', () => {
  test('are built one at a time in dependency order, then the pull request is simplified and reviewed once', () => {
    const artifacts = setup();
    const start = git(artifacts, 'rev-parse', 'HEAD');
    expect(pick(artifacts)).toMatchObject({ finished: false, phase: 'implement', unit: 'U1', mode: 'implement', attempt: 1, start });
    commit(artifacts, 'U1');
    expect(record(artifacts, 'implement', { implemented: complete, checked: passed }, 'U1')).toMatchObject({ finished: false, done: 1, total: 2 });
    expect(pick(artifacts)).toMatchObject({ phase: 'implement', unit: 'U2' });
    commit(artifacts, 'U2');
    record(artifacts, 'implement', { implemented: complete, checked: passed }, 'U2');
    expect(pick(artifacts)).toMatchObject({ phase: 'simplify', start, task: 'pr-1' });
    record(artifacts, 'simplify', { checked: passed });
    const round = pick(artifacts);
    expect(round).toMatchObject({ phase: 'review', profile: 'comprehensive', task: 'pr-1' });
    expect(String(round?.scope)).toContain(`git diff ${start} HEAD`);
    record(artifacts, 'review', { reviewed: review(artifacts, []) });
    expect(state(artifacts).loops[0]).toMatchObject({ phase: 'done', outcome: 'clean after 1 rounds' });
    expect(pick(artifacts)).toMatchObject({ finished: true, phase: 'finished' });
    expect(record(artifacts, 'finished')).toMatchObject({ finished: true, done: 2 });
  });

  test('failing checks give the unit another attempt with the log, and past the attempts the loop sees them', () => {
    const artifacts = setup([{ id: 'U1', title: 'one', depends_on: [] }]);
    for (let attempt = 1; attempt <= 3; attempt += 1) {
      expect(pick(artifacts)).toMatchObject({ phase: 'implement', unit: 'U1', attempt });
      commit(artifacts, `U1-${attempt}`);
      record(artifacts, 'implement', { implemented: complete, checked: failedChecks('/checks.log') }, 'U1');
      if (attempt < 3) expect(pick(artifacts)).toMatchObject({ mode: 'retry', findings: "The project's checks failed after this unit. Read the log: /checks.log" });
    }
    expect(state(artifacts).units[0].status).toBe('done');
    expect(remarks(artifacts)).toEqual([]);
    expect(pick(artifacts)).toMatchObject({ phase: 'simplify' });
    record(artifacts, 'simplify', { checked: failedChecks('/still.log') });
    // A clean review does not end a loop whose checks fail: the fix gets them.
    pick(artifacts);
    record(artifacts, 'review', { reviewed: review(artifacts, []) });
    expect(pick(artifacts)).toMatchObject({ phase: 'fix', checks: '/still.log' });
    // One fix is all failing checks get with no gating finding; then they are a remark.
    record(artifacts, 'fix', { fixed: fix({ code: 0 }), checked: failedChecks('/again.log') });
    pick(artifacts);
    record(artifacts, 'review', { reviewed: review(artifacts, []) });
    expect(state(artifacts).loops[0]).toMatchObject({ phase: 'done', outcome: "clean after 2 rounds, with the project's checks failing" });
    expect(remarks(artifacts).map(r => r.text)).toEqual(["The project's checks still fail after the last change: /again.log"]);
  });

  test('a unit ends in its commit: uncommitted changes get another attempt, and no change at all is a remark', () => {
    const artifacts = setup([{ id: 'U1', title: 'one', depends_on: [] }]);
    pick(artifacts);
    writeFileSync(join(artifacts, '..', 'loose.txt'), 'x');
    record(artifacts, 'implement', { implemented: complete, checked: passed }, 'U1');
    expect(pick(artifacts)).toMatchObject({ phase: 'implement', unit: 'U1', mode: 'retry', findings: expect.stringContaining('not committed: ?? loose.txt') });
    rmSync(join(artifacts, '..', 'loose.txt'));
    record(artifacts, 'implement', { implemented: { ...complete, summary: 'Already there.' }, checked: passed }, 'U1');
    expect(state(artifacts).units[0].status).toBe('done');
    expect(remarks(artifacts).map(r => r.text)).toEqual(['Unit U1 (one) made no commit: the implementer reported it complete with nothing to change. Already there.']);
  });

  test('changes a unit still left uncommitted after its last attempt are removed, and that is a remark', () => {
    const artifacts = setup([{ id: 'U1', title: 'one', depends_on: [] }]);
    const loose = join(artifacts, '..', 'loose.txt');
    for (let attempt = 0; attempt < 5 && state(artifacts).units[0].status !== 'done'; attempt += 1) {
      pick(artifacts);
      writeFileSync(loose, 'x');
      record(artifacts, 'implement', { implemented: complete, checked: passed }, 'U1');
    }
    expect(state(artifacts).units[0].status).toBe('done');
    expect(existsSync(loose)).toBe(false);
    expect(remarks(artifacts).map(r => r.text)[0]).toBe('Unit U1 (one) left changes uncommitted after its last attempt, and they were removed: ?? loose.txt.');
  });

  test('a stuck implementer gets an independent decision: go on with guidance, or the unit is done with a remark', () => {
    const artifacts = setup([{ id: 'U1', title: 'one', depends_on: [] }]);
    const blocked = { status: 'blocked', summary: '', blocker: 'the API has no such field', spec_conflict: '' };
    expect(pick(artifacts)).toMatchObject({ can_consult: true });
    record(artifacts, 'implement', { implemented: blocked, consulted: { decision: 'continue', guidance: 'use the v2 field', spec_amendment: 'R2 reads v2' } }, 'U1');
    expect(pick(artifacts)).toMatchObject({ mode: 'retry', guidance: 'use the v2 field', attempt: 2 });
    expect(readFileSync(join(artifacts, 'deviations.md'), 'utf8')).toContain('U1: R2 reads v2');
    commit(artifacts, 'tracked');
    writeFileSync(join(artifacts, '..', 'tracked.txt'), 'uncommitted change');
    record(artifacts, 'implement', { implemented: blocked, consulted: { decision: 'stop', guidance: 'the field never existed', spec_amendment: '' } }, 'U1');
    expect(state(artifacts).units[0]).toMatchObject({ status: 'done', consults: 2 });
    expect(readFileSync(join(artifacts, '..', 'tracked.txt'), 'utf8')).toBe('tracked');
    expect(remarks(artifacts)).toEqual([{ scope: 'whole change', text: 'Unit U1 (one) stopped before it was done: the API has no such field An independent reviewer decided to go on without it: the field never existed' }]);
  });

  test('past the decisions a unit gets, a stuck implementer leaves a remark and the build goes on', () => {
    const artifacts = setup();
    const saved = state(artifacts);
    writeJson(join(artifacts, 'build', 'state.json'), { ...saved, units: saved.units.map(u => ({ ...u, consults: 2 })) });
    expect(pick(artifacts)).toMatchObject({ unit: 'U1', can_consult: false });
    record(artifacts, 'implement', { implemented: { status: 'failed', summary: '', blocker: '', spec_conflict: '' } }, 'U1');
    expect(pick(artifacts)).toMatchObject({ unit: 'U2' });
    expect(remarks(artifacts)[0].text).toContain('No independent decision is left of the 2 a unit gets.');
  });

  test('a replayed iteration is applied once', () => {
    const artifacts = setup();
    pick(artifacts);
    record(artifacts, 'implement', { implemented: complete, checked: failedChecks('/l') }, 'U1');
    record(artifacts, 'implement', { implemented: complete, checked: failedChecks('/l') }, 'U1');
    expect(state(artifacts).units[0].attempts).toBe(1);
  });

  test('a dependency cycle does not stall the build', () => {
    const artifacts = setup([{ id: 'U1', title: 'a', depends_on: ['U2'] }, { id: 'U2', title: 'b', depends_on: ['U1'] }]);
    expect(pick(artifacts)).toMatchObject({ phase: 'implement', unit: 'U1' });
  });

  test("the implementer's moves are kept for the final check, by full commit, the latest move of a commit winning", () => {
    const artifacts = setup();
    const broke = git(artifacts, 'rev-parse', 'HEAD');
    const fixCommit = commit(artifacts, 'fix');
    pick(artifacts);
    record(artifacts, 'implement', { implemented: { ...complete, moves: [{ commit: fixCommit.slice(0, 10), into: 'nowhere' }] }, checked: failedChecks('/l') }, 'U1');
    pick(artifacts);
    record(artifacts, 'implement', { implemented: { ...complete, moves: [{ commit: fixCommit.slice(0, 10), into: broke.slice(0, 10) }] }, checked: passed }, 'U1');
    expect(state(artifacts).moves).toEqual([{ commit: fixCommit, into: broke }]);
  });
});

describe('the review loop of a pull request, by revmux\'s loop rules', () => {
  test('findings are fixed and reviewed again until a round is clean; its minor findings become remarks', () => {
    const artifacts = setup([{ id: 'U1', title: 'one', depends_on: [] }]);
    toReview(artifacts);
    const first = review(artifacts, [major, minor]);
    record(artifacts, 'review', { reviewed: first });
    const fixing = pick(artifacts);
    expect(fixing).toMatchObject({ phase: 'fix', report: first.report, previous: '', code: '' });
    expect(state(artifacts).loops[0]?.round).toBe(1);
    commit(artifacts, 'fix-1');
    record(artifacts, 'fix', { fixed: fix({ code: 1 }), checked: passed });
    expect(pick(artifacts)).toMatchObject({ phase: 'review', profile: 'final' });
    record(artifacts, 'review', { reviewed: review(artifacts, [minor]) });
    expect(state(artifacts).loops[0]).toMatchObject({ phase: 'done', outcome: 'clean after 2 rounds' });
    expect(remarks(artifacts)).toEqual([{ scope: 'whole change', text: '[minor] Long name (b.ts)' }]);
  });

  test('minor findings of every round are reported, though a later final round does not repeat them', () => {
    const artifacts = setup([{ id: 'U1', title: 'one', depends_on: [] }]);
    toReview(artifacts);
    record(artifacts, 'review', { reviewed: review(artifacts, [major, minor]) });
    pick(artifacts);
    commit(artifacts, 'fix-1');
    record(artifacts, 'fix', { fixed: fix(), checked: passed });
    pick(artifacts);
    record(artifacts, 'review', { reviewed: review(artifacts, []) });
    expect(remarks(artifacts).map(r => r.text)).toEqual(['[minor] Long name (b.ts)']);
  });

  test('gating findings the goal puts out of scope do not gate: the loop ends clean', () => {
    const artifacts = setup([{ id: 'U1', title: 'one', depends_on: [] }]);
    toReview(artifacts);
    record(artifacts, 'review', { reviewed: review(artifacts, [major, minor]) });
    pick(artifacts);
    record(artifacts, 'fix', { fixed: fix({ code: 0, excluded: ['grounding-1'] }), checked: passed });
    expect(state(artifacts).loops[0]).toMatchObject({ phase: 'done', outcome: "clean after 1 rounds: the rest is out of the goal's scope" });
    expect(remarks(artifacts).map(r => r.text)).toEqual(["[major] Null check missing (a.ts): out of the goal's scope, so it did not gate", '[minor] Long name (b.ts)']);
  });

  test('a fix that reached code the review had not seen gets a comprehensive round again', () => {
    const artifacts = setup([{ id: 'U1', title: 'one', depends_on: [] }]);
    toReview(artifacts);
    record(artifacts, 'review', { reviewed: review(artifacts, [major]) });
    pick(artifacts);
    record(artifacts, 'fix', { fixed: fix({ widened: true }), checked: passed });
    expect(pick(artifacts)).toMatchObject({ phase: 'review', profile: 'comprehensive' });
  });

  test('the next fix sees the previous round\'s findings and the code count, to tell a repeat', () => {
    const artifacts = setup([{ id: 'U1', title: 'one', depends_on: [] }]);
    toReview(artifacts);
    const first = review(artifacts, [major]);
    record(artifacts, 'review', { reviewed: first });
    pick(artifacts);
    record(artifacts, 'fix', { fixed: fix({ code: 2 }), checked: passed });
    pick(artifacts);
    const second = review(artifacts, [major]);
    record(artifacts, 'review', { reviewed: second });
    expect(pick(artifacts)).toMatchObject({ phase: 'fix', report: second.report, previous: first.list, code: '2' });
  });

  test('a stalled fix is undone and ends the loop, with the open findings as remarks', () => {
    const artifacts = setup([{ id: 'U1', title: 'one', depends_on: [] }]);
    toReview(artifacts);
    record(artifacts, 'review', { reviewed: review(artifacts, [major]) });
    pick(artifacts);
    record(artifacts, 'fix', { fixed: fix({ code: 1 }), checked: passed });
    pick(artifacts);
    record(artifacts, 'review', { reviewed: review(artifacts, [major]) });
    pick(artifacts);
    const before = git(artifacts, 'rev-parse', 'HEAD');
    commit(artifacts, 'stalled-fix');
    // The fixer called it fixed; the count did not drop and a finding repeats, so it stalled.
    record(artifacts, 'fix', { fixed: fix({ code: 1, repeated: ['grounding-1'] }), checked: passed });
    expect(git(artifacts, 'rev-parse', 'HEAD')).toBe(before);
    expect(state(artifacts).loops[0]).toMatchObject({ phase: 'done', outcome: 'stopped after 2 rounds: grounding-1 came back unchanged' });
    expect(remarks(artifacts).map(r => r.text)).toEqual([
      'The review loop stopped: grounding-1 came back unchanged after a fix, so another round would not settle it.',
      '[major] Null check missing (a.ts)',
    ]);
  });

  test('a fix that fails is undone and tried once more; a second failure ends the loop with a remark', () => {
    const artifacts = setup([{ id: 'U1', title: 'one', depends_on: [] }]);
    toReview(artifacts);
    record(artifacts, 'review', { reviewed: review(artifacts, [major]) });
    pick(artifacts);
    const before = git(artifacts, 'rev-parse', 'HEAD');
    commit(artifacts, 'half-fix');
    record(artifacts, 'fix', { fixed: null });
    expect(git(artifacts, 'rev-parse', 'HEAD')).toBe(before);
    expect(pick(artifacts)).toMatchObject({ phase: 'fix' });
    record(artifacts, 'fix', { fixed: { ...fix(), status: 'failed', summary: 'tests would not run' } });
    expect(state(artifacts).loops[0]?.phase).toBe('done');
    expect(remarks(artifacts)[0].text).toBe('Fixing the review findings failed twice, so they stay open: tests would not run');
  });

  test('the loop stops at the review_rounds cap, never past five even when set higher, and what is open becomes remarks', () => {
    const artifacts = setup([{ id: 'U1', title: 'one', depends_on: [] }]);
    toReview(artifacts);
    for (let round = 1; round <= 5; round += 1) {
      record(artifacts, 'review', { reviewed: review(artifacts, [{ ...major, title: `Problem ${round}` }]) });
      if (round < 5) {
        expect(pick(artifacts)).toMatchObject({ phase: 'fix' });
        record(artifacts, 'fix', { fixed: fix({ code: 6 - round }), checked: passed });
        pick(artifacts);
      }
    }
    expect(state(artifacts).loops[0]).toMatchObject({ phase: 'done', round: 5 });
    expect(remarks(artifacts).map(r => r.text)).toEqual(['[major] Problem 5 (a.ts): still open after 5 review rounds, the cap']);

    const lower = setup([{ id: 'U1', title: 'one', depends_on: [] }]);
    toReview(lower);
    runScript('engineer-build/scripts/record.ts', { phase: 'review', unit: '', review_rounds: '1', implemented: 'null', consulted: 'null', fixed: 'null', checked: 'null', reviewed: JSON.stringify(review(lower, [major])) }, { artifacts: lower, cwd: join(lower, '..') });
    expect(state(lower).loops[0]).toMatchObject({ phase: 'done', round: 1 });
  });

  test('a fix of prose only gets one confirming merge-gate round, which ends the loop either way', () => {
    const artifacts = setup([{ id: 'U1', title: 'one', depends_on: [] }]);
    toReview(artifacts);
    record(artifacts, 'review', { reviewed: review(artifacts, [{ ...major, file: 'README.md' }]) });
    pick(artifacts);
    record(artifacts, 'fix', { fixed: fix({ prose_only: true, code: 0 }), checked: passed });
    const confirming = pick(artifacts);
    expect(confirming).toMatchObject({ phase: 'review', profile: 'final' });
    expect(String(confirming?.goal)).toContain('the merge gate after a fix of documentation only');
    record(artifacts, 'review', { reviewed: review(artifacts, [{ ...major, file: 'README.md' }]) });
    expect(state(artifacts).loops[0]?.phase).toBe('done');
    expect(remarks(artifacts)[0].text).toContain('still open after the confirming round of a documentation fix');
  });

  test('a review that could not complete ends the loop with a remark, not a stop, and keeps the minor findings so far', () => {
    const artifacts = setup([{ id: 'U1', title: 'one', depends_on: [] }]);
    toReview(artifacts);
    record(artifacts, 'review', { reviewed: review(artifacts, [major, minor]) });
    pick(artifacts);
    record(artifacts, 'fix', { fixed: fix({ code: 1 }), checked: passed });
    pick(artifacts);
    record(artifacts, 'review', { reviewed: review(artifacts, [major], false) });
    expect(state(artifacts).loops[0]?.phase).toBe('done');
    expect(remarks(artifacts).map(r => r.text)).toEqual([expect.stringContaining('could not complete, retried once'), '[major] Null check missing (a.ts)', '[minor] Long name (b.ts)']);
    expect(pick(artifacts)).toMatchObject({ finished: true });
  });

  test('a person\'s note reaches every round of the loop', () => {
    const artifacts = setup([{ id: 'U1', title: 'one', depends_on: [] }]);
    buildUnits(artifacts);
    const saved = state(artifacts);
    pick(artifacts);
    const loop = state(artifacts).loops[0];
    writeJson(join(artifacts, 'build', 'state.json'), { ...saved, loops: [{ ...loop, note: 'keep the old API' }] });
    expect(pick(artifacts)).toMatchObject({ note: 'keep the old API', goal: expect.stringContaining('the change must also answer: keep the old API') });
  });
});

describe('a stack of pull requests', () => {
  const units = ['U1', 'U2', 'U3'].map(id => ({ id, title: id, depends_on: [] }));

  test('each pull request is built and goes through its own loop before the next one starts', () => {
    const artifacts = setup(units);
    writeJson(join(artifacts, 'plan', 'slices.json'), [{ name: 'api', units: ['U1', 'U3'] }, { name: 'ui', units: ['U2'] }]);
    expect(pick(artifacts)).toMatchObject({ unit: 'U1' });
    commit(artifacts, 'U1');
    record(artifacts, 'implement', { implemented: complete, checked: passed }, 'U1');
    expect(pick(artifacts)).toMatchObject({ unit: 'U3' });
    commit(artifacts, 'U3');
    record(artifacts, 'implement', { implemented: complete, checked: passed }, 'U3');
    expect(pick(artifacts, 'pnpm knip')).toMatchObject({ phase: 'simplify', task: 'pr-1', integration: 'pnpm knip' });
    record(artifacts, 'simplify', { checked: passed });
    const round = pick(artifacts);
    expect(String(round?.goal)).toContain('Out of scope, written down for every round: the units of the pull requests above this one, U2 (U2)');
    record(artifacts, 'review', { reviewed: review(artifacts, [minor]) });
    expect(remarks(artifacts)).toEqual([{ scope: 'api', text: '[minor] Long name (b.ts)' }]);
    const upper = pick(artifacts);
    expect(upper).toMatchObject({ phase: 'implement', unit: 'U2' });
    commit(artifacts, 'U2');
    record(artifacts, 'implement', { implemented: complete, checked: passed }, 'U2');
    const second = pick(artifacts);
    expect(second).toMatchObject({ phase: 'simplify', task: 'pr-2', start: upper?.start });
    expect(state(artifacts)).toMatchObject({ last_done: 'U2' });
  });

  test('a unit already started goes on first: a continued run picks up where it stopped', () => {
    const artifacts = setup(units.slice(0, 2));
    const saved = state(artifacts);
    writeJson(join(artifacts, 'build', 'state.json'), { ...saved, units: saved.units.map(u => (u.id === 'U2' ? { ...u, start_sha: git(artifacts, 'rev-parse', 'HEAD'), mode: 'retry' } : u)) });
    expect(pick(artifacts)).toMatchObject({ unit: 'U2', mode: 'retry' });
  });
});

describe('a state an earlier pack wrote', () => {
  test('keeps its done units, and a pull request whose units were all reviewed per unit gets no second loop', () => {
    const artifacts = setup(['U1', 'U2'].map(id => ({ id, title: id, depends_on: [] })));
    writeJson(join(artifacts, 'plan', 'slices.json'), [{ name: 'a', units: ['U1'] }, { name: 'b', units: ['U2'] }]);
    const old = (id: string, status: string) => ({ id, title: id, depends_on: [], status, start_sha: null, rounds: 2, checks: 0, consults: 0, mode: 'fix', findings: 'old', guidance: '', since: '', review: '', serious: '[]' });
    writeJson(join(artifacts, 'build', 'state.json'), { units: [old('U1', 'done'), old('U2', 'blocked')], blocked: 'U2 is blocked', token: '', applied: [], carried: [] });
    const picked = pick(artifacts);
    // Archon checks every field the pick's output_format requires.
    const pickNode = readFileSync(join(import.meta.dir, '..', 'workflows', 'engineer-build', 'engineer-build.yaml'), 'utf8').split('- id: pick')[1] ?? '';
    const required = /required: \[([^\]]+)\]/.exec(pickNode)?.[1].split(',').map(name => name.trim()) ?? [];
    expect(Object.keys(picked ?? {}).sort()).toEqual(required.sort());
    expect(picked).toMatchObject({ phase: 'implement', unit: 'U2', mode: 'implement' });
    const saved = state(artifacts);
    expect(saved.loops[0]).toMatchObject({ phase: 'done' });
    expect(saved.units[1]).toMatchObject({ status: 'pending' });
    expect(Object.keys(saved)).not.toContain('blocked');
  });
});

describe('build result', () => {
  test('names how each loop ended', () => {
    const artifacts = setup([{ id: 'U1', title: 'one', depends_on: [] }]);
    toReview(artifacts);
    record(artifacts, 'review', { reviewed: review(artifacts, []) });
    expect(runScript('engineer-build/scripts/result.ts', {}, { artifacts }).output).toEqual({ status: 'done', summary: '1 units built. Review loops: whole change: clean after 1 rounds.' });
  });
});
