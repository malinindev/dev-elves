import { describe, expect, test } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { runScript, scratch, writeJson } from './helpers.ts';

/**
 * A checkout that started at `base` and holds a unit's earlier work, an Archon CLI that names the
 * item and recorded the earlier run's start, and the earlier run.
 */
function earlierRun({ withPlan = true, published = false, recorded = true, blocked = true, chained = false, superseding = false, lastDone = '', token = '' } = {}) {
  const dir = scratch();
  const git = (...args: string[]) => execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', ...args], { cwd: dir, encoding: 'utf8' }).trim();
  git('init', '-q');
  git('commit', '-q', '--allow-empty', '-m', 'base');
  const base = git('rev-parse', 'HEAD');
  git('commit', '-q', '--allow-empty', '-m', 'U1 work');
  const work = git('rev-parse', 'HEAD');
  // An agent of the earlier run could move refs or rewrite its artifacts: the base is read from neither.
  git('update-ref', 'refs/remotes/origin/main', work);
  const bin = join(dir, 'bin');
  mkdirSync(bin);
  // `workflow runs --item-of` names the item; `workflow get` gives Archon's record of a run. A
  // chained earlier run adopted the first one and started on its work. A first run that superseded
  // another started on a fresh checkout: the one it replaced is no part of the chain.
  const first = JSON.stringify(
    recorded
      ? {
          checkout_baseline: { commit: base },
          metadata: { inputs: { task: 'Fix the sidebar' }, ...(superseding ? { continuation: { mode: 'supersede' } } : {}) },
          ...(superseding ? { adopted_from_run_id: 'replaced-run' } : {}),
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
  writeFileSync(join(dir, 'doc.md'), '');
  writeJson(join(old, 'build', 'state.json'), {
    units: [
      { id: 'U1', title: 'one', depends_on: [], status: blocked ? 'blocked' : 'done', start_sha: base, rounds: 1, checks: 3, consults: 0, mode: 'fix', findings: 'Read the log', guidance: '', reviewed_sha: work, review: '/r/findings.md', serious: [{ id: 'C2-1', title: 'open' }] },
      { id: 'U2', title: 'two', depends_on: ['U1'], status: blocked ? 'pending' : 'done', rounds: 1, checks: 0, consults: 0, mode: 'fix', findings: '', guidance: '' },
    ],
    blocked: blocked ? 'U1: still failing project checks after 3 rounds.' : '',
    // The last iteration's: on the blocked unit, or on the unit done last.
    token: token || (blocked ? 'U1-1' : 'U2-2'),
    applied: ['U1-1'],
    ...(lastDone ? { last_done: lastDone } : {}),
  });
  writeFileSync(join(old, 'build', 'U1-history.md'), '- Round 1: project checks failed, /l.log; review, /r/findings.md; serious findings open: C2-1\n');
  writeFileSync(join(old, 'doc.md'), '# Plan\n\n- R1. Sidebar.\n');
  writeFileSync(join(old, 'base'), work);
  if (published) writeJson(join(old, 'ship', 'prs.json'), [{ url: 'https://github.com/o/r/pull/1', base: 'main', head: 'feature/ppw-373' }]);
  if (withPlan) {
    writeJson(join(old, 'plan', 'units.json'), [{ id: 'U1', title: 'one', depends_on: [] }, { id: 'U2', title: 'two', depends_on: ['U1'] }]);
    writeFileSync(join(old, 'plan', 'approved-doc.md'), '# Plan\n');
  }
  const env = { ARCHON_CLI_COMMAND: JSON.stringify([join(bin, 'archon')]), PATH: `${bin}:${process.env.PATH}`, CLAUDE_CONFIG_DIR: join(dir, 'claude'), ADOPTED_RUN_DIR: old };
  const start = (task: string) => runScript('engineer/scripts/start.ts', { spec: 'null', task }, { artifacts: join(dir, 'artifacts'), cwd: dir, env });
  return { artifacts: join(dir, 'artifacts'), base, work, old, dir, start };
}

/** The node outcomes Archon wrote for a run whose final checks ran `rounds` rounds and stopped at the verdict. */
function validated(
  old: string,
  sha: string,
  options: { contradictions?: boolean; judged?: boolean; reused?: boolean; nextBegun?: boolean; reviewIncomplete?: boolean; qaNotRun?: boolean; fingerprint?: string; placeFailed?: boolean; noQa?: boolean; simplified?: boolean; decision?: string } = {},
) {
  const node = (id: string, output: unknown, round = 1, state = 'completed') => ({ node_id: `check__rounds.${id}`, state, output, loop_group_path: [{ groupId: 'check__rounds', iteration: round }] });
  const nodes = [
    node('integrate', { ran: true, passed: false, log: '/old.log' }, 1),
    node('integrate', { ran: true, passed: true, log: '/l.log' }, 2),
    node('snapshot', { sha, clean: true, problems: '' }, 2),
    node('fix', { status: 'complete', summary: 'fixed', blocker: '' }, 2),
    ...(options.reused
      ? [node('reuse', { hit: true, saved: '{}', note: '' }, 2)]
      : [
          ...(options.fingerprint ? [node('reuse', { hit: false, saved: '', note: '', fingerprint: options.fingerprint }, 2)] : []),
          node('code-review', { complete: !options.reviewIncomplete, clean: true, blocking: 0, report: '/r.md' }, 2),
          node('requirements', { items: [{ id: 'R1', status: 'met', evidence: 'x' }] }, 2),
          node('tests', { problems: [] }, 2),
          options.noQa
            ? node('qa__finish', null, 2, 'skipped')
            : node('qa__finish', options.qaNotRun ? { ran: false, passed: false, report: '', problem: 'tool-missing' } : { ran: true, passed: true, report: '/qa.md', problem: '' }, 2),
          node('consolidate', { decision: options.judged ? 'fix' : (options.decision ?? 'accept'), contradictions: Boolean(options.contradictions), findings: '', summary: 'fine' }, 2),
          node('judge', options.judged ? { decision: options.decision ?? 'accept', findings: '', summary: 'judged' } : null, 2, options.judged ? 'completed' : 'skipped'),
        ]),
    ...(options.placeFailed ? [node('place', { moved: false, status: 'failed', findings: 'a move named no commit' }, 2)] : []),
    // The person stopped the run once the next round's fix was done.
    ...(options.nextBegun ? [node('fix', { status: 'complete', summary: 'fixed', blocker: '', moves: [] }, 3)] : []),
    ...(options.simplified ? [{ node_id: 'build__simplify', state: 'completed', output: null }] : []),
  ];
  writeJson(join(old, '.archon', 'node-outcomes', 'a.json'), { run_id: 'old', first_failed_node: null, nodes });
}

/** The reuse step of the first validation round of the continued run. */
function reuse(artifacts: string, cwd: string, previous = '') {
  const settings = { qa_start_command: '', qa_apps: '', qa_devices: '', qa_ready_path: '' };
  return runScript('engineer-check/scripts/reuse.ts', { previous, ...settings }, { artifacts, cwd }).output;
}

describe('a run that goes on from an earlier one', () => {
  test("takes over the approved plan and restarts the blocked unit with the person's note", () => {
    const { artifacts, base, start } = earlierRun();
    const result = start('The failing test is not ours: it was fixed on main.');
    expect(result.output).toMatchObject({ base, adopted: true, has_spec: false, task_key: 'PPW-373' });
    // Research, plan and checks work on the first run's task; the note says how to go on.
    expect(result.output.task).toStartWith('Fix the sidebar\n\n');
    expect(result.output.task).toContain('fixed on main');
    expect(readFileSync(join(artifacts, 'plan', 'approved-doc.md'), 'utf8')).toBe('# Plan\n');
    expect(readFileSync(join(artifacts, 'doc.md'), 'utf8')).toContain('R1. Sidebar');
    const state = JSON.parse(readFileSync(join(artifacts, 'build', 'state.json'), 'utf8'));
    expect(state.blocked).toBe('');
    // The earlier review's finding IDs would collide with the new round's: the unit is reviewed in full again.
    expect(state.units[0]).toMatchObject({ status: 'pending', mode: 'retry', rounds: 0, checks: 0, consults: 0, findings: '', reviewed_sha: null, review: '', serious: [] });
    expect(state.units[0].guidance).toContain('still failing project checks');
    expect(state.units[0].guidance).toContain('fixed on main');
    expect(state.units[0].guidance).toContain(base);
    expect(state.units[1]).toMatchObject({ status: 'pending', mode: 'fix' });
    // Decisions on the unit in this run read what its rounds did in the earlier one.
    expect(readFileSync(join(artifacts, 'build', 'U1-history.md'), 'utf8')).toContain('serious findings open: C2-1');
  });

  test('a run stopped in the final checks reopens its last unit with the note, checked from here', () => {
    const { artifacts, start } = earlierRun({ blocked: false });
    expect(start('Merge origin/main: the flaky test is fixed there.').output).toMatchObject({ adopted: true });
    const state = JSON.parse(readFileSync(join(artifacts, 'build', 'state.json'), 'utf8'));
    expect(state.units[0]).toMatchObject({ status: 'done' });
    expect(state.units[1]).toMatchObject({ status: 'pending', mode: 'retry', rounds: 0, serious: [] });
    expect(state.units[1].guidance).toContain('Merge origin/main');
    expect(state.units[1].reviewed_sha).toMatch(/^[0-9a-f]{40}$/);
  });

  test('a stack built in its own order reopens the unit done last, not the last in the plan', () => {
    const { artifacts, start } = earlierRun({ blocked: false, lastDone: 'U1' });
    start('Merge origin/main.');
    const state = JSON.parse(readFileSync(join(artifacts, 'build', 'state.json'), 'utf8'));
    expect(state.units[0]).toMatchObject({ status: 'pending', mode: 'retry' });
    expect(state.units[1]).toMatchObject({ status: 'done' });
  });

  test('a state from before `last_done` reopens the unit its last iteration worked on', () => {
    const { artifacts, start } = earlierRun({ blocked: false, token: 'U1-1797649021939' });
    start('Merge origin/main.');
    const state = JSON.parse(readFileSync(join(artifacts, 'build', 'state.json'), 'utf8'));
    expect(state.units[0]).toMatchObject({ status: 'pending', mode: 'retry' });
    expect(state.units[1]).toMatchObject({ status: 'done' });
  });

  test('a run that adopted another started on its work: the base is the first run\'s', () => {
    const { base, start } = earlierRun({ chained: true });
    const output = start('go on').output;
    expect(output).toMatchObject({ base, adopted: true });
    expect(output.task).toStartWith('Fix the sidebar\n\n');
  });

  test('a chain ends at a run that superseded another: that run started on a fresh checkout', () => {
    const { base, start } = earlierRun({ chained: true, superseding: true });
    const output = start('go on').output;
    expect(output).toMatchObject({ base, adopted: true });
    expect(output.task).toStartWith('Fix the sidebar\n\n');
  });

  test("moves an implementer listed in an iteration stopped before its record are kept, by full commit", () => {
    const run = earlierRun();
    const step = (id: string, iteration: number, output: unknown) => ({ node_id: `build__units.${id}`, state: 'completed', output, loop_group_path: [{ groupId: 'build__units', iteration }] });
    const recordedMove = { commit: run.base.slice(0, 8), into: run.base.slice(0, 8) };
    writeJson(join(run.old, '.archon', 'node-outcomes', 'a.json'), {
      nodes: [step('record', 2, {}), step('implement', 3, { status: 'complete', moves: [{ commit: run.work.slice(0, 8), into: run.base.slice(0, 8) }] })],
    });
    run.start('Go on.');
    expect(JSON.parse(readFileSync(join(run.artifacts, 'build', 'state.json'), 'utf8')).moves).toEqual([{ commit: run.work, into: run.base }]);
    const done = earlierRun();
    writeJson(join(done.old, '.archon', 'node-outcomes', 'a.json'), { nodes: [step('record', 3, {}), step('implement', 3, { status: 'complete', moves: [recordedMove] })] });
    done.start('Go on.');
    expect(JSON.parse(readFileSync(join(done.artifacts, 'build', 'state.json'), 'utf8')).moves).toBeUndefined();
  });

  test('is refused without Archon\'s record of where the earlier run started', () => {
    const result = earlierRun({ recorded: false }).start('go on');
    expect(result.output).toBeNull();
    expect(result.stderr).toContain('no record of the commit');
  });

  test('is refused when the earlier run has no approved plan', () => {
    const result = earlierRun({ withPlan: false }).start('go on');
    expect(result.status).not.toBe(0);
    expect(result.output).toBeNull();
    expect(result.stderr).toContain('no approved plan');
  });

  test('is refused when the earlier run already opened its pull requests', () => {
    const result = earlierRun({ published: true }).start('go on');
    expect(result.output).toBeNull();
    expect(result.stderr).toContain('continue the work in them');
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

  test('an earlier run that saved none is researched again, and its approved plan means the input was enough', () => {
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

describe('a run continued after its final checks takes the validation they finished', () => {
  test('the last round of an unchanged checkout is taken, with its QA evidence', () => {
    const run = earlierRun({ blocked: false });
    validated(run.old, run.work);
    writeFileSync(join(run.old, 'build', 'carried.md'), 'No findings carried from the build.\n');
    mkdirSync(join(run.old, 'qa'), { recursive: true });
    writeFileSync(join(run.old, 'qa', 'AE1.webm'), 'video');
    run.start('Go on to delivery.');
    expect(readFileSync(join(run.artifacts, 'qa', 'AE1.webm'), 'utf8')).toBe('video');
    const taken = reuse(run.artifacts, run.dir);
    expect(taken).toMatchObject({ hit: true });
    expect(JSON.parse(String(taken?.saved))).toMatchObject({ consolidate: { decision: 'accept' }, code_review: { clean: true }, qa: { passed: true }, judge: null });
  });

  test('only the first round takes it, and changed documents or code are validated again', () => {
    const run = earlierRun({ blocked: false });
    validated(run.old, run.work);
    run.start('Go on to delivery.');
    expect(reuse(run.artifacts, run.dir, JSON.stringify({ next: 'fix', round: 1 }))).toMatchObject({ hit: false });
    writeFileSync(join(run.artifacts, 'doc.md'), '# Plan\n\n- R1. Sidebar, changed.\n');
    expect(reuse(run.artifacts, run.dir)).toMatchObject({ hit: false });
  });

  test('a round whose checks disagreed is taken only with the judge', () => {
    const contradicted = earlierRun({ blocked: false });
    validated(contradicted.old, contradicted.work, { contradictions: true });
    contradicted.start('Go on.');
    expect(existsSync(join(contradicted.artifacts, 'check', 'saved.json'))).toBe(false);
    const judged = earlierRun({ blocked: false });
    validated(judged.old, judged.work, { contradictions: true, judged: true });
    judged.start('Go on.');
    expect(JSON.parse(String(reuse(judged.artifacts, judged.dir)?.saved))).toMatchObject({ judge: { summary: 'judged' } });
  });

  test('a round that took an earlier validation passes that one on', () => {
    const run = earlierRun({ blocked: false });
    validated(run.old, run.work, { reused: true });
    writeJson(join(run.old, 'check', 'saved.json'), { fingerprint: 'f', run: 'first', round: 3, outputs: {} });
    run.start('Go on.');
    expect(JSON.parse(readFileSync(join(run.artifacts, 'check', 'saved.json'), 'utf8'))).toMatchObject({ run: 'first', round: 3 });
  });

  test('a run stopped in the next round keeps the round before it, but not its QA recordings, which that round moves aside', () => {
    const run = earlierRun({ blocked: false });
    validated(run.old, run.work, { nextBegun: true, noQa: true, fingerprint: String(reuse(run.old, run.dir)?.fingerprint) });
    run.start('Go on.');
    expect(JSON.parse(readFileSync(join(run.artifacts, 'check', 'saved.json'), 'utf8'))).toMatchObject({ round: 2 });
    expect(reuse(run.artifacts, run.dir)).toMatchObject({ hit: true });
    const withQa = earlierRun({ blocked: false });
    validated(withQa.old, withQa.work, { nextBegun: true, fingerprint: String(reuse(withQa.old, withQa.dir)?.fingerprint) });
    withQa.start('Go on.');
    expect(existsSync(join(withQa.artifacts, 'check', 'saved.json'))).toBe(false);
  });

  test('a review that did not finish, or QA that did not run, is not kept', () => {
    for (const option of [{ reviewIncomplete: true }, { qaNotRun: true }]) {
      const run = earlierRun({ blocked: false });
      validated(run.old, run.work, option);
      run.start('Go on.');
      expect(existsSync(join(run.artifacts, 'check', 'saved.json'))).toBe(false);
    }
  });

  test('what the round recorded it judged counts: a document changed after it is validated again', () => {
    const run = earlierRun({ blocked: false });
    validated(run.old, run.work, { fingerprint: String(reuse(run.old, run.dir)?.fingerprint) });
    run.start('Go on.');
    expect(reuse(run.artifacts, run.dir)).toMatchObject({ hit: true });
    const changed = earlierRun({ blocked: false });
    validated(changed.old, changed.work, { fingerprint: String(reuse(changed.old, changed.dir)?.fingerprint) });
    writeFileSync(join(changed.old, 'doc.md'), '# Plan\n\n- R1. Sidebar, changed after the round.\n');
    changed.start('Go on.');
    expect(reuse(changed.artifacts, changed.dir)).toMatchObject({ hit: false });
  });

  test('an earlier round of a pack that recorded no fingerprint is not kept: later rounds may have changed its documents', () => {
    const run = earlierRun({ blocked: false });
    validated(run.old, run.work, { nextBegun: true, noQa: true });
    run.start('Go on.');
    expect(existsSync(join(run.artifacts, 'check', 'saved.json'))).toBe(false);
  });

  test('a blocked decision is not kept, nor passed on: it waits for a person', () => {
    for (const option of [{ decision: 'blocked' }, { contradictions: true, judged: true, decision: 'blocked' }]) {
      const run = earlierRun({ blocked: false });
      validated(run.old, run.work, option);
      run.start('Go on.');
      expect(existsSync(join(run.artifacts, 'check', 'saved.json'))).toBe(false);
    }
    const forwarded = earlierRun({ blocked: false });
    validated(forwarded.old, forwarded.work, { reused: true });
    writeJson(join(forwarded.old, 'check', 'saved.json'), { fingerprint: 'f', run: 'first', round: 3, outputs: { consolidate: { decision: 'blocked', contradictions: false } } });
    forwarded.start('Go on.');
    expect(existsSync(join(forwarded.artifacts, 'check', 'saved.json'))).toBe(false);
  });

  test('a round whose fixes could not move is not kept, nor passed on', () => {
    const run = earlierRun({ blocked: false });
    validated(run.old, run.work, { placeFailed: true });
    run.start('Go on.');
    expect(existsSync(join(run.artifacts, 'check', 'saved.json'))).toBe(false);
    const forwarded = earlierRun({ blocked: false });
    validated(forwarded.old, forwarded.work, { reused: true, placeFailed: true });
    writeJson(join(forwarded.old, 'check', 'saved.json'), { fingerprint: 'f', run: 'first', round: 3, outputs: {} });
    forwarded.start('Go on.');
    expect(existsSync(join(forwarded.artifacts, 'check', 'saved.json'))).toBe(false);
  });

  test("the earlier run's app process IDs are not taken over", () => {
    const run = earlierRun({ blocked: false });
    mkdirSync(join(run.old, 'qa'), { recursive: true });
    writeFileSync(join(run.old, 'qa', 'app.pids'), '4242\n');
    run.start('Go on.');
    expect(existsSync(join(run.artifacts, 'qa', 'app.pids'))).toBe(false);
  });

  test('a build an earlier pack simplified counts as simplified', () => {
    const run = earlierRun({ blocked: false });
    validated(run.old, run.work, { simplified: true });
    run.start('Go on.');
    expect(existsSync(join(run.artifacts, 'build', 'simplified'))).toBe(true);
    const unsimplified = earlierRun({ blocked: false });
    validated(unsimplified.old, unsimplified.work);
    unsimplified.start('Go on.');
    expect(existsSync(join(unsimplified.artifacts, 'build', 'simplified'))).toBe(false);
  });

  test('a blocked build keeps no validation', () => {
    const run = earlierRun();
    validated(run.old, run.work);
    run.start('Go on.');
    expect(existsSync(join(run.artifacts, 'check', 'saved.json'))).toBe(false);
  });
});
