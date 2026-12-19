// State of the build loop: the plan's units one at a time, a commit each, and once a pull request's
// units are all done, the revmux "fix until clean" loop over that pull request's diff, before the
// next pull request's units start. A file in the run's artifacts, written atomically. Each
// iteration gets a token at `pick`; `record` applies an iteration once, so a replayed iteration
// never counts twice.
import { execFileSync, spawnSync } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { WHOLE } from './remarks.ts';
import type { Loop } from './review-loop.ts';

export type Unit = {
  id: string;
  title: string;
  depends_on: string[];
  status: 'pending' | 'done';
  start_sha: string | null;
  // Attempts whose project checks failed, and independent decisions taken for a stuck implementer.
  attempts: number;
  consults: number;
  mode: 'implement' | 'retry';
  // What the next attempt works from: the failed checks' log, and a decision or a person's note.
  findings: string;
  guidance: string;
};
// A commit of this run that fixes what an earlier commit (`into`) broke: the final check moves it
// to the end of the pull request that holds `into`, so each pull request of a stack passes alone.
export type Move = { commit: string; into: string };
// `loops`: the review loop of each pull request, by its place in the stack, once its first unit
// started. `last_done`: the unit done last. `moves`: those not placed yet.
export type State = { units: Unit[]; loops: (Loop | null)[]; token: string; applied: string[]; last_done?: string; moves?: Move[] };

// Attempts a unit gets while its checks fail, and decisions it gets when its implementer is stuck.
// Past them the unit counts as done with an open remark: the pull request's review loop and CI
// see the rest, and the run goes on.
export const MAX_ATTEMPTS = 3;
export const MAX_CONSULTS = 2;

const artifacts = () => process.env.ARTIFACTS_DIR ?? '';
const file = () => join(artifacts(), 'build', 'state.json');

/** A unit's fields before its first attempt. */
export const unitStart = (): Omit<Unit, 'id' | 'title' | 'depends_on' | 'status'> => ({
  start_sha: null, attempts: 0, consults: 0, mode: 'implement', findings: '', guidance: '',
});

export const exists = () => existsSync(file());

type Stored = Omit<State, 'loops' | 'units'> & { loops?: (Loop | null)[]; units: (Omit<Unit, 'status'> & { status: string })[] };

/**
 * The state. One that a pack before 0.10.0 wrote has no pull request loops: it reviewed every unit
 * on its own, so a pull request whose units were all done then counts as reviewed, and a unit it
 * left blocked is pending again.
 */
export function read(): State {
  const stored = JSON.parse(readFileSync(file(), 'utf8')) as Stored;
  const units = stored.units.map(u => ({ ...unitStart(), ...u, status: u.status === 'done' ? 'done' : 'pending' }) as Unit);
  const keep = ({ id, title, depends_on, status, start_sha, attempts, consults, mode, findings, guidance }: Unit): Unit => ({
    id, title, depends_on, status, start_sha, attempts, consults, mode: mode === 'retry' ? 'retry' : 'implement', findings, guidance,
  });
  const state: State = { units: units.map(keep), loops: stored.loops ?? [], token: stored.token, applied: stored.applied, last_done: stored.last_done, moves: stored.moves };
  if (!stored.loops) {
    pullRequests(state).forEach((pr, index) => {
      if (pr.units.every(u => u.status === 'done')) state.loops[index] = reviewed(pr.scope);
    });
  }
  return state;
}
/** A loop that an earlier pack's per-unit reviews stand for. */
const reviewed = (scope: string): Loop => ({
  key: '', scope, start: '', goal: '', phase: 'done', round: 0, report: '', list: '', previous: '', code: null,
  profile: 'final', confirming: false, checks: '', before: '', fix_failures: 0, note: '',
});

const replace = (path: string, text: string) => {
  writeFileSync(`${path}.tmp`, text);
  renameSync(`${path}.tmp`, path);
};
export function write(state: State) {
  mkdirSync(join(artifacts(), 'build'), { recursive: true });
  replace(file(), JSON.stringify(state, null, 2));
}
export const head = () => execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
/** Undoes a step's work back to `commit`: its commits, its changes and the files it created (ignored ones stay). */
export function discardTo(commit: string) {
  execFileSync('git', ['reset', '--quiet', '--hard', commit]);
  execFileSync('git', ['clean', '--quiet', '-fd']);
}

/**
 * Adds moves to the pending ones, by full commit where a ref resolves in the checkout; a later
 * move of the same commit replaces the earlier one.
 */
export function addMoves(state: { moves?: Move[] }, moves: Move[]) {
  if (!moves.length) return;
  const full = (ref: string) => spawnSync('git', ['rev-parse', '--verify', '--quiet', `${ref}^{commit}`], { encoding: 'utf8' }).stdout.trim() || ref;
  const resolved = moves.map(m => ({ commit: full(m.commit), into: full(m.into) }));
  const added = new Set(resolved.map(m => m.commit));
  state.moves = [...(state.moves ?? []).filter(m => !added.has(m.commit)), ...resolved];
}

// The pull requests of a stack, bottom first, each the units it ships; empty for one pull request.
export type Slice = { name: string; units: string[] };
export const slices = (): Slice[] => {
  const path = join(artifacts(), 'plan', 'slices.json');
  return existsSync(path) ? (JSON.parse(readFileSync(path, 'utf8')) as Slice[]) : [];
};

/**
 * The pull requests the build reviews, bottom first: a stack's slices, or one pull request of all
 * units. A unit no slice names joins the last one. `scope` names whose remarks a loop leaves.
 */
export function pullRequests(state: State): { scope: string; units: Unit[] }[] {
  const all = slices();
  if (all.length < 2) return [{ scope: WHOLE, units: state.units }];
  const named = new Set(all.flatMap(s => s.units));
  return all.map((slice, index) => ({
    scope: slice.name,
    units: state.units.filter(u => slice.units.includes(u.id) || (index === all.length - 1 && !named.has(u.id))),
  }));
}

/**
 * The next unit whose dependencies are done, from the lowest pull request: a unit already started
 * first, so a continued run goes on where it stopped. When dependencies form a cycle, the first
 * pending unit, so the build never waits on itself.
 */
export function nextUnit(state: State): Unit | undefined {
  const done = new Set(state.units.filter(u => u.status === 'done').map(u => u.id));
  const known = new Set(state.units.map(u => u.id));
  const order = pullRequests(state).flatMap(pr => pr.units);
  const pending = order.filter(u => u.status === 'pending');
  const ready = pending.filter(u => u.depends_on.every(d => done.has(d) || !known.has(d)));
  return ready.find(u => u.start_sha) ?? ready[0] ?? pending[0];
}

/** Records a requirement change decided during implementation, in the plan and in the report. */
export function amendSpec(unitId: string, amendment: string) {
  appendFileSync(join(artifacts(), 'doc.md'), `\n\n## Changes during implementation\n\n- ${unitId}: ${amendment} (changed at implementation: decided with an independent reviewer)\n`);
  appendFileSync(join(artifacts(), 'deviations.md'), `- ${unitId}: ${amendment}\n`);
}
