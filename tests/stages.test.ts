import { describe, expect, test } from 'bun:test';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { runTests, type Settings, signIn, stopApp, writeTestProject } from '../workflows/.shared/qa-app.ts';
import { type Answer, type Check, judge, lanesFinished, MAX_ATTEMPTS, pickGroup, planLanes, recordLane, recordSessions } from '../workflows/.shared/qa-lanes.ts';
import { ownCode } from '../workflows/.shared/qa-guard-tools.ts';
import { testerPathProblem } from '../workflows/.shared/qa-tester-check.ts';
import { fakePlaywright, outcomes, PACK, runScript, scratch, writeJson } from './helpers.ts';

describe('approval decision', () => {
  const answer = (iteration: number, decision: string) => ({
    node_id: 'plan__plan-approval.approve',
    state: 'completed',
    output: { decision, text: `answer ${iteration}` },
    loop_group_path: [{ groupId: 'plan__plan-approval', iteration }],
  });

  test('is the last answer of the loop', () => {
    const dir = scratch();
    const file = outcomes(dir, [answer(1, 'reject'), answer(2, 'approve')]);
    const result = runScript('.shared/scripts/approval.ts', { gate: 'plan-approval.approve' }, { artifacts: join(dir, 'artifacts'), env: { NODE_OUTCOMES_FILE: file } });
    expect(result.output).toEqual({ decision: 'approve', text: 'answer 2' });
  });

  test('is auto when the approval loop did not run', () => {
    const dir = scratch();
    const file = outcomes(dir, []);
    const result = runScript('.shared/scripts/approval.ts', { gate: 'plan-approval.approve' }, { artifacts: join(dir, 'artifacts'), env: { NODE_OUTCOMES_FILE: file } });
    expect(result.output).toEqual({ decision: 'auto', text: '' });
  });
});

describe('plan result', () => {
  const plan = (slices: unknown[] = [], units: unknown[] = [{ id: 'U1', title: 'a', depends_on: [] }, { id: 'U2', title: 'b', depends_on: ['U1'] }], scenarios: unknown[] = [{ id: 'AE1', criterion: 'R1', main: true, title: 'shows two decimals', steps: 'Enter 100, 10, 3. See 36.67.' }], mobile = false) => ({ units, scenarios, slices, mobile, summary: 's' });
  function run(stack: string, extracted: unknown = plan()) {
    const artifacts = join(scratch(), 'artifacts');
    writeFileSync(join(artifacts, 'doc.md'), '# plan');
    const inputs = { planned: JSON.stringify({ status: 'planned', reason: '' }), extracted: JSON.stringify(extracted), stack };
    return { result: runScript('engineer-plan/scripts/result.ts', inputs, { artifacts }).output, artifacts };
  }

  test('writes the execution data from the plan, with no approval', () => {
    const { result, artifacts } = run('auto');
    expect(result).toMatchObject({ status: 'approved', units: 2, stack: false, ui: true });
    expect(readFileSync(join(artifacts, 'qa', 'scenarios.md'), 'utf8')).toContain('AE1');
    expect(JSON.parse(readFileSync(join(artifacts, 'plan', 'units.json'), 'utf8'))).toHaveLength(2);
    expect(readFileSync(join(artifacts, 'plan', 'approved-doc.md'), 'utf8')).toBe('# plan');
    expect(JSON.parse(readFileSync(join(artifacts, 'plan', 'scenario-ids.json'), 'utf8'))).toEqual(['AE1']);
  });
  test('each scenario keeps the criterion it proves and whether its video is the criterion\'s; the plan says whether QA needs a phone', () => {
    const scenarios = [{ id: 'AE1', criterion: 'R1', main: true, title: 'a', steps: 's' }, { id: 'AE2', criterion: 'R1', main: false, title: 'b', steps: 's' }];
    const { artifacts } = run('auto', plan([], undefined, scenarios, true));
    expect(JSON.parse(readFileSync(join(artifacts, 'qa', 'scenarios.json'), 'utf8'))).toEqual([{ id: 'AE1', criterion: 'R1', main: true, title: 'a' }, { id: 'AE2', criterion: 'R1', main: false, title: 'b' }]);
    expect(readFileSync(join(artifacts, 'qa', 'mobile'), 'utf8')).toBe('true');
  });
  test('a plan with no acceptance scenario has no UI to check', () => {
    const { result, artifacts } = run('auto', plan([], undefined, []));
    expect(result).toMatchObject({ status: 'approved', ui: false });
    expect(readFileSync(join(artifacts, 'qa', 'mobile'), 'utf8')).toBe('false');
  });
  test('a scenario carries the text files it adds, which QA makes into files', () => {
    const scenarios = [{ id: 'AE2', criterion: 'R2', main: true, title: 'bad line', steps: 'Import bad-line.csv. See an error.', files: [{ name: 'bad-line.csv', content: 'item,amount\nPizza;24\n' }] }];
    const { artifacts } = run('auto', plan([], undefined, scenarios));
    expect(readFileSync(join(artifacts, 'qa', 'scenarios.md'), 'utf8')).toBe('## AE2: bad line\n\nImport bad-line.csv. See an error.\n');
    expect(JSON.parse(readFileSync(join(artifacts, 'qa', 'scenario-files.json'), 'utf8'))).toEqual([{ scenario: 'AE2', name: 'bad-line.csv', content: 'item,amount\nPizza;24\n' }]);
  });
  test('stack=always ships every multi-unit plan as a stack, stack=never keeps one pull request', () => {
    expect(run('always').result).toMatchObject({ stack: true });
    expect(run('never', plan([{ name: 'a', units: ['U1'] }, { name: 'b', units: ['U2'] }])).result).toMatchObject({ stack: false });
    expect(run('always', plan([], [{ id: 'U1', title: 'a', depends_on: [] }])).result).toMatchObject({ stack: false });
  });
  test('with stack=auto a plan stacks only when the plan cut it into slices', () => {
    expect(run('auto').result).toMatchObject({ stack: false });
    const { result, artifacts } = run('auto', plan([{ name: 'a', units: ['U1'] }, { name: 'b', units: ['U2'] }]));
    expect(result).toMatchObject({ stack: true });
    expect(JSON.parse(readFileSync(join(artifacts, 'plan', 'slices.json'), 'utf8'))).toEqual([{ name: 'a', units: ['U1'] }, { name: 'b', units: ['U2'] }]);
  });
  test('slices where a unit depends on a later slice give way to one layer per unit, in dependency order', () => {
    const units = [{ id: 'U1', title: 'a', depends_on: ['U2'] }, { id: 'U2', title: 'b', depends_on: [] }];
    const { result, artifacts } = run('auto', plan([{ name: 'a', units: ['U1'] }, { name: 'b', units: ['U2'] }], units, []));
    expect(result).toMatchObject({ stack: true });
    expect(JSON.parse(readFileSync(join(artifacts, 'plan', 'slices.json'), 'utf8'))).toEqual([{ name: 'u2', units: ['U2'] }, { name: 'u1', units: ['U1'] }]);
  });
  test('a plan that names a unit twice is blocked', () => {
    expect(run('auto', plan([], [{ id: 'U1', title: 'a', depends_on: [] }, { id: 'U1', title: 'b', depends_on: [] }], [])).result).toMatchObject({ status: 'blocked' });
  });
  test('a plan that names an acceptance scenario twice is blocked', () => {
    const scenario = { id: 'AE1', criterion: 'R1', main: true, title: 'a', steps: 's' };
    expect(run('auto', plan([], [{ id: 'U1', title: 'a', depends_on: [] }], [scenario, scenario])).result).toMatchObject({ status: 'blocked' });
  });
  test('a plan the planner could not write is blocked with its reason, without execution data', () => {
    const artifacts = join(scratch(), 'artifacts');
    const result = runScript('engineer-plan/scripts/result.ts', { planned: JSON.stringify({ status: 'blocked', reason: 'R3 cannot work' }), extracted: 'null', stack: 'auto' }, { artifacts });
    expect(result.output).toMatchObject({ status: 'blocked', reason: 'R3 cannot work', ui: false });
    expect(existsSync(join(artifacts, 'plan', 'units.json'))).toBe(false);
  });
  test('a task that needs a specification first says so', () => {
    const artifacts = join(scratch(), 'artifacts');
    const result = runScript('engineer-plan/scripts/result.ts', { planned: JSON.stringify({ status: 'needs-spec', reason: 'no direction' }), extracted: 'null', stack: 'auto' }, { artifacts });
    expect(result.output).toMatchObject({ status: 'needs-spec', reason: 'no direction' });
  });
});

describe('a revision a person asked for', () => {
  const before = ['# Spec', '', '## Requirements', '', '- **R1.** Shows the total.', '- **R2.** Rounds to', '  two decimals.', '', '## Key Decisions', '', 'KTD1. Client side.', ''].join('\n');
  function revise(after: string | null, feedback = 'Round to cents') {
    const artifacts = join(scratch(), 'artifacts');
    writeFileSync(join(artifacts, 'spec.md'), before);
    const snap = runScript('.shared/scripts/snapshot.ts', { document: 'spec.md', feedback }, { artifacts });
    if (after !== null) writeFileSync(join(artifacts, 'spec.md'), after);
    const changes = runScript('.shared/scripts/changes.ts', { document: 'spec.md' }, { artifacts });
    return { artifacts, revision: snap.output?.revision, line: String(changes.output?.line) };
  }

  test('names the items it changed, even by a line inside an item, and keeps the diff', () => {
    const { artifacts, revision, line } = revise(before.replace('  two decimals.', '  whole cents.').replace('KTD1. Client side.', 'KTD1. Server side.'));
    expect(revision).toBe(true);
    expect(line).toBe('Changed since the version you saw: R2, KTD1; the diff is in spec.diff of this run.');
    expect(readFileSync(join(artifacts, 'spec.diff'), 'utf8')).toContain('+  whole cents.');
    expect(readFileSync(join(artifacts, 'spec.diff'), 'utf8')).toContain('--- a/spec.prev.md');
  });
  test('a new and a removed item', () => {
    const after = before.replace('- **R1.** Shows the total.\n', '').replace('KTD1. Client side.', 'KTD1. Client side.\nKTD2. Cache the total.');
    expect(revise(after).line).toBe('Changed since the version you saw: R1, KTD2; the diff is in spec.diff of this run.');
  });
  test('text under a heading after the last item belongs to no item', () => {
    expect(revise(`${before}\n## Scope\n\nWeb only.\n`).line).toBe('Changed since the version you saw, outside numbered items; the diff is in spec.diff of this run.');
  });
  test('an item and text outside the items', () => {
    const after = `${before.replace('KTD1. Client side.', 'KTD1. Server side.')}\n## Scope\n\nWeb only.\n`;
    expect(revise(after).line).toBe('Changed since the version you saw: KTD1, and text outside numbered items; the diff is in spec.diff of this run.');
  });
  test('says so when the writer changed nothing', () => {
    expect(revise(before).line).toBe('Nothing changed since the version you saw.');
  });
  test('a first draft is no revision and shows no changes', () => {
    const { artifacts, revision, line } = revise(null, '');
    expect(revision).toBe(false);
    expect(line).toBe('');
    expect(existsSync(join(artifacts, 'spec.prev.md'))).toBe(false);
  });
});

describe('revmux review rounds', () => {
  // A stand-in for the revmux CLI: `new` lays a round out as revmux does (the round's directory,
  // and `task.md` beside the rounds), a run reports no findings.
  const fake = `#!/usr/bin/env bash
if [ "$1" = new ]; then
  round="$7/$3/$5"; mkdir -p "$round/input"; [ -e "$7/$3/task.md" ] || echo "---" > "$7/$3/task.md"
  printf '{"round_dir":"%s","input_dir":"%s/input","scope":"%s/input/scope.md"}' "$round" "$round" "$round"
else
  echo '{"sources":{"expected":1,"reported":1,"degraded":[]},"findings":[]}'
fi
`;
  const unit = { task: 'pr-1', profile: 'comprehensive', base: 'HEAD', scope: 'a pull request', goal: '', context_files: '', review_rounds: '3' };
  const plan = { task: 'plan', profile: 'ew-plan', base: 'HEAD', scope: 'the plan', goal: '', context_files: '', review_rounds: '2' };
  /** A checkout (the artifacts directory, a git repository) and a revmux on PATH running `script`. */
  function checkout(script: string) {
    const dir = scratch();
    const artifacts = join(dir, 'artifacts');
    execFileSync('git', ['init', '-q'], { cwd: artifacts });
    execFileSync('git', ['-c', 'user.email=t@example.com', '-c', 'user.name=t', 'commit', '-q', '--allow-empty', '-m', 'init'], { cwd: artifacts });
    mkdirSync(join(dir, 'bin'));
    writeFileSync(join(dir, 'bin', 'revmux'), script);
    chmodSync(join(dir, 'bin', 'revmux'), 0o755);
    const review = (inputs: Record<string, string>) =>
      runScript('.shared/scripts/revmux.ts', inputs, { artifacts, env: { PATH: `${join(dir, 'bin')}:${process.env.PATH}` } });
    return { artifacts, review };
  }
  const read = (path: unknown) => readFileSync(String(path), 'utf8');

  test('a review a resumed run interrupted, or one that did not complete, takes a directory but no round of the budget', () => {
    const { artifacts, review } = checkout(fake);
    mkdirSync(join(artifacts, 'revmux', 'tasks', 'plan', '01'), { recursive: true });
    mkdirSync(join(artifacts, 'revmux', 'tasks', 'plan', '02-retry'), { recursive: true });
    writeFileSync(join(artifacts, 'revmux', 'tasks', 'plan', '02-retry', 'incomplete.md'), 'The review did not complete');
    expect(review(plan).output).toMatchObject({ complete: true, clean: true, round: 1, last: false });
    expect(existsSync(join(artifacts, 'revmux', 'tasks', 'plan', '03', 'findings.md'))).toBe(true);
  });

  test('each review of a task is a round of its own, beside the task file revmux keeps', () => {
    const { artifacts, review } = checkout(fake);
    expect(review(unit).output).toMatchObject({ complete: true, round: 1 });
    expect(existsSync(join(artifacts, 'revmux', 'tasks', 'pr-1', 'task.md'))).toBe(true);
    expect(review(unit).output).toMatchObject({ complete: true, round: 2 });
    expect(review(unit).output).toMatchObject({ complete: true, round: 3, last: true });
    expect(existsSync(join(artifacts, 'revmux', 'tasks', 'pr-1', '03', 'findings.md'))).toBe(true);
  });

  test("the reviewers' open questions are in the findings list, and never gate", () => {
    const { review } = checkout(fake.replace('"findings":[]}', '"findings":[],"open_questions":["Should the cap apply to admins?",{"title":"Is the old flag still read?","file":"a.ts","line":3}]}'));
    const { output } = review(unit);
    expect(output).toMatchObject({ complete: true, clean: true, blocking: 0 });
    expect(JSON.parse(read(output?.list))).toEqual([
      { id: 'q1', severity: 'question', title: 'Should the cap apply to admins?', file: '', line: 0 },
      { id: 'q2', severity: 'question', title: 'Is the old flag still read?', file: 'a.ts', line: 3 },
    ]);
  });

  test('the retry groups verification by reviewer, which a failure on long directory names cannot repeat', () => {
    // Fails as revmux did on three deep directories, unless verification is grouped by source.
    const { review } = checkout(fake.replace('else\n', 'elif [[ " $* " != *" --verify-group-by source "* ]]; then\n  echo "file name too long" >&2; exit 2\nelse\n'));
    const { output } = review(unit);
    expect(output).toMatchObject({ complete: true, clean: true });
    expect(String(output?.report)).toContain('01-retry');
  });

  test('a review revmux cannot even start reports itself incomplete with the reason, and fails nothing', () => {
    const { review } = checkout('#!/usr/bin/env bash\necho "error: tasks dir is not writable" >&2\nexit 2\n');
    const { status, output } = review(unit);
    expect(status).toBe(0);
    expect(output).toMatchObject({ complete: false, clean: false });
    expect(read(output?.report)).toContain('tasks dir is not writable');
  });

  test('a review whose tool fails names the error in its report', () => {
    const { review } = checkout(fake.replace('else\n', 'else\n  echo "error: review failed: file name too long" >&2; exit 2\n'));
    const { output } = review(unit);
    expect(output).toMatchObject({ complete: false });
    expect(read(output?.report)).toContain('revmux exited with 2: error: review failed: file name too long');
  });

  test('when neither attempt completes, the serious findings of both are reported', () => {
    // The first attempt: one reviewer degraded, the other found a major problem. The retry: the
    // other way round, with nothing found.
    const partial = '{"sources":{"expected":2,"reported":1,"degraded":["bugs"]},"findings":[{"id":"adversarial-1","file":"src/a.ts","severity":"major","title":"Lost write"}]}';
    const empty = '{"sources":{"expected":2,"reported":1,"degraded":["adversarial"]},"findings":[]}';
    const { review } = checkout(fake.replace('else\n', `elif [[ " $* " == *" --verify-group-by source "* ]]; then\n  echo '${empty}'\nelse\n  echo '${partial}'; exit 1\n`));
    const { output } = review(plan);
    expect(output).toMatchObject({ complete: false, blocking: 1, serious: JSON.stringify([{ id: 'first-adversarial-1', title: 'Lost write', file: 'src/a.ts' }]) });
    expect(read(output?.report)).toContain('MAJOR first-adversarial-1');
    expect(String(output?.report)).toMatch(/01-retry\/incomplete\.md$/);
  });

  test('a listing of the review rules that fails stops the review instead of reviewing without them', () => {
    const { output } = checkout(fake).review({ ...unit, base: 'no-such-commit' });
    expect(output).toMatchObject({ complete: false });
    expect(read(output?.report)).toContain('git ls-tree no-such-commit failed');
  });

  test('a review whose report cannot be written in its round does not count, and reports next to the rounds', () => {
    // The run leaves a directory where the report goes.
    const { artifacts, review } = checkout(fake.replace('else\n', 'else\n  mkdir -p "$6/$2/$4/findings.md"\n'));
    const { output } = review(plan);
    expect(output).toMatchObject({ complete: false, report: join(artifacts, 'revmux', 'plan-01-incomplete.md') });
    expect(read(output?.report)).toContain('its report could not be written');
    // A later review counts no round for it.
    expect(review(plan).output).toMatchObject({ round: 1, last: false });
  });

  test("a log that cannot be written costs the review nothing", () => {
    // The run leaves a directory where revmux's log goes.
    const { review } = checkout(fake.replace('else\n', 'else\n  mkdir -p "$6/$2/$4/stderr.log"\n'));
    expect(review(unit).output).toMatchObject({ complete: true, clean: true });
  });

  test('a task directory that cannot be read is an incomplete review, not a failed node', () => {
    const { artifacts, review } = checkout(fake);
    mkdirSync(join(artifacts, 'revmux', 'tasks'), { recursive: true });
    writeFileSync(join(artifacts, 'revmux', 'tasks', 'pr-1'), '');
    const { status, output } = review(unit);
    expect(status).toBe(0);
    expect(output).toMatchObject({ complete: false, clean: false });
    expect(read(output?.report)).toContain('The review did not complete');
  });
});

describe('the decision after a round of a plan or validation review loop, by revmux\'s loop rules', () => {
  const major = { id: 'g-1', severity: 'major', title: 'U3 reads a missing table', file: 'plan.md' };
  const minor = { id: 's-1', severity: 'minor', title: 'Name the hook', file: 'a.ts', line: 3 };
  /** One loop of a stage, in a checkout: `review` runs a round, `fix` the fixer's answer after it. */
  function stageLoop(rounds = '3') {
    const dir = scratch();
    const artifacts = join(dir, 'artifacts');
    const git = (...args: string[]) => execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', ...args], { cwd: dir, encoding: 'utf8' }).trim();
    git('init', '-q');
    writeFileSync(join(dir, '.git', 'info', 'exclude'), 'artifacts/\n');
    git('commit', '-q', '--allow-empty', '-m', 'base');
    let round = 0;
    const review = (findings: unknown[], complete = true) => {
      round += 1;
      const list = join(artifacts, `findings-${round}.json`);
      writeFileSync(list, JSON.stringify(findings));
      const blocking = findings.filter(f => ['critical', 'major'].includes((f as { severity: string }).severity)).length;
      const reviewed = { complete, clean: blocking === 0, blocking, minor: findings.length - blocking, report: '/r/findings.md', list, serious: '[]', round, last: false };
      return runScript('.shared/scripts/review-decide.ts', { key: 'plan', label: 'Plan review', reviewed: JSON.stringify(reviewed), review_rounds: rounds }, { artifacts, cwd: dir }).output;
    };
    const fix = (answer: Record<string, unknown> | null, revert = 'true') => {
      // As Engineering includes the plan stage; the stage's own revision step is not the fixer.
      const listing = outcomes(dir, [
        { node_id: 'plan__revise', state: 'completed', output: { status: 'fixed', code: 0 } },
        answer ? { node_id: 'plan__review.revise', state: 'completed', output: answer } : { node_id: 'plan__review.revise', state: 'failed' },
      ]);
      return runScript('.shared/scripts/review-fixed.ts', { ended: 'false', key: 'plan', label: 'Plan review', fixer: 'review.revise', revert }, { artifacts, cwd: dir, env: { NODE_OUTCOMES_FILE: listing } }).output;
    };
    const file = join(artifacts, 'remarks.json');
    const remarks = () => (existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')).map((r: { scope: string; text: string }) => `${r.scope}: ${r.text}`) : []);
    return { dir, git, review, fix, remarks };
  }
  const fixed = (code: number, repeated: string[] = []) => ({ status: 'fixed', summary: 's', code, repeated, excluded: [] });

  test('a round with no critical or major finding ends the loop; its minor findings are remarks of the whole change', () => {
    const l = stageLoop();
    expect(l.review([minor])).toEqual({ fix: false, done: true });
    expect(l.remarks()).toEqual(['whole change: Plan review: [minor] Name the hook (a.ts:3)']);
    // The step after the fixer runs every round: after one that ended the loop it only says so.
    const listing = outcomes(l.dir, []);
    expect(runScript('.shared/scripts/review-fixed.ts', { ended: 'true', key: 'plan', label: 'Plan review', fixer: 'review.revise', revert: 'true' }, { artifacts: join(l.dir, 'artifacts'), cwd: l.dir, env: { NODE_OUTCOMES_FILE: listing } }).output).toEqual({ done: true });
    expect(l.remarks()).toHaveLength(1);
  });
  test('gating findings are fixed while rounds are left and they go down', () => {
    const l = stageLoop();
    expect(l.review([major])).toEqual({ fix: true, done: false });
    expect(l.fix(fixed(1))).toEqual({ done: false });
    expect(l.review([major])).toEqual({ fix: true, done: false });
    expect(l.remarks()).toEqual([]);
  });
  test('the same finding back with no fewer gating findings ends the loop, open, and the stalled fix is undone', () => {
    const l = stageLoop('5');
    l.review([major]);
    l.fix(fixed(1));
    l.review([major, minor]);
    const before = l.git('rev-parse', 'HEAD');
    l.git('commit', '-q', '--allow-empty', '-m', 'a fix that does not land');
    expect(l.fix(fixed(1, ['g-1']))).toEqual({ done: true });
    expect(l.git('rev-parse', 'HEAD')).toBe(before);
    expect(l.remarks()).toEqual([
      'whole change: Plan review: The review loop stopped: g-1 came back unchanged after a fix, so another round would not settle it.',
      'whole change: Plan review: [major] U3 reads a missing table (plan.md)',
      'whole change: Plan review: [minor] Name the hook (a.ts:3)',
    ]);
  });
  test('the round cap ends the loop, never past five even when set higher', () => {
    const capped = stageLoop('2');
    capped.review([major]);
    capped.fix(fixed(1));
    expect(capped.review([major])).toEqual({ fix: false, done: true });
    expect(capped.remarks()).toEqual(['whole change: Plan review: [major] U3 reads a missing table (plan.md): still open after 2 review rounds, the cap']);
    const high = stageLoop('9');
    for (let round = 1; round < 5; round += 1) {
      expect(high.review([major])).toEqual({ fix: true, done: false });
      high.fix(fixed(1));
    }
    expect(high.review([major])).toEqual({ fix: false, done: true });
  });
  test('a fix that reports it failed is undone and the next round gets another; a second failure ends the loop, open', () => {
    const l = stageLoop();
    l.review([major]);
    const before = l.git('rev-parse', 'HEAD');
    l.git('commit', '-q', '--allow-empty', '-m', 'half a fix');
    expect(l.fix({ status: 'failed', summary: 'ran out of time' })).toEqual({ done: false });
    expect(l.git('rev-parse', 'HEAD')).toBe(before);
    expect(l.fix({ status: 'failed', summary: 'the plan would not parse' })).toEqual({ done: true });
    expect(l.remarks()[0]).toBe('whole change: Plan review: Fixing the review findings failed twice, so they stay open: the plan would not parse');
  });
  test('where the fixer changes no commit, a failed fix undoes nothing', () => {
    const l = stageLoop();
    l.review([major]);
    l.git('commit', '-q', '--allow-empty', '-m', 'the plan document is not in git');
    const head = l.git('rev-parse', 'HEAD');
    l.fix(null, 'false');
    expect(l.git('rev-parse', 'HEAD')).toBe(head);
  });
  test('a fix that holds keeps its moves for placing; a fix that is undone keeps none', () => {
    const l = stageLoop('5');
    writeJson(join(l.dir, 'artifacts', 'build', 'state.json'), { units: [], loops: [], token: '', applied: [], moves: [] });
    const base = l.git('rev-parse', 'HEAD');
    l.review([major]);
    l.git('commit', '-q', '--allow-empty', '-m', 'a fix of the base');
    const kept = l.git('rev-parse', 'HEAD');
    l.fix({ ...fixed(1), moves: [{ commit: kept, into: base }] });
    l.review([major]);
    l.git('commit', '-q', '--allow-empty', '-m', 'a fix that does not land');
    const undone = l.git('rev-parse', 'HEAD');
    expect(l.fix({ ...fixed(1, ['g-1']), moves: [{ commit: undone, into: base }] })).toEqual({ done: true });
    expect(JSON.parse(readFileSync(join(l.dir, 'artifacts', 'build', 'state.json'), 'utf8')).moves).toEqual([{ commit: kept, into: base }]);
  });
  test('a loop a failed step stopped leaves its open findings and the failure as remarks; one that completed, nothing', () => {
    const l = stageLoop();
    l.review([major, minor]);
    // Check's validation review is a group of the same id, listed (pending) from the start.
    const ended = (nodes: unknown[]) =>
      runScript('.shared/scripts/loop-ended.ts', { group: 'review', label: 'Plan review', key: 'plan', open: '' }, {
        artifacts: join(l.dir, 'artifacts'),
        cwd: l.dir,
        env: { NODE_OUTCOMES_FILE: outcomes(l.dir, [...nodes, { node_id: 'check__review', state: 'pending' }]), ARCHON_NODE_EXECUTION: JSON.stringify({ path: 'plan__review-ended' }) },
      }).output;
    expect(ended([{ node_id: 'plan__review', state: 'completed' }])).toEqual({ failed: false });
    expect(l.remarks()).toEqual([]);
    expect(ended([{ node_id: 'plan__review', state: 'failed' }, { node_id: 'plan__review.revise', state: 'failed', error: 'timed out' }])).toEqual({ failed: true });
    expect(l.remarks()).toEqual([
      'whole change: Plan review stopped: revise (timed out) failed, so what it had not settled stays as it was.',
      'whole change: Plan review: [major] U3 reads a missing table (plan.md)',
      'whole change: Plan review: [minor] Name the hook (a.ts:3)',
    ]);
    expect(JSON.parse(readFileSync(join(l.dir, 'artifacts', 'loops', 'plan.json'), 'utf8')).phase).toBe('done');
  });
  test('a review that could not complete ends the loop with a remark, not a stop', () => {
    const l = stageLoop();
    expect(l.review([major], false)).toEqual({ fix: false, done: true });
    expect(l.remarks()[0]).toBe('whole change: Plan review: The code review (revmux) could not complete, retried once when the time allowed, so this code went on without a clean review. Its report: /r/findings.md');
  });
});

describe("Engineering's result", () => {
  /** The finish step of a run on an item whose earlier Engineering runs ended `outcomes`. */
  function finish(inputs: Record<string, unknown>, outcomes: string[] = []) {
    const dir = scratch();
    const artifacts = join(dir, 'artifacts');
    writeFileSync(join(artifacts, 'doc.md'), '# Plan');
    const runs = [...outcomes.map((outcome, i) => ({ id: `run-0${i}`, pack: { key: 'ew', workflow: 'engineer' }, outcome })), { id: 'run-1', pack: { key: 'ew', workflow: 'engineer' }, outcome: null }];
    const cli = join(dir, 'archon');
    writeFileSync(cli, `#!/bin/sh\necho '${JSON.stringify({ item: { key: 'PDF-7' }, runs })}'\n`, { mode: 0o755 });
    const values = { plan: null, check: null, timing: null, max_returns: '2', ...inputs };
    const strings = Object.fromEntries(Object.entries(values).map(([k, v]) => [k, typeof v === 'string' ? v : JSON.stringify(v)]));
    return runScript('engineer/scripts/finish.ts', strings, { artifacts, env: { ARCHON_CLI_COMMAND: JSON.stringify([cli]) } }).output;
  }
  const approved = { status: 'approved', reason: '' };
  const check = (status: string, fields: Record<string, unknown> = {}) => ({ status, pr_urls: ['https://github.com/o/r/pull/1'], remarks: 0, reason: '', summary: 'Built and validated.', ...fields });

  test('published pull requests end the run, with the time, tokens and cost of its steps', () => {
    expect(finish({ plan: approved, check: check('pr-ready'), timing: { total: '32 min over 6 steps, 1.0M tokens, $2.35' } })).toEqual({
      outcome: 'pr-ready',
      summary: 'Built and validated.\nTime, tokens and cost: 32 min over 6 steps, 1.0M tokens, $2.35; by step in timing.md.',
      pr_urls: ['https://github.com/o/r/pull/1'],
      document: '# Plan',
    });
    expect(finish({ plan: approved, check: check('pr-with-remarks', { remarks: 3 }) })).toMatchObject({ outcome: 'pr-with-remarks', summary: expect.stringContaining('3 open remarks') });
    expect(finish({ plan: approved, check: check('not-published', { reason: 'the gate refused it', pr_urls: [] }) })).toMatchObject({ outcome: 'not-published', summary: 'the gate refused it\nBuilt and validated.' });
  });
  test('a task the planner found not enough goes back to Specification, at most max_returns times', () => {
    const needsSpec = { status: 'needs-spec', reason: 'Which totals count?' };
    expect(finish({ plan: needsSpec }, ['needs-spec'])).toMatchObject({ outcome: 'needs-spec', summary: 'Which totals count?' });
    expect(finish({ plan: needsSpec }, ['needs-spec', 'failed', 'needs-spec'])).toMatchObject({ outcome: 'failed', summary: 'Would go back to Specification a 3th time: Which totals count?' });
  });
  test('a plan that could not be made, or a check that never delivered, fails the run', () => {
    expect(finish({ plan: { status: 'blocked', reason: 'U3 cannot work' } })).toMatchObject({ outcome: 'failed', summary: 'Planning failed: U3 cannot work' });
    expect(finish({ plan: approved })).toMatchObject({ outcome: 'failed', summary: 'The run ended without publishing its pull requests.', pr_urls: [] });
  });
});

describe('open remarks', () => {
  test('steps that add remarks at once lose none of them; a lock a dead step left is taken over', async () => {
    const artifacts = scratch();
    const writer = join(scratch(), 'writer.ts');
    writeFileSync(writer, `import { addRemarks } from '${join(PACK, '.shared', 'remarks.ts')}';\nfor (let i = 0; i < 30; i++) addRemarks('whole change', [process.argv[2] + ' ' + i]);\n`);
    mkdirSync(join(artifacts, 'remarks.json.lock'));
    utimesSync(join(artifacts, 'remarks.json.lock'), new Date(Date.now() - 120_000), new Date(Date.now() - 120_000));
    const env = { ...process.env, ARTIFACTS_DIR: artifacts };
    const writers = ['a', 'b', 'c'].map(name => Bun.spawn(['bun', writer, name], { env }));
    expect(await Promise.all(writers.map(w => w.exited))).toEqual([0, 0, 0]);
    expect(JSON.parse(readFileSync(join(artifacts, 'remarks.json'), 'utf8'))).toHaveLength(90);
    expect(readFileSync(join(artifacts, 'remarks.md'), 'utf8').split('\n- ')).toHaveLength(91);
  });
});

describe('hooks', () => {
  function repo() {
    const dir = scratch();
    const git = (...args: string[]) => execFileSync('git', args, { cwd: dir });
    git('init', '-q');
    mkdirSync(join(dir, '.archon', 'hooks'), { recursive: true });
    writeFileSync(join(dir, '.archon', 'hooks', 'hook.sh'), '#!/usr/bin/env bash\ncp "$EW_EVENT_FILE" "$OUT"\n');
    git('add', '.');
    git('-c', 'user.email=t@example.com', '-c', 'user.name=t', 'commit', '-qm', 'init');
    return { dir, base: execFileSync('git', ['rev-parse', 'HEAD'], { cwd: dir, encoding: 'utf8' }).trim() };
  }
  const inputs = (script: string, base: string, resultNode = '') => ({ script, event: 'on_plan_approved', base, result_node: resultNode, files: '{"plan":"doc.md"}' });

  test('runs the hook from the start commit with the event file', () => {
    const { dir, base } = repo();
    // An agent edits the hook in the checkout; the committed version is the one that runs.
    writeFileSync(join(dir, '.archon', 'hooks', 'hook.sh'), '#!/usr/bin/env bash\necho tampered > "$OUT"\n');
    const out = join(dir, 'event.json');
    const result = runScript('.shared/scripts/hook.ts', inputs('.archon/hooks/hook.sh', base), { artifacts: join(dir, 'artifacts'), cwd: dir, env: { OUT: out } });
    expect(result.output).toEqual({ status: 'ok' });
    expect(JSON.parse(readFileSync(out, 'utf8'))).toMatchObject({ schema_version: 1, event: 'on_plan_approved', run_id: 'run-1', files: { plan: 'doc.md' } });
  });

  test('the completion event carries the outcome, even when the result node failed', () => {
    const { dir, base } = repo();
    const out = join(dir, 'event.json');
    const listing = outcomes(dir, [{ node_id: 'finish', state: 'completed', output: { outcome: 'pr-ready', summary: 's', pr_urls: ['u'] } }]);
    runScript('.shared/scripts/hook.ts', { ...inputs('.archon/hooks/hook.sh', base, 'finish'), event: 'on_workflow_completed' }, { artifacts: join(dir, 'artifacts'), cwd: dir, env: { OUT: out, NODE_OUTCOMES_FILE: listing } });
    expect(JSON.parse(readFileSync(out, 'utf8'))).toMatchObject({ outcome: 'pr-ready', pr_urls: ['u'], summary: 's' });
    const failed = outcomes(dir, [{ node_id: 'finish', state: 'failed' }]);
    runScript('.shared/scripts/hook.ts', { ...inputs('.archon/hooks/hook.sh', base, 'finish'), event: 'on_workflow_completed' }, { artifacts: join(dir, 'artifacts'), cwd: dir, env: { OUT: out, NODE_OUTCOMES_FILE: failed } });
    expect(JSON.parse(readFileSync(out, 'utf8'))).toMatchObject({ outcome: 'failed' });
  });

  test('a failing or missing hook is a warning, not a failure', () => {
    const { dir, base } = repo();
    const result = runScript('.shared/scripts/hook.ts', inputs('.archon/hooks/missing.sh', base), { artifacts: join(dir, 'artifacts'), cwd: dir });
    expect(result.status).toBe(0);
    expect(result.output).toEqual({ status: 'failed' });
    expect(readFileSync(join(dir, 'artifacts', 'hooks.log'), 'utf8')).toContain('WARNING');
  });

  test('a hook path outside the project is refused', () => {
    const { dir, base } = repo();
    const result = runScript('.shared/scripts/hook.ts', inputs('../outside.sh', base), { artifacts: join(dir, 'artifacts'), cwd: dir });
    expect(result.output).toEqual({ status: 'failed' });
  });

  test('a run the preflight refused takes the hook from its untouched checkout, a continued one from nowhere', () => {
    const { dir } = repo();
    const out = join(dir, 'event.json');
    const refused = { ...inputs('.archon/hooks/hook.sh', '', 'finish'), event: 'on_workflow_completed' };
    const listing = outcomes(dir, []);
    const result = runScript('.shared/scripts/hook.ts', refused, { artifacts: join(dir, 'artifacts'), cwd: dir, env: { OUT: out, NODE_OUTCOMES_FILE: listing } });
    expect(result.output).toEqual({ status: 'ok' });
    expect(JSON.parse(readFileSync(out, 'utf8'))).toMatchObject({ event: 'on_workflow_completed', outcome: 'failed' });
    const continued = runScript('.shared/scripts/hook.ts', refused, { artifacts: join(dir, 'artifacts'), cwd: dir, env: { OUT: out, NODE_OUTCOMES_FILE: listing, ADOPTED_RUN_DIR: '/old-run' } });
    expect(continued.output).toEqual({ status: 'skipped' });
    expect(readFileSync(join(dir, 'artifacts', 'hooks.log'), 'utf8')).toContain('no commit the hook can be trusted from');
  });

  test('no configured hook is skipped', () => {
    const { dir, base } = repo();
    const result = runScript('.shared/scripts/hook.ts', inputs('', base), { artifacts: join(dir, 'artifacts'), cwd: dir });
    expect(result.output).toEqual({ status: 'skipped' });
    expect(existsSync(join(dir, 'artifacts', 'hooks.log'))).toBe(false);
  });
});

describe('completion events read the stage result, not a step of the same name', () => {
  test('a QA finish step inside the checks does not shadow the run result', () => {
    const dir = scratch();
    execFileSync('git', ['init', '-q'], { cwd: dir });
    mkdirSync(join(dir, '.archon', 'hooks'), { recursive: true });
    writeFileSync(join(dir, '.archon', 'hooks', 'hook.sh'), '#!/usr/bin/env bash\ncp "$EW_EVENT_FILE" "$OUT"\n');
    execFileSync('git', ['add', '.'], { cwd: dir });
    execFileSync('git', ['-c', 'user.email=t@example.com', '-c', 'user.name=t', 'commit', '-qm', 'init'], { cwd: dir });
    const base = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: dir, encoding: 'utf8' }).trim();
    const listing = outcomes(dir, [
      { node_id: 'finish', state: 'completed', output: { outcome: 'pr-ready', summary: 's', pr_urls: ['u'] } },
      { node_id: 'check__rounds.qa__finish', state: 'completed', output: { ran: true, passed: true }, loop_group_path: [{ groupId: 'check__rounds', iteration: 3 }] },
    ]);
    const out = join(dir, 'event.json');
    runScript('.shared/scripts/hook.ts', { script: '.archon/hooks/hook.sh', event: 'on_workflow_completed', base, result_node: 'finish', files: '{}' }, { artifacts: join(dir, 'artifacts'), cwd: dir, env: { OUT: out, NODE_OUTCOMES_FILE: listing } });
    expect(JSON.parse(readFileSync(out, 'utf8'))).toMatchObject({ outcome: 'pr-ready', pr_urls: ['u'] });
  });
});

describe('blind QA result', () => {
  const pass = (id: string, device = 'desktop', test = `tests/${id}.spec.ts`) => ({ id, device, status: 'pass', observed: '', test, lane: 1 });
  /** The report of what the lanes kept: `kept` in lane 1, with the testers' summary `s`. */
  function finish(kept: unknown[], { ids = ['AE1', 'AE2'], projects = 'desktop', tests = ['AE1', 'AE2'] }: { ids?: string[]; projects?: string; tests?: string[] } = {}) {
    const artifacts = join(scratch(), 'artifacts');
    mkdirSync(join(artifacts, 'qa', 'tests', 'mobile'), { recursive: true });
    mkdirSync(join(artifacts, 'qa', 'lanes', '1'), { recursive: true });
    mkdirSync(join(artifacts, 'plan'), { recursive: true });
    writeFileSync(join(artifacts, 'plan', 'scenario-ids.json'), JSON.stringify(ids));
    for (const id of tests) writeFileSync(join(artifacts, 'qa', 'tests', `${id}.spec.ts`), 'test');
    writeFileSync(join(artifacts, 'qa', 'lanes', '1', 'results.json'), JSON.stringify(kept));
    writeFileSync(join(artifacts, 'qa', 'lanes', '1', 'summary.md'), 's\n');
    const output = runScript('engineer-qa/scripts/finish.ts', { problem: '', error: '', projects }, { artifacts }).output;
    const recorded = () => JSON.parse(readFileSync(join(artifacts, 'qa', 'results.json'), 'utf8'));
    return { output, recorded, report: () => readFileSync(String(output?.report), 'utf8') };
  }

  test('passes when every scenario passed, and lists each check with the test the tester recorded and its lane', () => {
    const { output, recorded } = finish([pass('AE1'), pass('AE2')]);
    expect(output).toMatchObject({ ran: true, passed: true, problem: '' });
    expect(recorded()).toEqual([pass('AE1'), pass('AE2')]);
  });
  test('a check no lane kept a result for, because QA stopped, stands as not checked', () => {
    const { output, recorded } = finish([pass('AE1')]);
    expect(output).toMatchObject({ ran: true, passed: false });
    expect(recorded()[1]).toEqual({ id: 'AE2', device: 'desktop', status: 'blocked', observed: expect.stringContaining('Not checked: a tester session failed'), test: '', lane: 1 });
  });
  test('a result seen while an app was down stands for a check QA stopped before it checked again', () => {
    const artifacts = join(scratch(), 'artifacts');
    mkdirSync(join(artifacts, 'qa', 'tests'), { recursive: true });
    planLanes(['AE1', 'AE2'], ['desktop'], 1, join(artifacts, 'qa'));
    writeFileSync(join(artifacts, 'qa', 'lanes', '1', 'queue.json'), JSON.stringify([{ id: 'AE1', device: 'desktop', attempt: 2, note: 'stopped', seen: { id: 'AE1', device: 'desktop', status: 'fail', observed: 'Error 502', test: 'tests/AE1.spec.ts' } }]));
    writeFileSync(join(artifacts, 'qa', 'tests', 'AE1.spec.ts'), 'test');
    mkdirSync(join(artifacts, 'plan'), { recursive: true });
    writeFileSync(join(artifacts, 'plan', 'scenario-ids.json'), JSON.stringify(['AE1', 'AE2']));
    const output = runScript('engineer-qa/scripts/finish.ts', { problem: '', error: '', projects: 'desktop' }, { artifacts }).output;
    expect(output).toMatchObject({ ran: true, passed: false, problem: 'failed' });
    expect(JSON.parse(readFileSync(join(artifacts, 'qa', 'results.json'), 'utf8'))).toEqual([
      { id: 'AE1', device: 'desktop', status: 'fail', observed: 'Error 502 (Seen while the app stopped during that session, and QA stopped before it checked again.)', test: 'tests/AE1.spec.ts', lane: 1 },
      expect.objectContaining({ id: 'AE2', status: 'blocked', observed: expect.stringContaining('Not checked') }),
    ]);
  });
  test('a check whose own test file was not written keeps its status, with no test, and the report says so', () => {
    const { output, recorded, report } = finish([pass('AE1'), pass('AE2')], { tests: ['AE1'] });
    expect(output).toMatchObject({ passed: true });
    expect(recorded()[1]).toMatchObject({ id: 'AE2', status: 'pass', test: '' });
    expect(report()).toContain('**AE2 (desktop): PASS**.  (no test recorded)');
    // A test of another scenario does not stand for this one.
    expect(finish([pass('AE1'), pass('AE2', 'desktop', 'tests/AE1.spec.ts')]).recorded()[1]).toMatchObject({ id: 'AE2', test: '' });
  });
  test('the scenarios frozen when the plan was extracted are the ones expected; a result of another is left out', () => {
    const { output, recorded } = finish([pass('AE1'), { id: 'X', device: 'desktop', status: 'fail', observed: '', test: '', lane: 1 }], { ids: ['AE1'] });
    expect(output).toMatchObject({ passed: true });
    expect(recorded().map((r: { id: string }) => r.id)).toEqual(['AE1']);
  });
  test('with a phone, every scenario needs a pass on both projects', () => {
    const projects = 'desktop,mobile';
    expect(finish([pass('AE1')], { ids: ['AE1'], projects }).output).toMatchObject({ passed: false });
    const both = finish([pass('AE1'), pass('AE1', 'mobile', 'tests/mobile/AE1.spec.ts')], { ids: ['AE1'], projects });
    expect(both.output).toMatchObject({ passed: true });
    expect(both.report()).toContain('2 of 2 checks (scenario × project) passed.');
  });
  test('a round in which no scenario was carried out is no QA result: the environment failed', () => {
    const blocked = (id: string) => ({ id, device: 'desktop', status: 'blocked', observed: 'the sign-in page rejects the account', test: '', lane: 1 });
    const all = finish([blocked('AE1'), blocked('AE2')]);
    // Why, in the testers' words, for the remark of the pull requests.
    expect(all.output).toMatchObject({ ran: false, passed: false, problem: 'environment', reason: 's' });
    expect(all.report()).toContain('QA could not carry out any scenario in this environment');
    expect(finish([blocked('AE1'), pass('AE2')]).output).toMatchObject({ ran: true, passed: false, problem: 'failed', reason: '' });
    expect(finish([blocked('AE1')]).output).toMatchObject({ ran: false, problem: 'environment' });
    expect(finish([{ id: 'X', device: 'desktop', status: 'fail', observed: '', test: '', lane: 1 }]).output).toMatchObject({ ran: false, problem: 'environment' });
  });
  test('a start that failed, or no result, is said in the report', () => {
    const artifacts = join(scratch(), 'artifacts');
    mkdirSync(join(artifacts, 'qa'), { recursive: true });
    const failed = runScript('engineer-qa/scripts/finish.ts', { problem: 'tool-missing', error: 'playwright-mcp is not installed', projects: '' }, { artifacts }).output;
    // The start's error, which may end with the app's or the seed's log, stays in the report, out of the remarks.
    expect(failed).toMatchObject({ ran: false, passed: false, problem: 'tool-missing', reason: '' });
    expect(readFileSync(String(failed?.report), 'utf8')).toContain('QA did not run: tool-missing. playwright-mcp is not installed');
    expect(runScript('engineer-qa/scripts/finish.ts', { problem: '', error: '', projects: 'desktop' }, { artifacts }).output).toMatchObject({ ran: false, problem: 'incomplete' });
  });
});

describe('blind QA lanes', () => {
  const qa = () => {
    const dir = join(scratch(), 'qa');
    mkdirSync(join(dir, 'tests'), { recursive: true });
    return dir;
  };
  const answer = (id: string, status: string, extra: Partial<Answer> = {}): Answer => ({ id, device: 'desktop', status: status as Answer['status'], observed: 'seen', test: `tests/${id}.spec.ts`, blocked_by: '', evidence: '', ...extra });
  const lane = (dir: string, n: number, file: string) => JSON.parse(readFileSync(join(dir, 'lanes', String(n), file), 'utf8'));

  test('the checks are dealt out in groups of three on one project, in turn to each lane', () => {
    const dir = qa();
    planLanes(['AE1', 'AE2', 'AE3', 'AE4', 'AE5', 'AE6', 'AE7'], ['desktop', 'mobile'], 2, dir);
    const ids = (n: number) => lane(dir, n, 'queue.json').map((c: Check) => `${c.id}/${c.device[0]}`);
    expect(ids(1)).toEqual(['AE1/d', 'AE2/d', 'AE3/d', 'AE7/d', 'AE4/m', 'AE5/m', 'AE6/m']);
    expect(ids(2)).toEqual(['AE4/d', 'AE5/d', 'AE6/d', 'AE1/m', 'AE2/m', 'AE3/m', 'AE7/m']);
    // A group is at most three checks, all on one project.
    expect(pickGroup(1, dir).map(c => c.id)).toEqual(['AE1', 'AE2', 'AE3']);
    expect(pickGroup(1, dir).map(c => `${c.id}/${c.device}`)).toEqual(['AE7/desktop']);
    expect(pickGroup(1, dir).map(c => `${c.id}/${c.device}`)).toEqual(['AE4/mobile', 'AE5/mobile', 'AE6/mobile']);
    expect(pickGroup(1, dir)).toEqual([]);
    expect(lanesFinished(2, dir)).toBe(false);
  });

  test("a result is taken only when it is one; blocked needs a cause the pack can confirm", () => {
    const check: Check = { id: 'AE1', device: 'desktop', attempt: 1, note: '' };
    const written = () => true;
    const error = [{ at: 1, tool: 'generator_setup_page', text: 'Error: seed file failed:\n  page.goto: net::ERR_CONNECTION_REFUSED at http://localhost:3000/' }];
    expect(judge(check, [answer('AE1', 'pass')], [], true, written)).toEqual({ result: { id: 'AE1', device: 'desktop', status: 'pass', observed: 'seen', test: 'tests/AE1.spec.ts' } });
    expect(judge(check, [], [], true, written)).toEqual({ retry: 'The tester did not check it.' });
    expect(judge(check, [answer('AE1', 'pass'), answer('AE1', 'fail')], [], true, written)).toEqual({ retry: 'The tester reported it more than once.' });
    expect(judge(check, [answer('AE1', 'fail', { observed: ' ' })], [], true, written)).toMatchObject({ retry: expect.stringContaining('without what the tester saw') });
    // Blocked for time, or for a second user the lane has, goes back.
    const excuse = answer('AE1', 'blocked', { blocked_by: 'tool', evidence: 'Not enough time to set up shared data' });
    expect(judge(check, [excuse], error, true, written)).toMatchObject({ retry: expect.stringContaining('no error answer of the browser tool') });
    expect(judge(check, [answer('AE1', 'blocked', { blocked_by: 'no-second-user' })], [], true, written)).toMatchObject({ retry: expect.stringContaining('this lane has one') });
    // A failed check, wait or test is what the app showed: a fail, however it is quoted.
    for (const tool of ['browser_verify_text_visible', 'browser_wait_for', 'test_run']) {
      const missing = answer('AE1', 'blocked', { blocked_by: 'tool', evidence: 'Text not found: Shared with me' });
      expect(judge(check, [missing], [{ at: 1, tool, text: 'Error: Text not found: Shared with me' }], true, written)).toMatchObject({ retry: expect.stringContaining('that is what the app showed') });
    }
    // The guard's own answer during such a call (a hung tool, a server that stopped) is a block.
    const hung = answer('AE1', 'blocked', { blocked_by: 'tool', evidence: 'the browser tool did not answer within 300 s' });
    expect(judge(check, [hung], [{ at: 1, tool: 'browser_wait_for', text: 'Error: the browser tool did not answer within 300 s, so this step failed', by: 'guard' }], true, written)).toMatchObject({ result: { status: 'blocked' } });
    // What the tool answered, even reflowed, confirms it; so does a second user the lane lacks, or a kind of file.
    const quoted = answer('AE1', 'blocked', { blocked_by: 'tool', evidence: 'page.goto: net::ERR_CONNECTION_REFUSED   at http://localhost:3000/' });
    expect(judge(check, [quoted], error, true, written)).toMatchObject({ result: { status: 'blocked', test: '' } });
    expect(judge(check, [answer('AE1', 'blocked', { blocked_by: 'no-second-user' })], [], false, written)).toMatchObject({ result: { status: 'blocked' } });
    expect(judge(check, [answer('AE1', 'blocked', { blocked_by: 'no-such-file', evidence: 'a scanned PDF' })], [], true, written)).toMatchObject({ result: { status: 'blocked' } });
    // A pass or fail without its test is tried again; on the last attempt it is taken as it is.
    expect(judge(check, [answer('AE1', 'pass')], [], true, () => false)).toMatchObject({ retry: expect.stringContaining('was not written') });
    expect(judge({ ...check, attempt: MAX_ATTEMPTS }, [answer('AE1', 'pass')], [], true, () => false)).toEqual({ result: { id: 'AE1', device: 'desktop', status: 'pass', observed: 'seen', test: '' } });
  });

  test('a check without a result goes back to its lane with why, and after the last attempt stands as unchecked', () => {
    const dir = qa();
    planLanes(['AE1', 'AE2'], ['desktop'], 1, dir);
    pickGroup(1, dir, 1000);
    writeFileSync(join(dir, 'tests', 'AE1.spec.ts'), 'test');
    // Errors of an earlier session do not count.
    writeFileSync(join(dir, 'lanes', '1', 'tool-errors.jsonl'), `${JSON.stringify({ at: 500, tool: 'browser_navigate', text: 'Error: page crashed while loading' })}\n`);
    recordLane(1, { results: [answer('AE1', 'pass'), answer('AE2', 'blocked', { blocked_by: 'tool', evidence: 'page crashed while loading' })], summary: 'one' }, false, dir);
    expect(lane(dir, 1, 'results.json')).toEqual([{ id: 'AE1', device: 'desktop', status: 'pass', observed: 'seen', test: 'tests/AE1.spec.ts', lane: 1, attempt: 1 }]);
    expect(lane(dir, 1, 'queue.json')).toEqual([{ id: 'AE2', device: 'desktop', attempt: 2, note: expect.stringContaining('page crashed while loading') }]);
    expect(lanesFinished(1, dir)).toBe(false);
    for (const attempt of [2, 3]) {
      expect(pickGroup(1, dir)).toEqual([expect.objectContaining({ id: 'AE2', attempt })]);
      recordLane(1, null, false, dir);
    }
    expect(lanesFinished(1, dir)).toBe(true);
    expect(lane(dir, 1, 'results.json')[1]).toEqual({ id: 'AE2', device: 'desktop', status: 'blocked', observed: `Not checked: after ${MAX_ATTEMPTS} sessions QA had no result it could take. The last: The tester stopped without an answer.`, test: '', lane: 1 });
    expect(readFileSync(join(dir, 'lanes', '1', 'summary.md'), 'utf8')).toBe('one\n\n');
  });

  test('a result seen while an app was down is checked again, and stands when no later session gives one', () => {
    const dir = qa();
    planLanes(['AE1'], ['desktop'], 1, dir);
    writeFileSync(join(dir, 'tests', 'AE1.spec.ts'), 'test');
    pickGroup(1, dir);
    recordLane(1, { results: [answer('AE1', 'fail', { observed: 'Error 502' })], summary: '' }, false, dir, 'shop');
    expect(lane(dir, 1, 'queue.json')).toEqual([expect.objectContaining({ attempt: 2, seen: expect.objectContaining({ status: 'fail', observed: 'Error 502' }) })]);
    pickGroup(1, dir);
    recordLane(1, null, false, dir);
    pickGroup(1, dir);
    recordLane(1, null, false, dir);
    expect(lane(dir, 1, 'results.json')).toEqual([expect.objectContaining({ status: 'fail', test: 'tests/AE1.spec.ts', observed: 'Error 502 (Seen while the app stopped during that session, and no later one gave a result: The tester stopped without an answer.)' })]);
    // On the last attempt, a session with the app down gives its result, said so.
    planLanes(['AE1'], ['desktop'], 1, dir);
    for (const attempt of [1, 2, 3]) {
      expect(pickGroup(1, dir)).toEqual([expect.objectContaining({ attempt })]);
      recordLane(1, { results: [answer('AE1', 'fail', { observed: 'crash' })], summary: '' }, false, dir, 'shop');
    }
    expect(lane(dir, 1, 'results.json')).toEqual([expect.objectContaining({ status: 'fail', observed: 'crash (Seen while the app (shop) stopped during this session.)' })]);
  });

  test('a later block, with the app down or up, hides no fail seen while it was down; a fail whose test was not written is kept too', () => {
    const dir = qa();
    const refused = answer('AE1', 'blocked', { blocked_by: 'tool', evidence: 'net::ERR_CONNECTION_REFUSED at http://localhost:3000/' });
    const logRefusal = () => writeFileSync(join(dir, 'lanes', '1', 'tool-errors.jsonl'), `${JSON.stringify({ at: Date.now(), tool: 'browser_navigate', text: 'Error: net::ERR_CONNECTION_REFUSED at http://localhost:3000/' })}\n`);
    planLanes(['AE1'], ['desktop'], 1, dir);
    // The test is not written: still kept, without a test.
    pickGroup(1, dir);
    recordLane(1, { results: [answer('AE1', 'fail', { observed: 'Error 502' })], summary: '' }, false, dir, 'shop');
    expect(lane(dir, 1, 'queue.json')[0].seen).toEqual({ id: 'AE1', device: 'desktop', status: 'fail', observed: 'Error 502', test: '' });
    pickGroup(1, dir, 0);
    logRefusal();
    recordLane(1, { results: [refused], summary: '' }, false, dir, 'shop');
    expect(lane(dir, 1, 'queue.json')[0]).toMatchObject({ attempt: 3, seen: { status: 'fail', observed: 'Error 502' } });
    pickGroup(1, dir, 0);
    logRefusal();
    recordLane(1, { results: [refused], summary: '' }, false, dir);
    expect(lane(dir, 1, 'results.json')).toEqual([expect.objectContaining({ status: 'fail', observed: expect.stringContaining('Error 502 (Seen while the app stopped during that session; a later one was blocked: ') })]);
    // A fail with its test is not replaced by one whose test was not written.
    planLanes(['AE1'], ['desktop'], 1, dir);
    writeFileSync(join(dir, 'tests', 'AE1.spec.ts'), 'test');
    pickGroup(1, dir);
    recordLane(1, { results: [answer('AE1', 'fail', { observed: 'first' })], summary: '' }, false, dir, 'shop');
    pickGroup(1, dir);
    recordLane(1, { results: [answer('AE1', 'fail', { observed: 'second', test: '' })], summary: '' }, false, dir, 'shop');
    expect(lane(dir, 1, 'queue.json')[0].seen).toMatchObject({ observed: 'first', test: 'tests/AE1.spec.ts' });
  });

  test("the steps give each lane's tester its group, and take what it answered from the run's record", () => {
    const artifacts = join(scratch(), 'artifacts');
    const dir = join(artifacts, 'qa');
    mkdirSync(join(dir, 'tests'), { recursive: true });
    writeFileSync(join(dir, 'scenarios.md'), '## AE1: share a file\n\nShare it with the second user.\n\n## Expected\n\nThe second user sees it.\n\n## AE2: rename\n\nRename it.\n');
    mkdirSync(join(artifacts, 'plan'), { recursive: true });
    writeFileSync(join(artifacts, 'plan', 'scenario-ids.json'), JSON.stringify(['AE1', 'AE2']));
    planLanes(['AE1', 'AE2'], ['desktop'], 2, dir);
    writeFileSync(join(dir, 'lanes', '1', 'accounts.json'), JSON.stringify(['ann@example.com', 'bob@example.com']));
    writeFileSync(join(dir, 'lanes', '2', 'accounts.json'), JSON.stringify(['cat@example.com', 'dan@example.com']));
    const picked = runScript('engineer-qa/scripts/lane-pick.ts', { lanes: '2' }, { artifacts }).output;
    expect(picked).toMatchObject({ finished: false, has1: true, has2: false, has3: false, work2: '', work3: '' });
    expect(picked?.work1).toContain('Project: desktop');
    expect(picked?.work1).toContain('second user: bob@example.com');
    // A heading inside a scenario's steps stays in it.
    expect(picked?.work1).toContain('## AE1: share a file\n\nShare it with the second user.\n\n## Expected\n\nThe second user sees it.');
    expect(picked?.work1).toContain('Its test: `tests/AE2.spec.ts`.');
    expect(picked?.work1).not.toContain('cat@example.com');
    writeFileSync(join(dir, 'tests', 'AE1.spec.ts'), 'test');
    const tester = (iteration: number, output?: unknown) => ({ node_id: 'qa__testers.tester-1', state: output ? 'completed' : 'failed', output, loop_group_path: [{ groupId: 'qa__testers', iteration }] });
    // An earlier round's answer is not this one's: the tester that failed now gave none.
    const listing = outcomes(artifacts, [tester(1, { results: [answer('AE1', 'pass'), answer('AE2', 'pass')], summary: 'old' }), tester(2)]);
    expect(runScript('engineer-qa/scripts/lane-record.ts', { lanes: '2', group: 'testers' }, { artifacts, env: { NODE_OUTCOMES_FILE: listing } }).output).toEqual({ finished: false });
    expect(lane(dir, 1, 'queue.json').map((c: Check) => c.note)).toEqual(['The tester stopped without an answer.', 'The tester stopped without an answer.']);
    // An earlier answer for a check put back is no answer to its next try.
    expect(runScript('engineer-qa/scripts/lane-pick.ts', { lanes: '2' }, { artifacts }).output?.work1).toContain("An earlier tester's answer for it was not taken: The tester stopped without an answer.");
    const now = outcomes(artifacts, [tester(3, { results: [answer('AE1', 'pass'), answer('AE2', 'fail')], summary: 'new' })]);
    writeFileSync(join(dir, 'tests', 'AE2.spec.ts'), 'test');
    expect(runScript('engineer-qa/scripts/lane-record.ts', { lanes: '2', group: 'testers' }, { artifacts, env: { NODE_OUTCOMES_FILE: now } }).output).toEqual({ finished: true });
    expect(lane(dir, 1, 'results.json').map((r: { id: string; status: string; test: string }) => `${r.id} ${r.status} ${r.test}`)).toEqual(['AE1 pass tests/AE1.spec.ts', 'AE2 fail tests/AE2.spec.ts']);
  });

  test('after a tester failed and ended the first loop, the second takes the groups in hand and goes on', () => {
    const artifacts = join(scratch(), 'artifacts');
    const dir = join(artifacts, 'qa');
    mkdirSync(join(dir, 'tests'), { recursive: true });
    writeFileSync(join(dir, 'scenarios.md'), '## AE1: a\n\nA.\n\n## AE2: b\n\nB.\n\n## AE3: c\n\nC.\n\n## AE4: d\n\nD.\n');
    planLanes(['AE1', 'AE2', 'AE3', 'AE4'], ['desktop'], 2, dir);
    for (const n of [1, 2]) writeFileSync(join(dir, 'lanes', String(n), 'accounts.json'), '[]');
    // The first loop picked AE1-AE3 for lane 1 and AE4 for lane 2; lane 1's tester answered, lane 2's failed, and no record step ran.
    runScript('engineer-qa/scripts/lane-pick.ts', { lanes: '2' }, { artifacts });
    for (const id of ['AE1', 'AE2', 'AE3']) writeFileSync(join(dir, 'tests', `${id}.spec.ts`), 'test');
    const first = { results: ['AE1', 'AE2', 'AE3'].map(id => answer(id, 'pass')), summary: 'lane one' };
    const listing = outcomes(artifacts, [
      { node_id: 'qa__testers.tester-1', state: 'completed', output: first, loop_group_path: [{ groupId: 'qa__testers', iteration: 1 }] },
      { node_id: 'qa__testers.tester-2', state: 'failed', loop_group_path: [{ groupId: 'qa__testers', iteration: 1 }] },
    ]);
    const resumed = runScript('engineer-qa/scripts/lane-pick.ts', { lanes: '2' }, { artifacts, env: { NODE_OUTCOMES_FILE: listing } }).output;
    expect(lane(dir, 1, 'results.json').map((r: { id: string }) => r.id)).toEqual(['AE1', 'AE2', 'AE3']);
    expect(resumed).toMatchObject({ finished: false, has1: false, has2: true });
    expect(resumed?.work2).toContain("An earlier tester's answer for it was not taken: The tester stopped without an answer.");
    // The second loop's record step reads its own testers.
    writeFileSync(join(dir, 'tests', 'AE4.spec.ts'), 'test');
    const again = outcomes(artifacts, [{ node_id: 'qa__testers-resumed.tester-2', state: 'completed', output: { results: [answer('AE4', 'fail')], summary: '' }, loop_group_path: [{ groupId: 'qa__testers-resumed', iteration: 1 }] }]);
    expect(runScript('engineer-qa/scripts/lane-record.ts', { lanes: '2', group: 'testers-resumed' }, { artifacts, env: { NODE_OUTCOMES_FILE: again } }).output).toEqual({ finished: true });
    expect(lane(dir, 2, 'results.json')).toEqual([expect.objectContaining({ id: 'AE4', status: 'fail' })]);
  });
});

describe("the tester's path, walked before a run", () => {
  // Playwright's own test MCP server where this machine has it, with a real app and browser; else the stand-in.
  const installed = Bun.which('playwright-mcp');
  const real = installed ? [join(dirname(realpathSync(installed)), 'node_modules', 'playwright')].find(dir => existsSync(join(dir, 'cli.js'))) : undefined;
  /** An app that signs in by a link, `/sign-in?user=<name>`, and shows who is signed in. */
  const app = `bun -e 'Bun.serve({ port: Number(process.env.PORT), fetch: r => { const u = new URL(r.url); if (u.pathname === "/sign-in") return new Response("", { status: 302, headers: { location: "/", "set-cookie": "user=" + u.searchParams.get("user") + "; Path=/" } }); const user = (r.headers.get("cookie") ?? "").match(/user=([^;]*)/)?.[1] ?? "guest"; return new Response("<h1>Signed in as " + user + "</h1>", { headers: { "content-type": "text/html" } }); } })'`;
  const login = "await page.goto('/sign-in?user=' + (process.env.EW_QA_USER || 'qa'));\nawait expect(page.getByRole('heading')).not.toHaveText('Signed in as guest');";
  function walk(playwright: string, settings: Partial<Settings> = {}, fixture = true) {
    const dir = scratch();
    execFileSync('git', ['init', '-q'], { cwd: dir });
    execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-q', '--allow-empty', '-m', 'base'], { cwd: dir });
    writeFileSync(join(dir, 'bill.csv'), 'item,amount\n');
    const here = process.cwd();
    const artifacts = process.env.ARTIFACTS_DIR;
    process.chdir(dir);
    process.env.ARTIFACTS_DIR = join(dir, 'artifacts');
    const all: Settings = { apps: '', command: app, ready_path: '/', seed: '', base: 'HEAD', login, users: '', ...settings };
    const project = join(dir, 'artifacts', 'qa-runtime', 'tester-check');
    const done = testerPathProblem(all, playwright, fixture ? join(dir, 'bill.csv') : undefined, project, join(PACK, '.shared', 'qa-tool-guard.ts'));
    return done.finally(() => {
      process.chdir(here);
      process.env.ARTIFACTS_DIR = artifacts;
    }).then(problem => ({ problem, dir, project }));
  }
  test.skipIf(!real)("Playwright: a recorded test has the second user's page and a slow network", async () => {
    const dir = scratch();
    // In a process of its own: the sign-in and the replay below wait for their runner synchronously.
    const appFile = join(dir, 'app.ts');
    writeFileSync(appFile, `const big = 'x'.repeat(400 * 1024);
const server = Bun.serve({ port: 0, fetch: request => {
  const url = new URL(request.url);
  if (url.pathname === '/sign-in') return new Response('', { status: 302, headers: { location: '/', 'set-cookie': 'user=' + url.searchParams.get('user') + '; Path=/' } });
  if (url.pathname === '/big') return new Response(big);
  const user = (request.headers.get('cookie') ?? '').match(/user=([^;]*)/)?.[1] ?? 'guest';
  return new Response('<h1>Signed in as ' + user + '</h1>', { headers: { 'content-type': 'text/html' } });
} });
console.log(server.port);
`);
    const appProcess = Bun.spawn([process.execPath, appFile], { stdout: 'pipe' });
    const { value } = await appProcess.stdout.getReader().read();
    const port = Number(new TextDecoder().decode(value).trim());
    const artifacts = process.env.ARTIFACTS_DIR;
    process.env.ARTIFACTS_DIR = dir;
    try {
      writeTestProject([{ name: 'app', url: `http://localhost:${port}` }], false, login, String(real), true);
      const { error, lanes: [sessions] } = signIn(login, 'ann, bob');
      expect(error).toBe('');
      const timed = (slow: boolean) => `import { test, expect } from 'ew-qa';
${slow ? 'test.use({ slowNetwork: true });' : ''}
test('two users', async ({ page, secondPage }) => {
  await page.goto('/');
  await expect(page.getByRole('heading')).toHaveText('Signed in as ann');
  await secondPage.goto('/');
  await expect(secondPage.getByRole('heading')).toHaveText('Signed in as bob');
  // The page itself loads at full speed; its data waits.
  const started = Date.now();
  await page.goto('/big');
  expect(Date.now() - started).toBeLessThan(1500);
  for (const each of [page, secondPage]) {
    const asked = Date.now();
    await each.evaluate(() => fetch('/big').then(response => response.text()));
    expect(Date.now() - asked)${slow ? '.toBeGreaterThan(1500)' : '.toBeLessThan(1500)'};
  }
});
`;
      writeFileSync(join(dir, 'qa', 'tests', 'slow.spec.ts'), timed(true));
      writeFileSync(join(dir, 'qa', 'tests', 'fast.spec.ts'), timed(false));
      const { results } = await runTests(['tests/slow.spec.ts', 'tests/fast.spec.ts'], false, 'results', login, sessions);
      expect(results.map(r => [r.file, r.status, r.error])).toEqual([['tests/fast.spec.ts', 'passed', ''], ['tests/slow.spec.ts', 'passed', '']]);
    } finally {
      process.env.ARTIFACTS_DIR = artifacts;
      appProcess.kill();
    }
  }, 120_000);
  test.skipIf(!real)('Playwright: two users sign in, a file goes in, a test is written and replays', async () => {
    const { problem, project } = await walk(String(real), { users: 'ann, bob' });
    expect(problem).toBeUndefined();
    expect(readFileSync(join(project, 'tests', 'ew-tester-check.spec.ts'), 'utf8')).toContain('secondPage');
  }, 180_000);
  test.skipIf(!real)("Playwright: a modal dialog, or a body of no height, on the app's start page does not stop the check", async () => {
    const modal = `bun -e 'Bun.serve({ port: Number(process.env.PORT), fetch: () => new Response("<style>body{margin:0;height:0}</style><h1>Bills</h1><dialog id=d>Accept cookies</dialog><script>d.showModal()</script>", { headers: { "content-type": "text/html" } }) })'`;
    expect((await walk(String(real), { command: modal, login: '' })).problem).toBeUndefined();
  }, 180_000);
});

/** An MCP client of the tester's browser tool over stdio, which gives its workspace when asked. */
type Reply = { result?: { content?: { text?: string }[]; isError?: boolean; tools?: { name: string }[] } };
function mcpClient(command: string[], root: string) {
  const child = spawn(command[0], command.slice(1), { stdio: ['pipe', 'pipe', 'ignore'] });
  const waiting = new Map<number, (reply: Reply) => void>();
  let buffer = '';
  let next = 0;
  const send = (message: object) => child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`);
  child.stdout.setEncoding('utf8');
  child.stdout.on('data', (chunk: string) => {
    buffer += chunk;
    for (let end = buffer.indexOf('\n'); end >= 0; end = buffer.indexOf('\n')) {
      const message = JSON.parse(buffer.slice(0, end));
      buffer = buffer.slice(end + 1);
      if (message.method === 'roots/list') send({ id: message.id, result: { roots: [{ uri: pathToFileURL(root).href }] } });
      else waiting.get(message.id)?.(message);
    }
  });
  const request = (method: string, params: object) => {
    next += 1;
    const id = next;
    const reply = new Promise<Reply>(resolve => waiting.set(id, resolve));
    send({ id, method, params });
    return reply;
  };
  const call = async (name: string, args: object) => {
    const reply = await request('tools/call', { name, arguments: { intent: 'check', ...args } });
    return { error: Boolean(reply.result?.isError), text: (reply.result?.content ?? []).map(part => part.text ?? '').join('\n') };
  };
  const list = async () => {
    const reply = await request('tools/list', {});
    return (reply.result?.tools ?? []).map(tool => tool.name);
  };
  const open = async () => {
    await request('initialize', { protocolVersion: '2025-06-18', capabilities: { roots: {} }, clientInfo: { name: 'test', version: '1' } });
    send({ method: 'notifications/initialized' });
  };
  const exited = new Promise(resolve => child.on('exit', resolve));
  /** Cancels the last request sent, as a client that gave up on it does. */
  const cancel = () => send({ method: 'notifications/cancelled', params: { requestId: next } });
  return { open, call, list, cancel, close: () => { child.stdin.end(); return exited; } };
}

describe('an app that stops during QA', () => {
  /** A lane with AE1-AE3 in hand and AE4 queued, whose app ran on a port nothing answers now. */
  async function stoppedApp(start: string, step = 'lane-record') {
    const dir = scratch();
    const artifacts = join(dir, 'artifacts');
    const qa = join(artifacts, 'qa');
    mkdirSync(join(qa, 'tests'), { recursive: true });
    planLanes(['AE1', 'AE2', 'AE3', 'AE4'], ['desktop'], 1, qa);
    pickGroup(1, qa);
    writeFileSync(join(qa, 'lanes', '1', 'accounts.json'), '[]');
    for (const id of ['AE1', 'AE2']) writeFileSync(join(qa, 'tests', `${id}.spec.ts`), 'test');
    const gone = Bun.serve({ port: 0, fetch: () => new Response('ok') });
    const url = `http://localhost:${gone.port}`;
    gone.stop(true);
    writeJson(join(artifacts, 'qa-runtime', 'apps.json'), [{ name: 'shop', url, ready: '/' }]);
    writeJson(join(artifacts, 'qa-runtime', 'settings.json'), { apps: `- name: shop\n  paths: [apps/shop/]\n  start: ${start}\n`, command: '', ready_path: '/', seed: '', base: 'HEAD', login: '', users: '' });
    const bin = join(dir, 'bin');
    fakePlaywright(bin);
    const answer = { results: [{ id: 'AE1', status: 'pass' }, { id: 'AE2', status: 'fail' }, { id: 'AE3', status: 'blocked', blocked_by: 'tool', evidence: 'net::ERR_CONNECTION_REFUSED' }].map(r => ({ device: 'desktop', observed: 'seen', test: `tests/${r.id}.spec.ts`, blocked_by: '', evidence: '', ...r })), summary: '' };
    const listing = outcomes(artifacts, [{ node_id: 'qa__testers.tester-1', state: 'completed', output: answer, loop_group_path: [{ groupId: 'qa__testers', iteration: 1 }] }]);
    const env = { PATH: `${bin}:${process.env.PATH}`, NODE_OUTCOMES_FILE: listing };
    // After a tester failed, the second loop's pick takes the group in hand the same way.
    const recorded = runScript(`engineer-qa/scripts/${step}.ts`, { lanes: '1', group: 'testers' }, { artifacts, cwd: dir, env });
    const lane = (file: string) => JSON.parse(readFileSync(join(qa, 'lanes', '1', file), 'utf8'));
    const answers = await fetch(url).then(r => r.text(), () => 'nothing');
    runScript('engineer-qa/scripts/stop.ts', {}, { artifacts, cwd: dir, env });
    return { recorded, answers, results: lane('results.json'), queue: lane('queue.json'), current: lane('current.json') };
  }

  test('is started again on its port, and what the tester saw on it, but a pass, is checked again', async () => {
    const server = `node -e "require('http').createServer((q, r) => r.end('back')).listen(process.env.PORT)"`;
    const { recorded, answers, results, queue } = await stoppedApp(server);
    expect(recorded.output).toEqual({ finished: false });
    expect(answers).toBe('back');
    expect(results.map((r: { id: string; status: string }) => `${r.id} ${r.status}`)).toEqual(['AE1 pass']);
    expect(queue.map((c: Check) => `${c.id} ${c.attempt}`)).toEqual(['AE4 1', 'AE2 2', 'AE3 2']);
    expect(queue[1]).toMatchObject({ note: 'The app (shop) stopped during that session and was started again: check it again.', seen: { status: 'fail', observed: 'seen' } });
  }, 60_000);

  test("after a tester failed, the second loop's pick does the same before it gives out the next group", async () => {
    const server = `node -e "require('http').createServer((q, r) => r.end('back')).listen(process.env.PORT)"`;
    const { recorded, answers, results, current } = await stoppedApp(server, 'lane-pick');
    expect(answers).toBe('back');
    expect(results.map((r: { id: string; status: string }) => `${r.id} ${r.status}`)).toEqual(['AE1 pass']);
    expect(current.checks.map((c: Check) => c.id)).toEqual(['AE4', 'AE2', 'AE3']);
    expect(recorded.output?.work1).toContain('The app (shop) stopped during that session and was started again');
  }, 60_000);

  test('that does not start again leaves the checks not done as not checked, with why', async () => {
    const { recorded, results, queue } = await stoppedApp('echo emulator crashed; exit 1');
    expect(recorded.output).toEqual({ finished: true });
    expect(queue).toEqual([]);
    // What the tester saw during that session stands, with what happened: the change may have stopped the app.
    expect(results.map((r: { id: string; status: string }) => `${r.id} ${r.status}`)).toEqual(['AE1 pass', 'AE4 blocked', 'AE2 fail', 'AE3 blocked']);
    expect(results[1].observed).toStartWith('Not checked: the app (shop) stopped during QA and did not start again: ');
    expect(results[1].observed).toContain('emulator crashed');
    expect(results[2]).toMatchObject({ test: 'tests/AE2.spec.ts', observed: expect.stringMatching(/^seen \(Seen while the app \(shop\) stopped during QA and did not start again: .*emulator crashed/s) });
  }, 60_000);
});

describe('passing tests replayed on freshly started apps', () => {
  const installed = Bun.which('playwright-mcp');
  const real = installed ? [join(dirname(realpathSync(installed)), 'node_modules', 'playwright')].find(dir => existsSync(join(dir, 'cli.js'))) : undefined;

  test.skipIf(!real)('a pass whose test relies on what the tester made by hand goes back to its lane, on a running app; one that makes its own data is kept', async () => {
    const dir = scratch();
    const artifacts = join(dir, 'artifacts');
    const qa = join(artifacts, 'qa');
    // An app whose folders live in memory: a start begins with none, as a reset emulator does.
    const app = join(dir, 'app.ts');
    writeFileSync(app, `const folders: string[] = [];
Bun.serve({ port: Number(process.env.PORT), fetch: request => {
  const url = new URL(request.url);
  if (url.pathname === '/make') folders.push(url.searchParams.get('name') ?? '');
  if (url.pathname === '/crash') setTimeout(() => process.exit(1), 50);
  return new Response('<ul>' + folders.map(f => '<li>' + f + '</li>').join('') + '</ul>', { headers: { 'content-type': 'text/html' } });
} });
`);
    const free = Bun.serve({ port: 0, fetch: () => new Response('') });
    const url = `http://localhost:${free.port}`;
    free.stop(true);
    const previous = process.env.ARTIFACTS_DIR;
    process.env.ARTIFACTS_DIR = artifacts;
    try {
      mkdirSync(join(qa, 'tests'), { recursive: true });
      writeJson(join(artifacts, 'qa-runtime', 'apps.json'), [{ name: 'notes', url, ready: '/' }]);
      writeJson(join(artifacts, 'qa-runtime', 'settings.json'), { apps: `- name: notes\n  paths: [app.ts]\n  start: ${process.execPath} ${app}\n`, command: '', ready_path: '/', seed: '', base: 'HEAD', login: '', users: '' });
      writeTestProject([{ name: 'notes', url }], false, '', String(real));
      const spec = (body: string) => `import { test, expect } from 'ew-qa';\ntest('t', async ({ page }) => {\n${body}\n});\n`;
      writeFileSync(join(qa, 'tests', 'AE2.spec.ts'), spec("  await page.goto('/crash');\n  await expect(page.getByText('Board')).toBeVisible({ timeout: 2000 });"));
      writeFileSync(join(qa, 'tests', 'AE1.spec.ts'), spec("  await page.goto('/make?name=AE1 Notes');\n  await expect(page.getByText('AE1 Notes')).toBeVisible();"));
      planLanes(['AE1', 'AE2'], ['desktop'], 1, qa);
      pickGroup(1, qa);
      writeFileSync(join(qa, 'lanes', '1', 'accounts.json'), '[]');
      const pass = (id: string): Answer => ({ id, device: 'desktop', status: 'pass', observed: 'seen', test: `tests/${id}.spec.ts`, blocked_by: '', evidence: '' });
      await recordSessions(1, () => ({ results: [pass('AE1'), pass('AE2')], summary: '' }), join(PACK, '.shared', 'qa-tool-guard.ts'), qa);
      const lane = (file: string) => JSON.parse(readFileSync(join(qa, 'lanes', '1', file), 'utf8'));
      expect(lane('results.json')).toEqual([expect.objectContaining({ id: 'AE1', status: 'pass', test: 'tests/AE1.spec.ts', fresh: true })]);
      expect(lane('queue.json')).toEqual([expect.objectContaining({ id: 'AE2', attempt: 2, note: expect.stringContaining('failed when replayed on the apps started again after the seed') })]);
      // The replay of AE2 stopped the app; the tester the check goes back to gets it running again.
      expect(await fetch(url).then(r => r.ok, () => false)).toBe(true);
      // On the last attempt the pass stands without its test, with why.
      pickGroup(1, qa);
      writeFileSync(join(qa, 'lanes', '1', 'current.json'), JSON.stringify({ checks: [{ id: 'AE2', device: 'desktop', attempt: MAX_ATTEMPTS, note: '' }], started: 0 }));
      await recordSessions(1, () => ({ results: [pass('AE2')], summary: '' }), join(PACK, '.shared', 'qa-tool-guard.ts'), qa);
      expect(lane('queue.json')).toEqual([]);
      expect(lane('results.json')).toEqual([
        expect.objectContaining({ id: 'AE1', fresh: true }),
        expect.objectContaining({ id: 'AE2', status: 'pass', test: '', observed: expect.stringContaining('failed when replayed on the apps started again, so it is not kept') }),
      ]);
    } finally {
      stopApp();
      process.env.ARTIFACTS_DIR = previous;
    }
  }, 180_000);
});

describe("the tester's browser tool has a limit per call", () => {
  const guard = join(PACK, '.shared', 'qa-tool-guard.ts');
  test('a call over the limit is an error the tester reads, and the next call gets a server started again', async () => {
    const dir = scratch();
    const bin = join(dir, 'bin');
    fakePlaywright(bin);
    // The client offers its own working folder; the guard gives the server the QA project instead.
    const log = join(dir, 'tool-errors.jsonl');
    const client = mcpClient([process.execPath, guard, '1000', dir, log, 'node', join(bin, 'node_modules', 'playwright', 'cli.js'), 'run-test-mcp-server'], scratch());
    await client.open();
    const first = await client.call('browser_click', { target: 'button' });
    expect(first.error).toBe(false);
    const started = Date.now();
    const hung = await client.call('browser_click', { target: 'hang' });
    expect(Date.now() - started).toBeLessThan(5000);
    expect(hung).toMatchObject({ error: true, text: expect.stringContaining('did not answer within 1 s') });
    // Every error answer the tester got is logged, with its tool; an answer that is no error is not.
    const logged = () => readFileSync(log, 'utf8').split('\n').filter(Boolean).map(line => JSON.parse(line));
    expect(logged()).toEqual([{ at: expect.any(Number), tool: 'browser_click', text: hung.text, by: 'guard' }]);
    // Another server, given the tester's handshake: it asks for the workspace and takes files from it.
    const again = await client.call('browser_click', { target: 'button' });
    expect(again.error).toBe(false);
    expect(again.text).not.toBe(first.text);
    writeFileSync(join(dir, 'in.pdf'), 'pdf');
    expect(await client.call('browser_file_upload', { paths: [join(dir, 'in.pdf')] })).toEqual({ error: false, text: 'uploaded' });
    const missing = await client.call('generator_setup_page', { plan: 'p', seedFile: 'tests/none.spec.ts' });
    expect(missing).toEqual({ error: true, text: 'Error: seed file not found: tests/none.spec.ts' });
    expect(logged().at(-1)).toEqual({ at: expect.any(Number), tool: 'generator_setup_page', text: missing.text });
    expect(logged()).toHaveLength(2);
    // A call the tester cancels holds no limit: the server it moved on with is not ended.
    const given = client.call('browser_click', { target: 'hang' });
    client.cancel();
    await Bun.sleep(1500);
    expect((await client.call('browser_click', { target: 'button' })).text).toBe(again.text);
    void given;
    await client.close();
  }, 30_000);

  test("the guard's code for a tool is built from its numbers and names only", () => {
    expect(ownCode('browser_navigate_forward')).toBe('async (page) => { await page.goForward(); }');
    expect(ownCode('browser_mouse_click_xy', { x: 5, y: 6, clickCount: 2 })).toBe("async (page) => { await page.mouse.click(5, 6, { ...{ button: 'left' }, clickCount: 2, delay: 0 }); }");
    expect(ownCode('browser_mouse_drag_xy', { startX: 1, startY: 2, endX: 3, endY: 4 })).toBe('async (page) => { await page.mouse.move(1, 2); await page.mouse.down(); await page.mouse.move(3, 4, { steps: 10 }); await page.mouse.up(); }');
    expect(ownCode('browser_mouse_wheel', { deltaY: 300 })).toBe('async (page) => { await page.mouse.wheel(0, 300); }');
    expect(ownCode('browser_keyup', { key: "a'); x('" })).toBe(`async (page) => { await page.keyboard.up(${JSON.stringify("a'); x('")}); }`);
    expect(() => ownCode('browser_mouse_up', { button: 'left); x(' })).toThrow('button is left, right or middle');
    expect(() => ownCode('browser_keydown', {})).toThrow('key is the name of a key');
    expect(() => ownCode('browser_mouse_move_xy', { x: 1 })).toThrow('not a number');
    expect(ownCode('browser_click', { x: 1 })).toBeUndefined();
  });

  test('the tools the server lists but does not run are run by the guard or hidden, and a bare pause is cut', async () => {
    const dir = scratch();
    const bin = join(dir, 'bin');
    fakePlaywright(bin);
    const log = join(dir, 'tool-errors.jsonl');
    const client = mcpClient([process.execPath, guard, '60000', dir, log, 'node', join(bin, 'node_modules', 'playwright', 'cli.js'), 'run-test-mcp-server'], scratch());
    await client.open();
    expect(await client.list()).toEqual(['browser_click', 'browser_reload', 'browser_mouse_down', 'browser_wait_for', 'browser_run_code_unsafe']);
    expect(await client.call('browser_reload', { intent: undefined })).toEqual({ error: false, text: 'ran async (page) => { await page.reload(); }' });
    expect(await client.call('browser_mouse_down', { button: 'right' })).toEqual({ error: false, text: "ran async (page) => { await page.mouse.down({ button: 'right' }); }" });
    // Only numbers and names go into the code; anything else is the tool's own error.
    const refused = await client.call('browser_mouse_move_xy', { x: '1); process.exit(', y: 2 });
    expect(refused).toEqual({ error: true, text: 'Error: browser_mouse_move_xy: a coordinate or count is not a number.' });
    expect(readFileSync(log, 'utf8').trim().split('\n').map(line => JSON.parse(line))).toEqual([{ at: expect.any(Number), tool: 'browser_mouse_move_xy', text: refused.text }]);
    const pause = await client.call('browser_wait_for', { time: 30 });
    expect(pause).toEqual({ error: false, text: expect.stringContaining('The pause was cut from 30 s to 5 s.') });
    expect(pause.text).toContain('waited {"intent":"check","time":5}');
    // A wait for text keeps its time, as the limit of that wait.
    expect(await client.call('browser_wait_for', { text: 'Saved', time: 30 })).toEqual({ error: false, text: 'waited {"intent":"check","text":"Saved","time":30}' });
    await client.close();
  }, 30_000);

  // Playwright's own test MCP server where this machine has it, with the config the tester gets.
  const installed = Bun.which('playwright-mcp');
  const real = installed ? [join(dirname(realpathSync(installed)), 'node_modules', 'playwright')].find(dir => existsSync(join(dir, 'cli.js'))) : undefined;
  test.skipIf(!real)('Playwright: a click on an element under another fails within seconds', async () => {
    const page = '<button id="under" onclick="document.title=\'clicked\'">Save</button><div style="position:fixed;inset:0;background:#fff"></div>';
    const app = Bun.serve({ port: 0, fetch: () => new Response(page, { headers: { 'content-type': 'text/html' } }) });
    const dir = scratch();
    const artifacts = process.env.ARTIFACTS_DIR;
    process.env.ARTIFACTS_DIR = dir;
    try {
      writeTestProject([{ name: 'app', url: `http://localhost:${app.port}` }], false, '', String(real));
      const client = mcpClient([process.execPath, guard, '300000', join(dir, 'qa'), join(dir, 'errors.jsonl'), 'sh', '-c', 'cd "$1" && shift && exec "$@"', 'sh', join(dir, 'qa'), 'node', join(String(real), 'cli.js'), 'run-test-mcp-server', '--headless', '-c', 'playwright.config.mjs'], dir);
      await client.open();
      expect((await client.call('generator_setup_page', { plan: 'Save.' })).error).toBe(false);
      const started = Date.now();
      const click = await client.call('browser_click', { element: 'Save', target: '#under' });
      expect(Date.now() - started).toBeLessThan(30_000);
      expect(click).toMatchObject({ error: true, text: expect.stringContaining('intercepts pointer events') });
      expect(readFileSync(join(dir, 'errors.jsonl'), 'utf8')).toContain('intercepts pointer events');
      await client.close();
    } finally {
      process.env.ARTIFACTS_DIR = artifacts;
      app.stop(true);
    }
  }, 120_000);
  test.skipIf(!real)('Playwright: reload, forward, the mouse by coordinates and a held key work', async () => {
    const page = '<body style="margin:0"><div id="pad" style="width:300px;height:300px" onmousedown="document.title=\'down\'" onmouseup="document.title+=\' up\'"></div><script>addEventListener("keydown", e => document.title += " " + e.key)</script></body>';
    const app = Bun.serve({ port: 0, fetch: () => new Response(page, { headers: { 'content-type': 'text/html' } }) });
    const dir = scratch();
    const artifacts = process.env.ARTIFACTS_DIR;
    process.env.ARTIFACTS_DIR = dir;
    try {
      writeTestProject([{ name: 'app', url: `http://localhost:${app.port}` }], false, '', String(real));
      const client = mcpClient([process.execPath, guard, '300000', join(dir, 'qa'), join(dir, 'errors.jsonl'), 'sh', '-c', 'cd "$1" && shift && exec "$@"', 'sh', join(dir, 'qa'), 'node', join(String(real), 'cli.js'), 'run-test-mcp-server', '--headless', '-c', 'playwright.config.mjs'], dir);
      await client.open();
      const listed = await client.list();
      expect(listed).toEqual(expect.arrayContaining(['browser_reload', 'browser_navigate_forward', 'browser_mouse_drag_xy', 'browser_keydown']));
      expect(listed).not.toContain('browser_check');
      expect((await client.call('generator_setup_page', { plan: 'Pad.' })).error).toBe(false);
      // The tools' own schemas do not ask for the intent the server's code tool needs.
      for (const [name, args] of [['browser_reload', { intent: undefined }], ['browser_navigate_forward', { intent: undefined }], ['browser_mouse_move_xy', { x: 50, y: 50 }], ['browser_mouse_down', {}], ['browser_mouse_up', {}], ['browser_keydown', { key: 'Shift' }], ['browser_keyup', { key: 'Shift' }]] as const) {
        expect({ name, ...(await client.call(name, args)) }).toMatchObject({ name, error: false });
      }
      expect((await client.call('browser_evaluate', { function: '() => document.title' })).text).toContain('down up Shift');
      await client.close();
    } finally {
      process.env.ARTIFACTS_DIR = artifacts;
      app.stop(true);
    }
  }, 120_000);
});

describe('blind QA start', () => {
  const login = "await page.goto('/login');\nawait page.fill('#email', process.env.QA_EMAIL);\nawait page.fill('#password', process.env.QA_PASSWORD);";
  function start(inputs: Record<string, string>, { env = {}, scenarios = '## AE1: a\n\nsteps\n', ids = ['AE1'], scenarioFiles = [], mobile, playwright = true }: { env?: Record<string, string>; scenarios?: string; ids?: string[]; scenarioFiles?: unknown[]; mobile?: boolean; playwright?: boolean } = {}) {
    const dir = scratch();
    execFileSync('git', ['init', '-q'], { cwd: dir });
    execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-q', '--allow-empty', '-m', 'base'], { cwd: dir });
    const base = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: dir, encoding: 'utf8' }).trim();
    const artifacts = join(dir, 'artifacts');
    mkdirSync(join(artifacts, 'qa'), { recursive: true });
    if (scenarios) writeFileSync(join(artifacts, 'qa', 'scenarios.md'), scenarios);
    mkdirSync(join(artifacts, 'plan'), { recursive: true });
    writeFileSync(join(artifacts, 'plan', 'scenario-ids.json'), JSON.stringify(ids));
    if (mobile !== undefined) writeFileSync(join(artifacts, 'qa', 'mobile'), String(mobile));
    if (scenarioFiles.length) writeFileSync(join(artifacts, 'qa', 'scenario-files.json'), JSON.stringify(scenarioFiles));
    mkdirSync(join(dir, 'fixtures', 'pdf'), { recursive: true });
    writeFileSync(join(dir, 'fixtures', 'pdf', 'one.pdf'), 'pdf');
    const bin = join(dir, 'bin');
    mkdirSync(bin);
    let path = `${bin}:${process.env.PATH}`;
    if (playwright) fakePlaywright(bin);
    else {
      // Only bun, git and the system's own tools: no playwright-mcp.
      for (const tool of ['bun', 'git']) symlinkSync(String(Bun.which(tool)), join(bin, tool));
      path = `${bin}:/usr/bin:/bin`;
    }
    const server = `bun -e 'Bun.serve({ port: Number(process.env.PORT), fetch: () => new Response("ok") })'`;
    const all = { command: server, ready_path: '/', apps: '', devices: 'desktop', login_test: '', users: '', fixtures: '', seed: '', base, ...inputs };
    const result = runScript('engineer-qa/scripts/start.ts', all, { artifacts, cwd: dir, env: { PATH: path, ...env } });
    const stop = () => runScript('engineer-qa/scripts/stop.ts', {}, { artifacts, cwd: dir });
    if (result.output?.problem) stop();
    return { ...result, dir, artifacts, stop };
  }
  test("the tester's browser is Playwright's test MCP server, signed in from a session saved before it starts; no secret reaches it", () => {
    const result = start({ login_test: login }, { env: { QA_EMAIL: 'qa@example.com', QA_PASSWORD: "p'a#ss" } });
    expect(result.output).toMatchObject({ problem: '', projects: 'desktop', login: 'yes', scenarios: '## AE1: a\n\nsteps' });
    const qa = join(result.artifacts, 'qa');
    // The sign-in runs on its own, once; the tester's seed only opens the app.
    expect(readFileSync(join(qa, 'runs.log'), 'utf8')).toBe('sign-in\n');
    expect(readFileSync(join(qa, 'sign-in.spec.ts'), 'utf8')).toContain("  await page.fill('#email', process.env.QA_EMAIL);");
    expect(readFileSync(join(qa, 'tests', 'seed.spec.ts'), 'utf8')).not.toContain('QA_EMAIL');
    const config = readFileSync(join(qa, 'playwright.config.mjs'), 'utf8');
    expect(config).toContain('storageState: process.env.EW_QA_AUTH || undefined');
    expect(config).not.toContain("name: 'mobile'");
    // An action or a page load that never completes fails the step instead of holding the tester.
    expect(config).toContain('actionTimeout: 10000,');
    expect(config).toContain('navigationTimeout: 30000,');
    // One tester: qa_login_test signs in one account, which lanes could not share.
    expect(result.output?.lanes).toBe(1);
    expect(existsSync(join(result.dir, '.ew-qa-mcp-2.json'))).toBe(false);
    const server = JSON.parse(readFileSync(join(result.dir, '.ew-qa-mcp-1.json'), 'utf8')).mcpServers.playwright;
    // Behind the guard that ends a call over its limit.
    expect(server.command).toBe(process.execPath);
    // The guard gives the QA project as the workspace, where the tests and the tester's files are,
    // and logs the lane's error answers.
    expect(server.args.slice(0, 6)).toEqual([join(PACK, '.shared', 'qa-tool-guard.ts'), '300000', qa, join(qa, 'lanes', '1', 'tool-errors.jsonl'), 'sh', '-c']);
    const [cwd, env, ...rest] = server.args.slice(8);
    const auth = rest[4].replace(/^EW_QA_AUTH=/, '');
    expect([cwd, env, ...rest]).toEqual([qa, 'env', '-u', 'QA_EMAIL', '-u', 'QA_PASSWORD', `EW_QA_AUTH=${auth}`, 'EW_QA_AUTH_SECOND=', 'EW_QA_OUT=./tester-results/lane-1', 'node', join(result.dir, 'bin', 'node_modules', 'playwright', 'cli.js'), 'run-test-mcp-server', '--headless', '-c', 'playwright.config.mjs']);
    // The session is outside the artifacts, where neither an upload nor a copy of the run reaches it.
    expect(auth.startsWith(result.artifacts)).toBe(false);
    expect(statSync(join(auth, '..')).mode & 0o777).toBe(0o700);
    expect(JSON.parse(readFileSync(auth, 'utf8')).cookies[0].value).toBe('qa@example.com');
    // What the server runs gets the session and not the secrets it inherits.
    const seen = execFileSync('sh', [...server.args.slice(5, server.args.indexOf('node')), 'sh', '-c', 'printf "%s|%s" "$EW_QA_AUTH" "${QA_EMAIL-unset}"'], { encoding: 'utf8', env: { ...process.env, QA_EMAIL: 'qa@example.com' } });
    expect(seen).toBe(`${auth}|unset`);
    expect(spawnSync('grep', ['-rl', 'qa@example.com', result.artifacts], { encoding: 'utf8' }).stdout).toBe('');
    result.stop();
    expect(existsSync(auth)).toBe(false);
    expect(existsSync(join(result.dir, '.ew-qa-mcp-1.json'))).toBe(false);
  });
  test('a sign-in that fails is the environment, said without its secrets', () => {
    const result = start({ login_test: login }, { env: { QA_EMAIL: 'qa@example.com', QA_PASSWORD: 'hunter22', QA_FAIL_SIGN_IN: '1' } });
    expect(result.output).toMatchObject({ problem: 'environment' });
    expect(String(result.output?.error)).toStartWith('qa_login_test did not sign in (exit 1): the sign-in page rejected [secret] with [secret]');
    expect(existsSync(join(result.dir, '.ew-qa-mcp-1.json'))).toBe(false);
  });
  test('the accounts of qa_users each sign in, through EW_QA_USER, which is no secret; a line of them is a lane of its own', () => {
    const users = "await page.goto('/sign-in?user=' + process.env.EW_QA_USER);";
    const result = start({ login_test: users, users: 'ann@example.com, bob@example.com\ncat@example.com, dan@example.com' }, { scenarios: '## AE1: a\n\ns\n\n## AE2: b\n\ns\n\n## AE3: c\n\ns\n\n## AE4: d\n\ns\n', ids: ['AE1', 'AE2', 'AE3', 'AE4'] });
    expect(result.output).toMatchObject({ problem: '', users: 'a first and a second user', lanes: 2 });
    const qa = join(result.artifacts, 'qa');
    expect(readFileSync(join(qa, 'runs.log'), 'utf8')).toBe('sign-in ann@example.com\nsign-in bob@example.com\nsign-in cat@example.com\nsign-in dan@example.com\n');
    expect(readFileSync(join(qa, 'tests', 'seed-second-user.spec.ts'), 'utf8')).toContain('EW_QA_AUTH_SECOND');
    expect(readFileSync(join(qa, 'tests', 'seed-slow-network.spec.ts'), 'utf8')).toContain('slowNetwork: true');
    // Each lane's tester works with its own accounts, on the checks dealt to it.
    for (const [lane, first, second] of [[1, 'ann', 'bob'], [2, 'cat', 'dan']] as const) {
      const server = JSON.parse(readFileSync(join(result.dir, `.ew-qa-mcp-${lane}.json`), 'utf8')).mcpServers.playwright;
      const env = (name: string) => server.args.find((arg: string) => arg.startsWith(`${name}=`)).slice(name.length + 1);
      expect(JSON.parse(readFileSync(env('EW_QA_AUTH'), 'utf8')).cookies[0].value).toBe(`${first}@example.com`);
      expect(JSON.parse(readFileSync(env('EW_QA_AUTH_SECOND'), 'utf8')).cookies[0].value).toBe(`${second}@example.com`);
      expect(env('EW_QA_OUT')).toBe(`./tester-results/lane-${lane}`);
      expect(JSON.parse(readFileSync(join(qa, 'lanes', String(lane), 'accounts.json'), 'utf8'))).toEqual([`${first}@example.com`, `${second}@example.com`]);
    }
    expect(JSON.parse(readFileSync(join(qa, 'lanes', '2', 'queue.json'), 'utf8')).map((c: { id: string }) => c.id)).toEqual(['AE4']);
    expect(existsSync(join(result.dir, '.ew-qa-mcp-3.json'))).toBe(false);
    result.stop();
    // One account, or none: no second user, and no page of one.
    const one = start({ login_test: users, users: 'qa-owner@example.com' });
    expect(one.output).toMatchObject({ problem: '', users: 'a first user only', lanes: 1 });
    expect(existsSync(join(one.artifacts, 'qa', 'tests', 'seed-second-user.spec.ts'))).toBe(false);
    one.stop();
    for (const [listed, error] of [
      ['a, b, c', 'names 3 accounts on a line'],
      ['a\nb\nc\nd', 'QA runs 3 testers at most'],
      ['a, b\nc', 'the same number of accounts'],
      ['a, b\nb, c', 'names an account twice'],
    ]) expect(start({ login_test: users, users: listed }).output).toMatchObject({ problem: 'not-configured', error: expect.stringContaining(error) });
  });
  test('with no sign-in one guest tester works, as testers without accounts would share the data', () => {
    const result = start({});
    expect(result.output).toMatchObject({ problem: '', login: 'no', lanes: 1 });
    expect(existsSync(join(result.artifacts, 'qa', 'runs.log'))).toBe(false);
    expect(JSON.parse(readFileSync(join(result.dir, '.ew-qa-mcp-1.json'), 'utf8')).mcpServers.playwright.args).toContain('EW_QA_AUTH=');
    expect(existsSync(join(result.dir, '.ew-qa-mcp-2.json'))).toBe(false);
    result.stop();
  });
  test('the tester has copies of the fixture files, made before the seed runs', () => {
    const seeded = join(scratch(), 'seeded');
    const result = start({ fixtures: 'fixtures', seed: `echo seeded > "${seeded}"; echo changed > fixtures/pdf/one.pdf; echo done` });
    // Inside the QA project, the workspace of the tester's browser tool; nothing in the checkout.
    const files = join(result.artifacts, 'qa', 'files');
    expect(result.output).toMatchObject({ problem: '', fixtures: join(files, 'repo', 'fixtures', 'pdf', 'one.pdf') });
    expect(readFileSync(join(files, 'repo', 'fixtures', 'pdf', 'one.pdf'), 'utf8')).toBe('pdf');
    expect(execFileSync('git', ['status', '--porcelain', '--untracked-files=all'], { cwd: result.dir, encoding: 'utf8' }).split('\n').filter(line => line && !line.includes('fixtures/') && !line.includes('bin/') && !line.includes('artifacts/') && !line.includes('.ew-qa-mcp-'))).toEqual([]);
    expect(readFileSync(seeded, 'utf8')).toBe('seeded\n');
    expect(readFileSync(join(result.artifacts, 'qa-runtime', 'seed.log'), 'utf8')).toBe('done\n');
    result.stop();
  });
  test('a phone gets a project of its own only when the settings allow it and the plan has mobile requirements', () => {
    const both = start({ devices: 'desktop, mobile' }, { mobile: true });
    expect(both.output).toMatchObject({ problem: '', projects: 'desktop,mobile' });
    expect(readFileSync(join(both.artifacts, 'qa', 'playwright.config.mjs'), 'utf8')).toContain("name: 'mobile'");
    both.stop();
    for (const [devices, mobile] of [['desktop', true], ['desktop,mobile', false], ['desktop,mobile', undefined]] as const) {
      const one = start({ devices }, { mobile });
      expect(one.output).toMatchObject({ problem: '', projects: 'desktop' });
      one.stop();
    }
    expect(start({ devices: 'tablet' }).output).toMatchObject({ problem: 'not-configured', error: expect.stringContaining('tablet') });
  });
  test('the stop step removes only a secrets folder of its own', async () => {
    const result = start({});
    const elsewhere = scratch();
    writeFileSync(join(elsewhere, 'keep'), 'x');
    writeFileSync(join(result.artifacts, 'qa-runtime', 'private-dir'), elsewhere);
    // The timer that removes the saved sign-in is left running when the stop cannot remove it itself.
    const timer = Number(execFileSync('sh', ['-c', 'setsid sleep 30 >/dev/null 2>&1 & echo $!'], { encoding: 'utf8' }).trim());
    writeFileSync(join(result.artifacts, 'qa-runtime', 'private-timer'), String(timer));
    result.stop();
    await Bun.sleep(300);
    expect(existsSync(join(elsewhere, 'keep'))).toBe(true);
    const alive = () => { try { process.kill(timer, 0); return true; } catch { return false; } };
    expect(alive()).toBe(true);
    process.kill(timer, 'SIGTERM');
  });
  test('the files the scenarios add are files the tester may add, exactly as given, a name never a path', () => {
    const contents = ['item,amount\nPizza;24', '', '## Notes: not a scenario\n```\n'];
    const listed = [
      { scenario: 'AE2', name: 'bad-line.csv', content: contents[0] },
      { scenario: 'AE2', name: '.csv', content: contents[1] },
      { scenario: 'AE5', name: 'notes.md', content: contents[2] },
      { scenario: 'AE5', name: 'notes.md', content: 'second of the same name' },
      { scenario: 'AE5', name: '../../escape.md', content: 'x' },
    ];
    const result = start({}, { scenarios: '## AE2: bad line\n\nsteps\n', scenarioFiles: listed });
    const files = join(result.artifacts, 'qa', 'files', 'scenarios');
    const staged = [join(files, 'AE2', 'bad-line.csv'), join(files, 'AE2', '.csv'), join(files, 'AE5', 'notes.md')];
    expect(String(result.output?.fixtures).split('\n')).toEqual([...staged, '(left out: a second "notes.md" of AE5)', '(left out: "../../escape.md" of AE5, which is not a file name)']);
    expect(staged.map(file => readFileSync(file, 'utf8'))).toEqual(contents);
    result.stop();
  });
  test('no scenario, or no Playwright on this machine, is said and starts nothing', () => {
    const none = start({}, { scenarios: '' });
    expect(none.output).toMatchObject({ problem: 'no-scenarios' });
    // What an adopted earlier run's tester left is not read as this run's.
    const earlier = start({});
    earlier.stop();
    mkdirSync(join(earlier.artifacts, 'qa', 'tests'), { recursive: true });
    writeFileSync(join(earlier.artifacts, 'qa', 'results.json'), '[]');
    rmSync(join(earlier.artifacts, 'qa', 'scenarios.md'));
    expect(runScript('engineer-qa/scripts/start.ts', { command: '', ready_path: '/', apps: '', devices: 'desktop', login_test: '', fixtures: '', seed: '', base: 'HEAD' }, { artifacts: earlier.artifacts, cwd: earlier.dir }).output).toMatchObject({ problem: 'no-scenarios' });
    expect(existsSync(join(earlier.artifacts, 'qa', 'results.json'))).toBe(false);
    expect(existsSync(join(earlier.artifacts, 'qa', 'tests'))).toBe(false);
    const missing = start({}, { playwright: false });
    expect(missing.output).toMatchObject({ problem: 'tool-missing', error: expect.stringContaining('playwright-mcp') });
    expect(existsSync(join(missing.artifacts, 'qa-runtime'))).toBe(false);
  });
  test("a cancelled run's apps, left running, are stopped by the next start in the checkout, which gets their ports", () => {
    const dir = scratch();
    execFileSync('git', ['init', '-q'], { cwd: dir });
    execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-q', '--allow-empty', '-m', 'base'], { cwd: dir });
    const bin = join(dir, 'bin');
    fakePlaywright(bin);
    const probe = Bun.serve({ port: 0, fetch: () => new Response('') });
    const fixed = probe.port;
    probe.stop(true);
    // An emulator on a port of its own, as Firebase's are: a second copy cannot start beside the first.
    const app = `bun -e 'Bun.serve({ port: ${fixed}, fetch: () => new Response("emulator") }); Bun.serve({ port: Number(process.env.PORT), fetch: () => new Response("ok") })'`;
    const inputs = { command: app, ready_path: '/', apps: '', devices: 'desktop', login_test: '', fixtures: '', seed: '', base: 'HEAD' };
    // The continued run may read the time in another zone than the cancelled one did.
    const run = (name: string, zone = 'UTC') => {
      const artifacts = join(dir, 'runs', name);
      mkdirSync(join(artifacts, 'qa'), { recursive: true });
      writeFileSync(join(artifacts, 'qa', 'scenarios.md'), '## AE1: a\n\nsteps\n');
      return { artifacts, output: runScript('engineer-qa/scripts/start.ts', inputs, { artifacts, cwd: dir, env: { PATH: `${bin}:${process.env.PATH}`, TZ: zone } }).output };
    };
    // The first run is cancelled while its tester works: nothing stops its apps.
    expect(run('cancelled').output).toMatchObject({ problem: '' });
    const next = run('continued', 'Asia/Tokyo');
    expect(next.output).toMatchObject({ problem: '' });
    expect(execFileSync('git', ['status', '--porcelain'], { cwd: dir, encoding: 'utf8' })).not.toContain('.ew-qa-apps');
    runScript('engineer-qa/scripts/stop.ts', {}, { artifacts: next.artifacts, cwd: dir });
    expect(spawnSync('curl', ['-s', `http://localhost:${fixed}/`]).status).not.toBe(0);
  }, 60_000);
  test('an app whose command fails is said at once, with its log', () => {
    const started = Date.now();
    const result = start({ command: 'echo port 8005 is taken >&2; exit 3' });
    expect(result.output?.problem).toBe('app-failed');
    expect(String(result.output?.error)).toContain('stopped (exit 3)');
    expect(String(result.output?.error)).toContain('port 8005 is taken');
    expect(Date.now() - started).toBeLessThan(20_000);
  }, 60_000);
  test("a sign-in variable the environment lacks, a missing fixture folder or a failed seed is the environment's fault", () => {
    expect(start({ login_test: login }, { env: { QA_PASSWORD: 'x' } }).output).toMatchObject({ problem: 'environment', error: expect.stringContaining('reads QA_EMAIL,') });
    expect(start({ login_test: `${login}\nprocess.env['QA_TOKEN'];` }, { env: { QA_EMAIL: 'q', QA_PASSWORD: 'p' } }).output).toMatchObject({ problem: 'environment', error: expect.stringContaining('in a form other than process.env.NAME') });
    expect(start({ fixtures: 'nowhere' }).output).toMatchObject({ problem: 'environment', error: expect.stringContaining('nowhere') });
    expect(start({ seed: 'echo no database >&2; exit 3' }).output).toMatchObject({ problem: 'environment', error: expect.stringContaining('no database') });
  });
});

/** A home whose login profile puts a folder of its own first on PATH. */
function profileHome() {
  const home = scratch();
  for (const file of ['.profile', '.bash_profile']) writeFileSync(join(home, file), 'PATH="/from-profile:$PATH"\n');
  return home;
}

describe('project check commands', () => {
  const check = (inputs: Record<string, string>) => {
    const artifacts = join(scratch(), 'artifacts');
    return runScript('.shared/scripts/check-command.ts', { label: 'integration', fallback: '', first: '', ...inputs }, { artifacts }).output;
  };
  test('the fast checks run before the integration checks and must pass too', () => {
    expect(check({ command: 'true', first: 'false' })).toMatchObject({ ran: true, passed: false });
    expect(check({ command: 'true', first: 'true' })).toMatchObject({ ran: true, passed: true });
  });
  test('a fast check that stops on its own error fails the step, followed by other checks or not', () => {
    expect(check({ command: 'true', first: 'set -e; false; echo fast' })).toMatchObject({ ran: true, passed: false });
  });
  test('the same command runs once when it is both', () => {
    const artifacts = join(scratch(), 'artifacts');
    const result = runScript('.shared/scripts/check-command.ts', { label: 'integration', command: '', fallback: 'echo once', first: 'echo once' }, { artifacts }).output;
    expect(readFileSync(String(result?.log), 'utf8').match(/once/g)?.length).toBe(2);
  });
  test('nothing configured passes without running', () => {
    expect(check({ command: '' })).toMatchObject({ ran: false, passed: true });
  });
  test("a check runs in the run's environment: a login profile puts no other program first", () => {
    const artifacts = join(scratch(), 'artifacts');
    const inputs = { label: 'integration', fallback: '', first: '', command: 'case "$PATH" in /from-profile*) exit 1;; esac' };
    expect(runScript('.shared/scripts/check-command.ts', inputs, { artifacts, env: { HOME: profileHome() } }).output).toMatchObject({ ran: true, passed: true });
  });
});

describe('delivery verified against GitHub', () => {
  // A local origin and a fake gh that answers `gh pr view <url>` from files.
  function stack(layers: { branch: string; commits: number }[]) {
    const dir = scratch();
    const origin = join(dir, 'origin.git');
    const work = join(dir, 'work');
    const sh = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
    execFileSync('git', ['init', '-q', '--bare', '-b', 'main', origin]);
    execFileSync('git', ['init', '-q', '-b', 'main', work]);
    sh(work, 'remote', 'add', 'origin', origin);
    sh(work, 'config', 'user.email', 't@t');
    sh(work, 'config', 'user.name', 't');
    sh(work, 'commit', '-q', '--allow-empty', '-m', 'base');
    sh(work, 'push', '-q', 'origin', 'HEAD:main');
    const gh = join(dir, 'bin');
    mkdirSync(gh);
    const prs: { url: string; base: string; head: string }[] = [];
    let base = 'main';
    layers.forEach((layer, i) => {
      sh(work, 'checkout', '-q', '-b', layer.branch);
      for (let c = 0; c < layer.commits; c += 1) sh(work, 'commit', '-q', '--allow-empty', '-m', `${layer.branch} ${c}`);
      sh(work, 'push', '-q', 'origin', layer.branch);
      const url = `https://github.com/o/r/pull/${i + 1}`;
      writeFileSync(join(gh, `${i + 1}.json`), JSON.stringify({ state: 'OPEN', title: `PDF-7: ${layer.branch}`, headRefOid: sh(work, 'rev-parse', 'HEAD'), headRefName: layer.branch, baseRefName: base, statusCheckRollup: [{ __typename: 'CheckRun', name: 'ci', status: 'COMPLETED', conclusion: 'SUCCESS' }] }));
      prs.push({ url, base, head: layer.branch });
      base = layer.branch;
    });
    // `gh pr ready` makes the pull request ready, unless the test left a file that refuses it.
    writeFileSync(join(gh, 'gh'), `#!/usr/bin/env bash\nfile="${gh}/\${3##*/}.json"\nif [ "$2" = ready ]; then [ -e "${gh}/refuse-ready" ] && exit 1; sed -i 's/,"isDraft":true//' "$file"; exit 0; fi\ncat "$file"\n`, { mode: 0o755 });
    const artifacts = join(dir, 'artifacts');
    mkdirSync(join(artifacts, 'ship'), { recursive: true });
    mkdirSync(join(artifacts, 'plan'), { recursive: true });
    writeFileSync(join(artifacts, 'ship', 'prs.json'), JSON.stringify(prs));
    return { work, gh, artifacts, prs, head: sh(work, 'rev-parse', 'HEAD') };
  }
  function deliver(s: ReturnType<typeof stack>, slices: number, fallback = false, checked = s.head, taskKey = '', babysat: Record<string, unknown> = { status: 'ready', residuals: '' }) {
    writeFileSync(join(s.artifacts, 'plan', 'slices.json'), JSON.stringify(Array.from({ length: slices }, (_, i) => ({ name: `s${i}`, units: [`U${i}`] }))));
    return runScript(
      'engineer-ship/scripts/result.ts',
      {
        checked,
        base: 'main',
        stack: 'auto',
        task_key: taskKey,
        published: JSON.stringify({ status: 'published', pr_urls: s.prs.map(p => p.url), single_fallback: fallback, note: '' }),
        babysat: JSON.stringify(babysat),
        evidence: 'null',
      },
      { artifacts: s.artifacts, cwd: s.work, env: { PATH: `${s.gh}:${process.env.PATH}`, BASE_BRANCH: 'main' } },
    ).output;
  }

  test('QA recordings are attached only when that QA round tested the published code', () => {
    const s = stack([{ branch: 'a', commits: 1 }]);
    const qa = join(s.artifacts, 'qa');
    mkdirSync(qa);
    writeFileSync(join(qa, 'scenarios.md'), '## S1: upload\n');
    writeFileSync(join(qa, 'S1.png'), 'first');
    writeFileSync(join(qa, 'tested-tree'), execFileSync('git', ['rev-parse', 'a^{tree}'], { cwd: s.work, encoding: 'utf8' }).trim());
    const git = (...args: string[]) => execFileSync('git', args, { cwd: s.work, encoding: 'utf8' }).trim();
    const evidence = () => runScript('engineer-ship/scripts/evidence.ts', {}, { artifacts: s.artifacts, cwd: s.work, env: { PATH: `${s.gh}:${process.env.PATH}` } }).output;
    expect(evidence()).toEqual({ attached: 1, error: '' });
    writeFileSync(join(s.work, 'fix.txt'), 'fixed after QA');
    git('add', 'fix.txt');
    git('commit', '-q', '-m', 'fix');
    writeFileSync(join(qa, 'S1.png'), 'second');
    expect(evidence()).toEqual({ attached: 0, error: 'The blind QA recordings are of earlier code than the code published, so none were attached.' });
  });
  test('delivery returns the checkout to the run\'s branch, moved up to the published code', () => {
    const s = stack([{ branch: 'a', commits: 1 }, { branch: 'b', commits: 1 }]);
    const git = (...args: string[]) => execFileSync('git', args, { cwd: s.work, encoding: 'utf8' }).trim();
    writeFileSync(join(s.artifacts, 'run-branch'), 'main');
    expect(deliver(s, 2)).toMatchObject({ status: 'ready', moved: false, note: '' });
    expect(git('branch', '--show-current')).toBe('main');
    expect(git('rev-parse', 'main')).toBe(s.head);
    // A run's branch that went elsewhere is not moved: the note says what to do.
    const apart = stack([{ branch: 'a', commits: 1 }]);
    execFileSync('git', ['commit', '-q', '--allow-empty', '-m', 'apart'], { cwd: apart.work });
    execFileSync('git', ['branch', '-f', 'run', 'HEAD'], { cwd: apart.work });
    execFileSync('git', ['reset', '-q', '--hard', 'HEAD~1'], { cwd: apart.work });
    writeFileSync(join(apart.artifacts, 'run-branch'), 'run');
    expect(String(deliver(apart, 0).note)).toContain("the run's branch run could not be moved up to it");
  });
  test('a chained stack with green CI is ready', () => {
    expect(deliver(stack([{ branch: 'a', commits: 1 }, { branch: 'b', commits: 1 }]), 2)).toMatchObject({ status: 'ready', moved: false });
  });
  test('the bot rounds add up across deliveries, for the next babysitter', () => {
    const s = stack([{ branch: 'a', commits: 1 }]);
    deliver(s, 0, false, s.head, '', { status: 'ready', residuals: '', bot_rounds: 2, critical: false });
    deliver(s, 0, false, s.head, '', { status: 'ready', residuals: '', bot_rounds: 1, critical: true });
    expect(JSON.parse(readFileSync(join(s.artifacts, 'ship', 'bot-rounds.json'), 'utf8'))).toEqual({ rounds: 3, critical: true });
  });
  test('a planned stack delivered as one pull request is a delivery problem', () => {
    expect(deliver(stack([{ branch: 'a', commits: 2 }]), 2)).toMatchObject({ status: 'remarks', problem: 'Delivery check: the plan has 2 pull requests, 1 were published.' });
  });
  test('one pull request is accepted for a stack only when GitHub refused stacks', () => {
    expect(deliver(stack([{ branch: 'a', commits: 2 }]), 2, true)).toMatchObject({ status: 'ready' });
  });
  test('a draft pull request is made ready, and one GitHub keeps a draft is a delivery problem', () => {
    const draft = () => {
      const s = stack([{ branch: 'a', commits: 1 }]);
      const file = join(s.gh, '1.json');
      writeFileSync(file, readFileSync(file, 'utf8').replace('"state":"OPEN"', '"state":"OPEN","isDraft":true'));
      return s;
    };
    expect(deliver(draft(), 0)).toMatchObject({ status: 'ready', problem: '' });
    const kept = draft();
    writeFileSync(join(kept.gh, 'refuse-ready'), '');
    expect(deliver(kept, 0)).toMatchObject({ status: 'remarks', problem: 'Delivery check: a is a draft.' });
  });
  test('a draft is left alone when this delivery did not publish', () => {
    const s = stack([{ branch: 'a', commits: 1 }]);
    const file = join(s.gh, '1.json');
    writeFileSync(file, readFileSync(file, 'utf8').replace('"state":"OPEN"', '"state":"OPEN","isDraft":true'));
    writeFileSync(join(s.artifacts, 'plan', 'slices.json'), '[]');
    const output = runScript(
      'engineer-ship/scripts/result.ts',
      { checked: s.head, base: 'main', stack: 'auto', task_key: '', published: JSON.stringify({ status: 'failed', pr_urls: [], single_fallback: false, note: 'push refused' }), babysat: 'null', evidence: 'null' },
      { artifacts: s.artifacts, cwd: s.work, env: { PATH: `${s.gh}:${process.env.PATH}`, BASE_BRANCH: 'main' } },
    ).output;
    expect(output).toMatchObject({ status: 'failed' });
    expect(readFileSync(file, 'utf8')).toContain('"isDraft":true');
  });
  test('a push a gate refused is reported with the gate\'s output, kept under a name of its own', () => {
    const s = stack([{ branch: 'a', commits: 1 }]);
    writeFileSync(join(s.artifacts, 'plan', 'slices.json'), '[]');
    writeFileSync(join(s.artifacts, 'ship', 'refusal.md'), 'src/a.ts:3 comment retells the code');
    writeFileSync(join(s.artifacts, 'run-branch'), 'main');
    const output = runScript(
      'engineer-ship/scripts/result.ts',
      { checked: s.head, base: 'main', stack: 'auto', task_key: '', published: JSON.stringify({ status: 'refused', pr_urls: [], single_fallback: false, note: 'pre-push hook' }), babysat: 'null', evidence: 'null' },
      { artifacts: s.artifacts, cwd: s.work, env: { PATH: `${s.gh}:${process.env.PATH}`, BASE_BRANCH: 'main' } },
    ).output;
    const problem = String(output?.problem);
    expect(output?.status).toBe('refused');
    expect(problem).toMatch(/ship\/refusal-\d+\.md$/);
    expect(readFileSync(problem, 'utf8')).toBe('src/a.ts:3 comment retells the code');
    expect(existsSync(join(s.artifacts, 'ship', 'refusal.md'))).toBe(false);
    // The refused code is on record before anything else can stop the run.
    const tree = execFileSync('git', ['rev-parse', 'HEAD^{tree}'], { cwd: s.work, encoding: 'utf8' }).trim();
    expect(JSON.parse(readFileSync(join(s.artifacts, 'ship', 'refused.json'), 'utf8'))).toEqual([{ tree, state: expect.stringMatching(/^[0-9a-f]{64}$/), refusal: problem }]);
    expect(execFileSync('git', ['branch', '--show-current'], { cwd: s.work, encoding: 'utf8' }).trim()).toBe('main');
  });
  test('a rebuild of the stack that stopped on a conflict is undone, and the refusal still reaches the fix', () => {
    const s = stack([{ branch: 'a', commits: 1 }]);
    writeFileSync(join(s.artifacts, 'plan', 'slices.json'), '[]');
    writeFileSync(join(s.artifacts, 'ship', 'refusal.md'), 'gate output');
    writeFileSync(join(s.artifacts, 'run-branch'), 'main');
    const git = (...args: string[]) => spawnSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', ...args], { cwd: s.work, encoding: 'utf8' });
    git('switch', '-q', '-c', 'side');
    writeFileSync(join(s.work, 'clash.txt'), 'side');
    git('add', 'clash.txt');
    git('commit', '-q', '-m', 'side');
    git('switch', '-q', 'a');
    writeFileSync(join(s.work, 'clash.txt'), 'a');
    git('add', 'clash.txt');
    git('commit', '-q', '-m', 'a clash');
    expect(git('rebase', 'side').status).not.toBe(0);
    const output = runScript(
      'engineer-ship/scripts/result.ts',
      { checked: s.head, base: 'main', stack: 'auto', task_key: '', published: JSON.stringify({ status: 'refused', pr_urls: [], single_fallback: false, note: 'pre-push hook' }), babysat: 'null', evidence: 'null' },
      { artifacts: s.artifacts, cwd: s.work, env: { PATH: `${s.gh}:${process.env.PATH}`, BASE_BRANCH: 'main' } },
    ).output;
    expect(output?.status).toBe('refused');
    expect(existsSync(join(s.work, '.git', 'rebase-merge'))).toBe(false);
  });
  test('a push a gate refused after the pull requests were published is refused too, with the pull requests kept', () => {
    const s = stack([{ branch: 'a', commits: 1 }]);
    writeFileSync(join(s.artifacts, 'ship', 'refusal.md'), 'CHANGELOG.md is not updated');
    const output = deliver(s, 0, false, s.head, '', { status: 'failed', residuals: 'the gate refused the fix of a bot comment' });
    expect(output).toMatchObject({ status: 'refused', pr_urls: s.prs.map(p => p.url) });
    expect(readFileSync(String(output?.problem), 'utf8')).toBe('CHANGELOG.md is not updated');
  });
  test('a pull request GitHub shows closed fails the delivery', () => {
    const s = stack([{ branch: 'a', commits: 1 }]);
    const file = join(s.gh, '1.json');
    writeFileSync(file, readFileSync(file, 'utf8').replace('"state":"OPEN"', '"state":"CLOSED"'));
    expect(deliver(s, 0)).toMatchObject({ status: 'failed', problem: 'Delivery check: a is closed, not open.' });
  });
  test('a layer that adds no commits is a delivery problem', () => {
    expect(deliver(stack([{ branch: 'a', commits: 1 }, { branch: 'b', commits: 0 }]), 2)).toMatchObject({ status: 'remarks', problem: 'Delivery check: b adds no commits over the layer below.' });
  });
  test('code that moved after validation is validated again, and its CI must still be green', () => {
    const s = stack([{ branch: 'a', commits: 1 }]);
    const git = (...args: string[]) => execFileSync('git', args, { cwd: s.work, encoding: 'utf8' }).trim();
    const before = s.head;
    writeFileSync(join(s.work, 'fix.txt'), 'fixed');
    git('add', 'fix.txt');
    git('commit', '-q', '-m', 'babysitting fix');
    git('push', '-q', 'origin', 'a');
    const file = join(s.gh, '1.json');
    writeFileSync(file, readFileSync(file, 'utf8').replace(before, git('rev-parse', 'HEAD')));
    expect(deliver(s, 0, false, before)).toMatchObject({ status: 'ready', moved: true });
    writeFileSync(file, readFileSync(file, 'utf8').replace('"COMPLETED","conclusion":"SUCCESS"', '"IN_PROGRESS","conclusion":""'));
    expect(deliver(s, 0, false, before)).toMatchObject({ status: 'remarks', moved: true, problem: 'Delivery check: CI is not green on a: ci.' });
  });
  test('a learnings commit after validation is no move', () => {
    const s = stack([{ branch: 'a', commits: 1 }]);
    const git = (...args: string[]) => execFileSync('git', args, { cwd: s.work, encoding: 'utf8' }).trim();
    const before = s.head;
    mkdirSync(join(s.work, 'docs'), { recursive: true });
    writeFileSync(join(s.work, 'docs', 'learning.md'), 'learned');
    git('add', 'docs');
    git('commit', '-q', '-m', 'learnings');
    git('push', '-q', 'origin', 'a');
    const file = join(s.gh, '1.json');
    writeFileSync(file, readFileSync(file, 'utf8').replace(before, git('rev-parse', 'HEAD')));
    const output = runScript(
      'engineer-ship/scripts/result.ts',
      { checked: before, base: 'main', stack: 'auto', task_key: '', published: JSON.stringify({ status: 'published', pr_urls: s.prs.map(p => p.url), single_fallback: false, note: '' }), babysat: JSON.stringify({ status: 'ready', residuals: '' }), evidence: 'null', learnings: JSON.stringify({ files: ['docs/learning.md'] }) },
      { artifacts: s.artifacts, cwd: s.work, env: { PATH: `${s.gh}:${process.env.PATH}`, BASE_BRANCH: 'main' } },
    ).output;
    expect(output).toMatchObject({ status: 'ready', moved: false });
  });
  test('no CI result in a repository with workflows is a delivery problem', () => {
    const s = stack([{ branch: 'a', commits: 1 }]);
    mkdirSync(join(s.work, '.github', 'workflows'), { recursive: true });
    writeFileSync(join(s.work, '.git', 'info', 'exclude'), '.github/\n');
    const file = join(s.gh, '1.json');
    writeFileSync(file, readFileSync(file, 'utf8').replace(/"statusCheckRollup":\[.*\]/, '"statusCheckRollup":[]'));
    expect(deliver(s, 0)).toMatchObject({ status: 'remarks', problem: 'Delivery check: no CI result on a, though the repository has workflows.' });
  });
  test('with a task key, every branch and title must carry it', () => {
    expect(deliver(stack([{ branch: 'feature/pdf-7-split', commits: 1 }]), 0, false, undefined, 'PDF-7')).toMatchObject({ status: 'ready' });
    expect(deliver(stack([{ branch: 'archon/task-engineer-1', commits: 1 }]), 0, false, undefined, 'PDF-7')).toMatchObject({ status: 'remarks', problem: 'Delivery check: branch archon/task-engineer-1 does not carry the task key pdf-7.' });
  });
  test('a layer with red CI is a delivery problem', () => {
    const s = stack([{ branch: 'a', commits: 1 }]);
    const file = join(s.gh, '1.json');
    writeFileSync(file, readFileSync(file, 'utf8').replace('"SUCCESS"', '"FAILURE"'));
    expect(deliver(s, 0)).toMatchObject({ status: 'remarks', problem: 'Delivery check: CI is not green on a: ci.' });
  });
  test('red CI that babysitting reported is its remark, not a delivery problem; red CI it did not report is one', () => {
    const s = stack([{ branch: 'a', commits: 1 }, { branch: 'b', commits: 1 }]);
    const file = join(s.gh, '2.json');
    writeFileSync(file, readFileSync(file, 'utf8').replace('"SUCCESS"', '"FAILURE"'));
    expect(deliver(s, 2, false, s.head, '', { status: 'remarks', residuals: 'test x fails on b and on a' })).toMatchObject({ status: 'remarks', problem: '', residuals: 'test x fails on b and on a' });
    expect(deliver(s, 2, false, s.head, '', { status: 'ready', residuals: '' })).toMatchObject({ status: 'remarks', problem: 'Delivery check: CI is not green on b: ci.' });
  });
  test('babysitting that did not finish is a remark', () => {
    const output = deliver(stack([{ branch: 'a', commits: 1 }]), 0, false, undefined, '', { status: 'failed', residuals: '' });
    expect(output).toMatchObject({ status: 'remarks', problem: '' });
    expect(String(output?.residuals)).toContain("Watching CI and the bots' reviews did not finish (failed).");
  });
  describe('lower layers are brought to the copies babysitting pushed', () => {
    // Babysitting fixed layer a on GitHub and rebuilt b over it; the local a is still the old one.
    function pushedBelow() {
      const s = stack([{ branch: 'a', commits: 1 }, { branch: 'b', commits: 1 }]);
      const git = (...args: string[]) => execFileSync('git', args, { cwd: s.work, encoding: 'utf8' }).trim();
      const old = git('rev-parse', 'a');
      git('checkout', '-q', 'a');
      git('commit', '-q', '--allow-empty', '-m', 'fix in a');
      git('push', '-q', 'origin', 'a');
      git('checkout', '-q', 'b');
      git('rebase', '-q', 'a');
      git('push', '-q', '-f', 'origin', 'b');
      for (const [n, branch] of [[1, 'a'], [2, 'b']] as const) {
        const file = join(s.gh, `${n}.json`);
        writeFileSync(file, readFileSync(file, 'utf8').replace(/"headRefOid":"\w+"/, `"headRefOid":"${git('rev-parse', branch)}"`));
      }
      git('branch', '-f', 'a', old);
      return { s, git, head: git('rev-parse', 'HEAD') };
    }
    test('a lower branch behind GitHub is fast-forwarded', () => {
      const { s, git, head } = pushedBelow();
      expect(deliver(s, 2, false, head)).toMatchObject({ status: 'ready' });
      expect(git('rev-parse', 'a')).toBe(git('rev-parse', 'origin/a'));
    });
    test('a lower branch with commits GitHub does not have is a delivery problem', () => {
      const { s, git, head } = pushedBelow();
      git('branch', '-f', 'a', git('commit-tree', '-p', 'origin/a', '-m', 'local only', 'origin/a^{tree}'));
      expect(deliver(s, 2, false, head)).toMatchObject({ status: 'remarks' });
      expect(String(deliver(s, 2, false, head)?.problem)).toContain('the local a has diverged');
    });
  });
});

describe('blind QA starts the apps the change touches', () => {
  const server = `node -e "require('http').createServer((q, r) => r.end('ok')).listen(process.env.PORT)"`;
  const apps = `- name: shop\n  paths: [apps/shop/]\n  start: ${server}\n- name: admin\n  paths: [apps/admin/]\n  start: ${server}\n`;
  function qaStart(changed: string, qaApps: string, devices = 'desktop', home = process.env.HOME ?? '') {
    const dir = scratch();
    const artifacts = join(dir, 'artifacts');
    const sh = (...args: string[]) => execFileSync('git', args, { cwd: dir, encoding: 'utf8' }).trim();
    sh('init', '-q');
    sh('-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-q', '--allow-empty', '-m', 'base');
    const base = sh('rev-parse', 'HEAD');
    mkdirSync(join(dir, changed, '..'), { recursive: true });
    writeFileSync(join(dir, changed), 'x');
    sh('add', '-A');
    sh('-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-q', '-m', 'change');
    mkdirSync(join(artifacts, 'qa'), { recursive: true });
    writeFileSync(join(artifacts, 'qa', 'scenarios.md'), '## AE1: a\n\nsteps\n');
    const bin = join(dir, 'bin');
    mkdirSync(bin);
    fakePlaywright(bin);
    writeFileSync(join(artifacts, 'qa', 'mobile'), 'true');
    const env = { PATH: `${bin}:${process.env.PATH}`, HOME: home };
    const started = runScript('engineer-qa/scripts/start.ts', { command: '', ready_path: '/', apps: qaApps, devices, login_test: '', fixtures: '', seed: '', base }, { artifacts, cwd: dir, env }).output;
    runScript('engineer-qa/scripts/stop.ts', {}, { artifacts, cwd: dir, env });
    const saved = join(artifacts, 'qa-runtime', 'apps.json');
    return { ...started, settings: existsSync(join(artifacts, 'qa-runtime', 'settings.json')), names: existsSync(saved) ? JSON.parse(readFileSync(saved, 'utf8')).map((app: { name: string }) => app.name) : [] };
  }

  test('only the app whose files changed', () => {
    const started = qaStart('apps/shop/page.js', apps);
    // With how it started them, for a start again between testers.
    expect(started).toMatchObject({ problem: '', names: ['shop'], settings: true });
    expect(String(started.apps)).toMatch(/^http:\/\/localhost:\d+$/);
  });
  test('every app when the change is in shared code', () => {
    const started = qaStart('packages/ui/button.js', apps);
    expect(String(started?.apps).split('\n').map(line => line.split(':')[0])).toEqual(['shop', 'admin']);
  });
  test('a phone gets its own browser', () => {
    expect(qaStart('apps/shop/page.js', apps, 'desktop, mobile')).toMatchObject({ problem: '', projects: 'desktop,mobile' });
    expect(qaStart('apps/shop/page.js', apps, 'tablet')).toMatchObject({ problem: 'not-configured' });
  });
  test("an app starts in the run's environment: a login profile puts no other program first", () => {
    const guarded = `- name: shop\n  paths: [apps/shop/]\n  start: case "$PATH" in /from-profile*) exit 1;; esac; ${server}\n`;
    expect(qaStart('apps/shop/page.js', guarded, 'desktop', profileHome())).toMatchObject({ problem: '' });
  });
  test('a malformed app list is a configuration problem', () => {
    expect(qaStart('apps/shop/page.js', '- name: shop\n  start: x\n')).toMatchObject({ problem: 'not-configured' });
  });
});

describe('approval message', () => {
  const message = (question: string, notes: string, changes = '') =>
    String(runScript('.shared/scripts/review-message.ts', { ready: 'The brief is ready.', changes, summary: 'A sidebar.', question, notes }, { artifacts: join(scratch(), 'artifacts') }).output?.text);
  test('leaves out an empty question and empty notes', () => {
    expect(message('', '')).toBe('The brief is ready.\n\nA sidebar.');
  });
  test('on a revision, what changed comes before the summary', () => {
    expect(message('', '', 'Changed since the version you saw: R2.')).toBe('The brief is ready.\n\nChanged since the version you saw: R2.\n\nA sidebar.');
  });
  test('shows the question and the notes when there are any', () => {
    expect(message('Which app?', 'The prototype did not open.')).toBe(
      'The brief is ready.\n\nA sidebar.\n\nQuestion for you: Which app?\n\nNotes from the writer: The prototype did not open.',
    );
  });
});

describe('MCP servers of the agent steps', () => {
  test('the machine servers that answer now, and a browser; never a secret on disk', async () => {
    const up = Bun.serve({ port: 0, fetch: () => new Response('{}') });
    const down = Bun.serve({ port: 0, fetch: () => new Response('no', { status: 403 }) });
    try {
      const dir = scratch();
      const config = join(dir, 'claude');
      const plugin = (name: string, servers: unknown) => {
        mkdirSync(join(config, 'skills', name, '.claude-plugin'), { recursive: true });
        writeFileSync(join(config, 'skills', name, '.claude-plugin', 'plugin.json'), JSON.stringify({ name }));
        writeFileSync(join(config, 'skills', name, '.mcp.json'), JSON.stringify({ mcpServers: servers }));
      };
      plugin('Linear', { linear: { type: 'http', url: '${HUB_URL}/linear', headers: { Authorization: 'Bearer ${HUB_TOKEN}' } } });
      plugin('Slack', { slack: { type: 'http', url: `http://localhost:${down.port}/slack` } });
      plugin('Local', { tool: { command: 'npx', args: ['some-mcp'] } });
      const bin = join(dir, 'bin');
      mkdirSync(bin);
      writeFileSync(join(bin, 'playwright-mcp'), '#!/bin/sh\n', { mode: 0o755 });
      execFileSync('git', ['init', '-q'], { cwd: dir });
      execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-q', '--allow-empty', '-m', 'base'], { cwd: dir });
      const env = { PATH: `${bin}:${process.env.PATH}`, CLAUDE_CONFIG_DIR: config, HUB_URL: `http://localhost:${up.port}`, HUB_TOKEN: 'secret-token' };
      const run = Bun.spawn(['bun', '--no-env-file', `--preload=${join(PACK, '..', 'tests', 'archon-script.preload.ts')}`, join(PACK, 'discovery/scripts/start.ts')], {
        cwd: dir,
        env: { ...env, HOME: process.env.HOME ?? '', ARTIFACTS_DIR: join(dir, 'artifacts') },
        stdout: 'pipe',
        stderr: 'pipe',
      });
      const stderr = await new Response(run.stderr).text();
      await run.exited;
      const written = readFileSync(join(dir, '.ew-mcp.json'), 'utf8');
      const servers = JSON.parse(written).mcpServers;
      expect(Object.keys(servers).sort()).toEqual(['playwright', 'plugin:Linear:linear']);
      expect(servers['plugin:Linear:linear'].url).toBe(`http://localhost:${up.port}/linear`);
      expect(written).not.toContain('secret-token');
      expect(stderr).toContain('plugin:Slack:slack (does not answer)');
      expect(execFileSync('git', ['status', '--porcelain'], { cwd: dir, encoding: 'utf8' })).not.toContain('.ew-mcp.json');
    } finally {
      up.stop(true);
      down.stop(true);
    }
  });
});

describe('time and cost of a run', () => {
  test('one row per step from the run log, a loop step summed over its runs, its tokens added up, unpriced steps named', () => {
    const workspace = scratch();
    const artifacts = join(workspace, 'artifacts', 'runs', 'run-1');
    mkdirSync(join(workspace, 'logs'), { recursive: true });
    mkdirSync(artifacts, { recursive: true });
    writeFileSync(join(artifacts, 'report.md'), '# Report\n');
    const provider = (value: Record<string, number>) => ({ source: 'provider', value });
    const done = (path: string, ms: number, kind: string, costUsd: unknown, tokens?: unknown) => JSON.stringify({ type: 'node_complete', duration_ms: ms, execution: { path, node: { kind }, spend: { costUsd, tokens } } });
    writeFileSync(join(workspace, 'logs', 'run-1.jsonl'), [
      JSON.stringify({ type: 'node_start', execution: { path: 'plan__plan-large' } }),
      done('plan__plan-large', 600_000, 'agent', { source: 'provider', value: 1.5 }, provider({ input: 900_000, output: 100_000, cacheRead: 600_000 })),
      done('build__units.implement', 120_000, 'agent', { source: 'provider', value: 0.5 }, provider({ input: 2000, output: 500 })),
      done('build__units.implement', 180_000, 'agent', { source: 'provider', value: 0.25 }, provider({ input: 1000, output: 500, cacheRead: 1500 })),
      done('build__units.review', 900_000, 'exec', { source: 'unavailable', reason: 'not_applicable' }),
      done('check__rounds.requirements', 30_000, 'agent', { source: 'unavailable', reason: 'unsupported' }, { source: 'unavailable', reason: 'unsupported' }),
      done('build__units', 2_000_000, 'loop_group', { source: 'provider', value: 9 }, provider({ input: 5_000_000, output: 0 })),
      JSON.stringify({ type: 'node_error', duration_ms: null, ts: '2026-12-19T10:01:00.000Z', execution: { path: 'check__rounds.fix-findings', node: { kind: 'agent' }, attempt: { startedAt: '2026-12-19T10:00:00.000Z' }, spend: { costUsd: { source: 'provider', value: 0.1 }, tokens: provider({ input: 300, output: 200 }) } } }),
      '{"type":"node_complete", cut short',
    ].join('\n'));
    const output = runScript('.shared/scripts/timing.ts', {}, { artifacts, env: { PATH: `${join(workspace, 'none')}:${process.env.PATH}` } }).output;
    expect(output).toMatchObject({ total: '32 min over 6 steps, 1.0M (602k cached) tokens, $2.35 + not reported' });
    const table = readFileSync(join(artifacts, 'timing.md'), 'utf8');
    expect(table).toContain('| plan__plan-large | 1 | 10 min | 1.0M (600k cached) | $1.50 |');
    expect(table).toContain('| build__units.implement | 2 | 5 min | 4k (2k cached) | $0.75 |');
    expect(table).toContain('| build__units.review | 1 | 15 min | — | — |');
    expect(table).toContain('| check__rounds.requirements | 1 | 30 s | — | not reported |');
    expect(table).not.toContain('| build__units |');
    expect(table).toContain('| check__rounds.fix-findings | 1 (1 failed) | 1 min | 500 | $0.10 |');
    expect(table).toContain('| **Total** | 6 | 32 min | 1.0M (602k cached) | $2.35 + not reported |');
    expect(readFileSync(join(artifacts, 'report.md'), 'utf8')).toContain('## Time, tokens and cost by step');
  });
  test('a run with no log says so instead of a table', () => {
    const workspace = scratch();
    const artifacts = join(workspace, 'artifacts', 'runs', 'run-1');
    mkdirSync(artifacts, { recursive: true });
    expect(runScript('.shared/scripts/timing.ts', {}, { artifacts }).output).toMatchObject({ total: '' });
    expect(readFileSync(join(artifacts, 'timing.md'), 'utf8')).toContain("Archon's run log was not found");
  });
});

describe('the project checks', () => {
  test('a pass on the same clean tree is taken, but not once the base branch moved', () => {
    const dir = scratch();
    const git = (...args: string[]) => execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', ...args], { cwd: dir, encoding: 'utf8' }).trim();
    git('init', '-q');
    writeFileSync(join(dir, '.git', 'info', 'exclude'), 'artifacts/\n');
    git('commit', '-q', '--allow-empty', '-m', 'base');
    git('update-ref', 'refs/remotes/origin/main', 'HEAD');
    const artifacts = join(dir, 'artifacts');
    const count = join(dir, '..', `count-${Date.now()}`);
    const check = () => runScript('.shared/scripts/check-command.ts', { command: `echo ran >> ${count}`, fallback: '', first: '', label: 'verify' }, { artifacts, cwd: dir, env: { BASE_BRANCH: 'main' } }).output;
    const runs = () => readFileSync(count, 'utf8').trim().split('\n').length;
    expect(check()).toMatchObject({ passed: true });
    check();
    expect(runs()).toBe(1);
    git('commit', '-q', '--allow-empty', '-m', 'main moved');
    git('update-ref', 'refs/remotes/origin/main', 'HEAD');
    git('reset', '-q', '--hard', 'HEAD~1');
    check();
    expect(runs()).toBe(2);
  });
});
