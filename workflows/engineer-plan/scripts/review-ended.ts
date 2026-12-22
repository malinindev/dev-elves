// After the plan's review loop. A step that fails inside a loop fails the whole loop in Archon 0.19:
// no further round runs, and nothing the loop would write when it ends is written. The plan then
// goes on as it is, and this leaves what the loop had not settled as open remarks.
import { emit } from 'archon:script';
import { groupRun } from '../../.shared/outcomes.ts';
import { readLoop, writeLoop } from '../../.shared/plan-loop.ts';
import { endLoop } from '../../.shared/review-loop.ts';

const run = groupRun('review');
const failed = run?.state === 'failed';
if (failed) {
  const steps = run.failed.map(n => `${n.node_id.split('.').at(-1)}${n.error ? ` (${n.error.slice(0, 300)})` : ''}`).join('; ') || 'a step';
  const loop = readLoop();
  writeLoop(loop, endLoop(loop, `stopped: ${steps} failed`, `It stopped, because ${steps} failed, with these findings open:`));
}
emit({ failed });
