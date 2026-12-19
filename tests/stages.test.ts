import { describe, expect, test } from 'bun:test';
import { execFileSync, spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { outcomes, PACK, runScript, scratch } from './helpers.ts';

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
  const plan = (slices: unknown[] = [], units: unknown[] = [{ id: 'U1', title: 'a', depends_on: [] }, { id: 'U2', title: 'b', depends_on: ['U1'] }], scenarios: unknown[] = [{ id: 'AE1', title: 'shows two decimals', steps: 'Enter 100, 10, 3. See 36.67.' }]) => ({ units, scenarios, slices, summary: 's' });
  function run(size: string, stack: string, extracted: unknown = plan(), extra: Record<string, string> = {}) {
    const artifacts = join(scratch(), 'artifacts');
    writeFileSync(join(artifacts, 'doc.md'), '# plan');
    const inputs = { planned: JSON.stringify({ status: 'planned', reason: '' }), extracted: JSON.stringify(extracted), size, stack, ...extra };
    return { result: runScript('engineer-plan/scripts/result.ts', inputs, { artifacts }).output, artifacts };
  }

  test('writes the execution data from the plan, with no approval', () => {
    const { result, artifacts } = run('small', 'auto');
    expect(result).toMatchObject({ status: 'approved', units: 2, stack: false });
    expect(readFileSync(join(artifacts, 'qa', 'scenarios.md'), 'utf8')).toContain('AE1');
    expect(JSON.parse(readFileSync(join(artifacts, 'plan', 'units.json'), 'utf8'))).toHaveLength(2);
    expect(readFileSync(join(artifacts, 'plan', 'approved-doc.md'), 'utf8')).toBe('# plan');
  });
  test('a scenario carries the text files it adds, which QA makes into files', () => {
    const scenarios = [{ id: 'AE2', title: 'bad line', steps: 'Import bad-line.csv. See an error.', files: [{ name: 'bad-line.csv', content: 'item,amount\nPizza;24\n' }] }];
    const { artifacts } = run('small', 'auto', plan([], undefined, scenarios));
    expect(readFileSync(join(artifacts, 'qa', 'scenarios.md'), 'utf8')).toBe('## AE2: bad line\n\nImport bad-line.csv. See an error.\n');
    expect(JSON.parse(readFileSync(join(artifacts, 'qa', 'scenario-files.json'), 'utf8'))).toEqual([{ scenario: 'AE2', name: 'bad-line.csv', content: 'item,amount\nPizza;24\n' }]);
  });
  test('a large plan ships as a stack', () => {
    expect(run('large', 'auto').result).toMatchObject({ stack: true });
  });
  test('stack=never keeps one pull request', () => {
    expect(run('large', 'never').result).toMatchObject({ stack: false });
  });
  test('a medium plan stacks only when the plan cut it into slices', () => {
    expect(run('medium', 'auto').result).toMatchObject({ stack: false });
    expect(run('medium', 'auto', plan([{ name: 'a', units: ['U1'] }, { name: 'b', units: ['U2'] }])).result).toMatchObject({ stack: true });
  });
  test('slices where a unit depends on a later slice give way to one layer per unit, in dependency order', () => {
    const units = [{ id: 'U1', title: 'a', depends_on: ['U2'] }, { id: 'U2', title: 'b', depends_on: [] }];
    const { result, artifacts } = run('large', 'auto', plan([{ name: 'a', units: ['U1'] }, { name: 'b', units: ['U2'] }], units, []));
    expect(result).toMatchObject({ stack: true });
    expect(JSON.parse(readFileSync(join(artifacts, 'plan', 'slices.json'), 'utf8'))).toEqual([{ name: 'u2', units: ['U2'] }, { name: 'u1', units: ['U1'] }]);
  });
  test('a plan that names a unit twice is blocked', () => {
    expect(run('small', 'auto', plan([], [{ id: 'U1', title: 'a', depends_on: [] }, { id: 'U1', title: 'b', depends_on: [] }], [])).result).toMatchObject({ status: 'blocked' });
  });
  test('a plan that names an acceptance scenario twice is blocked', () => {
    const scenario = { id: 'AE1', title: 'a', steps: 's' };
    expect(run('small', 'auto', plan([], [{ id: 'U1', title: 'a', depends_on: [] }], [scenario, scenario])).result).toMatchObject({ status: 'blocked' });
  });
  test('what the review left open is an open remark of the whole change, not a condition of the plan', () => {
    const review = JSON.stringify({ clean: false, line: 'after round 2 these remain: M1' });
    const { result, artifacts } = run('large', 'never', plan(), { review });
    expect(result).toMatchObject({ status: 'approved' });
    expect(readFileSync(join(artifacts, 'plan', 'approved-doc.md'), 'utf8')).toBe('# plan');
    expect(readFileSync(join(artifacts, 'remarks.md'), 'utf8')).toBe('## whole change\n\n- after round 2 these remain: M1\n');
  });
  test('a clean review leaves no remark', () => {
    const { artifacts } = run('large', 'never', plan(), { review: JSON.stringify({ clean: true, line: 'nothing serious' }) });
    expect(existsSync(join(artifacts, 'remarks.md'))).toBe(false);
  });
  test('a plan the planner could not write is blocked with its reason, without execution data', () => {
    const artifacts = join(scratch(), 'artifacts');
    const result = runScript('engineer-plan/scripts/result.ts', { planned: JSON.stringify({ status: 'blocked', reason: 'R3 cannot work' }), extracted: 'null', size: 'small', stack: 'auto' }, { artifacts });
    expect(result.output).toMatchObject({ status: 'blocked', reason: 'R3 cannot work' });
    expect(existsSync(join(artifacts, 'plan', 'units.json'))).toBe(false);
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

describe('plan review state', () => {
  const reviewed = { node_id: 'plan__plan-review', state: 'completed', output: { complete: true, clean: true, blocking: 0, minor: 0, report: '/r/01/findings.md', list: '', serious: '[]', round: 1, last: false } };
  const flawed = { ...reviewed, output: { ...reviewed.output, clean: false, blocking: 2, serious: '[{"id":"grounding-1","title":"U3 reads a missing table"}]' } };
  const rated = (output: Record<string, unknown>) => ({ node_id: 'plan__rated', state: 'completed', output: { valid: true, demoted: '[]', findings: '/p/to-fix-1.md', ...output } });
  const verdict = (iteration: number, output: unknown) => ({ node_id: 'plan__review-fixes.fix-verdict', state: 'completed', output, loop_group_path: [{ groupId: 'plan__review-fixes', iteration }] });
  function state(nodes: unknown[]) {
    const dir = scratch();
    return runScript('engineer-plan/scripts/review-state.ts', {}, { artifacts: join(dir, 'artifacts'), env: { NODE_OUTCOMES_FILE: outcomes(dir, nodes) } }).output;
  }
  const serious = '[{"id":"grounding-1","title":"U3 reads a missing table"}]';

  test('a small plan has no separate review', () => {
    expect(state([])).toMatchObject({ clean: true, notes: [] });
  });
  test('a clean review hands its minor findings on as notes', () => {
    const list = join(scratch(), 'findings.json');
    writeFileSync(list, JSON.stringify([{ id: 'm-1', severity: 'minor', title: 'Name the hook', file: 'a.ts', line: 3 }]));
    expect(state([{ ...reviewed, output: { ...reviewed.output, minor: 1, list } }])).toMatchObject({ clean: true, notes: ['Plan review: [minor] Name the hook (a.ts:3)'] });
  });
  test('an incomplete review is never clean', () => {
    expect(state([{ ...reviewed, output: { ...reviewed.output, complete: false } }])).toMatchObject({ clean: false, line: expect.stringContaining('did not complete') });
  });
  test('findings Codex rated code-level by the plan\'s bar leave the plan clean, with no fix, and become notes', () => {
    const demoted = JSON.stringify([{ id: 'grounding-1', title: 'U3 reads a missing table', why: 'a wrong table name' }]);
    expect(state([flawed, rated({ open: false, fix: false, serious: '[]', demoted })])).toMatchObject({
      clean: true,
      line: expect.stringContaining('code-level'),
      notes: ["Plan review, minor by the plan's severity bar: U3 reads a missing table (a wrong table name)"],
    });
  });
  test('a failed rating keeps the findings open', () => {
    expect(state([flawed])).toMatchObject({ clean: false, line: expect.stringContaining('rating failed') });
  });
  test('serious findings the planner fixed and Codex checked clean', () => {
    expect(state([flawed, rated({ open: true, fix: true, serious }), verdict(1, { clean: true, done: true, report: '/p/fix-check-2.md', serious: '[]', round: 2 })])).toMatchObject({ clean: true, line: expect.stringContaining('the planner fixed them') });
  });
  test('what stays open after the last round is named', () => {
    const last = verdict(2, { clean: false, done: true, report: '/p/fix-check-3.md', serious: '[{"id":"C3-1","title":"U4 drops the index"}]', round: 3 });
    expect(state([flawed, rated({ open: true, fix: true, serious }), verdict(1, { clean: false, done: false, report: '', serious: '[]', round: 2 }), last])).toMatchObject({ clean: false, line: expect.stringContaining('C3-1: U4 drops the index') });
  });
  test('serious findings with no fix round allowed stay open', () => {
    expect(state([flawed, rated({ open: true, fix: false, serious })])).toMatchObject({ clean: false, line: expect.stringContaining('grounding-1: U3 reads a missing table') });
  });
});

describe('the check of Codex\'s rating of the plan review', () => {
  const original = JSON.stringify([{ id: 'g-1', title: 'U3 reads a missing table' }, { id: 'a-2', title: 'No rollback' }]);
  function rated(rate: unknown, rounds = '5') {
    const artifacts = join(scratch(), 'artifacts');
    const output = runScript('engineer-plan/scripts/rated.ts', { serious: original, report: '/r/01/findings.md', rate: JSON.stringify(rate), review_rounds: rounds }, { artifacts }).output;
    return { output, findings: readFileSync(String(output?.findings), 'utf8') };
  }
  test('the planner gets only the findings that stay serious as ones to fix', () => {
    const { output, findings } = rated({ serious: [{ id: 'g-1', title: 'U3 reads a missing table' }], demoted: [{ id: 'a-2', why: 'code-level' }], open: true });
    expect(output).toMatchObject({ valid: true, open: true, fix: true, serious: JSON.stringify([{ id: 'g-1', title: 'U3 reads a missing table' }]) });
    expect(findings).toContain('stay critical or major by the plan\'s severity bar:\n- g-1: U3 reads a missing table\n');
    expect(findings).toContain('- a-2: No rollback (demoted: code-level)');
  });
  test('a rating that leaves a finding out demotes none', () => {
    expect(rated({ serious: [], demoted: [{ id: 'a-2', why: 'x' }], open: false }).output).toMatchObject({ valid: false, open: true, serious: original, demoted: '[]' });
    expect(rated({ serious: [], demoted: [], open: false }).output).toMatchObject({ valid: false, open: true });
  });
  test('a rating that rates a finding twice or names an unknown one demotes none', () => {
    expect(rated({ serious: [{ id: 'g-1', title: '' }], demoted: [{ id: 'g-1', why: 'x' }, { id: 'a-2', why: 'x' }], open: true }).output).toMatchObject({ valid: false });
    expect(rated({ serious: [], demoted: [{ id: 'g-1', why: 'x' }, { id: 'z-9', why: 'x' }], open: false }).output).toMatchObject({ valid: false });
  });
  test('with review_rounds 1 nothing is fixed', () => {
    expect(rated({ serious: [{ id: 'g-1', title: '' }], demoted: [{ id: 'a-2', why: 'x' }], open: true }, '1').output).toMatchObject({ open: true, fix: false });
  });
});

describe('the verdict on a check of the planner\'s fix', () => {
  const given = JSON.stringify([{ id: 'grounding-1', title: 'U3 reads a missing table' }, { id: 'adversarial-2', title: 'No rollback' }]);
  function verdict(check: unknown, round = 2, rounds = '3') {
    const artifacts = join(scratch(), 'artifacts');
    const inputs = { serious: given, round: String(round), check: JSON.stringify(check), review_rounds: rounds };
    return { artifacts, output: runScript('engineer-plan/scripts/fix-verdict.ts', inputs, { artifacts }).output };
  }

  test('clean only when every serious finding is settled and nothing serious is new', () => {
    const settled = { resolved: [{ id: 'grounding-1', status: 'fixed', evidence: 'U3 creates it' }, { id: 'adversarial-2', status: 'justified', evidence: 'feature flag' }], findings: [{ severity: 'minor', issue: 'typo', fix: 'fix it' }] };
    expect(verdict(settled).output).toMatchObject({ clean: true, done: true, serious: '[]', minor: 1, round: 2 });
  });
  test('a finding the check skipped stays open, and new serious findings get IDs for the next round', () => {
    const partial = { resolved: [{ id: 'grounding-1', status: 'fixed', evidence: 'ok' }], findings: [{ severity: 'major', issue: 'U5 now runs first', fix: 'reorder' }] };
    const { output } = verdict(partial);
    expect(output).toMatchObject({ clean: false, done: false });
    expect(JSON.parse(String(output?.serious))).toEqual([{ id: 'adversarial-2', title: 'No rollback' }, { id: 'C2-1', title: 'U5 now runs first' }]);
    const report = readFileSync(String(output?.report), 'utf8');
    expect(report).toContain('OPEN adversarial-2');
    expect(report).toContain('MAJOR C2-1: U5 now runs first');
  });
  test('the last round of the budget ends the loop, clean or not', () => {
    expect(verdict({ resolved: [], findings: [] }, 3).output).toMatchObject({ clean: false, done: true });
  });
  test('a finding the check also called open, or settled without evidence, stays open', () => {
    const torn = { resolved: [{ id: 'grounding-1', status: 'fixed', evidence: 'ok' }, { id: 'grounding-1', status: 'open', evidence: 'U3 still reads it' }, { id: 'adversarial-2', status: 'justified', evidence: ' ' }], findings: [] };
    const { output } = verdict(torn);
    expect(JSON.parse(String(output?.serious))).toEqual(JSON.parse(given));
    expect(readFileSync(String(output?.report), 'utf8')).toContain('Still open after the fix. U3 still reads it');
  });
});

describe('the plan before a fix', () => {
  test('is kept once per round, so a resumed round still shows the whole fix', () => {
    const artifacts = join(scratch(), 'artifacts');
    writeFileSync(join(artifacts, 'doc.md'), 'reviewed');
    const first = runScript('engineer-plan/scripts/keep-reviewed.ts', { round: '2' }, { artifacts }).output;
    writeFileSync(join(artifacts, 'doc.md'), 'fixed');
    const again = runScript('engineer-plan/scripts/keep-reviewed.ts', { round: '2' }, { artifacts }).output;
    expect(again).toEqual(first);
    expect(readFileSync(join(artifacts, 'plan', 'before-fix-2.md'), 'utf8')).toBe('reviewed');
    expect(String(first?.diff)).toContain(`'${join(artifacts, 'plan', 'before-fix-2.md')}' '${join(artifacts, 'doc.md')}'`);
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
  function finish(results: unknown[], scenarios = '## AE1: a\n\nsteps\n\n## AE2: b\n\nsteps\n', screenshots = ['AE1', 'AE2'], videos = ['AE1', 'AE2']) {
    const artifacts = join(scratch(), 'artifacts');
    mkdirSync(join(artifacts, 'qa'), { recursive: true });
    writeFileSync(join(artifacts, 'qa', 'scenarios.md'), scenarios);
    for (const id of screenshots) writeFileSync(join(artifacts, 'qa', `${id}.png`), 'png');
    for (const id of videos) writeFileSync(join(artifacts, 'qa', `${id}.webm`), 'webm');
    return runScript('engineer-qa/scripts/finish.ts', { problem: '', error: '', devices: 'desktop', answer: JSON.stringify({ results, summary: 's' }) }, { artifacts }).output;
  }
  test('passes when every scenario passed', () => {
    expect(finish([{ id: 'AE1', device: 'desktop', status: 'pass', observed: '' }, { id: 'AE2', device: 'desktop', status: 'pass', observed: '' }])).toMatchObject({ passed: true });
  });
  test('a missing scenario is not a pass', () => {
    expect(finish([{ id: 'AE1', device: 'desktop', status: 'pass', observed: '' }])).toMatchObject({ passed: false });
  });
  test('a pass without a screenshot is not a pass', () => {
    expect(finish([{ id: 'AE1', device: 'desktop', status: 'pass', observed: '' }, { id: 'AE2', device: 'desktop', status: 'pass', observed: '' }], undefined, ['AE1'])).toMatchObject({ passed: false });
  });
  test('a pass without a video is not a pass', () => {
    expect(finish([{ id: 'AE1', device: 'desktop', status: 'pass', observed: '' }, { id: 'AE2', device: 'desktop', status: 'pass', observed: '' }], undefined, ['AE1', 'AE2'], ['AE1'])).toMatchObject({ passed: false });
  });
  test('a scenario frozen when the plan was extracted stays required after the scenario file loses it', () => {
    const artifacts = join(scratch(), 'artifacts');
    mkdirSync(join(artifacts, 'qa'), { recursive: true });
    mkdirSync(join(artifacts, 'plan'), { recursive: true });
    writeFileSync(join(artifacts, 'plan', 'scenario-ids.json'), JSON.stringify(['AE1', 'AE2']));
    writeFileSync(join(artifacts, 'qa', 'scenarios.md'), '## AE1: a\n\nsteps\n');
    for (const file of ['AE1.png', 'AE1.webm']) writeFileSync(join(artifacts, 'qa', file), 'x');
    const answer = JSON.stringify({ results: [{ id: 'AE1', device: 'desktop', status: 'pass', observed: '' }], summary: 's' });
    expect(runScript('engineer-qa/scripts/finish.ts', { problem: '', error: '', devices: 'desktop', answer }, { artifacts }).output).toMatchObject({ passed: false });
  });
  test('with a phone, every scenario needs a pass and evidence on both devices', () => {
    const artifacts = join(scratch(), 'artifacts');
    mkdirSync(join(artifacts, 'qa'), { recursive: true });
    writeFileSync(join(artifacts, 'qa', 'scenarios.md'), '## AE1: a\n\nsteps\n');
    for (const file of ['AE1.png', 'AE1.webm', 'AE1-mobile.png', 'AE1-mobile.webm']) writeFileSync(join(artifacts, 'qa', file), 'x');
    const finish = (results: unknown[]) => runScript('engineer-qa/scripts/finish.ts', { problem: '', error: '', devices: 'desktop,mobile', answer: JSON.stringify({ results, summary: 's' }) }, { artifacts }).output;
    const desktop = { id: 'AE1', device: 'desktop', status: 'pass', observed: '' };
    expect(finish([desktop])).toMatchObject({ passed: false });
    expect(finish([desktop, { ...desktop, device: 'mobile' }])).toMatchObject({ passed: true });
  });
  test('an extra failed result is not a pass', () => {
    expect(finish([{ id: 'AE1', device: 'desktop', status: 'pass', observed: '' }, { id: 'AE2', device: 'desktop', status: 'pass', observed: '' }, { id: 'X', device: 'desktop', status: 'fail', observed: '' }])).toMatchObject({ passed: false });
  });
  test('a round with every scenario blocked is no QA result: the environment failed', () => {
    const blocked = (id: string) => ({ id, device: 'desktop', status: 'blocked', observed: 'the sign-in page rejects the account' });
    const output = finish([blocked('AE1'), blocked('AE2')], undefined, [], []);
    expect(output).toMatchObject({ ran: false, passed: false, problem: 'environment' });
    expect(readFileSync(String(output?.report), 'utf8')).toContain('QA could not carry out any scenario in this environment');
    expect(finish([blocked('AE1'), { id: 'AE2', device: 'desktop', status: 'pass', observed: '' }])).toMatchObject({ ran: true, passed: false, problem: 'failed' });
    // An answer with no check at all, or only checks of no expected scenario, judged nothing either.
    expect(finish([], undefined, [], [])).toMatchObject({ ran: false, problem: 'environment' });
    expect(finish([{ id: 'X', device: 'desktop', status: 'fail', observed: '' }], undefined, [], [])).toMatchObject({ ran: false, problem: 'environment' });
  });
});

describe('blind QA start', () => {
  function start(inputs: Record<string, string>, env: Record<string, string> = {}, scenarios = '## AE1: a\n\nsteps\n', scenarioFiles: unknown[] = []) {
    const dir = scratch();
    execFileSync('git', ['init', '-q'], { cwd: dir });
    execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-q', '--allow-empty', '-m', 'base'], { cwd: dir });
    const base = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: dir, encoding: 'utf8' }).trim();
    const artifacts = join(dir, 'artifacts');
    mkdirSync(join(artifacts, 'qa'), { recursive: true });
    writeFileSync(join(artifacts, 'qa', 'scenarios.md'), scenarios);
    if (scenarioFiles.length) writeFileSync(join(artifacts, 'qa', 'scenario-files.json'), JSON.stringify(scenarioFiles));
    mkdirSync(join(dir, 'fixtures', 'pdf'), { recursive: true });
    writeFileSync(join(dir, 'fixtures', 'pdf', 'one.pdf'), 'pdf');
    const bin = join(dir, 'bin');
    mkdirSync(bin);
    writeFileSync(join(bin, 'playwright-mcp'), '#!/bin/sh\n', { mode: 0o755 });
    const server = `bun -e 'Bun.serve({ port: Number(process.env.PORT), fetch: () => new Response("ok") })'`;
    const all = { command: server, ready_path: '/', apps: '', devices: 'desktop', login: '', fixtures: '', seed: '', base, ...inputs };
    const result = runScript('engineer-qa/scripts/start.ts', all, { artifacts, cwd: dir, env: { PATH: `${bin}:${process.env.PATH}`, ...env } });
    const stop = () => runScript('engineer-qa/scripts/stop.ts', {}, { artifacts, cwd: dir });
    if (result.output?.problem) stop();
    return { ...result, dir, artifacts, stop };
  }
  test('the tester signs in by names whose values only the browser gets, and has copies of the fixture files', () => {
    const seeded = join(scratch(), 'seeded');
    const result = start({ login: 'Sign in with $QA_EMAIL and $QA_PASSWORD.', fixtures: 'fixtures', seed: `echo seeded > "${seeded}"; echo "as $QA_EMAIL"` }, { QA_EMAIL: 'qa@example.com', QA_PASSWORD: 'p"a#ss' });
    const files = join(result.artifacts, 'qa', 'files');
    expect(result.output).toMatchObject({ problem: '', login: 'Sign in with QA_EMAIL and QA_PASSWORD.', fixtures: join(files, 'repo', 'fixtures', 'pdf', 'one.pdf') });
    expect(readFileSync(join(files, 'repo', 'fixtures', 'pdf', 'one.pdf'), 'utf8')).toBe('pdf');
    expect(readFileSync(seeded, 'utf8')).toBe('seeded\n');
    expect(readFileSync(join(result.artifacts, 'qa-runtime', 'seed.log'), 'utf8')).toBe('as <secret QA_EMAIL>\n');
    // The secrets are outside the artifacts, where neither an upload nor a copy of the run reaches them.
    const configDir = readFileSync(join(result.artifacts, 'qa-runtime', 'browser-config'), 'utf8').trim();
    expect(configDir.startsWith(result.artifacts)).toBe(false);
    const config = join(configDir, 'playwright.json');
    expect(JSON.parse(readFileSync(config, 'utf8')).secrets).toEqual({ QA_EMAIL: 'qa@example.com', QA_PASSWORD: 'p"a#ss' });
    expect(statSync(config).mode & 0o777).toBe(0o600);
    expect(spawnSync('grep', ['-rl', 'qa@example.com', result.artifacts], { encoding: 'utf8' }).stdout).toBe('');
    // The browser starts in the copies' folder, its only root, so the files it may upload are the copies.
    const browser = JSON.parse(readFileSync(join(result.dir, '.ew-qa-mcp.json'), 'utf8')).mcpServers.playwright;
    expect(browser.args.slice(3)).toEqual([files, join(result.dir, 'bin', 'playwright-mcp'), '--config', config, '--ignore-roots']);
    result.stop();
    expect(existsSync(configDir)).toBe(false);
  });
  test('the stop step removes only a browser config folder of its own', () => {
    const result = start({});
    const elsewhere = scratch();
    writeFileSync(join(elsewhere, 'keep'), 'x');
    writeFileSync(join(result.artifacts, 'qa-runtime', 'browser-config'), elsewhere);
    result.stop();
    expect(existsSync(join(elsewhere, 'keep'))).toBe(true);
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
    const result = start({}, {}, '## AE2: bad line\n\nsteps\n', listed);
    const files = join(result.artifacts, 'qa', 'files', 'scenarios');
    const staged = [join(files, 'AE2', 'bad-line.csv'), join(files, 'AE2', '.csv'), join(files, 'AE5', 'notes.md')];
    expect(String(result.output?.fixtures).split('\n')).toEqual([...staged, '(left out: a second "notes.md" of AE5)', '(left out: "../../escape.md" of AE5, which is not a file name)']);
    expect(staged.map(file => readFileSync(file, 'utf8'))).toEqual(contents);
    result.stop();
  });
  test('a sign-in variable the environment lacks, a missing fixture folder or a failed seed is the environment\'s fault', () => {
    expect(start({ login: 'Use $QA_EMAIL.' }).output).toMatchObject({ problem: 'environment', error: expect.stringContaining('QA_EMAIL') });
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
    expect(deliver(stack([{ branch: 'a', commits: 2 }]), 2)).toMatchObject({ status: 'needs-human', problem: 'Delivery check: the plan has 2 pull requests, 1 were published.' });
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
    expect(deliver(kept, 0)).toMatchObject({ status: 'needs-human', problem: 'Delivery check: a is a draft.' });
  });
  test('a draft is left alone when this delivery did not publish', () => {
    const s = stack([{ branch: 'a', commits: 1 }]);
    const file = join(s.gh, '1.json');
    writeFileSync(file, readFileSync(file, 'utf8').replace('"state":"OPEN"', '"state":"OPEN","isDraft":true'));
    writeFileSync(join(s.artifacts, 'plan', 'slices.json'), '[]');
    const output = runScript(
      'engineer-ship/scripts/result.ts',
      { checked: s.head, stack: 'auto', task_key: '', published: JSON.stringify({ status: 'failed', pr_urls: [], single_fallback: false, note: 'push refused' }), babysat: 'null', evidence: 'null' },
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
      { checked: s.head, stack: 'auto', task_key: '', published: JSON.stringify({ status: 'refused', pr_urls: [], single_fallback: false, note: 'pre-push hook' }), babysat: 'null', evidence: 'null' },
      { artifacts: s.artifacts, cwd: s.work, env: { PATH: `${s.gh}:${process.env.PATH}`, BASE_BRANCH: 'main' } },
    ).output;
    const problem = String(output?.problem);
    expect(output?.status).toBe('refused');
    expect(problem).toMatch(/ship\/refusal-\d+\.md$/);
    expect(readFileSync(problem, 'utf8')).toBe('src/a.ts:3 comment retells the code');
    expect(existsSync(join(s.artifacts, 'ship', 'refusal.md'))).toBe(false);
    // The refused code is on record before anything else can stop the run.
    const tree = execFileSync('git', ['rev-parse', 'HEAD^{tree}'], { cwd: s.work, encoding: 'utf8' }).trim();
    expect(JSON.parse(readFileSync(join(s.artifacts, 'ship', 'refused.json'), 'utf8'))).toEqual([{ tree, refusal: problem }]);
    expect(execFileSync('git', ['branch', '--show-current'], { cwd: s.work, encoding: 'utf8' }).trim()).toBe('main');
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
    expect(deliver(stack([{ branch: 'a', commits: 1 }, { branch: 'b', commits: 0 }]), 2)).toMatchObject({ status: 'needs-human', problem: 'Delivery check: b adds no commits over the layer below.' });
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
    expect(deliver(s, 0, false, before)).toMatchObject({ status: 'needs-human', moved: true, problem: 'Delivery check: CI is not green on a: ci.' });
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
      { checked: before, stack: 'auto', task_key: '', published: JSON.stringify({ status: 'published', pr_urls: s.prs.map(p => p.url), single_fallback: false, note: '' }), babysat: JSON.stringify({ status: 'ready', residuals: '' }), evidence: 'null', learnings: JSON.stringify({ files: ['docs/learning.md'] }) },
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
    expect(deliver(s, 0)).toMatchObject({ status: 'needs-human', problem: 'Delivery check: no CI result on a, though the repository has workflows.' });
  });
  test('with a task key, every branch and title must carry it', () => {
    expect(deliver(stack([{ branch: 'feature/pdf-7-split', commits: 1 }]), 0, false, undefined, 'PDF-7')).toMatchObject({ status: 'ready' });
    expect(deliver(stack([{ branch: 'archon/task-engineer-1', commits: 1 }]), 0, false, undefined, 'PDF-7')).toMatchObject({ status: 'needs-human', problem: 'Delivery check: branch archon/task-engineer-1 does not carry the task key pdf-7.' });
  });
  test('a layer with red CI is a delivery problem', () => {
    const s = stack([{ branch: 'a', commits: 1 }]);
    const file = join(s.gh, '1.json');
    writeFileSync(file, readFileSync(file, 'utf8').replace('"SUCCESS"', '"FAILURE"'));
    expect(deliver(s, 0)).toMatchObject({ status: 'needs-human', problem: 'Delivery check: CI is not green on a: ci.' });
  });
  test('red CI that babysitting reports keeps its status: a lower layer broke a test, or a person must act', () => {
    const s = stack([{ branch: 'a', commits: 1 }, { branch: 'b', commits: 1 }]);
    const file = join(s.gh, '2.json');
    writeFileSync(file, readFileSync(file, 'utf8').replace('"SUCCESS"', '"FAILURE"'));
    expect(deliver(s, 2, false, s.head, '', { status: 'regression', residuals: 'test x fails on b and on a' })).toMatchObject({ status: 'regression', residuals: 'test x fails on b and on a' });
    expect(deliver(s, 2, false, s.head, '', { status: 'needs-human', residuals: 'test y fails on the base too' })).toMatchObject({ status: 'needs-human' });
    expect(deliver(s, 2, false, s.head, '', { status: 'ready', residuals: '' })).toMatchObject({ status: 'needs-human', problem: 'Delivery check: CI is not green on b: ci.' });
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
      expect(deliver(s, 2, false, head)).toMatchObject({ status: 'needs-human' });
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
    writeFileSync(join(bin, 'playwright-mcp'), '#!/bin/sh\n', { mode: 0o755 });
    const env = { PATH: `${bin}:${process.env.PATH}`, HOME: home };
    const started = runScript('engineer-qa/scripts/start.ts', { command: '', ready_path: '/', apps: qaApps, devices, base }, { artifacts, cwd: dir, env }).output;
    runScript('engineer-qa/scripts/stop.ts', {}, { artifacts, cwd: dir, env });
    return started;
  }

  test('only the app whose files changed', () => {
    const started = qaStart('apps/shop/page.js', apps);
    expect(started).toMatchObject({ problem: '' });
    expect(String(started?.apps)).toMatch(/^shop: http:\/\/localhost:\d+$/);
  });
  test('every app when the change is in shared code', () => {
    const started = qaStart('packages/ui/button.js', apps);
    expect(String(started?.apps).split('\n').map(line => line.split(':')[0])).toEqual(['shop', 'admin']);
  });
  test('a phone gets its own browser', () => {
    expect(qaStart('apps/shop/page.js', apps, 'desktop, mobile')).toMatchObject({ problem: '', devices: 'desktop,mobile' });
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
  test('one row per step from the run log, a loop step summed over its runs, unpriced steps named', () => {
    const workspace = scratch();
    const artifacts = join(workspace, 'artifacts', 'runs', 'run-1');
    mkdirSync(join(workspace, 'logs'), { recursive: true });
    mkdirSync(artifacts, { recursive: true });
    writeFileSync(join(artifacts, 'report.md'), '# Report\n');
    const done = (path: string, ms: number, kind: string, costUsd: unknown) => JSON.stringify({ type: 'node_complete', duration_ms: ms, execution: { path, node: { kind }, spend: { costUsd } } });
    writeFileSync(join(workspace, 'logs', 'run-1.jsonl'), [
      JSON.stringify({ type: 'node_start', execution: { path: 'plan__plan-large' } }),
      done('plan__plan-large', 600_000, 'agent', { source: 'provider', value: 1.5 }),
      done('build__units.implement', 120_000, 'agent', { source: 'provider', value: 0.5 }),
      done('build__units.implement', 180_000, 'agent', { source: 'provider', value: 0.25 }),
      done('build__units.review', 900_000, 'exec', { source: 'unavailable', reason: 'not_applicable' }),
      done('check__rounds.requirements', 30_000, 'agent', { source: 'unavailable', reason: 'unsupported' }),
      done('build__units', 2_000_000, 'loop_group', { source: 'provider', value: 9 }),
      JSON.stringify({ type: 'node_error', duration_ms: null, ts: '2026-12-19T10:01:00.000Z', execution: { path: 'check__rounds.fix-findings', node: { kind: 'agent' }, attempt: { startedAt: '2026-12-19T10:00:00.000Z' }, spend: { costUsd: { source: 'provider', value: 0.1 } } } }),
      '{"type":"node_complete", cut short',
    ].join('\n'));
    const output = runScript('.shared/scripts/timing.ts', {}, { artifacts, env: { PATH: `${join(workspace, 'none')}:${process.env.PATH}` } }).output;
    expect(output).toMatchObject({ total: '32 min over 6 steps, $2.35 + not reported' });
    const table = readFileSync(join(artifacts, 'timing.md'), 'utf8');
    expect(table).toContain('| plan__plan-large | 1 | 10 min | $1.50 |');
    expect(table).toContain('| build__units.implement | 2 | 5 min | $0.75 |');
    expect(table).toContain('| build__units.review | 1 | 15 min | — |');
    expect(table).toContain('| check__rounds.requirements | 1 | 30 s | not reported |');
    expect(table).not.toContain('| build__units |');
    expect(table).toContain('| check__rounds.fix-findings | 1 (1 failed) | 1 min | $0.10 |');
    expect(readFileSync(join(artifacts, 'report.md'), 'utf8')).toContain('## Time and cost by step');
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
