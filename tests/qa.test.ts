import { describe, expect, test } from 'bun:test';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { type Answer, type Check, cutOff, finishRound, judge, lanesFinished, MAX_ATTEMPTS, pickGroup, planLanes, putBack, recordLane } from '../workflows/.shared/qa-lanes.ts';
import { outcomes, runScript, scratch, writeJson } from './helpers.ts';

/** The checks `<ID>` or `<ID>@<device>`. */
const checksOf = (...keys: string[]) => keys.map(key => ({ id: key.split('@')[0] ?? '', device: key.split('@')[1] ?? 'desktop' }));

describe('blind QA result', () => {
  const pass = (id: string, device = 'desktop', test = `tests/${id}.spec.ts`) => ({ id, device, status: 'pass', observed: '', test, lane: 1 });
  /** The report of what the lanes kept: `kept` in lane 1, with the testers' summary `s`. */
  function finish(kept: unknown[], { asked = ['AE1', 'AE2'], tests = ['AE1', 'AE2'], before = [], earlier = [] }: { asked?: string[]; tests?: string[]; before?: unknown[]; earlier?: string[] } = {}) {
    const artifacts = join(scratch(), 'artifacts');
    mkdirSync(join(artifacts, 'qa', 'tests', 'mobile'), { recursive: true });
    if (before.length) writeJson(join(artifacts, 'qa', 'results.json'), before);
    for (const id of earlier) writeFileSync(join(artifacts, 'qa', 'tests', `${id}.spec.ts`), 'the earlier test');
    planLanes(checksOf(...asked), 1, join(artifacts, 'qa'));
    for (const id of tests) writeFileSync(join(artifacts, 'qa', 'tests', `${id}.spec.ts`), 'test');
    writeFileSync(join(artifacts, 'qa', 'lanes', '1', 'results.json'), JSON.stringify(kept));
    writeFileSync(join(artifacts, 'qa', 'lanes', '1', 'summary.md'), 's\n');
    const output = runScript('engineer-qa/scripts/finish.ts', { problem: '', error: '' }, { artifacts }).output;
    const recorded = () => JSON.parse(readFileSync(join(artifacts, 'qa', 'results.json'), 'utf8'));
    return { output, recorded, report: () => readFileSync(String(output?.report), 'utf8') };
  }

  test('passes when every scenario passed, and lists each check with the test the tester recorded and its lane', () => {
    const { output, recorded } = finish([pass('AE1'), pass('AE2')]);
    expect(output).toMatchObject({ ran: true, passed: true, problem: '' });
    expect(recorded()).toEqual([pass('AE1'), pass('AE2')]);
  });
  test('a check no lane kept a result for, because QA stopped, stands as not checked', () => {
    const { output, recorded } = finish([pass('AE1')]);
    expect(output).toMatchObject({ ran: true, passed: false });
    expect(recorded()[1]).toEqual({ id: 'AE2', device: 'desktop', status: 'blocked', observed: expect.stringContaining('Not checked: a tester session failed'), test: '', lane: 1 });
  });
  test('a result seen while an app was down stands for a check QA stopped before it checked again', () => {
    const artifacts = join(scratch(), 'artifacts');
    mkdirSync(join(artifacts, 'qa', 'tests'), { recursive: true });
    planLanes(checksOf('AE1', 'AE2'), 1, join(artifacts, 'qa'));
    writeFileSync(join(artifacts, 'qa', 'lanes', '1', 'queue.json'), JSON.stringify([{ id: 'AE1', device: 'desktop', attempt: 2, note: 'stopped', seen: { id: 'AE1', device: 'desktop', status: 'fail', observed: 'Error 502', test: 'tests/AE1.spec.ts' } }]));
    writeFileSync(join(artifacts, 'qa', 'tests', 'AE1.spec.ts'), 'test');
    const output = runScript('engineer-qa/scripts/finish.ts', { problem: '', error: '' }, { artifacts }).output;
    expect(output).toMatchObject({ ran: true, passed: false, problem: 'failed' });
    expect(JSON.parse(readFileSync(join(artifacts, 'qa', 'results.json'), 'utf8'))).toEqual([
      { id: 'AE1', device: 'desktop', status: 'fail', observed: 'Error 502 (Seen while the app stopped during that session, and QA stopped before it checked again.)', test: 'tests/AE1.spec.ts', lane: 1 },
      expect.objectContaining({ id: 'AE2', status: 'blocked', observed: expect.stringContaining('Not checked') }),
    ]);
  });
  test('a check whose own test file was not written keeps its status, with no test, and the report says so', () => {
    const { output, recorded, report } = finish([pass('AE1'), pass('AE2')], { tests: ['AE1'] });
    expect(output).toMatchObject({ passed: true });
    expect(recorded()[1]).toMatchObject({ id: 'AE2', status: 'pass', test: '' });
    expect(report()).toContain('**AE2 (desktop): PASS**.  (no test recorded)');
    // A test of another scenario does not stand for this one.
    expect(finish([pass('AE1'), pass('AE2', 'desktop', 'tests/AE1.spec.ts')]).recorded()[1]).toMatchObject({ id: 'AE2', test: '' });
  });
  test('only the checks asked for are judged; results of others stay in the file for the replays', () => {
    const before = [pass('AE1'), { ...pass('AE3'), status: 'fail' }];
    const { output, recorded, report } = finish([pass('AE1', 'mobile', 'tests/mobile/AE1.spec.ts')], { asked: ['AE1@mobile'], tests: ['mobile/AE1'], before });
    expect(output).toMatchObject({ ran: true, passed: true });
    expect(recorded().map((r: { id: string; device: string; status: string }) => `${r.id} ${r.device} ${r.status}`)).toEqual(['AE1 desktop pass', 'AE3 desktop fail', 'AE1 mobile pass']);
    expect(report()).toContain('1 of 1 checks passed.');
  });
  test('a check that failed again without a new test keeps its earlier recording, which still says what must hold', () => {
    const { recorded } = finish([{ ...pass('AE1'), status: 'fail', test: '' }], { asked: ['AE1'], tests: [], earlier: ['AE1'] });
    expect(recorded()[0]).toMatchObject({ status: 'fail', test: 'tests/AE1.spec.ts' });
  });
  test('a round in which no scenario was carried out is no QA result: the environment failed', () => {
    const blocked = (id: string) => ({ id, device: 'desktop', status: 'blocked', observed: 'the sign-in page rejects the account', test: '', lane: 1 });
    const all = finish([blocked('AE1'), blocked('AE2')]);
    // Why, in the testers' words, for the remark of the pull requests.
    expect(all.output).toMatchObject({ ran: false, passed: false, problem: 'environment', reason: 's' });
    expect(all.report()).toContain('QA could not carry out any scenario in this environment');
    expect(finish([blocked('AE1'), pass('AE2')]).output).toMatchObject({ ran: true, passed: false, problem: 'failed', reason: '' });
    expect(finish([blocked('AE1')]).output).toMatchObject({ ran: false, problem: 'environment' });
    expect(finish([{ id: 'X', device: 'desktop', status: 'fail', observed: '', test: '', lane: 1 }]).output).toMatchObject({ ran: false, problem: 'environment' });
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
  const qa = () => {
    const dir = join(scratch(), 'qa');
    mkdirSync(join(dir, 'tests'), { recursive: true });
    return dir;
  };
  const answer = (id: string, status: string, extra: Partial<Answer> = {}): Answer => ({ id, device: 'desktop', status: status as Answer['status'], observed: 'seen', test: `tests/${id}.spec.ts`, blocked_by: '', evidence: '', ...extra });
  const lane = (dir: string, n: number, file: string) => JSON.parse(readFileSync(join(dir, 'lanes', String(n), file), 'utf8'));

  test('the checks are dealt out in groups of three on one project, in turn to each lane', () => {
    const dir = qa();
    planLanes(checksOf(...['desktop', 'mobile'].flatMap(device => [1, 2, 3, 4, 5, 6, 7].map(n => `AE${n}@${device}`))), 2, dir);
    const ids = (n: number) => lane(dir, n, 'queue.json').map((c: Check) => `${c.id}/${c.device[0]}`);
    expect(ids(1)).toEqual(['AE1/d', 'AE2/d', 'AE3/d', 'AE7/d', 'AE4/m', 'AE5/m', 'AE6/m']);
    expect(ids(2)).toEqual(['AE4/d', 'AE5/d', 'AE6/d', 'AE1/m', 'AE2/m', 'AE3/m', 'AE7/m']);
    // A group is at most three checks, all on one project.
    expect(pickGroup(1, dir).map(c => c.id)).toEqual(['AE1', 'AE2', 'AE3']);
    expect(pickGroup(1, dir).map(c => `${c.id}/${c.device}`)).toEqual(['AE7/desktop']);
    expect(pickGroup(1, dir).map(c => `${c.id}/${c.device}`)).toEqual(['AE4/mobile', 'AE5/mobile', 'AE6/mobile']);
    expect(pickGroup(1, dir)).toEqual([]);
    expect(lanesFinished(2, dir)).toBe(false);
  });

  test("a result is taken only when it is one; blocked needs a cause the pack can confirm", () => {
    const check: Check = { id: 'AE1', device: 'desktop', attempt: 1, note: '' };
    const written = () => true;
    const error = [{ at: 1, tool: 'generator_setup_page', text: 'Error: seed file failed:\n  page.goto: net::ERR_CONNECTION_REFUSED at http://localhost:3000/' }];
    expect(judge(check, [answer('AE1', 'pass')], [], true, written)).toEqual({ result: { id: 'AE1', device: 'desktop', status: 'pass', observed: 'seen', test: 'tests/AE1.spec.ts' } });
    expect(judge(check, [], [], true, written)).toEqual({ retry: 'The tester did not check it.' });
    expect(judge(check, [answer('AE1', 'pass'), answer('AE1', 'fail')], [], true, written)).toEqual({ retry: 'The tester reported it more than once.' });
    expect(judge(check, [answer('AE1', 'fail', { observed: ' ' })], [], true, written)).toMatchObject({ retry: expect.stringContaining('without what the tester saw') });
    // Blocked for time, or for a second user the lane has, goes back.
    const excuse = answer('AE1', 'blocked', { blocked_by: 'tool', evidence: 'Not enough time to set up shared data' });
    expect(judge(check, [excuse], error, true, written)).toMatchObject({ retry: expect.stringContaining('no error answer of the browser tool') });
    expect(judge(check, [answer('AE1', 'blocked', { blocked_by: 'no-second-user' })], [], true, written)).toMatchObject({ retry: expect.stringContaining('this lane has one') });
    // A failed check, wait or test is what the app showed: a fail, however it is quoted.
    for (const tool of ['browser_verify_text_visible', 'browser_wait_for', 'test_run']) {
      const missing = answer('AE1', 'blocked', { blocked_by: 'tool', evidence: 'Text not found: Shared with me' });
      expect(judge(check, [missing], [{ at: 1, tool, text: 'Error: Text not found: Shared with me' }], true, written)).toMatchObject({ retry: expect.stringContaining('that is what the app showed') });
    }
    // The guard's own answer during such a call (a hung tool, a server that stopped) is a block.
    const hung = answer('AE1', 'blocked', { blocked_by: 'tool', evidence: 'the browser tool did not answer within 300 s' });
    expect(judge(check, [hung], [{ at: 1, tool: 'browser_wait_for', text: 'Error: the browser tool did not answer within 300 s, so this step failed', by: 'guard' }], true, written)).toMatchObject({ result: { status: 'blocked' } });
    // What the tool answered, even reflowed, confirms it; so does a second user the lane lacks, or a kind of file.
    const quoted = answer('AE1', 'blocked', { blocked_by: 'tool', evidence: 'page.goto: net::ERR_CONNECTION_REFUSED   at http://localhost:3000/' });
    expect(judge(check, [quoted], error, true, written)).toMatchObject({ result: { status: 'blocked', test: '' } });
    expect(judge(check, [answer('AE1', 'blocked', { blocked_by: 'no-second-user' })], [], false, written)).toMatchObject({ result: { status: 'blocked' } });
    expect(judge(check, [answer('AE1', 'blocked', { blocked_by: 'no-such-file', evidence: 'a scanned PDF' })], [], true, written)).toMatchObject({ result: { status: 'blocked' } });
    // A pass or fail without its test is tried again; on the last attempt it is taken as it is.
    expect(judge(check, [answer('AE1', 'pass')], [], true, () => false)).toMatchObject({ retry: expect.stringContaining('was not written') });
    expect(judge({ ...check, attempt: MAX_ATTEMPTS }, [answer('AE1', 'pass')], [], true, () => false)).toEqual({ result: { id: 'AE1', device: 'desktop', status: 'pass', observed: 'seen', test: '' } });
  });

  test("a new recording that checks less than the one it replaces goes back once, and then is not kept", () => {
    const check: Check = { id: 'AE1', device: 'desktop', attempt: 1, note: '' };
    const judged = (attempt: number, lost: number) => judge({ ...check, attempt }, [answer('AE1', 'pass')], [], true, () => true, () => lost);
    expect(judged(1, 0)).toMatchObject({ result: { test: 'tests/AE1.spec.ts' } });
    expect(judged(1, 2)).toMatchObject({ retry: expect.stringContaining('2 fewer expect calls') });
    expect(judged(MAX_ATTEMPTS, 2)).toMatchObject({ result: { status: 'pass', test: '', observed: expect.stringContaining('is not kept') } });
    // The lanes compare the two files.
    const dir = qa();
    writeFileSync(join(dir, 'tests', 'AE1.spec.ts'), 'expect(a); await expect(b);');
    planLanes(checksOf('AE1'), 1, dir);
    pickGroup(1, dir);
    writeFileSync(join(dir, 'tests', 'AE1.spec.ts'), 'expect(a);');
    recordLane(1, { results: [answer('AE1', 'pass')], summary: '' }, false, dir);
    expect(lane(dir, 1, 'queue.json')).toEqual([expect.objectContaining({ id: 'AE1', attempt: 2, note: expect.stringContaining('1 fewer expect calls') })]);
  });

  test('a check without a result goes back to its lane with why, and after its second session stands as unchecked', () => {
    const dir = qa();
    planLanes(checksOf('AE1', 'AE2'), 1, dir);
    pickGroup(1, dir, 1000);
    writeFileSync(join(dir, 'tests', 'AE1.spec.ts'), 'test');
    // Errors of an earlier session do not count.
    writeFileSync(join(dir, 'lanes', '1', 'tool-errors.jsonl'), `${JSON.stringify({ at: 500, tool: 'browser_navigate', text: 'Error: page crashed while loading' })}\n`);
    recordLane(1, { results: [answer('AE1', 'pass'), answer('AE2', 'blocked', { blocked_by: 'tool', evidence: 'page crashed while loading' })], summary: 'one' }, false, dir);
    expect(lane(dir, 1, 'results.json')).toEqual([{ id: 'AE1', device: 'desktop', status: 'pass', observed: 'seen', test: 'tests/AE1.spec.ts', lane: 1, attempt: 1 }]);
    expect(lane(dir, 1, 'queue.json')).toEqual([{ id: 'AE2', device: 'desktop', attempt: 2, note: expect.stringContaining('page crashed while loading') }]);
    expect(lanesFinished(1, dir)).toBe(false);
    expect(pickGroup(1, dir)).toEqual([expect.objectContaining({ id: 'AE2', attempt: 2 })]);
    recordLane(1, null, false, dir);
    expect(lanesFinished(1, dir)).toBe(true);
    expect(lane(dir, 1, 'results.json')[1]).toEqual({ id: 'AE2', device: 'desktop', status: 'blocked', observed: 'Not checked: after 2 sessions QA had no result it could take. The last: The tester stopped without an answer.', test: '', lane: 1 });
    expect(readFileSync(join(dir, 'lanes', '1', 'summary.md'), 'utf8')).toBe('one\n\n');
  });

  test("a block of the environment gets one more session; one for a missing user or file stands at once", () => {
    const dir = qa();
    planLanes(checksOf('AE1', 'AE2'), 1, dir);
    const setup = answer('AE1', 'blocked', { observed: 'no folder to open', blocked_by: 'setup', evidence: 'the upload that makes the folder never ended' });
    pickGroup(1, dir);
    recordLane(1, { results: [setup, answer('AE2', 'blocked', { blocked_by: 'no-such-file', evidence: 'a scanned PDF' })], summary: '' }, false, dir);
    expect(lane(dir, 1, 'queue.json')).toEqual([{ id: 'AE1', device: 'desktop', attempt: 2, note: 'An earlier session was blocked: no folder to open' }]);
    expect(lane(dir, 1, 'results.json')).toEqual([expect.objectContaining({ id: 'AE2', status: 'blocked' })]);
    pickGroup(1, dir);
    recordLane(1, { results: [setup], summary: '' }, false, dir);
    expect(lanesFinished(1, dir)).toBe(true);
    expect(lane(dir, 1, 'results.json')[1]).toMatchObject({ id: 'AE1', status: 'blocked', observed: 'no folder to open' });
  });

  test('a result seen while an app was down is checked again, and stands when the next session gives none', () => {
    const dir = qa();
    planLanes(checksOf('AE1'), 1, dir);
    writeFileSync(join(dir, 'tests', 'AE1.spec.ts'), 'test');
    pickGroup(1, dir);
    recordLane(1, { results: [answer('AE1', 'fail', { observed: 'Error 502' })], summary: '' }, false, dir, 'shop');
    expect(lane(dir, 1, 'queue.json')).toEqual([expect.objectContaining({ attempt: 2, seen: expect.objectContaining({ status: 'fail', observed: 'Error 502' }) })]);
    pickGroup(1, dir);
    recordLane(1, null, false, dir);
    expect(lane(dir, 1, 'results.json')).toEqual([expect.objectContaining({ status: 'fail', test: 'tests/AE1.spec.ts', observed: 'Error 502 (Seen while the app stopped during that session, and no later one gave a result: The tester stopped without an answer.)' })]);
    // On the last session, one with the app down gives its result, said so.
    planLanes(checksOf('AE1'), 1, dir);
    writeFileSync(join(dir, 'tests', 'AE1.spec.ts'), 'test');
    for (const attempt of [1, 2]) {
      expect(pickGroup(1, dir)).toEqual([expect.objectContaining({ attempt })]);
      recordLane(1, { results: [answer('AE1', 'fail', { observed: 'crash' })], summary: '' }, false, dir, 'shop');
    }
    expect(lane(dir, 1, 'results.json')).toEqual([expect.objectContaining({ status: 'fail', observed: 'crash (Seen while the app (shop) stopped during this session.)' })]);
  });

  test('a later block hides no fail seen while an app was down; a fail whose test was not written is kept too', () => {
    const dir = qa();
    const refused = answer('AE1', 'blocked', { blocked_by: 'tool', evidence: 'net::ERR_CONNECTION_REFUSED at http://localhost:3000/' });
    for (const stopped of ['shop', '']) {
      planLanes(checksOf('AE1'), 1, dir);
      // The test is not written: still kept, without a test.
      pickGroup(1, dir);
      recordLane(1, { results: [answer('AE1', 'fail', { observed: 'Error 502' })], summary: '' }, false, dir, 'shop');
      expect(lane(dir, 1, 'queue.json')[0].seen).toEqual({ id: 'AE1', device: 'desktop', status: 'fail', observed: 'Error 502', test: '' });
      pickGroup(1, dir, 0);
      writeFileSync(join(dir, 'lanes', '1', 'tool-errors.jsonl'), `${JSON.stringify({ at: Date.now(), tool: 'browser_navigate', text: 'Error: net::ERR_CONNECTION_REFUSED at http://localhost:3000/' })}\n`);
      recordLane(1, { results: [refused], summary: '' }, false, dir, stopped);
      expect(lane(dir, 1, 'results.json')).toEqual([expect.objectContaining({ status: 'fail', observed: expect.stringContaining('Error 502 (Seen while the app') })]);
    }
  });

  test('a round cut off goes on where it stopped; a finished one, or one over other checks or lanes, starts afresh', () => {
    const dir = qa();
    expect(cutOff(checksOf('AE1'), 1, dir)).toBe(false);
    planLanes(checksOf('AE1', 'AE2'), 1, dir);
    expect(cutOff(checksOf('AE1', 'AE2'), 1, dir)).toBe(true);
    expect(cutOff(checksOf('AE1'), 1, dir)).toBe(false);
    expect(cutOff(checksOf('AE1', 'AE2'), 2, dir)).toBe(false);
    finishRound(true, dir);
    expect(cutOff(checksOf('AE1', 'AE2'), 1, dir)).toBe(false);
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
    const artifacts = join(scratch(), 'artifacts');
    const dir = join(artifacts, 'qa');
    mkdirSync(join(dir, 'tests'), { recursive: true });
    writeFileSync(join(dir, 'scenarios.md'), scenarios);
    planLanes(checksOf(...ids), 2, dir);
    accounts.forEach((users, i) => writeJson(join(dir, 'lanes', String(i + 1), 'accounts.json'), users));
    const step = (name: string, listing?: string) => runScript(`engineer-qa/scripts/${name}.ts`, { lanes: '2' }, { artifacts, env: listing ? { NODE_OUTCOMES_FILE: listing } : {} }).output;
    const tester = (n: number, iteration: number, output?: unknown) => ({ node_id: `deliver__work.qa__testers.tester-${n}`, state: output ? 'completed' : 'failed', output, loop_group_path: [{ groupId: 'deliver__work', iteration: 4 }, { groupId: 'deliver__work.qa__testers', iteration }] });
    return { artifacts, dir, step, tester };
  }

  test("the steps give each lane's tester its group, and take what it answered from the run's record", () => {
    const { artifacts, dir, step, tester } = lanes(
      '## AE1: share a file\n\nShare it with the second user.\n\n## Expected\n\nThe second user sees it.\n\n## AE2: rename\n\nRename it.\n', ['AE1', 'AE2'],
      [['ann@example.com', 'bob@example.com'], ['cat@example.com', 'dan@example.com']]);
    const picked = step('lane-pick');
    expect(picked).toMatchObject({ finished: false, has1: true, has2: false, has3: false, work2: '', work3: '' });
    expect(picked?.work1).toContain('Project: desktop');
    expect(picked?.work1).toContain('second user: bob@example.com');
    // A heading inside a scenario's steps stays in it.
    expect(picked?.work1).toContain('## AE1: share a file\n\nShare it with the second user.\n\n## Expected\n\nThe second user sees it.');
    expect(picked?.work1).toContain('Its test: `tests/AE2.spec.ts`.');
    expect(picked?.work1).not.toContain('cat@example.com');
    writeFileSync(join(dir, 'tests', 'AE1.spec.ts'), 'test');
    // An earlier round's answer is not this one's: the tester that failed now gave none.
    const old = { results: [answer('AE1', 'pass'), answer('AE2', 'pass')], summary: 'old' };
    expect(step('lane-record', outcomes(artifacts, [tester(1, 1, old), tester(1, 2)]))).toEqual({ finished: false });
    expect(lane(dir, 1, 'queue.json').map((c: Check) => c.note)).toEqual(['The tester stopped without an answer.', 'The tester stopped without an answer.']);
    expect(step('lane-pick')?.work1).toContain("An earlier tester's answer for it was not taken: The tester stopped without an answer.");
    writeFileSync(join(dir, 'tests', 'AE2.spec.ts'), 'test');
    expect(step('lane-record', outcomes(artifacts, [tester(1, 3, { results: [answer('AE1', 'pass'), answer('AE2', 'fail')], summary: 'new' })]))).toEqual({ finished: true });
    expect(lane(dir, 1, 'results.json').map((r: { id: string; status: string; test: string }) => `${r.id} ${r.status} ${r.test}`)).toEqual(['AE1 pass tests/AE1.spec.ts', 'AE2 fail tests/AE2.spec.ts']);
  });

  test('a round cut off before its record step takes the groups in hand first', () => {
    const ids = ['AE1', 'AE2', 'AE3', 'AE4'];
    const { artifacts, dir, step, tester } = lanes(ids.map(id => `## ${id}: t\n\nSteps.\n`).join('\n'), ids, [[], []]);
    // Lane 1 has AE1-AE3 and lane 2 AE4; lane 1's tester answered, lane 2's failed.
    step('lane-pick');
    for (const id of ids.slice(0, 3)) writeFileSync(join(dir, 'tests', `${id}.spec.ts`), 'test');
    const again = step('lane-pick', outcomes(artifacts, [tester(1, 1, { results: ids.slice(0, 3).map(id => answer(id, 'fail')), summary: 'lane one' }), tester(2, 1)]));
    expect(lane(dir, 1, 'results.json').map((r: { id: string }) => r.id)).toEqual(['AE1', 'AE2', 'AE3']);
    expect(again).toMatchObject({ finished: false, has1: false, has2: true });
    expect(again?.work2).toContain("An earlier tester's answer for it was not taken: The tester stopped without an answer.");
  });
});
