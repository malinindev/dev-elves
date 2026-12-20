// The revmux "fix until clean" loop over one range of commits, by the rules of revmux's
// references/loop.md: review, fix every gating finding, review again, until a review comes back
// with no critical or major finding. A pull request of the build gets one loop over its diff once
// ce-work built it; validation gets one over the commits of its fixes. The rounds are
// script steps (a review takes longer than an agent step may wait); this module decides between
// them. Nothing here stops the run: what a loop leaves open becomes an open remark of its pull
// request.
import { existsSync, readFileSync } from 'node:fs';
import type { Move } from './build-state.ts';

export type Loop = {
  /** The revmux task: the rounds of one loop share it, and revmux shows each round the earlier ones. */
  key: string;
  /** Whose remarks the loop leaves: a pull request's slice name, or the whole change. */
  scope: string;
  /** The first commit before the range, and what the review is about. */
  start: string;
  goal: string;
  phase: 'work' | 'simplify' | 'review' | 'fix' | 'done';
  /** The build's ce-work step for the pull request: independent decisions taken when it was stuck, and the last one. */
  consults?: number;
  guidance?: string;
  /** Review rounds that completed. */
  round: number;
  /** The last round's report for the fixer, its findings as JSON, and the round before's findings. */
  report: string;
  list: string;
  previous: string;
  /** Critical and major findings in executable code in the last round the fixer classified. */
  code: number | null;
  profile: 'comprehensive' | 'final';
  /** The round after a fix of documentation only, which is the last one. */
  confirming: boolean;
  /** The log of the project's checks when they failed after the last change, else ''. */
  checks: string;
  /** Whether a fix already ran for failing checks alone, with no gating finding: one is all they get. */
  checks_fixed?: boolean;
  /** The minor findings of every round so far, as remark lines: the loop reports them when it ends. */
  minors?: string[];
  /** HEAD before the fix now running: a fix that turns out to be stalled is undone to it. */
  before: string;
  fix_failures: number;
  /** A person's note from continuing the run, which every round and fix of the loop reads. */
  note: string;
  /** How the loop ended, for the report; '' while it runs. */
  outcome?: string;
};

export type Reviewed = { complete: boolean; clean: boolean; blocking: number; minor: number; report: string; list: string };
export type Fixed = {
  status: 'fixed' | 'stalled' | 'failed';
  summary: string;
  /** Every gating finding was in prose (documentation, comments, prompt text): one batch, one confirming round. */
  prose_only: boolean;
  /** The fix reached code or tests the review had not seen. */
  widened: boolean;
  /** Gating findings in executable code this round, after the exclusions the goal writes down. */
  code: number;
  /** This round's gating findings that are the same problem in the same place as one of the last round. */
  repeated: string[];
  /** This round's gating findings that restate what the goal puts out of scope: they do not gate. */
  excluded?: string[];
  moves: Move[];
};
type Finding = { id: string; severity: string; title: string; file?: string; line?: number };
const findings = (list: string): Finding[] => (list && existsSync(list) ? (JSON.parse(readFileSync(list, 'utf8')) as Finding[]) : []);
const line = (f: Finding) => `[${f.severity}] ${f.title}${f.file ? ` (${f.file}${f.line ? `:${f.line}` : ''})` : ''}`;

/** revmux's loop stops at five rounds; the `review_rounds` setting may lower that. */
export const roundsCap = (setting: string) => Math.min(Number(setting) || 5, 5);

export function startLoop(key: string, scope: string, start: string, goal: string, first: 'work' | 'review'): Loop {
  return {
    key, scope, start, goal, phase: first, round: 0, report: '', list: '', previous: '', code: null,
    profile: 'comprehensive', confirming: false, checks: '', before: '', fix_failures: 0, note: '',
  };
}

/** The findings of a round as remark lines. */
export function findingLines(list: string, only?: (f: Finding) => boolean): string[] {
  return findings(list).filter(only ?? (() => true)).map(line);
}
const gating = (f: Finding) => f.severity === 'critical' || f.severity === 'major';
/** The minor findings of every round so far: a later round of a narrower profile does not repeat them. */
const minorLines = (loop: Loop) => loop.minors ?? [];

/** After the project's checks of a change the loop made: a failure is the next fix's too. */
export function afterChecks(loop: Loop, checked: { passed: boolean; log: string } | null) {
  loop.checks = checked && !checked.passed ? checked.log : '';
}

const end = (loop: Loop, outcome: string) => {
  loop.phase = 'done';
  loop.outcome = outcome;
};

/** Ends a loop a failed step stopped; returns what it leaves open, unless it had already ended. */
export function abandon(loop: Loop, why: string): string[] {
  if (loop.phase === 'done') return [];
  end(loop, why);
  return [...findingLines(loop.list, gating), ...minorLines(loop)];
}

/** Applies a review round; returns the remarks the loop leaves when it ends here. */
export function afterReview(loop: Loop, reviewed: Reviewed | null, cap: number): string[] {
  const failing = loop.checks ? [`The project's checks still fail after the last change: ${loop.checks}`] : [];
  if (!reviewed?.complete) {
    // revmux.ts already retried the round once. A degraded review is no verdict either way: the
    // loop ends without one, and what it could not settle is a remark, not a stop.
    end(loop, `the review could not complete after ${loop.round} rounds`);
    const found = findingLines(reviewed?.list ?? '');
    return [`The code review (revmux) could not complete, retried once when the time allowed, so this code went on without a clean review. Its report: ${reviewed?.report || 'none'}`, ...failing, ...found, ...minorLines(loop).filter(m => !found.includes(m))];
  }
  loop.round += 1;
  loop.previous = loop.list;
  loop.report = reviewed.report;
  loop.list = reviewed.list;
  loop.minors = [...new Set([...minorLines(loop), ...findingLines(reviewed.list, f => !gating(f))])];
  if (reviewed.blocking === 0 && !loop.checks) {
    end(loop, `clean after ${loop.round} rounds`);
    return minorLines(loop);
  }
  // Failing checks with no gating finding get one fix: they gate nothing in loop.md, and a review
  // round is not what settles them.
  if (reviewed.blocking === 0 && loop.checks_fixed) {
    end(loop, `clean after ${loop.round} rounds, with the project's checks failing`);
    return [...failing, ...minorLines(loop)];
  }
  if (loop.confirming || loop.round >= cap) {
    const why = loop.confirming ? 'after the confirming round of a documentation fix' : `after ${loop.round} review rounds, the cap`;
    end(loop, `stopped ${why} with ${reviewed.blocking} critical or major findings open`);
    return [...findingLines(reviewed.list, gating).map(f => `${f}: still open ${why}`), ...failing, ...minorLines(loop)];
  }
  if (reviewed.blocking === 0) loop.checks_fixed = true;
  loop.phase = 'fix';
  return [];
}

/**
 * Applies a fix; returns the remarks the loop leaves when it ends here, and whether the commits
 * since `before` are undone: a stalled fix changes nothing, by loop.md's rule that a repeated
 * finding ends the loop unfixed, and a failed one leaves nothing half done for its retry.
 */
export function afterFix(loop: Loop, fixed: Fixed | null): { remarks: string[]; undo: boolean } {
  const open = findingLines(loop.list, gating);
  if (!fixed || fixed.status === 'failed') {
    loop.fix_failures += 1;
    if (loop.fix_failures < 2) return { remarks: [], undo: true };
    end(loop, `the fix failed twice after ${loop.round} rounds`);
    return { remarks: [`Fixing the review findings failed twice, so they stay open: ${fixed?.summary || 'the step did not report'}`, ...open, ...minorLines(loop)], undo: true };
  }
  loop.fix_failures = 0;
  // revmux: a finding the goal puts out of scope does not gate. When that is every gating finding
  // and the checks pass, the round was clean.
  const excluded = new Set(fixed.excluded ?? []);
  const gatingIds = findings(loop.list).filter(gating).map(f => f.id);
  if (fixed.status === 'fixed' && !loop.checks && gatingIds.length > 0 && gatingIds.every(id => excluded.has(id))) {
    end(loop, `clean after ${loop.round} rounds: the rest is out of the goal's scope`);
    return { remarks: [...findingLines(loop.list, gating).map(f => `${f}: out of the goal's scope, so it did not gate`), ...minorLines(loop)], undo: false };
  }
  // loop.md: the code gating count is not strictly lower than the round before's and one of its
  // findings repeats, so the fix is not landing. Checked here too, whatever the fixer decided.
  const stalled = fixed.status === 'stalled' || (loop.code !== null && fixed.code >= loop.code && fixed.repeated.length > 0);
  if (stalled) {
    const repeated = fixed.repeated.join(', ') || 'a finding';
    end(loop, `stopped after ${loop.round} rounds: ${repeated} came back unchanged`);
    return { remarks: [`The review loop stopped: ${repeated} came back unchanged after a fix, so another round would not settle it.`, ...open, ...minorLines(loop)], undo: true };
  }
  loop.code = fixed.code;
  loop.profile = fixed.widened && !fixed.prose_only ? 'comprehensive' : 'final';
  loop.confirming = fixed.prose_only;
  loop.phase = 'review';
  return { remarks: [], undo: false };
}

/** The goal of a round: the loop's own, a person's note, and for a confirming round the merge gate it is. */
export function roundGoal(loop: Loop): string {
  const note = loop.note ? `\n\nA person continued the run with this note, which the change must also answer: ${loop.note}` : '';
  if (!loop.confirming) return loop.goal + note;
  return `${loop.goal}${note}\n\nThis is the last round, the merge gate after a fix of documentation only: report only what must block a merge, a critical or major defect.`;
}
