// After a loop group of a stage. A step that fails inside a loop fails the whole group in Archon
// 0.19: no further round runs, and nothing the loop would write when it ends is written. When the
// group failed, this says so as an open remark of the whole change, and a review loop (`key`, its
// state under loops/) is ended with its open findings as remarks, so the run goes on with what
// the loop left; so is `open`, a file a body step keeps with what is open while the loop runs.
// Anything else (completed, skipped) says nothing.
import { existsSync, readFileSync } from 'node:fs';
import { emit, input } from 'archon:script';
import { groupRun } from '../outcomes.ts';
import { addRemarks, WHOLE } from '../remarks.ts';
import { abandon } from '../review-loop.ts';
import { readLoop, writeLoop } from '../stage-loop.ts';

const run = groupRun(input('group'));
const failed = run?.state === 'failed';
if (failed) {
  const label = input('label');
  const steps = run.failed.map(n => `${n.node_id.split('.').at(-1)}${n.error ? ` (${n.error.slice(0, 300)})` : ''}`).join('; ') || 'a step';
  const open: string[] = [];
  const key = input('key');
  if (key) {
    const loop = readLoop(key);
    open.push(...abandon(loop, `stopped: ${steps} failed`));
    writeLoop(key, loop);
  }
  const file = input('open');
  if (file && existsSync(file)) open.push(...readFileSync(file, 'utf8').split('\n').filter(Boolean));
  addRemarks(WHOLE, [`${label} stopped: ${steps} failed, so what it had not settled stays as it was.`, ...open.map(r => `${label}: ${r}`)]);
}
emit({ failed });
