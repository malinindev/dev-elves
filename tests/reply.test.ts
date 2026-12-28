// workflows/.shared/reply.ts: which answers it lets into a pull request, and how it sends one.
import { describe, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { MAX_LENGTH, problemsOf } from '../workflows/.shared/reply.ts';
import { PACK, scratch } from './helpers.ts';

describe('an answer', () => {
  test('of one short phrase passes', () => {
    for (const text of [
      'Fixed',
      'Fixed, renamed to isSidebarOpen',
      'Kept, the page itself decides that the editor stays open',
      'Not a bug, headless-tree 1.8.1 spreads getDragHandleProps into getProps',
      'Kept, `{ a: 1; b: 2 }` is what the parser prints',
      'Needs a decision, the two mockups disagree',
      'Исправлено, проверка теперь в parseConfig',
    ]) expect([text, problemsOf(text)]).toEqual([text, []]);
  });
  test('that is long, argues, quotes, links or thanks does not', () => {
    const wrong: [string, string][] = [
      ['', 'empty'],
      [`Kept, ${'x'.repeat(MAX_LENGTH)}`, 'the limit is'],
      ['Fixed.\nThe lookup checks for null now', 'one line'],
      ['Fixed — the lookup checks for null now', 'long dash'],
      ['Fixed in 8456a87', 'commit hash'],
      ['Fixed in https://github.com/o/r/pull/3', 'a link'],
      ['Fixed in #42', 'a link'],
      ['Fixed in `8456a87`', 'commit hash'],
      ['Fixed, see `https://github.com/o/r`', 'a link'],
      ['Addressed: the lookup checks for null now', 'a colon'],
      ['Kept, it is on purpose. The page decides that', 'one sentence'],
      ['Kept, it is on purpose; the page decides that', 'one sentence'],
      ['> why this?', 'a quote'],
      ['Good catch, fixed', 'politeness'],
      ["You're right, fixed", 'politeness'],
      ['Fixed 🎉', 'politeness'],
    ];
    for (const [text, why] of wrong) expect([text, problemsOf(text).join()]).toEqual([text, expect.stringContaining(why)]);
  });
});

describe('sending', () => {
  /** Runs it with a gh that writes down each call and ends with `status`. */
  function send(args: string[], status = 0, inThread: object[] = []) {
    const bin = scratch();
    const log = join(bin, 'calls');
    const answered = JSON.stringify({ data: { marked: { thread: { pullRequest: { url: 'https://github.com/O/r/pull/1' }, comments: { nodes: [{ id: 'C1', edited: '2026-01-01' }] } } } } });
    const read = JSON.stringify({ data: { node: { comments: { nodes: inThread } } } });
    writeFileSync(join(bin, 'gh'), `#!/bin/sh\nprintf '%s\\n' "$*" >> '${log}'\ncase "$*" in *'query($id'*) echo '${read}'; exit 0;; esac\n[ ${status} = 0 ] && echo '${answered}' || echo 'connection lost' >&2\nexit ${status}\n`, { mode: 0o755 });
    const done = spawnSync('bun', [join(PACK, '.shared', 'reply.ts'), ...args], { encoding: 'utf8', env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, XDG_STATE_HOME: bin } });
    const settled = join(bin, 'dev-elves', 'o-r-1.json');
    return { status: done.status, said: done.stdout + done.stderr, calls: existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n') : [], settled: existsSync(settled) ? JSON.parse(readFileSync(settled, 'utf8')) : [] };
  }
  test('answers in the thread and resolves it in one call, or leaves it open', () => {
    const settled = send(['T1', 'Fixed, renamed to a.']);
    expect(settled).toMatchObject({ status: 0, said: 'Sent: Fixed, renamed to a, resolved\n', settled: ['C1', 'C1@2026-01-01'] });
    expect(settled.calls).toEqual([expect.stringMatching(/addPullRequestReviewThreadReply.*resolveReviewThread.*id=T1 -f body=Fixed, renamed to a$/)]);
    // The thread's last comment is noted: up to it, no later look takes the thread for one that waits.
    expect(send(['T1', 'Needs a decision, two ways fit', '--open'])).toMatchObject({ status: 0, calls: [expect.stringContaining(' unresolveReviewThread')], settled: ['C1', 'C1@2026-01-01'] });
  });
  test('a thread that asks for nothing is resolved without a word', () => {
    expect(send(['T1'])).toMatchObject({ status: 0, said: 'Resolved\n', calls: [expect.not.stringContaining('addPullRequestReviewThreadReply')], settled: ['C1', 'C1@2026-01-01'] });
    for (const args of [['T1', '--open'], ['https://github.com/o/r/pull/1']]) expect(send(args)).toMatchObject({ status: 2, calls: [] });
  });
  test('nothing is sent when there is more in the thread than was read, and that is shown', () => {
    const [first, second] = [{ id: 'C1', edited: null, body: 'A null here', author: { login: 'ann' } }, { id: 'C2', edited: null, body: 'And there', author: { login: 'ann' } }];
    expect(send(['PRRT_1@C1', 'Fixed'], 0, [first])).toMatchObject({ status: 0, calls: [expect.stringContaining('query($id'), expect.stringContaining('-f id=PRRT_1 -f body=Fixed')] });
    for (const inThread of [[first, second], [{ ...first, edited: '2026-01-02' }]]) {
      const { status, calls, said, settled } = send(['PRRT_1@C1', 'Fixed'], 0, inThread);
      expect([status, calls.length, settled]).toEqual([1, 1, []]);
      expect(said).toContain(inThread.length > 1 ? 'answer it as PRRT_1@C2:\n\nann: And there\n' : 'answer it as PRRT_1@C1@2026-01-02:');
    }
  });
  test('a pull request itself gets a comment', () => {
    expect(send(['https://github.com/o/r/pull/1', 'Fixed']).calls).toEqual(['pr comment https://github.com/o/r/pull/1 --body Fixed']);
  });
  test('a wrong answer is not sent, and a failed call is not repeated', () => {
    expect(send(['T1', 'Thanks, fixed'])).toMatchObject({ status: 1, calls: [] });
    const failed = send(['T1', 'Fixed'], 1);
    expect(failed).toMatchObject({ status: 1, said: expect.stringContaining('look at the thread before you send it again: connection lost') });
    expect(failed.calls).toHaveLength(1);
    expect(send(['T1', 'Fixed', '--resolve'])).toMatchObject({ status: 2, calls: [] });
  });
});
