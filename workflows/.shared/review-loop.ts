// A revmux "fix until clean" loop. revmux's own rules (its skill's references/loop.md) say what
// gates, what a fix is and when a loop stops, and the agent that fixes the findings applies them.
// This module only keeps the count and the safety stops: the round cap, a review that could not
// complete, a fix that failed twice, and what the loop leaves open, as remark lines.
import { existsSync, readFileSync } from 'node:fs';

/** The most rounds of the plan's loop; a pull request's are in flow.ts. */
export const PLAN_ROUNDS = 5;

export type Loop = {
  key: string;
  /** What is reviewed and by what it is judged, for revmux. */
  scope: string;
  goal: string;
  /** Reviews what changed since this commit, instead of a pull request. */
  since?: string;
  phase: 'review' | 'fix' | 'done';
  round: number;
  /** The last completed round's report and its findings as JSON, and the findings of the one before. */
  report: string;
  list: string;
  previous: string;
  /** The findings list the last accepted fix answered. */
  answered?: string;
  /** The findings list before a review that could not complete, when nobody had answered it. */
  unanswered?: string;
  profile: 'comprehensive' | 'final';
  /** The next round is the last: it only confirms a fix of prose. */
  last: boolean;
  failures: number;
  /** The code changed since the last round, beside the answer to its findings. */
  outdated: boolean;
  /** Times a review that died without a result was started again. */
  restarts: number;
  /** The minor findings of every round, which a later round of a narrower profile does not repeat. */
  minors: string[];
  /** How the loop ended, for the report; '' while it runs. */
  outcome: string;
};

export type Reviewed = { complete: boolean; clean: boolean; blocking: number; minor: number; report: string; list: string };
/** The fixer's answer: `stop` when revmux's rules end the loop, with why in `summary`. */
export type Fixed = { status: 'fixed' | 'stop' | 'failed'; summary: string; prose_only: boolean; widened: boolean };
type Finding = { id: string; severity: string; title: string; file?: string; line?: number };

export const startLoop = (key: string, scope: string, goal: string): Loop => ({
  key, scope, goal, phase: 'review', round: 0, report: '', list: '', previous: '', profile: 'comprehensive', last: false, failures: 0, outdated: false, restarts: 0, minors: [], outcome: '',
});

/** The review_rounds or plan_review_rounds setting, within the most a loop may have. */
export const roundsCap = (setting: string, most: number) => Math.min(Number(setting) || most, most);

const findings = (list: string): Finding[] => (list && existsSync(list) ? (JSON.parse(readFileSync(list, 'utf8')) as Finding[]) : []);
const gating = (f: Finding) => f.severity === 'critical' || f.severity === 'major';
/** A document the reviewers got is named by its own name, not by where their copy lay. */
const place = (file: string) => file.replace(/^.*\/input\/context\//, '');
const line = (f: Finding) => `[${f.severity}] ${f.title}${f.file ? ` (${place(f.file)}${f.line ? `:${f.line}` : ''})` : ''}`;
/** The findings of a round as remark lines. */
export const findingLines = (list: string, only: (f: Finding) => boolean = () => true) => findings(list).filter(only).map(line);

/** Ends the loop; returns the remarks it leaves: `why` when it did not end clean, and what is open. */
export function endLoop(loop: Loop, outcome: string, why = ''): string[] {
  if (loop.phase === 'done') return [];
  loop.phase = 'done';
  loop.outcome = outcome;
  const open = why ? [loop.unanswered ?? '', loop.list].flatMap(list => findingLines(list, gating)) : [];
  return [...new Set([...(why ? [why] : []), ...open, ...loop.minors])];
}

/** Goes on with a loop whose code changed after its last round: a round confirms the change. */
export const reopen = (loop: Loop) => void Object.assign(loop, { phase: 'review', profile: 'final', last: false, outdated: false, outcome: '' });

/** Applies a review round; returns the remarks the loop leaves when it ends here. */
export function afterReview(loop: Loop, reviewed: Reviewed | null, cap: number): string[] {
  if (!reviewed?.complete) {
    // The round itself was already retried once: a degraded review is no verdict either way.
    if (reviewed?.list) Object.assign(loop, { unanswered: loop.list === loop.answered ? '' : loop.list, list: reviewed.list });
    return endLoop(loop, `the review could not complete after ${loop.round} rounds`, `The code review (revmux) could not complete, so this code went on without a clean review. Its report: ${reviewed?.report || 'none'}`);
  }
  loop.round += 1;
  loop.unanswered = '';
  loop.previous = loop.list;
  loop.report = reviewed.report;
  loop.list = reviewed.list;
  loop.minors = [...new Set([...loop.minors, ...findingLines(reviewed.list, f => !gating(f))])];
  if (reviewed.blocking === 0) return endLoop(loop, `clean after ${loop.round} rounds`);
  if (loop.last || loop.round >= cap) {
    const why = loop.last ? 'after the confirming round of a documentation fix' : `after ${loop.round} rounds, the cap`;
    return endLoop(loop, `stopped ${why} with ${reviewed.blocking} critical or major findings open`, `The review loop stopped ${why}, with these findings open:`);
  }
  loop.phase = 'fix';
  return [];
}

/** Applies a fix; returns the remarks the loop leaves when it ends here. A failed fix gets one more try. */
export function afterFix(loop: Loop, fixed: Fixed | null): string[] {
  if (!fixed || fixed.status === 'failed') {
    loop.failures += 1;
    if (loop.failures < 2) return [];
    return endLoop(loop, `the fix failed twice after ${loop.round} rounds`, `Fixing the review findings failed twice, so they stay open: ${fixed?.summary || 'the step did not report'}`);
  }
  loop.failures = 0;
  if (fixed.status === 'stop') return endLoop(loop, `stopped by revmux's rules after ${loop.round} rounds`, `The review loop stopped by revmux's rules: ${fixed.summary}`);
  loop.answered = loop.list;
  loop.profile = fixed.widened && !fixed.prose_only ? 'comprehensive' : 'final';
  loop.last = fixed.prose_only;
  loop.phase = 'review';
  return [];
}

/** The goal of the next round: a confirming one is the merge gate. */
export const roundGoal = (loop: Loop) =>
  loop.last ? `${loop.goal}\n\nThis is the last round, the merge gate after a fix of documentation only: report only what must block a merge, a critical or major defect.` : loop.goal;
