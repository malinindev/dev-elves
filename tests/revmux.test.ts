import { describe, expect, test } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Job } from '../workflows/.shared/journal.ts';
import { reviewState, stopReview } from '../workflows/.shared/review-job.ts';
import { runScript, scratch } from './helpers.ts';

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
  const unit = { task: 'pr-1', profile: 'comprehensive', base: 'HEAD', scope: 'a pull request', goal: '', context_files: '' };
  const plan = { task: 'plan', profile: 'ew-plan', base: 'HEAD', scope: 'the plan', goal: '', context_files: '' };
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

  test('a review a resumed run interrupted, or one that did not complete, keeps its directory', () => {
    const { artifacts, review } = checkout(fake);
    mkdirSync(join(artifacts, 'revmux', 'tasks', 'plan', '01'), { recursive: true });
    mkdirSync(join(artifacts, 'revmux', 'tasks', 'plan', '02-retry'), { recursive: true });
    writeFileSync(join(artifacts, 'revmux', 'tasks', 'plan', '02-retry', 'incomplete.md'), 'The review did not complete');
    expect(review(plan).output).toMatchObject({ complete: true, clean: true });
    expect(existsSync(join(artifacts, 'revmux', 'tasks', 'plan', '03', 'findings.md'))).toBe(true);
  });

  test('the reviewers of a plan get the task as it was given', () => {
    const { artifacts, review } = checkout(fake);
    review({ ...plan, request: 'Add quick tips', context_files: 'request.md,doc.md' });
    expect(read(join(artifacts, 'revmux', 'tasks', 'plan', '01', 'input', 'context', 'request.md'))).toBe('Add quick tips\n');
  });

  test('each review of a task is a round of its own, beside the task file revmux keeps', () => {
    const { artifacts, review } = checkout(fake);
    expect(review(unit).output).toMatchObject({ complete: true });
    expect(existsSync(join(artifacts, 'revmux', 'tasks', 'pr-1', 'task.md'))).toBe(true);
    expect(review(unit).output).toMatchObject({ complete: true, report: join(artifacts, 'revmux', 'tasks', 'pr-1', '02', 'findings.md') });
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

  test('verification is grouped by reviewer: the first attempt cannot fail on long directory names', () => {
    // Fails as revmux did on three deep directories, unless verification is grouped by source.
    const { review } = checkout(fake.replace('else\n', 'elif [[ " $* " != *" --verify-group-by source "* ]]; then\n  echo "file name too long" >&2; exit 2\nelse\n'));
    const { output } = review(unit);
    expect(output).toMatchObject({ complete: true, clean: true });
    expect(String(output?.report)).not.toContain('retry');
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
    const { review } = checkout(fake.replace('else\n', `elif [[ " $* " == *"-retry "* ]]; then\n  echo '${empty}'\nelse\n  echo '${partial}'; exit 1\n`));
    const { output } = review(plan);
    expect(output).toMatchObject({ complete: false, blocking: 1 });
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

describe('a review in the background', () => {
  /** Starts a review of the last commit with this revmux on PATH, in a process that ends at once. */
  function started(script: string) {
    const dir = scratch();
    const [repo, artifacts, bin] = [join(dir, 'repo'), join(dir, 'artifacts'), join(dir, 'bin')];
    for (const each of [repo, bin]) mkdirSync(each);
    const git = (...args: string[]) => execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', ...args], { cwd: repo, encoding: 'utf8' }).trim();
    git('init', '-q');
    git('commit', '-q', '--allow-empty', '-m', 'base');
    writeFileSync(join(repo, 'a.txt'), 'committed');
    git('add', '.');
    git('commit', '-q', '-m', 'unit');
    writeFileSync(join(bin, 'revmux'), script, { mode: 0o755 });
    const module = join(import.meta.dir, '..', 'workflows', '.shared', 'review-job.ts');
    const round = { task: 'pr-1', profile: 'comprehensive', base: git('rev-parse', 'HEAD~1'), scope: 'a pull request', goal: '', context_files: [] };
    const code = `import { startReview } from ${JSON.stringify(module)}; console.log(JSON.stringify(startReview(${JSON.stringify(round)}, ${JSON.stringify(git('rev-parse', 'HEAD'))})));`;
    const job = JSON.parse(execFileSync('bun', ['--no-env-file', '-e', code], { cwd: repo, encoding: 'utf8', env: { PATH: `${bin}:${process.env.PATH}`, HOME: process.env.HOME ?? '', ARTIFACTS_DIR: artifacts } })) as Job;
    // The author goes on in the checkout meanwhile.
    writeFileSync(join(repo, 'a.txt'), 'being changed');
    return { job, dir };
  }
  async function until(job: Job, state: string) {
    for (let i = 0; i < 100 && reviewState(job).state !== state; i += 1) await Bun.sleep(100);
    return reviewState(job);
  }
  const lay = 'if [ "$1" = new ]; then round="$7/$3/$5"; mkdir -p "$round/input"; printf \'{"round_dir":"%s","input_dir":"%s/input","scope":"%s/input/scope.md"}\' "$round" "$round" "$round"; exit; fi\n';

  test('outlives the step that started it and reads its own copy of the commit', async () => {
    const { job, dir } = started(`#!/usr/bin/env bash\n${lay}sleep 1; cat a.txt > ${'${0%/*}'}/seen; echo '{"sources":{"expected":1,"reported":1,"degraded":[]},"findings":[{"id":"b-1","severity":"major","title":"Lost write"}]}'; exit 1\n`);
    expect(reviewState(job)).toEqual({ state: 'running' });
    expect(await until(job, 'over')).toMatchObject({ state: 'over', reviewed: { complete: true, clean: false, blocking: 1 } });
    expect(readFileSync(join(dir, 'bin', 'seen'), 'utf8')).toBe('committed');
  }, 20_000);
  test('one stopped with all it started, or that died, is lost', async () => {
    const { job, dir } = started(`#!/usr/bin/env bash\n${lay}echo $$ > ${'${0%/*}'}/pid; sleep 60\n`);
    const pid = join(dir, 'bin', 'pid');
    for (let i = 0; i < 100 && !existsSync(pid); i += 1) await Bun.sleep(100);
    stopReview(job);
    expect(await until(job, 'lost')).toEqual({ state: 'lost' });
    await Bun.sleep(200);
    expect(() => process.kill(Number(readFileSync(pid, 'utf8')), 0)).toThrow();
    // Its pid may be another program's by now.
    expect(reviewState({ ...job, pid: process.pid })).toEqual({ state: 'lost' });
  }, 20_000);
});
