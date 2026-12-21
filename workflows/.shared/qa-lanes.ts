// The queue of blind QA's checks (a scenario on a project) and the pack's judgement of what each
// tester gave back. Checks go out in small groups to the lanes, a tester per group, so no tester
// carries every scenario in one session. A result is taken only when it is one: pass or fail with
// what the tester saw and the test it wrote, or blocked with a cause: an error answer of the
// tester's tool in that session, which the pack confirms, but not a failed check of the app; a
// second user the lane does not have, which it also confirms; a kind of file QA was not given, as
// the tester names it. Anything else goes back to the lane's queue with why, up to MAX_ATTEMPTS,
// and then stands as unchecked.
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync, appendFileSync } from 'node:fs';
import { join } from 'node:path';
import { appsDown, MAX_LANES, QA_DIR, restartApps, runTests, toolErrorsFile } from './qa-app.ts';

/** Checks a tester gets in one session, all on one project. */
export const GROUP_SIZE = 3;
/** Sessions a check gets before it stands as unchecked. */
export const MAX_ATTEMPTS = 3;

/**
 * A check in a lane's queue; `seen` is what a tester reported for it in a session during which an
 * app stopped: checked again, but kept when no later session gives a result.
 */
export type Check = { id: string; device: string; attempt: number; note: string; seen?: Omit<Result, 'lane'> };
export type Answer = {
  id: string;
  device: string;
  status: 'pass' | 'fail' | 'blocked';
  observed: string;
  test: string;
  blocked_by: '' | 'tool' | 'no-second-user' | 'no-such-file';
  evidence: string;
};
/** `attempt` is the session it came from; `fresh` that its test passed again on freshly started apps. */
export type Result = { id: string; device: string; status: 'pass' | 'fail' | 'blocked'; observed: string; test: string; lane: number; attempt?: number; fresh?: boolean };
/** An error answer the guard logged; `by: 'guard'` when the guard gave it (a call it ended, a server that stopped). */
type ToolError = { at: number; tool: string; text: string; by?: 'guard' };

const laneDir = (lane: number, dir: string) => join(dir, 'lanes', String(lane));
const read = <T>(file: string, empty: T): T => (existsSync(file) ? (JSON.parse(readFileSync(file, 'utf8')) as T) : empty);
const write = (file: string, value: unknown) => writeFileSync(file, JSON.stringify(value, null, 2));

/** The test file of a check: its own, by its ID and project, so no test stands for two checks. */
export const ownFile = (check: { id: string; device: string }) => (check.device === 'desktop' ? `tests/${check.id}.spec.ts` : `tests/${check.device}/${check.id}.spec.ts`);

/**
 * Empties every lane and deals the checks out: groups of GROUP_SIZE on one project, in turn to
 * each lane, so the lanes get about the same work.
 */
export function planLanes(ids: string[], projects: string[], lanes: number, dir = QA_DIR()) {
  rmSync(join(dir, 'lanes'), { recursive: true, force: true });
  const queues: Check[][] = Array.from({ length: lanes }, () => []);
  let turn = 0;
  for (const device of projects) {
    for (let start = 0; start < ids.length; start += GROUP_SIZE) {
      queues[turn % lanes].push(...ids.slice(start, start + GROUP_SIZE).map(id => ({ id, device, attempt: 1, note: '' })));
      turn += 1;
    }
  }
  queues.forEach((queue, index) => {
    const lane = index + 1;
    mkdirSync(laneDir(lane, dir), { recursive: true });
    write(join(laneDir(lane, dir), 'queue.json'), queue);
    write(join(laneDir(lane, dir), 'results.json'), []);
    writeFileSync(toolErrorsFile(lane, dir), '');
  });
}

/**
 * Takes the lane's next group off its queue: the first check and up to GROUP_SIZE - 1 more on the
 * same project. Notes it, with when it started, for `recordLane`. Empty when the queue is.
 */
export function pickGroup(lane: number, dir = QA_DIR(), now = Date.now()): Check[] {
  const folder = laneDir(lane, dir);
  if (!existsSync(folder)) return [];
  const queue = read<Check[]>(join(folder, 'queue.json'), []);
  const device = queue[0]?.device;
  const group = queue.filter(check => check.device === device).slice(0, GROUP_SIZE);
  write(join(folder, 'queue.json'), queue.filter(check => !group.includes(check)));
  write(join(folder, 'current.json'), { checks: group, started: now });
  return group;
}

const normal = (text: string) => text.replace(/\s+/g, ' ').trim().toLowerCase();
/** Tools whose own error answer is what the app showed (a check, a wait, a test that failed): a fail, not a block. */
const appAnswer = (tool: string) => /^browser_verify_|^browser_wait_for$|^test_run$/.test(tool);

/**
 * The pack's verdict on a tester's answer for one check: the result to keep, or why it is not one.
 * `errors` are the error answers the tester's tool gave in its session; `second` whether the lane
 * has a second user; `written` whether a test file exists.
 */
export function judge(
  check: Check,
  answers: Answer[],
  errors: ToolError[],
  second: boolean,
  written: (test: string) => boolean,
): { result: Omit<Result, 'lane'> } | { retry: string; unrecorded?: Omit<Result, 'lane'> } {
  const found = answers.filter(a => a.id === check.id && a.device === check.device);
  if (!found.length) return { retry: 'The tester did not check it.' };
  if (found.length > 1) return { retry: 'The tester reported it more than once.' };
  const [answer] = found;
  const observed = answer.observed.trim();
  if (answer.status === 'blocked') {
    const evidence = normal(answer.evidence);
    const quoted = evidence.length >= 12 ? errors.filter(e => normal(e.text).includes(evidence)) : [];
    const confirmed =
      (answer.blocked_by === 'tool' && quoted.some(e => e.by === 'guard' || !appAnswer(e.tool))) ||
      (answer.blocked_by === 'no-second-user' && !second) ||
      (answer.blocked_by === 'no-such-file' && evidence.length > 0);
    if (confirmed) return { result: { id: check.id, device: check.device, status: 'blocked', observed: observed || answer.evidence, test: '' } };
    return {
      retry:
        answer.blocked_by === 'no-second-user'
          ? 'It was marked blocked for want of a second user, but this lane has one: open it with tests/seed-second-user.spec.ts.'
          : quoted.length
            ? `It was marked blocked, but "${answer.evidence.slice(0, 200)}" is the answer of a check, a wait or a test (${quoted[0].tool}): that is what the app showed. Mark it fail with what you saw, or try again if a step of yours went wrong.`
            : `It was marked blocked, but no error answer of the browser tool in that session reads "${answer.evidence.slice(0, 200)}". Blocked is only for what the tool answered with an error, a second user the lane lacks or a kind of file QA was not given: try the scenario.`,
    };
  }
  if (!observed) return { retry: `It was marked ${answer.status} without what the tester saw.` };
  const test = ownFile(check);
  const result = { id: check.id, device: check.device, status: answer.status, observed, test: answer.test === test && written(test) ? test : '' };
  if (!result.test && check.attempt < MAX_ATTEMPTS) return { retry: `It was marked ${answer.status}, but its test ${test} was not written: write it with generator_write_test.`, unrecorded: result };
  return { result };
}

/**
 * Judges the answer of the lane's tester (null when it gave none: it failed or stopped) for the
 * group it took: keeps each result, and puts back each check that has none with the reason, its
 * attempt counted; after MAX_ATTEMPTS a check stands as unchecked. Keeps the tester's summary.
 * `stopped` names the apps that stopped during the session: what failed or was blocked then was
 * seen on a dead app, so it goes back too.
 */
export function recordLane(lane: number, answer: { results: Answer[]; summary: string } | null, second: boolean, dir = QA_DIR(), stopped = '') {
  const folder = laneDir(lane, dir);
  const current = read<{ checks: Check[]; started: number }>(join(folder, 'current.json'), { checks: [], started: 0 });
  if (!current.checks.length) return;
  const errors = readFileSync(toolErrorsFile(lane, dir), 'utf8')
    .split('\n')
    .filter(Boolean)
    .map(line => JSON.parse(line) as ToolError)
    .filter(e => e.at >= current.started);
  const results = read<Result[]>(join(folder, 'results.json'), []);
  const queue = read<Check[]>(join(folder, 'queue.json'), []);
  for (const check of current.checks) {
    const judged = answer ? judge(check, answer.results, errors, second, test => existsSync(join(dir, test))) : { retry: 'The tester stopped without an answer.' };
    // What a tester saw while an app was down may be the outage, or the change that brought it down.
    const now = !stopped ? undefined : 'result' in judged ? judged.result : judged.unrecorded;
    const seen = now && now.status !== 'pass' ? (outranked(now, check) ? check.seen : now) : undefined;
    if (seen && check.attempt < MAX_ATTEMPTS) queue.push({ ...check, attempt: check.attempt + 1, note: `The app (${stopped}) stopped during that session and was started again: check it again.`, seen });
    else if (seen) results.push(withStop(seen, lane, `the app (${stopped}) stopped during this session`));
    else if ('result' in judged && judged.result.status === 'blocked' && check.seen && outranked(judged.result, check)) results.push(withStop(check.seen, lane, `the app stopped during that session; a later one was blocked: ${judged.result.observed}`));
    else if ('result' in judged) results.push({ ...judged.result, lane, attempt: check.attempt });
    else if (check.attempt < MAX_ATTEMPTS) queue.push({ ...check, attempt: check.attempt + 1, note: judged.retry });
    else if (check.seen) results.push(withStop(check.seen, lane, `the app stopped during that session, and no later one gave a result: ${judged.retry}`));
    else results.push({ id: check.id, device: check.device, status: 'blocked', observed: `Not checked: after ${MAX_ATTEMPTS} sessions QA had no result it could take. The last: ${judged.retry}`, test: '', lane });
  }
  write(join(folder, 'results.json'), results);
  write(join(folder, 'queue.json'), queue);
  write(join(folder, 'current.json'), { checks: [], started: 0 });
  if (answer?.summary.trim()) appendFileSync(join(folder, 'summary.md'), `${answer.summary.trim()}\n\n`);
}

/** How much a result proves: a fail with its test, a fail, a block. */
const weight = (result: Omit<Result, 'lane'>) => (result.status === 'fail' ? (result.test ? 2 : 1) : 0);
/** A later answer hides nothing stronger seen while an app was down, such as a fail with its test. */
const outranked = (later: Omit<Result, 'lane'>, check: Check) => check.seen !== undefined && weight(check.seen) > weight(later);

/** A tester's result from a session during which an app stopped, kept with that said. */
const withStop = (seen: Omit<Result, 'lane'>, lane: number, why: string): Result => ({ ...seen, observed: `${seen.observed} (Seen while ${why.replace(/\.$/, '')}.)`, lane });

/** Whether the lane has a group picked and not yet recorded. */
export const groupInHand = (lane: number, dir = QA_DIR()) => read<{ checks: Check[] }>(join(laneDir(lane, dir), 'current.json'), { checks: [] }).checks.length > 0;

/** Whether the lane's accounts (written by start) include a second user. */
export function hasSecondUser(lane: number, dir = QA_DIR()): boolean {
  return read<string[]>(join(laneDir(lane, dir), 'accounts.json'), []).length === 2;
}

/**
 * Ends every lane's work when the apps could not be started again: each check left, in hand or
 * queued, stands as not checked with why.
 */
export function abandonLanes(lanes: number, why: string, dir = QA_DIR()) {
  for (let lane = 1; lane <= lanes; lane += 1) {
    const folder = laneDir(lane, dir);
    if (!existsSync(folder)) continue;
    const left = [...read<{ checks: Check[] }>(join(folder, 'current.json'), { checks: [] }).checks, ...read<Check[]>(join(folder, 'queue.json'), [])];
    const results = read<Result[]>(join(folder, 'results.json'), []);
    results.push(...left.map(check => (check.seen ? withStop(check.seen, lane, why) : { id: check.id, device: check.device, status: 'blocked' as const, observed: `Not checked: ${why}`, test: '', lane })));
    write(join(folder, 'results.json'), results);
    write(join(folder, 'queue.json'), []);
    write(join(folder, 'current.json'), { checks: [], started: 0 });
  }
}

/**
 * Takes the answers of every lane's group in hand, `answerOf(lane)` (null when its tester gave
 * none), noting an app that stopped during the session; then starts such an app again, between
 * sessions, and when it does not start, ends the lanes' work. Once every lane is finished, the
 * passing tests are replayed on freshly started apps (checkFresh).
 */
export async function recordSessions(lanes: number, answerOf: (lane: number) => { results: Answer[]; summary: string } | null, guard: string, dir = QA_DIR()) {
  const stopped = (await appsDown()).join(', ');
  for (let lane = 1; lane <= Math.min(lanes, MAX_LANES); lane += 1) {
    if (groupInHand(lane, dir)) recordLane(lane, answerOf(lane), hasSecondUser(lane, dir), dir, stopped);
  }
  if (lanesFinished(lanes, dir)) return checkFresh(lanes, guard, dir);
  if (!stopped) return;
  // Under the step's time: the seed takes up to 5 minutes, each app up to 5 more.
  const restarted = await restartApps(guard, Date.now() + 25 * 60_000);
  if ('error' in restarted) abandonLanes(lanes, `the app (${stopped}) stopped during QA and did not start again: ${restarted.error.slice(0, 1000)}`, dir);
}

/**
 * Replays the test of each pass not replayed yet on apps started again after the seed, as every
 * later replay starts them, the lanes side by side. A test that passed in its session on what the
 * tester made by hand fails at every later replay and proves nothing. A pass whose test passes
 * again is marked fresh; one whose test fails goes back to its lane with why, and after
 * MAX_ATTEMPTS stands as a pass without a test. A lane's tests share one run, so a test that leans
 * on an earlier test of its lane is not caught here. A check sent back goes to a tester next, so
 * an app the replay stopped is started again first.
 */
export async function checkFresh(lanes: number, guard: string, dir = QA_DIR()) {
  const numbers = Array.from({ length: Math.min(lanes, MAX_LANES) }, (_, i) => i + 1);
  const pending = numbers.map(lane => read<Result[]>(join(laneDir(lane, dir), 'results.json'), []).filter(r => r.status === 'pass' && r.test && !r.fresh));
  if (!pending.some(results => results.length)) return;
  const said = (text: string) => appendFileSync(join(laneDir(1, dir), 'summary.md'), `${text}\n\n`);
  const restarted = await restartApps(guard, Date.now() + 25 * 60_000);
  if ('error' in restarted) return said(`QA did not replay the passing tests on freshly started apps: the apps did not start (${restarted.error.slice(0, 1000)}).`);
  const runs = await Promise.all(
    numbers.map(lane => runTests(pending[lane - 1].map(r => r.test), false, `fresh-lane-${lane}`, restarted.login, restarted.lanes[lane - 1] ?? { auth: '', second: '' }, dir)),
  );
  for (const lane of numbers) {
    const run = runs[lane - 1];
    if (run.error) {
      said(`QA did not replay the passing tests of lane ${lane} on freshly started apps: ${run.error.slice(0, 1000)}`);
      continue;
    }
    const folder = laneDir(lane, dir);
    const queue = read<Check[]>(join(folder, 'queue.json'), []);
    const results = read<Result[]>(join(folder, 'results.json'), []).flatMap(result => {
      if (!pending[lane - 1].some(p => p.id === result.id && p.device === result.device && p.test === result.test)) return [result];
      const found = run.results.find(t => t.file === result.test && t.project === result.device);
      if (found?.status === 'passed') return [{ ...result, fresh: true }];
      const why = (found?.error || 'The runner did not run this test.').slice(0, 1500);
      const attempt = result.attempt ?? MAX_ATTEMPTS;
      if (attempt >= MAX_ATTEMPTS) return [{ ...result, test: '', observed: `${result.observed} (Its test passed in the tester's session but failed when replayed on the apps started again, so it is not kept: ${why.slice(0, 300)})` }];
      queue.push({
        id: result.id,
        device: result.device,
        attempt: attempt + 1,
        note: `Its test passed in that session but failed when replayed on the apps started again after the seed, with only what the seed makes and the signed-in accounts: ${why}. Write the test so it creates everything it relies on (folders, files, uploads, shares) under names unique to the run, and checks only what it created.`,
      });
      return [];
    });
    write(join(folder, 'results.json'), results);
    write(join(folder, 'queue.json'), queue);
  }
  if (lanesFinished(lanes, dir)) return;
  const stopped = (await appsDown()).join(', ');
  if (!stopped) return;
  const again = await restartApps(guard, Date.now() + 25 * 60_000);
  if ('error' in again) abandonLanes(lanes, `the app (${stopped}) stopped while QA replayed the passing tests and did not start again: ${again.error.slice(0, 1000)}`, dir);
}

/** Whether every lane's queue is empty. */
export function lanesFinished(lanes: number, dir = QA_DIR()): boolean {
  return Array.from({ length: lanes }, (_, i) => read<Check[]>(join(laneDir(i + 1, dir), 'queue.json'), [])).every(queue => !queue.length);
}

/** Results seen while an app was down, of checks QA stopped before it checked again. */
export function seenLeft(dir = QA_DIR()): Result[] {
  const lanes = existsSync(join(dir, 'lanes')) ? Array.from({ length: MAX_LANES }, (_, i) => i + 1).filter(lane => existsSync(laneDir(lane, dir))) : [];
  return lanes.flatMap(lane => {
    const folder = laneDir(lane, dir);
    const left = [...read<{ checks: Check[] }>(join(folder, 'current.json'), { checks: [] }).checks, ...read<Check[]>(join(folder, 'queue.json'), [])];
    return left.flatMap(check => (check.seen ? [withStop(check.seen, lane, 'the app stopped during that session, and QA stopped before it checked again')] : []));
  });
}

/** The results every lane kept, and the testers' summaries. */
export function laneResults(dir = QA_DIR()): { results: Result[]; summary: string } {
  const lanes = existsSync(join(dir, 'lanes')) ? Array.from({ length: 10 }, (_, i) => laneDir(i + 1, dir)).filter(existsSync) : [];
  return {
    results: lanes.flatMap(folder => read<Result[]>(join(folder, 'results.json'), [])),
    summary: lanes.map(folder => (existsSync(join(folder, 'summary.md')) ? readFileSync(join(folder, 'summary.md'), 'utf8').trim() : '')).filter(Boolean).join('\n\n'),
  };
}
