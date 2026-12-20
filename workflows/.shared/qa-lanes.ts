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
import { QA_DIR, toolErrorsFile } from './qa-app.ts';

/** Checks a tester gets in one session, all on one project. */
export const GROUP_SIZE = 3;
/** Sessions a check gets before it stands as unchecked. */
export const MAX_ATTEMPTS = 3;

export type Check = { id: string; device: string; attempt: number; note: string };
export type Answer = {
  id: string;
  device: string;
  status: 'pass' | 'fail' | 'blocked';
  observed: string;
  test: string;
  blocked_by: '' | 'tool' | 'no-second-user' | 'no-such-file';
  evidence: string;
};
export type Result = { id: string; device: string; status: 'pass' | 'fail' | 'blocked'; observed: string; test: string; lane: number };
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
export function judge(check: Check, answers: Answer[], errors: ToolError[], second: boolean, written: (test: string) => boolean): { result: Omit<Result, 'lane'> } | { retry: string } {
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
  if (!result.test && check.attempt < MAX_ATTEMPTS) return { retry: `It was marked ${answer.status}, but its test ${test} was not written: write it with generator_write_test.` };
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
    const verdict = stopped && 'result' in judged && judged.result.status !== 'pass' ? { retry: `The app (${stopped}) stopped during that session and was started again: check it again.` } : judged;
    if ('result' in verdict) results.push({ ...verdict.result, lane });
    else if (check.attempt < MAX_ATTEMPTS) queue.push({ ...check, attempt: check.attempt + 1, note: verdict.retry });
    else results.push({ id: check.id, device: check.device, status: 'blocked', observed: `Not checked: after ${MAX_ATTEMPTS} sessions QA had no result it could take. The last: ${verdict.retry}`, test: '', lane });
  }
  write(join(folder, 'results.json'), results);
  write(join(folder, 'queue.json'), queue);
  write(join(folder, 'current.json'), { checks: [], started: 0 });
  if (answer?.summary.trim()) appendFileSync(join(folder, 'summary.md'), `${answer.summary.trim()}\n\n`);
}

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
    results.push(...left.map(check => ({ id: check.id, device: check.device, status: 'blocked' as const, observed: `Not checked: ${why}`, test: '', lane })));
    write(join(folder, 'results.json'), results);
    write(join(folder, 'queue.json'), []);
    write(join(folder, 'current.json'), { checks: [], started: 0 });
  }
}

/** Whether every lane's queue is empty. */
export function lanesFinished(lanes: number, dir = QA_DIR()): boolean {
  return Array.from({ length: lanes }, (_, i) => read<Check[]>(join(laneDir(i + 1, dir), 'queue.json'), [])).every(queue => !queue.length);
}

/** The results every lane kept, and the testers' summaries. */
export function laneResults(dir = QA_DIR()): { results: Result[]; summary: string } {
  const lanes = existsSync(join(dir, 'lanes')) ? Array.from({ length: 10 }, (_, i) => laneDir(i + 1, dir)).filter(existsSync) : [];
  return {
    results: lanes.flatMap(folder => read<Result[]>(join(folder, 'results.json'), [])),
    summary: lanes.map(folder => (existsSync(join(folder, 'summary.md')) ? readFileSync(join(folder, 'summary.md'), 'utf8').trim() : '')).filter(Boolean).join('\n\n'),
  };
}
