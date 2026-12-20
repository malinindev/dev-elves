// Replays every test the blind QA tester recorded, once, without a model, on the code the fixes and
// their review left: the proof the pull requests carry. Scenarios marked as an acceptance
// criterion's main path are recorded on video (`qa/<ID>.webm`, `qa/<ID>-mobile.webm` on the
// phone), which delivery attaches; any test that fails leaves a screenshot (`qa/<ID>.png`) and
// becomes an open remark.
import { execFileSync } from 'node:child_process';
import { copyFileSync, existsSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { emit } from 'archon:script';
import { QA_DIR } from '../../.shared/qa-app.ts';
import { type Recorded, replay, RESULTS_FILE } from '../../.shared/qa-replay.ts';
import { addRemarks, WHOLE } from '../../.shared/remarks.ts';

const dir = QA_DIR();
const recorded = existsSync(RESULTS_FILE()) ? (JSON.parse(readFileSync(RESULTS_FILE(), 'utf8')) as Recorded[]) : [];
const scenarios = existsSync(join(dir, 'scenarios.json')) ? (JSON.parse(readFileSync(join(dir, 'scenarios.json'), 'utf8')) as { id: string; main: boolean }[]) : [];
const main = new Set(scenarios.filter(s => s.main).map(s => s.id));

// Each replay's evidence stands alone.
for (const file of existsSync(dir) ? readdirSync(dir) : []) if (/\.(webm|png)$/.test(file)) rmSync(join(dir, file));
rmSync(join(dir, 'tested-tree'), { force: true });

const { replayed, error } = await replay(recorded, main);
const name = (r: Recorded, ext: string) => `${r.id}${r.device === 'desktop' ? '' : `-${r.device}`}.${ext}`;
for (const r of replayed) {
  if (r.video && main.has(r.id) && existsSync(r.video)) copyFileSync(r.video, join(dir, name(r, 'webm')));
  if (!r.passed && r.screenshot && existsSync(r.screenshot)) copyFileSync(r.screenshot, join(dir, name(r, 'png')));
}
// The code this replay tested: delivery attaches its videos only to that code.
if (replayed.length) writeFileSync(join(dir, 'tested-tree'), execFileSync('git', ['rev-parse', 'HEAD^{tree}'], { encoding: 'utf8' }).trim());

const failed = replayed.filter(r => !r.passed);
const unrecorded = recorded.filter(r => r.status !== 'blocked' && !r.test);
addRemarks(WHOLE, [
  ...(error ? [`The replay of blind QA's recorded tests did not complete: ${error.slice(0, 1500)}`] : []),
  ...failed.map(r => `Blind QA: the recorded test of scenario ${r.id} (${r.device}) fails on the final code: ${r.error.split('\n')[0]}${existsSync(join(dir, name(r, 'png'))) ? ` (screenshot qa/${name(r, 'png')})` : ''}`),
  ...unrecorded.map(r => `Blind QA: scenario ${r.id} (${r.device}) has no recorded test, so the final code was not checked against it.`),
]);
const lines = replayed.map(r => `- ${r.id} (${r.device}): ${r.passed ? 'passes' : `FAILS: ${r.error.split('\n')[0]}`}${main.has(r.id) && r.passed ? ` (video qa/${name(r, 'webm')})` : ''}`);
writeFileSync(join(dir, 'replay.md'), `# Replay of the recorded tests on the final code\n\n${error ? `${error}\n\n` : ''}${lines.join('\n') || 'No recorded test.'}\n`);
emit({ ran: replayed.length > 0, passed: replayed.length > 0 && failed.length === 0 && !error, failed: failed.length });
