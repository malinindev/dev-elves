// The state of the plan's "fix until clean" loop, in loops/plan.json: the pull requests' loops are
// in the run's journal instead.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { addRemarks, WHOLE } from './remarks.ts';
import { type Loop, startLoop } from './review-loop.ts';

const file = () => join(process.env.ARTIFACTS_DIR ?? '', 'loops', 'plan.json');
export const readLoop = (): Loop => (existsSync(file()) ? (JSON.parse(readFileSync(file(), 'utf8')) as Loop) : startLoop('plan', '', ''));

/** What the plan's last review found and nobody answered in the plan, for the author of the code. */
export const OPEN_FINDINGS = () => join(process.env.ARTIFACTS_DIR ?? '', 'plan', 'open-findings.md');

/** Hands the author the critical and major findings the plan was not fixed for, whole. */
function handOver(loop: Loop) {
  const reports = [loop.unanswered ?? '', loop.list === loop.answered ? '' : loop.list].filter(Boolean).map(list => list.replace(/\.json$/, '.md'));
  const sections = reports.filter(existsSync).flatMap(report => readFileSync(report, 'utf8').split(/^(?=### (?:CRITICAL|MAJOR|MINOR|QUESTION) \S+: )/m));
  const open = sections.filter(section => /^### (CRITICAL|MAJOR) /.test(section));
  if (!open.length) return;
  mkdirSync(dirname(OPEN_FINDINGS()), { recursive: true });
  writeFileSync(OPEN_FINDINGS(), open.join('\n'));
}

/** Keeps the loop; once it is over, what it leaves open goes to the author and to the open remarks of the whole change. */
export function writeLoop(loop: Loop, remarks: string[]) {
  mkdirSync(join(process.env.ARTIFACTS_DIR ?? '', 'loops'), { recursive: true });
  writeFileSync(file(), JSON.stringify(loop, null, 2));
  if (loop.phase !== 'done') return;
  handOver(loop);
  addRemarks(WHOLE, remarks.map(r => `Plan review: ${r}`));
}
