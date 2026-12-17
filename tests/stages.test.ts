import { describe, expect, test } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { outcomes, runScript, scratch } from './helpers.ts';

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
  test('a spec change passes through without execution data', () => {
    const dir = scratch();
    const result = runScript(
      'engineer-plan/scripts/result.ts',
      { planned: JSON.stringify({ status: 'spec-change', reason: 'R3 cannot work' }), decision: 'auto', text: '', size: 'small', stack: 'auto' },
      { artifacts: join(dir, 'artifacts'), env: { NODE_OUTCOMES_FILE: outcomes(dir, []) } },
    );
    expect(result.output).toMatchObject({ status: 'spec-change', reason: 'R3 cannot work' });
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
    writeFileSync(join(dir, 'artifacts', 'base-commit'), execFileSync('git', ['rev-parse', 'HEAD'], { cwd: dir }));
    return dir;
  }
  const inputs = (script: string) => ({ script, event: 'on_plan_approved', outcome: '', summary: '', files: '{"plan":"doc.md"}', pr_urls: '[]' });

  test('runs the hook from the start commit with the event file', () => {
    const dir = repo();
    // An agent edits the hook in the checkout; the committed version is the one that runs.
    writeFileSync(join(dir, '.archon', 'hooks', 'hook.sh'), '#!/usr/bin/env bash\necho tampered > "$OUT"\n');
    const out = join(dir, 'event.json');
    const result = runScript('.shared/scripts/hook.ts', inputs('.archon/hooks/hook.sh'), { artifacts: join(dir, 'artifacts'), cwd: dir, env: { OUT: out } });
    expect(result.output).toEqual({ status: 'ok' });
    expect(JSON.parse(readFileSync(out, 'utf8'))).toMatchObject({ schema_version: 1, event: 'on_plan_approved', run_id: 'run-1', files: { plan: 'doc.md' } });
  });

  test('a failing or missing hook is a warning, not a failure', () => {
    const dir = repo();
    const result = runScript('.shared/scripts/hook.ts', inputs('.archon/hooks/missing.sh'), { artifacts: join(dir, 'artifacts'), cwd: dir });
    expect(result.status).toBe(0);
    expect(result.output).toEqual({ status: 'failed' });
    expect(readFileSync(join(dir, 'artifacts', 'hooks.log'), 'utf8')).toContain('WARNING');
  });

  test('no configured hook is skipped', () => {
    const dir = repo();
    const result = runScript('.shared/scripts/hook.ts', inputs(''), { artifacts: join(dir, 'artifacts'), cwd: dir });
    expect(result.output).toEqual({ status: 'skipped' });
    expect(existsSync(join(dir, 'artifacts', 'hooks.log'))).toBe(false);
  });
});
