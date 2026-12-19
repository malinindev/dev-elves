import { describe, expect, test } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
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
  const extracted = (slices: unknown[]) => ({
    node_id: 'plan__extract-auto',
    state: 'completed',
    output: {
      units: [{ id: 'U1', title: 'a', depends_on: [] }, { id: 'U2', title: 'b', depends_on: ['U1'] }],
      scenarios: [{ id: 'AE1', title: 'shows two decimals', steps: 'Enter 100, 10, 3. See 36.67.' }],
      slices,
      summary: 's',
    },
  });
  function run(size: string, stack: string, slices: unknown[] = []) {
    const dir = scratch();
    const artifacts = join(dir, 'artifacts');
    writeFileSync(join(artifacts, 'doc.md'), '# plan');
    const file = outcomes(dir, [extracted(slices)]);
    const result = runScript(
      'engineer-plan/scripts/result.ts',
      { planned: JSON.stringify({ status: 'planned', reason: '' }), decision: 'approve', text: '', size, stack },
      { artifacts, env: { NODE_OUTCOMES_FILE: file } },
    );
    return { result: result.output, artifacts };
  }

  test('writes the execution data from the approved plan', () => {
    const { result, artifacts } = run('small', 'auto');
    expect(result).toMatchObject({ status: 'approved', units: 2, stack: false });
    expect(readFileSync(join(artifacts, 'qa', 'scenarios.md'), 'utf8')).toContain('AE1');
    expect(JSON.parse(readFileSync(join(artifacts, 'plan', 'units.json'), 'utf8'))).toHaveLength(2);
  });
  test('a large plan ships as a stack', () => {
    expect(run('large', 'auto').result).toMatchObject({ stack: true });
  });
  test('stack=never keeps one pull request', () => {
    expect(run('large', 'never').result).toMatchObject({ stack: false });
  });
  test('a medium plan stacks only when the plan cut it into slices', () => {
    expect(run('medium', 'auto').result).toMatchObject({ stack: false });
    expect(run('medium', 'auto', [{ name: 'a', units: ['U1'] }, { name: 'b', units: ['U2'] }]).result).toMatchObject({ stack: true });
  });
  test('slices where a unit depends on a later slice give way to one layer per unit, in dependency order', () => {
    const dir = scratch();
    const artifacts = join(dir, 'artifacts');
    writeFileSync(join(artifacts, 'doc.md'), '# plan');
    const units = [{ id: 'U1', title: 'a', depends_on: ['U2'] }, { id: 'U2', title: 'b', depends_on: [] }];
    const plan = { ...extracted([]), output: { units, scenarios: [], slices: [{ name: 'a', units: ['U1'] }, { name: 'b', units: ['U2'] }], summary: '' } };
    const result = runScript('engineer-plan/scripts/result.ts', { planned: JSON.stringify({ status: 'planned', reason: '' }), decision: 'auto', text: '', size: 'large', stack: 'auto' }, { artifacts, env: { NODE_OUTCOMES_FILE: outcomes(dir, [plan]) } });
    expect(result.output).toMatchObject({ stack: true });
    expect(JSON.parse(readFileSync(join(artifacts, 'plan', 'slices.json'), 'utf8'))).toEqual([{ name: 'u2', units: ['U2'] }, { name: 'u1', units: ['U1'] }]);
  });
  test('a plan that names a unit twice is blocked', () => {
    const dir = scratch();
    const artifacts = join(dir, 'artifacts');
    writeFileSync(join(artifacts, 'doc.md'), '# plan');
    const twice = { ...extracted([]), output: { units: [{ id: 'U1', title: 'a', depends_on: [] }, { id: 'U1', title: 'b', depends_on: [] }], scenarios: [], slices: [], summary: '' } };
    const result = runScript('engineer-plan/scripts/result.ts', { planned: JSON.stringify({ status: 'planned', reason: '' }), decision: 'auto', text: '', size: 'small', stack: 'auto' }, { artifacts, env: { NODE_OUTCOMES_FILE: outcomes(dir, [twice]) } });
    expect(result.output).toMatchObject({ status: 'blocked' });
  });
  test('a plan that names an acceptance scenario twice is blocked', () => {
    const dir = scratch();
    const artifacts = join(dir, 'artifacts');
    writeFileSync(join(artifacts, 'doc.md'), '# plan');
    const scenario = { id: 'AE1', title: 'a', steps: 's' };
    const twice = { ...extracted([]), output: { units: [{ id: 'U1', title: 'a', depends_on: [] }], scenarios: [scenario, scenario], slices: [], summary: '' } };
    const result = runScript('engineer-plan/scripts/result.ts', { planned: JSON.stringify({ status: 'planned', reason: '' }), decision: 'auto', text: '', size: 'small', stack: 'auto' }, { artifacts, env: { NODE_OUTCOMES_FILE: outcomes(dir, [twice]) } });
    expect(result.output).toMatchObject({ status: 'blocked' });
  });
  test('the approval text and the open findings of the review become conditions every unit meets', () => {
    const dir = scratch();
    const artifacts = join(dir, 'artifacts');
    writeFileSync(join(artifacts, 'doc.md'), '# plan');
    const review = JSON.stringify({ reviewed: true, clean: false, open: true, line: 'after round 2 these remain: M1 (r.md)' });
    const result = runScript(
      'engineer-plan/scripts/result.ts',
      { planned: JSON.stringify({ status: 'planned', reason: '' }), decision: 'approve', text: 'Settle M1 in the code', size: 'large', stack: 'never', review },
      { artifacts, env: { NODE_OUTCOMES_FILE: outcomes(dir, [extracted([])]) } },
    );
    expect(result.output).toMatchObject({ status: 'approved' });
    const approved = readFileSync(join(artifacts, 'plan', 'approved-doc.md'), 'utf8');
    expect(approved).toContain('## Conditions of approval');
    expect(approved).toContain('- AC1. Settle M1 in the code');
    expect(approved).toContain('- AC2. Every serious finding the plan\'s review left open is settled in the code: after round 2 these remain: M1');
  });
  test('a review that did not complete, or findings settled by the last change, are no condition', () => {
    for (const [review, nodes] of [
      [{ reviewed: true, clean: false, open: false, line: 'did not complete' }, []],
      [{ reviewed: true, clean: false, open: true, line: 'M1 remains' }, [{ node_id: 'plan__plan-approval.state', state: 'completed', output: { reviewed: true, clean: true, open: false, line: 'nothing serious' }, loop_group_path: [{ groupId: 'plan__plan-approval', iteration: 2 }] }]],
    ] as const) {
      const dir = scratch();
      const artifacts = join(dir, 'artifacts');
      writeFileSync(join(artifacts, 'doc.md'), '# plan');
      const result = runScript(
        'engineer-plan/scripts/result.ts',
        { planned: JSON.stringify({ status: 'planned', reason: '' }), decision: 'approve', text: '', size: 'large', stack: 'never', review: JSON.stringify(review) },
        { artifacts, env: { NODE_OUTCOMES_FILE: outcomes(dir, [extracted([]), ...nodes]) } },
      );
      expect(result.output).toMatchObject({ status: 'approved' });
      expect(readFileSync(join(artifacts, 'plan', 'approved-doc.md'), 'utf8')).toBe('# plan');
    }
  });
  test('an approval text with headings of its own stays one condition inside the section', () => {
    const dir = scratch();
    const artifacts = join(dir, 'artifacts');
    writeFileSync(join(artifacts, 'doc.md'), '# plan');
    const review = JSON.stringify({ reviewed: true, clean: false, open: true, line: 'M1 remains' });
    runScript(
      'engineer-plan/scripts/result.ts',
      { planned: JSON.stringify({ status: 'planned', reason: '' }), decision: 'approve', text: 'Fix M1.\n\n## Notes\nAnd M2.', size: 'large', stack: 'never', review },
      { artifacts, env: { NODE_OUTCOMES_FILE: outcomes(dir, [extracted([])]) } },
    );
    const approved = readFileSync(join(artifacts, 'plan', 'approved-doc.md'), 'utf8');
    expect(approved).toContain('- AC1. Fix M1. ## Notes And M2.\n- AC2. Every serious finding');
  });
  test('a plain approval of a clean plan adds no conditions', () => {
    const { artifacts } = run('small', 'auto');
    expect(readFileSync(join(artifacts, 'plan', 'approved-doc.md'), 'utf8')).toBe('# plan');
  });
  test('a spec change passes through without execution data', () => {
    const dir = scratch();
    const result = runScript(
      'engineer-plan/scripts/result.ts',
      { planned: JSON.stringify({ status: 'spec-change', reason: 'R3 cannot work' }), decision: 'auto', text: '', size: 'small', stack: 'auto' },
      { artifacts: join(dir, 'artifacts'), env: { NODE_OUTCOMES_FILE: outcomes(dir, []) } },
    );
    expect(result.output).toMatchObject({ status: 'spec-change', reason: 'R3 cannot work' });
  });
  test('a request for changes left as the last answer is not an approval', () => {
    const dir = scratch();
    const artifacts = join(dir, 'artifacts');
    writeFileSync(join(artifacts, 'doc.md'), '# plan');
    const result = runScript(
      'engineer-plan/scripts/result.ts',
      { planned: JSON.stringify({ status: 'planned', reason: '' }), decision: 'reject', text: 'split U2', size: 'small', stack: 'auto' },
      { artifacts, env: { NODE_OUTCOMES_FILE: outcomes(dir, [extracted([])]) } },
    );
    expect(result.output).toMatchObject({ status: 'blocked' });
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

describe('plan review state at approval', () => {
  const node = (id: string, iteration: number, state: string, output?: unknown) => ({
    node_id: `plan__plan-approval.${id}`,
    state,
    output,
    loop_group_path: [{ groupId: 'plan__plan-approval', iteration }],
  });
  const reviewed = { node_id: 'plan__plan-review', state: 'completed', output: { complete: true, clean: true, blocking: 0, minor: 0, report: '', serious: '[]', round: 1, last: false } };
  const flawed = { ...reviewed, output: { ...reviewed.output, clean: false, blocking: 2, report: '/r/01/findings.md', serious: '[{"id":"grounding-1","title":"U3 reads a missing table"}]' } };
  const verdict = (iteration: number, state: string, output?: unknown) => ({
    node_id: 'plan__review-fixes.fix-verdict',
    state,
    output,
    loop_group_path: [{ groupId: 'plan__review-fixes', iteration }],
  });
  function line(nodes: unknown[]) {
    const dir = scratch();
    return runScript('engineer-plan/scripts/review-state.ts', {}, { artifacts: join(dir, 'artifacts'), env: { NODE_OUTCOMES_FILE: outcomes(dir, nodes) } }).output;
  }

  test('before any request for changes, the plan review', () => {
    expect(line([reviewed])).toMatchObject({ clean: true, line: 'Independent review (revmux, Claude and Codex): clean.' });
  });
  test('minor notes of a clean review reach the person, with their questions', () => {
    const noted = { ...reviewed, output: { ...reviewed.output, minor: 2, report: '/r/01/findings.md' } };
    expect(line([noted])).toMatchObject({ clean: true, line: expect.stringContaining('2 minor notes, read them for questions to you: /r/01/findings.md') });
  });
  test('review findings the planner fixed and Codex checked clean', () => {
    const checked = verdict(1, 'completed', { clean: true, done: true, report: '/p/fix-check-2.md', serious: '[]', minor: 1, round: 2 });
    const state = line([flawed, checked]);
    expect(state?.clean).toBe(true);
    expect(String(state?.line)).toContain('the planner fixed them and Codex checked the fix');
    expect(String(state?.line)).toContain('The last check left 1 minor notes: /p/fix-check-2.md');
  });
  test('what stays open after the last round is named', () => {
    const open = verdict(2, 'completed', { clean: false, done: true, report: '/p/fix-check-3.md', serious: '[{"id":"C3-1","title":"U4 drops the index"}]', round: 3 });
    expect(line([flawed, verdict(1, 'completed', { clean: false, done: false, report: '', serious: '[]', round: 2 }), open])).toMatchObject({ clean: false, open: true, line: expect.stringContaining('C3-1: U4 drops the index') });
  });
  test('an incomplete review is never clean', () => {
    expect(line([{ ...reviewed, output: { ...reviewed.output, complete: false } }])).toMatchObject({ clean: false, open: false, line: expect.stringContaining('did not complete') });
    // What the reviewers that finished found is still open.
    expect(line([{ ...reviewed, output: { ...reviewed.output, complete: false, clean: false, blocking: 1 } }])).toMatchObject({ clean: false, open: true });
  });
  test('after a request, the check of that change', () => {
    const check = { clean: true, findings: [{ severity: 'minor', issue: 'typo', fix: 'fix it' }] };
    expect(line([reviewed, node('rework', 1, 'completed', {}), node('recheck', 1, 'completed', check)])).toMatchObject({ clean: true, line: 'Codex checked your changes: nothing serious, 1 minor notes.' });
  });
  test('a check that failed is never shown as the old clean review', () => {
    expect(line([reviewed, node('rework', 1, 'completed', {}), node('recheck', 1, 'failed')])).toMatchObject({ clean: false, reviewed: false });
  });
  test('serious findings of the check and whether they were fixed', () => {
    const check = { clean: false, findings: [{ severity: 'major', issue: 'U3 now runs before U2', fix: 'reorder' }] };
    const fixed = line([reviewed, node('rework', 2, 'completed', {}), node('recheck', 2, 'completed', check), node('repair', 2, 'completed', {})]);
    expect(String(fixed?.line)).toContain('the planner fixed them');
    const unfixed = line([reviewed, node('rework', 2, 'completed', {}), node('recheck', 2, 'completed', check), node('repair', 2, 'failed')]);
    expect(String(unfixed?.line)).toContain('fixing them failed');
  });
  test('what an earlier change left open stays open after a later clean change', () => {
    const serious = { clean: false, findings: [{ severity: 'major', issue: 'U3 now runs before U2', fix: 'reorder' }] };
    const state = line([reviewed, node('rework', 1, 'completed', {}), node('recheck', 1, 'completed', serious), node('repair', 1, 'failed'), node('rework', 2, 'completed', {}), node('recheck', 2, 'completed', { clean: true, findings: [] })]);
    expect(state).toMatchObject({ clean: false, open: true });
    expect(String(state?.line)).toContain('U3 now runs before U2');
  });
  test('a clean check of a change keeps what the review left open in view', () => {
    const open = verdict(2, 'completed', { clean: false, done: true, report: '/p/fix-check-3.md', serious: '[{"id":"C3-1","title":"U4 drops the index"}]', round: 3 });
    const state = line([flawed, open, node('rework', 1, 'completed', {}), node('recheck', 1, 'completed', { clean: true, findings: [] })]);
    expect(state?.clean).toBe(false);
    expect(String(state?.line)).toContain('Codex checked your changes: nothing serious. Before your changes:');
    expect(String(state?.line)).toContain('C3-1: U4 drops the index');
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
  const unit = { task: 'build', profile: 'focused', base: 'HEAD', scope: 'a unit', goal: '', context_files: '', review_rounds: '3' };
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
    expect(existsSync(join(artifacts, 'revmux', 'tasks', 'build', 'task.md'))).toBe(true);
    expect(review(unit).output).toMatchObject({ complete: true, round: 2 });
    expect(review(unit).output).toMatchObject({ complete: true, round: 3, last: true });
    expect(existsSync(join(artifacts, 'revmux', 'tasks', 'build', '03', 'findings.md'))).toBe(true);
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
    writeFileSync(join(artifacts, 'revmux', 'tasks', 'build'), '');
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
  test('a scenario frozen at plan approval stays required after the scenario file loses it', () => {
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
    writeFileSync(join(gh, 'gh'), `#!/usr/bin/env bash\ncat "${gh}/\${3##*/}.json"\n`, { mode: 0o755 });
    const artifacts = join(dir, 'artifacts');
    mkdirSync(join(artifacts, 'ship'), { recursive: true });
    mkdirSync(join(artifacts, 'plan'), { recursive: true });
    writeFileSync(join(artifacts, 'ship', 'prs.json'), JSON.stringify(prs));
    return { work, gh, artifacts, prs, head: sh(work, 'rev-parse', 'HEAD') };
  }
  function deliver(s: ReturnType<typeof stack>, slices: number, fallback = false, checked = s.head, taskKey = '') {
    writeFileSync(join(s.artifacts, 'plan', 'slices.json'), JSON.stringify(Array.from({ length: slices }, (_, i) => ({ name: `s${i}`, units: [`U${i}`] }))));
    return runScript(
      'engineer-ship/scripts/result.ts',
      {
        checked,
        stack: 'auto',
        task_key: taskKey,
        published: JSON.stringify({ status: 'published', pr_urls: s.prs.map(p => p.url), single_fallback: fallback, note: '' }),
        babysat: JSON.stringify({ status: 'ready', residuals: '' }),
        evidence: 'null',
      },
      { artifacts: s.artifacts, cwd: s.work, env: { PATH: `${s.gh}:${process.env.PATH}`, BASE_BRANCH: 'main' } },
    ).output;
  }

  test('a chained stack with green CI is ready', () => {
    expect(deliver(stack([{ branch: 'a', commits: 1 }, { branch: 'b', commits: 1 }]), 2)).toMatchObject({ status: 'ready', moved: false });
  });
  test('a planned stack delivered as one pull request fails', () => {
    expect(deliver(stack([{ branch: 'a', commits: 2 }]), 2)).toMatchObject({ status: 'failed' });
  });
  test('one pull request is accepted for a stack only when GitHub refused stacks', () => {
    expect(deliver(stack([{ branch: 'a', commits: 2 }]), 2, true)).toMatchObject({ status: 'ready' });
  });
  test('a layer that adds no commits fails', () => {
    expect(deliver(stack([{ branch: 'a', commits: 1 }, { branch: 'b', commits: 0 }]), 2)).toMatchObject({ status: 'failed' });
  });
  test('code that moved after validation is validated again, whatever its CI shows yet', () => {
    const s = stack([{ branch: 'a', commits: 2 }]);
    const file = join(s.gh, '1.json');
    writeFileSync(file, readFileSync(file, 'utf8').replace('"COMPLETED","conclusion":"SUCCESS"', '"IN_PROGRESS","conclusion":""'));
    const before = execFileSync('git', ['rev-parse', 'HEAD~1'], { cwd: s.work, encoding: 'utf8' }).trim();
    expect(deliver(s, 0, false, before)).toMatchObject({ status: 'ready', moved: true });
  });
  test('no CI result in a repository with workflows fails', () => {
    const s = stack([{ branch: 'a', commits: 1 }]);
    mkdirSync(join(s.work, '.github', 'workflows'), { recursive: true });
    writeFileSync(join(s.work, '.git', 'info', 'exclude'), '.github/\n');
    const file = join(s.gh, '1.json');
    writeFileSync(file, readFileSync(file, 'utf8').replace(/"statusCheckRollup":\[.*\]/, '"statusCheckRollup":[]'));
    expect(deliver(s, 0)).toMatchObject({ status: 'failed' });
  });
  test('with a task key, every branch and title must carry it', () => {
    expect(deliver(stack([{ branch: 'feature/pdf-7-split', commits: 1 }]), 0, false, undefined, 'PDF-7')).toMatchObject({ status: 'ready' });
    expect(deliver(stack([{ branch: 'archon/task-engineer-1', commits: 1 }]), 0, false, undefined, 'PDF-7')).toMatchObject({ status: 'failed' });
  });
  test('a layer with red CI fails', () => {
    const s = stack([{ branch: 'a', commits: 1 }]);
    const file = join(s.gh, '1.json');
    writeFileSync(file, readFileSync(file, 'utf8').replace('"SUCCESS"', '"FAILURE"'));
    expect(deliver(s, 0)).toMatchObject({ status: 'failed' });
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
