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
      done('deliver__work.check', 120_000, 'agent', { source: 'provider', value: 0.5 }, provider({ input: 2000, output: 500 })),
      done('deliver__work.check', 180_000, 'agent', { source: 'provider', value: 0.25 }, provider({ input: 1000, output: 500, cacheRead: 1500 })),
      done('deliver__work.review', 900_000, 'exec', { source: 'unavailable', reason: 'not_applicable' }),
      done('deliver__work.requirements', 30_000, 'agent', { source: 'unavailable', reason: 'unsupported' }, { source: 'unavailable', reason: 'unsupported' }),
      done('deliver__work', 2_000_000, 'loop_group', { source: 'provider', value: 9 }, provider({ input: 5_000_000, output: 0 })),
      JSON.stringify({ type: 'node_error', duration_ms: null, ts: '2026-12-19T10:01:00.000Z', execution: { path: 'deliver__work.author', node: { kind: 'agent' }, attempt: { startedAt: '2026-12-19T10:00:00.000Z' }, spend: { costUsd: { source: 'provider', value: 0.1 }, tokens: provider({ input: 300, output: 200 }) } } }),
      '{"type":"node_complete", cut short',
    ].join('\n'));
    for (const [round, tokens] of [['01', 600_000], ['02', 300_000]] as const) writeJson(join(artifacts, 'revmux', 'tasks', 'pr-1', round, 'manifest.json'), { duration_ms: 240_000, tokens });
    const output = runScript('.shared/scripts/timing.ts', {}, { artifacts, env: { PATH: `${join(workspace, 'none')}:${process.env.PATH}` } }).output;
    expect(output).toMatchObject({ total: '32 min over 6 steps, 1.0M (602k cached) tokens, $2.35 + not reported' });
    const table = readFileSync(join(artifacts, 'timing.md'), 'utf8');
    expect(table).toContain('| plan__plan-large | 1 | 10 min | 1.0M (600k cached) | $1.50 |');
    expect(table).toContain('| deliver__work.check | 2 | 5 min | 4k (2k cached) | $0.75 |');
    expect(table).toContain('| deliver__work.review | 1 | 15 min | — | — |');
    expect(table).toContain('| deliver__work.requirements | 1 | 30 s | — | not reported |');
    expect(table).not.toContain('| deliver__work |');
    expect(table).toContain('| deliver__work.author | 1 (1 failed) | 1 min | 500 | $0.10 |');
    expect(table).toContain('| **Total** | 6 | 32 min | 1.0M (602k cached) | $2.35 + not reported |');
    expect(table).toContain('| pr-1 | 2 | 8 min | 900k |');
    expect(readFileSync(join(artifacts, 'report.md'), 'utf8')).toContain('## Time, tokens and cost by step');
  });
  test('a run that goes on from earlier ones names what each of them took', () => {
    const workspace = scratch();
    const artifacts = join(workspace, 'artifacts', 'runs', 'run-3');
    mkdirSync(artifacts, { recursive: true });
    mkdirSync(join(workspace, 'logs'));
    const step = (ms: number) => JSON.stringify({ type: 'node_complete', duration_ms: ms, execution: { path: 'plan__draft', node: { kind: 'agent' }, spend: { costUsd: { source: 'provider', value: 1 }, tokens: { source: 'provider', value: { input: 1000, output: 0 } } } } });
    writeFileSync(join(workspace, 'logs', 'run-1.jsonl'), step(600_000));
    writeFileSync(join(workspace, 'logs', 'run-3.jsonl'), step(60_000));
    writeJson(join(artifacts, 'earlier-runs.json'), ['run-1', 'run-2']);
    expect(runScript('.shared/scripts/timing.ts', {}, { artifacts, env: { WORKFLOW_ID: 'run-3' } }).output).toMatchObject({ total: '1 min over 1 steps, 1k tokens, $1.00' });
    const table = readFileSync(join(artifacts, 'timing.md'), 'utf8');
    expect(table).toContain('- run-1: 10 min over 1 steps, 1k tokens, $1.00');
    expect(table).toContain("- run-2: Archon's log of it is gone");
  });
  test('a run with no log says so instead of a table', () => {
    const workspace = scratch();
    const artifacts = join(workspace, 'artifacts', 'runs', 'run-1');
    mkdirSync(artifacts, { recursive: true });
    expect(runScript('.shared/scripts/timing.ts', {}, { artifacts }).output).toMatchObject({ total: '' });
    expect(readFileSync(join(artifacts, 'timing.md'), 'utf8')).toContain("Archon's run log was not found");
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
