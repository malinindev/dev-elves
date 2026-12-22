// The state of the plan's "fix until clean" loop, in loops/plan.json: the pull requests' loops are
// in the run's journal instead.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { addRemarks, WHOLE } from './remarks.ts';
import { type Loop, startLoop } from './review-loop.ts';

const file = () => join(process.env.ARTIFACTS_DIR ?? '', 'loops', 'plan.json');
export const readLoop = (): Loop => (existsSync(file()) ? (JSON.parse(readFileSync(file(), 'utf8')) as Loop) : startLoop('plan', '', ''));

/** Keeps the loop; once it is over, what it leaves open becomes open remarks of the whole change. */
export function writeLoop(loop: Loop, remarks: string[]) {
  mkdirSync(join(process.env.ARTIFACTS_DIR ?? '', 'loops'), { recursive: true });
  writeFileSync(file(), JSON.stringify(loop, null, 2));
  if (loop.phase === 'done') addRemarks(WHOLE, remarks.map(r => `Plan review: ${r}`));
}
