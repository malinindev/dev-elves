import { describe, expect, test } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { outcomes, runScript, scratch, writeJson } from './helpers.ts';

/**
 * A stack of three pull requests, one unit each: `one` changes a.txt, `two` b.txt, `three` c.txt
 * and then fixes what `one` broke in a.txt, in a commit of its own.
 */
function stack(options: { twoTouchesA?: boolean; outOfOrder?: boolean } = {}) {
  const dir = scratch();
  const artifacts = join(dir, 'artifacts');
  const repo = join(dir, 'repo');
  mkdirSync(repo);
  const git = (...args: string[]) => execFileSync('git', args, { cwd: repo, encoding: 'utf8' }).trim();
  const commit = (file: string, text: string, message: string) => {
    writeFileSync(join(repo, file), text);
    git('add', file);
    git('commit', '-qm', message);
    return git('rev-parse', 'HEAD');
  };
  git('init', '-q', '-b', 'work');
  git('config', 'user.email', 't@example.com');
  git('config', 'user.name', 't');
  for (const file of ['a.txt', 'b.txt', 'c.txt']) writeFileSync(join(repo, file), `${file}\n`);
  git('add', '.');
  git('commit', '-qm', 'base');
  const base = git('rev-parse', 'HEAD');
  const broke = commit('a.txt', 'a.txt changed\n', 'one: change a');
  const two = options.twoTouchesA ? commit('a.txt', 'a.txt changed\nand more\n', 'two: change a again') : commit('b.txt', 'b.txt two\n', 'two: change b');
  const three = commit('c.txt', 'c.txt three\n', 'three: change c');
  const fix = commit('a.txt', options.twoTouchesA ? 'a.txt fixed\nand more\n' : 'a.txt fixed\n', 'three: fix what one broke in a');
  // Out of order: pull request one's second unit was built after pull request two's unit.
  const starts = options.outOfOrder ? { U1: base, U2: two, U3: broke } : { U1: base, U2: broke, U3: two };
  writeJson(
    join(artifacts, 'plan', 'slices.json'),
    options.outOfOrder
      ? [{ name: 'one', units: ['U1', 'U2'] }, { name: 'two', units: ['U3'] }]
      : [{ name: 'one', units: ['U1'] }, { name: 'two', units: ['U2'] }, { name: 'three', units: ['U3'] }],
  );
  const unit = (id: keyof typeof starts) => ({ id, title: id, depends_on: [], status: 'done', start_sha: starts[id], rounds: 1, checks: 0, consults: 0, mode: 'implement', findings: '', guidance: '', reviewed_sha: null, review: '', serious: [], review_failures: 0 });
  writeJson(join(artifacts, 'build', 'state.json'), { units: [unit('U1'), unit('U2'), unit('U3')], blocked: '', token: '', applied: [], carried: [], moves: [{ commit: fix, into: broke }] });
  const log = join(dir, 'checked.log');
  /** The placement, after a fixer's moves (`fixed`) were kept as the step after a fix keeps them. */
  const place = (inputs: { verify?: string; fixed?: unknown } = {}) => {
    if (inputs.fixed !== undefined) {
      const listing = outcomes(dir, [{ node_id: 'fix', state: 'completed', output: inputs.fixed }]);
      runScript('engineer-check/scripts/keep-moves.ts', { fixer: 'fix' }, { artifacts, cwd: repo, env: { NODE_OUTCOMES_FILE: listing } });
    }
    return runScript('engineer-check/scripts/place.ts', { base, commit_checks: inputs.verify ?? `cat a.txt b.txt >> ${log}` }, { artifacts, cwd: repo });
  };
  const remarks = () => (existsSync(join(artifacts, 'remarks.json')) ? (JSON.parse(readFileSync(join(artifacts, 'remarks.json'), 'utf8')) as { text: string }[]).map(r => r.text) : []);
  const state = () => JSON.parse(readFileSync(join(artifacts, 'build', 'state.json'), 'utf8')) as { moves: unknown[] };
  const subjects = () => git('log', '--format=%s', `${base}..HEAD`).split('\n').reverse();
  return { artifacts, repo, git, base, broke, two, three, fix, log, place, state, subjects, remarks };
}

describe('fixes move to the pull request of the commit they fix', () => {
  test('a fix moves to the end of that pull request, each changed pull request is checked, and the top keeps its code', () => {
    const s = stack();
    const top = s.git('rev-parse', 'HEAD^{tree}');
    const result = s.place();
    expect(result.output).toMatchObject({ moved: true, status: 'placed' });
    expect(s.subjects()).toEqual(['one: change a', 'three: fix what one broke in a', 'two: change b', 'three: change c']);
    expect(s.git('rev-parse', 'HEAD^{tree}')).toBe(top);
    expect(s.git('symbolic-ref', '--short', 'HEAD')).toBe('work');
    expect(s.git('status', '--porcelain')).toBe('');
    // Pull requests one and two now hold the fix; each was checked with its own commit checked out.
    expect(readFileSync(s.log, 'utf8')).toBe('a.txt fixed\nb.txt\na.txt fixed\nb.txt two\n');
    const layers = JSON.parse(readFileSync(join(s.artifacts, 'build', 'layers.json'), 'utf8')) as { name: string; tip: string }[];
    expect(layers.map(l => [l.name, s.git('show', '-s', '--format=%s', l.tip)])).toEqual([
      ['one', 'three: fix what one broke in a'],
      ['two', 'two: change b'],
    ]);
    expect(s.state().moves).toEqual([]);
    // The boundaries before, for a placement stopped before the branches moved.
    const previous = JSON.parse(readFileSync(join(s.artifacts, 'build', 'layers.previous.json'), 'utf8')) as { tip: string }[];
    expect(previous.map(l => l.tip)).toEqual([s.broke, s.two]);
    // The commit below the first one that moved keeps its identity.
    expect(s.git('rev-list', '--reverse', `${s.base}..HEAD`).split('\n')[0]).toBe(s.broke);
  });

  test('a placement stopped after its branches moved, before it cleared the moves, is not replayed', () => {
    const s = stack();
    const fixed = { moves: [{ commit: s.fix, into: s.broke }] };
    const before = readFileSync(join(s.artifacts, 'build', 'state.json'), 'utf8');
    const old = s.git('rev-parse', 'HEAD');
    expect(s.place({ fixed }).output).toMatchObject({ status: 'placed' });
    const head = s.git('rev-parse', 'HEAD');
    // What adoption reads to keep a rewritten top that was not pushed yet.
    expect(JSON.parse(readFileSync(join(s.artifacts, 'build', 'placed.json'), 'utf8'))).toMatchObject({ refs: { HEAD: head }, top_before: old });
    // As the run left it when it stopped right after the ref transaction.
    writeFileSync(join(s.artifacts, 'build', 'state.json'), before);
    expect(s.place({ fixed }).output).toMatchObject({ moved: false, status: 'nothing' });
    expect(s.git('rev-parse', 'HEAD')).toBe(head);
    expect(s.state().moves).toEqual([]);
  });

  test('a pull request that fails its checks with the fix changes nothing, and the move stays pending', () => {
    const s = stack();
    const head = s.git('rev-parse', 'HEAD');
    const result = s.place({ verify: "grep -q 'two' b.txt" });
    expect(result.output).toMatchObject({ moved: false, status: 'failed' });
    expect(String(result.output?.findings)).toContain('Pull request one fails');
    expect(s.git('rev-parse', 'HEAD')).toBe(head);
    expect(s.git('symbolic-ref', '--short', 'HEAD')).toBe('work');
    expect(existsSync(join(s.artifacts, 'check', 'placing.json'))).toBe(false);
    expect(s.state().moves).toHaveLength(1);
    expect(s.remarks()[0]).toStartWith('The fixes stay where they are, not moved to the pull requests of the commits they fix, so a pull request below may not pass alone: Pull request one fails');
  });

  test('a fix that does not apply at the end of its pull request changes nothing', () => {
    const s = stack({ twoTouchesA: true });
    const head = s.git('rev-parse', 'HEAD');
    const result = s.place();
    expect(result.output).toMatchObject({ status: 'failed' });
    expect(String(result.output?.findings)).toContain('conflicts');
    expect(s.git('rev-parse', 'HEAD')).toBe(head);
    expect(s.state().moves).toHaveLength(1);
  });

  test("the fixer's moves are kept before anything moves", () => {
    const s = stack({ twoTouchesA: true });
    s.place({ fixed: { status: 'complete', moves: [{ commit: s.three, into: s.broke }] } });
    expect(s.state().moves).toHaveLength(2);
  });

  test('units not built pull request by pull request cannot tell the pull requests apart: a move blocks', () => {
    const s = stack({ outOfOrder: true });
    expect(s.place().output).toMatchObject({ status: 'blocked' });
  });

  test('a fix already in the pull request of the commit it fixes stays where it is', () => {
    const s = stack();
    writeJson(join(s.artifacts, 'build', 'state.json'), { ...JSON.parse(readFileSync(join(s.artifacts, 'build', 'state.json'), 'utf8')), moves: [{ commit: s.fix, into: s.three }] });
    const head = s.git('rev-parse', 'HEAD');
    expect(s.place().output).toMatchObject({ moved: false, status: 'nothing' });
    expect(s.git('rev-parse', 'HEAD')).toBe(head);
    expect(s.state().moves).toEqual([]);
    expect(existsSync(join(s.artifacts, 'build', 'layers.json'))).toBe(true);
  });

  test('after delivery, the published branches of the lower pull requests move with the fix', () => {
    const s = stack();
    s.git('branch', 'pr-one', s.broke);
    s.git('branch', 'pr-two', s.two);
    writeJson(join(s.artifacts, 'ship', 'prs.json'), [
      { url: 'u1', base: 'main', head: 'pr-one' },
      { url: 'u2', base: 'pr-one', head: 'pr-two' },
      { url: 'u3', base: 'pr-two', head: 'work' },
    ]);
    expect(s.place().output).toMatchObject({ status: 'placed' });
    expect(s.git('show', '-s', '--format=%s', 'pr-one')).toBe('three: fix what one broke in a');
    expect(s.git('show', '-s', '--format=%s', 'pr-two')).toBe('two: change b');
    expect(s.git('merge-base', '--is-ancestor', 'pr-two', 'work')).toBe('');
  });

  test('a ref transaction that failed placed nothing, even when only a boundary was to move', () => {
    const s = stack();
    s.git('branch', 'pr-one', s.broke);
    s.git('branch', 'pr-two', s.three);
    writeJson(join(s.artifacts, 'ship', 'prs.json'), [
      { url: 'u1', base: 'main', head: 'pr-one' },
      { url: 'u2', base: 'pr-one', head: 'pr-two' },
      { url: 'u3', base: 'pr-two', head: 'work' },
    ]);
    // `two` fixes `one` and already follows it: only pull request one's branch moves, HEAD stays.
    const file = join(s.artifacts, 'build', 'state.json');
    writeJson(file, { ...JSON.parse(readFileSync(file, 'utf8')), moves: [{ commit: s.two, into: s.broke }] });
    // Another process holds the lower branch, so the transaction fails as a whole.
    const lock = join(s.repo, '.git', 'refs', 'heads', 'pr-one.lock');
    writeFileSync(lock, '');
    expect(s.place().output).toMatchObject({ status: 'failed' });
    expect(s.git('rev-parse', 'pr-one')).toBe(s.broke);
    expect(s.state().moves).toHaveLength(1);
    execFileSync('rm', [lock]);
    expect(s.place().output).toMatchObject({ moved: true, status: 'placed' });
    expect(s.git('rev-parse', 'pr-one')).toBe(s.two);
  });

  test("a validation fixer's moves reach the placement", () => {
    const s = stack();
    // The build left nothing pending; the move comes from the fixer of what validation found.
    writeJson(join(s.artifacts, 'build', 'state.json'), { ...JSON.parse(readFileSync(join(s.artifacts, 'build', 'state.json'), 'utf8')), moves: [] });
    expect(s.place({ fixed: { status: 'complete', moves: [{ commit: s.fix.slice(0, 10), into: s.broke.slice(0, 10) }] } }).output).toMatchObject({ moved: true, status: 'placed' });
    expect(s.subjects()).toEqual(['one: change a', 'three: fix what one broke in a', 'two: change b', 'three: change c']);
  });

  test('a check stopped with a pull request checked out is put back on its branch first', () => {
    const s = stack();
    s.git('checkout', '-q', '--detach', s.broke);
    mkdirSync(join(s.artifacts, 'check'), { recursive: true });
    writeFileSync(join(s.artifacts, 'check', 'placing.json'), JSON.stringify({ branch: 'work' }));
    expect(s.place().output).toMatchObject({ status: 'placed' });
    expect(s.git('symbolic-ref', '--short', 'HEAD')).toBe('work');
  });

  test("a person's edits on the branch after a stopped check are kept", () => {
    const s = stack();
    writeJson(join(s.artifacts, 'plan', 'slices.json'), []);
    mkdirSync(join(s.artifacts, 'check'), { recursive: true });
    writeFileSync(join(s.artifacts, 'check', 'placing.json'), JSON.stringify({ branch: 'work' }));
    writeFileSync(join(s.repo, 'c.txt'), 'edited by a person\n');
    expect(s.place().output).toMatchObject({ status: 'nothing' });
    expect(readFileSync(join(s.repo, 'c.txt'), 'utf8')).toBe('edited by a person\n');
    expect(existsSync(join(s.artifacts, 'check', 'placing.json'))).toBe(false);
  });

  test('a placement stopped before the branches moved leaves the boundaries before it', () => {
    const s = stack({ outOfOrder: true });
    writeJson(join(s.artifacts, 'build', 'layers.json'), [{ name: 'one', tip: '0'.repeat(40) }]);
    writeJson(join(s.artifacts, 'build', 'layers.previous.json'), [{ name: 'one', tip: s.two }]);
    expect(s.place().output).toMatchObject({ status: 'placed' });
    expect(s.subjects()).toEqual(['one: change a', 'two: change b', 'three: fix what one broke in a', 'three: change c']);
  });

  test('a fix at the start of the next pull request moves only the boundary', () => {
    const s = stack();
    const file = join(s.artifacts, 'build', 'state.json');
    const state = JSON.parse(readFileSync(file, 'utf8'));
    state.units[2].start_sha = s.three;
    state.moves = [{ commit: s.two, into: s.broke }];
    writeJson(file, state);
    const head = s.git('rev-parse', 'HEAD');
    expect(s.place().output).toMatchObject({ moved: true, status: 'placed' });
    expect(s.git('rev-parse', 'HEAD')).toBe(head);
    expect(readFileSync(s.log, 'utf8')).toBe('a.txt changed\nb.txt two\n');
    const layers = JSON.parse(readFileSync(join(s.artifacts, 'build', 'layers.json'), 'utf8')) as { tip: string }[];
    expect(layers.map(l => s.git('show', '-s', '--format=%s', l.tip))).toEqual(['two: change b', 'three: change c']);
  });

  test('a move that names no earlier commit of this run stays where it is, a remark; the others move', () => {
    const s = stack();
    const result = s.place({ fixed: { status: 'complete', moves: [{ commit: 'deadbeef', into: s.broke }, { commit: s.two, into: s.three }] } });
    expect(result.output).toMatchObject({ moved: true, status: 'placed' });
    expect(s.subjects()).toEqual(['one: change a', 'three: fix what one broke in a', 'two: change b', 'three: change c']);
    expect(s.remarks()).toEqual([expect.stringContaining(`deadbeef (fixes ${s.broke})`)]);
    expect(s.remarks()[0]).toContain(`${s.two} (fixes ${s.three})`);
    expect(s.state().moves).toEqual([]);
  });

  test('when no move can be placed, nothing moves', () => {
    const s = stack();
    writeJson(join(s.artifacts, 'build', 'state.json'), { ...JSON.parse(readFileSync(join(s.artifacts, 'build', 'state.json'), 'utf8')), moves: [{ commit: 'deadbeef', into: s.broke }] });
    const head = s.git('rev-parse', 'HEAD');
    expect(s.place().output).toMatchObject({ moved: false, status: 'nothing' });
    expect(s.git('rev-parse', 'HEAD')).toBe(head);
    expect(s.state().moves).toEqual([]);
  });

  test('a fix of a fix follows it to its pull request', () => {
    const s = stack();
    writeFileSync(join(s.repo, 'a.txt'), 'a.txt fixed better\n');
    s.git('commit', '-qam', 'three: fix the fix');
    const better = s.git('rev-parse', 'HEAD');
    expect(s.place({ fixed: { status: 'complete', moves: [{ commit: better, into: s.fix }] } }).output).toMatchObject({ status: 'placed' });
    expect(s.subjects()).toEqual(['one: change a', 'three: fix what one broke in a', 'three: fix the fix', 'two: change b', 'three: change c']);
  });

  test("a check that rewrites a tracked file leaves nothing for the next pull request's check", () => {
    const s = stack();
    expect(s.place({ verify: `cat a.txt b.txt c.txt >> ${s.log} && echo dirt >> c.txt` }).output).toMatchObject({ status: 'placed' });
    expect(readFileSync(s.log, 'utf8')).toBe('a.txt fixed\nb.txt\nc.txt\na.txt fixed\nb.txt two\nc.txt\n');
    expect(s.git('status', '--porcelain')).toBe('');
  });

  test('branches that cannot move keep the record of where the pull requests end', () => {
    const s = stack();
    const head = s.git('rev-parse', 'HEAD');
    writeFileSync(join(s.repo, '.git', 'refs', 'heads', 'work.lock'), '');
    const result = s.place();
    expect(result.output).toMatchObject({ moved: false, status: 'failed' });
    expect(s.git('rev-parse', 'HEAD')).toBe(head);
    const layers = JSON.parse(readFileSync(join(s.artifacts, 'build', 'layers.json'), 'utf8')) as { tip: string }[];
    expect(layers.map(l => l.tip)).toEqual([s.broke, s.two]);
    expect(s.state().moves).toHaveLength(1);
  });

  test('an ignored file a lower pull request tracks stops its check instead of being overwritten', () => {
    const s = stack();
    s.git('rm', '-q', 'b.txt');
    writeFileSync(join(s.repo, '.gitignore'), 'b.txt\n');
    s.git('add', '.gitignore');
    s.git('commit', '-qm', 'three: stop tracking b');
    writeFileSync(join(s.repo, 'b.txt'), 'kept locally\n');
    const head = s.git('rev-parse', 'HEAD');
    expect(s.place().output).toMatchObject({ moved: false, status: 'failed' });
    expect(readFileSync(join(s.repo, 'b.txt'), 'utf8')).toBe('kept locally\n');
    expect(s.git('rev-parse', 'HEAD')).toBe(head);
    expect(s.git('symbolic-ref', '--short', 'HEAD')).toBe('work');
  });

  test('one pull request has nothing to move', () => {
    const s = stack();
    writeJson(join(s.artifacts, 'plan', 'slices.json'), []);
    const head = s.git('rev-parse', 'HEAD');
    expect(s.place().output).toMatchObject({ status: 'nothing' });
    expect(s.git('rev-parse', 'HEAD')).toBe(head);
    expect(s.state().moves).toEqual([]);
  });
});
