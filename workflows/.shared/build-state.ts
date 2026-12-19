// State of the build loop: one unit at a time, implemented, checked and reviewed before the next
// one starts. A file in the run's artifacts, written atomically. Each iteration gets a token at
// `pick`; `record` applies an iteration once, so a replayed iteration never counts twice.
import { execFileSync } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export type Unit = {
  id: string;
  title: string;
  depends_on: string[];
  status: 'pending' | 'done' | 'blocked';
  start_sha: string | null;
  rounds: number;
  checks: number;
  // Independent decisions spent on the unit: for a stuck implementer, or when its rounds ran out.
  consults: number;
  mode: 'implement' | 'fix' | 'retry' | 'consult';
  // Why the project's checks failed, for the next fix; empty once they pass.
  findings: string;
  guidance: string;
  // The review: the commit it last reviewed (null until a review completes; the first one is a
  // full revmux review, the later ones check the fix since), the report the fix works from, and
  // the serious findings by ID that the check of the fix must settle.
  reviewed_sha: string | null;
  review: string;
  serious: { id: string; title: string; file?: string }[];
  // Reviews in a row that could not complete: a reviewer or the review tool failed. Such a review
  // costs no review round; past the limit the unit stops with that reason.
  review_failures: number;
};
// A serious finding about documentation only, taken out of its unit: later units do not depend on
// it, and the final check, which reviews the documents of the whole change, gets the list.
export type Carried = { unit: string; id: string; title: string; file: string; report: string };
export type State = { units: Unit[]; blocked: string; token: string; applied: string[]; carried: Carried[] };

// Independent decisions a unit gets in all; past them, a stuck unit stops for a person.
export const MAX_CONSULTS = 2;

const artifacts = process.env.ARTIFACTS_DIR ?? '';
const file = join(artifacts, 'build', 'state.json');

/** A unit's fields before its first round. A state an earlier pack version wrote lacks the later ones. */
export const unitStart = (): Omit<Unit, 'id' | 'title' | 'depends_on' | 'status'> => ({
  start_sha: null, rounds: 0, checks: 0, consults: 0, mode: 'implement', findings: '', guidance: '',
  reviewed_sha: null, review: '', serious: [], review_failures: 0,
});

export const exists = () => existsSync(file);
export function read(): State {
  // A state an earlier pack version wrote lacks the fields added since.
  const state = JSON.parse(readFileSync(file, 'utf8')) as Omit<State, 'carried'> & Partial<State>;
  return { ...state, carried: state.carried ?? [], units: state.units.map(unit => ({ ...unitStart(), ...unit })) };
}
const replace = (path: string, text: string) => {
  writeFileSync(`${path}.tmp`, text);
  renameSync(`${path}.tmp`, path);
};
export function write(state: State) {
  mkdirSync(join(artifacts, 'build'), { recursive: true });
  // The final check's code review reads the carried findings from here. Written before the state:
  // an iteration the state does not have yet is applied again, and the list is written with it.
  const carried = state.carried.map(f => `### ${f.id} (${f.unit}): ${f.title}\n\n- Where: ${f.file}\n- Report: ${f.report}\n`);
  replace(join(artifacts, 'build', 'carried.md'), carried.length ? carried.join('\n') : 'No findings carried from the build.\n');
  replace(file, JSON.stringify(state, null, 2));
}
export const head = () => execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();

export function nextUnit(state: State): Unit | undefined {
  const known = new Set(state.units.map(u => u.id));
  const done = new Set(state.units.filter(u => u.status === 'done').map(u => u.id));
  return state.units.find(u => u.status === 'pending' && u.depends_on.every(d => done.has(d) || !known.has(d)));
}

export function summary(state: State) {
  const done = state.units.filter(u => u.status === 'done').length;
  return { finished: Boolean(state.blocked) || done === state.units.length, blocked: state.blocked, done, total: state.units.length };
}

/** Records a requirement change decided during implementation, in the plan and in the report. */
export function amendSpec(unitId: string, amendment: string) {
  appendFileSync(join(artifacts, 'doc.md'), `\n\n## Changes during implementation\n\n- ${unitId}: ${amendment} (changed at implementation: decided with an independent reviewer)\n`);
  appendFileSync(join(artifacts, 'deviations.md'), `- ${unitId}: ${amendment}\n`);
}
