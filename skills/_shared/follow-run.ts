#!/usr/bin/env bun
// Follows a run until it needs the agent, without a call of the model:
//
//   bun follow-run.ts <run-id> [<progress lines passed on so far>]
//
// It ends when a part of Engineering's work is over (the new lines of progress.md under PROGRESS), and
// when the run finished, waits for an answer or needs attention (the JSON of `archon workflow wait`).
// A pause on a model's usage limit it sees through itself: Archon goes on after one only where its server
// or its wake job runs, and the agent's own session may be out of the same limit.
import { spawnSync } from 'node:child_process';
import { paced } from '../../workflows/.shared/pace.ts';

const [id = '', told = '0'] = process.argv.slice(2);
if (!id || id.startsWith('-')) {
  console.error('usage: bun follow-run.ts <run-id> [<progress lines passed on so far>]');
  process.exit(1);
}
const LOOK = paced('EW_POLL_MS', 60_000);
const TRIES = 5;
const archon = (...args: string[]) => spawnSync('archon', ['workflow', ...args], { encoding: 'utf8' });

let seen = Number(told);
let reset = '';
let tries = 0;
for (;;) {
  const waited = archon('wait', id, '--json', '--timeout', String(Math.ceil(LOOK / 1000)));
  const progress = archon('artifacts', id, 'progress.md');
  const news = progress.status === 0 ? progress.stdout.split('\n').filter(Boolean).slice(seen) : [];
  if (news.length) console.log(['PROGRESS', ...news].join('\n'));
  seen += news.length;

  const { attention } = (waited.status === 0 ? JSON.parse(waited.stdout) : {}) as { attention?: { kind: string; resumeAt?: string } };
  if (attention?.kind !== 'usage_limit' || !attention.resumeAt) {
    // 3: the time is up and the run works on.
    if (waited.status === 3 && !news.length) continue;
    if (waited.status !== 3) console.log((waited.stdout || waited.stderr).trim());
    process.exit(waited.status === 3 ? 0 : (waited.status ?? 1));
  }

  if (attention.resumeAt !== reset) {
    [reset, tries] = [attention.resumeAt, 0];
    console.log(`USAGE LIMIT until ${reset}`);
  }
  // Short sleeps: a laptop that was closed counts them wrong, and somebody may set the run going earlier.
  const left = Date.parse(reset) - Date.now();
  if (left > 0) {
    Bun.sleepSync(Math.min(left, LOOK));
    continue;
  }
  if (tries === TRIES) {
    console.log(waited.stdout.trim());
    process.exit(1);
  }
  // Refused when Archon's server went on with it first, or while the process that paused it still ends.
  const resumed = archon('resume', '--run', id);
  console.log(resumed.status === 0 ? 'RESUMED' : (resumed.stderr || resumed.stdout).trim());
  if (tries++) Bun.sleepSync(LOOK);
}
