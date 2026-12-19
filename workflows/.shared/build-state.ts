// State of the build loop: one unit at a time, implemented, checked and reviewed before the next
// one starts. A file in the run's artifacts, written atomically. Each iteration gets a token at
// `pick`; `record` applies an iteration once, so a replayed iteration never counts twice.
import { execFileSync, spawnSync } from 'node:child_process';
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
// A commit of this run that fixes what an earlier commit (`into`) broke: the final check moves it
// to the end of the pull request that holds `into`, so each pull request of a stack passes alone.
export type Move = { commit: string; into: string };
// `last_done`: the unit done last, which a continued run reopens after the final checks; a stack
// builds its pull requests in order, so it need not be the plan's last unit. `moves`: those not
// placed yet.
export type State = { units: Unit[]; blocked: string; token: string; applied: string[]; carried: Carried[]; last_done?: string; moves?: Move[] };

// Independent decisions a unit gets in all, a guard against a loop: each decision reads the unit's
// history and stops it when an earlier decision was followed and the same problem stayed.
export const MAX_CONSULTS = 4;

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

/**
 * Adds moves to the pending ones, by full commit where a ref resolves in the checkout; a later
 * move of the same commit replaces the earlier one.
 */
export function addMoves(state: State, moves: Move[]) {
  if (!moves.length) return;
  const full = (ref: string) => spawnSync('git', ['rev-parse', '--verify', '--quiet', `${ref}^{commit}`], { encoding: 'utf8' }).stdout.trim() || ref;
  const resolved = moves.map(m => ({ commit: full(m.commit), into: full(m.into) }));
  const added = new Set(resolved.map(m => m.commit));
  state.moves = [...(state.moves ?? []).filter(m => !added.has(m.commit)), ...resolved];
}

// The pull requests of a stack, bottom first, each the units it ships; empty for one pull request.
export type Slice = { name: string; units: string[] };
export const slices = (): Slice[] => {
  const path = join(artifacts, 'plan', 'slices.json');
  return existsSync(path) ? (JSON.parse(readFileSync(path, 'utf8')) as Slice[]) : [];
};
const sliceOf = (all: Slice[], id: string) => all.findIndex(slice => slice.units.includes(id));

/**
 * The next unit whose dependencies are done: a unit already started first, so a continued run
 * goes on where it stopped, then from the lowest slice: a stack's pull requests get their units
 * in order.
 */
export function nextUnit(state: State): Unit | undefined {
  const known = new Set(state.units.map(u => u.id));
  const done = new Set(state.units.filter(u => u.status === 'done').map(u => u.id));
  const ready = state.units.filter(u => u.status === 'pending' && u.depends_on.every(d => done.has(d) || !known.has(d)));
  const all = slices();
  const rank = (u: Unit) => (u.start_sha ? -2 : sliceOf(all, u.id));
  // Stable: units of one slice keep the plan's order.
  return ready.sort((a, b) => rank(a) - rank(b))[0];
}

/**
 * Whether the unit ends a pull request of the stack that is not the last one: every other unit of
 * its slice and of the slices below is done, and units are left above it. The last pull request's
 * end is the final check's.
 */
export function endsPullRequest(state: State, unit: Unit): boolean {
  const all = slices();
  const index = sliceOf(all, unit.id);
  if (all.length < 2 || index < 0) return false;
  const below = new Set(all.slice(0, index + 1).flatMap(slice => slice.units));
  const others = state.units.filter(u => u.id !== unit.id);
  return others.every(u => !below.has(u.id) || u.status === 'done') && others.some(u => !below.has(u.id) && u.status !== 'done');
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
