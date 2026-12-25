import { describe, expect, test } from 'bun:test';
import { answer, applyAuthor, applyDecision, applyValidation, applyWatch, type AuthorResult, drafts, type Facts, goOn, leftovers, LIMITS, lookFirst, needsLook, nextStep, type ReviewEnd, unanswered } from '../workflows/.shared/flow.ts';
import type { Journal, Step } from '../workflows/.shared/journal.ts';
import { keyOf } from '../workflows/.shared/journal.ts';

const HOUR = 3_600_000;
function journal(units: string[][] = [['U1', 'U2'], ['U3']], scenarios: [string, string[]][] = [['AE1', ['U1']], ['AE2', ['U3']]]): Journal {
  return {
    base: 'base', lite: false, started: 0, deadline: 48 * HOUR, stage: 'build',
    prs: units.map((ids, i) => ({ name: `slice-${i + 1}`, title: '', branch: `b${i + 1}`, units: ids.map(id => ({ id, title: id, done: false, left: false })), status: 'building' as const, reviewed: '', review: '' })),
    todo: [], step: null, number: 0, applied: 0,
    scenarios: scenarios.map(([id, of]) => ({ id, device: 'desktop', title: id, main: true, units: of, status: 'pending' as const, observed: '' })),
    looks: [], requirement_ids: ['R1', 'R2'], requirements: {}, requirements_checked: false, fix_rounds: 0, pushes: 0, open: 0, delivery_bug_fixed: false, reruns: 0,
    red: [], not_ours: [], known_red: [], ci_unsure: [], comments_left: 0, unreviewed: [],
    stopped: false, new_author: false, mcp_down: [], publish_count: units.length, outcome: '', reason: '',
  };
}
const said = (over: Partial<AuthorResult> = {}): AuthorResult => ({ status: 'done', summary: 'did it', sign_in: '', fixed: [], affected: [], unconfirmed: [], older: [], not_ours: [], rerun: false, settled: [], remarks: [], ...over });
const CLEAN: ReviewEnd = { rounds: 1, problem: '', failures: 0, findings: [] };
const facts = (over: Partial<Facts> = {}): Facts => ({ problem: '', moved: false, files: ['a.ts'], tips: ['t1', 't2', 't3', 't4', 't5', 't6'], review: CLEAN, ...over });

type World = {
  author: (step: Step, j: Journal) => [AuthorResult | null, Facts];
  decision: (step: Step) => 'continue' | 'stop' | null;
  qa: (key: string, j: Journal) => 'pass' | 'fail' | 'blocked';
  /** What the tester sees wrong with a window on the way through a scenario. */
  looks: (key: string, j: Journal) => string[];
  /** Why the test accounts could not sign in, or ''. */
  signIn: () => string;
  requirement: (id: string, j: Journal) => 'met' | 'not-met' | 'unclear' | null;
  /** Red checks: `name`, or `name@place in the stack`. */
  watch: (j: Journal) => { red: string[]; comments: number; unsure?: string[]; sign_in?: string };
  goOn: boolean;
  /** Whether the run is stopped in this step and goes on in a new one. */
  newRun: () => boolean;
  hoursPerStep: number;
};
const calm: World = {
  author: step => [said(), facts({ files: step.kind === 'publish' ? [] : ['a.ts'], moved: step.kind === 'fix-delivery' })],
  decision: () => 'continue', qa: () => 'pass', looks: () => [], signIn: () => '', requirement: () => 'met', watch: () => ({ red: [], comments: 0 }), goOn: true, newRun: () => false, hoursPerStep: 0,
};
/** Drives the rules as pick and record do, and returns the steps taken. */
function drive(j: Journal, over: Partial<World> = {}, most = 400) {
  const world = { ...calm, ...over };
  const log: string[] = [];
  const steps: Step[] = [];
  const remarks: string[] = [];
  let now = 0;
  while (steps.length < most) {
    now += world.hoursPerStep * HOUR;
    let step = nextStep(j, now);
    if (needsLook(j, step)) step = lookFirst(step);
    j.step = step;
    steps.push(step);
    log.push([step.kind, step.kind === 'review' ? `pr-${(step.pr ?? 0) + 1}` : (step.unit ?? step.scenarios?.join('+') ?? '')].join(' ').trim());
    if (step.kind === 'finish') return { log, steps, j, remarks };
    if (world.newRun()) {
      goOn(j, now);
      log.push('new run');
      continue;
    }
    if (step.kind === 'ask') remarks.push(...answer(j, world.goOn, now).map(l => l.text));
    else if (step.kind === 'consult') {
      const decision = world.decision(step);
      remarks.push(...applyDecision(j, step, decision && { decision, guidance: 'g', spec_amendment: '' }).remarks.map(l => l.text));
    } else if (step.kind === 'validate') {
      const ids = step.requirements === null ? ['R1', 'R2'] : (step.requirements ?? []);
      const items = ids.flatMap(id => { const status = world.requirement(id, j); return status ? [{ id, status, evidence: 'e' }] : []; });
      const sign_in = world.signIn();
      const results = sign_in ? [] : (step.scenarios ?? []).map(key => ({ id: key.split('@')[0] ?? '', device: 'desktop', status: world.qa(key, j), observed: 'o', looks: world.looks(key, j) }));
      applyValidation(j, step, { qa: step.scenarios?.length ? { problem: '', sign_in, results } : null, requirements: ids.length ? { items, unrequested: [], deviations: [] } : null });
    } else if (step.kind === 'watch') {
      const { red, comments, unsure = [], sign_in = '' } = world.watch(j);
      applyWatch(j, step, { red: red.map(each => { const [name = '', at = 0] = each.split('@'); return { name, pr: Number(at) + 100, at: Number(at), url: 'u' }; }), comments, unsure, remarks: [], sign_in });
    } else remarks.push(...applyAuthor(j, step, ...world.author(step, j)).remarks.map(l => l.text));
  }
  throw new Error(`No end after ${most} steps:\n${log.slice(-40).join('\n')}`);
}
const count = (log: string[], start: string) => log.filter(line => line.startsWith(start)).length;

describe('the order of a run', () => {
  test('a clean run builds and reviews one pull request after another, checks once and publishes once', () => {
    const { log, j, remarks } = drive(journal());
    expect(log).toEqual(['unit U1', 'unit U2', 'review pr-1', 'unit U3', 'review pr-2', 'validate AE1@desktop+AE2@desktop', 'publish', 'watch', 'finish']);
    expect(j.outcome).toBe('published');
    expect(j.prs.map(pr => pr.review)).toEqual(['clean after 1 round', 'clean after 1 round']);
    expect([...remarks, ...leftovers(j)]).toEqual([]);
  });
  test('work on a pull request that changes the one below does not have that one reviewed again', () => {
    const { log, j } = drive(journal([['U1'], ['U2']], []), { author: step => [said(), facts({ tips: step.pr ? ['t1-changed', 't2'] : ['t1', ''] })] });
    expect(log.filter(l => l.startsWith('review'))).toEqual(['review pr-1', 'review pr-2']);
    // Its last review is the one that read the change.
    expect(j.prs[0]?.reviewed).toBe('t1-changed');
  });
});

describe('a lite run', () => {
  const lite = (): Journal => ({ ...journal([['task']], []), lite: true, requirement_ids: [] });
  test('goes from the task to its review and to GitHub, with nothing checked and no remark about it', () => {
    const { log, j, remarks } = drive(lite());
    expect(log).toEqual(['unit task', 'review pr-1', 'publish', 'watch', 'finish']);
    expect(j.outcome).toBe('published');
    expect([...remarks, ...leftovers(j)]).toEqual([]);
  });
  test('answers CI and the bots as any other', () => {
    const { log } = drive(lite(), { watch: j => ({ red: j.pushes < 2 ? ['lint'] : [], comments: 0 }) });
    expect(log.slice(-5)).toEqual(['publish', 'watch', 'fix-delivery', 'watch', 'finish']);
  });
  test('ends without a pull request when the task is given up, and a new run tries it again', () => {
    const { log, j } = drive(lite(), { author: () => [said({ status: 'stuck', summary: 'Nobody says which price is right.' }), facts()], decision: () => 'stop' });
    expect(log).toEqual(['unit task', 'consult', 'finish']);
    expect(j).toMatchObject({ outcome: 'failed', reason: expect.stringMatching(/Nobody says which price is right\. An independent reviewer decided to stop: g\. .*b1/) });
    goOn(j, 0);
    expect(nextStep(j, 0)).toMatchObject({ kind: 'unit', unit: 'task' });
  });
  /** The parts its author names after the pull request at this place. */
  const parts = (name: string, ...later: string[]) => ({ parts: { name, later: later.map(each => ({ name: each, branch: `b-${each}` })) } });
  test('is split by its author, who names after each pull request what is still to come', () => {
    const after = [parts('comments', 'export', 'search'), parts('export', 'filters', 'search'), parts('filters', 'search'), parts('search')];
    const { log, j } = drive(lite(), { author: step => [said(), facts(step.kind === 'unit' ? after[step.pr ?? 0] : {})] });
    expect(log).toEqual(['unit task', 'review pr-1', 'unit task-2', 'review pr-2', 'unit task-3', 'review pr-3', 'unit task-4', 'review pr-4', 'publish', 'watch', 'finish']);
    expect(j.prs.map(pr => `${pr.name} ${pr.branch}`)).toEqual(['comments b1', 'export b-export', 'filters b-filters', 'search b-search']);
    expect(j).toMatchObject({ outcome: 'published', publish_count: 4 });
  });
  test('has no pull request for a part that turned out to be done already', () => {
    const units = [parts('comments', 'export'), { ...parts('', 'search'), tips: ['t1', 't1'] }, parts('search')];
    const { log, j, remarks } = drive(lite(), { author: step => [said({ summary: 'It is there.' }), facts(step.kind === 'unit' ? units.shift() : {})] });
    expect(log.slice(0, 5)).toEqual(['unit task', 'review pr-1', 'unit task-2', 'unit task-2', 'review pr-2']);
    expect(j.prs.map(pr => pr.name)).toEqual(['comments', 'search']);
    expect(remarks).toEqual(['“export” has no pull request of its own: It is there.']);
  });
  test('publishes what is ready when a later part is given up', () => {
    const { log, j, remarks } = drive(lite(), { author: step => (step.kind === 'unit' && step.pr ? [said({ status: 'stuck', summary: 'No access.' }), facts()] : [said(), facts(step.kind === 'unit' ? parts('comments', 'export', 'search') : {})]), decision: () => 'stop' });
    expect(log).toEqual(['unit task', 'review pr-1', 'unit task-2', 'consult', 'publish', 'watch', 'finish']);
    expect(j).toMatchObject({ outcome: 'published', publish_count: 1, prs: [{ name: 'comments' }] });
    expect(remarks).toEqual([expect.stringMatching(/^A part of the task is not done: export, search\. Why: No access\..*refs\/ew\/undone\.$/)]);
  });
  test('has the top pull request reviewed again when the last part went into one below', () => {
    let tip = 't1';
    const { log, j } = drive(lite(), { author: step => {
      if (step.unit === 'task-2') tip = 't1b';
      return [said(), facts({ tips: [tip, tip], ...(step.unit === 'task' ? parts('comments', 'export') : {}) })];
    } });
    expect(log).toEqual(['unit task', 'review pr-1', 'unit task-2', 'review pr-1', 'publish', 'watch', 'finish']);
    expect(j.prs.map(pr => pr.reviewed)).toEqual(['t1b']);
  });
  test('that changed nothing has nothing to review or publish', () => {
    const { log, j, remarks } = drive(lite(), { author: () => [said({ summary: 'The total is rounded already.' }), facts({ files: [], tips: ['base'] })] });
    expect(log).toEqual(['unit task', 'finish']);
    expect(j).toMatchObject({ outcome: 'failed', reason: expect.stringContaining('The total is rounded already.') });
    expect(remarks).toEqual([]);
  });
  test('stopped by a person once its review is over says nothing of checks it never has', () => {
    const { j, remarks } = drive(lite(), { hoursPerStep: 17, goOn: false });
    expect(j).toMatchObject({ outcome: 'published', stopped: true });
    expect([...remarks, ...leftovers(j)].join()).not.toContain('QA');
  });
});

describe('the code review', () => {
  const findings = [{ id: 'a', gating: true, line: '[major] wrong' }, { id: 'b', gating: false, line: '[minor] name' }];
  const reviewed = (review: Partial<ReviewEnd>, over: Partial<AuthorResult> = {}) =>
    drive(journal([['U1']], []), { author: step => [said(step.kind === 'review' ? over : {}), facts({ review: { ...CLEAN, ...review } })] });

  test('what its last round found and the author did not fix is an open remark', () => {
    const { j, remarks } = reviewed({ rounds: 5, findings }, { fixed: ['b'] });
    expect(remarks).toEqual(['[major] wrong']);
    expect(j.prs[0]?.review).toBe('stopped after 5 rounds with 1 serious finding open');
  });
  test('a round that failed once is run again', () => {
    let tries = 0;
    const { steps, j } = drive(journal([['U1']], []), { author: step => [said(), facts({ review: step.kind === 'review' && tries++ === 0 ? { ...CLEAN, problem: 'the round ended without a report', failures: 1 } : CLEAN })] });
    expect(steps.filter(s => s.kind === 'review').map(s => s.attempt)).toEqual([1, 2]);
    expect(j.prs[0]?.review).toBe('clean after 1 round');
  });
  test('a review that fails twice ends, whatever its author calls that, and the run goes on and says so', () => {
    for (const status of ['done', 'failed', 'stuck'] as const) {
      const { log, j, remarks } = reviewed({ rounds: 2, problem: '1 of 2 reviewers reported', failures: 2 }, { status });
      expect(count(log, 'review')).toBe(1);
      expect(remarks).toEqual(['The code review (revmux) did not complete, so this code went on without a clean review: 1 of 2 reviewers reported']);
      expect(j).toMatchObject({ outcome: 'published', prs: [{ review: 'did not complete after 2 rounds' }] });
    }
  });
  test('an author who cannot fix what a whole round found leaves it as an open remark, and the review is not called incomplete', () => {
    for (const over of [{ status: 'stuck', summary: 'needs another library' }, { status: 'failed', summary: 'needs another library' }] as const) {
      const { log, j, remarks } = reviewed({ rounds: 5, findings }, { ...over, fixed: ['b'] });
      expect(count(log, 'consult')).toBe(0);
      expect(remarks).toEqual([expect.stringContaining('The code review (revmux) was stopped before its end: '), '[major] wrong']);
      expect(remarks[0]).toContain('needs another library');
      expect(j.prs[0]).toMatchObject({ review: 'stopped after 5 rounds with 1 serious finding open', reviewed: 't1' });
    }
  });
  test('a finding counts as fixed in its own round: another round may give the same ID to another one', () => {
    const [first, second, only] = [{ id: '1/a' }, { id: '2/a' }, { id: '2/b' }];
    expect(unanswered([first, second, only], ['1/a'])).toEqual([second, only]);
    expect(unanswered([first, second, only], ['a', 'b'])).toEqual([first, second]);
    // What two failed rounds both found is said once.
    const same = { gating: true, line: '[major] wrong' };
    expect(reviewed({ rounds: 3, problem: 'p', failures: 2, findings: [{ id: '2/a', ...same }, { id: '3/a', ...same }] }).remarks).toEqual([expect.any(String), '[major] wrong']);
  });
  test('an author who never gets a review done is not asked for a decision about it', () => {
    const { log, remarks } = drive(journal([['U1']], []), { author: step => [step.kind === 'review' ? null : said(), facts()] });
    expect([count(log, 'review'), count(log, 'consult')]).toEqual([LIMITS.attempts, 0]);
    expect(remarks[0]).toContain('was stopped before its end: The step ended without an answer.');
  });
});

describe('a login that expired', () => {
  test('stops the step until a person has signed in, and the same step goes on', () => {
    let asked = false;
    const { log, steps } = drive(journal([['U1']], []), { author: step => [said(step.kind === 'review' && !asked ? ((asked = true), { sign_in: 'Codex: codex login' }) : {}), facts()] });
    expect(log.slice(0, 4)).toEqual(['unit U1', 'review pr-1', 'ask', 'review pr-1']);
    expect(steps[2]?.note).toBe('Codex: codex login');
    expect(steps[3]).toMatchObject({ attempt: 1, note: expect.stringContaining('Codex: codex login') });
  });
  test('of the test accounts stops QA, and what Codex judged beside it stays', () => {
    let expired = true;
    const { steps, j } = drive(journal(), { signIn: () => (expired ? ((expired = false), 'no sign-in') : '') });
    expect(steps.filter(s => s.kind === 'validate').map(s => s.requirements)).toEqual([null, []]);
    expect(j.scenarios.map(s => s.status)).toEqual(['pass', 'pass']);
    expect(leftovers(j)).toEqual([]);
  });
  test('of the test accounts in the middle of QA keeps what the testers saw before it', () => {
    const j = journal([['U1']], [['AE1', ['U1']], ['AE2', ['U1']]]);
    const current: Step = { kind: 'validate', attempt: 1, consulted: false, note: '', scenarios: ['AE1@desktop', 'AE2@desktop'], requirements: null };
    j.todo = [{ kind: 'validate', scenarios: null, requirements: null }];
    applyValidation(j, current, { qa: { problem: 'sign-in', sign_in: 'no sign-in', results: [{ id: 'AE1', device: 'desktop', status: 'fail', observed: 'empty', looks: [] }] }, requirements: null });
    expect(j.scenarios.map(s => s.status)).toEqual(['fail', 'pending']);
    expect(j.step).toMatchObject({ kind: 'ask', stuck: { kind: 'validate', scenarios: current.scenarios } });
    expect(j.todo).toHaveLength(1);
  });
  test('goes on with the same step in a new run too, from where the branches were when it began', () => {
    const j = journal();
    const before = { b1: 'c1' };
    j.step = { kind: 'ask', attempt: 1, consulted: false, note: 'Codex: codex login', stuck: { kind: 'fix-validation', attempt: 2, consulted: false, note: 'The branch was dirty.', before } };
    goOn(j, 0);
    expect(j.step).toMatchObject({ kind: 'fix-validation', attempt: 1, before, note: expect.stringMatching(/^The branch was dirty\.\n\n.*Codex: codex login/) });
    j.step = { kind: 'ask', attempt: 1, consulted: false, note: '' };
    goOn(j, 0);
    expect(j.step).toBeNull();
  });
  test('of GitHub stops the wait for CI', () => {
    let expired = true;
    const { log } = drive(journal([['U1']], []), { watch: () => ({ red: [], comments: 0, sign_in: expired ? ((expired = false), 'gh auth login') : '' }) });
    expect(log.slice(-5)).toEqual(['publish', 'watch', 'ask', 'watch', 'finish']);
  });
});

describe('limits', () => {
  test('QA bugs get three rounds of fixes, an independent look before the third, then a draft', () => {
    const { log, steps, j } = drive(journal(), { qa: key => (key.startsWith('AE2') ? 'fail' : 'pass') });
    expect(count(log, 'fix-validation')).toBe(LIMITS.fixRounds);
    const rounds = steps.map(s => s.kind).filter(k => k === 'fix-validation' || k === 'consult');
    expect(rounds).toEqual(['fix-validation', 'fix-validation', 'consult', 'fix-validation']);
    expect(steps.filter(s => s.kind === 'validate').map(s => s.scenarios)).toEqual([['AE1@desktop', 'AE2@desktop'], ['AE2@desktop'], ['AE2@desktop'], ['AE2@desktop']]);
    expect(drafts(j)).toEqual([1]);
    expect(leftovers(j).map(l => l.text).join()).toContain('AE2');
  });
  test('three pushes answer everything, three more red CI alone, then CI stays red in the report', () => {
    const { steps, j } = drive(journal([['U1']], []), { watch: () => ({ red: ['e2e'], comments: 2 }) });
    expect(j.pushes).toBe(LIMITS.pushes + LIMITS.ciPushes);
    expect(steps.filter(s => s.kind === 'fix-delivery').map(s => s.only_ci)).toEqual([false, false, true, true, true]);
    expect(j.unreviewed.length).toBe(3);
    expect(leftovers(j)[0]?.text).toContain('CI is still red: e2e');
  });
  test('comments after the third push go to the report', () => {
    const { j } = drive(journal([['U1']], []), { watch: () => ({ red: [], comments: 1 }) });
    expect(j.pushes).toBe(3);
    expect(leftovers(j).map(l => l.text).join()).toContain('1 review comments were left unanswered');
  });
  test('a check that is red on the base branch too is not fixed twice', () => {
    const { log, j } = drive(journal([['U1']], []), { watch: () => ({ red: ['flaky'], comments: 0 }), author: step => [said(step.kind === 'fix-delivery' ? { not_ours: [{ name: 'flaky', pr: 100 }] } : {}), facts()] });
    expect(count(log, 'fix-delivery')).toBe(1);
    expect(leftovers(j).map(l => l.text).join()).toContain('fail on the base branch too');
  });
  test('a check known to fail on the base branch is looked at anew after each push', () => {
    const { log, j } = drive(journal([['U1']], []), { watch: at => ({ red: ['flaky'], comments: at.pushes === 1 ? 1 : 0 }), author: step => [said(step.kind === 'fix-delivery' ? { not_ours: [{ name: 'flaky', pr: 100 }] } : {}), facts({ moved: step.kind === 'fix-delivery' })] });
    expect(count(log, 'fix-delivery')).toBe(LIMITS.pushes + LIMITS.ciPushes - 1);
    expect(drafts(j, true)).toEqual([0]);
    expect(leftovers(j).map(l => l.text).join()).toContain('nobody compared this one');
  });
});

describe('what stays a draft', () => {
  test('the top pull request while a requirement is not met', () => {
    const { j } = drive(journal([['U1'], ['U2']], []), { requirement: id => (id === 'R1' ? 'not-met' : 'met') });
    expect(drafts(j)).toEqual([1]);
  });
  test('a pull request with a unit left undone', () => {
    const { j } = drive(journal([['U1'], ['U2']], []), { author: step => [step.unit === 'U1' ? said({ status: 'stuck' }) : said(), facts()], decision: () => 'stop' });
    expect(drafts(j)).toEqual([0]);
  });
  test('a pull request whose CI is red at the end', () => {
    const { j } = drive(journal([['U1'], ['U2']], []), { watch: () => ({ red: ['e2e@1'], comments: 0 }) });
    expect(drafts(j)).toEqual([]);
    expect(drafts(j, true)).toEqual([1]);
    expect(leftovers(j).filter(l => l.text.includes('a draft'))).toEqual([{ scope: 'slice-2', text: 'This pull request is left a draft: CI is red: e2e.' }]);
  });
});

describe('publication', () => {
  test('a flaky test is run again on CI twice at most', () => {
    const { log } = drive(journal([['U1']], []), { watch: () => ({ red: ['e2e'], comments: 0 }), author: step => [said({ rerun: step.kind === 'fix-delivery' }), facts()] });
    expect(count(log, 'watch')).toBe(LIMITS.reruns + 1);
  });
  test('after a fix for CI or a bot only the scenarios it may have touched are checked, beside CI', () => {
    const fixing = (affected: string[], files = ['a.ts']) => drive(journal(), { watch: at => ({ red: at.pushes === 1 ? ['e2e'] : [], comments: 0 }), author: step => [said({ affected }), facts({ moved: step.kind === 'fix-delivery', files: step.kind === 'publish' ? [] : files })] }).log;
    expect(fixing(['AE2']).slice(-4)).toEqual(['fix-delivery', 'validate AE2@desktop', 'watch', 'finish']);
    expect(fixing([]).slice(-3)).toEqual(['fix-delivery', 'watch', 'finish']);
    // Commits rewritten, such as their messages, change nothing a user sees.
    expect(fixing(['AE2'], []).slice(-3)).toEqual(['fix-delivery', 'watch', 'finish']);
  });
  test('what a push hook had fixed is checked where it may have touched something', () => {
    const { log } = drive(journal(), { author: step => [said({ affected: ['AE1'] }), facts({ files: ['a.ts'], moved: step.kind === 'publish' })] });
    expect(log.slice(-4)).toEqual(['publish', 'validate AE1@desktop', 'watch', 'finish']);
  });
  test('a bug QA finds while publishing gets one fix', () => {
    const { log, j } = drive(journal(), {
      watch: at => ({ red: at.pushes === 1 ? ['e2e'] : [], comments: 0 }), qa: (key, at) => (key.startsWith('AE1') && at.stage === 'publish' ? 'fail' : 'pass'),
      author: step => [said({ affected: step.kind === 'fix-delivery' ? ['AE1'] : [] }), facts({ moved: step.kind === 'fix-delivery', files: step.kind === 'publish' ? [] : ['a.ts'] })],
    });
    expect(log.slice(log.indexOf('fix-delivery'))).toEqual(['fix-delivery', 'validate AE1@desktop', 'fix-validation', 'validate AE1@desktop', 'watch', 'finish']);
    expect(drafts(j)).toEqual([0]);
  });
  test('a fix that went to GitHub is checked, also when its author stopped before the end or gave no answer', () => {
    const stopping = (last: AuthorResult | null) => {
      const { log, steps, remarks } = drive(journal(), { watch: at => ({ red: at.pushes === 1 ? ['e2e'] : [], comments: at.pushes === 1 ? 3 : 0 }), author: step => (step.kind === 'fix-delivery' ? [last, facts({ moved: true })] : [said(), facts({ files: step.kind === 'publish' ? [] : ['a.ts'] })]) });
      expect(steps.some(s => s.kind === 'consult')).toBe(false);
      expect(remarks).toEqual([expect.stringMatching(/^The author's last step was pushed, but it stopped before its end: .* Of 3 review comments some may have no answer\.$/)]);
      return log.slice(-3);
    };
    expect(stopping(said({ status: 'stuck', summary: 'a thread needs a person', affected: ['AE2'] }))).toEqual(['validate AE2@desktop', 'watch', 'finish']);
    expect(stopping(null)).toEqual(['validate AE1@desktop+AE2@desktop', 'watch', 'finish']);
  });
  test('a later push that was refused leaves no draft to be made ready', () => {
    const { j } = drive(Object.assign(journal([['U1']], []), { open: 1, stage: 'publish', pushes: 1, todo: [{ kind: 'publish' }] }), { decision: () => 'stop', author: () => [said({ status: 'stuck' }), facts({ problem: 'uncommitted changes' })] });
    expect(j).toMatchObject({ outcome: 'published', pushes: 1, open: 0 });
  });
  test('a check that fails on the base branch excuses only the pull request it was compared on', () => {
    const { j } = drive(journal([['U1'], ['U2']], []), { watch: () => ({ red: ['e2e@0', 'e2e@1'], comments: 0 }), author: step => [said(step.kind === 'fix-delivery' ? { not_ours: [{ name: 'e2e', pr: 100 }] } : {}), facts()] });
    expect(drafts(j, true)).toEqual([1]);
    expect(leftovers(j).map(l => l.text).join()).toContain('These checks fail on the base branch too, so they are not this change\'s: e2e on #100.');
  });
  test('comments of a push nobody answers any more add up', () => {
    const { j } = drive(journal([['U1']], []), { watch: at => ({ red: at.pushes < 5 ? ['e2e'] : [], comments: at.pushes >= LIMITS.pushes ? 2 : 0 }) });
    expect(j.comments_left).toBe(6);
  });
  test('a stack that is published only in part goes on with the part', () => {
    const { log, j } = drive(journal([['U1'], ['U2'], ['U3']], []), { decision: () => 'stop', author: (step, at) => {
      if (step.kind === 'publish') at.open = 2;
      return [said(), facts({ problem: step.kind === 'publish' ? 'slice-3 has no pull request.' : '' })];
    } });
    expect([j.outcome, j.publish_count]).toEqual(['published', 2]);
    expect(log.slice(-2)).toEqual(['watch', 'finish']);
  });
  test('what could not be learnt of CI is in the report', () => {
    const { j } = drive(journal([['U1']], []), { watch: () => ({ red: [], comments: 0, unsure: ['No CI checks showed up.'] }) });
    expect(leftovers(j).map(l => l.text)).toEqual(['No CI checks showed up.']);
  });
});

describe('an author who is stuck', () => {
  test('a broken stack is tried three times, then decided on once', () => {
    const { steps, j } = drive(journal([['U1']], []), { author: step => [said(), facts({ problem: step.kind === 'unit' ? 'Branch b1 is gone.' : '' })] });
    expect(steps.filter(s => s.kind === 'unit').length).toBe(LIMITS.attempts * 2);
    expect(steps.filter(s => s.kind === 'consult').length).toBe(1);
    expect(j.prs[0]?.units[0]?.done).toBe(true);
  });
  test('the decision reaches the step, also on its later tries', () => {
    let tries = 0;
    const { steps } = drive(journal([['U1']], []), { author: step => (step.kind === 'unit' && tries++ < 2 ? [said({ status: tries === 1 ? 'stuck' : 'failed', summary: 'no way' }), facts()] : [said(), facts()]) });
    const last = steps.filter(s => s.kind === 'unit').at(-1);
    expect(last?.decision).toBe('g');
    expect(last?.note).toContain('no way');
  });
  test('a push that never works is not published, with why', () => {
    const { j } = drive(journal([['U1']], []), { author: step => [said(), facts({ problem: step.kind === 'publish' ? 'origin/b1 is not at the local commit.' : '' })] });
    expect(j.outcome).toBe('not-published');
    expect(j.reason).toContain('origin/b1');
  });
});

describe('validation', () => {
  test('after a fix QA checks what failed and what the fix may have touched, nothing else', () => {
    let failed = false;
    const j = journal([['U1']], [['AE1', ['U1']], ['AE2', ['U1']], ['AE3', ['U1']]]);
    const { steps } = drive(j, { qa: key => (key.startsWith('AE1') && !failed ? ((failed = true), 'fail') : 'pass'), author: step => [said({ affected: step.kind === 'fix-validation' ? ['AE3'] : [] }), facts({ files: step.kind === 'publish' ? [] : ['a.ts'] })] });
    expect(steps.filter(s => s.kind === 'validate').map(s => s.scenarios)).toEqual([['AE1@desktop', 'AE2@desktop', 'AE3@desktop'], ['AE1@desktop', 'AE3@desktop']]);
  });
  test('a window that looks wrong is fixed when this change broke it, and is a remark when it was so before', () => {
    const run = (over: Partial<AuthorResult>) => drive(journal(), {
      looks: (key, at) => (key.startsWith('AE1') && !at.fix_rounds ? ['The dialog has no background.'] : []),
      author: step => [said(step.kind === 'fix-validation' ? over : {}), facts({ files: step.kind === 'publish' || over.older ? [] : ['a.ts'] })],
    });
    const fixed = run({});
    expect(fixed.steps.filter(s => s.kind === 'validate').map(s => s.scenarios)).toEqual([['AE1@desktop', 'AE2@desktop'], ['AE1@desktop']]);
    expect(leftovers(fixed.j)).toEqual([]);
    const older = run({ older: [{ id: 'L1', why: 'the same on the base commit' }] });
    expect(count(older.log, 'validate')).toBe(1);
    expect(leftovers(older.j).map(l => l.text)).toEqual(['QA saw in scenario AE1@desktop: The dialog has no background. It was so before this change: the same on the base commit']);
    expect(drafts(older.j)).toEqual([]);
  });
  test('a window the author changed stays named when nobody could look at it again', () => {
    const { j } = drive(journal(), {
      looks: (key, at) => (key.startsWith('AE1') && !at.fix_rounds ? ['The dialog has no background.'] : []),
      qa: (key, at) => (key.startsWith('AE1') && at.fix_rounds ? 'blocked' : 'pass'),
    });
    expect(leftovers(j).map(l => l.text)).toContain('QA saw in scenario AE1@desktop: The dialog has no background. The author changed it, and it was not looked at again');
  });
  test('a bug the author cannot reproduce changes nothing and is told as not confirmed', () => {
    const { log, j } = drive(journal(), { qa: key => (key.startsWith('AE1') ? 'fail' : 'pass'), author: step => [said(step.kind === 'fix-validation' ? { unconfirmed: [{ id: 'AE1', why: 'works' }] } : {}), facts({ files: step.kind === 'fix-validation' ? [] : ['a.ts'] })] });
    expect(count(log, 'fix-validation')).toBe(1);
    expect(j.scenarios[0]?.status).toBe('unconfirmed');
    expect(drafts(j)).toEqual([]);
  });
  test('a failed scenario that cannot be checked after its fix keeps the pull request a draft and is not fixed blindly', () => {
    let first = true;
    const { log, j } = drive(journal(), { qa: key => (key.startsWith('AE1') ? (first ? ((first = false), 'fail') : 'blocked') : 'pass') });
    expect(count(log, 'fix-validation')).toBe(1);
    expect(j.scenarios[0]?.status).toBe('unproven');
    expect(drafts(j)).toEqual([0]);
    expect(leftovers(j).map(l => l.text)).toContain('This pull request is left a draft: QA scenario AE1 (desktop) failed, and nobody could check it again.');
  });
  test('and stays one, with what was seen, when a later recheck is blocked too', () => {
    let first = true;
    const { log, j } = drive(journal(), {
      qa: key => (key.startsWith('AE1') ? (first ? ((first = false), 'fail') : 'blocked') : 'pass'), watch: at => ({ red: at.pushes === 1 ? ['e2e'] : [], comments: 0 }),
      author: step => [said({ affected: ['AE1'] }), facts({ moved: step.kind === 'fix-delivery', files: step.kind === 'publish' ? [] : ['a.ts'] })],
    });
    expect(log.slice(-4)).toEqual(['fix-delivery', 'validate AE1@desktop', 'watch', 'finish']);
    expect(j.scenarios[0]).toMatchObject({ status: 'unproven', observed: 'It failed: o It could not be checked again: o' });
    expect(drafts(j)).toEqual([0]);
  });
  test('a requirement without a verdict is told as not shown, and starts no fix', () => {
    const { log, j } = drive(journal([['U1']], []), { requirement: id => (id === 'R1' ? 'met' : null) });
    expect(count(log, 'fix-validation')).toBe(0);
    expect(leftovers(j).map(l => l.text)).toEqual(['Requirement R2 could not be shown met: The requirements check gave no verdict on it.']);
  });
});

describe('the pause', () => {
  test('it comes only between steps after 48 hours, and "yes" gives as long again', () => {
    const { log, j } = drive(journal(), { hoursPerStep: 10 });
    expect(count(log, 'ask')).toBeGreaterThan(0);
    expect(j.outcome).toBe('published');
  });
  test('"no" publishes the pull requests that are ready and says what is not', () => {
    const { log, j } = drive(journal([['U1'], ['U2'], ['U3', 'U4', 'U5', 'U6']]), { hoursPerStep: 9, goOn: false });
    expect(log.slice(-3)).toEqual(['ask', 'publish', 'finish']);
    expect(j.publish_count).toBeGreaterThan(0);
    expect(j.publish_count).toBeLessThan(3);
  });
  test('"no" with nothing ready ends without a publication', () => {
    const { j } = drive(journal([['U1', 'U2', 'U3', 'U4']]), { hoursPerStep: 20, goOn: false });
    expect(j.outcome).toBe('stopped');
  });
});

test('whatever the agents answer, a run ends', () => {
  let seed = 7;
  const random = () => (seed = (seed * 48271) % 2147483647) / 2147483647;
  const chance = (p: number) => random() < p;
  let longest = 0;
  for (let i = 0; i < 3000; i += 1) {
    const bad = random();
    const prs = 1 + Math.floor(random() * 6);
    const units = Array.from({ length: prs }, (_, p) => Array.from({ length: 1 + Math.floor(random() * 5) }, (_, u) => `U${p}${u}`));
    const j = journal(units, Array.from({ length: Math.floor(random() * 6) }, (_, s) => [`AE${s}`, [`U${Math.floor(random() * prs)}0`]]));
    const { steps } = drive(j, {
      author: () => {
        const review = { rounds: 2, problem: chance(bad * 0.4) ? 'no report' : '', failures: chance(0.5) ? 1 : 2, findings: chance(bad) ? [{ id: 'a', gating: chance(0.5), line: 'f' }] : [] };
        const answered = said({
          status: chance(bad * 0.4) ? (chance(0.5) ? 'stuck' : 'failed') : 'done', sign_in: chance(bad * 0.1) ? 'Codex' : '', rerun: chance(0.5), affected: chance(0.5) ? ['AE0', 'AE1'] : [],
          not_ours: chance(0.1) ? [{ name: 'e2e', pr: 100 }] : [], older: chance(0.3) ? [{ id: 'L1', why: 'w' }] : [], unconfirmed: chance(0.2) ? [{ id: 'AE0', why: 'w' }, { id: 'R1', why: 'w' }] : [],
        });
        return [chance(bad * 0.3) ? null : answered, facts({ moved: chance(0.4), files: chance(0.6) ? ['a.ts'] : [], problem: chance(bad * 0.4) ? 'broken' : '', review })];
      },
      decision: () => (chance(0.1) ? null : chance(0.5) ? 'continue' : 'stop'),
      qa: () => (chance(bad) ? (chance(0.5) ? 'fail' : 'blocked') : 'pass'), looks: () => (chance(bad * 0.3) ? [`look ${Math.floor(random() * 5)}`] : []), signIn: () => (chance(bad * 0.1) ? 'QA' : ''),
      requirement: () => (chance(0.1) ? null : chance(bad) ? 'not-met' : 'met'), watch: () => ({ red: chance(bad) ? ['e2e'] : [], comments: chance(bad) ? 3 : 0, sign_in: chance(bad * 0.1) ? 'GitHub' : '' }),
      goOn: chance(0.7), hoursPerStep: random() * 2, newRun: () => chance(0.03),
    }, 1200);
    longest = Math.max(longest, steps.length);
    expect(['published', 'not-published', 'stopped']).toContain(j.outcome);
    expect(j.publish_count > 0 || j.outcome === 'stopped').toBe(true);
    expect(new Set(j.scenarios.map(keyOf)).size).toBe(j.scenarios.length);
    if (j.outcome === 'published') continue;
    // What ended a run without its pull requests published is tried again in a new one.
    goOn(j, 0);
    drive(j, {}, 1200);
    expect(j).toMatchObject({ outcome: 'published' });
  }
  console.log(`longest random run: ${longest} steps`);
  // The loop group's max_iterations stays above this.
  expect(longest).toBeLessThan(1000);
}, 30_000);
