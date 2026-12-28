import { describe, expect, test } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { checksOf } from '../workflows/.shared/pull-request-view.ts';
import { outcomes, PACK, runScript, scratch, writeJson } from './helpers.ts';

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

describe('open remarks', () => {
  test('a remark is kept once, and names no path of the machine: it goes into a pull request', () => {
    const checkout = realpathSync(scratch());
    const artifacts = scratch();
    const writer = join(scratch(), 'writer.ts');
    writeFileSync(writer, `import { addRemarks } from '${join(PACK, '.shared', 'remarks.ts')}';\nfor (let i = 0; i < 2; i++) addRemarks('a', ['The log ${artifacts}/checks/1.log fails in ${checkout}/src/a.ts, see /home/ann/notes']);\naddRemarks('b', ['two', ' two ']);\n`);
    execFileSync('bun', [writer], { env: { ...process.env, ARTIFACTS_DIR: artifacts, HOME: '/home/ann' }, cwd: checkout });
    expect(JSON.parse(readFileSync(join(artifacts, 'remarks.json'), 'utf8'))).toEqual([{ scope: 'a', text: 'The log checks/1.log fails in src/a.ts, see ~/notes' }, { scope: 'b', text: 'two' }]);
    expect(readFileSync(join(artifacts, 'remarks.md'), 'utf8')).toBe('## a\n\n- The log checks/1.log fails in src/a.ts, see ~/notes\n\n## b\n\n- two\n');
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

  test('a run whose start failed takes the hook from its untouched checkout', () => {
    const { dir } = repo();
    const out = join(dir, 'event.json');
    const refused = { ...inputs('.archon/hooks/hook.sh', '', 'finish'), event: 'on_workflow_completed' };
    const listing = outcomes(dir, []);
    const result = runScript('.shared/scripts/hook.ts', refused, { artifacts: join(dir, 'artifacts'), cwd: dir, env: { OUT: out, NODE_OUTCOMES_FILE: listing } });
    expect(result.output).toEqual({ status: 'ok' });
    expect(JSON.parse(readFileSync(out, 'utf8'))).toMatchObject({ event: 'on_workflow_completed', outcome: 'failed' });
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
      { node_id: 'deliver__work.qa__finish', state: 'completed', output: { ran: true, passed: true }, loop_group_path: [{ groupId: 'deliver__work', iteration: 3 }] },
    ]);
    const out = join(dir, 'event.json');
    runScript('.shared/scripts/hook.ts', { script: '.archon/hooks/hook.sh', event: 'on_workflow_completed', base, result_node: 'finish', files: '{}' }, { artifacts: join(dir, 'artifacts'), cwd: dir, env: { OUT: out, NODE_OUTCOMES_FILE: listing } });
    expect(JSON.parse(readFileSync(out, 'utf8'))).toMatchObject({ outcome: 'pr-ready', pr_urls: ['u'] });
  });
});

test('the message of an approval says what is ready, what changed, the summary, the question and the notes, and leaves out what is empty', () => {
  const message = (changes: string, question: string, notes: string) =>
    runScript('.shared/scripts/review-message.ts', { ready: 'The brief is ready.', changes, summary: 'A sidebar.', question, notes }, { artifacts: join(scratch(), 'artifacts') }).output?.text;
  expect(message('Changed: R2.', 'Which app?', 'The prototype did not open.')).toBe('The brief is ready.\n\nChanged: R2.\n\nA sidebar.\n\nQuestion for you: Which app?\n\nNotes from the writer: The prototype did not open.');
  expect(message('', '', '')).toBe('The brief is ready.\n\nA sidebar.');
});

describe('time and cost of a run', () => {
  const provider = (value: unknown) => ({ source: 'provider', value });
  const none = (reason: string) => ({ source: 'unavailable', reason });
  /** What Archon has of a step's run; `ms` negative for one that failed. */
  const step = (name: string, ms: number, costUsd: object, tokens: object, kind = 'agent') =>
    ({ event_type: ms < 0 ? 'node_failed' : 'node_completed', step_name: name, data: { node: { kind }, timing: { durationMs: Math.abs(ms) }, spend: { costUsd, tokens } } });
  /** The step `timing` of a run, with a stand-in for Archon that knows these runs. */
  function timing(runs: Record<string, object[]>, artifacts: string) {
    const bin = scratch();
    for (const [id, events] of Object.entries(runs)) writeJson(join(bin, `${id}.json`), { events });
    writeFileSync(join(bin, 'archon'), `#!/bin/sh\n[ "$1 $2 $4 $5 $6" = "workflow get --verbose --json --events" ] && cat "${bin}/$3.json"\n`, { mode: 0o755 });
    const { output } = runScript('.shared/scripts/timing.ts', {}, { artifacts, env: { PATH: `${bin}:${process.env.PATH}` } });
    return { total: output?.total, table: readFileSync(join(artifacts, 'timing.md'), 'utf8') };
  }
  test('one row per step, a loop step summed over its runs, its tokens added up, unpriced steps named', () => {
    const artifacts = join(scratch(), 'artifacts');
    writeFileSync(join(artifacts, 'report.md'), '# Report\n');
    for (const [round, tokens] of [['01', 600_000], ['02', 300_000]] as const) writeJson(join(artifacts, 'revmux', 'tasks', 'pr-1', round, 'manifest.json'), { duration_ms: 240_000, tokens });
    const { total, table } = timing({ 'run-1': [
      { event_type: 'node_started', step_name: 'plan__plan', data: { node: { kind: 'agent' } } },
      step('plan__plan', 600_000, provider(1.5), provider({ input: 900_000, output: 100_000, cacheRead: 600_000 })),
      step('deliver__work.pick', 900_000, none('not_applicable'), none('not_applicable'), 'exec'),
      step('deliver__work.author', 120_000, provider(0.5), provider({ input: 2000, output: 500 })),
      step('deliver__work.author', 180_000, provider(0.25), provider({ input: 1000, output: 500, cacheRead: 1500 })),
      step('deliver__work.report', -60_000, provider(0.1), provider({ input: 300, output: 200 })),
      step('deliver__work.requirements', 30_000, none('unsupported'), none('unsupported')),
      step('deliver__work', 2_000_000, provider(9), provider({ input: 5_000_000, output: 0 }), 'loop_group'),
    ] }, artifacts);
    expect(total).toBe('32 min over 6 steps, 1.0M (602k cached) tokens, $2.35 + not reported');
    expect(table.split('\n').filter(line => line.startsWith('| '))).toEqual([
      '| Step | Runs | Time | Tokens | Cost |', '| --- | --- | --- | --- | --- |',
      '| plan__plan | 1 | 10 min | 1.0M (600k cached) | $1.50 |',
      '| deliver__work.pick | 1 | 15 min | — | — |',
      '| deliver__work.author | 2 | 5 min | 4k (2k cached) | $0.75 |',
      '| deliver__work.report | 1 (1 failed) | 1 min | 500 | $0.10 |',
      '| deliver__work.requirements | 1 | 30 s | — | not reported |',
      '| **Total** | 6 | 32 min | 1.0M (602k cached) | $2.35 + not reported |',
      '| Review | Rounds | Time | Tokens |', '| --- | --- | --- | --- |', '| pr-1 | 2 | 8 min | 900k |',
    ]);
    expect(readFileSync(join(artifacts, 'report.md'), 'utf8')).toContain('## Time, tokens and cost by step');
  });
  test('a run that goes on from earlier ones names what each of them took; one Archon does not have is said so', () => {
    const artifacts = join(scratch(), 'artifacts');
    writeJson(join(artifacts, 'earlier-runs.json'), ['run-0', 'run-gone']);
    const plan = [step('plan__plan', 600_000, provider(1), provider({ input: 1000, output: 0 }))];
    const { table } = timing({ 'run-0': plan, 'run-1': plan }, artifacts);
    expect(table).toContain('- run-0: 10 min over 1 steps, 1k tokens, $1.00\n- run-gone: Archon no longer has it');
    expect(timing({}, artifacts)).toMatchObject({ total: '', table: expect.stringContaining('Archon did not give the steps of this run.') });
  });
});

describe('prompts', () => {
  test('codex exec gets a closed input: with an open one it waits forever', () => {
    const calls = [...new Bun.Glob('**/*.{md,yaml}').scanSync(PACK)].flatMap(file => [...readFileSync(join(PACK, file), 'utf8').matchAll(/`codex exec [^`]*`/g)].map(m => m[0]));
    expect(calls.length).toBeGreaterThan(0);
    expect(calls.filter(call => !call.endsWith(' </dev/null`'))).toEqual([]);
  });
});

test('a check counts by its latest run, and what a later run of the workflow cancelled does not count', () => {
  const check = (name: string, conclusion: string, run: number, workflowName = 'CI') => ({ __typename: 'CheckRun', workflowName, name, status: 'COMPLETED', conclusion, detailsUrl: `https://github.com/o/r/actions/runs/${run}/job/1`, startedAt: `2026-01-01T00:00:0${run}Z` });
  const red = (...rollup: ReturnType<typeof check>[]) => checksOf(rollup).filter(c => c.red).map(c => c.name);
  // A matrix cancelled before it began leaves a name that no later run repeats.
  expect(red(check('test (${{ matrix.os }})', 'CANCELLED', 1), check('lint', 'FAILURE', 1), check('lint', 'SUCCESS', 2), check('test (linux)', 'SUCCESS', 2))).toEqual([]);
  expect(red(check('test', 'CANCELLED', 2), check('lint', 'SUCCESS', 2), check('test', 'SUCCESS', 3, 'Nightly'))).toEqual(['CI / test']);
  expect(red(check('types', 'FAILURE', 1), check('lint', 'SUCCESS', 2))).toEqual(['CI / types']);
});
