// The videos of the plan's main scenarios. The tester records each into the file it is told, and the
// time it spent thinking between its actions, when nothing moves on the page, is cut out here.
import { spawn } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, renameSync, rmSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { keyOf } from './journal.ts';
import { laneDir, QA_DIR } from './qa-app.ts';

type Named = { id: string; device: string };

/** The finished video of a scenario. */
export const videoOf = (scenario: Named, dir = QA_DIR()) => join(dir, 'videos', `${keyOf(scenario).replace('@', '-')}.webm`);
/** The video as its tester records it, in the lane's folder. */
export const rawVideo = (scenario: Named, lane: number, dir = QA_DIR()) => join(laneDir(lane, dir), 'raw', `${keyOf(scenario).replace('@', '-')}.webm`);

/** Frames that repeat the one before are dropped, but for the first 30 of a stretch: a little over a second of it stays. */
const CUT = 'mpdecimate=hi=64*6:lo=64*2:frac=0:keep=30,setpts=N/25/TB';

/** Cuts the pauses out of a recording into `out`; a recording ffmpeg cannot cut is kept whole. */
async function cut(raw: string, out: string): Promise<void> {
  mkdirSync(dirname(out), { recursive: true });
  const ffmpeg = Bun.which('ffmpeg');
  const args = ['-loglevel', 'error', '-y', '-i', raw, '-vf', CUT, '-r', '25', '-c:v', 'libvpx-vp9', '-deadline', 'realtime', '-cpu-used', '5', '-row-mt', '1', '-crf', '36', '-b:v', '0', out];
  const failed = !ffmpeg ? 'ffmpeg is not installed: run toolchain/setup.sh' : await new Promise<string>(resolve => {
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
export const isRecorded = (scenario: Named, lane: number, dir = QA_DIR()) => (statSync(rawVideo(scenario, lane, dir), { throwIfNoEntry: false })?.size ?? 0) > 0;
/** Makes the finished video of each of these scenarios its lane recorded and that has none yet; one is there only whole. */
export async function finishVideos(scenarios: (Named & { lane: number })[], dir = QA_DIR()) {
  await Promise.all(scenarios.filter(s => isRecorded(s, s.lane, dir) && !existsSync(videoOf(s, dir))).map(async s => {
    const [made, half] = [videoOf(s, dir), videoOf(s, dir).replace(/webm$/, 'half.webm')];
    await cut(rawVideo(s, s.lane, dir), half);
    renameSync(half, made);
  }));
}
export const dropVideo = (scenario: Named, dir = QA_DIR()) => rmSync(videoOf(scenario, dir), { force: true });
