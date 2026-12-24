// The videos of the plan's main scenarios. The tester says when one starts and ends; qa-tool-guard
// names the file and writes down when each of its actions ran, and the time the tester spent
// thinking between them is cut out here.
import { spawn } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { keyOf } from './journal.ts';
import { laneDir, QA_DIR } from './qa-app.ts';

type Named = { id: string; device: string };
/** One action of the tester's, by the clock, in ms. */
export type Call = { from: number; to: number };

/** The finished video of a scenario. */
export const videoOf = (scenario: Named, dir = QA_DIR()) => join(dir, 'videos', `${keyOf(scenario).replace('@', '-')}.webm`);
/** The video as it was recorded in a lane's folder, and the actions seen in it, a JSON line each. */
export const rawVideo = (scenario: Named, laneFolder: string) => join(laneFolder, 'raw', `${keyOf(scenario).replace('@', '-')}.webm`);
export const callsFile = (raw: string) => raw.replace(/webm$/, 'calls.jsonl');

/** What is kept around an action, in seconds: the page as it was, and what the action brought. */
const BEFORE_S = 0.3;
const AFTER_S = 1.2;
/** The parts of the video worth seeing, in seconds from its start; actions close together make one part. */
export function parts(calls: Call[], start: number): [number, number][] {
  return calls.filter(call => call.to > start).reduce<[number, number][]>((all, { from, to }) => {
    const [begin, end] = [Math.max(0, (from - start) / 1000 - BEFORE_S), (to - start) / 1000 + AFTER_S];
    const last = all.at(-1);
    if (last && begin <= last[1]) last[1] = Math.max(last[1], end);
    else all.push([begin, end]);
    return all;
  }, []);
}

/** Cuts the pauses out of a recording into `out`; a recording ffmpeg cannot cut is kept whole. */
async function cut(raw: string, out: string): Promise<void> {
  const [first, ...calls] = readFileSync(callsFile(raw), 'utf8').split('\n').filter(Boolean).map(line => JSON.parse(line) as Call);
  const kept = parts(calls, first?.to ?? 0);
  const ffmpeg = Bun.which('ffmpeg');
  mkdirSync(dirname(out), { recursive: true });
  const select = kept.map(([from, to]) => `between(t,${from.toFixed(2)},${to.toFixed(2)})`).join('+');
  const args = ['-loglevel', 'error', '-y', '-i', raw, '-vf', `select='${select}',setpts=N/25/TB`, '-r', '25', '-c:v', 'libvpx-vp9', '-deadline', 'realtime', '-cpu-used', '5', '-row-mt', '1', '-crf', '36', '-b:v', '0', out];
  const failed = !ffmpeg ? 'ffmpeg is not installed: run toolchain/setup.sh' : !kept.length ? 'no action was recorded in it' : await new Promise<string>(resolve => {
    const child = spawn(ffmpeg, args, { stdio: ['ignore', 'ignore', 'pipe'], timeout: 5 * 60_000 });
    let said = '';
    child.stderr.on('data', chunk => (said += chunk));
    child.on('error', error => resolve(error.message));
    child.on('close', code => resolve(code === 0 ? '' : said.slice(-500) || `ffmpeg ended with ${code}`));
  });
  if (!failed) return;
  console.error(`Warning, not an error: the pauses of ${raw} are not cut out: ${failed}`);
  copyFileSync(raw, out);
}

/** Whether the tester recorded this scenario in its lane. */
export const isRecorded = (scenario: Named, lane: number, dir = QA_DIR()) => {
  const raw = rawVideo(scenario, laneDir(lane, dir));
  return existsSync(raw) && existsSync(callsFile(raw));
};
/** Makes the finished video of each of these scenarios its lane recorded and that has none yet; one is there only whole. */
export async function finishVideos(scenarios: (Named & { lane: number })[], dir = QA_DIR()) {
  await Promise.all(scenarios.filter(s => isRecorded(s, s.lane, dir) && !existsSync(videoOf(s, dir))).map(async s => {
    const [made, half] = [videoOf(s, dir), videoOf(s, dir).replace(/webm$/, 'half.webm')];
    await cut(rawVideo(s, laneDir(s.lane, dir)), half);
    renameSync(half, made);
  }));
}
export const dropVideo = (scenario: Named, dir = QA_DIR()) => rmSync(videoOf(scenario, dir), { force: true });
