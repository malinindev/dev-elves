// What the pack does around a review its author runs: the rules it lays out, and what it reads of how it ended.
import { describe, expect, test } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { configDir, prepareReviewRules, reviewEnd, reviewTask, tasksDir } from '../workflows/.shared/review.ts';
import { PACK, scratch, writeJson } from './helpers.ts';

const major = { id: 'b-1', severity: 'major', title: 'Lost write', file: 'src/a.ts', line: 12 };
const minor = { id: 'b-2', severity: 'minor', title: 'Name the hook' };
const whole = { expected: 2, reported: 2, degraded: [] };

describe('how a review ended', () => {
  /** A review of these rounds, each with what revmux wrote as its `findings.json`: null when it never did. */
  function ended(...rounds: (object | string | null)[]) {
    const artifacts = join(scratch(), 'artifacts');
    rounds.forEach((report, at) => {
      const round = join(tasksDir(artifacts), reviewTask(0), `${at + 1}-round`);
      mkdirSync(join(round, 'input'), { recursive: true });
      if (typeof report === 'string') writeFileSync(join(round, 'findings.json'), report);
      else if (report) writeJson(join(round, 'findings.json'), report);
    });
    return reviewEnd(reviewTask(0), false, artifacts);
  }

  test('the last round says what is open: critical and major findings gate, a question never does', () => {
    expect(ended({ sources: whole, findings: [{ ...major, id: 'old' }] }, { sources: whole, findings: [major, minor], open_questions: ['Should the cap apply to admins?', { id: 'o-1', title: 'Is the old flag still read?', file: 'a.ts', line: 3 }] })).toEqual({
      rounds: 2,
      problem: '',
      failures: 0,
      findings: [
        { id: '2-round/b-1', gating: true, line: '[major] Lost write (src/a.ts:12)' },
        { id: '2-round/b-2', gating: false, line: '[minor] Name the hook' },
        { id: '2-round/q1', gating: false, line: '[question] Should the cap apply to admins?' },
        { id: '2-round/o-1', gating: false, line: '[question] Is the old flag still read? (a.ts:3)' },
      ],
    });
  });
  test('rounds are in the order of their numbers', () => {
    const rounds = Array.from({ length: 10 }, (_, at) => ({ sources: whole, findings: at === 9 ? [] : [major] }));
    expect(ended(...rounds)).toMatchObject({ rounds: 10, findings: [] });
  });
  test('a round some reviewer did not report in, was cut off or is broken is no verdict: the last whole one stands', () => {
    const good = { sources: whole, findings: [major] };
    expect(ended(good, null)).toMatchObject({ rounds: 2, failures: 1, problem: 'the round ended without a report', findings: [{ id: '1-round/b-1' }] });
    expect(ended(good, null, '{"sources":')).toMatchObject({ failures: 2, findings: [{ id: '1-round/b-1' }] });
    expect(ended(good, { sources: { expected: 3, reported: 2, degraded: ['bugs'] }, findings: [] })).toMatchObject({ failures: 1, problem: '2 of 3 reviewers reported; degraded: bugs', findings: [{ id: '1-round/b-1' }] });
    // With no whole round, what one of them found is better than nothing.
    expect(ended({ findings: [minor] }, null)).toMatchObject({ failures: 2, findings: [{ id: '1-round/b-2' }] });
  });
  test('what a round that failed after the last whole one did find stands beside it', () => {
    const partial = { sources: { expected: 2, reported: 1, degraded: [] }, findings: [{ ...major, severity: 'critical', title: 'Lost page' }] };
    expect(ended({ sources: whole, findings: [minor] }, { sources: whole, findings: [major] }, partial, null).findings.map(f => `${f.id} ${f.line}`)).toEqual(['2-round/b-1 [major] Lost write (src/a.ts:12)', '3-round/b-1 [critical] Lost page (src/a.ts:12)']);
  });
  test('a finding revmux could not verify is told as one', () => {
    expect(ended({ sources: whole, findings: [{ ...major, verdict: 'unverified' }, { ...minor, verdict: 'confirmed' }] }).findings.map(f => f.line)).toEqual(['[major] Lost write (src/a.ts:12) (nobody verified it)', '[minor] Name the hook']);
  });
  test('a review nobody ran is a problem of its own', () => {
    expect(ended()).toEqual({ rounds: 0, problem: 'no round of it was run', failures: 0, findings: [] });
  });
});

describe('the rules a review goes by', () => {
  test("the project's own as of the commit the run started on, with the pack's profiles beside them", () => {
    const dir = scratch();
    const artifacts = join(dir, 'artifacts');
    const git = (...args: string[]) => execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', ...args], { cwd: dir, encoding: 'utf8' }).trim();
    git('init', '-q');
    mkdirSync(join(dir, '.revmux'));
    writeFileSync(join(dir, '.revmux', 'config.toml'), 'strict');
    git('add', '.revmux');
    git('commit', '-q', '-m', 'rules');
    const base = git('rev-parse', 'HEAD');
    writeFileSync(join(dir, '.revmux', 'config.toml'), 'changed by the author');
    prepareReviewRules(base, artifacts, dir);
    expect(readFileSync(join(configDir(artifacts), 'config.toml'), 'utf8')).toBe('strict');
    expect(existsSync(join(configDir(artifacts), 'prompts', 'profiles', 'ew-plan.md'))).toBe(true);
    expect(existsSync(join(configDir(artifacts), 'lenses', 'scope-guardian.md'))).toBe(true);
    expect(existsSync(tasksDir(artifacts))).toBe(true);
    // Only a listing that ran says the project has none.
    expect(() => prepareReviewRules('no-such-commit', artifacts, dir)).toThrow('git ls-tree no-such-commit failed');
  });
  test('are laid out again from the pack as Archon keeps it, read-only', () => {
    const dir = scratch();
    const pack = join(dir, 'pack');
    cpSync(PACK, pack, { recursive: true });
    execFileSync('chmod', ['-R', 'a-w', pack]);
    execFileSync('git', ['init', '-q'], { cwd: dir });
    execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-q', '--allow-empty', '-m', 'x'], { cwd: dir });
    const again = `const { prepareReviewRules } = await import(${JSON.stringify(join(pack, '.shared', 'review.ts'))}); for (const _ of [1, 2]) prepareReviewRules('HEAD', ${JSON.stringify(join(dir, 'artifacts'))}, ${JSON.stringify(dir)});`;
    try {
      execFileSync('bun', ['-e', again], { stdio: 'pipe' });
    } finally {
      execFileSync('chmod', ['-R', 'u+w', pack]);
    }
    expect(existsSync(join(configDir(join(dir, 'artifacts')), 'prompts', 'profiles', 'ew-plan.md'))).toBe(true);
  });
});
