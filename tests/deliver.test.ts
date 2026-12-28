// The deliver loop as Archon runs it: the real scripts on a real repository with a bare origin,
// and stand-ins for GitHub and the author, who also writes what revmux leaves of a review.
import { describe, expect, test } from 'bun:test';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import type { Journal } from '../workflows/.shared/journal.ts';
import { layOutTask } from '../workflows/.shared/lite.ts';
import { reviewTask } from '../workflows/.shared/review.ts';
import { CONTINUE, FAKE_ARCHON, fakeGitHub, fakePlaywright, fakeTools, outcomes, PACK, runScript, scratch, writeJson } from './helpers.ts';

type Pull = { url: string; number: number; title: string; head: string; base: string; draft: boolean; body: string; report?: string; checks?: object[]; mergeable?: string; comments?: object[]; threads?: object[]; silent?: boolean };
type Picked = { number: number; kind: string; lite: boolean; step: string; task: string; prs: string; scenarios: string; qa: boolean; judge: boolean; requirements: string; report: boolean; question: string; base: string };
type Found = { id: string; severity: string; title: string; file?: string };
/** A run whose plan has these pull requests, each with its units. */
function world(slices: Record<string, string[]>, settings: Record<string, string> = {}, scenarios: object[] = []) {
  const root = scratch();
  const [dir, origin, bin, state] = ['checkout', 'origin.git', 'bin', 'github.json'].map(name => join(root, name)) as [string, string, string, string];
  // Where Archon keeps them; `goOn` moves to the next run's.
  let artifacts = join(root, 'artifacts', 'runs', 'run-1');
  const git = (...args: string[]) => execFileSync('git', args, { cwd: dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  execFileSync('git', ['init', '-q', '--bare', '-b', 'main', origin]);
  execFileSync('git', ['init', '-q', '-b', 'main', dir]);
  for (const [key, value] of [['user.email', 't@example.com'], ['user.name', 't'], ['rebase.updateRefs', 'false']]) git('config', String(key), String(value));
  git('remote', 'add', 'origin', origin);
  const commit = (file: string, text = file) => {
    writeFileSync(join(dir, file), `${text}\n`);
    git('add', file);
    git('commit', '-qm', `${file}: ${text}`);
  };
  commit('base.txt');
  git('push', '-q', 'origin', 'main');
  // The branch Archon begins a run on; the pack never commits to it.
  git('checkout', '-q', '-b', 'archon/task');
  writeJson(join(artifacts, 'plan', 'slices.json'), Object.entries(slices).map(([name, units]) => ({ name, title: `Adds ${name}`, branch: '', units: units.map(id => ({ id, title: `builds ${id}` })) })));
  writeJson(join(artifacts, 'qa', 'scenarios.json'), scenarios);
  writeFileSync(join(artifacts, 'doc.md'), '# Plan\n');
  writeFileSync(join(artifacts, 'plan', 'approved-doc.md'), '# Plan\n');
  writeJson(join(artifacts, 'plan', 'requirements.json'), []);
  fakeTools(bin);
  fakeGitHub(bin, state, origin);
  const all = {
    base: git('rev-parse', 'HEAD'), stack: 'auto', task_key: '', qa_devices: 'desktop', title_language: '', advisory_checks: '', commit_checks: '', final_checks: '',
    qa_apps: '', qa_start_command: '', qa_ready_path: '/', qa_seed_command: '', qa_login_test: '', qa_users: '', review_bots: '', ...settings,
  };
  const env = { PATH: `${bin}:${process.env.PATH}`, BASE_BRANCH: 'main', CLAUDE_CONFIG_DIR: root, EW_POLL_MS: '100', EW_WAIT_MS: '500' };
  const script = (name: string, inputs: Record<string, string> = {}, more: Record<string, string> = {}) => {
    const done = runScript(`engineer-deliver/scripts/${name}.ts`, { ...all, ...inputs }, { artifacts, cwd: dir, env: { ...env, ...more } });
    if (done.status !== 0) throw new Error(`${name} failed: ${done.stderr}`);
    return done.output as Record<string, unknown>;
  };
  const pick = (answered = '') => script('pick', { answered }) as unknown as Picked;
  const record = (picked: Picked, found: Record<string, unknown> = {}) => {
    const none = { author: null, author_lite: null, decided: null, qa: null, requirements: null, watched: null };
    const { report, ...steps } = found;
    const given = Object.fromEntries(Object.entries({ ...none, ...steps }).map(([name, value]) => [name, JSON.stringify(value)]));
    // A report asked for and not given is one that failed.
    const listing = outcomes(root, picked.report ? [{ node_id: 'work.report', state: report ? 'completed' : 'failed', output: report }] : []);
    return (script('record', { number: String(picked.number), ...given }, { NODE_OUTCOMES_FILE: listing }) as { finished: boolean }).finished;
  };
  const journal = () => JSON.parse(readFileSync(join(artifacts, 'journal.json'), 'utf8')) as Journal;
  const remarks = (): string[] => (existsSync(join(artifacts, 'remarks.json')) ? JSON.parse(readFileSync(join(artifacts, 'remarks.json'), 'utf8')).map((r: { scope: string; text: string }) => `${r.scope}: ${r.text}`) : []);
  const progress = () => readFileSync(join(artifacts, 'progress.md'), 'utf8').trim().split('\n');
  /** What a round of revmux on this pull request leaves; one with no findings given never ended. */
  const reviewed = (at: number, findings?: Found[]) => {
    const task = join(artifacts, 'revmux', 'tasks', reviewTask(at));
    const round = join(task, `${(existsSync(task) ? readdirSync(task).length : 0) + 1}-round`);
    mkdirSync(join(round, 'input'), { recursive: true });
    if (findings) writeJson(join(round, 'findings.json'), { sources: { expected: 1, reported: 1, degraded: [] }, findings });
  };
  const pulls = () => (JSON.parse(readFileSync(state, 'utf8')) as { prs: Pull[] }).prs;
  const github = (change: (prs: Pull[]) => void) => {
    const prs = pulls();
    change(prs);
    writeJson(state, { ...JSON.parse(readFileSync(state, 'utf8')), prs });
  };
  const signOut = (signedOut: boolean) => writeJson(state, { prs: pulls(), signedOut });
  /** What an author that does the step `publish` as told leaves on GitHub. */
  const publish = () => {
    const names = journal().prs;
    git('push', '-q', '--force', 'origin', ...names.map(pr => pr.branch));
    github(prs => {
      for (const [i, pr] of names.entries()) {
        if (prs.some(each => each.head === pr.branch)) continue;
        prs.push({ url: `https://github.com/o/r/pull/${i + 1}`, number: i + 1, title: [all.task_key && `[${all.task_key}]`, pr.title].filter(Boolean).join(' '), head: pr.branch, base: names[i - 1]?.branch ?? 'main', draft: false, body: 'What it does.' });
      }
    });
  };
  /** Goes on in a new run, as continue-run.ts and Archon start it; returns what `start` says and the flags Archon got. */
  const goOn = (status = 'failed', flags: string[] = [], after = () => {}) => {
    const from = basename(artifacts);
    const to = `run-${Number(from.slice(4)) + 1}`;
    const runs = join(root, 'archon.json');
    writeJson(runs, { [from]: { id: from, status, started_at: '2026-12-23T00:00:00Z', workflow_name: 'malinindev/dev-elves:engineer', output_root: root, adopted_from_run_id: null, leave_behind: { worktree: dir, worktreeLive: true, branch: 'archon/task', adopted_by: [] }, metadata: { inputs: { task: 'Split a bill.', stack: 'auto', qa_devices: 'desktop' }, dispatch: { supplied_inputs: ['stack', 'task'] } } } });
    writeFileSync(join(bin, 'archon'), FAKE_ARCHON, { mode: 0o755 });
    const asked = spawnSync('bun', [CONTINUE, from, ...flags], { cwd: root, encoding: 'utf8', env: { ...process.env, ...env, FAKE_RUNS: runs } });
    if (asked.status !== 0) throw new Error(asked.stderr);
    after();
    const earlier = artifacts;
    artifacts = join(root, 'artifacts', 'runs', to);
    mkdirSync(artifacts);
    const started = runScript('engineer/scripts/start.ts', { spec: 'null' }, { artifacts, cwd: dir, env: { ...env, ADOPTED_RUN_DIR: earlier, ARCHON_CLI_COMMAND: JSON.stringify([join(bin, 'archon')]), FAKE_RUNS: runs } });
    if (started.status !== 0) throw new Error(started.stderr);
    script('init');
    return { started: started.output, flags: JSON.parse(readFileSync(`${runs}.started`, 'utf8')) as string[], status: JSON.parse(readFileSync(runs, 'utf8'))[from].status as string };
  };
  script('init');
  return { dir, bin, get artifacts() { return artifacts; }, git, commit, script, pick, record, journal, remarks, progress, reviewed, pulls, github, signOut, publish, all, goOn };
}
type World = ReturnType<typeof world>;

const done = (over: object = {}) => ({ status: 'done', summary: 'did it', sign_in: '', fixed: [], affected: [], unconfirmed: [], older: [], not_ours: [], rerun: false, settled: [], remarks: [], ...over });
const met = { items: [{ id: 'R1', status: 'met', evidence: 'a.ts:1' }], unrequested: [], deviations: [] };
/** Runs the loop to its end; `author` does each step of the author, a unit by a commit of its own file. */
function drive(w: World, author: (picked: Picked) => object | undefined = () => undefined, most = 40) {
  const steps: string[] = [];
  const tasks: string[] = [];
  for (let round = 0; round < most; round += 1) {
    const picked = w.pick();
    steps.push(picked.step);
    const found: Record<string, unknown> = {};
    if (picked.report) found.report = { summary: 'Bills are split.', person: ['Turn the flag on.'], left_out: ['Tips are not split: the task names bills alone.'] };
    if (picked.kind === 'author') {
      tasks.push(picked.task);
      const said = author(picked);
      if (!said && picked.step.startsWith('unit')) w.commit(`${picked.step.slice(5)}.txt`);
      if (!said && picked.step.startsWith('review')) w.reviewed(w.journal().step?.pr ?? 0, []);
      if (!said && picked.step === 'publish') w.publish();
      found[picked.lite ? 'author_lite' : 'author'] = said ?? done();
    } else if (picked.kind === 'validate') found.requirements = met;
    else if (picked.kind === 'watch') found.watched = w.script('watch');
    else if (picked.kind === 'consult') found.decided = { decision: 'stop', guidance: 'leave it', spec_amendment: '' };
    if (w.record(picked, found)) return { steps, tasks };
  }
  throw new Error(`No end: ${steps.join(', ')}`);
}
const scenario = (id: string, over: object = {}) => ({ id, criterion: 'R1', main: true, title: `shows ${id}`, devices: ['desktop'], units: ['U1'], ...over });

describe('a run from the plan to its pull requests', () => {
  test('a stack is built branch on branch, each pull request reviewed before the next, published and confirmed on GitHub', () => {
    const w = world({ totals: ['U1', 'U2'], export: ['U3'] }, { commit_checks: 'lint --changed', final_checks: 'lint --all --since origin/$BASE_BRANCH', advisory_checks: 'rules --since $PR_BASE', task_key: 'PDF-7' });
    const published: string[] = [];
    const { steps, tasks } = drive(w, picked => {
      if (picked.step !== 'publish') return undefined;
      // The first answer claims a push that did not happen.
      return published.push(picked.task) === 1 ? done() : undefined;
    });
    expect(steps).toEqual(['unit U1', 'unit U2', 'review totals', 'unit U3', 'review export', 'validate', 'publish', 'publish', 'watch', 'finish']);
    const [bottom, top] = w.pulls();
    expect(w.journal().prs.map(pr => pr.branch)).toEqual(['feature/pdf-7-totals', 'feature/pdf-7-export']);
    expect(top).toMatchObject({ base: bottom?.head, draft: false });
    expect(w.git('log', '--format=%s', `main..${top?.head}`).split('\n')).toEqual(['U3.txt: U3.txt', 'U2.txt: U2.txt', 'U1.txt: U1.txt']);
    expect(w.journal()).toMatchObject({ outcome: 'published', pushes: 1, prs: [{ review: 'clean after 1 round' }, { review: 'clean after 1 round' }] });
    // What the author is asked for, and why again.
    expect(tasks[0]).toContain('# Build unit U1: builds U1');
    expect(tasks[0]).toContain('It is the first unit of this pull request: the branch `feature/pdf-7-totals` was just made and checked out');
    expect(published[0]).toContain('1. `feature/pdf-7-totals` into `main`: “Adds totals”\n2. `feature/pdf-7-export` into `feature/pdf-7-totals`: “Adds export”');
    expect(published[1]).toContain('The attempt before did not hold:');
    // One request to revmux: its scope, what is not in it, and the project's checks once before it.
    const review = tasks[2] ?? '';
    expect(review).toContain('**revmux fix until clean, ask no\nquestions.**');
    expect(review).toContain(`this pull request, commits \`${w.all.base}..feature/pdf-7-totals\` on branch \`feature/pdf-7-totals\``);
    expect(review).toContain('Out of scope, to be written into every round: the units of the pull requests above this one, U3 (builds U3).');
    expect(review).toContain(`--task pr-1 --tasks-dir ${join(w.artifacts, 'revmux', 'tasks')} --config-dir ${join(w.artifacts, 'revmux', 'config')}`);
    expect(review).toContain('`BASE_BRANCH` is not set in your shell: set it to `main` for this.\n\nlint --all --since origin/$BASE_BRANCH');
    expect(review.indexOf('rules --since $PR_BASE')).toBeGreaterThan(review.indexOf('lint --all'));
    expect(review.indexOf('lint --changed')).toBeGreaterThan(review.indexOf('**4. Once the review has ended**'));
    expect(tasks[4]).toContain('--task pr-2');
    expect(tasks[4]).not.toContain('Out of scope');
    // What the person who waits is told, a line for each part that is over.
    expect(w.progress()).toEqual([
      'The plan is ready: 2 pull requests, 0 QA scenarios.',
      'The code of pull request 1 of 2 is written: Adds totals.',
      'The review of pull request 1 of 2 is over: clean after 1 round.',
      'The code of pull request 2 of 2 is written: Adds export.',
      'The review of pull request 2 of 2 is over: clean after 1 round.',
      'QA is over: the plan has no scenario for it.',
      'Open on GitHub: https://github.com/o/r/pull/1, https://github.com/o/r/pull/2. CI and the review bots are next.',
    ]);
    const settled = w.script('settle');
    expect(settled).toEqual({ published: true, qa: true, summary: 'Bills are split.\n\nLeft out on purpose:\n- Tips are not split: the task names bills alone.', failed: [] });
    expect(w.pulls()[0]?.report).toBe('# Report\n\nPublished: https://github.com/o/r/pull/1, https://github.com/o/r/pull/2; no CI check is red.\n\nBills are split.\n\n## For a person to do\n\n- Turn the flag on.\n\n## Left out on purpose\n\n- Tips are not split: the task names bills alone.\n');
    const listing = outcomes(w.artifacts, [{ node_id: 'settle', state: 'completed', output: settled }]);
    expect(w.script('result', {}, { NODE_OUTCOMES_FILE: listing })).toEqual({ status: 'pr-ready', pr_urls: ['https://github.com/o/r/pull/1', 'https://github.com/o/r/pull/2'], remarks: 0, reason: '', summary: settled.summary });
  }, 60_000);

  test('what the last round left open is a remark of its pull request, but what the author fixed after it', () => {
    const w = world({ a: ['U1'], b: ['U2'] });
    drive(w, picked => {
      if (picked.step !== 'review a') return undefined;
      w.reviewed(0, [{ id: 'x', severity: 'major', title: 'Found first and fixed' }]);
      w.reviewed(0, [{ id: 'b-1', severity: 'major', title: 'Lost write', file: 'U1.txt' }, { id: 'b-2', severity: 'minor', title: 'A name', file: 'U1.txt' }, { id: 'b-3', severity: 'minor', title: 'A typo' }]);
      return done({ fixed: ['b-3'] });
    });
    expect(w.journal().prs[0]?.review).toBe('stopped after 2 rounds with 1 serious finding open');
    expect(w.remarks()).toEqual(['a: [major] Lost write (U1.txt)', 'a: [minor] A name (U1.txt)']);
  }, 60_000);

  test('a lower pull request that later work changes is not reviewed again: the review above it is told to read the change', () => {
    const w = world({ a: ['U1'], b: ['U2'] });
    let [text, old, now] = ['', '', ''];
    const { steps } = drive(w, picked => {
      if (picked.step === 'unit U2') {
        w.commit('U2.txt');
        old = w.git('rev-parse', 'feature/a');
        w.git('checkout', '-q', 'feature/a');
        w.commit('later.txt');
        now = w.git('rev-parse', 'HEAD');
        w.git('rebase', '-q', '--update-refs', '--onto', 'feature/a', old, 'feature/b');
        return done();
      }
      if (picked.step === 'review b') text = picked.task;
      return undefined;
    });
    expect(steps.filter(step => step.startsWith('review'))).toEqual(['review a', 'review b']);
    expect(text).toContain(`- a: \`git diff ${old} ${now}\``);
  }, 60_000);

  test('a review that cannot run is tried once more; then the run goes on, and the pull request says so', () => {
    const w = world({ a: ['U1'] });
    const asked: string[] = [];
    const { steps } = drive(w, picked => {
      if (!picked.step.startsWith('review')) return undefined;
      asked.push(picked.task);
      if (asked.length === 1) w.reviewed(0, [{ id: 'b-1', severity: 'major', title: 'Lost write' }]);
      w.reviewed(0);
      return done();
    });
    expect(steps).toEqual(['unit U1', 'review a', 'review a', 'validate', 'publish', 'watch', 'finish']);
    expect(asked[1]).toContain('The review has no complete last round: the round ended without a report');
    expect(w.journal()).toMatchObject({ outcome: 'published', prs: [{ review: 'did not complete after 3 rounds' }] });
    // What the last whole round found is still told.
    expect(w.remarks()).toEqual(['whole change: The code review (revmux) did not complete, so this code went on without a clean review: the round ended without a report', 'whole change: [major] Lost write']);
  }, 60_000);

  test('the author gets what the last review of the plan left open, with each unit', () => {
    const w = world({ a: ['U1'] });
    expect(w.pick().task).not.toContain('open-findings.md');
    writeFileSync(join(w.artifacts, 'plan', 'open-findings.md'), '### MAJOR g-1: The page shows through\n');
    const { tasks } = drive(w);
    expect(tasks.filter(task => task.includes(join(w.artifacts, 'plan', 'open-findings.md')))).toHaveLength(1);
    expect(tasks.find(task => task.includes('open-findings.md'))).toContain('One whose title starts with `Cut:` says the plan is larger than the task: build the unit as planned');
    expect(tasks[0]).toContain('# Build unit U1');
  }, 60_000);

  test('the files QA needs and no fixture gives are made before the review of the last pull request', () => {
    const w = world({ a: ['U1'], b: ['U2'] });
    writeFileSync(join(w.artifacts, 'qa', 'to-make.md'), '- `two-pages.pdf`: Join a.pdf and b.pdf');
    const { tasks } = drive(w);
    expect(tasks.map(task => task.includes('- `two-pages.pdf`: Join a.pdf and b.pdf'))).toEqual([false, false, false, true, false]);
  }, 60_000);

  test("QA's apps start while the last pull request is reviewed", async () => {
    const server = `node -e "require('http').createServer((q, r) => r.end('up')).listen(process.env.PORT)"`;
    const w = world({ a: ['U1'], b: ['U2'] }, { qa_start_command: server }, [scenario('AE1')]);
    const log = () => join(w.artifacts, 'qa-runtime', 'ahead.log');
    for (const step of ['unit U1', 'review a', 'unit U2']) {
      const picked = w.pick();
      expect([picked.step, existsSync(log())]).toEqual([step, false]);
      if (picked.step === 'review a') w.reviewed(0, []);
      else w.commit(`${step.slice(5)}.txt`);
      w.record(picked, { author: done() });
    }
    expect(w.pick().step).toBe('review b');
    for (let i = 0; i < 100 && !readFileSync(log(), 'utf8'); i += 1) await Bun.sleep(100);
    expect(readFileSync(log(), 'utf8')).toContain('started: app at http://localhost:');
    runScript('engineer-qa/scripts/stop.ts', {}, { artifacts: w.artifacts, cwd: w.dir });
  }, 30_000);
});

describe('a lite run', () => {
  /** A run `layOutTask` prepared, as `start` does in a lite one. */
  const lite = () => {
    const w = world({}, { task_key: 'PDF-7' });
    layOutTask(w.artifacts, 'Round the total\n\nIt shows 36.6666.', '', 'fix/pdf-7-total');
    rmSync(join(w.artifacts, 'journal.json'));
    w.script('init');
    return w;
  };
  test('goes from the task to its pull request, reviewed against the task, and the report says nobody looked at the app', () => {
    const w = lite();
    expect(w.pick()).toMatchObject({ kind: 'author', lite: true });
    const { steps, tasks } = drive(w);
    expect(steps).toEqual(['unit task', 'review Round the total', 'publish', 'watch', 'finish']);
    expect(w.pulls().map(pr => pr.head)).toEqual(['fix/pdf-7-total']);
    const [task, review, publish] = tasks as [string, string, string];
    expect(task).toContain(`\`${join(w.artifacts, 'doc.md')}\` is the task`);
    expect(review).toContain(join(w.artifacts, 'plan', 'approved-doc.md'));
    expect(publish).toContain("write one by the repository's rules");
    expect([review, publish].join()).not.toMatch(/units|QA checks/);
    expect(w.progress().join('\n')).not.toMatch(/plan is ready|QA/);
    expect(w.script('settle')).toMatchObject({ published: true, qa: false });
    expect(readFileSync(join(w.artifacts, 'report.md'), 'utf8')).toContain('Nobody checked this change in the running app');
    expect(w.remarks()).toEqual([]);
  });
  test('split by its author becomes a stack, each pull request reviewed for its own part', () => {
    const w = lite();
    // Somebody has the name the second branch would get.
    w.git('push', '-q', 'origin', 'main:refs/heads/fix/pdf-7-total-2');
    const { steps, tasks } = drive(w, picked => {
      if (!picked.step.startsWith('unit')) return undefined;
      w.commit(`${picked.step.slice(5)}.txt`);
      return done(picked.step === 'unit task' ? { name: 'Round the total', later: ['Round the tip'], remarks: ['Rates are not rounded.'] } : { name: 'Round the tip', later: [] });
    });
    expect(steps).toEqual(['unit task', 'review Round the total', 'unit task-2', 'review Round the tip', 'publish', 'watch', 'finish']);
    expect(w.pulls().map(pr => [pr.head, pr.base])).toEqual([['fix/pdf-7-total', 'main'], ['fix/pdf-7-total-3', 'fix/pdf-7-total']]);
    const [, first, part, second, publish] = tasks as [string, string, string, string, string];
    expect(first).toContain('Out of scope, to be written into every round: the pull requests still to come, as the section `## Plan` has them: “Round the tip”.');
    expect(tasks[0]).toContain('about 750 changed lines');
    expect(part).toContain('# Do the next part of the task: Round the tip');
    expect(part).toContain('on top of the pull request below');
    expect(second).not.toContain('Out of scope');
    expect(publish).toContain('2. `fix/pdf-7-total-3` into `fix/pdf-7-total`: “Round the tip”');
    expect(w.progress()[1]).toBe('The code of pull request 1 of 2 is written: Round the total.');
    expect(w.remarks()).toEqual(['Round the total: Rates are not rounded.']);
  }, 60_000);
  test('takes back what a part that is given up changed in the pull requests below it', () => {
    const w = lite();
    let reviewed = '';
    const { steps } = drive(w, picked => {
      if (picked.step === 'unit task-2') {
        reviewed ||= w.git('rev-parse', 'fix/pdf-7-total');
        w.commit('part.txt');
        w.git('branch', '-f', 'fix/pdf-7-total', 'HEAD');
        return done({ status: 'stuck', summary: 'No access.' });
      }
      if (picked.step !== 'unit task') return undefined;
      w.commit('task.txt');
      return done({ name: 'Round the total', later: ['Round the tip'] });
    });
    expect(steps).toEqual(['unit task', 'review Round the total', 'unit task-2', 'consult', 'publish', 'watch', 'finish']);
    expect(w.git('rev-parse', 'fix/pdf-7-total')).toBe(reviewed);
    expect(w.pulls().map(pr => pr.head)).toEqual(['fix/pdf-7-total']);
    expect(w.remarks()[0]).toContain('A part of the task is not done: Round the tip. Why: No access.');
  }, 60_000);
  test('stays lite when it goes on in a new run', () => {
    const w = lite();
    w.record(w.pick(), { author_lite: done({ status: 'failed', summary: 'cut off' }) });
    expect(w.journal().step?.note).toContain('cut off');
    w.goOn();
    expect(w.journal().lite).toBe(true);
    expect(w.pick()).toMatchObject({ lite: true, step: 'unit task', task: expect.stringContaining('read the task') });
  });
  test('that gives the task up publishes nothing and says why', () => {
    const w = lite();
    expect(drive(w, () => done({ status: 'stuck', summary: 'Too large.' })).steps).toEqual(['unit task', 'consult']);
    w.script('settle');
    expect(w.script('result', {}, { NODE_OUTCOMES_FILE: outcomes(w.artifacts, []) })).toMatchObject({ status: 'failed', pr_urls: [], reason: expect.stringContaining('Too large.') });
  });
});

describe('a login that expired', () => {
  test('stops the run at its step, which goes on once a person has signed in', () => {
    const w = world({ a: ['U1'] });
    w.record(w.pick(), { author: (w.commit('U1.txt'), done()) });
    // The author says it itself, or the pack sees it behind a step that failed.
    w.record(w.pick(), { author: done({ sign_in: 'Codex: run `codex login`' }) });
    const asked = w.pick();
    expect(asked).toMatchObject({ kind: 'ask', question: 'Codex: run `codex login`\n\nThe run waits here and goes on from the same place once this is done.' });
    w.record(asked);
    const again = w.pick('continue');
    expect(again.step).toBe('review a');
    expect(again.task).toContain('This step stopped for a sign-in (Codex: run `codex login`), which a person has renewed.');
    w.reviewed(0, []);
    w.record(again, { author: done() });
    w.record(w.pick(), { requirements: met });
    w.signOut(true);
    const publish = w.pick();
    w.record(publish, { author: done({ status: 'stuck', summary: 'the push is refused' }) });
    expect(w.pick()).toMatchObject({ kind: 'ask', question: expect.stringContaining('The GitHub login has expired: run `gh auth login` on the machine of this run.') });
    // Stopped here, nothing was published.
    w.signOut(false);
    expect(w.pick('stop').kind).toBe('finish');
    expect(w.journal().outcome).toBe('not-published');
  }, 30_000);
  test('of Codex asks before a step of its own, which would end the run', () => {
    const w = world({ a: ['U1'] });
    const codex = (body: string) => writeFileSync(join(w.bin, 'codex'), `#!/bin/sh\n${body}\n`, { mode: 0o755 });
    // What is stored still looks signed in.
    codex('[ "$1" = login ] && exit 0; echo "Your access token could not be refreshed. Please log out and sign in again." >&2; exit 1');
    const asks = { kind: 'ask', judge: false, question: expect.stringContaining('The Codex login has expired: run `codex login` on the machine of this run.') };
    writeJson(join(w.artifacts, 'journal.json'), { ...w.journal(), stage: 'validate', step: null, todo: [{ kind: 'validate', scenarios: null, requirements: null }] });
    expect(w.pick()).toMatchObject(asks);
    // Still not signed in: it asks again.
    expect(w.pick('continue')).toMatchObject(asks);
    codex('echo "You have hit your usage limit" >&2; exit 1');
    expect(w.pick('continue')).toMatchObject({ kind: 'validate', judge: true });
    codex('echo "401 Unauthorized" >&2; exit 1');
    const stuck = { kind: 'publish', attempt: 1, consulted: false, note: '' };
    writeJson(join(w.artifacts, 'journal.json'), { ...w.journal(), step: { kind: 'consult', attempt: 1, consulted: false, note: 'refused', stuck } });
    expect(w.pick()).toMatchObject(asks);
    codex('exit 0');
    const asked = w.pick('continue');
    expect(asked.kind).toBe('consult');
    // What is to be decided is said still.
    expect(asked.task).toStartWith('refused\n');
  }, 30_000);
  test('of GitHub stops the start of the journal, which goes on once a person has signed in', () => {
    const w = world({ a: ['U1'] });
    rmSync(join(w.artifacts, 'journal.json'));
    w.git('remote', 'set-url', 'origin', join(w.dir, 'refused'));
    expect(() => w.script('init')).toThrow('init failed');
    w.signOut(true);
    expect(w.script('init')).toEqual({ started: false, sign_in: expect.stringContaining('The GitHub login has expired') });
    expect(existsSync(join(w.artifacts, 'journal.json'))).toBe(false);
  }, 30_000);
  test('of the test accounts asks before QA goes on without them', () => {
    const w = world({ a: ['U1'] }, {}, [scenario('AE1')]);
    writeJson(join(w.artifacts, 'journal.json'), { ...w.journal(), stage: 'validate', step: null, todo: [{ kind: 'validate', scenarios: null, requirements: null }] });
    w.record(w.pick(), { qa: { ran: false, problem: 'sign-in', reason: 'the password was refused' }, requirements: met });
    expect(w.pick()).toMatchObject({ kind: 'ask', question: expect.stringContaining('Blind QA could not sign in with its test accounts (qa_login_test): the password was refused') });
    // The requirements were judged already.
    expect(w.pick('continue')).toMatchObject({ kind: 'validate', scenarios: 'AE1@desktop', judge: false });
  }, 30_000);
});

describe('what the author leaves in the checkout', () => {
  test('a dirty checkout or a stack out of order is not taken for done; the next try hears why', () => {
    const w = world({ a: ['U1'], b: ['U2'] });
    let picked = w.pick();
    writeFileSync(join(w.dir, 'left.txt'), 'x');
    w.record(picked, { author: done() });
    expect(w.journal().step).toMatchObject({ kind: 'unit', unit: 'U1', attempt: 2 });
    picked = w.pick();
    expect(picked.task).toContain('The checkout has uncommitted changes: ?? left.txt.');
    // The same step goes on in the checkout as it is: its work may be half there.
    expect(existsSync(join(w.dir, 'left.txt'))).toBe(true);
    w.git('add', 'left.txt');
    w.git('commit', '-qm', 'U1');
    w.git('checkout', '-q', '--detach');
    w.record(picked, { author: done() });
    expect(w.pick().task).toContain('The checkout is on a detached HEAD, not on feature/a.');
  }, 30_000);
  test('a step the run was cut off in is given again, said so; one recorded twice changes nothing twice', () => {
    const w = world({ a: ['U1', 'U2'] });
    w.pick();
    writeFileSync(join(w.dir, 'half.txt'), 'x');
    const again = w.pick();
    expect(again).toMatchObject({ number: 2, step: 'unit U1' });
    expect(again.task).toContain('This step was cut off before it reported.');
    expect(existsSync(join(w.dir, 'half.txt'))).toBe(true);
    w.commit('half.txt');
    w.record(again, { author: done({ remarks: ['a flaky test'] }) });
    w.record(again, { author: done({ remarks: ['a flaky test'] }) });
    expect(w.journal().prs[0]?.units.map(u => u.done)).toEqual([true, false]);
    expect(w.remarks()).toEqual(['whole change: a flaky test']);
    expect(w.pick()).toMatchObject({ step: 'unit U2' });
  }, 30_000);
  test('a stuck author gets an independent decision; a change of the plan it makes is written down', () => {
    const w = world({ a: ['U1'] });
    w.record(w.pick(), { author: done({ status: 'stuck', summary: 'R1 and R2 exclude each other' }) });
    const asked = w.pick();
    expect(asked).toMatchObject({ kind: 'consult' });
    expect(asked.task).toStartWith('R1 and R2 exclude each other');
    expect(asked.task).toContain('# Build unit U1');
    w.record(asked, { decided: { decision: 'continue', guidance: 'Follow R1.', spec_amendment: 'R2 holds for admins only.' } });
    expect(w.pick().task).toContain('An independent reviewer decided: Follow R1.');
    expect(readFileSync(join(w.artifacts, 'doc.md'), 'utf8')).toContain('(changed at implementation, U1: R2 holds for admins only.)');
    expect(readFileSync(join(w.artifacts, 'deviations.md'), 'utf8')).toBe('- U1: R2 holds for admins only.\n');
  }, 30_000);
  describe('a review its author could not end', () => {
    /** The review of the second pull request, after two rounds whose fixes are committed on both branches. */
    function stuckReview(leave: (w: World) => void) {
      const w = world({ a: ['U1'], b: ['U2'] });
      w.record(w.pick(), { author: (w.commit('U1.txt'), done()) });
      const first = w.pick();
      w.reviewed(0, []);
      w.record(first, { author: done() });
      w.record(w.pick(), { author: (w.commit('U2.txt'), done()) });
      const review = w.pick();
      expect(review.step).toBe('review b');
      const before = w.git('rev-parse', 'feature/b');
      w.reviewed(1, [{ id: 'x', severity: 'major', title: 'Loses the sum' }]);
      w.reviewed(1, [{ id: 'x', severity: 'major', title: 'Rounds down' }]);
      w.commit('fix.txt');
      const fixed = w.git('rev-parse', 'feature/b');
      leave(w);
      w.record(review, { author: done({ status: 'stuck', summary: 'the branches conflict', fixed: ['2-round/x'] }) });
      return { w, before, fixed, at: () => w.git('rev-parse', 'feature/b') };
    }

    test('keeps its fixes when only another branch is checked out', () => {
      const { w, fixed, at } = stuckReview(each => each.git('checkout', '-q', 'feature/a'));
      expect([at(), w.git('branch', '--show-current')]).toEqual([fixed, 'feature/b']);
      expect(w.remarks()).toEqual([expect.stringContaining('was stopped before its end: the branches conflict')]);
    }, 30_000);
    test('names what it says it fixed when not all of its work is on the branches', () => {
      for (const leave of [(each: World) => writeFileSync(join(each.dir, 'half.txt'), 'x'), (each: World) => { each.git('checkout', '-q', '--detach'); each.commit('loose.txt'); }]) {
        const { w, fixed, at } = stuckReview(leave);
        expect([at(), w.git('branch', '--show-current'), w.git('status', '--porcelain')]).toEqual([fixed, 'feature/b', '']);
        expect(w.remarks()).toEqual([expect.stringMatching(/the branches conflict\. Some of its fixes may not be on the branches.*refs\/ew\/undone\//), expect.stringContaining('Rounds down')]);
      }
    }, 30_000);
    test('names what every round found when the branches had to go back', () => {
      const { w, before, at } = stuckReview(each => { each.git('checkout', '-q', 'feature/a'); each.commit('lower.txt'); });
      expect([at(), w.git('branch', '--show-current')]).toEqual([before, 'feature/b']);
      expect(w.remarks()).toEqual([expect.stringMatching(/the branches conflict\. Its branches no longer .* all its fixes were taken back/), expect.stringContaining('Loses the sum'), expect.stringContaining('Rounds down')]);
      expect(w.remarks()[0]).toContain('refs/ew/undone/');
      expect(w.journal().prs[1]).toMatchObject({ status: 'done', reviewed: before, review: 'stopped after 2 rounds with 2 serious findings open' });
    }, 30_000);
  });
  test('a fix given up is undone, with the branches back where they were', () => {
    const w = world({ a: ['U1'] });
    w.record(w.pick(), { author: (w.commit('U1.txt'), done()) });
    writeJson(join(w.artifacts, 'journal.json'), { ...w.journal(), stage: 'validate', requirements: { R1: { status: 'not-met', evidence: 'saves nothing' } }, todo: [{ kind: 'fix-validation' }] });
    const before = w.git('rev-parse', 'feature/a');
    const fix = w.pick();
    expect(fix.step).toBe('fix-validation');
    expect(fix.task).toContain('- Requirement R1 is not met: saves nothing');
    w.commit('bad.txt');
    w.git('checkout', '-q', '--detach');
    w.commit('loose.txt');
    w.record(fix, { author: done({ status: 'stuck', summary: 'no way' }) });
    const asked = w.pick();
    w.record(asked, { decided: { decision: 'stop', guidance: 'not worth it', spec_amendment: '' } });
    expect([w.git('rev-parse', 'feature/a'), w.git('branch', '--show-current')]).toEqual([before, 'feature/a']);
    expect(w.remarks()[0]).toContain('not worth it');
    // Nothing the author made is lost: a person may still want it.
    const kept = `refs/ew/undone/${asked.number}/feature/a`;
    expect(w.git('log', '-1', '--format=%s', kept)).toBe('bad.txt: bad.txt');
    expect(w.git('log', '-1', '--format=%s', `refs/ew/undone/${asked.number}/head`)).toBe('loose.txt: loose.txt');
    expect(readFileSync(join(w.artifacts, 'undone.md'), 'utf8')).toContain(kept);
  }, 30_000);
});

describe("what QA's steps report", () => {
  test('a recheck after a fix is given what was found before, and tells apart what else it saw', () => {
    const w = world({ a: ['U1'] });
    writeJson(join(w.artifacts, 'journal.json'), { ...w.journal(), stage: 'validate', step: null, requirements: { R1: { status: 'not-met', evidence: 'saves nothing' } }, todo: [{ kind: 'validate', scenarios: [], requirements: ['R1'] }] });
    const picked = w.pick();
    expect(picked).toMatchObject({ judge: true, qa: false, requirements: '- R1, not met before the fix: saves nothing' });
    w.record(picked, { requirements: { items: [{ id: 'R1', status: 'met', evidence: 'saved' }], unrequested: [], deviations: ['An older bug'] } });
    expect(w.journal().requirements.R1?.status).toBe('met');
    expect(w.remarks().join()).toContain('Found while a fix was checked, and not fixed: An older bug');
  }, 30_000);
  const result = (id: string, status: string, looks: string[] = []) => ({ id, device: 'desktop', status, observed: 'seen', looks });
  test('a round that did not run says nothing: the results of an earlier one do not stand for it', () => {
    const w = world({ a: ['U1'] }, {}, [scenario('AE1')]);
    const validate = (qa: object) => {
      writeJson(join(w.artifacts, 'journal.json'), { ...w.journal(), stage: 'validate', step: null, todo: [{ kind: 'validate', scenarios: null, requirements: null }] });
      w.record(w.pick(), { qa, requirements: met });
      return w.journal().scenarios[0];
    };
    writeJson(join(w.artifacts, 'qa', 'results.json'), [result('AE1', 'pass')]);
    expect(validate({ ran: false, problem: 'app-failed', reason: 'port taken' })).toMatchObject({ status: 'blocked', observed: 'app-failed: port taken' });
    expect(validate({ ran: true, problem: '', reason: '' })).toMatchObject({ status: 'pass', observed: 'seen' });
  }, 30_000);
  test('a window that looks wrong is fixed with the scenarios that fail, and what was there before the change is a remark', () => {
    const w = world({ a: ['U1'] }, {}, [scenario('AE1'), scenario('AE2'), scenario('AE3')]);
    w.record(w.pick(), { author: (w.commit('U1.txt'), done()) });
    writeJson(join(w.artifacts, 'journal.json'), { ...w.journal(), stage: 'validate', todo: [{ kind: 'validate', scenarios: null, requirements: null }] });
    writeJson(join(w.artifacts, 'qa', 'results.json'), [result('AE1', 'pass', ['The menu is cut at the right edge', 'The title jumps']), result('AE2', 'fail'), result('AE3', 'pass')]);
    w.record(w.pick(), { qa: { ran: true, problem: '', reason: '' }, requirements: met });
    const fix = w.pick();
    expect(fix.task).toContain('- QA scenario AE2@desktop, “shows AE2”, fails');
    expect(fix.task).toContain('- L1, a window looks wrong in QA scenario AE1@desktop: The menu is cut at the right edge');
    w.commit('fix.txt');
    w.record(fix, { author: done({ older: [{ id: 'L2', why: 'the base does it too' }] }) });
    // No review of the fix: QA looks again at what failed and at what the author says it touched.
    expect(w.pick()).toMatchObject({ kind: 'validate', scenarios: 'AE1@desktop,AE2@desktop', judge: false });
    writeJson(join(w.artifacts, 'journal.json'), { ...w.journal(), stage: 'finished', outcome: 'published', step: null });
    w.script('settle');
    expect(w.remarks()).toContain('whole change: QA saw in scenario AE1@desktop: The title jumps. It was so before this change: the base does it too');
  }, 30_000);
  test('a file QA did not have is at the top of the report, with the scenarios nobody checked for it', () => {
    const w = world({ a: ['U1'] }, {}, [scenario('AE1'), scenario('AE2', { devices: ['desktop', 'mobile'] }), scenario('AE3')]);
    const status: Record<string, string> = { AE1: 'pass', AE2: 'blocked', AE3: 'blocked' };
    const report = () => {
      writeJson(join(w.artifacts, 'journal.json'), { ...w.journal(), stage: 'finished', outcome: 'published', step: null, scenarios: w.journal().scenarios.map(s => ({ ...s, status: status[s.id] })) });
      w.script('settle');
      return readFileSync(join(w.artifacts, 'report.md'), 'utf8');
    };
    // A run an earlier version began has no such file.
    expect(report()).not.toContain('QA did not have');
    writeJson(join(w.artifacts, 'qa', 'missing-files.json'), { AE1: ['form 1.pdf'], AE2: ['form 1.pdf', 'form 2.pdf'], AE3: [] });
    const [title, outcome, ...rest] = report().split('\n\n');
    expect([title, outcome?.slice(0, 13)]).toEqual(['# Report', 'Not published']);
    expect(rest.slice(0, 2)).toEqual(['**QA did not have these files, so nobody checked the scenarios that need them:**', '- `form 1.pdf`: “shows AE2”\n- `form 2.pdf`: “shows AE2”']);
  }, 30_000);
});

describe('the start of the journal', () => {
  test('names and checks follow the plan and the settings; a resumed run keeps its journal', () => {
    const w = world({ 'Totals & more': ['U1'] }, { task_key: 'PDF-7' }, [scenario('AE1', { devices: ['desktop', 'mobile'] }), scenario('AE2', { devices: ['mobile'] })]);
    // On a machine that checks on a desktop only, a scenario for a phone is still looked at.
    expect(w.journal().scenarios.map(s => `${s.id}@${s.device}`)).toEqual(['AE1@desktop', 'AE2@desktop']);
    expect(w.journal().prs[0]?.branch).toBe('feature/pdf-7-totals-more');
    const before = readFileSync(join(w.artifacts, 'journal.json'), 'utf8');
    w.script('init', { qa_devices: 'desktop,mobile' });
    expect(readFileSync(join(w.artifacts, 'journal.json'), 'utf8')).toBe(before);
  });
  test('a branch keeps the name the plan gives it, unless git cannot take it, it lacks the key or it is taken', () => {
    const w = world({ a: ['U1'] });
    const name = (branch: string, key = '') => {
      const artifacts = join(scratch(), 'artifacts');
      writeJson(join(artifacts, 'plan', 'slices.json'), [{ name: 'a', title: 't', branch, units: [] }]);
      runScript('engineer-deliver/scripts/init.ts', { ...w.all, task_key: key }, { artifacts, cwd: w.dir });
      return (JSON.parse(readFileSync(join(artifacts, 'journal.json'), 'utf8')) as Journal).prs[0]?.branch;
    };
    expect(name('sergei/pdf-7-a', 'PDF-7')).toBe('sergei/pdf-7-a');
    expect(name('sergei/a', 'PDF-7')).toBe('feature/pdf-7-a');
    expect(name('a bad..name')).toBe('feature/a');
    w.git('push', '-q', 'origin', 'main:refs/heads/feature/a');
    expect(name('')).toBe('feature/a-2');
    w.git('branch', 'fix');
    expect(name('fix/a')).toBe('fix-a');
  });
});

describe('after a push', () => {
  const check = (name: string, conclusion: string, status = 'COMPLETED', startedAt = '2026-12-01T00:00:00Z') => ({ __typename: 'CheckRun', name, status, conclusion, detailsUrl: `https://ci/${name}`, startedAt });
  const by = (login: string, id: string, body: string, kind = 'User') => ({ id, author: { login, __typename: kind }, createdAt: new Date().toISOString(), body, url: `https://c/${id}` });
  /** A published pull request with this on GitHub, watched once. */
  function published(pull: Partial<Pull>, settings: Record<string, string> = {}, slices: Record<string, string[]> = { a: ['U1'] }) {
    const w = world(slices, settings);
    drive(w);
    w.github(prs => Object.assign(prs[0] as Pull, pull));
    const watch = () => {
      const found = w.script('watch') as { red: { name: string; at: number }[]; comments: number; unsure: string[]; remarks: string[] };
      // As `record` does once the watch is applied.
      renameSync(join(w.artifacts, 'ship', 'seen.json.next'), join(w.artifacts, 'ship', 'seen.json'));
      return { found, text: readFileSync(join(w.artifacts, 'ship', 'watch.md'), 'utf8') };
    };
    return { ...w, watch };
  }

  test('only the last run of a check counts; red ones, a conflict and a check that never ends are told apart', () => {
    const w = published({ checks: [check('unit', 'FAILURE'), check('unit', 'SUCCESS', 'COMPLETED', '2026-12-02T00:00:00Z'), check('e2e', 'FAILURE'), check('docs', 'SKIPPED'), check('slow', '', 'IN_PROGRESS')], mergeable: 'CONFLICTING' });
    const { found, text } = w.watch();
    expect(found.red.map(r => r.name)).toEqual(['conflict with main', 'e2e']);
    expect(found.unsure).toEqual(['CI did not finish within 0 minutes of push 1: slow on #1.']);
    expect(text).toContain('- e2e on #1: https://ci/e2e');
  }, 30_000);
  test('a job of one name in two workflows is two checks', () => {
    const w = published({ checks: [{ ...check('test', 'FAILURE'), workflowName: 'Web' }, { ...check('test', 'SUCCESS', 'COMPLETED', '2026-12-02T00:00:00Z'), workflowName: 'API' }] });
    expect(w.watch().found.red.map(r => r.name)).toEqual(['Web / test']);
  }, 30_000);
  test('CI that never showed up, and comments GitHub did not give, are said; those comments wait for the next watch', () => {
    const w = published({ silent: true, comments: [by('ann', 'c1', 'Why this?')] });
    mkdirSync(join(w.dir, '.github', 'workflows'), { recursive: true });
    const { found } = w.watch();
    expect(found.unsure).toEqual([
      'CI gave no check on #1, though the repository has workflows: they may not run for its base branch, main.',
      'GitHub did not give the comments of #1, so none of them was answered.',
      "CI did not finish within 0 minutes of push 1: GitHub's answer on #1.",
    ]);
    w.github(prs => Object.assign(prs[0] as Pull, { silent: false }));
    expect(w.watch().found.comments).toBe(1);
  }, 30_000);
  test('a bot that could not be asked is asked again by the watch that goes on, the others are not', () => {
    const w = published({}, { review_bots: 'one[bot]: echo one >> asked; test -e there\ntwo[bot]: echo two >> asked' });
    const asked = () => readFileSync(join(w.dir, 'asked'), 'utf8').trim().split('\n');
    writeFileSync(join(w.dir, 'asked'), '');
    rmSync(join(w.artifacts, 'ship', 'asked.json'));
    expect(w.watch().found.remarks).toContainEqual(expect.stringContaining('one[bot] could not be asked'));
    writeFileSync(join(w.dir, 'there'), '');
    writeFileSync(join(w.dir, 'asked'), '');
    expect(w.watch().found.remarks).not.toContainEqual(expect.stringContaining('could not be asked'));
    expect(asked()).toEqual(['one']);
  }, 30_000);
  test('comments of people and of the review bots wait for an answer once; those of other bots and of the run do not', () => {
    const thread = (id: string, comments: object[], isResolved = false) => ({ id, isResolved, path: 'a.ts', line: 3, comments: { nodes: comments } });
    const w = published({
      comments: [by('ann', 'c1', 'Why this?'), by('vercel', 'c2', 'Preview ready', 'Bot'), by('runner', 'c3', 'The report'), by('reviewer', 'c4', 'Two bugs', 'Bot')],
      threads: [thread('t1', [by('reviewer', 'n1', 'A leak', 'Bot')]), thread('t2', [by('runner', 'n2', 'A note of the person')]), thread('t3', [by('ann', 'n3', 'done')], true)],
    }, { review_bots: 'reviewer[bot]: true {number}' });
    const { found, text } = w.watch();
    expect(found).toMatchObject({ comments: 4, remarks: [] });
    expect(text).toContain('### Thread `t1` on #1, a.ts:3');
    expect(text).not.toContain('Preview ready');
    // The run's own answer in a thread is nothing new; a person's word after it is.
    w.github(([pr]) => Object.assign(pr as Pull, { threads: [thread('t1', [by('reviewer', 'n1', 'A leak', 'Bot'), by('runner', 'n4', 'Kept')]), thread('t2', [by('runner', 'n2', 'A note of the person'), by('ann', 'n5', 'Still wrong')])] }));
    expect(w.watch().found.comments).toBe(1);
  }, 30_000);
  test("a known bot's clean verdict, stale review or summary asks for nothing; its findings and unknown texts do", () => {
    const nothing = [
      "<!-- codex-review-receipt:v1 -->\nCodex Review: Didn't find any major issues. Nice work!",
      '<!-- codex-pull-request-review-summary -->\n<!-- codex-review-state:v1 {"code_review":{}} -->',
      '<!-- BUGBOT_REVIEW -->\n✅ Bugbot reviewed your changes and found no new issues!',
      '<!-- BUGBOT_REVIEW -->\n<!-- BUGBOT_REVIEW_STALE -->\nStale Bugbot comment from a previous run.',
      '## PR Summary\n\n<!-- CURSOR_SUMMARY -->\n**Medium Risk**',
      '<!-- ccr-overview-v2 -->\n### 🟢 Approval recommended\n\nThere are no active review issues.',
    ];
    const work = [
      '<!-- codex-review-receipt:v1 -->\n### 💡 Codex Review\n\nHere are some automated review suggestions',
      'Codex usage limits have been reached for code reviews.',
      '<!-- BUGBOT_REVIEW -->\nCursor Bugbot has reviewed your changes and found 1 potential issue.',
      '<!-- ccr-overview-v2 -->\n### 🟡 Changes recommended',
    ];
    const w = published({ comments: [...[...nothing, ...work].map((body, i) => by('reviewer', `c${i}`, body, 'Bot')), by('ann', 'c99', "Codex Review: Didn't find any major issues, but I did")] }, { review_bots: 'reviewer[bot]: true {number}' });
    const { found, text } = w.watch();
    expect(found).toMatchObject({ comments: work.length + 1, remarks: [] });
    expect(text).not.toContain('found no new issues');
  }, 30_000);
  test('a bot nobody asks any more is still heard: its late comment counts as left unanswered', () => {
    const w = published({ comments: [by('reviewer', 'c1', 'One more bug', 'Bot')] }, { review_bots: 'reviewer[bot]: true {number}' });
    writeJson(join(w.artifacts, 'journal.json'), { ...w.journal(), pushes: 4 });
    expect(w.watch().found).toMatchObject({ comments: 1, remarks: [] });
  }, 30_000);
  test('a bot is asked once per push, and one that stays silent is named', () => {
    const asked = join(scratch(), 'asked');
    const w = published({}, { review_bots: `reviewer: echo {number} >> ${asked}` });
    const first = readFileSync(asked, 'utf8');
    expect(w.watch().found.remarks.join()).toContain('did not answer within');
    expect(readFileSync(asked, 'utf8')).toBe(first);
  }, 30_000);

  test('the open remarks go into the descriptions, each to its pull request, and are replaced, not repeated', () => {
    const w = published({}, {}, { a: ['U1'], b: ['U2'] });
    writeJson(join(w.artifacts, 'remarks.json'), [{ scope: 'a', text: 'about a' }, { scope: 'whole change', text: 'about all' }]);
    w.github(prs => Object.assign(prs[0] as Pull, { body: 'What it does.\n\n## Open remarks\n\n- an old one\n\n## Tested\n\nBy hand.' }));
    expect(w.script('settle')).toMatchObject({ published: true, failed: [] });
    const [a, b] = w.pulls().map(pr => pr.body);
    expect(a).toBe('What it does.\n\n## Tested\n\nBy hand.\n\n## Open remarks\n\n<details>\n<summary>One point of the finished code still open; a reviewer decides on each</summary>\n\n- about a\n\n</details>\n');
    expect(b).toEndWith('- about all\n\n</details>\n');
    w.script('settle');
    expect(w.pulls().map(pr => pr.body)).toEqual([a, b] as string[]);
  }, 30_000);
  test('the videos of the main scenarios that pass are in the bottom description, each under its name, the most important first, once', () => {
    const w = published({});
    const scenarios = [['AE1', 2, 'pass'], ['AE2', 3, 'fail'], ['AE3', 0, 'pass'], ['AE4', 1, 'pass']].map(([id, place, status]) => ({ ...scenario(String(id), { main: place !== 0, place }), device: 'desktop', status, observed: 'seen' }));
    writeJson(join(w.artifacts, 'journal.json'), { ...w.journal(), scenarios });
    mkdirSync(join(w.artifacts, 'qa', 'videos'), { recursive: true });
    for (const id of ['AE1', 'AE2', 'AE3', 'AE4']) writeFileSync(join(w.artifacts, 'qa', 'videos', `${id}-desktop.webm`), `video ${id}`);
    const videos = '## QA videos\n\n**shows AE4**\n\n![](https://uploads.example/AE4-desktop.webm)\n\n**shows AE1**\n\n![](https://uploads.example/AE1-desktop.webm)';
    w.script('settle');
    w.script('settle');
    expect(w.pulls()[0]?.body).toContain(videos);
    expect(w.pulls()[0]?.report).toContain('| shows AE2 | desktop | does not work |');
    const attached = () => readFileSync(join(w.artifacts, '..', '..', '..', 'github.json.log'), 'utf8').split('\n').filter(line => line.includes('--attach')).length;
    expect(attached()).toBe(1);
    // Recorded again after a fix, they replace the earlier ones.
    writeFileSync(join(w.artifacts, 'qa', 'videos', 'AE1-desktop.webm'), 'another video');
    w.script('settle');
    expect(attached()).toBe(2);
    expect(w.pulls()[0]?.body.split('## QA videos')).toHaveLength(2);
  }, 30_000);
  test('a GitHub login that expires while CI is waited for is told at once', () => {
    const w = published({});
    writeFileSync(join(w.bin, 'gh'), '#!/bin/sh\necho "The token in keyring is invalid." >&2\nexit 1\n', { mode: 0o755 });
    expect(w.script('watch')).toMatchObject({ sign_in: expect.stringContaining('gh auth login') });
  }, 30_000);
});

describe('a stack on GitHub', () => {
  test('that conflicts with the base branch is moved onto its new commit, and the run goes on from there', () => {
    const w = world({ a: ['U1'], b: ['U2'] });
    let main = '';
    const { steps } = drive(w, picked => {
      const [a, b] = w.journal().prs.map(pr => pr.branch) as [string, string];
      if (picked.step === 'publish' && !main) {
        w.publish();
        w.github(prs => Object.assign(prs[0] as Pull, { mergeable: 'CONFLICTING' }));
        w.git('checkout', '-q', 'main');
        w.commit('theirs.txt');
        w.git('push', '-q', 'origin', 'main');
        main = w.git('rev-parse', 'HEAD');
        w.git('checkout', '-q', b);
        return done();
      }
      if (picked.step !== 'fix-delivery') return undefined;
      expect(readFileSync(join(w.artifacts, 'ship', 'watch.md'), 'utf8')).toContain('conflict with main');
      // The rules of a short answer, and the script that holds the author to them.
      expect(picked.task).toContain('| Fixed another way | `Fixed, renamed to isSidebarOpen` |');
      expect(existsSync(/^`<reply\.ts>` is `(.+?)`/m.exec(picked.task)?.[1] ?? '')).toBe(true);
      w.git('rebase', '-q', '--update-refs', 'main');
      w.git('checkout', '-q', a);
      w.commit('settled.txt');
      w.git('rebase', '-q', '--onto', a, `${a}~1`, b);
      // It pushes its fix itself.
      w.publish();
      w.github(prs => Object.assign(prs[0] as Pull, { mergeable: 'MERGEABLE' }));
      return done();
    });
    expect(steps.slice(steps.indexOf('publish'))).toEqual(['publish', 'watch', 'fix-delivery', 'watch', 'finish']);
    expect(w.journal()).toMatchObject({ base: main, outcome: 'published', pushes: 2, red: [] });
  }, 60_000);
  test('that could be published only in part goes on with the part', () => {
    const w = world({ a: ['U1'], b: ['U2'] });
    const { steps } = drive(w, picked => {
      if (picked.step !== 'publish') return undefined;
      w.publish();
      w.github(prs => void prs.splice(1));
      return done();
    });
    expect(steps.slice(steps.indexOf('publish'))).toEqual(['publish', 'publish', 'publish', 'consult', 'watch', 'finish']);
    w.script('settle');
    expect(w.remarks().join()).toContain('Only a part of the stack is published. Not on GitHub: b.');
    expect(w.script('result', {}, { NODE_OUTCOMES_FILE: outcomes(w.artifacts, []) })).toMatchObject({ status: 'pr-with-remarks', pr_urls: ['https://github.com/o/r/pull/1'] });
  }, 60_000);
});

describe('a pull request on GitHub', () => {
  test('is a draft while a scenario of its units fails, and counts only at its commit, base and key', () => {
    const w = world({ a: ['U1'], b: ['U2'] }, { task_key: 'PDF-7' }, [scenario('AE1', { units: ['U2'] })]);
    const j = w.journal();
    const base = w.git('rev-parse', 'HEAD');
    for (const [i, pr] of j.prs.entries()) {
      w.git('checkout', '-q', '-b', pr.branch);
      w.commit(`${i}.txt`);
    }
    Object.assign(j, { stage: 'publish', todo: [{ kind: 'publish' }], base, scenarios: [{ ...j.scenarios[0], status: 'fail', observed: 'an error page' }] });
    writeJson(join(w.artifacts, 'journal.json'), j);
    const say = () => {
      w.record(w.pick(), { author: done() });
      return w.journal().step?.note ?? 'published';
    };
    expect(w.pick().task).toContain(', as a draft (QA scenario AE1 (desktop) does not work)');
    expect(say()).toContain('feature/pdf-7-a has no open pull request.');
    w.publish();
    w.github(prs => prs.forEach(pr => (pr.title = pr.title.replace('[PDF-7] ', ''))));
    expect(say()).toContain('lacks the task key PDF-7');
    w.github(prs => prs.forEach(pr => (pr.title = `[pdf-7] ${pr.title}`)));
    expect(say()).toBe('published');
    expect(w.pulls().map(pr => pr.draft)).toEqual([false, true]);
    // Work the author did not push, or a base that is not the branch below.
    const again = (change: () => void) => {
      writeJson(join(w.artifacts, 'journal.json'), { ...w.journal(), stage: 'publish', step: null, todo: [{ kind: 'publish' }] });
      const picked = w.pick();
      change();
      w.record(picked, { author: done() });
      return w.journal().step?.note ?? '';
    };
    // The draft stays one: what GitHub has of it is not the code that passes now.
    const passing = { ...w.journal(), scenarios: w.journal().scenarios.map(s => ({ ...s, status: 'pass' })) };
    writeJson(join(w.artifacts, 'journal.json'), passing);
    expect(again(() => w.commit('later.txt'))).toContain('the push did not go through');
    expect(w.pulls().map(pr => pr.draft)).toEqual([false, true]);
    w.git('push', '-q', 'origin', 'feature/pdf-7-b');
    expect(again(() => w.github(prs => Object.assign(prs[1] as Pull, { base: 'main' })))).toContain('goes into main, not into feature/pdf-7-a');
  }, 30_000);
});

test('48 hours after the start the run asks, and the answer goes to the next step', () => {
  const w = world({ a: ['U1'] });
  writeJson(join(w.artifacts, 'journal.json'), { ...w.journal(), deadline: Date.now() - 1 });
  const asked = w.pick();
  expect(asked.kind).toBe('ask');
  expect(w.record(asked)).toBe(false);
  // Without an answer the question stays; a resumed run asks again.
  expect(w.pick().kind).toBe('ask');
  expect(w.pick('continue').step).toBe('unit U1');
  mkdirSync(w.artifacts, { recursive: true });
  writeJson(join(w.artifacts, 'journal.json'), { ...w.journal(), deadline: Date.now() - 1, step: null });
  w.pick();
  expect(w.pick('stop').kind).toBe('finish');
  expect(w.journal().outcome).toBe('stopped');
});

test('a report that failed costs its words, not what the step beside it found', () => {
  const w = world({ a: ['U1'] });
  writeJson(join(w.artifacts, 'journal.json'), { ...w.journal(), stage: 'publish', step: null, pushes: 1, open: 1, todo: [{ kind: 'watch' }] });
  const watch = w.pick();
  expect(watch).toMatchObject({ kind: 'watch', report: true });
  w.record(watch, { watched: { red: [], comments: 2, unsure: [], remarks: [], sign_in: '' } });
  expect(w.journal().comments_left).toBe(2);
  expect(existsSync(join(w.artifacts, 'ship', 'told.json'))).toBe(false);
  // It is asked for again before the end.
  writeJson(join(w.artifacts, 'journal.json'), { ...w.journal(), step: null, todo: [] });
  expect(w.pick()).toMatchObject({ kind: 'finish', report: true });
}, 30_000);

describe('a run that goes on in a new one, on another version of the pack', () => {
  test('its report is written anew: what the earlier one said of itself stays there', () => {
    const w = world({ a: ['U1'] });
    writeJson(join(w.artifacts, 'ship', 'told.json'), { summary: 'Nothing was published.', person: [] });
    writeJson(join(w.artifacts, 'ship', 'prs.json'), []);
    w.goOn();
    expect(['told.json', 'prs.json'].map(file => existsSync(join(w.artifacts, 'ship', file)))).toEqual([false, true]);
  }, 30_000);
  test('keeps the plan, the finished units and the work under way, and tells its new author so', () => {
    const w = world({ a: ['U1'], b: ['U2'] }, { task_key: 'PDF-7' });
    w.record(w.pick(), { author: (w.commit('U1.txt'), done()) });
    const review = w.pick();
    w.reviewed(0, []);
    w.record(review, { author: done() });
    // The author was cut off in the second unit.
    expect(w.pick()).toMatchObject({ step: 'unit U2' });
    writeJson(join(w.artifacts, 'journal.json'), { ...w.journal(), deadline: 1 });
    w.commit('U2.txt');
    writeFileSync(join(w.dir, 'half.txt'), 'x');
    w.git('add', 'half.txt');
    writeFileSync(join(w.dir, 'half.txt'), 'xy');
    const { started, flags, status } = w.goOn('running', ['--input', 'stack=always']);
    expect(status).toBe('cancelled');
    expect(flags).toEqual(['workflow', 'run', 'malinindev/dev-elves:engineer', '--cwd', w.dir, '--item', 'PDF-7', '--adopt', 'run-1', '--input', 'task=Split a bill.', '--input', 'stack=always', '--detach', '--json']);
    expect(started).toMatchObject({ planned: true, base: w.all.base, task_key: 'PDF-7' });
    // The checkout is as it was: branch, commits, what was staged and what was not.
    expect(w.git('branch', '--show-current')).toBe('feature/pdf-7-b');
    expect(w.git('status', '--porcelain')).toBe('AM half.txt');
    const picked = w.pick();
    expect(picked.step).toBe('unit U2');
    expect(picked.task).toContain('Your session is new');
    expect(picked.task).toContain('This step was cut off before it reported.');
    expect(w.journal().deadline).toBeGreaterThan(Date.now() + 47 * 3_600_000);
    w.commit('half.txt');
    w.record(picked, { author: done() });
    const { steps, tasks } = drive(w);
    expect(steps).toEqual(['review b', 'validate', 'publish', 'watch', 'finish']);
    expect(tasks.join()).not.toContain('Your session is new');
    expect(w.journal()).toMatchObject({ outcome: 'published', prs: [{ review: 'clean after 1 round' }, { review: 'clean after 1 round' }] });
    expect(JSON.parse(readFileSync(join(w.artifacts, 'earlier-runs.json'), 'utf8'))).toEqual(['run-1']);
  }, 60_000);
  test('a half-done move of branches goes on, with the conflicts settled so far; a HEAD nobody wrote down costs nothing', () => {
    const w = world({ a: ['U1', 'U2'] });
    w.record(w.pick(), { author: (w.commit('U1.txt'), done()) });
    w.pick();
    w.commit('same.txt', 'mine');
    w.git('checkout', '-q', '-b', 'other', 'HEAD~1');
    w.commit('same.txt', 'theirs');
    expect(() => w.git('rebase', 'feature/a')).toThrow();
    writeFileSync(join(w.dir, 'same.txt'), 'both\n');
    w.git('add', 'same.txt');
    w.goOn();
    expect(w.git('status')).toContain('all conflicts fixed: run "git rebase --continue"');
    expect(w.pick().task).toContain('finish or abort a half-done rebase');
    w.git('-c', 'core.editor=true', 'rebase', '--continue');
    expect(w.git('show', 'other:same.txt')).toBe('both');
    // Started by hand with `--adopt`, not by continue-run.ts.
    writeFileSync(join(w.dir, 'half.txt'), 'x');
    w.goOn('failed', [], () => rmSync(join(w.artifacts, 'checkout-head')));
    expect(w.git('status', '--porcelain')).toBe('');
    expect(w.git('branch', '--show-current')).toBe('feature/a');
    expect(w.git('show', 'refs/ew/undone/run-2/uncommitted:half.txt')).toBe('x');
    expect(w.pick().task).toContain('undone.md');
  }, 30_000);
  test('goes on with the rounds of a review it was cut off in, and takes QA that ended but was not recorded', () => {
    const w = world({ a: ['U1'] }, {}, [scenario('AE1')]);
    w.record(w.pick(), { author: (w.commit('U1.txt'), done()) });
    w.pick();
    w.reviewed(0, [{ id: 'b-1', severity: 'major', title: 'Lost write' }]);
    w.goOn();
    const review = w.pick();
    expect(review).toMatchObject({ step: 'review a', task: expect.stringContaining('/runs/run-2/revmux/tasks') });
    w.reviewed(0, []);
    w.record(review, { author: done() });
    expect(w.journal().prs[0]?.review).toBe('clean after 2 rounds');
    expect(w.pick().scenarios).toBe('AE1@desktop');
    const round = () => JSON.parse(readFileSync(join(w.artifacts, 'qa', 'round.json'), 'utf8'));
    const ends = (judged: boolean) => writeJson(join(w.artifacts, 'qa', 'round.json'), { checks: [{ id: 'AE1', device: 'desktop' }], finished: true, judged });
    ends(true);
    w.goOn();
    expect(round().finished).toBe(false);
    // One whose apps did not start has the results of a round before it, and so has one of before the step.
    ends(false);
    w.goOn();
    expect(round().finished).toBe(true);
    ends(true);
    w.pick();
    w.goOn();
    expect(round().finished).toBe(true);
  }, 60_000);
  test('tries a push that did not go through again, without the remarks that said so', () => {
    const w = world({ a: ['U1'] });
    writeJson(join(w.artifacts, 'plan', 'requirements.json'), ['R1']);
    drive(w, picked => (picked.step === 'publish' ? done({ status: 'stuck', summary: 'the hook refuses' }) : undefined));
    expect(w.journal().outcome).toBe('not-published');
    writeJson(join(w.artifacts, 'journal.json'), { ...w.journal(), ci_unsure: ['CI was not seen.'] });
    w.script('settle');
    expect(w.remarks()).toContain('whole change: CI was not seen.');
    // What the author changed for the hook and did not commit is kept: the next step starts clean.
    writeFileSync(join(w.dir, 'for-the-hook.txt'), 'x');
    w.goOn('completed');
    expect(w.remarks()).toEqual([]);
    expect(w.git('show', 'refs/ew/undone/run-1/uncommitted:for-the-hook.txt')).toBe('x');
    expect(readFileSync(join(w.artifacts, 'undone.md'), 'utf8')).toContain('refs/ew/undone/run-1/uncommitted');
    // The same for commits on no branch, in a clean checkout.
    const ended = w.journal();
    w.git('checkout', '-q', '--detach');
    w.commit('on-no-branch.txt');
    writeJson(join(w.artifacts, 'journal.json'), { ...ended, outcome: 'not-published' });
    w.goOn('completed');
    expect(w.git('show', 'refs/ew/undone/run-2/head:on-no-branch.txt')).toBe('on-no-branch.txt');
    expect(readFileSync(join(w.artifacts, 'undone.md'), 'utf8')).toContain('refs/ew/undone/run-2/head');
    expect(drive(w).steps).toEqual(['publish', 'watch', 'finish']);
    expect(w.journal().outcome).toBe('published');
  }, 60_000);
  test('without a reviewed plan it plans again from the draft; a run of an older pack is refused', () => {
    const from = join(scratch(), 'artifacts');
    const start = (adopted = from, spec = 'null') => {
      const dir = scratch();
      execFileSync('git', ['init', '-q', dir]);
      execFileSync('git', ['-c', 'user.email=t@example.com', '-c', 'user.name=t', 'commit', '-q', '--allow-empty', '-m', 'x'], { cwd: dir });
      const cli = join(dir, 'archon');
      writeFileSync(cli, '#!/bin/sh\necho \'{"item":{"key":"ew-1"},"runs":[]}\'\n', { mode: 0o755 });
      return { artifacts: join(dir, 'artifacts'), ...runScript('engineer/scripts/start.ts', { spec }, { artifacts: join(dir, 'artifacts'), cwd: dir, env: { CLAUDE_CONFIG_DIR: dir, ADOPTED_RUN_DIR: adopted, ARCHON_CLI_COMMAND: JSON.stringify([cli]) } }) };
    };
    writeFileSync(join(from, 'doc.md'), '# Half a plan');
    const again = start();
    expect(again.stderr).toBe('');
    expect(again.output).toMatchObject({ planned: false });
    expect(readFileSync(join(again.artifacts, 'draft.md'), 'utf8')).toBe('# Half a plan');
    // The next run was stopped before it planned: it had the draft and, as its document, the specification alone.
    const spec = JSON.stringify({ outcome: 'ready', document: '# Spec' });
    writeFileSync(join(again.artifacts, 'doc.md'), '# Spec');
    const third = start(again.artifacts, spec);
    expect(readFileSync(join(third.artifacts, 'draft.md'), 'utf8')).toBe('# Half a plan');
    // The reviewers of the plan check it against the specification as it came.
    expect(readFileSync(join(third.artifacts, 'specification.md'), 'utf8')).toBe('# Spec');
    expect(existsSync(join(again.artifacts, 'specification.md'))).toBe(false);
    expect(readFileSync(join(third.artifacts, 'doc.md'), 'utf8')).toBe('# Spec');
    writeJson(join(from, 'build', 'state.json'), {});
    expect(start().stderr).toContain('before 0.13.0');
    rmSync(join(from, 'build'), { recursive: true });
    mkdirSync(join(from, 'plan'));
    writeFileSync(join(from, 'plan', 'approved-doc.md'), '# Plan');
    expect(start().stderr).toContain('before 0.13.0');
  }, 30_000);
  test('scenarios a journal of 0.17 was still to replay after a fix are checked again', () => {
    const w = world({ a: ['U1'], b: ['U2'] }, {}, [scenario('AE1'), { ...scenario('AE2'), units: ['U2'] }, scenario('AE3')]);
    const older = w.journal();
    const files: Record<string, string[]> = { U1: ['a.ts'], U2: ['b.ts'] };
    const write = (more: object) => writeJson(join(w.artifacts, 'journal.json'), {
      ...older, stage: 'publish', prs: older.prs.map(pr => ({ ...pr, status: 'done', units: pr.units.map(u => ({ ...u, done: true, files: files[u.id] })) })),
      scenarios: older.scenarios.map(s => ({ ...s, status: s.id === 'AE3' ? 'unconfirmed' : 'pass' })), todo: [{ kind: 'replay', all: false }, { kind: 'publish' }], ...more,
    });
    write({ stale: ['a.ts'] });
    w.goOn();
    const again = { kind: 'validate' as const, scenarios: ['AE1@desktop'], requirements: [] };
    expect(w.journal().todo).toEqual([again, { kind: 'publish' }]);
    // Once: a resumed run reads its journal again.
    w.script('init');
    expect(w.journal().todo).toEqual([again, { kind: 'publish' }]);
    write({ stale: [] });
    w.script('init');
    expect(w.journal().todo).toEqual([{ kind: 'publish' }]);
    // A replay not queued yet, of a journal that checks.
    write({ stage: 'validate', stale: ['b.ts'], todo: [] });
    w.script('init');
    expect(w.journal().todo).toEqual([{ ...again, scenarios: ['AE2@desktop'] }]);
  }, 30_000);
  test('a run of 0.17 stopped in a step this version does not have goes on from a clean checkout of the whole stack', () => {
    const w = world({ a: ['U1'], b: ['U2'] }, {}, [scenario('AE1')]);
    w.record(w.pick(), { author: (w.commit('U1.txt'), done()) });
    w.git('branch', 'feature/b', 'feature/a');
    writeFileSync(join(w.dir, 'U1.txt'), 'half');
    writeJson(join(w.artifacts, 'journal.json'), { ...w.journal(), stage: 'validate', prs: w.journal().prs.map(pr => ({ ...pr, status: 'done' })), step: { kind: 'fix-checks', attempt: 1, consulted: false, note: '' }, todo: [{ kind: 'validate', scenarios: null, requirements: null }] });
    w.goOn();
    expect([w.git('branch', '--show-current'), w.git('status', '--porcelain')]).toEqual(['feature/b', '']);
    expect(w.git('show', 'refs/ew/undone/run-1/uncommitted:U1.txt')).toBe('half');
  }, 30_000);
  test('a pull request a 0.17 run had in review below another is reviewed on its own branch', () => {
    const w = world({ a: ['U1'], b: ['U2'] });
    w.record(w.pick(), { author: (w.commit('U1.txt'), done()) });
    expect(w.pick().task).not.toContain('The branches above it');
    w.git('branch', 'feature/b', 'feature/a');
    writeJson(join(w.artifacts, 'journal.json'), { ...w.journal(), step: null });
    const { task } = w.pick();
    expect(task).toContain('check out `feature/a` for the checks and the review');
    expect(task).toContain('..feature/a` on branch `feature/a`');
  }, 30_000);
  test('a journal of 0.17 goes on: what it had checked and replayed is dropped, what was in review is reviewed by the author', () => {
    const w = world({ a: ['U1'], b: ['U2'] }, {}, [scenario('AE1')]);
    const { new_author: _, reruns: __, looks: ___, ...older } = w.journal();
    const [a, b] = older.prs.map(({ reviewed: _reviewed, review: _review, ...pr }) => pr);
    writeJson(join(w.artifacts, 'journal.json'), {
      ...older, prs: [{ ...a, status: 'reviewing' }, { ...b, status: 'done' }], scenarios: older.scenarios.map(({ main: _main, ...s }) => s),
      step: { kind: 'fix-review', attempt: 1, consulted: false, note: '' }, todo: [{ kind: 'replay', scenarios: [] }, { kind: 'publish' }], loops: {}, job: null,
    });
    w.goOn();
    expect(w.journal()).toMatchObject({ new_author: true, reruns: 0, looks: [], base: w.all.base, step: null, todo: [{ kind: 'publish' }], prs: [{ status: 'review', reviewed: '' }, { status: 'done' }], scenarios: [{ main: true }] });
  });
});
