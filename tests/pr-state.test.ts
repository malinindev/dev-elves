// skills/_shared/pr-state.ts against a stand-in for GitHub: what a pull request needs now, whom to ask
// again, what a pass has settled, and when the watch ends.
import { describe, expect, test } from 'bun:test';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { PACK, scratch, writeJson } from './helpers.ts';

const SCRIPT = resolve(PACK, '..', 'skills', 'elf-pr', 'scripts', 'pr-state.ts');
const LINK = 'https://github.com/o/r/pull/7';
type State = { status: string; why: string[]; fork: string; asked_for_changes: string[]; threads: { id: string; resolved: boolean; waits: boolean }[]; notes: { id: string; body: string }[]; red: { id: string; settled: boolean }[]; conflict: string; ask_again?: { people: string[]; bots: string[] } };

let at = 0;
const by = (login: string, id: string, body: string, more: object = {}) => ({ id, author: { login, __typename: /bot|codex|cursor/.test(login) ? 'Bot' : 'User' }, createdAt: new Date(Date.UTC(2026, 0, 1, 0, at++)).toISOString(), body, url: `https://c/${id}`, ...more });
const thread = (id: string, ...comments: object[]) => ({ id, isResolved: false, path: 'a.ts', line: 3, comments: { nodes: comments } });
const check = (name: string, conclusion: string, status = 'COMPLETED') => ({ __typename: 'CheckRun', name, status, conclusion, detailsUrl: `https://ci/${name}` });

/** A pull request of the user `me`, approved, green and mergeable but for what `view` and `said` change. */
function pull(view: object = {}, said: { threads?: object[]; reviews?: object[]; comments?: object[]; below?: number; base?: string } = {}) {
  const root = scratch();
  const [bin, file, dir] = [join(root, 'bin'), join(root, 'github.json'), join(root, 'checkout')];
  const put = (change: object = {}, talk: typeof said = said) => writeJson(file, {
    view: { url: LINK, number: 7, title: 'T', state: 'OPEN', isDraft: false, author: { login: 'me' }, updatedAt: '2026-01-01T00:00:00Z', headRefName: 'f', headRefOid: 'abcdef1234567', baseRefName: 'main', isCrossRepository: false, mergeable: 'MERGEABLE', mergeStateStatus: 'CLEAN', reviewDecision: 'APPROVED', statusCheckRollup: [check('test', 'SUCCESS')], autoMergeRequest: null, additions: 3, deletions: 2, changedFiles: 1, ...view, ...change },
    talk: { reviewThreads: talk.threads ?? [], reviews: talk.reviews ?? [], comments: talk.comments ?? [] },
    rest: { reviewRequests: { nodes: [] }, baseRefName: talk.base ?? 'feature/below', baseRef: { associatedPullRequests: { nodes: talk.below ? [{ number: talk.below }] : [] } } },
  });
  put();
  mkdirSync(bin);
  mkdirSync(dir);
  execFileSync('git', ['init', '-q', dir]);
  execFileSync('git', ['remote', 'add', 'origin', 'git@github.com:O/r.git'], { cwd: dir });
  // Each look is counted; `after` in the file is what GitHub says from that look on.
  writeFileSync(join(bin, 'gh'), `#!/usr/bin/env bun
import { appendFileSync, existsSync, readFileSync } from 'node:fs';
const args = process.argv.slice(2);
const github = JSON.parse(readFileSync('${file}', 'utf8'));
if (existsSync('${file}.down')) { console.error('no route to host'); process.exit(1); }
const looks = existsSync('${file}.looks') ? readFileSync('${file}.looks', 'utf8').length : 0;
const later = existsSync('${file}.later') ? JSON.parse(readFileSync('${file}.later', 'utf8')) : undefined;
if (args[0] === 'pr') { appendFileSync('${file}.looks', '.'); console.log(args.includes('.url') ? '${LINK}' : JSON.stringify(later && looks >= later.at ? { ...github.view, ...later.view } : github.view)); }
else if (args[1] === 'graphql') {
  // Two to a page, as \`--paginate --slurp\` gives them; a name that is a number has to stay a text.
  if (!args.includes('--paginate') || !args.includes('--slurp') || args[args.indexOf('repo=r') - 1] !== '-f') process.exit(1);
  const part = Object.keys(github.talk).find(name => args.find(arg => arg.startsWith('query=')).includes(name + '(first: 100'));
  const all = github.talk[part];
  const pages = Array.from({ length: Math.max(1, Math.ceil(all.length / 2)) }, (_, i) => all.slice(2 * i, 2 * i + 2));
  console.log(JSON.stringify(pages.map(nodes => ({ data: { repository: { defaultBranchRef: { name: 'main' }, pullRequest: { ...github.rest, [part]: { nodes } } } } }))));
}
else console.log('me');
`, { mode: 0o755 });
  /** How long a command watches. */
  const time = { EW_WAIT_MS: '400' };
  const run = (...args: string[]) => spawnSync('bun', [SCRIPT, ...args], { cwd: dir, encoding: 'utf8', env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, XDG_STATE_HOME: join(root, 'state'), EW_POLL_MS: '1', ...time } });
  const state = (...args: string[]) => JSON.parse(run(LINK, ...args).stdout) as State;
  return { dir, file, put, run, state, time, looks: () => readFileSync(`${file}.looks`, 'utf8').length };
}
const statusOf = (...args: Parameters<typeof pull>) => {
  const { status, why } = pull(...args).state();
  return [status, why.join()];
};

describe('which pull request', () => {
  test('a link with a tail is taken, and none means the current branch', () => {
    const { run } = pull();
    for (const args of [[`${LINK}/files#diff-1`], []]) expect(JSON.parse(run(...args).stdout)).toMatchObject({ url: LINK, status: 'ready' });
  });
  test('a tracker ID, a bare number and an issue are refused', () => {
    const { run } = pull();
    for (const argument of ['ABC-123', '7', 'https://github.com/o/r/issues/7']) expect(run(argument)).toMatchObject({ status: 2, stdout: '', stderr: expect.stringContaining('Not a link to a pull request') });
  });
});

describe('what it needs', () => {
  test('nothing, once it is approved, green and answered', () => {
    expect(statusOf()).toEqual(['ready', '']);
    expect(statusOf({ reviewDecision: '' })).toEqual(['ready', '']);
    expect(statusOf({ state: 'MERGED' })).toEqual(['closed', 'merged']);
    expect(statusOf({ author: { login: 'ann' }, reviewDecision: '' })).toEqual(['theirs', '']);
  });
  test('a pass, for what waits in threads, outside them, in CI and with the base branch', () => {
    const { status, why } = pull({ mergeable: 'CONFLICTING', statusCheckRollup: [check('lint', 'FAILURE'), check('test', '', 'IN_PROGRESS')] }, { threads: [thread('T1', by('ann', '1', 'Why?'))], comments: [by('ann', '2', 'And this?')] }).state();
    expect(status).toBe('work');
    expect(why).toEqual(['open threads that wait: 1', 'comments outside threads that wait: 1', 'lint is red', 'it conflicts with main']);
    expect(statusOf({ mergeStateStatus: 'BEHIND' })).toEqual(['work', expect.stringContaining('it is behind main')]);
  });
  test('others to act, while checks run or nobody has approved', () => {
    expect(statusOf({ statusCheckRollup: [check('test', '', 'IN_PROGRESS')] })).toEqual(['wait', 'checks still run: test']);
    expect(statusOf({ statusCheckRollup: [], updatedAt: new Date().toISOString(), mergeStateStatus: 'BLOCKED' })).toEqual(['wait', expect.stringContaining('no check has started yet')]);
    expect(statusOf({ statusCheckRollup: [] })).toEqual(['ready', '']);
    for (const unknown of [{ mergeable: 'UNKNOWN' }, { mergeStateStatus: 'UNKNOWN' }]) expect(statusOf(unknown)).toEqual(['wait', expect.stringContaining('does not say yet')]);
    expect(statusOf({ reviewDecision: 'REVIEW_REQUIRED', mergeStateStatus: 'BEHIND' })).toEqual(['wait', 'nobody has approved it yet']);
    expect(statusOf({ reviewDecision: 'CHANGES_REQUESTED' })).toEqual(['wait', expect.stringContaining('has not looked again')]);
  });
  test('its author, when it is a draft or a rule holds it', () => {
    expect(statusOf({ isDraft: true, reviewDecision: 'REVIEW_REQUIRED' })).toEqual(['blocked', 'it is a draft']);
    expect(statusOf({ mergeStateStatus: 'BLOCKED' })).toEqual(['blocked', expect.stringContaining('a rule of the base branch')]);
  });
  test('in a stack, an approval of its own, though the branch below asks for none', () => {
    const approval = by('ann', '1', '', { state: 'APPROVED' });
    expect(statusOf({ reviewDecision: '' }, { below: 6 })).toEqual(['wait', 'nobody has approved it yet']);
    expect(statusOf({ reviewDecision: '' }, { below: 6, reviews: [approval, by('ann', '2', '', { state: 'COMMENTED' })] })).toEqual(['ready', 'it stands on #6, which goes first']);
    expect(statusOf({ reviewDecision: '' }, { below: 6, reviews: [approval, by('ann', '2', '', { state: 'DISMISSED' })] })[0]).toBe('wait');
    // A release from a branch that stays makes no stack of what goes into it.
    for (const base of ['main', 'develop', 'release/2.0']) expect(statusOf({ reviewDecision: '' }, { below: 6, base })).toEqual(['ready', '']);
  });
});

describe('what waits', () => {
  const threads = [thread('theirs', by('ann', '1', 'Why?')), thread('open', by('ann', '2', 'Which?'), by('me', '3', 'Needs a decision')), thread('told', by('ann', '4', 'Which?'), by('me', '5', 'Take the second')), thread('own', by('me', '6', 'Drop this log'))];
  test('every open thread but one that was left open for a decision, until somebody writes in it', () => {
    const p = pull({}, { threads });
    p.run(LINK, '--settled', '3');
    expect(p.state().threads.map(t => [t.id, t.waits])).toEqual([['theirs@1', true], ['open@3', false], ['told@5', true], ['own@6', true]]);
    p.put({}, { threads: [thread('open', by('ann', '2', 'Which?'), by('me', '3', 'Needs a decision'))] });
    expect(p.state()).toMatchObject({ status: 'blocked', why: ['threads still open that a pass is done with: 1'] });
    p.put({}, { threads: [thread('open', by('ann', '2', 'Which?'), by('me', '3', 'Needs a decision'), by('ann', '7', 'The first'))] });
    expect(p.state()).toMatchObject({ status: 'work', why: ['open threads that wait: 1'] });
  });
  test('a resolved thread, once somebody goes on in one that a pass had answered', () => {
    const resolved = (...comments: object[]) => ({ ...thread('T1', by('ann', '1', 'A crash?'), by('me', '2', 'Kept, it is checked above'), ...comments), isResolved: true });
    const p = pull({}, { threads: [resolved(by('ann', '3', 'Not for an empty list'))] });
    // Answered and resolved by hand: over.
    expect(p.state()).toMatchObject({ status: 'ready', threads: [] });
    p.run(LINK, '--settled', '2');
    expect(p.state()).toMatchObject({ status: 'work', threads: [{ id: 'T1@3', resolved: true, waits: true }] });
    p.run(LINK, '--settled', '3');
    expect(p.state()).toMatchObject({ status: 'ready', threads: [] });
    // Also one it resolved without a word, where the user's account never wrote.
    p.put({}, { threads: [{ ...thread('T2', by('ann', '3', 'Nice'), by('ann', '4', 'But it breaks on b')), isResolved: true }] });
    expect(p.state()).toMatchObject({ status: 'work', threads: [{ id: 'T2@4' }] });
    p.put({}, { threads: [resolved()] });
    expect(p.state().status).toBe('ready');
  });
  test('a settled comment again, once it is edited', () => {
    const p = pull({}, { comments: [by('ann', 'c1', 'Why?')] });
    p.run(`${LINK.replace('/o/', '/O/')}#c1`, '--settled', 'c1');
    expect(p.state().status).toBe('ready');
    p.put({}, { comments: [by('ann', 'c1', 'Why, and why not b?', { lastEditedAt: '2026-01-02T00:00:00Z' })] });
    const { status, notes } = p.state();
    expect(status).toBe('work');
    p.run(LINK, '--settled', String(notes[0]?.id));
    expect(p.state().status).toBe('ready');
  });
  test('in somebody else’s pull request, the threads whose last word is not the user’s', () => {
    expect(pull({ author: { login: 'ann' } }, { threads }).state().threads.map(t => [t.id, t.waits])).toEqual([['theirs@1', true], ['open@3', false], ['told@5', false], ['own@6', false]]);
    // The author may resolve what the user began; what others began and resolved is over.
    const done = [thread('mine', by('me', '1', 'A crash'), by('ann', '2', 'Fixed')), thread('others', by('bob', '3', 'A crash'))].map(t => ({ ...t, isResolved: true }));
    expect(pull({ author: { login: 'ann' } }, { threads: done }).state().threads).toEqual([expect.objectContaining({ id: 'mine@2', resolved: true })]);
  });
  test('of the comments outside threads those of people and review bots that ask for something', () => {
    const { notes } = pull({}, {
      reviews: [by('ann', 'r1', 'Rename it, then fine', { state: 'APPROVED' }), by('codex', 'r2', 'A summary', { state: 'COMMENTED', comments: { totalCount: 2 } }), by('chatgpt-codex-connector', 'r3', '### 💡 Codex Review\n\nHere are some automated review suggestions', { state: 'COMMENTED', comments: { totalCount: 2 } }), by('chatgpt-codex-connector', 'r5', '### 💡 Codex Review\n\nA leak in b.ts, outside the diff', { state: 'COMMENTED', comments: { totalCount: 1 } }), by('chatgpt-codex-connector', 'r4', '<!-- mark -->A bug outside the diff', { state: 'COMMENTED', comments: { totalCount: 0 } })],
      comments: [by('deploy-bot', 'c1', 'Preview ready'), by('chatgpt-codex-connector', 'c2', "Codex Review: Didn't find any major issues."), by('me', 'c3', '@codex review'), by('ann', 'c4', 'One more thing')],
    }).state();
    expect(notes.map(n => n.id)).toEqual(['r1', 'r5', 'r4', 'c4']);
    expect(notes[2]?.body).toBe('A bug outside the diff');
  });
  test('nothing a pass has settled; a check and a conflict come back with a new commit', () => {
    const red = { mergeable: 'CONFLICTING', statusCheckRollup: [check('lint (a, 1/2)', 'FAILURE')] };
    const p = pull(red, { comments: [by('ann', 'c1', 'Why?')] });
    const { notes, red: [lint], conflict } = p.state();
    p.run(LINK, '--settled', String(notes[0]?.id), String(lint?.id));
    expect(p.state()).toMatchObject({ status: 'work', why: ['it conflicts with main'], notes: [], red: [{ settled: true }] });
    p.run(LINK, '--settled', conflict);
    expect(p.state()).toMatchObject({ status: 'blocked', why: ['it conflicts with main, and a pass left it so'] });
    p.put({ mergeable: 'MERGEABLE' });
    expect(p.state()).toMatchObject({ status: 'blocked', why: ['lint (a, 1/2) is red, and a pass left it so'] });
    p.put({ headRefOid: '7654321abcdef' });
    expect(p.state()).toMatchObject({ status: 'work', why: ['lint (a, 1/2) is red', 'it conflicts with main'], notes: [] });
  });
});

describe('who is asked for a review again', () => {
  const talk = {
    threads: [thread('T1', by('ann', '1', 'Why?')), thread('T2', by('bob', '2', 'And why?')), thread('T3', by('cursor', '3', 'A leak')), thread('T4', by('someone-bot', '4', 'A rule'))],
    reviews: [by('bob', 'r1', '', { state: 'APPROVED' }), by('eve', 'r2', '', { state: 'CHANGES_REQUESTED' }), by('dan', 'r3', '', { state: 'COMMENTED' }), by('chatgpt-codex-connector', 'r4', '', { state: 'COMMENTED' })],
  };
  test('whose words wait and who asked for changes; not who approved, nor who has nothing open', () => {
    expect(pull({}, talk).state().ask_again).toEqual({ people: ['ann', 'eve'], bots: ["GH_REPO=o/r gh pr comment 7 --body 'bugbot run'"] });
    expect(pull({ author: { login: 'ann' }, isCrossRepository: true, headRepository: { nameWithOwner: 'ann/r' } }, talk).state()).toMatchObject({ asked_for_changes: ['eve'], fork: 'ann/r' });
    expect(pull({ author: { login: 'ann' } }, talk).state().ask_again).toBeUndefined();
  });
  test('a bot is asked the way the project’s settings say', () => {
    const p = pull({}, talk);
    mkdirSync(join(p.dir, '.archon', 'packs'), { recursive: true });
    writeFileSync(join(p.dir, '.archon', 'packs', 'malinindev.dev-elves.yaml'), "settings:\n  review_bots: |\n    cursor[bot]: gh pr comment {number} --body 'cursor review'\n    someone-bot: ask {number}\n");
    expect(p.state().ask_again?.bots).toEqual(["GH_REPO=o/r gh pr comment 7 --body 'cursor review'", 'GH_REPO=o/r ask 7']);
  });
});

describe('the watch', () => {
  test('looks on while there is nothing to do, and ends when there is', () => {
    const p = pull({ reviewDecision: 'REVIEW_REQUIRED' });
    // Enough for four looks on a busy machine.
    p.time.EW_WAIT_MS = '20000';
    writeJson(`${p.file}.later`, { at: 3, view: { reviewDecision: 'APPROVED' } });
    expect(p.state('--watch').status).toBe('ready');
    expect(p.looks()).toBe(4);
  });
  test('goes on for the time it is given, over several commands', () => {
    const p = pull({ reviewDecision: 'REVIEW_REQUIRED' });
    const look = (...time: string[]) => JSON.parse(p.run(LINK, '--watch', ...time).stdout) as { status: string; until: string; time_over: boolean };
    const hours = (until: string) => Math.round((Date.parse(until) - Date.now()) / 3_600_000);
    expect(hours(look().until)).toBe(4);
    const first = look('2d');
    expect([first.time_over, hours(first.until)]).toEqual([false, 48]);
    // The next command goes by the moment, not by the length once more.
    expect(look(first.until)).toMatchObject({ status: 'wait', until: first.until, time_over: false });
    expect(look('2026-01-01T00:00:00.000Z')).toMatchObject({ status: 'wait', time_over: true });
    for (const time of ['tomorrow', '4', '-1h']) expect(p.run(LINK, '--watch', time)).toMatchObject({ status: 2, stderr: expect.stringContaining('Not a time to watch for') });
  });
  test('ends with `wait` when its command has run long enough, and says when GitHub cannot be asked', () => {
    const p = pull({ reviewDecision: 'REVIEW_REQUIRED' });
    expect(p.state('--watch').status).toBe('wait');
    writeFileSync(`${p.file}.down`, '');
    expect(p.run(LINK, '--watch')).toMatchObject({ status: 1, stdout: '', stderr: expect.stringContaining('no route to host') });
  });
});
