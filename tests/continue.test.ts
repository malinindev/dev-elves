import { describe, expect, test } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fakePlaywright, fakeTools, runScript, scratch, writeJson } from './helpers.ts';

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
    expect(state.units[0]).toMatchObject({ status: 'pending', start_sha: run.base });
    expect(state.units[0].guidance).toContain('The earlier run stopped here: U1: still failing project checks');
    expect(state.units[0].guidance).toContain('A person continued the run with this note: The failing test is not ours');
    expect(state.units[1]).toMatchObject({ status: 'pending', start_sha: null, guidance: '' });
  });

  test('finished units are never reopened: a done build goes on to validation, which reads the note', () => {
    const run = earlierRun();
    oldBuild(run, false);
    run.start('Merge origin/main: the flaky test is fixed there.');
    const state = run.state();
    expect(state.units.map((u: { status: string }) => u.status)).toEqual(['done', 'done']);
    expect(state.loops[0]).toMatchObject({ phase: 'done' });
    expect(readFileSync(join(run.artifacts, 'note.md'), 'utf8')).toContain('Merge origin/main');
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

  test('validation and delivery run again from the start; the refusals of a gate are kept, so refused code is not pushed again', () => {
    const run = earlierRun();
    newBuild(run, 'done');
    writeJson(join(run.old, 'check', 'state.json'), { outcome: 'failed', reason: 'push refused', pr_urls: [] });
    writeJson(join(run.old, 'check', 'findings.md'), 'R1 not met');
    const refused = [{ tree: run.git('rev-parse', 'HEAD^{tree}'), refusal: 'gate output' }];
    writeJson(join(run.old, 'ship', 'refused.json'), refused);
    run.start('');
    expect(existsSync(join(run.artifacts, 'check'))).toBe(false);
    expect(existsSync(join(run.artifacts, 'note.md'))).toBe(false);
    expect(JSON.parse(readFileSync(join(run.artifacts, 'ship', 'refused.json'), 'utf8'))).toEqual(refused);
  });
  test("the gate's output and the remarks from before validation are kept, naming the copies; validation's remarks go", () => {
    const run = earlierRun();
    newBuild(run, 'done');
    writeJson(join(run.old, 'ship', 'refused.json'), [{ tree: 't', state: 's', refusal: join(run.old, 'ship', 'refusal-1.md') }]);
    writeFileSync(join(run.old, 'ship', 'refusal-1.md'), 'CHANGELOG.md is not updated');
    writeJson(join(run.old, 'remarks.json'), [
      { scope: 'whole change', text: `Review loop: see ${join(run.old, 'revmux', 'r1.md')}` },
      { scope: 'whole change', text: 'Blind QA could not carry out any scenario in this environment' },
    ]);
    writeFileSync(join(run.old, 'remarks.md'), 'stale');
    mkdirSync(join(run.old, 'check'), { recursive: true });
    writeFileSync(join(run.old, 'check', 'remarks-before'), '1');
    run.start('');
    expect(JSON.parse(readFileSync(join(run.artifacts, 'ship', 'refused.json'), 'utf8'))[0].refusal).toBe(join(run.artifacts, 'ship', 'refusal-1.md'));
    expect(JSON.parse(readFileSync(join(run.artifacts, 'remarks.json'), 'utf8'))).toEqual([{ scope: 'whole change', text: `Review loop: see ${join(run.artifacts, 'revmux', 'r1.md')}` }]);
    expect(readFileSync(join(run.artifacts, 'remarks.md'), 'utf8')).toBe(`## whole change\n\n- Review loop: see ${join(run.artifacts, 'revmux', 'r1.md')}\n`);
  });

  test('a build under way gives the note to the pull request it is building', () => {
    const run = earlierRun();
    newBuild(run, 'work', 1);
    const state = JSON.parse(readFileSync(join(run.old, 'build', 'state.json'), 'utf8'));
    state.loops = [{ key: 'pr-1', scope: 'whole change', start: run.base, goal: 'g', phase: 'work', round: 0, report: '', list: '', previous: '', code: null, profile: 'comprehensive', confirming: false, checks: '', before: '', fix_failures: 0, note: '', consults: 1, guidance: 'use the v2 field' }];
    writeJson(join(run.old, 'build', 'state.json'), state);
    run.start('Keep the old API.');
    expect(run.state().loops[0]).toMatchObject({ phase: 'work', consults: 1, note: 'Keep the old API.', guidance: 'use the v2 field A person continued the run with this note: Keep the old API.' });
  });

  test('a plan extracted before 0.12.0 gets its browser scenarios from their text, each a main one; a newer plan keeps its own', () => {
    const run = earlierRun();
    newBuild(run, 'done');
    mkdirSync(join(run.old, 'qa'), { recursive: true });
    writeFileSync(join(run.old, 'qa', 'scenarios.md'), '## AE1: shows two decimals\n\nEnter 100.\n\n## AE2: rejects a bad line\n\nImport it.\n');
    run.start('');
    expect(JSON.parse(readFileSync(join(run.artifacts, 'qa', 'scenarios.json'), 'utf8'))).toEqual([
      { id: 'AE1', criterion: '', main: true, title: 'shows two decimals' },
      { id: 'AE2', criterion: '', main: true, title: 'rejects a bad line' },
    ]);
    const newer = earlierRun();
    newBuild(newer, 'done');
    mkdirSync(join(newer.old, 'qa'), { recursive: true });
    writeFileSync(join(newer.old, 'qa', 'scenarios.md'), '## AE1: a\n\nsteps\n');
    const own = [{ id: 'AE1', criterion: 'R1', main: false, title: 'a' }];
    writeJson(join(newer.old, 'qa', 'scenarios.json'), own);
    newer.start('');
    expect(JSON.parse(readFileSync(join(newer.artifacts, 'qa', 'scenarios.json'), 'utf8'))).toEqual(own);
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
    expect(result.stderr).toContain('has no commit it started on');
  });

  test('follows a chain of adopted runs to its first run however long it is, and names a loop or a missing record', () => {
    // old-run adopted r1, r1 adopted r2, … r23 adopted r24, the first run: 25 runs.
    const chain = (last: string) =>
      `#!/bin/sh\ncase "$3" in\n  old-run) n=1 ;;\n  r*) n=$(( \${3#r} + 1 )) ;;\n  *) echo '{"item":{"key":"PPW-373"}}'; exit 0 ;;\nesac\n` +
      `if [ "$2" = get ] && [ "$n" -le 24 ]; then echo "{\\"adopted_from_run_id\\":\\"r$n\\",\\"metadata\\":{\\"continuation\\":{\\"mode\\":\\"adopt\\"}}}"; ` +
      `elif [ "$2" = get ]; then ${last}; else echo '{"item":{"key":"PPW-373"}}'; fi\n`;
    const run = earlierRun();
    oldBuild(run, true);
    writeFileSync(join(run.bin, 'archon'), chain(`echo '{"checkout_baseline":{"commit":"${run.base}"},"metadata":{"inputs":{"task":"Fix the sidebar"}}}'`), { mode: 0o755 });
    expect(run.start('go on').output).toMatchObject({ base: run.base, adopted: true });
    const looped = earlierRun();
    oldBuild(looped, true);
    writeFileSync(join(looped.bin, 'archon'), chain(`echo '{"adopted_from_run_id":"r3"}'`), { mode: 0o755 });
    const loop = looped.start('go on');
    expect(loop.output).toBeNull();
    expect(loop.stderr).toContain('comes back to run r3 after 25 runs');
    const lost = earlierRun();
    oldBuild(lost, true);
    writeFileSync(join(lost.bin, 'archon'), chain('echo "run r24 not found" >&2; exit 1'), { mode: 0o755 });
    const missing = lost.start('go on');
    expect(missing.output).toBeNull();
    expect(missing.stderr).toContain('no record of run r24, run 25 of the chain of adopted runs (run r24 not found)');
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
    writeJson(join(ours.old, 'check', 'state.json'), { outcome: 'failed', reason: '', pr_urls: ['https://github.com/o/r/pull/1'] });
    expect(ours.start('go on').output).toMatchObject({ adopted: true });
  });

  test('a published run of this pack keeps its pull requests, and its state names the copied files', () => {
    const run = earlierRun({ published: true });
    newBuild(run, 'done');
    writeJson(join(run.old, 'check', 'state.json'), { outcome: 'published', reason: '', pr_urls: ['https://github.com/o/r/pull/1'] });
    const report = join(run.old, 'revmux', 'tasks', 'pr-1', '02', 'findings.md');
    const state = JSON.parse(readFileSync(join(run.old, 'build', 'state.json'), 'utf8'));
    writeJson(join(run.old, 'build', 'state.json'), { ...state, loops: [{ ...state.loops[0], report }] });
    writeJson(report, 'findings');
    const branch = run.git('branch', '--show-current');
    expect(run.start('').output).toMatchObject({ adopted: true });
    expect(JSON.parse(readFileSync(join(run.artifacts, 'ship', 'prs.json'), 'utf8'))).toHaveLength(1);
    expect(run.state().loops[0].report).toBe(join(run.artifacts, 'revmux', 'tasks', 'pr-1', '02', 'findings.md'));
    expect(existsSync(run.state().loops[0].report)).toBe(true);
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
      writeJson(join(run.old, 'check', 'state.json'), { outcome: 'failed', reason: '', pr_urls: ['https://github.com/o/r/pull/1'] });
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
    fakePlaywright(bin);
    const settings = { commit_checks: '', final_checks: '', publish_gates: '', qa_start_command: '', qa_apps: '', qa_login_test: '', qa_users: '', qa_fixtures: '', qa_seed_command: '', qa_ready_path: '/', verify_command: '', integration_command: '', qa_login: '' };
    const run = (commitChecks: string, extra: Record<string, string> = {}, inputs: Record<string, string> = {}) =>
      runScript('engineer/scripts/preflight.ts', { ...settings, commit_checks: commitChecks, ...inputs }, { artifacts: join(dir, 'artifacts'), cwd: dir, env: { ...env, ...extra } });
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

  test('a new run tries its commit and final checks on the start commit, and a broken one refuses it', () => {
    const preflight = machine();
    expect(preflight('true', {}, { final_checks: 'true' }).output).toEqual({ ready: true });
    const broken = preflight('pnpm-that-does-not-exist lint');
    expect(broken.output).toBeNull();
    expect(broken.stderr).toContain('The check command fails on the commit the run starts from: `pnpm-that-does-not-exist lint`');
    expect(preflight('true', {}, { final_checks: 'final-that-does-not-exist' }).stderr).toContain('`final-that-does-not-exist`');
  });

  test('a key 0.12.0 retired refuses the run while its replacement is empty', () => {
    const preflight = machine();
    const refused = preflight('', {}, { verify_command: 'pnpm lint', qa_login: 'QA_EMAIL' });
    expect(refused.output).toBeNull();
    expect(refused.stderr).toContain('verify_command is set but does nothing since 0.12.0, and commit_checks, which replaced it, is empty: run /setup-repo, which moves it.');
    expect(refused.stderr).toContain('qa_login is set but does nothing since 0.12.0, and qa_login_test');
    expect(refused.stderr).not.toContain('integration_command');
    expect(preflight('true', {}, { verify_command: 'pnpm lint', integration_command: 'pnpm test', final_checks: 'true' }).output).toEqual({ ready: true });
  });

  test('a gate on the push the settings do not name refuses a new run; a continued run is warned', () => {
    const preflight = machine();
    writeJson(join(preflight.dir, '.claude', 'settings.json'), { hooks: { PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: 'scripts/gate.sh' }] }], PostToolUse: [{ matcher: 'Edit' }] } });
    writeFileSync(join(preflight.dir, '.git', 'hooks', 'pre-push'), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
    const refused = preflight('true');
    expect(refused.output).toBeNull();
    const id = `claude-pretooluse:${createHash('sha256').update('scripts/gate.sh').digest('hex').slice(0, 8)}`;
    expect(refused.stderr).toContain(`a hook publish_gates does not name as ${id} (.claude/settings.json, a PreToolUse command hook)`);
    expect(refused.stderr).toContain('does not name as git-pre-push');
    expect(preflight('true', {}, { publish_gates: `${id}=gate-check, git-pre-push=none`, final_checks: 'true || gate-check --all' }).output).toEqual({ ready: true });
    // Each gate names the check of final_checks that covers it: one only in commit_checks sees one commit at a time.
    const bare = preflight('true', {}, { publish_gates: `${id},git-pre-push=none` }).stderr;
    expect(bare).toContain(`publish_gates names the gate ${id} without the check that covers it`);
    const perCommit = preflight('true', {}, { publish_gates: `${id}=gate-check,git-pre-push=none`, commit_checks: 'true # gate-check', final_checks: 'true' });
    expect(perCommit.output).toBeNull();
    expect(perCommit.stderr).toContain(`publish_gates says the gate ${id} is covered by "gate-check", which final_checks does not run`);
    // A second hook of a kind already named is a gate of its own.
    writeJson(join(preflight.dir, '.claude', 'settings.json'), { hooks: { PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: 'scripts/gate.sh' }, { type: 'command', command: 'scripts/other.sh' }] }] } });
    const other = `claude-pretooluse:${createHash('sha256').update('GATE_TOKEN=x scripts/other.sh').digest('hex').slice(0, 8)}`;
    writeJson(join(preflight.dir, '.claude', 'settings.json'), { hooks: { PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: 'scripts/gate.sh' }, { type: 'command', command: 'GATE_TOKEN=x scripts/other.sh' }] }] } });
    const second = preflight('true', {}, { publish_gates: `${id}=none,git-pre-push=none` }).stderr;
    expect(second).toContain(`as ${other} (.claude/settings.json, a PreToolUse command hook)`);
    // A command may hold a token: it is never shown.
    expect(second).not.toContain('GATE_TOKEN');
    // A hook with no command is named by its settings, which the message does not show: they may hold a token.
    const http = { type: 'http', url: 'https://gate.example/check', headers: { Authorization: 'Bearer s3cret' } };
    writeJson(join(preflight.dir, '.claude', 'settings.json'), { hooks: { PreToolUse: [{ matcher: 'Bash', hooks: [http] }] } });
    const httpId = `claude-pretooluse:${createHash('sha256').update(JSON.stringify(http)).digest('hex').slice(0, 8)}`;
    const unnamed = preflight('true', {}, { publish_gates: 'git-pre-push=none' }).stderr;
    expect(unnamed).toContain(`as ${httpId} (.claude/settings.json, a PreToolUse http hook)`);
    expect(unnamed).not.toContain('s3cret');
    writeJson(join(preflight.dir, '.claude', 'settings.json'), { hooks: { PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: 'scripts/gate.sh' }] }] } });
    const continued = preflight('true', { ADOPTED_RUN_DIR: '/old-run' });
    expect(continued.output).toEqual({ ready: true });
    expect(continued.stderr).toContain(`Warning: The repository gates pushes with a hook publish_gates does not name as ${id}`);
  });

  test('blind QA that cannot sign in, lacks its files or its browser refuses the run', () => {
    const preflight = machine();
    mkdirSync(join(preflight.dir, 'fixtures'));
    const login = "await page.fill('#email', process.env.QA_EMAIL);\nawait page.fill('#password', process.env.QA_PASSWORD);";
    const server = `bun -e 'Bun.serve({ port: Number(process.env.PORT), fetch: () => new Response("ok") })'`;
    const qa = { qa_start_command: server, qa_login_test: login, qa_fixtures: 'fixtures' };
    const refused = preflight('true', { QA_EMAIL: 'qa@example.com' }, qa);
    expect(refused.stderr).toContain("qa_login_test reads QA_PASSWORD, which the run's environment does not set");
    expect(refused.stderr).toContain('qa_fixtures: fixtures has no files.');
    // A secret read in another form could not be kept from the tester.
    for (const form of ["process.env['QA_EMAIL']", 'process.env.qaEmail', 'const { QA_EMAIL } = process.env']) {
      expect(preflight('true', { QA_EMAIL: 'q', QA_PASSWORD: 'p' }, { ...qa, qa_login_test: `${login}\n${form};` }).stderr).toContain('qa_login_test reads the environment in a form other than process.env.NAME');
    }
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
    // The tester's whole path, walked once: both users signed in, the first fixture added from the
    // QA project, a test written there and replayed; nothing left in the checkout.
    // Every lane's accounts sign in; the path is walked in the first lane.
    const users = { ...qa, qa_users: 'qa-owner@example.com, qa-second@example.com\nqa-owner-2@example.com, qa-second-2@example.com' };
    expect(preflight('true', { QA_EMAIL: 'qa@example.com', QA_PASSWORD: 'p' }, users).output).toEqual({ ready: true });
    const project = join(preflight.dir, 'artifacts', 'qa-runtime', 'tester-check');
    expect(readFileSync(join(project, 'files', 'repo', 'fixtures', 'one.pdf'), 'utf8')).toBe('pdf');
    expect(readFileSync(join(project, 'runs.log'), 'utf8')).toBe('sign-in qa-owner@example.com\nsign-in qa-second@example.com\nsign-in qa-owner-2@example.com\nsign-in qa-second-2@example.com\ntests/ew-tester-check.spec.ts\n');
    expect(readFileSync(join(project, 'tests', 'ew-tester-check.spec.ts'), 'utf8')).toContain('secondPage');
    expect(JSON.parse(readFileSync(join(project, 'test-env.json'), 'utf8')).second).toEndWith('lane-1-second.json');
    expect(existsSync(join(preflight.dir, 'artifacts', 'qa-runtime', 'apps.json'))).toBe(false);
    expect(execFileSync('git', ['status', '--porcelain'], { cwd: preflight.dir, encoding: 'utf8' }).split('\n').filter(line => line && !/artifacts|bin|claude|fixtures|outside|via-link|etc-link/.test(line))).toEqual([]);
    const denied = preflight('true', { QA_EMAIL: 'q', QA_PASSWORD: 'p', EW_FAKE_DENY_UPLOAD: '1' }, qa);
    expect(denied.stderr).toContain("Blind QA's tester could not do its work here");
    expect(denied.stderr).toContain('adding a file (browser_file_upload)');
    expect(denied.stderr).toContain('outside allowed roots');
    expect(preflight('true', { QA_EMAIL: 'q', QA_PASSWORD: 'p' }, { ...qa, qa_users: 'a, b, c' }).stderr).toContain('qa_users names 3 accounts');
    // The fixture is staged before the seed runs, which may move it.
    expect(preflight('true', { QA_EMAIL: 'q', QA_PASSWORD: 'p' }, { ...qa, qa_seed_command: 'mv fixtures/one.pdf moved.pdf' }).output).toEqual({ ready: true });
    renameSync(join(preflight.dir, 'moved.pdf'), join(preflight.dir, 'fixtures', 'one.pdf'));
    // Apps that do not start refuse a new run; a continued run, whose earlier work may be why, goes on and names it.
    const broken = { qa_start_command: 'exit 3' };
    expect(preflight('true', {}, broken).stderr).toContain('The apps did not start for the check');
    const continued = preflight('true', { ADOPTED_RUN_DIR: '/old-run' }, broken);
    expect(continued.output).toEqual({ ready: true });
    expect(continued.stderr).toContain("Warning: Blind QA's tester could not do its work here, checked on the way a scenario goes: The apps did not start for the check");
    expect(preflight('true', { QA_EMAIL: 'q', QA_PASSWORD: 'p', EW_FAKE_DENY_UPLOAD: '1', ADOPTED_RUN_DIR: '/old-run' }, qa).output).toBeNull();
    // Settings that are wrong are not the earlier work's: a continued run is refused for them too.
    const unset = preflight('true', { ADOPTED_RUN_DIR: '/old-run' }, { qa_apps: 'web: [unclosed' });
    expect(unset.output).toBeNull();
    expect(unset.stderr).toContain('The apps did not start for the check (not-configured)');
    // With no fixtures, a file of the check's own.
    expect(preflight('true', {}, { qa_start_command: server }).output).toEqual({ ready: true });
    expect(preflight('true', {}, { ...qa, qa_start_command: '' }).output).toEqual({ ready: true });
    // Only the run's tools, bun, git and the system's own: no playwright-mcp.
    const bare = join(preflight.dir, 'bare');
    fakeTools(bare);
    for (const tool of ['bun', 'git']) symlinkSync(String(Bun.which(tool)), join(bare, tool));
    const missing = preflight('true', { QA_EMAIL: 'q', QA_PASSWORD: 'p', PATH: `${bare}:/usr/bin:/bin` }, qa);
    expect(missing.output).toBeNull();
    expect(missing.stderr).toContain('playwright-mcp, and the Playwright test runner it brings, is not installed on this machine');
  }, 60_000);

  test('a continued run is not refused for a check that fails on its earlier work, which it names', () => {
    const result = machine()('pnpm-that-does-not-exist lint', { ADOPTED_RUN_DIR: '/old-run' });
    expect(result.output).toEqual({ ready: true });
    expect(result.stderr).toContain('Warning: The check command fails on the work the run goes on from: `pnpm-that-does-not-exist lint`');
  });
});
