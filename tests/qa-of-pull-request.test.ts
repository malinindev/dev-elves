// The scripts of workflows/qa: what the scenarios of a pull request are written from, which of them are
// checked, the report, and the checkout Archon can delete at the end.
import { describe, expect, test } from 'bun:test';
import { execFileSync, spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, renameSync, utimesSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fakePlaywright, PACK, runScript, scratch, writeJson } from './helpers.ts';

const PR = 'https://github.com/me/app/pull/7';
const scenario = (id: string, over: object = {}) => ({ id, criterion: 'R1', main: false, place: 0, title: `${id} works`, devices: ['desktop'], units: ['U1'], needs: [], ...over });
const steps = (...ids: string[]) => ids.map(id => `## ${id}: ${id} works\n\nOpen ${id}.\n\n## Not a scenario\n\nSee it.\n`).join('\n');

/** The artifacts of this run and of earlier ones beside it, in a checkout with one test file. */
function machine() {
  const root = scratch();
  const [runs, checkout, bin] = [join(root, 'runs'), join(root, 'checkout'), join(root, 'bin')];
  const artifacts = join(runs, 'this-run');
  const put = (path: string, text: string) => { mkdirSync(dirname(path), { recursive: true }); writeFileSync(path, text); };
  put(join(checkout, 'fixtures', 'form.pdf'), 'pdf');
  mkdirSync(artifacts, { recursive: true });
  put(join(bin, 'archon'), `#!/bin/sh\necho '{"metadata":{"inputs":{"task":"The task of '"$3"'"}}}'\n`);
  execFileSync('chmod', ['+x', join(bin, 'archon')]);
  fakePlaywright(bin);
  /** An Engineering run that published `prs`, bottom first, each with its units; `at`: when it last worked, in seconds. */
  const engineering = (id: string, prs: Record<string, string[]>, scenarios: object[] = [scenario('AE1')], at = 1000) => {
    const dir = join(runs, id);
    writeJson(join(dir, 'ship', 'prs.json'), Object.keys(prs).map(url => ({ url })));
    writeJson(join(dir, 'journal.json'), { scenarios: [], prs: Object.values(prs).map(units => ({ units: units.map(unit => ({ id: unit })) })) });
    writeJson(join(dir, 'qa', 'scenarios.json'), scenarios);
    put(join(dir, 'qa', 'scenarios.md'), steps(...scenarios.map(s => (s as { id: string }).id)));
    utimesSync(join(dir, 'journal.json'), at, at);
    return dir;
  };
  const settings = { pr: PR, commit: 'abc1234567890', again: '', qa_start_command: 'npm start', qa_apps: '', qa_users: '', qa_login_test: '', qa_fixtures: 'fixtures', qa_devices: 'desktop' };
  const outcomes = join(root, 'outcomes.json');
  const run = (script: string, inputs: Record<string, string>) => runScript(`qa/scripts/${script}.ts`, { ...settings, ...inputs }, { artifacts, cwd: checkout, env: { PATH: `${bin}:${process.env.PATH}`, NODE_OUTCOMES_FILE: outcomes } });
  const start = (inputs: Record<string, string> = {}) => run('start', inputs);
  const decide = (written: object | null, inputs: Record<string, string> = {}) => run('scenarios', { problem: '', again: '', written: JSON.stringify(written), ...inputs }).output;
  const read = (file: string) => (existsSync(join(artifacts, file)) ? readFileSync(join(artifacts, file), 'utf8') : '');
  return { runs, artifacts, checkout, outcomes, put, engineering, run, start, decide, read, listed: () => (JSON.parse(read('qa/scenarios.json')) as { id: string }[]).map(s => s.id) };
}
const written = (scenarios: object[] = [], keep: string[] = [], nothing_to_see = '') => ({ keep, nothing_to_see, scenarios: scenarios.map(s => ({ changes: '', title: 'New one', devices: ['desktop'], steps: 'Do it.', needs: [], files: [], record: false, ...s })) });

describe('what the scenarios are written from', () => {
  test('a pull request no run made here: what there is to check with, and nothing of a plan', () => {
    const { start, engineering } = machine();
    engineering('other', { 'https://github.com/me/app/pull/70': ['U1'] });
    expect(start().output).toEqual({ problem: '', write: true, again: '', task: '', earlier: '', decisions: '', devices: 'desktop', apps: '', users: 'a guest, not signed in', files: '- fixtures/form.pdf' });
    expect(start({ qa_login_test: 'x', qa_users: 'a, b', qa_apps: '[{name: shop, paths: [], start: x}, {name: admin, paths: [], start: x}]' }).output).toMatchObject({ apps: 'shop, admin', users: expect.stringContaining('a second user') });
    expect(start({ qa_login_test: 'x' }).output).toMatchObject({ users: 'signed in; there is no second user' });
  });

  test('one an Engineering run made: its task, its scenarios with their steps, and the files its testers had', () => {
    const { start, engineering, put, read, runs } = machine();
    engineering('older', { [PR]: ['U1'] }, [scenario('OLD')], 500);
    engineering('newer', { [PR]: ['U1'] }, [scenario('AE1', { needs: ['made.csv'] }), scenario('AE2', { devices: ['desktop', 'mobile'] })]);
    put(join(runs, 'newer', 'qa', 'made', 'made.csv'), 'a,b');
    put(join(runs, 'newer', 'qa', 'originals', 'old.png'), 'png');
    put(join(runs, 'newer', 'qa', 'decisions.md'), '- AE1 holds\n');
    writeJson(join(runs, 'newer', 'qa', 'scenario-files.json'), [{ scenario: 'AE2', name: 'two.csv', content: '1,2' }]);
    const { output } = start();
    expect(output).toMatchObject({ write: true, task: 'The task of newer', files: '- fixtures/form.pdf\n- made.csv' });
    // A heading inside the steps does not end them.
    expect(output?.earlier).toBe('## AE1: AE1 works\n\nDevices: desktop. Files it adds: made.csv.\n\nOpen AE1.\n\n## Not a scenario\n\nSee it.\n\n## AE2: AE2 works\n\nDevices: desktop, mobile. Files it adds: none.\n\nOpen AE2.\n\n## Not a scenario\n\nSee it.\n\nIts own file `two.csv` holds:\n\n1,2');
    expect([read('qa/made/made.csv'), read('qa/originals/old.png')]).toEqual(['a,b', 'png']);
    // The testers put these above a scenario's words, also above what the user asked for since: they are the writer's.
    expect([output?.decisions, read('qa/decisions.md')]).toEqual(['- AE1 holds', '']);
  });

  test("of a stack only the pull request's own: the code of those above is not in it, and those below were checked as theirs", () => {
    const { start, engineering } = machine();
    const all = [scenario('LOW'), scenario('OWN', { units: ['U2'] }), scenario('BOTH', { units: ['U1', 'U2'] }), scenario('TOP', { units: ['U2', 'U3'] }), scenario('ANY', { units: [] })];
    engineering('stack', { 'https://github.com/me/app/pull/6': ['U1'], [PR]: ['U2'], 'https://github.com/me/app/pull/8': ['U3'] }, all);
    expect([...String(start().output?.earlier).matchAll(/^## (\w+): /gm)].map(match => match[1])).toEqual(['OWN', 'BOTH', 'ANY']);
  });

  test('settings that do not say how the app starts are a problem of the setup, said before anything is written', () => {
    expect(machine().start({ qa_start_command: ' ' }).output).toMatchObject({ write: false, problem: expect.stringContaining('/elf-setup-repo') });
  });
});

describe('what is checked', () => {
  /** This run after `start`, on a plan of three scenarios. */
  const planned = () => {
    const at = machine();
    at.engineering('run', { [PR]: ['U1'] }, [scenario('AE1', { main: true, place: 1 }), scenario('AE2', { needs: ['two.csv'] }), scenario('QA1')]);
    writeJson(join(at.runs, 'run', 'qa', 'scenario-files.json'), [{ scenario: 'AE2', name: 'two.csv', content: '1,2' }]);
    at.start();
    return at;
  };

  test("what the writer wrote, in its order, the changed ones under their IDs; then the plan's that hold, word for word", () => {
    const { decide, read, listed } = planned();
    expect(decide(written([{ record: true }, { changes: 'AE1', title: 'Clear keeps\nthe people', steps: 'Press Clear.' }], ['AE2', 'AE1', 'NONE']))).toEqual({ checks: 'QA2@desktop,AE1@desktop,AE2@desktop', reason: '' });
    // The plan has a QA1 of its own.
    expect(listed()).toEqual(['QA2', 'AE1', 'AE2']);
    expect(read('qa/scenarios.md')).toBe('## QA2: New one\n\nDo it.\n\n## AE1: Clear keeps the people\n\nPress Clear.\n\n## AE2: AE2 works\n\nOpen AE2.\n\n## Not a scenario\n\nSee it.\n');
    expect(JSON.parse(read('qa/scenario-files.json'))).toEqual([{ scenario: 'AE2', name: 'two.csv', content: '1,2' }]);
    expect((JSON.parse(read('qa/scenarios.json')) as { main: boolean; place: number; units: string[]; needs: string[] }[]).map(s => [s.main, s.place, s.units, s.needs])).toEqual([[true, 1, [], []], [false, 0, ['U1'], []], [false, 0, ['U1'], ['two.csv']]]);
    expect(read('progress.md')).toBe('Scenario: New one (new)\nScenario: Clear keeps the people (changed)\nScenario: AE2 works (from the plan)\n');
  });

  test("a changed scenario keeps the plan's own file it still names, unless the writer gives it anew", () => {
    const files = (...own: object[]) => {
      const { decide, read } = planned();
      decide(written([{ changes: 'AE2', needs: own.length ? ['two.csv'] : [], files: own.filter(f => 'name' in f) }]));
      return read('qa/scenario-files.json') && JSON.parse(read('qa/scenario-files.json'));
    };
    expect(files({})).toEqual([{ scenario: 'AE2', name: 'two.csv', content: '1,2' }]);
    expect(files({ name: 'two.csv', content: '3,4' })).toEqual([{ scenario: 'AE2', name: 'two.csv', content: '3,4' }]);
    expect(files()).toBe('');
  });

  test('three new ones at most, three videos at most, on the devices the project allows', () => {
    const at = planned();
    const many = written(Array.from({ length: 5 }, () => ({ record: true, devices: ['mobile'] })), ['AE1']);
    expect(at.decide(many)?.checks).toBe('QA2@desktop,QA3@desktop,QA4@desktop,AE1@desktop');
    expect((JSON.parse(at.read('qa/scenarios.json')) as { main: boolean }[]).map(s => s.main)).toEqual([true, true, true, false]);
    expect(planned().decide(many, { qa_devices: 'desktop, mobile' })?.checks).toBe('QA2@mobile,QA3@mobile,QA4@mobile,AE1@desktop');
    // With no plan an ID that names none is a new scenario all the same.
    const { decide, start } = machine();
    start();
    expect(decide(written([{ changes: 'AE1' }]))?.checks).toBe('QA1@desktop');
  });

  test('nothing, with why: a change no user sees, or a setup that lacks something', () => {
    const { decide, read } = planned();
    expect(decide(written([], [], 'It only changes a build setting.'))).toEqual({ checks: '', reason: 'No scenario was written. It only changes a build setting.' });
    expect(decide(null, { problem: 'No command.' })).toEqual({ checks: '', reason: 'No command.' });
    expect(read('progress.md')).toBe('');
  });
});

describe('a check that is made again', () => {
  /** This run beside `first`, which checked the pull request with these results. */
  function after(results: Record<string, string>, pr = PR, asked: string[] = []) {
    const at = machine();
    const qa = join(at.runs, 'first', 'qa');
    writeJson(join(qa, 'scenarios.json'), [scenario('AE1', { devices: ['desktop', 'mobile'] }), scenario('AE2', { needs: ['two.csv'] }), scenario('AE3')]);
    writeJson(join(qa, 'scenario-files.json'), [{ scenario: 'AE2', name: 'two.csv', content: '1,2' }, { scenario: 'AE3', name: 'three.csv', content: '3' }]);
    writeJson(join(qa, 'pull-request.json'), { pr });
    if (asked.length) writeJson(join(qa, 'checks.json'), asked);
    at.put(join(qa, 'scenarios.md'), steps('AE1', 'AE2', 'AE3'));
    at.put(join(qa, 'made', 'made.csv'), 'a,b');
    if (Object.keys(results).length) writeJson(join(qa, 'results.json'), Object.entries(results).map(([key, status]) => ({ id: key.split('@')[0], device: key.split('@')[1], status, observed: '', looks: [], lane: 1 })));
    return { ...at, again: (inputs = {}) => at.start({ again: 'first', qa_devices: 'desktop,mobile', ...inputs }) };
  }

  test('takes only what failed, with the same steps and files, and nobody writes scenarios', () => {
    const { again, decide, read, listed } = after({ 'AE1@desktop': 'pass', 'AE1@mobile': 'fail', 'AE2@desktop': 'fail', 'AE3@desktop': 'blocked' });
    expect(again().output).toMatchObject({ write: false, problem: '', again: 'AE1@mobile,AE2@desktop' });
    expect(listed()).toEqual(['AE1', 'AE2']);
    expect(read('qa/scenarios.md')).toBe(steps('AE1', 'AE2'));
    expect(JSON.parse(read('qa/scenario-files.json'))).toEqual([{ scenario: 'AE2', name: 'two.csv', content: '1,2' }]);
    expect(read('qa/made/made.csv')).toBe('a,b');
    expect(decide(null, { again: 'AE1@mobile,AE2@desktop' })).toEqual({ checks: 'AE1@mobile,AE2@desktop', reason: '' });
    expect(read('progress.md')).toBe('Scenario: AE1 works (again)\nScenario: AE2 works (again)\n');
    expect(JSON.parse(read('qa/checks.json'))).toEqual(['AE1@mobile', 'AE2@desktop']);
  });

  test('takes no device the check before it was not for', () => {
    expect(after({ 'AE1@mobile': 'blocked' }, PR, ['AE1@mobile']).again().output).toMatchObject({ again: 'AE1@mobile' });
    expect(after({ 'AE1@mobile': 'pass' }, PR, ['AE1@mobile']).again().stderr).toContain('there is nothing to check again');
  });

  test('takes what nobody could check when nothing failed, also when the app never started', () => {
    expect(after({ 'AE1@desktop': 'pass', 'AE1@mobile': 'pass', 'AE2@desktop': 'blocked', 'AE3@desktop': 'pass' }).again().output).toMatchObject({ again: 'AE2@desktop' });
    expect(after({}).again().output).toMatchObject({ again: 'AE1@desktop,AE1@mobile,AE2@desktop,AE3@desktop' });
  });

  test('is refused when there is nothing to take', () => {
    expect(after({ 'AE1@desktop': 'pass', 'AE1@mobile': 'pass', 'AE2@desktop': 'pass', 'AE3@desktop': 'pass' }).again().stderr).toContain('there is nothing to check again');
    expect(after({}).again({ again: 'gone' }).stderr).toContain('left no scenarios on this machine');
    expect(after({}, 'https://github.com/me/app/pull/8').again().stderr).toContain('did not check this pull request');
  });
});

describe('the report', () => {
  const result = (id: string, status: string, over: object = {}) => ({ id, device: 'desktop', status, observed: 'What the tester saw.', looks: [], lane: 1, ...over });
  const QA = { ran: true, passed: false, report: '/run/qa/report.md', problem: '', reason: '' };
  function report(results: object[], inputs: Record<string, string> = {}, steps: { turn?: object; qa__finish?: object } = { turn: { free: true, reason: '' }, qa__finish: QA }) {
    const at = machine();
    writeJson(at.outcomes, { nodes: Object.entries(steps).map(([step, output]) => ({ node_id: `check.${step}`, state: 'completed', output, loop_group_path: [{ groupId: 'check', iteration: 1 }] })) });
    writeJson(join(at.artifacts, 'qa', 'scenarios.json'), [scenario('AE1'), scenario('AE2')]);
    if (results.length) writeJson(join(at.artifacts, 'qa', 'results.json'), results);
    at.put(join(at.artifacts, 'qa', 'videos', 'AE1-desktop.webm'), 'video');
    at.put(join(at.artifacts, 'qa', 'lanes', '1', 'raw', 'AE2-mobile.webm'), 'what the tester recorded');
    const { output } = at.run('finish', { pushed: 'true', checks: 'AE1@desktop,AE2@desktop', reason: '', took: '5 min', ...inputs });
    return { output, text: at.read('report.md'), artifacts: at.artifacts };
  }

  test('names the commit, and keeps what does not work, what could not be checked and what works apart', () => {
    const { output, text, artifacts } = report([result('AE1', 'pass', { looks: ['The menu is cut'] }), result('AE2', 'fail', { device: 'mobile' })], { checks: 'AE1@desktop,AE2@mobile,AE2@desktop', pushed: 'false' });
    expect(output).toEqual({ outcome: 'failed', report: join(artifacts, 'report.md'), summary: 'Checked commit: `abc1234567`, which is not pushed yet. 1 of 3 scenarios work, 1 does not, 1 could not be checked.' });
    expect(text).toBe(`# Browser check of ${PR}

Checked commit: \`abc1234567\`, which is not pushed yet. 1 of 3 scenarios work, 1 does not, 1 could not be checked.

## Does not work

- **AE2 works** (mobile): What the tester saw.

## Could not be checked

- **AE2 works**

## Works

- **AE1 works**: What the tester saw.

## Looked wrong on the way

- The menu is cut (in **AE1 works**)

## Videos

- **AE1 works**: ${join(artifacts, 'qa', 'videos', 'AE1-desktop.webm')}
- **AE2 works** (mobile): ${join(artifacts, 'qa', 'videos', 'AE2-mobile.webm')}

Time, tokens and cost: 5 min.
`);
  });

  test('all that was checked works', () => {
    expect(report([result('AE1', 'pass'), result('AE2', 'pass')]).output).toMatchObject({ outcome: 'passed', summary: 'Checked commit: `abc1234567`. 2 of 2 scenarios work.' });
  });

  test('an app that does not start, or an expired login, is no scenario that does not work', () => {
    const failed = report([], {}, { qa__finish: { ...QA, ran: false, problem: 'app-failed', reason: 'app stopped (exit 1).' } });
    expect(failed.output).toMatchObject({ outcome: 'incomplete', summary: expect.stringContaining('0 of 2 scenarios work, 2 could not be checked. app stopped (exit 1).') });
    expect(failed.text).toContain('Why not everything was checked: app stopped (exit 1). More: /run/qa/report.md');
    expect(failed.text).not.toContain('Does not work');
    expect(report([result('AE1', 'pass')], {}, { qa__finish: { ...QA, problem: 'sign-in', reason: 'The accounts could not sign in.' } }).output).toMatchObject({ outcome: 'incomplete', summary: expect.stringContaining('1 of 2 scenarios work, 1 could not be checked. The accounts could not sign in.') });
  });

  test('nothing was checked, with why', () => {
    expect(report([], {}, { turn: { free: false, reason: 'The testers of run a were still at work.' } }).output).toMatchObject({ outcome: 'incomplete', summary: expect.stringContaining('2 could not be checked. The testers of run a were still at work.') });
    expect(report([], { checks: '', reason: 'No scenario was written. A build setting.' }, {}).output).toMatchObject({ outcome: 'incomplete', summary: 'Checked commit: `abc1234567`. Nothing was checked. No scenario was written. A build setting.' });
  });
});

describe('testers of an Engineering run at work now have the same accounts', () => {
  /** Runs the step beside Engineering run `other`, which is at `kind`. `then`: what happens to that run once the step waits. */
  async function turn(kind: string, { then = '', project = 'p1', wait = '5000', pr = 0 } = {}) {
    const root = scratch();
    const [journal, progress] = [join(root, 'journal.json'), join(root, 'artifacts', 'progress.md')];
    // Whole at once: the step reads it at any moment.
    const state = (step: string) => {
      writeJson(`${journal}.new`, { prs: [{ units: [] }, { units: [] }], scenarios: [scenario('AE1')], todo: [], step: { kind: step, pr, scenarios: ['AE1@desktop'] } });
      renameSync(`${journal}.new`, journal);
    };
    if (kind) state(kind);
    writeJson(join(root, 'runs.json'), { runs: [{ id: 'run-1', workflow_name: 'malinindev/dev-elves:qa', codebase_id: 'p1' }, { id: 'other', workflow_name: 'malinindev/dev-elves:engineer', codebase_id: project }] });
    mkdirSync(join(root, 'bin'));
    writeFileSync(join(root, 'bin', 'archon'), `#!/bin/sh\ncase "$2" in status) cat '${root}/runs.json';; artifacts) [ -f '${journal}' ] && cat '${journal}' || { echo 'Artifact not found: journal.json' >&2; exit 1; };; esac\n`, { mode: 0o755 });
    // Beside this process, which has to change the journal meanwhile.
    const child = spawn('bun', ['--no-env-file', `--preload=${join(import.meta.dir, 'archon-script.preload.ts')}`, join(PACK, 'qa', 'scripts', 'turn.ts')], { env: { ...process.env, PATH: `${join(root, 'bin')}:${process.env.PATH}`, ARTIFACTS_DIR: join(root, 'artifacts'), WORKFLOW_ID: 'run-1', PACK_DIR: PACK, EW_POLL_MS: '50', EW_WAIT_MS: wait } });
    let out = '';
    child.stdout.on('data', chunk => (out += chunk));
    const closed = new Promise(resolve => child.on('close', resolve));
    if (then) {
      while (!existsSync(progress) && child.exitCode === null) await Bun.sleep(20);
      if (then === 'unreadable') writeFileSync(join(root, 'bin', 'archon'), '#!/bin/sh\necho "database is locked" >&2; exit 1\n');
      else state(then);
    }
    await closed;
    return { ...JSON.parse(out), said: existsSync(progress) ? readFileSync(progress, 'utf8') : '' };
  }

  test('so a check waits for them, and says so once', async () => {
    expect(await turn('validate', { then: 'publish' })).toEqual({ free: true, reason: '', said: 'Waits for the testers of run other, who have the same test accounts.\n' });
  });
  test('and is given up when they do not end', async () => {
    expect(await turn('validate', { wait: '200' })).toMatchObject({ free: false, reason: expect.stringContaining('testers of run other') });
  });
  test('from the review that starts the apps, and so the seed, to the last tester', async () => {
    expect(await turn('review', { pr: 1, then: 'publish' })).toMatchObject({ free: true, said: expect.stringContaining('Waits for the testers of run other') });
  });
  test('a look that fails does not say that they are done', async () => {
    expect(await turn('validate', { then: 'unreadable', wait: '1500' })).toMatchObject({ free: false, reason: expect.stringContaining('database is locked') });
  });
  test('a run with no plan yet, at another step, or of another project, is not waited for', async () => {
    expect([await turn(''), await turn('review'), await turn('validate', { project: 'p2' })]).toEqual(Array(3).fill({ free: true, reason: '', said: '' }));
  });
});

test('Archon has to refuse to run it in a person\'s checkout, for it undoes everything there, whatever happened before', () => {
  const { worktree, mutates_checkout, nodes } = Bun.YAML.parse(readFileSync(join(PACK, 'qa', 'qa.yaml'), 'utf8')) as { worktree: { enabled: boolean }; mutates_checkout: boolean; nodes: { id: string; trigger_rule?: string; always_run?: boolean; loop_group?: object }[] };
  expect([worktree.enabled, mutates_checkout]).toEqual([true, false]);
  expect(nodes.find(node => node.id === 'undo')).toMatchObject({ trigger_rule: 'all_done', always_run: true });
  // A resumed run goes on where the checkout stands. The block goes on past a tester that failed; a loop does not.
  expect(nodes.find(node => node.id === 'check')).toHaveProperty('loop_group');
  expect(nodes.find(node => node.id === 'leave')).toMatchObject({ trigger_rule: 'none_failed_min_one_success' });
});

test('the checkout ends on a commit GitHub has, with no branch left behind, and the user\'s commit is safe', () => {
  const { checkout, run, put } = machine();
  const git = (...args: string[]) => execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', ...args], { cwd: checkout, encoding: 'utf8' }).trim();
  git('init', '-q', '-b', 'feature');
  git('add', '-A');
  git('commit', '-qm', 'base');
  const base = git('rev-parse', 'HEAD');
  // What the change ignores is a file nobody knows once the checkout is on the base again.
  put(join(checkout, '.gitignore'), '.cache/\n');
  git('add', '-A');
  git('commit', '-qm', 'not pushed');
  const commit = git('rev-parse', 'HEAD');
  put(join(checkout, '.cache', 'log'), 'of the app');
  put(join(checkout, '.git', 'hooks', 'post-checkout'), '#!/bin/sh\ntouch hook-ran\n');
  execFileSync('chmod', ['+x', join(checkout, '.git', 'hooks', 'post-checkout')]);
  git('-c', 'core.hooksPath=/dev/null', 'checkout', '-q', '-b', 'archon/task-qa-1');
  expect(run('leave', { base }).output).toEqual({ left: 'archon/task-qa-1' });
  expect([git('rev-parse', 'HEAD'), git('branch', '--show-current'), git('for-each-ref', '--format=%(refname:short) %(objectname)', 'refs/heads'), git('status', '--porcelain')]).toEqual([base, '', `feature ${commit}`, '']);
  // Once more, as after a cut-off.
  expect(run('leave', { base }).output).toEqual({ left: '' });
});
