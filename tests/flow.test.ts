import { describe, expect, test } from 'bun:test';
import { answer, applyAuthor, applyChecks, applyDecision, applyReplay, applyReview, applyValidation, applyWatch, unitLeft, type AuthorResult, drafts, type Facts, goOn, leftovers, LIMITS, lookFirst, needsLook, nextStep, reviewToStart } from '../workflows/.shared/flow.ts';
import type { Journal, Step } from '../workflows/.shared/journal.ts';
import { keyOf } from '../workflows/.shared/journal.ts';
import type { Reviewed } from '../workflows/.shared/review-loop.ts';

const HOUR = 3_600_000;
function journal(units: string[][] = [['U1', 'U2'], ['U3']], scenarios: [string, string[]][] = [['AE1', ['U1']], ['AE2', ['U3']]]): Journal {
  return {
    base: 'base', started: 0, deadline: 48 * HOUR, stage: 'build',
    prs: units.map((ids, i) => ({ name: `slice-${i + 1}`, title: '', branch: `b${i + 1}`, units: ids.map(id => ({ id, title: id, done: false, left: false, files: [] })), status: 'building' as const, failed_checks: 0, checks_open: '', advised: false, app_started: false })),
    review_rounds: LIMITS.reviewRounds, loops: {}, todo: [], step: null, advice: null, number: 0, applied: 0, job: null,
    scenarios: scenarios.map(([id, of]) => ({ id, device: 'desktop', title: id, units: of, status: 'pending' as const, observed: '', test: '' })),
    requirement_ids: ['R1', 'R2'], requirements: {}, requirements_checked: false, fix_rounds: 0, replayed: false, stale: [], pushes: 0, open: 0, delivery_bug_fixed: false, reruns: 0,
    red: [], not_ours: [], known_red: [], ci_unsure: [], comments_left: 0, unpushed: [], unreviewed: [],
    stopped: false, new_author: false, mcp_down: [], publish_count: units.length, outcome: '', reason: '',
  };
}
const said = (over: Partial<AuthorResult> = {}): AuthorResult => ({ status: 'done', summary: 'did it', stop: false, prose_only: false, widened: false, unconfirmed: [], not_ours: [], rerun: false, remarks: [], ...over });
const facts = (over: Partial<Facts> = {}): Facts => ({ problem: '', touched: [], moved: over.touched ?? [], files: ['a.ts'], top: 'top', ...over });
const round = (blocking = 0): Reviewed => ({ complete: true, clean: blocking === 0, blocking, minor: 0, report: 'r.md', list: '' });

type World = {
  author: (step: Step, j: Journal) => [AuthorResult | null, Facts];
  checks: (step: Step, j: Journal) => boolean;
  /** Whether advisory_checks have something to say, in their one run. */
  advice: () => boolean;
  review: (key: string, j: Journal) => Reviewed | null;
  decision: (step: Step) => 'continue' | 'stop' | null;
  qa: (key: string, j: Journal) => 'pass' | 'fail' | 'blocked';
  requirement: (id: string, j: Journal) => 'met' | 'not-met' | 'unclear' | null;
  /** null: the recording could not run. */
  replay: (key: string) => boolean | null;
  /** Red checks: `name`, or `name@place in the stack`. */
  watch: (j: Journal) => { red: string[]; comments: number; unsure?: string[] };
  goOn: boolean;
  /** Whether the run is stopped in this step and goes on in a new one, without the review under way. */
  newRun: () => boolean;
  /** Steps the author takes while a background review runs. */
  reviewSteps: number;
  hoursPerStep: number;
};
const calm: World = {
  author: step => [said(), facts({ files: step.kind === 'publish' ? [] : ['a.ts'], touched: step.kind === 'fix-review' || step.kind === 'fix-checks' ? [step.pr ?? 0] : step.kind.startsWith('fix') ? [0] : [] })],
  checks: () => true, advice: () => false, review: () => round(), decision: () => 'continue', qa: () => 'pass', requirement: () => 'met', replay: () => true, watch: () => ({ red: [], comments: 0 }), goOn: true, newRun: () => false, reviewSteps: 1, hoursPerStep: 0,
};
/** Drives the rules as pick and record do, and returns the steps taken. */
function drive(j: Journal, over: Partial<World> = {}, most = 400) {
  const world = { ...calm, ...over };
  const log: string[] = [];
  const steps: Step[] = [];
  const remarks: string[] = [];
  let now = 0;
  let reviewing = 0;
  const collect = () => {
    if (j.job && reviewing <= 0) remarks.push(...applyReview(j, world.review(j.job.key, j)).map(l => l.text));
  };
  const start = () => {
    const key = reviewToStart(j);
    if (key) {
      j.job = { key, dir: '', pid: 0, started: now, outdated: false };
      reviewing = world.reviewSteps;
      log.push(`review ${key}`);
    }
  };
  while (steps.length < most) {
    now += world.hoursPerStep * HOUR;
    reviewing -= 1;
    collect();
    let step = nextStep(j, now);
    start();
    if (needsLook(j, step)) step = lookFirst(step);
    j.step = step;
    steps.push(step);
    log.push([step.kind, step.unit ?? step.key ?? step.scenarios?.join('+') ?? step.prs?.map(p => `pr-${p + 1}`).join('+') ?? ''].join(' ').trim());
    if (step.kind === 'finish') return { log, steps, j, remarks };
    if (world.newRun()) {
      j.job = null;
      goOn(j, now);
      log.push('new run');
      continue;
    }
    if (step.kind === 'ask') answer(j, world.goOn, now);
    else if (step.kind === 'wait-review') {
      reviewing = 0;
      j.step = null;
    } else if (step.kind === 'check') {
      // As check.ts: it stops at the first pull request the author has to look at.
      const results = [];
      for (const pr of step.prs ?? []) {
        const passed = world.checks(step, j);
        results.push({ pr, passed, app_started: true, log: 'x/check.log', advised: false, advice: '' });
        if (!passed && !j.prs[pr]?.checks_open) break;
      }
      if (results.every(r => r.passed || j.prs[r.pr]?.checks_open)) {
        for (const r of results.filter(r => r.passed && !j.prs[r.pr]?.advised)) {
          Object.assign(r, { advised: true, advice: world.advice() ? 'x/advice.log' : '' });
          if (r.advice) break;
        }
      }
      applyChecks(j, step, results);
    }
    else if (step.kind === 'consult') {
      const decision = world.decision(step);
      const { undo } = applyDecision(j, step, decision && { decision, guidance: 'g', spec_amendment: '' });
      if (undo && step.stuck?.kind === 'unit') unitLeft(j, step.stuck, world.author(step.stuck, j)[1]);
    } else if (step.kind === 'validate') {
      const ids = step.requirements === null ? ['R1', 'R2'] : (step.requirements ?? []);
      const items = ids.flatMap(id => { const status = world.requirement(id, j); return status ? [{ id, status, evidence: 'e' }] : []; });
      applyValidation(j, step, {
        qa: { problem: '', results: (step.scenarios ?? []).map(key => { const status = world.qa(key, j); return { id: key.split('@')[0] ?? '', device: 'desktop', status, observed: 'o', test: status === 'pass' ? `${key}.ts` : '' }; }) },
        requirements: ids.length ? { items, unrequested: [], deviations: [] } : null,
      });
    } else if (step.kind === 'replay') {
      const ran = (step.scenarios ?? []).map(key => ({ key, passed: world.replay(key) }));
      applyReplay(j, step, { error: ran.some(r => r.passed === null) ? 'the apps did not start' : '', passed: ran.filter(r => r.passed).map(r => r.key), failed: ran.filter(r => r.passed === false).map(({ key }) => ({ key, error: 'x' })) });
    }
    else if (step.kind === 'watch') { const { red, comments, unsure = [] } = world.watch(j); applyWatch(j, { red: red.map(each => { const [name = '', at = 0] = each.split('@'); return { name, pr: Number(at) + 100, at: Number(at), url: 'u' }; }), comments, unsure, remarks: [] }); } else remarks.push(...applyAuthor(j, step, ...world.author(step, j)).remarks.map(l => l.text));
  }
  throw new Error(`No end after ${most} steps:\n${log.slice(-40).join('\n')}`);
}
const count = (log: string[], start: string) => log.filter(line => line.startsWith(start)).length;

describe('the order of a run', () => {
  test('a clean run builds upwards, reviews beside the writing, checks once and publishes once', () => {
    const { log, j } = drive(journal());
    expect(log).toEqual([
      'unit U1', 'unit U2', 'check pr-1', 'review pr-1', 'unit U3', 'check pr-2', 'review pr-2', 'wait-review',
      'validate AE1@desktop+AE2@desktop', 'replay AE1@desktop+AE2@desktop', 'publish', 'watch', 'finish',
    ]);
    expect(j.outcome).toBe('published');
    expect(leftovers(j)).toEqual([]);
  });
  test('findings are fixed after the unit under way, checked, and reviewed again', () => {
    let rounds = 0;
    const { log } = drive(journal([['U1'], ['U2', 'U3']]), { review: key => round(key === 'pr-1' && rounds++ === 0 ? 2 : 0) });
    expect(log.slice(0, 8)).toEqual(['unit U1', 'check pr-1', 'review pr-1', 'unit U2', 'fix-review pr-1', 'check pr-1', 'review pr-1', 'unit U3']);
  });
  test('one review runs at a time, the lowest pull request first', () => {
    const { log } = drive(journal([['U1'], ['U2'], ['U3']]), { reviewSteps: 50 });
    expect(log.filter(l => l.startsWith('review') || l === 'wait-review')).toEqual(['review pr-1', 'wait-review', 'review pr-2', 'wait-review', 'review pr-3', 'wait-review']);
  });
});

describe('limits', () => {
  test('a review loop ends at eight rounds with the findings as a remark, and the run goes on', () => {
    const { log, j } = drive(journal([['U1']]), { review: () => round(1) });
    expect(count(log, 'review pr-1')).toBe(8);
    expect(j.loops['pr-1']?.outcome).toContain('the cap');
    expect(j.outcome).toBe('published');
  });
  test('checks that keep failing get five fixes, one decision, one more fix, then stay a remark', () => {
    const { log, j } = drive(journal([['U1']], []), { checks: () => false });
    expect(log.filter(l => l.startsWith('fix-checks')).length).toBe(LIMITS.checks);
    expect(count(log, 'consult')).toBe(1);
    expect(leftovers(j).map(l => l.text).join()).toContain('still fail after 6 runs');
    expect(drafts(j)).toEqual([0]);
    expect(j.outcome).toBe('published');
  });
  test('checks the author finds nothing to change for get an independent decision, then stay a remark', () => {
    const { log, j } = drive(journal([['U1']], []), { checks: () => false, author: () => [said(), facts()] });
    expect(log.slice(0, 5)).toEqual(['unit U1', 'check pr-1', 'fix-checks', 'consult', 'fix-checks']);
    expect(count(log, 'check')).toBe(2);
    expect(drafts(j)).toEqual([0]);
  });
  test('QA bugs get three rounds of fixes, an independent look before the third, then a draft', () => {
    const { log, steps, j } = drive(journal(), { qa: key => (key.startsWith('AE2') ? 'fail' : 'pass') });
    expect(count(log, 'fix-validation')).toBe(LIMITS.fixRounds);
    const rounds = steps.map(s => s.kind).filter(k => k === 'fix-validation' || k === 'consult');
    expect(rounds).toEqual(['fix-validation', 'fix-validation', 'consult', 'fix-validation']);
    expect(steps.filter(s => s.kind === 'validate').map(s => s.scenarios)).toEqual([['AE1@desktop', 'AE2@desktop'], ['AE2@desktop'], ['AE2@desktop'], ['AE2@desktop']]);
    expect(drafts(j)).toEqual([1]);
    expect(leftovers(j).map(l => l.text).join()).toContain('AE2');
  });
  test('each round of fixes gets one review loop over all its fixes', () => {
    let failed = false;
    const { log } = drive(journal(), { qa: key => (key.startsWith('AE1') && !failed ? ((failed = true), 'fail') : 'pass') });
    expect(log.filter(l => l.includes('fixes-'))).toEqual(['review fixes-1']);
  });
  test('three pushes answer everything, three more red CI alone, then CI stays red in the report', () => {
    const { log, steps, j } = drive(journal([['U1']], []), { watch: () => ({ red: ['e2e'], comments: 2 }) });
    expect(count(log, 'publish')).toBe(LIMITS.pushes + LIMITS.ciPushes);
    expect(steps.filter(s => s.kind === 'fix-delivery').map(s => s.only_ci)).toEqual([false, false, true, true, true]);
    expect(j.unreviewed.length).toBe(3);
    expect(leftovers(j)[0]?.text).toContain('CI is still red: e2e');
  });
  test('comments after the third push go to the report', () => {
    const { log, j } = drive(journal([['U1']], []), { watch: () => ({ red: [], comments: 1 }) });
    expect(count(log, 'publish')).toBe(3);
    expect(leftovers(j).map(l => l.text).join()).toContain('1 review comments were left unanswered');
  });
  test('a check that is red on the base branch too is not fixed twice', () => {
    const { log, j } = drive(journal([['U1']], []), { watch: () => ({ red: ['flaky'], comments: 0 }), author: step => [said(step.kind === 'fix-delivery' ? { not_ours: [{ name: 'flaky', pr: 100 }] } : {}), facts()] });
    expect(count(log, 'fix-delivery')).toBe(1);
    expect(leftovers(j).map(l => l.text).join()).toContain('fail on the base branch too');
  });
});

describe('what a verdict holds for', () => {
  test('a fix below has the finished top checked too, for it holds all the code', () => {
    let rounds = 0;
    const { steps } = drive(journal([['U1'], ['U2']], []), { reviewSteps: 5, review: key => round(key === 'pr-1' && rounds++ === 0 ? 1 : 0) });
    const fixed = steps.findIndex(s => s.kind === 'fix-review');
    expect(steps.slice(fixed + 1, fixed + 3).map(s => [s.kind, s.prs])).toEqual([['check', [0]], ['check', [1]]]);
  });
  test('a pull request changed from above after its review ended is reviewed again', () => {
    const { log } = drive(journal([['U1'], ['U2', 'U3']], []), { author: step => [said(), facts({ touched: step.unit === 'U3' ? [0, 1] : [] })] });
    expect(count(log, 'review pr-1')).toBe(2);
    expect(count(log, 'check pr-1')).toBe(2);
  });
  test('a pull request changed while its review runs is reviewed again', () => {
    const { log } = drive(journal([['U1'], ['U2', 'U3']], []), { reviewSteps: 3, author: step => [said(), facts({ touched: step.unit === 'U2' ? [0, 1] : [] })] });
    expect(count(log, 'review pr-1')).toBe(2);
  });
  test('a pull request changed after a round with findings is reviewed again, though the findings change nothing more', () => {
    let rounds = 0;
    const { log, j, remarks } = drive(journal([['U1'], ['U2', 'U3']], []), {
      reviewSteps: 2, review: key => round(key === 'pr-1' && rounds++ === 0 ? 1 : 0),
      author: step => [said(), facts({ touched: step.unit === 'U2' ? [0, 1] : [] })],
    });
    expect(log.slice(log.indexOf('fix-review pr-1'))).toContain('review pr-1');
    expect(j.loops['pr-1']).toMatchObject({ round: 2, outcome: 'clean after 2 rounds', outdated: false });
    expect(remarks).toEqual([]);
  });
  test('a review that did not complete says nothing when the changed code is reviewed again', () => {
    let rounds = 0;
    const { j, remarks } = drive(journal([['U1'], ['U2', 'U3']], []), {
      reviewSteps: 3, review: key => ({ ...round(), complete: key !== 'pr-1' || rounds++ > 0 }),
      author: step => [said(), facts({ touched: step.unit === 'U2' ? [0, 1] : [] })],
    });
    expect(j.loops['pr-1']?.outcome).toContain('clean after');
    expect(remarks).toEqual([]);
  });
  test('what a unit given up had changed below it is checked and reviewed again', () => {
    const { log } = drive(journal([['U1'], ['U2', 'U3']], []), { decision: () => 'stop', author: step => (step.unit === 'U2' ? [said({ status: 'stuck' }), facts({ touched: [0, 1] })] : [said(), facts()]) });
    expect([count(log, 'check pr-1'), count(log, 'review pr-1')]).toEqual([2, 2]);
  });
  test('an app that started is started again on code that changed', () => {
    const { steps, j } = drive(journal([['U1']], []), { checks: () => false, decision: () => 'stop' });
    expect(steps.map(s => s.kind)).toContain('fix-checks');
    expect(j.prs[0]?.app_started).toBe(true);
    applyAuthor(Object.assign(j, { stage: 'publish', red: [{ name: 'e2e', pr: 100, at: 0, url: 'u' }], todo: [{ kind: 'fix-delivery', only_ci: false }] }), { kind: 'fix-delivery', attempt: 1, consulted: false, note: '' }, said(), facts({ touched: [0] }));
    expect(j.prs[0]?.app_started).toBe(false);
  });
  test('a review that dies is started once more, then left as a remark', () => {
    let deaths = 1;
    expect(drive(journal([['U1']], []), { review: () => (deaths-- > 0 ? null : round()) }).j.loops['pr-1']?.outcome).toBe('clean after 1 rounds');
    const { log, j } = drive(journal([['U1']], []), { review: () => null });
    expect(count(log, 'review pr-1')).toBe(2);
    expect(j.loops['pr-1']?.outcome).toContain('could not complete');
  });
  test('a requirement without a verdict is told as not shown, and starts no fix', () => {
    const { log, j } = drive(journal([['U1']], []), { requirement: id => (id === 'R1' ? 'met' : null) });
    expect(count(log, 'fix-validation')).toBe(0);
    expect(leftovers(j).map(l => l.text)).toEqual(['Requirement R2 could not be shown met: The requirements check gave no verdict on it.']);
  });
  test('a check known to fail on the base branch is looked at anew after each push', () => {
    const { log, j } = drive(journal([['U1']], []), { watch: at => ({ red: ['flaky'], comments: at.pushes === 1 ? 1 : 0 }), author: step => [said(step.kind === 'fix-delivery' ? { not_ours: [{ name: 'flaky', pr: 100 }] } : {}), facts({ touched: step.kind === 'fix-delivery' ? [0] : [] })] });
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
  test('a fix of the commits alone, such as their messages, is checked and pushed too', () => {
    const { log } = drive(journal([['U1'], ['U2']], []), { watch: at => ({ red: at.pushes === 1 ? ['commitlint'] : [], comments: 0 }), author: step => [said(), facts({ moved: step.kind === 'fix-delivery' ? [0, 1] : [], files: step.kind === 'unit' ? ['a.ts'] : [] })] });
    expect(log.slice(-6)).toEqual(['watch', 'fix-delivery', 'check pr-1+pr-2', 'publish', 'watch', 'finish']);
  });
  test('commits rewritten below the code a fix changed are checked too, those above it are not', () => {
    const { log } = drive(journal([['U1'], ['U2'], ['U3'], ['U4']], []), { watch: at => ({ red: at.pushes === 1 ? ['e2e'] : [], comments: 0 }), author: step => [said(), facts(step.kind === 'fix-delivery' ? { touched: [1], moved: [0, 1, 2, 3] } : {})] });
    expect(log).toContain('check pr-1+pr-2+pr-4');
  });
  test('a later push that was refused leaves no draft to be made ready', () => {
    const { j } = drive(Object.assign(journal([['U1']], []), { open: 1 }), { watch: () => ({ red: ['e2e'], comments: 0 }), decision: () => 'stop', author: (step, at) => (step.kind === 'publish' && at.pushes > 0 ? [said({ status: 'stuck' }), facts({ problem: 'uncommitted changes' })] : [said(), facts({ touched: step.kind === 'fix-delivery' ? [0] : [] })]) });
    expect(j).toMatchObject({ outcome: 'published', pushes: 1, open: 0 });
  });
  test('a check that fails on the base branch excuses only the pull request it was compared on', () => {
    const { j } = drive(journal([['U1'], ['U2']], []), { watch: () => ({ red: ['e2e@0', 'e2e@1'], comments: 0 }), author: step => [said(step.kind === 'fix-delivery' ? { not_ours: [{ name: 'e2e', pr: 100 }] } : {}), facts()] });
    expect(drafts(j, true)).toEqual([1]);
    expect(leftovers(j).map(l => l.text).join()).toContain('These checks fail on the base branch too, so they are not this change\'s: e2e on #100.');
  });
  test('a recording that failed on the finished code, and that no tester could check again, keeps a draft', () => {
    let replays = 0;
    const { j } = drive(journal(), { replay: key => !key.startsWith('AE1') || replays++ > 0, qa: (key, at) => (at.replayed && key.startsWith('AE1') ? 'blocked' : 'pass') });
    expect(j.scenarios[0]).toMatchObject({ status: 'unproven', observed: expect.stringContaining('Its recording failed on the finished code: x') });
    expect(drafts(j)).toEqual([0]);
    expect(leftovers(j).map(l => l.text)).toContain('This pull request is left a draft: QA scenario AE1 (desktop) failed, and nobody could check it again.');
  });
  test('recordings that could not run on the finished code are checked by a tester, and until then are no pass', () => {
    let replays = 0;
    const { log, j } = drive(journal(), { replay: () => (replays++ > 0 ? true : null) });
    expect(count(log, 'validate')).toBe(2);
    expect(j.scenarios.every(s => s.status === 'pass')).toBe(true);
    replays = 0;
    const down = drive(journal(), { replay: () => null, qa: (_, at) => (at.replayed ? 'blocked' : 'pass') });
    expect(down.j.scenarios.map(s => s.status)).toEqual(down.j.scenarios.map(() => 'blocked'));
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
  test('a bug the author cannot reproduce changes nothing and is told as not confirmed', () => {
    const { log, j } = drive(journal(), { qa: key => (key.startsWith('AE1') ? 'fail' : 'pass'), author: step => [said(step.kind === 'fix-validation' ? { unconfirmed: [{ id: 'AE1', why: 'works' }] } : {}), facts()] });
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
  });
  test('what a push hook had fixed is replayed, and a bug it brought is fixed and pushed again', () => {
    const { log } = drive(journal(), {
      author: (step, j) => [said(), facts({ files: step.kind === 'publish' && j.pushes ? [] : ['a.ts'], touched: step.kind.startsWith('fix') ? [0] : [] })],
      replay: (() => { let runs = 0; return () => ![3, 4].includes(++runs); })(),
      qa: (key, j) => (key.startsWith('AE1') && j.stage === 'publish' && !j.delivery_bug_fixed ? 'fail' : 'pass'),
    });
    expect(log.slice(9)).toEqual(['replay AE1@desktop+AE2@desktop', 'publish', 'replay AE1@desktop+AE2@desktop', 'validate AE1@desktop+AE2@desktop', 'fix-validation', 'check pr-1+pr-2', 'validate AE1@desktop', 'replay AE1@desktop+AE2@desktop', 'publish', 'watch', 'finish']);
  });
  test('a recording that fails in the last replay is judged by a tester once', () => {
    let broken = true;
    const { log } = drive(journal(), { replay: key => !(key.startsWith('AE1') && broken && !(broken = false)) });
    expect(log.slice(-5)).toEqual(['replay AE1@desktop+AE2@desktop', 'validate AE1@desktop', 'publish', 'watch', 'finish']);
  });
  test('while publishing, only recordings the fix may touch run again, and a bug there gets one fix', () => {
    const j = journal();
    let pushed = 0;
    const { log } = drive(j, {
      author: (step, at) => {
        if (step.kind === 'publish') pushed += 1;
        return [said(), facts({ touched: step.kind.startsWith('fix') ? [0] : [], files: step.kind === 'unit' ? [`${step.unit}.ts`] : step.kind.startsWith('fix') ? ['U1.ts'] : [], top: String(at.number) })];
      },
      watch: () => ({ red: pushed === 1 ? ['unit'] : [], comments: 0 }),
      replay: key => !(key.startsWith('AE1') && pushed === 1),
      qa: key => (key.startsWith('AE1') && pushed === 1 ? 'fail' : 'pass'),
    });
    const after = log.slice(log.indexOf('fix-delivery'));
    expect(after).toEqual(['fix-delivery', 'check pr-1+pr-2', 'replay AE1@desktop', 'validate AE1@desktop', 'fix-validation', 'check pr-1+pr-2', 'validate AE1@desktop', 'publish', 'watch', 'finish']);
    expect(drafts(j)).toEqual([0]);
  });
});

describe('the pause', () => {
  test('it comes only between steps after 48 hours, and "yes" gives as long again', () => {
    const { log, j } = drive(journal(), { hoursPerStep: 10 });
    expect(count(log, 'ask')).toBeGreaterThan(1);
    expect(j.outcome).toBe('published');
  });
  test('"no" publishes the pull requests that are ready and says what is not', () => {
    const { log, j } = drive(journal([['U1'], ['U2'], ['U3', 'U4', 'U5', 'U6']]), { hoursPerStep: 7, goOn: false });
    expect(log.slice(-3)).toEqual(['ask', 'publish', 'finish']);
    expect(j.publish_count).toBeGreaterThan(0);
    expect(j.publish_count).toBeLessThan(3);
    expect(drafts(j)).toContain(0);
  });
  test('"no" with nothing ready ends without a publication', () => {
    const { j } = drive(journal([['U1', 'U2', 'U3', 'U4']]), { hoursPerStep: 20, goOn: false });
    expect(j.outcome).toBe('stopped');
  });
});

test('a fix made on advice is checked as a whole: what it broke in any pull request takes all of it back', () => {
  const j = journal([['U1'], ['U2']], []);
  j.step = { kind: 'advice', attempt: 1, consulted: false, note: '', pr: 1, log: 'x/advice.log', prs: [0, 1], before: { b1: '1', b2: '2' } };
  Object.assign(j.prs[0] as object, { status: 'done', advised: true });
  Object.assign(j.prs[1] as object, { status: 'checking', advised: true });
  for (const unit of j.prs.flatMap(pr => pr.units)) unit.done = true;
  applyAuthor(j, j.step, said(), facts({ touched: [0], moved: [0, 1], files: ['a.ts'] }));
  const check = nextStep(j, 0);
  expect(check).toMatchObject({ kind: 'check', prs: [0, 1] });
  const result = (pr: number, passed: boolean) => ({ pr, passed, app_started: false, log: 'x/check.log', advised: false, advice: '' });
  const applied = applyChecks(j, check, [result(0, true), result(1, false)]);
  expect(applied).toMatchObject({ undo: 'all', remarks: [{ scope: 'slice-2' }] });
  expect(j).toMatchObject({ advice: null, step: null, prs: [{ failed_checks: 0 }, { failed_checks: 0, checks_open: '' }] });
  // The same failure without such a fix is the pull request's own.
  expect(applyChecks(j, check, [result(0, true), result(1, false)])).toEqual({ remarks: [] });
  expect(j.prs[1]?.failed_checks).toBe(1);
});

test('a pull request that did not pass before the advice fails on its own account, and the fix stays', () => {
  const result = (pr: number, passed: boolean, advice = '') => ({ pr, passed, app_started: false, log: 'x/check.log', advised: Boolean(advice), advice });
  for (const [status, checks_open] of [['checking', ''], ['done', 'given up']] as const) {
    const j = journal([['U1'], ['U2']], []);
    Object.assign(j.prs[0] as object, { status: 'checking' });
    Object.assign(j.prs[1] as object, { status, checks_open });
    for (const unit of j.prs.flatMap(pr => pr.units)) unit.done = true;
    applyChecks(j, nextStep(j, 0), [result(0, true, 'x/advice.log')]);
    const advice = nextStep(j, 0);
    expect(advice).toMatchObject({ kind: 'advice', prs: [0] });
    applyAuthor(j, advice, said(), facts({ touched: [0], moved: [0, 1], files: ['a.ts'] }));
    const check = nextStep(j, 0);
    expect(check).toMatchObject({ kind: 'check', prs: [0, 1] });
    expect(applyChecks(j, check, [result(0, true), result(1, false)])).toEqual({ remarks: [] });
    expect(j).toMatchObject({ advice: null, step: { kind: 'fix-checks', pr: 1 }, prs: [{ failed_checks: 0 }, { failed_checks: 1 }] });
  }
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
        const touched = units.map((_, at) => at).filter(() => chance(0.4));
        return [chance(bad * 0.3) ? null : said({ status: chance(bad * 0.4) ? (chance(0.5) ? 'stuck' : 'failed') : 'done', stop: chance(0.1), prose_only: chance(0.1), widened: chance(0.3), rerun: chance(0.5), not_ours: chance(0.1) ? [{ name: 'e2e', pr: 100 }] : [], unconfirmed: chance(0.2) ? [{ id: 'AE0', why: 'w' }, { id: 'R1', why: 'w' }] : [] }), facts({ touched, files: touched.map(at => `${at}.ts`), problem: chance(bad * 0.4) ? 'broken' : '' })];
      },
      checks: () => !chance(bad), advice: () => chance(bad), review: () => (chance(bad * 0.2) ? null : round(chance(bad) ? 1 : 0)), decision: () => (chance(0.1) ? null : chance(0.5) ? 'continue' : 'stop'),
      qa: () => (chance(bad) ? (chance(0.5) ? 'fail' : 'blocked') : 'pass'), requirement: () => (chance(0.1) ? null : chance(bad) ? 'not-met' : 'met'), replay: () => (chance(0.1) ? null : !chance(bad)), watch: () => ({ red: chance(bad) ? ['e2e'] : [], comments: chance(bad) ? 3 : 0 }),
      goOn: chance(0.7), reviewSteps: Math.floor(random() * 6), hoursPerStep: random() * 2, newRun: () => chance(0.03),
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
