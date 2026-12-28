import { describe, expect, test } from 'bun:test';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fakeTools, outcomes, runScript, scratch, writeJson } from './helpers.ts';

describe('plan result', () => {
  type Unit = { id: string; title: string; depends_on: string[] };
  const twoUnits: Unit[] = [{ id: 'U1', title: 'a', depends_on: [] }, { id: 'U2', title: 'b', depends_on: ['U1'] }];
  const scenario = (over: object = {}) => ({ id: 'AE1', criterion: 'R1', title: 'shows two decimals', devices: ['desktop'], units: ['U1'], steps: 'Enter 100, 10, 3. See 36.67.', ...over });
  const slice = (name: string, units: string[], over: object = {}) => ({ name, title: `Adds ${name}`, branch: `feature/${name}`, units, ...over });
  const plan = (slices: unknown[] = [], units = twoUnits, scenarios: unknown[] = [scenario()]) => ({ units, scenarios, videos: ['AE1'], slices, requirements: ['R1', 'R2', 'R1'], mcp: ['figma', 'figma'] });
  function run(stack: string, extracted: unknown = plan(), planned: object = {}, wrote: 'completed' | 'failed' = 'completed', brought: string[] = []) {
    const root = scratch();
    const artifacts = join(root, 'artifacts');
    const listing = outcomes(root, [{ node_id: 'plan__review.ask-review', state: wrote, output: wrote === 'completed' ? { sign_in: '', fixed: [], summary: '' } : undefined }]);
    writeFileSync(join(artifacts, 'doc.md'), '# plan');
    mkdirSync(join(root, 'test', 'fixtures'), { recursive: true });
    writeFileSync(join(root, 'test', 'fixtures', 'bill.csv'), 'item,amount');
    // The files of the task, where the planner puts them.
    mkdirSync(join(artifacts, 'qa', 'made'), { recursive: true });
    for (const name of brought) writeFileSync(join(artifacts, 'qa', 'made', name), name);
    const inputs = { task: 'Open the forms.\nThey are in /home/me/forms.', qa_fixtures: 'test/fixtures', planned: JSON.stringify({ status: 'planned', reason: '', sign_in: '', ...planned }), extracted: JSON.stringify(extracted), stack };
    const { output } = runScript('engineer-plan/scripts/result.ts', inputs, { artifacts, cwd: root, env: { NODE_OUTCOMES_FILE: listing } });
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
    expect(JSON.parse(read('qa/scenarios.json'))).toEqual([{ id: 'AE1', criterion: 'R1', main: true, place: 1, title: 'shows two decimals', devices: ['desktop', 'mobile'], units: ['U1'], needs: [] }]);
    expect(JSON.parse(read('qa/scenario-files.json'))).toEqual([{ scenario: 'AE1', ...files[0] }]);
  });
  test('three scenarios at most are recorded, in the order the plan gives', () => {
    const scenarios = ['AE1', 'AE2', 'AE3', 'AE4', 'AE5'].map(id => scenario({ id }));
    const { read } = run('auto', { ...plan([], twoUnits, scenarios), videos: ['AE4', 'QA9', 'AE1', 'AE4', 'AE5', 'AE2'] });
    const kept = (JSON.parse(read('qa/scenarios.json')) as { id: string; main: boolean; place: number }[]).map(s => [s.id, s.main, s.place]);
    expect(kept).toEqual([['AE1', true, 2], ['AE2', false, 0], ['AE3', false, 0], ['AE4', true, 1], ['AE5', true, 3]]);
  });
  test('a file no fixture gives is made by the author, once, however many scenarios need it', () => {
    const file = { name: 'two-pages.pdf', how: 'Join the first pages of a.pdf and b.pdf' };
    const { read } = run('auto', plan([], twoUnits, [scenario({ to_make: [file] }), scenario({ id: 'AE2', to_make: [file] })]));
    expect(read('qa/to-make.md')).toBe('- `two-pages.pdf`: Join the first pages of a.pdf and b.pdf');
  });
  test('a file a scenario needs and nobody has is seen right after the plan: the author gets its name and the task to find it by', () => {
    const files = [{ name: 'bad-line.csv', content: 'item' }];
    const to_make = [{ name: 'two-pages.pdf', how: 'Join a.pdf and b.pdf' }];
    const scenarios = [
      scenario({ needs: ['test/fixtures/bill.csv', 'form 1.pdf', 'bad-line.csv'], files }),
      scenario({ id: 'AE2', needs: ['form 1.pdf', 'form 2.pdf', 'two-pages.pdf'], to_make }),
      // Its own files are nobody else's, and a file of the repository outside qa_fixtures reaches no tester.
      scenario({ id: 'AE3', needs: ['form 2.pdf', 'bad-line.csv', 'base.csv'] }),
    ];
    const { read } = run('auto', plan([], twoUnits, scenarios), {}, 'completed', ['form 1.pdf']);
    const line = (name: string, ids: string) => `- \`${name}\`: ${ids} of \`qa/scenarios.md\` needs it, and it is nowhere. Find it by the task below, or make what the scenario needs.\n`;
    expect(read('qa/to-make.md')).toBe(`- \`two-pages.pdf\`: Join a.pdf and b.pdf\n${line('form 2.pdf', 'AE2, AE3')}${line('bad-line.csv', 'AE3')}${line('base.csv', 'AE3')}\nThe task, word for word:\n\n> Open the forms.\n> They are in /home/me/forms.`);
    expect(JSON.parse(read('qa/scenarios.json')).map((s: { needs: string[] }) => s.needs)).toEqual([['test/fixtures/bill.csv', 'form 1.pdf', 'bad-line.csv'], ['form 1.pdf', 'form 2.pdf', 'two-pages.pdf'], ['form 2.pdf', 'bad-line.csv', 'base.csv']]);
  });
  test('when every file is there, the author has none to make', () => {
    const { artifacts } = run('auto', plan([], twoUnits, [scenario({ needs: ['test/fixtures/bill.csv', 'form 1.pdf'] })]), {}, 'completed', ['form 1.pdf']);
    expect(existsSync(join(artifacts, 'qa', 'to-make.md'))).toBe(false);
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
    // One that waited for a sign-in was written after it, or still could not be.
    const waited = { status: 'blocked', reason: 'Figma asks to sign in', sign_in: 'Figma' };
    expect(run('auto', plan(), waited).output).toMatchObject({ status: 'approved', units: 2 });
    const unfinished = { status: 'blocked', reason: 'The plan was not finished after the sign-in: the step that was to finish it failed.' };
    for (const status of ['blocked', 'planned']) expect(run('auto', plan(), { ...waited, status }, 'failed').output).toMatchObject(unfinished);
    // A plan that waited for nothing is whole, whatever becomes of its review.
    expect(run('auto', plan(), {}, 'failed').output).toMatchObject({ status: 'approved' });
    expect(run('auto', plan([], [], []), waited).output).toMatchObject({ status: 'blocked', reason: 'Figma asks to sign in' });
    expect(run('auto', null, { status: 'needs-spec', reason: 'no direction' }).output).toMatchObject({ status: 'needs-spec', reason: 'no direction' });
  });
});

describe('the end of the plan review', () => {
  const major = { id: 'g-1', severity: 'major', title: 'U3 reads a missing table', file: '/runs/1/revmux/tasks/plan/01/input/context/doc.md', line: 7, body: 'Why it fails.', fix: 'Read the other one.' };
  const minor = { id: 's-1', severity: 'minor', title: 'Name the hook', file: 'a.ts', line: 3 };
  /** `said`: what the planner's step answered, null when it failed. */
  function reviewed(rounds: (object[] | { degraded: object[] } | null)[], said: object | null, signedOut = false, question = '') {
    const root = scratch();
    const artifacts = join(root, 'artifacts');
    fakeTools(join(root, 'bin'), signedOut ? ['codex'] : []);
    const listing = outcomes(root, [{ node_id: 'plan__review.ask-review', state: said ? 'completed' : 'failed', output: said ?? undefined }]);
    const env = { PATH: `${join(root, 'bin')}:${process.env.PATH}`, NODE_OUTCOMES_FILE: listing };
    rounds.forEach((findings, at) => {
      const round = join(artifacts, 'revmux', 'tasks', 'plan', `0${at + 1}-round`);
      mkdirSync(join(round, 'input'), { recursive: true });
      const lost = findings && 'degraded' in findings;
      if (findings) writeJson(join(round, 'findings.json'), { sources: { expected: 2, reported: lost ? 1 : 2, degraded: [] }, findings: lost ? findings.degraded : findings });
    });
    const { output } = runScript('engineer-plan/scripts/reviewed.ts', { question }, { artifacts, env });
    const read = (...file: string[]) => (existsSync(join(artifacts, ...file)) ? readFileSync(join(artifacts, ...file), 'utf8') : '');
    return { output, handed: read('plan', 'open-findings.md'), remarks: read('remarks.json') };
  }
  const over = (...fixed: string[]) => ({ sign_in: '', fixed, summary: 's' });

  test('serious findings of the last round go to the author of the code, whole, but those the planner answered', () => {
    const { output, handed, remarks } = reviewed([[major], [major, { ...major, id: 'g-2', severity: 'critical', title: 'The page shows through' }, minor]], over('02-round/g-1'));
    expect(output).toEqual({ done: true, sign_in: '' });
    expect(handed).toBe('### CRITICAL 02-round/g-2: The page shows through\n\n- Where: doc.md:7\n\nWhy it fails.\n\nFix: Read the other one.\n');
    // Minor findings of the plan are nobody's work.
    expect(remarks).toBe('');
    expect(reviewed([[major], [minor]], over()).handed).toBe('');
  });
  test('a review that failed hands over what the last whole round found, and the pull request says so', () => {
    const { output, handed, remarks } = reviewed([[major], null], null);
    expect(output).toEqual({ done: true, sign_in: '' });
    expect(handed).toContain('### MAJOR 01-round/g-1: ');
    expect(JSON.parse(remarks)).toEqual([expect.objectContaining({ text: 'The plan was not reviewed to the end: the round ended without a report.' })]);
    expect(reviewed([], null).remarks).toContain('no round of it was run');
  });
  test('a login that expired leaves the review open', () => {
    expect(reviewed([null], { ...over(), sign_in: 'Codex: run codex login' })).toEqual({ output: { done: false, sign_in: 'Codex: run codex login' }, handed: '', remarks: '' });
    // Also when the planner did not see that it was a login.
    expect(reviewed([[major], null], over(), true)).toEqual({ output: { done: false, sign_in: 'The Codex login has expired: run `codex login` on the machine of this run.' }, handed: '', remarks: '' });
  });
  test('a needed MCP server that does not answer leaves the review open, whatever its rounds say', () => {
    expect(reviewed([[major]], null, false, 'figma does not answer')).toEqual({ output: { done: false, sign_in: 'figma does not answer' }, handed: '', remarks: '' });
  });
  test('what a round that lost a reviewer found is handed over with what the last whole round did', () => {
    const { handed } = reviewed([[major], { degraded: [] }, { degraded: [{ ...major, title: 'Another' }] }], over('01-round/g-1'));
    expect(handed).toBe('### MAJOR 03-round/g-1: Another\n\n- Where: doc.md:7\n\nWhy it fails.\n\nFix: Read the other one.\n');
    expect(reviewed([[major], { degraded: [] }], over()).handed).toContain('### MAJOR 01-round/g-1: ');
  });
  test('a finding revmux could not verify is handed over as one', () => {
    expect(reviewed([[{ ...major, verdict: 'unverified' }]], over()).handed).toContain('### MAJOR 01-round/g-1: U3 reads a missing table (nobody verified it)\n');
  });
});
