import { describe, expect, test } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fakeTools, runScript, scratch, writeJson } from './helpers.ts';

type Options = { withPlan?: boolean; published?: boolean; recorded?: boolean; chained?: boolean; superseding?: boolean; broken?: string[]; loopRounds?: unknown[] };

/**
 * A checkout that started at `base` and holds the earlier run's work, an Archon CLI that names the
 * item and recorded the earlier run's start, the tools a preflight calls, and the earlier run's
 * artifacts with its plan. Its build state is the caller's.
 */
function earlierRun({ withPlan = true, published = false, recorded = true, chained = false, superseding = false, broken = [], loopRounds }: Options = {}) {
  const dir = scratch();
  const git = (...args: string[]) => execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', ...args], { cwd: dir, encoding: 'utf8' }).trim();
  git('init', '-q');
  writeFileSync(join(dir, '.git', 'info', 'exclude'), 'artifacts/\nold-run/\nbin/\nclaude/\norigin.git/\n');
  git('commit', '-q', '--allow-empty', '-m', 'base');
  const base = git('rev-parse', 'HEAD');
  writeFileSync(join(dir, 'u1.txt'), 'U1');
  git('add', 'u1.txt');
  git('commit', '-q', '-m', 'U1 work');
  const work = git('rev-parse', 'HEAD');
  // An agent of the earlier run could move refs or rewrite its artifacts: the base is read from neither.
  git('update-ref', 'refs/remotes/origin/main', work);
  const bin = join(dir, 'bin');
  fakeTools(bin, broken);
  // `workflow runs --item-of` names the item; `workflow get` gives Archon's record of a run. A
  // chained earlier run adopted the first one and started on its work. A first run that superseded
  // another started on a fresh checkout: the one it replaced is no part of the chain.
  const first = JSON.stringify(
    recorded
      ? {
          checkout_baseline: { commit: base },
          metadata: { inputs: { task: 'Fix the sidebar' }, ...(superseding ? { continuation: { mode: 'supersede' } } : {}) },
          ...(superseding ? { adopted_from_run_id: 'replaced-run' } : {}),
          ...(loopRounds ? { loop_rounds: loopRounds } : {}),
        }
      : {},
  );
  const earlier = chained
    ? JSON.stringify({ adopted_from_run_id: 'first-run', checkout_baseline: { commit: work }, metadata: { inputs: { task: 'An earlier note' }, continuation: { mode: 'adopt' } } })
    : first;
  const replaced = JSON.stringify({ checkout_baseline: { commit: work }, metadata: { inputs: { task: 'Another task' } } });
  writeFileSync(
    join(bin, 'archon'),
    `#!/bin/sh\nif [ "$2" = get ] && [ "$3" = first-run ]; then echo '${first}'; elif [ "$2" = get ] && [ "$3" = replaced-run ]; then echo '${replaced}'; elif [ "$2" = get ]; then echo '${earlier}'; else echo '{"item":{"key":"PPW-373"}}'; fi\n`,
    { mode: 0o755 },
  );
  mkdirSync(join(dir, 'claude'));
  const old = join(dir, 'old-run');
  mkdirSync(old, { recursive: true });
  writeFileSync(join(old, 'doc.md'), '# Plan\n\n- R1. Sidebar.\n');
  if (published) {
    writeJson(join(old, 'ship', 'prs.json'), [{ url: 'https://github.com/o/r/pull/1', base: 'main', head: 'feature/ppw-373' }]);
    // GitHub's copy of the published branch holds a fix delivery pushed after the run's own branch.
    const origin = join(dir, 'origin.git');
    execFileSync('git', ['init', '-q', '--bare', origin]);
    git('remote', 'add', 'origin', origin);
    git('push', '-q', 'origin', `${work}:refs/heads/feature/ppw-373`);
    git('branch', 'feature/ppw-373', work);
    git('commit', '-q', '--allow-empty', '-m', 'delivery fix');
    git('push', '-q', 'origin', 'HEAD:refs/heads/feature/ppw-373');
    git('reset', '-q', '--hard', work);
  }
  if (withPlan) {
    writeJson(join(old, 'plan', 'units.json'), [{ id: 'U1', title: 'one', depends_on: [] }, { id: 'U2', title: 'two', depends_on: ['U1'] }]);
    writeFileSync(join(old, 'plan', 'approved-doc.md'), '# Plan\n');
  }
  const env = { ARCHON_CLI_COMMAND: JSON.stringify([join(bin, 'archon')]), PATH: `${bin}:${process.env.PATH}`, CLAUDE_CONFIG_DIR: join(dir, 'claude'), ADOPTED_RUN_DIR: old };
  const start = (task: string) => runScript('engineer/scripts/start.ts', { spec: 'null', task }, { artifacts: join(dir, 'artifacts'), cwd: dir, env });
  const state = () => JSON.parse(readFileSync(join(dir, 'artifacts', 'build', 'state.json'), 'utf8'));
  const check = () => JSON.parse(readFileSync(join(dir, 'artifacts', 'check', 'state.json'), 'utf8'));
  return { artifacts: join(dir, 'artifacts'), base, work, old, dir, bin, git, start, state, check };
}
type Run = ReturnType<typeof earlierRun>;

/** A build state as a pack before 0.10.0 wrote it: per-unit reviews, and a blocked unit when `blocked`. */
function oldBuild(run: Run, blocked: boolean) {
  writeJson(join(run.old, 'build', 'state.json'), {
    units: [
      { id: 'U1', title: 'one', depends_on: [], status: blocked ? 'blocked' : 'done', start_sha: run.base, rounds: 1, checks: 3, consults: 0, mode: 'fix', findings: 'Read the log', guidance: '', reviewed_sha: run.work, review: '/r/findings.md', serious: [{ id: 'C2-1', title: 'open' }] },
      { id: 'U2', title: 'two', depends_on: ['U1'], status: blocked ? 'pending' : 'done', start_sha: null, rounds: 1, checks: 0, consults: 0, mode: 'fix', findings: '', guidance: '' },
    ],
    blocked: blocked ? 'U1: still failing project checks after 3 rounds.' : '',
    token: 'U1-1',
    applied: ['U1-1'],
    carried: [],
  });
}

/** A build state this pack wrote: every unit done and the one pull request's loop `phase`. */
function newBuild(run: Run, phase: string, unitsDone = 2) {
  const unit = (id: string, done: boolean) => ({ id, title: id, depends_on: [], status: done ? 'done' : 'pending', start_sha: done ? run.base : null, attempts: 0, consults: 0, mode: 'implement', findings: '', guidance: '' });
  const loop = { key: 'pr-1', scope: 'whole change', start: run.base, goal: 'g', phase, round: 2, report: '/r2.md', list: '', previous: '', code: 1, profile: 'final', confirming: false, checks: '', before: '', fix_failures: 0, note: '', ...(phase === 'done' ? { outcome: 'clean after 2 rounds' } : {}) };
  writeJson(join(run.old, 'build', 'state.json'), { units: [unit('U1', unitsDone > 0), unit('U2', unitsDone > 1)], loops: unitsDone > 1 ? [loop] : [null], token: 't', applied: ['t'], last_done: 'U2' });
}

describe('a run that goes on from an earlier one', () => {
  test('takes over the plan, and a unit an earlier pack blocked goes on from its work with why it stopped and the note', () => {
    const run = earlierRun();
    oldBuild(run, true);
    const result = run.start('The failing test is not ours: it was fixed on main.');
    expect(result.output).toMatchObject({ base: run.base, adopted: true, has_spec: false, task_key: 'PPW-373' });
    // Research, plan and checks work on the first run's task; the note says how to go on.
    expect(String(result.output?.task)).toStartWith('Fix the sidebar\n\n');
    expect(String(result.output?.task)).toContain('fixed on main');
    expect(readFileSync(join(run.artifacts, 'plan', 'approved-doc.md'), 'utf8')).toBe('# Plan\n');
    const state = run.state();
    expect(Object.keys(state)).not.toContain('blocked');
    expect(state.units[0]).toMatchObject({ status: 'pending', mode: 'retry', attempts: 0, consults: 0, start_sha: run.base });
    expect(state.units[0].guidance).toContain('The earlier run stopped here: U1: still failing project checks');
    expect(state.units[0].guidance).toContain('A person continued the run with this note: The failing test is not ours');
    expect(state.units[1]).toMatchObject({ status: 'pending', mode: 'implement', guidance: '' });
  });

  test('finished units are never reopened: a done build goes on to its final check, which gets the note', () => {
    const run = earlierRun();
    oldBuild(run, false);
    run.start('Merge origin/main: the flaky test is fixed there.');
    const state = run.state();
    expect(state.units.map((u: { status: string }) => u.status)).toEqual(['done', 'done']);
    expect(state.loops[0]).toMatchObject({ phase: 'done' });
    const check = run.check();
    expect(check).toMatchObject({ phase: 'fix', fix_base: '' });
    expect(readFileSync(check.findings, 'utf8')).toContain('Merge origin/main');
  });

  test('a review loop under way keeps its rounds, and its next round reads the note', () => {
    const run = earlierRun();
    newBuild(run, 'fix');
    run.start('Keep the old API.');
    const state = run.state();
    expect(state.units.map((u: { status: string }) => u.status)).toEqual(['done', 'done']);
    expect(state.loops[0]).toMatchObject({ phase: 'fix', round: 2, report: '/r2.md', code: 1, note: 'Keep the old API.' });
    expect(existsSync(join(run.artifacts, 'check', 'state.json'))).toBe(false);
  });

  test('a build with units left gives the note to the next unit, and keeps the done ones', () => {
    const run = earlierRun();
    newBuild(run, 'simplify', 1);
    run.start('Use the v2 endpoint.');
    const state = run.state();
    expect(state.units[0]).toMatchObject({ status: 'done' });
    expect(state.units[1]).toMatchObject({ status: 'pending', guidance: 'A person continued the run with this note: Use the v2 endpoint.' });
  });

  test('a final check that failed to deliver goes on from validation; one under way keeps its place', () => {
    const run = earlierRun();
    newBuild(run, 'done');
    writeJson(join(run.old, 'check', 'state.json'), { phase: 'done', outcome: 'failed', reason: 'push refused', fixes: 2, token: 't', applied: ['t'] });
    run.start('');
    expect(run.check()).toMatchObject({ phase: 'validate', outcome: '', reason: '', fixes: 2 });

    const gated = earlierRun();
    newBuild(gated, 'done');
    writeJson(join(gated.old, 'check', 'state.json'), { phase: 'done', outcome: 'not-published', reason: 'gate', fixes: 3, gate_fixes: 2, token: 't', applied: ['t'] });
    gated.start('');
    expect(gated.check()).toMatchObject({ phase: 'validate', outcome: '', fixes: 3, gate_fixes: 0 });

    // Code a gate refused, handed over as it was, is fixed before it is pushed again.
    const unchanged = earlierRun();
    newBuild(unchanged, 'done');
    const refusal = join(unchanged.old, 'ship', 'refusal-1.md');
    mkdirSync(join(unchanged.old, 'ship'), { recursive: true });
    writeFileSync(refusal, 'src/a.ts:3 comment retells the code');
    const refusedTree = unchanged.git('rev-parse', 'HEAD^{tree}');
    writeJson(join(unchanged.old, 'ship', 'refused.json'), [{ tree: refusedTree, refusal }]);
    // Stopped after delivery recorded the refusal and before the check did: its state still validates.
    writeJson(join(unchanged.old, 'check', 'state.json'), { phase: 'validate', fixes: 3, gate_fixes: 2, token: 't', applied: [] });
    unchanged.start('Also rename the helper.');
    const check = unchanged.check();
    expect(check).toMatchObject({ phase: 'fix', fix_origin: 'gate', gate_fixes: 1, fixes: 3 });
    const findings = readFileSync(check.findings, 'utf8');
    expect(findings).toContain(`It is in ${join(unchanged.artifacts, 'ship', 'refusal-1.md')}`);
    expect(findings).toContain('Also rename the helper.');

    // Stopped after the publisher saved the gate's output and before delivery recorded it.
    const pending = earlierRun();
    newBuild(pending, 'done');
    mkdirSync(join(pending.old, 'ship'), { recursive: true });
    writeFileSync(join(pending.old, 'ship', 'refusal.md'), 'src/b.ts:1 retells the code');
    writeJson(join(pending.old, 'check', 'state.json'), { phase: 'validate', fixes: 1, retried: 'f1', token: 't', applied: [] });
    pending.start('');
    const recorded = JSON.parse(readFileSync(join(pending.artifacts, 'ship', 'refused.json'), 'utf8')) as { tree: string; refusal: string }[];
    expect(recorded).toEqual([{ tree: pending.git('rev-parse', 'HEAD^{tree}'), refusal: expect.stringMatching(/ship\/refusal-\d+\.md$/) }]);
    expect(readFileSync(recorded[0].refusal, 'utf8')).toBe('src/b.ts:1 retells the code');
    expect(existsSync(join(pending.artifacts, 'ship', 'refusal.md'))).toBe(false);
    expect(pending.check()).toMatchObject({ phase: 'fix', fix_origin: 'gate', gate_fixes: 1, retried: '' });

    const reviewing = earlierRun();
    newBuild(reviewing, 'done');
    const loop = { key: 'check-fixes-1', scope: 'whole change', start: reviewing.base, goal: 'g', phase: 'review', round: 1, report: '', list: '', previous: '', code: null, profile: 'final', confirming: false, checks: '', before: '', fix_failures: 0, note: '' };
    writeJson(join(reviewing.old, 'check', 'state.json'), { phase: 'review', loop, fixes: 1 });
    reviewing.start('Mind the cache.');
    expect(reviewing.check()).toMatchObject({ phase: 'review', fixes: 1, loop: { key: 'check-fixes-1', round: 1, note: 'Mind the cache.' } });
  });

  test("moves a step listed in an iteration stopped before its record are kept, by full commit", () => {
    const run = earlierRun();
    oldBuild(run, true);
    const step = (id: string, iteration: number, output: unknown) => ({ node_id: `build__units.${id}`, state: 'completed', output, loop_group_path: [{ groupId: 'build__units', iteration }] });
    writeJson(join(run.old, '.archon', 'node-outcomes', 'a.json'), {
      nodes: [step('record', 2, {}), step('implement', 3, { status: 'complete', moves: [{ commit: run.work.slice(0, 8), into: run.base.slice(0, 8) }] })],
    });
    run.start('Go on.');
    expect(run.state().moves).toEqual([{ commit: run.work, into: run.base }]);
    const recorded = earlierRun();
    oldBuild(recorded, true);
    writeJson(join(recorded.old, '.archon', 'node-outcomes', 'a.json'), { nodes: [step('record', 3, {}), step('fix', 3, { status: 'fixed', moves: [{ commit: recorded.work, into: recorded.base }] })] });
    recorded.start('Go on.');
    expect(recorded.state().moves).toBeUndefined();
  });

  test("moves a step listed in an iteration Archon recorded after its last snapshot are kept", () => {
    const step = (id: string, iteration: number) => ({ node_id: `build__units.${id}`, state: 'completed', output: {}, loop_group_path: [{ groupId: 'build__units', iteration }] });
    const probe = earlierRun();
    const loopRounds = [{ loop_group_path: [{ groupId: 'build__units', iteration: 3 }], nodes: [{ node_id: 'build__units.implement', state: 'completed', structured_output: { status: 'complete', moves: [{ commit: probe.work, into: probe.base }] } }] }];
    const run = earlierRun({ loopRounds });
    oldBuild(run, true);
    writeJson(join(run.old, '.archon', 'node-outcomes', 'a.json'), { nodes: [step('record', 2)] });
    run.start('Go on.');
    expect(run.state().moves).toHaveLength(1);
  });

  test('moves a fix of the final check listed before the run stopped go to the next placement', () => {
    const run = earlierRun();
    newBuild(run, 'done');
    writeJson(join(run.old, 'check', 'state.json'), { phase: 'review', fix_moves: [{ commit: 'a1', into: 'b1' }] });
    const step = (id: string, iteration: number, output: unknown) => ({ node_id: `check__rounds.${id}`, state: 'completed', output, loop_group_path: [{ groupId: 'check__rounds', iteration }] });
    writeJson(join(run.old, '.archon', 'node-outcomes', 'a.json'), { nodes: [step('apply', 1, {}), step('fix-round', 2, { status: 'fixed', moves: [{ commit: 'c2', into: 'd2' }] })] });
    run.start('');
    expect(run.check().fix_moves).toEqual([{ commit: 'a1', into: 'b1' }, { commit: 'c2', into: 'd2' }]);
  });

  test('a run that adopted another started on its work: the base is the first run\'s', () => {
    const run = earlierRun({ chained: true });
    oldBuild(run, true);
    const output = run.start('go on').output;
    expect(output).toMatchObject({ base: run.base, adopted: true });
    expect(String(output?.task)).toStartWith('Fix the sidebar\n\n');
  });

  test('a chain ends at a run that superseded another: that run started on a fresh checkout', () => {
    const run = earlierRun({ chained: true, superseding: true });
    oldBuild(run, true);
    expect(run.start('go on').output).toMatchObject({ base: run.base, adopted: true });
  });

  test('is refused without Archon\'s record of where the earlier run started', () => {
    const run = earlierRun({ recorded: false });
    oldBuild(run, true);
    const result = run.start('go on');
    expect(result.output).toBeNull();
    expect(result.stderr).toContain('no record of the commit');
  });

  test('is refused when the earlier run has no plan', () => {
    const result = earlierRun({ withPlan: false }).start('go on');
    expect(result.output).toBeNull();
    expect(result.stderr).toContain('has no plan to go on from');
  });

  test('is refused when the earlier run opened its pull requests without a final check of this pack, but not with one', () => {
    const run = earlierRun({ published: true });
    oldBuild(run, false);
    const result = run.start('go on');
    expect(result.output).toBeNull();
    expect(result.stderr).toContain('continue the work in them');
    const ours = earlierRun({ published: true });
    newBuild(ours, 'done');
    writeJson(join(ours.old, 'check', 'state.json'), { phase: 'validate', pr_urls: ['https://github.com/o/r/pull/1'] });
    expect(ours.start('go on').output).toMatchObject({ adopted: true });
  });

  test('a published run of this pack keeps its pull requests, and its state names the copied files', () => {
    const run = earlierRun({ published: true });
    newBuild(run, 'done');
    const findings = join(run.old, 'check', 'findings-1.md');
    writeJson(join(run.old, 'check', 'state.json'), { phase: 'validate', findings, pr_urls: ['https://github.com/o/r/pull/1'] });
    writeFileSync(findings, 'R1 not met');
    const branch = run.git('branch', '--show-current');
    expect(run.start('').output).toMatchObject({ adopted: true });
    expect(JSON.parse(readFileSync(join(run.artifacts, 'ship', 'prs.json'), 'utf8'))).toHaveLength(1);
    expect(run.check().findings).toBe(join(run.artifacts, 'check', 'findings-1.md'));
    // Archon adopts a run only on its own branch: the run stays there, brought up to GitHub's copy.
    expect(run.git('branch', '--show-current')).toBe(branch);
    expect(readFileSync(join(run.artifacts, 'run-branch'), 'utf8')).toBe(branch);
    expect(run.git('log', '-1', '--format=%s')).toBe('delivery fix');
    expect(run.git('rev-parse', 'feature/ppw-373')).toBe(run.git('rev-parse', 'HEAD'));
  });

  test('a published run whose placement rewrote the stack before pushing keeps its local branch; an unexplained one is refused', () => {
    const rewrite = (vouched: boolean) => {
      const run = earlierRun({ published: true });
      newBuild(run, 'done');
      writeJson(join(run.old, 'check', 'state.json'), { phase: 'validate', pr_urls: ['https://github.com/o/r/pull/1'] });
      run.git('reset', '-q', '--hard', run.base);
      run.git('commit', '-q', '--allow-empty', '-m', 'placed fix');
      const placed = run.git('rev-parse', 'HEAD');
      run.git('branch', '-f', 'feature/ppw-373', placed);
      // As placement writes it: the top it set as HEAD, and the top GitHub still shows.
      const github = run.git('ls-remote', 'origin', 'refs/heads/feature/ppw-373').split('\t')[0];
      if (vouched) writeJson(join(run.old, 'build', 'placed.json'), { refs: { HEAD: placed }, top_before: github, moves: [] });
      return { run, placed, result: run.start('') };
    };
    const kept = rewrite(true);
    expect(kept.result.output).toMatchObject({ adopted: true });
    expect(kept.run.git('rev-parse', 'HEAD')).toBe(kept.placed);
    const refused = rewrite(false);
    expect(refused.result.status).not.toBe(0);
    expect(refused.result.stderr).toContain("its branch cannot be brought up to the top one's branch feature/ppw-373");
  });

  test('a note on a fix under way is added to its findings, and the fix keeps where its commits start', () => {
    const run = earlierRun();
    newBuild(run, 'done');
    const findings = join(run.old, 'check', 'findings-1.md');
    writeJson(join(run.old, 'check', 'state.json'), { phase: 'fix', findings, fix_base: run.base, fixes: 1 });
    writeFileSync(findings, 'R1 not met');
    run.start('Mind the cache.');
    const check = run.check();
    expect(check).toMatchObject({ phase: 'fix', fix_base: run.base, findings: join(run.artifacts, 'check', 'findings-1.md') });
    expect(readFileSync(check.findings, 'utf8')).toBe('R1 not met\n\nA person continued the run after it stopped, with this note. Do what it asks too:\n\nMind the cache.\n');
  });

  test("the earlier run's app process IDs are not taken over", () => {
    const run = earlierRun();
    oldBuild(run, false);
    mkdirSync(join(run.old, 'qa'), { recursive: true });
    writeFileSync(join(run.old, 'qa', 'app.pids'), '4242\n');
    writeFileSync(join(run.old, 'qa', 'AE1.webm'), 'video');
    run.start('Go on.');
    expect(existsSync(join(run.artifacts, 'qa', 'app.pids'))).toBe(false);
    expect(readFileSync(join(run.artifacts, 'qa', 'AE1.webm'), 'utf8')).toBe('video');
  });
});

describe('the final check of a run from an earlier pack', () => {
  // The node outcomes of a final check that ran two rounds: the second fixed what the first found
  // and stopped after its fix, before placing it.
  function stoppedAfterFix(run: Run, options: { judged?: string; placed?: boolean; integrateFailed?: boolean; noRequirements?: boolean; fingerprint?: string; laterQa?: boolean; qaUnfinished?: boolean; qaProblem?: string; qaReport?: string; noQa?: boolean } = {}) {
    const node = (id: string, output: unknown, round: number, state = 'completed') => ({ node_id: `check__rounds.${id}`, state, output, loop_group_path: [{ groupId: 'check__rounds', iteration: round }] });
    writeJson(join(run.old, 'check', 'findings-1.md'), 'R1 not met');
    const nodes = [
      node('integrate', { ran: true, passed: !options.integrateFailed, log: '/l.log' }, 1),
      node('snapshot', { sha: options.judged ?? run.base, clean: true, problems: '' }, 1),
      ...(options.fingerprint ? [node('reuse', { hit: false, saved: '', note: '', fingerprint: options.fingerprint }, 1)] : []),
      node('code-review', { complete: true, clean: false, blocking: 1, report: '/r.md' }, 1),
      ...(options.noRequirements ? [] : [node('requirements', { items: [{ id: 'R1', status: 'not-met', evidence: 'x' }] }, 1)]),
      { node_id: 'check__context', state: 'completed', output: { ui: true }, loop_group_path: [] },
      ...(options.noQa ? [] : options.qaUnfinished ? [node('qa__start', { started: true }, 1)] : [node('qa__finish', { ran: !options.qaProblem, passed: !options.qaProblem, report: options.qaReport ?? '/qa.md', problem: options.qaProblem ?? '' }, 1)]),
      node('round', { next: 'fix', findings: '/elsewhere/check/findings-1.md', round: 1 }, 1),
      node('fix', { status: 'complete', summary: 'fixed', blocker: '', moves: [{ commit: run.work, into: run.base }] }, 2),
      ...(options.placed ? [node('place', { moved: true, status: 'placed', findings: '' }, 2)] : []),
      // The next round's QA started, which moves the earlier recordings aside.
      ...(options.laterQa ? [node('qa__start', { started: true }, 2)] : []),
    ];
    writeJson(join(run.old, '.archon', 'node-outcomes', 'a.json'), { run_id: 'old', first_failed_node: null, nodes });
  }

  test('its fixes since the last completed code review go through the review loop first, then validation', () => {
    const run = earlierRun();
    oldBuild(run, false);
    stoppedAfterFix(run);
    run.start('');
    const check = run.check();
    expect(check).toMatchObject({ phase: 'review', fixes: 1, fix_moves: [{ commit: run.work, into: run.base }], findings: join(run.artifacts, 'check', 'findings-1.md') });
    expect(check.loop).toMatchObject({ key: 'check-fixes-1', scope: 'whole change', start: run.base, phase: 'review' });
    expect(check.loop.goal).toContain('listed in context/findings-1.md');
  });

  test('fixes of several rounds since that review are reviewed against the findings of each', () => {
    const run = earlierRun();
    oldBuild(run, false);
    const node = (id: string, output: unknown, round: number) => ({ node_id: `check__rounds.${id}`, state: 'completed', output, loop_group_path: [{ groupId: 'check__rounds', iteration: round }] });
    writeJson(join(run.old, '.archon', 'node-outcomes', 'a.json'), {
      nodes: [
        node('snapshot', { sha: run.base, clean: true, problems: '' }, 1),
        node('code-review', { complete: true, clean: false, blocking: 5, report: '/r.md' }, 1),
        node('round', { next: 'fix', findings: '/x/check/findings-1.md', round: 1 }, 1),
        node('fix', { status: 'complete', summary: '', blocker: '', moves: [] }, 2),
        node('place', { moved: false, status: 'failed', findings: 'conflict' }, 2),
        node('round', { next: 'fix', findings: '/x/check/findings-2.md', round: 2 }, 2),
        node('fix', { status: 'complete', summary: '', blocker: '', moves: [] }, 3),
      ],
    });
    run.start('');
    const check = run.check();
    expect(check).toMatchObject({ phase: 'review', fixes: 2, findings: `${join(run.artifacts, 'check', 'findings-1.md')}, ${join(run.artifacts, 'check', 'findings-2.md')}` });
    expect(check.loop.goal).toContain('listed in context/findings-1.md and context/findings-2.md');
  });

  test('code the last review already judged goes straight to validation, and a placed fix has no moves left', () => {
    const run = earlierRun();
    oldBuild(run, false);
    stoppedAfterFix(run, { judged: run.work, placed: true });
    run.start('');
    expect(run.check()).toMatchObject({ phase: 'validate', fixes: 1, fix_moves: null, loop: null });
  });

  const settings = { qa_start_command: '', qa_apps: '', qa_devices: '', qa_ready_path: '' };
  const reuse = (artifacts: string, cwd: string) => runScript('engineer-check/scripts/reuse.ts', settings, { artifacts, cwd }).output;

  test('its last validation of clean, checked code is kept for the same code and documents it judged', () => {
    const run = earlierRun();
    oldBuild(run, false);
    stoppedAfterFix(run, { judged: run.work, placed: true, fingerprint: String(reuse(run.old, run.dir)?.fingerprint) });
    run.start('');
    expect(JSON.parse(String(reuse(run.artifacts, run.dir)?.saved))).toMatchObject({ requirements: { items: [{ id: 'R1', status: 'not-met' }] }, qa: { passed: true } });
    writeFileSync(join(run.artifacts, 'doc.md'), '# Plan\n\n- R1. Sidebar, changed.\n');
    expect(reuse(run.artifacts, run.dir)).toMatchObject({ hit: false });
  });

  test('a validation an earlier pack fingerprinted with its carried findings still matches', () => {
    const run = earlierRun();
    oldBuild(run, false);
    writeFileSync(join(run.old, 'build', 'carried.md'), 'No findings carried from the build.\n');
    // As pack 0.9.8 computed it: the tree, its five documents and the four QA settings.
    const read = (file: string) => (existsSync(join(run.old, file)) ? readFileSync(join(run.old, file), 'utf8') : '');
    const documents = ['plan/approved-doc.md', 'plan/scenario-ids.json', 'doc.md', 'qa/scenarios.md', 'build/carried.md'].map(read);
    const tree = run.git('rev-parse', 'HEAD^{tree}');
    const fingerprint = createHash('sha256').update(JSON.stringify({ tree, documents, qa: ['', '', '', ''] })).digest('hex');
    stoppedAfterFix(run, { judged: run.work, placed: true, fingerprint });
    run.start('');
    expect(reuse(run.artifacts, run.dir)).toMatchObject({ hit: true });
  });

  test('a document a later fixer amended after the round is validated again', () => {
    const run = earlierRun();
    oldBuild(run, false);
    stoppedAfterFix(run, { judged: run.work, placed: true, fingerprint: String(reuse(run.old, run.dir)?.fingerprint) });
    writeFileSync(join(run.old, 'doc.md'), '# Plan\n\n- R1. Sidebar, amended by the fixer.\n');
    run.start('');
    expect(reuse(run.artifacts, run.dir)).toMatchObject({ hit: false });
  });

  test('a round that recorded no fingerprint, or whose QA a later round moved aside, is not kept', () => {
    for (const option of [{}, { laterQa: true }]) {
      const run = earlierRun();
      oldBuild(run, false);
      const fingerprint = 'laterQa' in option ? String(reuse(run.old, run.dir)?.fingerprint) : undefined;
      stoppedAfterFix(run, { judged: run.work, placed: true, fingerprint, ...option });
      run.start('');
      expect(existsSync(join(run.artifacts, 'check', 'saved.json'))).toBe(false);
    }
  });

  test('a round of a UI change whose blind QA could not run on the machine, or had no QA, is not kept', () => {
    for (const option of [{ qaProblem: 'tool-missing' }, { qaProblem: 'app-failed' }, { qaProblem: 'environment' }, { noQa: true }]) {
      const run = earlierRun();
      oldBuild(run, false);
      stoppedAfterFix(run, { judged: run.work, placed: true, fingerprint: String(reuse(run.old, run.dir)?.fingerprint), ...option });
      run.start('');
      expect(existsSync(join(run.artifacts, 'check', 'saved.json'))).toBe(false);
    }
  });

  test('a round whose every QA check was blocked, which an earlier pack called failed QA, is not kept', () => {
    const kept = (lines: string) => {
      const run = earlierRun();
      oldBuild(run, false);
      const report = join(run.old, 'qa', 'report.md');
      mkdirSync(join(run.old, 'qa'), { recursive: true });
      writeFileSync(report, `# Blind QA\n\n0 of 2 scenarios passed.\n\n${lines}\n`);
      stoppedAfterFix(run, { judged: run.work, placed: true, fingerprint: String(reuse(run.old, run.dir)?.fingerprint), qaProblem: 'failed', qaReport: report });
      run.start('');
      return existsSync(join(run.artifacts, 'check', 'saved.json'));
    };
    expect(kept('- **AE1 (desktop): BLOCKED**. The upload was refused.\n- **AE2 (desktop): BLOCKED**. Same.')).toBe(false);
    expect(kept('- **AE1 (desktop): FAIL**. The total is wrong.\n- **AE2 (desktop): BLOCKED**. Needs AE1.')).toBe(true);
  });

  test('a validation a 0.10 run saved whose every QA check was blocked is not taken', () => {
    const run = earlierRun();
    newBuild(run, 'done');
    const report = join(run.old, 'qa', 'report.md');
    mkdirSync(join(run.old, 'qa'), { recursive: true });
    writeFileSync(report, '# Blind QA\n\n- **AE1 (desktop): BLOCKED**. Upload refused.\n');
    writeJson(join(run.old, 'check', 'saved.json'), { fingerprint: 'f', run: 'old', round: 1, outputs: { requirements: { items: [] }, qa: { ran: true, passed: false, report, problem: 'failed' } } });
    writeJson(join(run.old, 'check', 'state.json'), { phase: 'done', outcome: 'failed', reason: 'push refused', fixes: 3, token: 't', applied: ['t'] });
    run.start('');
    expect(existsSync(join(run.artifacts, 'check', 'saved.json'))).toBe(false);
  });

  test('a round whose blind QA started and did not finish is not kept', () => {
    const run = earlierRun();
    oldBuild(run, false);
    stoppedAfterFix(run, { judged: run.work, placed: true, fingerprint: String(reuse(run.old, run.dir)?.fingerprint), qaUnfinished: true });
    run.start('');
    expect(existsSync(join(run.artifacts, 'check', 'saved.json'))).toBe(false);
  });

  test('what its last code review left open, and the documentation findings it carried, become remarks', () => {
    const run = earlierRun();
    oldBuild(run, false);
    writeFileSync(
      join(run.old, 'build', 'carried.md'),
      '### bugs-1 (U5): The README names a removed flag\n\n- Where: README.md\n- Report: /r/01/findings.md\n\n### bugs-2 (U6): The guide names a missing store\n\n- Where: docs/ui.md\n- Report: /r/02/findings.md\n',
    );
    stoppedAfterFix(run, { judged: run.work, placed: true });
    run.start('');
    const texts = (JSON.parse(readFileSync(join(run.artifacts, 'remarks.json'), 'utf8')) as { text: string }[]).map(r => r.text);
    expect(texts).toEqual([
      'The code review of the earlier run left critical or major findings open: /r.md',
      'The earlier run carried this documentation finding to the end: bugs-1 (U5): The README names a removed flag (README.md)',
      'The earlier run carried this documentation finding to the end: bugs-2 (U6): The guide names a missing store (docs/ui.md)',
    ]);
  });

  test('fixes no completed code review judged go through the review loop from the commit the first one started on', () => {
    const run = earlierRun();
    oldBuild(run, false);
    const node = (id: string, output: unknown, round: number) => ({ node_id: `check__rounds.${id}`, state: 'completed', output, loop_group_path: [{ groupId: 'check__rounds', iteration: round }] });
    writeJson(join(run.old, '.archon', 'node-outcomes', 'a.json'), {
      nodes: [
        node('integrate', { ran: true, passed: false, log: '/l.log' }, 1),
        node('snapshot', { sha: run.base, clean: true, problems: '' }, 1),
        node('round', { next: 'fix', findings: '/x/check/findings-1.md', round: 1 }, 1),
        node('fix', { status: 'complete', summary: '', blocker: '', moves: [] }, 2),
      ],
    });
    run.start('');
    expect(run.check()).toMatchObject({ phase: 'review', loop: { start: run.base }, findings: join(run.artifacts, 'check', 'findings-1.md') });
  });

  test('a validation with failing checks or no requirements check is not kept', () => {
    for (const option of [{ integrateFailed: true }, { noRequirements: true }]) {
      const run = earlierRun();
      oldBuild(run, false);
      stoppedAfterFix(run, { judged: run.work, placed: true, fingerprint: String(reuse(run.old, run.dir)?.fingerprint), ...option });
      run.start('');
      expect(existsSync(join(run.artifacts, 'check', 'saved.json'))).toBe(false);
    }
  });
});

describe('the preflight of a run', () => {
  function machine(broken: string[] = []) {
    const dir = scratch();
    execFileSync('git', ['init', '-q'], { cwd: dir });
    execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-q', '--allow-empty', '-m', 'base'], { cwd: dir });
    execFileSync('git', ['config', 'user.email', 't@t'], { cwd: dir });
    const bin = join(dir, 'bin');
    fakeTools(bin, broken);
    mkdirSync(join(dir, 'claude'));
    const env = { PATH: `${bin}:${process.env.PATH}`, CLAUDE_CONFIG_DIR: join(dir, 'claude') };
    const run = (verify: string, extra: Record<string, string> = {}, inputs: Record<string, string> = {}) =>
      runScript('engineer/scripts/preflight.ts', { verify_command: verify, integration_command: '', ...inputs }, { artifacts: join(dir, 'artifacts'), cwd: dir, env: { ...env, ...extra } });
    return Object.assign(run, { dir });
  }

  test('a machine that is not ready refuses the run in its first minute, naming each problem', () => {
    const result = machine(['codex', 'claude'])('true');
    expect(result.status).not.toBe(0);
    expect(result.output).toBeNull();
    expect(result.stderr).toContain('The run did not start: this machine is not ready for it.');
    expect(result.stderr).toContain("Claude Code is not logged in for the shell the run's checks use");
    expect(result.stderr).toContain('Codex is not logged in');
    expect(result.stderr).toContain('Claude Code plugins missing');
    expect(result.stderr).toContain('PATH of the run:');
  });

  test('a machine that is not ready refuses at once, without trying the check commands', () => {
    const started = Date.now();
    expect(machine(['codex'])('sleep 100').output).toBeNull();
    expect(Date.now() - started).toBeLessThan(20_000);
  });

  test('a new run tries its check commands on the start commit, and a broken one refuses it', () => {
    const preflight = machine();
    expect(preflight('true').output).toEqual({ ready: true });
    const broken = preflight('pnpm-that-does-not-exist lint');
    expect(broken.output).toBeNull();
    expect(broken.stderr).toContain('The check command fails on the commit the run starts from: `pnpm-that-does-not-exist lint`');
  });

  test('a gate on the push the settings do not name refuses a new run; a continued run is warned', () => {
    const preflight = machine();
    writeJson(join(preflight.dir, '.claude', 'settings.json'), { hooks: { PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: 'scripts/gate.sh' }] }], PostToolUse: [{ matcher: 'Edit' }] } });
    writeFileSync(join(preflight.dir, '.git', 'hooks', 'pre-push'), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
    const refused = preflight('true');
    expect(refused.output).toBeNull();
    const id = `claude-pretooluse:${createHash('sha256').update('scripts/gate.sh').digest('hex').slice(0, 8)}`;
    expect(refused.stderr).toContain(`a hook publish_gates does not name as ${id} (.claude/settings.json, PreToolUse: scripts/gate.sh)`);
    expect(refused.stderr).toContain('does not name as git-pre-push');
    expect(preflight('true', {}, { publish_gates: `${id},git-pre-push` }).output).toEqual({ ready: true });
    // A second hook of a kind already named is a gate of its own.
    writeJson(join(preflight.dir, '.claude', 'settings.json'), { hooks: { PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: 'scripts/gate.sh' }, { type: 'command', command: 'scripts/other.sh' }] }] } });
    expect(preflight('true', {}, { publish_gates: `${id},git-pre-push` }).stderr).toContain('PreToolUse: scripts/other.sh');
    // A hook with no command is named by its settings, which the message does not show: they may hold a token.
    const http = { type: 'http', url: 'https://gate.example/check', headers: { Authorization: 'Bearer s3cret' } };
    writeJson(join(preflight.dir, '.claude', 'settings.json'), { hooks: { PreToolUse: [{ matcher: 'Bash', hooks: [http] }] } });
    const httpId = `claude-pretooluse:${createHash('sha256').update(JSON.stringify(http)).digest('hex').slice(0, 8)}`;
    const unnamed = preflight('true', {}, { publish_gates: 'git-pre-push' }).stderr;
    expect(unnamed).toContain(`as ${httpId} (.claude/settings.json, PreToolUse: a http hook)`);
    expect(unnamed).not.toContain('s3cret');
    writeJson(join(preflight.dir, '.claude', 'settings.json'), { hooks: { PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: 'scripts/gate.sh' }] }] } });
    const continued = preflight('true', { ADOPTED_RUN_DIR: '/old-run' });
    expect(continued.output).toEqual({ ready: true });
    expect(continued.stderr).toContain(`Warning: The repository gates pushes with a hook publish_gates does not name as ${id}`);
  });

  test('blind QA that cannot sign in or lacks its files refuses the run', () => {
    const preflight = machine();
    mkdirSync(join(preflight.dir, 'fixtures'));
    const qa = { qa_start_command: 'node server.js', qa_login: 'Sign in with $QA_EMAIL and $QA_PASSWORD.', qa_fixtures: 'fixtures' };
    const refused = preflight('true', { QA_EMAIL: 'qa@example.com' }, qa);
    expect(refused.stderr).toContain('qa_login names QA_PASSWORD, which the run\'s environment does not set');
    expect(refused.stderr).toContain('qa_fixtures: fixtures has no files.');
    const outside = preflight('true', { QA_EMAIL: 'q', QA_PASSWORD: 'p' }, { ...qa, qa_fixtures: '../elsewhere, /etc, absent' });
    expect(outside.stderr).toContain('qa_fixtures: ../elsewhere is outside the repository.');
    expect(outside.stderr).toContain('qa_fixtures: /etc is outside the repository.');
    expect(outside.stderr).toContain('qa_fixtures: absent is not a folder of the checkout.');
    mkdirSync(join(preflight.dir, 'outside', 'pdf'), { recursive: true });
    writeFileSync(join(preflight.dir, 'outside', 'pdf', 'x.pdf'), 'x');
    symlinkSync(join(preflight.dir, 'outside'), join(preflight.dir, 'via-link'));
    expect(preflight('true', { QA_EMAIL: 'q', QA_PASSWORD: 'p' }, { ...qa, qa_fixtures: 'via-link/pdf' }).output).toEqual({ ready: true });
    symlinkSync('/etc', join(preflight.dir, 'etc-link'));
    expect(preflight('true', { QA_EMAIL: 'q', QA_PASSWORD: 'p' }, { ...qa, qa_fixtures: 'etc-link/ssl' }).stderr).toContain('qa_fixtures: etc-link/ssl is outside the repository.');
    symlinkSync('/etc/hostname', join(preflight.dir, 'fixtures', 'linked'));
    expect(preflight('true', { QA_EMAIL: 'q', QA_PASSWORD: 'p' }, qa).stderr).toContain('qa_fixtures: fixtures has no files.');
    writeFileSync(join(preflight.dir, 'fixtures', 'one.pdf'), 'pdf');
    expect(preflight('true', { QA_EMAIL: 'qa@example.com', QA_PASSWORD: 'p' }, qa).output).toEqual({ ready: true });
    expect(preflight('true', {}, { ...qa, qa_start_command: '' }).output).toEqual({ ready: true });
  });

  test('a continued run is not refused for a check that fails on its earlier work, which it names', () => {
    const result = machine()('pnpm-that-does-not-exist lint', { ADOPTED_RUN_DIR: '/old-run' });
    expect(result.output).toEqual({ ready: true });
    expect(result.stderr).toContain('Warning: The check command fails on the work the run goes on from: `pnpm-that-does-not-exist lint`');
  });
});

describe('the research of a run', () => {
  const classification = { kind: 'bug', size: 'small', ui: false, enough: true, missing: '', summary: 'one line' };
  const result = (saved: unknown, found: unknown, artifacts: string) =>
    runScript('engineer-research/scripts/result.ts', { saved: JSON.stringify(saved), found: JSON.stringify(found) }, { artifacts }).output;

  test('a run that goes on from an earlier one reuses its saved classification', () => {
    const artifacts = join(scratch(), 'artifacts');
    writeJson(join(artifacts, 'research.json'), classification);
    const saved = runScript('engineer-research/scripts/saved.ts', { adopted: 'true' }, { artifacts }).output;
    expect(saved).toMatchObject({ adopted: true, reuse: true });
    expect(result(saved, null, artifacts)).toEqual({ ...classification, adopted: true });
  });

  test('an earlier run that saved none is researched again, and its plan means the input was enough', () => {
    const artifacts = join(scratch(), 'artifacts');
    const saved = runScript('engineer-research/scripts/saved.ts', { adopted: 'true' }, { artifacts }).output;
    expect(saved).toEqual({ adopted: true, reuse: false, research: '' });
    expect(result(saved, { ...classification, enough: false, missing: 'scope' }, artifacts)).toEqual({ ...classification, adopted: true });
  });

  test('new research is saved for a later run', () => {
    const artifacts = join(scratch(), 'artifacts');
    const saved = runScript('engineer-research/scripts/saved.ts', { adopted: 'false' }, { artifacts }).output;
    const missing = { ...classification, enough: false, missing: 'scope' };
    expect(result(saved, missing, artifacts)).toEqual({ ...missing, adopted: false });
    expect(JSON.parse(readFileSync(join(artifacts, 'research.json'), 'utf8'))).toEqual(missing);
  });
});
