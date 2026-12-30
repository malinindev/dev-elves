// The run's progress file, `$ARTIFACTS_DIR/journal.json`: the pull requests and their units, what
// their reviews, QA and the requirements check found, every counter, and the step under way,
// written before that step starts. Scripts alone write it: an agent reports what it did, and what
// passed is what a check says. After a crash git and GitHub are the truth, and the step under way
// is done again.
//
// A run may go on from the journal of an earlier version of the pack (take-over.ts): a field added
// here gets its first value in START, and `current` fills in what an older journal lacks and drops
// the steps this version no longer has. Whoever takes a journal from another run reads it through it.
import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Refs } from './git-stack.ts';

/** `left`: given up before it was done. */
export type Unit = { id: string; title: string; done: boolean; left: boolean };
export type Pr = {
  name: string;
  title: string;
  branch: string;
  units: Unit[];
  /** building: units are left; review: its author has it reviewed until clean; done. */
  status: 'building' | 'review' | 'done';
  /** The commit its review ended on: what a later pull request's work changed in it since is named in that one's review. */
  reviewed: string;
  /** How its review ended, for the report; '' before that. */
  review: string;
};
export type Scenario = {
  id: string;
  device: string;
  title: string;
  /** It shows the new behaviour on the way a user normally takes: its video goes into the pull request. */
  main: boolean;
  /** The place of that video in the pull request, from 1; a journal from before 0.19.0 has none. */
  place?: number;
  units: string[];
  /** blocked: not checked; unproven: failed, and could not be checked again. */
  status: 'pending' | 'pass' | 'fail' | 'blocked' | 'unconfirmed' | 'unproven';
  observed: string;
};
/**
 * What a tester saw wrong with a window on the way through a scenario. open: the author has not
 * answered it; changed: the author changed it, and no tester has looked again yet; fixed: one has;
 * older: it was there before this change; left: not fixed, with why.
 */
export type Look = { id: string; scenario: string; text: string; status: 'open' | 'changed' | 'fixed' | 'older' | 'left'; why: string };
export type Requirement = { status: 'met' | 'not-met' | 'unclear' | 'unconfirmed'; evidence: string };
/** A red check: `pr` is the number on GitHub, `at` the place in the stack. */
export type Red = { name: string; pr: number; at: number; url: string };

/** Work already decided, in order; the build has none and goes by the pull requests' statuses. */
export type Todo =
  /** null checks everything; a list, only that. */
  | { kind: 'validate'; scenarios: string[] | null; requirements: string[] | null }
  | { kind: 'fix-validation' }
  | { kind: 'publish' }
  | { kind: 'watch' }
  | { kind: 'fix-delivery'; only_ci: boolean };

export type Step = {
  kind: 'unit' | 'review' | 'fix-validation' | 'publish' | 'fix-delivery' | 'consult' | 'validate' | 'watch' | 'ask' | 'finish';
  attempt: number;
  consulted: boolean;
  /** What went wrong with the attempt before; of `ask`, what to sign in to. */
  note: string;
  /** The independent decision to follow. */
  decision?: string;
  /** The branches when the step first started. */
  before?: Refs;
  pr?: number;
  unit?: string;
  scenarios?: string[];
  requirements?: string[] | null;
  only_ci?: boolean;
  /** For `consult` and `ask`: the step that is stuck, and goes on with the decision or the answer. */
  stuck?: Step;
};

export type Journal = {
  base: string;
  /** No planning step, no QA and no requirements check: one author on a stronger model plans the task briefly and does it. */
  lite: boolean;
  started: number;
  /** When the run asks whether to go on. */
  deadline: number;
  stage: 'build' | 'validate' | 'publish' | 'finished';
  prs: Pr[];
  todo: Todo[];
  /** The step under way: recorded before it starts, cleared once its result is applied. */
  step: Step | null;
  /** Counts the steps, so a result is applied once. */
  number: number;
  applied: number;
  scenarios: Scenario[];
  looks: Look[];
  /** The requirements of the plan: each needs a verdict. */
  requirement_ids: string[];
  requirements: Record<string, Requirement>;
  requirements_checked: boolean;
  fix_rounds: number;
  pushes: number;
  /** Pull requests seen open on GitHub with the local code, from the bottom. */
  open: number;
  /** In publication QA's bug gets one fix per round of delivery fixes. */
  delivery_bug_fixed: boolean;
  reruns: number;
  red: Red[];
  /** Red checks of the last push that fail on the base branch too; a new push is judged anew. */
  not_ours: Red[];
  /** The names of all checks ever found so. */
  known_red: string[];
  /** What the last watch could not learn of CI. */
  ci_unsure: string[];
  comments_left: number;
  /** Fixes pushed after the bots stopped being listened to. */
  unreviewed: string[];
  stopped: boolean;
  /** The next step's author did not write what is there: the run goes on from an earlier one. */
  new_author: boolean;
  /** Pull requests published, bottom first: all, or those ready when a person stopped the run. */
  publish_count: number;
  /** failed: a lite run given up before its first pull request. */
  outcome: '' | 'published' | 'not-published' | 'stopped' | 'failed';
  reason: string;
};

/** Counters and lists before the first step; an older journal that lacks one gets it from here. */
export const START = {
  lite: false, stage: 'build', todo: [], step: null, number: 0, applied: 0, looks: [],
  requirements: {}, requirements_checked: false, fix_rounds: 0,
  pushes: 0, open: 0, delivery_bug_fixed: false, reruns: 0, red: [], not_ours: [], known_red: [], ci_unsure: [], comments_left: 0, unreviewed: [],
  stopped: false, new_author: false, outcome: '', reason: '',
} satisfies Partial<Journal>;

const STEPS = ['unit', 'review', 'fix-validation', 'publish', 'fix-delivery', 'consult', 'validate', 'watch', 'finish'];
const WORK = ['validate', 'fix-validation', 'publish', 'watch', 'fix-delivery'];
/**
 * A journal as this version reads it, with the plan's scenarios in the run's `artifacts`. Before
 * 0.18.0 the pack checked and reviewed a pull request in steps of its own and replayed QA's
 * recordings: a pull request that was in those is reviewed by its author now, and what was left of
 * them later on is dropped. The scenarios such a replay was still to run, for the files a fix had
 * changed (`stale`), are checked again instead.
 */
export function current(earlier: Journal & { stale?: string[] }, artifacts: string): Journal {
  const { stale = [], ...rest } = earlier;
  const journal: Journal = { ...START, ...rest };
  const known = (step: Journal['step']) => Boolean(step && STEPS.includes(step.kind) && (!step.stuck || STEPS.includes(step.stuck.kind)));
  const planned = join(artifacts, 'qa', 'scenarios.json');
  const main = new Set((existsSync(planned) ? (JSON.parse(readFileSync(planned, 'utf8')) as { id: string; main?: boolean }[]) : []).filter(s => s.main).map(s => s.id));
  const todo = journal.todo.filter(each => WORK.includes(each.kind));
  const touched = journal.scenarios.filter(s => {
    const files = earlier.prs.flatMap(pr => pr.units).filter(u => s.units.includes(u.id)).flatMap((u: Unit & { files?: string[] }) => u.files ?? []);
    return s.status === 'pass' && stale.length > 0 && (!files.length || files.some(file => stale.includes(file)));
  });
  if (touched.length && !journal.stopped) {
    const push = todo.findIndex(each => each.kind === 'publish' || each.kind === 'watch');
    todo.splice(push < 0 ? todo.length : push, 0, { kind: 'validate', scenarios: touched.map(keyOf), requirements: [] });
  }
  return {
    ...journal,
    prs: journal.prs.map(pr => ({ ...pr, status: ['building', 'done'].includes(pr.status) ? pr.status : 'review', reviewed: pr.reviewed ?? '', review: pr.review ?? '' })),
    scenarios: journal.scenarios.map(s => ({ ...s, main: s.main ?? main.has(s.id) })),
    todo,
    step: known(journal.step) || journal.step?.kind === 'ask' ? journal.step : null,
  };
}

const file = () => join(process.env.ARTIFACTS_DIR ?? '', 'journal.json');
export const exists = () => existsSync(file());
export const read = (): Journal => JSON.parse(readFileSync(file(), 'utf8')) as Journal;
export function write(journal: Journal) {
  writeFileSync(`${file()}.tmp`, JSON.stringify(journal, null, 2));
  renameSync(`${file()}.tmp`, file());
}
/** Whether QA's apps start now, and their seed: while the last pull request is reviewed. */
export const startsApps = ({ step, prs, scenarios }: Journal) => step?.kind === 'review' && step.pr === prs.length - 1 && scenarios.length > 0;
export const keyOf = (s: { id: string; device: string }) => `${s.id}@${s.device}`;
export const branchesOf = (journal: Journal) => journal.prs.map(pr => pr.branch);
