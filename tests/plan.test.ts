import { describe, expect, test } from 'bun:test';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { outcomes, runScript, scratch } from './helpers.ts';

describe('plan result', () => {
  type Unit = { id: string; title: string; depends_on: string[] };
  const twoUnits: Unit[] = [{ id: 'U1', title: 'a', depends_on: [] }, { id: 'U2', title: 'b', depends_on: ['U1'] }];
  const scenario = (over: object = {}) => ({ id: 'AE1', criterion: 'R1', main: true, title: 'shows two decimals', devices: ['desktop'], units: ['U1'], steps: 'Enter 100, 10, 3. See 36.67.', ...over });
  const slice = (name: string, units: string[], over: object = {}) => ({ name, title: `Adds ${name}`, branch: `feature/${name}`, units, ...over });
  const plan = (slices: unknown[] = [], units = twoUnits, scenarios: unknown[] = [scenario()]) => ({ units, scenarios, slices, requirements: ['R1', 'R2', 'R1'], mcp: ['figma', 'figma'] });
  function run(stack: string, extracted: unknown = plan(), planned: object = { status: 'planned', reason: '' }) {
    const artifacts = join(scratch(), 'artifacts');
    writeFileSync(join(artifacts, 'doc.md'), '# plan');
    const inputs = { planned: JSON.stringify(planned), extracted: JSON.stringify(extracted), stack };
    const { output } = runScript('engineer-plan/scripts/result.ts', inputs, { artifacts });
    const read = (file: string) => readFileSync(join(artifacts, file), 'utf8');
    return { output, artifacts, read, prs: () => JSON.parse(read('plan/slices.json')).map((s: { units: Unit[] }) => s.units.map(u => u.id)) };
  }

  test('writes what later stages read, with no approval: one pull request with the name and branch the plan gives it', () => {
    const { output, read } = run('auto', plan([slice('totals', ['U1', 'U2'])]));
    expect(output).toEqual({ status: 'approved', reason: '', units: 2, prs: 1, scenarios: 1 });
    expect(JSON.parse(read('plan/slices.json'))).toEqual([{ name: 'totals', title: 'Adds totals', branch: 'feature/totals', units: [{ id: 'U1', title: 'a' }, { id: 'U2', title: 'b' }] }]);
    // Each of them gets a verdict once the code is written.
    expect(JSON.parse(read('plan/requirements.json'))).toEqual(['R1', 'R2']);
    // Those the author's steps wait for.
    expect(JSON.parse(read('plan/mcp.json'))).toEqual(['figma']);
    expect(read('plan/approved-doc.md')).toBe('# plan');
    expect(read('qa/scenarios.md')).toBe('## AE1: shows two decimals\n\nEnter 100, 10, 3. See 36.67.\n');
  });
  test('a scenario keeps the criterion it proves, the devices it makes sense on, the units it exercises and its files', () => {
    const files = [{ name: 'bad-line.csv', content: 'item,amount\nPizza;24\n' }];
    const { read } = run('auto', plan([], twoUnits, [scenario({ devices: ['desktop', 'mobile'], files })]));
    expect(JSON.parse(read('qa/scenarios.json'))).toEqual([{ id: 'AE1', criterion: 'R1', main: true, title: 'shows two decimals', devices: ['desktop', 'mobile'], units: ['U1'] }]);
    expect(JSON.parse(read('qa/scenario-files.json'))).toEqual([{ scenario: 'AE1', ...files[0] }]);
  });
  test('stack=always gives every unit a pull request, stack=never one to all', () => {
    expect(run('always').prs()).toEqual([['U1'], ['U2']]);
    expect(run('never', plan([slice('a', ['U1']), slice('b', ['U2'])])).prs()).toEqual([['U1', 'U2']]);
    expect(run('always', plan([], twoUnits.slice(0, 1))).prs()).toEqual([['U1']]);
  });
  test('stack=auto follows the slices of the plan, units within one in dependency order', () => {
    expect(run('auto').prs()).toEqual([['U1', 'U2']]);
    const units = [{ id: 'U1', title: 'a', depends_on: ['U2'] }, { id: 'U2', title: 'b', depends_on: [] }, { id: 'U3', title: 'c', depends_on: ['U1'] }];
    expect(run('auto', plan([slice('a', ['U1', 'U2']), slice('b', ['U3'])], units)).prs()).toEqual([['U2', 'U1'], ['U3']]);
  });
  test('slices a stack cannot honour give way to a pull request per unit, in dependency order', () => {
    const units = [{ id: 'U1', title: 'a', depends_on: ['U2'] }, { id: 'U2', title: 'b', depends_on: [] }];
    expect(run('auto', plan([slice('a', ['U1']), slice('b', ['U2'])], units)).prs()).toEqual([['U2'], ['U1']]);
    expect(run('auto', plan([slice('a', ['U1']), slice('b', ['U1', 'U2'])])).prs()).toEqual([['U1'], ['U2']]);
  });
  test('a plan that names a unit or a scenario twice is blocked', () => {
    expect(run('auto', plan([], [twoUnits[0], twoUnits[0]] as Unit[])).output).toMatchObject({ status: 'blocked', reason: 'The plan names a unit twice: U1, U1' });
    expect(run('auto', plan([], twoUnits, [scenario(), scenario()])).output).toMatchObject({ status: 'blocked' });
  });
  test('a plan that could not be written, or a task that needs a specification first, says why and writes nothing', () => {
    const blocked = run('auto', null, { status: 'blocked', reason: 'R3 cannot work' });
    expect(blocked.output).toMatchObject({ status: 'blocked', reason: 'R3 cannot work', units: 0 });
    expect(existsSync(join(blocked.artifacts, 'plan', 'slices.json'))).toBe(false);
    expect(run('auto', null, { status: 'needs-spec', reason: 'no direction' }).output).toMatchObject({ status: 'needs-spec', reason: 'no direction' });
  });
});

describe("the plan's review loop", () => {
  const major = { id: 'g-1', severity: 'major', title: 'U3 reads a missing table', file: 'plan.md' };
  const minor = { id: 's-1', severity: 'minor', title: 'Name the hook', file: 'a.ts', line: 3 };
  /** The loop's steps: `review` judges a round, `fix` the planner's answer to it, `ended` what is left. */
  function planLoop(rounds = '5') {
    const dir = scratch();
    const artifacts = join(dir, 'artifacts');
    let round = 0;
    const review = (findings: { id: string; severity: string; title: string }[], complete = true) => {
      round += 1;
      const list = join(artifacts, `findings-${round}.json`);
      writeFileSync(list, JSON.stringify(findings));
      writeFileSync(list.replace('.json', '.md'), findings.map(f => `### ${f.severity.toUpperCase()} ${f.id}: ${f.title}\n\nWhy it fails.\n\n### In the page\n\nIt shows.\n`).join('\n'));
      const blocking = findings.filter(f => ['critical', 'major'].includes(f.severity)).length;
      const reviewed = { complete, clean: blocking === 0, blocking, minor: findings.length - blocking, report: '/r/findings.md', list };
      return runScript('engineer-plan/scripts/review-decide.ts', { reviewed: JSON.stringify(reviewed), review_rounds: '8', plan_review_rounds: rounds }, { artifacts }).output;
    };
    // As Engineering includes the plan stage; the stage's own revision step is not the loop's.
    const fix = (answer: object | null, ended = 'false') => {
      const listing = outcomes(dir, [
        { node_id: 'plan__revise', state: 'completed', output: { status: 'fixed' } },
        answer ? { node_id: 'plan__review.revise', state: 'completed', output: answer } : { node_id: 'plan__review.revise', state: 'failed' },
      ]);
      return runScript('engineer-plan/scripts/review-fixed.ts', { ended }, { artifacts, env: { NODE_OUTCOMES_FILE: listing } }).output;
    };
    const ended = (nodes: unknown[]) =>
      runScript('engineer-plan/scripts/review-ended.ts', {}, { artifacts, env: { NODE_OUTCOMES_FILE: outcomes(dir, nodes), ARCHON_NODE_EXECUTION: JSON.stringify({ path: 'plan__review-ended' }) } }).output;
    const file = join(artifacts, 'remarks.json');
    const remarks = (): string[] => (existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')).map((r: { scope: string; text: string }) => `${r.scope}: ${r.text}`) : []);
    const handed = () => (existsSync(join(artifacts, 'plan', 'open-findings.md')) ? readFileSync(join(artifacts, 'plan', 'open-findings.md'), 'utf8') : '');
    return { review, fix, ended, remarks, handed };
  }
  const fixed = { status: 'fixed', summary: 's' };

  test('a round with no critical or major finding ends the loop; its minor findings are open remarks', () => {
    const l = planLoop();
    // The reviewers read a copy of the plan: its remark names the plan.
    expect(l.review([minor, { ...minor, title: 'Say which plan', file: '../runs/1/revmux/tasks/plan/01/input/context/doc.md' }])).toEqual({ fix: false, done: true });
    // The step after the planner runs every round: after one that ended the loop it only says so.
    expect(l.fix(null, 'true')).toEqual({ done: true });
    expect(l.remarks()).toEqual(['whole change: Plan review: [minor] Name the hook (a.ts:3)', 'whole change: Plan review: [minor] Say which plan (doc.md:3)']);
  });
  test('gating findings are fixed and reviewed again, five rounds at most', () => {
    const l = planLoop();
    for (let round = 1; round < 5; round += 1) {
      expect(l.review([major])).toEqual({ fix: true, done: false });
      expect(l.fix(fixed)).toEqual({ done: false });
    }
    expect(l.remarks()).toEqual([]);
    expect(l.review([major])).toEqual({ fix: false, done: true });
    expect(l.remarks()).toEqual([
      'whole change: Plan review: The review loop stopped after 5 rounds, the cap, with these findings open:',
      'whole change: Plan review: [major] U3 reads a missing table (plan.md)',
    ]);
  });
  test('critical and major findings of the last round go to the author of the code, whole; a clean end hands over nothing', () => {
    const l = planLoop('2');
    l.review([major]);
    l.fix(fixed);
    expect(l.handed()).toBe('');
    l.review([{ ...major, id: 'g-2', severity: 'critical', title: 'The page shows through' }, minor]);
    expect(l.handed()).toBe('### CRITICAL g-2: The page shows through\n\nWhy it fails.\n\n### In the page\n\nIt shows.\n\n');
    const clean = planLoop();
    clean.review([minor]);
    expect(clean.handed()).toBe('');
  });
  test('findings the plan was fixed for are not handed to the author when the next round dies; those of a failed fix are', () => {
    const died = [{ node_id: 'plan__review', state: 'failed' }, { node_id: 'plan__review.round', state: 'failed', error: 'timed out' }];
    const l = planLoop();
    l.review([major]);
    l.fix(fixed);
    l.ended(died);
    expect(l.handed()).toBe('');
    const failed = planLoop();
    failed.review([major]);
    failed.fix(fixed);
    failed.review([{ ...major, id: 'g-2' }]);
    failed.fix(null);
    failed.ended(died);
    expect(failed.handed()).toContain('### MAJOR g-2: ');
  });
  test('a review that could not complete keeps what a failed fix left open, and brings back nothing that was fixed', () => {
    const l = planLoop();
    l.review([major]);
    l.fix(null);
    l.review([], false);
    expect(l.handed()).toContain('### MAJOR g-1: ');
    expect(l.remarks()).toContain('whole change: Plan review: [major] U3 reads a missing table (plan.md)');
    const answered = planLoop();
    answered.review([major]);
    answered.fix(fixed);
    answered.review([], false);
    expect(answered.handed()).toBe('');
    expect(answered.remarks()).toHaveLength(1);
  });
  test('what goes beyond the task is a remark at once, and the loop goes on', () => {
    const l = planLoop();
    l.review([major]);
    expect(l.fix({ ...fixed, remarks: ['A limit by file size: a large file may be slow'] })).toEqual({ done: false });
    expect(l.remarks()).toEqual(['whole change: Plan review, beyond the task: A limit by file size: a large file may be slow']);
  });
  test('plan_review_rounds may only lower the cap', () => {
    const l = planLoop('1');
    expect(l.review([major])).toEqual({ fix: false, done: true });
  });
  test("the planner's own stop, by revmux's rules, ends the loop with its reason", () => {
    const l = planLoop();
    l.review([major]);
    expect(l.fix({ status: 'stop', summary: 'g-1 asks to change the specification' })).toEqual({ done: true });
    expect(l.remarks()[0]).toBe("whole change: Plan review: The review loop stopped by revmux's rules: g-1 asks to change the specification");
  });
  test('after a fix that failed the plan is reviewed as it is; a second failure in a row ends the loop, open', () => {
    const l = planLoop();
    l.review([major]);
    expect(l.fix(null)).toEqual({ done: false });
    expect(l.review([major])).toEqual({ fix: true, done: false });
    expect(l.fix({ status: 'failed', summary: 'the plan would not parse' })).toEqual({ done: true });
    expect(l.remarks()).toEqual([
      'whole change: Plan review: Fixing the review findings failed twice, so they stay open: the plan would not parse',
      'whole change: Plan review: [major] U3 reads a missing table (plan.md)',
    ]);
  });
  test('a review that could not complete ends the loop with a remark, not a stop', () => {
    const l = planLoop();
    expect(l.review([major], false)).toEqual({ fix: false, done: true });
    expect(l.remarks()).toEqual([
      'whole change: Plan review: The code review (revmux) could not complete, so this code went on without a clean review. Its report: /r/findings.md',
      'whole change: Plan review: [major] U3 reads a missing table (plan.md)',
    ]);
  });
  test('a loop a failed step stopped leaves its open findings and the failure as remarks; one that completed, nothing', () => {
    const l = planLoop();
    l.review([major, minor]);
    expect(l.ended([{ node_id: 'plan__review', state: 'completed' }])).toEqual({ failed: false });
    expect(l.remarks()).toEqual([]);
    expect(l.ended([{ node_id: 'plan__review', state: 'failed' }, { node_id: 'plan__review.revise', state: 'failed', error: 'timed out' }])).toEqual({ failed: true });
    expect(l.remarks()).toEqual([
      'whole change: Plan review: It stopped, because revise (timed out) failed, with these findings open:',
      'whole change: Plan review: [major] U3 reads a missing table (plan.md)',
      'whole change: Plan review: [minor] Name the hook (a.ts:3)',
    ]);
  });
});
