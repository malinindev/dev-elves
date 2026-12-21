import { describe, expect, test } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fakePlaywright, outcomes, PACK, runScript, scratch, writeJson } from './helpers.ts';

type Recorded = { id: string; device: string; status: string; observed: string; test: string };

/** A checkout at a base commit, its artifacts beside the code but ignored, and a Playwright that runs no browser. */
function checkout() {
  const dir = scratch();
  const artifacts = join(dir, 'artifacts');
  const git = (...args: string[]) => execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', ...args], { cwd: dir, encoding: 'utf8' }).trim();
  git('init', '-q');
  writeFileSync(join(dir, '.git', 'info', 'exclude'), 'artifacts/\nbin/\n');
  git('commit', '-q', '--allow-empty', '-m', 'base');
  const base = git('rev-parse', 'HEAD');
  const commit = (name: string, content = name) => {
    writeFileSync(join(dir, `${name}.txt`), content);
    git('add', `${name}.txt`);
    git('commit', '-q', '-m', name);
    return git('rev-parse', 'HEAD');
  };
  const bin = join(dir, 'bin');
  fakePlaywright(bin);
  const qa = join(artifacts, 'qa');
  mkdirSync(join(qa, 'tests', 'mobile'), { recursive: true });
  /** A recorded test the stand-in runner passes, or fails when `failing`. */
  const recordTest = (file: string, failing = false) => writeFileSync(join(qa, file), failing ? 'FAIL' : 'pass');
  const server = `bun -e 'Bun.serve({ port: Number(process.env.PORT), fetch: () => new Response("ok") })'`;
  const qaSettings = { qa_apps: '', qa_start_command: server, qa_ready_path: '/', qa_seed_command: '', base };
  /** Runs a script of the check; `nodes` is what the run's node-outcome listing holds. */
  const run = (script: string, inputs: Record<string, string> = {}, nodes: unknown[] = [], env: Record<string, string> = {}) =>
    runScript(`engineer-check/scripts/${script}.ts`, { base, ...inputs }, { artifacts, cwd: dir, env: { PATH: `${bin}:${process.env.PATH}`, NODE_OUTCOMES_FILE: outcomes(artifacts, nodes), ARCHON_NODE_EXECUTION: JSON.stringify({ path: `check__${script}` }), ...env } });
  const read = (path: string) => readFileSync(join(artifacts, path), 'utf8');
  const remarks = () => (existsSync(join(artifacts, 'remarks.json')) ? (JSON.parse(read('remarks.json')) as { scope: string; text: string }[]).map(r => r.text) : []);
  return { dir, artifacts, qa, git, base, commit, recordTest, qaSettings, run, read, remarks };
}
type Checkout = ReturnType<typeof checkout>;
/** A node of the listing: completed with `output`, or failed when there is none. */
const node = (node_id: string, output: unknown) => (output ? { node_id, state: 'completed', output } : { node_id, state: 'failed' });
const result = (id: string, status: string, test = `tests/${id}.spec.ts`, device = 'desktop', observed = ''): Recorded => ({ id, device, status, observed, test });
/** The build state the fix steps keep moves in, and the check's folder, which validation's findings made. */
function buildState(c: Checkout, moves: unknown[] = []) {
  writeJson(join(c.artifacts, 'build', 'state.json'), { units: [], loops: [], token: '', applied: [], moves });
  mkdirSync(join(c.artifacts, 'check'), { recursive: true });
}

test('validation counts the open remarks from before it once, and has browser scenarios only when the plan lists some', () => {
  const c = checkout();
  writeJson(join(c.artifacts, 'remarks.json'), [{ scope: 'whole change', text: 'a review loop remark' }]);
  expect(c.run('context').output).toEqual({ ui: false });
  writeJson(join(c.artifacts, 'remarks.json'), [{ scope: 'whole change', text: 'a' }, { scope: 'whole change', text: 'b' }]);
  writeJson(join(c.qa, 'scenarios.json'), [{ id: 'AE1' }]);
  expect(c.run('context').output).toEqual({ ui: true });
  expect(c.read('check/remarks-before')).toBe('1');
});

describe('what validation found', () => {
  const met = (id: string) => ({ id, status: 'met', evidence: 'src/a.ts:1' });
  function findings(c: Checkout, { ui = true, qa = null as unknown, requirements = { items: [met('R1')], unrequested: [], deviations: [] } as unknown } = {}) {
    const output = c.run('findings', { ui: String(ui) }, [node('check__qa__finish', qa), node('check__requirements', requirements)]).output;
    return { output, findings: readFileSync(String(output?.findings), 'utf8'), failing: JSON.parse(c.read('qa/failing.json')) as Recorded[] };
  }

  test('nothing to fix when QA passed and every requirement is met, and the fixes would start at HEAD', () => {
    const c = checkout();
    const head = c.commit('work');
    expect(findings(c, { qa: { ran: true, passed: true, report: 'r', problem: '' } })).toEqual({ output: { any: false, findings: join(c.artifacts, 'check', 'findings.md'), start: head }, findings: 'None.\n', failing: [] });
    expect(c.remarks()).toEqual([]);
  });
  test("QA's failed scenarios are fixed, each with the test that must pass after the fix; only those with a test replay", () => {
    const c = checkout();
    writeJson(join(c.qa, 'results.json'), [result('AE1', 'pass'), result('AE2', 'fail', 'tests/AE2.spec.ts', 'desktop', 'shows 36.6'), result('AE3', 'fail', '', 'mobile', 'no total'), result('AE4', 'blocked', '', 'desktop', 'the file picker did not open')]);
    const found = findings(c, { qa: { ran: true, passed: false, report: 'r', problem: 'failed' } });
    expect(found.output).toMatchObject({ any: true });
    expect(found.findings).toBe([
      '- Blind QA: scenario AE2 fails on desktop: shows 36.6. Its recorded test, which must pass after the fix: `$ARTIFACTS_DIR/qa/tests/AE2.spec.ts` (project desktop).',
      '- Blind QA: scenario AE3 fails on mobile: no total. No test was recorded for it.',
      '- Blind QA could not carry out scenario AE4 on desktop: the file picker did not open',
      '',
    ].join('\n'));
    expect(found.failing).toEqual([result('AE2', 'fail', 'tests/AE2.spec.ts', 'desktop', 'shows 36.6')]);
  });
  test('QA that could not run is a remark, never a fix of the code; with no UI change QA is not looked at', () => {
    const c = checkout();
    expect(findings(c, { qa: { ran: false, passed: false, report: '/qa/report.md', problem: 'environment' } }).output).toMatchObject({ any: false });
    expect(c.remarks()).toEqual(['Blind QA could not carry out any scenario in this environment (sign-in, files or data), so it judged nothing. Check qa_login_test, qa_fixtures and qa_seed_command with /setup-repo. See /qa/report.md.']);
    const why = checkout();
    findings(why, { qa: { ran: false, passed: false, report: '/qa/report.md', problem: 'environment', reason: 'browser_file_upload refuses every file: outside allowed roots.' } });
    expect(why.remarks()).toEqual([expect.stringContaining('so it judged nothing. Check qa_login_test, qa_fixtures and qa_seed_command with /setup-repo. Why: browser_file_upload refuses every file: outside allowed roots. See /qa/report.md.')]);
    const silent = checkout();
    findings(silent);
    expect(silent.remarks()).toEqual(['Blind QA did not report.']);
    const none = checkout();
    findings(none, { ui: false });
    expect(none.remarks()).toEqual([]);
  });
  test('an unmet requirement is fixed; one the check could not judge, and what nobody asked for, are remarks', () => {
    const c = checkout();
    const requirements = {
      items: [met('R1'), { id: 'R2', status: 'not-met', evidence: 'rounds down' }, { id: 'R3', status: 'unclear', evidence: 'no test' }],
      unrequested: ['adds a cache'],
      deviations: ['U2 moved to the server'],
    };
    const found = findings(c, { ui: false, requirements });
    expect(found.findings).toBe('- Requirement R2 is not met: rounds down\n');
    expect(c.remarks()).toEqual(['Requirement R3 could not be shown met: no test', 'The change does what no requirement asks: adds a cache', 'The change departs from the plan: U2 moved to the server']);
    const silent = checkout();
    expect(findings(silent, { ui: false, requirements: null }).output).toMatchObject({ any: false });
    expect(silent.remarks()).toEqual(['The requirements check (Codex) did not report, so no requirement was checked against the code.']);
  });
  test('the note a person continued a finished build with is a fix, even when nothing else was found', () => {
    const c = checkout();
    writeFileSync(join(c.artifacts, 'note.md'), '# A note from a person\n\nRound the totals to cents.\n');
    const found = findings(c, { ui: false });
    expect(found.output).toMatchObject({ any: true });
    expect(found.findings).toBe('- A person continued the run after it stopped and asked for this; do it: Round the totals to cents.\n');
  });
  test('a condition of approval an earlier pack wrote must be shown met; an AC line elsewhere is none', () => {
    const c = checkout();
    writeFileSync(join(c.artifacts, 'doc.md'), '# Plan\n\nAC2 is mentioned here.\n\n## Conditions of approval\n\n- AC1. Keeps the old API.\n\n## Units\n');
    const unclear = (id: string) => ({ id, status: 'unclear', evidence: 'not checked' });
    expect(findings(c, { ui: false, requirements: { items: [unclear('AC1'), unclear('AC2')] } }).findings).toBe('- Condition of approval AC1 is not shown met: not checked\n');
    expect(c.remarks()).toEqual(['Requirement AC2 could not be shown met: not checked']);
  });
});

test('a requirement or example of the plan the check did not judge is a remark', () => {
  const c = checkout();
  writeFileSync(join(c.artifacts, 'doc.md'), '# Plan\n\n## Requirements\n\n- R1. Totals round.\n- R2. Totals show.\n\n### AE1: totals\n');
  const items = [{ id: 'R1', status: 'met', evidence: 'src/a.ts:1' }];
  expect(c.run('findings', { ui: 'false' }, [node('check__requirements', { items })]).output).toMatchObject({ any: false });
  expect(c.remarks()).toEqual(['The requirements check (Codex) did not judge R2, AE1, so they were not checked against the code.']);
});

describe('the fixes of what validation found', () => {
  const fixed = (status: string, fields: Record<string, unknown> = {}) => ({ status, summary: 's', unfixed: [], moves: [], ...fields });
  function attempt(c: Checkout, fix: unknown) {
    // The build's loop has a fixer of the same id, which is not this one.
    return c.run('attempt', { fixer: 'fix', ...c.qaSettings }, [node('check__fix', fix), node('build__units.fix', fixed('blocked'))]).output;
  }

  test("each attempt replays the failed scenarios' recorded tests, with no model; the loop ends when they pass after a complete fix", () => {
    const c = checkout();
    buildState(c);
    c.recordTest('tests/AE2.spec.ts', true);
    writeJson(join(c.qa, 'repair.json'), [result('AE2', 'fail')]);
    expect(attempt(c, fixed('complete'))).toEqual({ done: false, failing: 1, attempt: 1 });
    expect(c.read('qa/replay.md')).toContain('- AE2 (desktop), `tests/AE2.spec.ts`: fails: Expected "36.67"');
    c.recordTest('tests/AE2.spec.ts');
    expect(attempt(c, fixed('complete'))).toEqual({ done: true, failing: 0, attempt: 2 });
    expect(c.read('qa/runs.log')).toBe('tests/AE2.spec.ts\ntests/AE2.spec.ts\n');
    expect(JSON.parse(c.read('qa/failing.json'))).toEqual([]);
  });
  test('passing tests after a fix that did not complete go on; a finding no change can settle ends the loop at once', () => {
    const c = checkout();
    buildState(c);
    expect(attempt(c, fixed('failed'))).toMatchObject({ done: false, failing: 0 });
    expect(c.read('qa/replay.md')).toContain('No recorded test to replay.');
    expect(attempt(c, fixed('blocked'))).toMatchObject({ done: true, attempt: 2 });
  });
  test('every attempt replays all the tests that failed at first, since a fix of one may break another', () => {
    const c = checkout();
    buildState(c);
    c.recordTest('tests/AE2.spec.ts');
    c.recordTest('tests/AE3.spec.ts', true);
    writeJson(join(c.qa, 'repair.json'), [result('AE2', 'fail'), result('AE3', 'fail')]);
    writeJson(join(c.qa, 'failing.json'), [result('AE2', 'fail')]);
    expect(attempt(c, fixed('complete'))).toEqual({ done: false, failing: 1, attempt: 1 });
    expect(c.read('qa/runs.log')).toBe('tests/AE2.spec.ts tests/AE3.spec.ts\n');
    expect((JSON.parse(c.read('qa/failing.json')) as Recorded[]).map(r => r.id)).toEqual(['AE3']);
  });
  test('the loop ends after five attempts, with what still fails', () => {
    const c = checkout();
    buildState(c);
    writeFileSync(join(c.artifacts, 'check', 'fix-attempts'), '4');
    c.recordTest('tests/AE2.spec.ts', true);
    writeJson(join(c.qa, 'repair.json'), [result('AE2', 'fail')]);
    expect(attempt(c, fixed('complete'))).toEqual({ done: true, failing: 1, attempt: 5 });
  });
  test('its moves are kept for placing, by full commit; its commits stay and what it left uncommitted goes', () => {
    const c = checkout();
    buildState(c);
    const broke = c.commit('broke');
    const fix = c.commit('fix');
    writeFileSync(join(c.dir, 'loose.txt'), 'x');
    attempt(c, fixed('complete', { moves: [{ commit: fix.slice(0, 8), into: broke.slice(0, 8) }] }));
    expect(JSON.parse(c.read('build/state.json')).moves).toEqual([{ commit: fix, into: broke }]);
    expect(c.git('rev-parse', 'HEAD')).toBe(fix);
    expect(existsSync(join(c.dir, 'loose.txt'))).toBe(false);
  });
  test('the replay of apps that cannot start keeps every test failing, and says why', () => {
    const c = checkout();
    buildState(c);
    c.recordTest('tests/AE2.spec.ts');
    writeJson(join(c.qa, 'repair.json'), [result('AE2', 'fail')]);
    expect(c.run('attempt', { fixer: 'fix', ...c.qaSettings, qa_start_command: '' }, [node('check__fix', fixed('complete'))]).output).toMatchObject({ done: false, failing: 1 });
    expect(c.read('qa/replay.md')).toContain('The apps did not start for the replay (not-configured)');
  });
  test("a fixer that failed outright leaves the answer before it, whose unfixed findings stay open", () => {
    const c = checkout();
    buildState(c);
    writeJson(join(c.qa, 'repair.json'), []);
    c.run('attempt', { fixer: 'fix', ...c.qaSettings }, [node('check__fix', fixed('failed', { unfixed: ['R2: needs a migration'] }))]);
    c.run('attempt', { fixer: 'retries.refix', ...c.qaSettings }, [node('check__retries.refix', null)]);
    expect(JSON.parse(c.read('check/fix-last.json'))).toMatchObject({ status: 'failed', unfixed: ['R2: needs a migration'] });
  });
  test('what the fixes left unsettled becomes remarks, and their review starts where they started', () => {
    const c = checkout();
    const start = c.git('rev-parse', 'HEAD');
    mkdirSync(join(c.artifacts, 'check'), { recursive: true });
    writeJson(join(c.artifacts, 'check', 'fix-last.json'), fixed('failed', { summary: 'the tests would not run', unfixed: ['R2: needs a migration'] }));
    writeJson(join(c.qa, 'failing.json'), [result('AE2', 'fail', 'tests/AE2.spec.ts', 'mobile', 'shows 36.6')]);
    expect(c.run('settle', { start }).output).toEqual({ changed: false, start });
    expect(c.remarks()).toEqual([
      "Blind QA: scenario AE2 still fails on mobile after the fixes; its recorded test is qa/tests/AE2.spec.ts in the run's artifacts. What the tester saw: shows 36.6",
      'Not fixed after validation: R2: needs a migration',
      'The fix of what validation found ended failed: the tests would not run',
    ]);
    c.commit('fix');
    expect(c.run('settle', { start }).output).toEqual({ changed: true, start });
  });
  test('when no fixer answered, every finding of validation stays open; a scenario goes by its replay, said once', () => {
    const c = checkout();
    mkdirSync(join(c.artifacts, 'check'), { recursive: true });
    writeJson(join(c.artifacts, 'check', 'fix-last.json'), null);
    writeFileSync(join(c.artifacts, 'check', 'findings.md'), [
      '- Requirement R2 is not met: rounds down',
      '- Blind QA: scenario AE2 fails on mobile: shows 36.6. Its recorded test, which must pass after the fix: `x` (project mobile).',
      '- Blind QA: scenario AE3 fails on desktop: no total. Its recorded test, which must pass after the fix: `y` (project desktop).',
      '',
    ].join('\n'));
    // AE3's recorded test passed on the replay after the fix: settled.
    writeJson(join(c.qa, 'repair.json'), [result('AE2', 'fail', 'tests/AE2.spec.ts', 'mobile', 'shows 36.6'), result('AE3', 'fail', 'tests/AE3.spec.ts', 'desktop', 'no total')]);
    writeJson(join(c.qa, 'failing.json'), [result('AE2', 'fail', 'tests/AE2.spec.ts', 'mobile', 'shows 36.6')]);
    c.run('settle', { start: c.base });
    expect(c.remarks()).toEqual([
      'Not fixed after validation (no fix answered): Requirement R2 is not met: rounds down',
      "Blind QA: scenario AE2 still fails on mobile after the fixes; its recorded test is qa/tests/AE2.spec.ts in the run's artifacts. What the tester saw: shows 36.6",
    ]);
  });
  test("the fixes of the final checks and of a gate keep their moves for the placement", () => {
    const c = checkout();
    buildState(c, [{ commit: 'a', into: 'b' }]);
    const fix = c.commit('fix');
    expect(c.run('keep-moves', { fixer: 'final.fix-checks' }, [node('check__final.fix-checks', { moves: [{ commit: fix, into: c.base }] })]).output).toEqual({ kept: 1 });
    expect(c.run('keep-moves', { fixer: 'deliver.gate-fix' }, [node('check__deliver.gate-fix', null)]).output).toEqual({ kept: 0 });
    expect(JSON.parse(c.read('build/state.json')).moves).toEqual([{ commit: 'a', into: 'b' }, { commit: fix, into: c.base }]);
  });
});

describe('the replay of every recorded scenario on the final code', () => {
  test('the replay signs in first, without a model, and the tests get the saved session and no secret', () => {
    const c = checkout();
    writeJson(join(c.qa, 'scenarios.json'), [{ id: 'AE1', criterion: 'R1', main: false, title: 'a' }]);
    c.recordTest('tests/AE1.spec.ts');
    writeJson(join(c.qa, 'results.json'), [result('AE1', 'pass')]);
    const login = "await page.fill('#email', process.env.QA_EMAIL);";
    expect(c.run('replay', { ...c.qaSettings, qa_login_test: login }, [], { QA_EMAIL: 'qa@example.com' }).output).toEqual({ ran: true, passed: true, failed: 0 });
    expect(c.read('qa/runs.log')).toBe('sign-in\ntests/AE1.spec.ts\n');
    const seen = JSON.parse(c.read('qa/test-env.json'));
    expect(seen).toEqual({ auth: expect.stringMatching(/\S/), second: '', email: null });
  });
  test("each test replays with the accounts of the lane it was recorded in", () => {
    const c = checkout();
    writeJson(join(c.qa, 'scenarios.json'), [{ id: 'AE1', criterion: 'R1', main: false, title: 'a' }, { id: 'AE2', criterion: 'R1', main: false, title: 'b' }]);
    c.recordTest('tests/AE1.spec.ts');
    c.recordTest('tests/AE2.spec.ts');
    writeJson(join(c.qa, 'results.json'), [{ ...result('AE1', 'pass'), lane: 1 }, { ...result('AE2', 'pass'), lane: 2 }]);
    const login = "await page.goto('/sign-in?user=' + process.env.EW_QA_USER);";
    const settings = { ...c.qaSettings, qa_login_test: login, qa_users: 'ann@example.com\ncat@example.com' };
    expect(c.run('replay', settings).output).toEqual({ ran: true, passed: true, failed: 0 });
    // The lanes run side by side, in either order, each with its own session.
    expect(c.read('qa/runs.log').split('\n').filter(Boolean).sort()).toEqual(['sign-in ann@example.com', 'sign-in cat@example.com', 'tests/AE1.spec.ts', 'tests/AE2.spec.ts']);
    expect(JSON.parse(c.read('qa/results-lane-1/test-env.json')).auth).toEndWith('lane-1.json');
    expect(JSON.parse(c.read('qa/results-lane-2/test-env.json')).auth).toEndWith('lane-2.json');
  });
  test("main scenarios are recorded on video; a failing test leaves a screenshot and a remark; one with no test is said", () => {
    const c = checkout();
    writeJson(join(c.qa, 'scenarios.json'), [{ id: 'AE1', criterion: 'R1', main: true, title: 'a' }, { id: 'AE2', criterion: 'R1', main: false, title: 'b' }, { id: 'AE3', criterion: 'R2', main: true, title: 'c' }]);
    c.recordTest('tests/AE1.spec.ts');
    c.recordTest('tests/mobile/AE1.spec.ts');
    c.recordTest('tests/AE2.spec.ts', true);
    writeJson(join(c.qa, 'results.json'), [result('AE1', 'pass'), result('AE1', 'pass', 'tests/mobile/AE1.spec.ts', 'mobile'), result('AE2', 'pass'), result('AE3', 'pass', ''), result('AE3', 'blocked', '', 'mobile', 'the menu did not open')]);
    writeFileSync(join(c.qa, 'AE9.png'), 'from an earlier replay');
    expect(c.run('replay', c.qaSettings).output).toEqual({ ran: true, passed: false, failed: 1 });
    expect(c.read('qa/runs.log')).toBe('video: tests/AE1.spec.ts tests/mobile/AE1.spec.ts\ntests/AE2.spec.ts\n');
    expect(c.read('qa/AE1.webm')).toBe('video of tests/AE1.spec.ts');
    expect(c.read('qa/AE1-mobile.webm')).toBe('video of tests/mobile/AE1.spec.ts');
    expect(c.read('qa/AE2.png')).toBe('screenshot of tests/AE2.spec.ts');
    expect(['AE2.webm', 'AE9.png'].filter(file => existsSync(join(c.qa, file)))).toEqual([]);
    expect(c.read('qa/tested-tree')).toBe(c.git('rev-parse', 'HEAD^{tree}'));
    expect(c.remarks()).toEqual([
      'Blind QA: the recorded test of scenario AE2 (desktop) fails on the final code: Expected "36.67" (screenshot qa/AE2.png)',
      'Blind QA: scenario AE3 (desktop) has no recorded test, so the final code was not checked against it.',
      'Blind QA: scenario AE3 (mobile) has no recorded test (the tester could not carry it out: the menu did not open), so the final code was not checked against it.',
    ]);
    expect(c.read('qa/replay.md')).toContain('- AE1 (mobile): passes (video qa/AE1-mobile.webm)');
  });
  test('with no recorded test nothing starts, and nothing is proven', () => {
    const c = checkout();
    writeJson(join(c.qa, 'results.json'), []);
    expect(c.run('replay', { ...c.qaSettings, qa_start_command: '' }).output).toEqual({ ran: false, passed: false, failed: 0 });
    expect(c.read('qa/replay.md')).toContain('No recorded test.');
    expect(existsSync(join(c.qa, 'tested-tree'))).toBe(false);
  });
  test('apps that do not start are a remark', () => {
    const c = checkout();
    c.recordTest('tests/AE1.spec.ts');
    writeJson(join(c.qa, 'results.json'), [result('AE1', 'pass')]);
    expect(c.run('replay', { ...c.qaSettings, qa_start_command: '' }).output).toEqual({ ran: false, passed: false, failed: 0 });
    // Why, with the app's or the seed's log, stays in the report, out of the pull requests.
    expect(c.remarks()).toEqual([`The replay of blind QA's recorded tests did not complete; why is in ${join(c.qa, 'replay.md')}.`]);
    expect(c.read('qa/replay.md')).toContain('The apps did not start for the replay (not-configured)');
  });
});

describe('the final checks', () => {
  function finalChecks(c: Checkout, inputs: Record<string, string> = {}) {
    return c.run('final-checks', { base: c.base, check_rounds: '2', final_checks: '', commit_checks: '', ...inputs }).output;
  }
  test('green checks on a clean checkout pass at once', () => {
    const c = checkout();
    const head = c.commit('work');
    expect(finalChecks(c, { final_checks: 'true', commit_checks: 'false' })).toMatchObject({ passed: true, done: true, sha: head });
    expect(c.remarks()).toEqual([]);
  });
  test('the commit checks stand in when final_checks is empty; a failure goes to a fix with its log', () => {
    const c = checkout();
    const output = finalChecks(c, { commit_checks: 'echo type error in a.ts; exit 1' });
    expect(output).toMatchObject({ passed: false, done: false });
    expect(readFileSync(String(output?.findings), 'utf8')).toContain('type error in a.ts');
  });
  test('an unclean checkout or committed planning documents are fixed like a failed check', () => {
    const c = checkout();
    mkdirSync(join(c.dir, 'docs', 'plans'), { recursive: true });
    writeFileSync(join(c.dir, 'docs', 'plans', 'план.md'), 'plan');
    c.git('add', 'docs');
    c.git('commit', '-q', '-m', 'plan');
    writeFileSync(join(c.dir, 'loose.txt'), 'x');
    const output = finalChecks(c);
    expect(output).toMatchObject({ passed: false, done: false });
    const found = readFileSync(String(output?.findings), 'utf8');
    expect(found).toContain('Uncommitted changes in the checkout: ?? loose.txt.');
    expect(found).toContain('Planning documents are committed and must not be: docs/plans/план.md.');
  });
  test('passing checks record the commit they accepted', () => {
    const c = checkout();
    const head = c.commit('work');
    finalChecks(c, { final_checks: 'true' });
    expect(c.read('check/validated')).toBe(head);
  });
  test('check_rounds allows at most five fixes', () => {
    const c = checkout();
    for (let i = 0; i < 5; i++) expect(finalChecks(c, { check_rounds: '9', commit_checks: 'exit 1' })).toMatchObject({ done: false });
    expect(finalChecks(c, { check_rounds: '9', commit_checks: 'exit 1' })).toMatchObject({ done: true });
    expect(c.remarks()[0]).toContain('after 5 fixes');
  });
  test('red checks a fix then failed on stay open: a final loop stopped by it says they were red, and where the log is', () => {
    const c = checkout();
    const output = finalChecks(c, { commit_checks: 'echo type error; exit 1' });
    expect(output).toMatchObject({ done: false });
    const open = join(c.artifacts, 'check', 'final-open.md');
    const listing = [node('check__final', null), { node_id: 'check__final.fix-checks', state: 'failed', error: 'timed out' }];
    expect(c.run('../../.shared/scripts/loop-ended', { group: 'final', label: 'The final checks', key: '', open }, listing).output).toEqual({ failed: true });
    expect(c.remarks()).toEqual([
      'The final checks stopped: fix-checks (timed out) failed, so what it had not settled stays as it was.',
      expect.stringMatching(/^The final checks: They were red when the fix of them started: see .+\.log$/),
    ]);
    finalChecks(c, { final_checks: 'true', commit_checks: 'true' });
    expect(existsSync(open)).toBe(false);
  });
  test('past the fixes check_rounds allows, the change is published with them red, as a remark', () => {
    const c = checkout();
    expect(finalChecks(c, { check_rounds: '1', commit_checks: 'exit 1' })).toMatchObject({ done: false });
    expect(finalChecks(c, { check_rounds: '1', commit_checks: 'exit 1' })).toMatchObject({ passed: false, done: true });
    expect(c.remarks()[0]).toStartWith('The final checks still fail after 1 fixes, so the change is published with them red: see ');
  });
});

describe('what a delivery ended with', () => {
  const shipped = (status: string, fields: Record<string, unknown> = {}) => ({ status, pr_urls: ['https://github.com/o/r/pull/1'], moved: false, problem: '', note: '', residuals: '', ...fields });
  function delivered(c: Checkout, ship: unknown, refused = 'false') {
    const output = c.run('delivered', { refused }, [node('check__deliver.ship__result', ship)]).output;
    return { output, state: JSON.parse(c.read('check/state.json')) };
  }
  /** The refusals a delivery recorded, each of a code tree. */
  const refused = (c: Checkout, trees: string[]) => writeJson(join(c.artifacts, 'ship', 'refused.json'), trees.map((tree, i) => ({ tree, refusal: `gate output ${i + 1}` })));

  test('published ends the check; what delivery left open is a remark', () => {
    const c = checkout();
    expect(delivered(c, shipped('ready'))).toEqual({ output: { done: true, fix: '', outcome: 'published' }, state: { outcome: 'published', reason: '', pr_urls: ['https://github.com/o/r/pull/1'] } });
    const open = checkout();
    expect(delivered(open, shipped('remarks', { residuals: 'a bot comment is unanswered\nCI is red on a', problem: 'Delivery check: a is a draft.', moved: true, note: 'moved to 1234' })).output).toMatchObject({ done: true, outcome: 'published' });
    expect(open.remarks()).toEqual([
      'a bot comment is unanswered',
      'CI is red on a',
      'Delivery check: a is a draft.',
      "Delivery changed the code after validation (fixes for a gate of the repository, CI or the bots' comments): moved to 1234",
    ]);
  });
  test('a delivery that could not publish, or that failed outright, fails', () => {
    expect(delivered(checkout(), shipped('failed', { problem: 'push failed' }))).toMatchObject({ output: { done: true, outcome: 'failed' }, state: { reason: 'Delivery failed. push failed' } });
    expect(delivered(checkout(), null)).toMatchObject({ output: { done: true, outcome: 'failed' }, state: { reason: 'Delivery did not report.', pr_urls: [] } });
  });
  test("a push a gate refused goes to a fix with the gate's output; past two fixes in this run the change is not published", () => {
    const c = checkout();
    // An adopted run's refusals are on record too; they spent that run's fixes, not this one's.
    refused(c, ['t0', 't1', 't2']);
    const first = delivered(c, shipped('refused', { problem: 'CHANGELOG.md is not updated' }));
    expect(first.output).toMatchObject({ done: false, outcome: 'failed' });
    expect(readFileSync(String(first.output?.fix), 'utf8')).toContain('It said:\n\nCHANGELOG.md is not updated');
    expect(delivered(c, shipped('refused')).output).toMatchObject({ done: false });
    expect(delivered(c, shipped('refused', { problem: 'still no changelog' }))).toMatchObject({
      output: { done: true, fix: '', outcome: 'not-published' },
      state: { reason: expect.stringContaining('refused the push again after 2 fixes of what it found') },
    });
  });
  test('code a gate already refused is never pushed again: first it goes to a fix, after one it is not published', () => {
    const c = checkout();
    const tree = c.git('rev-parse', 'HEAD^{tree}');
    expect(c.run('head').output).toMatchObject({ refused: false });
    refused(c, ['t1', tree]);
    const sha = c.git('rev-parse', 'HEAD');
    expect(c.run('head').output).toEqual({ sha, validated: sha, refused: true });
    // As after a continued run whose last push was refused: the gate's output goes to a fix.
    const first = delivered(c, null, 'true');
    expect(first.output).toMatchObject({ done: false, outcome: 'failed' });
    expect(readFileSync(String(first.output?.fix), 'utf8')).toContain('gate output 2');
    expect(delivered(c, null, 'true')).toMatchObject({ output: { done: true, outcome: 'not-published' }, state: { reason: expect.stringContaining('What the gate found: gate output 2') } });
  });
  test('a fix of what a gate refused is a new push when it changes a commit message or a lower commit, not when it only adds an empty commit', () => {
    const c = checkout();
    c.commit('a', 'one');
    c.commit('b', 'two');
    // As delivery records a refusal of the code checked out.
    const recorder = join(scratch(), 'record.ts');
    writeFileSync(recorder, `import { recordRefusal } from '${join(PACK, '.shared', 'refusals.ts')}';\nrecordRefusal('gate output', '${c.base}');\n`);
    execFileSync('bun', [recorder], { cwd: c.dir, env: { ...process.env, ARTIFACTS_DIR: c.artifacts } });
    expect(c.run('head').output).toMatchObject({ refused: true });
    c.git('commit', '-q', '--allow-empty', '-m', 'nothing');
    expect(c.run('head').output).toMatchObject({ refused: true });
    c.git('reset', '-q', '--hard', 'HEAD~1');
    c.git('commit', '-q', '--amend', '-m', 'feat: b');
    expect(c.run('head').output).toMatchObject({ refused: false });
    // The top tree stays, a lower commit changes (a fix moved into a lower pull request).
    const top = c.git('rev-parse', 'HEAD^{tree}');
    c.git('reset', '-q', '--hard', 'HEAD~2');
    c.commit('a', 'one');
    c.commit('fix', 'fix');
    c.git('rm', '-q', 'fix.txt');
    writeFileSync(join(c.dir, 'b.txt'), 'two');
    c.git('add', 'b.txt');
    c.git('commit', '-q', '-m', 'feat: b');
    expect(c.git('rev-parse', 'HEAD^{tree}')).toBe(top);
    expect(c.run('head').output).toMatchObject({ refused: false });
    // A refusal a pack before 0.12.1 recorded is matched by the top tree alone.
    writeJson(join(c.artifacts, 'ship', 'refused.json'), [{ tree: top, refusal: 'old' }]);
    expect(c.run('head').output).toMatchObject({ refused: true });
  });
  test('what a gate refused is keyed by the commits after the run\'s start, however long the history before it and whether commits are signed', () => {
    const c = checkout();
    // 300 commits before the run's start, written at once.
    const branch = c.git('symbolic-ref', 'HEAD');
    const stream = Array.from({ length: 300 }, (_, i) => `commit ${branch}\ncommitter t <t@t> 0 +0000\ndata 2\nh\n${i === 0 ? `from ${c.base}\n` : ''}M 644 inline history.txt\ndata ${String(i).length}\n${i}\n`).join('');
    execFileSync('git', ['fast-import', '--quiet'], { cwd: c.dir, input: stream });
    c.git('reset', '-q', '--hard');
    const start = c.git('rev-parse', 'HEAD');
    // Signed commits, with git log set to print each signature check, which differs per key.
    const keys = ['one', 'two'].map(name => join(scratch(), name));
    for (const key of keys) execFileSync('ssh-keygen', ['-q', '-t', 'ed25519', '-N', '', '-f', key]);
    const allowed = join(scratch(), 'allowed');
    writeFileSync(allowed, keys.map(key => `t@t ${readFileSync(`${key}.pub`, 'utf8')}`).join(''));
    for (const [name, value] of [['gpg.format', 'ssh'], ['user.signingkey', `${keys[0]}.pub`], ['commit.gpgsign', 'true'], ['log.showSignature', 'true'], ['gpg.ssh.allowedSignersFile', allowed]]) c.git('config', name, value);
    c.commit('a', 'one');
    const recorder = join(scratch(), 'record.ts');
    writeFileSync(recorder, `import { recordRefusal } from '${join(PACK, '.shared', 'refusals.ts')}';\nrecordRefusal('gate output', '${start}');\n`);
    execFileSync('bun', [recorder], { cwd: c.dir, env: { ...process.env, ARTIFACTS_DIR: c.artifacts } });
    c.git('-c', `user.signingkey=${keys[1]}.pub`, 'commit', '-q', '--allow-empty', '-m', 'nothing');
    expect(c.run('head', { base: start }).output).toMatchObject({ refused: true });
  });
  test('the pull requests an earlier attempt opened stay on record when a later one publishes nothing', () => {
    const c = checkout();
    delivered(c, shipped('refused', { problem: 'no changelog' }));
    expect(delivered(c, null).state).toMatchObject({ outcome: 'failed', pr_urls: ['https://github.com/o/r/pull/1'] });
    // An adopted run's pull requests, which this run has not recorded yet.
    const adopted = checkout();
    writeJson(join(adopted.artifacts, 'ship', 'prs.json'), [{ url: 'https://github.com/o/r/pull/7', base: 'main', head: 'a' }]);
    expect(delivered(adopted, null).state).toMatchObject({ pr_urls: ['https://github.com/o/r/pull/7'] });
  });
  test('the head names the commit the final checks accepted, which a later fix moves away from', () => {
    const c = checkout();
    const validated = c.git('rev-parse', 'HEAD');
    mkdirSync(join(c.artifacts, 'check'), { recursive: true });
    writeFileSync(join(c.artifacts, 'check', 'validated'), validated);
    const sha = c.commit('a fix after validation');
    expect(c.run('head').output).toEqual({ sha, validated, refused: false });
    // Final checks that stopped before accepting a commit: the code delivery first saw stands in.
    const stopped = checkout();
    const first = stopped.git('rev-parse', 'HEAD');
    expect(stopped.run('head').output).toMatchObject({ validated: first });
    expect(stopped.run('head').output).toMatchObject({ sha: first, validated: first });
    const gateFix = stopped.commit('a fix of what a gate found');
    expect(stopped.run('head').output).toEqual({ sha: gateFix, validated: first, refused: false });
  });
});

describe('the result of the final check', () => {
  function checkResult(c: Checkout, state: unknown, unsynced: string[] = []) {
    if (state) writeJson(join(c.artifacts, 'check', 'state.json'), state);
    return c.run('result', {}, [node('check__report', { summary: 'Built and validated.' }), node('check__open-remarks', { failed: unsynced })]).output;
  }
  const published = { outcome: 'published', reason: '', pr_urls: ['https://github.com/o/r/pull/1'] };
  test('published with no open remark is pr-ready, with them pr-with-remarks', () => {
    const c = checkout();
    expect(checkResult(c, published)).toEqual({ status: 'pr-ready', pr_urls: published.pr_urls, remarks: 0, reason: '', summary: 'Built and validated.' });
    writeJson(join(c.artifacts, 'remarks.json'), [{ scope: 'whole change', text: 'R3 could not be shown met' }]);
    expect(checkResult(c, published, ['https://github.com/o/r/pull/1'])).toEqual({
      status: 'pr-with-remarks',
      pr_urls: published.pr_urls,
      remarks: 1,
      reason: '',
      summary: 'Built and validated.\n\nThe open remarks could not be written into https://github.com/o/r/pull/1. They are in remarks.md.',
    });
  });
  test('not published or failed keeps its reason; a check that never got to delivery failed', () => {
    expect(checkResult(checkout(), { outcome: 'not-published', reason: 'the gate refused it', pr_urls: [] })).toMatchObject({ status: 'not-published', reason: 'the gate refused it' });
    expect(checkResult(checkout(), null)).toMatchObject({ status: 'failed', reason: 'The final check ended without delivering the change.' });
  });
});
