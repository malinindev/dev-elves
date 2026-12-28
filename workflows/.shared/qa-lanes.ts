// The queue of blind QA's checks (a scenario on a device) and the pack's judgement of what each
// tester gave back. Checks are dealt one by one, in turn, to the lanes; a session gets up to three
// of its lane's. The tester's answer is the result: a pass or a fail with what the tester saw
// stands at once. Only three things give a check one more session: no answer, a block, which is the
// environment's word and must be proven by the tester's own tool, and an app that stopped during
// the session. A main scenario that passed without its video is one more, for the video. After an
// hour the apps start again between two rounds of testers: a long one wears the emulators out.
import { spawnSync } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { appsDown, laneDir, MAX_LANES, QA_DIR } from './qa-app.ts';
import { restartApps } from './qa-browser.ts';
import { dropVideo, finishVideos, isRecorded } from './qa-video.ts';

/** Checks a tester gets in one session, all on one device. */
export const GROUP_SIZE = 3;
/** Sessions a check gets at most. */
export const MAX_ATTEMPTS = 2;
export const WAVE_MS = 60 * 60_000;

type Named = { id: string; device: string };
type Seen = Named & { status: 'pass' | 'fail' | 'blocked'; observed: string; looks: string[] };
export type Result = Seen & { lane: number };
/**
 * A check in a lane's queue; `main`: its video goes into the pull request; `note`: why it is there
 * again; `kept`: what an earlier session saw, which stands when this one brings no better.
 */
export type Check = Named & { main: boolean; attempt: number; note: string; kept?: Seen };
export type Answer = Seen & {
  /** Of a fail: what was done to the document before the scenario began. */
  done_before: string;
  blocked_by: '' | 'tool' | 'setup' | 'no-second-user' | 'no-such-file';
  evidence: string;
};
/** An error answer a tester got from a tool. */
type ToolError = { tool: string; text: string };

type ToolEvent = { type: string; toolCallId: string; name?: string; status?: string; output?: unknown };
/** The error answers the lane's tester got since `since`, from Archon's own record of its calls. */
function toolErrors(lane: number, since: number): ToolError[] {
  const got = spawnSync('archon', ['workflow', 'get', process.env.WORKFLOW_ID ?? '', '--verbose', '--json', '--events'], { encoding: 'utf8', maxBuffer: 1024 * 1024 * 1024 });
  if (got.status !== 0) throw new Error(`Archon does not give this run's events: ${got.stderr?.trim() || got.error?.message}`);
  const calls = (JSON.parse(got.stdout) as { events: { event_type: string; step_name: string | null; data: { observedAt: string; event: ToolEvent } }[] }).events
    .filter(each => each.event_type === 'provider_event' && each.step_name?.endsWith(`testers.tester-${lane}`) && Date.parse(each.data.observedAt) >= since)
    .map(each => each.data.event);
  const names = new Map(calls.filter(call => call.type === 'tool_call').map(call => [call.toolCallId, call.name ?? '']));
  return calls.filter(call => call.type === 'tool_call_update' && call.status === 'failed').map(call => ({ tool: names.get(call.toolCallId) ?? '', text: typeof call.output === 'string' ? call.output : JSON.stringify(call.output) }));
}

const read = <T>(file: string, empty: T): T => (existsSync(file) ? (JSON.parse(readFileSync(file, 'utf8')) as T) : empty);
/** Written whole: a run cut off in the middle leaves the file as it was. */
const write = (file: string, value: unknown) => {
  writeFileSync(`${file}.tmp`, JSON.stringify(value, null, 2));
  renameSync(`${file}.tmp`, file);
};

/** A list of results: before 0.18.0 they had no `looks`, and a run may go on from those. */
export const readResults = (file: string): Result[] => read<(Omit<Result, 'looks'> & Partial<Result>)[]>(file, []).map(result => ({ ...result, looks: result.looks ?? [] }));

/**
 * The checks of this round, whether it was cut off before its report, and whether testers ran in
 * it. `signed_out`: why the accounts could not sign in when the apps started again: the round waits
 * for a person, with the checks left in the lanes.
 */
export type Round = { checks: Named[]; finished: boolean; judged?: boolean; signed_out?: string };
const roundFile = (dir: string) => join(dir, 'round.json');
const round = (dir: string) => read<Round>(roundFile(dir), { checks: [], finished: true });
export const roundChecks = (dir = QA_DIR()) => round(dir).checks;
export const signedOut = (dir = QA_DIR()) => round(dir).signed_out ?? '';
export const finishRound = (judged: boolean, dir = QA_DIR()) => write(roundFile(dir), { checks: roundChecks(dir), finished: true, judged } satisfies Round);
/** Whether a round over these checks in as many lanes was cut off: its lanes go on, with what they have. */
export function cutOff(checks: Named[], lanes: number, dir = QA_DIR()): boolean {
  const last = round(dir);
  return !last.finished && existsSync(laneDir(lanes, dir)) && !existsSync(laneDir(lanes + 1, dir)) && JSON.stringify(last.checks) === JSON.stringify(checks);
}

const waveFile = (dir: string) => join(dir, 'lanes', 'wave.json');
/** The apps have started and the accounts are signed in: the testers may work. */
export function startWave(dir = QA_DIR(), now = Date.now()) {
  write(waveFile(dir), now);
  if (signedOut(dir)) write(roundFile(dir), { checks: roundChecks(dir), finished: false } satisfies Round);
}
const waveOver = (dir: string) => Date.now() - read<number>(waveFile(dir), Date.now()) > WAVE_MS;

/** Empties every lane and deals the checks out one by one, in turn, the desktop's first; their earlier videos go. */
export function planLanes(checks: (Named & { main: boolean })[], lanes: number, dir = QA_DIR()) {
  rmSync(join(dir, 'lanes'), { recursive: true, force: true });
  const queues: Check[][] = Array.from({ length: lanes }, () => []);
  const byDevice = [...new Set(checks.map(c => c.device))].flatMap(device => checks.filter(c => c.device === device));
  byDevice.forEach((check, turn) => queues[turn % lanes]?.push({ ...check, attempt: 1, note: '' }));
  queues.forEach((queue, index) => {
    const folder = laneDir(index + 1, dir);
    mkdirSync(folder, { recursive: true });
    write(join(folder, 'queue.json'), queue);
    write(join(folder, 'results.json'), []);
  });
  for (const check of checks) dropVideo(check, dir);
  write(roundFile(dir), { checks: checks.map(({ id, device }) => ({ id, device })), finished: false } satisfies Round);
}

type Current = { checks: Check[]; started: number };
/** Before 0.18.0 what an earlier session saw was `seen`, with no `looks`, and a run may go on from those. */
const asKept = ({ seen, ...check }: Check & { seen?: Omit<Seen, 'looks'> }): Check => (seen && !check.kept ? { ...check, kept: { ...seen, looks: [] } } : check);
const inHand = (lane: number, dir: string): Current => {
  const { checks, started } = read<Current>(join(laneDir(lane, dir), 'current.json'), { checks: [], started: 0 });
  return { checks: checks.map(asKept), started };
};
const queued = (lane: number, dir: string) => read<Check[]>(join(laneDir(lane, dir), 'queue.json'), []).map(asKept);

/**
 * Takes the lane's next group off its queue: the first check and up to GROUP_SIZE - 1 more on the
 * same device. Notes it, with when it started, for `recordLane`. Empty when the queue is, or when
 * the round waits for a sign-in.
 */
export function pickGroup(lane: number, dir = QA_DIR(), now = Date.now()): Check[] {
  const folder = laneDir(lane, dir);
  if (!existsSync(folder) || signedOut(dir)) return [];
  const queue = queued(lane, dir);
  const group = queue.filter(check => check.device === queue[0]?.device).slice(0, GROUP_SIZE);
  write(join(folder, 'current.json'), { checks: group, started: now } satisfies Current);
  write(join(folder, 'queue.json'), queue.filter(check => !group.includes(check)));
  return group;
}

const normal = (text: string) => text.replace(/\s+/g, ' ').trim().toLowerCase();
/** A wait that ended without what it waited for is what the app showed: a fail, not a block. One that Claude Code cut off is the browser's. */
const appAnswer = ({ tool, text }: ToolError) => tool.endsWith('__browser_wait_for') && !text.startsWith('MCP server ');

/** The pack's verdict on a tester's answer for one check: what it saw, or why that is no result. `second`: the lane has a second user. */
export function judge(check: Check, answers: Answer[], errors: ToolError[], second: boolean): Seen | { retry: string } {
  const found = answers.filter(a => a.id === check.id && a.device === check.device);
  const [answer] = found;
  if (!answer) return { retry: 'The tester did not check it.' };
  if (found.length > 1) return { retry: 'The tester reported it more than once.' };
  const observed = answer.observed.trim();
  const seen = { id: check.id, device: check.device, looks: answer.looks.map(text => text.trim()).filter(Boolean) };
  if (answer.status !== 'blocked') {
    if (!observed) return { retry: `It was marked ${answer.status} without what the tester saw.` };
    const before = answer.status === 'fail' ? answer.done_before.trim() : '';
    return { ...seen, status: answer.status, observed: before ? `${observed} Done to the document before that: ${before}` : observed };
  }
  const evidence = normal(answer.evidence);
  const quoted = evidence.length >= 12 ? errors.filter(e => normal(e.text).includes(evidence)) : [];
  const proven = {
    '': false,
    tool: quoted.some(e => !appAnswer(e)),
    setup: evidence.length > 0,
    'no-second-user': !second,
    'no-such-file': evidence.length > 0,
  }[answer.blocked_by];
  if (proven) return { ...seen, status: 'blocked', observed: observed || answer.evidence };
  if (answer.blocked_by === 'no-second-user') return { retry: 'It was marked blocked for want of a second user, but there is one: the tools of `second_user`.' };
  if (quoted.length) return { retry: `It was marked blocked, but "${answer.evidence.slice(0, 200)}" is a wait that ended without what it waited for: that is what the app showed. Mark it fail with what you saw, or try again when a step of yours went wrong.` };
  return { retry: `It was marked blocked, but no error answer of the browser tool in that session reads "${answer.evidence.slice(0, 200)}". Blocked is only for what the tool answered with an error, a start the scenario could not get, a second user or a kind of file you do not have: try the scenario.` };
}

/** Whether another session may get past the block: a missing user or file stays missing. */
const mayPass = (check: Check, answers: Answer[]) => ['tool', 'setup'].includes(answers.find(a => a.id === check.id && a.device === check.device)?.blocked_by ?? '');
const during = (seen: Seen, stopped: string): Seen => ({ ...seen, observed: `${seen.observed} (Seen while the app, ${stopped}, stopped during the session.)` });

/** What becomes of a check after a session: its result, or the check again with why. */
function outcome(check: Check, answers: Answer[] | null, errors: ToolError[], second: boolean, stopped: string, filmed: boolean): Seen | Check {
  const verdict = answers ? judge(check, answers, errors, second) : { retry: 'The tester stopped without an answer.' };
  const seen = 'retry' in verdict ? null : verdict;
  const again = (note: string, kept = check.kept): Check => ({ ...check, attempt: check.attempt + 1, note, ...(kept && { kept }) });
  const last = check.attempt >= MAX_ATTEMPTS;
  // What a tester saw while an app was down may be the outage, or the change that brought it down.
  if (stopped && seen?.status !== 'pass') {
    const kept = seen?.status === 'fail' ? during(seen, stopped) : check.kept;
    if (!last) return again(`The app (${stopped}) stopped during that session and was started again: check it again.`, kept);
    if (kept) return kept;
  }
  if (seen?.status === 'fail') return seen;
  if (seen?.status === 'pass') return check.main && !filmed && !last ? again('It passed, but there is no video of it: go through it again and record it.', seen) : seen;
  if (seen && !last && mayPass(check, answers ?? [])) return again(`An earlier session was blocked: ${seen.observed}`);
  if (check.kept) return check.kept;
  if (seen) return seen;
  const why = 'retry' in verdict ? verdict.retry : '';
  return last ? { id: check.id, device: check.device, status: 'blocked', observed: `Not checked: after ${MAX_ATTEMPTS} sessions QA had no result it could take. The last: ${why}`, looks: [] } : again(why);
}

/**
 * Takes the answer of the lane's tester (null when it gave none: it failed or stopped) for the
 * group it had: keeps each result, and puts back each check that has none with the reason.
 * `stopped` names the apps that stopped during the session; `errorsSince` gives the error answers of
 * its tools, asked only for a block that quotes one.
 */
export function recordLane(lane: number, answer: { results: Answer[]; summary: string } | null, dir = QA_DIR(), stopped = '', errorsSince = (started: number) => toolErrors(lane, started)) {
  const folder = laneDir(lane, dir);
  const { checks, started } = inHand(lane, dir);
  if (!checks.length) return;
  const errors = answer?.results.some(each => each.status === 'blocked' && each.blocked_by === 'tool') ? errorsSince(started) : [];
  const second = hasSecondUser(lane, dir);
  const after = checks.map(check => outcome(check, answer?.results ?? null, errors, second, stopped, isRecorded(check, lane, dir)));
  const fresh = after.filter(each => 'status' in each).map((seen): Result => ({ ...seen, lane }));
  write(join(folder, 'results.json'), [...readResults(join(folder, 'results.json')), ...fresh]);
  write(join(folder, 'queue.json'), [...queued(lane, dir), ...after.filter(each => 'attempt' in each)]);
  write(join(folder, 'current.json'), { checks: [], started: 0 } satisfies Current);
  if (answer?.summary.trim()) appendFileSync(join(folder, 'summary.md'), `${answer.summary.trim()}\n\n`);
}

/** Whether the lane has a group picked and not yet recorded. */
export const groupInHand = (lane: number, dir = QA_DIR()) => inHand(lane, dir).checks.length > 0;

/** Puts every lane's group in hand back at the head of its queue: the run it was picked in is over, and its session does not count. */
export function putBack(dir = QA_DIR()) {
  for (let lane = 1; lane <= MAX_LANES; lane += 1) {
    if (!groupInHand(lane, dir)) continue;
    write(join(laneDir(lane, dir), 'queue.json'), [...inHand(lane, dir).checks, ...queued(lane, dir)]);
    write(join(laneDir(lane, dir), 'current.json'), { checks: [], started: 0 } satisfies Current);
  }
}

/** Whether the lane's accounts (written by start) include a second user. */
export const hasSecondUser = (lane: number, dir = QA_DIR()): boolean => read<string[]>(join(laneDir(lane, dir), 'accounts.json'), []).length === 2;

/** Ends every lane's work when the apps could not be started again: each check left stands as not checked, or as it was seen before, with why. */
export function abandonLanes(lanes: number, why: string, dir = QA_DIR()) {
  for (let lane = 1; lane <= lanes; lane += 1) {
    const folder = laneDir(lane, dir);
    if (!existsSync(folder)) continue;
    const left = [...inHand(lane, dir).checks, ...queued(lane, dir)].map(({ id, device, kept }): Result => ({ ...(kept ?? { id, device, status: 'blocked', observed: `Not checked: ${why}`, looks: [] }), lane }));
    write(join(folder, 'results.json'), [...readResults(join(folder, 'results.json')), ...left]);
    write(join(folder, 'queue.json'), []);
    write(join(folder, 'current.json'), { checks: [], started: 0 } satisfies Current);
  }
}

/**
 * Takes the answers of every lane's group in hand, `answerOf(lane)` (null when its tester gave
 * none), and makes the videos of the scenarios that passed, also those a cut-off run did not come
 * to. An app that stopped is started again before the next testers, and so are all of them once the
 * wave has lasted an hour; when they do not start, the lanes' work ends, and when the accounts
 * cannot sign in, it waits.
 */
export async function recordSessions(lanes: number, answerOf: (lane: number) => { results: Answer[]; summary: string } | null, dir = QA_DIR()) {
  const stopped = appsDown().join(', ');
  const numbers = Array.from({ length: Math.min(lanes, MAX_LANES) }, (_, i) => i + 1).filter(lane => groupInHand(lane, dir));
  for (const lane of numbers) recordLane(lane, answerOf(lane), dir, stopped);
  await finishVideos(laneResults(dir).results.filter(seen => seen.status === 'pass'), dir);
  if (lanesFinished(lanes, dir) || (!stopped && !waveOver(dir))) return;
  // Under the step's time: the seed takes up to 5 minutes, each app up to 5 more.
  const { error, signedOut: waits } = await restartApps(Date.now() + 25 * 60_000);
  if (waits) write(roundFile(dir), { checks: roundChecks(dir), finished: false, signed_out: error } satisfies Round);
  else if (error) abandonLanes(lanes, `the app${stopped ? ` (${stopped})` : ''} was started again during QA and did not start: ${error.slice(0, 1000)}`, dir);
  else startWave(dir);
}

/** Whether every lane's queue is empty, or waits for a sign-in. */
export const lanesFinished = (lanes: number, dir = QA_DIR()): boolean => Boolean(signedOut(dir)) || Array.from({ length: lanes }, (_, i) => queued(i + 1, dir)).every(queue => !queue.length);

const lanesOf = (dir: string) => Array.from({ length: MAX_LANES }, (_, i) => i + 1).filter(lane => existsSync(laneDir(lane, dir)));
/** What an earlier session saw of checks QA stopped before it came to them again. */
export const seenLeft = (dir = QA_DIR()): Result[] =>
  lanesOf(dir).flatMap(lane => [...inHand(lane, dir).checks, ...queued(lane, dir)].flatMap(({ kept }) => (kept ? [{ ...kept, looks: kept.looks ?? [], lane }] : [])));

/** The results every lane kept, and the testers' summaries. */
export function laneResults(dir = QA_DIR()): { results: Result[]; summary: string } {
  const folders = lanesOf(dir).map(lane => laneDir(lane, dir));
  return {
    results: folders.flatMap(folder => readResults(join(folder, 'results.json'))),
    summary: folders.map(folder => (existsSync(join(folder, 'summary.md')) ? readFileSync(join(folder, 'summary.md'), 'utf8').trim() : '')).filter(Boolean).join('\n\n'),
  };
}
