import { describe, expect, test } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { PACK, runScript, scratch } from './helpers.ts';

describe("Engineering's result", () => {
  /** The finish step of a run on an item whose earlier Engineering runs ended `outcomes`. */
  function finish(inputs: Record<string, unknown>, outcomes: string[] = []) {
    const dir = scratch();
    const artifacts = join(dir, 'artifacts');
    writeFileSync(join(artifacts, 'doc.md'), '# Plan');
    const runs = [...outcomes.map((outcome, i) => ({ id: `run-0${i}`, pack: { key: 'ew', workflow: 'engineer' }, outcome })), { id: 'run-1', pack: { key: 'ew', workflow: 'engineer' }, outcome: null }];
    const cli = join(dir, 'archon');
    writeFileSync(cli, `#!/bin/sh\necho '${JSON.stringify({ item: { key: 'PDF-7' }, runs })}'\n`, { mode: 0o755 });
    const values = { plan: null, deliver: null, timing: null, max_returns: '2', ...inputs };
    const strings = Object.fromEntries(Object.entries(values).map(([k, v]) => [k, typeof v === 'string' ? v : JSON.stringify(v)]));
    return runScript('engineer/scripts/finish.ts', strings, { artifacts, env: { ARCHON_CLI_COMMAND: JSON.stringify([cli]) } }).output;
  }
  const approved = { status: 'approved', reason: '' };
  const delivered = (status: string, fields: Record<string, unknown> = {}) => ({ status, pr_urls: ['https://github.com/o/r/pull/1'], remarks: 0, reason: '', summary: 'Built and validated.', ...fields });

  test('published pull requests end the run, with the time, tokens and cost of its steps', () => {
    expect(finish({ plan: approved, deliver: delivered('pr-ready'), timing: { total: '32 min over 6 steps, 1.0M tokens, $2.35' } })).toEqual({
      outcome: 'pr-ready',
      summary: 'Built and validated.\nTime, tokens and cost: 32 min over 6 steps, 1.0M tokens, $2.35; by step in timing.md.',
      pr_urls: ['https://github.com/o/r/pull/1'],
      document: '# Plan',
    });
    expect(finish({ plan: approved, deliver: delivered('pr-with-remarks', { remarks: 3 }) })).toMatchObject({ outcome: 'pr-with-remarks', summary: expect.stringContaining('3 open remarks') });
    expect(finish({ plan: approved, deliver: delivered('not-published', { reason: 'the gate refused it', pr_urls: [] }) })).toMatchObject({ outcome: 'not-published', summary: 'the gate refused it\nBuilt and validated.' });
  });
  test('a task the planner found not enough goes back to Specification, at most max_returns times', () => {
    const needsSpec = { status: 'needs-spec', reason: 'Which totals count?' };
    expect(finish({ plan: needsSpec }, ['needs-spec'])).toMatchObject({ outcome: 'needs-spec', summary: 'Which totals count?' });
    expect(finish({ plan: needsSpec }, ['needs-spec', 'failed', 'needs-spec'])).toMatchObject({ outcome: 'failed', summary: 'Would go back to Specification a 3th time: Which totals count?' });
  });
  test('a plan that could not be made, or a delivery that never came, fails the run', () => {
    expect(finish({ plan: { status: 'blocked', reason: 'U3 cannot work' } })).toMatchObject({ outcome: 'failed', summary: 'Planning failed: U3 cannot work' });
    expect(finish({ plan: approved })).toMatchObject({ outcome: 'failed', summary: 'The run ended without publishing its pull requests.', pr_urls: [] });
  });
});

describe('the start of a lite run', () => {
  /** What `start` makes of a task, in a repository with one commit. */
  function start(inputs: Record<string, string>) {
    const dir = scratch();
    const artifacts = join(dir, 'artifacts');
    const git = (...args: string[]) => execFileSync('git', args, { cwd: dir, encoding: 'utf8' });
    git('init', '-q');
    git('-c', 'user.email=t@example.com', '-c', 'user.name=t', 'commit', '-q', '--allow-empty', '-m', 'init');
    const cli = join(dir, 'archon');
    writeFileSync(cli, `#!/bin/sh\necho '${JSON.stringify({ item: { key: 'PDF-7' }, runs: [] })}'\n`, { mode: 0o755 });
    const { output, stderr } = runScript('engineer/scripts/start.ts', { spec: 'null', ...inputs }, { artifacts, cwd: dir, env: { CLAUDE_CONFIG_DIR: dir, ARCHON_CLI_COMMAND: JSON.stringify([cli]) } });
    const file = (name: string) => readFileSync(join(artifacts, name), 'utf8');
    return { artifacts, output, stderr, file };
  }

  test('lays out the task where a plan would be: one pull request, one unit, nothing to check', () => {
    const { output, file, artifacts } = start({ lite: 'true', branch: 'fix/pdf-7-total', task: '# Round the total\n\nIt shows 36.6666.' });
    expect(output).toMatchObject({ planned: true, has_spec: false, task_key: 'PDF-7' });
    expect(file('doc.md')).toBe('# Round the total\n\nIt shows 36.6666.\n');
    expect(file('plan/approved-doc.md')).toBe(file('doc.md'));
    expect(JSON.parse(file('plan/slices.json'))).toEqual([{ name: 'Round the total', title: 'Round the total', branch: 'fix/pdf-7-total', units: [{ id: 'task', title: 'Round the total' }] }]);
    expect([file('plan/requirements.json'), file('qa/scenarios.json')]).toEqual(['[]', '[]']);
    expect(existsSync(join(artifacts, 'plan', 'lite'))).toBe(true);
  });
  test('gives the author the specification of the item with the task', () => {
    const { file } = start({ lite: 'true', task: 'Do PDF-7.', spec: JSON.stringify({ outcome: 'continue', document: '# Spec\n\nR1. Totals are rounded.', approved: true }) });
    expect(file('doc.md')).toBe('# Spec\n\nR1. Totals are rounded.\n\n## The task as it was given to this run\n\nDo PDF-7.\n');
  });
  test('any other run is planned', () => {
    const { output, artifacts } = start({ lite: 'false', task: 'Round the total.' });
    expect(output).toMatchObject({ planned: false });
    expect(existsSync(join(artifacts, 'plan', 'lite'))).toBe(false);
  });
});

describe('the checkout Engineering starts in, left by the stage before', () => {
  /** A checkout of a stage that ended before the base branch got `later.txt`, and Engineering's start in it. */
  function stage() {
    const root = scratch();
    const [main, dir, artifacts] = [join(root, 'app'), join(root, 'stage'), join(root, 'artifacts')];
    const git = (cwd: string, ...args: string[]) => execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', ...args], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
    const commit = (cwd: string, file: string) => {
      writeFileSync(join(cwd, file), file);
      git(cwd, 'add', file);
      git(cwd, 'commit', '-qm', file);
      return git(cwd, 'rev-parse', 'HEAD');
    };
    git(root, 'init', '-q', '--bare', '-b', 'main', 'origin.git');
    git(root, 'clone', '-q', 'origin.git', 'app');
    // What is put aside is a commit, and a machine of CI has nobody to make it.
    for (const [key, value] of [['user.email', 't@t'], ['user.name', 't']]) git(main, 'config', key ?? '', value ?? '');
    mkdirSync(join(main, '.archon'));
    writeFileSync(join(main, '.archon', 'config.yaml'), 'worktree:\n  copyFiles: [.env]\n  postCreate: [cat later.txt > installed]\n');
    writeFileSync(join(main, '.env'), 'A=1');
    writeFileSync(join(main, '.git', 'info', 'exclude'), '.archon/\n.env\ninstalled\n');
    const first = commit(main, 'base.txt');
    git(main, 'push', '-q', 'origin', 'main');
    git(main, 'worktree', 'add', '-q', '-b', 'bb/chat', dir);
    const newest = commit(main, 'later.txt');
    git(main, 'push', '-q', 'origin', 'main');
    const startedBy = (kind: string) => writeFileSync(join(root, 'archon'), `#!/bin/sh\necho '${JSON.stringify({ item: { key: 'ABC-1' }, runs: [{ id: 'run-1', cause: { kind } }] })}'\n`, { mode: 0o755 });
    startedBy('run_ended');
    const start = () => runScript('engineer/scripts/start.ts', { spec: 'null', task: 'x' }, { artifacts, cwd: dir, env: { BASE_BRANCH: 'main', CLAUDE_CONFIG_DIR: root, ARCHON_CLI_COMMAND: JSON.stringify([join(root, 'archon')]) } });
    return { dir, artifacts, first, newest, start, startedBy, commit, git: (...args: string[]) => git(dir, ...args) };
  }

  test('is brought to the newest commit of the base branch, with its dependencies', () => {
    const { dir, newest, start } = stage();
    expect(start().output).toMatchObject({ base: newest });
    expect(readFileSync(join(dir, 'installed'), 'utf8')).toBe('later.txt');
    expect(existsSync(join(dir, '.env'))).toBe(true);
  });
  test('stays where it is when its branch has commits of its own, or GitHub does not answer', () => {
    const own = stage();
    const mine = own.commit(own.dir, 'mine.txt');
    expect(own.start().output).toMatchObject({ base: mine });
    expect(existsSync(join(own.dir, 'installed'))).toBe(false);
    const alone = stage();
    alone.git('remote', 'set-url', 'origin', '/nowhere');
    const { output, stderr } = alone.start();
    expect(output).toMatchObject({ base: alone.first });
    expect(stderr).toContain('Warning, not an error');
  });
  test('is refused with the changes a person made in it meanwhile, and they stay; what postCreate wrote before a start of a person\'s own is put aside', () => {
    const { dir, artifacts, git, first, newest, start, startedBy } = stage();
    writeFileSync(join(dir, 'base.txt'), 'mine');
    const { status, stderr } = start();
    expect(status).not.toBe(0);
    expect(stderr).toContain('has changes that are not committed, and the run would work over them: base.txt.');
    expect([readFileSync(join(dir, 'base.txt'), 'utf8'), git('rev-parse', 'HEAD')]).toEqual(['mine', first]);
    startedBy('operator_start');
    expect(start().output).toMatchObject({ base: newest });
    expect(git('status', '--porcelain')).toBe('');
    expect(readFileSync(join(artifacts, 'undone.md'), 'utf8')).toContain('refs/ew/undone/run-1/start/uncommitted');
  });
  test('gets its dependencies when the run is resumed after an install that failed, whatever that left', () => {
    const { dir, artifacts, git, newest, start } = stage();
    const config = join(dir, '..', 'app', '.archon', 'config.yaml');
    const works = readFileSync(config, 'utf8');
    writeFileSync(config, 'worktree:\n  postCreate: ["echo half > base.txt; exit 1"]\n');
    expect(start()).toMatchObject({ status: 1, stderr: expect.stringContaining('of worktree.postCreate failed') });
    expect(git('rev-parse', 'HEAD')).toBe(newest);
    writeFileSync(config, works);
    expect(start().output).toMatchObject({ base: newest });
    expect([readFileSync(join(dir, 'installed'), 'utf8'), git('status', '--porcelain'), existsSync(join(artifacts, 'setup-due'))]).toEqual(['later.txt', '', false]);
    // Once it is ready it is not made ready again, and changes in it are a person's.
    writeFileSync(join(dir, 'base.txt'), 'mine');
    expect(start().stderr).toContain('has changes that are not committed');
  });
  test('is the one the stage before worked in, on every edge of the chain', () => {
    const { bindings } = Bun.YAML.parse(readFileSync(join(PACK, '.pack', 'pack.yaml'), 'utf8')) as { bindings: Record<string, { run_ended: { checkout?: string } }> };
    expect(Object.values(bindings).map(({ run_ended }) => run_ended.checkout)).toEqual(['ended-run', 'ended-run', 'ended-run', 'ended-run']);
  });
});
