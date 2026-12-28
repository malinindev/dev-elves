// skills/_shared/pr-state.ts against a stand-in for GitHub: what a pull request needs now, whom to ask
// again, what a pass has settled, and when the watch ends.
import { describe, expect, test } from 'bun:test';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { PACK, scratch, writeJson } from './helpers.ts';

const SCRIPT = resolve(PACK, '..', 'skills', 'elf-pr', 'scripts', 'pr-state.ts');
const LINK = 'https://github.com/o/r/pull/7';
type State = { status: string; why: string[]; threads: { id: string; waits: boolean }[]; notes: { id: string; body: string }[]; red: { id: string }[]; conflict: string; ask_again?: { people: string[]; bots: string[] } };

let at = 0;
const by = (login: string, id: string, body: string, more: object = {}) => ({ id, author: { login, __typename: /bot|codex|cursor/.test(login) ? 'Bot' : 'User' }, createdAt: new Date(Date.UTC(2026, 0, 1, 0, at++)).toISOString(), body, url: `https://c/${id}`, ...more });
const thread = (id: string, ...comments: object[]) => ({ id, isResolved: false, path: 'a.ts', line: 3, comments: { nodes: comments } });
const check = (name: string, conclusion: string, status = 'COMPLETED') => ({ __typename: 'CheckRun', name, status, conclusion, detailsUrl: `https://ci/${name}` });

/** A pull request of the user `me`, approved, green and mergeable but for what `view` and `said` change. */
function pull(view: object = {}, said: { threads?: object[]; reviews?: object[]; comments?: object[]; below?: number } = {}) {
  const root = scratch();
  const [bin, file, dir] = [join(root, 'bin'), join(root, 'github.json'), join(root, 'checkout')];
  const put = (change: object = {}, talk: typeof said = said) => writeJson(file, {
    view: { url: LINK, number: 7, title: 'T', state: 'OPEN', isDraft: false, author: { login: 'me' }, headRefName: 'f', headRefOid: 'abcdef1234567', baseRefName: 'main', isCrossRepository: false, mergeable: 'MERGEABLE', mergeStateStatus: 'CLEAN', reviewDecision: 'APPROVED', statusCheckRollup: [check('test', 'SUCCESS')], autoMergeRequest: null, additions: 3, deletions: 2, changedFiles: 1, ...view, ...change },
    talk: { reviewThreads: { nodes: talk.threads ?? [] }, reviews: { nodes: talk.reviews ?? [] }, comments: { nodes: talk.comments ?? [] }, reviewRequests: { nodes: [] }, baseRef: { associatedPullRequests: { nodes: talk.below ? [{ number: talk.below }] : [] } } },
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
else if (args[1] === 'graphql') console.log(JSON.stringify({ data: { repository: { pullRequest: github.talk } } }));
else console.log('me');
`, { mode: 0o755 });
  const run = (...args: string[]) => spawnSync('bun', [SCRIPT, ...args], { cwd: dir, encoding: 'utf8', env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, XDG_STATE_HOME: join(root, 'state'), EW_POLL_MS: '1', EW_WAIT_MS: '400' } });
  const state = (...args: string[]) => JSON.parse(run(LINK, ...args).stdout) as State;
  return { dir, file, put, run, state, looks: () => readFileSync(`${file}.looks`, 'utf8').length };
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
    expect(why).toEqual(['1 open threads wait for an answer', '1 comments outside threads are not dealt with', 'lint is red', 'it conflicts with main']);
  });
  test('others to act, while checks run or nobody has approved', () => {
    expect(statusOf({ statusCheckRollup: [check('test', '', 'IN_PROGRESS')] })).toEqual(['wait', 'checks still run: test']);
    expect(statusOf({ reviewDecision: 'REVIEW_REQUIRED' })).toEqual(['wait', 'nobody has approved it yet']);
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
  });
});

describe('what waits', () => {
  test('a thread whose last word is not the user’s, or that they began themselves', () => {
    const { threads } = pull({}, { threads: [thread('theirs', by('ann', '1', 'Why?')), thread('answered', by('ann', '2', 'Why?'), by('me', '3', 'Needs a decision')), thread('again', by('ann', '4', 'Why?'), by('me', '5', 'Kept'), by('ann', '6', 'No')), thread('own', by('me', '7', 'Drop this log'))] }).state();
    expect(threads.map(t => [t.id, t.waits])).toEqual([['theirs', true], ['answered', false], ['again', true], ['own', true]]);
  });
  test('of the comments outside threads those of people and review bots that ask for something', () => {
    const { notes } = pull({}, {
      reviews: [by('ann', 'r1', 'Rename it, then fine', { state: 'APPROVED' }), by('codex', 'r2', 'A summary', { state: 'COMMENTED', comments: { totalCount: 2 } }), by('chatgpt-codex-connector', 'r3', '### Two suggestions', { state: 'COMMENTED', comments: { totalCount: 2 } }), by('chatgpt-codex-connector', 'r4', '<!-- mark -->A bug outside the diff', { state: 'COMMENTED', comments: { totalCount: 0 } })],
      comments: [by('deploy-bot', 'c1', 'Preview ready'), by('chatgpt-codex-connector', 'c2', "Codex Review: Didn't find any major issues."), by('me', 'c3', '@codex review'), by('ann', 'c4', 'One more thing')],
    }).state();
    expect(notes.map(n => [n.id, n.body])).toEqual([['r1', 'Rename it, then fine'], ['r4', 'A bug outside the diff'], ['c4', 'One more thing']]);
  });
  test('nothing a pass has settled; a check and a conflict come back with a new commit', () => {
    const red = { mergeable: 'CONFLICTING', statusCheckRollup: [check('lint (a, 1/2)', 'FAILURE')] };
    const p = pull(red, { comments: [by('ann', 'c1', 'Why?')] });
    const { notes, red: [lint], conflict } = p.state();
    p.run(LINK, '--settled', String(notes[0]?.id), String(lint?.id));
    expect(p.state()).toMatchObject({ status: 'work', why: ['it conflicts with main'], notes: [] });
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
    writeJson(`${p.file}.later`, { at: 3, view: { reviewDecision: 'APPROVED' } });
    expect(p.state('--watch').status).toBe('ready');
    expect(p.looks()).toBe(4);
  });
  test('ends with `wait` when its time is over, and says when GitHub cannot be asked', () => {
    const p = pull({ reviewDecision: 'REVIEW_REQUIRED' });
    expect(p.state('--watch').status).toBe('wait');
    writeFileSync(`${p.file}.down`, '');
    expect(p.run(LINK, '--watch')).toMatchObject({ status: 1, stdout: '', stderr: expect.stringContaining('no route to host') });
  });
});
