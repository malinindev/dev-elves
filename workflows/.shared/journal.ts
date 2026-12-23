// The run's progress file, `$ARTIFACTS_DIR/journal.json`: the pull requests and their units, the
// review loops, what QA and the requirements check found, every counter, and the step under way,
// written before that step starts. Scripts alone write it: an agent reports what it did, and what
// passed is what a check says. After a crash git and GitHub are the truth, and the step under way
// is done again.
//
// A run may go on from the journal of an earlier version of the pack (take-over.ts): a field added
// here gets its first value in engineer-deliver's init, which fills in what an older journal lacks.
import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Refs } from './git-stack.ts';
import type { Loop } from './review-loop.ts';

/** `files`: what its commits and later fixes of its pull request changed; `left`: given up before it was done. */
export type Unit = { id: string; title: string; done: boolean; left: boolean; files: string[] };
export type Pr = {
  name: string;
  title: string;
  branch: string;
  units: Unit[];
  /** building: units are left; checking: the checks run next; review: its loop runs; done. */
  status: 'building' | 'checking' | 'review' | 'done';
  /** Failed runs of the checks, never reset: past the limit a failure is no longer fixed. */
  failed_checks: number;
  /** Why the checks may fail on the code as it is, for the open remarks; '' again once they pass or the code changes. */
  checks_open: string;
  /** Whether its one run of advisory_checks is behind it. */
  advised: boolean;
  /** Whether the app started on this pull request's code as it is. */
  app_started: boolean;
};
export type Scenario = {
  id: string;
  device: string;
  title: string;
  units: string[];
  /** blocked: not checked; unproven: failed, and could not be checked again. */
  status: 'pending' | 'pass' | 'fail' | 'blocked' | 'unconfirmed' | 'unproven';
  observed: string;
  test: string;
};
export type Requirement = { status: 'met' | 'not-met' | 'unclear' | 'unconfirmed'; evidence: string };
/** A red check: `pr` is the number on GitHub, `at` the place in the stack. */
export type Red = { name: string; pr: number; at: number; url: string };

/** Work already decided, in order; the build has none and goes by the pull requests' statuses. */
export type Todo =
  | { kind: 'check'; prs: number[] }
  | { kind: 'review'; key: string }
  /** null checks everything; a list, only that. */
  | { kind: 'validate'; scenarios: string[] | null; requirements: string[] | null }
  | { kind: 'fix-validation' }
  | { kind: 'replay'; all: boolean }
  | { kind: 'publish' }
  | { kind: 'watch' }
  | { kind: 'fix-delivery'; only_ci: boolean };

export type Step = {
  kind: 'unit' | 'fix-checks' | 'advice' | 'fix-review' | 'fix-validation' | 'publish' | 'fix-delivery' | 'check' | 'consult' | 'wait-review' | 'validate' | 'replay' | 'watch' | 'ask' | 'finish';
  attempt: number;
  consulted: boolean;
  /** What went wrong with the attempt before. */
  note: string;
  /** The independent decision to follow. */
  decision?: string;
  /** The branches when the step first started. */
  before?: Refs;
  pr?: number;
  unit?: string;
  prs?: number[];
  key?: string;
  log?: string;
  scenarios?: string[];
  requirements?: string[] | null;
  only_ci?: boolean;
  /** For `consult`: the step that is stuck and goes on with the decision. */
  stuck?: Step;
};
/** The background review of a loop: its result is `<dir>/result.json`, written once it is over. `outdated`: the code changed since it started. */
export type Job = { key: string; dir: string; pid: number; started: number; outdated: boolean };

export type Journal = {
  base: string;
  started: number;
  /** When the run asks whether to go on. */
  deadline: number;
  stage: 'build' | 'validate' | 'publish' | 'finished';
  prs: Pr[];
  /** The most rounds a review loop gets. */
  review_rounds: number;
  loops: Record<string, Loop>;
  todo: Todo[];
  /** The step under way: recorded before it starts, cleared once its result is applied. */
  step: Step | null;
  /** The advice step whose fix the checks have not seen yet: when they fail on one of its `prs`, which passed before it, the code goes back to its `before`. */
  advice: Step | null;
  /** Counts the steps, so a result is applied once. */
  number: number;
  applied: number;
  job: Job | null;
  scenarios: Scenario[];
  /** The requirements of the plan: each needs a verdict. */
  requirement_ids: string[];
  requirements: Record<string, Requirement>;
  requirements_checked: boolean;
  fix_rounds: number;
  /** Whether every recording ran once on the finished code. */
  replayed: boolean;
  /** Files changed since the recordings that touch them ran. */
  stale: string[];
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
  /** Fixes made since the bots stopped being listened to: still to push, and pushed. */
  unpushed: string[];
  unreviewed: string[];
  stopped: boolean;
  /** The next step's author did not write what is there: the run goes on from an earlier one. */
  new_author: boolean;
  /** Needed MCP servers that did not answer while a step waited for them: the next steps wait no more. */
  mcp_down: string[];
  /** Pull requests published, bottom first: all, or those ready when a person stopped the run. */
  publish_count: number;
  outcome: '' | 'published' | 'not-published' | 'stopped';
  reason: string;
};

const file = () => join(process.env.ARTIFACTS_DIR ?? '', 'journal.json');
export const exists = () => existsSync(file());
export const read = (): Journal => JSON.parse(readFileSync(file(), 'utf8')) as Journal;
export function write(journal: Journal) {
  writeFileSync(`${file()}.tmp`, JSON.stringify(journal, null, 2));
  renameSync(`${file()}.tmp`, file());
}
export const keyOf = (s: { id: string; device: string }) => `${s.id}@${s.device}`;
export const branchesOf = (journal: Journal) => journal.prs.map(pr => pr.branch);
