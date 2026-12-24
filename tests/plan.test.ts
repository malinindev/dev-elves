import { describe, expect, test } from 'bun:test';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { runScript, scratch, writeJson } from './helpers.ts';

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
  test('a file no fixture gives is made by the author, once, however many scenarios need it', () => {
    const file = { name: 'two-pages.pdf', how: 'Join the first pages of a.pdf and b.pdf' };
    const { read } = run('auto', plan([], twoUnits, [scenario({ to_make: [file] }), scenario({ id: 'AE2', to_make: [file] })]));
    expect(read('qa/to-make.md')).toBe('- `two-pages.pdf`: Join the first pages of a.pdf and b.pdf');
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

describe('the end of the plan review', () => {
  const major = { id: 'g-1', severity: 'major', title: 'U3 reads a missing table', file: '/runs/1/revmux/tasks/plan/01/input/context/doc.md', line: 7, body: 'Why it fails.', fix: 'Read the other one.' };
  const minor = { id: 's-1', severity: 'minor', title: 'Name the hook', file: 'a.ts', line: 3 };
  function reviewed(rounds: (object[] | null)[], said: object | null) {
    const artifacts = join(scratch(), 'artifacts');
    rounds.forEach((findings, at) => {
      const round = join(artifacts, 'revmux', 'tasks', 'plan', `0${at + 1}-round`);
      mkdirSync(join(round, 'input'), { recursive: true });
      if (findings) writeJson(join(round, 'findings.json'), { sources: { expected: 2, reported: 2, degraded: [] }, findings });
    });
    const { output } = runScript('engineer-plan/scripts/reviewed.ts', { said: JSON.stringify(said) }, { artifacts });
    const read = (...file: string[]) => (existsSync(join(artifacts, ...file)) ? readFileSync(join(artifacts, ...file), 'utf8') : '');
    return { output, handed: read('plan', 'open-findings.md'), remarks: read('remarks.json') };
  }
  const over = (...fixed: string[]) => ({ sign_in: '', fixed, summary: 's' });

  test('serious findings of the last round go to the author of the code, whole, but those the planner answered', () => {
    const { output, handed, remarks } = reviewed([[major], [major, { ...major, id: 'g-2', severity: 'critical', title: 'The page shows through' }, minor]], over('g-1'));
    expect(output).toEqual({ done: true });
    expect(handed).toBe('### CRITICAL g-2: The page shows through\n\n- Where: doc.md:7\n\nWhy it fails.\n\nFix: Read the other one.\n');
    // Minor findings of the plan are nobody's work.
    expect(remarks).toBe('');
    expect(reviewed([[major], [minor]], over()).handed).toBe('');
  });
  test('a review that failed hands over what the last whole round found, and the pull request says so', () => {
    const { output, handed, remarks } = reviewed([[major], null], null);
    expect(output).toEqual({ done: true });
    expect(handed).toContain('### MAJOR g-1: ');
    expect(JSON.parse(remarks)).toEqual([expect.objectContaining({ text: 'The plan was not reviewed to the end: the round ended without a report.' })]);
    expect(reviewed([], null).remarks).toContain('no round of it was run');
  });
  test('a login that expired leaves the review open', () => {
    expect(reviewed([null], { ...over(), sign_in: 'Codex: run codex login' })).toEqual({ output: { done: false }, handed: '', remarks: '' });
  });
});
