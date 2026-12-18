// Applies one iteration's results to the unit: done after a clean review, another round with the
// findings, a retry with an independent consultant's guidance, or blocked past the limits. The
// first review of a unit is a full revmux review; after a fix, Codex checks the fix, and the
// verdict on that check is computed here from its dispositions.
import { join } from 'node:path';
import { emit, input, refuse } from 'archon:script';
import { amendSpec, head, read, summary, write } from '../../.shared/build-state.ts';
import { type FixCheck, judgeFix } from '../../.shared/fix-check.ts';

type Implemented = { status: 'complete' | 'blocked' | 'failed'; summary: string; blocker: string; spec_conflict: string };
type Consulted = { decision: 'continue' | 'stop'; guidance: string; spec_amendment: string };
type Checked = { ran: boolean; passed: boolean; log: string };
type Reviewed = { complete: boolean; clean: boolean; report: string; serious: string };

const MAX_CONSULTS = 2;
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
  // Another round on the review findings: the code they were found in is the base of the next check.
  const reviewRound = (report: string, serious: { id: string; title: string }[]) => {
    unit.rounds += 1;
    unit.mode = 'fix';
    unit.review = report;
    unit.serious = serious;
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
  } else if (checked && !checked.passed) {
    // The review findings stay: a fix for failing checks does not settle them.
    unit.checks += 1;
    unit.mode = 'fix';
    unit.findings = `The project's checks failed after this unit. Read the log: ${checked.log}`;
  } else {
    unit.findings = '';
    if (reviewed?.complete === false) {
      // Not a base for a check of the fix: the next review is a full one again.
      unit.rounds += 1;
      unit.mode = 'fix';
      unit.review = `The review could not complete; a reviewer failed. Change nothing for that; findings so far: ${reviewed.report}`;
    } else if (reviewed) {
      if (reviewed.clean) unit.status = 'done';
      else reviewRound(reviewed.report, JSON.parse(reviewed.serious || '[]'));
    } else if (fixChecked) {
      const round = unit.rounds + 1;
      const report = join(process.env.ARTIFACTS_DIR ?? '', 'build', `${unit.id}-fix-check-${round}.md`);
      const verdict = judgeFix(unit.serious ?? [], fixChecked, round, report);
      if (verdict.clean) unit.status = 'done';
      else reviewRound(report, verdict.serious);
    } else {
      // The review step did not run or failed: the findings stand, and the next round reviews again.
      unit.rounds += 1;
      unit.mode = 'fix';
      unit.review ||= 'The review did not run. Change nothing for that.';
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
