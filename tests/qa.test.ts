import { describe, expect, test } from 'bun:test';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { type Answer, type Check, cutOff, finishRound, judge, lanesFinished, pickGroup, planLanes, putBack, readResults, recordLane, type Result } from '../workflows/.shared/qa-lanes.ts';
import { rawVideo, videoOf } from '../workflows/.shared/qa-video.ts';
import { fakePlaywright, outcomes, runScript, scratch, writeJson } from './helpers.ts';

/** The checks `<ID>` or `<ID>@<device>`, of main scenarios with a `!` at the end. */
const checksOf = (...keys: string[]) => keys.map(key => {
  const [id = '', device = 'desktop'] = key.replace('!', '').split('@');
  return { id, device, main: key.endsWith('!') };
});

describe('blind QA result', () => {
  const pass = (id: string, device = 'desktop') => ({ id, device, status: 'pass', observed: 'seen', looks: [] as string[], lane: 1 });
  /** The report of what the lanes kept: `kept` in lane 1, with the testers' summary `s`. */
  function finish(kept: unknown[], { asked = ['AE1', 'AE2'], before = [] }: { asked?: string[]; before?: unknown[] } = {}) {
    const artifacts = join(scratch(), 'artifacts');
    mkdirSync(join(artifacts, 'qa'), { recursive: true });
    if (before.length) writeJson(join(artifacts, 'qa', 'results.json'), before);
    planLanes(checksOf(...asked), 1, join(artifacts, 'qa'));
    writeFileSync(join(artifacts, 'qa', 'lanes', '1', 'results.json'), JSON.stringify(kept));
    writeFileSync(join(artifacts, 'qa', 'lanes', '1', 'summary.md'), 's\n');
    const output = runScript('engineer-qa/scripts/finish.ts', { problem: '', error: '' }, { artifacts }).output;
    const recorded = () => JSON.parse(readFileSync(join(artifacts, 'qa', 'results.json'), 'utf8'));
    return { output, recorded, report: () => readFileSync(String(output?.report), 'utf8') };
  }

  test('passes when every scenario passed, and tells what looked wrong on the way', () => {
    const cut = { ...pass('AE2'), looks: ['The menu is cut'] };
    const { output, recorded, report } = finish([pass('AE1'), cut]);
    expect(output).toMatchObject({ ran: true, passed: true, problem: '' });
    expect(recorded()).toEqual([pass('AE1'), cut]);
    expect(report()).toContain('- **AE2 (desktop): PASS**. seen Looks wrong: The menu is cut');
  });
  test('a check no lane kept a result for, because QA stopped, stands as not checked', () => {
    const { output, recorded } = finish([pass('AE1')]);
    expect(output).toMatchObject({ ran: true, passed: false });
    expect(recorded()[1]).toEqual({ id: 'AE2', device: 'desktop', status: 'blocked', observed: expect.stringContaining('Not checked: a tester session failed'), looks: [], lane: 1 });
  });
  test('a result seen while an app was down stands for a check QA stopped before it checked again', () => {
    const artifacts = join(scratch(), 'artifacts');
    planLanes(checksOf('AE1', 'AE2'), 1, join(artifacts, 'qa'));
    const kept = { id: 'AE1', device: 'desktop', status: 'fail', observed: 'Error 502', looks: [] };
    writeFileSync(join(artifacts, 'qa', 'lanes', '1', 'queue.json'), JSON.stringify([{ ...checksOf('AE1')[0], attempt: 2, note: 'stopped', kept }]));
    const output = runScript('engineer-qa/scripts/finish.ts', { problem: '', error: '' }, { artifacts }).output;
    expect(output).toMatchObject({ ran: true, passed: false, problem: 'failed' });
    expect(JSON.parse(readFileSync(join(artifacts, 'qa', 'results.json'), 'utf8'))).toEqual([{ ...kept, lane: 1 }, expect.objectContaining({ id: 'AE2', status: 'blocked', observed: expect.stringContaining('Not checked') })]);
  });
  test('what a session of 0.17 saw while an app was down is read under its old name', () => {
    const dir = join(scratch(), 'qa');
    planLanes(checksOf('AE1'), 1, dir);
    const seen = { id: 'AE1', device: 'desktop', status: 'fail', observed: 'Error 502' };
    writeFileSync(join(dir, 'lanes', '1', 'queue.json'), JSON.stringify([{ ...checksOf('AE1')[0], attempt: 2, note: 'stopped', seen }]));
    expect(pickGroup(1, dir)).toEqual([expect.objectContaining({ kept: { ...seen, looks: [] } })]);
    recordLane(1, null, dir);
    expect(readResults(join(dir, 'lanes', '1', 'results.json'))).toEqual([{ ...seen, looks: [], lane: 1 } as Result]);
  });
  test('only the checks asked for are judged; results of others stay in the file', () => {
    const { output, recorded, report } = finish([pass('AE1', 'mobile')], { asked: ['AE1@mobile'], before: [pass('AE1'), { ...pass('AE3'), status: 'fail' }] });
    expect(output).toMatchObject({ ran: true, passed: true });
    expect(recorded().map((r: { id: string; device: string; status: string }) => `${r.id} ${r.device} ${r.status}`)).toEqual(['AE1 desktop pass', 'AE3 desktop fail', 'AE1 mobile pass']);
    expect(report()).toContain('1 of 1 checks passed.');
  });
  test('results a run of 0.17 left, which had no word on the windows, are read as they are', () => {
    const { looks: _, ...older } = pass('AE1');
    const { output, recorded } = finish([older], { asked: ['AE1'], before: [{ ...older, id: 'AE3' }] });
    expect(output).toMatchObject({ ran: true, passed: true });
    expect(recorded()).toEqual([pass('AE3'), pass('AE1')]);
  });
  test('a round in which no scenario was carried out is no QA result: the environment failed', () => {
    const blocked = (id: string) => ({ id, device: 'desktop', status: 'blocked', observed: 'the sign-in page rejects the account', looks: [], lane: 1 });
    const all = finish([blocked('AE1'), blocked('AE2')]);
    // Why, in the testers' words, for the remark of the pull requests.
    expect(all.output).toMatchObject({ ran: false, passed: false, problem: 'environment', reason: 's' });
    expect(all.report()).toContain('QA could not carry out any scenario in this environment');
    expect(finish([blocked('AE1'), pass('AE2')]).output).toMatchObject({ ran: true, passed: false, problem: 'failed', reason: '' });
    expect(finish([blocked('AE1')]).output).toMatchObject({ ran: false, problem: 'environment' });
    expect(finish([{ id: 'X', device: 'desktop', status: 'fail', observed: '', looks: [], lane: 1 }]).output).toMatchObject({ ran: false, problem: 'environment' });
  });
  test('a start that failed, or no result, is said in the report', () => {
    const artifacts = join(scratch(), 'artifacts');
    mkdirSync(join(artifacts, 'qa'), { recursive: true });
    const failed = runScript('engineer-qa/scripts/finish.ts', { problem: 'environment', error: 'qa_seed_command failed (exit 1). Its log ends with:\nTOKEN=abc' }, { artifacts }).output;
    // The remarks get why it failed; the app's or the seed's log after it stays in the report.
    expect(failed).toMatchObject({ ran: false, passed: false, problem: 'environment', reason: 'qa_seed_command failed (exit 1).' });
    expect(readFileSync(String(failed?.report), 'utf8')).toContain('QA did not run: environment. qa_seed_command failed (exit 1). Its log ends with:\nTOKEN=abc');
    expect(runScript('engineer-qa/scripts/finish.ts', { problem: '', error: '' }, { artifacts }).output).toMatchObject({ ran: false, problem: 'incomplete' });
  });
});

describe('blind QA lanes', () => {
  const qa = () => join(scratch(), 'qa');
  const answer = (id: string, status: string, extra: Partial<Answer> = {}): Answer => ({ id, device: 'desktop', status: status as Answer['status'], observed: 'seen', done_before: '', looks: [], blocked_by: '', evidence: '', ...extra });
  const lane = (dir: string, n: number, file: string) => JSON.parse(readFileSync(join(dir, 'lanes', String(n), file), 'utf8'));
  /** Plans these checks in one lane and hands out its first group. */
  const planned = (dir: string, ...keys: string[]) => {
    planLanes(checksOf(...keys), 1, dir);
    return pickGroup(1, dir, 1000);
  };
  const record = (dir: string, results: Answer[] | null, stopped = '', errors: string[] = []) =>
    recordLane(1, results && { results, summary: '' }, dir, stopped, () => errors.map(text => ({ tool: 'mcp__playwright__browser_navigate', text })));
  /** What the browser tool leaves of a recording of this scenario. */
  const filmed = (dir: string, id: string) => {
    const raw = rawVideo({ id, device: 'desktop' }, 1, dir);
    mkdirSync(join(raw, '..'), { recursive: true });
    writeFileSync(raw, `video ${id}`);
  };

  test("the checks are dealt out one by one, in turn, the desktop's first; a session gets three at most, on one device", () => {
    const dir = qa();
    planLanes(checksOf(...[1, 2, 3, 4, 5, 6, 7].flatMap(n => [`AE${n}@desktop`, `AE${n}@mobile`])), 2, dir);
    const ids = (checks: Check[]) => checks.map(c => `${c.id}/${c.device[0]}`);
    expect(ids(lane(dir, 1, 'queue.json'))).toEqual(['AE1/d', 'AE3/d', 'AE5/d', 'AE7/d', 'AE2/m', 'AE4/m', 'AE6/m']);
    expect(ids(lane(dir, 2, 'queue.json'))).toEqual(['AE2/d', 'AE4/d', 'AE6/d', 'AE1/m', 'AE3/m', 'AE5/m', 'AE7/m']);
    expect([1, 2, 3, 4].map(() => ids(pickGroup(1, dir)))).toEqual([['AE1/d', 'AE3/d', 'AE5/d'], ['AE7/d'], ['AE2/m', 'AE4/m', 'AE6/m'], []]);
    expect(lanesFinished(2, dir)).toBe(false);
    // Five scenarios keep three testers busy at once, not two.
    planLanes(checksOf('AE1', 'AE2', 'AE3', 'AE4', 'AE5'), 3, dir);
    expect([1, 2, 3].map(n => ids(pickGroup(n, dir)).length)).toEqual([2, 2, 1]);
  });

  test("the errors a block quotes are read from Archon's record of the session, of that lane's tester alone", () => {
    const { artifacts, dir, step, tester } = lanes('## AE1: a\n\nSteps.\n\n## AE2: b\n\nSteps.\n', ['AE1', 'AE2'], [[], []]);
    step('lane-pick');
    const events = [['tester-1', 5000, 'crashed in this session'], ['tester-1', -5000, 'crashed in an earlier one'], ['tester-2', 5000, 'crashed in the other lane']].flatMap(([node, after, output], at) =>
      [{ type: 'tool_call', toolCallId: `t${at}`, name: 'mcp__playwright__browser_navigate' }, { type: 'tool_call_update', toolCallId: `t${at}`, status: 'failed', output }]
        .map(event => ({ event_type: 'provider_event', step_name: `deliver__work.qa__testers.${node}`, data: { observedAt: new Date(Date.now() + Number(after)).toISOString(), event } })));
    writeJson(join(artifacts, 'events.json'), { events });
    writeFileSync(join(artifacts, '..', 'bin', 'archon'), `#!/bin/sh\ncat '${join(artifacts, 'events.json')}'\n`, { mode: 0o755 });
    const blocked = (id: string, evidence: string) => ({ results: [answer(id, 'blocked', { blocked_by: 'tool', evidence })], summary: '' });
    step('lane-record', outcomes(artifacts, [tester(1, 1, blocked('AE1', 'crashed in this session')), tester(2, 1, blocked('AE2', 'crashed in this session'))]));
    expect([1, 2].map(n => lane(dir, n, 'queue.json')[0].note)).toEqual(['An earlier session was blocked: seen', expect.stringContaining('no error answer of the browser tool in that session')]);
  });

  test("the tester's answer is the result; blocked needs a cause the pack can confirm", () => {
    const check: Check = { id: 'AE1', device: 'desktop', main: false, attempt: 1, note: '' };
    const error = [{ tool: 'mcp__playwright__browser_navigate', text: 'Error: page.goto failed:\n  net::ERR_CONNECTION_REFUSED at http://localhost:3000/' }];
    expect(judge(check, [answer('AE1', 'pass', { looks: [' The menu is cut ', ''] })], [], true)).toEqual({ id: 'AE1', device: 'desktop', status: 'pass', observed: 'seen', looks: ['The menu is cut'] });
    // A fail says what was done to the document before it.
    expect(judge(check, [answer('AE1', 'fail', { done_before: 'AE4 deleted page 2.' })], [], true)).toMatchObject({ status: 'fail', observed: 'seen Done to the document before that: AE4 deleted page 2.' });
    expect(judge(check, [], [], true)).toEqual({ retry: 'The tester did not check it.' });
    expect(judge(check, [answer('AE1', 'pass'), answer('AE1', 'fail')], [], true)).toEqual({ retry: 'The tester reported it more than once.' });
    expect(judge(check, [answer('AE1', 'fail', { observed: ' ' })], [], true)).toMatchObject({ retry: expect.stringContaining('without what the tester saw') });
    // Blocked for time, or for a second user the lane has, goes back.
    expect(judge(check, [answer('AE1', 'blocked', { blocked_by: 'tool', evidence: 'Not enough time to set up shared data' })], error, true)).toMatchObject({ retry: expect.stringContaining('no error answer of the browser tool') });
    expect(judge(check, [answer('AE1', 'blocked', { blocked_by: 'no-second-user' })], [], true)).toMatchObject({ retry: expect.stringContaining('there is one: the tools of `second_user`') });
    // A wait that ended without its text is what the app showed: a fail, however it is quoted.
    expect(judge(check, [answer('AE1', 'blocked', { blocked_by: 'tool', evidence: 'Text not found: Shared with me' })], [{ tool: 'mcp__playwright__browser_wait_for', text: 'Error: Text not found: Shared with me' }], true)).toMatchObject({ retry: expect.stringContaining('that is what the app showed') });
    // Such a call that Claude Code cut off, on a page that hangs, is a block.
    const hung = 'MCP server "playwright" tool "browser_wait_for" timed out after 90s';
    expect(judge(check, [answer('AE1', 'blocked', { blocked_by: 'tool', evidence: hung })], [{ tool: 'mcp__playwright__browser_wait_for', text: hung }], true)).toMatchObject({ status: 'blocked' });
    // What the tool answered, even reflowed, confirms it; so does a second user the lane lacks, or a kind of file.
    expect(judge(check, [answer('AE1', 'blocked', { blocked_by: 'tool', evidence: 'page.goto failed: net::ERR_CONNECTION_REFUSED   at http://localhost:3000/' })], error, true)).toMatchObject({ status: 'blocked' });
    expect(judge(check, [answer('AE1', 'blocked', { blocked_by: 'no-second-user' })], [], false)).toMatchObject({ status: 'blocked' });
    expect(judge(check, [answer('AE1', 'blocked', { blocked_by: 'no-such-file', evidence: 'a scanned PDF' })], [], true)).toMatchObject({ status: 'blocked' });
  });

  test('a scenario that fails is not tried again; a check without a result is, once, with why', () => {
    const dir = qa();
    planned(dir, 'AE1', 'AE2');
    recordLane(1, { results: [answer('AE1', 'fail'), answer('AE2', 'blocked', { blocked_by: 'tool', evidence: 'page crashed while loading' })], summary: 'one' }, dir, '', () => []);
    expect(lane(dir, 1, 'results.json')).toEqual([{ id: 'AE1', device: 'desktop', status: 'fail', observed: 'seen', looks: [], lane: 1 }]);
    expect(lane(dir, 1, 'queue.json')).toEqual([{ id: 'AE2', device: 'desktop', main: false, attempt: 2, note: expect.stringContaining('page crashed while loading') }]);
    expect(lanesFinished(1, dir)).toBe(false);
    expect(pickGroup(1, dir)).toEqual([expect.objectContaining({ id: 'AE2', attempt: 2 })]);
    record(dir, null);
    expect(lanesFinished(1, dir)).toBe(true);
    expect(lane(dir, 1, 'results.json')[1]).toEqual({ id: 'AE2', device: 'desktop', status: 'blocked', observed: 'Not checked: after 2 sessions QA had no result it could take. The last: The tester stopped without an answer.', looks: [], lane: 1 });
    expect(readFileSync(join(dir, 'lanes', '1', 'summary.md'), 'utf8')).toBe('one\n\n');
  });

  test("a block of the environment gets one more session; one for a missing user or file stands at once", () => {
    const dir = qa();
    const setup = answer('AE1', 'blocked', { observed: 'no folder to open', blocked_by: 'setup', evidence: 'the upload that makes the folder never ended' });
    planned(dir, 'AE1', 'AE2');
    record(dir, [setup, answer('AE2', 'blocked', { blocked_by: 'no-such-file', evidence: 'a scanned PDF' })]);
    expect(lane(dir, 1, 'queue.json')).toEqual([expect.objectContaining({ id: 'AE1', attempt: 2, note: 'An earlier session was blocked: no folder to open' })]);
    expect(lane(dir, 1, 'results.json')).toEqual([expect.objectContaining({ id: 'AE2', status: 'blocked' })]);
    pickGroup(1, dir);
    record(dir, [setup]);
    expect(lanesFinished(1, dir)).toBe(true);
    expect(lane(dir, 1, 'results.json')[1]).toMatchObject({ id: 'AE1', status: 'blocked', observed: 'no folder to open' });
  });

  test('what was seen while an app was down is checked again, but a pass, and stands when the next session gives nothing better', () => {
    const dir = qa();
    const refused = answer('AE1', 'blocked', { blocked_by: 'tool', evidence: 'net::ERR_CONNECTION_REFUSED at http://localhost:3000/' });
    for (const next of [null, [refused]]) {
      planned(dir, 'AE1', 'AE2');
      record(dir, [answer('AE1', 'fail', { observed: 'Error 502' }), answer('AE2', 'pass')], 'shop');
      expect(lane(dir, 1, 'results.json')).toEqual([expect.objectContaining({ id: 'AE2', status: 'pass' })]);
      expect(lane(dir, 1, 'queue.json')).toEqual([expect.objectContaining({ id: 'AE1', attempt: 2, note: expect.stringContaining('The app (shop) stopped during that session') })]);
      pickGroup(1, dir, 0);
      record(dir, next, next ? 'shop' : '', ['Error: net::ERR_CONNECTION_REFUSED at http://localhost:3000/']);
      expect(lane(dir, 1, 'results.json')[1]).toMatchObject({ status: 'fail', observed: 'Error 502 (Seen while the app, shop, stopped during the session.)' });
    }
  });

  test('a main scenario that passes without its video gets one more session for it; then the pass stands', () => {
    const dir = qa();
    planned(dir, 'AE1!', 'AE2!', 'AE3');
    filmed(dir, 'AE1');
    record(dir, [answer('AE1', 'pass'), answer('AE2', 'pass'), answer('AE3', 'pass')]);
    expect(lane(dir, 1, 'queue.json')).toEqual([expect.objectContaining({ id: 'AE2', attempt: 2, note: expect.stringContaining('there is no video of it') })]);
    pickGroup(1, dir);
    record(dir, null);
    expect(lane(dir, 1, 'results.json').map((r: Answer) => `${r.id} ${r.status}`)).toEqual(['AE1 pass', 'AE3 pass', 'AE2 pass']);
    // One that fails is not recorded again.
    planned(dir, 'AE1!');
    record(dir, [answer('AE1', 'fail')]);
    expect(lanesFinished(1, dir)).toBe(true);
  });

  test('a round cut off goes on where it stopped; a finished one, or one over other checks or lanes, starts afresh', () => {
    const dir = qa();
    const named = (...ids: string[]) => ids.map(id => ({ id, device: 'desktop' }));
    expect(cutOff(named('AE1'), 1, dir)).toBe(false);
    planLanes(checksOf('AE1', 'AE2'), 1, dir);
    expect(cutOff(named('AE1', 'AE2'), 1, dir)).toBe(true);
    expect(cutOff(named('AE1'), 1, dir)).toBe(false);
    expect(cutOff(named('AE1', 'AE2'), 2, dir)).toBe(false);
    finishRound(true, dir);
    expect(cutOff(named('AE1', 'AE2'), 1, dir)).toBe(false);
  });

  test('a group in hand of a run that is over goes back to the head of its queue, with no session used up', () => {
    const dir = qa();
    planLanes(checksOf('AE1', 'AE2', 'AE3', 'AE4'), 1, dir);
    const before = lane(dir, 1, 'queue.json');
    pickGroup(1, dir);
    putBack(dir);
    expect(lane(dir, 1, 'queue.json')).toEqual(before);
    expect(lane(dir, 1, 'current.json').checks).toEqual([]);
  });

  /** Two lanes in a run's artifacts with these scenarios planned, and one's tester in the listing. */
  function lanes(scenarios: string, ids: string[], accounts: string[][]) {
    const root = scratch();
    const artifacts = join(root, 'artifacts');
    const dir = join(artifacts, 'qa');
    planLanes(checksOf(...ids), 2, dir);
    writeFileSync(join(dir, 'scenarios.md'), scenarios);
    writeJson(join(dir, 'scenarios.json'), ids.map(id => ({ id: id.replace('!', ''), main: id.endsWith('!') })));
    const settings = { apps: '', command: '', ready_path: '/', seed: '', base: 'HEAD', login: "await page.fill('#password', process.env.QA_PASSWORD);", users: accounts.map(users => users.join(', ')).join('\n') };
    writeJson(join(artifacts, 'qa-runtime', 'started.json'), { settings, commit: '', apps: [] });
    accounts.forEach((users, i) => writeJson(join(dir, 'lanes', String(i + 1), 'accounts.json'), users));
    const bin = join(root, 'bin');
    fakePlaywright(bin);
    const step = (name: string, listing?: string) => runScript(`engineer-qa/scripts/${name}.ts`, { lanes: '2' }, { artifacts, env: { PATH: `${bin}:${process.env.PATH}`, ...(listing && { NODE_OUTCOMES_FILE: listing }) } }).output;
    const tester = (n: number, iteration: number, output?: unknown) => ({ node_id: `deliver__work.qa__testers.tester-${n}`, state: output ? 'completed' : 'failed', output, loop_group_path: [{ groupId: 'deliver__work', iteration: 4 }, { groupId: 'deliver__work.qa__testers', iteration }] });
    const browser = (n: number) => JSON.parse(readFileSync(join(artifacts, `.ew-qa-mcp-${n}.json`), 'utf8')).mcpServers;
    return { artifacts, dir, step, tester, browser };
  }

  test("the steps give each lane's tester its scenarios and its browser, and take what it answered from the run's record", () => {
    const { artifacts, dir, step, tester, browser } = lanes(
      '## AE1: share a file\n\nShare it with the second user.\n\n## Expected\n\nThe second user sees it.\n\n## AE2: rename\n\nRename it.\n\n## AE3: delete\n\nDelete it.\n', ['AE1!', 'AE2', 'AE3'],
      [['ann@example.com', 'bob@example.com'], ['cat@example.com', 'dan@example.com']]);
    writeJson(join(artifacts, 'journal.json'), { looks: [{ text: 'The logo is blurred', scenario: 'AE1', status: 'older' }, { text: 'The menu is cut', status: 'fixed' }] });
    const picked = step('lane-pick');
    expect(picked).toMatchObject({ finished: false, has1: true, has2: true, has3: false, work3: '' });
    // A heading inside a scenario's steps stays in it, and another scenario's section does not get in.
    expect(picked?.work1).toBe([
      'Device: desktop', 'Your accounts:\nfirst user: ann@example.com\nsecond user: bob@example.com', 'Known, not to be reported in `looks` again unless worse than it says here:\n- The logo is blurred (in AE1)',
      '## AE1: share a file\n\nShare it with the second user.\n\n## Expected\n\nThe second user sees it.',
      `Record it: \`browser_start_video\` with \`${JSON.stringify({ filename: rawVideo({ id: 'AE1', device: 'desktop' }, 1, dir), size: { width: 1280, height: 720 }, cursor: true })}\`.`, '## AE3: delete\n\nDelete it.',
    ].join('\n\n'));
    expect(picked?.work2).toContain('## AE2: rename');
    // Each has a browser of its own for each user, which signs in with secrets Archon fills in, and the pack's tools.
    const servers = browser(1);
    expect(Object.keys(servers)).toEqual(['playwright', 'second_user', 'qa_tools']);
    // By name: `process.execPath` is Archon itself in a step, and Bun only here.
    expect(servers.qa_tools.command).toBe('bun');
    expect([servers.playwright, servers.second_user].map(({ env }) => [env.EW_QA_USER, env.QA_PASSWORD])).toEqual([['ann@example.com', '${QA_PASSWORD}'], ['bob@example.com', '${QA_PASSWORD}']]);
    filmed(dir, 'AE1');
    // The videos lose the time between the tester's actions.
    expect(step('lane-record', outcomes(artifacts, [tester(1, 1, { results: [answer('AE1', 'pass'), answer('AE3', 'fail')], summary: 'new' }), tester(2, 1)]))).toEqual({ finished: false });
    expect(lane(dir, 1, 'results.json').map((r: Answer) => `${r.id} ${r.status}`)).toEqual(['AE1 pass', 'AE3 fail']);
    expect(readFileSync(videoOf({ id: 'AE1', device: 'desktop' }, dir), 'utf8')).toBe('video AE1');
    expect(readFileSync(videoOf({ id: 'AE1', device: 'desktop' }, dir).replace(/webm$/, 'half.webm.args'), 'utf8')).toContain('mpdecimate=');
    // An earlier round's answer is not this one's: the tester that failed now gave none.
    expect(step('lane-pick')).toMatchObject({ has1: false, has2: true, work2: expect.stringContaining('It is checked again. The tester stopped without an answer.') });
    expect(step('lane-record', outcomes(artifacts, [tester(2, 1, { results: [answer('AE2', 'pass')], summary: 'old' }), tester(2, 2)]))).toEqual({ finished: true });
    expect(lane(dir, 2, 'results.json')).toEqual([expect.objectContaining({ id: 'AE2', status: 'blocked' })]);
  });

  test('a round cut off before its record step takes the groups in hand first', () => {
    const ids = ['AE1', 'AE2', 'AE3'];
    const { artifacts, dir, step, tester } = lanes(ids.map(id => `## ${id}: t\n\nSteps.\n`).join('\n'), ids, [[], []]);
    // Lane 1's tester answered, lane 2's failed.
    step('lane-pick');
    const again = step('lane-pick', outcomes(artifacts, [tester(1, 1, { results: [answer('AE1', 'fail'), answer('AE3', 'fail')], summary: 'lane one' }), tester(2, 1)]));
    expect(lane(dir, 1, 'results.json').map((r: { id: string }) => r.id)).toEqual(['AE1', 'AE3']);
    expect(again).toMatchObject({ finished: false, has1: false, has2: true });
  });

  test('a video a cut-off run did not come to make is made by the next step', () => {
    const { dir, step } = lanes('## AE1: t\n\nSteps.\n', ['AE1!'], [[], []]);
    filmed(dir, 'AE1');
    const video = videoOf({ id: 'AE1', device: 'desktop' }, dir);
    writeJson(join(dir, 'lanes', '1', 'queue.json'), []);
    writeJson(join(dir, 'lanes', '1', 'results.json'), [{ ...answer('AE1', 'pass'), lane: 1 }]);
    expect(step('lane-record')).toEqual({ finished: true });
    expect(readFileSync(video, 'utf8')).toBe('video AE1');
    // One that is there is not made again.
    writeFileSync(video, 'made');
    step('lane-record');
    expect(readFileSync(video, 'utf8')).toBe('made');
  });
});
