// Applies one iteration's results to the unit: done once the project's checks pass and the review
// is clean, another round with the findings of both, a retry with an independent consultant's
// guidance, or blocked past the limits. The first review of a unit is a full revmux review; after
// a fix, Codex checks the fix, and the verdict on that check is computed here from its
// dispositions. Serious findings about documentation only are carried to the final check instead
// of holding the unit, and a review that could not complete costs no review round.
import { join } from 'node:path';
import { emit, input, refuse } from 'archon:script';
import { amendSpec, head, read, summary, write } from '../../.shared/build-state.ts';
import { aboutDocumentation, type FixCheck, judgeFix, type Serious } from '../../.shared/fix-check.ts';

type Implemented = { status: 'complete' | 'blocked' | 'failed'; summary: string; blocker: string; spec_conflict: string };
type Consulted = { decision: 'continue' | 'stop'; guidance: string; spec_amendment: string };
type Checked = { ran: boolean; passed: boolean; log: string };
type Reviewed = { complete: boolean; clean: boolean; report: string; serious: string };

const MAX_CONSULTS = 2;
// Reviews in a row that could not complete, each already retried once inside the review step.
const MAX_REVIEW_FAILURES = 2;
const parse = <T>(text: string): T | null => (text && text !== 'null' ? (JSON.parse(text) as T) : null);

const state = read();
const unit = state.units.find(u => u.id === input('unit'));
if (!input('unit')) {
  // The iteration picked nothing: every unit is done, or the build is blocked.
  emit(summary(state));
} else if (!unit) {
  refuse(`unknown unit ${input('unit')}`);
} else if (state.applied.includes(state.token)) {
  emit(summary(state));
} else {
  state.applied.push(state.token);
  const implemented = parse<Implemented>(input('implemented'));
  const consulted = parse<Consulted>(input('consulted'));
  const checked = parse<Checked>(input('checked'));
  const reviewed = parse<Reviewed>(input('reviewed'));
  const fixChecked = parse<FixCheck>(input('fix_checked'));
  const limit = Number(input('review_rounds')) || 3;
  // This iteration's number, as `pick` gave it; every iteration that checks a fix raises it, so
  // its report and finding IDs never repeat within the unit.
  const iteration = unit.rounds + unit.checks + 1;
  // Another round on the review findings: the code they were found in is the base of the next check.
  const reviewRound = (report: string, serious: Serious[]) => {
    unit.rounds += 1;
    unit.mode = 'fix';
    unit.review = report;
    unit.serious = serious;
    unit.reviewed_sha = head();
  };
  // A completed review: findings about documentation only go to the final check, the rest hold
  // the unit. Any fix still gets the whole report, so a cheap documentation fix lands here.
  const applyReview = (report: string, clean: boolean, serious: Serious[], passed: boolean) => {
    unit.review_failures = 0;
    for (const f of serious.filter(aboutDocumentation)) {
      state.carried.push({ unit: unit.id, id: f.id, title: f.title, file: f.file ?? '', report });
    }
    const holding = serious.filter(f => !aboutDocumentation(f));
    if (clean || (serious.length > 0 && holding.length === 0)) reviewClean(passed, clean ? '' : report);
    else reviewRound(report, holding);
  };
  // The review could not complete (a reviewer or the review tool failed): no round is spent, the
  // findings from before stand, the next iteration reviews again, and the unit stops once that
  // keeps happening.
  const reviewFailed = (what: string) => {
    unit.review_failures += 1;
    unit.mode = 'fix';
    unit.findings = [unit.findings, `${what} Change nothing for that.`].filter(Boolean).join('\n\n');
    if (unit.review_failures >= MAX_REVIEW_FAILURES) {
      unit.status = 'blocked';
      state.blocked = `${unit.id}: the review could not complete ${unit.review_failures} times in a row. ${what}`;
    }
  };
  // A clean review ends the unit when the checks passed; otherwise the fix for the checks is
  // checked from here on, with no review finding left to settle, and with the report of the
  // carried findings, if any, to read.
  const reviewClean = (passed: boolean, report: string) => {
    if (passed) {
      unit.status = 'done';
      return;
    }
    unit.review = report;
    unit.serious = [];
    unit.reviewed_sha = head();
  };

  if (!implemented || implemented.status !== 'complete') {
    unit.consults += 1;
    if (consulted?.spec_amendment) amendSpec(unit.id, consulted.spec_amendment);
    if (!consulted || consulted.decision === 'stop' || unit.consults > MAX_CONSULTS) {
      unit.status = 'blocked';
      state.blocked = `${unit.id}: ${implemented?.blocker || 'implementation failed'} ${consulted?.guidance ?? ''}`.trim();
    } else {
      unit.mode = 'retry';
      unit.guidance = consulted.guidance;
    }
  } else {
    const passed = !checked || checked.passed;
    if (passed) {
      unit.findings = '';
    } else {
      unit.checks += 1;
      unit.mode = 'fix';
      unit.findings = `The project's checks failed after this unit. Read the log: ${checked.log}`;
    }
    if (reviewed?.complete === false) {
      // Not a base for a check of the fix: the next review is a full one again.
      reviewFailed(`The review could not complete (why, and any findings it got: ${reviewed.report}).`);
    } else if (reviewed) {
      applyReview(reviewed.report, reviewed.clean, JSON.parse(reviewed.serious || '[]'), passed);
    } else if (fixChecked) {
      const report = join(process.env.ARTIFACTS_DIR ?? '', 'build', `${unit.id}-fix-check-${iteration}.md`);
      const verdict = judgeFix(unit.serious ?? [], fixChecked, iteration, report);
      applyReview(report, verdict.clean, verdict.serious, passed);
    } else {
      reviewFailed('The review step failed before it reported.');
    }
    if (unit.status === 'done') {
      unit.review = '';
      unit.serious = [];
      unit.guidance = '';
    }
  }
  // Two budgets of the same size: rounds that fix review findings, and rounds that fix failing
  // project checks.
  if (unit.status === 'pending' && (unit.rounds >= limit || unit.checks >= limit)) {
    unit.status = 'blocked';
    const what = unit.rounds >= limit ? 'review findings' : 'failing project checks';
    state.blocked = `${unit.id}: still ${what} after ${limit} rounds. Last: ${unit.rounds >= limit ? unit.review : unit.findings}`;
  }
  write(state);
  emit(summary(state));
}
