// The deliver loop as Archon runs it: the real scripts on a real repository with a bare origin,
// and stand-ins for GitHub, revmux and the author.
import { describe, expect, test } from 'bun:test';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import type { Journal } from '../workflows/.shared/journal.ts';
import { CONTINUE, FAKE_ARCHON, fakeGitHub, fakePlaywright, outcomes, PACK, runScript, scratch, writeJson } from './helpers.ts';

type Pull = { url: string; number: number; title: string; head: string; base: string; draft: boolean; body: string; checks?: object[]; mergeable?: string; comments?: object[]; threads?: object[]; silent?: boolean };
type Picked = { number: number; kind: string; step: string; task: string; prs: string; scenarios: string; qa: boolean; judge: boolean; requirements: string; base: string };
const REVMUX = `#!/usr/bin/env bash
if [ "$1" = --version ]; then echo revmux; exit 0; fi
if [ "$1" = new ]; then
  round="$7/$3/$5"; mkdir -p "$round/input"
  printf '{"round_dir":"%s","input_dir":"%s/input","scope":"%s/input/scope.md"}' "$round" "$round" "$round"
elif [ -e "$REVMUX_FINDINGS" ]; then
  # Its findings once: the next round finds nothing.
  cat "$REVMUX_FINDINGS"; rm "$REVMUX_FINDINGS"; exit 1
else
  echo '{"sources":{"expected":1,"reported":1,"degraded":[]},"findings":[]}'
fi
`;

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
  fakeGitHub(bin, state, origin);
  writeFileSync(join(bin, 'revmux'), REVMUX, { mode: 0o755 });
  const findings = join(root, 'findings.json');
  const all = {
    base: git('rev-parse', 'HEAD'), task_key: '', qa_devices: 'desktop', review_rounds: '8', title_language: '', commit_checks: '', final_checks: '',
    qa_apps: '', qa_start_command: '', qa_ready_path: '/', qa_seed_command: '', qa_login_test: '', qa_users: '', review_bots: '', ...settings,
  };
  const env = { PATH: `${bin}:${process.env.PATH}`, BASE_BRANCH: 'main', EW_POLL_MS: '100', EW_WAIT_MS: '500', REVMUX_FINDINGS: findings };
  const script = (name: string, inputs: Record<string, string> = {}, more: Record<string, string> = {}) => {
    const done = runScript(`engineer-deliver/scripts/${name}.ts`, { ...all, ...inputs }, { artifacts, cwd: dir, env: { ...env, ...more } });
    if (done.status !== 0) throw new Error(`${name} failed: ${done.stderr}`);
    return done.output as Record<string, unknown>;
  };
  const pick = (answered = '') => script('pick', { answered }) as unknown as Picked;
  const record = (picked: Picked, found: Record<string, unknown> = {}) => {
    const none = { author: null, checked: null, decided: null, qa: null, requirements: null, replayed: null, watched: null };
    const given = Object.fromEntries(Object.entries({ ...none, ...found }).map(([name, value]) => [name, JSON.stringify(value)]));
    return (script('record', { number: String(picked.number), ...given }) as { finished: boolean }).finished;
  };
  const journal = () => JSON.parse(readFileSync(join(artifacts, 'journal.json'), 'utf8')) as Journal;
  const remarks = (): string[] => (existsSync(join(artifacts, 'remarks.json')) ? JSON.parse(readFileSync(join(artifacts, 'remarks.json'), 'utf8')).map((r: { scope: string; text: string }) => `${r.scope}: ${r.text}`) : []);
  const pulls = () => (JSON.parse(readFileSync(state, 'utf8')) as { prs: Pull[] }).prs;
  const github = (change: (prs: Pull[]) => void) => {
    const prs = pulls();
    change(prs);
    writeJson(state, { prs });
  };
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
    writeJson(runs, { [from]: { id: from, status, started_at: '2026-12-23T00:00:00Z', workflow_name: 'malinindev/engineering-workflows:engineer', output_root: root, adopted_from_run_id: null, leave_behind: { worktree: dir, worktreeLive: true, branch: 'archon/task', adopted_by: [] }, metadata: { inputs: { task: 'Split a bill.', stack: 'auto', qa_devices: 'desktop' }, dispatch: { supplied_inputs: ['stack', 'task'] } } } });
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
  return { dir, bin, get artifacts() { return artifacts; }, git, commit, script, pick, record, journal, remarks, pulls, github, publish, findings, all, goOn };
}
type World = ReturnType<typeof world>;

const done = (over: object = {}) => ({ status: 'done', summary: 'did it', stop: false, prose_only: false, widened: false, unconfirmed: [], not_ours: [], rerun: false, remarks: [], ...over });
const met = { items: [{ id: 'R1', status: 'met', evidence: 'a.ts:1' }], unrequested: [], deviations: [] };
/** Runs the loop to its end; `author` does each step of the author, a unit by a commit of its own file. */
function drive(w: World, author: (picked: Picked) => object | undefined = () => undefined, most = 40) {
  const steps: string[] = [];
  const tasks: string[] = [];
  for (let round = 0; round < most; round += 1) {
    const picked = w.pick();
    steps.push(picked.step);
    const found: Record<string, unknown> = {};
    if (picked.kind === 'author') {
      tasks.push(picked.task);
      const said = author(picked);
      if (!said && picked.step.startsWith('unit')) w.commit(`${picked.step.slice(5)}.txt`);
      if (!said && picked.step === 'publish') w.publish();
      found.author = said ?? done();
    } else if (picked.kind === 'check') found.checked = w.script('check', { prs: picked.prs });
    else if (picked.kind === 'wait-review') w.script('wait-review');
    else if (picked.kind === 'validate') found.requirements = met;
    else if (picked.kind === 'watch') found.watched = w.script('watch');
    else if (picked.kind === 'consult') found.decided = { decision: 'stop', guidance: 'leave it', spec_amendment: '' };
    if (w.record(picked, found)) return { steps, tasks };
  }
  throw new Error(`No end: ${steps.join(', ')}`);
}

describe('a run from the plan to its pull requests', () => {
  test('a stack is built branch on branch, reviewed on the side, checked, published and confirmed on GitHub', () => {
    const w = world({ totals: ['U1', 'U2'], export: ['U3'] }, { commit_checks: 'test -e U1.txt', task_key: 'PDF-7' });
    w.github(() => undefined);
    const { steps, tasks } = drive(w, picked => {
      if (picked.step !== 'publish') return undefined;
      // The first answer claims a push that did not happen.
      return tasks_seen.push(picked.task) === 1 ? done() : undefined;
    });
    expect(steps.filter(s => s !== 'wait-review')).toEqual(['unit U1', 'unit U2', 'check', 'unit U3', 'check', 'validate', 'publish', 'publish', 'watch', 'finish']);
    const [bottom, top] = w.pulls();
    expect(w.journal().prs.map(pr => pr.branch)).toEqual(['feature/pdf-7-totals', 'feature/pdf-7-export']);
    expect(top).toMatchObject({ base: bottom?.head, draft: false });
    expect(w.git('log', '--format=%s', `main..${top?.head}`).split('\n')).toEqual(['U3.txt: U3.txt', 'U2.txt: U2.txt', 'U1.txt: U1.txt']);
    expect(w.journal()).toMatchObject({ outcome: 'published', pushes: 1, loops: { 'pr-1': { outcome: 'clean after 1 rounds' }, 'pr-2': { outcome: 'clean after 1 rounds' } } });
    // What the author is asked for, and why again.
    expect(tasks[0]).toContain('# Build unit U1: builds U1');
    expect(tasks[0]).toContain('It is the first unit of this pull request: the branch `feature/pdf-7-totals` was just made and checked out');
    expect(tasks_seen[0]).toContain('1. `feature/pdf-7-totals` into `main`: “Adds totals”\n2. `feature/pdf-7-export` into `feature/pdf-7-totals`: “Adds export”');
    expect(tasks_seen[1]).toContain('The attempt before did not hold:');
    // The end: the copy the reviews read is gone, the result is clean.
    w.script('settle');
    expect(existsSync(join(w.artifacts, 'review-copy'))).toBe(false);
    const listing = outcomes(w.artifacts, [{ node_id: 'settle', state: 'completed', output: { failed: [] } }, { node_id: 'report', state: 'completed', output: { summary: 'Two pull requests.' } }]);
    expect(w.script('result', {}, { NODE_OUTCOMES_FILE: listing })).toEqual({ status: 'pr-ready', pr_urls: ['https://github.com/o/r/pull/1', 'https://github.com/o/r/pull/2'], remarks: 0, reason: '', summary: 'Two pull requests.' });
  }, 60_000);
  const tasks_seen: string[] = [];

  test('review findings of a lower pull request are fixed on its branch; it alone is reviewed again, and the top one, which has all the code, checked too', () => {
    const w = world({ a: ['U1'], b: ['U2'] });
    writeJson(w.findings, { sources: { expected: 1, reported: 1, degraded: [] }, findings: [{ id: 'bugs-1', severity: 'major', title: 'Lost write', file: 'U1.txt' }, { id: 'bugs-2', severity: 'minor', title: 'A name', file: 'U1.txt' }] });
    let text = '';
    const { steps } = drive(w, picked => {
      if (picked.step === 'unit U2') Bun.sleepSync(1500); // The review is over before the unit is.
      if (!picked.step.startsWith('fix-review')) return undefined;
      text = picked.task;
      const [lower, upper] = w.journal().prs.map(pr => pr.branch) as [string, string];
      const old = w.git('rev-parse', lower);
      w.git('checkout', '-q', lower);
      w.commit('fix.txt');
      w.git('rebase', '-q', '--update-refs', '--onto', lower, old, upper);
      return done({ summary: 'bugs-1 fixed' });
    });
    expect(steps.filter(s => s !== 'wait-review')).toEqual(['unit U1', 'check', 'unit U2', 'check', 'fix-review pr-1', 'check', 'check', 'validate', 'publish', 'watch', 'finish']);
    expect(w.journal().loops).toMatchObject({ 'pr-1': { round: 2, outcome: 'clean after 2 rounds', profile: 'final' }, 'pr-2': { round: 1 } });
    expect(JSON.parse(readFileSync(w.journal().loops['pr-1']?.previous ?? '', 'utf8'))).toHaveLength(2);
    expect(text).toContain('revmux reviewed pull request 1 of 2, a (branch `feature/a`)');
    expect(text).toMatch(/Its report: `.*pr-1\/01\/findings\.md`/);
    expect(text).toMatch(/1\. `feature\/a` at `[0-9a-f]{40}`: a, units U1\n2\. `feature\/b` at/);
    expect(w.remarks()).toEqual(['a: [minor] A name (U1.txt)']);
  }, 60_000);

  test('checks that fail are fixed by their log; a check that never passes is a remark and stops nothing', () => {
    const w = world({ a: ['U1'] }, { final_checks: 'echo broken on purpose; test -e never.txt' });
    let tries = 0;
    const { steps } = drive(w, picked => {
      if (picked.step !== 'fix-checks') return undefined;
      tries += 1;
      w.commit('try.txt', String(tries));
      return done();
    });
    // Once more after the decision to go on without it, on the code the fixes were taken back to.
    expect(steps.filter(s => s === 'check').length).toBe(6);
    expect(steps).toContain('consult');
    expect(w.journal()).toMatchObject({ outcome: 'published', prs: [{ failed_checks: 5 }] });
    w.script('settle');
    expect(w.pulls()[0]?.draft).toBe(true);
    expect(w.remarks()[0]).toBe("whole change: This pull request is left a draft: the project's checks fail.");
    expect(w.remarks()[1]).toStartWith("whole change: The project's checks still fail: ");
    const log = /The last log: (\S+)/.exec(w.remarks()[1] ?? '')?.[1] ?? '';
    expect(readFileSync(join(w.artifacts, log), 'utf8')).toContain('broken on purpose');
  }, 60_000);

  test('advisory checks speak once per pull request, on its own changes: what the author leaves is a remark and blocks nothing', () => {
    // It finds something on every run, as a model may.
    const w = world({ a: ['U1'], b: ['U2'] }, { commit_checks: 'true', advisory_checks: 'git diff --name-only $PR_BASE...HEAD; exit 1' });
    const seen: string[] = [];
    const { steps } = drive(w, picked => {
      if (picked.step !== 'advice') return undefined;
      const log = /The log: `([^`]+)`/.exec(picked.task)?.[1] ?? '';
      seen.push(readFileSync(log, 'utf8').split('\n').slice(1).join(' ').trim());
      if (seen.length > 1) return done({ remarks: ['Rule 1 in U2.txt: the next pull request needs it'] });
      w.commit('fix.txt');
      return done();
    });
    expect(seen).toEqual(['U1.txt', 'U2.txt']);
    expect(steps.filter(s => s !== 'wait-review')).toEqual(['unit U1', 'check', 'advice', 'check', 'unit U2', 'check', 'advice', 'check', 'validate', 'publish', 'watch', 'finish']);
    expect(w.journal()).toMatchObject({ outcome: 'published', prs: [{ failed_checks: 0, checks_open: '', advised: true }, { failed_checks: 0, checks_open: '' }] });
    expect(w.remarks()).toEqual(['b: Rule 1 in U2.txt: the next pull request needs it']);
    w.script('settle');
    expect(w.pulls().map(pr => pr.draft)).toEqual([false, false]);
  }, 60_000);

  test('a fix made on advice that breaks the other checks is taken back, and costs the pull request no attempt', () => {
    // Its own checks used up every attempt before: one more counted failure would leave it a draft.
    const w = world({ a: ['U1'], b: ['U2'] }, { final_checks: 'test ! -e broken.txt', advisory_checks: 'test ! -e U2.txt || { echo said; exit 1; }' });
    const { steps } = drive(w, picked => {
      if (picked.step !== 'advice') return undefined;
      const j = w.journal();
      writeFileSync(join(w.artifacts, 'journal.json'), JSON.stringify({ ...j, prs: j.prs.map(pr => ({ ...pr, failed_checks: 5 })) }));
      w.commit('broken.txt');
      return done();
    });
    expect(steps.filter(s => s !== 'wait-review')).toEqual(['unit U1', 'check', 'unit U2', 'check', 'advice', 'check', 'check', 'validate', 'publish', 'watch', 'finish']);
    expect(w.journal()).toMatchObject({ outcome: 'published', advice: null, prs: [{ checks_open: '' }, { failed_checks: 5, checks_open: '', advised: true }] });
    expect(w.remarks()).toHaveLength(1);
    expect(w.remarks()[0]).toStartWith("b: The fix for what the project's advisory checks said broke the project's other checks and was taken back.");
    w.script('settle');
    expect(w.pulls().map(pr => pr.draft)).toEqual([false, false]);
  }, 60_000);

  test('a run cut off while a fix made on advice is taken back still says so', () => {
    const w = world({ a: ['U1'] }, { final_checks: 'test ! -e broken.txt', advisory_checks: 'echo said; exit 1' });
    const step = (file = '') => {
      const picked = w.pick();
      if (file) w.commit(file);
      w.record(picked, picked.kind === 'check' ? { checked: w.script('check', { prs: picked.prs }) } : { author: done() });
      return picked.step;
    };
    expect([step('U1.txt'), step(), step('broken.txt')]).toEqual(['unit U1', 'check', 'advice']);
    const picked = w.pick();
    const checked = w.script('check', { prs: picked.prs });
    const lock = join(w.dir, '.git', 'index.lock');
    writeFileSync(lock, '');
    expect(() => w.record(picked, { checked })).toThrow('index.lock');
    expect(w.remarks()).toHaveLength(1);
    rmSync(lock);
    w.record(picked, { checked });
    expect(w.remarks()).toHaveLength(1);
    expect(existsSync(join(w.dir, 'broken.txt'))).toBe(false);
  }, 60_000);

  test('the author gets what the last review of the plan left open, with each unit', () => {
    const w = world({ a: ['U1'] });
    expect(w.pick().task).not.toContain('open-findings.md');
    writeFileSync(join(w.artifacts, 'plan', 'open-findings.md'), '### MAJOR g-1: The page shows through\n');
    const { tasks } = drive(w);
    expect(tasks.filter(task => task.includes(join(w.artifacts, 'plan', 'open-findings.md')))).toHaveLength(1);
    expect(tasks[0]).toContain('# Build unit U1');
  }, 60_000);

  test('advisory checks see the committed code, against the branch below and not a tag of its name', () => {
    const w = world({ a: ['U1'], b: ['U2'] }, { commit_checks: 'echo generated > U1.txt', advisory_checks: 'grep -q generated U1.txt && exit 1; test "$(git diff --name-only $PR_BASE...HEAD | wc -l)" = 1' });
    const { steps } = drive(w, picked => {
      if (picked.step === 'unit U2') w.git('tag', w.journal().prs[0]?.branch ?? '', w.journal().base);
      if (picked.step === 'publish') w.git('tag', '-d', w.journal().prs[0]?.branch ?? '');
      return undefined;
    });
    expect(steps).not.toContain('advice');
    expect(w.journal().prs.map(pr => pr.advised)).toEqual([true, true]);
  }, 60_000);

  test('without advisory checks no pull request counts as advised, so that a setting added later still speaks', () => {
    const w = world({ a: ['U1'] }, { commit_checks: 'true' });
    drive(w);
    expect(w.journal().prs[0]).toMatchObject({ advised: false });
  }, 60_000);

  test('advisory checks wait for the others to pass, and an author who cannot answer them stops nothing', () => {
    const w = world({ a: ['U1'] }, { final_checks: 'test -e fix.txt', advisory_checks: 'echo said; exit 1' });
    const { steps } = drive(w, picked => {
      if (picked.step === 'fix-checks') w.commit('fix.txt');
      return picked.step === 'advice' ? done({ status: 'stuck', summary: 'no idea' }) : picked.step === 'fix-checks' ? done() : undefined;
    });
    expect(steps.filter(s => s !== 'wait-review')).toEqual(['unit U1', 'check', 'fix-checks', 'check', 'advice', 'consult', 'check', 'validate', 'publish', 'watch', 'finish']);
    expect(w.journal()).toMatchObject({ outcome: 'published', prs: [{ failed_checks: 1, checks_open: '' }] });
    expect(w.remarks()[0]).toStartWith("whole change: What the project's advisory checks said was not answered: ");
  }, 60_000);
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
    expect(w.journal().prs[0]?.units.map(u => [u.done, u.files])).toEqual([[true, ['half.txt']], [false, []]]);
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
  test('a fix given up is undone, with the branches back where they were', () => {
    const w = world({ a: ['U1'] }, { commit_checks: 'false' });
    w.record(w.pick(), { author: (w.commit('U1.txt'), done()) });
    const check = w.pick();
    w.record(check, { checked: w.script('check', { prs: check.prs }) });
    const before = w.git('rev-parse', 'feature/a');
    const fix = w.pick();
    expect(fix.step).toBe('fix-checks');
    w.commit('bad.txt');
    w.git('checkout', '-q', '--detach');
    w.commit('loose.txt');
    w.record(fix, { author: done({ status: 'stuck', summary: 'no way' }) });
    const asked = w.pick();
    w.record(asked, { decided: { decision: 'stop', guidance: 'not worth it', spec_amendment: '' } });
    expect([w.git('rev-parse', 'feature/a'), w.git('branch', '--show-current')]).toEqual([before, 'feature/a']);
    w.script('settle');
    expect(w.remarks()[0]).toContain('not worth it');
    // Nothing the author made is lost: a person may still want it.
    const kept = `refs/ew/undone/${asked.number}/feature/a`;
    expect(w.git('log', '-1', '--format=%s', kept)).toBe('bad.txt: bad.txt');
    expect(w.git('log', '-1', '--format=%s', `refs/ew/undone/${asked.number}/head`)).toBe('loose.txt: loose.txt');
    expect(readFileSync(join(w.artifacts, 'undone.md'), 'utf8')).toContain(kept);
  }, 30_000);
});

describe('a background review that dies', () => {
  test('is started once more; the second time the run goes on, with a remark', () => {
    const w = world({ a: ['U1'] });
    w.record(w.pick(), { author: (w.commit('U1.txt'), done()) });
    const check = w.pick();
    w.record(check, { checked: w.script('check', { prs: check.prs }) });
    const die = () => {
      const picked = w.pick();
      writeJson(join(w.artifacts, 'journal.json'), { ...w.journal(), job: { ...w.journal().job, dir: join(w.artifacts, 'gone'), pid: 0 } });
      w.record(picked);
    };
    die();
    expect(w.journal().job?.key).toBe('pr-1');
    die();
    expect(w.pick().kind).toBe('validate');
    expect(w.journal().loops['pr-1']).toMatchObject({ phase: 'done', restarts: 1 });
    expect(w.remarks().join()).toContain('The code review (revmux) could not complete');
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
  const scenario = (id: string, main = true) => ({ id, criterion: 'R1', main, title: id, devices: ['desktop'], units: ['U1'] });
  const result = (id: string, status: string) => ({ id, device: 'desktop', status, observed: 'seen', test: `tests/${id}.spec.ts` });
  test('a round that did not run says nothing: the results of an earlier one do not stand for it', () => {
    const w = world({ a: ['U1'] }, {}, [scenario('AE1')]);
    const validate = (qa: object) => {
      writeJson(join(w.artifacts, 'journal.json'), { ...w.journal(), stage: 'validate', step: null, todo: [{ kind: 'validate', scenarios: null, requirements: null }] });
      w.record(w.pick(), { qa, requirements: met });
      return w.journal().scenarios[0];
    };
    writeJson(join(w.artifacts, 'qa', 'results.json'), [result('AE1', 'pass')]);
    expect(validate({ ran: false, problem: 'app-failed', reason: 'port taken' })).toMatchObject({ status: 'blocked', observed: 'app-failed: port taken' });
    expect(validate({ ran: true, problem: '', reason: '' })).toMatchObject({ status: 'pass', test: 'tests/AE1.spec.ts' });
  }, 30_000);
  test('a recording that fails on an app that has just started runs again, and its second run stands', () => {
    const server = `node -e "require('http').createServer((q, r) => r.end('up')).listen(process.env.PORT)"`;
    const w = world({ a: ['U1'] }, { qa_start_command: server }, [scenario('AE1'), scenario('AE2')]);
    fakePlaywright(w.bin);
    const qa = (name: string) => join(w.artifacts, 'qa', name);
    mkdirSync(qa('tests'), { recursive: true });
    for (const [id, body] of [['AE1', 'COLD'], ['AE2', 'FAIL']]) writeFileSync(qa(`tests/${id}.spec.ts`), String(body));
    writeJson(qa('results.json'), [result('AE1', 'pass'), result('AE2', 'pass')]);
    expect(w.script('replay', { scenarios: 'AE1@desktop,AE2@desktop' })).toEqual({ error: '', passed: ['AE1@desktop'], failed: [{ key: 'AE2@desktop', error: 'Expected "36.67"' }] });
    expect(readFileSync(qa('replay.md'), 'utf8')).toContain('- AE1 (desktop): passes, on its second run; the first: Expected "36.67"\n- AE2 (desktop): FAILS: Expected "36.67"');
    expect(existsSync(qa('AE1.png'))).toBe(false);
  }, 60_000);
  test('the last replay films what proves a criterion and what is known to fail, and judges only what it was asked for', () => {
    const server = `node -e "require('http').createServer((q, r) => r.end('up')).listen(process.env.PORT)"`;
    const w = world({ a: ['U1'] }, { qa_start_command: server }, [scenario('AE1'), scenario('AE2'), scenario('AE3', false)]);
    fakePlaywright(w.bin);
    const qa = (name: string) => join(w.artifacts, 'qa', name);
    mkdirSync(qa('tests'), { recursive: true });
    for (const [id, body] of [['AE1', 'ok'], ['AE2', 'FAIL'], ['AE3', 'FAIL']]) writeFileSync(qa(`tests/${id}.spec.ts`), String(body));
    writeJson(qa('results.json'), [result('AE1', 'pass'), result('AE2', 'fail'), result('AE3', 'pass')]);
    const [one, two, three] = w.journal().scenarios;
    writeJson(join(w.artifacts, 'journal.json'), { ...w.journal(), scenarios: [{ ...one, status: 'pass' }, { ...two, status: 'fail' }, { ...three, status: 'pass' }] });
    expect(w.script('replay', { scenarios: 'AE1@desktop,AE3@desktop' })).toEqual({ error: '', passed: ['AE1@desktop'], failed: [{ key: 'AE3@desktop', error: 'Expected "36.67"' }] });
    expect(['AE1.webm', 'AE1.png', 'AE2.webm', 'AE2.png', 'AE3.webm', 'AE3.png'].filter(name => existsSync(qa(name)))).toEqual(['AE1.webm', 'AE2.webm', 'AE2.png', 'AE3.png']);
    // Apps that do not start are no verdict on a recording.
    const found = w.script('replay', { scenarios: 'AE1@desktop', qa_start_command: 'exit 1' });
    expect(found).toMatchObject({ error: expect.stringContaining('did not start for the replay'), passed: [], failed: [] });
  }, 60_000);
});

describe('the start of the journal', () => {
  test('names and checks follow the plan and the settings; a resumed run keeps its journal', () => {
    const scenario = (id: string, devices: string[]) => ({ id, criterion: 'R1', main: true, title: id, devices, units: ['U1'] });
    const w = world({ 'Totals & more': ['U1'] }, { task_key: 'PDF-7' }, [scenario('AE1', ['desktop', 'mobile']), scenario('AE2', ['mobile'])]);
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
    expect(w.script('settle')).toEqual({ published: true, failed: [] });
    const [a, b] = w.pulls().map(pr => pr.body);
    expect(a).toBe('What it does.\n\n## Tested\n\nBy hand.\n\n## Open remarks\n\nWhat the run could not settle and went on without; a reviewer decides on each.\n\n- about a\n');
    expect(b).toEndWith('- about all\n');
    w.script('settle');
    expect(w.pulls().map(pr => pr.body)).toEqual([a, b] as string[]);
  }, 30_000);
  test("QA's videos are attached once each, on the bottom pull request", () => {
    const w = published({});
    writeFileSync(join(w.artifacts, 'qa', 'AE1.webm'), 'video');
    w.script('settle');
    w.script('settle');
    const log = readFileSync(join(w.artifacts, '..', '..', '..', 'github.json.log'), 'utf8').split('\n').filter(line => line.includes('--attach'));
    expect(log).toEqual([`pr edit https://github.com/o/r/pull/1 --attach ${join(w.artifacts, 'qa', 'AE1.webm')}`]);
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
      w.git('rebase', '-q', '--update-refs', 'main');
      w.git('checkout', '-q', a);
      w.commit('settled.txt');
      w.git('rebase', '-q', '--onto', a, `${a}~1`, b);
      w.github(prs => Object.assign(prs[0] as Pull, { mergeable: 'MERGEABLE' }));
      return done();
    });
    expect(steps.slice(steps.indexOf('publish'))).toEqual(['publish', 'watch', 'fix-delivery', 'check', 'publish', 'watch', 'finish']);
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
    const scenario = { id: 'AE1', criterion: 'R1', main: true, title: 'shares', devices: ['desktop'], units: ['U2'] };
    const w = world({ a: ['U1'], b: ['U2'] }, { task_key: 'PDF-7' }, [scenario]);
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

describe('a run that goes on in a new one, on another version of the pack', () => {
  test('keeps the plan, the finished units and the work under way, and tells its new author so', () => {
    const w = world({ a: ['U1'], b: ['U2'] }, { task_key: 'PDF-7' });
    w.record(w.pick(), { author: (w.commit('U1.txt'), done()) });
    const check = w.pick();
    w.record(check, { checked: w.script('check', { prs: check.prs }) });
    // The author was cut off in the second unit, while the first pull request was in review.
    expect(w.pick()).toMatchObject({ step: 'unit U2' });
    writeJson(join(w.artifacts, 'journal.json'), { ...w.journal(), deadline: 1, job: { ...w.journal().job, pid: 0, dir: join(w.artifacts, 'gone') } });
    w.commit('U2.txt');
    writeFileSync(join(w.dir, 'half.txt'), 'x');
    w.git('add', 'half.txt');
    writeFileSync(join(w.dir, 'half.txt'), 'xy');
    const { started, flags, status } = w.goOn('running', ['--input', 'stack=always']);
    expect(status).toBe('cancelled');
    expect(flags).toEqual(['workflow', 'run', 'malinindev/engineering-workflows:engineer', '--cwd', w.dir, '--item', 'PDF-7', '--adopt', 'run-1', '--input', 'task=Split a bill.', '--input', 'stack=always', '--detach', '--json']);
    expect(started).toMatchObject({ planned: true, base: w.all.base, task_key: 'PDF-7' });
    // The checkout is as it was: branch, commits, what was staged and what was not.
    expect(w.git('branch', '--show-current')).toBe('feature/pdf-7-b');
    expect(w.git('status', '--porcelain')).toBe('AM half.txt');
    const picked = w.pick();
    expect(picked.step).toBe('unit U2');
    expect(picked.task).toContain('Your session is new');
    expect(picked.task).toContain('This step was cut off before it reported.');
    expect(w.journal().job).toMatchObject({ key: 'pr-1', dir: expect.stringContaining('/runs/run-2/') });
    expect(w.journal().loops['pr-1']?.restarts).toBe(0);
    expect(w.journal().deadline).toBeGreaterThan(Date.now() + 47 * 3_600_000);
    w.commit('half.txt');
    w.record(picked, { author: done() });
    const { steps, tasks } = drive(w);
    expect(steps.filter(s => s !== 'wait-review')).toEqual(['check', 'validate', 'publish', 'watch', 'finish']);
    expect(tasks.join()).not.toContain('Your session is new');
    expect(w.journal()).toMatchObject({ outcome: 'published', loops: { 'pr-1': { round: 1 }, 'pr-2': { round: 1 } } });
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
  test('takes a review that was over, and QA that ended but was not recorded', () => {
    const w = world({ a: ['U1'] }, {}, [{ id: 'AE1', criterion: 'R1', main: true, title: 'AE1', devices: ['desktop'], units: ['U1'] }]);
    w.record(w.pick(), { author: (w.commit('U1.txt'), done()) });
    const check = w.pick();
    w.record(check, { checked: w.script('check', { prs: check.prs }) });
    w.pick();
    w.script('wait-review');
    w.goOn();
    const reviewed = w.pick();
    expect(w.journal().loops['pr-1']).toMatchObject({ phase: 'done', round: 1, report: expect.stringContaining('/runs/run-2/') });
    w.record(reviewed);
    const validate = reviewed.kind === 'validate' ? reviewed : w.pick();
    expect(validate.scenarios).toBe('AE1@desktop');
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
      return { artifacts: join(dir, 'artifacts'), ...runScript('engineer/scripts/start.ts', { spec }, { artifacts: join(dir, 'artifacts'), cwd: dir, env: { ADOPTED_RUN_DIR: adopted, ARCHON_CLI_COMMAND: JSON.stringify([cli]) } }) };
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
  test('a journal that lacks a newer field gets its first value', () => {
    const w = world({ a: ['U1'] });
    const { new_author: _, reruns: __, ...older } = w.journal();
    writeJson(join(w.artifacts, 'journal.json'), older);
    w.script('init');
    expect(w.journal()).toMatchObject({ new_author: false, reruns: 0, base: w.all.base });
  });
});
