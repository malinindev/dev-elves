// Applies one iteration's results to the unit: done after a clean review, another round with the
// findings, a retry with an independent consultant's guidance, or blocked past the limits.
import { emit, input, refuse } from 'archon:script';
import { amendSpec, read, summary, write } from '../../.shared/build-state.ts';

type Implemented = { status: 'complete' | 'blocked' | 'failed'; summary: string; blocker: string; spec_conflict: string };
type Consulted = { decision: 'continue' | 'stop'; guidance: string; spec_amendment: string };
type Checked = { ran: boolean; passed: boolean; log: string };
type Reviewed = { complete: boolean; clean: boolean; report: string };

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
  const limit = Number(input('review_rounds')) || 3;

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
    unit.checks += 1;
    unit.mode = 'fix';
    unit.findings = `The project's checks failed after this unit. Read the log: ${checked.log}`;
  } else if (reviewed?.clean) {
    unit.status = 'done';
    unit.findings = '';
    unit.guidance = '';
  } else {
    unit.rounds += 1;
    unit.mode = 'fix';
    unit.findings = reviewed?.complete === false
      ? `The review could not complete; a reviewer failed. Change nothing for that; findings so far: ${reviewed.report}`
      : `Review findings to fix: ${reviewed?.report ?? 'none recorded'}`;
  }
  // Two budgets of the same size: rounds that fix review findings, and rounds that fix failing
  // project checks.
  if (unit.status === 'pending' && (unit.rounds >= limit || unit.checks >= limit)) {
    unit.status = 'blocked';
    const what = unit.rounds >= limit ? 'review findings' : 'failing project checks';
    state.blocked = `${unit.id}: still ${what} after ${limit} rounds. Last: ${unit.findings}`;
  }
  write(state);
  emit(summary(state));
}
